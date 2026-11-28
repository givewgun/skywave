/* Skywave · rooms/shortwave.js — what is on the air now (EiBi), heard live through public receivers. */
(function () {
  'use strict';
  const S = window.Skywave;
  const { $, $$, esc, toast, flagOf, fmtKhz, hhmm, SECURE, bus } = S.util;
  const SDR = window.SkySDR;
  const E = window.EIBI;

  // ---------------------------------------------------------------- EiBi helpers
  const ituIso = (itu) => (E.itu[itu] || [''])[0];
  const ituName = (itu) => E.countries[itu] || itu;
  const langName = (code) => (code || '').split(',').map((c) => E.langs[c] || c).filter(Boolean).join(' · ') || '—';
  const targetPoint = (code) => {
    const t = E.target[code]; if (t && t[0] != null) return [t[0], t[1]];
    const c = E.itu[code]; if (c && c[0]) return [c[1], c[2]];
    return null;
  };
  const targetLabel = (code) => (E.target[code] && E.target[code][2]) || E.countries[code] || code || 'wide';
  const liveMode = (b) => (!b ? 'am' : b.lng === '-CW' ? 'cwu' : /^-(TY|HF|DG)/.test(b.lng) || !Sky.bandOf(b.khz) ? 'usb' : 'am');
  const kiwiMode = (b) => (!b ? 'am' : b.lng === '-CW' ? 'cw' : /^-(TY|HF|DG)/.test(b.lng) ? 'usb' : 'am');

  const st = { band: '', lang: '', q: '', utility: false, sort: 'best', sel: null, site: '', onAirAll: null, onAir: [], kiwi: [], rx: null, rxFor: null, rxPinned: false };
  let el, list = [], shown = 0;
  const home = () => [S.sky.home.lat, S.sky.home.lon];
  const isActive = () => S.rooms.active() && S.rooms.active().id === 'shortwave';
  const entryOf = (b) => ({ room: 'shortwave', id: `sw:${b.khz}:${b.station}`, title: b.station, sub: `${fmtKhz(b.khz)} · ${langName(b.lng)} → ${targetLabel(b.target)}`, item: { khz: b.khz, name: b.station, iso: b.iso, lng: b.lng, target: b.target } });
  const isLive = (b) => S.player.isLiveFor(entryOf(b).id);

  // ---------------------------------------------------------------- on air
  function computeOnAir() {
    const now = new Date(), m = now.getUTCHours() * 60 + now.getUTCMinutes();
    const dow = (now.getUTCDay() + 6) % 7, prev = (dow + 6) % 7;
    const today = String(now.getUTCMonth() + 1).padStart(2, '0') + String(now.getUTCDate()).padStart(2, '0');
    // B seasons run Oct→Mar: put Jan–Jun after Oct–Dec so MMDD dates compare in season order.
    const isB = E.season[0] === 'B', ord = (d) => (isB && d < '0700' ? '1' : '0') + d;
    const h = home(), sun = S.sky.sun;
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
      const km = tx ? Sky.distance(tx, h) : null;
      const dark = tx && sun ? Sky.darkFraction(tx, h, sun) : 0.5;
      const score = tx ? Sky.pathScore(khz, km, dark) : 0.3;
      out.push({ id: 'e' + i, khz, start: s, end: e, station, lng, target, itu, txc, site, lat, lon, utility, iso: ituIso(itu), endsIn: (e - m + 1440) % 1440 || 1440, km, dark, score, key: tx ? lat.toFixed(1) + ',' + lon.toFixed(1) : '' });
    });
    st.onAirAll = out;
    return out;
  }
  function filtered() {
    let l = st.onAirAll || computeOnAir();
    if (!st.utility) l = l.filter((b) => !b.utility);
    st.onAir = l;
    if (st.site) l = l.filter((b) => b.key === st.site);
    if (st.band) { const b = Sky.BANDS.find((x) => x.id === st.band); l = l.filter((r) => r.khz >= b.lo && r.khz <= b.hi); }
    if (st.lang) l = l.filter((r) => r.lng.split(',').includes(st.lang));
    if (st.q) {
      const q = st.q.toLowerCase(), num = parseFloat(q);
      l = l.filter((r) => (!isNaN(num) && /^\d/.test(q)) ? String(r.khz).startsWith(q) : (r.station + ' ' + ituName(r.itu) + ' ' + langName(r.lng) + ' ' + targetLabel(r.target) + ' ' + r.site).toLowerCase().includes(q));
    }
    return st.sort === 'best' ? [...l].sort((a, b) => b.score - a.score) : [...l].sort((a, b) => a.khz - b.khz || a.station.localeCompare(b.station));
  }

  // ---------------------------------------------------------------- receivers
  function liveChoices(b) {
    const tp = targetPoint(b.target) || (b.lat != null ? [b.lat, b.lon] : home());
    return SDR.Receivers.rank(b.khz, tp, b.lat != null ? [b.lat, b.lon] : null).slice(0, 8);
  }
  function pickKiwi(b) {
    const free = st.kiwi.filter((k) => k.users < k.max); const pool = free.length ? free : st.kiwi;
    const near = (pt, n, skip = []) => pool.filter((k) => !skip.includes(k)).map((k) => ({ k, d: Sky.distance(pt, [k.lat, k.lon]) - k.snr * 15 }))
      .sort((a, c) => a.d - c.d).reduce((acc, x) => { if (acc.length < n && !acc.some((y) => Sky.distance([y.lat, y.lon], [x.k.lat, x.k.lon]) < 150)) acc.push(x.k); return acc; }, []);
    const inTarget = near(targetPoint(b.target) || home(), 3);
    return { inTarget, mine: near(home(), 1, inTarget) };
  }
  const kiwiUrl = (k, b) => (b ? `${k.url}/?f=${b.khz}${kiwiMode(b)}z10` : k.url + '/');
  const uberUrl = (r, b) => { const m = liveMode(b), bw = { am: [-5000, 5000], usb: [100, 2800], cwu: [400, 900] }[m] || [-5000, 5000]; return `https://${r.host}/?freq=${Math.round(b.khz * 1000)}&mode=${m}&bwl=${bw[0]}&bwh=${bw[1]}`; };
  const twenteUrl = (b) => `http://websdr.ewi.utwente.nl:8901/?tune=${b.khz}${kiwiMode(b)}`;

  /** KiwiSDR receivers are plain http: local mode only (http:// or file://). */
  function loadKiwi() {
    if (SECURE) return;
    S.util.loadScript('data/kiwi.js').then(() => {
      const okUrl = (u) => /^https?:\/\/[^\s"'<>]+$/i.test(u || '');
      st.kiwi = (window.KIWI_SNAPSHOT.rows || []).filter((r) => okUrl(r[1])).map(([name, url, lat, lon, loc, users, max, snr, antenna]) => ({ name, url, lat: +lat, lon: +lon, loc, users: +users || 0, max: +max || 4, snr: +snr || 0, antenna }));
      if (isActive()) { drawRx(); if (st.sel) renderDetail(st.sel); }
    }).catch(() => {});
  }

  // ---------------------------------------------------------------- playback
  async function listen(b, rx = st.rx) {
    const ok = await S.player.playLive(entryOf(b), { khz: b.khz, mode: liveMode(b), rx, choices: () => liveChoices(b), pinned: st.rxPinned });
    if (ok && isActive() && !S.scan.on) flyToBroadcast(b);
    if (st.sel && isActive()) renderDetail(st.sel);
  }
  bus.on('player:rx', (rx) => { if (S.player.now && S.player.now.room === 'shortwave') { st.rx = rx; if (st.sel) st.rxFor = st.sel.id; } });
  bus.on('player:state', () => { if (isActive() && st.sel) renderDetail(st.sel); });

  function selectBroadcast(b, { fromDial = false, fromScan = false } = {}) {
    st.sel = b;
    $$('#sw-list .row-item.active', el).forEach((r) => r.classList.remove('active'));
    $(`#sw-list [data-sw="${b.id}"]`, el)?.classList.add('active');
    S.player.np({ freq: fmtKhz(b.khz), name: b.station, meta: `${langName(b.lng)} → ${targetLabel(b.target)} · from ${b.site || ituName(b.txc)} · pick a receiver to listen` });
    if (S.player.live && fromDial && !fromScan) S.player.retarget(entryOf(b), b.khz, liveMode(b));
    S.player.updateFav();
    if (S.player.live && !fromDial && !fromScan && !isLive(b)) listen(b); // picked from the list: best receiver for its target
    if (!isActive()) return; // e.g. a scan stepping while you browse another room
    renderDetail(b);
    if (!fromDial) S.dial.goto('k' + b.khz);
    if (!fromScan) flyToBroadcast(b);
    S.rooms.setHash({ sw: b.khz });
  }

  // ---------------------------------------------------------------- map
  function drawTransmitters() {
    const L = S.atlas.layer('shortwave:tx').clear();
    const sites = new Map();
    st.onAir.forEach((b) => { if (!b.key) return; const s = sites.get(b.key) || { lat: b.lat, lon: b.lon, n: 0 }; s.n++; sites.set(b.key, s); });
    for (const [key, s] of sites) {
      const r = 1.2 + Math.sqrt(s.n) * 0.55;
      if (s.n > 6) L.circle('tx-halo', s.lat, s.lon, r * 2.2);
      L.circle('tx' + (st.site === key ? ' sel' : ''), s.lat, s.lon, r, { key });
    }
  }
  function drawRx(picks = []) {
    const L = S.atlas.layer('shortwave:rx').clear();
    const pickSet = new Set(picks);
    if (!SECURE) st.kiwi.forEach((k, i) => L.circle('rx' + (pickSet.has(k) ? ' pick' : '') + (k.users >= k.max ? ' busy' : ''), k.lat, k.lon, pickSet.has(k) ? 2.4 : 1.05, { i }));
    const cur = st.rx && st.rx.host;
    SDR.Receivers.list.forEach((r) => L.circle('ux' + (r.host === cur ? ' pick' : '') + (r.free > 0 ? '' : ' busy'), r.lat, r.lon, r.host === cur ? 3.2 : 2, { host: r.host }));
  }
  function drawPaths(b) {
    const P = S.atlas.layer('shortwave:paths').clear(), L = S.atlas.layer('shortwave:labels').clear();
    if (!b || b.lat == null) return;
    const tx = [b.lat, b.lon], tp = targetPoint(b.target);
    if (tp) {
      const pts = Sky.greatCircle(tx, tp, 80); P.path(pts, 'arc');
      const km = Sky.distance(tx, tp), hops = Math.max(1, Math.round(km / 3500));
      for (let i = 1; i < hops; i++) { const [la, lo] = pts[Math.round((i / hops) * 80)]; P.circle('hop', la, lo, 1.3); }
    }
    P.path(Sky.greatCircle(tx, home(), 80), 'arc me');
    L.circle('tx-sel', b.lat, b.lon, 4.2); L.circle('ping', b.lat, b.lon, 4);
    L.text(b.lat, b.lon, b.site || ituName(b.txc), 'map-label tx', { dy: '-1.1em' });
    if (tp) L.text(tp[0], tp[1], `→ ${targetLabel(b.target)}`, 'map-label tg', { dy: '0.35em' });
    const rx = st.rx;
    if (rx && Number.isFinite(rx.lat)) L.text(rx.lat, rx.lon, `🎧 ${rx.callsign || rx.name}`, 'map-label rxl', { dy: '1.8em' });
  }
  function flyToBroadcast(b) {
    if (!isActive()) return;
    const rx = st.rx;
    S.atlas.flyTo([b.lat != null ? [b.lat, b.lon] : null, targetPoint(b.target), rx ? [rx.lat, rx.lon] : null]);
  }

  // ---------------------------------------------------------------- render
  function render(fromClock = false) {
    if (fromClock || !st.onAirAll) computeOnAir();
    list = filtered();
    const all = st.onAir;
    $('#sw-sub', el).textContent = `${all.length.toLocaleString()} transmissions on air · EiBi ${E.season} schedule${new Date().toISOString().slice(0, 10) > E.ends ? ' (season ended — rebuild data)' : ''}`;
    const good = new Set(S.sky.advice ? S.sky.advice.bands : []);
    const rib = $('#ribbon', el);
    if (!rib.children.length) rib.innerHTML = Sky.BANDS.filter((b) => b.id !== 'LW').map((b) => `<button class="band" data-band="${b.id}" title="${b.id} · ${b.lo}–${b.hi} kHz"><canvas></canvas><span class="lbl">${b.id.replace('m', '')}</span></button>`).join('');
    $$('.band', rib).forEach((bt) => {
      const b = Sky.BANDS.find((x) => x.id === bt.dataset.band);
      const inBand = all.filter((r) => r.khz >= b.lo && r.khz <= b.hi);
      bt.classList.toggle('good', good.has(b.id)); bt.setAttribute('aria-pressed', st.band === b.id);
      bt.title = `${b.id} · ${b.lo.toLocaleString()}–${b.hi.toLocaleString()} kHz · ${inBand.length} on air${good.has(b.id) ? ' · favoured by your sky now' : ''}`;
      const cv = $('canvas', bt), w = cv.clientWidth || 20, h = cv.clientHeight || 28, dpr = devicePixelRatio || 1;
      cv.width = w * dpr; cv.height = h * dpr; const g = cv.getContext('2d'); g.scale(dpr, dpr);
      const bins = new Array(Math.max(4, Math.floor(w / 2))).fill(0);
      inBand.forEach((r) => { bins[Math.min(bins.length - 1, Math.floor((r.khz - b.lo) / (b.hi - b.lo) * bins.length))]++; });
      const mx = Math.max(3, ...bins);
      bins.forEach((v, i) => { if (!v) return; const bh = Math.max(2, (v / mx) * h); g.fillStyle = good.has(b.id) ? 'rgba(159,207,138,.85)' : 'rgba(255,181,71,.75)'; g.fillRect(i * 2, h - bh, 1.4, bh); });
    });
    const langs = new Map(); all.forEach((r) => r.lng.split(',').forEach((c) => c && langs.set(c, (langs.get(c) || 0) + 1)));
    $('#sw-lang', el).innerHTML = '<option value="">All languages</option>' + [...langs.entries()].sort((a, b) => b[1] - a[1]).slice(0, 60).map(([c, n]) => `<option value="${esc(c)}"${st.lang === c ? ' selected' : ''}>${esc(E.langs[c] || c)} (${n})</option>`).join('');
    const lst = $('#sw-list', el);
    const keepScroll = fromClock ? lst.scrollTop : 0, keepShown = fromClock ? shown : 0;
    shown = 0;
    lst.innerHTML = `<div class="chips" style="padding:10px 18px 2px">${st.site ? `<button class="chip" aria-pressed="true" data-clear-site>✕ ${esc((all.find((b) => b.key === st.site) || {}).site || 'site')}</button>` : ''}<button class="chip" data-sort="freq" aria-pressed="${st.sort === 'freq'}">By frequency</button><button class="chip" data-sort="best" aria-pressed="${st.sort === 'best'}">Best for my sky</button></div>`
      + (list.length ? '' : '<div class="empty">The band is quiet.<small>Clear a filter, or come back at dusk.</small></div>');
    more();
    while (shown < Math.min(keepShown, list.length)) more();
    lst.scrollTop = keepScroll;
    if (st.sel && !st.onAirAll.some((b) => b.id === st.sel.id)) { st.sel = null; $('#sw-detail', el).hidden = true; drawPaths(null); }
    drawTransmitters();
    const di = dialItems(list.filter((r) => r.khz >= 148));
    S.dial.set(di.items, di.segs, { keepKey: st.sel && 'k' + st.sel.khz });
    if (st.sel) { const s = st.onAirAll.find((b) => b.id === st.sel.id); if (s) { st.sel = s; renderDetail(s); } } else drawRx();
  }
  function dialItems(l) {
    const segs = [], items = []; let x = 40;
    for (const b of Sky.BANDS.filter((bd) => l.some((r) => r.khz >= bd.lo && r.khz <= bd.hi))) {
      const scale = b.id === 'MW' ? 0.42 : b.id === 'LW' ? 1.2 : 1.15;
      const seg = { x0: x, x1: x + (b.hi - b.lo) * scale, lo: b.lo, hi: b.hi, scale, step: b.id === 'MW' || b.id === 'LW' ? 9 : 10, label: b.id };
      segs.push(seg);
      const seen = new Set();
      for (const r of l.filter((r) => r.khz >= b.lo && r.khz <= b.hi).sort((a, c) => a.khz - c.khz)) {
        if (seen.has(r.khz)) continue; seen.add(r.khz);
        items.push({
          key: 'k' + r.khz, x: seg.x0 + (r.khz - b.lo) * scale, label: r.station, scale, good: r.score >= 0.6,
          peek: () => S.player.np({ freq: fmtKhz(r.khz), name: r.station, meta: `${langName(r.lng)} → ${targetLabel(r.target)}` }),
          select: (o) => { if (!st.sel || st.sel.khz !== r.khz) selectBroadcast(r, o); },
        });
      }
      x = seg.x1 + 110;
    }
    return { items, segs };
  }
  function row(r) {
    const bars = Math.round(r.score * 4);
    const left = r.endsIn < 60 ? `${r.endsIn} min left` : `until ${hhmm(r.end)}`;
    return `<button class="row-item sw-row${st.sel && st.sel.id === r.id ? ' active' : ''}" data-sw="${r.id}">
      <span class="f">${r.khz >= 1000 ? (r.khz / 1000).toFixed(r.khz % 1 ? 4 : 3).replace(/0+$/, '').replace(/\.$/, '') : r.khz}<small>${r.khz >= 1000 ? 'MHz' : 'kHz'} · ${(Sky.bandOf(r.khz) || { id: '' }).id}</small></span>
      <span class="t"><div class="n">${esc(flagOf(r.iso))} ${esc(r.station)}</div><div class="s">${esc(langName(r.lng))} → ${esc(targetLabel(r.target))}</div></span>
      <span class="r"><span class="score" title="Rough chance of hearing this path at your location">${[0, 1, 2, 3].map((i) => `<i class="${i < bars ? 'on' : ''}"></i>`).join('')}</span><span>${left}</span></span></button>`;
  }
  function more() {
    const lst = $('#sw-list', el); const next = list.slice(shown, shown + 120); shown += next.length;
    $('.more', lst)?.remove();
    lst.insertAdjacentHTML('beforeend', next.map(row).join('') + (shown < list.length ? `<button class="row-item more" style="display:block;text-align:center;color:var(--dim)">${list.length - shown} more…</button>` : ''));
  }

  function renderDetail(b) {
    const box = $('#sw-detail', el); box.hidden = false;
    const { inTarget, mine } = pickKiwi(b);
    const live = liveChoices(b);
    if (st.rxFor !== b.id || !st.rx) {
      const keep = S.player.live && st.rx && st.rx.host === SDR.Live.host;
      if (!keep) { st.rx = live[0] || null; st.rxPinned = false; }
      st.rxFor = b.id;
    }
    const rx = st.rx, near = rx && live.find((r) => r.host === rx.host);
    if (rx && !near) live.push({ ...rx, km: Sky.distance(targetPoint(b.target) || (b.lat != null ? [b.lat, b.lon] : home()), [rx.lat, rx.lon]) });
    const on = isLive(b);
    drawRx([...inTarget, ...mine]); drawPaths(b);
    const verdict = b.score > 0.7 ? 'likely audible where you are' : b.score > 0.4 ? 'worth a try from where you are' : b.score > 0.15 ? 'a long shot from where you are' : 'unlikely to reach you — use a receiver near the target';
    const probed = (r) => SDR.Receivers.probed(b.khz, r.host, liveMode(b));
    const snrTag = (r) => { const s = probed(r); return s == null ? '' : s < 3 ? ' · weak' : ` · ${Math.round(s)} dB`; };
    const kiwiBtn = (k, why) => `<a class="rx-btn" href="${esc(kiwiUrl(k, b))}" target="_blank" rel="noopener" data-rx="${st.kiwi.indexOf(k)}"><span class="a">${esc(k.name)}</span><span class="b">${esc(why)} · ${k.users}/${k.max} listening</span><span class="c">Open ↗</span></a>`;
    const via = rx
      ? `through <b>${esc(rx.callsign || rx.name)}</b> · ${esc(rx.loc || rx.cc)}<small>a real receiver${near ? ` ${Math.round(near.km).toLocaleString()} km from where this is beamed` : ''} · ${rx.free} free slot${rx.free === 1 ? '' : 's'}</small>`
      : 'No live receiver is free on this frequency right now.<small>Try “More ways to listen”.</small>';
    const pick = live.length > 1 ? `<select class="rx-pick" data-rx-pick aria-label="Choose receiver">${live.map((r) => `<option value="${esc(r.host)}"${rx && r.host === rx.host ? ' selected' : ''}>${esc(r.callsign || r.name)} — ${esc(r.loc || r.cc)} · ${Math.round(r.km).toLocaleString()} km${snrTag(r)}</option>`).join('')}</select>` : '';
    box.innerHTML = `<div class="hd"><h3>${esc(flagOf(b.iso))} ${esc(b.station)}</h3><span class="f">${fmtKhz(b.khz)}</span><button class="x" data-close-detail aria-label="Close">✕</button></div>
      <div class="listen">
        <button class="listen-btn${on ? ' on' : ''}" data-live${rx || on ? '' : ' disabled'}>${on ? '<span class="eq" aria-hidden="true"><i></i><i></i><i></i></span>Listening · stop' : '▶&nbsp; Listen live'}</button>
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
        <div class="rxs">${live.slice(0, 3).map((r) => `<a class="rx-btn" href="${esc(uberUrl(r, b))}" target="_blank" rel="noopener" data-full="${esc(r.host)}"><span class="a">${esc(r.callsign || r.name)} · ${esc(r.loc || r.cc)}</span><span class="b">UberSDR · secure connection${probed(r) != null ? ` · ${Math.max(0, Math.round(probed(r)))} dB` : ''}</span><span class="c">Open</span></a>`).join('')}</div>
        ${SECURE ? '' : `<p class="fine">Local mode only (plain-http receivers):</p><div class="rxs">${inTarget.map((k) => kiwiBtn(k, 'KiwiSDR near the target')).join('')}${mine.map((k) => kiwiBtn(k, 'KiwiSDR closest to you')).join('')}</div>`}
        <div class="alt">
          ${SECURE ? '' : `<a class="btn ghost" href="${esc(twenteUrl(b))}" target="_blank" rel="noopener" data-twente>Twente WebSDR ↗</a>`}
          <button class="btn ghost" data-stream>Station's internet stream</button>
        </div>
      </details>`;
  }

  // ---------------------------------------------------------------- scan
  function scanItems() {
    const seen = new Set();
    return filtered().filter((b) => !b.utility && b.khz >= (st.band === 'MW' ? 520 : 2300)).filter((b) => !seen.has(b.khz) && seen.add(b.khz)).sort((a, b) => a.khz - b.khz)
      .map((b) => ({ khz: b.khz, mode: liveMode(b), entry: entryOf(b), b, onStep: () => selectBroadcast(b, { fromDial: true, fromScan: true }) }));
  }
  function toggleScan() {
    if (S.scan.on && S.scan.opts && S.scan.opts.owner === 'shortwave') { S.scan.stop(true); return; }
    const items = scanItems();
    const start = st.sel ? Math.max(0, items.findIndex((it) => it.khz > st.sel.khz)) : 0;
    S.scan.start({
      items, startIndex: start, label: 'stations', owner: 'shortwave',
      forcePickRx: !!(S.player.now && S.player.now.room !== 'shortwave'),
      pickRx: (it) => { const rx = SDR.Receivers.rank(it.khz, home())[0]; if (rx) { st.rx = rx; st.rxPinned = true; } return rx; },
      onHold: (it) => flyToBroadcast(it.b),
    });
  }
  bus.on('scan:state', (raw) => {
    const on = raw && S.scan.opts && S.scan.opts.owner === 'shortwave';
    const btn = el && $('#sw-scan', el); if (!btn) return;
    btn.classList.toggle('on', on && isActive());
    btn.innerHTML = on && isActive() ? '<span class="eq" aria-hidden="true"><i></i><i></i><i></i></span>Stop scan' : '◎&nbsp; Scan';
    btn.setAttribute('aria-pressed', on);
  });

  // ---------------------------------------------------------------- panel & events
  function panel(view) {
    el = view;
    el.innerHTML = `<div class="panel-head">
        <div class="sw-head">
          <div><h2 class="sw-title">On the air now</h2><p class="sw-sub" id="sw-sub">EiBi schedule</p></div>
          <div class="sw-actions">
            <button class="scan-btn" id="sw-scan" aria-pressed="false" title="Scan the bands through a live receiver near you (S)">◎&nbsp; Scan</button>
            <label class="toggle"><input type="checkbox" id="sw-utility"> utilities</label>
          </div>
        </div>
        <div id="ribbon" class="ribbon" aria-label="Band activity"></div>
        <div class="sw-filters">
          <div class="search"><input id="sw-search" type="search" placeholder="Station, frequency, country…" autocomplete="off" spellcheck="false"><kbd>/</kbd></div>
          <select id="sw-lang" aria-label="Language"><option value="">All languages</option></select>
        </div>
      </div>
      <div id="sw-detail" class="sw-detail" hidden></div>
      <div class="list" id="sw-list" tabindex="-1"></div>`;
    $('#ribbon', el).addEventListener('click', (e) => { const b = e.target.closest('.band'); if (!b) return; st.band = st.band === b.dataset.band ? '' : b.dataset.band; render(); });
    $('#sw-lang', el).onchange = (e) => { st.lang = e.target.value; render(); };
    $('#sw-scan', el).onclick = () => toggleScan();
    $('#sw-utility', el).onchange = (e) => { st.utility = e.target.checked; render(); };
    let t; $('#sw-search', el).addEventListener('input', (e) => { clearTimeout(t); t = setTimeout(() => { st.q = e.target.value.trim(); render(); }, 150); });
    $('#sw-list', el).addEventListener('click', (e) => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.classList.contains('more')) return more();
      if (b.dataset.sort) { st.sort = b.dataset.sort; render(); return; }
      if ('clearSite' in b.dataset) { st.site = ''; render(); return; }
      const r = list.find((x) => x.id === b.dataset.sw); if (r) { S.scan.stop(); selectBroadcast(r); }
    });
    const detail = $('#sw-detail', el);
    detail.addEventListener('click', async (e) => {
      const b = st.sel; if (!b) return;
      if (e.target.closest('[data-live]')) { window.SkyAudio.Ether.init(); if (isLive(b)) S.player.stop(); else listen(b); return; }
      const full = e.target.closest('[data-full]');
      if (full) { const r = SDR.Receivers.list.find((x) => x.host === full.dataset.full); if (r) { e.preventDefault(); S.player.openPage(uberUrl(r, b), `${r.callsign || r.name} · ${r.loc || r.cc} · ${fmtKhz(b.khz)} · ${b.station}`, entryOf(b)); } return; }
      const rx = e.target.closest('[data-rx]');
      if (rx && !SECURE) { e.preventDefault(); const k = st.kiwi[+rx.dataset.rx]; S.player.openPage(kiwiUrl(k, b), `${k.name} · ${fmtKhz(b.khz)} · ${b.station}`, entryOf(b)); return; }
      if (e.target.closest('[data-twente]') && !SECURE) { e.preventDefault(); S.player.openPage(twenteUrl(b), `University of Twente WebSDR · ${fmtKhz(b.khz)} · ${b.station}`, entryOf(b)); return; }
      if (e.target.closest('[data-close-detail]')) { st.sel = null; detail.hidden = true; drawPaths(null); drawRx(); S.player.updateFav(); return; }
      if (e.target.closest('[data-stream]')) {
        try {
          const s = await S.radio.findStream(b.station.replace(/\b(R\.|Radio)\b/g, 'Radio'), b.iso);
          if (!s) return toast(`No internet stream found for ${esc(b.station)}.`);
          S.rooms.get('broadcast').playable.play(s); toast(`Streaming ${esc(s.name)} instead of the air.`);
        } catch (err) { toast('Directory unreachable.'); }
      }
    });
    detail.addEventListener('change', (e) => {
      const sel = e.target.closest('[data-rx-pick]'); const b = st.sel; if (!sel || !b) return;
      const rx = liveChoices(b).find((r) => r.host === sel.value); if (!rx) return;
      st.rx = rx; st.rxFor = b.id; st.rxPinned = true;
      if (S.player.live) listen(b, rx); else renderDetail(b);
    });
    // map: transmitter sites, live receivers, KiwiSDRs (local mode)
    const A = S.atlas;
    A.on('click', 'tx', (n) => { st.site = n.dataset.key; render(); }, 'shortwave');
    A.on('hover', 'tx', (n) => { const l = st.onAir.filter((b) => b.key === n.dataset.key); return l.length ? `<b>${esc(l[0].site || ituName(l[0].txc))}</b> <span class="d">${esc(ituName(l[0].txc))} · ${l.length} on air</span>` : ''; }, 'shortwave');
    A.on('click', 'ux', (n) => {
      const r = SDR.Receivers.list.find((x) => x.host === n.dataset.host), b = st.sel; if (!r) return;
      if (!b) { toast('Pick a station first, then choose a receiver.'); return; }
      const ok = SDR.Receivers.rank(b.khz).find((x) => x.host === r.host);
      if (!ok) { toast(`${esc(r.callsign || r.name)} can't take this frequency right now.`); return; }
      st.rx = { ...ok, km: Sky.distance(targetPoint(b.target) || (b.lat != null ? [b.lat, b.lon] : home()), [ok.lat, ok.lon]) }; st.rxFor = b.id; st.rxPinned = true;
      window.SkyAudio.Ether.init(); listen(b, st.rx);
    }, 'shortwave');
    A.on('hover', 'ux', (n) => { const r = SDR.Receivers.list.find((x) => x.host === n.dataset.host); return r ? `<b>${esc(r.callsign || r.name)}</b> <span class="d">${esc(r.loc)}</span><br><span class="d">live receiver · ${r.free} free · click to listen through it</span>` : ''; }, 'shortwave');
    A.on('click', 'rx', (n) => { const k = st.kiwi[+n.dataset.i]; if (k) S.player.openPage(kiwiUrl(k, st.sel), k.name, st.sel ? entryOf(st.sel) : null); }, 'shortwave');
    A.on('hover', 'rx', (n) => { const k = st.kiwi[+n.dataset.i]; return k ? `<b>${esc(k.name)}</b><br><span class="d">${k.users}/${k.max} listeners · click to open</span>` : ''; }, 'shortwave');
    bus.on('receivers', () => { if (isActive()) { drawRx(); if (st.sel) renderDetail(st.sel); } });
    bus.on('home', () => { st.onAirAll = null; if (isActive()) render(); });
    loadKiwi();
  }

  function route(params = {}) {
    if (!params.sw) return;
    const k = parseFloat(params.sw);
    const all = st.onAirAll || computeOnAir();
    const r = all.find((b) => b.khz === k && !b.utility) || all.find((b) => b.khz === k);
    if (r) selectBroadcast(r); else { st.q = String(k); $('#sw-search', el).value = k; render(); }
  }

  /** Play a saved shortwave entry: find it on air now, or say it isn't. */
  function playItem(item) {
    const all = computeOnAir();
    const r = all.find((b) => b.khz === item.khz && b.station === item.name) || all.find((b) => b.khz === item.khz && !b.utility);
    if (!r) { toast(`${esc(item.name)} isn't on ${fmtKhz(item.khz)} right now.`); return; }
    if (isActive()) render();
    selectBroadcast(r); return listen(r);
  }

  S.rooms.register({
    id: 'shortwave', label: 'Shortwave', order: 20,
    panel(view) { panel(view); },
    enter(c, params) {
      ['shortwave:paths', 'shortwave:rx', 'shortwave:tx', 'shortwave:labels'].forEach((n) => S.atlas.layer(n)); // z-order
      render(true); route(params);
      bus.emit('scan:state', S.scan.on);
    },
    leave() { /* layers are cleared by the registry */ },
    route(c, params) { route(params); },
    tick() { render(true); },
    legend: () => '<span><i style="background:var(--amber)"></i>transmitter on air</span><span><i style="background:var(--cyan)"></i>public SDR</span><span><i class="grey"></i>greyline</span>',
    keys: { s: () => toggleScan() },
    help: [['S', 'scan the bands']],
    search: () => $('#sw-search', el),
    drift() {
      const pool = st.onAir.filter((b) => b.score >= 0.5 && !b.utility);
      const src = pool.length ? pool : st.onAir;
      const b = src[Math.floor(Math.random() * src.length)];
      if (b) { selectBroadcast(b); if (!isLive(b)) listen(b); toast(`Drifted to ${fmtKhz(b.khz)} · ${esc(b.station)}`); }
    },
    resume() { if (st.sel) { listen(st.sel); return; } return false; },
    current: () => (st.sel ? entryOf(st.sel) : null),
    playable: {
      play: (item) => playItem(item),
      describe: (x) => ({
        badge: `<span class="f">${x.khz >= 1000 ? (x.khz / 1000).toFixed(3).replace(/0+$/, '').replace(/\.$/, '') : x.khz}<small>${x.khz >= 1000 ? 'MHz' : 'kHz'}</small></span>`,
        title: `${flagOf(x.iso)} ${x.name}`,
        sub: `${langName(x.lng)} → ${targetLabel(x.target)}${x.rx ? ' · via ' + x.rx : ''}`,
        rowClass: 'sw-row',
      }),
    },
    api: { liveMode, targetPoint, targetLabel },
  });
})();
