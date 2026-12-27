// Scanner image pipeline. Runs as a Web Worker in the page, and as a plain module in Node for tests.
// An image is {w, h, d} where d is RGBA bytes.
{
const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
const lum = (d, i) => 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
const blank = (w, h) => ({ w, h, d: new Uint8ClampedArray(w * h * 4).fill(255) });

function shrink(img, max) {
  const s = Math.min(1, max / Math.max(img.w, img.h));
  const w = Math.max(1, Math.round(img.w * s)), h = Math.max(1, Math.round(img.h * s));
  const o = blank(w, h), d = img.d;
  for (let y = 0; y < h; y++) {
    const y0 = Math.floor(y * img.h / h), y1 = Math.max(y0 + 1, Math.floor((y + 1) * img.h / h));
    for (let x = 0; x < w; x++) {
      const x0 = Math.floor(x * img.w / w), x1 = Math.max(x0 + 1, Math.floor((x + 1) * img.w / w));
      let r = 0, g = 0, b = 0, n = 0;
      for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) {
        const i = (yy * img.w + xx) * 4; r += d[i]; g += d[i + 1]; b += d[i + 2]; n++;
      }
      const j = (y * w + x) * 4; o.d[j] = r / n; o.d[j + 1] = g / n; o.d[j + 2] = b / n;
    }
  }
  return o;
}
function grayOf(img) {
  const g = new Float32Array(img.w * img.h);
  for (let i = 0; i < g.length; i++) g[i] = lum(img.d, i * 4);
  return g;
}
function otsu(hist) {
  let n = 0, sum = 0; hist.forEach((c, i) => { n += c; sum += c * i; });
  let wb = 0, sb = 0, best = 0, t = 0;
  for (let i = 0; i < hist.length; i++) {
    wb += hist[i]; if (!wb) continue; const wf = n - wb; if (!wf) break;
    sb += i * hist[i]; const m = sb / wb - (sum - sb) / wf, v = wb * wf * m * m;
    if (v > best) { best = v; t = i; }
  }
  return t;
}
const median = a => { const b = Array.from(a).sort((x, y) => x - y); return b.length ? b[b.length >> 1] : 0; };

// Separable box max / min (dilate / erode) of a byte mask.
function morph(m, w, h, r, grow) {
  if (r < 1) return m;
  const pass = (src, n, len, step, stride) => {
    const out = new Uint8Array(src.length);
    for (let k = 0; k < n; k++) {
      let cnt = 0; const at = i => src[k * stride + i * step];
      const need = grow ? 1 : 0;
      for (let i = 0; i < Math.min(len, r); i++) cnt += at(i) === need;
      for (let i = 0; i < len; i++) {
        if (i + r < len) cnt += at(i + r) === need;
        if (i - r - 1 >= 0) cnt -= at(i - r - 1) === need;
        out[k * stride + i * step] = grow ? (cnt > 0 ? 1 : 0) : (cnt > 0 ? 0 : 1);
      }
    }
    return out;
  };
  return pass(pass(m, h, w, 1, w), w, h, w, 1);
}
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
function fillHoles(m, w, h) {
  const inv = new Uint8Array(m.length); for (let i = 0; i < m.length; i++) inv[i] = m[i] ? 0 : 1;
  const { lab, list } = components(inv, w, h), out = m.slice();
  const open = new Set(list.filter(c => c.x0 === 0 || c.y0 === 0 || c.x1 === w - 1 || c.y1 === h - 1).map(c => c.id));
  for (let i = 0; i < m.length; i++) if (lab[i] && !open.has(lab[i])) out[i] = 1;
  return out;
}

// Separate paper from the desk by distance from the colour of the image border.
function paperMask(s, multi) {
  const { w, h, d } = s, R = [], G = [], B = [], b = Math.max(2, Math.round(Math.min(w, h) * 0.012));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (x >= b && y >= b && x < w - b && y < h - b) { x = w - b - 1; continue; }
    const i = (y * w + x) * 4; R.push(d[i]); G.push(d[i + 1]); B.push(d[i + 2]);
  }
  const r = median(R), g = median(G), bl = median(B), L = 0.299 * r + 0.587 * g + 0.114 * bl;
  const dist = new Uint8Array(w * h), hist = new Array(256).fill(0);
  for (let i = 0; i < w * h; i++) {
    const a = d[i * 4] - r, c = d[i * 4 + 1] - g, e = d[i * 4 + 2] - bl;
    const v = Math.min(255, Math.sqrt((a * a + c * c + e * e) / 3) * 1.3); dist[i] = v; hist[v | 0]++;
  }
  const t = Math.max(multi ? 14 : 20, otsu(hist) * 0.6);
  let m = new Uint8Array(w * h); for (let i = 0; i < m.length; i++) m[i] = dist[i] > t ? 1 : 0;
  if (multi && L > 170) m = morph(morph(m, w, h, Math.round(w * 0.02), true), w, h, Math.round(w * 0.014), false);
  m = fillHoles(m, w, h);
  const k = Math.max(1, Math.round(Math.max(w, h) / 300));
  m = morph(morph(m, w, h, k, false), w, h, k, true);
  return { mask: m, borderL: L, border: [r, g, bl] };
}
function keep(lab, id) { const o = new Uint8Array(lab.length); for (let i = 0; i < o.length; i++) o[i] = lab[i] === id ? 1 : 0; return o; }

function hull(m, w, h) {
  const P = [];
  for (let y = 0; y < h; y++) {
    let a = -1, b = -1; for (let x = 0; x < w; x++) if (m[y * w + x]) { if (a < 0) a = x; b = x; }
    if (a >= 0) { P.push([a, y]); if (b > a) P.push([b + 1, y]); }
  }
  P.sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  const X = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = pts => { const q = []; for (const p of pts) { while (q.length > 1 && X(q[q.length - 2], q[q.length - 1], p) <= 0) q.pop(); q.push(p); } q.pop(); return q; };
  return half(P).concat(half(P.reverse()));
}
// Four corners (tl, tr, br, bl): extremes in the frame of the minimum-area rectangle.
function quadOf(m, w, h) {
  const H = hull(m, w, h); if (H.length < 4) return null;
  let best = 1e18, ang = 0, box = null;
  for (let i = 0; i < H.length; i++) {
    const p = H[i], q = H[(i + 1) % H.length]; if (Math.hypot(q[0] - p[0], q[1] - p[1]) < 2) continue;
    let a = Math.atan2(q[1] - p[1], q[0] - p[0]); a -= Math.round(a / (Math.PI / 2)) * Math.PI / 2;
    const c = Math.cos(a), s = Math.sin(a); let u0 = 1e9, u1 = -1e9, v0 = 1e9, v1 = -1e9;
    for (const [x, y] of H) { const u = x * c + y * s, v = y * c - x * s; u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v); }
    const A = (u1 - u0) * (v1 - v0); if (A < best) { best = A; ang = a; box = [u0, u1, v0, v1]; }
  }
  const c = Math.cos(ang), s = Math.sin(ang), W = box[1] - box[0], V = box[3] - box[2];
  return { quad: [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => {
    let bv = -1e9, r; for (const p of H) { const t = a * (p[0] * c + p[1] * s) / W + b * (p[1] * c - p[0] * s) / V; if (t > bv) { bv = t; r = p; } } return r;
  }), fill: best };
}

