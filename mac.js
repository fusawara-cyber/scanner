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
  const cam = on && !!view?.cam, pic = !!(look && have.get(look)?.img); $('edit').hidden = !pic; if (pic) desk();
  $('back').hidden = !pic; $('back').textContent = cam ? 'カメラの画面に戻る' : '閉じる'; const film = cam && !pic; v.hidden = $('turn').hidden = !film; $('full').hidden = !on && !pic; $('pair').hidden = on || pic; $('idle').hidden = !on || cam || pic;
  if (!film) { $('cue').hidden = true; $('aim').replaceChildren(); $('aim').classList.remove('on'); } else if (v.srcObject !== v.was) { v.srcObject = v.was; v.play().catch(() => {}); }
}
$('back').onclick = () => { uncut(); look = null; draw(); list(); };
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
  const q = qrcode(0, 'M'); q.addData(new URL('./?v=24#pair=' + code, location.href.split('#')[0]).href); q.make(); $('qr').innerHTML = q.createSvgTag({ cellSize: 4, margin: 0, scalable: true, alt: 'iPhoneで読むQRコード' }); say('iPhoneを待っています');
  link = Beam.viewer(code, { state(s) { say(TEXT[s], s === 'live' ? 'live' : ''); $('help').hidden = s !== 'fail'; if (s !== 'live') { step('live', false); step('film', false); } if (s === 'found' || s === 'linking' || s === 'live') step('found'); if (s === 'quiet' || s === 'stopped') step('found', false); if (s === 'live') { step('live'); show(true); watch(); } else if (s !== 'linking' && s !== 'found') show(false); }, stream(s) { v.was = s; if (!v.hidden) v.srcObject = s; }, box(ch) { join(ch); }, view(m) { const c = view?.cam; m.first = !view; view = m; draw(); if (c !== m.cam) list(); }, relay(ok) { step('relay', ok); if (ok && $('state').textContent !== TEXT.relay && $('state').textContent !== '準備しています') return; say(ok ? 'iPhoneを待っています' : TEXT.relay); } });
}

