# How to add a room to Skywave

Skywave is built as a small shared core (`js/core/`) plus self-contained **rooms** (`js/rooms/`). Tabs, panel containers, `1`–`9` switching, map layers, dial physics, playback, scanning, logbook integration, and the `?` keys dialog are all driven from the room registry. Adding a room does not require editing any other room.

---

## 1. The three steps

1. **Create the room module (and optional stylesheet).**
   - `js/rooms/<id>.js` — classic script wrapped in an IIFE (`(function () { 'use strict'; ... })();`), no ES module `import`/`export`, no build step. Call `window.Skywave.rooms.register({ id: '<id>', ... })`.
   - `css/rooms/<id>.css` — optional room-specific styles using the theme tokens from `css/skywave.css` (`--ink`, `--ink-2`, `--paper`, `--dim`, `--amber`, `--cyan`, `--rose`, `--leaf`, `--serif`, `--sans`, `--mono`).

2. **Wire it into `index.html`.**
   - Add `<link rel="stylesheet" href="css/rooms/<id>.css">` in `<head>` (if you have one).
   - Add `<script src="js/rooms/<id>.js"></script>` inside the `<!-- rooms -->` block, **before** `<script src="js/core/shell.js"></script>`.
   - `build.sh` copies `js/`, `css/`, and `data/` recursively and stamps `?v=<commit8>` onto every local tag in `dist/index.html`.

3. **Add data (optional).**
   - **Static snapshot (preferred for catalogs):** write a Node 18+ script in `tools/` that outputs `window.<NAME> = ...;` to `data/<x>.js` (and add it to `.github/workflows/refresh-data.yml` if it should refresh weekly). Load it lazily on first `enter()` with `S.util.loadScript('data/<x>.js')` — this works on `file://` and automatically appends the same `?v=<commit8>` token read from `js/core/util.js`.
   - **Live API proxy (when an upstream lacks CORS or needs rate-limit caching):** add a Cloudflare Pages Function under `functions/api/<name>.js` (same-origin, no CORS headers needed, cached in `caches.default`, never cache errors). On `location.protocol === 'file:'`, show a clear fallback message instead of polling `/api/...`.

---

## 2. Room contract (`Skywave.rooms.register(room)`)

Defined in `js/core/rooms.js`. Every hook except `id` and `label` is optional.

| Field / Hook | Signature | When called & default behaviour |
|---|---|---|
| `id` | `string` | Unique identifier (`'aviation'`, `'space'`). Used in `#room=<id>`, `body[data-mode]`, and `atlas.clearRoom(id)`. |
| `label` | `string` | Tab label in the header and room suffix in the `?` help dialog. |
| `order` | `number` | Tab sort order (`Broadcast: 10`, `Shortwave: 20`, `Aviation: 30`, `Logbook: 90`). |
| `maxZoom` | `number` | Deepest map zoom while this room is active (default `10`; `Aviation` uses `80`). |
| `panel(el, ctx)` | `(HTMLElement, ctx) => void` | Called once at boot to build the room's `.view` panel DOM and wire panel/atlas/bus listeners. |
| `enter(ctx, params)` | `(ctx, Object) => void` | Called when the room opens. `params` comes from the URL hash (`#room=<id>&k=v`). Create atlas layers here in desired z-order. |
| `leave(ctx)` | `(ctx) => void` | Called before switching away. Core automatically removes all atlas layers prefixed with `${id}:`. Clear your own timers, `AbortController`s, and transient state here. |
| `route(ctx, params)` | `(ctx, Object) => void` | Called when a hash change targets the *already open* room. Falls back to `enter(ctx, params)` if omitted and `params` is non-empty. |
| `tick(ctx)` | `(ctx) => void` | Called once per minute while open, right after `shell.js` recalculates sun position and night/greyline. |
| `legend(ctx)` | `(ctx) => string` | Returns HTML for `#legend` in the bottom-left of the map. Default: `you` + `greyline`. |
| `keys` | `{ [lowercaseKey]: (ctx, e) => void }` | Room-local single-key shortcuts while open (keys `1–9`, `Space`, `/`, `D`, `F`, `+`, `-`, `0`, `?`, `T`, `Esc` are handled by core/timer first). |
| `help` | `Array<[key, desc]>` | Lines appended to `#help-dialog` as `<key> — <desc> (<label>)`. |
| `search(ctx)` | `(ctx) => HTMLElement \| null` | Focused when the user presses `/`. |
| `onEscape(ctx)` | `(ctx) => boolean` | Return `true` if the room consumed `Esc` (e.g. closing a detail card). |
| `onCountryClick(cc, ctx)` | `(string, ctx) => void` | Handles map `.country` clicks. **Default opens Broadcast for `cc`** — override with a no-op if clicking land should keep the user in your room. |
| `countryTip(cc, name, ctx)` | `(string, string, ctx) => string` | Returns tooltip HTML when hovering a country. Default: flag + country name. |
| `drift(ctx)` | `(ctx) => void` | Invoked by the dock **Drift** button and `D`. |
| `resume(ctx)` | `(ctx) => boolean \| void` | Invoked by `▶` / `Space` when `player.status === 'idle'`. Return `false` to fall back to replaying `player.now` (without switching rooms). |
| `current(ctx)` | `(ctx) => entry \| null` | Item saved by `★` / `F` when nothing is currently playing. |
| `playable` | `{ play(item, ctx), describe(item, ctx) }` | Required for Logbook, favourites, and wake-up alarm playback. `describe` must be synchronous and return `{ badge, title, sub, rowClass? }`. |

