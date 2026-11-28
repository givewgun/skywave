/* Skywave · core/player.js
   The one playback manager. Every room plays through it, which guarantees a single audio source
   at a time. It owns the dock (now-playing line, scope, buttons, volume), lock-screen controls,
   the receiver-page drawer, and logging what you listen to.

   An *entry* describes what is playing, for the dock, logbook and alarm:
     { room: 'shortwave', id: 'sw:7205:China Radio Int.', title, sub?, item, pin?: [lat, lon] }
   Rooms call:
     player.playStream(entry, { url, hls }, { meta })            internet stream
     player.playLive(entry, { khz, mode, bw?, rx?, choices?, pinned? })   live receiver (UberSDR)
     player.retune(khz, mode?) / player.retarget(entry)           while live (dial, scan)
     player.openPage(url, title, entry?)                          receiver's own page (https only on the secure site)
     player.stop()
   Emits on the bus: 'player:state' (status), 'player:now' (entry). */
(function () {
  'use strict';
  const S = window.Skywave;
  const { $, $$, esc, clamp, store, bus, toast, fmtKhz, SECURE } = S.util;
  const { Ether, Player: Stream } = window.SkyAudio;
  const SDR = window.SkySDR;
  const TITLE = 'Skywave — a night atlas of world radio';

  const P = {
    now: null, kind: null, status: 'idle', rx: null, khz: null, mode: null,
    get live() { return this.kind === 'live' && SDR.Live.active; },
    isLiveFor(id) { return this.kind === 'live' && this.status !== 'idle' && !!this.now && this.now.id === id; },
    isPlaying(id) { return this.status !== 'idle' && !!this.now && (id == null || this.now.id === id); },
  };
  let req = 0, logT = 0, metaT = 0;

  // ---------------------------------------------------------------- dock text & status
  /** Write the now-playing line. Any field left undefined keeps its value. */
  P.np = function ({ freq, name, meta, metaHtml } = {}) {
    if (freq !== undefined) $('#np-freq').textContent = freq || '';
    if (name !== undefined) $('#np-name').textContent = name || '';
    if (metaHtml !== undefined) $('#np-meta').innerHTML = metaHtml;
    else if (meta !== undefined) $('#np-meta').textContent = meta || '';
  };
  function setStatus(s) {
    P.status = s;
    document.body.classList.toggle('tuning', s === 'tuning');
    document.body.classList.toggle('playing', s === 'playing');
    if (s === 'idle') document.title = TITLE;
    bus.emit('player:state', s);
  }
  function setNow(entry, kind) { P.now = entry; P.kind = kind; bus.emit('player:now', entry); updateFav(); }
  function armLog(entry) {
    clearTimeout(logT);
    if (entry && S.logbook) logT = setTimeout(() => S.logbook.add(entry), 30000);
  }
  function setMedia(title, artist) {
    if (!('mediaSession' in navigator)) return;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({ title, artist, album: 'Skywave' });
      navigator.mediaSession.setActionHandler('play', () => $('#btn-play').click());
      navigator.mediaSession.setActionHandler('pause', () => P.stop());
      navigator.mediaSession.setActionHandler('stop', () => P.stop());
      navigator.mediaSession.setActionHandler('nexttrack', () => S.dial.nudge(1));
      navigator.mediaSession.setActionHandler('previoustrack', () => S.dial.nudge(-1));
    } catch (e) { /* unsupported action */ }
  }

  // ---------------------------------------------------------------- internet streams
  P.playStream = async function (entry, stream, { meta } = {}) {
    const my = ++req;
    if (Drawer.open) Drawer.close();
    SDR.Live.stop(); if (S.scan) S.scan.stop();
    Ether.init(); clearTimeout(logT);
    setNow(entry, 'stream'); P.rx = null;
    setStatus('tuning');
    P.np({ freq: '', name: entry.title, meta: 'Searching the ether…' });
    setMedia(entry.title, entry.sub || '');
    S.atlas.pin(entry.pin ? entry.pin[0] : null, entry.pin ? entry.pin[1] : null);
    Ether.tune(0.55, null);
    try {
      const r = await Stream.play(stream.url, { hls: stream.hls });
      if (my !== req) return false;
      Ether.settle(0.6);
      setStatus('playing');
      P.np({ meta: meta || entry.sub || '' });
      $('#vintage').closest('label').title = r.cors ? 'Narrow AM bandwidth and tube warmth' : 'This stream does not allow audio processing (no CORS) — Vintage is unavailable';
      document.title = `${entry.title} · Skywave`;
      armLog(entry);
      return true;
    } catch (e) {
      if (my !== req || /superseded/.test(e.message)) return false;
      Ether.settle(1.2); setStatus('idle');
      if (/NotAllowed/.test(e.message)) { P.np({ meta: 'Press ▶ to listen.' }); return false; }
      P.np({ meta: /^http:/i.test(stream.url) && SECURE
        ? 'This station only streams over an insecure (http) connection, so it cannot play on the secure site. Try the next one (→).'
        : 'No signal — the station may be off the air. Try the next one (→).' });
      return false;
    }
  };
  Stream.on('state', (s) => {
    if (P.kind !== 'stream') return;
    if (s === 'buffering') { setStatus('tuning'); if (Ether.ready) Ether.tune(0.3, null); }
    if (s === 'playing') { setStatus('playing'); if (Ether.ready) Ether.settle(0.6); }
    if (s === 'error' && P.now) { clearTimeout(logT); if (Ether.ready) Ether.settle(0.6); setStatus('idle'); P.np({ meta: 'Signal lost.' }); }
  });

  // ---------------------------------------------------------------- live receivers
  function liveMeta() {
    const rx = P.rx; if (!rx || !P.live) return;
    const snr = SDR.Live.snr;
    P.np({ meta: `LIVE · ${rx.callsign || rx.name}, ${rx.loc || rx.cc}${snr != null && isFinite(snr) ? (snr < 3 ? ' · weak signal' : ` · signal ${Math.round(snr)} dB above noise`) : ''}` });
  }
  P.liveMeta = liveMeta;

  /** Listen to a frequency through a live receiver. Unless `pinned`, compares the top three
      `choices()` by measured signal first. Resolves true when audio flows. */
  P.playLive = async function (entry, { khz, mode = 'am', bw = null, rx = null, choices = null, pinned = false, fromScan = false } = {}) {
    const my = ++req;
    if (!fromScan && S.scan) S.scan.stop();
    if (Drawer.open) Drawer.close();
    Ether.init(); clearTimeout(logT);
    const cands = choices ? choices() : [];
    setNow(entry, 'live'); P.khz = khz; P.mode = mode;
    if (!pinned && cands.length > 1) {
      Stream.stop(); SDR.Live.stop();
      setStatus('tuning');
      P.np({ freq: fmtKhz(khz), name: entry.title, meta: SDR.Receivers.hasProbe(khz, mode) ? 'Choosing the clearest receiver…' : `Comparing ${Math.min(3, cands.length)} receivers for the clearest signal…` });
      Ether.tune(0.35, null);
      const best = await SDR.Receivers.clearest(cands.slice(0, 3), khz, mode);
      if (my !== req) return false;
      if (best) rx = best;
    }
    if (!rx) rx = cands[0] || null;
    if (!rx) { P.stop(); toast('No live receiver is free on this frequency right now.'); return false; }
    Stream.stop(); Ether.settle(0.2);
    P.rx = rx;
    setStatus('tuning');
    P.np({ freq: fmtKhz(khz), name: entry.title, meta: `Connecting to ${rx.callsign || rx.name} · ${rx.loc || rx.cc}…` });
    bus.emit('player:rx', rx);
    try { await SDR.Live.connect(rx, khz, mode, bw); }
    catch (e) {
      if (my !== req || /superseded/.test(e.message)) return false;
      setStatus('idle'); P.np({ meta: `${e.message}. Pick another receiver.` });
      return false;
    }
    if (my !== req) return false;
    setStatus('playing');
    document.title = `${fmtKhz(khz)} ${entry.title} · Skywave`;
    liveMeta(); armLog(entry); setMedia(entry.title, `${fmtKhz(khz)} · live via ${rx.callsign || rx.name}`);
    return true;
  };
  /** Retune the open live session (dial drag). */
  P.retune = function (khz, mode) {
    if (!P.live) return;
    P.khz = khz; if (mode) P.mode = mode;
    SDR.Live.tune(khz, mode || SDR.Live.mode);
    P.np({ freq: fmtKhz(khz) });
  };
  /** The live session is now on a different station (dial settled on it, scan stepped to it). */
  P.retarget = function (entry, khz, mode) {
    if (!P.live) return;
    if (khz != null) P.retune(khz, mode);
    setNow(entry, 'live');
    document.title = `${fmtKhz(P.khz)} ${entry.title} · Skywave`;
    armLog(entry); setMedia(entry.title, `${fmtKhz(P.khz)} · live via ${P.rx ? P.rx.callsign || P.rx.name : ''}`);
    if (!(S.scan && S.scan.on)) liveMeta();
  };
  SDR.Live.on('state', (s, info) => {
    if (P.kind !== 'live') return;
    if (s === 'ended' || s === 'error') {
      clearTimeout(logT); setStatus('idle');
      if (info && info.message) P.np({ meta: `${info.message} — press ▶ to listen again.` });
      bus.emit('player:now', P.now);
    }
  });
  SDR.Live.on('quality', () => { const t = performance.now(); if (t - metaT > 1000 && !(S.scan && S.scan.on)) { metaT = t; liveMeta(); } });

  // ---------------------------------------------------------------- stop
  P.stop = function () {
    const wasLive = P.kind === 'live' && P.status !== 'idle';
    req++;
    if (S.scan) S.scan.stop();
    Stream.stop(); SDR.Live.stop(); Ether.settle(0.3); clearTimeout(logT);
    setStatus('idle');
    if (wasLive) P.np({ meta: 'Stopped — press ▶ to listen again.' });
    bus.emit('player:now', P.now);
  };
  P.fadeOutAndStop = function (seconds = 30) {
    const vol = +$('#vol').value;
    return new Promise((resolve) => {
      const t0 = performance.now();
      const step = () => {
        const k = Math.min(1, (performance.now() - t0) / (seconds * 1000));
        Stream.setVolume(vol * (1 - k)); SDR.Live.setVolume(vol * (1 - k));
        if (k < 1 && P.status !== 'idle') setTimeout(step, 250);
        else { P.stop(); Stream.setVolume(vol); SDR.Live.setVolume(vol); resolve(); }
      };
      step();
    });
  };

  // ---------------------------------------------------------------- receiver page (drawer)
  // The receiver's own page in an iframe. Sizes: normal (resizable), min (just the bar; the
  // receiver keeps playing) and max (the whole stage). Size and height are remembered.
  const Drawer = {
    get el() { return $('#sdr-drawer'); },
    get open() { return !this.el.hidden; },
    show(url, title) {
      $('#sdr-frame').src = url; $('#sdr-pop').href = url; $('#sdr-title').textContent = title;
      this.el.style.setProperty('--top-h', $('.top').offsetHeight + 'px');
      this.size(store.get('drawerSize', 'normal') === 'max' ? 'max' : 'normal');
      this.el.hidden = false;
    },
    close() { this.el.hidden = true; $('#sdr-frame').src = 'about:blank'; },
    size(s) {
      this.el.dataset.size = s;
      if (s !== 'min') store.set('drawerSize', s);
      $('#sdr-min').title = s === 'min' ? 'Restore' : 'Minimize — keeps playing';
      $('#sdr-max').title = s === 'max' ? 'Restore size' : 'Expand';
    },
    toggleMin() { this.size(this.el.dataset.size === 'min' ? 'normal' : 'min'); },
    wire() {
      $('#sdr-close').onclick = () => this.close();
      $('#sdr-min').onclick = () => this.toggleMin();
      $('#sdr-head').onclick = () => this.toggleMin();
      $('#sdr-max').onclick = () => this.size(this.el.dataset.size === 'max' ? 'normal' : 'max');
      const saved = store.get('drawerH', null);
      if (saved) this.el.style.setProperty('--sdr-h', saved + 'px');
      const grip = $('#sdr-grip'); let y0 = null, h0 = 0;
      grip.addEventListener('pointerdown', (e) => {
        if (this.el.dataset.size !== 'normal') this.size('normal');
        y0 = e.clientY; h0 = this.el.getBoundingClientRect().height;
        this.el.classList.add('resizing'); grip.setPointerCapture(e.pointerId);
      });
      grip.addEventListener('pointermove', (e) => { if (y0 != null) this.el.style.setProperty('--sdr-h', clamp(h0 + (y0 - e.clientY), 160, innerHeight * 0.85) + 'px'); });
      const up = () => { if (y0 == null) return; y0 = null; this.el.classList.remove('resizing'); store.set('drawerH', Math.round(this.el.getBoundingClientRect().height)); };
      grip.addEventListener('pointerup', up); grip.addEventListener('pointercancel', up);
    },
  };
  P.drawer = Drawer;
  /** Open a receiver's own page inside Skywave. The secure site never opens an insecure page. */
  P.openPage = function (url, title, entry) {
    if (!/^https?:\/\//i.test(url)) return false;
    if (SECURE && !/^https:\/\//i.test(url)) return false;
    P.stop();
    if (entry && S.logbook) S.logbook.add(entry);
    Drawer.show(url, title);
    return true;
  };

  // ---------------------------------------------------------------- dock
  function updateFav() {
    const e = P.now && P.status !== 'idle' ? P.now : (S.rooms && S.rooms.current());
    $('#btn-fav').classList.toggle('on', !!(e && S.logbook && S.logbook.isFav(e)));
  }
  P.updateFav = updateFav;
  function scopeLoop() {
    const cv = $('#scope'), g = cv.getContext('2d'), w = cv.width, h = cv.height;
    const buf = new Uint8Array(1024); let t = 0;
    const frame = () => {
      requestAnimationFrame(frame);
      if (document.hidden) return;
      t += 0.016;
      g.fillStyle = 'rgba(5,4,3,0.38)'; g.fillRect(0, 0, w, h);
      g.strokeStyle = 'rgba(255,181,71,0.12)'; g.lineWidth = 1;
      g.beginPath(); for (let x = 0; x <= w; x += 30) { g.moveTo(x + 0.5, 0); g.lineTo(x + 0.5, h); } g.moveTo(0, h / 2 + 0.5); g.lineTo(w, h / 2 + 0.5); g.stroke();
      const playing = P.status === 'playing', tuning = P.status === 'tuning';
      g.strokeStyle = '#ffb547'; g.lineWidth = 1.6; g.shadowColor = '#ffb547'; g.shadowBlur = 6; g.beginPath();
      const an = P.live ? SDR.Live.analyser : Stream.analyser;
      if (an && playing) {
        an.getByteTimeDomainData(buf);
        for (let i = 0; i < w; i++) { const v = buf[Math.floor(i / w * buf.length)] / 128 - 1; g.lineTo(i, h / 2 + v * h * 0.9); }
      } else {
        const amp = tuning ? 0.32 : playing ? 0.16 : 0.03;
        for (let i = 0; i < w; i++) {
          const n = tuning ? (Math.random() - 0.5) * 1.6 : 0;
          const v = Math.sin(i * 0.09 + t * 5) * Math.sin(i * 0.013 + t * 1.3) + Math.sin(i * 0.31 + t * 9) * 0.3 + n;
          g.lineTo(i, h / 2 + v * h * amp);
        }
      }
      g.stroke(); g.shadowBlur = 0;
    };
    frame();
  }
  P.init = function () {
    $('#btn-play').onclick = () => { Ether.init(); if (P.status !== 'idle') P.stop(); else S.rooms.resume(); };
    $('#btn-next').onclick = () => { Ether.init(); S.dial.nudge(1); };
    $('#btn-prev').onclick = () => { Ether.init(); S.dial.nudge(-1); };
    $('#btn-drift').onclick = () => { Ether.init(); S.rooms.drift(); };
    $('#btn-fav').onclick = () => S.logbook.toggleFav(P.now && P.status !== 'idle' ? P.now : S.rooms.current());
    const vol = store.get('vol', 0.8), eth = store.get('ether', 0);
    $('#vol').value = vol; Stream.setVolume(vol); SDR.Live.setVolume(vol);
    $('#ether').value = eth; Ether.bed = eth * 0.12;
    $('#vol').oninput = (e) => { Stream.setVolume(+e.target.value); SDR.Live.setVolume(+e.target.value); store.set('vol', +e.target.value); };
    $('#ether').oninput = (e) => { Ether.init(); Ether.setBed(+e.target.value); store.set('ether', +e.target.value); };
    $('#vintage').onchange = (e) => { Stream.setVintage(e.target.checked); if (e.target.checked && Stream.el && !Stream.routed) toast('This stream blocks audio processing — Vintage applies to CORS-friendly stations.'); };
    Drawer.wire();
    bus.on('room', updateFav); bus.on('logbook', updateFav); bus.on('player:state', updateFav);
    scopeLoop();
  };

  S.player = P;
})();