/* ---------- pages from the phone ---------- */
// have: every page kept here. D: the phone's documents as last told. left: pages the phone no longer has because it was emptied; they stay until removed here.
const have = new Map(), urls = new Map(), urlOf = b => { if (!urls.has(b)) urls.set(b, URL.createObjectURL(b)); return urls.get(b); }; let D = [], left = [], batch = '', box = null, asked = null, late = 0;
const db = new Promise(r => { try { const q = indexedDB.open('scanner-mac', 1); q.onupgradeneeded = () => { q.result.createObjectStore('page'); q.result.createObjectStore('state'); }; q.onsuccess = () => r(q.result); q.onerror = () => r(null); } catch { r(null); } });
const put = async (s, k, x) => { const d = await db; if (d) try { const o = d.transaction(s, 'readwrite').objectStore(s); x === undefined ? o.delete(k) : o.put(x, k); } catch {} };
const ids = L => L.flatMap(d => d.p.map(p => p[0]));
const loaded = (async () => { const d = await db; if (!d) return; await new Promise(r => { const t = d.transaction(['page', 'state']), a = t.objectStore('page').getAllKeys(), b = t.objectStore('page').getAll(), c = t.objectStore('state').get('lists'), f = t.objectStore('state').get('edits'), g = t.objectStore('state').get('arr'); t.oncomplete = () => { a.result.forEach((k, i) => have.set(k, b.result[i])); ({ D = [], left = [], batch = '' } = c.result || {}); (f.result || []).forEach(([id, e]) => E.set(id, e)); arr = g.result || []; r(); }; t.onerror = t.onabort = () => r(); }); list(); })();
const sweep = () => { const L = new Set([...ids(D), ...ids(left)]); for (const [k, p] of have) if (!L.has(k)) { have.delete(k); put('page', k); const u = urls.get(p.img); if (u) { URL.revokeObjectURL(u); urls.delete(p.img); } } if (look && !have.has(look)) look = null; put('state', 'lists', { D, left, batch }); let n = 0; for (const k of E.keys()) if (!L.has(k)) { E.delete(k); n++; } if (n) keepE(); };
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
  if (asked?.id === h.id && asked.kind === h.kind) asked = null; list(); if (look === h.id) { shown = null; paint(); } next();
}
const el = (t, p = {}, ...k) => { const e = document.createElement(t); for (const a in p) a in e ? e[a] = p[a] : e.setAttribute(a, p[a]); e.append(...k); return e; };
/* ---------- light editing ---------- */
// The phone's pages are never touched. E: what was changed here, page by page: { iv, ops, img, w, h, text, no, off }. arr: the order and the name given to a document here.
const E = new Map(); let arr = [], shown = null, typing = null; const undos = [], keepE = () => put('state', 'edits', [...E]), keepA = () => put('state', 'arr', arr);
const mark = id => { undos.push({ id, e: E.get(id), arr }); if (undos.length > 60) undos.shift(); typing = null; };
const change = (id, c) => { E.set(id, { ...E.get(id), ...c }); keepE(); };
const every = () => [...D, ...left], docOf = id => every().find(d => d.p.some(p => p[0] === id));
const recOf = d => arr.find(r => d.p.filter(p => r.ids.includes(p[0])).length * 2 >= Math.min(d.p.length, r.ids.length) && d.p.some(p => r.ids.includes(p[0]))), nameOf = d => recOf(d)?.name || d.n;
// Pages in the order chosen here; those that arrived later follow the page they follow on the phone.
function order(d) {
  const r = recOf(d); if (!r) return d.p; const M = new Map(d.p.map(p => [p[0], p])), L = r.ids.filter(i => M.has(i)).map(i => M.get(i)); d.p.forEach((p, i) => { if (!r.ids.includes(p[0])) L.splice(i ? L.indexOf(d.p[i - 1]) + 1 : 0, 0, p); }); return L;
}
function arrange(d, c) { const r = recOf(d); arr = [...arr.filter(x => x !== r), { ids: order(d).map(p => p[0]), name: r?.name, ...c }]; keepA(); }
function shift(id, to) { const d = docOf(id); if (!d) return; const L = order(d).map(p => p[0]), i = L.indexOf(id); if (to < 0 || to >= L.length || to === i) return; mark(id); L.splice(i, 1); L.splice(to, 0, id); arrange(d, { ids: L }); after(); }
const SIDE = { 90: (x, y, w, h) => [h - y, x], 270: (x, y, w) => [y, w - x] };
// A page as it stands after the changes, ready to be shown or saved.
function pageOf(m) {
  const h = have.get(m[0]) || {}, e = E.get(m[0]) || {}, geo = e.img && e.iv === h.iv, p = { id: m[0], img: geo ? e.img : h.img, w: geo ? e.w : m[4], h: geo ? e.h : m[5], size: m[6], off: !!e.off, no: e.no ?? (m[3] || ''), ocr: null }; if (!h.ocr) return p;
  let L = h.ocr.lines, w = m[4], ht = m[5]; const text = e.text ?? h.ocr.text ?? ''; if (L && e.text !== undefined && e.text !== h.ocr.text) L = OCR.spread(L, text);
  if (L) { const q = h.ocr.w ? w / h.ocr.w : 1; L = L.map(l => ({ ...l, b: l.b.map(v => v * q) })); }
  if (geo) for (const o of e.ops) if (o[0] === 'turn') { const f = SIDE[o[1]]; L = L?.map(l => { const a = f(l.b[0], l.b[1], w, ht), b = f(l.b[2], l.b[3], w, ht); return { ...l, b: [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])] }; }); [w, ht] = [ht, w]; }
    else { const [, x0, y0, x1, y1] = o; L = L?.filter(l => { const x = (l.b[0] + l.b[2]) / 2, y = (l.b[1] + l.b[3]) / 2; return x > x0 && x < x1 && y > y0 && y < y1; }).map(l => ({ ...l, b: [l.b[0] - x0, l.b[1] - y0, l.b[2] - x0, l.b[3] - y0] })); w = x1 - x0; ht = y1 - y0; }
  p.ocr = { text, lines: L || null, w }; return p;
}
const entry = id => docOf(id)?.p.find(p => p[0] === id);
// Every change to the picture starts again from the picture the phone sent, so nothing wears off.
let busy = Promise.resolve(); const reshape = (id, op) => { busy = busy.then(async () => {
  const h = have.get(id), e = E.get(id) || {}; if (!h?.img) return; const iv = h.iv, ops = [...(e.iv === iv && e.ops || []), op], bm = await createImageBitmap(h.img); let c = el('canvas', { width: bm.width, height: bm.height }); c.getContext('2d').drawImage(bm, 0, 0); bm.close();
  for (const o of ops) { const n = el('canvas'), g = () => n.getContext('2d'); if (o[0] === 'turn') { n.width = c.height; n.height = c.width; const x = g(); x.translate(n.width / 2, n.height / 2); x.rotate(o[1] * Math.PI / 180); x.drawImage(c, -c.width / 2, -c.height / 2); } else { n.width = o[3] - o[1]; n.height = o[4] - o[2]; g().drawImage(c, -o[1], -o[2]); } c = n; }
  const img = await new Promise(r => c.toBlob(r, 'image/jpeg', .92)); if (!img || have.get(id)?.iv !== iv) return; mark(id); change(id, { iv, ops, img, w: c.width, h: c.height }); after();
}).catch(e => { console.error(e); say('編集できませんでした'); }); return busy; };
function after() { shown = null; paint(); list(); }
function desk() {
  const m = entry(look); if (!m) return; const p = pageOf(m), L = order(docOf(look)), i = L.indexOf(m), u = urlOf(p.img); if ($('page').src !== u) $('page').src = u;
  $('edit').classList.toggle('gone', p.off); $('del').textContent = p.off ? '削除をやめる' : '削除'; $('undo').disabled = !undos.length; $('prev').disabled = !i; $('next').disabled = i === L.length - 1; $('pos').textContent = `${i + 1} / ${L.length}ページ目`;
  if (shown !== look) { shown = look; const t = $('txt'); $('no').value = String(p.no).replace('?', ''); if (t.value !== (p.ocr?.text || '') || t.disabled) t.value = p.ocr?.text || ''; t.disabled = !p.ocr; t.placeholder = p.ocr ? '文字はありません' : '文字はまだ届いていません'; } spot();
}
// Where the picture really lies inside its frame.
const fit = () => { const f = $('page'), W = f.naturalWidth || 1, H = f.naturalHeight || 1, k = Math.min(f.clientWidth / W, f.clientHeight / H); return { k, W, H, x: f.offsetLeft + (f.clientWidth - W * k) / 2, y: f.offsetTop + (f.clientHeight - H * k) / 2 }; };
// The paragraph being edited is marked in the picture.
function spot() {
  const s = $('spot'), t = $('txt'); s.replaceChildren(); if (document.activeElement !== t || !look || !$('cut').hidden) return; const p = pageOf(entry(look)), L = p.ocr?.lines; if (!L) return; const G = []; L.forEach((l, i) => { if (i && l.p !== undefined && l.p === L[i - 1].p) G[G.length - 1].push(l); else G.push([l]); }); if (G.length !== t.value.split('\n').length) return;
  const f = fit(); s.setAttribute('viewBox', `0 0 ${p.w} ${p.h}`); Object.assign(s.style, { left: f.x + 'px', top: f.y + 'px', width: f.W * f.k + 'px', height: f.H * f.k + 'px' }); s.innerHTML = G[t.value.slice(0, t.selectionStart).split('\n').length - 1].map(({ b }) => `<rect x="${b[0]}" y="${b[1]}" width="${b[2] - b[0]}" height="${b[3] - b[1]}"/>`).join('');
}
document.addEventListener('selectionchange', () => look && spot()); $('page').onload = spot; addEventListener('resize', spot); $('txt').onblur = () => { typing = null; spot(); };
$('txt').oninput = e => { if (!look) return; if (typing !== look) { mark(look); typing = look; $('undo').disabled = false; } change(look, { text: e.target.value }); };
$('no').onchange = e => { const n = parseInt(e.target.value.normalize('NFKC'), 10); mark(look); change(look, { no: n > 0 ? String(n) : '' }); after(); };
$('del').onclick = () => { const id = look, L = order(docOf(id)), i = L.findIndex(p => p[0] === id), off = !E.get(id)?.off; mark(id); change(id, { off }); if (off) look = ([...L.slice(i + 1), ...L.slice(0, i).reverse()].find(p => !E.get(p[0])?.off && have.get(p[0])?.img) || L[i])[0]; after(); };
const undo = () => { const u = undos.pop(); if (!u) return; if (u.e) E.set(u.id, u.e); else E.delete(u.id); arr = u.arr; keepE(); keepA(); typing = null; if (have.has(u.id)) look = u.id; after(); }; $('undo').onclick = undo;
$('left').onclick = () => reshape(look, ['turn', 270]); $('right').onclick = () => reshape(look, ['turn', 90]);
$('prev').onclick = () => shift(look, order(docOf(look)).findIndex(p => p[0] === look) - 1); $('next').onclick = () => shift(look, order(docOf(look)).findIndex(p => p[0] === look) + 1);
// Cutting: draw a frame on the picture, then agree.
let frame = null, cutting = false; function uncut() { cutting = false; frame = null; $('pic').classList.remove('cutting'); $('cut').hidden = $('ask').hidden = true; }
$('crop').onclick = () => { if (cutting) return uncut(); cutting = true; $('pic').classList.add('cutting'); $('ask').hidden = false; $('cutok').disabled = true; $('cutok').textContent = '残したい範囲を画像の上で囲んでください'; $('spot').replaceChildren(); };
$('pic').onpointerdown = e => { if (!cutting || e.target.closest('#ask')) return; e.preventDefault(); $('pic').setPointerCapture(e.pointerId); const r = $('pic').getBoundingClientRect(), f = fit(), at = e => [Math.max(0, Math.min(f.W, (e.clientX - r.left - f.x) / f.k)), Math.max(0, Math.min(f.H, (e.clientY - r.top - f.y) / f.k))], a = at(e);
  $('pic').onpointermove = e => { const b = at(e); frame = [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])].map(Math.round); Object.assign($('cut').style, { left: f.x + frame[0] * f.k + 'px', top: f.y + frame[1] * f.k + 'px', width: (frame[2] - frame[0]) * f.k + 'px', height: (frame[3] - frame[1]) * f.k + 'px' }); $('cut').hidden = false; const ok = frame[2] - frame[0] > 40 && frame[3] - frame[1] > 40; $('cutok').disabled = !ok; $('cutok').textContent = ok ? 'この範囲で切り取る' : 'もう少し広く囲んでください'; }; $('pic').onpointerup = $('pic').onpointercancel = () => { $('pic').onpointermove = null; }; };