// Resample through map(x, y, out) -> source coordinates, bilinear.
function remap(img, w, h, map, white) {
  const o = blank(w, h), { d } = img, W = img.w, H = img.h, p = [0, 0];
  for (let y = 0, j = 0; y < h; y++) for (let x = 0; x < w; x++, j += 4) {
    map(x, y, p); let sx = p[0], sy = p[1];
    if (white && (sx < -1 || sy < -1 || sx > W || sy > H)) continue;
    // Beyond the picture there is nothing: mark it blank instead of smearing the last row of dots.
    if (sx < -1.5 || sy < -1.5 || sx > W + 0.5 || sy > H + 0.5) o.d[j + 3] = 254;
    sx = clamp(sx, 0, W - 1.001); sy = clamp(sy, 0, H - 1.001);
    const x0 = sx | 0, y0 = sy | 0, fx = sx - x0, fy = sy - y0, i = (y0 * W + x0) * 4, k = i + (y0 + 1 < H ? W * 4 : 0), e = x0 + 1 < W ? 4 : 0;
    const a = (1 - fx) * (1 - fy), b = fx * (1 - fy), c = (1 - fx) * fy, g = fx * fy;
    for (let q = 0; q < 3; q++) o.d[j + q] = d[i + q] * a + d[i + e + q] * b + d[k + q] * c + d[k + e + q] * g;
  }
  return o;
}
function solve(A, b) {
  const n = b.length;
  for (let i = 0; i < n; i++) {
    let p = i; for (let r = i + 1; r < n; r++) if (Math.abs(A[r][i]) > Math.abs(A[p][i])) p = r;
    [A[i], A[p]] = [A[p], A[i]]; [b[i], b[p]] = [b[p], b[i]]; if (Math.abs(A[i][i]) < 1e-12) A[i][i] = 1e-12;
    for (let r = i + 1; r < n; r++) { const f = A[r][i] / A[i][i]; for (let c = i; c < n; c++) A[r][c] -= f * A[i][c]; b[r] -= f * b[i]; }
  }
  for (let i = n - 1; i >= 0; i--) { for (let c = i + 1; c < n; c++) b[i] -= A[i][c] * b[c]; b[i] /= A[i][i]; }
  return b;
}
function warpQuad(img, q) {
  const D = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const w = Math.max(16, Math.round(Math.max(D(q[0], q[1]), D(q[3], q[2])))), h = Math.max(16, Math.round(Math.max(D(q[0], q[3]), D(q[1], q[2]))));
  const A = [], b = [];
  [[0, 0], [w, 0], [w, h], [0, h]].forEach(([x, y], i) => {
    const [X, Y] = q[i]; A.push([x, y, 1, 0, 0, 0, -x * X, -y * X]); b.push(X); A.push([0, 0, 0, x, y, 1, -x * Y, -y * Y]); b.push(Y);
  });
  const k = solve(A, b);
  return remap(img, w, h, (x, y, p) => { const z = k[6] * x + k[7] * y + 1; p[0] = (k[0] * x + k[1] * y + k[2]) / z; p[1] = (k[3] * x + k[4] * y + k[5]) / z; });
}
function crop(img, x0, y0, w, h) { return remap(img, w, h, (x, y, p) => { p[0] = x + x0; p[1] = y + y0; }); }

// Polynomial fit that ignores outliers such as the notch a finger leaves in a page edge.
function polyfit(xs, ys, deg) {
  const n = xs.length; if (n < deg + 3) return null;
  const a = Math.min(...xs), b = Math.max(...xs), T = xs.map(x => 2 * (x - a) / (b - a || 1) - 1);
  let W = new Array(n).fill(1), c, res;
  for (let it = 0; it < 14; it++) {
    const A = Array.from({ length: deg + 1 }, () => new Array(deg + 1).fill(0)), B = new Array(deg + 1).fill(0);
    for (let i = 0; i < n; i++) { const p = [1]; for (let k = 1; k <= deg; k++) p[k] = p[k - 1] * T[i]; for (let r = 0; r <= deg; r++) { B[r] += W[i] * p[r] * ys[i]; for (let q = 0; q <= deg; q++) A[r][q] += W[i] * p[r] * p[q]; } }
    for (let r = 0; r <= deg; r++) A[r][r] += 1e-6 * n;
    c = solve(A, B); res = T.map((t, i) => { let v = 0; for (let k = deg; k >= 0; k--) v = v * t + c[k]; return Math.abs(v - ys[i]); });
    const s = Math.max(0.8, median(res) * 1.5) * 3; W = res.map(r => r < s ? (1 - (r / s) ** 2) ** 2 : 0.0001);
  }
  const f = x => { const t = clamp(2 * (x - a) / (b - a || 1) - 1, -1.06, 1.06); let v = 0; for (let k = deg; k >= 0; k--) v = v * t + c[k]; return v; };
  f.err = median(res); return f;
}

function skinMask(s, paper) {
  const { w, h, d } = s, m = new Uint8Array(w * h);
  const cr = (r, y) => (r - y) * 0.713, cb = (b, y) => (b - y) * 0.564;
  const pY = 0.299 * paper[0] + 0.587 * paper[1] + 0.114 * paper[2], pr = cr(paper[0], pY), pb = cb(paper[2], pY);
  for (let i = 0; i < m.length; i++) {
    const r = d[i * 4], g = d[i * 4 + 1], b = d[i * 4 + 2], Y = lum(d, i * 4), R = cr(r, Y), B = cb(b, Y);
    m[i] = Y > 40 && r > g && g > b * 0.85 && R > 8 && R < 52 && B < -4 && R - pr > 7 && B - pb < -3 ? 1 : 0;
  }
  return m;
}
function paperColour(s, mask) {
  const L = [], n = s.w * s.h; for (let i = 0; i < n; i += 3) if (!mask || mask[i]) L.push([lum(s.d, i * 4), i]);
  L.sort((a, b) => a[0] - b[0]); const cut = L.slice(Math.floor(L.length * 0.6), Math.floor(L.length * 0.9));
  return [0, 1, 2].map(k => median(cut.map(p => s.d[p[1] * 4 + k])));
}

// Fold of an open book: the darkest slanted line near the middle, else the emptiest column.
function findGutter(s, mask, box) {
  const { w } = s, g = grayOf(s), W = box.x1 - box.x0, H = box.y1 - box.y0, r = Math.max(4, Math.round(H / 60)), rows = [];
  for (let k = 2; k < 38; k++) {
    const y = Math.round(box.y0 + H * k / 40), row = new Float32Array(w);
    for (let x = box.x0; x <= box.x1; x++) { let v = 0; for (let q = -r; q <= r; q++) { const Y = clamp(y + q, box.y0, box.y1); if (mask[Y * w + x]) v = Math.max(v, g[Y * w + x]); } row[x] = v || NaN; }
    rows.push([y, row]);
  }
  const line = (a, b) => { let t = 0, n = 0; for (const [y, row] of rows) { const x = Math.round(a + (b - a) * (y - box.y0) / H), v = row[x]; if (v === v && v !== undefined) { t += v; n++; } } return n > 10 ? t / n : 255; };
  let best = 1e9, A = 0, B = 0; const off = W * 0.06;
  for (let c = box.x0 + W * 0.36; c <= box.x0 + W * 0.64; c++) for (let q = -8; q <= 8; q++) {
    const e = q * W * 0.006, v = line(c - e, c + e) - (line(c - e - off, c + e - off) + line(c - e + off, c + e + off)) / 2 + Math.abs(c - box.x0 - W / 2) / W * 8 + Math.abs(q) * 0.05;
    if (v < best) { best = v; A = c - e; B = c + e; }
  }
  // Rules running straight across mean a table, not two pages (unless the shadow of the fold is deep).
  let rules = 0; if (best < -5) for (let y = Math.round(box.y0 + H * 0.05), skip = 0; y < box.y0 + H * 0.95; y++) { if (skip-- > 0) continue; const c = A + (B - A) * (y - box.y0) / H; for (let t = -0.06; t <= 0.061; t += 0.01) { let hit = 0, n = 0; for (let q = -8; q <= 8; q++) { if (Math.abs(q) < 2) continue; const x = Math.round(c + q * W * 0.01), Y = Math.round(y + q * W * 0.01 * t); if (x < 0 || x >= w || Y < 5 || Y >= box.y1 - 5) continue; n++; let v = 255; for (let e = -1; e <= 1; e++) v = Math.min(v, g[(Y + e) * w + x]); if (v < Math.min(g[(Y - 5) * w + x], g[(Y + 5) * w + x]) * 0.9) hit++; } if (n > 10 && hit >= n - 1) { rules++; skip = 8; break; } } }
  if (best < -5) return { a: A, b: B, shadow: true, clear: true, rules, deep: best, table: rules > 2 && best > -45 };
  let bv = 1e9, bx = box.x0 + W / 2; const ink = [];
  for (let x = box.x0; x <= box.x1; x++) { let n = 0; for (let y = box.y0; y < box.y1; y += 2) n += g[y * w + x] < 150 ? 1 : 0; ink[x] = n; }
  const half = Math.round(W * 0.012);
  for (let x = Math.round(box.x0 + W * 0.42); x < box.x0 + W * 0.58; x++) { let n = 0; for (let q = -half; q <= half; q++) n += ink[x + q]; n += Math.abs(x - box.x0 - W / 2) / W * 20; if (n < bv) { bv = n; bx = x; } }
  return { a: bx, b: bx, shadow: false, clear: bv < (half * 2 + 1) * H / 2 * 0.012 };
}

