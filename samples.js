// Built-in sample scans, drawn on a canvas: an open book held by two fingers, a two-sided invoice, and receipts on a desk.
const Samples = (() => {
  const JP = '"Noto Sans JP","Hiragino Kaku Gothic ProN","Yu Gothic","IPAGothic",sans-serif';
  const mk = (w, h, bg) => { const c = document.createElement('canvas'); c.width = w; c.height = h; const g = c.getContext('2d', { willReadFrequently: true }); if (bg) { g.fillStyle = bg; g.fillRect(0, 0, w, h); } return [c, g]; };
  const wrap = (g, t, x, y, w, lh) => { let s = ''; for (const ch of t) { if (g.measureText(s + ch).width > w && !'。、」'.includes(ch)) { g.fillText(s, x, y); s = ''; y += lh; } s += ch; } g.fillText(s, x, y); return y + lh; };
  const blobOf = c => new Promise(r => c.toBlob(r, 'image/jpeg', 0.92));

  function bookPage(n) {
    const [c, g] = mk(1000, 1400, '#f6f1e4'); g.fillStyle = '#1d1a17'; g.textBaseline = 'top';
    const P = n === 42 ? ['第三章　紙の記憶', ['紙は、書かれた文字だけでなく、使われた時間も残す。頁の端の汚れや折れた角は、読み手がどこで立ち止まったかを教えてくれる。', '本を裁断せずに写し取る方法は、この小さな記録を傷つけないために考えられた。上から静かに撮影し、曲がった頁はあとから平らに直す。', '指で押さえた跡も、中央の影も、画像の上であれば消すことができる。残るのは、もとの紙面とほとんど同じ見た目である。']]
      : ['見開きを撮るとき', ['明かりは左右から同じ強さで当てる。片側だけが明るいと、反対の頁に影が落ち、薄い文字が読みにくくなる。', '頁をめくったら、手を止めて一秒ほど待つ。動きが収まったところで撮影すれば、文字がぶれることはない。', '押さえる指は余白に置く。本文にかかった指を消しても、その下の文字までは戻らないからである。']];
    g.font = '700 46px ' + JP; g.fillText(P[0], 120, 130); g.font = '30px ' + JP; let y = 250; for (const t of P[1]) y = wrap(g, '　' + t, 120, y, 760, 54) + 14;
    if (n === 42) { g.strokeStyle = '#1d1a17'; g.lineWidth = 3; g.strokeRect(300, y + 30, 400, 210); g.beginPath(); g.moveTo(300, y + 190); g.bezierCurveTo(400, y + 90, 470, y + 150, 500, y + 200); g.bezierCurveTo(540, y + 140, 620, y + 100, 700, y + 190); g.stroke(); g.font = '24px ' + JP; g.fillText('図1　開いた本の断面', 385, y + 262); }
    g.font = '26px ' + JP; g.fillText(String(n), n % 2 ? 860 : 120, 1310); return g.getImageData(0, 0, 1000, 1400).data;
  }
  function finger(g, x, y, a, len) {
    g.save(); g.translate(x, y); g.rotate(a); g.shadowColor = 'rgba(30,15,5,.45)'; g.shadowBlur = 22; g.shadowOffsetY = 8;
    const q = g.createLinearGradient(0, -42, 0, 42); q.addColorStop(0, '#dba07d'); q.addColorStop(.45, '#efbd9b'); q.addColorStop(1, '#c4805f'); g.fillStyle = q;
    g.beginPath(); g.moveTo(-len, -48); g.lineTo(-30, -40); g.quadraticCurveTo(42, -36, 42, 0); g.quadraticCurveTo(42, 36, -30, 42); g.lineTo(-len, 50); g.fill(); g.shadowColor = 'transparent';
    g.fillStyle = '#f3cdb6'; g.beginPath(); g.ellipse(14, -2, 24, 21, 0, 0, 7); g.fill(); g.restore();
  }
  async function book() {
    const W = 2300, H = 1640, [c, g] = mk(W, H), im = g.createImageData(W, H), d = im.data, L = bookPage(42), R = bookPage(43), cx = W / 2, cy = H / 2, pw = 940, ph = 1300, cam = 2600, N = pw;
    const z = t => 150 * (Math.max(0, t) ** 3) * (1 - t ** 9) * 1.25, S = new Float32Array(N + 1); for (let i = 1; i <= N; i++) S[i] = S[i - 1] + Math.hypot(1, z(i / N) - z((i - 1) / N));
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const j = (y * W + x) * 4, left = x < cx, o = Math.abs(x - cx), t = 1 - o / pw, n = ((x * 7919 + y * 104729) % 7) - 3; let r = 44, gg = 50, b = 58;
      if (t >= 0) { const m = cam / (cam - z(t)), v = (y - cy) / m / ph + 0.5; if (v >= 0 && v < 1) { const i = Math.min(N - 1, Math.floor(t * N)), s = S[i] / S[N], u = left ? s : 1 - s, k = (Math.floor(v * 1400) * 1000 + Math.min(999, Math.floor(u * 1000))) * 4, sl = z(t + .002) - z(t - .002), sh = (0.97 - Math.max(0, -sl) * 0.05 + Math.min(0, sl) * 0.004 - (left ? 0.02 : 0)) * (0.9 + 0.1 * (1 - Math.abs(y - cy) / H)) * (o < 26 ? 0.62 + o / 70 : 1), Q = left ? L : R; r = Q[k] * sh; gg = Q[k + 1] * sh; b = Q[k + 2] * sh; } }
      d[j] = r + n; d[j + 1] = gg + n; d[j + 2] = b + n; d[j + 3] = 255;
    }
    g.putImageData(im, 0, 0); finger(g, 262, 1010, 0.1, 420); finger(g, W - 262, 930, Math.PI - 0.12, 420); return blobOf(c);
  }
  function invoice() {
    const [c, g] = mk(1240, 1754, '#fff'); g.fillStyle = '#16191d'; g.textBaseline = 'top'; g.font = '700 64px ' + JP; g.fillText('請求書', 520, 120);
    g.font = '30px ' + JP; g.fillText('発行日　2026年11月20日', 780, 240); g.fillText('請求番号　S-20261', 780, 290); g.font = '36px ' + JP; g.fillText('みなと文具店　御中', 110, 330);
    g.font = '30px ' + JP; g.fillText('下記のとおりご請求申し上げます。', 110, 420); g.font = '700 44px ' + JP; g.fillText('合計金額　48,400円', 110, 500);
    const rows = [['品名', '数量', '単価', '金額'], ['コピー用紙', '20', '600', '12,000'], ['ファイル', '50', '280', '14,000'], ['製本テープ', '30', '600', '18,000'], ['消費税', '', '', '4,400']]; g.font = '30px ' + JP;
    rows.forEach((r, i) => { const y = 640 + i * 80; g.fillStyle = i ? '#fff' : '#e3e8ee'; g.fillRect(110, y, 1020, 80); g.strokeStyle = '#6a7480'; g.lineWidth = 2; g.strokeRect(110, y, 1020, 80); g.fillStyle = '#16191d'; [130, 600, 760, 940].forEach((x, k) => g.fillText(r[k], x, y + 24)); });
    g.font = '28px ' + JP; g.fillText('お支払期限　2026年12月31日', 110, 1120); g.fillStyle = '#c9352b'; g.strokeStyle = '#c9352b'; g.lineWidth = 6; g.strokeRect(960, 370, 130, 130); g.font = '700 40px ' + JP; g.fillText('見本', 985, 412); return c;
  }
  async function front() { const p = invoice(), [c, g] = mk(1340, 1850, '#fff'); g.translate(670, 925); g.rotate(Math.PI + 0.055); g.drawImage(p, -620, -877); return blobOf(c); }
  async function back() { const p = invoice(), [c, g] = mk(1340, 1850, '#fdfdfb'); g.save(); g.translate(1290, 48); g.scale(-1, 1); g.globalAlpha = 0.13; g.filter = 'blur(3px)'; g.drawImage(p, 0, 0); g.restore(); g.fillStyle = '#bbb'; g.fillRect(420, 900, 3, 3); return blobOf(c); }
  // Code 39 bars for the receipt.
  function code39(g, text, x, y, h, n) { const T = { '0': 'nnnwwnwnn', '1': 'wnnwnnnnw', '2': 'nnwwnnnnw', '3': 'wnwwnnnnn', '4': 'nnnwwnnnw', '5': 'wnnwwnnnn', '6': 'nnwwwnnnn', '7': 'nnnwnnwnw', '8': 'wnnwnnwnn', '9': 'nnwwnnwnn', R: 'wnnnnnwwn', '*': 'nwnnwnwnn' }; for (const ch of '*' + text + '*') { [...T[ch]].forEach((q, i) => { const w = q === 'w' ? n * 2.5 : n; if (i % 2 === 0) g.fillRect(x, y, w, h); x += w; }); x += n; } }
  async function receipts() {
    const [c, g] = mk(2000, 1500, '#5b4636'); for (let i = 0; i < 260; i++) { g.fillStyle = i % 2 ? 'rgba(0,0,0,.05)' : 'rgba(255,220,180,.04)'; g.fillRect(0, i * 6, 2000, 3); }
    const slip = (x, y, a, w, h, f) => { g.save(); g.translate(x, y); g.rotate(a); g.shadowColor = 'rgba(0,0,0,.4)'; g.shadowBlur = 14; g.shadowOffsetY = 6; g.fillStyle = '#fbfaf6'; g.fillRect(-w / 2, -h / 2, w, h); g.shadowColor = 'transparent'; g.translate(-w / 2, -h / 2); g.fillStyle = '#1b1b1b'; g.textBaseline = 'top'; f(); g.restore(); };
    const receipt = (shop, date, items, sum, code) => () => { g.font = '700 38px ' + JP; g.fillText(shop, 40, 40); g.font = '26px ' + JP; g.fillText('領収書', 40, 104); g.fillText(date, 40, 146); let y = 220; for (const [a, b] of items) { g.fillText(a, 40, y); g.fillText(b, 330, y); y += 48; } g.fillRect(40, y + 6, 380, 2); g.font = '700 34px ' + JP; g.fillText('合計', 40, y + 28); g.fillText(sum, 300, y + 28); if (code) code39(g, code, 40, y + 110, 80, 3.2); };
    slip(420, 720, -0.12, 460, 1000, receipt('喫茶こもれび', '2026年12月3日', [['コーヒー', '480円'], ['サンドイッチ', '720円'], ['プリン', '420円']], '1,620円', 'R1203'));
    slip(1050, 640, 0.07, 460, 860, receipt('山手書房', '2026年12月8日', [['文庫本', '880円'], ['しおり', '220円']], '1,100円', 'R1208'));
    const card = (n, r, m) => () => { g.fillStyle = '#0c4a6e'; g.fillRect(0, 0, 20, 310); g.fillStyle = '#1b1b1b'; g.font = '700 44px ' + JP; g.fillText(n, 70, 96); g.font = '24px ' + JP; g.fillText(r, 70, 48); g.fillText(m, 70, 210); };
    slip(1640, 420, 0.2, 520, 310, card('青木　遥', '株式会社みなと文具　営業部', '電話 03-5550-0142')); slip(1620, 1060, -0.16, 520, 310, card('森田　航', 'もりた製本所　代表', '電話 03-5550-0178')); return blobOf(c);
  }
  return { book, front, back, receipts };
})();
if (typeof module !== 'undefined') module.exports = Samples;
