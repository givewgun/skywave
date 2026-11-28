/* Skywave · rooms/broadcast.js — internet radio from every country (Radio Browser). */
(function () {
  'use strict';
  const S = window.Skywave;
  const { $, $$, esc, toast, COUNTRIES, flagOf, store, SECURE } = S.util;
  const { RB, normStation, stationQuery, dedupe } = S.radio;

  const DESK = [
    ['BBC World Service', 'BBC World Service', 'GB'], ['RFI Monde', 'RFI Monde', 'FR'], ['RNZ Pacific', 'RNZ Pacific', 'NZ'],
    ['Radio Exterior de España', 'Radio Exterior', 'ES'], ['NHK World Radio Japan', 'NHK World', 'JP'], ['KBS World Radio', 'KBS World', 'KR'],
    ['Radio Taiwan International', 'Radio Taiwan International', 'TW'], ['VOV5 · Voice of Vietnam', 'VOV5', 'VN'], ['Radio Habana Cuba', 'Radio Habana', 'CU'],
    ['Voice of Turkey', 'Voice of Turkey', 'TR'], ['Radio Romania International', 'Radio Romania International', 'RO'], ['WRMI Radio Miami International', 'WRMI', 'US'],
    ['Vatican News', 'Vatican News', 'VA'], ['ABC Radio Australia', 'Radio Australia', 'AU'], ['Channel Africa', 'Channel Africa', 'ZA'], ['Radio Thailand World Service', 'Radio Thailand', 'TH'],
  ];
  const st = { country: null, stations: [], filter: 'votes', tag: '', query: '', search: null, counts: new Map(), rbFailed: false, deskCache: {}, current: null };
  let el, ctx, countryReq = 0, driftReq = 0;

  // ---------------------------------------------------------------- entries
  const entryOf = (s) => ({ room: 'broadcast', id: 'bc:' + s.id, title: s.name, sub: [s.state, s.country].filter(Boolean).join(', '), item: s, pin: pinOf(s) });
  function pinOf(s) { const c = COUNTRIES.get(s.cc); const lat = s.lat != null ? s.lat : c && c.lat, lon = s.lon != null ? s.lon : c && c.lon; return lat != null ? [lat, lon] : null; }
  const metaOf = (s) => [flagOf(s.cc) + ' ' + (s.state ? s.state + ', ' : '') + s.country, s.tags.slice(0, 3).join(', '), (s.codec || '') + (s.bitrate ? ` ${s.bitrate}k` : '')].filter((x) => x.trim()).join(' · ');

  async function play(s) {
    st.current = s; markActive();
    if (S.rooms.active() && S.rooms.active().id === 'broadcast') S.rooms.setHash({ s: s.id });
    const ok = await S.player.playStream(entryOf(s), { url: s.url, hls: s.hls }, { meta: metaOf(s) });
    if (ok) RB.click(s.id);
  }
  function markActive() {
    $$('.row-item.active', el).forEach((r) => r.classList.remove('active'));
    const id = S.player.now && S.player.now.room === 'broadcast' && S.player.status !== 'idle' ? S.player.now.item.id : st.current && st.current.id;
    if (id) $$(`.row-item[data-id="${CSS.escape(id)}"]`, el).forEach((r) => r.classList.add('active'));
  }

  // ---------------------------------------------------------------- directory
  function applyCounts(list) {
    st.counts.clear();
    for (const c of list) { const cc = (c.iso_3166_1 || '').toUpperCase(); if (cc) st.counts.set(cc, (st.counts.get(cc) || 0) + c.stationcount); }
    if (isActive()) { S.atlas.tintCountries(st.counts); if (!st.country) render(); }
  }
  async function loadCounts() {
    const cached = store.get('counts', null) || (window.WORLD.rbCounts ? { at: 0, list: window.WORLD.rbCounts } : null);
    if (cached && cached.list) applyCounts(cached.list);
    if (cached && Date.now() - cached.at < 12 * 3600e3) return;
    try {
      const list = (await RB.get('countries?hidebroken=true')).map((c) => ({ iso_3166_1: c.iso_3166_1, stationcount: c.stationcount }));
      applyCounts(list); store.set('counts', { at: Date.now(), list }); st.rbFailed = false;
    } catch (e) {
      if (st.counts.size) return;
      st.rbFailed = true; toast('Station directory is unreachable right now — shortwave still works.');
      if (isActive() && !st.country) render();
    }
  }
  async function openCountry(cc, { quiet = false } = {}) {
    const req = ++countryReq;
    Object.assign(st, { country: cc, tag: '', query: '', search: null }); $('#bc-search', el).value = '';
    S.atlas.selectCountry(cc);
    const c = COUNTRIES.get(cc);
    if (c && !quiet) S.atlas.lookAt(c.lat, c.lon, ['RU', 'US', 'CA', 'CN', 'BR', 'AU'].includes(cc) ? 151 : 72);
    S.rooms.setHash({ c: cc });
    render(true);
    try {
      const list = await RB.get(stationQuery({ countrycode: cc, order: st.filter, reverse: 'true', limit: '400' }));
      if (req !== countryReq) return;
      st.stations = dedupe(list.map(normStation));
    } catch (e) { if (req !== countryReq) return; st.stations = []; if (isActive()) toast('Could not reach the station directory.'); }
    if (isActive()) render();
  }
  function goWorld() { Object.assign(st, { country: null, search: null, query: '' }); $('#bc-search', el).value = ''; S.atlas.selectCountry(''); S.atlas.reset(); S.rooms.setHash({}); render(); }
  function visible() {
    if (st.search) return st.search;
    let l = st.stations;
    if (st.tag) l = l.filter((s) => s.tags.some((t) => t.toLowerCase() === st.tag));
    if (st.query) { const q = st.query.toLowerCase(); l = l.filter((s) => (s.name + ' ' + s.tags.join(' ') + ' ' + s.state).toLowerCase().includes(q)); }
    return l;
  }

  // ---------------------------------------------------------------- render
  function logoOf(s) {
    const mono = esc((s.name.match(/[\p{L}\p{N}]/u) || ['·'])[0].toUpperCase());
    return s.favicon && /^https?:/.test(s.favicon) ? `<img src="${esc(s.favicon.replace(/^http:/, 'https:'))}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.replaceWith(document.createTextNode('${mono}'))">` : mono;
  }
  function stationRow(s) {
    const fav = S.logbook.isFav(entryOf(s));
    const where = [s.state, s.cc !== st.country ? `${flagOf(s.cc)} ${s.country}` : ''].filter(Boolean).join(' · ');
    return `<button class="row-item" data-id="${esc(s.id)}">
      <span class="logo">${logoOf(s)}</span>
      <span class="t"><div class="n">${fav ? '<span class="fav-on">★</span> ' : ''}${esc(s.name)}</div><div class="s">${esc([where, s.tags.slice(0, 3).join(', ')].filter(Boolean).join(' — ') || '—')}</div></span>
      <span class="r"><span>${esc(s.codec || '')}${s.bitrate ? ' ' + s.bitrate : ''}</span></span></button>`;
  }
  function dialItems() {
    return visible().map((s, i) => ({
      key: s.id, x: 40 + i * 90, label: s.name,
      peek: () => S.player.np({ freq: '', name: s.name, meta: [flagOf(s.cc), s.state || s.country, s.tags.slice(0, 3).join(', ')].filter(Boolean).join(' · ') }),
      select: () => { if (!S.player.isPlaying('bc:' + s.id)) play(s); },
    }));
  }
  function render(loading = false) {
    const list = $('#bc-list', el), crumbs = $('#bc-crumbs', el), chips = $('#bc-chips', el);
    if (!st.country) {
      crumbs.innerHTML = `<h2>The world, tuned in</h2><span class="count">${st.counts.size ? [...st.counts.values()].reduce((a, b) => a + b, 0).toLocaleString() + ' stations' : ''}</span>`;
      chips.innerHTML = '';
      if (st.search) list.innerHTML = `<div class="sec-label">Search results</div>` + (st.search.length ? st.search.map(stationRow).join('') : '<div class="empty">Nothing on that wavelength.</div>');
      else {
        const desk = DESK.map(([n, , cc], i) => `<button class="row-item desk" data-desk="${i}"><span class="logo country-row">${flagOf(cc)}</span><span class="t"><div class="n">${esc(n)}</div><div class="s">International service · also on shortwave</div></span><span class="r">▶</span></button>`).join('');
        const cs = [...st.counts.entries()].filter(([cc]) => COUNTRIES.has(cc)).sort((a, b) => b[1] - a[1]);
        const max = cs.length ? cs[0][1] : 1;
        const rows = cs.map(([cc, n]) => { const c = COUNTRIES.get(cc); return `<button class="row-item country-row" data-cc="${cc}"><span class="logo">${c.flag}</span><span class="t"><div class="n">${esc(c.name)}</div><div class="s"><span class="bar" style="width:${Math.max(3, Math.log(n + 1) / Math.log(max + 1) * 140)}px"></span></div></span><span class="r">${n.toLocaleString()}</span></button>`; }).join('');
        list.innerHTML = `<div class="sec-label">World service desk</div>${desk}<div class="sec-label">Every country · ${cs.length}</div>${rows || (st.rbFailed ? '<div class="empty">The directory is out of range.<small><button class="btn ghost" data-retry>Try again</button></small></div>' : '<div class="empty">Listening for the directory…</div>')}`;
      }
    } else {
      const c = COUNTRIES.get(st.country) || { name: st.country, flag: '' };
      crumbs.innerHTML = `<button class="back" data-back>← world</button><span class="flag">${c.flag}</span><h2>${esc(c.name)}</h2><span class="count">${loading ? 'tuning…' : st.stations.length + ' stations'}</span>`;
      const tags = new Map();
      st.stations.forEach((s) => s.tags.forEach((t) => { const k = t.toLowerCase(); if (k.length > 2 && k.length < 18) tags.set(k, (tags.get(k) || 0) + 1); }));
      const top = [...tags.entries()].sort((a, b) => b[1] - a[1]).slice(0, 9).map(([t]) => t);
      chips.innerHTML = [['votes', 'Loved'], ['clickcount', 'Most played'], ['clicktrend', 'Trending']].map(([k, l]) => `<button class="chip" data-order="${k}" aria-pressed="${st.filter === k}">${l}</button>`).join('')
        + top.map((t) => `<button class="chip" data-tag="${esc(t)}" aria-pressed="${st.tag === t}">${esc(t)}</button>`).join('');
      if (loading) { list.innerHTML = '<div class="empty">Tuning in…</div>'; return; }
      const vis = visible();
      list.innerHTML = vis.length ? vis.map(stationRow).join('') : '<div class="empty">Silence on this band.<small>Try another tag, or search the whole world.</small></div>';
    }
    markActive();
    if (isActive()) S.dial.set(dialItems(), [], { keepKey: st.current && st.current.id });
  }
  const isActive = () => S.rooms.active() && S.rooms.active().id === 'broadcast';

  async function playDesk(i) {
    const [label, q, cc] = DESK[i];
    toast(`Looking for ${esc(label)}…`, 2000);
    try {
      const list = (await RB.get(stationQuery({ name: q, order: 'votes', reverse: 'true', limit: '10' }))).map(normStation);
      const s = list.find((x) => x.cc === cc) || list[0];
      if (!s) return toast(`${esc(label)} isn't listed in the directory right now.`);
      st.deskCache = Object.fromEntries(list.map((x) => [x.id, x]));
      play(s);
    } catch (e) { toast('Directory unreachable.'); }
  }

  async function drift(tries = 0) {
    const req = tries ? driftReq : ++driftReq;
    if (st.country && st.stations.length && Math.random() < 0.7) {
      const pool = visible().slice(0, 150); const s = pool[Math.floor(Math.random() * pool.length)];
      if (s) { S.dial.goto(s.id); play(s); return; }
    }
    // Follow the night: favour countries where it is dark right now.
    const cs = [...st.counts.entries()].filter(([cc]) => COUNTRIES.has(cc));
    if (!cs.length) return toast('Directory still loading…');
    const sun = S.sky.sun;
    const dark = cs.filter(([cc]) => { const c = COUNTRIES.get(cc); return Sky.elevation(c.lat, c.lon, sun) < -6; });
    const pool = dark.length && Math.random() < 0.75 ? dark : cs;
    let tot = 0; const w = pool.map(([, n]) => (tot += Math.sqrt(n)));
    const r = Math.random() * tot; const cc = pool[w.findIndex((x) => x >= r)][0];
    window.SkyAudio.Ether.tune(0.7, 1800);
    try {
      const [raw] = await RB.get(stationQuery({ countrycode: cc, order: 'random', limit: '1', ...(SECURE ? { is_https: 'true' } : {}) }));
      if (req !== driftReq || !isActive()) return;
      if (!raw) { if (tries < 5) return drift(tries + 1); window.SkyAudio.Ether.settle(); return toast('The ether is quiet — try again.'); }
      const s = normStation(raw);
      const night = dark.some(([x]) => x === cc);
      toast(`${COUNTRIES.get(cc).flag} Drifting to ${esc(COUNTRIES.get(cc).name)}${night ? ' — where it is night' : ''}`);
      await openCountry(cc);
      if (req !== driftReq) return;
      if (!st.stations.some((x) => x.id === s.id)) st.stations.unshift(s);
      render(); S.dial.goto(s.id); play(s);
    } catch (e) { window.SkyAudio.Ether.settle(); toast('The ether is quiet — directory unreachable.'); }
  }

  // ---------------------------------------------------------------- panel
  function panel(view) {
    el = view;
    el.innerHTML = `<div class="panel-head">
        <div class="crumbs" id="bc-crumbs"></div>
        <div class="search"><input id="bc-search" type="search" placeholder="Search stations, cities, genres…" autocomplete="off" spellcheck="false"><kbd>/</kbd></div>
        <div class="chips" id="bc-chips"></div>
      </div>
      <div class="list" id="bc-list" tabindex="-1"></div>`;
    $('#bc-list', el).addEventListener('click', (e) => {
      const b = e.target.closest('button'); if (!b) return;
      if ('retry' in b.dataset) { st.rbFailed = false; render(); loadCounts(); return; }
      if (b.dataset.cc) openCountry(b.dataset.cc);
      else if (b.dataset.desk) playDesk(+b.dataset.desk);
      else if (b.dataset.id) { const s = visible().find((x) => x.id === b.dataset.id) || st.deskCache[b.dataset.id]; if (s) { play(s); S.dial.goto(s.id); } }
    });
    $('#bc-crumbs', el).addEventListener('click', (e) => { if (e.target.closest('[data-back]')) goWorld(); });
    $('#bc-chips', el).addEventListener('click', (e) => {
      const b = e.target.closest('.chip'); if (!b) return;
      if (b.dataset.order) { st.filter = b.dataset.order; openCountry(st.country, { quiet: true }); }
      else { st.search = null; st.tag = st.tag === b.dataset.tag ? '' : b.dataset.tag; render(); }
    });
    let qT;
    $('#bc-search', el).addEventListener('input', (e) => {
      const q = e.target.value.trim(); clearTimeout(qT);
      st.search = null;
      if (st.country) { st.query = q; render(); if (q.length < 3) return; }
      if (!q) { render(); return; }
      if (q.length < 2) return;
      qT = setTimeout(async () => {
        try {
          const [byName, byTag] = await Promise.all([
            RB.get(stationQuery({ name: q, order: 'votes', reverse: 'true', limit: '60', ...(st.country ? { countrycode: st.country } : {}) })),
            st.country ? Promise.resolve([]) : RB.get(stationQuery({ tag: q.toLowerCase(), order: 'votes', reverse: 'true', limit: '40' })),
          ]);
          if ($('#bc-search', el).value.trim() !== q) return;
          const res = dedupe([...byName, ...byTag].map(normStation));
          if (st.country) { if (!visible().length && res.length) { st.search = res; render(); } }
          else { st.search = res; render(); }
        } catch (err) { /* keep local results */ }
      }, 320);
    });
    S.util.bus.on('player:now', markActive);
    S.util.bus.on('player:state', markActive);
    S.util.bus.on('logbook', () => { if (isActive()) render(); });
    loadCounts();
  }

  async function route(params = {}) {
    if (params.c && params.c.toUpperCase() !== st.country) openCountry(params.c.toUpperCase());
    if (params.s) {
      try {
        const [raw] = await RB.get('stations/byuuid/' + encodeURIComponent(params.s));
        if (raw && isActive()) {
          const s = normStation(raw); st.current = s;
          if (!st.country) openCountry(s.cc, { quiet: true });
          S.player.np({ freq: '', name: s.name, meta: 'Press play to listen.' });
          const p = pinOf(s); if (p) S.atlas.pin(p[0], p[1]);
          S.player.updateFav();
        }
      } catch (e) { /* ignore */ }
    }
  }

  S.rooms.register({
    id: 'broadcast', label: 'Broadcast', order: 10,
    panel(view, c) { ctx = c; panel(view); },
    enter(c, params) { S.atlas.tintCountries(st.counts); S.atlas.selectCountry(st.country || ''); render(); route(params); },
    leave() { countryReq++; driftReq++; S.atlas.tintCountries(new Map()); S.atlas.selectCountry(''); },
    route(c, params) { route(params); },
    legend: () => '<span><i style="background:color-mix(in srgb,#182033,#ffb547 40%)"></i>more stations</span><span><i style="background:var(--cyan)"></i>you</span><span><i class="grey"></i>greyline</span>',
    search: () => $('#bc-search', el),
    onEscape() { if (st.country) { goWorld(); return true; } return false; },
    onCountryClick(cc) { openCountry(cc); },
    countryTip(cc, name) { const n = st.counts.get(cc); return `<b>${esc(flagOf(cc))} ${esc(name)}</b>` + (n ? ` <span class="d">${n.toLocaleString()} stations</span>` : ''); },
    drift: () => drift(),
    resume() {
      if (st.current) { play(st.current); return; }
      const n = S.dial.nearest(); const s = n && visible().find((x) => x.id === n.it.key);
      if (s) play(s); else drift();
    },
    current: () => (st.current ? entryOf(st.current) : null),
    playable: {
      play: (s) => play(s),
      describe: (s) => ({ badge: logoOf(s), title: s.name, sub: [s.state, s.country].filter(Boolean).join(', ') || s.tags.slice(0, 3).join(', ') }),
    },
    api: { openCountry, play },
  });
})();
