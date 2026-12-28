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
  // Tiers of a page stand apart by little more than one character, no wider than the space after a full stop.
  // What tells them apart is that the break lies at the same height in line after line, and that the lines below it start level.
  function tiers(L, s, vert) {
    const pack = C => C.reduce((l, c) => { l.x0 = Math.min(l.x0, c.x0); l.x1 = Math.max(l.x1, c.x1); l.y0 = Math.min(l.y0, c.y0); l.y1 = Math.max(l.y1, c.y1); return l; }, { x0: 1e9, x1: 0, y0: 1e9, y1: 0, n: C.length, C });
    // An opening bracket after a full stop, or a number before an entry, leaves a hole in a line of a column: close it for now and judge it like the other gaps.
    L = L.slice().sort((a, b) => a.x0 - b.x0); if (vert) for (let i = 0; i < L.length; i++) for (let j = i + 1; j < L.length; j++) { const a = L[i], b = L[j], H = Math.min(a.y1 - a.y0, b.y1 - b.y0), T = Math.max(a.y1 - a.y0, b.y1 - b.y0); if (b.x0 - a.x1 > -s * 0.2 && b.x0 - a.x1 < s * 3 && T < s * 1.6 && H > T * 0.7 && Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0) > H * 0.6 && Math.abs(a.y0 + a.y1 - b.y0 - b.y1) < s * 0.7) { L[i] = pack(a.C.concat(b.C)); L.splice(j, 1); j = i; } }
    L.sort((a, b) => a.y0 + a.y1 - b.y0 - b.y1); for (const l of L) { l.gap = []; l.thin = []; l.cut = new Set(); let e = 1e9; for (const c of l.C.slice().sort((a, b) => a.x0 - b.x0)) { if (c.x0 - e > s * 0.3) l.gap.push([e, c.x0]); else if (c.x0 - e > s * 0.08) l.thin.push([e, c.x0]); e = e > 1e8 ? c.x1 : Math.max(e, c.x1); } }
    // Everything standing at one break, up and down the page, until a line runs through it.
    L.forEach((l, i) => { for (const g of l.gap) { if (g[1] - g[0] < s * 0.75 || l.cut.has(g)) continue; const hit = [[l, g]], begin = [g[1]], wid = g[1] - g[0]; let met = 0;
      for (const k of [-1, 1]) { let e = g[1], y = (l.y0 + l.y1) / 2, odd = null; for (let j = i + k; j >= 0 && j < L.length; j += k) { const q = L[j], Y = (q.y0 + q.y1) / 2; if (Math.abs(Y - y) > s * 5) break; if (q.x1 < e - s * 0.3) { if (q.x1 > e - s * 8) y = Y; continue; } if (q.x0 > e - s * 0.5) { if (q.x0 < e + s * 1.5) { begin.push(q.x0); y = Y; } continue; }
const w = q.gap.find(w => Math.abs(w[1] - e) < s * 0.4 || (w[1] > e && Math.abs(w[1] - e - s * 1.1) < s * 0.35 && w[1] - w[0] > s * 1.3) || Math.min(w[1], e) - Math.max(w[0], e - wid) > s * 1.2); if (!w) { const v = !odd && begin.length > 4 && q.thin.find(w => Math.abs(w[1] - e) < s * 0.3); if (v) { odd = [q, v]; y = Y; continue; } met++; break; } if (odd) { hit.push(odd); odd = null; } hit.push([q, w]); begin.push(w[1]); if (Math.abs(w[1] - e) < s * 0.4) e = w[1]; y = Y; } }
      const wide = mid(hit.map(([, w]) => w[1] - w[0])), m = mid(begin, 0.3), level = begin.filter(x => Math.abs(x - m) < s * 0.45 || Math.abs(x - m - s * 1.1) < s * 0.35).length; const tall = mid(hit.map(([q, w]) => w[0] - q.x0), 0.7) > s * 5, deep = mid(hit.map(([q, w]) => q.x1 - w[1]), 0.7) > s * 6; if (vert && g[1] - g[0] > s * 1.8 && tall && (deep || g[1] - g[0] > s * 2.4) && (!met || begin.length > 3)) l.cut.add(g); if (wide > s * 0.8 && tall && deep && begin.length >= (met ? 8 : wide > s * 1.15 ? 3 : 5) && level > begin.length * (wide > s * 1.8 ? 0.5 : 0.75)) for (const [q, w] of hit) q.cut.add(w); } });
    const out = []; for (const l of L) { let C = l.C; for (const g of [...l.cut].sort((a, b) => a[0] - b[0])) { const at = (g[0] + g[1]) / 2, A = C.filter(c => c.x0 < at); if (A.length) out.push(pack(A)); C = C.filter(c => c.x0 >= at); } if (C.length) out.push(C === l.C ? l : pack(C)); }
    return out;
  }
  // Reading order for columns of Japanese (laid on their side, so a tier is a column here): down a tier to its end, then the next tier,
  // except where a line reaching over both tiers, such as a heading, closes off what stands before it.
  function flow(L, s) {
    const n = L.length, T = mid(L.filter(l => !l.fig).flatMap(l => Array(1 + Math.round((l.x1 - l.x0) / s)).fill(l.y1 - l.y0))), E = Math.max(...L.map(l => l.x1)), box = L.map(l => ({ a: l.x0 + s * 0.3, e: l.x1 - s * 0.3, y: (l.y0 + l.y1) / 2, y0: l.y0, y1: l.y1 }));
    // A large heading with nothing below it closes off the whole height.
    L.forEach((l, i) => { if (!l.fig && l.y1 - l.y0 > T * 1.45 && l.x1 - l.x0 > (l.y1 - l.y0) * 2 && !L.some(o => o !== l && o.x0 > l.x1 && Math.min(o.y1, l.y1) - Math.max(o.y0, l.y0) > T * 0.3)) box[i].e = E; });
    // The last bit of a paragraph, one or two characters, ends above the indented lines beside it. That does not make it a tier of its own.
    L.forEach((l, i) => { if (!l.fig && l.x1 - l.x0 < s * 3 && l.y1 - l.y0 > T * 0.7 && !L.some(o => o !== l && o.x0 >= l.x1 - s * 0.3 && o.x0 < l.x1 + s * 2.6 && Math.min(o.y1, l.y1) - Math.max(o.y0, l.y0) > T * 0.3) && L.some(o => !o.fig && o.y0 < l.y0 && box[i].y - (o.y0 + o.y1) / 2 < T * 2.8 && o.x0 > l.x0 - s * 0.5 && o.x0 < l.x0 + s * 1.7 && o.x1 > l.x1 + s * 5)) box[i].e = Math.max(box[i].e, l.x1 + s * 1.4); });
    const over = (p, q) => Math.min(p.e, q.e) > Math.max(p.a, q.a), before = (p, q) => over(p, q) ? p.y < q.y : p.e <= q.a && !box.some(c => c !== p && c !== q && (c.y - p.y) * (c.y - q.y) < 0 && over(c, p) && over(c, q));
    const done = new Uint8Array(n), out = [], visit = i => { if (done[i]) return; done[i] = 1; for (const j of first) if (!done[j] && before(box[j], box[i])) visit(j); out.push(L[i]); }, first = box.map((_, i) => i).sort((i, j) => box[i].y - box[j].y); for (const i of first) visit(i); return out;
  }
  // Print on a tint reads like print on white once the tint is taken for paper.
  function even(g, w, h) {
    const z = Math.max(12, Math.round(Math.max(w, h) / 70)), W = Math.ceil(w / z), H = Math.ceil(h / z), B = new Float32Array(W * H); let any = false;
    for (let b = 0; b < H; b++) for (let a = 0; a < W; a++) { const n = new Uint16Array(256); let t = 0; for (let y = b * z; y < Math.min(h, b * z + z); y += 2) for (let x = a * z; x < Math.min(w, a * z + z); x += 2) { n[g[y * w + x]]++; t++; } let k = 0, i = 255; for (; i > 0 && k < t * 0.25; i--) k += n[i]; B[b * W + a] = i + 1; if (i < 226) any = true; }
    if (!any) return g;
    // Where a block is all ink its neighbours tell the tone of the paper.
    const M = B.map((v, i) => { const a = i % W, b = i / W | 0, S = []; for (let y = Math.max(0, b - 1); y <= Math.min(H - 1, b + 1); y++) for (let x = Math.max(0, a - 1); x <= Math.min(W - 1, a + 1); x++) S.push(B[y * W + x]); S.sort((p, q) => p - q); return Math.max(v, S[S.length >> 1]); }), o = new Uint8Array(g.length);
    for (let y = 0; y < h; y++) { const v = Math.max(0, Math.min(H - 1.001, y / z - 0.5)), j = v | 0, fy = v - j, J = Math.min(H - 1, j + 1); for (let x = 0; x < w; x++) { const u = Math.max(0, Math.min(W - 1.001, x / z - 0.5)), i = u | 0, fx = u - i, I = Math.min(W - 1, i + 1), p = M[j * W + i], q = M[j * W + I], r = M[J * W + i], s = M[J * W + I], c = g[y * w + x], b = (p * (1 - fx) + q * fx) * (1 - fy) + (r * (1 - fx) + s * fx) * fy; if (Math.min(p, q, r, s) > 238) { o[y * w + x] = c; continue; } let t = b; for (const v of [p, q, r, s]) if (Math.abs(c - v) < v * 0.12 && v < t) t = v; /* the rim of a tint is paper of one tone or the other */ o[y * w + x] = Math.min(255, c * 246 / Math.max(105, t)); } } return o;
  }
  // Lines and rings drawn in colour over black print: what is coloured and long and thin becomes paper again, so that the print beneath can be read.
  function unpen({ w, h, d }, g) {
    const m = new Uint8Array(w * h); let any = 0; for (let i = 0; i < m.length; i++) { const r = d[i * 4], a = d[i * 4 + 1], b = d[i * 4 + 2], hi = Math.max(r, a, b), lo = Math.min(r, a, b); if (hi - lo > 26 && hi - lo > hi * 0.2 && g[i] < 236) { m[i] = 1; any++; } }
    if (!any || any > m.length * 0.12) return; const far = Math.max(w, h) * 0.03, { lab, list } = components(m, w, h), bad = new Uint8Array(list.length + 1); let n = 0;
    for (const c of list) { const W = c.x1 - c.x0 + 1, H = c.y1 - c.y0 + 1, L = Math.max(W, H); if (L > far && c.area < L * Math.max(5, L * 0.12) * 1.6 && c.area < W * H * 0.45 + L * 6) { bad[c.id] = 1; n++; } } if (!n) return;
    for (let i = 0; i < m.length; i++) if (bad[lab[i]]) { g[i] = 246; for (const j of [i - 1, i + 1, i - w, i + w]) if (j >= 0 && j < g.length && !m[j] && g[j] > 120) g[j] = 246; }
  }
  // A line drawn along the text, touching it here and there: thin, and unbroken for longer than any character. Returns its dots.
  function drawn(m, w, h, vert, unit) {
    const n = vert ? h : w, k = vert ? w : h, P = vert ? (t, q) => t * w + q : (t, q) => q * w + t, thick = Math.max(3, unit * 0.24), thin = new Uint8Array(w * h), a = new Uint16Array(w * h), need = unit * 2.6, out = [];
    for (let t = 0; t < n; t++) for (let q = 0; q < k; q++) if (m[P(t, q)]) { let e = q; while (e < k && m[P(t, e)]) e++; if (e - q <= thick) for (let i = q; i < e; i++) thin[P(t, i)] = 1; q = e; }
    // Longest thin path through each dot, a step aside at most now and then.
    // Where it crosses a character it is thick for a moment: that does not end it.
    const most = Math.round(unit * 0.8), go = (o, f, dir) => { const c = new Uint8Array(w * h); for (let i = 0; i < n; i++) { const t = dir > 0 ? i : n - 1 - i, b = t - dir; for (let q = 0; q < k; q++) { const p = P(t, q); if (!m[p]) continue; let v = 0, u = 0, x = 0; if (i) for (let e = -1; e <= 1; e++) if (q + e >= 0 && q + e < k) { const r = P(b, q + e); if (f[r] > u || (f[r] === u && o[r] > v)) { v = o[r]; u = f[r]; x = c[r]; } } if (thin[p]) { o[p] = v + 1; f[p] = u + 1; } else if (u && x < most) { o[p] = v + 1; f[p] = u; c[p] = x + 1; } } } };
    const z = new Uint16Array(w * h), fa = new Uint16Array(w * h), fz = new Uint16Array(w * h); go(a, fa, 1); go(z, fz, -1); for (let i = 0; i < a.length; i++) if (thin[i] && a[i] + z[i] > need && fa[i] + fz[i] > (a[i] + z[i]) * 0.62) out.push(i); return out;
  }
  // img: a corrected page (white paper). vert: written in columns. Boxes come back in page coordinates.
  function find(img, vert, most = 26) {
    const { w, h } = img, m = new Uint8Array(w * h), g = even(grey(img), w, h); unpen(img, g); const n = new Uint32Array(256); for (const v of g) n[v]++; let dark = 0; for (let k = 0; dark < 255 && k < g.length * 0.03; dark++) k += n[dark]; const ink = Math.max(178, Math.min(212, 246 - 0.45 * (246 - dark))); for (let i = 0; i < g.length; i++) m[i] = g[i] < ink ? 1 : 0; // pale print needs a higher bar
    const big = Math.max(w, h) * 0.07, found = components(m, w, h).list, pics = found.filter(c => { const W = c.x1 - c.x0, H = c.y1 - c.y0; return Math.min(W, H) > big * 0.7 && c.area > W * H * 0.22 && W * H < w * h * 0.5; }), inside = c => pics.some(p => c.x0 >= p.x0 && c.x1 <= p.x1 && c.y0 >= p.y0 && c.y1 <= p.y1), pick = F => F.filter(c => c.area > 2 && c.x1 - c.x0 < big && c.y1 - c.y0 < big && !(c.x0 < 2 || c.y0 < 2 || c.x1 > w - 3 || c.y1 > h - 3) && !inside(c)); let all = pick(found), rub = []; const ruled = vert ? m.slice() : null;
    if (!all.length) return { L: [], size: 0, g, rub };
    // Rows of print inside the frames of a figure on a page written in columns: that part is read across.
    const unit0 = mid(all.map(c => Math.max(c.x1 - c.x0, c.y1 - c.y0)).filter(v => v > 5), 0.8); rub = drawn(m, w, h, vert, unit0); if (rub.length) { for (const i of rub) { m[i] = 0; g[i] = 246; } all = pick(components(m, w, h).list); if (!all.length) return { L: [], size: 0, g, rub }; }
    const figs = [], unit = mid(all.map(c => Math.max(c.x1 - c.x0, c.y1 - c.y0)).filter(v => v > 5), 0.8), full = c => Math.max(c.x1 - c.x0, c.y1 - c.y0) > unit * 0.42; if (vert) {
      for (const f of found) { const W = f.x1 - f.x0, H = f.y1 - f.y0; if (Math.min(W, H) > unit * 1.8 && Math.max(W, H) > unit * 3.5 && W * H < w * h * 0.4 && f.area < W * H * 0.3 && !(f.x0 < 2 || f.y0 < 2 || f.x1 > w - 3 || f.y1 > h - 3)) figs.push({ x0: f.x0, y0: f.y0, x1: f.x1, y1: f.y1 }); }
      for (let i = 0; i < figs.length; i++) for (let j = i + 1; j < figs.length; j++) { const a = figs[i], b = figs[j]; if (Math.max(a.x0, b.x0) - Math.min(a.x1, b.x1) < unit * 0.9 && Math.max(a.y0, b.y0) - Math.min(a.y1, b.y1) < unit * 0.9) { a.x0 = Math.min(a.x0, b.x0); a.y0 = Math.min(a.y0, b.y0); a.x1 = Math.max(a.x1, b.x1); a.y1 = Math.max(a.y1, b.y1); figs.splice(j, 1); j = i; } }
      for (const f of figs) { f.in = all.filter(c => c.x0 >= f.x0 && c.x1 <= f.x1 && c.y0 >= f.y0 && c.y1 <= f.y1); const S = f.in.filter(full); let H = 0, V = 0;
        for (const c of S) { let r = 1e9, d = 1e9; for (const o of S) { if (o === c) continue; const oy = Math.min(c.y1, o.y1) - Math.max(c.y0, o.y0), ox = Math.min(c.x1, o.x1) - Math.max(c.x0, o.x0); if (oy > unit * 0.3 && o.x0 >= c.x1 - 1) r = Math.min(r, o.x0 - c.x1); if (ox > unit * 0.3 && o.y0 >= c.y1 - 1) d = Math.min(d, o.y0 - c.y1); } if (Math.min(r, d) < unit * 1.2) r < d ? H++ : V++; } f.across = S.length > 2 && H > V * 1.3; }
    }
    const R = figs.filter(f => f.across), held = new Set(R.flatMap(f => f.in)), cut = [];
    const main = build(all.filter(c => !held.has(c)), vert, R.map(f => ({ x0: f.y0, x1: f.y1, y0: w - 1 - f.x1, y1: w - f.x0, fig: f }))), out = [];
    for (const l of main.L) if (l.fig) out.push(...pieces(build(l.fig.in, false, [], true), false)); else out.push(...pieces({ L: [l], s: main.s }, vert));
    return { L: out, size: main.s, g, rub };

    function build(all, vert, F, cells) {
    if (!all.length) return { L: F, s: unit };
    // From here on a column is a row: turn the coordinates instead of writing everything twice.
    const C = all.map(c => vert ? { x0: c.y0, x1: c.y1 + 1, y0: w - 1 - c.x1, y1: w - c.x0, a: c.area } : { x0: c.x0, x1: c.x1 + 1, y0: c.y0, y1: c.y1 + 1, a: c.area });
    const dims = C.map(c => Math.max(c.x1 - c.x0, c.y1 - c.y0)).filter(v => v > 5), s = Math.max(8, mid(dims, 0.8)), par = C.map((_, i) => i), root = i => { while (par[i] !== i) i = par[i] = par[par[i]]; return i; };
    // A ruled line between two entries of a figure keeps them apart.
    const wall = (a, b) => { const y = Math.round((Math.max(a.y0, b.y0) + Math.min(a.y1, b.y1)) / 2), r = Math.round(unit * 0.75); for (let x = Math.round(a.x1); x < b.x0; x++) { let n = 0; for (let v = -r; v <= r; v++) { const p = (y + v) * w + x; if (y + v >= 0 && y + v < h && (ruled[p] || ruled[p - 1] || ruled[p + 1])) n++; } if (n > r * 1.8) return true; } return false; };
    const ord = C.map((_, i) => i).sort((a, b) => C[a].x0 - C[b].x0), stroke = c => { const W = c.x1 - c.x0, H = c.y1 - c.y0; return W > s * 1.9 && (H < s * 0.35 || c.a < W * H * 0.12); }, solid = c => Math.max(c.x1 - c.x0, c.y1 - c.y0) > s * 0.42 && !stroke(c);
    for (let p = 0; p < ord.length; p++) { const a = C[ord[p]]; if (!solid(a)) continue; for (let q = p + 1; q < ord.length; q++) { const b = C[ord[q]]; if (b.x0 - a.x0 > s * 6) break; if (!solid(b)) continue; const H = Math.min(a.y1 - a.y0, b.y1 - b.y0), T = Math.max(a.y1 - a.y0, b.y1 - b.y0), k = Math.max(s * 0.6, Math.min(T, s * 2)); if (b.x0 - a.x1 > k * 1.75) continue; if (cells && wall(a, b)) continue; const ov = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0), near = Math.abs(a.y0 + a.y1 - b.y0 - b.y1) / 2; if (ov > H * 0.5 && near < k * 0.55) par[root(ord[p])] = root(ord[q]); } }
    // A line drawn beside the text, by hand or by the printer, would tie two lines together.
    const G = new Map(); C.forEach((c, i) => { if (!solid(c)) return; const r = root(i), l = G.get(r); if (l) { l.x0 = Math.min(l.x0, c.x0); l.x1 = Math.max(l.x1, c.x1); l.y0 = Math.min(l.y0, c.y0); l.y1 = Math.max(l.y1, c.y1); l.n++; l.C.push(c); } else G.set(r, { ...c, n: 1, C: [c] }); });
    let L = [...G.values()];
    // Pieces of one line: same band, no gap to speak of.
    const join = far => { for (let again = true; again;) { again = false; L.sort((a, b) => a.x0 - b.x0); for (let i = 0; i < L.length && !again; i++) for (let j = i + 1; j < L.length; j++) { const a = L[i], b = L[j], H = Math.min(a.y1 - a.y0, b.y1 - b.y0), T = Math.max(a.y1 - a.y0, b.y1 - b.y0), ov = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0); if (ov > H * 0.6 && T < s * 2 && b.x0 - a.x1 < T * far && !(cells && wall(a, b))) { Object.assign(a, { x0: Math.min(a.x0, b.x0), x1: Math.max(a.x1, b.x1), y0: Math.min(a.y0, b.y0), y1: Math.max(a.y1, b.y1), n: a.n + b.n, C: a.C.concat(b.C) }); L.splice(j, 1); again = true; break; } } } }; join(1.3);
    // Two lines that some stray stroke holds together: nearly everything lies clearly on one side or the other.
    { const T = mid(L.filter(l => l.n > 5).map(l => l.y1 - l.y0)) || s, size = C => C.reduce((l, c) => { l.x0 = Math.min(l.x0, c.x0); l.x1 = Math.max(l.x1, c.x1); l.y0 = Math.min(l.y0, c.y0); l.y1 = Math.max(l.y1, c.y1); return l; }, { x0: 1e9, x1: 0, y0: 1e9, y1: 0, n: C.length, C }), N = []; for (const l of L) { let best = null; if (l.y1 - l.y0 > T * 1.55 && l.n > 7) for (let y = l.y0 + T * 0.6; y <= l.y1 - T * 0.6; y += 1) { const x = l.C.filter(c => c.y0 < y - 1 && c.y1 > y + 1).length; if (!best || x < best.x || (x === best.x && Math.abs(y - (l.y0 + l.y1) / 2) < Math.abs(best.y - (l.y0 + l.y1) / 2))) best = { x, y }; }
      const A = best ? l.C.filter(c => c.y0 + c.y1 < best.y * 2 && !(c.y1 > best.y + T * 0.25)) : [], B = best ? l.C.filter(c => c.y0 + c.y1 >= best.y * 2 && !(c.y0 < best.y - T * 0.25)) : []; if (best && best.x <= l.n * 0.12 && A.length > 3 && B.length > 3) N.push(size(A), size(B)); else N.push(l); } L = N; }
    // Dots, marks and small strokes belong to the line they sit in or right after.
    for (const c of C) if (!solid(c) && !stroke(c)) { const y = (c.y0 + c.y1) / 2, l = L.find(l => y > l.y0 - s * 0.12 && y < l.y1 + s * 0.12 && c.x0 > l.x0 - s * 0.9 && c.x1 < l.x1 + s * 0.9); if (l) { l.x0 = Math.min(l.x0, c.x0); l.x1 = Math.max(l.x1, c.x1); l.C.push(c); } }
    join(1.5); // a full stop leaves a gap behind it
    const T = mid(L.filter(l => l.n > 5).map(l => l.y1 - l.y0)) || s;
    L = L.filter(l => { const t = l.y1 - l.y0; if (t < s * 0.35 && l.x1 - l.x0 < s) return false; if (l.x1 - l.x0 > t * 12 && l.C.length < 3) return false; // a ruled line
      // Reading aids beside the characters are not text of their own.
      return !(t < T * 0.62 && L.some(o => o !== l && o.y1 - o.y0 > t * 1.5 && Math.min(o.x1, l.x1) - Math.max(o.x0, l.x0) > (l.x1 - l.x0) * 0.7 && (vert ? o.y0 - l.y1 < s * 0.45 && o.y0 - l.y1 > -t : Math.abs(o.y0 - l.y1) < s * 0.45))); });
    // The dash beside a page number is not the end of the line above it.
    if (vert) for (const l of L) { const S = l.C.filter(solid).sort((a, b) => b.x1 - a.x1), c = S[0], o = S[1]; if (S.length > 5 && c.x1 - c.x0 < s * 0.25 && c.x0 - Math.max(...S.slice(1).map(q => q.x1)) > s * 0.8) { l.C = l.C.filter(q => q.x1 < c.x0); l.x1 = Math.max(...l.C.map(q => q.x1)); l.y0 = Math.min(...l.C.map(q => q.y0)); l.y1 = Math.max(...l.C.map(q => q.y1)); } }
    L = tiers(L, s, vert); L = vert ? flow(L.concat(F), s) : order(L, s); return { L, s };
    }
    function pieces({ L, s }, vert) {
    // A small pale full stop at the end of a line is easily missed: look for a trace of ink just behind the last character.
    const X = vert ? h : w, Y = vert ? w : h, tone = (x, y) => g[vert ? x * w + w - 1 - y : y * w + x], soft = (x, y) => { let n = 0; for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) n += tone(x + i, y + j); return n / 9; };
    for (const l of L) { if (l.n < 4 || l.y1 - l.y0 < s * 0.6) continue; const a = Math.round(l.x1) + 2, e = Math.min(X - 2, Math.round(l.x1 + s * 0.85)), y0 = Math.max(1, Math.round(l.y0)), y1 = Math.min(Y - 2, Math.round(l.y1)), V = []; if (e - a < s * 0.4) continue;
      for (let x = a; x < e; x++) for (let y = y0; y < y1; y++) V.push([soft(x, y), x, y]); const P = V.map(v => v[0]).sort((a, b) => a - b)[V.length * 0.7 | 0]; let n = 0, u0 = 1e9, u1 = -1, v0 = 1e9, v1 = -1; for (const [t, x, y] of V) if (t < P - 8) { n++; u0 = Math.min(u0, x); u1 = Math.max(u1, x); v0 = Math.min(v0, y); v1 = Math.max(v1, y); }
      if (n > s * s * 0.02 && u1 - u0 > s * 0.1 && v1 - v0 > s * 0.1 && u1 - u0 < s * 0.5 && v1 - v0 < s * 0.5 && u1 < e - 1) l.x1 = u1 + 2; }
    const out = []; for (const l of L) { const t = Math.max(l.y1 - l.y0, s * 0.9), pad = t * 0.08, cut = [l.x0], len = l.x1 - l.x0, parts = Math.ceil(len / t / most);
      // Very long lines are read in pieces, parted between two characters.
      if (parts > 1) { const n = Math.ceil(len) + 2, ink = new Uint8Array(n); for (const c of l.C) for (let x = c.x0; x < c.x1; x++) ink[x - l.x0] = 1;
        // Characters stand at even steps: find the step of this line, so that no cut falls between the two halves of い or 川.
        const free = x => { const i = Math.round(x); return i < 1 || i > n - 2 ? 0.5 : ink[i] ? 0 : ink[i - 1] || ink[i + 1] ? 0.8 : 1; }; let step = s, top = -1; for (let p = t * 0.8; p <= t * 1.5; p += 0.25) { let b = 0; for (let f = 0; f < p; f += 1) { let v = 0, k = 0; for (let x = f; x < len; x += p) { v += free(x); k++; } b = Math.max(b, v / k); } if (b > top + 0.02) { top = b; step = p; } }
        let last = 0; for (let k = 1; k < parts; k++) { const at = len * k / parts; let b = -1, r = -1e9; for (let x = Math.max(last + step, Math.round(at - step * 1.6)); x < Math.min(len - step * 0.5, at + step * 1.6); x++) { const i = Math.round(x); if (ink[i]) continue; let v = 0; for (let q = -4; q <= 4; q++) v += q ? free(i + q * step) * (1 - Math.abs(q) * 0.1) : 0; let a = i, e = i; while (a > 0 && !ink[a - 1]) a--; while (e < n - 1 && !ink[e + 1]) e++; v += Math.min(1, (e - a + 1) / t * 2) - Math.abs(x - at) / step * 0.25; if (v > r) { r = v; b = i; } } if (b > 0) { cut.push(l.x0 + b); last = b; } } } cut.push(l.x1);
      const free = new Uint8Array(Math.ceil(len) + 2).fill(1); for (const c of l.C) for (let x = c.x0; x < c.x1; x++) free[x - l.x0] = 0;
      for (let k = 1; k < cut.length; k++) { const a = Math.max(0, cut[k - 1] - (k === 1 ? pad : 0)), e = cut[k] + (k === cut.length - 1 ? pad : 0), c = (l.y0 + l.y1) / 2, y0 = c - t / 2 - pad, y1 = c + t / 2 + pad, box = (a, e) => (vert ? [w - y1, a, w - y0, e] : [a, y0, e, y1]).map((v, i) => Math.round(Math.max(0, Math.min(v, i % 2 ? h : w)))), m = (a + e) / 2; let q = 0; for (let x = 0; x < t && !q; x++) for (const v of [m + x, m - x]) if (free[Math.round(v - l.x0)]) { q = Math.round(v); break; } out.push({ b: box(a, e), half: q && e - a > t * 4 ? [box(a, q), box(q, e)] : null, cont: k > 1, size: t, side: vert, k: l.k, first: l.first }); } }
    return out;
    }
  }
  // One line as the reader wants it: 24 dots high, stretched to the full width, columns laid on their side.
  function strip(g, w, b, W, o, at, H = 24, across = false) {
    const [x0, y0, x1, y1] = b, bw = x1 - x0, bh = y1 - y0, side = !across && bh > bw * 0.8 && bh > bw + 1, n = W * H, get = (x, y) => { x = Math.max(x0, Math.min(x1 - 1.001, x)); y = Math.max(y0, Math.min(y1 - 1.001, y)); const i = x | 0, j = y | 0, u = x - i, v = y - j, p = j * w + i; return (g[p] * (1 - u) + g[p + 1] * u) * (1 - v) + (g[p + w] * (1 - u) + g[p + w + 1] * u) * v; };
    const N = Math.max(1, Math.round((side ? bw : bh) / H)), M = Math.max(1, Math.round((side ? bh : bw) / W));
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { let s = 0; for (let a = 0; a < N; a++) for (let c = 0; c < M; c++) { const u = (x + (c + 0.5) / M) / W, v = (y + (a + 0.5) / N) / H; s += side ? get(x1 - v * bw - 0.5, y0 + u * bh - 0.5) : get(x0 + u * bw - 0.5, y0 + v * bh - 0.5); } s = s / (N * M) / 127.5 - 1; const p = at + y * W + x; o[p] = o[p + n] = o[p + 2 * n] = s; }
  }
  const grey = ({ w, h, d }) => { const g = new Uint8Array(w * h); for (let i = 0; i < g.length; i++) g[i] = 0.3 * d[i * 4] + 0.59 * d[i * 4 + 1] + 0.11 * d[i * 4 + 2]; return g; };
  return { find, strip, grey, even, unpen };
})();
if (typeof module !== 'undefined') module.exports = Lines; else globalThis.Lines = Lines;
