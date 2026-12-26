// Offline CV file text extractor (PDF, DOCX, TXT/MD) + structured profile parser.
// 100% local in-browser (no external servers, no CDNs, MV3 CSP safe).
(function (global) {
  const latin1Decoder = new TextDecoder("latin1");
  const utf8Decoder = new TextDecoder("utf-8", { fatal: false });

  // ---------- Low-level stream helpers ----------
  function decodeAscii85(bytes) {
    // Handles PDF /ASCII85Decode streams (used by ReportLab by default)
    const out = [];
    let group = [];
    for (let i = 0; i < bytes.length; i++) {
      const c = bytes[i];
      if (c <= 32) continue; // skip whitespace
      if (c === 126 && bytes[i + 1] === 62) break; // ~> end marker
      if (c === 122 && group.length === 0) { // 'z' == 4 zero bytes
        out.push(0, 0, 0, 0);
        continue;
      }
      if (c < 33 || c > 117) continue;
      group.push(c - 33);
      if (group.length === 5) {
        let val = 0;
        for (let k = 0; k < 5; k++) val = val * 85 + group[k];
        out.push((val >>> 24) & 255, (val >>> 16) & 255, (val >>> 8) & 255, val & 255);
        group = [];
      }
    }
    if (group.length > 0) {
      const pad = 5 - group.length;
      while (group.length < 5) group.push(84);
      let val = 0;
      for (let k = 0; k < 5; k++) val = val * 85 + group[k];
      const rem = [((val >>> 24) & 255), ((val >>> 16) & 255), ((val >>> 8) & 255), (val & 255)];
      for (let k = 0; k < 4 - pad; k++) out.push(rem[k]);
    }
    return new Uint8Array(out);
  }

  async function inflateBytes(bytes, format) {
    const ds = new DecompressionStream(format);
    const writer = ds.writable.getWriter();
    const resPromise = new Response(ds.readable).arrayBuffer();
    writer.write(bytes).catch(() => {});
    writer.close().catch(() => {});
    const out = await resPromise;
    return new Uint8Array(out);
  }

  async function tryInflatePdfStream(bytes) {
    for (const fmt of ["deflate", "deflate-raw"]) {
      try {
        return await inflateBytes(bytes, fmt);
      } catch (_err) {
        // try next format
      }
    }
    return null;
  }

  // ---------- DOCX extractor (mini ZIP reader using DecompressionStream) ----------
  function readU16(view, off) { return view.getUint16(off, true); }
  function readU32(view, off) { return view.getUint32(off, true); }

  async function extractDocxText(arrayBuffer) {
    const bytes = new Uint8Array(arrayBuffer);
    const view = new DataView(arrayBuffer);

    // Find End of Central Directory signature (0x06054b50)
    let eocd = -1;
    for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65558); i--) {
      if (readU32(view, i) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd === -1) throw new Error("Invalid DOCX archive (missing ZIP EOCD).");

    const cdCount = readU16(view, eocd + 10);
    let offset = readU32(view, eocd + 16);
    let xmlText = "";

    for (let i = 0; i < cdCount; i++) {
      if (readU32(view, offset) !== 0x02014b50) break;
      const method = readU16(view, offset + 10);
      const compSize = readU32(view, offset + 20);
      const nameLen = readU16(view, offset + 28);
      const extraLen = readU16(view, offset + 30);
      const commentLen = readU16(view, offset + 32);
      const localOff = readU32(view, offset + 42);
      const name = utf8Decoder.decode(bytes.subarray(offset + 46, offset + 46 + nameLen));
      offset += 46 + nameLen + extraLen + commentLen;

      if (name === "word/document.xml" || name === "word/header1.xml") {
        const lNameLen = readU16(view, localOff + 26);
        const lExtraLen = readU16(view, localOff + 28);
        const dataStart = localOff + 30 + lNameLen + lExtraLen;
        const compBytes = bytes.subarray(dataStart, dataStart + compSize);
        let raw;
        if (method === 0) raw = compBytes;
        else if (method === 8) raw = await inflateBytes(compBytes, "deflate-raw");
        else continue;
        xmlText += "\n" + utf8Decoder.decode(raw);
      }
    }

    if (!xmlText.trim()) throw new Error("Could not find document text inside DOCX.");

    // Preserve paragraphs, tabs, breaks, and decode basic XML entities.
    return xmlText
      .replace(/<\/w:p>/g, "\n")
      .replace(/<w:br[^>]*\/>/g, "\n")
      .replace(/<w:tab[^>]*\/>/g, " ")
      .replace(/<[^>]+>/g, "")
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)))
      .replace(/\r/g, "")
      .replace(/[ \t]+/g, " ")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  // ---------- Pure JS PDF text extractor (FlateDecode + ToUnicode CMap + Tj/TJ) ----------
  function parseCMap(cmapText) {
    const map = {};
    const bfcharBlocks = cmapText.match(/beginbfchar[\s\S]*?endbfchar/g) || [];
    for (const block of bfcharBlocks) {
      const re = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g;
      let m;
      while ((m = re.exec(block)) !== null) {
        map[m[1].toUpperCase()] = hexToUnicode(m[2]);
      }
    }
    const bfrangeBlocks = cmapText.match(/beginbfrange[\s\S]*?endbfrange/g) || [];
    for (const block of bfrangeBlocks) {
      const re = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*(?:<([0-9A-Fa-f]+)>|\[([^\]]+)\])/g;
      let m;
      while ((m = re.exec(block)) !== null) {
        const start = parseInt(m[1], 16);
        const end = parseInt(m[2], 16);
        const width = m[1].length;
        if (m[3]) {
          let dst = parseInt(m[3], 16);
          const dstWidth = m[3].length;
          for (let code = start; code <= end && code - start < 2000; code++) {
            const key = code.toString(16).toUpperCase().padStart(width, "0");
            map[key] = hexToUnicode(dst.toString(16).padStart(dstWidth, "0"));
            dst++;
          }
        } else if (m[4]) {
          const vals = m[4].match(/<([0-9A-Fa-f]+)>/g) || [];
          vals.forEach((v, idx) => {
            const key = (start + idx).toString(16).toUpperCase().padStart(width, "0");
            map[key] = hexToUnicode(v.slice(1, -1));
          });
        }
      }
    }
    return map;
  }

  function hexToUnicode(hex) {
    const clean = hex.length % 2 === 1 ? "0" + hex : hex;
    let out = "";
    if (clean.length >= 4 && clean.length % 4 === 0) {
      for (let i = 0; i < clean.length; i += 4) {
        const cp = parseInt(clean.slice(i, i + 4), 16);
        if (cp > 0) out += String.fromCharCode(cp);
      }
      return out;
    }
    for (let i = 0; i < clean.length; i += 2) {
      const cp = parseInt(clean.slice(i, i + 2), 16);
      if (cp > 0) out += String.fromCharCode(cp);
    }
    return out;
  }

  function decodePdfHex(hex, cmap) {
    const clean = hex.replace(/\s+/g, "").toUpperCase();
    if (cmap && Object.keys(cmap).length) {
      // Determine typical key width (4 hex digits for CID/Identity-H, else 2)
      const sampleKey = Object.keys(cmap)[0];
      const step = sampleKey ? sampleKey.length : 4;
      let out = "";
      for (let i = 0; i + step <= clean.length; i += step) {
        const k = clean.slice(i, i + step);
        if (cmap[k] !== undefined) out += cmap[k];
        else out += hexToUnicode(k);
      }
      return out;
    }
    return hexToUnicode(clean);
  }

  function unescapePdfLiteral(lit) {
    let out = "";
    for (let i = 0; i < lit.length; i++) {
      const ch = lit[i];
      if (ch !== "\\") { out += ch; continue; }
      const next = lit[++i];
      if (next === "n") out += "\n";
      else if (next === "r") out += "\r";
      else if (next === "t") out += "\t";
      else if (next === "b") out += "\b";
      else if (next === "f") out += "\f";
      else if (next === "(" || next === ")" || next === "\\") out += next;
      else if (/[0-7]/.test(next)) {
        let oct = next;
        if (/[0-7]/.test(lit[i + 1] || "")) oct += lit[++i];
        if (/[0-7]/.test(lit[i + 1] || "")) oct += lit[++i];
        out += String.fromCharCode(parseInt(oct, 8));
      } else if (next === "\n" || next === "\r") {
        // line continuation
      } else if (next !== undefined) {
        out += next;
      }
    }
    return out;
  }

  function parseLiteralAt(src, start) {
    let i = start + 1;
    let depth = 1;
    let buf = "";
    while (i < src.length && depth > 0) {
      const c = src[i];
      if (c === "\\") { buf += c + (src[i + 1] || ""); i += 2; continue; }
      if (c === "(") depth++;
      else if (c === ")") { depth--; if (depth === 0) { i++; break; } }
      buf += c;
      i++;
    }
    return { text: unescapePdfLiteral(buf), end: i };
  }

  function extractTextFromPdfStream(streamStr, cmaps, activeCmapRef) {
    // Group text fragments across BT...ET blocks by baseline Y coordinate so
    // Word / Chrome PDFs that emit one BT...ET per glyph/run stay on the same line.
    const out = [];
    let curLine = "";
    let lastY = null;
    const flush = () => {
      const cleaned = curLine
        .replace(/[ \t]+/g, " ")
        .replace(/\s+([,.:;!?])/g, "$1")
        .trim();
      if (cleaned) out.push(cleaned);
      curLine = "";
    };

    const btBlocks = streamStr.match(/BT[\s\S]*?ET/g) || [];
    for (const block of btBlocks) {
      let j = 0;
      let curX = 0;
      let curY = lastY;
      let currentFont = null;
      let pendingTokens = [];

      while (j < block.length) {
        const ch = block[j];
        if (/\s/.test(ch)) { j++; continue; }

        if (ch === "(") {
          const lit = parseLiteralAt(block, j);
          pendingTokens.push({ kind: "str", val: lit.text });
          j = lit.end;
          continue;
        }
        if (ch === "<" && block[j + 1] !== "<") {
          const endHex = block.indexOf(">", j + 1);
          if (endHex === -1) break;
          pendingTokens.push({ kind: "hex", val: block.slice(j + 1, endHex) });
          j = endHex + 1;
          continue;
        }
        if (ch === "[") {
          let k = j + 1;
          const arr = [];
          while (k < block.length && block[k] !== "]") {
            if (/\s/.test(block[k])) { k++; continue; }
            if (block[k] === "(") {
              const lit = parseLiteralAt(block, k);
              arr.push({ kind: "str", val: lit.text });
              k = lit.end;
            } else if (block[k] === "<") {
              const endH = block.indexOf(">", k + 1);
              if (endH === -1) break;
              arr.push({ kind: "hex", val: block.slice(k + 1, endH) });
              k = endH + 1;
            } else {
              let num = "";
              while (k < block.length && /[\d.\-+]/.test(block[k])) num += block[k++];
              if (num) arr.push({ kind: "num", val: parseFloat(num) });
              else k++;
            }
          }
          pendingTokens.push({ kind: "arr", val: arr });
          j = k + 1;
          continue;
        }
        if (ch === "/") {
          let name = "";
          j++;
          while (j < block.length && !/[\s()<>[\]{}/%]/.test(block[j])) name += block[j++];
          pendingTokens.push({ kind: "name", val: name });
          continue;
        }
        let word = "";
        while (j < block.length && !/[\s()<>[\]{}/%]/.test(block[j])) word += block[j++];
        if (!word) { j++; continue; }

        if (word === "Tf") {
          const fontTok = [...pendingTokens].reverse().find((x) => x.kind === "name");
          if (fontTok) currentFont = fontTok.val;
          pendingTokens = [];
        } else if (word === "Tm") {
          const nums = pendingTokens.filter((x) => x.kind === "num").map((x) => x.val);
          if (nums.length >= 6) {
            const x = nums[4];
            const y = nums[5];
            if (lastY !== null && Math.abs(y - lastY) > 3.2) flush();
            else if (lastY !== null && x < curX - 40) flush();
            curX = x;
            curY = y;
            lastY = y;
          }
          pendingTokens = [];
        } else if (word === "Td" || word === "TD") {
          const nums = pendingTokens.filter((x) => x.kind === "num").map((x) => x.val);
          if (nums.length >= 2) {
            const tx = nums[0];
            const ty = nums[1];
            if (Math.abs(ty) > 3.2) flush();
            else if (tx > 18 && curLine && !curLine.endsWith(" ")) curLine += " ";
            curX += tx;
            if (curY !== null) curY += ty;
            else curY = ty;
            lastY = curY;
          }
          pendingTokens = [];
        } else if (word === "T*") {
          flush();
          pendingTokens = [];
        } else if (word === "Tj" || word === "'" || word === '"') {
          if (word === "'" || word === '"') flush();
          const last = pendingTokens[pendingTokens.length - 1];
          const cmap = (currentFont && activeCmapRef[currentFont]) || cmaps.merged;
          if (last?.kind === "str") curLine += last.val;
          else if (last?.kind === "hex") curLine += decodePdfHex(last.val, cmap);
          pendingTokens = [];
        } else if (word === "TJ") {
          const last = pendingTokens[pendingTokens.length - 1];
          const cmap = (currentFont && activeCmapRef[currentFont]) || cmaps.merged;
          if (last?.kind === "arr") {
            for (const item of last.val) {
              if (item.kind === "str") curLine += item.val;
              else if (item.kind === "hex") curLine += decodePdfHex(item.val, cmap);
              else if (item.kind === "num" && item.val < -140) curLine += " ";
            }
          }
          pendingTokens = [];
        } else if (/^[\d.\-+]+$/.test(word)) {
          pendingTokens.push({ kind: "num", val: parseFloat(word) });
        } else {
          pendingTokens = [];
        }
      }
    }
    flush();
    return out.join("\n");
  }

  async function extractPdfText(arrayBuffer) {
    const bytes = new Uint8Array(arrayBuffer);
    const rawStr = latin1Decoder.decode(bytes);

    // Build map of object_id -> decompressed stream string
    const streamsByObj = new Map();
    const objRe = /(\d+)\s+0\s+obj\b([\s\S]*?)endobj/g;
    let m;
    while ((m = objRe.exec(rawStr)) !== null) {
      const objId = m[1];
      const body = m[2];
      const streamIdx = body.indexOf("stream");
      if (streamIdx === -1) continue;
      const dict = body.slice(0, streamIdx);
      let startOff = m.index + m[0].indexOf("stream") + 6;
      if (bytes[startOff] === 0x0d && bytes[startOff + 1] === 0x0a) startOff += 2;
      else if (bytes[startOff] === 0x0a || bytes[startOff] === 0x0d) startOff += 1;

      const endMarker = rawStr.indexOf("endstream", startOff);
      if (endMarker === -1) continue;
      let endOff = endMarker;
      while (endOff > startOff && (bytes[endOff - 1] === 0x0a || bytes[endOff - 1] === 0x0d)) endOff--;
      let slice = bytes.subarray(startOff, endOff);
      let text = null;
      if (/\/ASCII85Decode\b/.test(dict)) {
        slice = decodeAscii85(slice);
      }
      if (/\/FlateDecode\b/.test(dict)) {
        const inflated = await tryInflatePdfStream(slice);
        if (inflated) text = latin1Decoder.decode(inflated);
      } else {
        text = latin1Decoder.decode(slice);
      }
      if (text !== null) streamsByObj.set(objId, { dict, text });
    }

    // Collect ToUnicode CMaps
    const cmapsByObj = new Map();
    const mergedCmap = {};
    for (const [objId, obj] of streamsByObj.entries()) {
      if (/beginbfchar|beginbfrange/.test(obj.text)) {
        const cm = parseCMap(obj.text);
        cmapsByObj.set(objId, cm);
        Object.assign(mergedCmap, cm);
      }
    }

    // Map Font object -> ToUnicode CMap
    const fontToCmap = {};
    const fontObjRe = /(\d+)\s+0\s+obj\b([\s\S]*?)endobj/g;
    while ((m = fontObjRe.exec(rawStr)) !== null) {
      const tu = m[2].match(/\/ToUnicode\s+(\d+)\s+0\s+R/);
      if (tu && cmapsByObj.has(tu[1])) fontToCmap[m[1]] = cmapsByObj.get(tu[1]);
    }

    // Map Font resource names (e.g., F1) -> ToUnicode CMap when present
    const fontNameToCmap = {};
    const fontDictRe = /\/(F\w*)\s+(\d+)\s+0\s+R/g;
    while ((m = fontDictRe.exec(rawStr)) !== null) {
      if (fontToCmap[m[2]]) fontNameToCmap[m[1]] = fontToCmap[m[2]];
    }

    const cmaps = { merged: mergedCmap };
    const chunks = [];
    for (const obj of streamsByObj.values()) {
      if (/BT[\s\S]*?ET/.test(obj.text) && !/beginbfchar|beginbfrange/.test(obj.text)) {
        const extracted = extractTextFromPdfStream(obj.text, cmaps, fontNameToCmap);
        if (extracted.trim()) chunks.push(extracted);
      }
    }

    const fullText = chunks
      .join("\n")
      .replace(/\u00a0/g, " ")
      .replace(/\u2014/g, " - ")
      .replace(/\u2013/g, "-")
      .replace(/\r/g, "")
      .replace(/[ \t]+/g, " ")
      .replace(/\n{3,}/g, "\n\n")
      .trim();

    if (!fullText || fullText.length < 30) {
      throw new Error("No selectable text found in this PDF (it may be a scanned image). Try a text-based PDF, DOCX, or paste your CV text.");
    }
    return fullText;
  }

  // ---------- Unified file extractor ----------
  async function extractCvFileText(file) {
    const ext = (file.name.split(".").pop() || "").toLowerCase();
    if (ext === "txt" || ext === "md") {
      return (await file.text()).trim();
    }
    const buf = await file.arrayBuffer();
    if (ext === "docx") return await extractDocxText(buf);
    if (ext === "pdf") return await extractPdfText(buf);
    throw new Error(`Unsupported file type ".${ext}". Upload a PDF, DOCX, TXT, or MD file.`);
  }

  // ---------- Structured CV Field Parser ----------
  const KNOWN_STATES = [
    "West Bengal", "Maharashtra", "Karnataka", "Tamil Nadu", "Telangana", "Delhi",
    "Uttar Pradesh", "Gujarat", "Rajasthan", "Kerala", "Punjab", "Haryana",
    "Madhya Pradesh", "Bihar", "Odisha", "Assam", "Jharkhand", "Sikkim",
    "Andhra Pradesh", "Uttarakhand", "Himachal Pradesh", "Goa", "Chandigarh",
  ];
  const CITY_TO_STATE = {
    kolkata: "West Bengal", mumbai: "Maharashtra", pune: "Maharashtra", nagpur: "Maharashtra",
    bengaluru: "Karnataka", bangalore: "Karnataka", hyderabad: "Telangana",
    chennai: "Tamil Nadu", coimbatore: "Tamil Nadu", delhi: "Delhi", "new delhi": "Delhi",
    noida: "Uttar Pradesh", lucknow: "Uttar Pradesh", gurugram: "Haryana", gurgaon: "Haryana",
    ahmedabad: "Gujarat", surat: "Gujarat", jaipur: "Rajasthan", kochi: "Kerala",
    indore: "Madhya Pradesh", bhubaneswar: "Odisha", guwahati: "Assam", chandigarh: "Chandigarh",
  };

  function cleanText(s) {
    return String(s || "")
      .replace(/\u2014/g, " - ")
      .replace(/\u2013/g, "-")
      .replace(/[\u2756\u25cf\u2022\uf0b7\u25aa]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function splitSections(rawText) {
    const lines = rawText.split("\n").map((l) => l.trim()).filter(Boolean);
    const headingRe = /^(skills?|technical skills?|core skills?|experience|work experience|internships?|education|projects?|technical projects?|academic projects?|research and academic projects?|research projects?|extracurricular(?: activities)?|activities|achievements?|certifications?|summary|profile|about)\s*:?$/i;
    const sections = { header: [] };
    let current = "header";
    for (const line of lines) {
      const cleaned = cleanText(line);
      if (cleaned.length <= 42 && headingRe.test(cleaned)) {
        const low = cleaned.toLowerCase();
        if (/skill/.test(low)) current = "skills";
        else if (/experience|internship/.test(low)) current = "experience";
        else if (/education/.test(low)) current = "education";
        else if (/research/.test(low)) current = "research_projects";
        else if (/project/.test(low)) current = "technical_projects";
        else if (/extracurricular|activities|achievement/.test(low)) current = "extracurriculars";
        else if (/certification/.test(low)) current = "certifications";
        else if (/summary|profile|about/.test(low)) current = "summary";
        if (!sections[current]) sections[current] = [];
        continue;
      }
      if (!sections[current]) sections[current] = [];
      sections[current].push(cleaned);
    }
    return sections;
  }

  function parseCvText(rawText) {
    const text = rawText.replace(/\r/g, "");
    const lines = text.split("\n").map(cleanText).filter(Boolean);
    const sections = splitSections(text);
    const out = {};

    // Email
    const emailMatch = text.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
    if (emailMatch) out.email = emailMatch[0];

    // Phone
    const phoneMatch = text.match(/(?:\(\+?\d{1,3}\)|\+\d{1,3})?[\s\-]?(?:[6-9]\d{4}[\s\-]?\d{5}|[6-9]\d{9}|\d{3}[\s\-]\d{3}[\s\-]\d{4})/);
    if (phoneMatch) {
      const digits = phoneMatch[0].replace(/\D/g, "");
      out.phone_full = phoneMatch[0].trim();
      out.phone = digits.length > 10 && digits.startsWith("91") ? digits.slice(-10) : (digits.length === 10 ? digits : phoneMatch[0].trim());
    }

    // URLs
    const liMatch = text.match(/https?:\/\/(?:www\.)?linkedin\.com\/in\/[A-Za-z0-9\-_%]+\/?/i);
    if (liMatch) out.linkedin = liMatch[0];
    const ghMatch = text.match(/https?:\/\/(?:www\.)?github\.com\/[A-Za-z0-9\-_.]+\/?/i);
    if (ghMatch) out.github = ghMatch[0];
    const otherUrls = (text.match(/https?:\/\/[^\s|,)>"']+/gi) || []).filter(
      (u) => !/linkedin\.com|github\.com/i.test(u)
    );
    if (otherUrls.length) out.portfolio = otherUrls[0];

    // Name (first clean line in top 5 lines with 2-4 alpha words, no contact info)
    for (const line of lines.slice(0, 6)) {
      if (/@|http|\d{5}|resume|curriculum|vitae/i.test(line)) continue;
      const words = line.split(/\s+/).filter(Boolean);
      if (words.length >= 2 && words.length <= 4 && words.every((w) => /^[A-Za-z][A-Za-z.'\-]*$/.test(w))) {
        const titled = words.map((w) => w === w.toUpperCase() ? w[0] + w.slice(1).toLowerCase() : w).join(" ");
        out.full_name = titled;
        out.first_name = titled.split(" ")[0];
        out.last_name = titled.split(" ").slice(1).join(" ");
        break;
      }
    }

    // Location / City / State / Country
    const lowAll = text.toLowerCase();
    for (const [city, state] of Object.entries(CITY_TO_STATE)) {
      const re = new RegExp(`\\b${city}\\b`, "i");
      if (re.test(text)) {
        const cityCap = city.split(" ").map((w) => w[0].toUpperCase() + w.slice(1)).join(" ");
        out.city = cityCap;
        out.state = state;
        out.country = "India";
        out.location = `${cityCap}, ${state}, India`;
        break;
      }
    }
    if (!out.state) {
      for (const st of KNOWN_STATES) {
        if (new RegExp(`\\b${st}\\b`, "i").test(text)) {
          out.state = st;
          out.country = "India";
          break;
        }
      }
    }

    // Education
    const eduLines = sections.education || [];
    const eduText = eduLines.join("\n");
    const cgpaMatch = (eduText || text).match(/CGPA\s*:?\s*(\d(?:\.\d{1,2})?)/i) || (eduText || text).match(/GPA\s*:?\s*(\d(?:\.\d{1,2})?)/i);
    if (cgpaMatch) out.cgpa = cgpaMatch[1];

    const gradMatch4 = eduText.match(/\b(202[0-9]|203[0-2])\b/g);
    const gradMatch2 = eduText.match(/[’'`]\s*(2[0-9]|3[0-2])\b/g);
    const years = [];
    if (gradMatch4) years.push(...gradMatch4.map(Number));
    if (gradMatch2) years.push(...gradMatch2.map((y) => 2000 + Number(y.replace(/\D/g, ""))));
    if (years.length) out.graduation_year = String(Math.max(...years));

    for (const line of eduLines) {
      if (/\b(xii|12th|hsc|higher secondary)\b/i.test(line)) {
        out.class_12 = line;
        const pct = line.match(/(\d{2,3}(?:\.\d+)?)\s*%/);
        if (pct) out.class_12_percent = `${pct[1]}%`;
      } else if (/\b(x\b|10th|ssc|matric)\b/i.test(line) && !/xii/i.test(line)) {
        out.class_10 = line;
        const pct = line.match(/(\d{2,3}(?:\.\d+)?)\s*%/);
        if (pct) out.class_10_percent = `${pct[1]}%`;
      } else if (!out.degree && /(engineering|b\.?\s*tech|b\.?\s*e\.?|b\.?\s*sc|bca|mca|m\.?\s*tech|mba|b\.?\s*com|b\.?\s*a\.?|computer science|information technology)/i.test(line)) {
        out.degree = line;
        const parts = line.split(/[|,]/).map((s) => s.trim());
        const uniPart = parts.find((p) => /university|institute|college|school/i.test(p));
        if (uniPart) out.university = uniPart;
      }
    }

    // Skills
    const skillLines = sections.skills || [];
    const allSkillVals = [];
    for (const line of skillLines) {
      const m = line.match(/^([^:]{2,35}):\s*(.+)$/);
      if (m) {
        const lbl = m[1].toLowerCase();
        const val = m[2].replace(/\.$/, "").trim();
        allSkillVals.push(val);
        if (/^languages?$/.test(lbl)) out.languages_programming = val;
        else if (/web|frontend|backend|framework/.test(lbl)) out.web_skills = val;
        else if (/database|sql|connectivity/.test(lbl)) out.databases = val;
        else if (/research|focus|domain/.test(lbl)) out.research_focus = val;
        else if (/tool|platform/.test(lbl)) out.tools_platforms = val;
        else if (/hr|recruit|ops|operation/.test(lbl)) out.hr_platforms = val;
      } else {
        allSkillVals.push(line);
      }
    }
    if (allSkillVals.length) {
      const flat = allSkillVals.join(", ").replace(/,\s*,/g, ",").replace(/\.$/, "");
      out.all_skills = flat;
      out.primary_skills = flat.split(",").map((s) => s.trim()).filter(Boolean).slice(0, 7).join(", ");
    }

    // Experience summary & current company/title
    const expLines = sections.experience || [];
    if (expLines.length) {
      out.experience_summary = expLines.join(" ").slice(0, 1200);
      // Parse entries containing `|` and date/Present
      const entryLines = expLines.filter((l) => /\|/.test(l) && /(20\d{2}|present|current)/i.test(l));
      const pick = entryLines.find((l) => /present|current/i.test(l)) || entryLines[0];
      if (pick) {
        const parts = pick.split("|").map((s) => s.trim());
        if (parts[0]) out.current_title = parts[0];
        if (parts[1]) {
          out.current_company = parts[1].replace(/\([^)]*\)/g, "").trim();
          const dur = pick.match(/\(([^)]*(?:20\d{2}|present)[^)]*)\)/i);
          if (dur) out.current_duration = dur[1].trim();
        }
      }
      if (entryLines[0]) out.experience_1 = entryLines[0];
      if (entryLines[1]) out.experience_2 = entryLines[1];
    }

    // HR platforms mentioned anywhere in CV
    if (!out.hr_platforms) {
      const hrTools = ["Zoho Recruit", "Beeline", "SAP Fieldglass", "Workday", "Keka", "Greenhouse", "Lever", "SmartRecruiters", "Darwinbox", "BambooHR", "Naukri"]
        .filter((tool) => new RegExp(`\\b${tool.replace(/\s+/g, "\\s+")}\\b`, "i").test(text));
      if (hrTools.length) out.hr_platforms = hrTools.join(", ");
    }

    // Projects & Extracurriculars
    if (sections.research_projects?.length) out.research_projects = sections.research_projects.join(" ").slice(0, 900);
    if (sections.technical_projects?.length) out.technical_projects = sections.technical_projects.join(" ").slice(0, 900);
    if (sections.extracurriculars?.length) out.extracurriculars = sections.extracurriculars.join(" ").slice(0, 500);

    // Auto-build short bio
    if (sections.summary?.length) {
      out.short_bio = sections.summary.join(" ").slice(0, 450);
    } else if (out.full_name || out.degree) {
      const bioParts = [];
      if (out.degree) bioParts.push(`Background in ${out.degree}`);
      if (out.current_title && out.current_company) bioParts.push(`currently ${out.current_title} at ${out.current_company}`);
      let bio = bioParts.length ? `${bioParts.join(", ")}.` : "";
      if (out.primary_skills) bio += ` Skilled in ${out.primary_skills}.`;
      if (bio.trim()) out.short_bio = bio.trim();
    }

    // Always store raw CV text snippet for smart tailored cover letters
    out.raw_cv_text = text.slice(0, 6000);
    void lowAll;
    return out;
  }

  global.JOB_AUTOFILL_CV_PARSER = { extractCvFileText, parseCvText };
})(typeof window !== "undefined" ? window : globalThis);
