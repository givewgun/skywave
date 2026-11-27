/* Skywave · audio.js
   Two instruments:
   - Ether: synthesized band noise, crackle, slow fading and a heterodyne whistle that
     falls to zero-beat as the dial reaches a carrier. Plays while tuning and buffering.
   - Player: plays an internet stream. Tries a CORS-clean route through Web Audio first
     (so the scope and "Vintage" filter work), falls back to a plain <audio> element,
     and loads hls.js on demand for .m3u8 streams. */
(function () {
  'use strict';
  let ctx = null;
  const ac = () => {
    if (!ctx) ctx = new (window.AudioContext || window.webkitAudioContext)();
    if (ctx.state === 'suspended') ctx.resume();
    return ctx;
  };

  // ---------------- Ether ----------------
  const Ether = {
    ready: false, level: 0, bed: 0,
    init() {
      if (this.ready) return;
      const c = ac();
      const len = c.sampleRate * 4, buf = c.createBuffer(1, len, c.sampleRate), ch = buf.getChannelData(0);
      // Pink-ish noise (Paul Kellet) with sparse crackle impulses.
      let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
      for (let i = 0; i < len; i++) {
        const w = Math.random() * 2 - 1;
        b0 = 0.99886 * b0 + w * 0.0555179; b1 = 0.99332 * b1 + w * 0.0750759; b2 = 0.969 * b2 + w * 0.153852;
        b3 = 0.8665 * b3 + w * 0.3104856; b4 = 0.55 * b4 + w * 0.5329522; b5 = -0.7616 * b5 - w * 0.016898;
        let v = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11; b6 = w * 0.115926;
        if (Math.random() < 0.00018) v += (Math.random() * 2 - 1) * 0.9;
        ch[i] = v;
      }
      const src = c.createBufferSource(); src.buffer = buf; src.loop = true;
      const bp = c.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 1700; bp.Q.value = 0.55;
      const hs = c.createBiquadFilter(); hs.type = 'highshelf'; hs.frequency.value = 4000; hs.gain.value = -9;
      this.noiseGain = c.createGain(); this.noiseGain.gain.value = 0;
      // QSB: slow fading, two LFOs beating against each other.
      const fade = c.createGain(); fade.gain.value = 0.75;
      [0.11, 0.043].forEach((f, i) => {
        const o = c.createOscillator(); o.frequency.value = f; const g = c.createGain(); g.gain.value = i ? 0.12 : 0.18;
        o.connect(g).connect(fade.gain); o.start();
      });
      src.connect(bp).connect(hs).connect(fade).connect(this.noiseGain).connect(c.destination);
      src.start();
      this.osc = c.createOscillator(); this.osc.type = 'sine'; this.osc.frequency.value = 900;
      this.whistle = c.createGain(); this.whistle.gain.value = 0;
      this.osc.connect(this.whistle).connect(c.destination); this.osc.start();
      this.bp = bp; this.ready = true;
    },
    /** While tuning: noise level 0..1, beat in Hz (0 = on carrier, null = no carrier nearby). */
    tune(level, beat) {
      this.init();
      const t = ac().currentTime;
      this.noiseGain.gain.setTargetAtTime(Math.max(this.bed, level * 0.32), t, 0.04);
      this.bp.frequency.setTargetAtTime(1400 + Math.random() * 900, t, 0.2);
      if (beat == null || beat > 4000) this.whistle.gain.setTargetAtTime(0, t, 0.05);
      else {
        this.osc.frequency.setTargetAtTime(Math.max(40, beat), t, 0.03);
        this.whistle.gain.setTargetAtTime(0.035 * Math.min(1, (4000 - beat) / 2500), t, 0.05);
      }
    },
    /** Let the ether settle back to the background bed. */
    settle(slow = 0.35) {
      if (!this.ready) return;
      const t = ac().currentTime;
      this.noiseGain.gain.setTargetAtTime(this.bed, t, slow);
      this.whistle.gain.setTargetAtTime(0, t, 0.08);
    },
    setBed(v) { this.bed = v * 0.12; if (this.ready) this.settle(0.4); },
  };

  // ---------------- Player ----------------
  let hlsLoader = null;
  function loadHls() {
    if (window.Hls) return Promise.resolve(window.Hls);
    if (!hlsLoader) hlsLoader = new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = 'https://cdn.jsdelivr.net/npm/hls.js@1.5.17/dist/hls.min.js';
      const failed = () => { hlsLoader = null; s.remove(); rej(new Error('hls.js failed to load')); };
      s.onload = () => (window.Hls ? res(window.Hls) : failed());
      s.onerror = failed;
      document.head.appendChild(s);
    });
    return hlsLoader;
  }

  const Player = {
    el: null, hls: null, analyser: null, routed: false, vintage: false, volume: 0.8, token: 0,
    abortPending: null, nodes: null, listeners: {},
    on(ev, fn) { (this.listeners[ev] = this.listeners[ev] || []).push(fn); },
    emit(ev, ...a) { (this.listeners[ev] || []).forEach((f) => f(...a)); },

    stop() {
      this.token++;
      if (this.abortPending) { this.abortPending(); this.abortPending = null; }
      if (this.hls) { this.hls.destroy(); this.hls = null; }
      const old = this.el; this.el = null;
      if (old) { old.pause(); old.removeAttribute('src'); try { old.load(); } catch (e) { /* ignore */ } }
      if (this.nodes) { this.nodes.forEach((n) => { try { n.disconnect(); } catch (e) { /* ignore */ } }); this.nodes = null; }
      this.analyser = null; this.routed = false;
      this.emit('state', 'stopped');
    },

    /** Play a URL. Resolves {cors} once audio flows; rejects with 'superseded' if another play/stop happened. */
    async play(url, { hls = false } = {}) {
      this.stop();
      const my = ++this.token;
      this.emit('state', 'tuning');
      const useHlsJs = (hls || /\.m3u8(\?|$)/i.test(url)) && !new Audio().canPlayType('application/vnd.apple.mpegurl');
      const attempt = (cors) => new Promise((resolve, reject) => {
        const el = new Audio();
        if (cors) el.crossOrigin = 'anonymous';
        el.preload = 'none'; el.volume = this.volume;
        let done = false, h = null;
        const cleanup = () => {
          clearTimeout(tm);
          if (h) { h.destroy(); if (this.hls === h) this.hls = null; h = null; }
          el.pause(); el.removeAttribute('src'); try { el.load(); } catch (e) { /* ignore */ }
        };
        const fail = (why) => { if (done) return; done = true; this.abortPending = null; cleanup(); reject(new Error(why)); };
        const ok = () => { if (done) return; done = true; this.abortPending = null; clearTimeout(tm); resolve({ el, h }); };
        this.abortPending = () => fail('superseded');
        const tm = setTimeout(() => fail('timeout'), cors ? 9000 : 15000);
        el.addEventListener('playing', ok, { once: true });
        el.addEventListener('error', () => fail('error ' + (el.error ? el.error.code : '')), { once: true });
        const start = () => el.play().catch((e) => fail(e.name || 'play failed'));
        if (useHlsJs) {
          loadHls().then((Hls) => {
            if (done) return;
            if (!Hls.isSupported()) return fail('hls unsupported');
            h = new Hls({ liveDurationInfinity: true });
            h.on(Hls.Events.ERROR, (_, d) => {
              if (!d.fatal) return;
              if (!done) fail('hls ' + d.details);
              else if (this.hls === h) { this.emit('state', 'error'); }
            });
            h.on(Hls.Events.MANIFEST_PARSED, start);
            h.loadSource(url); h.attachMedia(el);
          }, () => fail('hls.js unavailable'));
        } else { el.src = url; start(); }
      });

      let res, cors = true;
      try { res = await attempt(true); }
      catch (e) {
        if (my !== this.token || /superseded/.test(e.message)) throw new Error('superseded');
        if (/NotAllowed/.test(e.message) || useHlsJs) throw e; // hls.js needs CORS anyway: a plain retry can't help
        cors = false;
        try { res = await attempt(false); }
        catch (e2) { throw my !== this.token ? new Error('superseded') : e2; }
      }
      const { el, h } = res;
      if (my !== this.token) { el.pause(); el.removeAttribute('src'); if (h) h.destroy(); throw new Error('superseded'); }
      this.el = el; this.hls = h;
      if (cors) this.route(el);
      el.addEventListener('waiting', () => { if (this.el === el) this.emit('state', 'buffering'); });
      el.addEventListener('playing', () => { if (this.el === el) this.emit('state', 'playing'); });
      el.addEventListener('error', () => { if (this.el === el) this.emit('state', 'error'); });
      this.emit('state', 'playing');
      return { cors };
    },

    route(el) {
      try {
        const c = ac();
        const src = c.createMediaElementSource(el);
        const on = this.vintage;
        const hp = c.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = on ? 280 : 20;
        const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = on ? 3600 : 20000;
        const shaper = c.createWaveShaper();
        const curve = new Float32Array(1024);
        for (let i = 0; i < 1024; i++) { const x = i / 512 - 1; curve[i] = Math.tanh(1.6 * x) / Math.tanh(1.6); }
        shaper.curve = curve;
        const out = c.createGain();
        this.analyser = c.createAnalyser(); this.analyser.fftSize = 2048;
        this.dry = c.createGain(); this.dry.gain.value = on ? 0 : 1;
        this.wet = c.createGain(); this.wet.gain.value = on ? 1.1 : 0;
        src.connect(this.dry).connect(out);
        src.connect(hp).connect(lp).connect(shaper).connect(this.wet).connect(out);
        out.connect(this.analyser).connect(c.destination);
        this.filters = { hp, lp };
        this.nodes = [src, hp, lp, shaper, out, this.analyser, this.dry, this.wet];
        this.routed = true;
      } catch (e) { this.routed = false; }
    },

    setVintage(on) {
      this.vintage = on;
      if (!this.routed) return;
      const t = ac().currentTime;
      this.filters.hp.frequency.setTargetAtTime(on ? 280 : 20, t, 0.1);
      this.filters.lp.frequency.setTargetAtTime(on ? 3600 : 20000, t, 0.1);
      this.dry.gain.setTargetAtTime(on ? 0 : 1, t, 0.1);
      this.wet.gain.setTargetAtTime(on ? 1.1 : 0, t, 0.1);
    },

    setVolume(v) { this.volume = v; if (this.el) this.el.volume = v; },
    get playing() { return !!this.el && !this.el.paused; },
  };

  window.SkyAudio = { Ether, Player, ac };
})();