/* ---------- straightening by the print itself ---------- */
const transpose = im => { const o = { w: im.h, h: im.w, d: new Uint8ClampedArray(im.d.length) }, a = new Uint32Array(im.d.buffer, im.d.byteOffset, im.w * im.h), b = new Uint32Array(o.d.buffer); for (let y = 0; y < im.h; y++) for (let x = 0; x < im.w; x++) b[x * im.h + y] = a[y * im.w + x]; return o; };

// Marks the size of printed characters. Long edges, shadows, rules, pictures and specks are left out.
function glyphs(s) {
  const { w, h } = s, g = grayOf(s), r = Math.max(6, Math.round(Math.max(w, h) / 60)), I = new Float64Array((w + 1) * (h + 1)), m = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) { let t = 0; for (let x = 0; x < w; x++) { t += g[y * w + x]; I[(y + 1) * (w + 1) + x + 1] = I[y * (w + 1) + x + 1] + t; } }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const a = Math.max(0, x - r), b = Math.min(w, x + r + 1), c = Math.max(0, y - r), e = Math.min(h, y + r + 1), v = (I[e * (w + 1) + b] - I[c * (w + 1) + b] - I[e * (w + 1) + a] + I[c * (w + 1) + a]) / ((b - a) * (e - c));
    m[y * w + x] = g[y * w + x] < v * 0.86 - 4 ? 1 : 0;
  }
  const { list } = components(m, w, h), big = Math.max(w, h) * 0.05;
  let L = list.filter(c => { const a = c.x1 - c.x0 + 1, b = c.y1 - c.y0 + 1; return c.area >= 5 && Math.max(a, b) >= 4 && Math.max(a, b) < big && Math.min(a, b) >= 2 && c.x0 > 1 && c.y0 > 1 && c.x1 < w - 2 && c.y1 < h - 2; });
  if (L.length < 30) return [];
  // Print has company of its own size on several sides; stains and wood grain do not.
  const size = median(L.map(c => Math.max(c.x1 - c.x0, c.y1 - c.y0) + 1)); L = L.filter(c => Math.max(c.x1 - c.x0, c.y1 - c.y0) + 1 < size * 4.5);
  const cell = Math.max(8, size * 3), B = new Map(); for (const c of L) { c.x = (c.x0 + c.x1) / 2; c.y = (c.y0 + c.y1) / 2; const k = (c.x / cell | 0) + ',' + (c.y / cell | 0); B.set(k, (B.get(k) || 0) + 1); }
  L = L.filter(c => { let n = 0; for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) n += B.get((c.x / cell + a | 0) + ',' + (c.y / cell + b | 0)) || 0; return n >= 5; });
  L.size = size; return L;
}

// Direction of the lines in each part of the page: turn until the rows separate best.
function slopes(L, w, h, fine) {
  const out = [], T = fine ? Math.max(w * 0.09, L.size * 7) : Math.max(w * 0.2, L.size * 11), U = Math.max(h * (fine ? 0.14 : 0.11), L.size * 9), nx = Math.max(3, Math.round(w / T * 2.4)), ny = Math.max(3, Math.round(h / U * 1.8)), bin = Math.max(1, L.size / 7);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const cx = T * 0.35 + (w - T * 0.7) * i / (nx - 1), cy = U * 0.35 + (h - U * 0.7) * j / (ny - 1), P = [];
    for (const c of L) if (Math.abs(c.x - cx) < T / 2 && Math.abs(c.y - cy) < U / 2) P.push([c.x - cx, c.y1 - cy, c.y0 - cy, Math.min(4, (c.x1 - c.x0 + 1) / L.size)]);
    if (P.length < (fine ? 10 : 14)) continue; const x0 = Math.min(...P.map(p => p[0])), x1 = Math.max(...P.map(p => p[0])); if (x1 - x0 < L.size * (fine ? 4.5 : 7)) continue;
    const N = Math.ceil(U * 2.4 / bin), score = a => { const H = new Float32Array(N + 2), V = new Float32Array(N + 2); let q = 0, W = 0; for (const [x, b, t, k] of P) { const u = (b - a * x) / bin + N / 2, v = (t - a * x) / bin + N / 2, e = u | 0, f = v | 0; if (e < 0 || f < 0 || e >= N || f >= N) continue; H[e] += k * (1 - u + e); H[e + 1] += k * (u - e); V[f] += k * (1 - v + f); V[f + 1] += k * (v - f); W += k; } for (let n = 0; n < N + 2; n++) q += H[n] * H[n] + V[n] * V[n] * 0.6; return q / (W * W || 1); };
    let best = -1, a = 0, sum = 0, n = 0; for (let k = -48; k <= 48; k++) { const v = score(k * 0.01) ; sum += v; n++; if (v > best) { best = v; a = k * 0.01; } }
    for (const d of [0.005, 0.0025]) for (const e of [-d, d]) { const v = score(a + e); if (v > best) { best = v; a += e; } }
    const c = best / (sum / n); if (c > 1.35 && Math.abs(a) < 0.47) out.push({ x: cx / w * 2 - 1, y: cy / h * 2 - 1, a, c: Math.min(3, c - 1.2) * Math.sqrt(Math.min(80, P.length)) });
  }
  return out;
}
const weigh = S => { let t = 0, n = 0; for (const s of S) { t += Math.min(0.2, Math.abs(s.a)) * s.c; n += s.c; } return { bend: n ? t / n : 0, sure: n, n: S.length }; };

// One smooth surface through all measured directions, ignoring those that disagree with it.
function surface(S, dx, dy) {
  const T = []; for (let i = 0; i <= dx; i++) for (let j = 0; j <= dy; j++) if (i + j <= Math.max(dx, dy) && (j < 2 || i < 4)) T.push([i, j]);
  const row = (x, y) => T.map(([i, j]) => x ** i * y ** j); let W = S.map(s => s.c), c;
  for (let it = 0; it < 12; it++) {
    const A = T.map(() => new Array(T.length).fill(0)), b = new Array(T.length).fill(0); let tot = 0;
    S.forEach((s, k) => { const r = row(s.x, s.y); tot += W[k]; for (let p = 0; p < T.length; p++) { b[p] += W[k] * r[p] * s.a; for (let q = 0; q < T.length; q++) A[p][q] += W[k] * r[p] * r[q]; } });
    for (let p = 1; p < T.length; p++) A[p][p] += tot * 0.004 * (T[p][0] + T[p][1]); c = solve(A, b);
    const e = S.map(s => Math.abs(row(s.x, s.y).reduce((t, v, i) => t + v * c[i], 0) - s.a)), k = Math.max(it < 6 ? 0.045 : 0.03, median(e) * 1.5) * 3; W = S.map((s, i) => e[i] < k ? s.c * (1 - (e[i] / k) ** 2) ** 2 : 0);
  }
  const f = (x, y) => clamp(row(clamp(x, -1.02, 1.02), clamp(y, -1.02, 1.02)).reduce((t, v, i) => t + v * c[i], 0), -0.6, 0.6);
  f.used = W.filter(v => v > 0).length; return f;
}
// Follow the lines from the middle of the page outwards. grid[j][i] = height in the source of output row j at column i.
function follow(f, w, h) {
  const N = 48, M = 48, G = Array.from({ length: M + 1 }, () => new Float32Array(N + 1)), dx = w / N;
  for (let j = 0; j <= M; j++) for (const d of [1, -1]) { let y = h * (j / M * 1.3 - 0.15); G[j][N / 2] = y; for (let i = N / 2; i !== (d > 0 ? N : 0); i += d) { const x = i * dx, k = f(x / w * 2 - 1, y / h * 2 - 1), m = f((x + d * dx / 2) / w * 2 - 1, (y + d * k * dx / 2) / h * 2 - 1); y += d * m * dx; G[j][i + d] = y; } }
  return (x, y) => { const a = clamp(x / w * N, 0, N - 0.001), b = clamp((y / h + 0.15) / 1.3 * M, 0, M - 0.001), i = a | 0, j = b | 0, u = a - i, v = b - j; return (G[j][i] * (1 - u) + G[j][i + 1] * u) * (1 - v) + (G[j + 1][i] * (1 - u) + G[j + 1][i + 1] * u) * v; };
}

