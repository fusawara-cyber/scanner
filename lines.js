// Finds the lines of print on a corrected page, in reading order, for rows and for columns of Japanese alike.
const Lines = (() => {
  function components(m, w, h) {
    const lab = new Int32Array(w * h), st = new Int32Array(w * h), list = [];
    for (let s = 0; s < m.length; s++) {
      if (!m[s] || lab[s]) continue;
      const id = list.length + 1, c = { id, area: 0, x0: w, y0: h, x1: 0, y1: 0 };
      let n = 0; st[n++] = s; lab[s] = id;
      while (n) {
        const p = st[--n], x = p % w, y = (p / w) | 0; c.area++;
        if (x < c.x0) c.x0 = x; if (x > c.x1) c.x1 = x; if (y < c.y0) c.y0 = y; if (y > c.y1) c.y1 = y;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const X = x + dx, Y = y + dy; if (X < 0 || Y < 0 || X >= w || Y >= h) continue;
          const q = Y * w + X; if (m[q] && !lab[q]) { lab[q] = id; st[n++] = q; }
        }
      }
      list.push(c);
    }
    return { lab, list };
  }
  const mid = (a, q = 0.5) => a.length ? a.slice().sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * q))] : 0;
  // Cut a set of boxes at the widest clean gap, across first and then along: columns, tiers and headings come apart in reading order.
  function order(L, s, depth = 0) {
    if (L.length < 2 || depth > 12) return L.sort((a, b) => a.y0 - b.y0);
    const gaps = (k0, k1, need) => { const A = L.slice().sort((a, b) => a[k0] - b[k0]), out = []; let e = A[0][k1]; for (const l of A.slice(1)) { if (l[k0] - e > need) out.push({ g: l[k0] - e, at: (l[k0] + e) / 2 }); e = Math.max(e, l[k1]); } return out.sort((a, b) => b.g - a.g); };
    const wide = P => mid(P.map(l => l.x1 - l.x0)), part = (k, at) => [L.filter(l => l[k] < at), L.filter(l => l[k] >= at)];
    for (const v of gaps('x0', 'x1', s * 1.2)) {
      const [A, B] = part('x0', v.at), few = A.length < B.length ? A : B, many = few === A ? B : A; if (few.length < 3) continue;
      // Short entries level with each other on both sides are the cells of a table, not two columns.
      if (few.filter(l => many.some(o => Math.abs(o.y0 + o.y1 - l.y0 - l.y1) < (l.y1 - l.y0) * 1.2)).length > few.length * 0.6 && Math.max(wide(A), wide(B)) < s * 9) continue;
      return [...order(A, s, depth + 1), ...order(B, s, depth + 1)];
    }
    // A heading or a picture across the page stands in the way of the columns: take it off at the widest break first.
    const h = gaps('y0', 'y1', s * 0.9)[0]; if (h) return part('y0', h.at).flatMap(P => order(P, s, depth + 1));
    // Boxes on one level read across, following the slope of the sheet.
    const rows = []; for (const l of L.sort((a, b) => a.x0 - b.x0)) { const y = (l.y0 + l.y1) / 2, t = l.y1 - l.y0; let r = null; for (const e of rows) { const d = Math.abs(e.y - y); if (d < Math.min(e.t, t) * 0.55 && l.x0 > e.x - t * 0.5 && !(r && Math.abs(r.y - y) <= d)) r = e; } if (r) { r.L.push(l); r.y = y; r.t = t; r.x = l.x1; } else rows.push({ y, t, x: l.x1, L: [l] }); }
    return rows.sort((a, b) => a.L[0].y0 + a.L[0].y1 - b.L[0].y0 - b.L[0].y1).flatMap(r => r.L);
  }
  // img: a corrected page (white paper). vert: written in columns. Boxes come back in page coordinates.
  function find(img, vert, most = 26) {
    const { w, h, d } = img, m = new Uint8Array(w * h), g = new Uint8Array(w * h); for (let i = 0; i < g.length; i++) { g[i] = 0.3 * d[i * 4] + 0.59 * d[i * 4 + 1] + 0.11 * d[i * 4 + 2]; m[i] = g[i] < 178 ? 1 : 0; }
    const big = Math.max(w, h) * 0.07, all = components(m, w, h).list.filter(c => c.area > 2 && c.x1 - c.x0 < big && c.y1 - c.y0 < big && !(c.x0 < 2 || c.y0 < 2 || c.x1 > w - 3 || c.y1 > h - 3));
    if (!all.length) return { L: [], size: 0 };
    // From here on a column is a row: turn the coordinates instead of writing everything twice.
    const C = all.map(c => vert ? { x0: c.y0, x1: c.y1 + 1, y0: w - 1 - c.x1, y1: w - c.x0, a: c.area } : { x0: c.x0, x1: c.x1 + 1, y0: c.y0, y1: c.y1 + 1, a: c.area });
    const dims = C.map(c => Math.max(c.x1 - c.x0, c.y1 - c.y0)).filter(v => v > 5), s = Math.max(8, mid(dims, 0.8)), par = C.map((_, i) => i), root = i => { while (par[i] !== i) i = par[i] = par[par[i]]; return i; };
    const ord = C.map((_, i) => i).sort((a, b) => C[a].x0 - C[b].x0), solid = c => Math.max(c.x1 - c.x0, c.y1 - c.y0) > s * 0.42;
    for (let p = 0; p < ord.length; p++) { const a = C[ord[p]]; if (!solid(a)) continue; for (let q = p + 1; q < ord.length; q++) { const b = C[ord[q]]; if (b.x0 - a.x0 > s * 6) break; if (!solid(b)) continue; const H = Math.min(a.y1 - a.y0, b.y1 - b.y0), T = Math.max(a.y1 - a.y0, b.y1 - b.y0), k = Math.max(s * 0.6, Math.min(T, s * 2)); if (b.x0 - a.x1 > k * 1.75) continue; const ov = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0), near = Math.abs(a.y0 + a.y1 - b.y0 - b.y1) / 2; if (ov > H * 0.5 && near < k * 0.55) par[root(ord[p])] = root(ord[q]); } }
    const G = new Map(); C.forEach((c, i) => { if (!solid(c)) return; const r = root(i), l = G.get(r); if (l) { l.x0 = Math.min(l.x0, c.x0); l.x1 = Math.max(l.x1, c.x1); l.y0 = Math.min(l.y0, c.y0); l.y1 = Math.max(l.y1, c.y1); l.n++; l.C.push(c); } else G.set(r, { ...c, n: 1, C: [c] }); });
    let L = [...G.values()];
    // Pieces of one line: same band, no gap to speak of.
    const join = far => { for (let again = true; again;) { again = false; L.sort((a, b) => a.x0 - b.x0); for (let i = 0; i < L.length && !again; i++) for (let j = i + 1; j < L.length; j++) { const a = L[i], b = L[j], H = Math.min(a.y1 - a.y0, b.y1 - b.y0), T = Math.max(a.y1 - a.y0, b.y1 - b.y0), ov = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0); if (ov > H * 0.6 && T < s * 2 && b.x0 - a.x1 < T * far) { Object.assign(a, { x0: Math.min(a.x0, b.x0), x1: Math.max(a.x1, b.x1), y0: Math.min(a.y0, b.y0), y1: Math.max(a.y1, b.y1), n: a.n + b.n, C: a.C.concat(b.C) }); L.splice(j, 1); again = true; break; } } } }; join(1.3);
    // Dots, marks and small strokes belong to the line they sit in or right after.
    for (const c of C) if (!solid(c)) { const y = (c.y0 + c.y1) / 2, l = L.find(l => y > l.y0 - s * 0.12 && y < l.y1 + s * 0.12 && c.x0 > l.x0 - s * 0.9 && c.x1 < l.x1 + s * 0.9); if (l) { l.x0 = Math.min(l.x0, c.x0); l.x1 = Math.max(l.x1, c.x1); l.C.push(c); } }
    join(1.5); // a full stop leaves a gap behind it
    const T = mid(L.filter(l => l.n > 5).map(l => l.y1 - l.y0)) || s;
    L = L.filter(l => { const t = l.y1 - l.y0; if (t < s * 0.35 && l.x1 - l.x0 < s) return false; if (l.x1 - l.x0 > t * 12 && l.C.length < 3) return false; // a ruled line
      // Reading aids beside the characters are not text of their own.
      return !(t < T * 0.62 && L.some(o => o !== l && o.y1 - o.y0 > t * 1.5 && Math.min(o.x1, l.x1) - Math.max(o.x0, l.x0) > (l.x1 - l.x0) * 0.7 && (vert ? o.y0 - l.y1 < s * 0.45 && o.y0 - l.y1 > -t : Math.abs(o.y0 - l.y1) < s * 0.45))); });
    L = order(L, s);
    const out = []; for (const l of L) { const t = Math.max(l.y1 - l.y0, s * 0.9), pad = t * 0.08, cut = [l.x0], len = l.x1 - l.x0, parts = Math.ceil(len / t / most);
      // Very long lines are read in pieces, parted between two characters.
      if (parts > 1) { const n = Math.ceil(len) + 2, ink = new Uint8Array(n); for (const c of l.C) for (let x = c.x0; x < c.x1; x++) ink[x - l.x0] = 1;
        // Characters stand at even steps: find the step of this line, so that no cut falls between the two halves of い or 川.
        const free = x => { const i = Math.round(x); return i < 1 || i > n - 2 ? 0.5 : ink[i] ? 0 : ink[i - 1] || ink[i + 1] ? 0.8 : 1; }; let step = s, top = -1; for (let p = t * 0.8; p <= t * 1.5; p += 0.25) { let b = 0; for (let f = 0; f < p; f += 1) { let v = 0, k = 0; for (let x = f; x < len; x += p) { v += free(x); k++; } b = Math.max(b, v / k); } if (b > top + 0.02) { top = b; step = p; } }
        let last = 0; for (let k = 1; k < parts; k++) { const at = len * k / parts; let b = -1, r = -1e9; for (let x = Math.max(last + step, Math.round(at - step * 1.6)); x < Math.min(len - step * 0.5, at + step * 1.6); x++) { const i = Math.round(x); if (ink[i]) continue; let v = 0; for (let q = -4; q <= 4; q++) v += q ? free(i + q * step) * (1 - Math.abs(q) * 0.1) : 0; let a = i, e = i; while (a > 0 && !ink[a - 1]) a--; while (e < n - 1 && !ink[e + 1]) e++; v += Math.min(1, (e - a + 1) / t * 2) - Math.abs(x - at) / step * 0.25; if (v > r) { r = v; b = i; } } if (b > 0) { cut.push(l.x0 + b); last = b; } } } cut.push(l.x1);
      const free = new Uint8Array(Math.ceil(len) + 2).fill(1); for (const c of l.C) for (let x = c.x0; x < c.x1; x++) free[x - l.x0] = 0;
      for (let k = 1; k < cut.length; k++) { const a = Math.max(0, cut[k - 1] - (k === 1 ? pad : 0)), e = cut[k] + (k === cut.length - 1 ? pad : 0), c = (l.y0 + l.y1) / 2, y0 = c - t / 2 - pad, y1 = c + t / 2 + pad, box = (a, e) => (vert ? [w - y1, a, w - y0, e] : [a, y0, e, y1]).map((v, i) => Math.round(Math.max(0, Math.min(v, i % 2 ? h : w)))), m = (a + e) / 2; let q = 0; for (let x = 0; x < t && !q; x++) for (const v of [m + x, m - x]) if (free[Math.round(v - l.x0)]) { q = Math.round(v); break; } out.push({ b: box(a, e), half: q && e - a > t * 4 ? [box(a, q), box(q, e)] : null, cont: k > 1, size: t }); } }
    return { L: out, size: s, g };
  }
  // One line as the reader wants it: 24 dots high, stretched to the full width, columns laid on their side.
  function strip(g, w, b, W, o, at, H = 24) {
    const [x0, y0, x1, y1] = b, bw = x1 - x0, bh = y1 - y0, side = bh > bw * 0.8 && bh > bw + 1, n = W * H, get = (x, y) => { x = Math.max(x0, Math.min(x1 - 1.001, x)); y = Math.max(y0, Math.min(y1 - 1.001, y)); const i = x | 0, j = y | 0, u = x - i, v = y - j, p = j * w + i; return (g[p] * (1 - u) + g[p + 1] * u) * (1 - v) + (g[p + w] * (1 - u) + g[p + w + 1] * u) * v; };
    const N = Math.max(1, Math.round((side ? bw : bh) / H)), M = Math.max(1, Math.round((side ? bh : bw) / W));
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { let s = 0; for (let a = 0; a < N; a++) for (let c = 0; c < M; c++) { const u = (x + (c + 0.5) / M) / W, v = (y + (a + 0.5) / N) / H; s += side ? get(x1 - v * bw - 0.5, y0 + u * bh - 0.5) : get(x0 + u * bw - 0.5, y0 + v * bh - 0.5); } s = s / (N * M) / 127.5 - 1; const p = at + y * W + x; o[p] = o[p + n] = o[p + 2 * n] = s; }
  }
  const grey = ({ w, h, d }) => { const g = new Uint8Array(w * h); for (let i = 0; i < g.length; i++) g[i] = 0.3 * d[i * 4] + 0.59 * d[i * 4 + 1] + 0.11 * d[i * 4 + 2]; return g; };
  return { find, strip, grey };
})();
if (typeof module !== 'undefined') module.exports = Lines; else globalThis.Lines = Lines;
