// Scanner image pipeline. Runs as a Web Worker in the page, and as a plain module in Node for tests.
// An image is {w, h, d} where d is RGBA bytes.
{
const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
const lum = (d, i) => 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
// Small lists are put in order in one reused strip: far quicker than sorting a new array for every dot.
const strip = new Float64Array(4096), into = (n, v) => { let i = n; while (i > 0 && strip[i - 1] > v) { strip[i] = strip[i - 1]; i--; } strip[i] = v; };
const blank = (w, h) => ({ w, h, d: new Uint8ClampedArray(w * h * 4).fill(255) });

function shrink(img, max) {
  const s = Math.min(1, max / Math.max(img.w, img.h));
  const w = Math.max(1, Math.round(img.w * s)), h = Math.max(1, Math.round(img.h * s));
  const o = blank(w, h), d = img.d, iw = img.w, O = o.d, A = new Int32Array(w), B = new Int32Array(w); for (let x = 0; x < w; x++) { A[x] = Math.floor(x * iw / w); B[x] = Math.max(A[x] + 1, Math.floor((x + 1) * iw / w)); }
  for (let y = 0; y < h; y++) {
    const y0 = Math.floor(y * img.h / h), y1 = Math.max(y0 + 1, Math.floor((y + 1) * img.h / h));
    for (let x = 0; x < w; x++) {
      const x0 = A[x], x1 = B[x];
      let r = 0, g = 0, b = 0, n = 0, gone = 0, hand = 0;
      for (let yy = y0; yy < y1; yy++) for (let i = (yy * iw + x0) * 4, e = (yy * iw + x1) * 4; i < e; i += 4) {
        r += d[i]; g += d[i + 1]; b += d[i + 2]; n++; const a = d[i + 3]; if (a !== 255) { if (a === 254) gone = 1; else if (a === 253) hand = 1; }
      }
      const j = (y * w + x) * 4; O[j] = r / n; O[j + 1] = g / n; O[j + 2] = b / n; if (gone) O[j + 3] = 254; else if (hand) O[j + 3] = 253;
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
    const v = Math.min(255, Math.sqrt((a * a + c * c + e * e) / 3) * 1.3); if (d[i * 4 + 3] === 253) continue; dist[i] = v; hist[v | 0]++;
  }
  const t = Math.max(multi ? 14 : 20, otsu(hist) * 0.6);
  let m = new Uint8Array(w * h); for (let i = 0; i < m.length; i++) m[i] = dist[i] > t ? 1 : 0;
  if (multi && L > 170) m = morph(morph(m, w, h, Math.round(w * 0.02), true), w, h, Math.round(w * 0.014), false);
  m = fillHoles(m, w, h);
  const k = Math.max(1, Math.round(Math.max(w, h) / 300));
  m = morph(morph(m, w, h, k, false), w, h, k, true); for (let i = 0; i < m.length; i++) if (d[i * 4 + 3] === 253) m[i] = 0;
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
  const o = blank(w, h), O = o.d, { d } = img, W = img.w, H = img.h, W4 = W * 4, p = [0.5, 0.5];
  for (let y = 0, j = 0; y < h; y++) for (let x = 0; x < w; x++, j += 4) {
    map(x, y, p); let sx = p[0], sy = p[1];
    if (white && (sx < -1 || sy < -1 || sx > W || sy > H)) continue;
    // Beyond the picture there is nothing: mark it blank instead of smearing the last row of dots.
    if (sx < -1.5 || sy < -1.5 || sx > W + 0.5 || sy > H + 0.5) O[j + 3] = 254;
    sx = clamp(sx, 0, W - 1.001); sy = clamp(sy, 0, H - 1.001);
    const x0 = sx | 0, y0 = sy | 0, fx = sx - x0, fy = sy - y0, i = (y0 * W + x0) * 4, k = i + (y0 + 1 < H ? W4 : 0), e = x0 + 1 < W ? 4 : 0;
    const a = (1 - fx) * (1 - fy), b = fx * (1 - fy), c = (1 - fx) * fy, g = fx * fy;
    const m = i + e, n = k + e; if (d[i + 3] === 254 || d[n + 3] === 254) O[j + 3] = 254; else if (d[i + 3] === 253 && O[j + 3] === 255) O[j + 3] = 253;
    O[j] = d[i] * a + d[m] * b + d[k] * c + d[n] * g; O[j + 1] = d[i + 1] * a + d[m + 1] * b + d[k + 1] * c + d[n + 1] * g; O[j + 2] = d[i + 2] * a + d[m + 2] * b + d[k + 2] * c + d[n + 2] * g;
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
function findGutter(s, mask, box, words, sheet) {
  const { w } = s, g = grayOf(s), W = box.x1 - box.x0, H = box.y1 - box.y0, r = Math.max(4, Math.round(H / 60)), rows = [];
  for (let k = 2; k < 38; k++) {
    const y = Math.round(box.y0 + H * k / 40), row = new Float32Array(w);
    for (let x = box.x0; x <= box.x1; x++) { let v = 0; for (let q = -r; q <= r; q++) { const Y = clamp(y + q, box.y0, box.y1); if (mask[Y * w + x]) v = Math.max(v, g[Y * w + x]); } row[x] = v || NaN; }
    rows.push([y, row]);
  }
  const line = (a, b) => { let t = 0, n = 0; for (const [y, row] of rows) { const x = Math.round(a + (b - a) * (y - box.y0) / H), v = row[x]; if (v === v && v !== undefined) { t += v; n++; } } return n > 10 ? t / n : 255; };
  let best = 1e9, A = 0, B = 0; const off = W * 0.06;
  for (let c = box.x0 + W * 0.36; c <= box.x0 + W * 0.64; c++) for (let q = -8; q <= 8; q++) {
    const e = q * W * 0.006, v = line(c - e, c + e) - (line(c - e - off, c + e - off) + line(c - e + off, c + e + off)) / 2 + (sheet ? ((c - box.x0 - W / 2) / W / 0.05) ** 2 * 1.6 : 0) + Math.abs(c - box.x0 - W / 2) / W * 8 + Math.abs(q) * 0.05;
    if (v < best && !(words && words(c - e, c + e))) { best = v; A = c - e; B = c + e; }
  }
  // Light falls from one side: the darkest line then lies on the slope beyond the fold. The fold itself is where the tone breaks off.
  if (best < (sheet === 2 ? -1 : -5)) {
    const step = (a, b) => { let t = 0, n = 0, m = 0; for (const [y, row] of rows) { const x = Math.round(a + (b - a) * (y - box.y0) / H); let p = 0, q = 0, c = 0; for (let k = 1; k <= 3; k++) { const u = row[x - k], v = row[x + k]; if (u === u && v === v && u !== undefined && v !== undefined) { p += u; q += v; c++; } } if (!c) continue; t += (p - q) / c; m += Math.max(p, q) / c; n++; } return n > 10 ? t / m : 0; };
    let top = 0, P = A, Q = B; const reach = W * 0.07; for (let d = -reach; d <= reach; d++) for (let q = -5; q <= 5; q++) { const e = q * W * 0.002, v = Math.abs(step(A + d - e, B + d + e)) * (1 - Math.abs(d) / reach * 0.25); if (v > top && !(words && words(A + d - e, B + d + e))) { top = v; P = A + d - e; Q = B + d + e; } }
    if (top > 0.12) { A = P; B = Q; }
  }
  // Rules running straight across mean a table, not two pages (unless the shadow of the fold is deep).
  let rules = 0; if (best < -5) for (let y = Math.round(box.y0 + H * 0.05), skip = 0; y < box.y0 + H * 0.95; y++) { if (skip-- > 0) continue; const c = A + (B - A) * (y - box.y0) / H; for (let t = -0.06; t <= 0.061; t += 0.01) { let hit = 0, n = 0; for (let q = -8; q <= 8; q++) { if (Math.abs(q) < 2) continue; const x = Math.round(c + q * W * 0.01), Y = Math.round(y + q * W * 0.01 * t); if (x < 0 || x >= w || Y < 5 || Y >= box.y1 - 5) continue; n++; let v = 255; for (let e = -1; e <= 1; e++) v = Math.min(v, g[(Y + e) * w + x]); if (v < Math.min(g[(Y - 5) * w + x], g[(Y + 5) * w + x]) * 0.9) hit++; } if (n > 10 && hit >= n - 1) { rules++; skip = 8; break; } } }
  if (best < (sheet === 2 ? -1 : -5)) return { a: A, b: B, shadow: true, clear: true, rules, deep: best, table: rules > 2 && best > -45 };
  let bv = 1e9, bx = box.x0 + W / 2; const ink = [];
  for (let x = box.x0; x <= box.x1; x++) { let n = 0; for (let y = box.y0; y < box.y1; y += 2) n += g[y * w + x] < 150 ? 1 : 0; ink[x] = n; }
  const half = Math.round(W * 0.012);
  for (let x = Math.round(box.x0 + W * 0.42); x < box.x0 + W * 0.58; x++) { let n = 0; for (let q = -half; q <= half; q++) n += ink[x + q]; n += Math.abs(x - box.x0 - W / 2) / W * 20; if (n < bv) { bv = n; bx = x; } }
  return { a: bx, b: bx, shadow: false, clear: bv < (half * 2 + 1) * H / 2 * 0.012 };
}

/* ---------- straightening by the print itself ---------- */
const transpose = im => { const o = { w: im.h, h: im.w, d: new Uint8ClampedArray(im.d.length) }, a = new Uint32Array(im.d.buffer, im.d.byteOffset, im.w * im.h), b = new Uint32Array(o.d.buffer); for (let y = 0; y < im.h; y++) for (let x = 0; x < im.w; x++) b[x * im.h + y] = a[y * im.w + x]; return o; };

// Paper is smooth between its characters. A carpet, a cloth or rough wood is not, and its specks are no print.
function onPaper(L, g, w, h) {
  const z = median(L.map(c => Math.max(c.x1 - c.x0, c.y1 - c.y0) + 1)), r = Math.max(5, Math.round(z * 1.6)), st = r > 12 ? 2 : 1, H = new Uint16Array(256), cell = Math.max(10, z * 3), B = new Map();
  const R = L.map(c => { H.fill(0); let n = 0; const X = (c.x0 + c.x1) >> 1, Y = (c.y0 + c.y1) >> 1, x0 = Math.max(0, X - r), x1 = Math.min(w - 1, X + r), y0 = Math.max(0, Y - r), y1 = Math.min(h - 1, Y + r), mx = (x0 + x1) / 2, my = (y0 + y1) / 2; let p = 0, q = 0, P = 0, Q = 0;
    // The shade of a fold is a slope, not roughness: take the slope out first.
    for (let y = y0; y <= y1; y += st) for (let x = x0; x <= x1; x += st) { const v = g[y * w + x]; p += (x - mx) * v; P += (x - mx) ** 2; q += (y - my) * v; Q += (y - my) ** 2; } p /= P || 1; q /= Q || 1;
    for (let y = y0; y <= y1; y += st) for (let x = x0; x <= x1; x += st) { H[clamp(g[y * w + x] - p * (x - mx) - q * (y - my), 0, 255) | 0]++; n++; } let t = 255, k = 0; while (k + H[t] < n * 0.08) k += H[t--]; const hi = t; while (k + H[t] < n * 0.35) k += H[t--]; const v = (hi - t) / (hi + 8), b = (X / cell | 0) + ',' + (Y / cell | 0); if (!B.has(b)) B.set(b, []); B.get(b).push(v); return { v, X, Y }; });
  const calm = R.map(e => e.v).sort((a, b) => a - b)[R.length * 0.1 | 0], t = clamp(calm * 2.6, 0.045, 0.1), M = new Map(), rough = (a, b) => { const k = a + ',' + b; if (!M.has(k)) { const V = []; for (let p = -1; p <= 1; p++) for (let q = -1; q <= 1; q++) V.push(...(B.get((a + p) + ',' + (b + q)) || [])); M.set(k, median(V)); } return M.get(k) > t; };
  const S = L.filter((c, i) => !(R[i].v > t && rough(R[i].X / cell | 0, R[i].Y / cell | 0))); return S.length < 30 ? L : S;
}
// Marks the size of printed characters. Long edges, shadows, rules, pictures and specks are left out.
function glyphs(s) {
  const { w, h } = s, g = grayOf(s), r = Math.max(6, Math.round(Math.max(w, h) / 60)), I = new Float64Array((w + 1) * (h + 1)), m = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) { let t = 0; for (let x = 0; x < w; x++) { t += g[y * w + x]; I[(y + 1) * (w + 1) + x + 1] = I[y * (w + 1) + x + 1] + t; } }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const a = Math.max(0, x - r), b = Math.min(w, x + r + 1), c = Math.max(0, y - r), e = Math.min(h, y + r + 1), v = (I[e * (w + 1) + b] - I[c * (w + 1) + b] - I[e * (w + 1) + a] + I[c * (w + 1) + a]) / ((b - a) * (e - c));
    m[y * w + x] = g[y * w + x] < v * 0.86 - 4 && !(s.d[(y * w + x) * 4 + 3] === 254 || s.d[(y * w + x) * 4 + 3] === 253) ? 1 : 0;
  }
  const { list } = components(m, w, h), big = Math.max(w, h) * 0.05;
  let L = list.filter(c => { const a = c.x1 - c.x0 + 1, b = c.y1 - c.y0 + 1; return c.area >= 5 && Math.max(a, b) >= 4 && Math.max(a, b) < big && Math.min(a, b) >= 2 && c.x0 > 1 && c.y0 > 1 && c.x1 < w - 2 && c.y1 < h - 2; });
  if (L.length < 30) return [];
  L = onPaper(L, g, w, h); if (L.length < 30) return [];
  // Print has company of its own size on several sides; stains and wood grain do not.
  const size = median(L.map(c => Math.max(c.x1 - c.x0, c.y1 - c.y0) + 1)); L = L.filter(c => Math.max(c.x1 - c.x0, c.y1 - c.y0) + 1 < size * 4.5);
  const all = L.slice(), cell = Math.max(8, size * 3), B = new Map(); for (const c of L) { c.x = (c.x0 + c.x1) / 2; c.y = (c.y0 + c.y1) / 2; const k = (c.x / cell | 0) + ',' + (c.y / cell | 0); B.set(k, (B.get(k) || 0) + 1); }
  L = L.filter(c => { let n = 0; for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) n += B.get((c.x / cell + a | 0) + ',' + (c.y / cell + b | 0)) || 0; return n >= 5; });
  L.size = size; L.all = all.map(c => { c.x = (c.x0 + c.x1) / 2; c.y = (c.y0 + c.y1) / 2; return c; }); return L;
}

// Direction of the lines in each part of the page: turn until the rows separate best.
function slopes(L, w, h, fine) {
  const out = [], T = fine ? Math.max(w * 0.09, L.size * 7) : Math.max(w * 0.2, L.size * 11), U = Math.max(h * (fine ? 0.14 : 0.11), L.size * 9), nx = Math.max(3, Math.round(w / T * 2.4)), ny = Math.max(3, Math.round(h / U * 1.8)), bin = Math.max(1, L.size / 7);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const cx = T * 0.35 + (w - T * 0.7) * i / (nx - 1), cy = U * 0.35 + (h - U * 0.7) * j / (ny - 1), P = [];
    for (const c of L) if (Math.abs(c.x - cx) < T / 2 && Math.abs(c.y - cy) < U / 2) P.push([c.x - cx, c.y1 - cy, c.y0 - cy, Math.min(4, (c.x1 - c.x0 + 1) / L.size)]);
    if (P.length < (fine ? 10 : 14)) continue; const x0 = Math.min(...P.map(p => p[0])), x1 = Math.max(...P.map(p => p[0])); if (x1 - x0 < L.size * (fine ? 4.5 : 7)) continue;
    const N = Math.ceil(U * 2.4 / bin), M = P.length, Q = new Float64Array(M * 4), H = new Float32Array(N + 2), V = new Float32Array(N + 2); for (let i = 0; i < M; i++) Q.set(P[i], i * 4);
    const score = a => { H.fill(0); V.fill(0); let q = 0, W = 0; for (let i = 0; i < M * 4; i += 4) { const x = Q[i], b = Q[i + 1], t = Q[i + 2], k = Q[i + 3], u = (b - a * x) / bin + N / 2, v = (t - a * x) / bin + N / 2, e = u | 0, f = v | 0; if (e < 0 || f < 0 || e >= N || f >= N) continue; H[e] += k * (1 - u + e); H[e + 1] += k * (u - e); V[f] += k * (1 - v + f); V[f + 1] += k * (v - f); W += k; } for (let n = 0; n < N + 2; n++) q += H[n] * H[n] + V[n] * V[n] * 0.6; return q / (W * W || 1); };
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

/* ---------- the edge of the sheet ---------- */
// The fine shadow along the end of the sheet, broken into specks, is no print.
function noRim(L) {
  const z = L.size, T = L.filter(c => Math.min(c.x1 - c.x0, c.y1 - c.y0) + 1 <= Math.max(3, z * 0.5)), gone = new Set();
  for (const [a, b] of [['x', 'y'], ['y', 'x']]) { // a: across the line, b: along it
    const S = T.slice().sort((p, q) => p[b] - q[b]), up = S.map((_, i) => i), root = i => { while (up[i] !== i) i = up[i] = up[up[i]]; return i; };
    for (let i = 0; i < S.length; i++) for (let j = i + 1; j < S.length && S[j][b + '0'] - S[i][b + '1'] < z * 4.5 && S[j][b] - S[i][b] < z * 7; j++) if (Math.abs(S[j][a] - S[i][a]) < z * 0.35 + (S[j][b] - S[i][b]) * 0.12) up[root(j)] = root(i);
    const G = new Map(); S.forEach((c, i) => { const r = root(i); if (!G.has(r)) G.set(r, []); G.get(r).push(c); });
    for (const C of G.values()) { if (C.length < 5) continue; const lo = Math.min(...C.map(c => c[b + '0'])), hi = Math.max(...C.map(c => c[b + '1'])); if (hi - lo < z * (C.every(c => Math.min(c.x1 - c.x0, c.y1 - c.y0) < 3) ? 6 : 12)) continue; let on = 0; for (const c of C) on += c[b + '1'] - c[b + '0'] + 1; const wide = Math.max(...C.map(c => c[a])) - Math.min(...C.map(c => c[a])); if (on > (hi - lo) * 0.12 && wide < (hi - lo) * 0.2) for (const c of C) gone.add(c); }
  }
  if (!gone.size) return L; const K = L.filter(c => !gone.has(c)); K.size = L.size; K.all = L.all?.filter(c => !gone.has(c)); return K.length < 30 ? L : K;
}
// The part of the picture covered with print that stands on paper. Grain in a wooden desk can pass for print.
function printed(im, L, fold) {
  if (desk?.near) L = noRim(L); const { w, h } = im, z = Math.max(6, Math.round(Math.max(L.size * 1.1, w * 0.012))), gw = Math.ceil(w / z), gh = Math.ceil(h / z), n = gw * gh, top = new Float32Array(n), C = [0, 1, 2].map(() => new Float32Array(n));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const j = (y / z | 0) * gw + (x / z | 0), i = (y * w + x) * 4, l = lum(im.d, i); if (l > top[j]) { top[j] = l; for (let c = 0; c < 3; c++) C[c][j] = im.d[i + c]; } }
  const under = c => { const J = []; for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) J.push(clamp((c.y / z | 0) + b, 0, gh - 1) * gw + clamp((c.x / z | 0) + a, 0, gw - 1)); const j = J.sort((p, q) => top[p] - top[q])[4], v = Math.max(12, top[j]); return [v, C[0][j] / v, C[2][j] / v]; };
  const U = L.map(under), mid = [0, 1, 2].map(q => median(U.map(u => u[q]))), good = L.filter((c, i) => U[i][0] > mid[0] * 0.62 && Math.abs(U[i][1] - mid[1]) < 0.13 && Math.abs(U[i][2] - mid[2]) < 0.17); if (good.length > Math.max(30, L.length * 0.5)) {
    // Between the print and the fold lies nothing but paper, however deep its shade: what is printed there belongs to the page.
    if (fold) { const S = k => good.map(c => c[k]).sort((a, b) => a - b), x = S('x'), y = S('y'), at = (a, f) => a[(a.length - 1) * f | 0], e = fold === 'l' ? at(x, 0.03) : at(x, 0.97), y0 = at(y, 0.01) - L.size, y1 = at(y, 0.99) + L.size, has = new Set(good); for (const c of L) if (!has.has(c) && (fold === 'l' ? c.x < e : c.x > e) && c.y > y0 && c.y < y1) good.push(c); }
    good.size = L.size; good.all = L.all; L = good; }
  const q = (a, f) => { const b = Array.from(a).sort((x, y) => x - y); return b[Math.min(b.length - 1, Math.floor(b.length * f))]; }, rows = edges(L, w, h).rows, R = rows.length > 3 ? L.filter(c => rows.some(r => c.x0 >= r.x0 - 1 && c.x1 <= r.x1 + 1 && Math.abs(c.y1 - r.y) < L.size)) : L, K = R.length > L.length * 0.6 ? R : L;
  // A page with few, widely spaced characters: every single one marks how far the print reaches.
  if (L.all && L.length < 120) { const B = [Math.min(...L.map(c => c.x0)), Math.min(...L.map(c => c.y0)), Math.max(...L.map(c => c.x1)), Math.max(...L.map(c => c.y1))], r = L.size * 4, all = L.all.filter(c => { if (c.x < B[0] - r || c.y < B[1] - r || c.x > B[2] + r || c.y > B[3] + r) return false; const u = under(c); return u[0] > mid[0] * 0.8 && Math.abs(u[1] - mid[1]) < 0.06 && Math.abs(u[2] - mid[2]) < 0.08; }); return { L, x0: Math.min(...all.map(c => c.x0), B[0]), x1: Math.max(...all.map(c => c.x1), B[2]), y0: Math.min(...all.map(c => c.y0), B[1]), y1: Math.max(...all.map(c => c.y1), B[3]) }; }
  return { L, x0: q(K.map(c => c.x0), 0.012), x1: q(K.map(c => c.x1), 0.988), y0: q(L.map(c => c.y0), 0.006), y1: q(L.map(c => c.y1), 0.994) };
}
// What the book lies on. The user may name a kind of colour; the shade itself is taken from the rim of this photo, and where the rim shows nothing of that kind, the word is not relied upon. Without a word, only a rim that is nearly all pale counts. near: paper and desk are so alike that only a faint line parts them.
let desk = null;
const KIND = { white: (v, q, h) => v > 0.6 && q < 0.2, gray: (v, q, h) => v > 0.2 && v < 0.88 && q < 0.2, black: (v, q, h) => v < 0.42, wood: (v, q, h) => q > 0.2 && h > 5 && h < 55, other: (v, q, h) => q > 0.2 };
function deskOf(s, kind) {
  const f = KIND[kind || 'white']; if (!f) return null; const { w, h, d } = s, P = paperColour(s), top = Math.max(...P) + 1, b = Math.max(3, Math.round(Math.min(w, h) * 0.04)), T = [[], [], []]; let n = 0;
  for (let y = 0; y < h; y += 2) for (let x = 0; x < w; x += 2) { if (x >= b && y >= b && x < w - b && y < h - b) { x = w - b - 1; continue; } const i = (y * w + x) * 4; if (d[i + 3] === 253) continue; n++;
    const p = [0, 1, 2].map(k => d[i + k] / (P[k] + 1)), M = Math.max(...p), m = Math.min(...p), D = M - m || 1e-6, H = M === p[0] ? 60 * (p[1] - p[2]) / D : M === p[1] ? 120 + 60 * (p[2] - p[0]) / D : 240 + 60 * (p[0] - p[1]) / D; if (f(M, D / (M + 0.05), H)) for (let k = 0; k < 3; k++) T[k].push(d[i + k]); }
  if (T[0].length < n * (kind ? 0.15 : 0.6)) return null; const c = T.map(median); return { near: (Math.abs(P[0] - c[0]) + Math.abs(P[1] - c[1]) + Math.abs(P[2] - c[2])) / (P[0] + P[1] + P[2] + 60) < (kind ? 0.2 : 0.095) };
}
// Walk outwards from the print on each side and take the nearest long, unbroken change of tone. Returns for each side points [x, y], and whether an edge was seen.
function outline(im, core, m, ends, fold) {
  const gain = desk?.near ? 1.8 : 1;
  const { w, h, d } = im, B = [new Float32Array(w * h), new Float32Array(w * h), new Float32Array(w * h)]; for (let i = 0; i < w * h; i++) for (let c = 0; c < 3; c++) B[c][i] = d[i * 4 + c];
  const st = Math.max(2, Math.round(Math.max(w, h) / 420)), out = {};
  const run = (side, box, past) => {
    const hor = side === 't' || side === 'b', dir = side === 'l' || side === 't' ? -1 : 1, from = Math.round({ l: core.x0, r: core.x1, t: core.y0, b: core.y1 }[side] + dir * m * 0.45), room = Math.floor((dir < 0 ? from : (hor ? h : w) - 1 - from) / st); if (room < 4) return null;
    const t0 = hor ? box.x0 : box.y0, t1 = hor ? box.x1 : box.y1, N = Math.max(24, Math.min(110, Math.round((t1 - t0) / (st * 3)))), dt = (t1 - t0) / N, S = room + 1, E = new Float32Array(N * S), V = [0, 1, 2].map(() => new Float32Array(N * S)), lim = new Int32Array(N), hid = new Int32Array(N).fill(S);
    for (let j = 0; j < N; j++) { let end = S; for (let s = 0; s < S; s++) { const v = from + dir * s * st; let n = 0, q = [0, 0, 0], off = 0, hand = 0; for (let e = 0; e < 5; e++) for (let g = 0; g < st; g++) { const t = Math.round(t0 + (j + (e + 0.5) / 5) * dt), a = hor ? t : v + dir * g, b = hor ? v + dir * g : t; if (a < 0 || b < 0 || a >= w || b >= h) { off++; continue; } const i = b * w + a; if (d[i * 4 + 3] === 254) { off++; continue; } if (d[i * 4 + 3] === 253) hand++; n++; for (let c = 0; c < 3; c++) q[c] += B[c][i]; } if (off > n) { end = s; break; } if (hand * 4 > n && hid[j] === S) hid[j] = Math.max(0, s - 1); for (let c = 0; c < 3; c++) V[c][j * S + s] = q[c] / n; } lim[j] = end; }
    const base = past ? Array.from({ length: N }, (_, j) => Math.max(1, Math.ceil(dir * (past(t0 + (j + 0.5) * dt) - from) / st) + 5)) : null;
    // Contrast between a narrow band just inside and one just outside; a thin printed rule cancels out, a sheet's edge does not.
    const K = 4; for (let j = 0; j < N; j++) { const o = j * S; let lit = 0; for (let s = 1; s < lim[j]; s++) { let a = [0, 0, 0], b = [0, 0, 0], p = 0, q = 0; for (let k = 1; k <= K; k++) { if (s - k >= 0) { p++; for (let c = 0; c < 3; c++) a[c] += V[c][o + s - k]; } if (s + k - 1 < lim[j]) { q++; for (let c = 0; c < 3; c++) b[c] += V[c][o + s + k - 1]; } } if (!q) continue; const D = [0, 1, 2].map(c => a[c] / p - b[c] / q), l = (a[0] + a[1] + a[2]) / p + 60; let e = (Math.abs(D[0]) + Math.abs(D[1]) + Math.abs(D[2])) / l * gain; if (D[0] + D[1] + D[2] < 0) e *= 0.6; const near = Math.abs(V[1][o + s] - V[1][o + s - 1]) * 3 / l * gain; E[o + s] = Math.min(0.24, e * 0.75 + Math.min(e, near) * 0.5);
      // Just inside the end of a sheet lies paper, as bright as what was passed on the way. The specks of a carpet have only carpet inside them.
      const own = (a[0] + a[1] + a[2]) / p; if (s > (base ? base[j] + 3 : 3)) lit = Math.max(lit, own); if (base && s <= base[j]) { E[o + s] = 0; continue; } if (own < lit * 0.75) E[o + s] *= Math.max(0.25, (own / lit / 0.75) ** 2); } if (lim[j] < S || lim[j] === S) E[o + Math.min(S - 1, Math.max(0, lim[j] - 1))] = Math.max(E[o + Math.min(S - 1, Math.max(0, lim[j] - 1))], 0.028); }
    // Behind a hand nothing is known: the line runs straight on from where it was last seen.
    for (let j = 0; j < N; j++) for (let s = Math.max(0, hid[j] - 4); hid[j] < S && s < S; s++) E[j * S + s] = 0;
    const path = cap => { const F = new Float32Array(N * S).fill(-1e9), W = new Int16Array(N * S), G = Math.max(2, Math.ceil(dt * 0.45 / st)); for (let j = 0; j < N; j++) for (let s = base ? Math.min(base[j], lim[j] - 1) : 0; s < Math.min(cap ? cap[j] : S, Math.max(1, lim[j])); s++) { let b = j ? -1e9 : 0, q = s; if (j) for (let g = -G; g <= G; g++) { const p = s + g; if (p < 0 || p >= S) continue; const v = F[(j - 1) * S + p] - Math.abs(g) * 0.012; if (v > b) { b = v; q = p; } } F[j * S + s] = b + E[j * S + s]; W[j * S + s] = q; } let s = -1, b = -1e8; for (let k = 0; k < S; k++) if (F[(N - 1) * S + k] > b) { b = F[(N - 1) * S + k]; s = k; } if (s < 0) return null; const P = new Array(N); for (let j = N - 1; j >= 0; j--) { P[j] = s; s = W[j * S + s]; } return P; };
    const rate = P => { let n = 0, a = 0, b = 0, sum = 0, cut = 0, N0 = N, know = 0; for (let j = 0; j < N; j++) if (P[j] < hid[j] - 4) know++; if (know > N * 0.3) N0 = know; const e = Math.max(2, Math.round(N * 0.05)); for (let j = 0; j < N; j++) { if (N0 < N && P[j] >= hid[j] - 4) { if (j < e) a++; if (j >= N - e) b++; continue; } const v = E[j * S + P[j]], out = v <= 0.045 && P[j] >= lim[j] - 2, ok = v > 0.045 || out ? 1 : 0; cut += out; n += ok; sum += v; if (j < e) a += ok; if (j >= N - e) b += ok; } return { all: n / N0, mean: sum / N0, ends: Math.min(a, b) / e, cut: cut / N0 }; };
    // The same clean paper on both sides means a printed line, such as the frame of a table, and not the end of the sheet.
    const inked = P => { let n = 0, t = 0; for (let j = 0; j < N; j++) { const o = j * S, s = P[j]; if (s >= lim[j] - 3 || E[o + s] <= 0.045) continue; t++; let same = true; for (let c = 0; c < 3 && same; c++) { let a = 0, b = 0; for (let k = 2; k <= 7; k++) { if (s - k >= 0) a = Math.max(a, V[c][o + s - k]); if (s + k < lim[j]) b = Math.max(b, V[c][o + s + k]); } if ((s < 8 ? a - b : Math.abs(a - b)) > Math.max(a, b) * 0.035) same = false; } n += same; } return t > N * 0.3 && n > t * 0.6; };
    let P = path(null); if (!P) return null; for (let k = 0; k < 3 && inked(P); k++) { P.forEach((s, j) => { for (let q = Math.max(0, s - 4); q <= Math.min(S - 1, s + 4); q++) E[j * S + q] = 0; }); P = path(null); } let R = rate(P);
    // Desk and paper of one brightness: what remains is the thin dark line between them. Never close to the print, where it would be the frame of a table.
    if (R.all < 0.6 || R.cut > 0.7) { const E0 = E.slice(); for (let j = 0; j < N; j++) for (let s = Math.max(4, Math.round(m * 2.6 / st)); s + 3 < lim[j]; s++) { const o = j * S + s, l = V[0][o - 3] + V[1][o - 3] + V[2][o - 3] + 60, dip = Math.max(0, Math.min(V[1][o - 3], V[1][o + 3]) - V[1][o]) * 9 / l; E[o] = Math.min(0.24, E[o] + Math.min(0.07, dip * 0.7)); } const Q = path(null), r = Q && rate(Q); if (r && r.all - r.cut > 0.85 && r.ends > 0.6) { P = Q; R = r; } else E.set(E0); }
    // A nearer edge wins when it is just as unbroken: beyond it lie the pages below, the cover and the desk.
    for (let k = 0; k < 6; k++) { const Q = path(P.map(s => Math.max(1, s - 4))); if (!Q) break; const r = rate(Q); if (r.all > 0.8 && r.mean > (r.all > 0.86 ? 0.045 : Math.min(0.07, R.mean * 0.75)) && (!ends || r.ends > 0.45 || r.all > 0.92) && median(Q) * st > m * 1.3 && !inked(Q)) { P = Q; R = r; } else break; }
    if (base) { // Is what lies in between one even tone, as a tint printed on the sheet is? Wood, cloth and carpet are not.
      let rough = 0, n = 0; for (let j = 0; j < N; j++) for (let s = base[j] + 1; s < Math.min(P[j] - 4, lim[j]); s++) { const a = V[1][j * S + s - 1], b = V[1][j * S + s]; n++; if (Math.abs(a - b) > 3 + Math.max(a, b) * 0.025) rough++; } if (!n || rough > n * 0.12) return null; }
    // The search went in coarse steps: settle each point on the steepest change of tone, to a fraction of a dot.
    const fine = (P, seen) => P.map((s, j) => {
      const v0 = from + dir * (s - 0.5) * st; if (!seen || E[j * S + s] <= 0.045) return v0; const r = st + 3, a = P[Math.max(0, j - 2)], b = P[Math.min(N - 1, j + 2)], lean = dir * (b - a) * st / ((Math.min(N - 1, j + 2) - Math.max(0, j - 2)) * dt), A = new Float32Array(r * 2 + 3), n = Math.max(3, Math.round(dt)), c = Math.round(v0);
      for (let q = 0; q < A.length; q++) { let u = 0; for (let e = 0; e < n; e++) { const o = (e + 0.5) / n * dt - dt / 2, t = clamp(Math.round(t0 + (j + 0.5) * dt + o), 0, (hor ? w : h) - 1), z = clamp(c - r - 1 + q + lean * o, 0, (hor ? h : w) - 1.001), i = z | 0, f = z - i, I = hor ? i * w + t : t * w + i, J = hor ? I + w : I + 1; for (let k = 0; k < 3; k++) u += B[k][I] * (1 - f) + B[k][J] * f; } A[q] = u / n; }
      let top = 0, at = 0; for (let q = 1; q < A.length - 1; q++) { const g = Math.abs(A[q + 1] - A[q - 1]) * (1 - Math.abs(q - r - 1) / (r * 3)); if (g > top) { top = g; at = q; } } if (!at) return v0; let m = 0, z = 0; for (let q = Math.max(1, at - 2); q <= Math.min(A.length - 2, at + 2); q++) { const g = Math.abs(A[q + 1] - A[q - 1]); m += g; z += g * q; } return c - r - 1 + (m ? z / m : at);
    });
    const seen = R.all > 0.55 || (R.all > 0.42 && R.mean > 0.08); if (!seen) P = P.map((_, j) => Math.max(0, lim[j] - 1));
    return { seen, open: !seen || R.cut > 0.25, rate: R, ok: P.map((s, j) => E[j * S + s] > 0.045), P: fine(P, seen).map((v, j) => { const t = t0 + (j + 0.5) * dt; return hor ? [t, v] : [v, t]; }) };
  };
  const gap = m * 1.5; let box = { x0: Math.max(0, core.x0 - gap), x1: Math.min(w - 1, core.x1 + gap), y0: Math.max(0, core.y0 - gap), y1: Math.min(h - 1, core.y1 + gap) };
  for (let it = 0; it < 2; it++) { for (const s of 'lrtb') out[s] = s === fold ? { P: [[s === 'l' ? 1 : w - 2, 0]] } : run(s, box); const at = (s, i, f, v) => out[s] ? f(...out[s].P.map(p => p[i])) : v, md = (...a) => median(a); box = { x0: at('l', 0, md, box.x0), x1: at('r', 0, md, box.x1), y0: at('t', 1, md, box.y0), y1: at('b', 1, md, box.y1) }; ends = true; const ix = (box.x1 - box.x0) * 0.025, iy = (box.y1 - box.y0) * 0.025; box = { x0: box.x0 + ix, x1: box.x1 - ix, y0: box.y0 + iy, y1: box.y1 - iy }; }
  // Part of a page may be printed on a tint. Its border is as sharp as the end of the sheet, but the sides of the sheet run on past it, and there is another end further out.
  const runs = R => Math.min(...R) > 0.55 && R.reduce((a, b) => a + b, 0) > R.length * 0.75;
  const goes = (e, q, near, far) => { const hor = e === 't' || e === 'b', dir = e === 't' || e === 'l' ? -1 : 1, u = hor ? 0 : 1, v = 1 - u; const P = out[q]?.P; if (!P || P.length < 8 || out[q].open) return 0; const mids = P.slice(Math.round(P.length * 0.1), Math.round(P.length * 0.9)).map(p => [p[v], p[u]]), back = dir > 0 ? mids.slice(-Math.max(6, mids.length * 0.4 | 0)) : mids.slice(0, Math.max(6, mids.length * 0.4 | 0)), F = lineFit(back), o = q === 'l' || q === 't' ? -1 : 1; let hit = 0, n = 0;
      for (let i = 1; i < 20; i++) { const y = near + (far - near) * i / 20, x = F.y + F.s * (y - F.x), g = z => { const S = [0, 0, 0]; let c = 0; for (let a = 0; a < 3; a++) for (let b = -2; b <= 2; b++) { const A = Math.round(x + o * (z + a)), B0 = Math.round(y + b), X = hor ? A : B0, Y = hor ? B0 : A; if (X < 0 || Y < 0 || X >= w || Y >= h) continue; for (let k = 0; k < 3; k++) S[k] += B[k][Y * w + X]; c++; } return c ? S.map(z => z / c) : null; }; n++; const R = Math.round(Math.max(w, h) * 0.014); let top = 0; for (let z = -R; z <= R; z++) { const a = g(z - 4), b = g(z + 2); if (a && b) top = Math.max(top, Math.max(...a.map((q, k) => Math.abs(q - b[k]))) / (Math.max(...a) + 20)); } if (top > 0.045) hit++; }
      return hit / n; };
  if (Object.values(out).every(Boolean) && Object.keys(out).length === 4) for (const e of 'tblr') { if (e === fold || out[e].open || !out[e].seen) continue;
    const hor = e === 't' || e === 'b', dir = e === 't' || e === 'l' ? -1 : 1, u = hor ? 0 : 1, v = 1 - u, Q = out[e].P, at = (P, k, x) => { if (x <= P[0][k]) return P[0][1 - k]; for (let i = 1; i < P.length; i++) if (x <= P[i][k]) { const f = (x - P[i - 1][k]) / (P[i][k] - P[i - 1][k] || 1); return P[i - 1][1 - k] * (1 - f) + P[i][1 - k] * f; } return P[P.length - 1][1 - k]; };
    const N = run(e, box, x => at(Q, u, x)); if (!N || !N.seen || N.open || N.rate.all < 0.75 || N.rate.ends < 0.5 || N.rate.mean < Math.max(0.11, (out[e].rate?.mean || 0) * 0.5)) continue; const near = median(Q.map(p => p[v])), far = median(N.P.map(p => p[v])); if ((far - near) * dir < Math.max(m * 3, (hor ? h : w) * 0.05)) continue;
    const sides = (hor ? ['l', 'r'] : ['t', 'b']).filter(q => q !== fold);
    if (sides.length && runs(sides.map(q => goes(e, q, near, far)))) { N.tint = true; out[e] = N; } }
  // Where the sides are seen to run right up to this end, all in between is the sheet, whatever tone it has.
  if (Object.values(out).every(Boolean) && Object.keys(out).length === 4) for (const e of 'tblr') { if (e === fold || out[e].open || !out[e].seen) continue; const k = e === 't' || e === 'b' ? 1 : 0, far = median(out[e].P.map(p => p[k])), c = core[{ t: 'y0', b: 'y1', l: 'x0', r: 'x1' }[e]], sides = (k ? ['l', 'r'] : ['t', 'b']).filter(q => q !== fold); if (sides.length && Math.abs(far - c) > m * 3 && runs(sides.map(q => goes(e, q, c + (far - c) * 0.45, far)))) out[e].tint = true; }
  return out;
}

