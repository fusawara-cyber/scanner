// Weighs what the reader saw against what Japanese usually says: 力 or カ, 一 or ー, は or ば follow from the words around them.
const Words = (() => {
  // m: { chars, bits, t } — how likely a character is after the one, two or three before it, in a table of small fingerprints.
  function open({ chars, one, t }) {
    const id = new Map([...chars].map((c, i) => [c, i + 2])), mask = t.length - 1;
    const code = c => { const v = c.codePointAt(0); if (v > 47 && v < 58) return id.get('0'); if ((v > 64 && v < 91) || (v > 96 && v < 123)) return id.get('A'); if (v >= 0xff01 && v <= 0xff5e) { const q = String.fromCharCode(v - 0xfee0); if (/[0-9A-Za-z]/.test(q)) return code(q); } return id.get({ '(': '（', ')': '）', ',': '、', '.': '。', '!': '！', '?': '？', '，': '、', '．': '。' }[c] || c) ?? 1; };
    const find = (n, a, b, c, d) => { let h = Math.imul(a ^ Math.imul(b + 7, 0x9e3779b1), 0x85ebca6b) ^ Math.imul(c * 4099 + d + n * 0x1000193 | 0, 0xc2b2ae35); h ^= h >>> 15; h = Math.imul(h, 0x27d4eb2f); h ^= h >>> 13; h = Math.imul(h, 0x165667b1); h ^= h >>> 16; const f = (h >>> 22) || 1; for (let i = h & mask; ; i = (i + 1) & mask) { const v = t[i]; if (!v) return -1; if (v >>> 6 === f) return v & 63; } };
    const STEP = 0.26, BACK = 1.1;
    // log chance of d after a b c
    const after = (a, b, c, d) => { if (d === 1) return -13; let v = a && b ? find(4, a, b, c, d) : -1; if (v >= 0) return -v * STEP; let p = a && b ? BACK * 0.5 : 0; v = b ? find(3, 0, b, c, d) : -1; if (v >= 0) return -v * STEP - p; p += b ? BACK * 0.7 : 0; v = find(2, 0, 0, c, d); if (v >= 0) return -v * STEP - p; return -one[d] * STEP - p - BACK; };
    return { code, after, known: (b, c, d) => b > 1 && c > 1 && d > 1 && find(3, 0, b, c, d) >= 0 };
  }
  const LIKE = new Map(); for (const g of '一ー―－ 二ニ カ力 ロ口 エ工 タ夕 ハ八 トト卜 へヘ べベ ぺペ りリ 〇○ つっ ツッ やゃ ゆゅ よょ ヤャ ユュ ヨョ あぁ いぃ えぇ アァ イィ エェ オォ はばぱ ひびぴ ふぶぷ へべぺ ほぼぽ ハバパ ヒビピ フブプ ヘベペ ホボポ チ千 ミ三 ソン ツシ 、，  。． 末未 土士 日曰 己已巳 人入 大犬太 問間 待侍 持特 徴微 徹撤 緑縁 網綱 輪輸 師帥 遣遺 貧貪 爪瓜 失矢 牛午 干千 天夫 若苦 荒慌 宣宜 析折 弟第 倹険検験 複復腹 掘堀 幣弊 萩荻 栗粟 衰哀衷 暑署 崇祟 囚因困 宇字 官宮 住往 仲伸 刺剌 帽冒 密蜜 裁栽 績積 織識職 議講 構講 則側測 情清晴請精 坂板版 効郊 場揚湯陽 標票 録緑 設説 読続 話語 投役没 受愛 考孝 若苦 教数'.split(' ')) for (const c of g) for (const d of g) if (c !== d) { if (!LIKE.has(c)) LIKE.set(c, new Set()); LIKE.get(c).add(d); }
  // L: lines in reading order, each with alt: for every place the characters it might be and how surely. Changes t and alt.
  function fix(L, m, o = {}) {
    const W = o.w ?? 0.45, FLOOR = o.floor ?? -7.5, GAIN = o.gain ?? 1.2, WIDTH = 24; let made = 0, tail = [0, 0, 0];
    // Names and terms of this very page, read surely in one place, help where the same word is dim.
    const seen = new Map(), note = (k, v) => { let s = seen.get(k); if (!s) seen.set(k, s = new Map()); s.set(v, (s.get(v) || 0) + 1); }; for (const l of L) if (l.alt) for (let i = 1; i < l.alt.length; i++) { const [a, b] = [l.alt[i - 1][0], l.alt[i][0]]; if (a[1] > 0.97 && b[1] > 0.97) { note(a[0], b[0]); if (i > 1 && l.alt[i - 2][0][1] > 0.97) note(l.alt[i - 2][0][0] + a[0], b[0]); } }
    const HAN = /[\p{Script=Han}\p{Script=Katakana}]/u, here = (p, q, c) => { let v = -99; for (const [k, w] of [[p + q, 0], [q, 1.2]]) { const s = seen.get(k), n = s?.get(c) || 0; if (n && (HAN.test(q) || HAN.test(c))) { let t = 0; for (const x of s.values()) t += x; v = Math.max(v, Math.log(n / (t + 1)) - w - (n < 2 ? 1 : 0)); } } return v; };
    for (const l of L) {
      const A = l.alt; if (!A || !A.length) { tail = [0, 0, 0]; continue; } if (/[A-Za-z]{4}/.test(l.t)) { tail = [0, 0, 0]; continue; }
      const P = A.map(a => { const S = new Map(a.filter(([c], k) => !k || !o.skip?.has(c)).map(([c, p]) => [c, Math.max(FLOOR, Math.log(Math.max(1e-9, p)))])); for (const d of LIKE.get(a[0][0]) || []) if (!S.has(d)) S.set(d, FLOOR); return [...S].map(([c, q]) => ({ c, q, i: m.code(c) })); });
      let B = [{ s: 0, h: tail, p: null, c: '', kept: true }];
      for (const S of P) { const N = new Map(); for (const b of B) for (const e of S) { const s = b.s + e.q + W * Math.max(m.after(b.h[0], b.h[1], b.h[2], e.i), here(b.p ? b.p.c : '', b.c, e.c)), h = [b.h[1], b.h[2], e.i], kept = b.kept && e === S[0], k = kept ? 'k' : h.join() + e.c, n = N.get(k); if (!n || n.s < s) N.set(k, { s, h, p: b, c: e.c, kept }); } B = [...N.values()].sort((a, b) => b.s - a.s); if (B.length > WIDTH) { const k = B.find(b => b.kept); B.length = WIDTH; if (!B.includes(k)) B.push(k); } }
      const own = B.find(b => b.kept), best = B[0]; let use = best.s > own.s + GAIN ? best : own;
      const T = []; for (let b = use; b.p; b = b.p) T.push(b.c); T.reverse();
      // A rare word is no reason to put another rare word in its place: the new reading must be one that is in common use, on more counts than the old.
      const words = (X, i, j) => { let n = 0; for (let k = i - 2; k <= j; k++) { const q = k => k < 0 ? tail[3 + k] || 0 : k < X.length ? m.code(X[k]) : 0, w = [q(k), q(k + 1), q(k + 2)]; if (k + 2 < X.length && (m.known(...w) || (k >= 0 && w[2] && here(X[k], X[k + 1], X[k + 2]) > -1.5))) n++; } return n; }, firm = (T, old, i, j) => { const a = words(T, i, j); return a >= Math.min(2, j - i + 1 + 1) && a > words(old, i, j); };
      if (use !== own) { // every single change has to earn its place
        const old = A.map(a => a[0][0]), val = X => { let h = tail, s = 0; X.forEach((c, i) => { const e = P[i].find(e => e.c === c); s += e.q + W * Math.max(m.after(h[0], h[1], h[2], e.i), here(X[i - 2] || '', X[i - 1] || '', c)); h = [h[1], h[2], e.i]; }); return s; }; let cur = val(T); for (let i = 0; i < T.length; i++) if (T[i] !== old[i]) { const X = T.slice(); let j = i; X[i] = old[i]; while (j + 1 < T.length && T[j + 1] !== old[j + 1]) { j++; X[j] = old[j]; } const v = val(X); if (cur - v < GAIN || !firm(T, old, i, j)) { for (let q = i; q <= j; q++) T[q] = old[q]; cur = v; } i = j; }
        T.forEach((c, i) => { if (c !== old[i]) made++; }); l.t = T.join('');
      }
      tail = [0, 0, 0, ...T.slice(-3).map(c => m.code(c))].slice(-3);
    }
    return made;
  }
  return { open, fix };
})();
if (typeof module !== 'undefined') module.exports = Words; else globalThis.Words = Words;
