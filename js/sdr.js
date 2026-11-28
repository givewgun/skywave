/* Skywave · sdr.js
   Live shortwave inside the page, from public UberSDR receivers.

   UberSDR (github.com/madpsy/ka9q_ubersdr) serves wideband 0–30 MHz receivers over
   HTTPS/WSS with many listener slots, so a page on any HTTPS origin can stream from it.
   Protocol, as the project's own Python client speaks it:
     1. POST https://host/connection  {user_session_id}          -> {allowed, reason, max_session_time}
     2. WSS  wss://host/ws?frequency=<Hz>&mode=am&format=opus&version=4&user_session_id=<id>
        text frames:   JSON {type:'status'|'error'|'pong', ...}
        binary frames: v4 Opus header + raw Opus packet
          flags  u8      bit0 = signal quality follows, bit1 = metadata (absolute) follows
          if metadata: timestamp u64le, sample rate uvarint, channels u8
          else:        timestamp delta zigzag varint
          if quality:  baseband power i16le, noise i16le (centi-dB; -32768 = none)
     3. retune on the open socket: {type:'tune', frequency, mode, bandwidthLow, bandwidthHigh}
        keepalive: {type:'ping'} every 30 s
   Opus is decoded with WebCodecs when present, else with the opus-decoder WASM build. */