/* ---------- curved and slanted lines ---------- */
// Local directions along an edge of the sheet, as further witnesses beside the print.
function edgeSlopes(o, hor, w, h) {
  if (!o || !o.seen) return []; const P = o.P, S = [], n = Math.max(6, Math.round(P.length / 14)); for (let i = 0; i + n <= P.length; i += Math.max(1, n >> 1)) { const Q = P.slice(i, i + n), k = o.ok.slice(i, i + n).filter(Boolean).length; if (k < n * 0.7) continue; const t = Q.map(p => p[hor ? 0 : 1]), v0 = Q.map(p => p[hor ? 1 : 0]), ts = (() => { const A = []; for (let i = 0; i < n; i++) for (let j = i + 2; j < n; j++) A.push((v0[j] - v0[i]) / (t[j] - t[i])); return median(A); })(), c0 = median(v0.map((v, i) => v - ts * t[i])), tol = Math.max(1, median(v0.map((v, i) => Math.abs(v - ts * t[i] - c0))) * 2.5), v = v0.map((v, i) => Math.abs(v - ts * t[i] - c0) > tol ? ts * t[i] + c0 : v), mt = t.reduce((a, b) => a + b) / n, mv = v.reduce((a, b) => a + b) / n; let a = 0, b = 0; for (let j = 0; j < n; j++) { a += (t[j] - mt) * (v[j] - mv); b += (t[j] - mt) ** 2; } S.push({ x: (hor ? mt : mv) / w * 2 - 1, y: (hor ? mv : mt) / h * 2 - 1, a: a / b, c: 7, e: true }); }
  // At the very corner the line may slip onto something else: a last piece that turns back against its neighbours is not believed.
  for (const end of [0, 1]) { const T = end ? S.slice().reverse() : S; if (T.length < 5) break; const [p, q, r] = T.map(e => e.a); if (Math.abs(p - q) > 0.13 && Math.abs(q - r) > 0.04 && (p - q) * (q - r) < 0) S.splice(end ? S.length - 1 : 0, 1); }
  return S;
}
// Everything known about the two directions of the page, as slopes: dy/dx of level lines and dx/dy of uprights.
function directions(small, big, L, fine, fold) {
  const { w, h } = small, q = big.w / w, D = strokes(big, L, q), T = transpose(small), LT = glyphs(T), mv = (S, m) => S.map(e => ({ x: e.X / big.w * 2 - 1, y: e.Y / big.h * 2 - 1, a: e.a, c: e.c * m, k: true })), lh = slopes(L, w, h, fine), lv = LT.length ? slopes(LT, h, w, fine) : [], a = weigh(lh).sure, b = weigh(lv).sure;
  const vert = b > a * 1.25, lines = vert ? lv.map(e => ({ x: e.y, y: e.x, a: e.a, c: e.c })) : lh;
  const chain = L.length < 150 ? [] : vert ? (T => heads(T, L.size, w, h).concat(fold ? tiers(T, L.size, w, h) : []))(chains(L, true)) : traced(chains(L, false), L.size, w, h);
  // Beside the fold the paper turns within a few characters: look there once more in small steps.
  if (fold) { const W = Math.round(big.w * 0.3), x0 = fold === 'l' ? 0 : big.w - W, S = L.filter(c => c.x * q > x0 && c.x * q < x0 + W).map(c => ({ ...c, x: c.x - x0 / q })); if (S.length > 30) { S.size = L.size; const N = strokes(crop(big, x0, 0, W, big.h), S, q, { nx: 6, ny: 11, few: 0.4 }); for (const e of N.h.concat(N.v)) e.X += x0; D.h.push(...N.h); D.v.push(...N.v); } }
  return { vert, H: mv(D.h, vert ? 1 : 0.5).concat(vert ? [] : lines, chain), V: mv(D.v, vert ? 0.5 : 1).concat(vert ? lines : []), n: lines.length, sure: Math.max(a, b) };
}
const off = (S, f) => { let t = 0, n = 0; for (const s of S) { const e = Math.min(0.12, Math.abs(s.a - (f ? f(s.x, s.y) : 0))); t += e * s.c; n += s.c; } return n ? t / n : 0; };
// A page bends like a rolled sheet: across it any smooth profile, along it a change in proportion to the height. Fitted as two chains of short straight pieces.
function rolled(S, n, stiff, TIE = 1, fold) {
  if (!fold) return roll(S, n, stiff, TIE);
  // An edge that slips from the sheet onto a printed frame makes a step: a piece steeper than both its neighbours. And witnesses that bear each other out are heard even when they stand alone against the rest.
  const at = x => fold === 'l' ? (x + 1) / 2 : (1 - x) / 2, E = S.filter(s => s.e).sort((a, b) => a.x - b.x), odd = new Set(); for (const up of [true, false]) { const T = E.filter(s => s.y < 0 === up); T.forEach((s, i) => { if (at(s.x) < 0.16) return; const N = [T[i - 2], T[i - 1], T[i + 1], T[i + 2]].filter(q => q && Math.abs(q.x - s.x) < 0.25).map(q => q.a); if (N.length > 1 && Math.abs(s.a - median(N)) > 0.12) odd.add(s); }); }
  S = S.map(s => { if (odd.has(s)) return { ...s, c: s.c * 0.12 }; let n = 0, m = 0; for (const q of S) { if (q === s || odd.has(q) || Math.abs(q.x - s.x) > 0.14 || Math.abs(q.y - s.y) > 0.5) continue; m += q.c; if (Math.abs(q.a - s.a) < 0.07) n += q.c; } return n > m * 0.5 && n > 3 ? { ...s, ok: true } : s; });
  // A page held in one hand is twisted as well: its fold lies deeper at one end. The slopes beside the fold then grow with the height not evenly but along a bow, one and the same for all of them.
  let best = null; const by = x => fold === 'l' ? (x + 1) / 2 : (1 - x) / 2, N = S.filter(s => by(s.x) < 0.35), cost = f => { let t = 0; for (const s of N) { const e = Math.min(1, Math.abs(f(s.x, s.y) - s.a) / 0.12); t += Math.min(4, s.c) * (1 - (1 - e * e) ** 2) * (by(s.x) < 0.2 ? 2 : 1); } return t; };
  const seen = N.filter(s => !s.e && by(s.x) < 0.22).length; // the two ends of the sheet alone cannot tell a bow from a slant
  for (const b of seen < 5 ? [0] : [0, -0.3, 0.3, -0.6, 0.6, -0.9, 0.9, -1.2, 1.2, 1.5]) { const f = roll(S, n, stiff, TIE, fold, b), v = cost(f) * (b ? 1.25 + Math.abs(b) * 0.05 : 1); if (!best || v < best.v) best = { v, f, b }; } best.f.bow = best.b; return best.f;
}
function roll(S, n, stiff, TIE, fold, bend = 0) {
  const lean = x => bend * clamp((0.5 - (fold === 'l' ? x + 1 : 1 - x) / 2) / 0.25, 0, 1), up = (y, x) => { if (!bend) return y; const b = lean(x); return y * Math.cos(b) + Math.sin(b) * 1.5 * (y * y - 0.4); }; // only beside the fold
  // Paper turns sharply only beside the fold: the pieces are shorter there, and the rim of the sheet, seen clearly, is believed there even where it is steep.
  const bow = 0.75, near = x => fold === 'l' ? (x + 1) / 2 : fold === 'r' ? (1 - x) / 2 : 1, part = x => { const t = clamp((x + 1) / 2, 0, 1); return fold === 'l' ? t ** bow : fold === 'r' ? 1 - (1 - t) ** bow : t; }, pos = i => { const u = i / (n - 1); return (fold === 'l' ? u ** (1 / bow) : fold === 'r' ? 1 - (1 - u) ** (1 / bow) : u) * 2 - 1; };
  const m = n * 2, hat = x => { const u = part(x) * (n - 1), i = Math.min(n - 2, u | 0); return [i, u - i]; }; let W = S.map(s => s.c), c = new Array(m).fill(0), tie = null;
  for (let it = 0; it < 12; it++) {
    const A = Array.from({ length: m }, () => new Array(m).fill(0)), b = new Array(m).fill(0); let tot = 0;
    S.forEach((s, k) => { if (!W[k]) return; tot += W[k]; const [i, u] = hat(s.x), R = [[i, 1 - u], [i + 1, u], [n + i, (1 - u) * up(s.y, s.x)], [n + i + 1, u * up(s.y, s.x)]]; for (const [p, v] of R) { b[p] += W[k] * v * s.a; for (const [q, w] of R) A[p][q] += W[k] * v * w; } });
    const l = tot * stiff; for (const o of [0, n]) for (let i = 1; i < n - 1; i++) { const v = [[o + i - 1, 1], [o + i, -2], [o + i + 1, 1]], g = l * (fold && near(pos(i)) < 0.25 ? 0.12 : i < 3 || i > n - 4 ? 0.35 : 1); for (const [p, a] of v) for (const [q, e] of v) A[p][q] += g * a * e; } for (let i = 0; i < m; i++) A[i][i] += tot * (i < n ? 1e-6 : 1e-4); if (tie) for (let i = 0; i < n; i++) { const x = pos(i), l = tot * TIE / n, t = tie.a + tie.b * x, v = [[i, 1], [n + i, tie.y]]; for (const [p, a] of v) { b[p] += l * a * t; for (const [q, e] of v) A[p][q] += l * a * e; } } c = solve(A, b);
    // One roll of paper under one camera: whatever its profile, the slopes shrink to nothing at a single height. So head and foot vouch for each other.
    if (it > 1 && TIE) { const M = [0, 1, 2].map(() => [0, 0, 0]), B = [0, 0, 0]; for (let i = 0; i < n; i++) { const r = [-c[n + i], 1, pos(i)]; for (let p = 0; p < 3; p++) { B[p] += r[p] * c[i]; for (let q = 0; q < 3; q++) M[p][q] += r[p] * r[q]; } } M[0][0] += 0.004 * n; M[1][1] += 1e-4; M[2][2] += 1e-3; const [y, a, e] = solve(M, B); tie = { y: clamp(y, -1.2, 1.2), a, b: e }; }
    const f = s => { const [i, u] = hat(s.x); return c[i] * (1 - u) + c[i + 1] * u + (c[n + i] * (1 - u) + c[n + i + 1] * u) * up(s.y, s.x); }, e = S.map(s => Math.abs(f(s) - s.a)), k = Math.max(it < 5 ? 0.06 : 0.025, median(e) * 1.6) * 3; W = S.map((s, i) => { const K = s.e && near(s.x) < 0.16 ? Math.max(k, 0.9) : (s.ok || (!s.e && near(s.x) < 0.25)) && fold && it < 9 ? Math.max(k, 0.4) : k; return e[i] < K ? s.c * (1 - (e[i] / K) ** 2) ** 2 : 0; });
  }
  const g = (x, o) => { const [i, u] = hat(x); return c[o + i] * (1 - u) + c[o + i + 1] * u; }, f = (x, y) => { const v = clamp(y, -1.15, 1.15); return clamp(g(x, 0) + g(x, n) * up(v, x), -0.8, 0.8); }; f.grow = x => g(x, n) * (bend ? Math.cos(lean(x)) : 1); return f;
}
// The paper is longer than it looks where it slopes away from the camera, as it does next to the spine. Returns where in the picture each step along the paper lies.
function unroll(f, w, h, eye) {
  const N = 160, d = w / N, G = [0]; for (let i = 0; i < N; i++) G.push(G[i] + clamp(f.grow((i + 0.5) / N * 2 - 1), -0.7, 0.7) * 2 / h * d); const mid = median(G), s = G.map(v => Math.exp(v - mid)), X = s.map((v, i) => (i * d - eye.x) / v), Z = s.map(v => eye.f * (1 - 1 / v)), L = [0]; for (let i = 0; i < N; i++) L.push(L[i] + clamp(Math.hypot(X[i + 1] - X[i], Z[i + 1] - Z[i]), d * 0.75, d * 2.4));
  const c = L[N >> 1]; return X => { const t = X - w / 2 + c; if (t <= 0) return t; if (t >= L[N]) return w + t - L[N]; let a = 0, b = N; while (b - a > 1) { const m = a + b >> 1; if (L[m] <= t) a = m; else b = m; } return (a + (t - L[a]) / (L[b] - L[a])) * d; };
}
// Columns of upright print stand at even distances. Towards the fold they crowd together where the paper dives away from the camera: from their distances follows how far the paper really runs.
// Returns for each step along the paper where in the (straightened) picture it lies, or null.
function pitch(L, w, h, fold) {
  const P = new Float32Array(w), z = L.size, at = x => fold === 'l' ? x : w - 1 - x; let e0 = 1e9, e1 = 0; { const X = L.map(c => at(c.x)).sort((a, b) => a - b); e0 = X[X.length * 0.004 | 0]; e1 = X[X.length * 0.985 | 0]; }
  for (const c of L) { if (c.x1 - c.x0 > z * 2.2 || c.y1 - c.y0 > z * 2.2) continue; const a = Math.min(at(c.x0), at(c.x1)), b = Math.max(at(c.x0), at(c.x1)); for (let x = Math.max(0, a | 0); x <= Math.min(w - 1, b); x++) P[x] += Math.min(c.y1 - c.y0 + 1, z); }
  const N = Math.min(w, Math.ceil(e1) + 4), Q = P.slice(); for (let x = 1; x < w - 1; x++) Q[x] = (P[x - 1] + P[x] * 2 + P[x + 1]) / 4; const top = new Float32Array(N), r = Math.round(z * 3.5); for (let x = 0; x < N; x++) for (let u = -r; u <= r; u++) if (Q[x + u] > top[x]) top[x] = Q[x + u];
  const v = x => { const i = x | 0; return i < 0 || i >= w - 1 ? 0 : Q[i] * (1 - x + i) + Q[i + 1] * (x - i); }, good = (x, d) => (v(x) + v(x - d * 0.12) * 0.5 + v(x + d * 0.12) * 0.5 - v(x - d / 2) - v(x + d / 2)) / 2 / (Math.max(top[x | 0], z * 3) || 1);
  // The usual distance, on the open part of the page.
  let D = 0, best = 0; for (let d = z * 1.25; d < z * 3.2; d += 0.25) { let t = 0, n = 0; for (let x = Math.max(e0, w * 0.35) + d; x < e1 - d; x += 2) { const a = v(x) / (top[x | 0] || 1), b = v(x - d) / (top[x | 0] || 1), c = v(x - d / 2) / (top[x | 0] || 1); t += a * b - a * c; n++; } if (n > 20 && t / n > best) { best = t / n; D = d; } } if (best < 0.06) return null;
  // From the open side towards the fold, from column to column; the distance changes little from one to the next.
  const K = 26, dk = k => D * (0.28 + k / (K - 1) * 1.02), S = new Float32Array(N * K).fill(-1e9), from = new Int32Array(N * K).fill(-1), start = Math.min(e1, w * 0.8) | 0; let end = -1, top2 = -1e9;
  const usual = Math.round((1 - 0.28) / 1.02 * (K - 1)); for (let x = start; x > start - D * 1.5 && x >= 0; x--) S[x * K + usual] = good(x, D) * 2;
  for (let x = start; x >= Math.max(0, e0 - 1); x--) for (let k = 0; k < K; k++) { const s = S[x * K + k]; if (s < -1e8) continue; for (let q = Math.max(0, k - 4); q <= Math.min(K - 1, k + 3); q++) { const d = dk(q), X = Math.round(x - d); if (X < e0 - d * 0.6) { const V = s - (x - e0) / D * 0.2; if (V > top2) { top2 = V; end = x * K + k; } continue; } if (X < 0) continue; const u = (d / dk(k) - 1) / 0.16, V = s + good(X, d) * Math.sqrt(d / D) - 0.12 * u * u - (d > D * 1.12 ? 0.1 : 0), j = X * K + q; if (V > S[j]) { S[j] = V; from[j] = x * K + k; } } }
  if (end < 0) return null; const C = []; for (let j = end; j >= 0; j = from[j]) C.push(j / K | 0); if (C.length < 8) return null; // from the fold outwards
  const g = C.slice(1).map((x, i) => x - C[i]), sm = g.map((_, i) => { const a = Math.max(0, i - 1), b = Math.min(g.length, i + 2); return (g.slice(a, b).reduce((p, q) => p + q, 0) / (b - a) + g[i]) / 2; }), open = median(g.slice(Math.floor(g.length * 0.5))); let hit = 0, n = 0; C.forEach(x => { n++; if (good(x, D) > 0.1) hit++; }); if (hit < n * 0.55) return null;
  // Only the part beside the fold is changed.
  const rate = x => { let i = 0; const m = j => (C[j] + C[j + 1]) / 2; if (x <= m(0)) return 1 + (open / sm[0] - 1) * clamp(1 - (C[0] - sm[0] * 0.6 - x) / (sm[0] * 0.5), 0, 1); /* beyond the last column there is only shadow */ while (i < sm.length - 1 && m(i + 1) < x) i++; if (i >= sm.length - 1) return 1; const u = (x - m(i)) / (m(i + 1) - m(i)); return open / (sm[i] * (1 - u) + sm[i + 1] * u); }, R = new Float32Array(w + 1); let more = 0, last = 0;
  for (let x = 0; x <= w; x++) { const f = clamp((w * 0.5 - x) / (w * 0.12), 0, 1), v = clamp(rate(x), 0.5, 3.4); R[x] = 1 + (v - 1) * f; if (Math.abs(R[x] - 1) > 0.06) last = x; more += R[x] - 1; } if (last < w * 0.03) return null;
  const F = new Float32Array(w + 1); for (let x = 0; x < w; x++) F[x + 1] = F[x] + R[x]; const spare = clamp(w * 0.985 - (e1 + z * 2), 0, 1e9), shift = more > 0 ? Math.max(0, more - spare) : 0; // what does not fit on the outer side moves out at the fold
  return X => { const t = at(X) + shift; if (t <= 0) return at(t); if (t >= F[w]) return at(w + t - F[w]); let a = 0, b = w; while (b - a > 1) { const m = a + b >> 1; if (F[m] <= t) a = m; else b = m; } return at(a + (t - F[a]) / R[a]); };
}
function invert(at, x, y, p) { let X = x, Y = y; for (let i = 0; i < 12; i++) { at(X, Y, p); const a = x - p[0], b = y - p[1]; X += a; Y += b; if (Math.abs(a) + Math.abs(b) < 0.02) break; } p[0] = X; p[1] = Y; return p; }

