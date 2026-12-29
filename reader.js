// Reads Japanese print line by line with the National Diet Library's recogniser, entirely on this device.
import * as ort from './reader/ort.js?v=21';
import './lines.js?v=21';
import './words.js?v=21';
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
  let got = 0; const count = n => { got += n; tell(`文字認識を準備中（初回のみ）${(got / 1e6).toFixed(0)}/48MB`); };
  const chars = [...await part('chars', count)]; ort.env.wasm.numThreads = 1; ort.env.wasm.proxy = false; ort.env.wasm.wasmBinary = (await bytes('engine', 2, count)).buffer;
  const net = await ort.InferenceSession.create(await bytes('model', 4, count), { executionProviders: ['wasm'], graphOptimizationLevel: 'all' }); let words = null; try { const m = await part('words', count), s = atob(m.t), u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); words = Words.open({ chars: m.chars, one: m.one, t: new Uint16Array(u.buffer) }); } catch (e) { console.warn('words', e); }
  return { net, chars, words };
}
// The reader learnt from old books and sometimes gives a modern character its former shape.
const OLD = '亞亜惡悪壓圧圍囲醫医爲為壹壱隱隠榮栄營営衞衛驛駅圓円緣縁艷艶鹽塩奧奥應応橫横歐欧毆殴黃黄溫温穩穏假仮價価畫画會会囘回壞壊懷懐繪絵擴拡殼殻覺覚學学嶽岳樂楽勸勧卷巻寬寛歡歓罐缶觀観關関陷陥顏顔氣気歸帰龜亀僞偽戲戯犧犠舊旧據拠擧挙峽峡挾挟狹狭鄕郷堯尭曉暁區区驅駆勳勲薰薫徑径惠恵溪渓經経繼継莖茎螢蛍輕軽鷄鶏藝芸擊撃缺欠儉倹劍剣圈圏檢検權権獻献縣県險険顯顕驗験嚴厳效効廣広恆恒鑛鉱號号國国黑黒濟済碎砕齋斎劑剤櫻桜册冊雜雑參参慘惨棧桟蠶蚕贊賛殘残絲糸齒歯兒児辭辞濕湿實実舍舎寫写釋釈壽寿收収從従澁渋獸獣縱縦肅粛處処敍叙奬奨將将燒焼稱称證証乘乗剩剰壤壌孃嬢條条淨浄疊畳讓譲釀醸囑嘱觸触寢寝愼慎晉晋眞真盡尽圖図粹粋醉酔隨随髓髄數数樞枢聲声靜静齊斉攝摂竊窃專専戰戦淺浅潛潜纖繊踐践錢銭禪禅雙双壯壮搜捜插挿爭争總総聰聡莊荘裝装騷騒增増臟臓藏蔵屬属續続墮堕體体對対帶帯滯滞臺台瀧滝擇択澤沢單単擔担膽胆團団彈弾斷断癡痴遲遅晝昼蟲虫鑄鋳廳庁聽聴敕勅鎭鎮遞逓鐵鉄轉転點点傳伝黨党盜盗燈灯當当鬭闘德徳獨独讀読屆届貳弐腦脳霸覇廢廃拜拝賣売麥麦發発髮髪拔抜蠻蛮祕秘濱浜甁瓶拂払佛仏竝並變変邊辺寶宝豐豊沒没萬万滿満默黙彌弥藥薬譯訳豫予餘余與与譽誉搖揺樣様謠謡來来賴頼亂乱覽覧龍竜兩両獵猟壘塁勵励禮礼隸隷靈霊齡齢戀恋爐炉勞労樓楼祿禄灣湾說説絕絶稅税脫脱悅悦閱閲銳鋭淸清靑青晴晴敎教每毎海海步歩歷歴曆暦綠緑錄録槪概旣既卽即鄰隣戶戸產産顚顛塡填剝剥吳呉娛娯姬姫尙尚揭掲巢巣彥彦戾戻晚晩橫横淚涙渴渇溫温狀状瘦痩硏研穗穂簞箪繡繍蔣蒋蟬蝉蠟蝋讚讃賤賎遙遥郞郎鄕郷鷗鴎麵麺黃黄嚙噛奬奨拂払增増強強'; const NEW = new Map(); for (let i = 0, c = [...OLD]; i + 1 < c.length; i += 2) if (c[i] !== c[i + 1]) NEW.set(c[i], c[i + 1]);
const FORMER = new Set(NEW.keys()); for (const c of '龍燈賤讚鄰') NEW.delete(c); // also in use today
function modern(L) {
  let old = 0, all = 0; for (const l of L) { l.t = l.t.replace(/[\uf900-\ufaff]/g, c => c.normalize('NFKC')); for (const c of l.t) if (/\p{Script=Han}/u.test(c)) { all++; if (NEW.has(c)) old++; } }
  if (old && (old < 4 || old < all * 0.05)) for (const l of L) l.t = [...l.t].map(c => NEW.get(c) || c).join(''); return L;
}
async function read({ w, h, buf, vert, boxes, ink, raw }) {
  ready ??= load(); ready.catch(() => { ready = null; }); const { net, chars, words } = await ready; let img = { w, h, d: new Uint8ClampedArray(buf) }, { L, g, rub } = boxes ? { L: boxes.map(b => ({ b })), g: Lines.grey(img) } : Lines.find(img, vert), out = [], G = ink ? (boxes ? new Uint8Array(ink) : Lines.even(new Uint8Array(ink), w, h)) : g; if (ink && !boxes) { Lines.unpen(img, G); for (const i of rub) G[i] = 246; }
  const look = async (g, b, across) => {
    const x = new Float32Array(3 * H * W); Lines.strip(g, w, b, W, x, 0, H, across);
    const o = (await net.run({ [net.inputNames[0]]: new ort.Tensor('float32', x, [1, 3, H, W]) }))[net.outputNames[0]], K = o.dims[2], d = o.data; let t = '', c = 0, n = 0, low = 1; const alt = [];
    for (let p = 0; p < o.dims[1]; p++) { const a = p * K; let k = 0; for (let j = 1; j < K; j++) if (d[a + j] > d[a + k]) k = j; if (!k) break; let s = 0; for (let j = 0; j < K; j++) s += Math.exp(d[a + j] - d[a + k]); t += chars[k - 1]; { const A = [[chars[k - 1], 1 / s]]; if (1 / s < 0.9995) { const f = d[a + k] - 9; for (let j = 1; j < K; j++) if (j !== k && d[a + j] > f) A.push([chars[j - 1], Math.exp(d[a + j] - d[a + k]) / s]); if (A.length > 2) A.sort((p, q) => q[1] - p[1]).splice(8); } alt.push(A); } c += 1 / s; low = Math.min(low, 1 / s); n++; }
    o.dispose?.(); return { t, c: n ? c / n * 100 : 0, n, low, alt };
  };
  for (let i = 0, unsure = 0, fine = !!boxes; i < L.length; i++) { const l = L[i]; tell(`文字を認識中 ${i + 1}/${L.length}行`); out.push({ ...await look(G, l.b, l.side === false), side: l.side, b: l.b, cont: l.cont, half: l.half, long: (l.side ?? vert) && !boxes ? l.b[3] - l.b[1] : l.b[2] - l.b[0], size: l.size });
    // A blurred page needs shorter pieces: start again with those when the first ones came out unsure.
    if (!fine) { const e = out[i]; if (e.n && e.low < 0.75) unsure++; if (i === 7 || i === L.length - 1) { fine = true; if (unsure > (i + 1) * 0.45) { L = Lines.find(img, vert, 16).L; out.length = 0; i = -1; } } }
  }
  if (!boxes) {
    // Every look costs the same, however short the piece. So long pieces first, and a closer look only where the reader was unsure.
    // Full-width print has a steady pitch, so the length of a piece tells how many characters it holds. The reader can stutter on repeats or leap over words: read such a piece again in halves.
    const wide = l => !/[A-Za-z0-9 ]{3}/.test(l.t), P = out.filter(l => l.n > 5 && l.c > 80 && wide(l)).map(l => l.long / l.n / l.size).sort((a, b) => a - b), pitch = P.length > 5 ? P[P.length >> 1] : 0, off = l => pitch ? Math.abs(l.n - l.long / l.size / pitch) : 0;
    for (const [i, l] of out.entries()) {
      const bad = pitch && l.n > 3 && wide(l) && off(l) > Math.max(1.6, l.long / l.size / pitch * 0.17), dim = l.n && l.low < 0.75; if (!bad && !dim) continue; let best = l; const fit = q => q.c - (pitch ? Math.max(0, off(q) - 1) * 12 : 0) + (q.low < 0.6 ? 0 : 3);
      if (l.half) { const A = await look(G, l.half[0], l.side === false), B = await look(G, l.half[1], l.side === false), q = { ...l, t: A.t + B.t, alt: A.alt.concat(B.alt), n: A.n + B.n, c: (A.c * A.n + B.c * B.n) / Math.max(1, A.n + B.n), low: Math.min(A.low, B.low) }; if (q.n && fit(q) > fit(best)) best = q; }
      if (ink && (best.low < 0.6 || !l.half)) { const q = { ...best, ...await look(g, l.b, l.side === false) }; if (q.n && fit(q) > fit(best) + 1) best = q; }
      out[i] = best;
    }
    modern(out);
    if (words && !raw) { const L = out.filter(l => l.n && l.c > 35); for (const l of L) [...l.t].forEach((c, i) => { if (l.alt[i]) l.alt[i][0][0] = c; }); Words.fix(L, words, { w: 0.4, floor: -7, gain: 1, skip: FORMER }); }
  }
  return out.map(({ t, c, b, cont, alt }) => ({ t, c, b, cont, side: !!(b[3] - b[1] > b[2] - b[0] && vert), ...(raw && { alt }) }));
}
self.onmessage = async e => { const { id } = e.data; tell = note => self.postMessage({ id, note }); try { self.postMessage({ id, lines: await read(e.data) }); } catch (err) { self.postMessage({ id, error: String(err?.message || err) }); } };
