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
  if (best < -5) return { a: A, b: B, shadow: true };
  let bv = 1e9, bx = box.x0 + W / 2; const ink = [];
  for (let x = box.x0; x <= box.x1; x++) { let n = 0; for (let y = box.y0; y < box.y1; y += 2) n += g[y * w + x] < 150 ? 1 : 0; ink[x] = n; }
  const half = Math.round(W * 0.012);
  for (let x = Math.round(box.x0 + W * 0.42); x < box.x0 + W * 0.58; x++) { let n = 0; for (let q = -half; q <= half; q++) n += ink[x + q]; n += Math.abs(x - box.x0 - W / 2) / W * 20; if (n < bv) { bv = n; bx = x; } }
  return { a: bx, b: bx, shadow: false };
}

// Flatten a curved page from its four edges (Coons patch), restoring width lost to the slope at the fold.
function flattenPage(img, s, mask, skin, side, gut) {
  const { w, h } = s, k = img.w / w, box = { x0: w, y0: h, x1: 0, y1: 0 };
  const inPage = (x, y) => { if (!side) return true; const gx = gut.a + (gut.b - gut.a) * (y - gut.y0) / gut.h; return side === 'l' ? x < gx : x >= gx; };
  const at = (x, y) => mask[y * w + x] && inPage(x, y);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (at(x, y)) { box.x0 = Math.min(box.x0, x); box.x1 = Math.max(box.x1, x); box.y0 = Math.min(box.y0, y); box.y1 = Math.max(box.y1, y); }
  const W = box.x1 - box.x0, H = box.y1 - box.y0; if (W < 40 || H < 40) return null;
  const tx = [], ty = [], bx = [], by = [], ly = [], lx = [], ry = [], rx = [];
  for (let x = Math.round(box.x0 + W * 0.02); x < box.x1 - W * 0.012; x++) {
    let a = box.y0, b = box.y1; while (a < b && !at(x, a)) a++; while (b > a && !at(x, b)) b--; if (b - a < H * 0.5) continue;
    if (!skin[a * w + x] && !skin[Math.min(h - 1, a + 2) * w + x]) { tx.push(x); ty.push(a); }
    if (!skin[b * w + x] && !skin[Math.max(0, b - 2) * w + x]) { bx.push(x); by.push(b); }
  }
  for (let y = Math.round(box.y0 + H * 0.1); y < box.y1 - H * 0.1; y++) {
    let a = box.x0, b = box.x1; while (a < b && !at(a, y)) a++; while (b > a && !at(b, y)) b--;
    if (!skin[y * w + a] && !skin[y * w + Math.min(w - 1, a + 2)]) { ly.push(y); lx.push(a); }
    if (!skin[y * w + b] && !skin[y * w + Math.max(0, b - 2)]) { ry.push(y); rx.push(b); }
  }
  const T = polyfit(tx, ty, 5), Bt = polyfit(bx, by, 5), L = polyfit(ly, lx, 2), R = polyfit(ry, rx, 2);
  if (!T || !Bt || !L || !R || Math.max(T.err, Bt.err, L.err, R.err) > Math.max(3, H * 0.012)) return null;
  const meet = (V, E, y) => { let x = 0; for (let i = 0; i < 12; i++) { x = V(y); y = E(x); } return [x, y]; };
  const c00 = meet(L, T, box.y0), c10 = meet(R, T, box.y0), c01 = meet(L, Bt, box.y1), c11 = meet(R, Bt, box.y1), N = 240;
  const bow = E => { const a = E === T ? c00 : c01, b = E === T ? c10 : c11; let m = 0; for (let i = 1; i < 20; i++) { const t = i / 20; m = Math.max(m, Math.abs(E(a[0] + (b[0] - a[0]) * t) - (a[1] + (b[1] - a[1]) * t))); } return m; };
  const edge = (E, p, q) => {
    const pts = [], s = [0], slope = (q[1] - p[1]) / (q[0] - p[0]);
    for (let i = 0; i <= N; i++) { const x = p[0] + (q[0] - p[0]) * i / N; pts.push([x, E(x)]); }
    const dx = (q[0] - p[0]) / N;
    for (let i = 1; i <= N; i++) { const dy = pts[i][1] - pts[i - 1][1] - slope * dx; s.push(s[i - 1] + Math.min(2.2 * dx, Math.hypot(dx, 3 * dy))); }
    return { pts, s, len: s[N] };
  };
  const eT = edge(T, c00, c10), eB = edge(Bt, c01, c11);
  const table = e => { const o = new Float32Array((N + 1) * 2); let j = 0; for (let i = 0; i <= N; i++) { const t = e.len * i / N; while (j < N - 1 && e.s[j + 1] < t) j++; const f = clamp((t - e.s[j]) / (e.s[j + 1] - e.s[j] || 1), 0, 1); o[i * 2] = e.pts[j][0] + (e.pts[j + 1][0] - e.pts[j][0]) * f; o[i * 2 + 1] = e.pts[j][1] + (e.pts[j + 1][1] - e.pts[j][1]) * f; } return o; };
  const tT = table(eT), tB = table(eB), look = (t, u, c) => { const z = u * N, i = Math.min(N - 1, z | 0), f = z - i; return t[i * 2 + c] * (1 - f) + t[i * 2 + 2 + c] * f; };
  const ow = Math.round((eT.len + eB.len) / 2 * k), oh = Math.round((Math.hypot(c01[0] - c00[0], c01[1] - c00[1]) + Math.hypot(c11[0] - c10[0], c11[1] - c10[1])) / 2 * k);
  const iu = side === 'r' ? 0.012 : 0.006, iv = 0.007;
  const out = remap(img, ow, oh, (x, y, p) => {
    const u = iu + (1 - 2 * iu) * x / ow, v = iv + (1 - 2 * iv) * y / oh;
    const yl = c00[1] + (c01[1] - c00[1]) * v, yr = c10[1] + (c11[1] - c10[1]) * v;
    p[0] = ((1 - v) * look(tT, u, 0) + v * look(tB, u, 0) + (1 - u) * L(yl) + u * R(yr) - (1 - u) * (1 - v) * c00[0] - u * (1 - v) * c10[0] - (1 - u) * v * c01[0] - u * v * c11[0]) * k;
    p[1] = ((1 - v) * look(tT, u, 1) + v * look(tB, u, 1) + (1 - u) * yl + u * yr - (1 - u) * (1 - v) * c00[1] - u * (1 - v) * c10[1] - (1 - u) * v * c01[1] - u * v * c11[1]) * k;
  });
  out.bow = Math.max(bow(T), bow(Bt)) / H; return out;
}