// Slivers of desk, cover or shadow left along the rim of the cut-out: dark patches that touch the rim and stay close to it.
function sweep(im, seen) {
  const s = shrink(im, 900), { w, h } = s, g = grayOf(s), f = im.w / w, r = Math.max(8, Math.round(Math.min(w, h) * 0.035)), m = new Uint8Array(w * h), H = []; for (let y = r; y < h - r; y += 5) for (let x = r; x < w - r; x += 5) H.push(g[y * w + x]); H.sort((a, b) => a - b); const t = (H[Math.floor(H.length * 0.7)] || 200) * 0.7, gone = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const X = Math.min(im.w - 1, Math.round(x * f)), Y = Math.min(im.h - 1, Math.round(y * f)), e = Math.min(seen.l ? x : w, seen.t ? y : h, seen.r ? w - 1 - x : w, seen.b ? h - 1 - y : h); if (im.d[(Y * im.w + X) * 4 + 3] === 254) gone[y * w + x] = 1; if (e < r * 1.6 && (g[y * w + x] < t || gone[y * w + x])) m[y * w + x] = 1; }
  const { lab, list } = components(m, w, h), bad = new Set(list.filter(c => { if (c.x0 > 1 && c.y0 > 1 && c.x1 < w - 2 && c.y1 < h - 2) return false; const L = seen.l && c.x1 < r, R = seen.r && c.x0 > w - r, T = seen.t && c.y1 < r, B = seen.b && c.y0 > h - r; if (L || R || T || B) return true; return false; }).map(c => c.id)), rim = new Set(list.filter(c => (seen.l && c.x0 <= 1) || (seen.t && c.y0 <= 1) || (seen.r && c.x1 >= w - 2) || (seen.b && c.y1 >= h - 2)).map(c => c.id)), k = new Uint8Array(w * h);
  // A patch running round a corner reaches far along both sides, yet nowhere goes deep.
  const deep = new Set(); for (let i = 0; i < k.length; i++) if (lab[i] && rim.has(lab[i]) && !gone[i]) { const x = i % w, y = i / w | 0; if (Math.min(x, y, w - 1 - x, h - 1 - y) > r) deep.add(lab[i]); }
  let n = 0; for (let i = 0; i < k.length; i++) if (lab[i] && !gone[i] && (bad.has(lab[i]) || (rim.has(lab[i]) && !deep.has(lab[i])))) { k[i] = 1; n++; } if (!n) return; const K = morph(k, w, h, 2, true);
  for (let y = 0; y < im.h; y++) for (let x = 0; x < im.w; x++) if (K[Math.min(h - 1, y / f | 0) * w + Math.min(w - 1, x / f | 0)]) im.d[(y * im.w + x) * 4 + 3] = 254;
}
// A cut-out by its four corners: take off what is not paper along each side, line by line.
function tidy(im) {
  const { w, h } = im, g = grayOf(im), a = []; for (let y = h * 0.2 | 0; y < h * 0.8; y += 3) for (let x = w * 0.2 | 0; x < w * 0.8; x += 3) a.push(g[y * w + x]); a.sort((p, q) => p - q); const t = (a[a.length * 0.7 | 0] || 200) * 0.8;
  const run = (n, len, at) => { let e = 0; const max = Math.round(n * 0.07); for (let i = 0; i < max; i++) { let c = 0; for (let j = 0; j < len; j += 2) if (g[at(i, j)] < t) c++; if (c > len / 2 * 0.12) e = i + 1; else if (c < len / 2 * 0.03) break; } return e ? e + 1 : 0; };
  const l = run(w, h, (i, j) => j * w + i), r = run(w, h, (i, j) => j * w + w - 1 - i), u = run(h, w, (i, j) => i * w + j), d = run(h, w, (i, j) => (h - 1 - i) * w + j), o = l + r + u + d ? crop(im, l, u, w - l - r, h - u - d) : im; sweep(o, { l: true, r: true, t: true, b: true }); return o;
}
// A map worked out at the corners of a fine mesh, and between them by proportion. Same picture scaled by k on both sides.
// The end of a sheet never runs through a row of characters. Where the line found does, it lies further out: it is moved there, beside that row only.
function spare(im, z, ends) {
  const { w, h } = im, g = grayOf(im), q = Math.max(1, Math.round(z / 12)), a = Math.floor(w / q), b = Math.floor(h / q), G = new Uint8Array(a * b); for (let y = 0; y < b; y++) for (let x = 0; x < a; x++) { let v = 255; for (let j = 0; j < q; j++) for (let i = 0; i < q; i++) v = Math.min(v, g[(y * q + j) * w + x * q + i]); G[y * a + x] = v; } z /= q;
  for (const e in ends) { if (!ends[e]) continue; const [F, o, k, out] = ends[e], hor = e === 't' || e === 'b', n = hor ? a : b, m = hor ? b : a, at = i => (F[Math.min(F.length - 1, i * q)] - o) * k / q, R = Math.ceil(z * 4), M = new Uint8Array(a * b), px = (i, j) => hor ? j * a + i : i * a + j;
    for (let i = 0; i < n; i++) { const y = at(i), v = []; for (let j = Math.ceil(Math.max(0, y - R)); j <= Math.min(m - 1, y + R); j++) if ((j - y) * out < 0) v.push(G[px(i, j)]); if (v.length < 4) continue; let top = 0; for (let u = -6; u <= 6; u += 3) { const I = clamp(i + u, 0, n - 1); for (let j = Math.ceil(Math.max(0, y - R)); j <= Math.min(m - 1, y + R); j++) if ((j - y) * out < 0) top = Math.max(top, G[px(I, j)]); } for (let j = Math.ceil(Math.max(0, y - R)); j <= Math.min(m - 1, y + R); j++) if (G[px(i, j)] < top * 0.6 && im.d[(hor ? j * q * w + i * q : i * q * w + j * q) * 4 + 3] === 255) M[px(i, j)] = 1; }
    const C = components(M, a, b).list.map(c => hor ? { i0: c.x0, i1: c.x1, j0: c.y0, j1: c.y1 } : { i0: c.y0, i1: c.y1, j0: c.x0, j1: c.x1 }).filter(c => { const s = Math.max(c.i1 - c.i0, c.j1 - c.j0) + 1; return s > z * 0.35 && s < z * 4; }).sort((p, r) => p.i0 - r.i0), across = C.filter(c => { const y = at((c.i0 + c.i1) / 2), H = c.j1 - c.j0 + 1; return y - c.j0 > H * 0.12 && c.j1 - y > H * 0.12 && H > z * 0.35; }), done = new Set();
    for (const c of across) { if (done.has(c)) continue; done.add(c); let i0 = c.i0, i1 = c.i1, j0 = c.j0, j1 = c.j1, all = 1, grew = true; while (grew) { grew = false; const s = clamp(j1 - j0 + 1, z * 0.8, z * 3.5); for (const p of C) { if (done.has(p) || p.i0 > i1 + s * 1.1 || p.i1 < i0 - s * 1.1) continue; const mid = (p.j0 + p.j1) / 2; if (mid < j0 - s * 0.15 || mid > j1 + s * 0.15 || Math.max(j1, p.j1) - Math.min(j0, p.j0) > Math.max(s * 1.5, z * 1.6)) continue; done.add(p); all++; i0 = Math.min(i0, p.i0); i1 = Math.max(i1, p.i1); j0 = Math.min(j0, p.j0); j1 = Math.max(j1, p.j1); grew = true; } }
      const s = j1 - j0 + 1; if (all < 4 || i1 - i0 < s * 2.2 || s > z * 4.5) continue; const lim = (out < 0 ? j0 - s * 0.35 : j1 + s * 0.35) * q / k + o; for (let i = Math.max(0, Math.round((i0 - s * 0.6) * q)); i < Math.min(F.length, (i1 + s * 0.6) * q); i++) F[i] = out < 0 ? Math.min(F[i], lim) : Math.max(F[i], lim); } }
}
function mesh(at, x0, y0, bw, bh, k) {
  const n = 80, C = new Float32Array((n + 1) * (n + 1) * 2), p = [0, 0], a = n / (bw * k), b = n / (bh * k); for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) { at(x0 + bw * i / n, y0 + bh * j / n, p); C[(j * (n + 1) + i) * 2] = p[0] * k; C[(j * (n + 1) + i) * 2 + 1] = p[1] * k; }
  return (x, y, q) => { const X = Math.min(n - 0.001, x * a), Y = Math.min(n - 0.001, y * b), i = X | 0, j = Y | 0, u = X - i, v = Y - j, z = (j * (n + 1) + i) * 2, t = z + (n + 1) * 2; q[0] = (C[z] * (1 - u) + C[z + 2] * u) * (1 - v) + (C[t] * (1 - u) + C[t + 2] * u) * v; q[1] = (C[z + 1] * (1 - u) + C[z + 3] * u) * (1 - v) + (C[t + 1] * (1 - u) + C[t + 3] * u) * v; };
}
// The shade beside the fold swallows the last line of print. It changes across the page but hardly along it, so the brightest of a tall, narrow strip tells how deep it is; then it is lifted to the level of the open page.
function lift(img, fold) {
  const s = shrink(img, 800), { w, h } = s, g = grayOf(s), n = Math.round(w * 0.3), st = 6, R = Math.round(h * 0.06), N = Math.ceil(h / st), F = new Float32Array(N * n).fill(1), px = x => fold === 'l' ? x : w - 1 - x;
  for (let q = 0; q < N; q++) {
    const y = Math.min(h - 1, q * st), B = new Float32Array(n); for (let x = 0; x < n; x++) { let n = 0; const X = px(x); for (let u = -R; u <= R; u += 3) { const Y = y + u; if (Y < 0 || Y >= h || s.d[(Y * w + X) * 4 + 3] === 254) continue; into(n++, g[Y * w + X]); } B[x] = n > 6 ? strip[n * 0.8 | 0] : 0; }
    const S = B.map((_, x) => median(B.slice(Math.max(0, x - 1), x + 2))), top = median(S.slice(Math.round(n * 0.6))); if (top < 60) continue;
    // From the open page towards the fold. A picture begins abruptly, a shade does not.
    let f = 1; for (let x = n - 1; x >= 0; x--) { const a = S[Math.min(n - 1, x + 6)], b = S[x]; if (b < 14 || b < a * 0.5) { for (let k = x; k >= 0; k--) F[q * n + k] = f; break; } const z = clamp(top / b, 1, 5); f = x > n * 0.75 ? 1 + (z - 1) * (n - x) / (n * 0.25) : z; F[q * n + x] = f; }
  }
  // Neighbouring strips agree with each other.
  const M = F.slice(); for (let q = 0; q < N; q++) for (let x = 0; x < n; x++) { const v = []; for (let u = -3; u <= 3; u++) if (q + u >= 0 && q + u < N) v.push(F[(q + u) * n + x]); M[q * n + x] = median(v); }
  // Lifting the shade lifts its grain as well: how strong that is, neighbouring dots tell.
  const o = { ...img, d: img.d.slice() }, k = img.w / w, E = []; for (let y = 2; y < img.h - 2; y += 7) for (let i = 2; i < n * k * 0.4; i += 5) { const p = (y * img.w + (fold === 'l' ? i : img.w - 1 - i)) * 4; if (img.d[p + 3] !== 254 && img.d[p + 4 + 3] !== 254) E.push(Math.abs(lum(img.d, p) - lum(img.d, p + 4))); } const grit = median(E) * 1.05;
  for (let y = 0; y < img.h; y++) { const b = clamp(y / k / st, 0, N - 1.001), j = b | 0, v = b - j, J = Math.min(N - 1, j + 1); for (let i = 0; i < Math.min(img.w, n * k); i++) { const a = clamp((i + 0.5) / k - 0.5, 0, n - 1.001), e = a | 0, u = a - e, f = (M[j * n + e] * (1 - u) + M[j * n + e + 1] * u) * (1 - v) + (M[J * n + e] * (1 - u) + M[J * n + e + 1] * u) * v; if (f < 1.01) continue; const X = fold === 'l' ? i : img.w - 1 - i, p = (y * img.w + X) * 4; let A = img.d[p], Bb = img.d[p + 1], Cc = img.d[p + 2];
    if (f > 1.25 && grit > 0.8) { // average with the dots around that differ no more than grain does, and let the colour of the grain go
      const c = lum(img.d, p), t = grit * 4.2, R = f > 1.7 ? 2 : 1; let m = 0, r = 0, g2 = 0, b2 = 0; for (let e = -R; e <= R; e++) for (let q = -R; q <= R; q++) { const Y = y + e, Z = X + q; if (Y < 0 || Z < 0 || Y >= img.h || Z >= img.w) continue; const j = (Y * img.w + Z) * 4; if (img.d[j + 3] === 254 || Math.abs(lum(img.d, j) - c) > t) continue; r += img.d[j]; g2 += img.d[j + 1]; b2 += img.d[j + 2]; m++; } if (m) { A = r / m; Bb = g2 / m; Cc = b2 / m; } }
    o.d[p] = A * f; o.d[p + 1] = Bb * f; o.d[p + 2] = Cc * f; } }
  return o;
}
// Straighten one page and cut it out, in a single resampling of the picture given.
function flat(img, o) {
  const s = shrink(img, 1300), { w, h } = s, k = img.w / w, L0 = glyphs(s); if (L0.length < 40) return null; const big = shrink(img, 1700), kb = big.w / w; // The fold of a book is known from the split. Searching for an edge there only finds the shade before it, and cuts the inner margin away.
  const fold = (E, im) => { if (o.fold && o.crop) { const N = 40, x = o.fold === 'l' ? 1 : im.w - 2; E[o.fold] = { seen: true, open: false, rate: { all: 1, mean: 0.1, ends: 1, cut: 0 }, ok: Array(N).fill(true), P: Array.from({ length: N }, (_, j) => [x, (j + 0.5) / N * im.h]) }; } return E; };
  let core = printed(s, L0, o.crop && o.fold), O = fold(o.crop ? outline(s, core, L0.size) : {}, s), L = core.L;
  let maps = [], D = directions(s, big, L, true, o.crop && o.fold), first = null, now = null, cur = s, tilt = 0, bent = 0, was = 1; const p = [0, 0], back = (at, Q) => Q && ({ ...Q, P: Q.P.map(([x, y]) => { invert(at, x, y, p); return [p[0], p[1]]; }) });
  const chain = M => (x, y, q) => { q[0] = x; q[1] = y; for (let i = M.length - 1; i >= 0; i--) M[i](q[0], q[1], q); };
  let E = O, vert = o.vert ?? D.vert;
  let wider = false, kept = 0, rest = 9; const beside = S => { const N = S.filter(e => o.fold && o.crop && (o.fold === 'l' ? e.x + 1 : 1 - e.x) < 0.44); return N.length > 5 ? off(N) : 0; };
  for (let pass = 0; pass < 5; pass++) {
    let H = D.H.concat(edgeSlopes(E.t, true, w, h), edgeSlopes(E.b, true, w, h)), V = D.V.concat(edgeSlopes(E.l, false, w, h), edgeSlopes(E.r, false, w, h));
    // Handwriting leans by habit. When strokes stand askew to their own lines and no edge of the sheet bears them out, go by the lines alone.
    { const along = D.vert ? V : H, across = D.vert ? H : V, md = T => { const S = T; return S.length ? median(S.map(e => e.a)) : null; }, a = md(along.filter(e => !e.k && !e.e)), b = md(across.filter(e => e.k)), c = md(across.filter(e => e.e)); if (a !== null && b !== null && Math.abs(a + b) > 0.035 && (c === null || Math.abs(b - c) > Math.abs(a + b) * 0.5)) { const keep = across.filter(e => !e.k), all = along.filter(e => !e.k); for (const x of [-0.7, 0, 0.7]) for (const y of [-0.7, 0, 0.7]) if (c === null) keep.push({ x, y, a: -a, c: 4 }); if (D.vert) { H = keep; V = all; } else { V = keep; H = all; } } } if (H.length + V.length < 6) break; const sureOf = S => { const a = S.filter(e => !e.k); return off(a.length > 5 ? a : S); }, cost = sureOf(H) + sureOf(V); side = beside(H); if (!pass) first = now = cost; else { if (!wider && cost > now * 0.985 && side > rest * 0.97) { maps.length = kept; break; } now = cost; } const less = side < rest * 0.9; rest = side; if ((cost < 0.004 && side < 0.02) || pass === (o.fold && D.vert ? 4 : 3) || (pass > 1 && !wider && !less && cost > was * 0.93)) break; was = cost; kept = maps.length; wider = false;
    const rich = H.length > 24 && o.bend !== false, f = rich ? rolled(H, o.bend === 'soft' ? 9 : 17, o.bend === 'soft' ? 0.02 : 0.002, 0, o.crop && o.fold) : H.length > 3 ? surface(H, 1, 1) : () => 0, g = V.length > 3 ? surface(V, V.length > 14 ? 3 : 1, V.length > 24 ? 2 : 1) : () => 0;
    if (!pass) { tilt = (f(0, 0) - g(0, 0)) / 2; bent = Math.max(...[-0.8, -0.4, 0.4, 0.8].map(x => Math.abs(f(x, 0) - f(0, 0)))); }
    const open = !pass && rich && bent > 0.03 ? unroll(f, w, h, { x: (o.eye?.x ?? img.w / 2) / k, f: (o.eye?.f ?? Math.max(img.w, img.h) * 0.75) / k }) : X => X, fy = follow(f, w, h), gx = follow((a, b) => g(b, a), h, w); maps.push((X0, Y, q) => { const X = open(X0); let x = X, y = Y; for (let i = 0; i < 4; i++) { x = gx(y, X); y = fy(x, Y); } q[0] = x; q[1] = y; });
    let at = chain(maps); const tab = mesh(at, 0, 0, w, h, 1), tb = mesh(at, 0, 0, w, h, kb); cur = remap(s, w, h, tab); const cb = remap(big, big.w, big.h, tb), G = glyphs(cur); if (G.length < 30) { maps.pop(); break; } D = directions(cur, cb, G, true, o.crop && o.fold);
    if (o.fold && o.bend === true && D.vert && pass < 3) { const f = pitch(G, w, h, o.fold); if (f) { wider = true; maps.push((X, Y, q) => { q[0] = f(X); q[1] = Y; }); at = chain(maps); cur = remap(s, w, h, mesh(at, 0, 0, w, h, 1)); const G2 = glyphs(cur); if (G2.length < 30) { maps.pop(); break; } D = directions(cur, remap(big, big.w, big.h, mesh(at, 0, 0, w, h, kb)), G2, true, o.crop && o.fold); } } E = Object.fromEntries(Object.entries(O).map(([e, Q]) => [e, back(at, Q)]));
  }
  const at = chain(maps);
  // Once everything is straight the edge of the sheet is easier to see: look again.
  if (o.crop) { E = Object.fromEntries(Object.entries(O).map(([e, Q]) => [e, back(at, Q)])); if (maps.length) { const im = remap(s, w, h, mesh(at, 0, 0, w, h, 1)), G = glyphs(im), again = G.length > 30 ? outline(im, printed(im, G, o.fold), G.size, true) : {}; for (const e of 'lrtb') if (e !== o.fold && again[e]?.seen && !(again[e].open && E[e] && !E[e].open)) E[e] = again[e]; } }
  // The print, where it now lies, always stays.
  const K = { x0: 1e9, x1: -1e9, y0: 1e9, y1: -1e9 }, xs = [], ys = []; for (const c of L) { invert(at, c.x, c.y, p); xs.push(p[0]); ys.push(p[1]); } xs.sort((a, b) => a - b); ys.sort((a, b) => a - b); const qt = (a, f) => a[Math.min(a.length - 1, a.length * f | 0)], m = L.size * 0.9; K.x0 = qt(xs, 0.01) - m; K.x1 = qt(xs, 0.99) + m; K.y0 = qt(ys, 0.004) - m; K.y1 = qt(ys, 0.996) + m;
  const box = { x0: 0, y0: 0, x1: w - 1, y1: h - 1 }, notes = [], line = {}; const ins = Math.max(1.5, Math.max(w, h) * 0.0025);
  if (o.crop) {
    for (const e of 'lrtb') { const Q = E[e]; if (!Q) continue; const hor = e === 't' || e === 'b', out = e === 'l' || e === 't' ? -1 : 1, T = Q.P.map(q => q[hor ? 0 : 1]), U = Q.P.map(q => q[hor ? 1 : 0]), smooth = U.map((_, i) => median(U.slice(Math.max(0, i - 3), i + 4)) - out * (Q.open ? 0 : ins)); line[e] = v => { if (v <= T[0]) return smooth[0]; let i = 1; while (i < T.length - 1 && T[i] < v) i++; const u = clamp((v - T[i - 1]) / (T[i] - T[i - 1] || 1), 0, 1); return smooth[i - 1] * (1 - u) + smooth[i] * u; }; const z = smooth.slice().sort((a, b) => a - b), v = Q.open ? z[out < 0 ? 0 : z.length - 1] : z[Math.round((z.length - 1) * (out < 0 ? 0.12 : 0.88))]; if (Q.open) delete line[e]; box[{ l: 'x0', r: 'x1', t: 'y0', b: 'y1' }[e]] = v; }
    box.x0 = clamp(Math.min(box.x0, K.x0), -w * 0.3, w - 1); box.x1 = clamp(Math.max(box.x1, K.x1), 1, w * 1.3); box.y0 = clamp(Math.min(box.y0, K.y0), -h * 0.1, h - 1); box.y1 = clamp(Math.max(box.y1, K.y1), 1, h * 1.1); notes.push('切り出し');
    // No end of the sheet in sight, as paper and desk look alike: leave about as much margin as on the other side, and more where something is printed.
    const far = { l: [], r: [], t: [], b: [] }; for (const c of L.all || L) { const z = Math.max(c.x1 - c.x0, c.y1 - c.y0) + 1; if (z < L.size * 0.4 || z > L.size * 2) continue; invert(at, c.x, c.y, p); if (p[0] < K.x0 && p[1] > K.y0 && p[1] < K.y1) far.l.push(p[0]); if (p[0] > K.x1 && p[1] > K.y0 && p[1] < K.y1) far.r.push(p[0]); if (p[1] < K.y0 && p[0] > K.x0 && p[0] < K.x1) far.t.push(p[1]); if (p[1] > K.y1 && p[0] > K.x0 && p[0] < K.x1) far.b.push(p[1]); }
    for (const [e, v, f, opp] of [['l', 'x0', -1, 'r'], ['r', 'x1', 1, 'l'], ['t', 'y0', -1, 'b'], ['b', 'y1', 1, 't']]) { if (e === o.fold || !E[e]?.open || !E[opp] || E[opp].open || opp === o.fold) continue; const ov = { l: 'x0', r: 'x1', t: 'y0', b: 'y1' }[opp], room = Math.max(0, Math.min(...[K[ov], ...far[opp]].map(q => Math.abs(box[ov] - q)))); let m = Math.max(room * 1.25, L.size * 3); for (const q of far[e]) m = Math.max(m, Math.abs(q - K[v]) + L.size * 1.5); const lim = K[v] + f * m; if ((lim - box[v]) * f < 0) box[v] = lim; }
  }
  const bw = box.x1 - box.x0, bh = box.y1 - box.y0, W = Math.round(bw * k), Hh = Math.round(bh * k), im = remap(img, W, Hh, mesh(at, box.x0, box.y0, bw, bh, k));
  if (o.crop) { // What little lies beyond the curved edges becomes blank.
    const lo = new Float32Array(Hh), hi = new Float32Array(Hh), tp = new Float32Array(W), bt = new Float32Array(W); for (let y = 0; y < Hh; y++) { const Y = box.y0 + y / k, on = Y > K.y0 && Y < K.y1; lo[y] = line.l ? (on ? Math.min(line.l(Y), K.x0) : line.l(Y)) : -1e9; hi[y] = line.r ? (on ? Math.max(line.r(Y), K.x1) : line.r(Y)) : 1e9; } for (let x = 0; x < W; x++) { const X = box.x0 + x / k, on = X > K.x0 && X < K.x1; tp[x] = line.t ? (on ? Math.min(line.t(X), K.y0) : line.t(X)) : -1e9; bt[x] = line.b ? (on ? Math.max(line.b(X), K.y1) : line.b(X)) : 1e9; }
    spare(im, L.size * k, { t: line.t && o.fold !== 't' && [tp, box.y0, k, -1], b: line.b && [bt, box.y0, k, 1], l: line.l && o.fold !== 'l' && [lo, box.x0, k, -1], r: line.r && o.fold !== 'r' && [hi, box.x0, k, 1] });
    for (let y = 0; y < Hh; y++) for (let x = 0; x < W; x++) { const X = box.x0 + x / k, Y = box.y0 + y / k; if (X < lo[y] || X > hi[y] || Y < tp[x] || Y > bt[x]) im.d[(y * W + x) * 4 + 3] = 254; }
  }
  im.tint = Object.fromEntries('lrtb'.split('').map(e => [e, !!(O[e]?.tint || E[e]?.tint)]));
  if (o.crop) sweep(im, { l: E.l && !E.l.open, r: E.r && !E.r.open, t: E.t && !E.t.open, b: E.b && !E.b.open });
  { const e = L.size * 0.85; im.print = [(qt(xs, 0.003) - e - box.x0) * k, (qt(ys, 0.003) - e - box.y0) * k, (qt(xs, 0.997) + e - box.x0) * k, (qt(ys, 0.997) + e - box.y0) * k]; }
  // The foot of the page once more from the photo itself, as far as asked below the cut.
  im.foot = more => { const z = clamp(2200 / Hh, 1, 1.6), y = box.y0 + bh * 0.86, H = bh * (0.14 + more), M = mesh(at, box.x0, y, bw, H, k), b = remap(img, Math.round(W * z), Math.round(H * k * z), (a, c, q) => M(a / z, c / z, q)); b.page = Math.round(Hh * z); return b; };
  if (Math.abs(tilt) > 0.005) notes.unshift('傾き ' + (Math.abs(tilt) * 180 / Math.PI).toFixed(1) + '°'); if (maps.length && bent > 0.02) notes.push('湾曲補正'); else if (maps.length && Math.abs(tilt) <= 0.005) notes.push('ゆがみ補正');
  return { im, notes, info: { vert, first, now, E, O, core, passes: maps.length } };
}