// The common edge of the lines, as x = a + b*y, when enough lines agree on it.
function margin(P, w, h, side) {
  if (P.length < 7) return null; let best = 0, r = null; const tol = w * 0.006;
  for (let i = 0; i < P.length; i++) for (let j = i + 1; j < P.length; j++) { const dy = P[j][1] - P[i][1]; if (Math.abs(dy) < h * 0.25) continue; const b = (P[j][0] - P[i][0]) / dy; if (Math.abs(b) > 0.3) continue; const a = P[i][0] - b * P[i][1]; let n = 0, y0 = 1e9, y1 = -1e9; for (const [x, y] of P) if (Math.abs(x - a - b * y) < tol) { n++; y0 = Math.min(y0, y); y1 = Math.max(y1, y); } n -= Math.abs(b) * 2; if (y1 - y0 > h * 0.35 && n > best) { best = n; r = { a, b, n }; } }
  return r && r.n >= Math.max(6, P.length * 0.35) ? r : null;
}
function edges(L, w, h) {
  const S = L.slice().sort((a, b) => a.y1 - b.y1), rows = []; for (const c of S) { const r = rows.find(r => Math.abs(r.y - c.y1) < L.size * 0.6 && c.x0 < r.x1 + L.size * 8 && c.x1 > r.x0 - L.size * 8); if (r) { r.x0 = Math.min(r.x0, c.x0); r.x1 = Math.max(r.x1, c.x1); r.n++; r.y += (c.y1 - r.y) / r.n; } else rows.push({ y: c.y1, x0: c.x0, x1: c.x1, n: 1 }); }
  const R = rows.filter(r => r.n > 5 && r.x1 - r.x0 > L.size * 8); return { l: margin(R.map(r => [r.x0, r.y]), w, h), r: margin(R.map(r => [r.x1, r.y]), w, h), rows: R };
}

// Straighten one page. Every step is measured again afterwards and dropped unless the lines really became straighter.
function straighten(img, o) {
  const s = shrink(img, 1300), k = img.w / s.w; let L = glyphs(s); if (L.length < 40) return null;
  const T = transpose(s), LT = glyphs(T); let sh = slopes(L, s.w, s.h); const sv = LT.length ? slopes(LT, T.w, T.h) : [], vert = weigh(sv).sure > weigh(sh).sure * 1.25;
  const S = vert ? T : s; if (vert) { L = LT; sh = sv; } if (sh.length < 4) return null;
  const { w, h } = S, first = weigh(slopes(L, w, h, o.bend)); let maps = [], cur = S, now = first, G = L, mean = 0, bent = 0;
  for (let pass = 0; pass < 4; pass++) {
    if (pass) { sh = slopes(G, w, h, o.bend); }
    const rich = sh.length >= 14, f = surface(sh, o.bend && rich ? (pass ? 7 : 4) : 1, rich ? 2 : 1); if (f.used < 4) break; const y = follow(f, w, h), t = f(0, 0), spread = Math.max(...[-0.8, -0.4, 0, 0.4, 0.8].map(x => Math.abs(f(x, 0) - t)));
    const next = [...maps, y], at = (X, Y) => { for (let i = next.length - 1; i >= 0; i--) Y = next[i](X, Y); return Y; }, im = remap(S, w, h, (X, Y, p) => { p[0] = X; p[1] = at(X, Y); }, true), g = glyphs(im), q = g.length ? slopes(g, w, h, o.bend) : [], n = weigh(q);
    if (!(n.sure > first.sure * 0.85 && n.bend < now.bend * 0.93)) break; maps = next; cur = im; G = g; now = n; if (!pass) mean = t; bent = Math.max(bent, spread); if (now.bend < 0.004) break;
  }
  if (!maps.length) { maps = [(X, Y) => Y]; }
  // Uprights: the sides of the text block, else a plain turn by the same angle.
  const E = edges(G, w, h), my = h / 2; let bl = null, br = null; if (E.l) bl = E.l.b; if (E.r) br = E.r.b; const turn = -mean; if (bl === null && br === null) bl = br = turn; else { if (bl !== null && Math.abs(bl - turn) > 0.22) bl = null; if (br !== null && Math.abs(br - turn) > 0.22) br = null; bl ??= br ?? turn; br ??= bl; if (Math.abs(bl - br) > 0.16) bl = br = (bl + br) / 2; }
  const xl = E.l ? E.l.a + E.l.b * my : w * 0.12, xr = E.r ? E.r.a + E.r.b * my : w * 0.88, over = Math.max(1, xr - xl), X = (x, y) => { const t = (x - xl) / over; return x + (bl + (br - bl) * clamp(t, -0.3, 1.3)) * (y - my); };
  const at = (x, y, p) => { const a = X(x, y); let b = y; for (let i = maps.length - 1; i >= 0; i--) b = maps[i](a, b); p[0] = a; p[1] = b; };
  if (first.bend < 0.004 && Math.abs(bl) < 0.004 && Math.abs(br) < 0.004) return { vert, same: true, notes: [], S, L, k, at: (x, y, p) => { p[0] = x; p[1] = y; }, w, h };
  const notes = []; if (Math.abs(mean) > 0.005) notes.push('傾き ' + (Math.abs(mean) * 180 / Math.PI).toFixed(1) + '°'); if (bent > 0.02) notes.push('湾曲補正'); else if (!notes.length) notes.push('ゆがみ補正');
  return { vert, notes, S, k, at, w, h, before: first, after: now };
}

// How far the sheet reaches beyond the print: stop at the desk, the fold or the edge of the page, never inside the text.
function sheetBox(im, L, pad) {
  const { w, h } = im, g0 = grayOf(im), z = Math.max(6, Math.round(Math.max(L.size * 1.3, w * 0.014))), gw = Math.ceil(w / z), gh = Math.ceil(h / z), top = new Float32Array(gw * gh);
  // Brightness of the paper itself: the lightest spot of each small block, so that large letters and rules do not look like an edge.
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const j = (y / z | 0) * gw + (x / z | 0); if (g0[y * w + x] > top[j]) top[j] = g0[y * w + x]; }
  const rows = edges(L, w, h).rows.filter(r => r.n > 7); if (rows.length > 3) L = Object.assign(L.filter(c => rows.some(r => c.x0 >= r.x0 - 1 && c.x1 <= r.x1 + 1 && Math.abs(c.y1 - r.y) < L.size)), { size: L.size }); const q = (a, f) => { const b = Array.from(a).sort((x, y) => x - y); return b[Math.min(b.length - 1, Math.floor(b.length * f))]; }, xs = L.map(c => c.x0), xe = L.map(c => c.x1), ys = L.map(c => c.y0), ye = L.map(c => c.y1), b = { x0: Math.min(...xs), x1: Math.max(...xe), y0: Math.min(...ys), y1: Math.max(...ye) };
  const core = { x0: q(xs, 0.012), x1: q(xe, 0.988), y0: q(ys, 0.006), y1: q(ye, 0.994) }; const m = Math.round(L.size * 1.2);
  const line = (v, p, across) => { const A = across ? core.y0 : core.x0, B = across ? core.y1 : core.x1, a = []; for (let i = 1; i < 60; i++) { const t = Math.round(A + (B - A) * i / 60), x = across ? v : t, y = across ? t : v; if (x >= 0 && y >= 0 && x < w && y < h) a.push(top[(y / z | 0) * gw + (x / z | 0)]); } return a; };
  // The sheet ends where the brightness changes along most of its side and does not change back, as it does after a printed rule.
  const go = (from, dir, across) => {
    const lim = across ? w : h, step = Math.max(2, Math.round(lim / 260)), end = lim - 1, back = Math.round(lim * 0.03), at = v => line(clamp(v, 0, end), 0, across); let v = from + dir * m;
    const differs = (a, b) => { let n = 0; for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > Math.max(a[i], b[i]) * 0.17) n++; return n / (a.length || 1); };
    while (v > 0 && v < end) { const a = at(v - dir * Math.min(back, Math.abs(v - from) - m * 0.5)), far = v + dir * step * 3; if (differs(a, at(v)) > 0.5 && (far < 0 || far > end || (differs(a, at(far)) > 0.5 && differs(a, at(v + dir * step * 5)) > 0.5))) return v - dir * step; v += dir * step; }
    return clamp(v, 0, end); };
  const r = { x0: go(core.x0, -1, true), x1: go(core.x1, 1, true), y0: go(core.y0, -1, false), y1: go(core.y1, 1, false) };
  // Stray print between the block and the edge (page numbers, notes) stays in.
  return { x0: Math.max(0, Math.min(r.x0, core.x0 - m)), x1: Math.min(w - 1, Math.max(r.x1, core.x1 + m)), y0: Math.max(0, Math.min(r.y0, core.y0 - m)), y1: Math.min(h - 1, Math.max(r.y1, core.y1 + m)), core };
}

