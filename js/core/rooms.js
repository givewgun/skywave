/* Skywave · core/rooms.js
   The room registry and router. A room is a self-contained module:

     Skywave.rooms.register({
       id: 'aviation', label: 'Aviation', order: 40,
       panel(el, ctx) {},              // build the side panel once (el is the room's .view container)
       enter(ctx, params) {},          // room opened (params from the URL hash, e.g. {c:'JP'})
       leave(ctx) {},                  // room closed (its atlas layers are cleared for you)
       route(ctx, params) {},          // optional: new params while already open
       tick(ctx) {},                   // optional: every minute while open (after the sky updates)
       legend(ctx) { return html },    // optional: map legend
       maxZoom: 80,                    // optional: deepest map zoom (default 10)
       keys: { s: (ctx) => {} },       // optional: room shortcuts (lower-case key)
       help: [['S', 'scan the bands']],// optional: lines for the keys dialog
       search(ctx) { return inputEl }, // optional: '/' focuses it
       onEscape(ctx) { return true },  // optional: handled Esc?
       onCountryClick(cc, ctx) {},     // optional: default opens Broadcast for that country
       countryTip(cc, name, ctx) {},   // optional: map tooltip HTML for a country
       drift(ctx) {},                  // optional: the Drift button
       resume(ctx) {},                 // optional: ▶ pressed with nothing playing
       current(ctx) { return entry },  // optional: what ★ should save when nothing plays
       playable: { play(item, ctx), describe(item, ctx) -> { badge, title, sub } },  // logbook/alarm
     })

   ctx = { atlas, dial, player, sdr, scan, radio, logbook, sky, util, bus, rooms } */
