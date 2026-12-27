// How alike two 1024x768 grey pictures are, block by block, whatever the camera shake: about 1 = the same page. null = too little print to tell.
function alike(a, b) {
  const shrink = d => { const o = new Float32Array(49152); for (let y = 0, i = 0; y < 768; y++) for (let x = 0; x < 1024; x++, i++) o[(y >> 2) * 256 + (x >> 2)] += d[i] / 16; return o; };
  const ncc = (A, B, W, H, x0, y0, n, ox, oy, st, stat) => { if (x0 + ox < 0 || y0 + oy < 0 || x0 + ox + n > W || y0 + oy + n > H) return -1; let k = 0, r = 0, c = 0; for (let y = y0; y < y0 + n; y += st) for (let x = x0; x < x0 + n; x += st) { const v = B[(y + oy) * W + x + ox]; k += v; r += v * v; c += A[y * W + x] * v; } const vb = r - k * k / stat.n; return vb > 0 ? (c - stat.m * k / stat.n) / Math.sqrt(stat.v * vb) : -1; };
  const stats = (A, W, x0, y0, n, st) => { let m = 0, q = 0, N = 0; for (let y = y0; y < y0 + n; y += st) for (let x = x0; x < x0 + n; x += st) { const v = A[y * W + x]; m += v; q += v * v; N++; } return { m, v: q - m * m / N, n: N }; };
  const sa = shrink(a), sb = shrink(b), whole = stats(sa, 256, 24, 24, 144, 2); let g = [-1, 0, 0];
  for (let oy = -20; oy <= 20; oy++) for (let ox = -20; ox <= 20; ox++) { let s = 0; s = ncc(sa, sb, 256, 192, 24, 24, 144, ox, oy, 2, whole); if (s > g[0]) g = [s, ox, oy]; }
  // Use only the blocks that look most like print: change in both directions, unlike plain paper or the edge of the book.
  const print = (x0, y0) => { let gx = 0, gy = 0; for (let y = (y0 >> 2); y < (y0 >> 2) + 12; y++) for (let x = (x0 >> 2); x < (x0 >> 2) + 12; x++) { const i = y * 256 + x; gx += (sa[i + 1] - sa[i - 1]) ** 2; gy += (sa[i + 256] - sa[i - 256]) ** 2; } return Math.min(gx, gy) / 144; };
  const out = [], spots = [];
  for (let y0 = 96; y0 <= 768 - 96 - 48; y0 += 48) for (let x0 = 96; x0 <= 1024 - 96 - 48; x0 += 48) { const w = print(x0, y0); if (w > 40) spots.push([w, x0, y0]); }
  spots.sort((x, y) => y[0] - x[0]); const top = spots.filter(q => q[0] > spots[spots.length >> 3][0] * 0.3).slice(0, 48);
  if (top.length < 8) return null;
  // Lines of print repeat, so a block alone can settle one line off: let many blocks agree on the shift first.
  const rough = top.map(([, x, y]) => stats(a, 1024, x, y, 48, 3)), R = 14, half = top.map(([, x, y]) => stats(a, 1024, x, y, 48, 2)), few = top.map((q, i) => i).filter(i => i % Math.ceil(top.length / 16) === 0); let at = [-99, 0, 0];
  for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) { const ox = g[1] * 4 + dx, oy = g[2] * 4 + dy; let s = 0; for (const i of few) s += ncc(a, b, 1024, 768, top[i][1], top[i][2], 48, ox, oy, 3, rough[i]); if (s > at[0]) at = [s, ox, oy]; }
  top.forEach(([, x, y], i) => { let best = -1; for (let dy = -6; dy <= 6; dy++) for (let dx = -6; dx <= 6; dx++) best = Math.max(best, ncc(a, b, 1024, 768, x, y, 48, at[1] + dx, at[2] + dy, 2, half[i])); out.push(best); });
  out.sort((x, y) => x - y); const at40 = out[Math.floor(out.length * 0.4)], at20 = out[Math.floor(out.length * 0.2)];
  // In a steady view even a small part that differs counts: forms and slips share most of their print.
  if (at40 > 0.88 && out[Math.max(1, Math.floor(out.length * 0.06))] < 0.6) return 0.6; return Math.min(at40, at20 + 0.05);
}
// The same print must be found looking both ways, so that lines added to a page count too.
function samePage(a, b) { let k = alike(a, b); if (k >= 0.77) k = Math.min(k, alike(b, a) ?? 1); return k; }
onmessage = e => { let k = null; try { k = samePage(e.data.a, e.data.b); } catch {} postMessage({ id: e.data.id, k }); };
