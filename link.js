// Shows the phone's camera picture on another screen. The film goes straight from device to device (WebRTC); a public relay (ntfy.sh) only carries the short
// greetings needed to find each other, and those are locked with a key made from the pairing code, which the relay never sees.
self.Beam = (() => {
  const RELAY = 'https://ntfy.sh/', ICE = { iceServers: [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] }] }, ABC = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const can = !!(self.RTCPeerConnection && self.crypto?.subtle && self.CompressionStream && self.EventSource) && !!location.hostname && !/claude/.test(location.hostname);
  const HUE = ['#2b8cff', '#ff3b30', '#22b45a', '#ff9500', '#a45cff', '#00b3b3'];
  const newCode = () => [...crypto.getRandomValues(new Uint8Array(12))].map(v => ABC[v % 32]).join('');
  const tidy = t => { const c = String(t || '').normalize('NFKC').toUpperCase().replace(/[^A-Z0-9]/g, ''); return c.length === 12 && [...c].every(x => ABC.includes(x)) ? c : ''; };
  const b64 = b => { let s = ''; for (const v of new Uint8Array(b)) s += String.fromCharCode(v); return btoa(s); }, un64 = t => Uint8Array.from(atob(t), c => c.charCodeAt(0));
  const pipe = async (b, T) => new Uint8Array(await new Response(new Blob([b]).stream().pipeThrough(T)).arrayBuffer());
  const wait = ms => new Promise(r => setTimeout(r, ms));

  // The shared mailbox: both sides know its name and its key from the code alone.
  async function room(code, got, state) {
    const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(code), 'PBKDF2', false, ['deriveBits']), bits = new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: new TextEncoder().encode('scanner-link-1'), iterations: 200000 }, base, 512));
    const key = await crypto.subtle.importKey('raw', bits.slice(0, 32), 'AES-GCM', false, ['encrypt', 'decrypt']), topic = 'sc' + [...bits.slice(32, 48)].map(v => v.toString(16).padStart(2, '0')).join(''), parts = new Map(); let shut = false;
    const es = new EventSource(RELAY + topic + '/sse'), ready = new Promise(r => { es.addEventListener('open', r, { once: true }); });
    es.addEventListener('open', () => state?.(true)); es.addEventListener('error', () => state?.(false));
    es.onmessage = async e => { try {
      const [id, i, n, t] = JSON.parse(e.data).message.split('.'); if (!t || +n > 8) return; if (parts.size > 20) parts.clear(); const L = parts.get(id) || []; parts.set(id, L); L[+i] = t; if (L.filter(Boolean).length < +n) return; parts.delete(id);
      const b = un64(L.join('')), m = JSON.parse(new TextDecoder().decode(await pipe(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b.slice(0, 12) }, key, b.slice(12)), new DecompressionStream('deflate-raw')))); if (!shut) got(m);
    } catch {} };
    return { async send(m) {
      await ready; if (shut) return; const iv = crypto.getRandomValues(new Uint8Array(12)), c = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, await pipe(new TextEncoder().encode(JSON.stringify(m)), new CompressionStream('deflate-raw')))), a = new Uint8Array(12 + c.length); a.set(iv); a.set(c, 12);
      const t = b64(a), n = Math.ceil(t.length / 3600), id = newCode();
      for (let i = 0; i < n; i++) for (let k = 0; ; k++) { let ok = false; try { ok = (await fetch(RELAY + topic + '?cache=no&firebase=no', { method: 'POST', body: `${id}.${i}.${n}.${t.slice(i * 3600, i * 3600 + 3600)}` })).ok; } catch {} if (ok) break; if (k > 3 || shut) { state?.(false); return; } await wait(1500 * 2 ** k); }
    }, close() { shut = true; es.close(); } };
  }
  const gathered = pc => pc.iceGatheringState === 'complete' ? 0 : Promise.race([new Promise(r => pc.addEventListener('icegatheringstatechange', () => pc.iceGatheringState === 'complete' && r())), wait(2500)]);

  // The phone: greets when its camera starts, and answers every screen that asks for the picture.
  function sender(code, stream, changed) {
    const me = newCode(), P = new Map(); let R = null, over = false, last = '';
    const count = () => [...P.values()].filter(p => p.pc.connectionState === 'connected').length, drop = id => { const p = P.get(id); if (p) { P.delete(id); p.pc.close(); changed(count()); } };
    async function offer(to) {
      const old = P.get(to); if (old && old.pc.connectionState !== 'connected' && performance.now() - old.t < 8000) return; drop(to); const pc = new RTCPeerConnection(ICE), p = { pc, id: newCode(), t: performance.now() }; P.set(to, p); p.ch = pc.createDataChannel('view'); p.ch.onopen = () => { if (last) p.ch.send(last); };
      pc.onconnectionstatechange = () => { if (P.get(to) !== p) return; if (pc.connectionState === 'failed' || pc.connectionState === 'closed') drop(to); else changed(count()); };
      // Sharp enough to read, light enough to leave the phone its strength for scanning.
      const tr = stream.getVideoTracks()[0], s = tr.getSettings(), big = Math.max(s.width || 1920, s.height || 1080), send = pc.addTransceiver(tr, { direction: 'sendonly', streams: [stream], sendEncodings: [{ maxBitrate: 5e6, maxFramerate: 15, scaleResolutionDownBy: Math.max(1, big / 1920) }] }).sender;
      await pc.setLocalDescription(); await gathered(pc); if (over || P.get(to) !== p) return pc.close(); try { const q = send.getParameters(); q.degradationPreference = 'maintain-resolution'; await send.setParameters(q); } catch {}
      R.send({ k: 'offer', f: me, to, o: p.id, sdp: pc.localDescription.sdp });
    }
    const ok = room(code, async m => { if (over) return; if (m.k === 'hello') offer(m.f).catch(() => drop(m.f)); else if (m.k === 'answer' && m.to === me) { const p = P.get(m.f); if (p?.id === m.o && p.pc.signalingState === 'have-local-offer') await p.pc.setRemoteDescription({ type: 'answer', sdp: m.sdp }).catch(() => drop(m.f)); } }).then(r => { R = r; if (over) r.close(); else r.send({ k: 'cam', f: me }); });
    return { show(m) { const t = JSON.stringify(m); last = t; for (const p of P.values()) if (p.sent !== t && p.ch.readyState === 'open' && p.ch.bufferedAmount < 60000) { p.ch.send(t); p.sent = t; } },
      wake() { if (!count()) ok.then(() => R && !over && R.send({ k: 'cam', f: me })); },
      close() { over = true; R?.close(); for (const { pc, ch } of P.values()) { try { ch.send('{"bye":1}'); } catch {} setTimeout(() => pc.close(), 300); } P.clear(); changed(0); } };
  }

  // The screen: asks for the picture, and asks again when it is lost.
  function viewer(code, on) {
    const me = newCode(); let R = null, over = false, pc = null, timer = 0, tries = 0, offered = 0;
    const live = () => pc?.connectionState === 'connected', hello = () => { if (!over) R?.send({ k: 'hello', f: me }); };
    const retry = ms => { clearTimeout(timer); timer = setTimeout(() => { if (over || live()) return; if (++tries > 4) return on.state('fail'); hello(); retry(12000); }, ms); };
    const lost = why => { pc?.close(); pc = null; clearTimeout(timer); if (over) return; on.state(why); if (why === 'lost') { tries = 0; retry(1000); } };
    async function take(m) {
      pc?.close(); clearTimeout(timer); const q = pc = new RTCPeerConnection(ICE); offered = performance.now(); on.state('linking'); let gone = 0;
      q.ontrack = e => { const s = e.streams[0] || new MediaStream([e.track]); on.stream(s); }; q.ondatachannel = e => { e.channel.onmessage = x => { if (pc !== q) return; try { const v = JSON.parse(x.data); if (v.bye) lost('stopped'); else on.view(v); } catch {} }; };
      q.onconnectionstatechange = () => { if (pc !== q) return; clearTimeout(gone); const s = q.connectionState; if (s === 'connected') { tries = 0; clearTimeout(timer); on.state('live'); } else if (s === 'failed') { tries ? (q.close(), pc = null, on.state('linking'), retry(1500)) : lost('lost'); } else if (s === 'disconnected') gone = setTimeout(() => pc === q && lost('lost'), 5000); };
      await q.setRemoteDescription({ type: 'offer', sdp: m.sdp }); await q.setLocalDescription(); await gathered(q); if (pc !== q || over) return; R.send({ k: 'answer', f: me, to: m.f, o: m.o, sdp: q.localDescription.sdp }); tries ||= 1; retry(12000);
    }
    room(code, m => { if (over) return; if (m.k === 'cam') { tries = 0; hello(); retry(10000); } else if (m.k === 'offer' && m.to === me) take(m).catch(() => retry(3000)); }, ok => { if (!live()) on.relay(ok); }).then(r => { R = r; if (over) r.close(); else hello(); });
    return { wake() { if (!live() && performance.now() - offered > 8000) { tries = 0; hello(); } }, close() { over = true; clearTimeout(timer); R?.close(); pc?.close(); pc = null; } };
  }

  // The coloured frames, drawn alike on both screens. L: [{ q: corner points 0..1, n: number, mute }], z: picture dots per screen dot.
  const frames = (L, W, H, z) => L.map(({ q, n, mute }) => { const P = q.map(p => [+p[0] * W, +p[1] * H]), c = HUE[(n - 1) % HUE.length], x = [0, 4, 8, 12].reduce((t, i) => t + P[i][0] / 4, 0), y = [0, 4, 8, 12].reduce((t, i) => t + P[i][1] / 4, 0), R = (L.length > 2 ? 17 : 26) * z; return `<g style="--c:${c}"><polygon points="${P.map(p => p.map(Math.round)).join(' ')}"/>${[0, 4, 8, 12].map(i => `<circle class="k" cx="${P[i][0]}" cy="${P[i][1]}" r="${6 * z}"/>`).join('')}${mute ? '' : `<circle class="n" cx="${x}" cy="${y}" r="${R}"/><text x="${x}" y="${y}" font-size="${R * 1.25}">${+n}</text>`}</g>`; }).join('');
  return { can, newCode, tidy, sender, viewer, frames };
})();