// Straighten and cut out in a single resampling of the original picture.
function flat(img, o) {
  const r = straighten(img, o); if (!r) return null; const { S, w, h, k, vert } = r, small = remap(S, w, h, r.at), L = glyphs(small); if (L.length < 30) return null;
  const b = o.crop ? sheetOnly(small, L) : { x0: 0, y0: 0, x1: w - 1, y1: h - 1 }, bw = b.x1 - b.x0 + 1, bh = b.y1 - b.y0 + 1, W = Math.round(bw * k), H = Math.round(bh * k), n = 64, C = new Float32Array((n + 1) * (n + 1) * 2), p = [0, 0];
  for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) { r.at(b.x0 + bw * i / n, b.y0 + bh * j / n, p); C[(j * (n + 1) + i) * 2] = p[0] * k; C[(j * (n + 1) + i) * 2 + 1] = p[1] * k; }
  const look = (x, y, q) => { const a = Math.min(n - 0.001, x * n), e = Math.min(n - 0.001, y * n), i = a | 0, j = e | 0, u = a - i, v = e - j, z = (j * (n + 1) + i) * 2, t = z + (n + 1) * 2; for (let c = 0; c < 2; c++) q[c] = (C[z + c] * (1 - u) + C[z + 2 + c] * u) * (1 - v) + (C[t + c] * (1 - u) + C[t + 2 + c] * u) * v; };
  const im = vert ? remap(img, H, W, (x, y, q) => { look(y / W, x / H, q); const t = q[0]; q[0] = q[1]; q[1] = t; }) : remap(img, W, H, (x, y, q) => look(x / W, y / H, q));
  if (o.crop) {
    r.notes.push('切り出し'); const c = b.core, pad = L.size, fx = bw / W, fy = bh / H, tb = new Float32Array(W * 2); for (let x = 0; x < W; x++) { const X = b.x0 + x * fx, mid = X > c.x0 - pad && X < c.x1 + pad; tb[x * 2] = mid ? Math.min(b.E.t(X), c.y0 - pad) : b.E.t(X); tb[x * 2 + 1] = mid ? Math.max(b.E.b(X), c.y1 + pad) : b.E.b(X); }
    // The desk beyond the four sides becomes blank.
    for (let y = 0; y < H; y++) { const Y = b.y0 + y * fy, mid = Y > c.y0 - pad && Y < c.y1 + pad, lo = mid ? Math.min(b.E.l(Y), c.x0 - pad) : b.E.l(Y), hi = mid ? Math.max(b.E.r(Y), c.x1 + pad) : b.E.r(Y); for (let x = 0; x < W; x++) { const X = b.x0 + x * fx; if ((X < lo || X > hi || Y < tb[x * 2] || Y > tb[x * 2 + 1]) && !(X > b.lo[Y | 0] && X < b.hi[Y | 0])) im.d[(vert ? x * im.w + y : y * im.w + x) * 4 + 3] = 0; } }
    for (let j = 3; j < im.d.length; j += 4) if (!im.d[j]) im.d[j] = 254;
  }
  return { im, notes: r.notes, info: r };
}

function eraseFingers(img) {
  const s = shrink(img, 700), { w, h } = s, paper = paperColour(s); let m = skinMask(s, paper);
  m = morph(morph(m, w, h, 1, false), w, h, 3, true);
  m = morph(m, w, h, 1, false); const { lab, list } = components(m, w, h), e = 0.015 * Math.max(w, h);
  let hit = list.filter(c => c.area > w * h * 0.0012 && c.area < w * h * 0.12 && (c.x0 < e || c.y0 < e || c.x1 > w - e || c.y1 > h - e)
    && c.area > (c.x1 - c.x0 + 1) * (c.y1 - c.y0 + 1) * 0.4 && Math.min(c.x1 - c.x0, c.y1 - c.y0) > w * 0.018);
  // A finger covers print; a stained or warmly lit part of the page still shows it. Never wipe anything with characters in it.
  if (hit.length) { const G = glyphs(s), n = new Map(); for (const g of G) { const c = lab[(g.y | 0) * w + (g.x | 0)]; let near = c; for (let q = -3; q <= 3 && !near; q++) near = lab[clamp((g.y | 0) + q, 0, h - 1) * w + clamp((g.x | 0) + q, 0, w - 1)]; if (near) n.set(near, (n.get(near) || 0) + 1); } hit = hit.filter(c => (n.get(c.id) || 0) < 4 && c.y1 - c.y0 < h * 0.4 && c.x1 - c.x0 < w * 0.4); }
  if (!hit.length) return { img, n: 0 };
  const ids = new Set(hit.map(c => c.id)); let q = new Uint8Array(w * h); for (let i = 0; i < q.length; i++) q[i] = ids.has(lab[i]) ? 1 : 0;
  q = morph(fillHoles(q, w, h), w, h, Math.round(Math.max(w, h) * 0.014), true);
  // Paper colour around the hole, spread inward from coarse to fine.
  let lv = [{ w, h, c: new Float32Array(w * h * 3), a: new Float32Array(w * h) }];
  const near = morph(q, w, h, 26, true), pl = 0.299 * paper[0] + 0.587 * paper[1] + 0.114 * paper[2];
  for (let i = 0; i < w * h; i++) if (!q[i] && (!near[i] || lum(s.d, i * 4) > pl * 0.82)) { lv[0].a[i] = 1; for (let k = 0; k < 3; k++) lv[0].c[i * 3 + k] = s.d[i * 4 + k]; }
  while (lv[lv.length - 1].w > 2 && lv[lv.length - 1].h > 2) {
    const p = lv[lv.length - 1], W = (p.w + 1) >> 1, H = (p.h + 1) >> 1, o = { w: W, h: H, c: new Float32Array(W * H * 3), a: new Float32Array(W * H) };
    for (let y = 0; y < p.h; y++) for (let x = 0; x < p.w; x++) { const i = y * p.w + x, j = (y >> 1) * W + (x >> 1); o.a[j] += p.a[i]; for (let k = 0; k < 3; k++) o.c[j * 3 + k] += p.c[i * 3 + k] * p.a[i]; }
    for (let j = 0; j < W * H; j++) if (o.a[j]) { for (let k = 0; k < 3; k++) o.c[j * 3 + k] /= o.a[j]; o.a[j] = Math.min(1, o.a[j]); }
    lv.push(o);
  }
  for (let l = lv.length - 2; l >= 0; l--) {
    const p = lv[l], u = lv[l + 1];
    for (let y = 0; y < p.h; y++) for (let x = 0; x < p.w; x++) {
      const i = y * p.w + x; if (p.a[i] >= 1) continue;
      const fx = clamp(x / 2 - 0.25, 0, u.w - 1.001), fy = clamp(y / 2 - 0.25, 0, u.h - 1.001), a = fx | 0, b = fy | 0, X = fx - a, Y = fy - b, j = b * u.w + a, r = Math.min(u.w - 1 - a, 1), t = Math.min(u.h - 1 - b, 1) * u.w;
      for (let k = 0; k < 3; k++) { const v = (u.c[j * 3 + k] * (1 - X) + u.c[(j + r) * 3 + k] * X) * (1 - Y) + (u.c[(j + t) * 3 + k] * (1 - X) + u.c[(j + t + r) * 3 + k] * X) * Y; p.c[i * 3 + k] = p.c[i * 3 + k] * p.a[i] + v * (1 - p.a[i]); }
      p.a[i] = 1;
    }
  }
  const o = { w: img.w, h: img.h, d: img.d.slice() }, c = lv[0].c;
  for (let y = 0; y < o.h; y++) { const Y = Math.min(h - 1, (y * h / o.h) | 0); for (let x = 0; x < o.w; x++) { const i = Y * w + Math.min(w - 1, (x * w / o.w) | 0); if (q[i]) { const j = (y * o.w + x) * 4; for (let k = 0; k < 3; k++) o.d[j + k] = c[i * 3 + k]; } } }
  return { img: o, n: hit.length };
}