(function () {
  'use strict';
  const S = window.Skywave;
  const { $, $$, esc, bus } = S.util;

  const list = [], byId = new Map();
  let activeId = null, started = false, hashLock = false;

  const ctx = {
    get atlas() { return S.atlas; }, get dial() { return S.dial; }, get player() { return S.player; },
    get sdr() { return window.SkySDR; }, get scan() { return S.scan; }, get radio() { return S.radio; },
    get logbook() { return S.logbook; }, get sky() { return S.sky; }, get util() { return S.util; },
    get bus() { return bus; }, get rooms() { return R; },
  };

  const R = {
    ctx,
    register(room) {
      if (!room || !room.id || byId.has(room.id)) { console.error('[Skywave] bad or duplicate room', room && room.id); return; }
      list.push(room); byId.set(room.id, room);
      list.sort((a, b) => (a.order || 0) - (b.order || 0));
      if (started) mount(room);
    },
    get(id) { return byId.get(id); },
    all() { return list.slice(); },
    active() { return byId.get(activeId) || null; },

    /** Open a room (or re-route the open one with new params). */
    open(id, params = {}) {
      const room = byId.get(id); if (!room) return;
      if (id === activeId) { if (room.route) call(room, 'route', params); else if (Object.keys(params).length) call(room, 'enter', params); return; }
      const prev = R.active();
      if (prev) { call(prev, 'leave'); S.atlas.clearRoom(prev.id); }
      activeId = id;
      document.body.dataset.mode = id;
      $$('.modes button').forEach((b) => b.setAttribute('aria-selected', b.dataset.room === id));
      $$('#panel > .view').forEach((v) => (v.hidden = v.dataset.view !== id));
      S.atlas.setMaxZoom(room.maxZoom || 10);
      S.atlas.legend(room.legend ? room.legend(ctx) : '');
      if (!Object.keys(params).length) R.setHash({}); // don't keep the previous room's link
      call(room, 'enter', params);
      bus.emit('room', id);
    },

    // ---- hooks the core calls on the active room (with sensible defaults)
    countryClick(cc) {
      const r = R.active();
      if (r && r.onCountryClick) return call(r, 'onCountryClick', cc);
      R.open('broadcast', { c: cc });
    },
    countryTip(cc, name) { const r = R.active(); return r && r.countryTip ? r.countryTip(cc, name, ctx) : ''; },
    resume() {
      const r = R.active();
      if (r && r.resume && r.resume(ctx) !== false) return;
      const last = S.player.now; if (last) R.play(last, { switchRoom: false });
    },
    drift() { const r = R.active(); if (r && r.drift) r.drift(ctx); },
    current() { const r = R.active(); return r && r.current ? r.current(ctx) : null; },
    /** Play a logbook/alarm entry through the room that owns it. */
    play(entry, { switchRoom = true } = {}) {
      entry = S.logbook.normalize(entry); if (!entry) return;
      const room = byId.get(entry.room); if (!room || !room.playable) return;
      if (switchRoom && activeId !== room.id) R.open(room.id);
      return room.playable.play(entry.item, ctx);
    },
    describe(entry) {
      const room = byId.get(entry.room);
      return room && room.playable && room.playable.describe ? room.playable.describe(entry.item, ctx) : { badge: '', title: entry.title, sub: '' };
    },
    keydown(e) {
      const r = R.active(); const k = e.key.toLowerCase();
      if (/^[1-9]$/.test(e.key)) { const t = list[+e.key - 1]; if (t) { R.open(t.id); return true; } }
      if (r && r.keys && r.keys[k]) { r.keys[k](ctx, e); return true; }
      return false;
    },
    escape() { const r = R.active(); return !!(r && r.onEscape && r.onEscape(ctx)); },
    search() { const r = R.active(); const el = r && r.search && r.search(ctx); if (el) { el.focus(); return true; } return false; },
    helpLines() { return list.flatMap((r) => (r.help || []).map(([k, d]) => [k, `${d} (${r.label})`])); },

    // ---- shareable links: #room=<id>&k=v… (legacy #c=, #s=, #sw= still work)
    setHash(params = {}) {
      const r = R.active(); if (!r) return;
      hashLock = true;
      const q = new URLSearchParams({ room: r.id, ...params }).toString();
      history.replaceState(null, '', '#' + q);
      setTimeout(() => (hashLock = false), 0);
    },
    readHash() {
      const p = Object.fromEntries(new URLSearchParams(location.hash.slice(1)));
      let id = p.room;
      if (!id && (p.c || p.s)) id = 'broadcast';
      if (!id && p.sw) id = 'shortwave';
      delete p.room;
      if (id && byId.has(id)) { R.open(id, p); return true; }
      return false;
    },

    /** Build tabs and panels, then open the room from the hash (or the first one). */
    start(defaultId) {
      started = true;
      list.forEach(mount);
      window.addEventListener('hashchange', () => { if (!hashLock) R.readHash(); });
      bus.on('sky', () => { const r = R.active(); if (r && r.tick) call(r, 'tick'); });
      if (!(location.hash.length > 1 && R.readHash())) R.open(defaultId || list[0].id);
    },
  };

  function call(room, fn, ...args) {
    if (typeof room[fn] !== 'function') return undefined; // every hook is optional
    try { return room[fn](...(fn === 'onCountryClick' ? [args[0], ctx] : [ctx, ...args])); }
    catch (e) { console.error(`[Skywave] room ${room.id}.${fn}`, e); }
  }
  function mount(room) {
    const nav = $('.modes');
    const idx = list.indexOf(room);
    const b = document.createElement('button');
    b.setAttribute('role', 'tab'); b.dataset.room = room.id; b.setAttribute('aria-selected', 'false');
    b.innerHTML = `${idx < 9 ? `<span class="k">${idx + 1}</span>` : ''}${esc(room.label)}`;
    b.onclick = () => R.open(room.id);
    nav.appendChild(b);
    // keep tab order = registry order
    [...nav.children].sort((x, y) => list.indexOf(byId.get(x.dataset.room)) - list.indexOf(byId.get(y.dataset.room))).forEach((n) => nav.appendChild(n));
    [...nav.children].forEach((n, i) => { const k = n.querySelector('.k'); if (k) k.textContent = i + 1; });
    const view = document.createElement('div');
    view.className = 'view'; view.dataset.view = room.id; view.hidden = true;
    $('#panel').appendChild(view);
    if (room.panel) { try { room.panel(view, ctx); } catch (e) { console.error(`[Skywave] room ${room.id}.panel`, e); } }
  }

  S.rooms = R;
})();
