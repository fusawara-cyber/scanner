// The computer's side: the phone's camera picture, turned upright, and beside it every page the phone has finished, ready to save.
{
const $ = i => document.getElementById(i), v = $('video'); let code = '', link = null, view = null, flash = null;
try { code = Beam.tidy(localStorage.scanLink); } catch {}
const say = (t, c = '') => { $('state').textContent = t; $('state').className = c; };
const TEXT = { relay: '中継サーバーにつながりません。つなぎ直しています', linking: 'iPhoneとつないでいます', live: 'つながっています', found: 'iPhoneが見つかりました。つないでいます', quiet: 'iPhoneを待っています。スキャナーを開いてもつながらなければ、スキャナーのカメラを下のQRコードに向けてください', dark: 'つながりましたが、映像がまだ届いていません。送り方を変えて試しています', stopped: 'iPhoneとの通信が終わりました。iPhoneでスキャナーアプリを開くとまたつながります', lost: '通信が切れました。つなぎ直しています', fail: 'iPhoneは見つかりましたが、直接つながりません。下の「つながらないとき」を見てください' };
const step = (k, on = true) => document.querySelector(`#steps [data-k=${k}]`).classList.toggle('ok', on);
let eye = 0; // Connected but black: say so and ask the phone to send it another way.
function watch() { clearInterval(eye); let was = v.currentTime, n = 0; eye = setInterval(() => { if (v.hidden) return clearInterval(eye); if (v.videoWidth && v.currentTime > was) { step('film'); say(TEXT.live, 'live'); return clearInterval(eye); } was = v.currentTime; if (++n === 7) { say(TEXT.dark); link.dark(); clearInterval(eye); } else v.play().catch(() => {}); }, 1000); }
let on = false, look = null; // joined; the page being looked at in place of the camera
function show(v2) { if (v2 !== undefined) on = v2; if (!on) { v.srcObject = null; view = null; flash = null; $('n').textContent = ''; } paint(); }
function paint() {
  const cam = on && !!view?.cam, p = look && have.get(look), pic = !!p?.img; if (pic) { const u = urlOf(p.img); if ($('page').src !== u) $('page').src = u; }
  $('page').hidden = !pic; $('back').hidden = !pic; $('back').textContent = cam ? 'カメラの画面に戻る' : '閉じる'; const film = cam && !pic; v.hidden = $('turn').hidden = !film; $('full').hidden = !on && !pic; $('pair').hidden = on || pic; $('idle').hidden = !on || cam || pic;
  if (!film) { $('cue').hidden = true; $('aim').replaceChildren(); $('aim').classList.remove('on'); } else if (v.srcObject !== v.was) { v.srcObject = v.was; v.play().catch(() => {}); }
}
$('back').onclick = () => { look = null; draw(); list(); };
// The phone often looks at the book from its side. Turn the picture so that the book stands upright: as the last page read tells; before that, as it was last time.
let angle = 0, fix = null, side = 0, since = 0, past = {}; try { past = JSON.parse(localStorage.scanTurn || '{}'); } catch {}
const keep = () => { past[side] = angle; try { localStorage.scanTurn = JSON.stringify(past); } catch {} };
function upright() {
  if (view) {
    // The layout has to hold for a moment: while a page turns, anything may be seen.
    if ((view.l === 0 || view.l === 1) && view.l !== side) { since ||= performance.now(); if (performance.now() - since > 1200 || view.first) { side = view.l; since = 0; fix = null; } } else since = 0;
    const read = [0, 90, 180, 270].includes(view.r) && view.r % 180 === side * 90, was = angle; angle = fix ?? (read ? view.r : past[side] ?? side * 90); if (read && fix === null && past[side] !== angle) keep(); if (was !== angle) $('aim').replaceChildren();
  }
  const m = document.querySelector('main'), f = $('film').style, w = m.clientWidth, h = m.clientHeight, s = angle % 180 !== 0; f.width = (s ? h : w) + 'px'; f.height = (s ? w : h) + 'px'; f.transform = `translate(-50%,-50%) rotate(${angle}deg)`;
}
$('turn').onclick = () => { fix = (angle + 90) % 360; angle = fix; keep(); draw(); };
function draw() {
  const was = !v.hidden; paint(); upright(); if (!view) return; if (!was && !v.hidden) { v.play().catch(() => {}); watch(); } if (v.hidden) { flash = view.s ?? flash; $('n').textContent = view.n || ''; return; } const W = v.videoWidth, H = v.videoHeight, L = Array.isArray(view.a) ? view.a : []; $('cue').hidden = !view.c; $('cue').firstChild.textContent = view.c || ''; $('n').textContent = view.n || '';
  if (flash !== null && view.s !== flash) { $('flash').className = ''; void $('flash').offsetWidth; $('flash').className = 'on'; } flash = view.s;
  if (W) { const z = Math.max(W / v.clientWidth, H / v.clientHeight); $('aim').setAttribute('viewBox', `0 0 ${W} ${H}`); $('aim').innerHTML = Beam.frames(L.map(([n, mute, q]) => ({ n: +n || 1, mute, q })), W, H, z, angle); } $('aim').classList.toggle('on', !!L.length); $('aim').classList.toggle('old', !!view.o);
}
v.onresize = draw; addEventListener('resize', draw);
function start(fresh) {
  if (fresh || !code) { code = Beam.newCode(); } try { localStorage.scanLink = code; } catch {} link?.close(); show(false); $('code').textContent = code.match(/.{4}/g).join('-');
  const q = qrcode(0, 'M'); q.addData(new URL('./?v=16#pair=' + code, location.href.split('#')[0]).href); q.make(); $('qr').innerHTML = q.createSvgTag({ cellSize: 4, margin: 0, scalable: true, alt: 'iPhoneで読むQRコード' }); say('iPhoneを待っています');
  link = Beam.viewer(code, { state(s) { say(TEXT[s], s === 'live' ? 'live' : ''); $('help').hidden = s !== 'fail'; if (s !== 'live') { step('live', false); step('film', false); } if (s === 'found' || s === 'linking' || s === 'live') step('found'); if (s === 'quiet' || s === 'stopped') step('found', false); if (s === 'live') { step('live'); show(true); watch(); } else if (s !== 'linking' && s !== 'found') show(false); }, stream(s) { v.was = s; if (!v.hidden) v.srcObject = s; }, box(ch) { join(ch); }, view(m) { const c = view?.cam; m.first = !view; view = m; draw(); if (c !== m.cam) list(); }, relay(ok) { step('relay', ok); if (ok && $('state').textContent !== TEXT.relay && $('state').textContent !== '準備しています') return; say(ok ? 'iPhoneを待っています' : TEXT.relay); } });
}

/* ---------- pages from the phone ---------- */
// have: every page kept here. D: the phone's documents as last told. left: pages the phone no longer has because it was emptied; they stay until removed here.
const have = new Map(), urls = new Map(), urlOf = b => { if (!urls.has(b)) urls.set(b, URL.createObjectURL(b)); return urls.get(b); }; let D = [], left = [], batch = '', box = null, asked = null, late = 0;
const db = new Promise(r => { try { const q = indexedDB.open('scanner-mac', 1); q.onupgradeneeded = () => { q.result.createObjectStore('page'); q.result.createObjectStore('state'); }; q.onsuccess = () => r(q.result); q.onerror = () => r(null); } catch { r(null); } });
const put = async (s, k, x) => { const d = await db; if (d) try { const o = d.transaction(s, 'readwrite').objectStore(s); x === undefined ? o.delete(k) : o.put(x, k); } catch {} };
const ids = L => L.flatMap(d => d.p.map(p => p[0]));
const loaded = (async () => { const d = await db; if (!d) return; await new Promise(r => { const t = d.transaction(['page', 'state']), a = t.objectStore('page').getAllKeys(), b = t.objectStore('page').getAll(), c = t.objectStore('state').get('lists'); t.oncomplete = () => { a.result.forEach((k, i) => have.set(k, b.result[i])); ({ D = [], left = [], batch = '' } = c.result || {}); r(); }; t.onerror = t.onabort = () => r(); }); list(); })();
const sweep = () => { const L = new Set([...ids(D), ...ids(left)]); for (const [k, p] of have) if (!L.has(k)) { have.delete(k); put('page', k); const u = urls.get(p.img); if (u) { URL.revokeObjectURL(u); urls.delete(p.img); } } if (look && !have.has(look)) look = null; put('state', 'lists', { D, left, batch }); };
// The phone tells what it holds; ask for one missing piece at a time, pictures before texts. After a break only the rest is fetched.
async function join(ch) {
  await loaded; box = ch; asked = null; let head = null, got = [], n = 0;
  ch.onmessage = e => {
    if (typeof e.data !== 'string') { if (!head) return; got.push(e.data); n += e.data.byteLength; late = performance.now(); if (n >= head.n) { const h = head; head = null; finish(h, got); } return; }
    let m; try { m = JSON.parse(e.data); } catch { return; }
    if (m.k === 'list' && Array.isArray(m.D)) { const now = new Set(ids(m.D)), was = ids(D).filter(i => have.get(i)?.img); if (m.batch !== batch && was.length && !was.some(i => now.has(i))) left.push(...D.map(d => ({ ...d, p: d.p.filter(p => have.get(p[0])?.img) })).filter(d => d.p.length)); D = m.D; batch = m.batch; left = left.map(d => ({ ...d, p: d.p.filter(p => !now.has(p[0])) })).filter(d => d.p.length); sweep(); list(); next(); }
    else if (m.k === 'file') { head = m; got = []; n = 0; if (!m.n) { head = null; finish(m, []); } } else if (m.k === 'none') { asked = null; skip.add(m.id + m.kind + m.v); next(); }
  };
  ch.onclose = () => { if (box === ch) { box = null; asked = null; list(); } }; if (ch.readyState === 'open') next();
}
const skip = new Set(); // the phone changed its mind meanwhile; a new list is on its way
function next() {
  if (!box || box.readyState !== 'open' || asked) return; const P = D.flatMap(d => d.p), need = (kind, i, f) => { const p = P.find(p => p[i] && have.get(p[0])?.[f] !== p[i] && !skip.has(p[0] + kind + p[i])); return p && { k: 'want', id: p[0], kind, v: p[i] }; };
  asked = need('img', 1, 'iv') || need('ocr', 2, 'ov'); if (asked) { late = performance.now(); box.send(JSON.stringify(asked)); }
}
setInterval(() => { if (asked && performance.now() - late > 20000) { asked = null; next(); } }, 5000);
async function finish(h, parts) {
  try { const b = new Blob(parts, { type: h.kind === 'img' ? 'image/jpeg' : 'application/json' }), p = { ...have.get(h.id) }; if (h.kind === 'img') { p.img = b; p.iv = h.v; } else { p.ocr = JSON.parse(await b.text()); p.ov = h.v; } if (ids(D).includes(h.id)) { have.set(h.id, p); put('page', h.id, p); } } catch { skip.add(h.id + h.kind + h.v); }
  if (asked?.id === h.id && asked.kind === h.kind) asked = null; list(); if (look === h.id) paint(); next();
}
const el = (t, p = {}, ...k) => { const e = document.createElement(t); for (const a in p) a in e ? e[a] = p[a] : e.setAttribute(a, p[a]); e.append(...k); return e; };
function list() {
  const all = ids(D), here = all.filter(i => have.get(i)?.img).length; $('side').hidden = !all.length && !left.length; $('sum').textContent = here < all.length ? `届いたページ ${here} / ${all.length}` : `届いたページ ${here || ""}`;
  const cards = (L, old) => L.map(d => { const ready = d.p.every(p => have.get(p[0])?.img), read = d.p.every(p => have.get(p[0])?.ocr); return el('div', { className: 'doc' }, el('p', { textContent: d.n + (old ? '（iPhoneからは消えています）' : '') }), ready ? '' : el('p', { textContent: '受け取っています' }), !ready || read ? '' : el('p', { textContent: old ? '文字の読み取りは途中までです' : !box ? '文字は途中までです。iPhoneとつながると続きが届きます' : view?.cam ? '文字は、iPhoneで撮影を終えると順番に届きます' : 'iPhoneで文字を読み取っています' }),
    el('div', { className: 'r' }, el('button', { className: 'go', textContent: 'PDFで保存', disabled: !ready, onclick: () => save(d, 'pdf') }), el('button', { textContent: 'Wordで保存', disabled: !d.p.some(p => have.get(p[0])?.ocr?.text), onclick: () => save(d, 'docx') }), ...(old ? [el('button', { textContent: '消す', onclick: () => { if (confirm(`「${d.n}」をこのパソコンから消しますか？`)) { left = left.filter(x => x !== d); sweep(); draw(); list(); } } })] : [])),
    el('div', { className: 'g' }, ...d.p.map((p, i) => { const h = have.get(p[0]); return el('button', { 'aria-label': `${i + 1}ページ目を大きく見る`, 'aria-current': look === p[0], disabled: !h?.img, onclick: () => { look = look === p[0] ? null : p[0]; draw(); list(); } }, h?.img ? el('img', { src: urlOf(h.img), alt: '', loading: 'lazy' }) : el('i'), `${i + 1}${p[3] ? '　p.' + p[3] : ''}`); }))); });
  const y = $('side').scrollTop, end = y + $('side').clientHeight > $('side').scrollHeight - 40; $('docs').replaceChildren(...cards(D), ...cards(left, true)); $('side').scrollTop = end && !left.length ? 1e9 : y;
}
async function save(d, f) {
  const P = d.p.map(p => ({ m: p, h: have.get(p[0]) })), b = f === 'pdf' ? Export.pdf(await Promise.all(P.map(async ({ m, h }) => ({ jpg: new Uint8Array(await h.img.arrayBuffer()), w: m[4], h: m[5], ocr: h.ocr, size: m[6] }))), d.n) : await Export.docx(P.map(({ h }) => h?.ocr?.text || '')), u = URL.createObjectURL(b);
  el('a', { href: u, download: d.n + '.' + f }).click(); setTimeout(() => URL.revokeObjectURL(u), 60000);
}

if (Beam.can) start(); else { $('pair').textContent = 'このブラウザでは使えません。最新のSafariかChromeで開いてください。'; say(''); }
$('renew').onclick = $('renew2').onclick = () => start(true); addEventListener('keydown', e => { if (e.key === 'Escape' && look) $('back').click(); }); $('full').onclick = () => document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen?.();
document.addEventListener('visibilitychange', () => { if (!document.hidden) link?.wake(); }); addEventListener('online', () => link?.wake()); addEventListener('pageshow', e => e.persisted && link?.wake());
}
