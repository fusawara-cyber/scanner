// Shows the phone's camera picture on another screen. The film goes straight from device to device (WebRTC); public relays (ntfy and MQTT) only carries the short
// greetings needed to find each other, and those are locked with a key made from the pairing code, which the relay never sees.
self.Beam = (() => {
  const RELAYS = ['wss://broker.emqx.io:8084/mqtt', 'wss://broker.hivemq.com:8884/mqtt', 'https://ntfy.sh/', 'https://ntfy.envs.net/'], ICE = { iceServers: [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] }] }, ABC = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const can = !!(self.RTCPeerConnection && self.crypto?.subtle && self.CompressionStream && self.EventSource) && !!location.hostname && !/claude/.test(location.hostname);
  const HUE = ['#2b8cff', '#ff3b30', '#22b45a', '#ff9500', '#a45cff', '#00b3b3'];
  const newCode = () => [...crypto.getRandomValues(new Uint8Array(12))].map(v => ABC[v % 32]).join('');
  const tidy = t => { const c = String(t || '').normalize('NFKC').toUpperCase().replace(/[^A-Z0-9]/g, ''); return c.length === 12 && [...c].every(x => ABC.includes(x)) ? c : ''; };
  const b64 = b => { let s = ''; for (const v of new Uint8Array(b)) s += String.fromCharCode(v); return btoa(s); }, un64 = t => Uint8Array.from(atob(t), c => c.charCodeAt(0));
  const pipe = async (b, T) => new Uint8Array(await new Response(new Blob([b]).stream().pipeThrough(T)).arrayBuffer());
  const wait = ms => new Promise(r => setTimeout(r, ms));

  function ntfy(url, topic, take, on) {
    let es, shut = false; function open() { if (shut) return; es?.close(); es = new EventSource(url + topic + '/sse'); const me = es; es.onmessage = e => { try { take(JSON.parse(e.data).message); } catch {} }; es.addEventListener('open', () => me === es && on(true)); es.addEventListener('error', () => { if (me !== es) return; on(false); if (me.readyState === 2) setTimeout(() => me === es && open(), 5000); }); } open();
    return { up: () => es.readyState === 1, anew: open, send: t => fetch(url + topic + '?cache=no&firebase=no', { method: 'POST', body: t }).then(r => r.ok, () => false), close() { shut = true; es.close(); } };
  }
  // As much of MQTT 3.1.1 as is needed: connect, subscribe to one topic, publish without receipts, keep alive.
  function mqtt(url, topic, take, on) {
    let ws, shut = false, open = false, beat = 0, tries = 0, again = 0, heard = 0; const enc = new TextEncoder(), str = t => { const b = enc.encode(t); return [b.length >> 8, b.length & 255, ...b]; };
    const packet = (head, body) => { const L = []; let n = body.length; do { L.push(n % 128 + (n > 127 ? 128 : 0)); n = n >> 7; } while (n); return Uint8Array.from([head, ...L, ...body]); };
    function dial() {
      if (shut) return; clearTimeout(again); clearInterval(beat); open = false; const old = ws; ws = null; try { old?.close(); } catch {} let buf = []; try { ws = new WebSocket(url, 'mqtt'); } catch { return; } const me = ws; ws.binaryType = 'arraybuffer';
      ws.onopen = () => me.send(packet(0x10, [...str('MQTT'), 4, 2, 0, 60, ...str('sc' + newCode())]));
      ws.onmessage = e => { if (me !== ws) return; heard = performance.now(); buf.push(...new Uint8Array(e.data)); for (;;) { let n = 0, i = 1, m = 1; for (; ; i++) { if (i >= buf.length) return; n += (buf[i] & 127) * m; m *= 128; if (buf[i] < 128) break; } if (buf.length < i + 1 + n) return; const head = buf[0] >> 4, b = buf.slice(i + 1, i + 1 + n); buf = buf.slice(i + 1 + n);
        if (head === 2 && b[1] === 0) me.send(packet(0x82, [0, 1, ...str(topic), 0])); else if (head === 9 && b[2] < 128) { open = true; tries = 0; clearInterval(beat); beat = setInterval(() => { // A line that went dead in the phone's sleep still calls itself open: only an answer proves it alive.
          if (performance.now() - heard > 45000) { on(false); return dial(); } if (me.readyState === 1) me.send(packet(0xc0, [])); }, 20000); on(true); } else if (head === 3) take(new TextDecoder().decode(Uint8Array.from(b.slice(2 + b[0] * 256 + b[1])))); } };
      ws.onclose = () => { if (me !== ws) return; open = false; clearInterval(beat); on(false); again = setTimeout(dial, Math.min(30000, 2000 * 2 ** tries++)); };
    }
    dial(); return { up: () => open && ws?.readyState === 1, anew() { tries = 0; dial(); }, async send(t) { if (!open || ws?.readyState !== 1) return false; ws.send(packet(0x30, [...str(topic), ...enc.encode(t)])); return true; }, close() { shut = true; clearInterval(beat); clearTimeout(again); ws?.close(); } };
  }

  // The shared mailbox: both sides know its name and its key from the code alone.
  async function room(code, got, state, back) {
    const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(code), 'PBKDF2', false, ['deriveBits']), bits = new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: new TextEncoder().encode('scanner-link-1'), iterations: 200000 }, base, 512));
    const key = await crypto.subtle.importKey('raw', bits.slice(0, 32), 'AES-GCM', false, ['encrypt', 'decrypt']), topic = 'sc' + [...bits.slice(32, 48)].map(v => v.toString(16).padStart(2, '0')).join(''), parts = new Map(), done = new Set(), up = new Set(); let shut = false;
    // Every relay carries every greeting, and one that gets through is enough: free relays go down, or refuse a home that has asked too often.
    let first, joined = 0, soon = 0; const ready = new Promise(r => { first = r; }), lines = [];
    RELAYS.forEach((u, i) => { const on = ok => { ok ? up.add(i) : up.delete(i); if (ok && joined++) { clearTimeout(soon); soon = setTimeout(() => !shut && back?.(), 400); } if (up.size) { state?.(true); first(); } else if (!ok) state?.(false); }; lines[i] = (u.startsWith('ws') ? mqtt : ntfy)(u, topic, take, on); });
    async function take(text) { try {
      const [id, i, n, t] = text.split('.'); if (!t || +n > 8 || done.has(id)) return; if (parts.size > 20) parts.clear(); const L = parts.get(id) || []; parts.set(id, L); L[+i] = t; if (L.filter(Boolean).length < +n) return; parts.delete(id); done.add(id);
      const b = un64(L.join('')), m = JSON.parse(new TextDecoder().decode(await pipe(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b.slice(0, 12) }, key, b.slice(12)), new DecompressionStream('deflate-raw')))); if (!shut) got(m);
    } catch {} }
    // light: only over the relays that do not count how often they are asked, if one of them is there.
    let sparse = -1e9; return { anew() { for (const L of lines) L.anew(); }, async send(m, light) {
      await ready; let use = lines; if (light) { use = lines.filter((L, i) => RELAYS[i].startsWith('ws') && L.up()); if (!use.length) { if (performance.now() - sparse < 120000) return; sparse = performance.now(); use = lines; } } if (shut) return; const iv = crypto.getRandomValues(new Uint8Array(12)), c = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, await pipe(new TextEncoder().encode(JSON.stringify(m)), new CompressionStream('deflate-raw')))), a = new Uint8Array(12 + c.length); a.set(iv); a.set(c, 12);
      const t = b64(a), n = Math.ceil(t.length / 3600), id = newCode();
      let through = false; await Promise.all(use.map(async L => { for (let k = 0; k < 4 && !shut; k++) { let ok = true; for (let i = 0; ok && i < n; i++) ok = await L.send(`${id}.${i}.${n}.${t.slice(i * 3600, i * 3600 + 3600)}`); if (ok) through = true; if (through) return; await wait(1500 * 2 ** k); } })); if (!through && !shut) state?.(false);
    }, close() { shut = true; for (const L of lines) L.close(); } };
  }
  const gathered = pc => pc.iceGatheringState === 'complete' ? 0 : Promise.race([new Promise(r => pc.addEventListener('icegatheringstatechange', () => pc.iceGatheringState === 'complete' && r())), wait(2500)]);

  // The phone: stays joined to every screen that asks, shows it the camera while that runs, and hands over finished pages when asked for them.
  // file(id, kind) gives a Blob: 'img' the page, 'ocr' its text.
  function sender(code, changed, file) {
    const me = newCode(), P = new Map(); let R = null, over = false, last = '', list = '', vain = 0, film = null, busy = false;
    const count = () => [...P.values()].filter(p => p.pc.connectionState === 'connected').length, drop = id => { const p = P.get(id); if (p) { P.delete(id); p.pc.close(); changed(count()); } }, call = light => { if (!over && !count() && ![...P.values()].some(p => performance.now() - p.t < 9000)) R?.send({ k: 'cam', f: me }, light === true); };
    // Sharp enough to read, light enough to leave the phone its strength for scanning.
    const size = (tr, alt) => { const s = tr?.getSettings() || {}, big = Math.max(s.width || 1920, s.height || 1080); return { maxBitrate: alt ? 1.5e6 : 4e6, maxFramerate: busy ? 5 : 12, scaleResolutionDownBy: Math.max(1, big / (alt ? 800 : 1280)) }; };
    const fit = async p => { try { const q = p.send.getParameters(); q.degradationPreference = 'maintain-resolution'; if (q.encodings?.[0]) Object.assign(q.encodings[0], size(film, p.alt)); await p.send.setParameters(q); } catch {} };
    async function hand(p, m, ready) {
      const ch = p.box, b = await (ready || file(m.id, m.kind)); if (ch.readyState !== 'open') return; if (!b) return ch.send(JSON.stringify({ k: 'none', id: m.id, kind: m.kind, v: m.v })); const d = await b.arrayBuffer(); if (ch.readyState !== 'open') return; ch.send(JSON.stringify({ k: 'file', id: m.id, kind: m.kind, v: m.v, n: d.byteLength }));
      for (let i = 0; i < d.byteLength; i += 16384) { if (ch.bufferedAmount > 1e6) await Promise.race([new Promise(r => { ch.onbufferedamountlow = r; }), wait(1000)]); if (ch.readyState !== 'open') return; ch.send(d.slice(i, i + 16384)); }
    }
    async function offer(to, alt) {
      const old = P.get(to); if (old && old.pc.connectionState !== 'connected' && performance.now() - old.t < 8000) return; drop(to); const pc = new RTCPeerConnection(ICE), p = { pc, id: newCode(), t: performance.now(), alt }; P.set(to, p); if (!count()) changed(0, ++vain > 2 ? 'fail' : 'link'); p.ch = pc.createDataChannel('view'); p.ch.onopen = () => { if (last) p.ch.send(last); };
      p.box = pc.createDataChannel('pages'); p.box.binaryType = 'arraybuffer'; p.box.bufferedAmountLowThreshold = 262144; p.box.onopen = () => { if (list) p.box.send(list); }; let line = Promise.resolve(); p.box.onmessage = e => { try { const m = JSON.parse(e.data); if (m.k === 'lead') { p.lead = true; changed(count()); } if (m.k === 'want') { // A photo is taken at once, even while the one before is still on its way, and the screen is told so.
        const now = m.kind === 'still' ? Promise.resolve(file(m.id, m.kind)).catch(() => null) : null; now?.then(b => { if (b && p.box.readyState === 'open') p.box.send(JSON.stringify({ k: 'took', kind: m.kind, v: m.v })); }); line = line.then(() => hand(p, m, now)).catch(() => {}); } } catch {} };
      let gone = 0; pc.onconnectionstatechange = () => { if (P.get(to) !== p) return; clearTimeout(gone); const s = pc.connectionState; if (s === 'failed') { drop(to); if (!count()) changed(0, 'fail'); call(); } else { if (count()) vain = 0; changed(count()); if (s === 'disconnected') gone = setTimeout(call, 4000); } };
      const tc = pc.addTransceiver('video', { direction: 'sendonly', streams: [new MediaStream()], sendEncodings: [size(film, alt)] }); p.send = tc.sender; if (film) await p.send.replaceTrack(film);
      // VP8 plays everywhere and knows no size limits; H.264 between devices can stay black when a picture is larger than the level both agreed on. If no picture arrives all the same, the screen asks for the other way.
      try { const C = RTCRtpSender.getCapabilities('video').codecs, v = c => /VP8/i.test(c.mimeType); if (!alt && C.some(v)) tc.setCodecPreferences([...C.filter(v), ...C.filter(c => !v(c))]); } catch {}
      await pc.setLocalDescription(); await gathered(pc); if (over || P.get(to) !== p) return pc.close(); await fit(p);
      R.send({ k: 'offer', f: me, to, o: p.id, sdp: pc.localDescription.sdp });
    }
    room(code, async m => { if (over) return; if (m.k === 'hello') offer(m.f, m.alt).catch(() => drop(m.f)); else if (m.k === 'answer' && m.to === me) { const p = P.get(m.f); if (p?.id === m.o && p.pc.signalingState === 'have-local-offer') await p.pc.setRemoteDescription({ type: 'answer', sdp: m.sdp }).catch(() => drop(m.f)); } }, null, () => call(true)).then(r => { R = r; if (over) r.close(); else call(); });
    changed(0, 'wait'); const nudge = setInterval(() => { if (!document.hidden) call(true); }, 12000);
    return { // While pages are being made the phone needs its strength for them.
      ease(on) { if (busy === !!on) return; busy = !!on; if (film) for (const p of P.values()) if (p.send) fit(p); }, led: () => [...P.values()].some(p => p.lead && p.pc.connectionState === 'connected'), film(tr) { film = tr || null; for (const p of P.values()) p.send?.replaceTrack(film).then(() => film && fit(p)).catch(() => {}); if (film) call(); },
      show(m) { const t = JSON.stringify(m); last = t; for (const p of P.values()) if (p.sent !== t && p.ch.readyState === 'open' && p.ch.bufferedAmount < 60000) { p.ch.send(t); p.sent = t; } },
      pages(D, batch) { const t = JSON.stringify({ k: 'list', D, batch }); if (t === list) return; list = t; for (const p of P.values()) if (p.box.readyState === 'open') p.box.send(t); },
      // Back from sleep or another app: the old lines may be dead without saying so.
      wake() { R?.anew(); setTimeout(call, 1500); },
      close() { over = true; clearInterval(nudge); R?.close(); for (const { pc, ch } of P.values()) { try { ch.send('{"bye":1}'); } catch {} setTimeout(() => pc.close(), 300); } P.clear(); changed(0); } };
  }

  // The screen: asks for the picture, and asks again when it is lost.
  function viewer(code, on) {
    const me = newCode(); let R = null, over = false, pc = null, timer = 0, tries = 0, offered = 0, alt = 0, met = false, miss = 0;
    const live = () => pc?.connectionState === 'connected', hello = light => { if (!over) R?.send({ k: 'hello', f: me, alt }, light === true); }, nudge = setInterval(() => { if (!live() && performance.now() - offered > 12000) hello(true); }, 15000);
    const retry = ms => { clearTimeout(timer); timer = setTimeout(() => { if (over || live()) return; if (pc && ++miss >= 2) on.state('fail'); if (++tries > 4) return on.state(met ? 'fail' : 'quiet'); hello(); retry(12000); }, ms); };
    const lost = why => { pc?.close(); pc = null; clearTimeout(timer); if (over) return; on.state(why); if (why === 'lost') { tries = 0; retry(1000); } };
    async function take(m) {
      if (pc && !live() && pc.connectionState !== 'disconnected' && ++miss >= 2) on.state('fail'); pc?.close(); clearTimeout(timer); const q = pc = new RTCPeerConnection(ICE); offered = performance.now(); met = true; if (miss < 2) on.state('linking'); let gone = 0;
      q.ontrack = e => { const s = e.streams[0] || new MediaStream([e.track]); on.stream(s); }; q.ondatachannel = e => { if (e.channel.label === 'pages') { e.channel.binaryType = 'arraybuffer'; return on.box(e.channel); } e.channel.onmessage = x => { if (pc !== q) return; try { const v = JSON.parse(x.data); if (v.bye) lost('stopped'); else on.view(v); } catch {} }; };
      q.onconnectionstatechange = () => { if (pc !== q) return; clearTimeout(gone); const s = q.connectionState; if (s === 'connected') { tries = miss = 0; clearTimeout(timer); on.state('live'); } else if (s === 'failed') { tries ? (++miss >= 2 && on.state('fail'), q.close(), pc = null, retry(1500)) : lost('lost'); } else if (s === 'disconnected') gone = setTimeout(() => pc === q && lost('lost'), 5000); };
      await q.setRemoteDescription({ type: 'offer', sdp: m.sdp }); await q.setLocalDescription(); await gathered(q); if (pc !== q || over) return; R.send({ k: 'answer', f: me, to: m.f, o: m.o, sdp: q.localDescription.sdp }); tries ||= 1; retry(12000);
    }
    room(code, m => { if (over) return; if (m.k === 'cam') { met = true; if (miss < 2) on.state('found'); tries = 0; hello(); retry(10000); } else if (m.k === 'offer' && m.to === me) take(m).catch(() => retry(3000)); }, ok => { if (!live()) on.relay(ok); }, () => { if (!live() && performance.now() - offered > 9000) hello(true); }).then(r => { R = r; if (over) r.close(); else hello(); });
    return { dark() { alt ^= 1; hello(); }, wake() { R?.anew(); if (!live() && performance.now() - offered > 8000) { tries = 0; setTimeout(hello, 1500); } }, close() { over = true; clearInterval(nudge); clearTimeout(timer); R?.close(); pc?.close(); pc = null; } };
  }

  // The coloured frames, drawn alike on both screens. L: [{ q: corner points 0..1, n: number, mute }], z: picture dots per screen dot, up: how far the whole picture is turned, so that the numbers stay upright.
  const frames = (L, W, H, z, up = 0) => L.map(({ q, n, mute }) => { const P = q.map(p => [+p[0] * W, +p[1] * H]), c = HUE[(n - 1) % HUE.length], x = [0, 4, 8, 12].reduce((t, i) => t + P[i][0] / 4, 0), y = [0, 4, 8, 12].reduce((t, i) => t + P[i][1] / 4, 0), R = (L.length > 2 ? 17 : 26) * z; return `<g style="--c:${c}"><polygon points="${P.map(p => p.map(Math.round)).join(' ')}"/>${[0, 4, 8, 12].map(i => `<circle class="k" cx="${P[i][0]}" cy="${P[i][1]}" r="${6 * z}"/>`).join('')}${mute ? '' : `<circle class="n" cx="${x}" cy="${y}" r="${R}"/><text x="${x}" y="${y}" font-size="${R * 1.25}"${up ? ` transform="rotate(${-up} ${x} ${y})"` : ''}>${+n}</text>`}</g>`; }).join('');
  return { can, newCode, tidy, sender, viewer, frames };
})();
