/* Skywave · rooms/aviation.js — live flight radar, airports & VHF frequencies, and live HF oceanic ATC / VOLMET. */
(function () {
  'use strict';
  const S = window.Skywave;
  const { $, $$, esc, clamp, fmtKhz, bus, toast, flagOf } = S.util;
  const IS_FILE = location.protocol === 'file:';

  // Airliner silhouette in a 24-unit box centred on (0,0), pointing north (-y).
  const PLANE_PATH =
    'M0 -10.5 L1.3 -4.5 L10.5 1.0 L10.5 2.8 L1.3 0.4 L1.1 6.2 L4.6 8.6 L4.6 10.0 L0.9 8.8 L0 9.6 L-0.9 8.8 L-4.6 10.0 L-4.6 8.6 L-1.1 6.2 L-1.3 0.4 L-10.5 2.8 L-10.5 1.0 L-1.3 -4.5 Z';

  const POLL_MS = 10000;
  const BACKOFF_MS = 45000;
  const VIEW_DEBOUNCE_MS = 700;
  const MAX_TRAIL_PTS = 120;
  const EMERGENCY_SQUAWKS = { '7700': 'EMERGENCY', '7600': 'RADIO FAIL', '7500': 'HIJACK' };

  const FREQ_GROUPS = [
    { key: 'ATIS', label: 'ATIS / Weather', match: /^(ATIS|D-ATIS|AWOS|ASOS|VOLMET)$/i },
    { key: 'TWR', label: 'Tower', match: /^(TWR|TOWER)$/i },
    { key: 'GND', label: 'Ground', match: /^(GND|GROUND|SMC|APRON|RMP|RAMP|GCCD)$/i },
    { key: 'APP', label: 'Approach', match: /^(APP|ARR|A\/D|APP\/DEP|DIR|RDR|RAD|RADAR|TML|TCA)$/i },
    { key: 'DEP', label: 'Departure', match: /^(DEP)$/i },
    { key: 'CTR', label: 'Center / Clearance', match: /^(CTR|ACC|CNTR|ARTCC|CENTER|CLD|DEL|CLNC|CD|CLNC DEL|DELIVERY|DLV)$/i },
    { key: 'OTHER', label: 'Other', match: /.*/ },
  ];

  // ---------------------------------------------------------------- state
  const st = {
    tab: 'flights',        // 'flights' | 'airports' | 'hf'
    q: '',
    enteredOnce: false,
    dataReady: false,
    dataAttempted: false,
    dataPromise: null,
    airports: [],          // parsed from window.AIRPORTS
    airportsByIdent: new Map(),
    airportsByIcao: new Map(),
    hfFamilies: [],        // parsed from window.AVIATION_HF
    hfById: new Map(),

    // live flights
    flights: [],           // normalized aircraft objects from last poll
    flightsByHex: new Map(),
    flightsSrc: '',
    flightsAt: 0,
    flightsErr: '',
    backoff: false,
    logged400: false,
    tooWide: false,
    trails: new Map(),     // hex -> [[lat, lon], ...]

    // selections
    selHex: null,
    pendingHex: null,
    selAirport: null,      // ident
    selHf: null,           // { famId, khz }
    lastHf: null,          // { famId, khz }
  };

  let el = null;
  let pollTimer = 0;
  let viewTimer = 0;
  let followRedrawTimer = 0;
  let inFlight = null;
  let enterReq = 0;

  const isActive = () => !!(S.rooms.active() && S.rooms.active().id === 'aviation');
  const scanningFamId = () => (S.scan.on && S.scan.opts && S.scan.opts.owner === 'aviation' ? S.scan.opts.tag : null);
  const homePt = () => [S.sky.home.lat, S.sky.home.lon];
  const nmBetween = (a, b) => window.Sky.distance(a, b) / 1.852;

  // ---------------------------------------------------------------- lazy data
  function parseAirports() {
    if (!window.AIRPORTS || !Array.isArray(window.AIRPORTS.rows)) return;
    st.airports = [];
    st.airportsByIdent.clear();
    st.airportsByIcao.clear();
    for (const r of window.AIRPORTS.rows) {
      const apt = {
        ident: r[0] || '',
        icao: r[1] || r[0] || '',
        iata: r[2] || '',
        name: r[3] || '',
        city: r[4] || '',
        cc: r[5] || '',
        lat: r[6],
        lon: r[7],
        size: r[8] || 'M',
        freqs: Array.isArray(r[9]) ? r[9] : [],
      };
      st.airports.push(apt);
      if (apt.ident) st.airportsByIdent.set(apt.ident.toUpperCase(), apt);
      if (apt.icao) st.airportsByIcao.set(apt.icao.toUpperCase(), apt);
    }
  }

  function parseHf() {
    if (!window.AVIATION_HF || !Array.isArray(window.AVIATION_HF.families)) return;
    st.hfFamilies = window.AVIATION_HF.families.slice();
    st.hfById.clear();
    for (const f of st.hfFamilies) st.hfById.set(f.id, f);
  }

  function ensureData() {
    if (st.dataReady) return Promise.resolve();
    if (!st.dataPromise) {
      st.dataPromise = Promise.allSettled([
        window.AIRPORTS ? Promise.resolve() : S.util.loadScript('data/airports.js'),
        window.AVIATION_HF ? Promise.resolve() : S.util.loadScript('data/aviation-hf.js'),
      ]).then(() => {
        if (window.AIRPORTS) parseAirports();
        if (window.AVIATION_HF) parseHf();
        st.dataAttempted = true;
        if (window.AIRPORTS && window.AVIATION_HF) {
          st.dataReady = true;
        } else {
          st.dataPromise = null; // allow retry on next enter/play
        }
      });
    }
    return st.dataPromise;
  }

  // ---------------------------------------------------------------- formatting helpers
  function fmtAlt(alt) {
    if (alt === 'G') return 'ground';
    if (typeof alt !== 'number' || !Number.isFinite(alt)) return '—';
    if (alt >= 18000) return 'FL' + String(Math.round(alt / 100)).padStart(3, '0');
    return Math.round(alt).toLocaleString('en-US') + ' ft';
  }

  function fmtVs(vs) {
    if (typeof vs !== 'number' || !Number.isFinite(vs)) return '—';
    if (Math.abs(vs) < 60) return 'level';
    return (vs > 0 ? '+' : '') + Math.round(vs).toLocaleString('en-US') + ' fpm';
  }

  function altClass(alt) {
    if (alt === 'G' || alt == null) return 'alt-g';
    if (alt < 10000) return 'alt-low';
    if (alt < 25000) return 'alt-mid';
    return 'alt-high';
  }

  function callsignOf(ac) {
    return ac.flight || ac.reg || (ac.hex ? ac.hex.toUpperCase() : '—');
  }

  function shortFamLabel(fam) {
    if (!fam) return '';
    const m = /^NAT Family ([A-Z])$/i.exec(fam.name);
    if (m) return 'NAT-' + m[1];
    if (fam.id.startsWith('volmet-')) return fam.name.replace(/\s+VOLMET$/i, '') + ' VOL';
    return fam.id.toUpperCase();
  }

  function hfEntry(fam, khz) {
    return {
      room: 'aviation',
      id: `av:${fam.id}:${khz}`,
      title: fam.name,
      sub: `${fmtKhz(khz)} USB · ${fam.region}`,
      item: { fam: fam.id, khz, name: fam.name, region: fam.region },
    };
  }

  function findNearestLargeAirport(pt) {
    let best = null;
    let bestD = Infinity;
    for (const a of st.airports) {
      if (a.size !== 'L') continue;
      const d = window.Sky.distance(pt, [a.lat, a.lon]);
      if (d < bestD) { bestD = d; best = a; }
    }
    return best;
  }

  // ---------------------------------------------------------------- flights polling
  function clearPollTimers() {
    clearTimeout(pollTimer); pollTimer = 0;
    clearTimeout(viewTimer); viewTimer = 0;
    clearTimeout(followRedrawTimer); followRedrawTimer = 0;
    if (inFlight) { inFlight.abort(); inFlight = null; }
  }

  function schedulePoll(ms) {
    clearTimeout(pollTimer);
    if (!isActive() || IS_FILE || document.visibilityState !== 'visible') return;
    pollTimer = setTimeout(() => { fetchFlights(); }, ms);
  }

  async function fetchFlights() {
    if (!isActive() || IS_FILE) return;
    if (document.visibilityState !== 'visible') return;

    const v = S.atlas.view();
    if (v.radiusNm > 400) {
      st.tooWide = true;
      st.flightsErr = '';
      if (inFlight) { inFlight.abort(); inFlight = null; }
      clearTimeout(pollTimer); pollTimer = 0;
      st.flights = [];
      st.flightsByHex.clear();
      drawPlanes();
      drawSelection();
      if (st.tab === 'flights') renderFlights();
      updateSub();
      return;
    }

    st.tooWide = false;
    const dist = clamp(Math.round(v.radiusNm), 5, 250);
    const lat = v.center.lat.toFixed(4);
    const lon = v.center.lon.toFixed(4);

    if (inFlight) inFlight.abort();
    const ctl = new AbortController();
    inFlight = ctl;

    try {
      const res = await fetch(`api/flights?lat=${lat}&lon=${lon}&dist=${dist}`, {
        signal: ctl.signal,
        headers: { Accept: 'application/json' },
      });
      if (inFlight !== ctl) return;
      inFlight = null;

      if (res.status === 400) {
        if (!st.logged400) { st.logged400 = true; console.warn('[Skywave aviation] /api/flights returned 400'); }
        st.flightsErr = 'Flight query out of range.';
        st.backoff = true;
        updateSub();
        if (st.tab === 'flights') renderFlights();
        schedulePoll(BACKOFF_MS);
        return;
      }
      if (!res.ok) {
        throw new Error('HTTP ' + res.status);
      }

      const data = await res.json();
      if (!isActive()) return;
      const rows = Array.isArray(data && data.ac) ? data.ac : [];
      st.flightsSrc = typeof data.src === 'string' ? data.src : '';
      st.flightsAt = data.t || Date.now();
      st.flightsErr = '';
      st.backoff = false;

      const list = [];
      const byHex = new Map();
      const seenHex = new Set();

      for (const r of rows) {
        if (!Array.isArray(r) || r.length < 6) continue;
        const hex = String(r[0] || '').toLowerCase();
        const aLat = r[4], aLon = r[5];
        if (!hex || typeof aLat !== 'number' || typeof aLon !== 'number') continue;
        const ac = {
          hex,
          flight: String(r[1] || '').trim(),
          type: String(r[2] || '').trim(),
          reg: String(r[3] || '').trim(),
          lat: aLat,
          lon: aLon,
          alt: r[6],
          gs: typeof r[7] === 'number' ? r[7] : null,
          track: typeof r[8] === 'number' ? r[8] : null,
          vs: typeof r[9] === 'number' ? r[9] : null,
          squawk: r[10] != null ? String(r[10]).trim() : null,
          cat: r[11] != null ? String(r[11]).trim() : null,
        };
        list.push(ac);
        byHex.set(hex, ac);
        seenHex.add(hex);

        // Record trail positions for selected aircraft (and any tracked trail).
        if (hex === st.selHex || st.trails.has(hex)) {
          const pts = st.trails.get(hex) || [];
          const prev = pts[pts.length - 1];
          if (!prev || prev[0] !== aLat || prev[1] !== aLon) {
            pts.push([aLat, aLon]);
            if (pts.length > MAX_TRAIL_PTS) pts.shift();
            st.trails.set(hex, pts);
          }
        }
      }

      // Prune stale trails for aircraft no longer tracked (keep selected).
      if (st.trails.size > 40) {
        for (const k of st.trails.keys()) {
          if (k !== st.selHex && !seenHex.has(k)) st.trails.delete(k);
        }
      }

      st.flights = list;
      st.flightsByHex = byHex;

      // Honour pending flight hash selection if it just appeared.
      if (st.pendingHex && byHex.has(st.pendingHex)) {
        const target = byHex.get(st.pendingHex);
        st.pendingHex = null;
        selectAircraft(target.hex, { follow: true, updateHash: false });
      } else if (st.selHex && byHex.has(st.selHex)) {
        const sel = byHex.get(st.selHex);
        followAircraft(sel);
        renderDetail();
      }

      drawPlanes();
      drawTrail();
      drawSelection();
      updateSub();
      if (st.tab === 'flights') renderFlights();
      schedulePoll(POLL_MS);
    } catch (err) {
      if (inFlight === ctl) inFlight = null;
      if (err && err.name === 'AbortError') return;
      if (!isActive()) return;
      st.backoff = true;
      st.flightsErr = 'Live flight feed temporarily unavailable — retrying in 45 s.';
      updateSub();
      if (st.tab === 'flights') renderFlights();
      schedulePoll(BACKOFF_MS);
    }
  }

  function followAircraft(ac) {
    if (!ac || !isActive()) return;
    const v = S.atlas.view();
    S.atlas.lookAt(ac.lat, ac.lon, Math.min(v.degWide, 4.5), true, { silent: true }); // our own move: no re-poll
    clearTimeout(followRedrawTimer);
    followRedrawTimer = setTimeout(() => {
      followRedrawTimer = 0;
      if (!isActive()) return;
      drawAirports();
      if (st.tab === 'flights') { renderFlights(); updateSub(); }
      else if (st.tab === 'airports') renderAirports();
    }, 750);
  }

  // ---------------------------------------------------------------- map drawing
  function ensureLayers() {
    // Explicit z-order: airports → trail → planes → selection → HF centres
    ['aviation:airports', 'aviation:trail', 'aviation:planes', 'aviation:sel', 'aviation:hf'].forEach((n) => S.atlas.layer(n));
  }

  function drawAirports() {
    if (!isActive()) return;
    const L = S.atlas.layer('aviation:airports').clear();
    if (!st.airports.length) return;
    const v = S.atlas.view();
    const { n, s, w, e } = v.bounds;
    const showM = v.degWide < 25;
    const padLat = (n - s) * 0.15;
    const padLon = (e - w) * 0.15;
    for (const a of st.airports) {
      if (a.size === 'M' && !showM) continue;
      if (a.lat < s - padLat || a.lat > n + padLat || a.lon < w - padLon || a.lon > e + padLon) continue;
      const isSel = st.selAirport === a.ident;
      const cls = `apt apt-${a.size}${isSel ? ' sel' : ''}`;
      L.dot(cls, a.lat, a.lon, (a.size === 'L' ? 5 : 3.5) * (isSel ? 1.35 : 1), { ident: a.ident });
    }
  }

  function drawTrail() {
    if (!isActive()) return;
    const L = S.atlas.layer('aviation:trail').clear();
    if (!st.selHex) return;
    const pts = st.trails.get(st.selHex);
    if (pts && pts.length >= 2) {
      L.path(pts, 'av-trail');
    }
  }

  function drawPlanes() {
    if (!isActive()) return;
    const L = S.atlas.layer('aviation:planes').clear();
    if (!st.flights.length) return;
    for (const ac of st.flights) {
      const isSel = ac.hex === st.selHex;
      const isEmg = !!(ac.squawk && EMERGENCY_SQUAWKS[ac.squawk]);
      const cls = `plane ${altClass(ac.alt)}${isSel ? ' sel' : ''}${isEmg ? ' emg' : ''}`;
      L.glyph(ac.lat, ac.lon, PLANE_PATH, ac.track ?? 0, 18, cls, { hex: ac.hex });
    }
  }

  function drawSelection() {
    if (!isActive()) return;
    const L = S.atlas.layer('aviation:sel').clear();
    if (st.selHex && st.flightsByHex.has(st.selHex)) {
      const ac = st.flightsByHex.get(st.selHex);
      L.dot('av-sel-ring', ac.lat, ac.lon, 16);
      const lbl = `${callsignOf(ac)} · ${fmtAlt(ac.alt)}`;
      L.text(ac.lat, ac.lon, lbl, 'map-label av-sel-lbl', { dy: '-1.35em', fs: 12 });
    } else if (st.selAirport && st.airportsByIdent.has(st.selAirport.toUpperCase())) {
      const apt = st.airportsByIdent.get(st.selAirport.toUpperCase());
      L.dot('av-sel-ring apt-ring', apt.lat, apt.lon, 12);
      const code = apt.iata ? `${apt.icao}/${apt.iata}` : apt.icao;
      L.text(apt.lat, apt.lon, code, 'map-label av-sel-lbl', { dy: '-1.2em', fs: 12 });
    }
  }

  function drawHfLayer() {
    if (!isActive()) return;
    const L = S.atlas.layer('aviation:hf').clear();
    if (st.tab !== 'hf' || !st.hfFamilies.length) return;
    for (const fam of st.hfFamilies) {
      if (!Array.isArray(fam.center) || fam.center.length < 2) continue;
      const isCur = st.selHf && st.selHf.famId === fam.id;
      const cls = `hf-pt ${fam.kind}${isCur ? ' sel' : ''}`;
      L.dot(cls, fam.center[0], fam.center[1], isCur ? 7 : 5, { fam: fam.id });
      L.text(fam.center[0], fam.center[1], shortFamLabel(fam), 'map-label hf-lbl', { dy: '-1em', fs: 11 });
    }
  }

  // ---------------------------------------------------------------- selection actions
  function selectAircraft(hex, { follow = true, updateHash = true } = {}) {
    const key = String(hex || '').toLowerCase();
    const ac = st.flightsByHex.get(key);
    st.selAirport = null;
    st.selHex = ac ? ac.hex : key;
    if (ac) {
      const pts = st.trails.get(ac.hex) || [];
      if (!pts.length || pts[pts.length - 1][0] !== ac.lat || pts[pts.length - 1][1] !== ac.lon) {
        pts.push([ac.lat, ac.lon]);
        st.trails.set(ac.hex, pts);
      }
      if (follow) followAircraft(ac);
    }
    if (updateHash && st.selHex) S.rooms.setHash({ f: st.selHex });
    drawPlanes();
    drawTrail();
    drawSelection();
    renderDetail();
    if (st.tab === 'flights') renderFlights();
  }

  function selectAirport(ident, { fly = true, updateHash = true } = {}) {
    const apt =
      st.airportsByIdent.get(String(ident || '').toUpperCase()) ||
      st.airportsByIcao.get(String(ident || '').toUpperCase());
    if (!apt) return;
    st.selHex = null;
    st.selAirport = apt.ident;
    if (fly) S.atlas.lookAt(apt.lat, apt.lon, 1.6);
    if (updateHash) S.rooms.setHash({ a: apt.icao || apt.ident });
    drawAirports();
    drawTrail();
    drawPlanes();
    drawSelection();
    renderDetail();
    if (st.tab === 'airports') renderAirports();
  }

  function clearSelection() {
    let cleared = false;
    if (st.selHex) { st.selHex = null; cleared = true; }
    if (st.selAirport) { st.selAirport = null; cleared = true; }
    if (!cleared) return false;
    drawPlanes();
    drawTrail();
    drawAirports();
    drawSelection();
    renderDetail();
    if (st.tab === 'flights') renderFlights();
    else if (st.tab === 'airports') renderAirports();
    return true;
  }

  // ---------------------------------------------------------------- HF playback & scan
  function playHf(fam, khz, { fromDial = false } = {}) {
    if (!fam || !khz) return Promise.resolve(false);
    const entry = hfEntry(fam, khz);
    if (S.player.isLiveFor(entry.id) && !fromDial) {
      S.player.stop();
      return Promise.resolve(false);
    }
    const sameLiveFam =
      fromDial &&
      S.player.live &&
      S.player.now &&
      S.player.now.room === 'aviation' &&
      st.lastHf &&
      st.lastHf.famId === fam.id;
    st.selHf = { famId: fam.id, khz };
    st.lastHf = { famId: fam.id, khz };
    if (isActive()) {
      S.rooms.setHash({ hf: khz });
      if (!fromDial && st.tab === 'hf') S.dial.goto(`hf:${fam.id}:${khz}`);
      drawHfLayer();
      highlightHf();
    }
    S.player.updateFav();
    if (sameLiveFam) {
      S.player.retarget(entry, khz, 'usb');
      return Promise.resolve(true);
    }
    return S.player.playLive(entry, {
      khz,
      mode: 'usb',
      bw: [100, 2800],
      choices: () => (window.SkySDR ? window.SkySDR.Receivers.rank(khz, fam.center) : []),
      pinned: false,
    });
  }

  function toggleScanFamily(fam) {
    if (!fam) return;
    if (scanningFamId() === fam.id) {
      S.scan.stop(true);
      return;
    }
    // Another room or ocean live? Make the scan pick a receiver near this family's ocean.
    const otherRegion =
      S.player.live &&
      (!S.player.now || S.player.now.room !== 'aviation' || !st.lastHf || st.lastHf.famId !== fam.id);
    const items = fam.freqs_khz.map((k) => ({
      khz: k,
      mode: 'usb',
      bw: [100, 2800],
      entry: hfEntry(fam, k),
      onStep() {
        st.selHf = { famId: fam.id, khz: k };
        st.lastHf = { famId: fam.id, khz: k };
        if (isActive()) {
          highlightHf();
          drawHfLayer();
          if (st.tab === 'hf') S.dial.goto(`hf:${fam.id}:${k}`);
        }
      },
    }));
    S.scan.start({
      owner: 'aviation',
      tag: fam.id,
      items,
      pickRx: (it) => (window.SkySDR ? window.SkySDR.Receivers.rank(it.khz, fam.center)[0] : null),
      label: fam.name + ' frequencies',
      forcePickRx: otherRegion,
      probeMs: 3500,
      dwellMs: 40000,
      minSnr: 4,
      fadeSnr: 2,
    });
    updateScanButtons();
  }

  function scanShortcut() {
    if (scanningFamId()) { S.scan.stop(true); return; }
    if (!st.hfFamilies.length) return;
    if (st.tab !== 'hf') setTab('hf');
    const fam =
      (st.selHf && st.hfById.get(st.selHf.famId)) ||
      (st.lastHf && st.hfById.get(st.lastHf.famId)) ||
      st.hfFamilies.find((f) => f.status === 'active') ||
      st.hfFamilies[0];
    if (fam) toggleScanFamily(fam);
  }

  function syncDial() {
    if (!isActive()) return;
    if (st.tab !== 'hf' || !st.hfFamilies.length) {
      S.dial.set([], []);
      return;
    }
    const items = [];
    let idx = 0;
    for (const fam of st.hfFamilies) {
      const short = shortFamLabel(fam);
      for (const khz of fam.freqs_khz) {
        const key = `hf:${fam.id}:${khz}`;
        items.push({
          key,
          x: 40 + idx * 92,
          label: `${short} ${khz}`,
          good: fam.status === 'active',
          peek: () => S.player.np({ freq: fmtKhz(khz), name: fam.name, meta: `${fam.region} · USB` }),
          select: () => {
            const entry = hfEntry(fam, khz);
            if (!S.player.isLiveFor(entry.id)) playHf(fam, khz, { fromDial: true });
          },
        });
        idx++;
      }
    }
    const keepKey = st.selHf ? `hf:${st.selHf.famId}:${st.selHf.khz}` : undefined;
    S.dial.set(items, [], { keepKey });
  }

  // ---------------------------------------------------------------- UI rendering
  function updateSub() {
    if (!el) return;
    const sub = $('#av-sub', el);
    if (!sub) return;
    if (st.tab === 'flights') {
      if (IS_FILE) { sub.textContent = 'Live flights need the hosted site'; return; }
      if (st.tooWide) { sub.textContent = 'Zoom in to load live aircraft (≤ 250 nm)'; return; }
      if (st.flightsErr) { sub.textContent = st.flightsErr; return; }
      if (!st.flightsAt) { sub.textContent = 'Loading nearby traffic…'; return; }
      const n = visibleFlights().length;
      sub.textContent = `${n} aircraft in view${st.flightsSrc ? ' · via ' + st.flightsSrc : ''}`;
    } else if (st.tab === 'airports') {
      sub.textContent = st.airports.length
        ? `${st.airports.length.toLocaleString()} major & scheduled airports · OurAirports`
        : 'Loading airports…';
    } else {
      sub.textContent = `${st.hfFamilies.length} oceanic ATC & VOLMET families · USB on UberSDR`;
    }
  }

  function setTab(tab) {
    if (!['flights', 'airports', 'hf'].includes(tab)) return;
    st.tab = tab;
    st.q = '';
    const inp = $('#av-search', el);
    if (inp) {
      inp.value = '';
      inp.placeholder =
        tab === 'flights'
          ? 'Filter callsign, reg, type…'
          : tab === 'airports'
            ? 'Search airport, ICAO, IATA, city…'
            : 'Filter HF family, station, kHz…';
    }
    $$('.av-seg button', el).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.tab === tab)));
    drawHfLayer();
    syncDial();
    renderDetail();
    renderBody();
    updateSub();
  }

  function visibleFlights() {
    const v = S.atlas.view();
    const { n, s, w, e } = v.bounds;
    const cPt = [v.center.lat, v.center.lon];
    const q = st.tab === 'flights' ? st.q.toLowerCase() : '';
    const out = [];
    for (const ac of st.flights) {
      const inView = ac.lat >= s && ac.lat <= n && ac.lon >= w && ac.lon <= e;
      if (!inView && ac.hex !== st.selHex) continue;
      if (q) {
        const hay = `${ac.flight} ${ac.reg} ${ac.type} ${ac.hex} ${ac.squawk || ''}`.toLowerCase();
        if (!hay.includes(q)) continue;
      }
      out.push({ ...ac, distNm: nmBetween(cPt, [ac.lat, ac.lon]) });
    }
    out.sort((a, b) => a.distNm - b.distNm);
    return out;
  }

  function renderDetail() {
    if (!el) return;
    const box = $('#av-detail', el);
    if (!box) return;

    if (st.selHex) {
      const ac = st.flightsByHex.get(st.selHex);
      if (!ac) {
        box.hidden = false;
        box.innerHTML = `<div class="hd"><h3>${esc(st.selHex.toUpperCase())}</h3><button class="x" data-close-detail aria-label="Close">✕</button></div>
          <p class="av-note">Waiting for position update from this aircraft…</p>`;
        return;
      }
      const emg = ac.squawk && EMERGENCY_SQUAWKS[ac.squawk];
      const cs = callsignOf(ac);
      const adsbUrl = `https://globe.adsb.lol/?icao=${encodeURIComponent(ac.hex)}`;
      box.hidden = false;
      box.innerHTML = `<div class="hd">
          <h3>${esc(cs)}${emg ? ` <span class="av-emg-pill">${esc(emg)}</span>` : ''}</h3>
          <span class="f">${esc(fmtAlt(ac.alt))}</span>
          <button class="x" data-close-detail aria-label="Close">✕</button>
        </div>
        <dl class="facts">
          <dt>REG</dt><dd class="mono">${esc(ac.reg || '—')}</dd>
          <dt>TYPE</dt><dd class="mono">${esc(ac.type || '—')}${ac.cat ? ` · cat ${esc(ac.cat)}` : ''}</dd>
          <dt>SPEED</dt><dd class="mono">${ac.gs != null ? esc(ac.gs + ' kt') : '—'}${ac.track != null ? ` · hdg ${String(ac.track).padStart(3, '0')}°` : ''}</dd>
          <dt>VERT RATE</dt><dd class="mono">${esc(fmtVs(ac.vs))}</dd>
          <dt>SQUAWK</dt><dd class="mono">${esc(ac.squawk || '—')}</dd>
          <dt>ICAO HEX</dt><dd class="mono">${esc(ac.hex.toUpperCase())}</dd>
        </dl>
        <div class="av-detail-actions">
          <a class="btn ghost" href="${esc(adsbUrl)}" target="_blank" rel="noopener">Open on adsb.lol ↗</a>
          <span class="av-follow-tag">Following on map</span>
        </div>`;
      return;
    }

    if (st.selAirport) {
      const apt = st.airportsByIdent.get(st.selAirport.toUpperCase());
      if (!apt) { box.hidden = true; return; }
      const codes = [apt.icao, apt.iata].filter(Boolean).join(' / ');
      const liveAtcUrl = `https://www.liveatc.net/search/?icao=${encodeURIComponent(apt.icao || apt.ident)}`;

      // Group frequencies by ATC function.
      const grouped = FREQ_GROUPS.map((g) => ({ ...g, items: [] }));
      for (const f of apt.freqs) {
        const fType = String(f[0] || '');
        const fDesc = String(f[1] || '');
        const fMhz = Number(f[2]);
        if (!Number.isFinite(fMhz)) continue;
        const grp = grouped.find((g) => g.match.test(fType)) || grouped[grouped.length - 1];
        grp.items.push({ type: fType, desc: fDesc, mhz: fMhz });
      }
      const freqHtml = grouped
        .filter((g) => g.items.length)
        .map((g) => `<div class="av-fgrp"><span class="av-fgrp-lbl">${esc(g.label)}</span><div class="av-fvals">${g.items
          .map((f) => `<span class="av-fval" title="${esc(f.desc || f.type)}"><b>${esc(f.type)}</b> ${f.mhz.toFixed(3)}</span>`)
          .join('')}</div></div>`)
        .join('');

      box.hidden = false;
      box.innerHTML = `<div class="hd">
          <h3>${esc(flagOf(apt.cc))} ${esc(apt.name)}</h3>
          <span class="f">${esc(codes || apt.ident)}</span>
          <button class="x" data-close-detail aria-label="Close">✕</button>
        </div>
        <p class="av-apt-meta">${esc([apt.city, apt.cc].filter(Boolean).join(', '))} · ${apt.size === 'L' ? 'Large hub' : 'Scheduled airport'}</p>
        ${freqHtml ? `<div class="av-freqs">${freqHtml}</div>` : '<p class="av-note">No VHF frequencies listed in OurAirports.</p>'}
        <div class="av-detail-actions">
          <a class="btn" href="${esc(liveAtcUrl)}" target="_blank" rel="noopener" title="Opens liveatc.net in a new tab">Listen on LiveATC <span class="av-ext">· new tab ↗</span></a>
          <button type="button" class="btn ghost" data-go-hf>Play oceanic HF here</button>
        </div>
        <p class="av-fine">Tower, ground and approach use VHF (118–137 MHz), which only carries line-of-sight from the airport. Skywave's live receivers are shortwave (0–30 MHz), and LiveATC doesn't allow its feeds to be embedded, so airport audio opens on LiveATC. Long-haul flights over the oceans talk on shortwave, and those play right here.</p>`;
      return;
    }

    box.hidden = true;
    box.innerHTML = '';
  }

  function renderFlights() {
    const body = $('#av-body', el);
    if (!body) return;
    if (IS_FILE) {
      body.innerHTML = '<div class="empty">Live flights need the hosted site.<small>Open Skywave over HTTPS for live ADS-B traffic. Airports and Oceanic HF still work offline/locally.</small></div>';
      return;
    }
    if (st.tooWide) {
      body.innerHTML = '<div class="empty">Zoom in to see aircraft<small>The live feed covers up to 250 nm around the map centre.</small><small><button type="button" class="btn ghost" data-zoom-hub>Zoom to nearest hub</button></small></div>';
      return;
    }
    const vis = visibleFlights();
    const emergencies = vis.filter((ac) => ac.squawk && EMERGENCY_SQUAWKS[ac.squawk]);
    const bannerHtml = emergencies
      .map((ac) => `<button type="button" class="av-emg-banner" data-hex="${esc(ac.hex)}">
          <span class="av-emg-pill">${esc(EMERGENCY_SQUAWKS[ac.squawk])}</span>
          <span class="mono">${esc(callsignOf(ac))}</span>
          <span class="av-emg-meta">${esc(ac.type || '')} · ${esc(fmtAlt(ac.alt))} · squawk ${esc(ac.squawk)}</span>
        </button>`)
      .join('');

    const errBanner = st.flightsErr ? `<div class="av-status-bar">${esc(st.flightsErr)}</div>` : '';

    if (!vis.length) {
      body.innerHTML = errBanner + bannerHtml + (st.flightsAt
        ? '<div class="empty">No aircraft matching this view.<small>Pan to a busy corridor or clear the filter.</small></div>'
        : '<div class="empty">Scanning the sky…</div>');
      return;
    }

    const rowsHtml = vis.map((ac) => {
      const cs = callsignOf(ac);
      const emg = ac.squawk && EMERGENCY_SQUAWKS[ac.squawk];
      const active = ac.hex === st.selHex;
      const distStr = ac.distNm < 10 ? ac.distNm.toFixed(1) + ' nm' : Math.round(ac.distNm) + ' nm';
      const arrow = ac.track != null
        ? `<span class="av-hdg" style="transform:rotate(${ac.track}deg)" aria-hidden="true">↑</span>`
        : '<span class="av-hdg muted" aria-hidden="true">·</span>';
      return `<button type="button" class="row-item av-fl-row${active ? ' active' : ''}${emg ? ' emg' : ''}" data-hex="${esc(ac.hex)}">
        <span class="av-alt-dot ${altClass(ac.alt)}" aria-hidden="true">${arrow}</span>
        <span class="t">
          <div class="n"><span class="mono">${esc(cs)}</span>${ac.type ? ` <span class="av-type">${esc(ac.type)}</span>` : ''}${emg ? ` <span class="av-emg-pill">${esc(emg)}</span>` : ''}</div>
          <div class="s mono">${esc(fmtAlt(ac.alt))}${ac.gs != null ? ` · ${ac.gs} kt` : ''}${ac.reg && ac.flight ? ` · ${esc(ac.reg)}` : ''}</div>
        </span>
        <span class="r"><span>${esc(distStr)}</span></span>
      </button>`;
    }).join('');

    body.innerHTML = errBanner + bannerHtml + rowsHtml;
  }

  function renderAirports() {
    const body = $('#av-body', el);
    if (!body) return;
    if (!st.airports.length) {
      body.innerHTML = st.dataAttempted
        ? '<div class="empty">Airport data unavailable.</div>'
        : '<div class="empty">Loading airports…</div>';
      return;
    }
    const v = S.atlas.view();
    const { n, s, w, e } = v.bounds;
    const cPt = [v.center.lat, v.center.lon];
    const q = st.q.toLowerCase();

    let list;
    if (q) {
      list = st.airports
        .filter((a) => `${a.name} ${a.icao} ${a.iata} ${a.ident} ${a.city} ${a.cc}`.toLowerCase().includes(q))
        .map((a) => ({ ...a, distNm: nmBetween(cPt, [a.lat, a.lon]) }))
        .sort((a, b) => (a.size !== b.size ? (a.size === 'L' ? -1 : 1) : a.distNm - b.distNm))
        .slice(0, 60);
    } else {
      const inView = st.airports
        .filter((a) => a.lat >= s && a.lat <= n && a.lon >= w && a.lon <= e)
        .map((a) => ({ ...a, distNm: nmBetween(cPt, [a.lat, a.lon]) }));
      if (inView.length) {
        inView.sort((a, b) => (a.size !== b.size ? (a.size === 'L' ? -1 : 1) : a.distNm - b.distNm));
        list = inView.slice(0, 40);
      } else {
        list = st.airports
          .map((a) => ({ ...a, distNm: nmBetween(cPt, [a.lat, a.lon]) }))
          .sort((a, b) => a.distNm - b.distNm)
          .slice(0, 30)
          .sort((a, b) => (a.size !== b.size ? (a.size === 'L' ? -1 : 1) : a.distNm - b.distNm));
      }
    }

    if (!list.length) {
      body.innerHTML = '<div class="empty">No matching airports.<small>Try an ICAO code like KJFK, EGLL, or RJTT.</small></div>';
      return;
    }

    body.innerHTML = list.map((a) => {
      const active = st.selAirport === a.ident;
      const code = a.iata ? `${a.icao} · ${a.iata}` : a.icao;
      const distStr = a.distNm < 10 ? a.distNm.toFixed(1) + ' nm' : Math.round(a.distNm).toLocaleString('en-US') + ' nm';
      return `<button type="button" class="row-item av-apt-row${active ? ' active' : ''}" data-ident="${esc(a.ident)}">
        <span class="av-apt-code mono${a.size === 'L' ? ' large' : ''}">${esc(a.iata || a.icao.slice(0, 4))}</span>
        <span class="t">
          <div class="n">${esc(flagOf(a.cc))} ${esc(a.name)}</div>
          <div class="s">${esc([code, a.city].filter(Boolean).join(' · '))}${a.freqs.length ? ` · ${a.freqs.length} freqs` : ''}</div>
        </span>
        <span class="r"><span>${esc(distStr)}</span></span>
      </button>`;
    }).join('');
  }

  function renderHf() {
    const body = $('#av-body', el);
    if (!body) return;
    if (!st.hfFamilies.length) {
      body.innerHTML = st.dataAttempted
        ? '<div class="empty">HF aviation data unavailable.</div>'
        : '<div class="empty">Loading HF aviation frequencies…</div>';
      return;
    }
    const q = st.q.toLowerCase();
    const fams = q
      ? st.hfFamilies.filter((f) =>
          `${f.name} ${f.id} ${f.region} ${f.kind} ${f.stations.join(' ')} ${f.freqs_khz.join(' ')}`.toLowerCase().includes(q)
        )
      : st.hfFamilies;

    const intro = '<p class="av-hf-intro">Real transatlantic/pacific ATC on shortwave, heard through a public receiver near the area. Voice is intermittent — scanning waits for activity.</p>';
    if (!fams.length) {
      body.innerHTML = intro + '<div class="empty">No matching HF family or frequency.</div>';
      return;
    }

    const curScan = scanningFamId();
    const cards = fams.map((fam) => {
      const scanning = curScan === fam.id;
      const kindLabel = fam.kind === 'volmet' ? 'VOLMET broadcast' : 'MWARA voice';
      const chipsHtml = fam.freqs_khz.map((khz) => {
        const entryId = `av:${fam.id}:${khz}`;
        const playing = S.player.isLiveFor(entryId);
        return `<button type="button" class="chip av-fchip${playing ? ' playing' : ''}" data-fam="${esc(fam.id)}" data-khz="${khz}" aria-pressed="${playing}">
          ${playing ? '<span class="eq" aria-hidden="true"><i></i><i></i><i></i></span>' : ''}<span class="mono">${khz}</span><small>kHz</small>
        </button>`;
      }).join('');

      return `<article class="av-fam" data-fam-card="${esc(fam.id)}">
        <div class="av-fam-hd">
          <div class="av-fam-title">
            <h3>${esc(fam.name)}</h3>
            <span class="av-kind ${esc(fam.kind)}">${esc(kindLabel)}</span>
            ${fam.status !== 'active' ? '<span class="av-unver">unverified</span>' : ''}
          </div>
          <button type="button" class="av-scan-btn${scanning ? ' on' : ''}" data-scan-fam="${esc(fam.id)}" aria-pressed="${scanning}">
            ${scanning ? '<span class="eq" aria-hidden="true"><i></i><i></i><i></i></span>Stop scan' : '◎ Scan family'}
          </button>
        </div>
        <p class="av-fam-meta">${esc(fam.region)} · ${esc(fam.stations.join(', '))}</p>
        ${fam.schedule ? `<p class="av-fam-sched">${esc(fam.schedule)}</p>` : ''}
        <div class="chips av-fchips">${chipsHtml}</div>
      </article>`;
    }).join('');

    body.innerHTML = intro + cards;
  }

  function highlightHf() {
    if (!el || st.tab !== 'hf') return;
    $$('.av-fchip', el).forEach((btn) => {
      const id = `av:${btn.dataset.fam}:${btn.dataset.khz}`;
      const playing = S.player.isLiveFor(id);
      btn.classList.toggle('playing', playing);
      btn.setAttribute('aria-pressed', String(playing));
      const hasEq = !!$('.eq', btn);
      if (playing && !hasEq) btn.insertAdjacentHTML('afterbegin', '<span class="eq" aria-hidden="true"><i></i><i></i><i></i></span>');
      else if (!playing && hasEq) $('.eq', btn).remove();
    });
  }

  function updateScanButtons() {
    if (!el || st.tab !== 'hf') return;
    const cur = scanningFamId();
    $$('[data-scan-fam]', el).forEach((btn) => {
      const on = cur === btn.dataset.scanFam;
      btn.classList.toggle('on', on);
      btn.setAttribute('aria-pressed', String(on));
      btn.innerHTML = on ? '<span class="eq" aria-hidden="true"><i></i><i></i><i></i></span>Stop scan' : '◎ Scan family';
    });
  }

  function renderBody() {
    if (!el) return;
    if (st.tab === 'flights') renderFlights();
    else if (st.tab === 'airports') renderAirports();
    else renderHf();
  }

  // ---------------------------------------------------------------- panel & events
  function panel(view) {
    el = view;
    el.innerHTML = `<div class="panel-head av-head">
        <div>
          <h2 class="sw-title">Aviation</h2>
          <p class="sw-sub" id="av-sub">Live traffic, airports &amp; oceanic HF</p>
        </div>
        <div class="av-seg" role="group" aria-label="Aviation views">
          <button type="button" data-tab="flights" aria-pressed="true">Flights</button>
          <button type="button" data-tab="airports" aria-pressed="false">Airports</button>
          <button type="button" data-tab="hf" aria-pressed="false">Oceanic HF</button>
        </div>
        <div class="search">
          <input id="av-search" type="search" placeholder="Filter callsign, reg, type…" autocomplete="off" spellcheck="false">
          <kbd>/</kbd>
        </div>
      </div>
      <div id="av-detail" class="sw-detail av-detail" hidden></div>
      <div class="list av-body" id="av-body" tabindex="-1"></div>
      <footer class="av-foot">
        Flights: <a href="https://adsb.lol" target="_blank" rel="noopener">adsb.lol</a> (ODbL) · fallback <a href="https://adsb.fi" target="_blank" rel="noopener">adsb.fi</a> ·
        Airports &amp; frequencies: <a href="https://ourairports.com" target="_blank" rel="noopener">OurAirports</a> (public domain) ·
        Not for navigation. Listening laws differ by country.
      </footer>`;

    $('.av-seg', el).addEventListener('click', (e) => {
      const b = e.target.closest('button[data-tab]');
      if (b) setTab(b.dataset.tab);
    });

    let searchT = 0;
    $('#av-search', el).addEventListener('input', (e) => {
      clearTimeout(searchT);
      searchT = setTimeout(() => {
        st.q = e.target.value.trim();
        renderBody();
      }, 120);
    });

    $('#av-detail', el).addEventListener('click', (e) => {
      if (e.target.closest('[data-close-detail]')) clearSelection();
      else if (e.target.closest('[data-go-hf]')) setTab('hf');
    });

    $('#av-body', el).addEventListener('click', (e) => {
      const btn = e.target.closest('button');
      if (!btn) return;
      if ('zoomHub' in btn.dataset) {
        const hub = findNearestLargeAirport(homePt());
        if (hub) S.atlas.lookAt(hub.lat, hub.lon, 4);
        else S.atlas.lookAt(S.sky.home.lat, S.sky.home.lon, 4);
        return;
      }
      if (btn.dataset.hex) {
        selectAircraft(btn.dataset.hex, { follow: true });
        return;
      }
      if (btn.dataset.ident) {
        selectAirport(btn.dataset.ident, { fly: true });
        return;
      }
      if (btn.dataset.scanFam) {
        const fam = st.hfById.get(btn.dataset.scanFam);
        if (fam) { window.SkyAudio.Ether.init(); toggleScanFamily(fam); }
        return;
      }
      if (btn.dataset.fam && btn.dataset.khz) {
        const fam = st.hfById.get(btn.dataset.fam);
        if (fam) { window.SkyAudio.Ether.init(); playHf(fam, Number(btn.dataset.khz)); }
      }
    });

    // Atlas click / hover handlers (active only while Aviation room is active)
    const A = S.atlas;
    A.on('click', 'plane', (node) => {
      if (node.dataset.hex) selectAircraft(node.dataset.hex, { follow: true });
    }, 'aviation');
    A.on('hover', 'plane', (node) => {
      const ac = st.flightsByHex.get(node.dataset.hex);
      if (!ac) return '';
      const emg = ac.squawk && EMERGENCY_SQUAWKS[ac.squawk];
      return `<b>${esc(callsignOf(ac))}</b>${ac.type ? ` <span class="d">${esc(ac.type)}</span>` : ''}${emg ? ` <span class="av-emg-pill">${esc(emg)}</span>` : ''}<br><span class="d">${esc(fmtAlt(ac.alt))}${ac.gs != null ? ` · ${ac.gs} kt` : ''}</span>`;
    }, 'aviation');

    A.on('click', 'apt', (node) => {
      if (node.dataset.ident) {
        if (st.tab !== 'airports') setTab('airports');
        selectAirport(node.dataset.ident, { fly: true });
      }
    }, 'aviation');
    A.on('hover', 'apt', (node) => {
      const a = st.airportsByIdent.get((node.dataset.ident || '').toUpperCase());
      if (!a) return '';
      const code = a.iata ? `${a.icao} / ${a.iata}` : a.icao;
      return `<b>${esc(flagOf(a.cc))} ${esc(a.name)}</b><br><span class="d">${esc(code)}${a.city ? ' · ' + esc(a.city) : ''}</span>`;
    }, 'aviation');

    A.on('click', 'hf-pt', (node) => {
      const fam = st.hfById.get(node.dataset.fam);
      if (!fam) return;
      const card = $(`[data-fam-card="${CSS.escape(fam.id)}"]`, el);
      if (card) card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }, 'aviation');
    A.on('hover', 'hf-pt', (node) => {
      const fam = st.hfById.get(node.dataset.fam);
      if (!fam) return '';
      return `<b>${esc(fam.name)}</b> <span class="d">${esc(fam.kind.toUpperCase())}</span><br><span class="d">${esc(fam.region)} · ${fam.freqs_khz.length} freqs</span>`;
    }, 'aviation');

    // Global bus listeners (guarded by isActive())
    bus.on('atlas:view', () => {
      if (!isActive()) return;
      drawAirports();
      if (st.tab === 'airports') renderAirports();
      else if (st.tab === 'flights') { renderFlights(); updateSub(); }
      if (IS_FILE) return;
      clearTimeout(viewTimer);
      viewTimer = setTimeout(() => { fetchFlights(); }, VIEW_DEBOUNCE_MS);
    });

    bus.on('player:now', () => { if (isActive()) highlightHf(); });
    bus.on('player:state', () => { if (isActive()) highlightHf(); });
    bus.on('scan:state', () => { if (isActive()) updateScanButtons(); });

    document.addEventListener('visibilitychange', () => {
      if (!isActive() || IS_FILE) return;
      if (document.visibilityState === 'visible') {
        fetchFlights();
      } else {
        clearPollTimers();
      }
    });
  }

  // ---------------------------------------------------------------- routing & lifecycle
  /** Returns { movedMap } so enter() knows whether a fly-to animation is already underway. */
  function applyRoute(params = {}) {
    if (params.hf) {
      const khz = Number(params.hf);
      setTab('hf');
      const fam = st.hfFamilies.find((f) => f.freqs_khz.includes(khz));
      let movedMap = false;
      if (fam) {
        st.selHf = { famId: fam.id, khz };
        st.lastHf = { famId: fam.id, khz };
        if (Array.isArray(fam.center) && fam.center.length >= 2) {
          S.atlas.lookAt(fam.center[0], fam.center[1], 40);
          movedMap = true;
        }
        drawHfLayer();
        syncDial();
        highlightHf();
        S.player.updateFav();
        if (S.player.status === 'idle') {
          S.player.np({ freq: fmtKhz(khz), name: fam.name, meta: `${fam.region} · USB · press ▶ to listen` });
        }
        const card = $(`[data-fam-card="${CSS.escape(fam.id)}"]`, el);
        if (card) card.scrollIntoView({ block: 'nearest' });
      }
      return { movedMap };
    }
    if (params.a) {
      const key = String(params.a).toUpperCase();
      const apt = st.airportsByIcao.get(key) || st.airportsByIdent.get(key);
      setTab('airports');
      if (apt) {
        selectAirport(apt.ident, { fly: true, updateHash: false });
        return { movedMap: true };
      }
      return { movedMap: false };
    }
    if (params.f) {
      const hex = String(params.f).toLowerCase();
      setTab('flights');
      if (st.flightsByHex.has(hex)) {
        selectAircraft(hex, { follow: true, updateHash: false });
        return { movedMap: true };
      }
      st.pendingHex = hex;
      st.selHex = hex;
      renderDetail();
      return { movedMap: false };
    }
    return { movedMap: false };
  }

  async function enter(ctx, params = {}) {
    const my = ++enterReq;
    ensureLayers();
    renderDetail();
    renderBody();
    updateSub();
    syncDial();

    await ensureData();
    if (my !== enterReq || !isActive()) return;

    const { movedMap } = applyRoute(params);
    let flew = movedMap;
    if (!st.enteredOnce) {
      st.enteredOnce = true;
      if (!movedMap) {
        flew = true;
        const hub = findNearestLargeAirport(homePt());
        if (hub) S.atlas.lookAt(hub.lat, hub.lon, 4);
        else S.atlas.lookAt(S.sky.home.lat, S.sky.home.lon, 4);
      }
    }

    drawAirports();
    drawPlanes();
    drawTrail();
    drawSelection();
    drawHfLayer();
    syncDial();
    renderDetail();
    renderBody();
    updateSub();

    if (!IS_FILE) {
      clearTimeout(viewTimer);
      viewTimer = setTimeout(() => { fetchFlights(); }, flew ? 900 : 250);
    }
  }

  function leave() {
    enterReq++;
    clearPollTimers();
    st.flights = [];
    st.flightsByHex.clear();
    st.flightsAt = 0;
    st.flightsErr = '';
    st.tooWide = false;
    st.trails.clear();
    st.selHex = null;
    st.pendingHex = null;
    S.dial.set([], []);
  }

  // ---------------------------------------------------------------- registration
  S.rooms.register({
    id: 'aviation',
    label: 'Aviation',
    order: 30,
    maxZoom: 80,
    panel(view) { panel(view); },
    enter(ctx, params) { enter(ctx, params); },
    leave() { leave(); },
    route(ctx, params) {
      const my = enterReq;
      ensureData().then(() => { if (my === enterReq && isActive()) applyRoute(params); });
    },
    onCountryClick() { /* stay in Aviation when clicking map land */ },
    countryTip(cc, name) { return `<b>${esc(flagOf(cc))} ${esc(name)}</b>`; },
    legend: () =>
      '<span><i style="background:var(--dim)"></i>ground</span>' +
      '<span><i style="background:var(--cyan)"></i>&lt;10k ft</span>' +
      '<span><i style="background:var(--amber)"></i>10–25k ft</span>' +
      '<span><i style="background:var(--paper)"></i>≥25k ft</span>' +
      '<span><i class="av-leg-apt"></i>airport</span>',
    help: [
      ['A', 'Airports'],
      ['L', 'Flights'],
      ['H', 'Oceanic HF'],
      ['S', 'scan HF family'],
    ],
    keys: {
      a: () => setTab('airports'),
      l: () => setTab('flights'),
      h: () => setTab('hf'),
      s: () => scanShortcut(),
    },
    search: () => (el ? $('#av-search', el) : null),
    onEscape() { return clearSelection(); },
    async drift() {
      await ensureData();
      const active = st.hfFamilies.filter((f) => f.status === 'active' && f.freqs_khz.length);
      const pool = active.length ? active : st.hfFamilies.filter((f) => f.freqs_khz.length);
      if (!pool.length) { toast('HF frequencies are still loading.'); return; }
      const fam = pool[Math.floor(Math.random() * pool.length)];
      const khz = fam.freqs_khz[Math.floor(Math.random() * fam.freqs_khz.length)];
      if (st.tab !== 'hf') setTab('hf');
      playHf(fam, khz);
      toast(`Drifted to ${esc(fam.name)} · ${fmtKhz(khz)} USB`);
    },
    resume() {
      const ref = st.lastHf || st.selHf;
      if (!ref) return false;
      const fam = st.hfById.get(ref.famId);
      if (!fam) return false;
      playHf(fam, ref.khz);
      return true;
    },
    current() {
      const ref = st.selHf || st.lastHf;
      if (!ref) return null;
      const fam = st.hfById.get(ref.famId);
      return fam ? hfEntry(fam, ref.khz) : null;
    },
    playable: {
      async play(item) {
        if (!item) return;
        await ensureData();
        const fam =
          (item.fam && st.hfById.get(item.fam)) ||
          st.hfFamilies.find((f) => f.freqs_khz.includes(item.khz));
        if (!fam) { toast('Oceanic HF family not found.'); return; }
        if (isActive() && st.tab !== 'hf') setTab('hf');
        return playHf(fam, item.khz);
      },
      describe(item) {
        const khz = Number(item && item.khz) || 0;
        const fam = item && item.fam && st.hfById.get(item.fam);
        const title = (fam && fam.name) || (item && item.name) || (item && item.fam) || 'Oceanic HF';
        const region = (fam && fam.region) || (item && item.region) || 'HF Aviation';
        return {
          badge: `<span class="f">${(khz / 1000).toFixed(3)}<small>MHz</small></span>`,
          title,
          sub: `USB · ${region}`,
          rowClass: 'sw-row',
        };
      },
    },
  });
})();
