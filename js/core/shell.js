/* Skywave · core/shell.js
   Boots the app and owns what every room shares: clocks, the sky over your listening post,
   the keys and help dialog, the public API used by js/timer.js, and the service worker.
   Loads after the core modules and the rooms. */
(function () {
  'use strict';
  const S = window.Skywave;
  const { $, esc, clamp, store, bus, toast, SECURE } = S.util;
  const { Ether } = window.SkyAudio;
  const SDR = window.SkySDR;

  // ---------------------------------------------------------------- sky & home
  function guessHome() {
    const off = -new Date().getTimezoneOffset() / 60;
    const tz = (Intl.DateTimeFormat().resolvedOptions().timeZone || '').split('/')[0];
    const lat = { Europe: 48, America: 35, Asia: 25, Africa: 5, Australia: -30, Pacific: -15, Atlantic: 30, Indian: -10 }[tz] ?? 30;
    return { lat, lon: clamp(off * 15, -175, 175), guess: true };
  }
  /** Shared, mutated in place so rooms always see current values through ctx.sky. */
  S.sky = { home: store.get('home', null) || guessHome(), sun: null, advice: null, elevation: 0 };

  function skyMinute() {
    const sky = S.sky;
    sky.sun = Sky.subsolar();
    S.atlas.drawNight(sky.sun);
    sky.elevation = Sky.elevation(sky.home.lat, sky.home.lon, sky.sun);
    sky.advice = Sky.bandAdvice(sky.elevation);
    const chip = $('#sky-chip'); chip.dataset.mood = sky.advice.mood;
    $('#sky-text').textContent = `${sky.advice.text} Try ${sky.advice.bands.slice(0, 3).join(' · ')}`;
    chip.title = `Sun ${sky.elevation.toFixed(0)}° at your ${sky.home.guess ? 'estimated ' : ''}location. Click to set your listening post.`;
    bus.emit('sky', sky);
  }
  function setHome(h) {
    S.sky.home = { lat: h.lat, lon: h.lon, guess: false }; store.set('home', S.sky.home);
    S.atlas.drawHome(S.sky.home); skyMinute(); bus.emit('home', S.sky.home);
    $('#home-now').textContent = `Set to ${h.lat.toFixed(1)}°, ${h.lon.toFixed(1)}°`;
  }
  function wireHome() {
    const dlg = $('#home-dialog');
    $('#sky-chip').onclick = () => {
      $('#home-now').textContent = S.sky.home.guess ? 'Currently estimated from your time zone.' : `Currently ${S.sky.home.lat.toFixed(1)}°, ${S.sky.home.lon.toFixed(1)}°`;
      if (!dlg.open) dlg.showModal();
    };
    $('#home-geo').onclick = () => {
      if (!navigator.geolocation) return toast('Location not available here.');
      navigator.geolocation.getCurrentPosition((p) => { setHome({ lat: +p.coords.latitude.toFixed(2), lon: +p.coords.longitude.toFixed(2) }); dlg.close(); toast('Listening post set from your location.'); },
        () => toast('Location was refused — click the map instead.'), { timeout: 8000 });
    };
    $('#home-pick').onclick = () => { dlg.close(); toast('Click your spot on the map.'); S.atlas.pick((p) => { setHome(p); toast('Listening post set.'); }); };
  }
  function tick() {
    const now = new Date();
    $('#utc').textContent = now.toISOString().slice(11, 16);
    $('#local').textContent = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
  }

  // ---------------------------------------------------------------- keys & help
  const CORE_KEYS = [['Space', 'play / stop'], ['← →', 'previous / next on the dial'], ['D', 'drift to a surprise station'], ['F', 'favourite'], ['/', 'search'], ['+ − 0', 'zoom the map'], ['T', 'sleep timer & alarm'], ['Esc', 'back / close']];
  function renderHelp() {
    const rooms = S.rooms.all().map((r, i) => [String(i + 1), r.label]);
    const lines = [...CORE_KEYS, [rooms.map((r) => r[0]).join(' '), rooms.map((r) => r[1]).join(' · ')], ...S.rooms.helpLines()];
    $('#help-keys').innerHTML = lines.map(([k, d]) => `<dt>${esc(k)}</dt><dd>${esc(d)}</dd>`).join('');
  }
  function openHelp() { renderHelp(); const d = $('#help-dialog'); if (!d.open) d.showModal(); }
  function wireKeys() {
    document.addEventListener('keydown', (e) => {
      const typing = /INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName) || document.activeElement.isContentEditable;
      if (e.key === 'Escape') {
        if (typing) { document.activeElement.blur(); return; }
        if (S.player.drawer.open && S.player.drawer.el.dataset.size !== 'min') { S.player.drawer.size('min'); return; }
        if (S.atlas.cancelPick()) return;
        S.rooms.escape();
        return;
      }
      if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
      if ($('dialog[open]')) return;
      if (e.key === '/') { e.preventDefault(); S.rooms.search(); }
      else if (e.key === ' ') { e.preventDefault(); $('#btn-play').click(); }
      else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { e.preventDefault(); Ether.init(); S.dial.nudge(e.key === 'ArrowLeft' ? -1 : 1); }
      else if (e.key === 'd' || e.key === 'D') { Ether.init(); S.rooms.drift(); }
      else if (e.key === 'f' || e.key === 'F') $('#btn-fav').click();
      else if (e.key === '+' || e.key === '=') S.atlas.zoomAt(1.5);
      else if (e.key === '-') S.atlas.zoomAt(1 / 1.5);
      else if (e.key === '0') S.atlas.reset();
      else if (e.key === '?') openHelp();
      else S.rooms.keydown(e);
    });
    $('.brand').ondblclick = openHelp;
    $('.brand').title = 'Double-click (or press ?) for keys and credits';
  }

  // ---------------------------------------------------------------- public API (js/timer.js)
  const changeFns = [];
  const notify = () => changeFns.forEach((f) => { try { f(); } catch (e) { /* listener's problem */ } });
  bus.on('player:state', notify); bus.on('player:now', notify); bus.on('logbook', notify);
  const kindOf = (e) => (e.room === 'shortwave' ? 'sw' : e.room === 'broadcast' ? 'bc' : e.room);
  const stable = (e) => ({ room: e.room, id: e.id, title: e.title, sub: e.sub, item: e.item });
  const titleOf = (e) => (e.item && e.item.khz ? `${S.util.fmtKhz(e.item.khz)} · ${e.title}` : e.title);
  S.api = {
    isPlaying: () => S.player.status !== 'idle',
    current() { const e = S.player.now; return e && S.player.status !== 'idle' ? { kind: kindOf(e), title: titleOf(e), item: stable(e) } : null; },
    favourites: () => S.logbook.choices().map((e) => ({ kind: kindOf(e), title: (e.recent ? 'Recently: ' : '') + titleOf(e), item: stable(e) })),
    play: (item) => { Ether.init(); return S.rooms.play(item); },
    fadeOutAndStop: (seconds = 30) => S.player.fadeOutAndStop(seconds),
    toast: (html, ms) => toast(html, ms),
    onChange: (fn) => { if (typeof fn === 'function') changeFns.push(fn); },
  };

  // ---------------------------------------------------------------- boot
  function boot() {
    S.atlas.init();
    S.dial.init();
    S.logbook.init();
    S.player.init();
    wireHome(); wireKeys();
    S.atlas.drawHome(S.sky.home);
    skyMinute(); tick();
    setInterval(tick, 5000);
    setInterval(skyMinute, 60000);
    SDR.Receivers.refresh().then(() => bus.emit('receivers'));
    S.rooms.start('broadcast');
    if (S.sky.home.guess) setTimeout(() => toast('Tip: tap the sky line at the top to set your listening post — it sharpens the shortwave hints.', 5200), 2500);
    // Installable app: offline shell via the service worker. HTTPS only, so local development never serves stale files.
    if ('serviceWorker' in navigator && SECURE) window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
  }
  S.boot = boot;
  boot();
})();
