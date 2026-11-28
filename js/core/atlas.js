/* Skywave · core/atlas.js
   The world map. Owns projection, land, night/greyline, zoom/pan/fly, and a small layer system
   rooms draw into. Rooms never touch the SVG directly:

     const L = atlas.layer('aviation:planes');      // created on first use, cleared when the room leaves
     L.circle('tx', lat, lon, 2, { key })           // radius scales with zoom (data-r)
     L.text(lat, lon, 'Okeechobee', 'map-label tx') // constant on-screen size (data-fs, CSS px)
     L.path([[lat,lon], …], 'arc')                  // splits at the antimeridian
     L.glyph(lat, lon, PATH_D, deg, 16, 'plane')     // constant-size rotated marker (24-unit path)
     L.dot('apt', lat, lon, 4, { ident })            // circle with a constant on-screen radius (CSS px)
     atlas.on('click', 'plane', (el) => …, 'aviation')   // handlers are active only while their room is
     atlas.on('hover', 'plane', (el) => '<b>html</b>', 'aviation')

   Equirectangular, cropped to 84°N–58°S, in a 1000-unit-wide SVG viewBox. */
(function () {
  'use strict';
  const S = window.Skywave;
  const { $, $$, clamp, NS, bus, COUNTRIES, flagOf, esc } = S.util;

  const W = 1000, H = window.WORLD.H, LAT0 = window.WORLD.LAT0;
  const px = (lon) => ((lon + 180) / 360) * W;
  const py = (lat) => ((LAT0 - lat) / 360) * W;
  const unpx = (x) => (x / W) * 360 - 180;
  const unpy = (y) => LAT0 - (y / W) * 360;

  let map, layersRoot;
  const vb = { x: 0, y: 0, w: W, h: H };
  const shapes = new Map(); // cc -> [path]
  const layers = new Map(); // name -> layer
  const handlers = { click: [], hover: [] };
  let maxZoom = 10, picking = null, flyAnim = 0, viewT = 0, silent = false;

  // ---------------------------------------------------------------- drawing helpers
  const svg = (tag, attrs = {}, data = {}) => {
    const el = document.createElementNS(NS, tag);
    for (const k in attrs) el.setAttribute(k, attrs[k]);
    for (const k in data) el.dataset[k] = data[k];
    return el;
  };
  const zoomK = () => vb.w / W;
  const screenScale = () => { const r = map.getBoundingClientRect(); return Math.min(r.width / vb.w, r.height / vb.h) || 1; };

  function circle(cls, lat, lon, r, data = {}) {
    return svg('circle', { class: cls, cx: px(lon).toFixed(2), cy: py(lat).toFixed(2), r: (r * Math.max(zoomK(), 0.18)).toFixed(2) }, { r, ...data });
  }
  function text(lat, lon, str, cls, { dy = '0', fs = 12.5, anchor = 'middle' } = {}) {
    const t = svg('text', { class: cls, x: px(lon).toFixed(2), y: py(lat).toFixed(2), dy, 'text-anchor': anchor }, { fs });
    t.textContent = str;
    return t;
  }
  function pathD(points) {
    let d = '', prev = null;
    for (const [la, lo] of points) { d += (prev != null && Math.abs(lo - prev) > 180 ? 'M' : d ? 'L' : 'M') + px(lo).toFixed(2) + ' ' + py(la).toFixed(2); prev = lo; }
    return d;
  }
  /** A marker that keeps its on-screen size: `d` is a path drawn in a 24-unit box centred on 0,0. */
  function glyph(lat, lon, d, deg = 0, size = 16, cls = '', data = {}) {
    return svg('path', { d, class: cls }, { gx: px(lon).toFixed(2), gy: py(lat).toFixed(2), gr: deg || 0, gs: size, ...data });
  }

  /** Resize everything that should not grow with zoom. Called on every view change. */
  function scaleMarkers() {
    if (!map) return;
    const k = zoomK(), s = screenScale();
    $$('[data-r]', map).forEach((c) => c.setAttribute('r', (+c.dataset.r * Math.max(k, 0.18)).toFixed(2)));
    $$('[data-rpx]', map).forEach((c) => c.setAttribute('r', (+c.dataset.rpx / s).toFixed(3)));
    $$('[data-fs]', map).forEach((t) => { const fs = +t.dataset.fs / s; t.setAttribute('font-size', fs.toPrecision(3)); t.setAttribute('stroke-width', (fs * 0.28).toPrecision(3)); });
    $$('[data-gs]', map).forEach((g) => g.setAttribute('transform', `translate(${g.dataset.gx} ${g.dataset.gy}) rotate(${g.dataset.gr}) scale(${(+g.dataset.gs / 24 / s).toFixed(4)})`));
    $$('.sun-g', map).forEach((g) => g.setAttribute('transform', `translate(${g.dataset.x} ${g.dataset.y}) scale(${Math.max(k, 0.25)}) translate(${-g.dataset.x} ${-g.dataset.y})`));
  }

  // ---------------------------------------------------------------- layers
  function layer(name) {
    if (layers.has(name)) return layers.get(name);
    const g = svg('g', { 'data-layer': name });
    layersRoot.appendChild(g);
    const L = {
      name, g,
      clear() { g.innerHTML = ''; return L; },
      add(node) { g.appendChild(node); return node; },
      circle(cls, lat, lon, r, data) { return L.add(circle(cls, lat, lon, r, data)); },
      dot(cls, lat, lon, rpx, data = {}) { const c = L.add(svg('circle', { class: cls, cx: px(lon).toFixed(3), cy: py(lat).toFixed(3) }, { rpx, ...data })); scaleOne(c); return c; },
      text(lat, lon, str, cls, o) { const t = L.add(text(lat, lon, str, cls, o)); scaleOne(t); return t; },
      path(points, cls) { return L.add(svg('path', { d: pathD(points), class: cls })); },
      glyph(lat, lon, d, deg, size, cls, data) { const n = L.add(glyph(lat, lon, d, deg, size, cls, data)); scaleOne(n); return n; },
      remove() { g.remove(); layers.delete(name); },
    };
    layers.set(name, L);
    return L;
  }
  function scaleOne(n) {
    const s = screenScale();
    if (n.dataset.rpx) n.setAttribute('r', (+n.dataset.rpx / s).toFixed(3));
    if (n.dataset.fs) { const fs = +n.dataset.fs / s; n.setAttribute('font-size', fs.toPrecision(3)); n.setAttribute('stroke-width', (fs * 0.28).toPrecision(3)); }
    if (n.dataset.gs) n.setAttribute('transform', `translate(${n.dataset.gx} ${n.dataset.gy}) rotate(${n.dataset.gr}) scale(${(+n.dataset.gs / 24 / s).toFixed(4)})`);
  }
  /** Remove every layer whose name starts with `prefix:` (a room leaving). */
  function clearRoom(prefix) { [...layers.keys()].filter((n) => n.startsWith(prefix + ':')).forEach((n) => layers.get(n).remove()); }

  // ---------------------------------------------------------------- view
  function setView(x, y, w) {
    w = clamp(w, W / maxZoom, W); const h = w * H / W;
    vb.w = w; vb.h = h; vb.x = clamp(x, 0, W - w); vb.y = clamp(y, 0, H - h);
    map.setAttribute('viewBox', `${vb.x} ${vb.y} ${vb.w} ${vb.h}`);
    scaleMarkers();
    if (silent) return; // programmatic move (e.g. following an aircraft): rooms asked not to be told
    clearTimeout(viewT); viewT = setTimeout(() => bus.emit('atlas:view', view()), 180);
  }
  function zoomAt(f, cx = vb.x + vb.w / 2, cy = vb.y + vb.h / 2) {
    const nw = clamp(vb.w / f, W / maxZoom, W); const k = nw / vb.w;
    setView(cx - (cx - vb.x) * k, cy - (cy - vb.y) * k, nw);
  }
  /** Animate so every [lat, lon] point is in view, with room around it. */
  function flyTo(points, minW = 150) {
    const pts = points.filter((p) => p && Number.isFinite(p[0]) && Number.isFinite(p[1]));
    if (!pts.length) return;
    const lons = pts.map((p) => p[1]), ys = pts.map((p) => py(p[0]));
    const wide = Math.max(...lons) - Math.min(...lons) > 200; // would wrap the antimeridian: show the world
    const x0 = wide ? 0 : px(Math.min(...lons)), x1 = wide ? W : px(Math.max(...lons));
    const y0 = Math.min(...ys), y1 = Math.max(...ys);
    const padX = Math.max(28 * Math.min(1, minW / 150), (x1 - x0) * 0.2), padY = Math.max(22 * Math.min(1, minW / 150), (y1 - y0) * 0.3);
    const w = Math.min(W, Math.max(minW, x1 - x0 + 2 * padX, (y1 - y0 + 2 * padY) * W / H));
    animateTo({ x: (x0 + x1) / 2 - w / 2, y: (y0 + y1) / 2 - (w * H / W) / 2, w });
  }
  /** Centre on a point with a given view width in degrees of longitude. */
  function lookAt(lat, lon, degWide = 70, animate = true, opts = {}) {
    const w = clamp((degWide / 360) * W, W / maxZoom, W);
    const to = { x: px(lon) - w / 2, y: py(lat) - (w * H / W) / 2, w };
    if (animate) animateTo(to, opts); else { silent = !!opts.silent; setView(to.x, to.y, to.w); silent = false; }
  }
  /** opts.silent: don't emit 'atlas:view' for this move (the room moved the map itself). */
  function animateTo(to, opts = {}) {
    const from = { ...vb }, t0 = performance.now();
    const dur = matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 700;
    cancelAnimationFrame(flyAnim);
    const step = (t) => {
      const k = dur ? clamp((t - t0) / dur, 0, 1) : 1, e = 1 - Math.pow(1 - k, 3);
      silent = !!opts.silent;
      setView(from.x + (to.x - from.x) * e, from.y + (to.y - from.y) * e, from.w + (to.w - from.w) * e);
      silent = false;
      if (k < 1) flyAnim = requestAnimationFrame(step);
    };
    flyAnim = requestAnimationFrame(step);
  }
  /** Current view: centre, span, bounds and an approximate radius (nautical miles) for data queries. */
  function view() {
    const c = { lat: unpy(vb.y + vb.h / 2), lon: unpx(vb.x + vb.w / 2) };
    const n = unpy(vb.y), s = unpy(vb.y + vb.h), w = unpx(vb.x), e = unpx(vb.x + vb.w);
    const halfW = ((e - w) / 2) * 60 * Math.cos(c.lat * Math.PI / 180), halfH = ((n - s) / 2) * 60;
    return { center: c, bounds: { n, s, w, e }, zoom: W / vb.w, radiusNm: Math.hypot(halfW, halfH), degWide: e - w };
  }
  function setMaxZoom(z) { maxZoom = z || 10; if (vb.w < W / maxZoom) { cancelAnimationFrame(flyAnim); zoomAt(vb.w / (W / maxZoom)); } }
  function svgPoint(evt) {
    const r = map.getBoundingClientRect();
    const s = Math.min(r.width / vb.w, r.height / vb.h);
    const ox = (r.width - vb.w * s) / 2, oy = (r.height - vb.h * s) / 2;
    return { x: vb.x + (evt.clientX - r.left - ox) / s, y: vb.y + (evt.clientY - r.top - oy) / s };
  }

  // ---------------------------------------------------------------- land, night, pins
  function drawLand() {
    const g = $('#land'); const frag = document.createDocumentFragment();
    for (const [cc, name, d] of window.WORLD.shapes) {
      const p = svg('path', { d, class: 'country' }, { cc, name });
      frag.appendChild(p);
      if (cc) shapes.set(cc, (shapes.get(cc) || []).concat(p));
    }
    g.appendChild(frag);
    let s = '';
    for (let lon = -150; lon <= 150; lon += 30) s += `M${px(lon)} 0V${H}`;
    for (let lat = -30; lat <= 60; lat += 30) if (lat) s += `M0 ${py(lat)}H${W}`;
    $('#graticule').innerHTML = `<path d="${s}"/><path class="eq" d="M0 ${py(0)}H${W}M0 ${py(23.44)}H${W}M0 ${py(-23.44)}H${W}"/>`;
  }
  /** Tint countries by a value (0..1 via log scale of counts); pass an empty Map to clear. */
  function tintCountries(counts) {
    const max = Math.max(1, ...counts.values());
    for (const [cc, paths] of shapes) {
      const n = counts.get(cc) || 0;
      paths.forEach((p) => { p.classList.toggle('has', n > 0); p.style.setProperty('--d', n ? (Math.log(n + 1) / Math.log(max + 1)).toFixed(3) : 0); });
    }
  }
  function selectCountry(cc) { $$('.country.sel', map).forEach((p) => p.classList.remove('sel')); (shapes.get(cc) || []).forEach((p) => p.classList.add('sel')); }

  const nightCv = Object.assign(document.createElement('canvas'), { width: 720, height: Math.round(720 * H / W) });
  const glowCv = Object.assign(document.createElement('canvas'), { width: nightCv.width, height: nightCv.height });
  const outCv = Object.assign(document.createElement('canvas'), { width: nightCv.width, height: nightCv.height });
  /** Night & greyline: per-pixel sun elevation, two passes, composited into an SVG image. */
  function drawNight(sun) {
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
    scaleMarkers();
  }
  /** A circle with a constant on-screen radius (CSS px); scaleMarkers keeps it that size. */
  function dotEl(cls, lat, lon, rpx) { const c = svg('circle', { class: cls, cx: px(lon).toFixed(3), cy: py(lat).toFixed(3) }, { rpx }); scaleOne(c); return c; }
  function drawHome(home) {
    const g = $('#pin-layer'); $$('.home, .home-ring', g).forEach((n) => n.remove());
    g.appendChild(dotEl('home-ring', home.lat, home.lon, 11));
    g.appendChild(dotEl('home', home.lat, home.lon, 4));
  }
  /** The "now playing" pin. pin(null) clears it. */
  function pin(lat, lon) {
    const g = $('#pin-layer'); $$('.pin, .pin-core, .ping', g).forEach((n) => n.remove());
    if (lat == null || lon == null) return;
    g.appendChild(dotEl('ping', lat, lon, 9)); g.appendChild(dotEl('pin', lat, lon, 9)); g.appendChild(dotEl('pin-core', lat, lon, 3));
  }
  function legend(html) { $('#legend').innerHTML = html || '<span><i style="background:var(--cyan)"></i>you</span><span><i class="grey"></i>greyline</span>'; }

  // ---------------------------------------------------------------- interaction
  /** Register a click/hover handler for elements with class `cls`. owner = room id (active only while
      that room is) or null (always). Hover handlers return HTML for the tooltip, or '' to pass. */
  function on(type, cls, fn, owner = null) { handlers[type].push({ cls, fn, owner }); }
  const activeRoom = () => (S.rooms && S.rooms.active() ? S.rooms.active().id : null);
  function dispatch(type, el, evt) {
    const room = activeRoom();
    for (const h of handlers[type]) {
      if (h.owner && h.owner !== room) continue;
      const hit = el.closest && el.closest('.' + h.cls);
      if (!hit || !map.contains(hit)) continue;
      const r = h.fn(hit, evt);
      if (type === 'click' && r !== false) return true;
      if (type === 'hover' && r) return r;
    }
    return type === 'hover' ? '' : false;
  }
  function hover(e) {
    const el = document.elementFromPoint(e.clientX, e.clientY); const tip = $('#map-tip');
    const html = el ? dispatch('hover', el, e) : '';
    if (!html) { tip.hidden = true; return; }
    const r = $('.atlas').getBoundingClientRect();
    tip.innerHTML = html; tip.hidden = false;
    tip.style.left = clamp(e.clientX - r.left, 80, r.width - 80) + 'px'; tip.style.top = (e.clientY - r.top) + 'px';
  }
  function click(e) {
    if (picking) {
      const p = svgPoint(e), fn = picking; picking = null; $('.atlas').classList.remove('picking');
      fn({ lat: +unpy(p.y).toFixed(2), lon: +unpx(p.x).toFixed(2) }); return;
    }
    const el = document.elementFromPoint(e.clientX, e.clientY);
    if (el) dispatch('click', el, e);
  }
  /** Next map click returns a point instead of acting (setting the listening post). */
  function pick(fn) { picking = fn; $('.atlas').classList.add('picking'); }
  function cancelPick() { if (!picking) return false; picking = null; $('.atlas').classList.remove('picking'); return true; }

  function wire() {
    let down = null, moved = false;
    map.addEventListener('pointerdown', (e) => { if (e.pointerType === 'mouse' && e.button !== 0) return; down = { x: e.clientX, y: e.clientY, vx: vb.x, vy: vb.y }; moved = false; map.setPointerCapture(e.pointerId); });
    map.addEventListener('pointermove', (e) => {
      if (down) {
        const dx = e.clientX - down.x, dy = e.clientY - down.y;
        if (Math.hypot(dx, dy) > 4) { moved = true; map.classList.add('dragging'); }
        if (moved) { cancelAnimationFrame(flyAnim); const s = screenScale(); setView(down.vx - dx / s, down.vy - dy / s, vb.w); }
        return;
      }
      hover(e);
    });
    map.addEventListener('pointerup', (e) => { map.classList.remove('dragging'); if (down && !moved) click(e); down = null; });
    map.addEventListener('pointerleave', () => { $('#map-tip').hidden = true; });
    map.addEventListener('pointercancel', () => { down = null; map.classList.remove('dragging'); });
    map.addEventListener('wheel', (e) => { e.preventDefault(); cancelAnimationFrame(flyAnim); const p = svgPoint(e); zoomAt(e.deltaY < 0 ? 1.25 : 0.8, p.x, p.y); }, { passive: false });
    $('#zoom-in').onclick = () => zoomAt(1.5);
    $('#zoom-out').onclick = () => zoomAt(1 / 1.5);
    $('#zoom-reset').onclick = () => setView(0, 0, W);
    new ResizeObserver(() => scaleMarkers()).observe(map);
    $('#toggle-rx').onclick = (e) => { e.currentTarget.classList.toggle('on'); $('.atlas').classList.toggle('no-rx'); };
    // Countries belong to whichever room is active (see rooms.countryClick / countryTip).
    on('click', 'country', (el) => { if (el.dataset.cc && S.rooms) S.rooms.countryClick(el.dataset.cc); });
    on('hover', 'country', (el) => (S.rooms && S.rooms.countryTip(el.dataset.cc, el.dataset.name)) || `<b>${esc(flagOf(el.dataset.cc))} ${esc(el.dataset.name)}</b>`);
    on('hover', 'home', () => '<b>Your listening post</b>');
  }

  function init() {
    map = $('#map'); layersRoot = $('#layers');
    drawLand(); wire();
  }

  S.atlas = {
    W, H, px, py, unpx, unpy, init,
    layer, clearRoom, scaleMarkers, circle, text, glyph, pathD,
    setView, zoomAt, flyTo, lookAt, view, setMaxZoom, reset: () => setView(0, 0, W),
    drawNight, drawHome, pin, legend, tintCountries, selectCountry, countryShapes: shapes,
    on, pick, cancelPick, get el() { return map; }, COUNTRIES,
  };
})();