(function () {
  'use strict';
  const { ac } = window.SkyAudio;

  // ---------------------------------------------------------------- header parsing
  function uvarint(b, o) {
    let r = 0, s = 0;
    for (;;) {
      if (o >= b.length) throw new Error('truncated varint');
      const x = b[o++];
      if (x < 0x80) return [r + x * 2 ** s, o];
      r += (x & 0x7f) * 2 ** s; s += 7;
      if (s > 63) throw new Error('varint overflow');
    }
  }
  function makeHeaderReader() {
    let have = false, rate = 0, ch = 0, power = null, noise = null;
    return (u8) => {
      const flags = u8[0]; let o = 1;
      if (flags & ~3) throw new Error('unknown header flags');
      if (flags & 2) {
        o += 8; // absolute timestamp, not needed for playback
        [rate, o] = uvarint(u8, o);
        ch = u8[o++]; have = true;
      } else {
        if (!have) throw new Error('delta before metadata');
        [, o] = uvarint(u8, o);
      }
      if (flags & 1) {
        const dv = new DataView(u8.buffer, u8.byteOffset + o, 4);
        const p = dv.getInt16(0, true), n = dv.getInt16(2, true);
        power = p === -32768 ? null : p / 100; noise = n === -32768 ? null : n / 100;
        o += 4;
      }
      return { rate, ch, power, noise, body: u8.subarray(o) };
    };
  }

  // ---------------------------------------------------------------- decoders
  let wasmLoader = null;
  function loadWasmOpus() {
    if (window['opus-decoder']) return Promise.resolve(window['opus-decoder']);
    if (!wasmLoader) wasmLoader = new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = 'https://cdn.jsdelivr.net/npm/opus-decoder@0.7.7/dist/opus-decoder.min.js';
      s.onload = () => (window['opus-decoder'] ? res(window['opus-decoder']) : rej(new Error('opus decoder missing')));
      s.onerror = () => { wasmLoader = null; s.remove(); rej(new Error('opus decoder failed to load')); };
      document.head.appendChild(s);
    });
    return wasmLoader;
  }

  /** Returns { decode(u8), close() } calling onPcm(Float32Array[] channels, sampleRate). */
  async function makeDecoder(rate, ch, onPcm, onError) {
    if (typeof AudioDecoder !== 'undefined') {
      try {
        const cfg = { codec: 'opus', sampleRate: rate, numberOfChannels: ch };
        if ((await AudioDecoder.isConfigSupported(cfg)).supported) {
          let ts = 0;
          const dec = new AudioDecoder({
            output: (ad) => {
              const chans = [];
              for (let c = 0; c < ad.numberOfChannels; c++) {
                const f = new Float32Array(ad.numberOfFrames);
                ad.copyTo(f, { planeIndex: c, format: 'f32-planar' });
                chans.push(f);
              }
              const sr = ad.sampleRate; ad.close(); onPcm(chans, sr);
            },
            error: (e) => onError(e),
          });
          dec.configure(cfg);
          return {
            decode(u8) {
              if (dec.state !== 'configured') return;
              dec.decode(new EncodedAudioChunk({ type: 'key', timestamp: ts, data: u8 }));
              ts += 20000;
            },
            close() { try { dec.close(); } catch (e) { /* closed */ } },
          };
        }
      } catch (e) { /* fall through to WASM */ }
    }
    const lib = await loadWasmOpus();
    const dec = new lib.OpusDecoder({ sampleRate: [8000, 12000, 16000, 24000, 48000].includes(rate) ? rate : 48000, channels: ch });
    await dec.ready;
    return {
      decode(u8) {
        try { const r = dec.decodeFrame(u8); if (r.samplesDecoded) onPcm(r.channelData, r.sampleRate); }
        catch (e) { onError(e); }
      },
      close() { try { dec.free(); } catch (e) { /* freed */ } },
    };
  }

  // ---------------------------------------------------------------- live session
  const BW = { am: [-5000, 5000], sam: [-5000, 5000], usb: [100, 2800], lsb: [-2800, -100], cwu: [400, 900], cwl: [-900, -400] };

  const Live = {
    ws: null, token: 0, host: '', khz: 0, mode: 'am', state: 'idle', snr: null,
    gain: null, analyser: null, nextTime: 0, decoder: null, pingT: 0, tuneT: 0, pendingTune: null, volume: 0.8, abortPending: null,
    listeners: {},
    on(ev, fn) { (this.listeners[ev] = this.listeners[ev] || []).push(fn); },
    emit(ev, ...a) { (this.listeners[ev] || []).forEach((f) => f(...a)); },
    setState(s, info) { this.state = s; this.emit('state', s, info); },
    get active() { return this.state === 'playing' || this.state === 'connecting'; },

    chain() {
      const c = ac();
      if (!this.gain) {
        this.gain = c.createGain(); this.gain.gain.value = this.volume;
        this.analyser = c.createAnalyser(); this.analyser.fftSize = 2048;
        this.gain.connect(this.analyser).connect(c.destination);
      }
      return c;
    },
    setVolume(v) { this.volume = v; if (this.gain) this.gain.gain.setTargetAtTime(v, ac().currentTime, 0.05); },

    /** Connect to a receiver and start streaming khz. Resolves once audio is flowing. */
    async connect(rx, khz, mode = 'am', bw = null) {
      this.stop(true);
      const my = ++this.token;
      this.host = rx.host; this.khz = khz; this.mode = mode; this.bw = bw; this.snr = null;
      this.setState('connecting', { rx });
      const c = this.chain();
      const sid = crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2);
      // 1. ask for a slot
      try {
        const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 7000);
        const r = await fetch(`https://${rx.host}/connection`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ user_session_id: sid }), signal: ctl.signal });
        clearTimeout(t);
        const j = await r.json().catch(() => ({}));
        if (my !== this.token) throw new Error('superseded');
        if (j && j.allowed === false) throw new Error(j.reason || 'receiver refused the connection');
      } catch (e) {
        if (my !== this.token || /superseded/.test(e.message)) throw new Error('superseded');
        if (!/AbortError|Failed to fetch|NetworkError/.test(e.name + e.message)) { // refused for a reason: report it
          this.stop(true); this.setState('error', { message: e.message }); throw e;
        }
      }
      // 2. open the stream
      const [lo, hi] = bw || BW[mode] || BW.am;
      const q = new URLSearchParams({ frequency: String(Math.round(khz * 1000)), mode, bandwidthLow: lo, bandwidthHigh: hi, user_session_id: sid, format: 'opus', version: '4' });
      const ws = new WebSocket(`wss://${rx.host}/ws?${q}`);
      ws.binaryType = 'arraybuffer';
      this.ws = ws;
      const readHeader = makeHeaderReader();
      let decoderReady = null, rate = 0, ch = 0;
      return new Promise((resolve, reject) => {
        let flowing = false;
        const fail = (msg) => { if (my !== this.token) return; this.stop(true); this.setState('error', { message: msg }); if (!flowing) reject(new Error(msg)); };
        const timeout = setTimeout(() => { if (!flowing) fail('No audio from the receiver'); }, 12000);
        this.abortPending = () => { clearTimeout(timeout); if (!flowing) reject(new Error('superseded')); };
        const onPcm = (chans, sr) => {
          if (my !== this.token) return;
          const n = chans[0].length; if (!n) return;
          const buf = c.createBuffer(1, n, sr);
          const out = buf.getChannelData(0);
          if (chans.length === 1) out.set(chans[0]); else for (let i = 0; i < n; i++) out[i] = (chans[0][i] + chans[1][i]) / 2;
          const now = c.currentTime;
          if (this.nextTime < now + 0.05 || this.nextTime > now + 1.5) this.nextTime = now + 0.3; // (re)build the jitter cushion
          const src = c.createBufferSource(); src.buffer = buf; src.connect(this.gain); src.start(this.nextTime);
          this.nextTime += buf.duration;
          if (!flowing) { flowing = true; clearTimeout(timeout); this.abortPending = null; this.setState('playing', { rx }); resolve(); }
        };
        ws.onopen = () => {
          ws.send(JSON.stringify({ type: 'get_status' }));
          this.pingT = setInterval(() => { if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'ping' })); }, 30000);
        };
        ws.onmessage = (ev) => {
          if (my !== this.token) return;
          if (typeof ev.data === 'string') {
            let m; try { m = JSON.parse(ev.data); } catch (e) { return; }
            if (m.type === 'error') fail(m.error || m.message || 'Receiver error');
            return;
          }
          let h;
          try { h = readHeader(new Uint8Array(ev.data)); } catch (e) { return; }
          if (h.power != null && h.noise != null) { const s = h.power - h.noise; this.snr = s; this.emit('quality', s); }
          if (h.body.length < 3) return; // squelch / comfort frames
          if (!decoderReady || h.rate !== rate || h.ch !== ch) {
            rate = h.rate; ch = h.ch;
            const prev = this.decoder; this.decoder = null; if (prev) prev.close();
            const p = makeDecoder(rate, ch, onPcm, () => fail('Audio decoding failed'))
              .then((d) => { if (my !== this.token || decoderReady !== p) { d.close(); return null; } this.decoder = d; return d; },
                () => { fail('This browser cannot decode the audio'); return null; });
            decoderReady = p;
          }
          const body = h.body.slice();
          decoderReady.then((d) => { if (d && my === this.token) d.decode(body); });
        };
        ws.onerror = () => fail('Could not reach the receiver');
        ws.onclose = (ev) => {
          if (my !== this.token) return;
          clearInterval(this.pingT);
          const msg = ev.reason || (flowing ? 'The receiver closed the session' : 'The receiver is busy or offline');
          if (!flowing) fail(msg); else { this.stop(true); this.setState('ended', { message: msg }); }
        };
      });
    },

    /** Retune the open session. Throttled so dragging the dial doesn't flood the receiver. */
    tune(khz, mode = this.mode) {
      if (!this.ws || this.ws.readyState !== 1) return;
      this.khz = khz; this.mode = mode;
      this.pendingTune = { khz, mode };
      if (this.tuneT) return; // a send is cooling down; the latest request goes out when it ends
      const send = () => {
        const p = this.pendingTune; this.pendingTune = null;
        if (p && this.ws && this.ws.readyState === 1) {
          const [lo, hi] = (p.mode === this.mode && this.bw) || BW[p.mode] || BW.am;
          this.ws.send(JSON.stringify({ type: 'tune', frequency: Math.round(p.khz * 1000), mode: p.mode, bandwidthLow: lo, bandwidthHigh: hi }));
        }
        this.tuneT = setTimeout(() => { this.tuneT = 0; if (this.pendingTune) send(); }, 140);
      };
      send();
    },

    stop(quiet = false) {
      this.token++;
      if (this.abortPending) { const a = this.abortPending; this.abortPending = null; a(); }
      clearInterval(this.pingT); clearTimeout(this.tuneT); this.tuneT = 0; this.pendingTune = null;
      if (this.ws) { try { this.ws.onclose = null; this.ws.close(1000); } catch (e) { /* closed */ } this.ws = null; }
      if (this.decoder) { this.decoder.close(); this.decoder = null; }
      if (this.gain) { this.gain.disconnect(); this.analyser.disconnect(); this.gain = null; this.analyser = null; } // drops queued buffers
      this.nextTime = 0;
      if (!quiet) this.setState('idle');
    },
  };

  // ---------------------------------------------------------------- signal probe
  /** Open a short session on one receiver and measure the signal without decoding audio.
      Resolves { host, snr } (median of the quality readings, dB) or { host, snr: null } on failure.
      Used to choose between the best-ranked receivers; each probe lasts about ms and then closes. */
  async function probe(rx, khz, mode = 'am', ms = 2600) {
    const sid = crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2);
    try {
      const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 4000);
      const r = await fetch(`https://${rx.host}/connection`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ user_session_id: sid }), signal: ctl.signal });
      clearTimeout(t);
      const j = await r.json().catch(() => ({}));
      if (j && j.allowed === false) return { host: rx.host, snr: null };
    } catch (e) { /* the stream may still accept us */ }
    return new Promise((resolve) => {
      const [lo, hi] = BW[mode] || BW.am;
      const q = new URLSearchParams({ frequency: String(Math.round(khz * 1000)), mode, bandwidthLow: lo, bandwidthHigh: hi, user_session_id: sid, format: 'opus', version: '4' });
      const readings = [], readHeader = makeHeaderReader();
      let ws, done = false;
      const finish = () => {
        if (done) return; done = true; clearTimeout(timer);
        try { ws.onclose = null; ws.close(1000); } catch (e) { /* closed */ }
        // Ignore the first readings: the receiver's AGC and noise estimate settle after the tune.
        const s = readings.slice(Math.floor(readings.length / 3)).sort((a, b) => a - b);
        resolve({ host: rx.host, snr: s.length ? s[Math.floor(s.length / 2)] : null });
      };
      const timer = setTimeout(finish, ms + 2500);
      try { ws = new WebSocket(`wss://${rx.host}/ws?${q}`); } catch (e) { finish(); return; }
      ws.binaryType = 'arraybuffer';
      let started = 0;
      ws.onmessage = (ev) => {
        if (typeof ev.data === 'string') return;
        if (!started) { started = performance.now(); setTimeout(finish, ms); }
        try { const h = readHeader(new Uint8Array(ev.data)); if (h.power != null && h.noise != null) readings.push(h.power - h.noise); } catch (e) { /* skip frame */ }
      };
      ws.onerror = finish; ws.onclose = finish;
    });
  }

  // ---------------------------------------------------------------- receiver directory
  const Receivers = {
    list: [], live: false,
    fromApi(instances) {
      return instances
        .filter((i) => i.is_online !== false && i.tls && /^https:\/\//.test(i.public_url || '') && i.host && Number.isFinite(i.latitude))
        .map((i) => ({
          host: String(i.host).replace(/[^a-z0-9.-]/gi, ''), name: String(i.name || i.callsign || i.host).slice(0, 80), callsign: String(i.callsign || '').slice(0, 20),
          loc: String(i.location || '').slice(0, 60), cc: String(i.country_code || '').toUpperCase(), lat: +i.latitude, lon: +i.longitude,
          free: Number.isFinite(+i.available_clients) ? +i.available_clients : 1, max: +i.max_clients || 0,
          load: i.load_status || 'ok', url: i.public_url, lo: (i.tuning_range && +i.tuning_range.min_frequency) || 10000,
          hi: (i.tuning_range && +i.tuning_range.max_frequency) || 30000000, antenna: !!i.antenna_connected || i.antenna_connected == null,
        }))
        .filter((r) => r.host);
    },
    async refresh() {
      try {
        const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 8000);
        const j = await (await fetch('https://instances.ubersdr.org/api/instances', { signal: ctl.signal })).json();
        clearTimeout(t);
        const l = this.fromApi(j.instances || []);
        if (l.length) { this.list = l; this.live = true; }
      } catch (e) { /* keep snapshot */ }
      return this.list;
    },
    /** Receivers able to take kHz now, best first for listening near a point.
        tx (optional): transmitter site. Above ~3 MHz the sky wave skips the first several hundred km,
        so receivers that close to the transmitter (but not right next to it) hear little. */
    rank(khz, point, tx) {
      const hz = khz * 1000;
      return this.list
        .filter((r) => r.free > 0 && r.antenna && r.load !== 'critical' && hz >= r.lo && hz <= r.hi)
        .map((r) => ({ r, d: point ? window.Sky.distance(point, [r.lat, r.lon]) : 0 }))
        .map((x) => {
          const t = tx ? window.Sky.distance(tx, [x.r.lat, x.r.lon]) : null;
          const skip = t != null && khz > 3000 && t > 120 && t < 900 ? 2500 : 0;
          return { ...x, s: x.d + skip + (x.r.load === 'warning' ? 1500 : 0) + (x.r.free < 3 ? 800 : 0) };
        })
        .sort((a, b) => a.s - b.s)
        .map((x) => ({ ...x.r, km: x.d }));
    },
  };
  if (window.UBER_SNAPSHOT) Receivers.list = Receivers.fromApi(window.UBER_SNAPSHOT.instances || []);

  /** Measure the signal on a few candidate receivers (in parallel) and return the clearest.
      Results are cached per frequency+mode for 10 minutes; `probed(khz, host)` reads them. */
  const probeCache = new Map();
  Receivers.clearest = async function (cands, khz, mode = 'am') {
    if (cands.length < 2) return cands[0] || null;
    const key = khz + ':' + mode;
    let hit = probeCache.get(key);
    if (!hit || Date.now() - hit.at > 600000 || !cands.every((c) => hit.results.some((r) => r.host === c.host))) {
      const results = await Promise.all(cands.map((r) => probe(r, khz, mode)));
      hit = { at: Date.now(), results };
      probeCache.set(key, hit);
    }
    const snr = (h) => { const x = hit.results.find((r) => r.host === h); return x && x.snr != null ? x.snr : -99; };
    return cands.slice().sort((a, c) => snr(c.host) - snr(a.host))[0];
  };
  Receivers.probed = function (khz, host, mode) {
    for (const [k, v] of probeCache) {
      if (!k.startsWith(khz + ':') || (mode && k !== khz + ':' + mode) || Date.now() - v.at > 600000) continue;
      const x = v.results.find((r) => r.host === host); if (x && x.snr != null) return x.snr;
    }
    return null;
  };
  Receivers.hasProbe = (khz, mode) => { const h = probeCache.get(khz + ':' + mode); return !!h && Date.now() - h.at < 600000; };

  window.SkySDR = { Live, Receivers, probe };
})();
