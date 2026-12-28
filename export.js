// Builds searchable PDF, Word and Excel files in the browser.
const Export = (() => {
  const enc = new TextEncoder(), x = s => String(s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const u16 = s => { let o = ''; for (let i = 0; i < s.length; i++) o += s.charCodeAt(i).toString(16).padStart(4, '0'); return o; };

  const bytes = b => Uint8Array.from(atob(b), c => c.charCodeAt(0));
  // pages: [{jpg: Uint8Array, w, h, ocr, size}] with size the long side in points.
  // Text standing upright gets lost, falls apart into single characters or comes out in the wrong order in many PDF readers. On such a page the hidden text lies flat instead, one row after another in reading order.
  function rows(L, w, h) {
    if (L.filter(l => l.t.length > 1 && l.b[3] - l.b[1] > (l.b[2] - l.b[0]) * 2).length * 2 <= L.length) return L; const n = L.length, step = h * 0.9 / Math.max(n, 12);
    return L.map((l, i) => { const s = Math.min(step * 0.6, h * 0.016, w * 0.88 / l.t.length), y = h * 0.05 + i * step; return { ...l, b: [w * 0.06, y, w * 0.06 + s * l.t.length, y + s] }; });
  }
  // Reading apps pause wherever the text in a PDF changes line. So a sentence that wraps is kept in one piece, on the line that holds most of it, and lines change only after a sentence or a paragraph.
  function whole(L) {
    const out = [], G = []; L.forEach((l, i) => { if (i && l.p !== undefined && l.p === L[i - 1].p) G[G.length - 1].push(l); else G.push([l]); });
    for (const g of G) {
      if (g.length < 2) { out.push(...g); continue; } const T = g.map(() => ''), S = [[]]; g.forEach((l, k) => { const C = [...l.t]; if (k && /[A-Za-z,;]$/.test(g[k - 1].t) && /^[A-Za-z]/.test(l.t)) C.unshift(' '); C.forEach((c, i) => { S[S.length - 1].push([c, k]); const n = C[i + 1] ?? g[k + 1]?.t[0] ?? ''; if (/[。！？!?」』）)]/.test(c) && /[。！？!?][」』）)]*$/.test(S[S.length - 1].slice(-4).map(q => q[0]).join('')) && !/[。！？!?」』）)]/.test(n)) S.push([]); }); });
      for (const q of S) { if (!q.length) continue; const n = {}; let best = q[0][1]; for (const [, k] of q) { n[k] = (n[k] || 0) + 1; if (n[k] > (n[best] || 0)) best = k; } T[best] += q.map(e => e[0]).join(''); }
      g.forEach((l, k) => { if (T[k].trim()) out.push({ ...l, t: T[k].trim() }); });
    } return out;
  }
  function pdf(pages, title) {
    const out = [], at = []; let pos = 0; const put = b => { if (typeof b === 'string') b = enc.encode(b); out.push(b); pos += b.length; };
    const obj = (n, head, data) => { at[n] = pos; put(`${n} 0 obj\n`); if (data) { if (typeof data === 'string') data = enc.encode(data); put(`<<${head}/Length ${data.length}>>\nstream\n`); put(data); put('\nendstream'); } else put(head); put('\nendobj\n'); };
    put('%PDF-1.5\n'); put(new Uint8Array([37, 226, 227, 207, 211, 10]));
    const kid = i => 10 + i * 3;
    obj(1, '<</Type/Catalog/Pages 2 0 R>>'); obj(2, `<</Type/Pages/Count ${pages.length}/Kids[${pages.map((_, i) => kid(i) + ' 0 R').join(' ')}]>>`);
    // The invisible text layer uses a tiny embedded font with one blank glyph, so any reader can search and copy it.
    obj(3, '<</Type/Font/Subtype/Type0/BaseFont/Blank/Encoding/Identity-H/DescendantFonts[4 0 R]/ToUnicode 6 0 R>>');
    obj(4, '<</Type/Font/Subtype/CIDFontType2/BaseFont/Blank/CIDSystemInfo<</Registry(Adobe)/Ordering(Identity)/Supplement 0>>/DW 1000/CIDToGIDMap 9 0 R/FontDescriptor 5 0 R>>');
    obj(5, '<</Type/FontDescriptor/FontName/Blank/Flags 5/FontBBox[0 -200 1000 800]/ItalicAngle 0/Ascent 800/Descent -200/CapHeight 800/StemV 80/FontFile2 8 0 R>>');
    const FONT = bytes('AAEAAAAGAEAAAgAgZ2x5ZgAAAAAAAABsAAAABGhlYWRi/0M9AAAAcAAAADZoaGVhBwoDIwAAAKgAAAAkaG10eAfQAAAAAADMAAAACGxvY2EAAAAAAAAA1AAAAAZtYXhwAAMAAQAAANwAAAAgAAAAAAABAAAAAQAAU3aNmF8PPPUAAwPoAAAAAAAAAAAAAAAAAAAAAAAA/zgD6AMgAAAACAACAAAAAAAAAAEAAAMg/zgAAAPoAAAAAAPoAAEAAAAAAAAAAAAAAAAAAAACA+gAAAPoAAAAAAAAAAAAAAABAAAAAgAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAA'), GID = bytes('eNrtwgEJAAAAAqD6fzpoh2gaAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgBsA/wAQ'); obj(8, `/Length1 ${FONT.length}`, FONT); obj(9, '/Filter/FlateDecode', GID);
    let r = ''; for (let k = 0; k < 256; k += 64) { r += '64 beginbfrange\n'; for (let i = k; i < k + 64; i++) { const q = i.toString(16).padStart(2, '0'); r += `<${q}00><${q}ff><${q}00>\n`; } r += 'endbfrange\n'; }
    obj(6, '', `/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo<</Registry(Adobe)/Ordering(UCS)/Supplement 0>>def\n/CMapName/Adobe-Identity-UCS def\n/CMapType 2 def\n1 begincodespacerange\n<0000><ffff>\nendcodespacerange\n${r}endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend`);
    obj(7, `<</Title<feff${u16(title || '')}>/Producer(Scanner app)>>`);
    pages.forEach((p, i) => {
      const n = kid(i), k = (p.size || 842) / Math.max(p.w, p.h), W = p.w * k, H = p.h * k, f = v => v.toFixed(2); let c = `q ${f(W)} 0 0 ${f(H)} 0 0 cm /I Do Q\nBT 3 Tr\n`;
      const o = p.ocr; let L = o?.lines; if (!L?.length && o?.text) { const t = o.text.split('\n').filter(s => s.trim()), h = p.h * 0.9 / Math.max(t.length, 30); L = t.map((s, j) => ({ t: s, b: [p.w * 0.06, p.h * 0.05 + j * h, p.w * 0.94, p.h * 0.05 + (j + 0.8) * h] })); }
      const q = o?.w ? p.w / o.w : 1;
      for (const l of rows(whole(L || []), p.w / q, p.h / q)) { const [a, b, d, e] = l.b.map(v => v * q * k), len = l.t.length, up = e - b > (d - a) * 2 && len > 1; if (up) { const s = Math.max(1, Math.min(d - a, (e - b) / len * 1.6)); c += `/F ${f(s)} Tf ${f((e - b) / (len * s) * 100)} Tz 0 -1 1 0 ${f(a + s * 0.12)} ${f(H - b)} Tm <${u16(l.t)}> Tj\n`; } else { const s = Math.max(1, Math.min(e - b, (d - a) / len * (/[^\x00-\xff]/.test(l.t) ? 1.6 : 4))); c += `/F ${f(s)} Tf ${f((d - a) / (len * s) * 100)} Tz 1 0 0 1 ${f(a)} ${f(H - e + s * 0.12)} Tm <${u16(l.t)}> Tj\n`; } }
      obj(n, `<</Type/Page/Parent 2 0 R/MediaBox[0 0 ${f(W)} ${f(H)}]/Contents ${n + 1} 0 R/Resources<</Font<</F 3 0 R>>/XObject<</I ${n + 2} 0 R>>>>>>`); obj(n + 1, '', c + 'ET');
      obj(n + 2, `/Type/XObject/Subtype/Image/Width ${p.w}/Height ${p.h}/ColorSpace/DeviceRGB/BitsPerComponent 8/Filter/DCTDecode`, p.jpg);
    });
    const start = pos, N = 10 + pages.length * 3; put(`xref\n0 ${N}\n0000000000 65535 f \n`); for (let i = 1; i < N; i++) put(String(at[i]).padStart(10, '0') + ' 00000 n \n'); put(`trailer\n<</Size ${N}/Root 1 0 R/Info 7 0 R>>\nstartxref\n${start}\n%%EOF`);
    return new Blob(out, { type: 'application/pdf' });
  }
  const X = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>', T = 'http://schemas.openxmlformats.org/', rel = r => `${X}<Relationships xmlns="${T}package/2006/relationships">${r}</Relationships>`, types = t => `${X}<Types xmlns="${T}package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${t}</Types>`;
  const zip = f => { const z = new JSZip(); for (const k in f) z.file(k, f[k]); return z.generateAsync({ type: 'blob', compression: 'DEFLATE' }); };
  const docx = texts => zip({
    '[Content_Types].xml': types('<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'),
    '_rels/.rels': rel(`<Relationship Id="r1" Type="${T}officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>`),
    'word/document.xml': `${X}<w:document xmlns:w="${T}wordprocessingml/2006/main"><w:body>${texts.map((t, i) => (i ? '<w:p><w:r><w:br w:type="page"/></w:r></w:p>' : '') + t.split('\n').map(l => `<w:p><w:r><w:rPr><w:rFonts w:ascii="Yu Gothic" w:hAnsi="Yu Gothic" w:eastAsia="Yu Gothic"/><w:sz w:val="21"/></w:rPr><w:t xml:space="preserve">${x(l)}</w:t></w:r></w:p>`).join('')).join('')}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="567" w:footer="567" w:gutter="0"/></w:sectPr></w:body></w:document>`
  });
  function xlsx(sheets) {
    const col = i => { let s = ''; for (i++; i; i = (i - 1) / 26 | 0) s = String.fromCharCode(65 + (i - 1) % 26) + s; return s; };
    const cell = (v, r, c) => { const q = v.replace(/[,，]/g, ''), a = col(c) + r; return /^-?(0|[1-9]\d{0,14})(\.\d+)?$/.test(q) ? `<c r="${a}"><v>${q}</v></c>` : `<c r="${a}" t="inlineStr"><is><t xml:space="preserve">${x(v)}</t></is></c>`; };
    const f = { '[Content_Types].xml': types('<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' + sheets.map((_, i) => `<Override PartName="/xl/worksheets/s${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')),
      '_rels/.rels': rel(`<Relationship Id="r1" Type="${T}officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>`),
      'xl/workbook.xml': `${X}<workbook xmlns="${T}spreadsheetml/2006/main" xmlns:r="${T}officeDocument/2006/relationships"><sheets>${sheets.map((_, i) => `<sheet name="ページ${i + 1}" sheetId="${i + 1}" r:id="s${i + 1}"/>`).join('')}</sheets></workbook>`,
      'xl/_rels/workbook.xml.rels': rel(sheets.map((_, i) => `<Relationship Id="s${i + 1}" Type="${T}officeDocument/2006/relationships/worksheet" Target="worksheets/s${i + 1}.xml"/>`).join('')) };
    sheets.forEach((rows, i) => { f[`xl/worksheets/s${i + 1}.xml`] = `${X}<worksheet xmlns="${T}spreadsheetml/2006/main"><cols><col min="1" max="12" width="18" customWidth="1"/></cols><sheetData>${rows.map((r, y) => `<row r="${y + 1}">${r.map((v, c) => cell(String(v ?? ''), y + 1, c)).join('')}</row>`).join('')}</sheetData></worksheet>`; });
    return zip(f);
  }
  return { whole, pdf, docx, xlsx };
})();
