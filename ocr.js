// On-device OCR (Tesseract) plus the rules that read a date, a kind and a title out of the text.
const OCR = (() => {
  const TESS = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/', CORE = 'https://cdn.jsdelivr.net/npm/tesseract.js-core@5.1.1';
  const kept = {}, live = new Map(); let lib, chain = Promise.resolve();
  const script = src => new Promise((ok, no) => { const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = () => no(new Error('文字認識の部品を読み込めませんでした')); document.head.append(s); });
  async function langData(code, note) {
    const r = await fetch('lang/' + code + '.json'); if (!r.ok) throw new Error('辞書データを読み込めませんでした');
    const rd = r.body.getReader(), parts = []; let n = 0; for (;;) { const { done, value } = await rd.read(); if (done) break; parts.push(value); n += value.length; note?.(`文字認識の辞書を読み込み中 ${(n / 1e6).toFixed(1)}MB`); }
    return JSON.parse(await new Blob(parts).text()).join('');
  }
  async function engine(code, note) {
    if (live.has(code)) { const w = live.get(code); live.delete(code); live.set(code, w); return w; }
    // Two readers at most: vertical books need one for the text and one for the page numbers.
    // On a phone while the camera runs, memory is short: only one.
    while (live.size > (lean_ ? 0 : 1)) { const [k, w] = live.entries().next().value; live.delete(k); await w.terminate(); }
    if (!lib) { lib = script(TESS + 'tesseract.min.js'); lib.catch(() => { lib = null; }); } await lib;
    kept[code] ??= await langData(code, note); note?.('文字認識を準備中');
    // The worker's own fetch is answered with the dictionary already in hand, so it never needs the network.
    const src = `const D=${JSON.stringify(kept[code])};const F=self.fetch.bind(self);self.fetch=async(q,o)=>{if(!String(q).startsWith('https://local.invalid'))return F(q,o);const s=atob(D),u=new Uint8Array(s.length);for(let i=0;i<s.length;i++)u[i]=s.charCodeAt(i);return new Response(u)};importScripts(${JSON.stringify(TESS + 'worker.min.js')});`;
    const url = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
    const w = await new Promise((ok, no) => { setTimeout(() => no(new Error('文字認識を開始できませんでした')), 60000); Tesseract.createWorker(code, 1, { workerPath: url, workerBlobURL: false, corePath: CORE, langPath: 'https://local.invalid', cacheMethod: 'none', errorHandler: e => no(new Error('文字認識でエラーが起きました：' + e)) }).then(ok, no); });
    await w.setParameters({ tessedit_pageseg_mode: code === 'jpn_vert' ? '5' : '3', preserve_interword_spaces: '1', user_defined_dpi: '300' });
    live.set(code, w); return w;
  }
  const J = '\\u3000-\\u30ff\\u3400-\\u9fff\\uff00-\\uffef', gap = new RegExp(`(?<=[${J}])[ \\t]+(?=[${J}0-9])|(?<=[0-9])[ \\t]+(?=[${J}])`, 'g');
  const tidy = t => t.replace(gap, '').replace(/[ \t]+/g, ' ').replace(/(\d)[,，] +(?=\d{3})/g, '$1,').trim();
  // Give back the memory of the readers not in use.
  let lean_ = false; const lean = on => { lean_ = !!on; };
  const rest = () => serial(async () => { for (const w of live.values()) await w.terminate(); live.clear(); });
  const serial = f => { const r = chain.then(f); chain = r.catch(() => {}); return r; };

  const pack = data => data.lines.map(l => ({ t: tidy(l.text), b: [l.bbox.x0, l.bbox.y0, l.bbox.x1, l.bbox.y1], c: l.confidence, w: l.words.filter(q => q.text.trim()).map(q => ({ t: q.text, b: [q.bbox.x0, q.bbox.y0, q.bbox.x1, q.bbox.y1] })) })).filter(l => l.t && l.c > 20);
  const meets = (a, b) => Math.min(a.b[3], b.b[3]) - Math.max(a.b[1], b.b[1]) > 0.4 * Math.min(a.b[3] - a.b[1], b.b[3] - b.b[1]) && Math.min(a.b[2], b.b[2]) > Math.max(a.b[0], b.b[0]);
  // Read twice with different layout models. The second reading replaces a line it is surer of and adds lines the first one missed.
  // Japanese goes to the National Diet Library's reader, English to Tesseract, which also steps in if the reader cannot run here.
  // If the whole page went down twice while the reader was at work, this device is too small for it: leave it alone for a day.
  const K = 'readerFell', held = () => { try { return JSON.parse(localStorage[K] || '{}'); } catch { return {}; } }, was = held(), falls = was.on && Date.now() - was.t < 864e5 ? (was.n || 0) + 1 : was.t && Date.now() - was.t < 864e5 ? was.n || 0 : 0;
  let done = false; const fell = () => falls > 1, mark = on => { if (!on) done = true; try { localStorage[K] = JSON.stringify({ on, n: done ? 0 : falls, t: Date.now() }); } catch {} };
  let rw = null, broken = 0, rid = 0; const jobs = new Map();
  const greyOf = c => { const d = c.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, c.width, c.height).data, g = new Uint8Array(c.width * c.height); for (let i = 0; i < g.length; i++) g[i] = d[i * 4]; return g; };
  function ask(canvas, vert, note, boxes, soft) {
    if (!rw) { rw = new Worker('reader.js?v=26', { type: 'module' }); rw.onmessage = e => { const j = jobs.get(e.data.id); if (!j) return; if (e.data.note) return j.note?.(e.data.note); jobs.delete(e.data.id); e.data.error ? j.no(new Error(e.data.error)) : j.ok(e.data.lines); }; rw.onerror = () => { for (const j of jobs.values()) j.no(new Error('reader')); jobs.clear(); rw = null; }; }
    const ink = soft && soft.width === canvas.width && soft.height === canvas.height ? greyOf(soft).buffer : null, id = ++rid, d = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, canvas.width, canvas.height); return new Promise((ok, no) => { jobs.set(id, { ok, no, note }); rw.postMessage({ id, w: canvas.width, h: canvas.height, buf: d.data.buffer, vert, boxes, ink }, ink ? [d.data.buffer, ink] : [d.data.buffer]); });
  }
  // Lines that merely wrap belong to one paragraph, also from the foot of one tier to the head of the next. A new one starts indented, after a line that stops short, or in another size.
  // A full line that breaks off before the end of its sentence goes on in the next one, indented or not, as long as the space between them is the usual one.
  function paragraphs(L) {
    const V = L.filter(l => l.b[3] - l.b[1] > l.b[2] - l.b[0]).length > L.length / 2, B = L.map(l => { const [x0, y0, x1, y1] = l.b, v = V && !(x1 - x0 > (y1 - y0) * 1.2); return v ? { v, a: y0, e: y1, q: -x1, t: x1 - x0 } : { v, a: x0, e: x1, q: y0, t: y1 - y0 }; }), runs = []; let n = 0;
    B.forEach((l, i) => { const p = B[i - 1], R = runs[runs.length - 1]; if (p && p.v === l.v && l.q > p.q && l.q - p.q < Math.max(p.t, l.t) * 4 && Math.min(p.e, l.e) - Math.max(p.a, l.a) > 0 && Math.max(p.t, l.t) < Math.min(p.t, l.t) * 1.45) R.push(i); else runs.push([i]); });
    const on = []; for (const R of runs) { const T = R.map(i => B[i].t).sort((a, b) => a - b)[R.length >> 1], S = R.map(i => B[i].a).sort((a, b) => a - b), a = S[Math.min(S.length - 1, S.length * 0.15 | 0)], end = k => Math.max(...R.slice(Math.max(0, k - 4), k + 5).map(i => B[i].e)); const gaps = R.slice(1).map((i, k) => B[i].q - B[R[k]].q).sort((a, b) => a - b), pitch = gaps[gaps.length >> 1] || 0; for (const [k, i] of R.entries()) { const e = end(k); on[i] = { T, R, near: k > 0 && R.length > 2 && B[i].q - B[R[k - 1]].q < pitch * 1.25, n: R.length, head: B[i].a < a + T * 0.65, full: B[i].e > e - T * 1.7, long: B[i].e - B[i].a > T * 7 }; } }
    L.forEach((l, i) => { const p = on[i - 1], o = on[i], j = i && B[i].v === B[i - 1].v && (p.full && (o.head || (o.near && !/[。．.！？!?」』）)】〕…:：]$/.test(L[i - 1].t))) || (/[、，]$/.test(L[i - 1].t) && !/^[「『]/.test(l.t))) && Math.max(p.T, o.T) < Math.min(p.T, o.T) * 1.25 && (p.n > 2 ? p.long : p.n > 1 && p.long && o.long) && (o.n > 1 || (o.long && p.n > 2)) && !(/[。！？]$/.test(L[i - 1].t) && (B[i - 1].e < B[i].e - o.T || /^[0-9０-９]{1,2}(?![0-9０-９年月日つ人個%％])/.test(l.t))) && !/^(?:[①-⑳・●○◆■□※【〔]|[0-9０-９]{1,2}[.．、)）]|[（(][0-9０-９一二三四五六七八九十]{1,2}[)）])/.test(l.t); if (!j) n++; l.p = n; }); return L;
  }
  const joined = L => { const P = []; L.forEach((l, i) => { if (i && l.p !== undefined && l.p === L[i - 1].p) { const t = P[P.length - 1]; P[P.length - 1] = t + (/[A-Za-z,;]$/.test(t) && /^[A-Za-z]/.test(l.t) ? ' ' : '') + l.t; } else P.push(l.t); }); return P.join('\n'); };
  // An edited text goes back onto the lines of the page, so that the words of a PDF stay where they are printed.
  function spread(L, text) {
    const P = text.split('\n'), G = []; L.forEach((l, i) => { if (i && l.p !== undefined && l.p === L[i - 1].p) G[G.length - 1].push(l); else G.push([l]); }); if (G.length !== P.length) { // Paragraphs were joined, split, added or taken out: what is unchanged before and after stays put, the rest shares the lines in between.
      let a = 0, z = 0; const n = Math.min(G.length, P.length); while (a < n && joined(G[a]) === P[a]) a++; while (z < n - a && joined(G[G.length - 1 - z]) === P[P.length - 1 - z]) z++; if (a === G.length - z) { if (a) a--; else z--; }
      const g = G.slice(a, G.length - z).flat(), C = [...P.slice(a, P.length - z).join('')], all = g.reduce((n, l) => n + l.t.length, 0) || 1; let at = 0, sum = 0; const M = g.map((l, k) => { sum += l.t.length; const e = k === g.length - 1 ? C.length : Math.round(C.length * sum / all), t = C.slice(at, e).join(''); at = e; return { ...l, t }; });
      return [...G.slice(0, a).flat(), ...M, ...G.slice(G.length - z).flat()].filter(l => l.t);
    }
    return G.flatMap((g, i) => { if (joined(g) === P[i]) return g; const C = [...P[i]], all = g.reduce((n, l) => n + l.t.length, 0) || 1; let at = 0, sum = 0; return g.map((l, k) => { sum += l.t.length; const e = k === g.length - 1 ? C.length : Math.round(C.length * sum / all), t = C.slice(at, e).join(''); at = e; return { ...l, t }; }); }).filter(l => l.t);
  }
  async function japanese(canvas, vert, note, soft) {
    const L = []; for (const l of await ask(canvas, vert, note, null, soft)) { const t = tidy(l.t); if (!t || l.c < 35 || (t.length < 3 && l.c < 75) || !/[\p{L}\p{N}]/u.test(t) || /^(.)(?:\s*\1){4,}$/u.test(t)) continue; const p = L[L.length - 1]; if (l.cont && p) { p.c = (p.c * p.t.length + l.c * t.length) / (p.t.length + t.length); p.t += t; p.b = [Math.min(p.b[0], l.b[0]), Math.min(p.b[1], l.b[1]), Math.max(p.b[2], l.b[2]), Math.max(p.b[3], l.b[3])]; } else L.push({ t, b: l.b, c: l.c }); }
    paragraphs(L); const k = L.reduce((n, l) => n + l.t.length, 0); return { lines: L, words: L.map(l => ({ t: l.t, b: l.b })), text: joined(L), conf: k ? L.reduce((n, l) => n + l.c * l.t.length, 0) / k : 0, w: canvas.width, h: canvas.height, by: 'ndl' };
  }
  const read = (canvas, code, note, columns, quick, soft) => serial(async () => {
    if (code !== 'eng' && broken < 2 && !fell()) { mark(1); try { const o = await japanese(canvas, code === 'jpn_vert', note, soft); broken = 0; return o; } catch (e) { broken++; console.warn('reader', e); } finally { mark(0); } }
    const w = await engine(code, note), go = async m => { await w.setParameters({ tessedit_pageseg_mode: m }); return pack((await w.recognize(canvas)).data); };
    note?.('文字を認識中'); let L = await go(code === 'jpn_vert' ? '5' : columns ? '3' : '4');
    if (code !== 'jpn_vert') { for (const n of quick ? [] : await go('6')) { const hit = L.filter(a => meets(a, n)); if (!hit.length) { if (n.c > 60) L.push(n); } else if (hit.length === 1 && n.c > hit[0].c + 1 && n.t.length >= hit[0].t.length * 0.9 && L.filter(a => a === hit[0]).length) L[L.indexOf(hit[0])] = n; } if (!columns) L.sort((a, b) => a.b[1] + a.b[3] - b.b[1] - b.b[3]); await w.setParameters({ tessedit_pageseg_mode: '3' }); }
    const k = L.reduce((n, l) => n + l.t.length, 0), conf = k ? L.reduce((n, l) => n + l.c * l.t.length, 0) / k : 0;
    return { lines: L.map(({ t, b, c }) => ({ t, b, c })), words: L.flatMap(l => l.w), text: L.map(l => l.t).join('\n'), conf, w: canvas.width, h: canvas.height };
  });
  // Small isolated numbers in the top and bottom margins, which a full-page reading often skips.
  function marginBits(c) {
    const out = [], W = c.width, H = c.height, g = c.getContext('2d', { willReadFrequently: true });
    for (const y0 of [Math.round(H * 0.875), Math.round(H * 0.012)]) {
      const h = Math.round(H * 0.113), d = g.getImageData(0, y0, W, h).data, dark = (() => { const n = new Uint32Array(256); let t = 0, k = 0, i = 255; for (let p = 1; p < d.length; p += 4) { n[d[p]]++; t++; } for (; i > 0 && k < t * 0.4; i--) k += n[i]; return Math.max(110, Math.min(195, i * 0.76)); })(), raw = (x, y) => d[(y * W + x) * 4 + 1] < dark, m = Math.round(W * 0.03), rows = [], edge = new Uint8Array(W); // The shadow of the fold runs the whole height: ignore those columns.
      for (let x = m; x < W - m; x++) { let n = 0, run = 0; for (let y = 0; y < h; y++) { run = raw(x, y) ? run + 1 : 0; n = Math.max(n, run); } if (n > h * 0.4) for (let q = -6; q <= 6; q++) edge[x + q] = 1; }
      const ink = (x, y) => !edge[x] && raw(x, y); let r = null;
      for (let y = 0; y < h; y++) { let n = 0; for (let x = m; x < W - m; x++) n += ink(x, y); if (n) { if (r && y - r[1] <= 3) r[1] = y; else rows.push(r = [y, y]); } }
      for (const [a, b] of rows) { const t = b - a + 1; if (t < H * 0.005 || t > H * 0.03) continue; const cs = []; let q = null; for (let x = m; x < W - m; x++) { let n = 0; for (let y = a; y <= b; y++) n += ink(x, y); if (n) { if (q && x - q[1] <= t * 0.8) q[1] = x; else cs.push(q = [x, x]); } }
        for (const [u, v] of cs) if (v - u < t * 5.5 && v - u > t * 0.12) out.push({ x: u, y: y0 + a, w: v - u + 1, h: t, n: cs.length }); }
    } return out.sort((a, b) => Math.min(a.n, 6) - Math.min(b.n, 6)).slice(0, 6); // A page number stands alone; the ends of text columns come in crowds.
  }
  const pageNo = (canvas, code, note) => serial(async () => {
    const bits = marginBits(canvas), out = []; if (!bits.length) return out;
    // Once the Japanese reader is loaded it is the better judge of small digits.
    if (rw && done && broken < 2) try { for (const l of await ask(canvas, false, note, bits.map(b => { const e = b.h * 0.25; return [Math.max(0, b.x - e), Math.max(0, b.y - e), Math.min(canvas.width - 1, b.x + b.w + e), Math.min(canvas.height - 1, b.y + b.h + e)].map(Math.round); }))) { const t = l.t.normalize('NFKC').replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ''); if (/^[1-9]\d{0,3}$/.test(t) && l.c > 60) out.push({ n: +t, q: l.c > 85 ? 0.95 : 0.7 }); } if (out.length) return out; } catch (e) { console.warn('reader', e); }
    const w = await engine(code === 'jpn_vert' ? 'jpn' : code, note);
    await w.setParameters({ tessedit_pageseg_mode: '7', tessedit_char_whitelist: '0123456789' });
    // An unsure reading is tried again at other sizes. Unsure numbers still help, as the check weighs them against their neighbours.
    try { for (const b of bits) { let best = null; for (const px of [48, 36, 64]) { const k = px / b.h, c = document.createElement('canvas'); c.width = b.w * k + 60; c.height = px + 60; const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(canvas, b.x - 2, b.y - 2, b.w + 4, b.h + 4, 28, 28, (b.w + 4) * k, (b.h + 4) * k); const { data } = await w.recognize(c), t = data.text.replace(/\s/g, ''); c.width = c.height = 0; if (/^[1-9]\d{0,3}$/.test(t) && data.confidence > (best?.c ?? 30)) best = { n: +t, c: data.confidence }; if (best?.c > 75) break; } if (best) out.push({ n: best.n, q: best.c > 55 ? 0.95 : 0.7 }); } }
    finally { await w.setParameters({ tessedit_char_whitelist: '', tessedit_pageseg_mode: '3' }); }
    return out;
  });
  function turned(src, deg, max) {
    const k = Math.min(1, max / Math.max(src.width, src.height)), w = src.width * k, h = src.height * k, c = document.createElement('canvas'), side = deg % 180;
    c.width = side ? h : w; c.height = side ? w : h; const g = c.getContext('2d'); g.translate(c.width / 2, c.height / 2); g.rotate(deg * Math.PI / 180); g.drawImage(src, -w / 2, -h / 2, w, h); return c;
  }
  // Read a reduced copy each way up; the way that reads most confidently is upright.
  const upright = (canvas, code, note) => serial(async () => {
    const w = await engine(code, note), res = {};
    const score = async d => { const pic = turned(canvas, d, 1300), { data } = await w.recognize(pic); pic.width = pic.height = 0; let s = 0, n = 0; for (const q of data.words) { const k = q.text.trim().length; if (k && q.confidence > 0) { s += q.confidence * k; n += k; } } return { avg: n ? s / n : 0, sum: s, n }; };
    note?.('文字の向きを確認中'); res[0] = await score(0); if (res[0].n < 4) { /* too little text upright; still try the others */ } else if (res[0].avg > 84) return 0;
    res[180] = await score(180); if (Math.max(res[0].avg, res[180].avg) < 70) { res[90] = await score(90); res[270] = await score(270); }
    let b = 0; for (const d in res) if (res[d].n >= 4 && res[d].avg > res[b].avg) b = +d;
    return b && res[b].avg > res[0].avg + 8 && res[b].sum > res[0].sum * 0.7 ? b : 0;
  });

  // Which way is the page held and how is it written? Decided on one dense patch of print before anything is cut.
  // Returns the clockwise turn that makes it upright, the dictionary that reads it, and how surely.
  const facing = (patch, along, lang, orient, last, note) => serial(async () => {
    const flat = along === 'x', pair = (code, level) => (level ? [0, 180] : [90, 270]).map(d => [d, code]);
    let C = lang === 'auto' ? [...pair(flat ? 'jpn' : 'jpn_vert', true), ...pair(flat ? 'jpn_vert' : 'jpn', false)] : pair(lang, lang === 'jpn_vert' ? !flat : flat);
    const other = pair(lang === 'auto' ? 'eng' : lang, lang === 'auto' ? flat : lang === 'jpn_vert' ? flat : !flat), keep = ([d]) => orient || !d; C = C.filter(keep);
    if (last) C.sort((a, b) => (b[0] === last.deg && b[1] === last.code) - (a[0] === last.deg && a[1] === last.code));
    let best = { avg: 0, deg: 0, code: null }; note?.('文字の向きを確認中');
    for (const L of [C, other.filter(keep)]) { for (const [deg, code] of L) {
      const w = await engine(code, note); await w.setParameters({ tessedit_pageseg_mode: code === 'jpn_vert' ? '5' : '6' }); const pic = turned(patch, deg, 1300), { data } = await w.recognize(pic); pic.width = pic.height = 0; await w.setParameters({ tessedit_pageseg_mode: code === 'jpn_vert' ? '5' : '3' });
      let s = 0, n = 0; for (const q of data.words) { const k = q.text.trim().length; if (k) { s += Math.max(0, q.confidence) * k; n += k; } } const avg = n > 11 ? s / n : 0; best.tried = [...(best.tried || []), [deg, code, Math.round(avg), n]];
      if (avg > best.avg) best = { ...best, avg, deg, code }; if (avg > 64 || (last && avg > 52 && deg === last.deg && code === last.code)) return best; // as the page before, and it reads: held the wrong way, print stays below 35
    } if (best.avg > 68) break; const T = best.tried.map(t => t[2]).sort((a, b) => b - a); if (best.avg > 30 && best.avg > (T[1] || 0) * 1.5) break; } // One way stands out: the others need no further trial.
    return best;
  });

  // Words that share a height form a row; wide gaps between them separate the cells.
  function table(o) {
    if (o.rows) return o.rows; if (!o.words?.length) return o.text.split('\n').map(t => [t]);
    // Follow each row from left to right, so that a slightly sloping sheet keeps its rows together.
    const rows = []; for (const w of o.words.slice().sort((a, b) => a.b[0] - b.b[0])) { const y = (w.b[1] + w.b[3]) / 2, h = w.b[3] - w.b[1]; let r = null; for (const e of rows) { const d = Math.abs(e.y - y); if (d < Math.max(e.h, h) * 0.55 && w.b[0] > e.x - h * 0.5 && !(r && Math.abs(r.y - y) <= d)) r = e; } if (r) { r.w.push(w); r.y = y; r.h = Math.max(h, r.h * 0.5); r.x = w.b[2]; } else rows.push({ y, h, x: w.b[2], w: [w] }); }
    rows.sort((a, b) => a.w[0].b[1] + a.w[0].b[3] - b.w[0].b[1] - b.w[0].b[3]);
    return rows.map(r => { const cells = []; let x = -1e9; for (const w of r.w.sort((a, b) => a.b[0] - b.b[0])) { if (w.b[0] - x > r.h * 1.3) cells.push(w.t); else cells[cells.length - 1] += ' ' + w.t; x = w.b[2]; } return cells.map(tidy); });
  }

  const half = t => t.replace(/[０-９Ａ-Ｚａ-ｚ．／－]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
  const pad = n => String(n).padStart(2, '0');
  function dateOf(text) {
    let best = null; for (const raw of half(text).split('\n')) {
      const s = raw.replace(/\s/g, ''); let y, m, d, k = /(20\d\d)[年\/.\-](\d{1,2})[月\/.\-](\d{1,2})/.exec(s); if (k) [, y, m, d] = k.map(Number);
      else if (k = /(令和|R)(元|\d{1,2})[年.\/](\d{1,2})[月.\/](\d{1,2})/.exec(s)) { y = 2018 + (k[2] === '元' ? 1 : +k[2]); m = +k[3]; d = +k[4]; } else continue;
      if (m < 1 || m > 12 || d < 1 || d > 31) continue; const p = /期限|期日|有効/.test(s) ? 0 : /発行|日付|作成|請求日|領収日/.test(s) ? 2 : 1;
      if (!best || p > best.p) best = { p, v: `${y}-${pad(m)}-${pad(d)}` };
    } return best?.v || '';
  }
  const parseRules = t => t.split('\n').map(l => l.split(/→|=>/)).filter(a => a.length === 2 && a[0].trim() && a[1].trim()).map(([k, f]) => ({ keys: k.split(/[,、]/).map(s => s.trim()).filter(Boolean), folder: f.trim().replace(/^\/+|\/+$/g, '') }));
  function describe(o, rules, kind) {
    const text = half(o?.text || ''), flat = text.replace(/\s/g, ''), R = parseRules(rules); let folder = '', type = '';
    if (kind === 'book') { folder = '本'; } else { const hit = R.map(r => ({ r, i: Math.min(...r.keys.map(k => { const i = flat.indexOf(k); return i < 0 ? 1e9 : i; })) })).filter(e => e.i < 1e9).sort((a, b) => a.i - b.i)[0]; if (hit) { folder = hit.r.folder; type = folder.split('/').pop(); } }
    let title = o?.title || '';
    if (!title && o?.lines?.length) {
      const vert = o.lines.filter(l => l.b[3] - l.b[1] > (l.b[2] - l.b[0]) * 2).length > o.lines.length / 2, size = l => vert ? l.b[2] - l.b[0] : l.b[3] - l.b[1];
      const top = o.lines.filter(l => l.t.replace(/[^\p{L}\p{N}]/gu, '').length > 1 && l.c > 45 && !/^[\d\s,.:\/\-円¥]+$/.test(l.t) && (vert ? l.b[0] > o.w * 0.4 : l.b[1] < o.h * 0.45)); title = top.sort((a, b) => size(b) / Math.sqrt(1 + b.b[1] / o.h) - size(a) / Math.sqrt(1 + a.b[1] / o.h))[0]?.t || '';
    } else if (!title) title = (o?.text || '').split('\n').find(l => l.trim().length > 1) || '';
    return { date: o?.date || dateOf(o?.text || ''), type: o?.type || type, title: title.replace(/\s*[_”“"'|]+\s*/g, ' ').replace(/[\\/:*?"<>|\n]/g, '').trim().slice(0, 30), folder };
  }
  return { read, spread, rest, lean, pageNo, upright, facing, table, describe, script };
})();
