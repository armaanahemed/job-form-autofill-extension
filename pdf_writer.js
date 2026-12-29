// Pure-JS, zero-dependency, offline A4 PDF 1.4 generator for tailored 1-page cover letters.
// Uses PDF Standard Type 1 fonts (Helvetica / Helvetica-Bold) with exact AFM glyph widths,
// Slate Navy executive styling, clickable URI/mailto link annotations, and automatic 1-page fit.
// 100% MV3 CSP safe (no eval, no inline scripts, no external servers or CDNs).
(function (global) {
  // Exact Adobe Font Metrics (AFM) widths (in 1/1000 em) for ASCII 32..126
  const HELV_WIDTHS = [
    278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278,
    556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
    1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778,
    667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
    333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556,
    556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
  ];
  const HELV_BOLD_WIDTHS = [
    278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278,
    556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611,
    975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778,
    667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556,
    333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611,
    611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584,
  ];

  function toPdfSafeAscii(text) {
    return String(text || "")
      .replace(/\u2014/g, " - ")
      .replace(/\u2013/g, "-")
      .replace(/[\u2018\u2019\u02bc]/g, "'")
      .replace(/[\u201c\u201d]/g, '"')
      .replace(/\u2026/g, "...")
      .replace(/\u00a0/g, " ")
      .replace(/\u20b9/g, "Rs. ")
      .replace(/[\x7f\u2756\u25cf\u2022\uf0b7\u25aa]/g, "-")
      .replace(/[^\x20-\x7e\n]/g, "")
      .replace(/[ \t]+/g, " ");
  }

  function escPdfStr(text) {
    return String(text || "")
      .replace(/\\/g, "\\\\")
      .replace(/\(/g, "\\(")
      .replace(/\)/g, "\\)");
  }

  function measureText(text, fontSize, isBold) {
    const widths = isBold ? HELV_BOLD_WIDTHS : HELV_WIDTHS;
    let total = 0;
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i);
      const w = code >= 32 && code <= 126 ? widths[code - 32] : 556;
      total += w;
    }
    return (total / 1000) * fontSize;
  }

  function wrapLines(text, maxWidth, fontSize, isBold) {
    const clean = toPdfSafeAscii(text).trim();
    if (!clean) return [];
    const words = clean.split(/\s+/);
    const lines = [];
    let current = "";
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (measureText(candidate, fontSize, isBold) <= maxWidth) {
        current = candidate;
      } else {
        if (current) lines.push(current);
        // Break very long single tokens (e.g. URLs) if needed
        if (measureText(word, fontSize, isBold) > maxWidth) {
          let chunk = "";
          for (let i = 0; i < word.length; i++) {
            const next = chunk + word[i];
            if (chunk && measureText(next, fontSize, isBold) > maxWidth) {
              lines.push(chunk);
              chunk = word[i];
            } else {
              chunk = next;
            }
          }
          current = chunk;
        } else {
          current = word;
        }
      }
    }
    if (current) lines.push(current);
    return lines;
  }

  function layoutCoverLetter(data, scale) {
    const PAGE_W = 595.28; // A4 width (pt)
    const PAGE_H = 841.89; // A4 height (pt)
    const MARGIN_X = 56;
    const CONTENT_W = PAGE_W - MARGIN_X * 2;
    const TOP_Y = 788;
    const BOTTOM_LIMIT = 46;

    const fsName = 16.5 * scale;
    const fsContact = 8.4 * scale;
    const fsBody = 9.6 * scale;
    const fsBullet = 9.25 * scale;
    const fsSignName = 9.8 * scale;

    const lhContact = 11.8 * scale;
    const lhBody = 13.7 * scale;
    const lhBullet = 12.9 * scale;

    const ops = [];
    const annots = [];

    const rgbFill = (r, g, b) => ops.push(`${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)} rg`);
    const rgbStroke = (r, g, b) => ops.push(`${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)} RG`);
    const drawText = (txt, x, y, fontSize, isBold, color) => {
      rgbFill(color[0], color[1], color[2]);
      ops.push("BT");
      ops.push(`/${isBold ? "F2" : "F1"} ${fontSize.toFixed(2)} Tf`);
      ops.push(`1 0 0 1 ${x.toFixed(2)} ${y.toFixed(2)} Tm`);
      ops.push(`(${escPdfStr(txt)}) Tj`);
      ops.push("ET");
    };
    const drawInlineSegments = (segments, startX, y, fontSize) => {
      let cx = startX;
      for (const seg of segments) {
        const safe = toPdfSafeAscii(seg.text);
        if (!safe) continue;
        drawText(safe, cx, y, fontSize, Boolean(seg.bold), seg.color);
        const w = measureText(safe, fontSize, Boolean(seg.bold));
        if (seg.href) {
          annots.push({
            rect: [cx, y - fontSize * 0.2, cx + w, y + fontSize * 0.85],
            uri: seg.href,
          });
        }
        cx += w;
      }
    };

    const NAVY = [0.173, 0.243, 0.314];    // #2c3e50
    const BODY = [0.122, 0.161, 0.216];    // #1f2937
    const MUTED = [0.294, 0.333, 0.388];   // #4b5563
    const BLUE = [0.145, 0.388, 0.922];    // #2563eb

    let y = TOP_Y;

    // 1. Header Name
    drawText(toPdfSafeAscii(data.fullName || "Candidate").toUpperCase(), MARGIN_X, y, fsName, true, NAVY);
    y -= 15.5 * scale;

    // 2. Contact Line 1 (Location | Phone | email)
    const c1 = [];
    if (data.location) c1.push({ text: data.location, color: MUTED });
    if (data.phone) {
      if (c1.length) c1.push({ text: " | ", color: MUTED });
      c1.push({ text: data.phone, color: MUTED });
    }
    if (data.email) {
      if (c1.length) c1.push({ text: " | ", color: MUTED });
      c1.push({ text: data.email, color: BLUE, href: `mailto:${data.email}` });
    }
    if (c1.length) {
      drawInlineSegments(c1, MARGIN_X, y, fsContact);
      y -= lhContact;
    }

    // 3. Contact Line 2 (GitHub | LinkedIn)
    const c2 = [];
    if (data.github) {
      c2.push({ text: "GitHub: ", color: MUTED });
      c2.push({ text: data.github, color: BLUE, href: data.github });
    }
    if (data.linkedin) {
      if (c2.length) c2.push({ text: " | ", color: MUTED });
      c2.push({ text: "LinkedIn: ", color: MUTED });
      c2.push({ text: data.linkedin, color: BLUE, href: data.linkedin });
    }
    if (c2.length) {
      drawInlineSegments(c2, MARGIN_X, y, fsContact);
      y -= lhContact;
    }

    // 4. Horizontal Divider Rule
    y -= 2 * scale;
    rgbStroke(NAVY[0], NAVY[1], NAVY[2]);
    ops.push(`${(1.2 * scale).toFixed(2)} w`);
    ops.push(`${MARGIN_X.toFixed(2)} ${y.toFixed(2)} m ${(PAGE_W - MARGIN_X).toFixed(2)} ${y.toFixed(2)} l S`);
    y -= 24 * scale;

    // 5. Date
    if (data.dateStr) {
      drawText(toPdfSafeAscii(data.dateStr), MARGIN_X, y, fsBody, false, BODY);
      y -= 21 * scale;
    }

    // 6. Recipient Block
    drawText(toPdfSafeAscii(data.recipient || "Hiring Team"), MARGIN_X, y, fsBody, true, NAVY);
    y -= lhBody;
    if (data.company) {
      drawText(toPdfSafeAscii(data.company), MARGIN_X, y, fsBody, false, BODY);
      y -= lhBody;
    }
    if (data.companyLocation) {
      drawText(toPdfSafeAscii(data.companyLocation), MARGIN_X, y, fsBody, false, BODY);
      y -= lhBody;
    }
    y -= 9 * scale;

    // 7. Subject Line
    const subjLines = wrapLines(`Subject: ${data.subject || ""}`, CONTENT_W, fsBody + 0.2 * scale, true);
    for (const line of subjLines) {
      drawText(line, MARGIN_X, y, fsBody + 0.2 * scale, true, NAVY);
      y -= lhBody;
    }
    y -= 8 * scale;

    // 8. Salutation
    drawText(toPdfSafeAscii(data.salutation || "Dear Hiring Team,"), MARGIN_X, y, fsBody, false, BODY);
    y -= 20 * scale;

    // 9. Body Paragraphs
    for (const para of (data.paragraphs || [])) {
      const lines = wrapLines(para, CONTENT_W, fsBody, false);
      for (const line of lines) {
        drawText(line, MARGIN_X, y, fsBody, false, BODY);
        y -= lhBody;
      }
      y -= 9.5 * scale;
    }

    // 10. Concise Bullet Highlights (hanging indent)
    const bullets = (data.bullets || []).slice(0, 3);
    if (bullets.length) {
      const bulletIndent = MARGIN_X + 12 * scale;
      const textIndent = MARGIN_X + 20 * scale;
      const bulletW = PAGE_W - MARGIN_X - textIndent;
      for (const b of bullets) {
        const fullLine = `${b.label}: ${b.text}`;
        const lines = wrapLines(fullLine, bulletW, fsBullet, false);
        lines.forEach((line, idx) => {
          if (idx === 0) drawText("-", bulletIndent, y, fsBullet, false, BODY);
          drawText(line, textIndent, y, fsBullet, false, BODY);
          y -= lhBullet;
        });
        y -= 3.5 * scale;
      }
      y -= 14 * scale;
    } else {
      y -= 10 * scale;
    }

    // 11. Sign-off
    drawText("Sincerely,", MARGIN_X, y, fsBody, false, BODY);
    y -= 22 * scale;
    drawText(toPdfSafeAscii(data.fullName || "Candidate"), MARGIN_X, y, fsSignName, true, NAVY);
    y -= 12.5 * scale;

    const signParts = [];
    if (data.phone) signParts.push({ text: data.phone, color: MUTED });
    if (data.email) {
      if (signParts.length) signParts.push({ text: " | ", color: MUTED });
      signParts.push({ text: data.email, color: BLUE, href: `mailto:${data.email}` });
    }
    if (signParts.length) {
      drawInlineSegments(signParts, MARGIN_X, y, fsContact);
    }

    return {
      stream: ops.join("\n"),
      annots,
      fits: y >= BOTTOM_LIMIT,
      bottomY: y,
      pageW: PAGE_W,
      pageH: PAGE_H,
    };
  }

  function buildCoverLetterPdfBytes(data) {
    // Auto-scale slightly so the letter always stays strictly on 1 single A4 page
    let layout = null;
    for (const scale of [1.0, 0.95, 0.9, 0.85, 0.8, 0.75]) {
      layout = layoutCoverLetter(data, scale);
      if (layout.fits) break;
    }

    const encoder = new TextEncoder();
    const parts = [];
    let byteOffset = 0;
    const offsets = [0]; // obj 0 placeholder

    const pushRaw = (str) => {
      const bytes = encoder.encode(str);
      parts.push(bytes);
      byteOffset += bytes.length;
    };
    const pushObj = (id, body) => {
      offsets[id] = byteOffset;
      pushRaw(`${id} 0 obj\n${body}\nendobj\n`);
    };

    pushRaw("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n".replace(/\xE2\xE3\xCF\xD3/, "JAF1"));

    // Build annotation objects starting at obj 6
    const annotIds = [];
    let nextId = 6;
    const annotDefs = [];
    for (const a of layout.annots) {
      const id = nextId++;
      annotIds.push(id);
      const r = a.rect.map((v) => v.toFixed(2)).join(" ");
      annotDefs.push({
        id,
        body: `<< /Type /Annot /Subtype /Link /Rect [${r}] /Border [0 0 0] /A << /S /URI /URI (${escPdfStr(toPdfSafeAscii(a.uri))}) >> >>`,
      });
    }

    // Standard PDF objects
    pushObj(1, "<< /Type /Catalog /Pages 2 0 R >>");
    pushObj(2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>");
    const annotRef = annotIds.length ? ` /Annots [${annotIds.map((id) => `${id} 0 R`).join(" ")}]` : "";
    pushObj(
      3,
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${layout.pageW.toFixed(2)} ${layout.pageH.toFixed(2)}] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >>${annotRef} /Contents ${nextId} 0 R >>`
    );
    pushObj(4, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
    pushObj(5, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>");

    for (const ad of annotDefs) {
      pushObj(ad.id, ad.body);
    }

    const contentId = nextId;
    const streamBytes = encoder.encode(layout.stream);
    offsets[contentId] = byteOffset;
    pushRaw(`${contentId} 0 obj\n<< /Length ${streamBytes.length} >>\nstream\n`);
    parts.push(streamBytes);
    byteOffset += streamBytes.length;
    pushRaw("\nendstream\nendobj\n");

    const totalObjs = contentId + 1;
    const xrefOffset = byteOffset;
    let xref = `xref\n0 ${totalObjs}\n0000000000 65535 f \n`;
    for (let i = 1; i < totalObjs; i++) {
      xref += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
    }
    pushRaw(xref);
    pushRaw(`trailer\n<< /Size ${totalObjs} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`);

    const combined = new Uint8Array(byteOffset);
    let pos = 0;
    for (const p of parts) {
      combined.set(p, pos);
      pos += p.length;
    }
    return combined;
  }

  function makeSafeFilename(company, role, fullName) {
    const clean = (s) => String(s || "").replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 32);
    const parts = ["Cover_Letter", clean(fullName), clean(company), clean(role)].filter(Boolean);
    return `${parts.join("_")}.pdf`;
  }

  function downloadCoverLetterPdf(data) {
    const bytes = buildCoverLetterPdfBytes(data);
    const blob = new Blob([bytes], { type: "application/pdf" });
    const filename = makeSafeFilename(data.company, data.role, data.fullName);
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    return filename;
  }

  global.JOB_AUTOFILL_PDF_WRITER = { buildCoverLetterPdfBytes, downloadCoverLetterPdf, makeSafeFilename };
})(typeof window !== "undefined" ? window : globalThis);
