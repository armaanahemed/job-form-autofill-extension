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

  function estimateGlyphWidth(ch, fontSize) {
    if (!ch) return 0;
    if (ch === " ") return fontSize * 0.27;
    if ("ilIj!|.,;:'`".includes(ch)) return fontSize * 0.26;
    if ("frt()[]{}-/\\\"".includes(ch)) return fontSize * 0.34;
    if ("mwMW@%&".includes(ch)) return fontSize * 0.8;
    if (/[A-Z]/.test(ch)) return fontSize * 0.62;
    return fontSize * 0.5;
  }

  function estimateTextWidth(text, fontSize) {
    let w = 0;
    for (let i = 0; i < text.length; i++) w += estimateGlyphWidth(text[i], fontSize);
    return w;
  }

  function mulPdfMatrix(m1, m2) {
    // PDF row-vector composition: M = M2 * M1
    const [a1, b1, c1, d1, e1, f1] = m1;
    const [a2, b2, c2, d2, e2, f2] = m2;
    return [
      a2 * a1 + b2 * c1,
      a2 * b1 + b2 * d1,
      c2 * a1 + d2 * c1,
      c2 * b1 + d2 * d1,
      e2 * a1 + f2 * c1 + e1,
      e2 * b1 + f2 * d1 + f1,
    ];
  }

  function applyPdfMatrix(m, x, y) {
    return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
  }

  function extractTextFromPdfStream(streamStr, cmaps, activeCmapRef) {
    // Walk the full PDF content stream tracking the graphics state matrix stack (q / Q / cm)
    // and emit positioned text fragments in true PDF page coordinates (higher Y = higher on page).
    // Works for Chrome/Skia (flipped Y, out-of-order layers, per-glyph Td), ReportLab (q cm wrappers),
    // Word, Google Docs, and Canva PDFs.
    const fragments = [];
    const ctmStack = [];
    let ctm = [1, 0, 0, 1, 0, 0];
    let inText = false;
    let curX = 0;
    let curY = 0;
    let lineStartX = 0;
    let tmScaleY = 1;
    let tmScaleX = 1;
    let fontSize = 12;
    let leading = 14.4;
    let currentFont = null;
    let pendingTokens = [];
    let seg = null;
    let lastRunWidth = 0;
    let lastRunChars = 0;

    const scaleX = () => Math.max(0.01, Math.hypot(ctm[0], ctm[1]) * Math.abs(tmScaleX));
    const effFontSize = () => Math.max(1, fontSize * Math.max(0.01, Math.hypot(ctm[2], ctm[3]) * Math.abs(tmScaleY)));

    const startSeg = (x, y) => {
      const [px, py] = applyPdfMatrix(ctm, x, y);
      seg = { x: px, endX: px, y: py, fontSize: effFontSize(), text: "" };
    };
    const flushSeg = () => {
      if (seg && seg.text) {
        const cleaned = seg.text.replace(/[ \t]+/g, " ");
        if (cleaned.trim()) {
          fragments.push({
            x: seg.x,
            endX: Math.max(seg.x, seg.endX),
            y: seg.y,
            fontSize: seg.fontSize || 10,
            text: cleaned,
          });
        }
      }
      seg = null;
      lastRunWidth = 0;
      lastRunChars = 0;
    };
    const appendRun = (txt, localWidthHint) => {
      if (!txt) return;
      if (!seg) startSeg(curX, curY);
      seg.text += txt;
      seg.fontSize = Math.max(seg.fontSize, effFontSize());
      const wLocal = localWidthHint !== undefined ? localWidthHint : estimateTextWidth(txt, fontSize);
      const [pxEnd] = applyPdfMatrix(ctm, curX + wLocal, curY);
      lastRunWidth = wLocal;
      lastRunChars = txt.length;
      seg.endX = Math.max(seg.endX, pxEnd);
    };

    let j = 0;
    const n = streamStr.length;
    while (j < n) {
      const ch = streamStr[j];
      if (/\s/.test(ch)) { j++; continue; }
      if (ch === "%") {
        while (j < n && streamStr[j] !== "\n" && streamStr[j] !== "\r") j++;
        continue;
      }
      if (ch === "(") {
        const lit = parseLiteralAt(streamStr, j);
        if (inText) pendingTokens.push({ kind: "str", val: lit.text });
        j = lit.end;
        continue;
      }
      if (ch === "<" && streamStr[j + 1] !== "<") {
        const endHex = streamStr.indexOf(">", j + 1);
        if (endHex === -1) break;
        if (inText) pendingTokens.push({ kind: "hex", val: streamStr.slice(j + 1, endHex) });
        j = endHex + 1;
        continue;
      }
      if (ch === "<" && streamStr[j + 1] === "<") {
        // Inline dict skip
        let depth = 1;
        j += 2;
        while (j < n && depth > 0) {
          if (streamStr[j] === "<" && streamStr[j + 1] === "<") { depth++; j += 2; }
          else if (streamStr[j] === ">" && streamStr[j + 1] === ">") { depth--; j += 2; }
          else j++;
        }
        continue;
      }
      if (ch === "[") {
        let k = j + 1;
        const arr = [];
        while (k < n && streamStr[k] !== "]") {
          if (/\s/.test(streamStr[k])) { k++; continue; }
          if (streamStr[k] === "(") {
            const lit = parseLiteralAt(streamStr, k);
            if (inText) arr.push({ kind: "str", val: lit.text });
            k = lit.end;
          } else if (streamStr[k] === "<") {
            const endH = streamStr.indexOf(">", k + 1);
            if (endH === -1) break;
            if (inText) arr.push({ kind: "hex", val: streamStr.slice(k + 1, endH) });
            k = endH + 1;
          } else {
            let num = "";
            while (k < n && /[\d.\-+]/.test(streamStr[k])) num += streamStr[k++];
            if (num) { if (inText) arr.push({ kind: "num", val: parseFloat(num) }); }
            else k++;
          }
        }
        if (inText) pendingTokens.push({ kind: "arr", val: arr });
        j = k + 1;
        continue;
      }
      if (ch === "/") {
        let name = "";
        j++;
        while (j < n && !/[\s()<>[\]{}/%]/.test(streamStr[j])) name += streamStr[j++];
        if (inText) pendingTokens.push({ kind: "name", val: name });
        continue;
      }
      let word = "";
      while (j < n && !/[\s()<>[\]{}/%]/.test(streamStr[j])) word += streamStr[j++];
      if (!word) { j++; continue; }

      if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(word)) {
        pendingTokens.push({ kind: "num", val: parseFloat(word) });
        continue;
      }

      if (word === "q") {
        ctmStack.push(ctm.slice());
        pendingTokens = [];
      } else if (word === "Q") {
        if (inText) flushSeg();
        if (ctmStack.length) ctm = ctmStack.pop();
        pendingTokens = [];
      } else if (word === "cm") {
        const nums = pendingTokens.filter((x) => x.kind === "num").map((x) => x.val);
        if (nums.length >= 6) {
          ctm = mulPdfMatrix(ctm, nums.slice(-6));
        }
        pendingTokens = [];
      } else if (word === "BT") {
        inText = true;
        curX = 0;
        curY = 0;
        lineStartX = 0;
        tmScaleX = 1;
        tmScaleY = 1;
        seg = null;
        pendingTokens = [];
      } else if (word === "ET") {
        flushSeg();
        inText = false;
        pendingTokens = [];
      } else if (!inText) {
        pendingTokens = [];
      } else if (word === "Tf") {
        const fontTok = [...pendingTokens].reverse().find((x) => x.kind === "name");
        const sizeTok = [...pendingTokens].reverse().find((x) => x.kind === "num");
        if (fontTok) currentFont = fontTok.val;
        if (sizeTok && Math.abs(sizeTok.val) > 0) fontSize = Math.abs(sizeTok.val);
        pendingTokens = [];
      } else if (word === "TL") {
        const nums = pendingTokens.filter((x) => x.kind === "num").map((x) => x.val);
        if (nums.length >= 1) leading = nums[nums.length - 1];
        pendingTokens = [];
      } else if (word === "Tm") {
        const nums = pendingTokens.filter((x) => x.kind === "num").map((x) => x.val);
        if (nums.length >= 6) {
          flushSeg();
          const m6 = nums.slice(-6);
          tmScaleX = m6[0] || 1;
          tmScaleY = m6[3] || 1;
          curX = m6[4];
          curY = m6[5];
          lineStartX = curX;
          startSeg(curX, curY);
        }
        pendingTokens = [];
      } else if (word === "Td" || word === "TD") {
        const nums = pendingTokens.filter((x) => x.kind === "num").map((x) => x.val);
        if (nums.length >= 2) {
          const tx = nums[nums.length - 2];
          const ty = nums[nums.length - 1];
          if (word === "TD") leading = -ty;
          if (Math.abs(ty) > Math.max(2.5, fontSize * 0.25)) {
            flushSeg();
            curX = lineStartX + tx;
            curY += ty;
            lineStartX = curX;
            startSeg(curX, curY);
          } else {
            // On same baseline: Chrome/Skia emits `advanceWidth 0 Td <xx> Tj` per glyph.
            // Only split into a new fragment when tx clearly exceeds the previous run width.
            const isBigJump = lastRunChars <= 1
              ? tx > fontSize * 1.25
              : tx > Math.max(lastRunWidth + fontSize * 0.25, fontSize * 1.25);
            if (seg && seg.text && isBigJump) {
              const [pxEnd] = applyPdfMatrix(ctm, curX + lastRunWidth, curY);
              seg.endX = Math.max(seg.endX, pxEnd);
              flushSeg();
              curX += tx;
              startSeg(curX, curY);
            } else {
              curX += tx;
              const [pxCur] = applyPdfMatrix(ctm, curX, curY);
              if (seg) seg.endX = Math.max(seg.endX, pxCur);
            }
          }
        }
        pendingTokens = [];
      } else if (word === "T*") {
        flushSeg();
        curX = lineStartX;
        curY -= leading;
        startSeg(curX, curY);
        pendingTokens = [];
      } else if (word === "Tj" || word === "'" || word === '"') {
        if (word === "'" || word === '"') {
          flushSeg();
          curX = lineStartX;
          curY -= leading;
          startSeg(curX, curY);
        }
        const last = pendingTokens[pendingTokens.length - 1];
        const cmap = (currentFont && activeCmapRef[currentFont]) || cmaps.merged;
        let txt = "";
        if (last?.kind === "str") txt = last.val;
        else if (last?.kind === "hex") txt = decodePdfHex(last.val, cmap);
        appendRun(txt);
        pendingTokens = [];
      } else if (word === "TJ") {
        const last = pendingTokens[pendingTokens.length - 1];
        const cmap = (currentFont && activeCmapRef[currentFont]) || cmaps.merged;
        if (last?.kind === "arr") {
          let txt = "";
          let extraW = 0;
          for (const item of last.val) {
            if (item.kind === "str") txt += item.val;
            else if (item.kind === "hex") txt += decodePdfHex(item.val, cmap);
            else if (item.kind === "num") {
              if (item.val < -140) txt += " ";
              extraW += (-item.val / 1000) * fontSize;
            }
          }
          appendRun(txt, estimateTextWidth(txt, fontSize) + Math.max(0, extraW));
        }
        pendingTokens = [];
      } else {
        pendingTokens = [];
      }
    }
    flushSeg();
    void scaleX;

    if (!fragments.length) return "";

    // Group into baseline rows sorted top-to-bottom (higher PDF page Y first)
    fragments.sort((a, b) => (b.y - a.y) || (a.x - b.x));
    const rows = [];
    for (const f of fragments) {
      const lastRow = rows[rows.length - 1];
      const tol = lastRow ? Math.max(2.6, Math.min(lastRow.fontSize, f.fontSize) * 0.35) : 2.6;
      if (lastRow && Math.abs(f.y - lastRow.y) <= tol) {
        lastRow.items.push(f);
        lastRow.fontSize = Math.max(lastRow.fontSize, f.fontSize);
      } else {
        rows.push({ y: f.y, fontSize: f.fontSize, items: [f] });
      }
    }

    // Reconstruct each row left-to-right with gap-aware spacing
    const out = [];
    for (const row of rows) {
      row.items.sort((a, b) => a.x - b.x);
      let line = "";
      let prevEndX = null;
      let prevFontSize = row.fontSize;
      for (const item of row.items) {
        const piece = item.text;
        if (!piece) continue;
        if (!line) {
          line = piece;
        } else {
          const gap = item.x - prevEndX;
          const minFs = Math.min(prevFontSize, item.fontSize);
          const alreadySpaced = /\s$/.test(line) || /^\s/.test(piece);
          const trimmedPiece = piece.trim();
          const isPunct = /^[,.:;!?)]/.test(trimmedPiece);
          const needsSpace = !alreadySpaced && (
            gap > Math.max(1.2, minFs * (isPunct ? 0.38 : 0.14)) ||
            (!isPunct && gap > 0.4 && /[A-Za-z0-9\])]$/.test(line.trim()) && /^[(\[]/.test(trimmedPiece))
          );
          line += (needsSpace ? " " : "") + piece;
        }
        prevEndX = Math.max(prevEndX ?? item.endX, item.endX);
        prevFontSize = item.fontSize;
      }
      const cleaned = line
        .replace(/[ \t]+/g, " ")
        .replace(/\s+([,.:;!?])/g, "$1")
        .trim();
      if (cleaned) out.push(cleaned);
    }
    return out.join("\n");
  }

  function detectStreamFlippedY(streamStr) {
    // Chrome/Skia/WeasyPrint PDFs start page streams with `sx 0 0 -sy tx ty cm`
    const head = streamStr.slice(0, 600);
    const cmRe = /([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+cm/g;
    let m;
    while ((m = cmRe.exec(head)) !== null) {
      if (parseFloat(m[4]) < 0) return true;
    }
    return false;
  }

  async function extractPdfText(arrayBuffer) {
    const bytes = new Uint8Array(arrayBuffer);
    const rawStr = latin1Decoder.decode(bytes);

    // Build map of object_id -> decompressed stream string
    const streamsByObj = new Map();
    const objBodies = new Map();
    const objRe = /(\d+)\s+0\s+obj\b([\s\S]*?)endobj/g;
    let m;
    while ((m = objRe.exec(rawStr)) !== null) {
      const objId = m[1];
      const body = m[2];
      objBodies.set(objId, body);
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
    for (const [objId, body] of objBodies.entries()) {
      const tu = body.match(/\/ToUnicode\s+(\d+)\s+0\s+R/);
      if (tu && cmapsByObj.has(tu[1])) fontToCmap[objId] = cmapsByObj.get(tu[1]);
    }

    // Map Font resource names (e.g., F1) -> ToUnicode CMap when present
    const fontNameToCmap = {};
    const fontDictRe = /\/(F\w*)\s+(\d+)\s+0\s+R/g;
    while ((m = fontDictRe.exec(rawStr)) !== null) {
      if (fontToCmap[m[2]]) fontNameToCmap[m[1]] = fontToCmap[m[2]];
    }

    // Order content streams by /Type /Page /Contents order when available
    const orderedIds = [];
    const seenIds = new Set();
    for (const body of objBodies.values()) {
      if (!/\/Type\s*\/Page\b(?!s)/.test(body)) continue;
      const single = body.match(/\/Contents\s+(\d+)\s+0\s+R/);
      const arr = body.match(/\/Contents\s*\[([^\]]+)\]/);
      const ids = single
        ? [single[1]]
        : (arr ? [...arr[1].matchAll(/(\d+)\s+0\s+R/g)].map((x) => x[1]) : []);
      for (const id of ids) {
        if (!seenIds.has(id) && streamsByObj.has(id)) {
          orderedIds.push(id);
          seenIds.add(id);
        }
      }
    }
    for (const id of streamsByObj.keys()) {
      if (!seenIds.has(id)) orderedIds.push(id);
    }

    const cmaps = { merged: mergedCmap };
    const chunks = [];
    for (const id of orderedIds) {
      const obj = streamsByObj.get(id);
      if (obj && /BT[\s\S]*?ET/.test(obj.text) && !/beginbfchar|beginbfrange/.test(obj.text)) {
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
      .replace(/[\x7f\u2756\u25cf\u2022\uf0b7\u25aa]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function truncateClean(s, maxLen) {
    const str = String(s || "").trim();
    if (str.length <= maxLen) return str;
    const sliced = str.slice(0, maxLen);
    const lastBreak = Math.max(sliced.lastIndexOf(". "), sliced.lastIndexOf("; "), sliced.lastIndexOf(" "));
    const cut = lastBreak > maxLen * 0.6 ? sliced.slice(0, lastBreak) : sliced;
    return cut.replace(/[\s,\-;:|]+$/, "").trim();
  }

  function collapseSpacedLetters(line) {
    const trimmed = String(line || "").trim();
    const tokens = trimmed.split(/\s+/);
    if (tokens.length >= 5 && tokens.every((t) => /^[A-Za-z]$/.test(t))) {
      // Preserve explicit 2+ space word gaps if present
      if (/\s{2,}/.test(trimmed)) {
        return trimmed.split(/\s{2,}/).map((grp) => grp.replace(/\s+/g, "")).join(" ");
      }
      return tokens.join("");
    }
    return trimmed;
  }

  function splitSections(rawText) {
    const lines = rawText.split("\n").map((l) => l.trim()).filter(Boolean);
    const headingRe = /^(?:(?:technical|core|key|hard|soft)\s+)?skills?(?:\s*(?:&|and)\s*tools)?$|^competencies$|^(?:work|professional)\s+experience$|^experience$|^employment(?:\s+history)?$|^internships?$|^(?:academic\s+)?background$|^academics?$|^education$|^(?:technical|key|personal|selected|academic)\s+projects?$|^research\s+(?:and|&)\s+academic\s+projects?$|^research\s+projects?$|^projects?$|^extracurricular(?:\s+activities)?$|^activities$|^leadership$|^achievements?$|^honors?(?:\s*(?:&|and)\s*awards?)?$|^awards?$|^(?:licenses?\s*(?:&|and)\s*)?certifications?$|^courses?$|^(?:professional|career|executive|profile)\s+summary$|^summary$|^profile$|^(?:career\s+)?objective$|^about(?:\s+me)?$/i;
    const sections = { header: [] };
    let current = "header";
    for (const line of lines) {
      const cleaned = cleanText(line).replace(/:\s*$/, "").trim();
      if (cleaned.length <= 46 && headingRe.test(cleaned)) {
        const low = cleaned.toLowerCase();
        if (/skill|competenc/.test(low)) current = "skills";
        else if (/experience|employment|internship/.test(low)) current = "experience";
        else if (/education|academic/.test(low) && !/project/.test(low)) current = "education";
        else if (/research/.test(low)) current = "research_projects";
        else if (/project/.test(low)) current = "technical_projects";
        else if (/extracurricular|activities|achievement|leadership|honor|award/.test(low)) current = "extracurriculars";
        else if (/certification|course/.test(low)) current = "certifications";
        else if (/summary|profile|objective|about/.test(low)) current = "summary";
        if (!sections[current]) sections[current] = [];
        continue;
      }
      if (!sections[current]) sections[current] = [];
      sections[current].push(cleanText(line));
    }
    return sections;
  }

  const NON_NAME_WORDS_RE = /\b(summary|professional|objective|career|executive|profile|skills?|competencies|education|academics?|experience|employment|internships?|projects?|contact|about|resume|curriculum|vitae|cv|achievements?|certifications?|extracurricular|activities|leadership|technical|research|references|declaration|languages?|interests?|hobbies|kolkata|mumbai|delhi|bengaluru|bangalore|hyderabad|chennai|pune|india|west bengal|maharashtra|karnataka|developer|engineer|analyst|manager|designer|intern|recruiter)\b/i;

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

    // Name (search header lines first, never accept section headings or contact info)
    const nameCandidates = sections.header.length ? sections.header.slice(0, 6) : lines.slice(0, 6);
    for (const rawLine of nameCandidates) {
      const line = collapseSpacedLetters(rawLine);
      if (/@|http|\d{5}|[|,;:]/.test(line)) continue;
      if (NON_NAME_WORDS_RE.test(line)) continue;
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

    const DATE_RANGE_RE = /\(?\s*((?:[A-Za-z]{3,9}\s*[’'`]?\s*\d{2,4}|\d{4})\s*-\s*(?:[A-Za-z]{3,9}\s*[’'`]?\s*\d{2,4}|\d{4}|Present|Current))\s*\)?/i;
    for (const line of eduLines) {
      if (/\b(xii|12th|hsc|higher secondary)\b/i.test(line)) {
        out.class_12 = line;
        const pct = line.match(/(\d{2,3}(?:\.\d+)?)\s*%/);
        if (pct) out.class_12_percent = `${pct[1]}%`;
      } else if (/\b(x\b|10th|ssc|matric)\b/i.test(line) && !/xii/i.test(line)) {
        out.class_10 = line;
        const pct = line.match(/(\d{2,3}(?:\.\d+)?)\s*%/);
        if (pct) out.class_10_percent = `${pct[1]}%`;
      } else if (!out.degree && /(engineering|b\.?\s*tech|b\.?\s*e\.?|b\.?\s*sc|bca|mca|m\.?\s*tech|mba|b\.?\s*com|b\.?\s*a\.?|computer science|information technology|machine learning)/i.test(line)) {
        const parts = line.split("|").map((s) => s.trim()).filter(Boolean);
        out.degree = (parts[0] || line).replace(/\s*-\s*CGPA.*$/i, "").trim();
        const durMatch = line.match(DATE_RANGE_RE);
        if (durMatch) out.education_duration = durMatch[1].replace(/\s+/g, " ").trim();
        const uniPart = parts.find((p) => /university|institute|college|school/i.test(p));
        if (uniPart) {
          out.university = uniPart
            .replace(/\s*CGPA\s*:?\s*\d+(?:\.\d+)?\+?/i, "")
            .replace(DATE_RANGE_RE, "")
            .replace(/\s*[-|]\s*$/, "")
            .trim();
        }
      }
    }

    // Skills (supports multi-word category labels up to 55 chars, wrapped continuation lines, and deduplicates cleanly)
    const skillLines = sections.skills || [];
    const skillGroups = [];
    let lastSkillField = null;
    let lastGroup = null;
    const joinWrapped = (prev, next) => {
      const p = String(prev || "").trim();
      const nx = String(next || "").trim();
      if (!p) return nx;
      if (!nx) return p;
      return /,\s*$/.test(p) ? `${p} ${nx}` : `${p} ${nx}`;
    };
    const appendSkill = (field, rawLine) => {
      const lineClean = rawLine.replace(/\.\s*$/, "").trim();
      if (!lineClean) return;
      if (!out[field]) out[field] = lineClean;
      else if (!out[field].toLowerCase().includes(lineClean.replace(/,\s*$/, "").toLowerCase())) {
        out[field] = joinWrapped(out[field], lineClean);
      }
    };
    for (const line of skillLines) {
      const m = line.match(/^([^:]{2,55}):\s*(.+)$/);
      if (m) {
        const lbl = m[1].toLowerCase();
        const val = m[2].replace(/\.\s*$/, "").trim();
        lastGroup = val;
        skillGroups.push(lastGroup);
        if (/\b(languages?|programming|scripting)\b/.test(lbl)) lastSkillField = "languages_programming";
        else if (/\b(web|frontend|backend|framework)\b/.test(lbl)) lastSkillField = "web_skills";
        else if (/\b(databases?|sql|connectivity)\b/.test(lbl)) lastSkillField = "databases";
        else if (/\b(research|focus|domain|idp|ai|ocr)\b/.test(lbl)) lastSkillField = "research_focus";
        else if (/\b(rpa|automation|tools?|platforms?|devops|cloud)\b/.test(lbl)) lastSkillField = "tools_platforms";
        else if (/\b(hr|recruit|ops|operation)\b/.test(lbl)) lastSkillField = "hr_platforms";
        else lastSkillField = null;
        if (lastSkillField) appendSkill(lastSkillField, val);
      } else {
        const val = line.replace(/\.\s*$/, "").trim();
        if (skillGroups.length) {
          skillGroups[skillGroups.length - 1] = joinWrapped(skillGroups[skillGroups.length - 1], val);
        } else {
          skillGroups.push(val);
        }
        if (lastSkillField) appendSkill(lastSkillField, val);
      }
    }
    for (const key of ["languages_programming", "web_skills", "databases", "research_focus", "tools_platforms", "hr_platforms"]) {
      if (out[key]) out[key] = out[key].replace(/[.,]\s*$/, "").replace(/\s+,/g, ",").replace(/\s+/g, " ").trim();
    }
    if (skillGroups.length) {
      const seen = new Set();
      const deduped = [];
      for (const grp of skillGroups) {
        for (const rawItem of grp.split(",")) {
          const item = rawItem.replace(/[.,]\s*$/, "").replace(/\s+/g, " ").trim();
          const key = item.toLowerCase();
          if (item && !seen.has(key)) {
            seen.add(key);
            deduped.push(item);
          }
        }
      }
      out.all_skills = deduped.join(", ");
      out.primary_skills = deduped.slice(0, 7).join(", ");
    }

    // Experience summary & current company/title
    const expLines = sections.experience || [];
    if (expLines.length) {
      out.experience_summary = truncateClean(expLines.join(" ").replace(/\s+/g, " ").trim(), 1200);
      // Parse entries containing `|` and date/Present
      const entryLines = expLines.filter((l) => /\|/.test(l) && /(20\d{2}|present|current)/i.test(l));
      const pick = entryLines.find((l) => /present|current/i.test(l)) || entryLines[0];
      if (pick) {
        const parts = pick.split("|").map((s) => s.trim());
        if (parts[0]) out.current_title = parts[0];
        if (parts[1]) {
          const dur = pick.match(DATE_RANGE_RE);
          if (dur) out.current_duration = dur[1].replace(/\s+/g, " ").trim();
          out.current_company = parts[1]
            .replace(DATE_RANGE_RE, "")
            .replace(/\s*[-|]\s*$/, "")
            .replace(/\s+/g, " ")
            .trim();
        }
      }
      if (entryLines[0]) out.experience_1 = entryLines[0].replace(/(\S)\(/g, "$1 (").replace(/\s+/g, " ").trim();
      if (entryLines[1]) out.experience_2 = entryLines[1].replace(/(\S)\(/g, "$1 (").replace(/\s+/g, " ").trim();
    }

    // HR platforms mentioned in Skills, Experience, or Summary only (avoid false positives from software project descriptions)
    if (!out.hr_platforms) {
      const hrScope = [
        ...(sections.skills || []),
        ...(sections.experience || []),
        ...(sections.summary || []),
      ].join(" ");
      const hrTools = ["Zoho Recruit", "Beeline", "SAP Fieldglass", "Workday", "Keka", "Greenhouse", "Lever", "SmartRecruiters", "Darwinbox", "BambooHR", "Naukri"]
        .filter((tool) => new RegExp(`\\b${tool.replace(/\s+/g, "\\s+")}\\b`, "i").test(hrScope));
      if (hrTools.length) out.hr_platforms = hrTools.join(", ");
    }

    // Projects & Extracurriculars
    if (sections.research_projects?.length) out.research_projects = truncateClean(sections.research_projects.join(" ").replace(/\s+/g, " ").trim(), 1000);
    if (sections.technical_projects?.length) out.technical_projects = truncateClean(sections.technical_projects.join(" ").replace(/\s+/g, " ").trim(), 1200);
    if (sections.extracurriculars?.length) out.extracurriculars = truncateClean(sections.extracurriculars.join(" ").replace(/\s+/g, " ").trim(), 600);

    // Auto-build short bio (prefer actual summary/objective section)
    if (sections.summary?.length) {
      out.short_bio = truncateClean(sections.summary.join(" ").replace(/\s+/g, " ").trim(), 600);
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