// Straighten text lines that still bend, by following their height from strip to strip.
function flattenLines(img) {
  const s = shrink(img, 1100), { w, h } = s, g = grayOf(s), n = 26, sw = w / n, M = 7, steps = [], xs = [];
  const prof = i => { const p = new Float32Array(h), a = Math.round(i * sw), b = Math.round((i + 1) * sw); for (let y = 0; y < h; y++) { let t = 0; for (let x = a; x < b; x++) t += Math.max(0, 190 - g[y * w + x]); p[y] = t / (b - a); } const q = new Float32Array(h); for (let y = 1; y < h - 1; y++) q[y] = (p[y - 1] + 2 * p[y] + p[y + 1]) / 4; return q; };
  const P = []; for (let i = 1; i < n - 1; i++) P.push(prof(i));
  let tot = 0, good = 0;
  for (let i = 1; i < P.length; i++) {
    const a = P[i - 1], b = P[i], c = [];
    for (let m = -M; m <= M; m++) { let ab = 0, aa = 0, bb = 0, sa = 0, sb = 0, k = 0; for (let y = M + 20; y < h - M - 20; y++) { const u = a[y], v = b[y + m]; ab += u * v; aa += u * u; bb += v * v; sa += u; sb += v; k++; } c.push((ab - sa * sb / k) / (Math.sqrt((aa - sa * sa / k) * (bb - sb * sb / k)) || 1e9)); }
    let j = 0; c.forEach((v, q) => { if (v > c[j]) j = q; }); tot++;
    if (c[j] < 0.55 || j === 0 || j === 2 * M) { steps.push(null); continue; }
    good++; steps.push(j - M + 0.5 * (c[j - 1] - c[j + 1]) / (c[j - 1] - 2 * c[j] + c[j + 1] || 1));
  }
  if (good < tot * 0.6) return null;
  let y = 0; const X = [1.5 * sw], Y = [0]; steps.forEach((t, i) => { y += t ?? 0; if (t !== null) { X.push((i + 2.5) * sw); Y.push(y); } });
  const f = polyfit(X, Y, 4); if (!f) return null; const v = []; for (let i = 0; i <= 20; i++) v.push(f(w * i / 20));
  const amp = Math.max(...v) - Math.min(...v), k = img.w / w; if (amp < 1.5 || amp > h * 0.12) return null;
  const mid = median(v), D = new Float32Array(img.w); for (let x = 0; x < img.w; x++) D[x] = (f(x / k) - mid) * k;
  return remap(img, img.w, img.h, (x, yy, p) => { p[0] = x; p[1] = yy + D[x]; });
}