// How much one side of the paper is longer than the other. The print of half a page can mislead the levelling; the paper itself then tells.
function lopsided(img) {
  const s = shrink(img, 420), M = paperMask(s, false), C = components(M.mask, s.w, s.h), A = s.w * s.h, L = C.list.filter(c => c.area > A * 0.03).sort((a, b) => b.area - a.area); if (!L.length || L[0].area > A * 0.985) return null;
  const top = L[0], on = new Uint8Array(A), ids = new Set(L.filter(c => c === top || (c.area > top.area * 0.12 && Math.min(c.y1, top.y1) - Math.max(c.y0, top.y0) > (c.y1 - c.y0) * 0.6)).map(c => c.id)), b = { x0: s.w, x1: 0, y0: s.h, y1: 0 }; for (let i = 0; i < A; i++) if (ids.has(C.lab[i])) { on[i] = 1; const x = i % s.w, y = i / s.w | 0; b.x0 = Math.min(b.x0, x); b.x1 = Math.max(b.x1, x); b.y0 = Math.min(b.y0, y); b.y1 = Math.max(b.y1, y); }
  const long = (f, hor) => { const R = []; for (let q = -0.03; q <= 0.031; q += 0.01) { let p = -1, e = -1; const n = hor ? s.w : s.h, v = Math.round(hor ? b.y0 + (b.y1 - b.y0) * (f + q) : b.x0 + (b.x1 - b.x0) * (f + q)); for (let k = 0; k < n; k++) if (on[hor ? v * s.w + k : k * s.w + v]) { if (p < 0) p = k; e = k; } if (e > p) R.push(e - p); } return R.length ? median(R) : 0; }, a = long(0.1), c = long(0.9), d = long(0.12, true), e = long(0.88, true); return a && c && d && e ? Math.abs(Math.log(a / c)) + Math.abs(Math.log(d / e)) : null;
}
// A page with hardly any print (the end of a chapter, a bare half of a spread) offers no lines to go by. Its four edges give its shape instead.
function sheetOnly(img, fold) {
  const s = shrink(img, 1300), { w, h } = s, t = shrink(img, 700), M = paperMask(t, false), C = components(M.mask, t.w, t.h), b = C.list.sort((p, q) => q.area - p.area)[0], z = w / t.w; if (!b || b.area < t.w * t.h * 0.15 || b.area > t.w * t.h * 0.985) return null;
  const all = glyphs(s); let near = keep(C.lab, b.id); near = fillHoles(near, t.w, t.h); const on = all.filter(c => { const e = 3; return [[-e, 0], [e, 0], [0, -e], [0, e]].every(([p, q]) => near[clamp(Math.round(c.y / z) + q, 0, t.h - 1) * t.w + clamp(Math.round(c.x / z) + p, 0, t.w - 1)]); }); if (on.length >= 40) return null;
  const c = paperColour(t, near); if (Math.max(...c.map((v, i) => Math.abs(v - M.border[i]))) < 14) return null;
  // Print outside this sheet, but on paper of its colour: then this is only a part of what was photographed.
  { const v = Math.max(...c) + 1; let n = 0; for (const e of all) { if (near[clamp(Math.round(e.y / z), 0, t.h - 1) * t.w + clamp(Math.round(e.x / z), 0, t.w - 1)]) continue; const S = []; for (let a = -3; a <= 3; a++) for (let b = -3; b <= 3; b++) { const i = (clamp(Math.round(e.y + a * 4), 0, h - 1) * w + clamp(Math.round(e.x + b * 4), 0, w - 1)) * 4; S.push([lum(s.d, i), i]); } S.sort((a, b) => a[0] - b[0]); const i = S[30][1], q = [s.d[i], s.d[i + 1], s.d[i + 2]], u = Math.max(...q) + 1; if (u > v * 0.55 && q.every((a, k) => Math.abs(a / u - c[k] / v) < 0.07)) n++; } if (n > 30) return null; }
  // Start well inside the paper, on every row and column.
  const X0 = [], X1 = [], Y0 = [], Y1 = []; for (let y = b.y0; y <= b.y1; y++) { let p = -1, q = -1; for (let x = 0; x < t.w; x++) if (near[y * t.w + x]) { if (p < 0) p = x; q = x; } if (q - p > (b.x1 - b.x0) * 0.5) { X0.push(p); X1.push(q); } } for (let x = b.x0; x <= b.x1; x++) { let p = -1, q = -1; for (let y = 0; y < t.h; y++) if (near[y * t.w + x]) { if (p < 0) p = y; q = y; } if (q - p > (b.y1 - b.y0) * 0.5) { Y0.push(p); Y1.push(q); } } if (X0.length < 9 || Y0.length < 9) return null;
  const at = (a, f) => a.sort((p, q) => p - q)[(a.length - 1) * f | 0] * z, iw = (b.x1 - b.x0) * z * 0.05, ih = (b.y1 - b.y0) * z * 0.05, core = { x0: at(X0, 0.9) + iw, x1: at(X1, 0.1) - iw, y0: at(Y0, 0.9) + ih, y1: at(Y1, 0.1) - ih }; if (core.x1 - core.x0 < w * 0.15 || core.y1 - core.y0 < h * 0.15) return null;
  if (fold === 'l') core.x0 = Math.min(core.x0, w * 0.1); if (fold === 'r') core.x1 = Math.max(core.x1, w * 0.9);
  const E = outline(s, core, Math.max(w, h) / 90, true, fold), F = {};
  for (const e of 'lrtb') {
    if (e === fold) { const x = e === 'l' ? 1.5 : w - 2.5; F[e] = () => x; continue; } const Q = E[e]; if (!Q || Q.open || Q.rate.all < 0.7) return null; const hor = e === 't' || e === 'b', T = Q.P.map(p => p[hor ? 0 : 1]), V = Q.P.map(p => p[hor ? 1 : 0]), D = hor ? w : h, n = hor ? 6 : 3; let W = Q.ok.map(v => v ? 1 : 0.05), k = null;
    for (let it = 0; it < 6; it++) { const A = Array.from({ length: n }, () => new Float64Array(n + 1)); T.forEach((v, i) => { const u = v / D * 2 - 1, p = [1]; for (let j = 1; j < n; j++) p.push(p[j - 1] * u); for (let a = 0; a < n; a++) { for (let c = 0; c < n; c++) A[a][c] += W[i] * p[a] * p[c]; A[a][n] += W[i] * p[a] * V[i]; } }); for (let a = 0; a < n; a++) A[a][a] += 1e-4 * T.length * (a > 1 ? a : 0) + 1e-9;
      for (let a = 0; a < n; a++) { let m = a; for (let c = a + 1; c < n; c++) if (Math.abs(A[c][a]) > Math.abs(A[m][a])) m = c; [A[a], A[m]] = [A[m], A[a]]; for (let c = 0; c < n; c++) if (c !== a) { const f = A[c][a] / A[a][a]; for (let j = a; j <= n; j++) A[c][j] -= f * A[a][j]; } } k = A.map((r, a) => r[n] / r[a]); const f = v => { const u = v / D * 2 - 1; return k.reduceRight((q, c) => q * u + c, 0); }, R = T.map((v, i) => Math.abs(V[i] - f(v))), tol = Math.max(1.5, median(R) * 2.5); W = R.map((q, i) => (Q.ok[i] ? 1 : 0.05) / (1 + (q / tol) ** 2)); }
    const K = k, U = T.map((v, i) => Q.ok[i] ? V[i] - k.reduceRight((q, c) => q * (v / D * 2 - 1) + c, 0) : 0), res = U.map((_, i) => median(U.slice(Math.max(0, i - 1), i + 2))), more = v => { if (v <= T[0]) return res[0]; if (v >= T[T.length - 1]) return res[res.length - 1]; let i = 1; while (T[i] < v) i++; const u = (v - T[i - 1]) / (T[i] - T[i - 1]); return res[i - 1] * (1 - u) + res[i] * u; }, lo = T[0], hi = T[T.length - 1], f = v => { const u = v / D * 2 - 1; return K.reduceRight((q, c) => q * u + c, 0); }, ins = Math.max(1.5, Math.max(w, h) * 0.0025) * (e === 'l' || e === 't' ? 1 : -1), slope = (a, g) => (f(a + g) - f(a)) / g; const sl = slope(lo, 6), sh = -slope(hi, -6) * -1; F[e] = v => ins + more(v) + (v < lo ? f(lo) + (v - lo) * sl : v > hi ? f(hi) + (v - hi) * sh : f(v));
  }
  const corner = (side, end) => { let x = side === 'l' ? core.x0 : core.x1, y = end === 't' ? core.y0 : core.y1; for (let i = 0; i < 12; i++) { x = F[side](y); y = F[end](x); } return [x, y]; }, A = corner('l', 't'), B = corner('r', 't'), Cc = corner('r', 'b'), D = corner('l', 'b'), d = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]), W = (d(A, B) + d(D, Cc)) / 2, H = (d(A, D) + d(B, Cc)) / 2; if (!(W > w * 0.2 && H > h * 0.2) || areaOf([A, B, Cc, D]) < b.area * z * z * 0.8) return null;
  const k = img.w / w, ow = Math.round(W * k), oh = Math.round(H * k), put = (x, y, q) => { const u = x / ow, v = y / oh, tx = A[0] + (B[0] - A[0]) * u, bx = D[0] + (Cc[0] - D[0]) * u, ly = A[1] + (D[1] - A[1]) * v, ry = B[1] + (Cc[1] - B[1]) * v, ty = F.t(tx), by = F.b(bx), lx = F.l(ly), rx = F.r(ry), g = i => (A[i] * (1 - u) + B[i] * u) * (1 - v) + (D[i] * (1 - u) + Cc[i] * u) * v; q[0] = ((1 - v) * tx + v * bx + (1 - u) * lx + u * rx - g(0)) * k; q[1] = ((1 - v) * ty + v * by + (1 - u) * ly + u * ry - g(1)) * k; };
  const im = remap(img, ow, oh, put), G = glyphs(shrink(im, 1300)), f = Math.max(ow, oh) / Math.min(1300, Math.max(ow, oh)), text = G.filter(c => c.x0 * f > ow * 0.02 && c.x1 * f < ow * 0.98 && c.y0 * f > oh * 0.015 && c.y1 * f < oh * 0.985); X = text.length ? text : [{ x0: ow * 0.45 / f, x1: ow * 0.55 / f, y0: oh * 0.45 / f, y1: oh * 0.55 / f }]; im.print = [Math.min(...X.map(c => c.x0)) * f - 6, Math.min(...X.map(c => c.y0)) * f - 6, Math.max(...X.map(c => c.x1)) * f + 6, Math.max(...X.map(c => c.y1)) * f + 6];
  return { im, notes: ['切り出し'], info: { vert: false } };
}