function skewAngle(img) {
  const s = shrink(img, 800), { w, h } = s, g = grayOf(s), P = [], bg = localPaper(s, 24);
  for (let y = Math.round(h * 0.04); y < h * 0.96; y++) for (let x = Math.round(w * 0.04); x < w * 0.96; x++) { const i = y * w + x; if (g[i] < bg.at(x, y) * 0.7) P.push(x - w / 2, y - h / 2); }
  if (P.length < 400) return 0;
  const st = Math.max(1, Math.floor(P.length / 2 / 40000)) * 2, D = Math.ceil(Math.hypot(w, h)), score = a => {
    const c = Math.cos(a), t = Math.sin(a), H = new Float32Array(D * 2), V = new Float32Array(D * 2);
    for (let i = 0; i < P.length; i += st) { H[(P[i + 1] * c - P[i] * t + D) | 0]++; V[(P[i] * c + P[i + 1] * t + D) | 0]++; }
    let p = 0, q = 0; for (let i = 1; i < D * 2; i++) { p += (H[i] - H[i - 1]) ** 2; q += (V[i] - V[i - 1]) ** 2; } return Math.max(p, q);
  };
  const R = Math.PI / 180, z = score(0); let b = 0, bs = z;
  for (let a = -14; a <= 14; a += 0.5) { const v = score(a * R); if (v > bs) { bs = v; b = a; } }
  const c = b; for (let a = c - 0.5; a <= c + 0.5; a += 0.1) { const v = score(a * R); if (v > bs) { bs = v; b = a; } }
  return bs > z * 1.08 ? b * R : 0;
}
function rotate(img, a) {
  const c = Math.cos(a), s = Math.sin(a), X = img.w / 2, Y = img.h / 2;
  return remap(img, img.w, img.h, (x, y, p) => { p[0] = X + (x - X) * c - (y - Y) * s; p[1] = Y + (x - X) * s + (y - Y) * c; });
}

// Local brightness of blank paper, on a coarse grid. Dark pictures borrow from their surroundings.
function localPaper(img, n) {
  const st = Math.max(4, Math.round(Math.max(img.w, img.h) / n)), W = Math.ceil(img.w / st), H = Math.ceil(img.h / st), c = [0, 1, 2].map(() => new Float32Array(W * H)), L = new Float32Array(W * H), F = new Float32Array(W * H), sk = Math.max(1, Math.round(st / 14));
  for (let by = 0; by < H; by++) for (let bx = 0; bx < W; bx++) {
    const v = []; for (let y = by * st; y < Math.min(img.h, by * st + st); y += sk) for (let x = bx * st; x < Math.min(img.w, bx * st + st); x += sk) { const i = (y * img.w + x) * 4; if (img.d[i + 3] !== 254) v.push([lum(img.d, i), i]); }
    v.sort((a, b) => a[0] - b[0]); const q = v.slice(Math.floor(v.length * 0.8), Math.max(1, Math.ceil(v.length * 0.96))), j = by * W + bx;
    for (let k = 0; k < 3; k++) c[k][j] = q.reduce((t, p) => t + img.d[p[1] + k], 0) / (q.length || 1); L[j] = 0.299 * c[0][j] + 0.587 * c[1][j] + 0.114 * c[2][j]; F[j] = v.length ? 1 - v[Math.floor(v.length * 0.45)][0] / (L[j] || 1) : 1;
  }
  const lit = Array.from(L).filter(v => v > 0).sort((a, b) => a - b), top = lit[Math.floor(lit.length * 0.8)] || 0;
  let ok = Array.from(L, v => v > top * 0.62);
  // A shadow darkens the paper little by little: follow it from the lit part. Pictures start abruptly or are uneven inside.
  for (let more = true; more;) { more = false; for (let j = 0; j < W * H; j++) if (!ok[j] && L[j] > top * 0.2 && F[j] < 0.16) { const x = j % W, y = (j / W) | 0; if ((x && ok[j - 1] && L[j] > L[j - 1] * 0.68) || (x < W - 1 && ok[j + 1] && L[j] > L[j + 1] * 0.68) || (y && ok[j - W] && L[j] > L[j - W] * 0.68) || (y < H - 1 && ok[j + W] && L[j] > L[j + W] * 0.68)) ok[j] = more = true; } }
  for (let it = 0; it < W + H && ok.includes(false) && ok.includes(true); it++) { const nx = ok.slice(); for (let j = 0; j < W * H; j++) if (!ok[j]) { const x = j % W, y = (j / W) | 0, N = [x && j - 1, x < W - 1 && j + 1, y && j - W, y < H - 1 && j + W].filter(q => q !== false && q !== 0 && ok[q]); if (N.length) { for (const a of c) a[j] = N.reduce((t, q) => t + a[q], 0) / N.length; nx[j] = true; } } ok = nx; }
  const get = (a, x, y) => { const fx = clamp(x / st - 0.5, 0, W - 1), fy = clamp(y / st - 0.5, 0, H - 1), i = fx | 0, j = fy | 0, X = fx - i, Y = fy - j, r = i + 1 < W ? 1 : 0, t = j + 1 < H ? W : 0, q = j * W + i; return (a[q] * (1 - X) + a[q + r] * X) * (1 - Y) + (a[q + t] * (1 - X) + a[q + t + r] * X) * Y; };
  return { at: (x, y) => 0.299 * get(c[0], x, y) + 0.587 * get(c[1], x, y) + 0.114 * get(c[2], x, y), rgb: (x, y, o) => { for (let k = 0; k < 3; k++) o[k] = get(c[k], x, y); } };
}

// Even lighting, drop show-through, darken text. Also reports how much real ink the page holds.
function enhance(img, o) {
  const { w, h } = img, bg = localPaper(img, 26), n = w * h, out = { w, h, d: new Uint8ClampedArray(n * 4) }, G = new Uint8Array(n), c = [0, 0, 0], d = out.d;
  for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) {
    if (!(x & 3)) bg.rgb(x, y, c); const j = i * 4;
    d[j] = img.d[j] * 252 / Math.max(30, c[0]); d[j + 1] = img.d[j + 1] * 252 / Math.max(30, c[1]); d[j + 2] = img.d[j + 2] * 252 / Math.max(30, c[2]); d[j + 3] = 255; G[i] = lum(d, j);
  }
  for (let i = 0; i < n; i++) if (img.d[i * 4 + 3] === 254) { d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = 255; G[i] = 255; }
  const hist = new Array(256).fill(0); let nk = 0; for (let i = 0; i < n; i++) if (G[i] < 225) { hist[G[i]]++; nk++; }
  let acc = 0, dark = 0; for (; dark < 225 && acc < nk * 0.06; dark++) acc += hist[dark]; if (nk < n * 0.00003) dark = 60;
  const b = o.bleed / 100, weak = 238, strong = Math.min(dark + (255 - dark) * (0.72 - 0.3 * b), 200);
  // Pale marks survive only where they join a dark stroke: show-through never does.
  const m = new Uint8Array(n), st = new Int32Array(n), mx = w * 0.035, my = h * 0.03, minA = Math.max(5, n / 250000); let ink = 0;
  for (let s = 0; s < n; s++) {
    if (m[s] || G[s] >= strong) continue; let q = 0, a = 0, inside = 0; st[q++] = s; m[s] = 1;
    while (q) { const p = st[--q], x = p % w, y = (p / w) | 0; if (G[p] < strong) { a++; if (x > mx && y > my && x < w - mx && y < h - my) inside++; } const lim = Math.min(weak, G[p] + 95);
      if (x && !m[p - 1] && G[p - 1] < lim) { m[p - 1] = 1; st[q++] = p - 1; } if (x < w - 1 && !m[p + 1] && G[p + 1] < lim) { m[p + 1] = 1; st[q++] = p + 1; }
      if (y && !m[p - w] && G[p - w] < lim) { m[p - w] = 1; st[q++] = p - w; } if (y < h - 1 && !m[p + w] && G[p + w] < lim) { m[p + w] = 1; st[q++] = p + w; } }
    if (a >= minA) ink += inside;
  }
  out.ink = ink / n * 100;
  if (o.color === 'raw') { for (let j = 0; j < img.d.length; j += 4) if (img.d[j + 3] === 254) img.d[j] = img.d[j + 1] = img.d[j + 2] = img.d[j + 3] = 255; }
  if (o.color === 'raw') return { w, h, d: img.d, ink: out.ink };
  const near = b > 0 ? morph(m, w, h, 1, true) : null, k = o.crisp / 100, lo = Math.min(dark, 170) * (0.35 + 0.5 * k), hi = 250 - 22 * k, lut = new Float32Array(256);
  for (let i = 0; i < 256; i++) { const t = clamp((i - lo) / (hi - lo), 0, 1); lut[i] = 255 * t ** (1 + 0.5 * k); }
  const cut = o.color === 'mono' ? Math.max(110, (dark + 250) / 2) : 0;
  for (let i = 0; i < n; i++) {
    const j = i * 4; let L = G[i]; const sat = Math.max(d[j], d[j + 1], d[j + 2]) - Math.min(d[j], d[j + 1], d[j + 2]);
    if (near && !near[i] && (L > 255 - 110 * b || L > strong) && sat < 26 + 50 * b) { d[j] = d[j + 1] = d[j + 2] = 255; continue; }
    if (k > 0) { const x = i % w; if (x && x < w - 1 && i > w && i < n - w) L = clamp(L + k * 0.9 * (L - (G[i - 1] + G[i + 1] + G[i - w] + G[i + w]) / 4), 0, 255); }
    if (o.color === 'mono') { d[j] = d[j + 1] = d[j + 2] = L < cut ? 0 : 255; continue; }
    const v = lut[L | 0]; if (o.color === 'gray') { d[j] = d[j + 1] = d[j + 2] = v; continue; }
    const r = G[i] > 4 ? v / G[i] : 0; if (v > 252) { const e = sat > 30 ? 0 : 1; if (e) { d[j] = d[j + 1] = d[j + 2] = 255; continue; } }
    for (let q = 0; q < 3; q++) d[j + q] = v + (d[j + q] - G[i]) * (0.4 + 0.6 * Math.min(1.2, r + 0.3));
  }
  return out;
}