### What `ctx` provides

`ctx` is a live-getter object passed to hooks (also reachable directly on `window.Skywave`):

- `atlas` (`S.atlas`) — map, layers, projection, pan/zoom, click/hover dispatch
- `dial` (`S.dial`) — tuning dial canvas
- `player` (`S.player`) — playback manager, dock UI, receiver drawer
- `sdr` (`window.SkySDR`) — UberSDR live client, signal probe, receiver ranker
- `scan` (`S.scan`) — shared live-receiver scan engine
- `radio` (`S.radio`) — Radio Browser client (`RB`, `findStream`, `normStation`)
- `logbook` (`S.logbook`) — favourites and listening history store
- `sky` (`S.sky`) — shared `{ home, sun, advice, elevation }`
- `util` (`S.util`) — `$`, `$$`, `esc`, `clamp`, `median`, `store`, `bus`, `toast`, `fetchJSON`, `fmtKhz`, `hhmm`, `ago`, `loadScript`, `COUNTRIES`, `flagOf`, `SECURE`, `NS`
- `bus` (`S.util.bus`) — pub/sub event bus
- `rooms` (`S.rooms`) — registry and router (`open`, `active`, `get`, `setHash`, `play`, `describe`)

---

## 3. Core services cheat sheet

### Atlas (`js/core/atlas.js`)

Never manipulate `<svg id="map">` directly; draw into named layers prefixed with `<roomId>:`. Layers render in the order first created on `enter()`.

```js
const L = ctx.atlas.layer('space:sats').clear();
```

| Primitive | Zoom behaviour | Use for |
|---|---|---|
| `L.circle(cls, lat, lon, r, data)` | Scales with zoom (`data-r`, clamped at `0.18 * r` — becomes huge past ~10× zoom). | World/regional markers (broadcast transmitters, SDR sites). |
| `L.dot(cls, lat, lon, rpx, data)` | **Constant CSS-pixel radius** (`data-rpx`) at every zoom up to `80×`. | Airports, selection rings, deep-zoom points, satellites. |
| `L.text(lat, lon, str, cls, { dy, fs, anchor })` | **Constant CSS-pixel font size** (`data-fs`, default `12.5`). | Map labels (`.map-label`). |
| `L.glyph(lat, lon, pathD, deg, sizePx, cls, data)` | **Constant CSS-pixel rotated marker** (`data-gs`). `pathD` is in a 24-unit box centred on `(0,0)`, pointing north (`-y`). | Aircraft, ships, oriented icons. |
| `L.path(points, cls)` | SVG path with `vector-effect: non-scaling-stroke`; automatically splits jumps with `|Δlon| > 180°`. | Great circles, flight trails, orbital ground tracks. |