// The hand that holds the book, however large: marked in the picture (253 in its fourth byte), so that it is taken neither for paper nor for the end of a page. A wooden desk has the colour of skin as well, but it lies all around.
function markHand(img) {
  const s = shrink(img, 700), { w, h } = s, A = w * h, paper = paperColour(s); let m = skinMask(s, paper); m = morph(morph(morph(m, w, h, 1, false), w, h, 3, true), w, h, 2, false); const { lab, list } = components(m, w, h); let all = 0; for (const c of list) all += c.area; if (all > A * 0.34) return 0;
  const e = 4, at = c => { const T = [0, 0, 0, 0]; for (let y = c.y0; y <= c.y1; y++) { for (let x = 0; x < e; x++) if (lab[y * w + x] === c.id) { T[0]++; break; } for (let x = w - e; x < w; x++) if (lab[y * w + x] === c.id) { T[1]++; break; } } for (let x = c.x0; x <= c.x1; x++) { for (let y = 0; y < e; y++) if (lab[y * w + x] === c.id) { T[2]++; break; } for (let y = h - e; y < h; y++) if (lab[y * w + x] === c.id) { T[3]++; break; } } return [T[0] / h, T[1] / h, T[2] / w, T[3] / w]; };
  let hit = list.filter(c => { if (c.area < A * 0.003 || c.area > A * 0.3) return false; const T = at(c), n = T.filter(v => v > 0.01).length; return n > 0 && n < 3 && Math.max(...T) < 0.9 && c.area > (c.x1 - c.x0 + 1) * (c.y1 - c.y0 + 1) * 0.25; }); if (!hit.length) return 0;
  let sum = 0; for (const c of hit) sum += c.area; if (sum < all * 0.5) return 0;
  { const G = glyphs(s), n = new Map(); for (const g of G) { const c = lab[(g.y | 0) * w + (g.x | 0)]; if (c) n.set(c, (n.get(c) || 0) + 1); } hit = hit.filter(c => (n.get(c.id) || 0) < Math.max(4, c.area / (G.size || 9) ** 2 * 0.06)); } if (!hit.length) return 0;
  const ids = new Set(hit.map(c => c.id)); let q = new Uint8Array(A); for (let i = 0; i < A; i++) q[i] = ids.has(lab[i]) ? 1 : 0; q = morph(fillHoles(q, w, h), w, h, Math.round(Math.max(w, h) * 0.01), true);
  for (let y = 0; y < img.h; y++) { const Y = Math.min(h - 1, y * h / img.h | 0); for (let x = 0; x < img.w; x++) if (q[Y * w + Math.min(w - 1, x * w / img.w | 0)]) { const p = (y * img.w + x) * 4 + 3; if (img.d[p] === 255) img.d[p] = 253; } } return hit.length;
}
function eraseFingers(img) {
  const s = shrink(img, 700), { w, h } = s, paper = paperColour(s); let m = skinMask(s, paper);
  m = morph(morph(m, w, h, 1, false), w, h, 3, true);
  m = morph(m, w, h, 1, false); const { lab, list } = components(m, w, h), e = 0.015 * Math.max(w, h);
  let hit = list.filter(c => c.area > w * h * 0.0012 && c.area < w * h * 0.12 && (c.x0 < e || c.y0 < e || c.x1 > w - e || c.y1 > h - e)
    && c.area > (c.x1 - c.x0 + 1) * (c.y1 - c.y0 + 1) * 0.4 && Math.min(c.x1 - c.x0, c.y1 - c.y0) > w * 0.018);
  // A finger covers print; a stained or warmly lit part of the page still shows it. Never wipe anything with characters in it.
  if (hit.length) { const G = glyphs(s), n = new Map(); for (const g of G) { const c = lab[(g.y | 0) * w + (g.x | 0)]; let near = c; for (let q = -3; q <= 3 && !near; q++) near = lab[clamp((g.y | 0) + q, 0, h - 1) * w + clamp((g.x | 0) + q, 0, w - 1)]; if (near) n.set(near, (n.get(near) || 0) + 1); } hit = hit.filter(c => (n.get(c.id) || 0) < 4 && c.y1 - c.y0 < h * 0.4 && c.x1 - c.x0 < w * 0.4); }
  let marked = 0; for (let i = 3; i < s.d.length; i += 4) if (s.d[i] === 253) marked++;
  if (!hit.length && marked < 40) return { img, n: 0 };
  const ids = new Set(hit.map(c => c.id)); let q = new Uint8Array(w * h); for (let i = 0; i < q.length; i++) q[i] = ids.has(lab[i]) ? 1 : 0;
  q = morph(fillHoles(q, w, h), w, h, Math.round(Math.max(w, h) * 0.014), true); for (let i = 0; i < q.length; i++) if (s.d[i * 4 + 3] === 253) q[i] = 1;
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
  for (let y = 0; y < o.h; y++) { const Y = Math.min(h - 1, (y * h / o.h) | 0); for (let x = 0; x < o.w; x++) { const i = Y * w + Math.min(w - 1, (x * w / o.w) | 0); if (q[i]) { const j = (y * o.w + x) * 4; for (let k = 0; k < 3; k++) o.d[j + k] = c[i * 3 + k]; if (o.d[j + 3] === 255) o.d[j + 3] = 253; } } }
  return { img: o, n: hit.length || 1 };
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

// Dark ground still showing along a side (table, cover, the depth of the fold): cut row by row, never into the print.
function rims(im, fold) {
  const s = shrink(im, 700), { w, h } = s, g = grayOf(s), k = im.w / w, a = []; for (let i = 0; i < g.length; i += 7) if (s.d[i * 4 + 3] !== 254) a.push(g[i]); a.sort((p, q) => p - q); const ref = a[a.length * 0.75 | 0] || 0; if (ref < 40) return im; const L = glyphs(s).filter(c => { let m = 0; const e = Math.max(2, (c.y1 - c.y0) * 0.6) | 0; for (const [x, y] of [[c.x0 - e, c.y0 - e], [c.x1 + e, c.y0 - e], [c.x0 - e, c.y1 + e], [c.x1 + e, c.y1 + e]]) { const X = clamp(x | 0, 0, w - 1), Y = clamp(y | 0, 0, h - 1); if (g[Y * w + X] > ref * 0.5) m++; } return m > 1; }); if (L.length < 25) return im;
  const at = (S, q) => { const v = S.sort((p, r) => p - r); return v[Math.min(v.length - 1, v.length * q | 0)]; }, X0 = at(L.map(c => c.x0), 0.004), X1 = at(L.map(c => c.x1), 0.996), Y0 = at(L.map(c => c.y0), 0.002), Y1 = at(L.map(c => c.y1), 0.998), gone = i => s.d[i * 4 + 3] === 254, B = [0, 0, 0, 0];
  const z = median(L.map(c => Math.max(c.x1 - c.x0, c.y1 - c.y0))), side = (n, len, max, px, lim) => {
    const c = new Float32Array(len); let hit = 0; max = Math.min(max, n * 0.3) | 0; if (max < 2) return 0;
    for (let j = 0; j < len; j++) { let e = 0, miss = 0; for (let i = 0; i < max && miss < 3; i++) { const p = px(i, j); if (gone(p)) continue; let t = 0, q = 0; for (let u = -2; u <= 2; u++) { const J = j + u; if (J < 0 || J >= len) continue; const z = px(i, J); if (!gone(z)) { t += g[z]; q++; } } if (t / q < ref * lim) { e = i + 1; miss = 0; } else miss++; } c[j] = e; if (e) hit++; }
    if (hit < len * 0.3) return 0; const r = 4, o = c.map((_, j) => median(Array.from(c.slice(Math.max(0, j - r), j + r + 1)))), S = Array.from(o).sort((p, q) => p - q), cut = S[len * 0.2 | 0];
    return { o, cut };
  };
  const P0 = im.print && fold === 'l' ? Math.min(X0, im.print[0] / k) : X0, P1 = im.print && fold === 'r' ? Math.max(X1, im.print[2] / k) : X1, l = side(w, h, P0 - 2 - z, (i, j) => j * w + i, 0.42), r = side(w, h, w - P1 - 3 - z, (i, j) => j * w + w - 1 - i, 0.42), t = side(h, w, Y0 - 3 - z, (i, j) => i * w + j, 0.55), b = side(h, w, h - Y1 - 4 - z, (i, j) => (h - 1 - i) * w + j, 0.55); if (!l && !r && !t && !b) return im;
  for (let y = 0; y < im.h; y++) for (let x = 0; x < im.w; x++) { const X = Math.min(w - 1, x / k | 0), Y = Math.min(h - 1, y / k | 0); if ((l && l.o[Y] && x < (l.o[Y] + 1.5) * k) || (r && r.o[Y] && im.w - x < (r.o[Y] + 1.5) * k) || (t && t.o[X] && y < (t.o[X] + 1.5) * k) || (b && b.o[X] && im.h - y < (b.o[X] + 1.5) * k)) im.d[(y * im.w + x) * 4 + 3] = 254; }
  const c = q => q ? Math.floor(q.cut * k) : 0; const O = crop(im, c(l), c(t), im.w - c(l) - c(r), im.h - c(t) - c(b)); if (im.print) O.print = im.print.map((v, i) => v - (i & 1 ? c(t) : c(l))); return O;
}
// Haze left after the first levelling: shadows of the hand, the phone and the fold. Followed from clean paper in small steps, so that pictures and tinted boxes, which begin abruptly, stay.
function clearHaze(img, d, G, w, h, bg) {
  const st = Math.max(5, Math.round(Math.max(w, h) / 110)), W = Math.ceil(w / st), H = Math.ceil(h / st), R = new Float32Array(W * H), sd = [], sk = Math.max(1, st / 9 | 0);
  for (let b = 0; b < H; b++) for (let a = 0; a < W; a++) { const v = []; for (let y = b * st; y < Math.min(h, b * st + st); y += sk) for (let x = a * st; x < Math.min(w, a * st + st); x += sk) { const i = y * w + x; if (img.d[i * 4 + 3] !== 254) v.push(G[i]); } if (v.length < 6) { R[b * W + a] = -1; continue; } const u = Uint8Array.from(v).sort(), hi = u[u.length * 0.8 | 0], lo = u[u.length * 0.3 | 0]; R[b * W + a] = hi; if (hi > 225 && hi - lo < 40) sd.push((hi - lo) / 1.36 * Math.max(30, bg.at((a + 0.5) * st, (b + 0.5) * st)) / 252); }
  // Print is no shadow: close dark islands narrower than a few characters, keep the slopes.
  const pass = f => { for (const [dx, dy] of [[1, 0], [0, 1]]) { const T = R.slice(); for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const j = y * W + x; if (T[j] < 0) continue; let v = T[j]; for (let e = -2; e <= 2; e++) { const X = x + dx * e, Y = y + dy * e; if (X < 0 || Y < 0 || X >= W || Y >= H) continue; const q = T[Y * W + X]; if (q >= 0) v = f(v, q); } R[j] = v; } } }; pass(Math.max); pass(Math.min);
  sd.sort((p, q) => p - q); const noise = sd.length > 20 ? sd[sd.length * 0.5 | 0] : 0, ok = new Uint8Array(W * H), Q = []; for (let j = 0; j < R.length; j++) if (R[j] >= 238) { ok[j] = 1; Q.push(j); }
  if (Q.length < W * H * 0.3) return { noise, st, W, H, F: null };
  while (Q.length) { const j = Q.pop(), a = j % W, b = j / W | 0; for (const [q, i] of [[a && j - 1, a], [a < W - 1 && j + 1, a < W - 1], [b && j - W, b], [b < H - 1 && j + W, b < H - 1]]) { if (!i || ok[q] || R[q] < 35) continue; const x = q % W, y = q / W | 0, rim = Math.min(x, W - 1 - x) < W * 0.12 || Math.min(y, H - 1 - y) < H * 0.05; if (R[q] > R[j] * (rim ? 0.55 : 0.9)) { ok[q] = 1; Q.push(q); } } }
  // Gone corners borrow the level next to them.
  const F = new Float32Array(W * H).fill(1); for (let j = 0; j < F.length; j++) if (ok[j] && R[j] < 251) F[j] = 251 / R[j]; for (let j = 0; j < F.length; j++) if (R[j] < 0) { const a = j % W; F[j] = Math.max(a ? F[j - 1] : 1, a < W - 1 ? F[j + 1] : 1); }
  let any = 0; for (const f of F) if (f > 1.02) any++; if (any) for (let y = 0; y < h; y++) { const fy = clamp((y + 0.5) / st - 0.5, 0, H - 1), b = fy | 0, v = fy - b, B = b + 1 < H ? W : 0; for (let x = 0; x < w; x++) { const fx = clamp((x + 0.5) / st - 0.5, 0, W - 1), a = fx | 0, u = fx - a, A = a + 1 < W ? 1 : 0, j = b * W + a, f = (F[j] * (1 - u) + F[j + A] * u) * (1 - v) + (F[j + B] * (1 - u) + F[j + B + A] * u) * v; if (f < 1.004) continue; const i = y * w + x, p = i * 4; d[p] *= f; d[p + 1] *= f; d[p + 2] *= f; G[i] = Math.min(255, G[i] * f); } }
  return { noise, st, W, H, F };
}
// Grain of a dim picture: average each spot with those neighbours that differ no more than grain does.
function calm(d, G, w, h, amp) {
  const S = G.slice(), D = d.slice(); for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) { const i = y * w + x, c = S[i], t = amp(x, y) * 2.6; if (t < 5) continue; let r = 0, g = 0, b = 0, n = 0; for (let v = -1; v <= 1; v++) for (let u = -1; u <= 1; u++) { const j = i + v * w + u, e = Math.abs(S[j] - c); if (e > t) continue; const k = (1 - e / t * 0.7) * (u || v ? 1 : 1.5); r += D[j * 4] * k; g += D[j * 4 + 1] * k; b += D[j * 4 + 2] * k; n += k; } const p = i * 4; d[p] = r / n; d[p + 1] = g / n; d[p + 2] = b / n; G[i] = lum(d, p); }
}
// After levelling, a desk in shadow shows as a grey band that breaks off sharply where the page begins. Finds that line on each side, outside the print, and cuts there.
function deskEnds(e, im, fold) {
  const T = im.print; if (!T) return null; const s = shrink(e, 700), { w, h } = s, g = grayOf(s), k = im.w / w, gone = i => im.d[(Math.min(im.h - 1, (i / w | 0) * k + k / 2 | 0) * im.w + Math.min(im.w - 1, i % w * k + k / 2 | 0)) * 4 + 3] === 254;
  const side = (n, len, max, px) => {
    max = Math.min(max, n * 0.35) | 0; if (max < 5) return null; const R = Math.round(len * 0.02), B = new Uint8Array(max * len); let P = [];
    for (let i = 0; i < max; i++) for (let j = 0; j < len; j++) { let n = 0; for (let u = -R; u <= R; u += 2) { const J = j + u; if (J >= 0 && J < len) into(n++, g[px(i, J)]); } B[i * len + j] = strip[n * 0.6 | 0]; }
    const all = Math.ceil(len / 2), C = Array.from({ length: all }, () => []);
    for (let j = 0; j < len; j += 2) { let last = 0; for (let i = 3; i < max - 2; i++) { const a = B[(i - 2) * len + j], b = B[(i + 2) * len + j]; if (b < 240 || b - a < 14) { last = 0; continue; } let m = 0, c = 0; for (let q = 2; q <= 7 && i - q >= 0; q++) { m += B[(i - q) * len + j]; c++; } if (m / c >= 243 || i < 7 || B[(i - 6) * len + j] > 243) continue; // a ruled line is thinner than that
      const L = C[j >> 1]; if (last) { if (b - a > last) { L[L.length - 1] = i; last = b - a; } } else { L.push(i); last = b - a; } } }
    // The outermost line that most of the side agrees on. Lines of print lie further in.
    let f = null, tol = 8; for (let m = 3; m < max && !f; m += 3) { let top = 0; for (let s = -0.06; s <= 0.0601; s += 0.01) { let c = 0; for (let j = 0; j < all; j++) { const y = m + s * (j * 2 - len / 2); if (C[j].some(v => Math.abs(v - y) <= 5)) c++; } if (c > top) { top = c; if (c >= all * 0.5) f = x => m + s * (x - len / 2); } } }
    if (!f) return null; P = []; C.forEach((L, j) => { for (const v of L) P.push([j * 2, v]); });
    for (let t = 0; t < 7; t++) { const Q = P.filter(p => Math.abs(p[1] - f(p[0])) <= tol); if (Q.length < all * 0.45) return null; if (t === 6) { P = Q; break; } const a = lineFit(Q), C = Q.map(p => [p[0], p[1] - a.y - a.s * (p[0] - a.x)]), c = Q.reduce((u, p) => u + (p[0] - a.x) ** 2, 0) / Q.length; let up = 0, dn = 0; for (const [x, r] of C) { const q = (x - a.x) ** 2 - c; up += q * r; dn += q * q; } const bow = dn ? up / dn : 0; f = x => a.y + a.s * (x - a.x) + bow * ((x - a.x) ** 2 - c); tol = Math.max(3, tol * 0.8); }
    // Follow the line itself where it was seen, the smooth curve elsewhere.
    const o = new Float32Array(len); for (let j = 0; j < len; j++) o[j] = f(j); const near = new Map(P.map(p => [p[0] >> 1, p[1]])); for (let j = 0; j < len; j++) { const v = []; for (let u = -4; u <= 4; u++) { const q = near.get((j >> 1) + u); if (q !== undefined) v.push(q); } if (v.length > 3) o[j] = Math.max(o[j], median(v)); }
    // Something printed out there after all: hands off.
    let ink = 0; for (let j = 0; j < len; j++) for (let i = 0; i < Math.min(max, o[j]) - 5; i++) if (g[px(i, j)] < B[i * len + j] - 55) ink++; if (ink > (median(Array.from(o)) < n * 0.035 ? 60 : 12)) return null; // nothing is printed right at the rim
    const S = Array.from(o).sort((a, b) => a - b); return { o, cut: Math.max(0, S[len * 0.15 | 0]) };
  };
  // On a side known to reach the end of the sheet only a sliver of desk can be left; anything broader is a tint.
  const N = im.tint || {}, some = (e, n, q) => q && N[e] && median(Array.from(q.o)) > n * 0.025 ? null : q, t = some('t', h, side(h, w, h, (i, j) => i * w + j)), b = some('b', h, side(h, w, h, (i, j) => (h - 1 - i) * w + j)), l = fold === 'l' ? null : some('l', w, side(w, h, w, (i, j) => j * w + i)), r = fold === 'r' ? null : some('r', w, side(w, h, w, (i, j) => j * w + w - 1 - i)); if (!t && !b && !l && !r) return null;
  for (let y = 0; y < im.h; y++) for (let x = 0; x < im.w; x++) { const X = Math.min(w - 1, x / k | 0), Y = Math.min(h - 1, y / k | 0); if ((t && y < (t.o[X] + 1.5) * k) || (b && im.h - y < (b.o[X] + 1.5) * k) || (l && x < (l.o[Y] + 1.5) * k) || (r && im.w - x < (r.o[Y] + 1.5) * k)) im.d[(y * im.w + x) * 4 + 3] = 254; }
  const c = q => q ? Math.floor(q.cut * k) : 0, O = crop(im, c(l), c(t), im.w - c(l) - c(r), im.h - c(t) - c(b)); O.print = T.map((v, i) => v - (i & 1 ? c(t) : c(l))); return O;
}
// The shade of the fold along a side: levelled column by column, so that letters standing in it stay while the shade goes.
function fade(img, d, w, h) {
  const m = Math.round(w * 0.09), R = Math.max(6, Math.round(h * 0.022)), st = 4, H = Math.ceil(h / st), gone = i => img.d[i * 4 + 3] === 254;
  for (const right of [false, true]) {
    const at = (x, y) => y * w + (right ? w - 1 - x : x), B = new Float32Array(m * H).fill(255), E = new Int32Array(H);
    for (let q = 0; q < H; q++) { let clean = 0, seen = false, end = 0; for (let x = 0; x < m; x++) { const v = []; for (let u = -R; u <= R; u += 3) { const y = q * st + u; if (y < 0 || y >= h) continue; const i = at(x, y); if (!gone(i)) v.push(lum(d, i * 4)); } if (v.length < R * 0.5) continue; v.sort((a, b) => a - b); const b = v[v.length * 0.72 | 0]; B[q * m + x] = b; if (b < 250) { clean = 0; seen = true; } else if (++clean > (seen ? 4 : 8)) { end = seen ? x - 4 : 0; break; } } E[q] = end; }
    // Only a band that runs on for a while; a picture reaching the rim never comes clean and is left alone.
    for (let q = 0; q < H; q++) { let c = 0, n = 0; for (let u = -12; u <= 12; u++) if (q + u >= 0 && q + u < H) { n++; if (E[q + u]) c++; } if (!E[q] || c < n * 0.6) continue; for (let y = q * st; y < Math.min(h, q * st + st); y++) for (let x = 0; x < E[q]; x++) { const b = B[q * m + x]; if (b >= 252) continue; const i = at(x, y), j = i * 4; if (b < 95) { d[j] = d[j + 1] = d[j + 2] = 255; continue; } const L = lum(d, j), f = 255 / b, v = Math.min(255, L * f); if (v > 200) { d[j] = d[j + 1] = d[j + 2] = 255; } else { const s = Math.max(0, (v - (255 - (255 - v) * 1.15)) / 1); for (let p = 0; p < 3; p++) d[j + p] = Math.max(0, d[j + p] * f - s); } } }
  }
}
// Whatever hangs on the rim of the page and stays there (shadow of the fold, corner of the desk) is no part of the print. Letters standing in the shadow stay, as do letters cut by the rim.
function cleanRim(img, d, w, h) {
  const T = img.print; if (!T) return; const text = (x, y) => x > T[0] && x < T[2] && y > T[1] && y < T[3];
  const n = w * h, seen = new Uint8Array(n), st = new Int32Array(n), dk = new Int32Array(n), mark = new Uint8Array(n), bx = Math.round(w * 0.05), by = Math.round(h * 0.035), z = Math.max(w, h) * 0.026, DARK = 165, L = i => 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2], gone = i => img.d[i * 4 + 3] === 254, near = (x, y) => x < 3 || y < 3 || x > w - 4 || y > h - 4;
  const flood = (s, S, lim, tag) => { let q = 0, k = 0, far = 0, edge = 0, x0 = w, x1 = 0, y0 = h, y1 = 0; S[q++] = s; tag(s); while (k < q) { const p = S[k++], x = p % w, y = p / w | 0; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; if (x > bx && x < w - bx && y > by && y < h - by) far++; if (near(x, y)) edge++; for (let e = 0; e < 4; e++) { const r = e === 0 ? (x > 0 ? p - 1 : -1) : e === 1 ? (x < w - 1 ? p + 1 : -1) : e === 2 ? (y > 0 ? p - w : -1) : y < h - 1 ? p + w : -1; if (r < 0) continue; if (gone(r)) { edge++; continue; } if (!tag(r, true) && L(r) <= lim) { tag(r); S[q++] = r; } } } return { q, far, edge, a: x1 - x0 + 1, b: y1 - y0 + 1 }; };
  const tagA = (r, ask) => ask ? seen[r] : (seen[r] = 1), tagB = (r, ask) => ask ? mark[r] : (mark[r] = 1);
  const go = s => { if (seen[s] || gone(s) || L(s) > 226) return; const c = flood(s, st, 226, tagA); if (c.far > c.q * 0.6 || (c.a < z && c.b < z && (c.q > z || (!c.edge && c.q > z * 0.3)))) return;
    // Dark parts first: which are letters?
    for (let i = 0; i < c.q; i++) { const p = st[i]; if (mark[p] || L(p) > DARK) continue; const e = flood(p, dk, DARK, tagB), letter = (e.a < z && e.b < z && !(e.edge && Math.min(e.a, e.b) < z * 0.35)) || e.far > e.q * 0.02, v = letter ? 2 : 3; for (let k = 0; k < e.q; k++) mark[dk[k]] = v; }
    for (let i = 0; i < c.q; i++) { const p = st[i], x = p % w, y = p / w | 0; if (mark[p] === 2 || text(x, y) || (x > bx && x < w - bx && y > by && y < h - by)) continue; let by2 = false; if (mark[p] !== 3) for (let v = -2; v <= 2 && !by2; v++) for (let u = -2; u <= 2; u++) { const X = x + u, Y = y + v; if (X >= 0 && Y >= 0 && X < w && Y < h && mark[Y * w + X] === 2) { by2 = true; break; } } if (!by2) { const j = p * 4; d[j] = d[j + 1] = d[j + 2] = 255; } } };
  // Pale haze in the margins, away from anything printed.
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { if (text(x, y) || (x > bx && x < w - bx && y > by * 2 && y < h - by * 2)) continue; const p = y * w + x, l = L(p); if (l > 251 || l < 190) continue; let ink = false; for (let v = -3; v <= 3 && !ink; v++) for (let u = -3; u <= 3; u++) { const X = x + u, Y = y + v; if (X >= 0 && Y >= 0 && X < w && Y < h && L(Y * w + X) < 208) { ink = true; break; } } if (!ink) { const j = p * 4; d[j] = d[j + 1] = d[j + 2] = 255; } }
  for (let x = 0; x < w; x++) { go(x); go(n - w + x); } for (let y = 0; y < h; y++) { go(y * w); go(y * w + w - 1); }
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) { const i = y * w + x; if (gone(i) && (x < bx * 2 || x > w - bx * 2 || y < by * 2 || y > h - by * 2)) { go(i - 1); go(i + 1); go(i - w); go(i + w); } }
}
/* ---------- following the print character by character ---------- */
// Characters joined to their neighbour along the line, also where the line dips into the fold.
function chains(L, turn) {
  const z = L.size, P = L.map(c => turn ? { x: (c.y0 + c.y1) / 2, y: (c.x0 + c.x1) / 2, a: c.y0, b: c.y1, t: c.x0, u: c.x1 } : { x: (c.x0 + c.x1) / 2, y: (c.y0 + c.y1) / 2, a: c.x0, b: c.x1, t: c.y0, u: c.y1 }).filter(p => p.u - p.t > z * 0.45 || p.b - p.a > z * 0.45).sort((p, q) => p.x - q.x), n = P.length, next = new Int32Array(n).fill(-1), prev = new Int32Array(n).fill(-1), D = [];
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n && P[j].x - P[i].x < z * 2.3; j++) { const dx = P[j].x - P[i].x, dy = P[j].y - P[i].y; if (dx < z * 0.35 || Math.abs(dy) > z * 0.3 + dx * 0.6) continue; if (Math.min(P[i].u, P[j].u) < Math.max(P[i].t, P[j].t)) continue; D.push([dx + Math.abs(dy) * 2.2, i, j]); }
  D.sort((a, b) => a[0] - b[0]); for (const [, i, j] of D) if (next[i] < 0 && prev[j] < 0) { next[i] = j; prev[j] = i; }
  const C = []; for (let i = 0; i < n; i++) if (prev[i] < 0) { const c = []; for (let k = i; k >= 0; k = next[k]) c.push(P[k]); if (c.length > 4 && c[c.length - 1].x - c[0].x > z * 5) C.push(c); } return C;
}
const lineFit = P => { const n = P.length, mx = P.reduce((t, p) => t + p[0], 0) / n, my = P.reduce((t, p) => t + p[1], 0) / n; let a = 0, b = 0; for (const p of P) { a += (p[0] - mx) * (p[1] - my); b += (p[0] - mx) ** 2; } const s = b ? a / b : 0; return { x: mx, y: my, s, e: Math.sqrt(P.reduce((t, p) => t + (p[1] - my - s * (p[0] - mx)) ** 2, 0) / n) }; };
// Slopes along each line in short stretches.
function traced(C, z, w, h) {
  const out = []; for (const c of C) for (let i = 0; i + 5 <= c.length; i += 2) { const j = Math.min(i, c.length - 5), P = c.slice(j, j + 5), f = lineFit(P.map(p => [p.x, (p.y + p.u) / 2])); if (f.e < z * 0.2 && P[4].x - P[0].x > z * 2.5) out.push({ x: f.x / w * 2 - 1, y: f.y / h * 2 - 1, a: f.s, c: 0.9, t: true }); } return out;
}
// Columns of Japanese begin level with each other, or one character lower at a new paragraph, and full ones end level too. C: the columns, as chains along y.
function heads(C, z, w, h) {
  // Pieces of one column, parted by a comma or a gap, belong together.
  C = C.map(c => c.slice()).sort((a, b) => a[0].x - b[0].x); const tail = c => lineFit(c.slice(-7).map(p => [p.x, p.y])), head = c => lineFit(c.slice(0, 7).map(p => [p.x, p.y])); for (let again = true; again;) { again = false; let best = null; for (let i = 0; i < C.length; i++) for (let j = 0; j < C.length; j++) { if (i === j) continue; const A = C[i], B = C[j], e = A[A.length - 1], b = B[0], gap = b.x - e.x; if (gap < -z * 1.3 || gap > z * 6 || B[B.length - 1].x < e.x + z) continue; const f = tail(A), g = head(B), m = (e.x + b.x) / 2, d = Math.abs(f.y + clamp(f.s, -0.3, 0.3) * (m - f.x) - g.y - clamp(g.s, -0.3, 0.3) * (m - g.x)); if (d < z * 0.6 && (!best || d * 2 + Math.abs(gap) < best.v)) best = { v: d * 2 + Math.abs(gap), i, j }; } if (best) { C[best.i] = C[best.i].concat(C[best.j]); C.splice(best.j, 1); again = true; } }
  const W = 12, out = [], em = z * 1.12; for (const foot of [false, true]) {
    const P = C.map(c => { const e = foot ? c[c.length - 1] : c[0]; return [e.y, foot ? e.b : e.a]; }).sort((a, b) => a[0] - b[0]), n = P.length, S = []; if (n < 6) continue; const step = median(P.slice(1).map((p, i) => p[0] - P[i][0]).filter(v => v > z * 0.8)) || z * 1.7;
    // The smoothest path through the ends, allowing an indent and leaving out columns that stop short.
    const lv = foot ? [0, 1] : [0, 1], pay = [0, 0.35]; let best = null;
    for (let i = 0; i < n; i++) for (const s of lv) { const y = P[i][1] - s * em * (foot ? -1 : 1), me = { i, s, y, T: [] }; for (const q of S) { const gap = P[i][0] - P[q.i][0]; if (gap < z * 0.7 || i - q.i > 5) continue; const k = (y - q.y) / gap; if (Math.abs(k) > 0.75) continue; for (const r of q.T.length ? q.T : [{ c: 0, k: null, from: null, n: 1 }]) { const bend = r.k === null ? Math.abs(k) * 0.5 : Math.abs(k - r.k) * step / em, c = r.c + (bend / 0.45) ** 2 / (1 + (bend / 1.4) ** 2) + pay[s] + (i - q.i - 1) * 1.1; me.T.push({ c, k: r.k === null ? k : k * 0.6 + r.k * 0.4, from: [q, r], n: r.n + 1 }); } } me.T.sort((a, b) => a.c - b.c); me.T = me.T.slice(0, 4); S.push(me); for (const t of me.T) { const v = t.n * 1.3 - t.c; if (!best || v > best.v) best = { v, me, t }; } }
    if (!best || best.t.n < 6) continue; const Q = []; for (let m = best.me, t = best.t; m; ) { Q.push([P[m.i][0], m.y]); if (!t?.from) break; [m, t] = t.from; } Q.reverse(); if (Q.length < n * 0.45 && Q.length < 9) continue;
    for (let i = 0; i + 4 <= Q.length; i++) { const f = lineFit(Q.slice(i, i + 5)); if (f.e < em * 0.4) out.push({ x: f.x / w * 2 - 1, y: f.y / h * 2 - 1, a: f.s, c: W * Math.min(1, 0.1 * em / (f.e + 0.03 * em) + 0.35), t: true }); }
  } return out;
}
// A page set in tiers: the columns of every tier begin on one line and end on one line. Pieces of columns break off at commas as well, but those breaks lie anywhere; only the tiers make long smooth lines.
function tiers(C, z, w, h) {
  const out = [], em = z * 1.12; let J = C.map(c => c.slice()).sort((a, b) => a[0].x - b[0].x);
  for (let i = 0; i < J.length; i++) for (let k = 0; k < J.length; k++) { if (i === k || !J[i] || !J[k]) continue; const e = J[i][J[i].length - 1], b = J[k][0], g = b.a - e.b; if (g > -z * 0.5 && g < z * 0.75 && Math.abs(e.y - b.y) < z * 0.5) { J[i] = J[i].concat(J[k]); J[k] = null; k = -1; } } J = J.filter(Boolean);
  const X = J.map(c => median(c.map(p => p.y))).sort((a, b) => a - b), step = median(X.slice(1).map((x, i) => x - X[i]).filter(v => v > z * 0.8)) || z * 1.7; if (J.length < 16) return out;
  for (const foot of [false, true]) {
    let P = J.map(c => { const e = foot ? c[c.length - 1] : c[0]; return [e.y, foot ? e.b : e.a]; }).sort((a, b) => a[0] - b[0]);
    for (let round = 0; round < 5 && P.length > 7; round++) {
      const n = P.length, S = []; let best = null;
      for (let i = 0; i < n; i++) { const me = { i, v: 1, k: null, from: null, n: 1 }; for (let j = i - 1; j >= 0; j--) { const gap = P[i][0] - P[j][0]; if (gap < z * 0.7) continue; if (gap > step * 5.5) break; const q = S[j], k = (P[i][1] - P[j][1]) / gap; if (Math.abs(k) > 0.8) continue; const bend = q.k === null ? Math.abs(k) * 0.5 : Math.abs(k - q.k) * step / em, v = q.v + 1.3 - (bend / 0.3) ** 2 / (1 + (bend / 1.2) ** 2) - (gap / step - 1) * 0.45; if (v > me.v) Object.assign(me, { v, k: q.k === null ? k : k * 0.5 + q.k * 0.5, from: q, n: q.n + 1 }); } S.push(me); if (!best || me.v > best.v) best = me; }
      const Q = [], used = new Set(); for (let m = best; m; m = m.from) { Q.push(P[m.i]); used.add(P[m.i]); } Q.reverse(); if (Q.length < 8 || best.v < 5 || Q[Q.length - 1][0] - Q[0][0] < w * 0.24) break;
      for (let i = 0; i + 4 <= Q.length; i++) { const f = lineFit(Q.slice(i, i + 5)); if (f.e < em * 0.3) out.push({ x: f.x / w * 2 - 1, y: f.y / h * 2 - 1, a: f.s, c: 9 * Math.min(1, 0.1 * em / (f.e + 0.03 * em) + 0.3), t: true }); }
      const near = new Set(P.filter(p => used.has(p) || Q.some(q => Math.abs(q[0] - p[0]) < z * 0.6 && Math.abs(q[1] - p[1]) < em * 1.4))); P = P.filter(p => !near.has(p));
    }
  } return out;
}
// Even lighting, drop show-through, darken text. Also reports how much real ink the page holds.
// Fine open marks, such as the full stop and the ring of ぱ, never get as dark as a stroke once a phone has blurred them.
// Small pale marks beside real print are kept, unless the page shows whole pale characters: then it is the back shining through.
function rescue(G, m, w, h, strong, grain) {
  const n = w * h, st = new Int32Array(n), size = [], small = [], seen = new Uint8Array(n), pale = Math.min(222, Math.max(strong + 8, 214)); let faint = 0;
  { const v = new Uint8Array(n); for (let s = 0; s < n; s++) { if (v[s] || G[s] >= strong) continue; let q = 0, a = 0, x0 = w, x1 = 0, y0 = h, y1 = 0; st[q++] = s; v[s] = 1; while (a < q) { const p = st[a++], x = p % w, y = p / w | 0; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; if (x && !v[p - 1] && G[p - 1] < strong) { v[p - 1] = 1; st[q++] = p - 1; } if (x < w - 1 && !v[p + 1] && G[p + 1] < strong) { v[p + 1] = 1; st[q++] = p + 1; } if (y && !v[p - w] && G[p - w] < strong) { v[p - w] = 1; st[q++] = p - w; } if (y < h - 1 && !v[p + w] && G[p + w] < strong) { v[p + w] = 1; st[q++] = p + w; } } const z = Math.max(x1 - x0, y1 - y0) + 1; if (z > h * 0.004 && z < h * 0.05) size.push(z); } }
  if (size.length < 40) return; size.sort((a, b) => a - b); const z = size[size.length * 0.75 | 0], full = size.filter(v => v > z * 0.6).length;
  for (let s = 0; s < n; s++) {
    if (seen[s] || m[s] || G[s] >= pale) continue; let q = 0, a = 0, x0 = w, x1 = 0, y0 = h, y1 = 0, lo = 255, core = 0, joined = false; st[q++] = s; seen[s] = 1;
    while (a < q) { const p = st[a++], x = p % w, y = p / w | 0; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; lo = Math.min(lo, G[p]); if (G[p] < pale - 8) core++; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const X = x + dx, Y = y + dy; if (X < 0 || Y < 0 || X >= w || Y >= h) continue; const j = Y * w + X; if (m[j]) joined = true; else if (!seen[j] && G[j] < pale) { seen[j] = 1; st[q++] = j; } } }
    const W = x1 - x0 + 1, H = y1 - y0 + 1, L = Math.max(W, H); if (L > z * 0.6) { faint++; continue; } if (joined || L < z * 0.14 || Math.min(W, H) < z * 0.08 || q < Math.max(6, z * z * 0.018) || core < q * 0.3) continue;
    if (grain && lo > 246 - 7 * grain((x0 + x1) >> 1, (y0 + y1) >> 1)) continue; small.push({ x0, x1, y0, y1, P: st.slice(0, q) });
  }
  if (faint > full * 0.12) return;
  for (const c of small) { // print on at least one side, no further than the next character
    const r = Math.round(z * 0.75); let near = 0; for (let y = Math.max(0, c.y0 - r); y <= Math.min(h - 1, c.y1 + r) && near < z; y++) for (let x = Math.max(0, c.x0 - r); x <= Math.min(w - 1, c.x1 + r); x++) if (G[y * w + x] < strong) near++;
    if (near < z) continue; for (const p of c.P) { m[p] = 1; const x = p % w; if (x) m[p - 1] = 1; if (x < w - 1) m[p + 1] = 1; if (p >= w) m[p - w] = 1; if (p < n - w) m[p + w] = 1; }
  }
}
// Between the print and the ends of the sheet nothing but the page number and notes stand. Scraps that hang on the very rim there, and shade along the fold, are swept off.
function bare(img, d, w, h, fold) {
  const [X0, Y0, X1, Y1] = img.print, z = Math.max(w, h), rim = Math.max(3, z * 0.012), m = new Uint8Array(w * h); for (let i = 0; i < m.length; i++) m[i] = d[i * 4] + d[i * 4 + 1] + d[i * 4 + 2] < 735 ? 1 : 0;
  const L = fold === 'l' ? Math.max(0, X0) * 0.55 : 0, R = fold === 'r' ? w - Math.max(0, w - X1) * 0.55 : w, { lab, list } = components(m, w, h), gone = new Uint8Array(list.length + 1);
  if (fold) {
    // Specks of the crease on the very rim; and the corners beside the fold, where the page dips and the desk peeps in. A few small marks standing free there are a page number and stay.
    const from = x => fold === 'l' ? x : w - 1 - x, near = c => Math.min(from(c.x0), from(c.x1)), far = c => Math.max(from(c.x0), from(c.x1)); for (const c of list) if (far(c) < rim) gone[c.id] = 1;
    for (const top of [true, false]) { const C = list.filter(c => far(c) < w * 0.13 && ((top ? c.y1 < Y0 : c.y0 > Y1) || (near(c) < rim && (top ? c.y0 < Y0 : c.y1 > Y1)) || (far(c) < w * 0.07 && (top ? c.y1 < Y0 + z * 0.03 : c.y0 > Y1 - z * 0.05) && near(c) < rim * 2))), big = c => Math.max(c.x1 - c.x0, c.y1 - c.y0) > z * 0.022; if (C.length && (C.length > 10 || C.some(c => big(c) || (near(c) < rim && c.area > 12)))) for (const c of C) gone[c.id] = 1; }
  }
  for (const c of list) { if (c.x1 > X0 && c.x0 < X1 && c.y1 > Y0 && c.y0 < Y1) continue; const thin = Math.min(c.x1 - c.x0, c.y1 - c.y0) + 1; if (c.x1 < L || c.x0 > R || ((c.x0 < rim * 0.4 || c.y0 < rim * 0.4 || c.x1 > w - 1 - rim * 0.4 || c.y1 > h - 1 - rim * 0.4) && thin < z * 0.04) || c.x1 < rim || c.y1 < rim || c.x0 > w - rim || c.y0 > h - rim) gone[c.id] = 1; }
  for (let i = 0; i < m.length; i++) if (lab[i] && gone[lab[i]]) d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = 255;
}
// A lamp mirrored in the paper washes the print out. Its darkness then falls off step by step from where it is plain, unlike show-through, which begins where nothing is printed. Followed from tile to tile, and brought back to strength.
function deepen(img, d, G, w, h) {
  const st = Math.max(12, Math.round(Math.max(w, h) / 48)), W = Math.ceil(w / st), H = Math.ceil(h / st), D = new Float32Array(W * H).fill(-1);
  for (let b = 0; b < H; b++) for (let a = 0; a < W; a++) { const P = new Uint16Array(256); let n = 0, wh = 0, sat = 0, sn = 0; const y1 = Math.min(h, b * st + st), x1 = Math.min(w, a * st + st); for (let y = b * st; y < y1; y++) for (let x = a * st; x < x1; x++) { const i = y * w + x; if (img.d[i * 4 + 3] === 254) continue; const v = G[i]; P[v]++; n++; if (v > 238) wh++; if (v < 215) { const j = i * 4; sat += Math.max(d[j], d[j + 1], d[j + 2]) - Math.min(d[j], d[j + 1], d[j + 2]); sn++; } } if (n < st * st * 0.4) continue; if (wh < n * 0.45) { D[b * W + a] = -2; continue; } let k = 0, t = 0; while (t < 255 && k + P[t] < n * 0.03) k += P[t++]; if (t < 232) D[b * W + a] = sn > 20 && sat / sn > 60 ? -2 : t; }
  const S = Array.from(D).filter(v => v >= 0 && v < 180).sort((a, b) => a - b); if (S.length < 12) return; const ref = S[S.length >> 1], V = new Float32Array(W * H).fill(-1), gap = new Uint8Array(W * H), Q = [];
  for (let j = 0; j < D.length; j++) if (D[j] >= 0 && D[j] <= ref + 22) { V[j] = D[j]; Q.push(j); }
  for (let q = 0; q < Q.length; q++) { const j = Q[q], a = j % W, b = j / W | 0; for (let v = -1; v <= 1; v++) for (let u = -1; u <= 1; u++) { const A = a + u, B = b + v; if (A < 0 || B < 0 || A >= W || B >= H) continue; const i = B * W + A; if (V[i] >= 0 || D[i] === -2) continue; if (D[i] < 0) { if (gap[j] < 2) { V[i] = V[j]; gap[i] = gap[j] + 1; Q.push(i); } } else if (D[i] - V[j] < 42) { V[i] = D[i]; Q.push(i); } } }
  const F = new Float32Array(W * H).fill(1); let any = 0; for (let b = 0; b < H; b++) for (let a = 0; a < W; a++) { const j = b * W + a; if (V[j] < 0) continue; const L = []; for (let v = -1; v <= 1; v++) for (let u = -1; u <= 1; u++) { const A = a + u, B = b + v; if (A >= 0 && B >= 0 && A < W && B < H && V[B * W + A] >= 0 && D[B * W + A] >= 0) L.push(V[B * W + A]); } if (!L.length) continue; const m = median(L); if (m > ref + 30) { F[j] = Math.min(4, (225 - ref) / Math.max(20, 255 - m)); any++; } } if (any < 2) return;
  for (let y = 0; y < h; y++) { const fy = clamp((y + 0.5) / st - 0.5, 0, H - 1), b = fy | 0, v = fy - b, B = b + 1 < H ? W : 0; for (let x = 0; x < w; x++) { const fx = clamp((x + 0.5) / st - 0.5, 0, W - 1), a = fx | 0, u = fx - a, A = a + 1 < W ? 1 : 0, j = b * W + a, f = (F[j] * (1 - u) + F[j + A] * u) * (1 - v) + (F[j + B] * (1 - u) + F[j + B + A] * u) * v; if (f < 1.02) continue; const i = y * w + x, p = i * 4; for (let k = 0; k < 3; k++) d[p + k] = 252 - (252 - d[p + k]) * f; G[i] = lum(d, p); } }
}
function enhance(img, o) {
  const { w, h } = img, bg = localPaper(img, 26), n = w * h, out = { w, h, d: new Uint8ClampedArray(n * 4) }, G = new Uint8Array(n), c = [0, 0, 0], d = out.d;
  for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) {
    if (!(x & 3)) bg.rgb(x, y, c); const j = i * 4;
    d[j] = img.d[j] * 252 / Math.max(30, c[0]); d[j + 1] = img.d[j + 1] * 252 / Math.max(30, c[1]); d[j + 2] = img.d[j + 2] * 252 / Math.max(30, c[2]); d[j + 3] = 255; G[i] = lum(d, j);
  }
  for (let i = 0; i < n; i++) if (img.d[i * 4 + 3] === 254) { d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = 255; G[i] = 255; }
  const rimmed = o.crop; let grain = null; if (o.color !== 'raw') { const Z = clearHaze(img, d, G, w, h, bg); if (Z.noise > 0.8) { const V = new Float32Array(Z.W * Z.H); for (let j = 0; j < V.length; j++) V[j] = Z.noise * 252 / Math.max(30, bg.at((j % Z.W + 0.5) * Z.st, ((j / Z.W | 0) + 0.5) * Z.st)) * (Z.F ? Z.F[j] : 1); grain = (x, y) => V[(y / Z.st | 0) * Z.W + (x / Z.st | 0)]; calm(d, G, w, h, grain); } deepen(img, d, G, w, h); }
  const hist = new Array(256).fill(0); let nk = 0; for (let i = 0; i < n; i++) if (G[i] < 225) { hist[G[i]]++; nk++; }
  let acc = 0, dark = 0; for (; dark < 225 && acc < nk * 0.06; dark++) acc += hist[dark]; if (nk < n * 0.00003) dark = 60;
  const b = o.bleed / 100, weak = 238, strong = Math.min(dark + (255 - dark) * (0.72 - 0.3 * b), 200);
  // Pale marks survive only where they join a dark stroke: show-through never does.
  const m = new Uint8Array(n), st = new Int32Array(n), mx = w * 0.035, my = h * 0.03, minA = Math.max(5, n / 250000); let ink = 0; const specks = [];
  for (let s = 0; s < n; s++) {
    if (m[s] || G[s] >= strong) continue; let q = 0, a = 0, inside = 0; st[q++] = s; m[s] = 1;
    let all = 0; while (all < q) { const p = st[all++], x = p % w, y = (p / w) | 0; if (G[p] < strong) { a++; if (x > mx && y > my && x < w - mx && y < h - my) inside++; } const lim = Math.min(weak, G[p] + 95);
      if (x && !m[p - 1] && G[p - 1] < lim) { m[p - 1] = 1; st[q++] = p - 1; } if (x < w - 1 && !m[p + 1] && G[p + 1] < lim) { m[p + 1] = 1; st[q++] = p + 1; }
      if (y && !m[p - w] && G[p - w] < lim) { m[p - w] = 1; st[q++] = p - w; } if (y < h - 1 && !m[p + w] && G[p + w] < lim) { m[p + w] = 1; st[q++] = p + w; } }
    if (a >= minA) ink += inside; else if (grain) for (let k = 0; k < all; k++) specks.push(st[k]);
  }
  if (o.color !== 'raw' && !o.norescue) rescue(G, m, w, h, strong, grain);
  for (const p of specks) m[p] = 0; out.ink = ink / n * 100; if (o.soft) out.soft = G.slice();
  if (o.color === 'raw') { for (let j = 0; j < img.d.length; j += 4) if (img.d[j + 3] === 254) img.d[j] = img.d[j + 1] = img.d[j + 2] = img.d[j + 3] = 255; }
  if (o.color === 'raw') return { w, h, d: img.d, soft: out.soft, ink: out.ink };
  const near = b > 0 ? morph(m, w, h, 1, true) : null, k = o.crisp / 100, lo = Math.min(dark, 170) * (0.35 + 0.5 * k), hi = 250 - 22 * k, lut = new Float32Array(256);
  for (let i = 0; i < 256; i++) { const t = clamp((i - lo) / (hi - lo), 0, 1); lut[i] = 255 * t ** (1 + 0.5 * k); }
  const cut = o.color === 'mono' ? Math.max(110, (dark + 250) / 2) : 0;
  for (let i = 0; i < n; i++) {
    const j = i * 4; let L = G[i]; const sat = Math.max(d[j], d[j + 1], d[j + 2]) - Math.min(d[j], d[j + 1], d[j + 2]);
    if (near && !near[i] && (L > 255 - 110 * b || L > strong || (grain && L > 246 - 4.5 * grain(i % w, i / w | 0)) || (rimmed && L > 150 && Math.min(i % w, w - 1 - i % w) < w * 0.03)) && sat < 26 + 50 * b + (grain ? 5 * grain(i % w, i / w | 0) : 0)) { d[j] = d[j + 1] = d[j + 2] = 255; continue; }
    if (k > 0) { const x = i % w; if (x && x < w - 1 && i > w && i < n - w) L = clamp(L + k * 0.9 * (L - (G[i - 1] + G[i + 1] + G[i - w] + G[i + w]) / 4), 0, 255); }
    if (o.color === 'mono') { d[j] = d[j + 1] = d[j + 2] = L < cut ? 0 : 255; continue; }
    const v = lut[L | 0]; if (o.color === 'gray') { d[j] = d[j + 1] = d[j + 2] = v; continue; }
    const r = G[i] > 4 ? v / G[i] : 0; if (v > 252) { const e = sat > 30 ? 0 : 1; if (e) { d[j] = d[j + 1] = d[j + 2] = 255; continue; } }
    for (let q = 0; q < 3; q++) d[j + q] = v + (d[j + q] - G[i]) * (0.4 + 0.6 * Math.min(1.2, r + 0.3));
  }
  if (rimmed && o.color !== 'raw') { if (img.print) fade(img, d, w, h); cleanRim(img, d, w, h); if (img.print) bare(img, d, w, h, o.side); }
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

