// Finds missing, repeated and misplaced pages from the page numbers printed on them.
// A page is {id, src, nums: [{n, q}], no (typed by the person), blank, text}.
const Check = (() => {
  const KAN = '〇一二三四五六七八九';
  function kanji(t) { if (!/^[〇一二三四五六七八九十百]+$/.test(t)) return 0; if (!/[十百]/.test(t)) return +[...t].map(c => KAN.indexOf(c)).join(''); let s = 0, d = 0; for (const c of t) { if (c === '百' || c === '十') { s += (d || 1) * (c === '百' ? 100 : 10); d = 0; } else d = KAN.indexOf(c); } return s + d; }
  // Numbers in the top or bottom margin of a page that was read by OCR. q says how much a line looks like a page number.
  function candidates(o) {
    const out = []; const put = (n, q) => { if (n > 0 && n < 3000) { const e = out.find(c => c.n === n); e ? e.q = Math.max(e.q, q) : out.push({ n, q }); } };
    for (const l of o?.lines || []) { if (!l.b || !o.h) continue; const y = (l.b[1] + l.b[3]) / 2 / o.h; if (y > .12 && y < .88) continue; const t = l.t.normalize('NFKC').trim(); let k;
      if (k = /^(?:p\.?|page)?[^\p{L}\p{N}]*(\d{1,4})(?:\s*\/\s*\d{1,4})?[^\p{L}\p{N}]*$/iu.exec(t)) put(+k[1], 1.2); else if (k = kanji(t.replace(/[^\p{L}\p{N}]/gu, ''))) put(k, .9);
      else { if (k = /^(\d{1,4})(?![\d年月日円%時分章節回巻.,\-\/:])/.exec(t)) put(+k[1], .6); if (k = /(?<![\d第.,\-\/:])(\d{1,4})$/.exec(t)) put(+k[1], .6); } }
    return out;
  }
  const grams = new WeakMap(), gram = p => { const k = p.ref || p, x = p.text || ''; if (grams.get(k)?.t !== x) { const t = x.replace(/[\s\d]/g, ''), s = new Set(); for (let i = 1; i < t.length; i++) s.add(t.slice(i - 1, i + 1)); grams.set(k, { t: x, s }); } return grams.get(k).s; };
  const alike = (a, b) => { const A = gram(a), B = gram(b); if (Math.min(A.size, B.size) < 40) return 0; let n = 0; for (const g of A) if (B.has(g)) n++; return 2 * n / (A.size + B.size); };

  // Best-supported run of numbers: +1 per sheet scores, every break costs, so one misread digit is dropped but a real jump stays.
  function follow(P) {
    const N = [], opts = p => p.no ? [{ n: p.no, q: 9 }] : p.nums || [], K = [0];
    // Passing over a clearly printed number costs a little, so a repeated page is not taken for an unnumbered one.
    P.forEach((p, i) => { K[i + 1] = K[i] + (opts(p).some(c => c.q >= 1.2) ? 0.6 : 0); });
    P.forEach((p, i) => { for (const c of opts(p)) { let best = c.q - K[i], from = -1; for (let j = N.length - 1; j >= 0 && i - N[j].i <= 12; j--) { const m = N[j]; if (m.i === i) continue; const v = m.s + c.q + (c.n - m.n === i - m.i ? 1.5 : -1.3) - (K[i] - K[m.i + 1]); if (v > best) { best = v; from = j; } } N.push({ i, n: c.n, s: best, from }); } });
    const end = m => m.s - (K[P.length] - K[m.i + 1]); let e = -1; N.forEach((m, j) => { if (e < 0 || end(m) > end(N[e])) e = j; }); const L = []; for (; e >= 0; e = N[e].from) L.unshift({ i: N[e].i, n: N[e].n }); return L;
  }
  const range = (a, b) => a === b ? `${a}` : `${a}〜${b}`;

  function analyse(all) {
    let P = all.slice(); const issues = [], at = new Map(); let swapped = 0, normal = 0;
    const val = p => p.no ? [p.no] : (p.nums || []).map(c => c.n), pairs = []; for (let i = 1; i < P.length; i++) if (P[i].src === P[i - 1].src && P[i - 2]?.src !== P[i].src && P[i + 1]?.src !== P[i].src) pairs.push(i);
    for (const i of pairs) { const a = val(P[i - 1]), b = val(P[i]); if (a.some(n => b.includes(n - 1))) swapped++; if (a.some(n => b.includes(n + 1))) normal++; }
    if (swapped >= 2 && swapped > normal * 2) { issues.push({ type: 'swap', key: 'swap', ids: [P[0].id], text: '見開きの左右の順番が逆のようです' }); for (const i of pairs) [P[i - 1], P[i]] = [P[i], P[i - 1]]; }
    // Two pages of one photo always follow each other: what one side shows tells the other. Told, not read, so it never raises an alarm by itself.
    const told = new Map(); for (const i of pairs) for (const [f, t, d] of [[P[i - 1], P[i], 1], [P[i], P[i - 1], -1]]) if (!t.no && !(t.nums || []).some(c => c.q >= 1)) for (const c of f.no ? [{ n: f.no, q: 1.5 }] : f.nums || []) if (c.q >= 0.65 && c.n + d > 0) { const m = told.get(t.id) || []; m.push({ n: c.n + d, q: Math.min(0.6, c.q * 0.5) }); told.set(t.id, m); }
    const heard = (p, n) => p.no === n || (p.nums || []).some(c => c.n === n && c.q >= 0.55); // a shaky reading is shown with a question mark
    P = P.map(p => { const m = told.get(p.id); if (!m) return p; const N = (p.nums || []).map(c => ({ ...c })); for (const e of m) { const c = N.find(c => c.n === e.n); if (c) c.q += 0.25; else N.push(e); } return { ...p, nums: N, own: p.nums, ref: p.ref || p }; });
    const L = follow(P), seen = new Map(), missing = new Set(); let dup = null, order = null;
    // How many neighbours agree with each number. A jump seen on one page only is reported as unsure.
    const run = new Array(L.length).fill(1); for (let k = 0; k < L.length;) { let e = k; while (e + 1 < L.length && L[e + 1].n - L[e].n === L[e + 1].i - L[e].i) e++; const real = L.slice(k, e + 1).filter(c => heard({ no: P[c.i].no, nums: P[c.i].own || P[c.i].nums }, c.n)).length; for (let q = k; q <= e; q++) run[q] = real; k = e + 1; }
    L.forEach((c, k) => {
      const p = P[c.i], a = L[k - 1]; at.set(p.id, { n: c.n, read: heard({ no: p.no, nums: p.own || p.nums }, c.n) }); const sure = !!p.no || run[k] > 1;
      if (a) { const d = c.n - a.n, w = c.i - a.i;
        if (d === w) for (let q = 1; q < w; q++) at.set(P[a.i + q].id, { n: a.n + q, read: false });
        if (seen.has(c.n)) { if (dup && dup.end === k - 1 && c.n === dup.b + 1) { dup.b = c.n; dup.end = k; dup.ids.push(p.id); dup.sure ||= sure; } else issues.push(dup = { type: 'dup', a: c.n, b: c.n, end: k, ids: [p.id], first: seen.get(c.n), sure }); }
        else if (d > w) { let from = a.n + 1, to = c.n - 1; issues.push({ type: 'gap', a: from, b: to, count: d - w, open: w > 1, ids: [P[c.i - 1].id, p.id], sure: sure && (run[k - 1] > 1 || !!P[a.i].no), sheet: c.i }); }
        else if (d < 0) { if (order && order.end === k - 1) order.end = k; else issues.push(order = { type: 'order', a: a.n, b: c.n, end: k, ids: [p.id], sure }); }
        else if (d < w) issues.push({ type: 'extra', a: a.n, b: c.n, count: w - d, ids: [P[a.i + 1].id], sure: false });
      }
      if (!seen.has(c.n)) seen.set(c.n, p.id);
    });
    // A gap is only real if its pages do not turn up elsewhere; what is left is listed number by number.
    for (const g of issues.filter(g => g.type === 'gap')) { if (g.open) { if (g.count > g.b - g.a + 1) g.count = g.b - g.a + 1; const have = [...seen.keys()].filter(n => n >= g.a && n <= g.b).length; g.count -= have; if (g.count <= 0) g.drop = true; else g.text = `${range(g.a, g.b)}ページのうち${g.count}ページ分が抜けているようです`; continue; }
      const M = []; for (let n = g.a; n <= g.b; n++) if (!seen.has(n)) M.push(n); if (!M.length) { g.drop = true; continue; } g.count = M.length; const R = []; for (const n of M) { const r = R[R.length - 1]; if (r && r[1] === n - 1) r[1] = n; else R.push([n, n]); } g.text = `${R.slice(0, 4).map(r => range(...r)).join('、')}${R.length > 4 ? 'など' : ''}ページが抜けているようです`; }
    for (const g of issues) { if (g.type === 'dup') g.text = `${range(g.a, g.b)}ページが重複しています`; if (g.type === 'order') g.text = `${g.a}ページの後に${g.b}ページがあります。順番が違うか、番号が振り直されています`; if (g.type === 'extra') g.text = `${g.a}ページと${g.b}ページの間に、番号の合わないページが${g.count}枚あります`; g.key ??= `${g.type}:${g.a}-${g.b}`; g.sure ??= true; }
    // Unnumbered pages: the same words twice within a few sheets means the page was taken twice.
    const flagged = new Set(issues.filter(g => g.type === 'dup').flatMap(g => g.ids)); for (let i = 1; i < P.length; i++) for (let j = Math.max(0, i - 3); j < i; j++) { const a = at.get(P[i].id), b = at.get(P[j].id); if (flagged.has(P[i].id) || (a?.read && b?.read) || P[i].src === P[j].src) continue; if (alike(P[i], P[j]) > .86) { flagged.add(P[i].id); issues.push({ type: 'dup', key: 'same:' + P[j].id + P[i].id, ids: [P[i].id], first: P[j].id, sure: true, text: '前と同じ内容のページがあります（番号は読めていません）' }); } }
    const ns = L.map(c => c.n); return { numbers: at, issues: issues.filter(g => !g.drop), read: [...at.values()].filter(e => e.read).length, total: P.filter(p => !p.blank).length, lo: ns.length ? Math.min(...ns) : 0, hi: ns.length ? Math.max(...ns) : 0 };
  }
  // Order by number; a page without one stays behind the page it followed.
  function sorted(P, numbers) { let last = 0; return P.map((p, i) => ({ p, i, n: last = numbers.get(p.id)?.n ?? last })).sort((a, b) => a.n - b.n || a.i - b.i).map(e => e.p); }
  return { candidates, analyse, sorted };
})();
if (typeof module !== 'undefined') module.exports = Check;