$('cutno').onclick = uncut; $('cutok').onclick = () => { const f = frame; uncut(); if (f) reshape(look, ['cut', ...f]); };
const open = id => { uncut(); typing = null; look = look === id ? null : id; draw(); list(); };
addEventListener('keydown', e => { if (!look || /INPUT|TEXTAREA/.test(e.target.tagName)) return; if ((e.metaKey || e.ctrlKey) && e.key === 'z') { e.preventDefault(); return undo(); } const d = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[e.key]; if (!d || e.metaKey || e.ctrlKey) return; const L = order(docOf(look)), p = L[L.findIndex(p => p[0] === look) + d]; if (p && have.get(p[0])?.img) { e.preventDefault(); open(p[0]); } });

let dragged = null, missed = false;
function list() {
  const all = ids(D), here = all.filter(i => have.get(i)?.img).length; $('side').hidden = !all.length && !left.length; $('sum').textContent = here < all.length ? `届いたページ ${here} / ${all.length}` : `届いたページ ${here || ""}`; missed = !!document.activeElement?.matches?.('#docs input'); if (missed) return; // a name is being typed
  const cards = (L, old) => L.map(d => { const P = order(d).map(m => ({ m, ...pageOf(m) })), use = P.filter(p => !p.off), ready = P.every(p => p.img), read = P.every(p => p.ocr); return el('div', { className: 'doc' }, el('input', { value: nameOf(d), 'aria-label': 'ファイル名', onchange: e => { mark(d.p[0][0]); arrange(d, { name: e.target.value.trim().replace(/[\\/:*?"<>|]/g, ' ') || undefined }); }, onblur: () => { if (missed) setTimeout(list, 500); }, onkeydown: e => { if (e.key === 'Enter') e.target.blur(); } }), old ? el('p', { textContent: 'iPhoneからは消えています' }) : '', ready ? '' : el('p', { textContent: '受け取っています' }), !ready || read ? '' : el('p', { textContent: old ? '文字の読み取りは途中までです' : !box ? '文字は途中までです。iPhoneとつながると続きが届きます' : view?.cam ? '文字は、iPhoneで撮影を終えると順番に届きます' : 'iPhoneで文字を読み取っています' }),
    el('div', { className: 'r' }, el('button', { className: 'go', textContent: 'PDFで保存', disabled: !ready || !use.length, onclick: () => save(d, 'pdf') }), el('button', { textContent: 'Wordで保存', disabled: !use.some(p => p.ocr?.text), onclick: () => save(d, 'docx') }), ...(old ? [el('button', { textContent: '消す', onclick: () => { if (confirm(`「${nameOf(d)}」をこのパソコンから消しますか？`)) { left = left.filter(x => x !== d); sweep(); draw(); list(); } } })] : [])),
    el('div', { className: 'g' }, ...P.map((p, i) => el('button', { className: p.off ? 'gone' : '', 'aria-label': `${i + 1}ページ目を編集${p.off ? '（削除中）' : ''}`, 'aria-current': look === p.id, disabled: !p.img, draggable: !!p.img, onclick: () => open(p.id),
      ondragstart: e => { dragged = p.id; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', ''); }, ondragend: () => { dragged = null; }, ondragover: e => { if (dragged && dragged !== p.id && docOf(dragged) === d) { e.preventDefault(); e.currentTarget.classList.add('over'); } }, ondragleave: e => e.currentTarget.classList.remove('over'), ondrop: e => { e.preventDefault(); if (dragged && docOf(dragged) === d) shift(dragged, i); } }, p.img ? el('img', { src: urlOf(p.img), alt: '', loading: 'lazy', draggable: false }) : el('i'), p.off ? '削除' : `${i + 1}${p.no ? '　p.' + p.no : ''}`)))); });
  const y = $('side').scrollTop, end = y + $('side').clientHeight > $('side').scrollHeight - 40; $('docs').replaceChildren(...cards(D), ...cards(left, true)); $('side').scrollTop = end && !left.length && !look ? 1e9 : y;
}
async function save(d, f) {
  await busy; const n = nameOf(d), P = order(d).map(pageOf).filter(p => !p.off), b = f === 'pdf' ? Export.pdf(await Promise.all(P.map(async p => ({ jpg: new Uint8Array(await p.img.arrayBuffer()), w: p.w, h: p.h, ocr: p.ocr, size: p.size }))), n) : await Export.docx(P.map(p => p.ocr?.text || '')), u = URL.createObjectURL(b);
  el('a', { href: u, download: n + '.' + f }).click(); setTimeout(() => URL.revokeObjectURL(u), 60000);
}

if (Beam.can) start(); else { $('pair').textContent = 'このブラウザでは使えません。最新のSafariかChromeで開いてください。'; say(''); }
$('renew').onclick = $('renew2').onclick = () => start(true); addEventListener('keydown', e => { if (e.key !== 'Escape' || !look) return; if (cutting) uncut(); else if (/INPUT|TEXTAREA/.test(e.target.tagName)) e.target.blur(); else $('back').click(); }); $('full').onclick = () => document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen?.();
document.addEventListener('visibilitychange', () => { if (!document.hidden) link?.wake(); }); addEventListener('online', () => link?.wake()); addEventListener('pageshow', e => e.persisted && link?.wake());
}