function trim(img, f) { const x = Math.round(img.w * f), y = Math.round(img.h * f); return crop(img, x, y, img.w - 2 * x, img.h - 2 * y); }

// A first look: is there anything to scan, which way do the lines run, and where is a good sample of print?
function survey(img) {
  const s = shrink(img, 1300), g = grayOf(s), H = new Array(256).fill(0); for (const v of g) H[v | 0]++; const at = f => { let n = 0, i = 0; for (; i < 255 && n < g.length * f; i++) n += H[i]; return i; };
  const light = at(0.9), range = at(0.95) - at(0.05), L = glyphs(s), out = { dark: light < 58 || (light < 85 && range < 40), light, range, n: L.length }; if (L.length < 40) return out;
  const T = transpose(s), LT = glyphs(T), h = weigh(slopes(L, s.w, s.h)), v = LT.length ? weigh(slopes(LT, T.w, T.h)) : { sure: 0 }; out.sure = Math.max(h.sure, v.sure); out.along = v.sure > h.sure * 1.25 ? 'y' : 'x';
  // The square with the most characters.
  const side = Math.min(L.size * 17, s.w, s.h); let best = -1; for (let j = 0; j < 9; j++) for (let i = 0; i < 9; i++) { const x = (s.w - side) * i / 8, y = (s.h - side) * j / 8; let n = 0; for (const c of L) if (c.x > x && c.y > y && c.x < x + side && c.y < y + side) n++; if (n > best) { best = n; out.box = [x / s.w, y / s.h, side / s.w, side / s.h]; } }
  out.size = L.size / Math.max(s.w, s.h); return out;
}

// White out everything beyond the sheet and say how far the sheet reaches. Works outward from the print, so print is never lost.
function sheetOnly(im, L) {
  const { w, h } = im, z = Math.max(6, Math.round(Math.max(L.size * 1.1, w * 0.012))), gw = Math.ceil(w / z), gh = Math.ceil(h / z), n = gw * gh, top = new Float32Array(n), C = [0, 1, 2].map(() => new Float32Array(n));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const j = (y / z | 0) * gw + (x / z | 0), i = (y * w + x) * 4, l = lum(im.d, i); if (l > top[j]) { top[j] = l; for (let c = 0; c < 3; c++) C[c][j] = im.d[i + c]; } }
  // Grain in a wooden desk can pass for print: only marks standing on paper count.
  const under = c => { const J = []; for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) J.push(clamp((c.y / z | 0) + b, 0, gh - 1) * gw + clamp((c.x / z | 0) + a, 0, gw - 1)); const j = J.sort((p, q) => top[p] - top[q])[4], v = Math.max(12, top[j]); return [v, C[0][j] / v, C[2][j] / v]; };
  const U = L.map(under), mid = [0, 1, 2].map(q => median(U.map(u => u[q]))), good = L.filter((c, i) => U[i][0] > mid[0] * 0.62 && Math.abs(U[i][1] - mid[1]) < 0.13 && Math.abs(U[i][2] - mid[2]) < 0.17); if (good.length > Math.max(30, L.length * 0.5)) { good.size = L.size; L = good; }
  const b = sheetBox(im, L), k = b.core;
  const gx0 = k.x0 / z | 0, gx1 = Math.min(gw - 1, k.x1 / z | 0), gy0 = k.y0 / z | 0, gy1 = Math.min(gh - 1, k.y1 / z | 0), on = new Uint8Array(n), q = [], tone = j => { const m = Math.max(12, top[j]); return [C[0][j] / m, C[2][j] / m]; };
  const ref = median(Array.from(top).filter((v, j) => { const x = j % gw, y = j / gw | 0; return x >= gx0 && x <= gx1 && y >= gy0 && y <= gy1; })), hue = [0, 1].map(c => { const a = []; for (let y = gy0; y <= gy1; y++) for (let x = gx0; x <= gx1; x++) a.push(tone(y * gw + x)[c]); return median(a); });
  for (let y = gy0; y <= gy1; y++) for (let x = gx0; x <= gx1; x++) { on[y * gw + x] = 1; q.push(y * gw + x); }
  while (q.length) { const j = q.pop(), x = j % gw, y = j / gw | 0; for (const [a, e] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]]) { if (a < 0 || e < 0 || a >= gw || e >= gh) continue; const i = e * gw + a; if (on[i]) continue; const t = tone(i), from = Math.min(ref, Math.max(top[j], ref * 0.5)); if (top[i] < from * 0.89 || top[i] < ref * 0.52 || Math.abs(t[0] - hue[0]) > 0.1 || Math.abs(t[1] - hue[1]) > 0.14) continue; on[i] = 1; q.push(i); } }
  // Each side is one smooth line through where the paper ends; a finger or a stain sticking out does not move it. Pictures inside stay.
  const open = Math.max(1, Math.round(Math.min(gw, gh) * 0.03)), O = morph(morph(on, gw, gh, open, false), gw, gh, open, true), S = { l: [[], []], r: [[], []], t: [[], []], b: [[], []] }, put = (e, a, v) => { S[e][0].push(a * z + z / 2); S[e][1].push(v); };
  for (let y = 0; y < gh; y++) { let a = -1, e = -1; for (let x = 0; x < gw; x++) if (O[y * gw + x]) { if (a < 0) a = x; e = x; } if (a >= 0 && e - a > (gx1 - gx0) * 0.6) { put('l', y, a * z); put('r', y, (e + 1) * z); } }
  for (let x = 0; x < gw; x++) { let a = -1, e = -1; for (let y = 0; y < gh; y++) if (O[y * gw + x]) { if (a < 0) a = y; e = y; } if (a >= 0 && e - a > (gy1 - gy0) * 0.6) { put('t', x, a * z); put('b', x, (e + 1) * z); } }
  const side = (e, lim, out) => { const f = S[e][0].length > 8 && polyfit(S[e][0], S[e][1], 2), far = median(S[e][1]); if (!S[e][0].length) return () => out < 0 ? 0 : lim; const at = f || (() => far); return far < z * 1.5 && out < 0 ? () => 0 : far > lim - z * 1.5 && out > 0 ? () => lim : v => at(v) - out * z * 1.05; };
  const E = { l: side('l', w, -1), r: side('r', w, 1), t: side('t', h, -1), b: side('b', h, 1) }, span = (f, a, b, pick) => pick(...[0, 1, 2, 3, 4, 5, 6].map(i => f(a + (b - a) * i / 6)));
  let box = { x0: clamp(span(E.l, k.y0, k.y1, Math.min), 0, w), x1: clamp(span(E.r, k.y0, k.y1, Math.max), 0, w - 1), y0: clamp(span(E.t, k.x0, k.x1, Math.min), 0, h), y1: clamp(span(E.b, k.x0, k.x1, Math.max), 0, h - 1) };
  // The block of pages under this one shows as several long lines side by side: end the sheet at the first.
  const g = grayOf(im), lines = x => { let c = 0, t = 0; for (let y = Math.round(k.y0); y < k.y1; y += 3) { t++; for (let d = 0; d < 7; d++) { const X = clamp(x + d, 6, w - 7), v = g[y * w + X]; if (v < g[y * w + X - 5] * 0.955 && v < g[y * w + X + 5] * 0.955) { c++; break; } } } return c / t; };
  for (const dir of [-1, 1]) { const from = Math.round((dir < 0 ? k.x0 - 7 : k.x1) + dir * L.size * 1.2), end = dir < 0 ? box.x0 : box.x1 - 7; let first = null, hits = 0; for (let x = from; dir < 0 ? x > end : x < end; x += dir * 7) { if (lines(x) > 0.5) { first ??= x; hits++; } else if (first !== null && Math.abs(x - first) > w * 0.07) { if (hits < 3) { first = null; hits = 0; } else break; } } if (hits >= 3) { if (dir < 0) box.x0 = Math.max(box.x0, first + 7); else box.x1 = Math.min(box.x1, first); } }
  const m = L.size; box = { x0: Math.max(0, Math.min(box.x0, k.x0 - m)), x1: Math.min(w - 1, Math.max(box.x1, k.x1 + m)), y0: Math.max(0, Math.min(box.y0, k.y0 - m)), y1: Math.min(h - 1, Math.max(box.y1, k.y1 + m)) };
  // Whole lines of print always stay, wherever the edge was thought to be.
  const lines2 = edges(L, w, h).rows.filter(r => r.n > 5 && r.x0 > k.x0 - m * 4 && r.x1 < k.x1 + m * 4), lo = new Float32Array(h + 1).fill(1e9), hi = new Float32Array(h + 1).fill(-1e9);
  for (const r of lines2) for (let y = Math.max(0, Math.round(r.y - m * 2)); y <= Math.min(h, r.y + m); y++) { lo[y] = Math.min(lo[y], r.x0 - m * 0.8); hi[y] = Math.max(hi[y], r.x1 + m * 0.8); }
  if (lines2.length) { box.x0 = Math.max(0, Math.min(box.x0, Math.min(...lines2.map(r => r.x0)) - m)); box.x1 = Math.min(w - 1, Math.max(box.x1, Math.max(...lines2.map(r => r.x1)) + m)); }
  return { ...box, core: k, E, lo, hi };
}