function eraseFingers(img) {
  const s = shrink(img, 700), { w, h } = s, paper = paperColour(s); let m = skinMask(s, paper);
  m = morph(morph(m, w, h, 1, false), w, h, 3, true);
  m = morph(m, w, h, 1, false); const { lab, list } = components(m, w, h), e = 0.015 * Math.max(w, h);
  const hit = list.filter(c => c.area > w * h * 0.0012 && c.area < w * h * 0.12 && (c.x0 < e || c.y0 < e || c.x1 > w - e || c.y1 > h - e)
    && c.area > (c.x1 - c.x0 + 1) * (c.y1 - c.y0 + 1) * 0.4 && Math.min(c.x1 - c.x0, c.y1 - c.y0) > w * 0.018);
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
  const st = Math.max(4, Math.round(Math.max(img.w, img.h) / n)), W = Math.ceil(img.w / st), H = Math.ceil(img.h / st), c = [0, 1, 2].map(() => new Float32Array(W * H)), L = new Float32Array(W * H), sk = Math.max(1, Math.round(st / 14));
  for (let by = 0; by < H; by++) for (let bx = 0; bx < W; bx++) {
    const v = []; for (let y = by * st; y < Math.min(img.h, by * st + st); y += sk) for (let x = bx * st; x < Math.min(img.w, bx * st + st); x += sk) { const i = (y * img.w + x) * 4; v.push([lum(img.d, i), i]); }
    v.sort((a, b) => a[0] - b[0]); const q = v.slice(Math.floor(v.length * 0.8), Math.max(1, Math.ceil(v.length * 0.96))), j = by * W + bx;
    for (let k = 0; k < 3; k++) c[k][j] = q.reduce((t, p) => t + img.d[p[1] + k], 0) / (q.length || 1); L[j] = 0.299 * c[0][j] + 0.587 * c[1][j] + 0.114 * c[2][j];
  }
  const top = Array.from(L).sort((a, b) => a - b)[Math.floor(L.length * 0.8)];
  let ok = Array.from(L, v => v > top * 0.62);
  for (let it = 0; it < W + H && ok.includes(false); it++) { const nx = ok.slice(); for (let j = 0; j < W * H; j++) if (!ok[j]) { const x = j % W, y = (j / W) | 0, N = [x && j - 1, x < W - 1 && j + 1, y && j - W, y < H - 1 && j + W].filter(q => q !== false && q !== 0 && ok[q]); if (N.length) { for (const a of c) a[j] = N.reduce((t, q) => t + a[q], 0) / N.length; nx[j] = true; } } ok = nx; }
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

function process(img, o) {
  const s = shrink(img, 900), k = img.w / s.w, up = q => q.map(p => [p[0] * k, p[1] * k]); let parts = [];
  const add = (im, notes) => parts.push({ im, notes });
  if (o.quad) add(warpQuad(img, o.quad), ['手動切り出し']);
  else {
    const { mask, borderL, border } = paperMask(s, o.multi), A = s.w * s.h, r = Math.round(s.w * 0.025);
    // The shadow in the fold can be as dark as the desk: bridge it so both pages count as one book.
    const whole = o.split && !o.multi ? fillHoles(morph(morph(mask, s.w, s.h, r, true), s.w, s.h, r, false), s.w, s.h) : mask, { lab, list } = components(whole, s.w, s.h);
    if (o.multi) {
      const L = list.filter(c => c.area > A * 0.006 && Math.min(c.x1 - c.x0, c.y1 - c.y0) > 24).map(c => ({ c, q: quadOf(keep(lab, c.id), s.w, s.h) })).filter(e => e.q && e.c.area > e.q.fill * 0.6);
      const rowH = median(L.map(e => e.c.y1 - e.c.y0)) * 0.6 || 1; L.sort((a, b) => Math.round((a.c.y0 - b.c.y0) / rowH) || a.c.x0 - b.c.x0);
      for (const { q } of L) add(trim(warpQuad(img, up(q.quad)), 0.008), L.length > 1 ? ['個別に切り出し'] : ['切り出し']);
    }
    if (!parts.length) {
      const big = list.slice().sort((a, b) => b.area - a.area)[0]; let m = null, box = { x0: 0, y0: 0, x1: s.w - 1, y1: s.h - 1 };
      if (big && big.area > A * 0.15 && big.area < A * 0.985) {
        const cand = keep(lab, big.id), c = paperColour(s, cand), q = quadOf(cand, s.w, s.h);
        if (q && big.area > q.fill * 0.72 && Math.max(...c.map((v, i) => Math.abs(v - border[i]))) > 14 && 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2] > Math.min(borderL + 8, 215)) { m = cand; box = big; m.quad = q.quad; }
      }
      const wide = (box.x1 - box.x0) / (box.y1 - box.y0) > 1.12, two = o.split && wide, on = m || new Uint8Array(A).fill(1);
      if (two) {
        const g = findGutter(s, on, box); g.y0 = box.y0; g.h = box.y1 - box.y0;
        const skin = m ? skinMask(s, paperColour(s, m)) : null, fat = m ? morph(morph(skin, s.w, s.h, 1, false), s.w, s.h, 4, true) : null, sides = o.rtl ? ['r', 'l'] : ['l', 'r'];
        for (const side of sides) {
          const notes = ['見開き分割']; let p = null;
          if (m && o.dewarp) { p = flattenPage(img, s, m.map((v, i) => v & mask[i]), fat, side, g); if (p) notes.push(p.bow > 0.006 ? '湾曲補正' : '台形補正'); }
          if (!p) { const Q = m && o.crop ? m.quad : [[box.x0, box.y0], [box.x1 + 1, box.y0], [box.x1 + 1, box.y1 + 1], [box.x0, box.y1 + 1]], a = [g.a, Q[0][1] + (Q[1][1] - Q[0][1]) * (g.a - Q[0][0]) / (Q[1][0] - Q[0][0])], b = [g.b, Q[3][1] + (Q[2][1] - Q[3][1]) * (g.b - Q[3][0]) / (Q[2][0] - Q[3][0])];
            p = warpQuad(img, up(side === 'l' ? [Q[0], a, b, Q[3]] : [a, Q[1], Q[2], b])); }
          add(p, notes);
        }
      } else if (m && o.crop) {
        let p = null; const notes = [];
        if (o.dewarp) { const fat = morph(morph(skinMask(s, paperColour(s, m)), s.w, s.h, 1, false), s.w, s.h, 4, true); p = flattenPage(img, s, m, fat, null, null); if (p && p.bow <= 0.006) p = null; if (p) notes.push('湾曲補正'); }
        if (!p) { p = trim(warpQuad(img, up(m.quad)), 0.006); notes.push('切り出し'); } add(p, notes);
      } else add(img, []);
    }
  }
  return parts.map(({ im, notes }) => {
    if (o.finger) { const r = eraseFingers(im); im = r.img; if (r.n) notes.push('指を消去'); }
    if (o.deskew) { const a = skewAngle(im); if (Math.abs(a) > 0.0025) { im = rotate(im, a); notes.push('傾き ' + (a * 180 / Math.PI).toFixed(1) + '°'); } }
    if (o.dewarp) { const r = flattenLines(im); if (r) { im = r; notes.push('行のうねり補正'); } }
    const e = enhance(im, o); if (o.bleed > 0 && o.color !== 'raw') notes.push('裏写り除去');
    return { w: e.w, h: e.h, d: e.d, ink: e.ink, notes };
  });
}

if (typeof module !== 'undefined') module.exports = { process, shrink, skewAngle, eraseFingers };
else self.onmessage = e => {
  const { id, w, h, buf, opt } = e.data;
  try { const r = process({ w, h, d: new Uint8ClampedArray(buf) }, opt); self.postMessage({ id, pages: r }, [...new Set(r.map(p => p.d.buffer))]); }
  catch (err) { self.postMessage({ id, error: String(err && err.message || err) }); }
};
}