Other `atlas` methods:
- `atlas.on('click' | 'hover', cls, fn, owner)` — register once in `panel()`. Fires only when `owner` is the active room. Hover handlers return an HTML string (or `''` to pass).
- `atlas.flyTo(points, minW)` — animate to frame all `[lat, lon]` points.
- `atlas.lookAt(lat, lon, degWide = 70, animate = true, { silent = false })` — centre on a point. Pass `{ silent: true }` for programmatic follow moves so `atlas:view` is not emitted.
- `atlas.view()` — returns `{ center: { lat, lon }, bounds: { n, s, w, e }, zoom, radiusNm, degWide }`.
- `atlas.pin(lat, lon)` / `atlas.tintCountries(countsMap)` / `atlas.selectCountry(cc)` / `atlas.reset()`.

### Dial (`js/core/dial.js`)

```js
ctx.dial.set(items, segs, { keepKey });
```

- `items`: `[{ key, x, label, good?, scale?, peek(), select({ fromDial }) }]` (`x` in dial pixels).
- `segs` (optional): `[{ x0, x1, lo, hi, scale, step, label }]` (kHz scale). When `segs` is non-empty and `player.live` is true, dragging retunes the live UberSDR continuously via `player.retune(khz)`. When `player.live` is true without `segs`, synthesized `Ether` static is suppressed.
- `dial.goto(key, select)`, `dial.nudge(dir)`, `dial.nearest()`, `dial.khzAt()`.

### Player (`js/core/player.js`)

Every room plays through `player` so only one audio source runs at a time.

- **Entry shape:** `{ room, id, title, sub?, item, pin?: [lat, lon] }`. Keep `item` small and self-contained (it is persisted in `localStorage` for favourites/logbook/alarms).
- `player.playStream(entry, { url, hls }, { meta })` — internet audio stream (stops live SDR and any active scan).
- `player.playLive(entry, { khz, mode = 'am', bw = null, rx = null, choices = null, pinned = false, fromScan = false })` — live UberSDR stream. Stops any running scan unless `fromScan: true`. Unless `pinned`, probes the top 3 receivers from `choices()` via `SkySDR.Receivers.clearest()` (cached 10 min per `khz:mode`) before connecting. `bw` is `[lowHz, highHz]` (defaults to `SkySDR` mode passband: `am [-5000,5000]`, `usb [100,2800]`, `cwu [400,900]`).
- `player.retune(khz, mode?)` — throttled retune on open live session.
- `player.retarget(entry, khz?, mode?)` — switch `player.now`, title, media session, and 30 s log timer without reconnecting.
- `player.openPage(url, title, entry?)` — open an external receiver page in `#sdr-drawer` (blocks `http://` when `SECURE`).
- `player.stop()`, `player.np({ freq, name, meta, metaHtml })`, `player.updateFav()`.
- Read-only state: `player.now`, `player.kind` (`'stream' | 'live'`), `player.status` (`'idle' | 'tuning' | 'playing'`), `player.live`, `player.rx`, `player.khz`, `player.mode`, `player.isLiveFor(id)`, `player.isPlaying(id)`.

### Scan (`js/core/scan.js`)

```js
ctx.scan.start({
  owner: 'myroom', tag: 'group-id', // read back via ctx.scan.opts while ctx.scan.on
  items: [{ khz, mode, bw, entry, onStep() {} }],
  pickRx: (item) => ctx.sdr.Receivers.rank(item.khz, targetPt)[0],
  startIndex: 0, label: 'frequencies',
  forcePickRx: false,               // true to pick a new receiver even if another is live
  probeMs: 2800, dwellMs: 15000, minSnr: 6, fadeSnr: 3,
  onHold(item, snr) {},
});
```

Stops automatically on `dial:grab`, `player.stop()`, `playStream()`, `playLive({ fromScan: false })`, `scan.stop(hold)`, or WebSocket end/error.

### Logbook (`js/core/logbook.js`)