const inside = (q, x, y, slack) => q.every((a, i) => { const b = q[(i + 1) % 4], n = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1; return ((b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0])) / n > -slack; });
const areaOf = q => Math.abs(q.reduce((t, a, i) => { const b = q[(i + 1) % 4]; return t + a[0] * b[1] - b[0] * a[1]; }, 0)) / 2;
// A sheet counts as found only when its outline really is four-sided and no print lies outside it.
function sheetQuad(m, area, w, h, L, f) { const q = quadOf(m, w, h); if (!q) return null; const r = area / (areaOf(q.quad) || 1); if (r < 0.93 || r > 1.06 || area < q.fill * 0.72) return null; if (L && L.length > 30 && L.filter(c => !inside(q.quad, c.x * f, c.y * f, 2)).length > L.length * 0.02) return null; return q; }

function process(img, o) {
  const s = shrink(img, 900), k = img.w / s.w, up = q => q.map(p => [p[0] * k, p[1] * k]), A = s.w * s.h, parts = [];
  const add = (im, notes, crop) => parts.push({ im, notes, crop });
  if (o.quad) add(warpQuad(img, o.quad), ['手動切り出し'], false);
  else {
    const big = shrink(img, 1300), L = glyphs(big), f = s.w / big.w, { mask, borderL, border } = paperMask(s, o.multi), { lab, list } = components(mask, s.w, s.h);
    if (o.multi) {
      const Q = list.filter(c => c.area > A * 0.006 && Math.min(c.x1 - c.x0, c.y1 - c.y0) > 24).map(c => ({ c, q: sheetQuad(keep(lab, c.id), c.area, s.w, s.h) })).filter(e => e.q);
      const rowH = median(Q.map(e => e.c.y1 - e.c.y0)) * 0.6 || 1; Q.sort((a, b) => Math.round((a.c.y0 - b.c.y0) / rowH) || a.c.x0 - b.c.x0);
      for (const { q } of Q) add(trim(warpQuad(img, up(q.quad)), 0.008), Q.length > 1 ? ['個別に切り出し'] : ['切り出し'], false);
    }
    if (!parts.length) {
      const top = list.slice().sort((a, b) => b.area - a.area)[0]; let m = null, quad = null, box = { x0: 0, y0: 0, x1: s.w - 1, y1: s.h - 1 };
      if (top && top.area > A * 0.15 && top.area < A * 0.985) {
        const cand = keep(lab, top.id), c = paperColour(s, cand);
        if (Math.max(...c.map((v, i) => Math.abs(v - border[i]))) > 14 && 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2] > Math.min(borderL + 8, 215)) { m = cand; box = top; quad = sheetQuad(cand, top.area, s.w, s.h, L, f); }
      }
      let g = null;
      if (o.split) {
        const at = (k, q) => { const b = L.map(c => c[k]).sort((x, y) => x - y); return b[Math.floor((b.length - 1) * q)] * f; }, text = L.length > 80 ? { x0: Math.round(at('x0', 0.01)), x1: Math.round(at('x1', 0.99)), y0: Math.round(at('y0', 0.01)), y1: Math.round(at('y1', 0.99)) } : null;
        const wide = b => (b.x1 - b.x0) / (b.y1 - b.y0) > 1.08, b = m && wide(box) ? box : text && wide(text) ? text : !m && !text && wide(box) ? box : null;
        if (b) {
          g = findGutter(s, b === box && m ? new Uint8Array(A).fill(1) : new Uint8Array(A).fill(1), b); g.y0 = b.y0; g.h = b.y1 - b.y0; const x = y => g.a + (g.b - g.a) * (y - g.y0) / g.h;
          // A fold never runs through words.
          if (L.length > 80 && L.filter(c => c.x0 * f < x(c.y * f) - 1 && c.x1 * f > x(c.y * f) + 1).length > Math.max(3, L.length * 0.01) || !g.clear || g.table) g = null; else { g.top = x(0); g.end = x(s.h); }
        }
      }
      if (g) for (const side of o.rtl ? ['r', 'l'] : ['l', 'r']) add(warpQuad(img, up(side === 'l' ? [[0, 0], [g.top, 0], [g.end, s.h], [0, s.h]] : [[g.top, 0], [s.w, 0], [s.w, s.h], [g.end, s.h]])), ['見開き分割'], o.crop);
      else if (quad && o.crop && !o.split) add(trim(warpQuad(img, up(quad.quad)), 0.006), ['切り出し'], false);
      else add(img, [], o.crop);
    }
  }
  return parts.map(({ im, notes, crop }) => {
    if (o.finger) { const r = eraseFingers(im); im = r.img; if (r.n) notes.push('指を消去'); }
    const r = o.deskew || o.dewarp || crop ? flat(im, { bend: o.dewarp, crop }) : null;
    let vert = false; if (r) { im = r.im; notes.push(...r.notes); vert = r.info.vert; }
    else if (crop) { const t = shrink(im, 900), M = paperMask(t, false), C = components(M.mask, t.w, t.h), b = C.list.sort((a, b) => b.area - a.area)[0], q = b && b.area > t.w * t.h * 0.15 && b.area < t.w * t.h * 0.985 && sheetQuad(keep(C.lab, b.id), b.area, t.w, t.h, glyphs(t), 1); if (q) { const z = im.w / t.w; im = trim(warpQuad(im, q.quad.map(p => [p[0] * z, p[1] * z])), 0.006); notes.push('切り出し'); } }
    const e = enhance(im, o); if (o.bleed > 0 && o.color !== 'raw') notes.push('裏写り除去');
    return { w: e.w, h: e.h, d: e.d, ink: e.ink, notes, vert };
  });
}

if (typeof module !== 'undefined') module.exports = { components, process, shrink, skewAngle, eraseFingers, glyphs, slopes, weigh, straighten, survey };
else importScripts('numbers.js?v=5'), self.onmessage = e => {
  const { id, w, h, buf, opt } = e.data;
  try { if (e.data.num) return self.postMessage({ id, pages: Numbers.find({ w, h, d: new Uint8ClampedArray(buf) }, components) }); if (e.data.look) return self.postMessage({ id, pages: survey({ w, h, d: new Uint8ClampedArray(buf) }) }); const r = process({ w, h, d: new Uint8ClampedArray(buf) }, opt); for (const p of r) p.nums = Numbers.find(p, components); self.postMessage({ id, pages: r }, [...new Set(r.map(p => p.d.buffer))]); }
  catch (err) { self.postMessage({ id, error: String(err && err.message || err) }); }
};
}
