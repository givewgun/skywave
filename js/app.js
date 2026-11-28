/* Skywave · app.js — the atlas, the dial, and the three rooms (Broadcast, Shortwave, Logbook). */
(function () {
  'use strict';
  const { Ether, Player } = window.SkyAudio;
  const SDR = window.SkySDR;
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const SECURE = location.protocol === 'https:';
  const NS = 'http://www.w3.org/2000/svg';

  // ---------------------------------------------------------------- geometry
  const W = 1000, H = window.WORLD.H, LAT0 = window.WORLD.LAT0;
  const px = (lon) => ((lon + 180) / 360) * W;
  const py = (lat) => ((LAT0 - lat) / 360) * W;
  const unpx = (x) => (x / W) * 360 - 180;
  const unpy = (y) => LAT0 - (y / W) * 360;

  // ---------------------------------------------------------------- storage
  const store = {
    get(k, d) { try { const v = localStorage.getItem('skywave.' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem('skywave.' + k, JSON.stringify(v)); } catch (e) { /* private mode */ } },
  };

  // ---------------------------------------------------------------- reference data
  const COUNTRIES = new Map(window.WORLD.countries.map(([cc, name, flag, lat, lon, region]) => [cc, { cc, name, flag, lat, lon, region }]));
  const E = window.EIBI;
  const flagOf = (cc) => (COUNTRIES.get(cc) || {}).flag || '';
  const ituIso = (itu) => (E.itu[itu] || [''])[0];
  const ituName = (itu) => E.countries[itu] || itu;
  const langName = (code) => (code || '').split(',').map((c) => E.langs[c] || c).filter(Boolean).join(' · ') || '—';
  const targetPoint = (code) => {
    const t = E.target[code];
    if (t && t[0] != null) return [t[0], t[1]];
    const c = E.itu[code];
    if (c && c[0]) return [c[1], c[2]];
    return null;
  };
  const targetLabel = (code) => (E.target[code] && E.target[code][2]) || E.countries[code] || code || 'wide';

  // ---------------------------------------------------------------- state
  const state = {
    mode: 'broadcast',
    home: store.get('home', null) || guessHome(),
    country: null, stations: [], bcFilter: 'votes', bcTag: '', bcQuery: '', bcSearch: null,
    current: null,
    favs: store.get('favs', []), log: store.get('log', []),
    sw: { band: '', lang: '', q: '', utility: false, sort: 'best', sel: null, site: '' },
    onAir: [], kiwi: [], kiwiLive: false, counts: new Map(),
  };

  function guessHome() {
    const off = -new Date().getTimezoneOffset() / 60; // hours east of UTC
    const tz = (Intl.DateTimeFormat().resolvedOptions().timeZone || '').split('/')[0];
    const lat = { Europe: 48, America: 35, Asia: 25, Africa: 5, Australia: -30, Pacific: -15, Atlantic: 30, Indian: -10 }[tz] ?? 30;
    return { lat, lon: clamp(off * 15, -175, 175), guess: true };
  }

  // ---------------------------------------------------------------- toast
  let toastT;
  function toast(msg, ms = 3200) {
    const t = $('#toast'); t.innerHTML = msg; t.classList.add('show');
    clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), ms);
  }

  // ================================================================ Radio Browser
  const RB = {
    hosts: ['de1.api.radio-browser.info', 'de2.api.radio-browser.info', 'fi1.api.radio-browser.info', 'at1.api.radio-browser.info', 'nl1.api.radio-browser.info'],
    i: 0, ready: null,
    // Mirrors come and go. Ask the discovery list, then ping every mirror at once and keep the
    // ones that answer, fastest first. Resolves as soon as the first healthy mirror replies.
    init() {
      if (this.ready) return this.ready;
      this.ready = fetchJSON('https://all.api.radio-browser.info/json/servers', 4000)
        .then((list) => [...new Set(list.map((s) => s.name))], () => [])
        .then((found) => {
          const all = [...new Set([...found, ...this.hosts])];
          const alive = [];
          return new Promise((resolve) => {
            let pending = all.length;
            const done = () => { if (--pending === 0) { if (alive.length) this.hosts = alive; resolve(); } };
            all.forEach((h) => fetchJSON(`https://${h}/json/stats`, 6000)
              .then(() => { alive.push(h); this.hosts = [...alive, ...all.filter((x) => !alive.includes(x))]; this.i = 0; if (alive.length === 1) resolve(); })
              .catch(() => {})
              .finally(done));
          });
        });
      return this.ready;
    },
    async get(path) {
      await this.init();
      let err;
      for (let k = 0; k < this.hosts.length; k++) {
        const host = this.hosts[(this.i + k) % this.hosts.length];
        try { const r = await fetchJSON(`https://${host}/json/${path}`, 20000); this.i = (this.i + k) % this.hosts.length; return r; }
        catch (e) { err = e; }
      }
      throw err || new Error('directory unreachable');
    },
    click(id) { this.init().then(() => fetch(`https://${this.hosts[this.i]}/json/url/${id}`).catch(() => {})); },
  };
  function fetchJSON(url, ms = 8000) {
    const c = new AbortController(); const t = setTimeout(() => c.abort(), ms);
    return fetch(url, { signal: c.signal }).then((r) => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); }).finally(() => clearTimeout(t));
  }
  const normStation = (s) => ({
    type: 'bc', id: s.stationuuid, name: (s.name || '').trim() || 'Unnamed station', url: s.url_resolved || s.url, hls: !!s.hls,
    favicon: s.favicon || '', cc: (s.countrycode || '').toUpperCase(), country: s.country || '', state: s.state || '',
    tags: (s.tags || '').split(',').map((t) => t.trim()).filter(Boolean).slice(0, 6), codec: String(s.codec || '').slice(0, 12), bitrate: Number(s.bitrate) || 0,
    lat: s.geo_lat, lon: s.geo_long, votes: s.votes || 0, homepage: s.homepage || '', lang: s.language || '',
  });
  const stationQuery = (params) => 'stations/search?' + new URLSearchParams({ hidebroken: 'true', ...params });

  // ================================================================ MAP
  const map = $('#map');
  const vb = { x: 0, y: 0, w: W, h: H };
  const shapes = new Map();

  function drawLand() {
    const g = $('#land'); const frag = document.createDocumentFragment();
    for (const [cc, name, d] of window.WORLD.shapes) {
      const p = document.createElementNS(NS, 'path');
      p.setAttribute('d', d); p.setAttribute('class', 'country');
      p.dataset.cc = cc; p.dataset.name = name;
      frag.appendChild(p);
      if (cc) shapes.set(cc, (shapes.get(cc) || []).concat(p));
    }
    g.appendChild(frag);
    let s = '';
    for (let lon = -150; lon <= 150; lon += 30) s += `M${px(lon)} 0V${H}`;
    for (let lat = -30; lat <= 60; lat += 30) if (lat) s += `M0 ${py(lat)}H${W}`;
    $('#graticule').innerHTML = `<path d="${s}"/><path class="eq" d="M0 ${py(0)}H${W}M0 ${py(23.44)}H${W}M0 ${py(-23.44)}H${W}"/>`;
  }

  // Night & greyline: per-pixel sun elevation, two passes, composited and set as an SVG image.
  const nightCv = Object.assign(document.createElement('canvas'), { width: 720, height: Math.round(720 * H / W) });
  const glowCv = Object.assign(document.createElement('canvas'), { width: nightCv.width, height: nightCv.height });
  const outCv = Object.assign(document.createElement('canvas'), { width: nightCv.width, height: nightCv.height });
  function drawNight() {
    const sun = Sky.subsolar();
    const w = nightCv.width, h = nightCv.height;
    const nd = nightCv.getContext('2d').createImageData(w, h), gd = glowCv.getContext('2d').createImageData(w, h);
    const sd = Math.sin(sun.lat * Math.PI / 180), cd = Math.cos(sun.lat * Math.PI / 180);
    for (let y = 0; y < h; y++) {
      const lat = unpy(((y + 0.5) / h) * H) * Math.PI / 180, sl = Math.sin(lat), cl = Math.cos(lat);
      for (let x = 0; x < w; x++) {
        const lon = unpx(((x + 0.5) / w) * W);
        const el = Math.asin(clamp(sl * sd + cl * cd * Math.cos((lon - sun.lon) * Math.PI / 180), -1, 1)) * 180 / Math.PI;
        const i = (y * w + x) * 4;
        const t = clamp((0.5 - el) / 18.5, 0, 1), dark = t * t * (3 - 2 * t);
        nd.data[i] = 3; nd.data[i + 1] = 6; nd.data[i + 2] = 18; nd.data[i + 3] = dark * 178;
        const gl = Math.exp(-(((el + 3.5) / 3.4) ** 2));
        gd.data[i] = 255; gd.data[i + 1] = 166; gd.data[i + 2] = 64; gd.data[i + 3] = gl * 52;
      }
    }
    nightCv.getContext('2d').putImageData(nd, 0, 0); glowCv.getContext('2d').putImageData(gd, 0, 0);
    const o = outCv.getContext('2d'); o.clearRect(0, 0, w, h);
    o.drawImage(nightCv, 0, 0); o.globalCompositeOperation = 'lighter'; o.drawImage(glowCv, 0, 0); o.globalCompositeOperation = 'source-over';
    $('#night').setAttribute('href', outCv.toDataURL('image/png'));
    const sx = px(sun.lon), sy = py(sun.lat);
    let rays = '';
    for (let a = 0; a < 8; a++) { const r = a * Math.PI / 4; rays += `<line class="sun-ray" x1="${sx + Math.cos(r) * 5}" y1="${sy + Math.sin(r) * 5}" x2="${sx + Math.cos(r) * 8}" y2="${sy + Math.sin(r) * 8}"/>`; }
    $('#sun-layer').innerHTML = `<g class="sun-g" data-x="${sx}" data-y="${sy}">${rays}<circle class="sun" cx="${sx}" cy="${sy}" r="3"/></g>`;
    return sun;
  }

  // zoom & pan
  const zoomK = () => vb.w / W;
  function setView(x, y, w) {
    w = clamp(w, W / 10, W); const h = w * H / W;
    vb.w = w; vb.h = h; vb.x = clamp(x, 0, W - w); vb.y = clamp(y, 0, H - h);
    map.setAttribute('viewBox', `${vb.x} ${vb.y} ${vb.w} ${vb.h}`);
    scaleMarkers();
  }
  function zoomAt(f, cx = vb.x + vb.w / 2, cy = vb.y + vb.h / 2) {
    const nw = clamp(vb.w / f, W / 10, W); const k = nw / vb.w;
    setView(cx - (cx - vb.x) * k, cy - (cy - vb.y) * k, nw);
  }
  /** Animate the map so every point is in view (with room around it). */
  let flyAnim = 0;
  function flyTo(points, minW = 150) {
    const pts = points.filter((p) => p && Number.isFinite(p[0]) && Number.isFinite(p[1]));
    if (!pts.length) return;
    const lons = pts.map((p) => p[1]), ys = pts.map((p) => py(p[0]));
    const wide = Math.max(...lons) - Math.min(...lons) > 200; // would wrap the antimeridian: show the world
    const x0 = wide ? 0 : px(Math.min(...lons)), x1 = wide ? W : px(Math.max(...lons));
    const y0 = Math.min(...ys), y1 = Math.max(...ys);
    const padX = Math.max(28, (x1 - x0) * 0.2), padY = Math.max(22, (y1 - y0) * 0.3);
    const w = Math.min(W, Math.max(minW, x1 - x0 + 2 * padX, (y1 - y0 + 2 * padY) * W / H));
    const to = { x: (x0 + x1) / 2 - w / 2, y: (y0 + y1) / 2 - (w * H / W) / 2, w };
    const from = { ...vb }, t0 = performance.now();
    const dur = matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 700;
    cancelAnimationFrame(flyAnim);
    const step = (t) => {
      const k = dur ? clamp((t - t0) / dur, 0, 1) : 1, e = 1 - Math.pow(1 - k, 3);
      setView(from.x + (to.x - from.x) * e, from.y + (to.y - from.y) * e, from.w + (to.w - from.w) * e);
      if (k < 1) flyAnim = requestAnimationFrame(step);
    };
    flyAnim = requestAnimationFrame(step);
  }
  function focusOn(lat, lon, w = 260) { setView(px(lon) - w / 2, py(lat) - (w * H / W) / 2, w); }
  function svgPoint(evt) {
    const r = map.getBoundingClientRect();
    const s = Math.min(r.width / vb.w, r.height / vb.h);
    const ox = (r.width - vb.w * s) / 2, oy = (r.height - vb.h * s) / 2;
    return { x: vb.x + (evt.clientX - r.left - ox) / s, y: vb.y + (evt.clientY - r.top - oy) / s };
  }
  function scaleMarkers() {
    const k = zoomK();
    $$('[data-r]', map).forEach((c) => c.setAttribute('r', (+c.dataset.r * Math.max(k, 0.18)).toFixed(2)));
    // Labels keep a constant on-screen size (data-fs is in CSS pixels) whatever the zoom.
    const r = map.getBoundingClientRect(), s = Math.min(r.width / vb.w, r.height / vb.h) || 1;
    $$('[data-fs]', map).forEach((t) => { const fs = +t.dataset.fs / s; t.setAttribute('font-size', fs.toFixed(2)); t.setAttribute('stroke-width', (fs * 0.28).toFixed(2)); });
    $$('.sun-g', map).forEach((g) => g.setAttribute('transform', `translate(${g.dataset.x} ${g.dataset.y}) scale(${Math.max(k, 0.25)}) translate(${-g.dataset.x} ${-g.dataset.y})`));
  }
  function circle(cls, lat, lon, r, extra = {}) {
    const c = document.createElementNS(NS, 'circle');
    c.setAttribute('class', cls); c.setAttribute('cx', px(lon).toFixed(1)); c.setAttribute('cy', py(lat).toFixed(1));
    c.dataset.r = r; c.setAttribute('r', r * Math.max(zoomK(), 0.18));
    for (const k in extra) c.dataset[k] = extra[k];
    return c;
  }

  function wireMap() {
    let down = null, moved = false;
    map.addEventListener('pointerdown', (e) => { if (e.pointerType === 'mouse' && e.button !== 0) return; down = { x: e.clientX, y: e.clientY, vx: vb.x, vy: vb.y }; moved = false; map.setPointerCapture(e.pointerId); });
    map.addEventListener('pointermove', (e) => {
      if (down) {
        const dx = e.clientX - down.x, dy = e.clientY - down.y;
        if (Math.hypot(dx, dy) > 4) { moved = true; map.classList.add('dragging'); }
        if (moved) { const r = map.getBoundingClientRect(); const s = Math.min(r.width / vb.w, r.height / vb.h); setView(down.vx - dx / s, down.vy - dy / s, vb.w); }
        return;
      }
      hover(e);
    });
    map.addEventListener('pointerup', (e) => {
      map.classList.remove('dragging');
      if (down && !moved) mapClick(e);
      down = null;
    });
    map.addEventListener('pointerleave', () => { $('#map-tip').hidden = true; });
    map.addEventListener('pointercancel', () => { down = null; map.classList.remove('dragging'); });
    map.addEventListener('wheel', (e) => { e.preventDefault(); const p = svgPoint(e); zoomAt(e.deltaY < 0 ? 1.25 : 0.8, p.x, p.y); }, { passive: false });
    $('#zoom-in').onclick = () => zoomAt(1.5);
    $('#zoom-out').onclick = () => zoomAt(1 / 1.5);
    $('#zoom-reset').onclick = () => setView(0, 0, W);
    new ResizeObserver(() => scaleMarkers()).observe(map);
    $('#toggle-rx').onclick = (e) => { e.currentTarget.classList.toggle('on'); $('.atlas').classList.toggle('no-rx'); };
  }

  function hitTarget(e) {
    const el = document.elementFromPoint(e.clientX, e.clientY);
    return el && el.closest ? el : null;
  }
  function hover(e) {
    const el = hitTarget(e); const tip = $('#map-tip');
    if (!el) { tip.hidden = true; return; }
    let html = '';
    if (el.classList.contains('country')) {
      const cc = el.dataset.cc, n = state.counts.get(cc);
      html = `<b>${esc(flagOf(cc))} ${esc(el.dataset.name)}</b>` + (state.mode === 'broadcast' && n ? ` <span class="d">${n.toLocaleString()} stations</span>` : '');
    } else if (el.classList.contains('tx')) {
      const list = state.onAir.filter((b) => b.key === el.dataset.key);
      html = `<b>${esc(list[0].site || ituName(list[0].txc))}</b> <span class="d">${esc(ituName(list[0].txc))} · ${list.length} on air</span>`;
    } else if (el.classList.contains('ux')) {
      const r = SDR.Receivers.list.find((x) => x.host === el.dataset.host);
      html = r ? `<b>${esc(r.callsign || r.name)}</b> <span class="d">${esc(r.loc)}</span><br><span class="d">live receiver · ${r.free} free · click to listen through it</span>` : '';
    } else if (el.classList.contains('rx')) {
      const k = state.kiwi[+el.dataset.i];
      html = `<b>${esc(k.name)}</b><br><span class="d">${k.users}/${k.max} listeners · click to open</span>`;
    } else if (el.classList.contains('home')) html = '<b>Your listening post</b>';
    if (!html) { tip.hidden = true; return; }
    const r = $('.atlas').getBoundingClientRect();
    tip.innerHTML = html; tip.hidden = false;
    tip.style.left = clamp(e.clientX - r.left, 80, r.width - 80) + 'px'; tip.style.top = (e.clientY - r.top) + 'px';
  }

  let pickingHome = false;
  function mapClick(e) {
    if (pickingHome) {
      const p = svgPoint(e); setHome({ lat: +unpy(p.y).toFixed(2), lon: +unpx(p.x).toFixed(2) });
      pickingHome = false; $('.atlas').classList.remove('picking'); toast('Listening post set.'); return;
    }
    const el = hitTarget(e); if (!el) return;
    if (el.classList.contains('ux')) {
      const r = SDR.Receivers.list.find((x) => x.host === el.dataset.host); const b = state.sw.sel;
      if (!r) return;
      if (!b) { toast('Pick a station first, then choose a receiver.'); return; }
      const ok = SDR.Receivers.rank(b.khz).find((x) => x.host === r.host);
      if (!ok) { toast(`${esc(r.callsign || r.name)} can't take this frequency right now.`); return; }
      state.sw.rx = { ...ok, km: Sky.distance(targetPoint(b.target) || (b.lat != null ? [b.lat, b.lon] : [state.home.lat, state.home.lon]), [ok.lat, ok.lon]) }; state.sw.rxFor = b.id; state.sw.rxPinned = true; Ether.init(); playLive(b, state.sw.rx); return;
    }
    if (el.classList.contains('rx')) { const k = state.kiwi[+el.dataset.i]; openReceiver(k, state.sw.sel); return; }
    if (el.classList.contains('tx')) { setMode('shortwave'); state.sw.site = el.dataset.key; renderShortwave(); return; }
    if (el.classList.contains('country') && el.dataset.cc) {
      if (state.mode !== 'broadcast') setMode('broadcast');
      openCountry(el.dataset.cc);
    }
  }

  function drawHome() {
    const g = $('#pin-layer'); $$('.home, .home-ring', g).forEach((n) => n.remove());
    const h = state.home;
    g.appendChild(circle('home-ring', h.lat, h.lon, 7));
    g.appendChild(circle('home', h.lat, h.lon, 2.6));
  }
  function drawPin(lat, lon) {
    const g = $('#pin-layer'); $$('.pin, .pin-core, .ping', g).forEach((n) => n.remove());
    if (lat == null) return;
    g.appendChild(circle('ping', lat, lon, 5)); g.appendChild(circle('pin', lat, lon, 5)); g.appendChild(circle('pin-core', lat, lon, 1.8));
  }

  function paintCountries() {
    const max = Math.max(1, ...state.counts.values());
    for (const [cc, paths] of shapes) {
      const n = state.counts.get(cc) || 0;
      paths.forEach((p) => { p.classList.toggle('has', n > 0); p.style.setProperty('--d', n ? (Math.log(n + 1) / Math.log(max + 1)).toFixed(3) : 0); });
    }
  }
  function selectCountryShape(cc) { $$('.country.sel').forEach((p) => p.classList.remove('sel')); (shapes.get(cc) || []).forEach((p) => p.classList.add('sel')); }

  function legend() {
    $('#legend').innerHTML = state.mode === 'shortwave'
      ? '<span><i style="background:var(--amber)"></i>transmitter on air</span><span><i style="background:var(--cyan)"></i>public SDR</span><span><i class="grey"></i>greyline</span>'
      : '<span><i style="background:color-mix(in srgb,#182033,#ffb547 40%)"></i>more stations</span><span><i style="background:var(--cyan)"></i>you</span><span><i class="grey"></i>greyline</span>';
  }

  // ================================================================ SKY & CLOCKS
  let sun = null;
  function tick() {
    const now = new Date();
    $('#utc').textContent = now.toISOString().slice(11, 16);
    $('#local').textContent = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
  }
  function skyMinute() {
    sun = drawNight(); scaleMarkers();
    const el = Sky.elevation(state.home.lat, state.home.lon, sun);
    const adv = Sky.bandAdvice(el);
    const chip = $('#sky-chip'); chip.dataset.mood = adv.mood;
    $('#sky-text').textContent = `${adv.text} Try ${adv.bands.slice(0, 3).join(' · ')}`;
    chip.title = `Sun ${el.toFixed(0)}° at your ${state.home.guess ? 'estimated ' : ''}location. Click to set your listening post.`;
    state.advice = adv;
    if (state.mode === 'shortwave') renderShortwave(true); else computeOnAir();
  }
  function setHome(h) {
    state.home = { lat: h.lat, lon: h.lon, guess: false }; store.set('home', state.home);
    drawHome(); skyMinute();
    $('#home-now').textContent = `Set to ${h.lat.toFixed(1)}°, ${h.lon.toFixed(1)}°`;
  }
  function wireHome() {
    const dlg = $('#home-dialog');
    $('#sky-chip').onclick = () => {
      $('#home-now').textContent = state.home.guess ? 'Currently estimated from your time zone.' : `Currently ${state.home.lat.toFixed(1)}°, ${state.home.lon.toFixed(1)}°`;
      if (!dlg.open) dlg.showModal();
    };
    $('#home-geo').onclick = () => {
      if (!navigator.geolocation) return toast('Location not available here.');
      navigator.geolocation.getCurrentPosition((p) => { setHome({ lat: +p.coords.latitude.toFixed(2), lon: +p.coords.longitude.toFixed(2) }); dlg.close(); toast('Listening post set from your location.'); },
        () => toast('Location was refused — click the map instead.'), { timeout: 8000 });
    };
    $('#home-pick').onclick = () => { dlg.close(); pickingHome = true; $('.atlas').classList.add('picking'); toast('Click your spot on the map.'); };
  }

  // ================================================================ DIAL
  const Dial = {
    cv: $('#dial'), items: [], segs: [], offset: 0, vel: 0, dragging: false, anim: 0, lastKey: null, kind: 'bc', settleT: 0,
    set(items, segs, kind, keepKey) {
      if (!this.dragging) { cancelAnimationFrame(this.anim); clearTimeout(this.settleT); }
      this.items = items; this.segs = segs; this.kind = kind; this.targetKey = null;
      const k = (keepKey != null && items.find((i) => i.key === keepKey)) || items.find((i) => i.key === this.lastKey);
      if (!this.dragging) this.offset = k ? k.x : items.length ? items[0].x : 0;
      this.offset = clamp(this.offset, 0, this.width());
      this.draw();
    },
    width() { return this.items.length ? Math.max(this.items[this.items.length - 1].x, (this.segs[this.segs.length - 1] || { x1: 0 }).x1) : 0; },
    nearest(x = this.offset) {
      let best = null, bd = Infinity;
      for (const it of this.items) { const d = Math.abs(it.x - x); if (d < bd) { bd = d; best = it; } }
      return best ? { it: best, d: bd } : null;
    },
    draw() {
      const cv = this.cv, dpr = devicePixelRatio || 1, w = cv.clientWidth, h = cv.clientHeight;
      const cw = Math.round(w * dpr), ch = Math.round(h * dpr);
      if (cv.width !== cw || cv.height !== ch) { cv.width = cw; cv.height = ch; }
      const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h);
      const ox = w / 2 - this.offset;
      g.font = '10px "IBM Plex Mono", monospace'; g.textBaseline = 'alphabetic';
      if (this.kind === 'sw') {
        for (const s of this.segs) {
          if (s.x1 + ox < -50 || s.x0 + ox > w + 120) continue;
          g.fillStyle = 'rgba(255,181,71,0.035)'; g.fillRect(s.x0 + ox, 0, s.x1 - s.x0, h);
          for (let f = Math.ceil(s.lo / s.step) * s.step; f <= s.hi; f += s.step) {
            const x = s.x0 + (f - s.lo) * s.scale + ox; if (x < -5 || x > w + 5) continue;
            const major = f % (s.step * 10) === 0, mid = f % (s.step * 5) === 0;
            g.strokeStyle = major ? 'rgba(236,227,207,0.5)' : 'rgba(236,227,207,0.18)';
            g.beginPath(); g.moveTo(x + 0.5, h); g.lineTo(x + 0.5, h - (major ? 14 : mid ? 9 : 5)); g.stroke();
            if (major) { g.fillStyle = 'rgba(236,227,207,0.45)'; g.textAlign = 'center'; g.fillText(f >= 2000 ? (f / 1000).toFixed(1) : String(f), x, h - 17); }
          }
          g.fillStyle = 'rgba(255,207,133,0.75)'; g.textAlign = 'right'; g.font = 'italic 15px Fraunces, Georgia, serif';
          g.fillText(s.label, s.x0 + ox - 14, 40); g.font = '10px "IBM Plex Mono", monospace';
        }
      } else {
        for (let x = (Math.floor((-ox) / 15)) * 15; x < -ox + w + 15; x += 15) {
          const X = x + ox, major = Math.round(x / 15) % 6 === 0;
          g.strokeStyle = major ? 'rgba(236,227,207,0.35)' : 'rgba(236,227,207,0.14)';
          g.beginPath(); g.moveTo(X + 0.5, h); g.lineTo(X + 0.5, h - (major ? 10 : 5)); g.stroke();
        }
      }
      // station marks
      const near = this.nearest();
      let lastLabel = -1e9;
      g.textAlign = 'center';
      for (const it of this.items) {
        const X = it.x + ox; if (X < -60 || X > w + 60) continue;
        const isNear = near && near.it === it && near.d < 6;
        g.fillStyle = isNear ? '#fff1c9' : it.good ? 'rgba(159,207,138,0.9)' : 'rgba(255,181,71,0.85)';
        g.fillRect(X - 1, 25, 2, this.kind === 'sw' ? 10 : 12);
        if (X - lastLabel > 74 || isNear) {
          g.fillStyle = isNear ? '#fff1c9' : 'rgba(236,227,207,0.55)';
          g.font = (isNear ? '500 ' : '') + '10.5px Inter, system-ui, sans-serif';
          const t = it.label.length > 13 ? it.label.slice(0, 12) + '…' : it.label;
          g.fillText(t, X, 19);
          lastLabel = X;
        }
      }
    },
    /** Frequency under the needle on the shortwave scale, or null between bands. */
    khzAt(x = this.offset) {
      const s = this.segs.find((g) => x >= g.x0 && x <= g.x1);
      return s ? Math.round(s.lo + (x - s.x0) / s.scale) : null;
    },
    scan() {
      const n = this.nearest(); if (!n) return;
      const dist = n.d;
      if (this.kind === 'sw' && SDR.Live.active) {
        // A live receiver is open: really tune it. Its own band noise replaces the synthesized static.
        const k = this.khzAt();
        if (k) { SDR.Live.tune(k, SDR.Live.mode); $('#np-freq').textContent = fmtKhz(k); }
        if (dist < 6 && n.it.key !== this.peekKey) { this.peekKey = n.it.key; peek(n.it); }
        return;
      }
      const beat = this.kind === 'sw' ? (dist / (n.it.scale || 1)) * 1000 : dist * 45;
      Ether.tune(clamp(0.25 + dist / 30, 0.25, 1), dist < 60 ? beat : null);
      if (dist < 6 && n.it.key !== this.peekKey) { this.peekKey = n.it.key; peek(n.it); }
    },
    settle() {
      const n = this.nearest(); if (!n) { Ether.settle(); return; }
      const target = n.it.x, from = this.offset, t0 = performance.now();
      cancelAnimationFrame(this.anim); clearTimeout(this.settleT);
      const step = (t) => {
        const k = clamp((t - t0) / 260, 0, 1), e = 1 - (1 - k) ** 3;
        this.offset = from + (target - from) * e; this.draw(); this.scan();
        if (k < 1) this.anim = requestAnimationFrame(step);
        else { this.lastKey = n.it.key; Ether.settle(0.2); onDialSelect(n.it); }
      };
      this.anim = requestAnimationFrame(step);
    },
    goto(key, select = false) {
      const it = this.items.find((i) => i.key === key); if (!it) return;
      cancelAnimationFrame(this.anim); clearTimeout(this.settleT); this.targetKey = key;
      const from = this.offset, t0 = performance.now(), dur = clamp(Math.abs(it.x - from) / 3, 200, 700);
      const step = (t) => {
        const k = clamp((t - t0) / dur, 0, 1), e = k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2;
        this.offset = from + (it.x - from) * e; this.draw();
        if (select && Ether.ready) this.scan();
        if (k < 1) this.anim = requestAnimationFrame(step); else { this.lastKey = key; this.targetKey = null; if (select) { Ether.settle(0.2); onDialSelect(it); } }
      };
      this.anim = requestAnimationFrame(step);
    },
    nudge(dir) {
      if (!this.items.length) return;
      stopScan(true);
      const pending = this.targetKey && this.items.find((i) => i.key === this.targetKey);
      const n = pending ? { it: pending, d: 0 } : this.nearest(); let idx = this.items.indexOf(n.it);
      if (n.d < 3 || Math.sign(n.it.x - this.offset) !== dir) idx += dir;
      idx = clamp(idx, 0, this.items.length - 1);
      this.goto(this.items[idx].key, true);
    },
    wire() {
      const cv = this.cv; let lastX = 0, lastT = 0;
      cv.addEventListener('pointerdown', (e) => {
        stopScan(true);
        cancelAnimationFrame(this.anim); clearTimeout(this.settleT); this.targetKey = null; this.dragging = true; lastX = e.clientX; lastT = performance.now(); this.vel = 0;
        cv.setPointerCapture(e.pointerId); Ether.init();
      });
      cv.addEventListener('pointermove', (e) => {
        if (!this.dragging) return;
        const dx = e.clientX - lastX, now = performance.now();
        this.vel = dx / Math.max(1, now - lastT); lastX = e.clientX; lastT = now;
        this.offset = clamp(this.offset - dx, 0, this.width()); this.draw(); this.scan();
      });
      const up = () => {
        if (!this.dragging) return; this.dragging = false;
        let v = performance.now() - lastT > 80 ? 0 : clamp(this.vel * 16, -28, 28), last = performance.now(); // capped: a flick crosses a band, not the whole scale
        const coast = (t = performance.now()) => {
          const dt = Math.max(1, t - last); last = t;
          if (Math.abs(v) < 0.6) { this.settle(); return; }
          const next = clamp(this.offset - v * dt / 16.7, 0, this.width());
          if (next === this.offset) { this.settle(); return; }
          this.offset = next; v *= Math.pow(0.93, dt / 16.7); this.draw(); this.scan();
          this.anim = requestAnimationFrame(coast);
        };
        this.anim = requestAnimationFrame(coast);
      };
      cv.addEventListener('pointerup', up); cv.addEventListener('pointercancel', up);
      cv.addEventListener('wheel', (e) => {
        e.preventDefault(); stopScan(true); Ether.init(); cancelAnimationFrame(this.anim);
        this.offset = clamp(this.offset + (Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY) * 0.6, 0, this.width());
        this.draw(); this.scan();
        clearTimeout(this.settleT); this.settleT = setTimeout(() => this.settle(), 260);
      }, { passive: false });
      cv.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); e.stopPropagation(); this.nudge(e.key === 'ArrowLeft' ? -1 : 1); }
      });
      new ResizeObserver(() => this.draw()).observe(cv);
    },
  };

  function peek(it) {
    if (it.kind === 'bc') { $('#np-name').textContent = it.ref.name; $('#np-meta').textContent = [flagOf(it.ref.cc), it.ref.state || it.ref.country, it.ref.tags.slice(0, 3).join(', ')].filter(Boolean).join(' · '); $('#np-freq').textContent = ''; }
    else { $('#np-freq').textContent = fmtKhz(it.ref.khz); $('#np-name').textContent = it.ref.station; $('#np-meta').textContent = `${langName(it.ref.lng)} → ${targetLabel(it.ref.target)}`; }
  }
  function onDialSelect(it) {
    if (it.kind === 'bc') { if (!state.current || state.current.id !== it.ref.id || !Player.playing) playStation(it.ref); }
    else if (!state.sw.sel || state.sw.sel.khz !== it.ref.khz) selectBroadcast(it.ref, { fromDial: true });
  }

  function bcDialItems() {
    const list = visibleStations();
    return list.map((s, i) => ({ key: s.id, x: 40 + i * 90, label: s.name, kind: 'bc', ref: s }));
  }
  function swDialItems(list) {
    const segs = []; const items = []; let x = 40;
    const used = Sky.BANDS.filter((b) => list.some((r) => r.khz >= b.lo && r.khz <= b.hi));
    for (const b of used) {
      const scale = b.id === 'MW' ? 0.42 : b.id === 'LW' ? 1.2 : 1.15;
      const step = b.id === 'MW' || b.id === 'LW' ? 9 : 5;
      const seg = { x0: x, x1: x + (b.hi - b.lo) * scale, lo: b.lo, hi: b.hi, scale, step: step === 9 ? 9 : 10, label: b.id };
      segs.push(seg);
      const seen = new Set();
      for (const r of list.filter((r) => r.khz >= b.lo && r.khz <= b.hi).sort((a, c) => a.khz - c.khz)) {
        if (seen.has(r.khz)) continue; seen.add(r.khz);
        items.push({ key: 'k' + r.khz, x: seg.x0 + (r.khz - b.lo) * scale, label: r.station, kind: 'sw', ref: r, scale, good: r.score >= 0.6 });
      }
      x = seg.x1 + 110;
    }
    return { items, segs };
  }

  // ================================================================ BROADCAST
  const DESK = [
    ['BBC World Service', 'BBC World Service', 'GB'], ['RFI Monde', 'RFI Monde', 'FR'], ['RNZ Pacific', 'RNZ Pacific', 'NZ'],
    ['Radio Exterior de España', 'Radio Exterior', 'ES'], ['NHK World Radio Japan', 'NHK World', 'JP'], ['KBS World Radio', 'KBS World', 'KR'],
    ['Radio Taiwan International', 'Radio Taiwan International', 'TW'], ['VOV5 · Voice of Vietnam', 'VOV5', 'VN'], ['Radio Habana Cuba', 'Radio Habana', 'CU'],
    ['Voice of Turkey', 'Voice of Turkey', 'TR'], ['Radio Romania International', 'Radio Romania International', 'RO'], ['WRMI Radio Miami International', 'WRMI', 'US'],
    ['Vatican News', 'Vatican News', 'VA'], ['ABC Radio Australia', 'Radio Australia', 'AU'], ['Channel Africa', 'Channel Africa', 'ZA'], ['Radio Thailand World Service', 'Radio Thailand', 'TH'],
  ];

  function applyCounts(list) {
    state.counts.clear();
    for (const c of list) { const cc = (c.iso_3166_1 || '').toUpperCase(); if (cc) state.counts.set(cc, (state.counts.get(cc) || 0) + c.stationcount); }
    paintCountries(); if (state.mode === 'broadcast' && !state.country) renderBroadcast();
  }
  async function loadCounts() {
    const cached = store.get('counts', null) || (window.WORLD.rbCounts ? { at: 0, list: window.WORLD.rbCounts } : null);
    if (cached && cached.list) applyCounts(cached.list); // instant paint; refreshed below
    if (cached && Date.now() - cached.at < 12 * 3600e3) return;
    try {
      const list = (await RB.get('countries?hidebroken=true')).map((c) => ({ iso_3166_1: c.iso_3166_1, stationcount: c.stationcount }));
      applyCounts(list); store.set('counts', { at: Date.now(), list });
      state.rbFailed = false;
    } catch (e) {
      if (state.counts.size) return;
      state.rbFailed = true; toast('Station directory is unreachable right now — shortwave still works.');
      if (state.mode === 'broadcast' && !state.country) renderBroadcast();
    }
  }

  let countryReq = 0;
  async function openCountry(cc, { quiet = false } = {}) {
    const req = ++countryReq;
    state.country = cc; state.bcTag = ''; state.bcQuery = ''; state.bcSearch = null; $('#bc-search').value = '';
    selectCountryShape(cc);
    const c = COUNTRIES.get(cc); if (c && !quiet) focusOn(c.lat, c.lon, cc === 'RU' || cc === 'US' || cc === 'CA' || cc === 'CN' || cc === 'BR' || cc === 'AU' ? 420 : 200);
    setHash({ c: cc });
    renderBroadcast(true);
    try {
      const list = await RB.get(stationQuery({ countrycode: cc, order: state.bcFilter, reverse: 'true', limit: '400' }));
      if (req !== countryReq) return;
      state.stations = dedupe(list.map(normStation));
    } catch (e) { if (req !== countryReq) return; state.stations = []; toast('Could not reach the station directory.'); }
    renderBroadcast();
  }
  function dedupe(list) {
    const seen = new Set();
    return list.filter((s) => { const k = (s.name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '') || s.id) + '|' + s.cc; if (seen.has(k) || !s.url) return false; seen.add(k); return true; });
  }
  function visibleStations() {
    if (state.bcSearch) return state.bcSearch;
    let l = state.stations;
    if (state.bcTag) l = l.filter((s) => s.tags.some((t) => t.toLowerCase() === state.bcTag));
    if (state.bcQuery) { const q = state.bcQuery.toLowerCase(); l = l.filter((s) => (s.name + ' ' + s.tags.join(' ') + ' ' + s.state).toLowerCase().includes(q)); }
    return l;
  }

  function stationRow(s, extra = '') {
    const fav = isFav(s);
    const active = state.current && state.current.id === s.id;
    const mono = esc((s.name.match(/[\p{L}\p{N}]/u) || ['·'])[0].toUpperCase());
    const logo = s.favicon && /^https?:/.test(s.favicon) ? `<img src="${esc(s.favicon.replace(/^http:/, 'https:'))}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.replaceWith(document.createTextNode('${mono}'))">` : mono;
    const where = [s.state, s.cc !== state.country ? `${flagOf(s.cc)} ${s.country}` : ''].filter(Boolean).join(' · ');
    return `<button class="row-item${active ? ' active' : ''}" data-id="${esc(s.id)}">
      <span class="logo">${logo}</span>
      <span class="t"><div class="n">${fav ? '<span class="fav-on">★</span> ' : ''}${esc(s.name)}</div><div class="s">${esc([where, s.tags.slice(0, 3).join(', ')].filter(Boolean).join(' — ') || '—')}</div></span>
      <span class="r"><span>${esc(s.codec || '')}${s.bitrate ? ' ' + s.bitrate : ''}</span>${extra}</span></button>`;
  }

  let bcRenderT;
  function renderBroadcast(loading = false) {
    const list = $('#bc-list'), crumbs = $('#bc-crumbs'), chips = $('#bc-chips');
    if (!state.country) {
      crumbs.innerHTML = `<h2>The world, tuned in</h2><span class="count">${state.counts.size ? [...state.counts.values()].reduce((a, b) => a + b, 0).toLocaleString() + ' stations' : ''}</span>`;
      chips.innerHTML = '';
      if (state.bcSearch) { list.innerHTML = `<div class="sec-label">Search results</div>` + (state.bcSearch.length ? state.bcSearch.map((s) => stationRow(s)).join('') : '<div class="empty">Nothing on that wavelength.</div>'); }
      else {
        const desk = DESK.map(([n, , cc], i) => `<button class="row-item desk" data-desk="${i}"><span class="logo country-row">${flagOf(cc)}</span><span class="t"><div class="n">${esc(n)}</div><div class="s">International service · also on shortwave</div></span><span class="r">▶</span></button>`).join('');
        const cs = [...state.counts.entries()].filter(([cc]) => COUNTRIES.has(cc)).sort((a, b) => b[1] - a[1]);
        const max = cs.length ? cs[0][1] : 1;
        const rows = cs.map(([cc, n]) => { const c = COUNTRIES.get(cc); return `<button class="row-item country-row" data-cc="${cc}"><span class="logo">${c.flag}</span><span class="t"><div class="n">${esc(c.name)}</div><div class="s"><span class="bar" style="width:${Math.max(3, Math.log(n + 1) / Math.log(max + 1) * 140)}px"></span></div></span><span class="r">${n.toLocaleString()}</span></button>`; }).join('');
        list.innerHTML = `<div class="sec-label">World service desk</div>${desk}<div class="sec-label">Every country · ${cs.length}</div>${rows || (state.rbFailed ? '<div class="empty">The directory is out of range.<small><button class="btn ghost" data-retry>Try again</button></small></div>' : '<div class="empty">Listening for the directory…</div>')}`;
      }
      Dial.set(bcDialItems(), [], 'bc', state.current && state.current.id);
      return;
    }
    const c = COUNTRIES.get(state.country) || { name: state.country, flag: '' };
    crumbs.innerHTML = `<button class="back" data-back>← world</button><span class="flag">${c.flag}</span><h2>${esc(c.name)}</h2><span class="count">${loading ? 'tuning…' : state.stations.length + ' stations'}</span>`;
    const tags = new Map();
    state.stations.forEach((s) => s.tags.forEach((t) => { const k = t.toLowerCase(); if (k.length > 2 && k.length < 18) tags.set(k, (tags.get(k) || 0) + 1); }));
    const top = [...tags.entries()].sort((a, b) => b[1] - a[1]).slice(0, 9).map(([t]) => t);
    chips.innerHTML = [['votes', 'Loved'], ['clickcount', 'Most played'], ['clicktrend', 'Trending']].map(([k, l]) => `<button class="chip" data-order="${k}" aria-pressed="${state.bcFilter === k}">${l}</button>`).join('')
      + top.map((t) => `<button class="chip" data-tag="${esc(t)}" aria-pressed="${state.bcTag === t}">${esc(t)}</button>`).join('');
    if (loading) { list.innerHTML = '<div class="empty">Tuning in…</div>'; return; }
    const vis = visibleStations();
    list.innerHTML = vis.length ? vis.map((s) => stationRow(s)).join('') : '<div class="empty">Silence on this band.<small>Try another tag, or search the whole world.</small></div>';
    Dial.set(bcDialItems(), [], 'bc', state.current && state.current.id);
  }

  function wireBroadcast() {
    $('#bc-list').addEventListener('click', (e) => {
      const b = e.target.closest('button'); if (!b) return;
      if ('retry' in b.dataset) { state.rbFailed = false; renderBroadcast(); loadCounts(); return; }
      if (b.dataset.cc) openCountry(b.dataset.cc);
      else if (b.dataset.desk) playDesk(+b.dataset.desk);
      else if (b.dataset.id) { const s = visibleStations().find((x) => x.id === b.dataset.id) || state.deskCache?.[b.dataset.id]; if (s) { playStation(s); Dial.goto(s.id); } }
    });
    $('#bc-crumbs').addEventListener('click', (e) => { if (e.target.closest('[data-back]')) goWorld(); });
    $('#bc-chips').addEventListener('click', (e) => {
      const b = e.target.closest('.chip'); if (!b) return;
      if (b.dataset.order) { state.bcFilter = b.dataset.order; openCountry(state.country, { quiet: true }); }
      else { state.bcSearch = null; state.bcTag = state.bcTag === b.dataset.tag ? '' : b.dataset.tag; renderBroadcast(); }
    });
    let qT;
    $('#bc-search').addEventListener('input', (e) => {
      const q = e.target.value.trim(); clearTimeout(qT);
      state.bcSearch = null;
      if (state.country) { state.bcQuery = q; renderBroadcast(); if (q.length < 3) return; }
      if (!q) { state.bcSearch = null; renderBroadcast(); return; }
      if (q.length < 2) return;
      qT = setTimeout(async () => {
        try {
          const [byName, byTag] = await Promise.all([
            RB.get(stationQuery({ name: q, order: 'votes', reverse: 'true', limit: '60', ...(state.country ? { countrycode: state.country } : {}) })),
            state.country ? Promise.resolve([]) : RB.get(stationQuery({ tag: q.toLowerCase(), order: 'votes', reverse: 'true', limit: '40' })),
          ]);
          if ($('#bc-search').value.trim() !== q) return;
          const res = dedupe([...byName, ...byTag].map(normStation));
          if (state.country) { if (!visibleStations().length && res.length) { state.bcSearch = res; renderBroadcast(); } }
          else { state.bcSearch = res; renderBroadcast(); }
        } catch (err) { /* keep local results */ }
      }, 320);
    });
  }
  function goWorld() { state.country = null; state.bcSearch = null; state.bcQuery = ''; $('#bc-search').value = ''; selectCountryShape(''); setView(0, 0, W); setHash({}); renderBroadcast(); }

  async function playDesk(i) {
    const [label, q, cc] = DESK[i];
    toast(`Looking for ${esc(label)}…`, 2000);
    try {
      const list = (await RB.get(stationQuery({ name: q, order: 'votes', reverse: 'true', limit: '10' }))).map(normStation);
      const s = list.find((x) => x.cc === cc) || list[0];
      if (!s) return toast(`${esc(label)} isn't listed in the directory right now.`);
      state.deskCache = Object.fromEntries(list.map((x) => [x.id, x]));
      playStation(s);
    } catch (e) { toast('Directory unreachable.'); }
  }

  // ---------------------------------------------------------------- playback
  let logTimer = 0;
  async function playStation(s) {
    if (Drawer.open) Drawer.close();
    if (liveFor != null) { SDR.Live.stop(); liveFor = null; if (state.sw.sel && state.mode === 'shortwave') renderDetail(state.sw.sel); }
    state.current = s; Ether.init();
    setMedia(s.name, [s.state, s.country].filter(Boolean).join(', '));
    document.body.classList.add('tuning'); document.body.classList.remove('playing');
    $('#np-freq').textContent = ''; $('#np-name').textContent = s.name;
    $('#np-meta').textContent = 'Searching the ether…';
    updateFav(); markActive();
    const c = COUNTRIES.get(s.cc);
    const lat = s.lat != null ? s.lat : c && c.lat, lon = s.lon != null ? s.lon : c && c.lon;
    drawPin(lat, lon);
    setHash({ s: s.id });
    Ether.tune(0.55, null);
    clearTimeout(logTimer);
    try {
      const r = await Player.play(s.url, { hls: s.hls });
      if (state.current !== s) return;
      Ether.settle(0.6);
      document.body.classList.remove('tuning'); document.body.classList.add('playing');
      $('#np-meta').textContent = [flagOf(s.cc) + ' ' + (s.state ? s.state + ', ' : '') + s.country, s.tags.slice(0, 3).join(', '), (s.codec || '') + (s.bitrate ? ` ${s.bitrate}k` : '')].filter((x) => x.trim()).join(' · ');
      $('#vintage').closest('label').title = r.cors ? 'Narrow AM bandwidth and tube warmth' : 'This stream does not allow audio processing (no CORS) — Vintage is unavailable';
      document.title = `${s.name} · Skywave`;
      RB.click(s.id);
      logTimer = setTimeout(() => addLog(s), 30000);
    } catch (e) {
      if (state.current !== s || /superseded/.test(e.message)) return;
      Ether.settle(1.2);
      document.body.classList.remove('tuning', 'playing');
      const httpOnly = /^http:/i.test(s.url) && SECURE;
      if (/NotAllowed/.test(e.message)) { $('#np-meta').textContent = 'Press ▶ to listen.'; return; }
      $('#np-meta').innerHTML = httpOnly
        ? 'This station only streams over an insecure (http) connection, so it cannot play on the secure site. Try the next one (→).'
        : 'No signal — the station may be off the air. Try the next one (→).';
    }
  }
  function stopPlayback() {
    const wasLive = liveFor != null;
    liveReq++; // cancels a receiver comparison in progress
    stopScan();
    Player.stop(); SDR.Live.stop(); liveFor = null; Ether.settle(0.3); clearTimeout(logTimer);
    if (wasLive) $('#np-meta').textContent = 'Stopped — press ▶ to listen again.';
    if (wasLive && state.sw.sel && state.mode === 'shortwave') renderDetail(state.sw.sel);
    document.body.classList.remove('playing', 'tuning'); document.title = 'Skywave — a night atlas of world radio';
  }
  Player.on('state', (s) => {
    if (s === 'buffering') { document.body.classList.add('tuning'); if (Ether.ready) Ether.tune(0.3, null); }
    if (s === 'playing') { document.body.classList.remove('tuning'); if (Ether.ready) Ether.settle(0.6); }
    if (s === 'error' && state.current) { clearTimeout(logTimer); if (Ether.ready) Ether.settle(0.6); document.body.classList.remove('playing', 'tuning'); $('#np-meta').textContent = 'Signal lost.'; }
  });
  function markActive() { $$('.row-item.active').forEach((r) => r.classList.remove('active')); if (state.current) $$(`.row-item[data-id="${CSS.escape(state.current.id)}"]`).forEach((r) => r.classList.add('active')); }

  // ---------------------------------------------------------------- drift
  let driftReq = 0;
  async function driftNow(tries = 0) {
    const req = tries ? driftReq : ++driftReq;
    Ether.init();
    if (state.mode === 'shortwave') {
      const pool = state.onAir.filter((b) => b.score >= 0.5 && !b.utility);
      const b = (pool.length ? pool : state.onAir)[Math.floor(Math.random() * (pool.length || state.onAir.length))];
      if (b) { selectBroadcast(b, { focus: true }); if (!(SDR.Live.active && liveFor === b.id)) playLive(b); toast(`Drifted to ${fmtKhz(b.khz)} · ${esc(b.station)}`); }
      return;
    }
    if (state.country && state.stations.length && Math.random() < 0.7) {
      const pool = visibleStations().slice(0, 150); const s = pool[Math.floor(Math.random() * pool.length)];
      if (s) { Dial.goto(s.id); playStation(s); return; }
    }
    // Follow the night: favour countries where it is dark right now.
    const cs = [...state.counts.entries()].filter(([cc]) => COUNTRIES.has(cc));
    if (!cs.length) return toast('Directory still loading…');
    const dark = cs.filter(([cc]) => { const c = COUNTRIES.get(cc); return Sky.elevation(c.lat, c.lon, sun) < -6; });
    const pool = dark.length && Math.random() < 0.75 ? dark : cs;
    let tot = 0; const w = pool.map(([, n]) => (tot += Math.sqrt(n)));
    const r = Math.random() * tot; const cc = pool[w.findIndex((x) => x >= r)][0];
    Ether.tune(0.7, 1800);
    try {
      const [raw] = await RB.get(stationQuery({ countrycode: cc, order: 'random', limit: '1', ...(SECURE ? { is_https: 'true' } : {}) }));
      if (req !== driftReq) return;
      if (!raw) { if (tries < 5) return driftNow(tries + 1); Ether.settle(); return toast('The ether is quiet — try again.'); }
      const s = normStation(raw);
      const night = dark.some(([x]) => x === cc);
      toast(`${COUNTRIES.get(cc).flag} Drifting to ${esc(COUNTRIES.get(cc).name)}${night ? ' — where it is night' : ''}`);
      await openCountry(cc);
      if (req !== driftReq) return;
      if (!state.stations.some((x) => x.id === s.id)) state.stations.unshift(s);
      renderBroadcast(); Dial.goto(s.id); playStation(s);
    } catch (e) { Ether.settle(); toast('The ether is quiet — directory unreachable.'); }
  }

  // ================================================================ SHORTWAVE
  const fmtKhz = (k) => (k >= 1000 ? k.toLocaleString('en-US', { maximumFractionDigits: 1 }) : String(k)) + ' kHz';
  const hhmm = (m) => String(Math.floor(m / 60) % 24).padStart(2, '0') + String(m % 60).padStart(2, '0');

  function computeOnAir() {
    const now = new Date(), m = now.getUTCHours() * 60 + now.getUTCMinutes();
    const dow = (now.getUTCDay() + 6) % 7, prev = (dow + 6) % 7;
    const today = String(now.getUTCMonth() + 1).padStart(2, '0') + String(now.getUTCDate()).padStart(2, '0');
    // B seasons run Oct→Mar: put Jan–Jun after Oct–Dec so MMDD dates compare in season order.
    const isB = E.season[0] === 'B', ord = (d) => (isB && d < '0700' ? '1' : '0') + d;
    const home = [state.home.lat, state.home.lon];
    const out = [];
    E.rows.forEach((r, i) => {
      const [khz, s, e0, days, itu, station, lng, target, lat, lon, site, txc, from, to] = r;
      const e = e0 === 0 && s > 0 ? 1440 : e0;
      let on, d = dow;
      if (s === e || (s === 0 && e === 1440)) on = true;
      else if (s < e) on = m >= s && m < e;
      else { on = m >= s || m < e; if (m < e) d = prev; }
      if (!on || !(days & (1 << d))) return;
      if (from && ord(today) < ord(from)) return;
      if (to && ord(today) > ord(to)) return;
      const utility = lng.startsWith('-') || !Sky.bandOf(khz); // outside broadcast bands: aviation, maritime, time signals…
      const tx = lat != null ? [lat, lon] : null;
      const km = tx ? Sky.distance(tx, home) : null;
      const dark = tx && sun ? Sky.darkFraction(tx, home, sun) : 0.5;
      const score = tx ? Sky.pathScore(khz, km, dark) : 0.3;
      out.push({
        id: 'e' + i, khz, start: s, end: e, station, lng, target, itu, txc, site, lat, lon, utility,
        iso: ituIso(itu), endsIn: (e - m + 1440) % 1440 || 1440, km, dark, score, key: tx ? lat.toFixed(1) + ',' + lon.toFixed(1) : '',
      });
    });
    state.onAirAll = out;
    return out;
  }

  function swFiltered() {
    const f = state.sw; let l = state.onAirAll || computeOnAir();
    if (!f.utility) l = l.filter((b) => !b.utility);
    state.onAir = l;
    if (f.site) l = l.filter((b) => b.key === f.site);
    if (f.band) { const b = Sky.BANDS.find((x) => x.id === f.band); l = l.filter((r) => r.khz >= b.lo && r.khz <= b.hi); }
    if (f.lang) l = l.filter((r) => r.lng.split(',').includes(f.lang));
    if (f.q) {
      const q = f.q.toLowerCase(), num = parseFloat(q);
      l = l.filter((r) => (!isNaN(num) && /^\d/.test(q)) ? String(r.khz).startsWith(q) : (r.station + ' ' + ituName(r.itu) + ' ' + langName(r.lng) + ' ' + targetLabel(r.target) + ' ' + r.site).toLowerCase().includes(q));
    }
    return f.sort === 'best' ? [...l].sort((a, b) => b.score - a.score) : [...l].sort((a, b) => a.khz - b.khz || a.station.localeCompare(b.station));
  }

  let swShown = 0, swList = [];
  function renderShortwave(fromClock = false) {
    if (fromClock || !state.onAirAll) computeOnAir();
    const list = swFiltered(); swList = list;
    const all = state.onAir;
    $('#sw-sub').textContent = `${all.length.toLocaleString()} transmissions on air · EiBi ${E.season} schedule${new Date().toISOString().slice(0, 10) > E.ends ? ' (season ended — rebuild data)' : ''}`;
    // ribbon
    const good = new Set(state.advice ? state.advice.bands : []);
    const bands = Sky.BANDS.filter((b) => b.id !== 'LW');
    const rib = $('#ribbon');
    if (!rib.children.length) rib.innerHTML = bands.map((b) => `<button class="band" data-band="${b.id}" title="${b.id} · ${b.lo}–${b.hi} kHz"><canvas></canvas><span class="lbl">${b.id.replace('m', '')}</span></button>`).join('');
    $$('.band', rib).forEach((el) => {
      const b = Sky.BANDS.find((x) => x.id === el.dataset.band);
      const inBand = all.filter((r) => r.khz >= b.lo && r.khz <= b.hi);
      el.classList.toggle('good', good.has(b.id)); el.setAttribute('aria-pressed', state.sw.band === b.id);
      el.title = `${b.id} · ${b.lo.toLocaleString()}–${b.hi.toLocaleString()} kHz · ${inBand.length} on air${good.has(b.id) ? ' · favoured by your sky now' : ''}`;
      const cv = $('canvas', el), w = cv.clientWidth || 20, h = cv.clientHeight || 28, dpr = devicePixelRatio || 1;
      cv.width = w * dpr; cv.height = h * dpr; const g = cv.getContext('2d'); g.scale(dpr, dpr);
      const bins = new Array(Math.max(4, Math.floor(w / 2))).fill(0);
      inBand.forEach((r) => { bins[Math.min(bins.length - 1, Math.floor((r.khz - b.lo) / (b.hi - b.lo) * bins.length))]++; });
      const mx = Math.max(3, ...bins);
      bins.forEach((v, i) => { if (!v) return; const bh = Math.max(2, (v / mx) * h); g.fillStyle = good.has(b.id) ? 'rgba(159,207,138,.85)' : 'rgba(255,181,71,.75)'; g.fillRect(i * 2, h - bh, 1.4, bh); });
    });
    // languages
    const sel = $('#sw-lang');
    const langs = new Map(); all.forEach((r) => r.lng.split(',').forEach((c) => c && langs.set(c, (langs.get(c) || 0) + 1)));
    const opts = [...langs.entries()].sort((a, b) => b[1] - a[1]).slice(0, 60);
    sel.innerHTML = '<option value="">All languages</option>' + opts.map(([c, n]) => `<option value="${esc(c)}"${state.sw.lang === c ? ' selected' : ''}>${esc(E.langs[c] || c)} (${n})</option>`).join('');
    // list
    const el = $('#sw-list');
    const keepScroll = fromClock ? el.scrollTop : 0, keepShown = fromClock ? swShown : 0;
    swShown = 0;
    const head = `<div class="chips" style="padding:10px 18px 2px">${state.sw.site ? `<button class="chip" aria-pressed="true" data-clear-site>✕ ${esc((all.find((b) => b.key === state.sw.site) || {}).site || 'site')}</button>` : ''}<button class="chip" data-sort="freq" aria-pressed="${state.sw.sort === 'freq'}">By frequency</button><button class="chip" data-sort="best" aria-pressed="${state.sw.sort === 'best'}">Best for my sky</button></div>`;
    el.innerHTML = head + (list.length ? '' : '<div class="empty">The band is quiet.<small>Clear a filter, or come back at dusk.</small></div>');
    moreShortwave();
    while (swShown < Math.min(keepShown, list.length)) moreShortwave();
    el.scrollTop = keepScroll;
    if (state.sw.sel && !state.onAirAll.some((b) => b.id === state.sw.sel.id)) { state.sw.sel = null; $('#sw-detail').hidden = true; drawPaths(null); }
    drawTransmitters();
    const items = swDialItems(list.filter((r) => r.khz >= 148));
    Dial.set(items.items, items.segs, 'sw', state.sw.sel && 'k' + state.sw.sel.khz);
    if (state.sw.sel) { const s = state.onAirAll.find((b) => b.id === state.sw.sel.id); if (s) { state.sw.sel = s; renderDetail(s); } }
  }
  function swRow(r) {
    const bars = Math.round(r.score * 4);
    const left = r.endsIn < 60 ? `${r.endsIn} min left` : `until ${hhmm(r.end)}`;
    return `<button class="row-item sw-row${state.sw.sel && state.sw.sel.id === r.id ? ' active' : ''}" data-sw="${r.id}">
      <span class="f">${r.khz >= 1000 ? (r.khz / 1000).toFixed(r.khz % 1 ? 4 : 3).replace(/0+$/, '').replace(/\.$/, '') : r.khz}<small>${r.khz >= 1000 ? 'MHz' : 'kHz'} · ${(Sky.bandOf(r.khz) || { id: '' }).id}</small></span>
      <span class="t"><div class="n">${esc(flagOf(r.iso))} ${esc(r.station)}</div><div class="s">${esc(langName(r.lng))} → ${esc(targetLabel(r.target))}</div></span>
      <span class="r"><span class="score" title="Rough chance of hearing this path at your location">${[0, 1, 2, 3].map((i) => `<i class="${i < bars ? 'on' : ''}"></i>`).join('')}</span><span>${left}</span></span></button>`;
  }
  function moreShortwave() {
    const el = $('#sw-list'); const next = swList.slice(swShown, swShown + 120); swShown += next.length;
    $('.more', el)?.remove();
    el.insertAdjacentHTML('beforeend', next.map(swRow).join('') + (swShown < swList.length ? `<button class="row-item more" style="display:block;text-align:center;color:var(--dim)">${swList.length - swShown} more…</button>` : ''));
  }

  function drawTransmitters() {
    const g = $('#tx-layer'); g.innerHTML = '';
    if (state.mode !== 'shortwave') return;
    const sites = new Map();
    state.onAir.forEach((b) => { if (!b.key) return; const s = sites.get(b.key) || { lat: b.lat, lon: b.lon, n: 0 }; s.n++; sites.set(b.key, s); });
    const frag = document.createDocumentFragment();
    for (const [key, s] of sites) {
      const r = 1.2 + Math.sqrt(s.n) * 0.55;
      if (s.n > 6) frag.appendChild(circle('tx-halo', s.lat, s.lon, r * 2.2));
      const c = circle('tx' + (state.sw.site === key ? ' sel' : ''), s.lat, s.lon, r, { key }); frag.appendChild(c);
    }
    g.appendChild(frag);
  }

  function drawRx(picks = []) {
    const g = $('#rx-layer'); g.innerHTML = '';
    if (state.mode !== 'shortwave') return;
    const frag = document.createDocumentFragment(); const pickSet = new Set(picks);
    if (!SECURE) state.kiwi.forEach((k, i) => {
      const pick = pickSet.has(k);
      frag.appendChild(circle('rx' + (pick ? ' pick' : '') + (k.users >= k.max ? ' busy' : ''), k.lat, k.lon, pick ? 2.4 : 1.05, { i }));
    });
    // Live-capable receivers (play inside Skywave) drawn over the KiwiSDR dots.
    const cur = state.sw.rx && state.sw.rx.host;
    SDR.Receivers.list.forEach((r) => frag.appendChild(circle('ux' + (r.host === cur ? ' pick' : '') + (r.free > 0 ? '' : ' busy'), r.lat, r.lon, r.host === cur ? 3.2 : 2, { host: r.host })));
    g.appendChild(frag);
  }

  function drawPaths(b) {
    const g = $('#paths'); g.innerHTML = ''; $('#label-layer').innerHTML = '';
    if (!b || b.lat == null) return;
    const tx = [b.lat, b.lon];
    const path = (pts, cls) => {
      let d = '', prev = null;
      for (const [la, lo] of pts) { const x = px(lo), y = py(la); d += (prev != null && Math.abs(lo - prev) > 180 ? 'M' : d ? 'L' : 'M') + x.toFixed(1) + ' ' + y.toFixed(1); prev = lo; }
      const p = document.createElementNS(NS, 'path'); p.setAttribute('d', d); p.setAttribute('class', cls); g.appendChild(p);
    };
    const tp = targetPoint(b.target);
    if (tp) {
      const pts = Sky.greatCircle(tx, tp, 80); path(pts, 'arc');
      const km = Sky.distance(tx, tp), hops = Math.max(1, Math.round(km / 3500));
      for (let i = 1; i < hops; i++) { const [la, lo] = pts[Math.round((i / hops) * 80)]; g.appendChild(circle('hop', la, lo, 1.3)); }
    }
    path(Sky.greatCircle(tx, [state.home.lat, state.home.lon], 80), 'arc me');
    // What is where: the transmitter, where it is beamed, and the receiver you hear it through.
    const L = $('#label-layer'); L.innerHTML = '';
    const label = (lat, lon, text, cls, dy) => {
      const t = document.createElementNS(NS, 'text');
      t.setAttribute('x', px(lon).toFixed(1)); t.setAttribute('y', py(lat).toFixed(1));
      t.setAttribute('dy', dy); t.setAttribute('text-anchor', 'middle'); t.setAttribute('class', 'map-label ' + cls);
      t.dataset.fs = 12.5; t.textContent = text; L.appendChild(t);
    };
    L.appendChild(circle('tx-sel', b.lat, b.lon, 4.2));
    L.appendChild(circle('ping', b.lat, b.lon, 4));
    label(b.lat, b.lon, `${b.site || ituName(b.txc)}`, 'tx', '-1.1em');
    if (tp) label(tp[0], tp[1], `→ ${targetLabel(b.target)}`, 'tg', '0.35em');
    const rx = state.sw.rx;
    if (rx && Number.isFinite(rx.lat)) label(rx.lat, rx.lon, `🎧 ${rx.callsign || rx.name}`, 'rxl', '1.8em');
    scaleMarkers();
  }
  function flyToBroadcast(b) {
    const rx = state.sw.rx;
    flyTo([b.lat != null ? [b.lat, b.lon] : null, targetPoint(b.target), rx ? [rx.lat, rx.lon] : null]);
  }

  function pickReceivers(b) {
    const free = state.kiwi.filter((k) => k.users < k.max);
    const pool = free.length ? free : state.kiwi;
    const near = (pt, n, skip = []) => pool.filter((k) => !skip.includes(k)).map((k) => ({ k, d: Sky.distance(pt, [k.lat, k.lon]) - k.snr * 15 }))
      .sort((a, c) => a.d - c.d).reduce((acc, x) => { if (acc.length < n && !acc.some((y) => Sky.distance([y.lat, y.lon], [x.k.lat, x.k.lon]) < 150)) acc.push(x.k); return acc; }, []);
    const tp = targetPoint(b.target) || [state.home.lat, state.home.lon];
    const inTarget = near(tp, 3);
    const mine = near([state.home.lat, state.home.lon], 1, inTarget);
    return { inTarget, mine, tp };
  }
  const kiwiMode = (b) => (!b ? 'am' : b.lng === '-CW' ? 'cw' : /^-(TY|HF|DG)/.test(b.lng) ? 'usb' : 'am');
  const kiwiUrl = (k, b) => b ? `${k.url}/?f=${b.khz}${kiwiMode(b)}z10` : k.url + '/';
  const uberUrl = (r, b) => { const m = liveMode(b), bw = { am: [-5000, 5000], usb: [100, 2800], cwu: [400, 900] }[m] || [-5000, 5000]; return `https://${r.host}/?freq=${Math.round(b.khz * 1000)}&mode=${m}&bwl=${bw[0]}&bwh=${bw[1]}`; };
  const twenteUrl = (b) => `http://websdr.ewi.utwente.nl:8901/?tune=${b.khz}${kiwiMode(b)}`;

  function selectBroadcast(b, { fromDial = false, focus = false } = {}) {
    state.sw.sel = b;
    $$('#sw-list .row-item.active').forEach((r) => r.classList.remove('active'));
    $(`#sw-list [data-sw="${b.id}"]`)?.classList.add('active');
    $('#np-freq').textContent = fmtKhz(b.khz); $('#np-name').textContent = b.station;
    $('#np-meta').textContent = `${langName(b.lng)} → ${targetLabel(b.target)} · from ${b.site || ituName(b.txc)} · pick a receiver to listen`;
    if (SDR.Live.active && fromDial) {
      SDR.Live.tune(b.khz, liveMode(b)); liveFor = b.id; armLiveLog(b, state.sw.rx);
      liveMeta(); document.title = `${fmtKhz(b.khz)} ${b.station} · Skywave`; setMedia(b.station, `${fmtKhz(b.khz)} · live via ${state.sw.rx ? state.sw.rx.callsign || state.sw.rx.name : ''}`);
    }
    renderDetail(b); updateFav();
    if (SDR.Live.active && !fromDial && liveFor !== b.id) playLive(b); // new station from the list: best receiver for its target
    if (!fromDial) Dial.goto('k' + b.khz);
    if (!(fromDial && scan.on) && state.mode === 'shortwave') flyToBroadcast(b);
    setHash({ sw: b.khz });
  }

  /** Live (in-page) receivers for a broadcast, best first: near where the signal is beamed. */
  function liveChoices(b) {
    const tp = targetPoint(b.target) || (b.lat != null ? [b.lat, b.lon] : [state.home.lat, state.home.lon]);
    return SDR.Receivers.rank(b.khz, tp, b.lat != null ? [b.lat, b.lon] : null).slice(0, 8);
  }
  function renderDetail(b) {
    const el = $('#sw-detail'); el.hidden = false;
    const { inTarget, mine } = pickReceivers(b);
    const live = liveChoices(b);
    // Re-pick the receiver for each new station, unless one is already streaming it.
    if (state.sw.rxFor !== b.id || !state.sw.rx) {
      const keep = SDR.Live.active && state.sw.rx && state.sw.rx.host === SDR.Live.host;
      if (!keep) { state.sw.rx = live[0] || null; state.sw.rxPinned = false; }
      state.sw.rxFor = b.id;
    }
    const rx = state.sw.rx, near = rx && live.find((r) => r.host === rx.host);
    if (rx && !near) live.push({ ...rx, km: Sky.distance(targetPoint(b.target) || (b.lat != null ? [b.lat, b.lon] : [state.home.lat, state.home.lon]), [rx.lat, rx.lon]) });
    const isLive = SDR.Live.active && liveFor === b.id;
    drawRx([...inTarget, ...mine]); drawPaths(b);
    const verdict = b.score > 0.7 ? 'likely audible where you are' : b.score > 0.4 ? 'worth a try from where you are' : b.score > 0.15 ? 'a long shot from where you are' : 'unlikely to reach you — use a receiver near the target';
    const rxBtn = (k, why) => `<a class="rx-btn" href="${esc(kiwiUrl(k, b))}" target="_blank" rel="noopener" data-rx="${state.kiwi.indexOf(k)}">
      <span class="a">${esc(k.name)}</span><span class="b">${esc(why)} · ${k.users}/${k.max} listening · ${Math.round(Sky.distance([k.lat, k.lon], [state.home.lat, state.home.lon])).toLocaleString()} km from you</span><span class="c">Open ↗</span></a>`;
    const via = rx
      ? `through <b>${esc(rx.callsign || rx.name)}</b> · ${esc(rx.loc || rx.cc)}<small>a real receiver${near ? ` ${Math.round(near.km).toLocaleString()} km from where this is beamed` : ''} · ${rx.free} free slot${rx.free === 1 ? '' : 's'}</small>`
      : 'No live receiver is free on this frequency right now.<small>Try “More ways to listen”.</small>';
    const snrTag = (r) => { const s = probedSnr(b, r.host); return s == null ? '' : s < 3 ? ' · weak' : ` · ${Math.round(s)} dB`; };
    const pick = live.length > 1 ? `<select class="rx-pick" data-rx-pick aria-label="Choose receiver">${live.map((r) => `<option value="${esc(r.host)}"${rx && r.host === rx.host ? ' selected' : ''}>${esc(r.callsign || r.name)} — ${esc(r.loc || r.cc)} · ${Math.round(r.km).toLocaleString()} km${snrTag(r)}</option>`).join('')}</select>` : '';
    el.innerHTML = `<div class="hd"><h3>${esc(flagOf(b.iso))} ${esc(b.station)}</h3><span class="f">${fmtKhz(b.khz)}</span><button class="x" data-close-detail aria-label="Close">✕</button></div>
      <div class="listen">
        <button class="listen-btn${isLive ? ' on' : ''}" data-live${rx || isLive ? '' : ' disabled'}>${isLive ? '<span class="eq" aria-hidden="true"><i></i><i></i><i></i></span>Listening · stop' : '▶&nbsp; Listen live'}</button>
        <div class="via">${via}</div>
        ${pick}
      </div>
      <dl class="facts">
        <dt>LANGUAGE</dt><dd>${esc(langName(b.lng))}</dd>
        <dt>FROM</dt><dd>${esc(b.site || '—')}${b.txc ? ', ' + esc(ituName(b.txc)) : ''}</dd>
        <dt>TOWARD</dt><dd>${esc(targetLabel(b.target))}</dd>
        <dt>ON AIR</dt><dd>${hhmm(b.start)}–${hhmm(b.end)} UTC · ${b.endsIn < 60 ? b.endsIn + ' min left' : Math.floor(b.endsIn / 60) + ' h ' + (b.endsIn % 60) + ' min left'}</dd>
        <dt>TO YOU</dt><dd>${b.km != null ? `${Math.round(b.km).toLocaleString()} km · ${Math.round(b.dark * 100)}% of the path in darkness · ${verdict}` : 'transmitter site unknown'}</dd>
      </dl>
      <details class="more"><summary>More ways to listen</summary>
        <p class="fine">The receiver's own page, with waterfall and filters, tuned to this station:</p>
        <div class="rxs">${live.slice(0, 3).map((r) => `<a class="rx-btn" href="${esc(uberUrl(r, b))}" target="_blank" rel="noopener" data-full="${esc(r.host)}">
          <span class="a">${esc(r.callsign || r.name)} · ${esc(r.loc || r.cc)}</span><span class="b">UberSDR · secure connection${probedSnr(b, r.host) != null ? ` · ${Math.max(0, Math.round(probedSnr(b, r.host)))} dB` : ''}</span><span class="c">Open</span></a>`).join('')}</div>
        ${SECURE ? '' : `<p class="fine">Local mode only (plain-http receivers):</p>
        <div class="rxs">${inTarget.map((k) => rxBtn(k, 'KiwiSDR near the target')).join('')}${mine.map((k) => rxBtn(k, 'KiwiSDR closest to you')).join('')}</div>`}
        <div class="alt">
          ${SECURE ? '' : `<a class="btn ghost" href="${esc(twenteUrl(b))}" target="_blank" rel="noopener" data-twente>Twente WebSDR ↗</a>`}
          <button class="btn ghost" data-stream>Station's internet stream</button>
        </div>
      </details>`;
  }

  // ---------------------------------------------------------------- live shortwave (UberSDR, in page)
  let liveFor = null, liveMetaT = 0;
  const liveMode = (b) => (!b ? 'am' : b.lng === '-CW' ? 'cwu' : /^-(TY|HF|DG)/.test(b.lng) || !Sky.bandOf(b.khz) ? 'usb' : 'am');
  function armLiveLog(b, rx) {
    clearTimeout(logTimer);
    logTimer = setTimeout(() => addLog({ type: 'sw', id: b.id, khz: b.khz, name: b.station, iso: b.iso, lng: b.lng, target: b.target, rx: rx ? (rx.callsign || rx.name) : '' }), 30000);
  }
  function liveMeta() {
    const rx = state.sw.rx; if (!rx || !SDR.Live.active) return;
    const snr = SDR.Live.snr;
    $('#np-meta').textContent = `LIVE · ${rx.callsign || rx.name}, ${rx.loc || rx.cc}${snr != null && isFinite(snr) ? (snr < 3 ? ' · weak signal' : ` · signal ${Math.round(snr)} dB above noise`) : ''}`;
  }
  /** Measure the signal on the top few receivers and return the clearest (cached 10 min per frequency). */
  let liveReq = 0;
  async function clearestReceiver(b, req) {
    const cached = state.sw.probe && state.sw.probe.khz === b.khz && Date.now() - state.sw.probe.at < 600000 ? state.sw.probe : null;
    const cands = liveChoices(b).slice(0, 3);
    if (cands.length < 2) return cands[0] || null;
    let results = cached && cached.results;
    if (!results) {
      $('#np-meta').textContent = `Comparing ${cands.length} receivers for the clearest signal…`;
      Ether.tune(0.35, null);
      results = await Promise.all(cands.map((r) => SDR.probe(r, b.khz, liveMode(b))));
      if (req !== liveReq) return null;
      state.sw.probe = { khz: b.khz, at: Date.now(), results };
    }
    const snr = (h) => { const x = results.find((r) => r.host === h); return x && x.snr != null ? x.snr : -99; };
    return cands.slice().sort((a, c) => snr(c.host) - snr(a.host))[0];
  }
  const probedSnr = (b, host) => {
    const p = state.sw.probe; if (!p || p.khz !== b.khz) return null;
    const x = p.results.find((r) => r.host === host); return x && x.snr != null ? x.snr : null;
  };

  async function playLive(b, rx = state.sw.rx) {
    const req = ++liveReq;
    if (Drawer.open) Drawer.close();
    if (!state.sw.rxPinned && liveChoices(b).length > 1) {
      Player.stop(); SDR.Live.stop(); clearTimeout(logTimer); liveFor = b.id;
      document.body.classList.add('tuning'); document.body.classList.remove('playing');
      $('#np-freq').textContent = fmtKhz(b.khz); $('#np-name').textContent = b.station;
      const best = await clearestReceiver(b, req);
      if (req !== liveReq) return;
      if (best) rx = best;
    }
    if (!rx) { if (liveFor != null) stopPlayback(); toast('No live receiver is free on this frequency — open “More ways to listen”.'); return; }
    Player.stop(); Ether.settle(0.2); clearTimeout(logTimer);
    state.sw.rx = rx; state.sw.rxFor = b.id; liveFor = b.id;
    document.body.classList.add('tuning'); document.body.classList.remove('playing');
    $('#np-freq').textContent = fmtKhz(b.khz); $('#np-name').textContent = b.station;
    $('#np-meta').textContent = `Connecting to ${rx.callsign || rx.name} · ${rx.loc || rx.cc}…`;
    renderDetail(b);
    try { await SDR.Live.connect(rx, b.khz, liveMode(b)); }
    catch (e) {
      if (/superseded/.test(e.message)) return;
      liveFor = null; document.body.classList.remove('tuning', 'playing');
      $('#np-meta').textContent = `${e.message}. Pick another receiver from the list.`;
      if (state.sw.sel) renderDetail(state.sw.sel);
      return;
    }
    document.body.classList.remove('tuning'); document.body.classList.add('playing');
    document.title = `${fmtKhz(b.khz)} ${b.station} · Skywave`;
    liveMeta(); armLiveLog(b, rx); setMedia(b.station, `${fmtKhz(b.khz)} · live via ${rx.callsign || rx.name}`);
    if (state.mode === 'shortwave' && !scan.on) flyToBroadcast(b);
    if (state.sw.sel) renderDetail(state.sw.sel);
  }
  SDR.Live.on('state', (s, info) => {
    if (s === 'ended' || s === 'error') {
      clearTimeout(logTimer); liveFor = null;
      document.body.classList.remove('playing', 'tuning');
      if (info && info.message) $('#np-meta').textContent = `${info.message} — press ▶ to listen again.`;
      if (state.sw.sel && state.mode === 'shortwave') renderDetail(state.sw.sel);
    }
  });
  SDR.Live.on('quality', () => { const t = performance.now(); if (t - liveMetaT > 1000 && !scan.on) { liveMetaT = t; liveMeta(); } });

  // ---------------------------------------------------------------- shortwave scan
  // One live receiver near you, like a radio on your desk: step through what is on the air,
  // listen ~3 s to each frequency, skip the ones that don't reach, stay on the ones that do.
  const SCAN_PROBE_MS = 2800, SCAN_DWELL_MS = 15000, SCAN_MIN_SNR = 6;
  const scan = { on: false, req: 0, samples: [] };
  SDR.Live.on('quality', (s) => { if (scan.on) scan.samples.push(s); });
  SDR.Live.on('state', (s) => { if ((s === 'ended' || s === 'error') && scan.on) stopScan(); });
  const scanWait = (ms, req) => new Promise((res) => {
    const t0 = performance.now();
    const tick = () => (req !== scan.req || performance.now() - t0 >= ms ? res() : setTimeout(tick, 200));
    tick();
  });
  const median = (xs) => { const s = xs.slice().sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : -99; };
  function scanList() {
    const seen = new Set();
    return swFiltered()
      .filter((b) => !b.utility && b.khz >= (state.sw.band === 'MW' ? 520 : 2300))
      .filter((b) => !seen.has(b.khz) && seen.add(b.khz))
      .sort((a, b) => a.khz - b.khz);
  }
  function updateScanBtn() {
    const btn = $('#sw-scan'); if (!btn) return;
    btn.classList.toggle('on', scan.on);
    btn.innerHTML = scan.on ? '<span class="eq" aria-hidden="true"><i></i><i></i><i></i></span>Stop scan' : '◎&nbsp; Scan';
    btn.setAttribute('aria-pressed', scan.on);
  }
  function stopScan(hold = false) {
    if (!scan.on) return;
    scan.req++; scan.on = false; updateScanBtn();
    if (hold && SDR.Live.active) { liveMeta(); toast('Scan stopped — staying on this station.'); }
  }
  async function startScan() {
    const list = scanList();
    if (!list.length) { toast('Nothing on the air to scan with these filters.'); return; }
    const req = ++scan.req; scan.on = true; updateScanBtn(); Ether.init();
    let i = state.sw.sel ? Math.max(0, list.findIndex((b) => b.khz > state.sw.sel.khz)) : 0;
    if (!SDR.Live.active) {
      const rx = SDR.Receivers.rank(list[i].khz, [state.home.lat, state.home.lon])[0];
      if (!rx) { stopScan(); toast('No live receiver is free right now.'); return; }
      state.sw.rxPinned = true; state.sw.rxFor = list[i].id; state.sw.sel = list[i];
      await playLive(list[i], rx);
      if (req !== scan.req) return;
      if (!SDR.Live.active) { stopScan(); return; }
    }
    const rx = state.sw.rx;
    toast(`Scanning ${list.length} stations through ${esc(rx ? rx.callsign || rx.name : 'the receiver')} — what really reaches ${esc(rx ? rx.loc || rx.cc : 'there')}.`, 4200);
    for (let n = 0; req === scan.req; n++) {
      const b = list[i % list.length]; i++;
      scan.samples = [];
      if (SDR.Live.khz !== b.khz || n > 0) { selectBroadcast(b, { fromDial: true }); Dial.goto('k' + b.khz); }
      $('#np-meta').textContent = `Scanning · listening on ${fmtKhz(b.khz)}…`;
      await scanWait(SCAN_PROBE_MS, req);
      if (req !== scan.req) return;
      const snr = median(scan.samples.slice(Math.floor(scan.samples.length / 3)));
      if (snr < SCAN_MIN_SNR) continue;
      $('#np-meta').textContent = `Scanning · holding ${fmtKhz(b.khz)} — ${Math.round(snr)} dB above noise`;
      flyToBroadcast(b);
      for (let t = 0, weak = 0; t < SCAN_DWELL_MS && req === scan.req; t += 1000) {
        await scanWait(1000, req);
        const recent = scan.samples.slice(-10);
        weak = recent.length && median(recent) < 3 ? weak + 1 : 0;
        if (weak >= 4) break; // faded out: move on
      }
    }
  }
  function toggleScan() { if (scan.on) stopScan(true); else startScan(); }

  function setMedia(title, artist) {
    if (!('mediaSession' in navigator)) return;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({ title, artist, album: 'Skywave' });
      navigator.mediaSession.setActionHandler('play', () => $('#btn-play').click());
      navigator.mediaSession.setActionHandler('pause', () => stopPlayback());
      navigator.mediaSession.setActionHandler('stop', () => stopPlayback());
      navigator.mediaSession.setActionHandler('nexttrack', () => Dial.nudge(1));
      navigator.mediaSession.setActionHandler('previoustrack', () => Dial.nudge(-1));
    } catch (e) { /* unsupported action */ }
  }

  function openReceiver(k, b, override) {
    const url = override || kiwiUrl(k, b);
    if (!/^https?:\/\//i.test(url)) return;
    if (SECURE && !/^https:\/\//i.test(url)) return; // the secure site never sends anyone to an insecure page
    stopPlayback();
    if (b) addLog({ type: 'sw', id: b.id, khz: b.khz, name: b.station, iso: b.iso, lng: b.lng, target: b.target, rx: k.name });
    Drawer.show(url, `${k.name || 'WebSDR'}${b ? ' · ' + fmtKhz(b.khz) + ' · ' + b.station : ''}`);
  }

  function wireShortwave() {
    $('#ribbon').addEventListener('click', (e) => { const b = e.target.closest('.band'); if (!b) return; state.sw.band = state.sw.band === b.dataset.band ? '' : b.dataset.band; renderShortwave(); });
    $('#sw-lang').onchange = (e) => { state.sw.lang = e.target.value; renderShortwave(); };
    $('#sw-scan').onclick = () => toggleScan();
    $('#sw-utility').onchange = (e) => { state.sw.utility = e.target.checked; renderShortwave(); };
    let t; $('#sw-search').addEventListener('input', (e) => { clearTimeout(t); t = setTimeout(() => { state.sw.q = e.target.value.trim(); renderShortwave(); }, 150); });
    $('#sw-list').addEventListener('click', (e) => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.classList.contains('more')) return moreShortwave();
      if (b.dataset.sort) { state.sw.sort = b.dataset.sort; renderShortwave(); return; }
      if ('clearSite' in b.dataset) { state.sw.site = ''; renderShortwave(); return; }
      const r = swList.find((x) => x.id === b.dataset.sw); if (r) { stopScan(); selectBroadcast(r, { focus: false }); }
    });
    $('#sw-detail').addEventListener('click', async (e) => {
      const b = state.sw.sel; if (!b) return;
      if (e.target.closest('[data-live]')) {
        Ether.init();
        if (SDR.Live.active && liveFor === b.id) stopPlayback(); else playLive(b);
        return;
      }
      const rx = e.target.closest('[data-rx]');
      const full = e.target.closest('[data-full]');
      if (full) { const r = SDR.Receivers.list.find((x) => x.host === full.dataset.full); if (r) { e.preventDefault(); openReceiver({ name: `${r.callsign || r.name} · ${r.loc || r.cc}` }, b, uberUrl(r, b)); } return; }
      if (rx && !SECURE) { e.preventDefault(); openReceiver(state.kiwi[+rx.dataset.rx], b); return; }
      if (e.target.closest('[data-twente]') && !SECURE) { e.preventDefault(); openReceiver({ name: 'University of Twente WebSDR' }, b, twenteUrl(b)); return; }
      if (e.target.closest('[data-close-detail]')) { state.sw.sel = null; $('#sw-detail').hidden = true; drawPaths(null); $('#label-layer').innerHTML = ''; drawRx(); updateFav(); return; }
      if (e.target.closest('[data-stream]')) {
        const name = b.station.replace(/\b(R\.|Radio)\b/g, 'Radio');
        try {
          const list = (await RB.get(stationQuery({ name, order: 'votes', reverse: 'true', limit: '5' }))).map(normStation);
          const s = list.find((x) => x.cc === b.iso) || list[0];
          if (!s) return toast(`No internet stream found for ${esc(b.station)}.`);
          playStation(s); toast(`Streaming ${esc(s.name)} instead of the air.`);
        } catch (err) { toast('Directory unreachable.'); }
      }
    });
    $('#sw-detail').addEventListener('change', (e) => {
      const sel = e.target.closest('[data-rx-pick]'); const b = state.sw.sel; if (!sel || !b) return;
      const rx = liveChoices(b).find((r) => r.host === sel.value); if (!rx) return;
      state.sw.rx = rx; state.sw.rxFor = b.id; state.sw.rxPinned = true;
      if (SDR.Live.active) playLive(b, rx); else renderDetail(b);
    });
    Drawer.wire();
  }

  // ---------------------------------------------------------------- receiver drawer
  // The receiver's own page in an iframe. Sizes: normal (resizable), min (just the bar; the
  // receiver keeps playing) and max (the whole stage). Size and height are remembered.
  const Drawer = {
    el: $('#sdr-drawer'),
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
      grip.addEventListener('pointermove', (e) => {
        if (y0 == null) return;
        this.el.style.setProperty('--sdr-h', clamp(h0 + (y0 - e.clientY), 160, innerHeight * 0.85) + 'px');
      });
      const up = () => {
        if (y0 == null) return; y0 = null; this.el.classList.remove('resizing');
        store.set('drawerH', Math.round(this.el.getBoundingClientRect().height));
      };
      grip.addEventListener('pointerup', up); grip.addEventListener('pointercancel', up);
    },
  };

  /** KiwiSDR receivers are plain-http, so they exist only in local mode (http:// or file://).
      The secure site never loads, shows or links them. */
  function loadKiwi() {
    state.kiwi = [];
    if (SECURE) return;
    const s0 = document.createElement('script'); s0.src = 'data/kiwi.js';
    s0.onload = () => { loadKiwiFrom(window.KIWI_SNAPSHOT); };
    document.head.appendChild(s0);
  }
  function loadKiwiFrom(snap) {
    if (!snap) return;
    const okUrl = (u) => /^https?:\/\/[^\s"'<>]+$/i.test(u || '');
    const fromRows = (rows) => rows.filter((r) => okUrl(r[1])).map(([name, url, lat, lon, loc, users, max, snr, antenna]) => ({ name, url, lat: +lat, lon: +lon, loc, users: +users || 0, max: +max || 4, snr: +snr || 0, antenna }));
    state.kiwi = fromRows(snap.rows);
    if (state.mode === 'shortwave') { drawRx(); if (state.sw.sel) renderDetail(state.sw.sel); }
    const fromLive = (list) => list.filter((k) => k.offline === 'no' && k.status === 'active' && k.gps && okUrl(k.url)).map((k) => {
      const g = k.gps.match(/\(\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*\)/); if (!g) return null;
      return { name: (k.name || '').replace(/\s+/g, ' ').slice(0, 90), url: k.url.replace(/\/$/, ''), lat: +g[1], lon: +g[2], loc: k.loc || '', users: +k.users || 0, max: +k.users_max || 4, snr: +(k.snr || '0').split(',')[0] || 0, antenna: k.antenna || '' };
    }).filter(Boolean);
    const apply = (list) => { if (list.length > 100) { state.kiwi = list; state.kiwiLive = true; if (state.mode === 'shortwave') { drawRx(); if (state.sw.sel) renderDetail(state.sw.sel); } } };
    const s = document.createElement('script'); s.src = 'http://rx.linkfanel.net/kiwisdr_com.js';
    s.onload = () => { try { apply(fromLive(window.kiwisdr_com || [])); } catch (e) { /* keep snapshot */ } };
    document.head.appendChild(s);
  }

  // ================================================================ LOGBOOK
  const favKey = (x) => (x.type === 'sw' ? 'sw:' + x.khz + ':' + x.name : 'bc:' + x.id);
  const isFav = (x) => x && state.favs.some((f) => favKey(f) === favKey(x));
  function currentThing() {
    if (state.mode === 'shortwave' && state.sw.sel) { const b = state.sw.sel; return { type: 'sw', id: b.id, khz: b.khz, name: b.station, iso: b.iso, lng: b.lng, target: b.target }; }
    return state.current;
  }
  function toggleFav() {
    const x = currentThing(); if (!x) return toast('Tune to something first.');
    if (isFav(x)) state.favs = state.favs.filter((f) => favKey(f) !== favKey(x)); else state.favs.unshift({ ...x, at: Date.now() });
    store.set('favs', state.favs); updateFav(); toast(isFav(x) ? '★ Saved to your logbook' : 'Removed from favourites');
    if (state.mode === 'logbook') renderLog();
  }
  function updateFav() { $('#btn-fav').classList.toggle('on', isFav(currentThing())); }
  function addLog(x) {
    const e = { ...x, at: Date.now() };
    if (state.log[0] && favKey(state.log[0]) === favKey(e)) state.log[0].at = e.at; else state.log.unshift(e);
    state.log = state.log.slice(0, 300); store.set('log', state.log);
  }
  const ago = (t) => { const s = (Date.now() - t) / 1000; return s < 3600 ? Math.max(1, Math.round(s / 60)) + ' min ago' : s < 86400 ? Math.round(s / 3600) + ' h ago' : new Date(t).toLocaleDateString(); };
  function logRow(x, i, src) {
    if (x.type === 'sw') return `<button class="row-item sw-row" data-log="${src}:${i}"><span class="f">${x.khz >= 1000 ? (x.khz / 1000).toFixed(3).replace(/0+$/, '').replace(/\.$/, '') : x.khz}<small>${x.khz >= 1000 ? 'MHz' : 'kHz'}</small></span><span class="t"><div class="n">${esc(flagOf(x.iso))} ${esc(x.name)}</div><div class="s">${esc(langName(x.lng))} → ${esc(targetLabel(x.target))}${x.rx ? ' · via ' + esc(x.rx) : ''}</div></span><span class="r">${ago(x.at)}</span></button>`;
    return stationRow(x, `<span>${ago(x.at)}</span>`).replace('data-id=', `data-log="${src}:${i}" data-id=`);
  }
  function renderLog() {
    $('#log-chips').innerHTML = `<button class="chip" data-export>Export CSV</button>${state.log.length ? '<button class="chip" data-clear>Clear history</button>' : ''}`;
    $('#log-list').innerHTML = `<div class="sec-label">Favourites · ${state.favs.length}</div>` + (state.favs.length ? state.favs.map((x, i) => logRow(x, i, 'f')).join('') : '<div class="empty">No favourites yet.<small>Press ★ or F while listening.</small></div>')
      + `<div class="sec-label">Heard · ${state.log.length}</div>` + (state.log.length ? state.log.map((x, i) => logRow(x, i, 'l')).join('') : '<div class="empty">Your log fills itself as you listen.</div>');
  }
  function wireLog() {
    $('#log-list').addEventListener('click', (e) => {
      const b = e.target.closest('[data-log]'); if (!b) return;
      const [src, i] = b.dataset.log.split(':'); const x = (src === 'f' ? state.favs : state.log)[+i]; if (!x) return;
      if (x.type === 'sw') {
        setMode('shortwave');
        const r = state.onAirAll.find((r) => r.khz === x.khz && r.station === x.name);
        if (r) selectBroadcast(r, { focus: true }); else { state.sw.q = String(x.khz); $('#sw-search').value = x.khz; renderShortwave(); toast(`${esc(x.name)} isn't on ${fmtKhz(x.khz)} right now.`); }
      } else playStation(x);
    });
    $('#log-chips').addEventListener('click', (e) => {
      if (e.target.closest('[data-clear]')) { state.log = []; store.set('log', []); renderLog(); }
      if (e.target.closest('[data-export]')) {
        const rows = [['when_utc', 'kind', 'name', 'country', 'frequency_khz', 'language', 'target', 'receiver', 'stream']];
        state.log.forEach((x) => rows.push([new Date(x.at).toISOString(), x.type === 'sw' ? 'shortwave' : 'internet', x.name, x.type === 'sw' ? x.iso : x.cc, x.khz || '', x.type === 'sw' ? langName(x.lng) : x.lang || '', x.target || '', x.rx || '', x.url || '']));
        const csv = rows.map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n');
        const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([csv], { type: 'text/csv' })), download: `skywave-log-${new Date().toISOString().slice(0, 10)}.csv` });
        a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      }
    });
  }

  // ================================================================ MODES
  function setMode(m) {
    state.mode = m; document.body.dataset.mode = m;
    $$('.modes button').forEach((b) => b.setAttribute('aria-selected', b.dataset.mode === m));
    $$('.view').forEach((v) => (v.hidden = v.dataset.view !== m));
    legend(); updateFav();
    if (m === 'shortwave') { renderShortwave(true); if (!state.sw.sel) drawRx(); }
    else { $('#tx-layer').innerHTML = ''; $('#rx-layer').innerHTML = ''; $('#paths').innerHTML = ''; $('#label-layer').innerHTML = ''; }
    if (m === 'broadcast') renderBroadcast();
    if (m === 'logbook') { renderLog(); Dial.set(bcDialItems(), [], 'bc', state.current && state.current.id); }
  }

  // ================================================================ SCOPE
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
      const playing = document.body.classList.contains('playing'), tuning = document.body.classList.contains('tuning');
      g.strokeStyle = '#ffb547'; g.lineWidth = 1.6; g.shadowColor = '#ffb547'; g.shadowBlur = 6; g.beginPath();
      const an = SDR.Live.active ? SDR.Live.analyser : Player.analyser;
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

  // ================================================================ HASH (shareable links)
  let hashLock = false;
  function setHash(o) { hashLock = true; const s = new URLSearchParams(o).toString(); history.replaceState(null, '', s ? '#' + s : location.pathname + location.search); setTimeout(() => (hashLock = false), 0); }
  async function readHash() {
    const p = new URLSearchParams(location.hash.slice(1));
    if (p.get('c')) openCountry(p.get('c').toUpperCase());
    if (p.get('s')) {
      try {
        const [raw] = await RB.get('stations/byuuid/' + encodeURIComponent(p.get('s')));
        if (raw) { const s = normStation(raw); state.current = s; if (!state.country) openCountry(s.cc, { quiet: true }); $('#np-name').textContent = s.name; $('#np-meta').textContent = 'Press play to listen.'; drawPin(s.lat ?? COUNTRIES.get(s.cc)?.lat, s.lon ?? COUNTRIES.get(s.cc)?.lon); updateFav(); }
      } catch (e) { /* ignore */ }
    }
    if (p.get('sw')) { setMode('shortwave'); const k = parseFloat(p.get('sw')); const r = state.onAirAll.find((b) => b.khz === k && !b.utility) || state.onAirAll.find((b) => b.khz === k); if (r) selectBroadcast(r, { focus: true }); else { state.sw.q = String(k); $('#sw-search').value = k; renderShortwave(); } }
  }

  // ================================================================ KEYS
  function wireKeys() {
    document.addEventListener('keydown', (e) => {
      const typing = /INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName);
      if (e.key === 'Escape') {
        if (typing) { document.activeElement.blur(); return; }
        if (Drawer.open && Drawer.el.dataset.size !== 'min') { Drawer.size('min'); return; }
        if (pickingHome) { pickingHome = false; $('.atlas').classList.remove('picking'); return; }
        if (state.mode === 'broadcast' && state.country) goWorld();
        return;
      }
      if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === '/') { e.preventDefault(); $(state.mode === 'shortwave' ? '#sw-search' : '#bc-search').focus(); }
      else if (e.key === ' ') { e.preventDefault(); $('#btn-play').click(); }
      else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { e.preventDefault(); Ether.init(); Dial.nudge(e.key === 'ArrowLeft' ? -1 : 1); }
      else if (e.key === 'd' || e.key === 'D') driftNow();
      else if (e.key === 'f' || e.key === 'F') toggleFav();
      else if ((e.key === 's' || e.key === 'S') && state.mode === 'shortwave') toggleScan();
      else if (e.key === '1') setMode('broadcast');
      else if (e.key === '2') setMode('shortwave');
      else if (e.key === '3') setMode('logbook');
      else if (e.key === '+' || e.key === '=') zoomAt(1.5);
      else if (e.key === '-') zoomAt(1 / 1.5);
      else if (e.key === '0') setView(0, 0, W);
      else if (e.key === '?') ($('#help-dialog').open || $('#help-dialog').showModal());
    });
  }

  function wireDock() {
    $('#btn-play').onclick = () => {
      Ether.init();
      if (document.body.classList.contains('playing') || document.body.classList.contains('tuning')) { stopPlayback(); return; }
      if (state.mode === 'shortwave' && state.sw.sel) { playLive(state.sw.sel); return; }
      if (state.current && state.current.type === 'bc') return playStation(state.current);
      const n = Dial.nearest(); if (n && n.it.kind === 'bc') return playStation(n.it.ref);
      driftNow();
    };
    $('#btn-next').onclick = () => { Ether.init(); Dial.nudge(1); };
    $('#btn-prev').onclick = () => { Ether.init(); Dial.nudge(-1); };
    $('#btn-drift').onclick = () => driftNow();
    $('#btn-fav').onclick = toggleFav;
    const vol = store.get('vol', 0.8), eth = store.get('ether', 0);
    $('#vol').value = vol; Player.setVolume(vol);
    $('#ether').value = eth; Ether.bed = eth * 0.12;
    SDR.Live.setVolume(vol);
    $('#vol').oninput = (e) => { Player.setVolume(+e.target.value); SDR.Live.setVolume(+e.target.value); store.set('vol', +e.target.value); };
    $('#ether').oninput = (e) => { Ether.init(); Ether.setBed(+e.target.value); store.set('ether', +e.target.value); };
    $('#vintage').onchange = (e) => { Player.setVintage(e.target.checked); if (e.target.checked && Player.el && !Player.routed) toast('This stream blocks audio processing — Vintage applies to CORS-friendly stations.'); };
    $$('.modes button').forEach((b) => (b.onclick = () => setMode(b.dataset.mode)));
    $('.brand').ondblclick = () => ($('#help-dialog').open || $('#help-dialog').showModal());
    $('.brand').title = 'Double-click (or press ?) for keys and credits';
  }

  // ================================================================ BOOT
  function boot() {
    drawLand(); wireMap(); wireHome(); Dial.wire(); wireBroadcast(); wireShortwave(); wireLog(); wireKeys(); wireDock();
    drawHome(); skyMinute(); tick(); legend();
    setInterval(tick, 1000 * 5);
    setInterval(skyMinute, 60 * 1000);
    loadKiwi(); scopeLoop();
    SDR.Receivers.refresh().then(() => { if (state.mode === 'shortwave') { drawRx(); if (state.sw.sel) renderDetail(state.sw.sel); } });
    renderBroadcast();
    loadCounts();
    if (location.hash.length > 1) readHash();
    window.addEventListener('hashchange', () => { if (!hashLock) readHash(); });
    if (state.home.guess) setTimeout(() => toast('Tip: tap the sky line at the top to set your listening post — it sharpens the shortwave hints.', 5200), 2500);
  }
  // ================================================================ PUBLIC API (used by js/timer.js)
  const changeFns = [];
  const notifyChange = () => changeFns.forEach((f) => { try { f(); } catch (e) { /* listener's problem */ } });
  new MutationObserver(notifyChange).observe(document.body, { attributes: true, attributeFilter: ['class'] });
  new MutationObserver(notifyChange).observe($('#np-name'), { childList: true, characterData: true, subtree: true });
  const swItem = (b) => ({ type: 'sw', id: b.id, khz: b.khz, name: b.station, iso: b.iso, lng: b.lng, target: b.target });
  const api = {
    isPlaying: () => document.body.classList.contains('playing') || document.body.classList.contains('tuning'),
    current() {
      if (liveFor != null && state.sw.sel) return { kind: 'sw', title: `${fmtKhz(state.sw.sel.khz)} · ${state.sw.sel.station}`, item: swItem(state.sw.sel) };
      if (state.current && state.current.type === 'bc' && api.isPlaying()) return { kind: 'bc', title: state.current.name, item: state.current };
      return null;
    },
    /** Favourites first, then recently heard stations from the logbook (deduplicated). */
    favourites() {
      const seen = new Set(), out = [];
      const add = (x, recent) => {
        const k = favKey(x); if (seen.has(k)) return; seen.add(k);
        const title = x.type === 'sw' ? `${fmtKhz(x.khz)} · ${x.name}` : x.name;
        out.push({ kind: x.type === 'sw' ? 'sw' : 'bc', title: recent ? `Recently: ${title}` : title, item: x });
      };
      state.favs.forEach((x) => add(x, false));
      state.log.slice(0, 30).forEach((x) => { if (out.length < state.favs.length + 6) add(x, true); });
      return out;
    },
    async play(item) {
      if (!item) return;
      Ether.init();
      if (item.type !== 'sw') { if (state.mode !== 'broadcast') setMode('broadcast'); return playStation(item); }
      setMode('shortwave');
      const r = state.onAirAll.find((b) => b.khz === item.khz && b.station === item.name) || state.onAirAll.find((b) => b.khz === item.khz && !b.utility);
      if (!r) { toast(`${esc(item.name)} isn't on ${fmtKhz(item.khz)} right now.`); return; }
      selectBroadcast(r, { focus: true }); return playLive(r);
    },
    fadeOutAndStop(seconds = 30) {
      const vol = +$('#vol').value;
      return new Promise((resolve) => {
        const t0 = performance.now();
        const step = () => {
          const k = Math.min(1, (performance.now() - t0) / (seconds * 1000));
          Player.setVolume(vol * (1 - k)); SDR.Live.setVolume(vol * (1 - k));
          if (k < 1 && api.isPlaying()) setTimeout(step, 250);
          else { stopPlayback(); Player.setVolume(vol); SDR.Live.setVolume(vol); resolve(); }
        };
        step();
      });
    },
    toast: (html, ms) => toast(html, ms),
    onChange: (fn) => { if (typeof fn === 'function') changeFns.push(fn); },
  };

  boot();
  window.Skywave = { state, Dial, RB, api }; // api: see above; the rest is handy from the console

  // Installable app: offline shell via the service worker. HTTPS only, so local development never serves stale files.
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
  }
})();
