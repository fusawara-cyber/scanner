// Reads Japanese print line by line with the National Diet Library's recogniser, entirely on this device.
import * as ort from './reader/ort.js?v=10';
import './lines.js?v=10';
const V = 'reader-1', W = 384, H = 24; let ready = null, tell = () => {};
// 35MB in all: kept on the device after the first time.
async function part(name, count) {
  const url = new URL('reader/' + name + '.json', import.meta.url).href; let box = null; try { box = await caches.open(V); } catch {}
  let r = box && await box.match(url).catch(() => null); const held = !!r; if (!r) { r = await fetch(url); if (!r.ok) throw new Error('文字認識の部品を読み込めませんでした'); }
  const rd = r.body.getReader(), bits = []; for (;;) { const { done, value } = await rd.read(); if (done) break; bits.push(value); if (!held) count(value.length); }
  const blob = new Blob(bits, { type: 'application/json' }); if (!held && box) box.put(url, new Response(blob)).catch(() => {}); return JSON.parse(await blob.text());
}
async function bytes(name, n, count) { const P = []; for (let i = 0; i < n; i++) { const s = atob(await part(name + '-' + i, count)), u = new Uint8Array(s.length); for (let k = 0; k < s.length; k++) u[k] = s.charCodeAt(k); P.push(u); } const o = new Uint8Array(P.reduce((a, b) => a + b.length, 0)); let at = 0; for (const u of P) { o.set(u, at); at += u.length; } return o; }
async function load() {
  let got = 0; const count = n => { got += n; tell(`文字認識を準備中（初回のみ）${(got / 1e6).toFixed(0)}/42MB`); };
  const chars = [...await part('chars', count)]; ort.env.wasm.numThreads = 1; ort.env.wasm.proxy = false; ort.env.wasm.wasmBinary = (await bytes('engine', 2, count)).buffer;
  const net = await ort.InferenceSession.create(await bytes('model', 4, count), { executionProviders: ['wasm'], graphOptimizationLevel: 'all' }); return { net, chars };
}
async function read({ w, h, buf, vert, boxes }) {
  ready ??= load(); ready.catch(() => { ready = null; }); const { net, chars } = await ready, img = { w, h, d: new Uint8ClampedArray(buf) }, { L, g } = boxes ? { L: boxes.map(b => ({ b })), g: Lines.grey(img) } : Lines.find(img, vert), out = [];
  for (const [i, l] of L.entries()) {
    tell(`文字を認識中 ${i + 1}/${L.length}行`); const x = new Float32Array(3 * H * W); Lines.strip(g, w, l.b, W, x, 0, H);
    const o = (await net.run({ [net.inputNames[0]]: new ort.Tensor('float32', x, [1, 3, H, W]) }))[net.outputNames[0]], K = o.dims[2], d = o.data; let t = '', c = 0, n = 0;
    for (let p = 0; p < o.dims[1]; p++) { const a = p * K; let k = 0; for (let j = 1; j < K; j++) if (d[a + j] > d[a + k]) k = j; if (!k) break; let s = 0; for (let j = 0; j < K; j++) s += Math.exp(d[a + j] - d[a + k]); t += chars[k - 1]; c += 1 / s; n++; }
    o.dispose?.(); out.push({ t, c: n ? c / n * 100 : 0, b: l.b, cont: l.cont });
  }
  return out;
}
self.onmessage = async e => { const { id } = e.data; tell = note => self.postMessage({ id, note }); try { self.postMessage({ id, lines: await read(e.data) }); } catch (err) { self.postMessage({ id, error: String(err?.message || err) }); } };