/* ---------- the camera's tilt ---------- */
// Directions of the strokes themselves: characters are built of upright and level strokes, so each patch of print shows both directions of the page.
function strokes(img, L, k, part) {
  const { w, h } = img, g0 = grayOf(img), g = new Float32Array(w * h), z = L.size * k * 1.4, gw = Math.ceil(w / z) + 1, gh = Math.ceil(h / z) + 1, on = new Uint8Array(gw * gh);
  for (let y = 1; y < h - 1; y++) for (let x = 1, i = y * w + 1; x < w - 1; x++, i++) g[i] = (g0[i] * 4 + (g0[i - 1] + g0[i + 1] + g0[i - w] + g0[i + w]) * 2 + g0[i - w - 1] + g0[i - w + 1] + g0[i + w - 1] + g0[i + w + 1]) / 16;
  for (const c of L) { const a = c.x * k / z | 0, b = c.y * k / z | 0; for (let j = Math.max(0, b - 1); j <= Math.min(gh - 1, b + 1); j++) for (let i = Math.max(0, a - 1); i <= Math.min(gw - 1, a + 1); i++) on[j * gw + i] = 1; }
  // Dim or soft pictures have pale strokes: measure every stroke against the strongest ones around it.
  const zz = Math.max(16, Math.round(Math.max(w, h) / 14)), zw = Math.ceil(w / zz), zh = Math.ceil(h / zz), top = new Float32Array(zw * zh), pick = []; { const bag = Array.from({ length: zw * zh }, () => []); for (let y = 3; y < h - 3; y += 2) for (let x = 3 + (y & 2) / 2; x < w - 3; x += 2) if (on[(y / z | 0) * gw + (x / z | 0)]) { const i = y * w + x; if (img.d[i * 4 + 3] !== 254) bag[(y / zz | 0) * zw + (x / zz | 0)].push(Math.max(Math.abs(g[i + 1] - g[i - 1]), Math.abs(g[i + w] - g[i - w])) * 16); } bag.forEach((v, j) => { if (v.length > 60) { v = Float64Array.from(v).sort(); pick.push(top[j] = v[v.length * 0.93 | 0]); } }); } const usual = median(pick) || 1100, plain = L.length < 150, gain = Array.from(top, v => plain ? 1 : clamp(1100 / Math.max(v, usual * 0.35), 0.6, 9));
  const few = plain ? 1 : clamp(L.size * k / 17, 0.35, 1);
  const NX = part ? part.nx : w > h ? 12 : 9, NY = part ? part.ny : w > h ? 9 : 12, B = 141, R = 0.7, HV = Array.from({ length: NX * NY * 2 }, () => new Float32Array(B)), C = Array.from({ length: NX * NY * 2 }, () => [0, 0, 0]);
  for (let y = 3; y < h - 3; y++) for (let x = 3; x < w - 3; x++) {
    if (!on[(y / z | 0) * gw + (x / z | 0)]) { x += 2; continue; } const i = y * w + x; if (img.d[i * 4 + 3] === 254 || img.d[(i + 2) * 4 + 3] === 254 || img.d[(i - 2) * 4 + 3] === 254 || img.d[(i - w * 2) * 4 + 3] === 254 || img.d[(i + w * 2) * 4 + 3] === 254) continue; const u = (g[i + 1] - g[i - 1]) * 10 + (g[i - w + 1] - g[i - w - 1] + g[i + w + 1] - g[i + w - 1]) * 3, v = (g[i + w] - g[i - w]) * 10 + (g[i + w - 1] - g[i - w - 1] + g[i + w + 1] - g[i - w + 1]) * 3, a = Math.abs(u), b = Math.abs(v), n = Math.max(a, b) * gain[(y / zz | 0) * zw + (x / zz | 0)]; if (n < (plain ? 220 : 260)) continue;
    const t = a > b ? 1 : 0, s = t ? -v / u : -u / v; if (Math.abs(s) >= R) continue; const e = ((y / h * NY | 0) * NX + (x / w * NX | 0)) * 2 + t, p = (s / R + 1) / 2 * (B - 1), q = p | 0, m = Math.min(n, 1500); HV[e][q] += m * (1 - p + q); if (q + 1 < B) HV[e][q + 1] += m * (p - q); const o = C[e]; o[0] += m * x; o[1] += m * y; o[2] += m;
  }
  const out = [[], []];
  for (let e = 0; e < HV.length; e++) { const H = HV[e], o = C[e]; if (o[2] < 2.2e5 * few * (part ? part.few : 1)) continue; const S = new Float32Array(B); let top = 0, all = 0; for (let i = 0; i < B; i++) { for (let d = -5; d <= 5; d++) S[i] += (H[clamp(i + d, 0, B - 1)] || 0) * Math.exp(-d * d / 8); all += H[i]; if (S[i] > S[top]) top = i; } let c = top; for (let it = 0; it < 6; it++) { let s = 0, n = 0; for (let i = Math.max(0, Math.ceil(c - 7)); i <= Math.min(B - 1, c + 7); i++) { const m = H[i] * (1 - ((i - c) / 7.5) ** 2); s += m * i; n += m; } if (n) c = s / n; } let mean = 0; for (const v of S) mean += v / B; const sharp = S[top] / (mean || 1); if (sharp < 1.7) continue; out[e & 1].push({ X: o[0] / o[2], Y: o[1] / o[2], a: (c / (B - 1) * 2 - 1) * R, sh: sharp, c: Math.min(3, sharp - 1.4) * Math.sqrt(Math.min(80, o[2] / 6e4 / few)) }); }
  return { h: out[0], v: out[1] };
}
// The turn of the camera (three angles) that explains all level and upright directions at once. Points in units of the focal length from the centre.
const turnOf = r => { const t = Math.hypot(...r) || 1e-9, [x, y, z] = r.map(v => v / t), c = Math.cos(t), s = Math.sin(t), q = 1 - c; return [[c + x * x * q, x * y * q - z * s, x * z * q + y * s], [y * x * q + z * s, c + y * y * q, y * z * q - x * s], [z * x * q - y * s, z * y * q + x * s, c + z * z * q]]; };
function pose(H, V, f) {
  const err = (r, s, up) => { const R = turnOf(r), e = up ? 1 : 0, x = s.X / f, y = s.Y / f, dx = R[0][e] - x * R[2][e], dy = R[1][e] - y * R[2][e]; return up ? Math.atan(dx / dy) - Math.atan(s.a) : Math.atan(dy / dx) - Math.atan(s.a); };
  const A = [...H.map(s => [s, 0]), ...V.map(s => [s, 1])], sum = [0, 0]; for (const [s, u] of A) sum[u] += s.c; const share = u => Math.min(1, sum[1 - u] * 2 / (sum[u] || 1)); let best = null;
  for (const z0 of [0, -0.25, 0.25]) {
    let r = [0, 0, z0], k = 0.35; const cost = r => { let t = 0; for (const [s, u] of A) { const e = Math.min(1, Math.abs(err(r, s, u)) / k); t += s.c * share(u) * (1 - (1 - e * e) ** 2); } return t + (r[0] ** 2 + r[1] ** 2) * (sum[0] + sum[1]) * 0.002; };
    for (let it = 0; it < 24; it++) { k = Math.max(0.045, 0.35 * 0.82 ** it); const M = [0, 1, 2].map(() => [0, 0, 0]), b = [0, 0, 0]; let tot = 0; for (const [s, u] of A) { const e = err(r, s, u); if (Math.abs(e) > k) continue; const m = s.c * share(u) * (1 - (e / k) ** 2) ** 2, J = [0, 1, 2].map(i => { const q = r.slice(); q[i] += 1e-4; return (err(q, s, u) - e) / 1e-4; }); tot += m; for (let i = 0; i < 3; i++) { b[i] -= m * J[i] * e; for (let j = 0; j < 3; j++) M[i][j] += m * J[i] * J[j]; } } if (!tot) break; for (let i = 0; i < 2; i++) { M[i][i] += tot * 0.0001; b[i] -= tot * 0.0001 * r[i]; } M[2][2] += tot * 1e-6; const d = solve(M, b); for (let i = 0; i < 3; i++) r[i] = clamp(r[i] + clamp(d[i], -0.2, 0.2), i < 2 ? -0.85 : -0.6, i < 2 ? 0.85 : 0.6); if (it > 10 && Math.hypot(...d) < 1e-5) break; }
    const c = cost(r); if (!best || c < best.c) best = { r, c };
  }
  best.c /= sum[0] + sum[1]; return best;
}
// The picture as a camera straight above the page would have taken it.
function level(img) {
  const s = shrink(img, 1300), k = img.w / s.w, L = glyphs(s); if (L.length < 40) return null; const big = shrink(img, 1700), q = big.w / s.w, D = strokes(big, L, q), T = transpose(s), LT = glyphs(T), px = (S, w, h) => S.map(e => ({ X: (e.x + 1) / 2 * w - w / 2, Y: (e.y + 1) / 2 * h - h / 2, a: e.a, c: e.c }));
  const lh = slopes(L, s.w, s.h), lv = LT.length ? slopes(LT, T.w, T.h) : [], vert = weigh(lv).sure > weigh(lh).sure * 1.25, mv = S => S.map(e => ({ X: e.X / q - s.w / 2, Y: e.Y / q - s.h / 2, a: e.a, c: e.c }));
  const boost = S => S.map(e => ({ ...e, c: e.c * 1.6 })), H = mv(D.h).concat(vert ? [] : boost(px(lh, s.w, s.h))), V = mv(D.v).concat(vert ? boost(px(lv, T.w, T.h)).map(e => ({ X: e.Y, Y: e.X, a: e.a, c: e.c })) : []); if (H.length + V.length < 6) return null;
  const long = Math.max(s.w, s.h); let P = null; for (const f of [0.75, 0.6, 1, 1.5]) { const p = pose(H, V, f * long); p.f = f; p.c *= f === 0.75 ? 1 : 1.12; if (!P || p.c < P.c) P = p; }
  return { ...P, H, V, vert, long, k, L };
}
function levelled(img, P) {
  const f = P.f * Math.max(img.w, img.h), R = turnOf(P.r), n = [R[2][0], R[2][1], R[2][2]], X0 = f * n[0] / n[2], Y0 = f * n[1] / n[2], at = (x, y, p) => { const a = (x + X0) / f, b = (y + Y0) / f, z = R[2][0] * a + R[2][1] * b + R[2][2]; p[0] = f * (R[0][0] * a + R[0][1] * b + R[0][2]) / z; p[1] = f * (R[1][0] * a + R[1][1] * b + R[1][2]) / z; };
  const o = [0, 0], u = [0, 0], v = [0, 0]; at(-1, 0, o); at(1, 0, u); let sx = u[0] - o[0], sy = u[1] - o[1]; at(0, -1, o); at(0, 1, v); const q = 1 / Math.sqrt(Math.abs(sx * (v[1] - o[1]) - sy * (v[0] - o[0])) / 4);
  // How far the frame reaches: walk the border back into the new picture.
  const back = (x, y) => { const a = x / f, b = y / f, z = R[0][2] * a + R[1][2] * b + R[2][2]; return z < 0.2 ? null : [(f * (R[0][0] * a + R[1][0] * b + R[2][0]) / z - X0) / q, (f * (R[0][1] * a + R[1][1] * b + R[2][1]) / z - Y0) / q]; };
  let x0 = 0, x1 = 0, y0 = 0, y1 = 0; for (let i = 0; i <= 8; i++) for (const [a, b] of [[i / 8, 0], [i / 8, 1], [0, i / 8], [1, i / 8]]) { const e = back((a - 0.5) * img.w, (b - 0.5) * img.h); if (e) { x0 = Math.min(x0, e[0]); x1 = Math.max(x1, e[0]); y0 = Math.min(y0, e[1]); y1 = Math.max(y1, e[1]); } }
  const lx = img.w * 0.95, ly = img.h * 0.95; x0 = Math.max(x0, -lx); x1 = Math.min(x1, lx); y0 = Math.max(y0, -ly); y1 = Math.min(y1, ly); let W = Math.round(x1 - x0), H = Math.round(y1 - y0); const z = Math.min(1, Math.sqrt(img.w * img.h * 1.25 / (W * H))); W = Math.round(W * z); H = Math.round(H * z);
  const out = remap(img, W, H, (x, y, p) => { at((x / z + x0) * q, (y / z + y0) * q, p); p[0] += img.w / 2; p[1] += img.h / 2; });
  out.from = (x, y) => { const p = [0, 0]; at((x / z + x0) * q, (y / z + y0) * q, p); return [p[0] + img.w / 2, p[1] + img.h / 2]; };
  out.eye = { x: (-X0 / q - x0) * z, y: (-Y0 / q - y0) * z, f: f / q * z }; return out;
}
const inside = (q, x, y, slack) => q.every((a, i) => { const b = q[(i + 1) % 4], n = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1; return ((b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0])) / n > -slack; });
const areaOf = q => Math.abs(q.reduce((t, a, i) => { const b = q[(i + 1) % 4]; return t + a[0] * b[1] - b[0] * a[1]; }, 0)) / 2;
// A sheet counts as found only when its outline really is four-sided and no print lies outside it.
// The corners found are the outermost points; a straight line through each whole side meets its neighbours at the true corners.
function trueSides(m, w, h, q) {
  const cx = q.reduce((t, p) => t + p[0], 0) / 4, cy = q.reduce((t, p) => t + p[1], 0) / 4, at = (x, y) => { const a = Math.round(x), b = Math.round(y); return a >= 0 && b >= 0 && a < w && b < h ? m[b * w + a] : 0; }, S = [];
  for (let i = 0; i < 4; i++) { const a = q[i], b = q[(i + 1) % 4], n = Math.hypot(b[0] - a[0], b[1] - a[1]); if (n < 20) return q; const ux = (b[0] - a[0]) / n, uy = (b[1] - a[1]) / n; let nx = -uy, ny = ux; if ((cx - a[0]) * nx + (cy - a[1]) * ny < 0) { nx = -nx; ny = -ny; } const T = [], D = [], r = Math.max(8, n * 0.08); for (let k = 0; k <= 30; k++) { const t = n * (0.08 + 0.84 * k / 30); for (let d = -r * 0.4; d < r; d += 0.5) if (at(a[0] + ux * t + nx * d, a[1] + uy * t + ny * d) && at(a[0] + ux * t + nx * (d + 3), a[1] + uy * t + ny * (d + 3))) { T.push(t); D.push(d); break; } } if (T.length < 16) return q; const A = []; for (let j = 0; j < T.length; j++) for (let k = j + 6; k < T.length; k++) A.push((D[k] - D[j]) / (T[k] - T[j])); const g = median(A), c = median(D.map((d, j) => d - g * T[j])); S.push([a[0] + nx * c, a[1] + ny * c, ux + nx * g, uy + ny * g]); }
  const Q = q.map((p, i) => { const [x, y, a, b] = S[(i + 3) % 4], [X, Y, c, d] = S[i], z = a * d - b * c; if (Math.abs(z) < 0.2) return p; const t = ((X - x) * d - (Y - y) * c) / z; return [x + a * t, y + b * t]; }); return Q.every((p, i) => Math.hypot(p[0] - q[i][0], p[1] - q[i][1]) < Math.max(w, h) * 0.08) ? Q : q;
}
function sheetQuad(m, area, w, h, L, f) { const q = quadOf(m, w, h); if (!q) return null; q.quad = trueSides(m, w, h, q.quad); const r = area / (areaOf(q.quad) || 1); if (r < 0.93 || r > 1.06 || area < q.fill * 0.72) return null; if (L && L.length > 30 && L.filter(c => !inside(q.quad, c.x * f, c.y * f, 2)).length > L.length * 0.02) return null; return q; }