`logbook.add(entry)`, `logbook.isFav(entry)`, `logbook.toggleFav(entry)`, `logbook.normalize(raw)`, `logbook.choices(maxRecent)`, `logbook.clearLog()`. `player` automatically calls `logbook.add(entry)` after 30 s of playback.

### Bus events (`S.util.bus`)

| Event | Payload | Emitted by |
|---|---|---|
| `room` | `roomId` | `rooms.open()` after switching room |
| `sky` | `S.sky` | `shell.js:skyMinute()` every 60 s and on home change |
| `home` | `S.sky.home` | `shell.js:setHome()` when user updates listening post |
| `receivers` | *(none)* | `shell.js:boot()` after `SkySDR.Receivers.refresh()` |
| `player:state` | `'idle' \| 'tuning' \| 'playing'` | `player.js:setStatus()` |
| `player:now` | `entry` | `player.js:setNow()`, `stop()`, live end/error |
| `player:rx` | `rx` | `player.js:playLive()` when connecting to a receiver |
| `scan:state` | `boolean` | `scan.js:start()` and `stop()` |
| `dial:grab` | *(none)* | `dial.js` on pointerdown, wheel, or `nudge()` |
| `atlas:view` | `atlas.view()` | `atlas.js:setView()` (180 ms debounce; skipped if `silent: true`) |
| `logbook` | *(none)* | `logbook.js:save()` on fav/log mutation |

---

## 4. Rules & guardrails

- **Escape every external string** with `S.util.esc()` before interpolating into `innerHTML` or `toast()` (which assigns `innerHTML`).
- **Never fetch, link, or embed `http://` on the secure site** (`S.util.SECURE === true`). External links must be `https://` with `target="_blank" rel="noopener"`.
- **Never set CSS `font-size` on SVG `.map-label` elements.** Inside an SVG viewBox, CSS `font-size` is evaluated in map units and overrides `atlas.js`'s `data-fs` scaling. Pass `{ fs: 12 }` to `L.text()` instead.
- **Clean up in `leave()`.** Clear every `setTimeout`/`setInterval`, abort every in-flight `AbortController`, and reset any stale transient state.
- **Guard background listeners and async continuations.** Always check `isActive()` (and a request counter on `await`s) before drawing to atlas layers, moving the map, updating the dial, or calling `S.rooms.setHash()` (which stamps the *currently active* room ID).
- **Keep `playable.describe(item)` synchronous.** Logbook may render saved entries before your room's lazy data script has loaded; store display metadata inside `entry.item` so `describe()` works without waiting for a network fetch.
- **Respect third-party terms.** Do not embed, hotlink, or proxy LiveATC or Broadcastify audio (outbound `https://` links only). Do not call OpenSky Network's REST API without a written agreement. Always include required attributions (`adsb.lol` ODbL 1.0, `adsb.fi` non-commercial + direct link, OurAirports public domain) and a local monitoring-law disclaimer where relevant.

---

## 5. Minimal example room: Time signals (`js/rooms/time.js`)

Drop this file into `js/rooms/time.js` and add `<script src="js/rooms/time.js"></script>` in `index.html` right after `aviation.js`:

```js
/* Skywave · rooms/time.js — HF standard time & frequency stations (WWV, WWVH, CHU, BPM, RWM). */
(function () {
  'use strict';
  const S = window.Skywave;
  const { $, esc, fmtKhz, bus } = S.util;

  const STATIONS = [
    { id: 'wwv',  name: 'WWV Fort Collins',  pos: [40.68, -105.04], khz: [2500, 5000, 10000, 15000, 20000, 25000] },
    { id: 'wwvh', name: 'WWVH Kekaha',       pos: [21.99, -159.76], khz: [2500, 5000, 10000, 15000] },
    { id: 'chu',  name: 'CHU Ottawa',        pos: [45.30,  -75.75], khz: [3330, 7850, 14670] },
    { id: 'bpm',  name: 'BPM Pucheng',       pos: [34.95,  109.55], khz: [2500, 5000, 10000, 15000] },
    { id: 'rwm',  name: 'RWM Moscow',        pos: [55.73,   38.20], khz: [4996, 9996, 14996] },
  ];
  const ALL = STATIONS.flatMap((s) => s.khz.map((k) => ({ ...s, f: k })));
  let el, sel = null;

  const isActive = () => S.rooms.active() && S.rooms.active().id === 'time';
  const entryOf = (it) => ({
    room: 'time', id: `time:${it.id}:${it.f}`, title: it.name, sub: `${fmtKhz(it.f)} AM · time signal`,
    item: { id: it.id, f: it.f, name: it.name },
  });

  function play(it) {
    sel = it;
    if (isActive()) { draw(); render(); S.dial.goto(`${it.id}:${it.f}`); S.rooms.setHash({ f: it.f }); }
    S.player.updateFav();
    return S.player.playLive(entryOf(it), {
      khz: it.f, mode: 'am', choices: () => window.SkySDR.Receivers.rank(it.f, it.pos),
    });
  }
  function draw() {
    const L = S.atlas.layer('time:tx').clear();
    STATIONS.forEach((s) => {
      L.dot('tx' + (sel && sel.id === s.id ? ' sel' : ''), s.pos[0], s.pos[1], 5, { id: s.id });
      L.text(s.pos[0], s.pos[1], s.id.toUpperCase(), 'map-label tx', { dy: '-1em', fs: 11 });
    });
  }
  function render() {
    $('#tm-list', el).innerHTML = ALL.map((it, i) => {
      const on = S.player.isLiveFor(entryOf(it).id);
      return `<button class="row-item sw-row${on ? ' active' : ''}" data-i="${i}">
        <span class="f">${(it.f / 1000).toFixed(3)}<small>MHz</small></span>
        <span class="t"><div class="n">${esc(it.name)}</div><div class="s">AM · standard time</div></span>
        <span class="r">${on ? 'LIVE' : '▶'}</span></button>`;
    }).join('');
  }

  S.rooms.register({
    id: 'time', label: 'Time', order: 40,
    panel(view) {
      el = view;
      el.innerHTML = '<div class="panel-head"><h2 class="sw-title">Time signals</h2><p class="sw-sub">HF atomic clock broadcasts via UberSDR</p></div><div class="list" id="tm-list"></div>';
      $('#tm-list', el).addEventListener('click', (e) => { const b = e.target.closest('[data-i]'); if (b) { window.SkyAudio.Ether.init(); play(ALL[+b.dataset.i]); } });
      S.atlas.on('click', 'tx', (n) => { const it = ALL.find((x) => x.id === n.dataset.id); if (it) { window.SkyAudio.Ether.init(); play(it); } }, 'time');
      S.atlas.on('hover', 'tx', (n) => { const s = STATIONS.find((x) => x.id === n.dataset.id); return s ? `<b>${esc(s.name)}</b> <span class="d">${s.khz.join(' · ')} kHz</span>` : ''; }, 'time');
      bus.on('player:state', () => { if (isActive()) render(); });
    },
    enter() {
      draw(); render();
      S.dial.set(ALL.map((it, i) => ({
        key: `${it.id}:${it.f}`, x: 40 + i * 90, label: `${it.id.toUpperCase()} ${it.f}`,
        peek: () => S.player.np({ freq: fmtKhz(it.f), name: it.name, meta: 'AM · standard time' }),
        select: () => { if (!S.player.isLiveFor(entryOf(it).id)) play(it); },
      })), [], { keepKey: sel && `${sel.id}:${sel.f}` });
    },
    leave() { S.dial.set([], []); },
    onCountryClick() {},
    resume() { if (sel) { play(sel); return true; } return false; },
    current: () => (sel ? entryOf(sel) : null),
    playable: {
      play: (item) => { const it = ALL.find((x) => x.id === item.id && x.f === item.f); if (it) return play(it); },
      describe: (item) => ({ badge: `<span class="f">${(item.f / 1000).toFixed(3)}<small>MHz</small></span>`, title: item.name || item.id, sub: 'AM · time signal', rowClass: 'sw-row' }),
    },
  });
})();
```