// Is one side of the supposed fold no page at all, but carpet or cloth? An empty page is smooth.
function coarse(s, b, x, q) {
  const g = grayOf(s), R = [], r = 7; for (let y = Math.round(b.y0) + r; y < b.y1 - r; y += r * 2) for (let X = r; X < s.w - r; X += r * 2) { if (X < b.x0 || X > b.x1 || (X - x(y)) * q < r * 2) continue; const v = []; for (let e = -r; e <= r; e += 2) for (let u = -r; u <= r; u += 2) v.push(g[(y + e) * s.w + X + u]); v.sort((m, n) => m - n); R.push((v[v.length * 0.92 | 0] - v[v.length * 0.65 | 0]) / (v[v.length * 0.92 | 0] + 8)); }
  return R.length > 20 && median(R) > 0.055;
}
function process(img, o) {
  const held = !o.level && !o.quad && !o.multi && markHand(img); // A hand hides too much of the line to go by it.
  if (!o.level) desk = o.quad || o.multi || held ? null : deskOf(shrink(img, 700), o.desk);
  const s = shrink(img, 900), k = img.w / s.w, up = q => q.map(p => [p[0] * k, p[1] * k]), A = s.w * s.h, parts = [];
  const add = (im, notes, crop, eye, fold) => parts.push({ im, notes, crop, eye, fold });
  if (o.quad) add(warpQuad(img, o.quad), ['手動切り出し'], false, undefined, o.half === 'l' ? 'r' : o.half === 'r' ? 'l' : undefined);
  else {
    if (!o.multi && !o.level && (o.deskew || o.dewarp || o.crop)) { const P = level(img); if (P && P.c < 0.45 && (Math.hypot(P.r[0], P.r[1]) > 0.02 || Math.abs(P.r[2]) > 0.02)) { const L = levelled(img, P), before = lopsided(img), after = lopsided(L); if (!(before !== null && after !== null && before < 0.3 && after > before + 0.5)) { img = L; return process(img, { ...o, eye: img.eye, level: Math.hypot(P.r[0], P.r[1]) > 0.05 ? 1 : 2 }); } } }
    const big = shrink(img, 1300), L = glyphs(big), f = s.w / big.w, { mask, borderL, border } = paperMask(s, o.multi), { lab, list } = components(mask, s.w, s.h);
    if (o.multi) {
      const Q = list.filter(c => c.area > A * 0.006 && Math.min(c.x1 - c.x0, c.y1 - c.y0) > 24).map(c => ({ c, q: sheetQuad(keep(lab, c.id), c.area, s.w, s.h) })).filter(e => e.q);
      const rowH = median(Q.map(e => e.c.y1 - e.c.y0)) * 0.6 || 1; Q.sort((a, b) => Math.round((a.c.y0 - b.c.y0) / rowH) || a.c.x0 - b.c.x0);
      for (const { q } of Q) add(tidy(trim(warpQuad(img, up(q.quad)), 0.008)), Q.length > 1 ? ['個別に切り出し'] : ['切り出し'], false);
    }
    if (!parts.length) {
      const top = list.slice().sort((a, b) => b.area - a.area)[0]; let m = null, quad = null, broken = false, box = { x0: 0, y0: 0, x1: s.w - 1, y1: s.h - 1 };
      if (top && top.area > A * 0.15 && top.area < A * 0.985) {
        const cand = keep(lab, top.id), c = paperColour(s, cand);
        if (Math.max(...c.map((v, i) => Math.abs(v - border[i]))) > 14 && 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2] > Math.min(borderL + 8, 215)) { m = cand; box = top; quad = sheetQuad(cand, top.area, s.w, s.h, L, f); }
      }
      // The shadow of a fold, or of a hand, can cut a book into pieces: pieces of paper side by side are one spread.
      const rim = c => (c.x0 < 3) + (c.y0 < 3) + (c.x1 > s.w - 4) + (c.y1 > s.h - 4); // Pieces along two sides of the picture are the desk.
      if (o.split && top && top.area > A * 0.08 && rim(top) < 2) {
        const paper = c => { const q = paperColour(s, keep(lab, c.id)); return Math.max(...q.map((v, i) => Math.abs(v - border[i]))) > 14 && 0.299 * q[0] + 0.587 * q[1] + 0.114 * q[2] > Math.min(borderL + 8, 215); }, u = { x0: top.x0, y0: top.y0, x1: top.x1, y1: top.y1 }, P = [top];
        for (const c of list.filter(c => c !== top && c.area > A * 0.03 && rim(c) < 2).sort((a, b) => b.area - a.area)) if (Math.min(c.y1, u.y1) - Math.max(c.y0, u.y0) > (c.y1 - c.y0) * 0.75 && c.y1 - c.y0 > (u.y1 - u.y0) * 0.4 && Math.max(c.x0 - u.x1, u.x0 - c.x1) < s.w * 0.07 && paper(c)) { P.push(c); u.x0 = Math.min(u.x0, c.x0); u.x1 = Math.max(u.x1, c.x1); u.y0 = Math.min(u.y0, c.y0); u.y1 = Math.max(u.y1, c.y1); }
        if (P.length > 1 && (u.x1 - u.x0) / (u.y1 - u.y0) > 1.08 && paper(top)) { m = keep(lab, top.id); for (const c of P.slice(1)) { const t = keep(lab, c.id); for (let i = 0; i < m.length; i++) if (t[i]) m[i] = t[i]; } quad = null; box = u; broken = true; }
      }
      // A patch of light is no sheet unless it holds the print.
      if (m && L.length > 80 && L.filter(c => c.x * f >= box.x0 && c.x * f <= box.x1 && c.y * f >= box.y0 && c.y * f <= box.y1).length < L.length * 0.9) { m = quad = null; box = { x0: 0, y0: 0, x1: s.w - 1, y1: s.h - 1 }; }
      let g = null;
      if (o.split) {
        const at = (k, q) => { const b = L.map(c => c[k]).sort((x, y) => x - y); return b[Math.floor((b.length - 1) * q)] * f; }, text = L.length > 80 ? { x0: Math.round(at('x0', 0.01)), x1: Math.round(at('x1', 0.99)), y0: Math.round(at('y0', 0.01)), y1: Math.round(at('y1', 0.99)) } : null;
        const wide = b => (b.x1 - b.x0) / (b.y1 - b.y0) > 1.08, upright = m && text && (box.x1 - box.x0) / (box.y1 - box.y0) < 0.95 && box.x0 <= text.x0 && box.x1 >= text.x1 && (!top || rim(top) < 2 || top.area > (box.x1 - box.x0) * (box.y1 - box.y0) * 0.8), b = m && wide(box) ? box : text && wide(text) && !upright ? text : !m && !text && wide(box) ? box : null;
        if (b) {
          g = findGutter(s, b === box && m ? new Uint8Array(A).fill(1) : new Uint8Array(A).fill(1), b, L.length > 80 && ((p, q) => { let n = 0; const most = Math.max(3, L.length * 0.01); for (const c of L) { const y = c.y * f; if (y < b.y0 || y > b.y1) continue; const x = p + (q - p) * (y - b.y0) / (b.y1 - b.y0); if (c.x0 * f < x - 1 && c.x1 * f > x + 1 && ++n > most) return true; } return false; }), b === box && m ? broken ? 2 : 1 : 0); g.y0 = b.y0; g.h = b.y1 - b.y0; const x = y => g.a + (g.b - g.a) * (y - g.y0) / g.h;
          // A fold never runs through words.
          if (L.length > 80 && L.filter(c => c.x0 * f < x(c.y * f) - 1 && c.x1 * f > x(c.y * f) + 1).length > Math.max(3, L.length * 0.01) || !g.clear || g.table || (L.length > 80 && [-1, 1].some(q => L.filter(c => (c.x * f - x(c.y * f)) * q > 0).length < L.length * 0.02 && coarse(s, b, x, q)))) g = null; else { g.top = x(0); g.end = x(s.h); }
        }
      }
      if (g) for (const side of o.rtl ? ['r', 'l'] : ['l', 'r']) if (o.only !== undefined && o.only !== parts.length) parts.push(null); else add(warpQuad(img, up(side === 'l' ? [[0, 0], [g.top, 0], [g.end, s.h], [0, s.h]] : [[g.top, 0], [s.w, 0], [s.w, s.h], [g.end, s.h]])), ['見開き分割'], o.crop, o.eye && { ...o.eye, x: o.eye.x - (side === 'l' ? 0 : (g.top + g.end) / 2 * k) }, side === 'l' ? 'r' : 'l');
      else if (quad && o.crop && !o.split && L.length < 40) add(tidy(trim(warpQuad(img, up(quad.quad)), 0.006)), ['切り出し'], false);
      else add(img, [], o.crop, o.eye);
    }
  }
  // only: another worker makes the other half of this spread.
  return parts.filter((p, i) => p && (o.only === undefined || i === o.only)).map(({ im, notes, crop, eye, fold }) => { if (o.level === 1) notes.push('台形補正');
    if (o.finger) { const r = eraseFingers(im); im = r.img; if (r.n) notes.push('指を消去'); }
    if (fold && o.color !== 'raw') im = lift(im, fold);
    let foot = null; const r = o.deskew || o.dewarp || crop ? (crop && sheetOnly(im, fold)) || flat(im, { bend: o.dewarp, crop, eye, fold }) : null;
    let vert = false; if (r) { im = r.im; foot = im.foot; notes.push(...r.notes); vert = r.info.vert; }
    else if (crop) { const t = shrink(im, 900), M = paperMask(t, false), C = components(M.mask, t.w, t.h), b = C.list.sort((a, b) => b.area - a.area)[0], q = b && b.area > t.w * t.h * 0.15 && b.area < t.w * t.h * 0.985 && sheetQuad(keep(C.lab, b.id), b.area, t.w, t.h, glyphs(t), 1); if (q) { const z = im.w / t.w; im = tidy(trim(warpQuad(im, q.quad.map(p => [p[0] * z, p[1] * z])), 0.006)); notes.push('切り出し'); } }
    if (o.crop && !o.multi) im = rims(im, fold); const oo = { ...o, side: fold }; let e = enhance(im, oo); if (o.crop && !o.multi && o.color !== 'raw') { const c = deskEnds(e, im, fold); if (c) { c.tint = im.tint; im = c; e = enhance(im, oo); } } if (o.bleed > 0 && o.color !== 'raw') notes.push('裏写り除去');
    return { w: e.w, h: e.h, d: e.d, soft: e.soft, ink: e.ink, notes, vert, foot, side: fold === 'r' ? 'l' : fold === 'l' ? 'r' : '' };
  });
}

// No sure page number on the finished page: it may have been cut away, or be too faint. Read the foot of the page again from the photo, each time a little lower.
function lower(foot, nums, find) {
  const best = L => Math.max(0, ...L.map(e => e.q)); if (best(nums) >= 1) return nums; const got = new Map(nums.map(e => [e.n, e]));
  for (const more of [0.03, 0.08, 0.14]) {
    const b = foot(more), { w, h } = b, g = grayOf(b), B = Math.max(12, Math.round(w / 45)), X = Math.ceil(w / B), Y = Math.ceil(h / B), T = new Float32Array(X * Y); for (let v = 0; v < Y; v++) for (let u = 0; u < X; u++) { const L = []; for (let y = v * B; y < Math.min(h, v * B + B); y += 2) for (let x = u * B; x < Math.min(w, u * B + B); x += 2) L.push(b.d[(y * w + x) * 4 + 3] === 254 ? 0 : g[y * w + x]); L.sort((a, b) => a - b); T[v * X + u] = L[L.length * 0.8 | 0]; }
    // Evenly lit paper; what is no paper, the desk below, stays empty.
    const paper = median(Array.from(T.slice(0, X * Math.max(1, Y >> 2)))), top = b.page - Math.round(b.page * 0.14), H = top + h, o = { w, h: H, d: new Uint8ClampedArray(w * H * 4).fill(255) };
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const u = clamp(x / B - 0.5, 0, X - 1.001), v = clamp(y / B - 0.5, 0, Y - 1.001), i = u | 0, j = v | 0, e = u - i, f = v - j, I = Math.min(X - 1, i + 1), J = Math.min(Y - 1, j + 1), t = (T[j * X + i] * (1 - e) + T[j * X + I] * e) * (1 - f) + (T[J * X + i] * (1 - e) + T[J * X + I] * e) * f, p = ((y + top) * w + x) * 4; if (t < paper * 0.55) continue; o.d[p] = o.d[p + 1] = o.d[p + 2] = Math.min(255, g[y * w + x] * 250 / t); }
    const L = find(o, components).filter(e => e.at[1] * H > top); for (const e of L) { const a = got.get(e.n), q = Math.min(e.n < 10 ? 0.7 : 1.35, e.q >= 1 ? e.q : e.q * (a ? 1 : 0.65)); if (!a || q > a.q) got.set(e.n, { ...e, q }); } // a lone digit out there is easily something else if (best([...got.values()]) >= 1) break;
  }
  return [...got.values()].sort((a, b) => b.q - a.q).slice(0, 5);
}

/* ---------- what the camera is looking at ---------- */
// Outlines of the pages in one small frame, quick enough to follow the picture: up to two halves of a book, one sheet, or several slips. Each outline is 16 points, four to a side, starting at a corner; shares of the frame.
function aim(img, o) {
  // A phone locked upright but held sideways sees the book on its side: the fold then runs across the frame.
  if (o.split && !o.flat && !o.side) { const L = glyphs(img); if (L.length > 60) { const b = { x0: 1e9, x1: 0, y0: 1e9, y1: 0 }; for (const [k, f] of [['x0', 0.01], ['x1', 0.99], ['y0', 0.01], ['y1', 0.99]]) { const v = L.map(c => c[k]).sort((p, q) => p - q); b[k] = v[Math.floor((v.length - 1) * f)]; }
    if ((b.y1 - b.y0) / (b.x1 - b.x0) > 1.08) { const T = transpose(img), g = findGutter(T, new Uint8Array(T.w * T.h).fill(1), { x0: b.y0, x1: b.y1, y0: b.x0, y1: b.x1 }), x = y => g.a + (g.b - g.a) * (y - b.x0) / (b.x1 - b.x0); if (g.shadow && g.deep < -14 && !g.table && L.filter(c => c.y0 < x(c.x) - 1 && c.y1 > x(c.x) + 1).length <= Math.max(3, L.length * 0.015)) { const r = aim(T, { ...o, side: true }); if (r.spread) return { ...r, side: true, pages: r.pages.map(q => q.map(([x, y]) => [y, x])) }; } } } }
  // Seen from straight above, sides run level and upright; the outline then goes back into the slanted view.
  if (!o.multi && !o.flat) { const P = level(img); if (P) o = { ...o, vert: P.vert }; if (P && P.c < 0.45 && Math.hypot(P.r[0], P.r[1], P.r[2]) > 0.05) { const v = levelled(img, P), r = aim(v, { ...o, flat: true }); if (r.pages.length) { r.pages = r.pages.map(q => q.map(([x, y]) => { const p = v.from(x * v.w, y * v.h); return [clamp(p[0] / img.w, 0, 1), clamp(p[1] / img.h, 0, 1)]; })); return r; } } }
  const s = shrink(img, 900), { w, h } = s, A = w * h, L = glyphs(s), { mask, borderL, border } = paperMask(s, o.multi), { lab, list } = components(mask, w, h), out = [];
  const share = P => P.map(p => [clamp(p[0] / w, 0, 1), clamp(p[1] / h, 0, 1)]), cross = (a, b) => { const z = a.dx * b.dy - a.dy * b.dx; if (Math.abs(z) < 1e-6) return null; const t = ((b.x - a.x) * b.dy - (b.y - a.y) * b.dx) / z; return [a.x + a.dx * t, a.y + a.dy * t]; };
  const between = q => { const P = []; for (let i = 0; i < 4; i++) { const a = q[i], b = q[(i + 1) % 4]; for (let k = 0; k < 4; k++) P.push([a[0] + (b[0] - a[0]) * k / 4, a[1] + (b[1] - a[1]) * k / 4]); } return P; };
  // Clockwise from the upper left.
  const order = q => { const cx = q.reduce((t, p) => t + p[0], 0) / 4, cy = q.reduce((t, p) => t + p[1], 0) / 4, r = q.slice().sort((a, b) => Math.atan2(a[1] - cy, a[0] - cx) - Math.atan2(b[1] - cy, b[0] - cx)); let k = 0; r.forEach((p, i) => { if (p[0] + p[1] < r[k][0] + r[k][1]) k = i; }); return [...r.slice(k), ...r.slice(0, k)]; };
  if (o.multi) { for (const c of list) if (c.area > A * 0.006 && Math.min(c.x1 - c.x0, c.y1 - c.y0) > 18) { const q = sheetQuad(keep(lab, c.id), c.area, w, h); if (q) out.push({ c, P: share(between(order(q.quad))) }); } const rowH = median(out.map(e => e.c.y1 - e.c.y0)) * 0.6 || 1; out.sort((a, b) => Math.round((a.c.y0 - b.c.y0) / rowH) || a.c.x0 - b.c.x0); return { pages: out.slice(0, 12).map(e => e.P), n: L.length }; }
  if (L.length < 40) { const top = list.sort((a, b) => b.area - a.area)[0], q = top && top.area > A * 0.12 && top.area < A * 0.985 && sheetQuad(keep(lab, top.id), top.area, w, h); return { pages: q ? [share(between(order(q.quad)))] : [], n: L.length }; }
  const at = (k, q) => { const b = L.map(c => c[k]).sort((x, y) => x - y); return b[Math.floor((b.length - 1) * q)]; }, text = { x0: Math.round(at('x0', 0.01)), x1: Math.round(at('x1', 0.99)), y0: Math.round(at('y0', 0.01)), y1: Math.round(at('y1', 0.99)) };
  let g = null; if (o.split && L.length > 60 && (text.x1 - text.x0) / (text.y1 - text.y0) > 1.08) { g = findGutter(s, new Uint8Array(A).fill(1), text); const f = g.a, e = (g.b - g.a) / (text.y1 - text.y0); g.x = y => f + e * (y - text.y0); if (L.filter(c => c.x0 < g.x(c.y) - 1 && c.x1 > g.x(c.y) + 1).length > Math.max(3, L.length * 0.015) || !g.clear || g.table) g = null; }
  const line = (P, hor) => { const f = lineFit(P.map(p => hor ? p : [p[1], p[0]])); return hor ? { x: f.x, y: f.y, dx: 1, dy: f.s } : { x: f.y, y: f.x, dx: f.s, dy: 1 }; };
  const page = side => {
    const own = (x, y) => !side || (side < 0 ? x < g.x(y) : x > g.x(y)), T = L.filter(c => own(c.x, c.y)); if (T.length < 20) return null; T.size = L.size; T.all = L.all.filter(c => own(c.x, c.y));
    let im = s; if (side) { im = { w, h, d: s.d.slice() }; for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (!own(x, y)) im.d[(y * w + x) * 4 + 3] = 254; }
    const K = printed(im, T), O = outline(im, K, L.size, true), E = {}, gap = { l: K.x0, r: w - 1 - K.x1, t: K.y0, b: h - 1 - K.y1 }, far = {};
    for (const e of 'lrtb') if (O[e]?.seen) { const c = median(O[e].P.map(p => p[e === 'l' || e === 'r' ? 0 : 1])); far[e] = e === 'l' ? K.x0 - c : e === 'r' ? c - K.x1 : e === 't' ? K.y0 - c : c - K.y1; }
    // Paper and desk of one colour: where no rim shows, assume a margin like the one opposite.
    for (const e of 'lrtb') if (O[e] && !O[e].seen && !(side && e === (side < 0 ? 'r' : 'l'))) { const m = Math.min(gap[e], far[{ l: 'r', r: 'l', t: 'b', b: 't' }[e]] ?? L.size * 3), hor = e === 't' || e === 'b', v = e === 'l' ? K.x0 - m : e === 'r' ? K.x1 + m : e === 't' ? K.y0 - m : K.y1 + m; O[e].P = O[e].P.map(p => hor ? [p[0], v] : [v, p[1]]); }
    for (const e of 'lrtb') { const hor = e === 't' || e === 'b', z = hor ? 0 : 1; if (side && e === (side < 0 ? 'r' : 'l')) { E[e] = [0, 0.25, 0.5, 0.75, 1].map(t => [g.x(t * h), t * h]); continue; } if (!O[e]) return null; E[e] = O[e].P.slice().sort((a, b) => a[z] - b[z]); }
    const part = (P, end) => { const n = Math.max(3, Math.ceil(P.length * 0.3)); return end ? P.slice(-n) : P.slice(0, n); };
    let q = null; for (let k = 0; k < 3; k++) { if (q) { const cut = (e, z, a, b) => { const lo = Math.min(a[z], b[z]), hi = Math.max(a[z], b[z]), d = (hi - lo) * 0.03, F = E[e].filter(p => p[z] > lo + d && p[z] < hi - d); if (F.length > 7) E[e] = F; }; cut('t', 0, q[0], q[1]); cut('r', 1, q[1], q[2]); cut('b', 0, q[2], q[3]); cut('l', 1, q[3], q[0]); }
    q = [cross(line(part(E.t, 0), true), line(part(E.l, 0), false)), cross(line(part(E.t, 1), true), line(part(E.r, 0), false)), cross(line(part(E.b, 1), true), line(part(E.r, 1), false)), cross(line(part(E.b, 0), true), line(part(E.l, 1), false))]; if (q.some(p => !p)) return null; }
    // Between the corners follow the rim as it was seen.
    const P = between(q), rim = [['t', 0], ['r', 1], ['b', 0], ['l', 1]]; P.forEach((p, i) => { if (i % 4 === 0) return; const [e, z] = rim[i >> 2], N = E[e].slice().sort((a, b) => Math.abs(a[z] - p[z]) - Math.abs(b[z] - p[z])).slice(0, side && e === (side < 0 ? 'r' : 'l') ? 0 : 5); if (N.length) p[1 - z] = median(N.map(v => v[1 - z])); });
    return areaOf(q) > A * 0.04 ? { P: share(P), seen: 'lrtb'.split('').filter(e => O[e]?.seen).length } : null;
  };
  let R = g ? [page(-1), page(1)] : []; if (R.length < 2 || !R[0] || !R[1]) { g = null; R = [page(0)]; } return { pages: R.filter(Boolean).map(r => r.P), n: L.length, spread: !!g, vert: !!o.vert };
}

if (typeof module !== 'undefined') module.exports = { lower, aim, components, process, shrink, skewAngle, eraseFingers, glyphs, slopes, weigh, level, levelled, flat, outline, survey };
else importScripts('numbers.js?v=26'), self.onmessage = e => {
  const { id, w, h, buf, opt } = e.data;
  try { if (e.data.num) return self.postMessage({ id, pages: Numbers.find({ w, h, d: new Uint8ClampedArray(buf), soft: e.data.ink }, components) }); if (e.data.aim) return self.postMessage({ id, pages: aim({ w, h, d: new Uint8ClampedArray(buf) }, e.data.aim) }); if (e.data.look) return self.postMessage({ id, pages: survey({ w, h, d: new Uint8ClampedArray(buf) }) }); const r = process({ w, h, d: new Uint8ClampedArray(buf) }, opt); for (const p of r) { p.nums = Numbers.find(p, components); if (p.foot && !opt.multi && !p.off) try { p.nums = lower(p.foot, p.nums, Numbers.find); } catch (e) { console.warn('foot', e); } delete p.foot; } self.postMessage({ id, pages: r }, [...new Set(r.flatMap(p => p.soft ? [p.d.buffer, p.soft.buffer] : [p.d.buffer]))]); }
  catch (err) { self.postMessage({ id, error: String(err && err.message || err) }); }
};
}
