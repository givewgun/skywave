# Skywave Architecture

## 1. Overview

Skywave (`https://skywave.givewgun.com`, `github.com/givewgun/skywave`) is a no-build web application built from classic `<script>` tags organized into a small shared **core** (`js/core/`) and self-contained **rooms** (`js/rooms/`: Broadcast, Shortwave, Aviation, Logbook). Static snapshots live in `data/*.js` so the app can still open straight from `file://` without a bundler. One same-origin Cloudflare Pages Function (`functions/api/flights.js`) proxies and edge-caches live ADS-B flight queries for the Aviation room.

To add a new room, see [docs/ROOMS.md](ROOMS.md).

```mermaid
flowchart LR
  subgraph Browser["Browser (index.html + css/)"]
    Data["data/world.js, eibi.js, uber.js<br/>+ lazy kiwi.js, airports.js, aviation-hf.js"]
    Low["js/sky.js · js/audio.js · js/sdr.js"]
    Core["js/core/*<br/>util · radiobrowser · atlas · dial<br/>player · scan · logbook · rooms · shell"]
    Rooms["js/rooms/*<br/>broadcast · shortwave · aviation · logbook"]
    Timer["js/timer.js (via Skywave.api)"]
    Data --> Core
    Low --> Core
    Core <--> Rooms
    Core --> Timer
  end

  subgraph Edge["Cloudflare Pages"]
    Fn["functions/api/flights.js<br/>(caches.default, 10 s PoP TTL)"]
  end

  subgraph External["External Services"]
    RB["Radio Browser mirrors<br/>(all/de1/de2/fi1/at1/nl1)"]
    Streams["Internet station streams<br/>(HTTPS audio & .m3u8)"]
    UberDir["instances.ubersdr.org"]
    UberRx["UberSDR receivers<br/>(HTTPS /connection, WSS /ws Opus)"]
    Adsb["adsb.lol (primary, ODbL)<br/>adsb.fi (fallback, non-commercial)"]
    OurAir["OurAirports CSVs<br/>(build-time only)"]
    Local["KiwiSDR & Twente WebSDR<br/>(plain http: local mode only)"]
    CDN["cdn.jsdelivr.net<br/>(hls.js, opus-decoder, Twemoji)"]
  end

  Rooms -->|"HTTPS JSON"| RB
  Core -->|"audio / HLS"| Streams
  Core -->|"HTTPS JSON"| UberDir
  Core -->|"POST + WSS Opus"| UberRx
  Core -->|"HTTPS iframe (drawer)"| UberRx
  Rooms -->|"same-origin /api/flights"| Fn
  Fn -->|"3 s timeout"| Adsb
  OurAir -.->|"tools/build-airports.mjs"| Data
  Rooms -.->|"local mode only"| Local
  Core -->|"on-demand scripts"| CDN
```

---

## 2. Repository layout

| Path | Responsibility |
| --- | --- |
| `index.html` | Page shell, SVG map root (`#layers`, `#pin-layer`, `#sun-layer`), empty `<nav class="modes">` and `<aside id="panel">`, SDR drawer, dock, dialogs, and classic `<script>` load order. |
| `css/skywave.css`, `css/timer.css`, `css/rooms/aviation.css` | Shared theme tokens & responsive layout, timer dialog styles, and Aviation room styles. |
| `js/sky.js` | Pure solar position, terminator/greyline math, haversine distance, great-circle interpolation, broadcast band table, and heuristic propagation scoring (`window.Sky`). |
| `js/audio.js` | Shared lazy `AudioContext`, synthesized static/whistle (`Ether`), and internet stream player (`Player`) with CORS-first routing and lazy `hls.js` (`window.SkyAudio`). |
| `js/sdr.js` | UberSDR client: v4 Opus header parser, WebCodecs/WASM decoding, live WebSocket session (`Live`), signal probe (`probe`), and receiver directory/ranker/probe cache (`Receivers`) (`window.SkySDR`). |
| `js/core/util.js` | DOM helpers, `esc`, `clamp`, `median`, `store`, `bus`, `toast`, `fetchJSON`, formatters, `loadScript` (version-stamped), country table (`window.Skywave.util`). |
| `js/core/radiobrowser.js` | Radio Browser mirror discovery/failover (`RB`), normalization, deduplication, and `findStream` (`Skywave.radio`). |
| `js/core/atlas.js` | World map projection, land, night/greyline canvas, pan/zoom/`flyTo`/`lookAt`, layer registry (`circle`, `dot`, `text`, `glyph`, `path`), and room-scoped click/hover dispatch (`Skywave.atlas`). |
| `js/core/dial.js` | Tuning dial canvas with coasting physics, optional frequency segments, live retune, and `dial:grab` (`Skywave.dial`). |
| `js/core/player.js` | Single playback manager over streams, live UberSDR, and `#sdr-drawer`; dock UI, oscilloscope, Media Session, and 30 s log timer (`Skywave.player`). |
| `js/core/scan.js` | Parameterised live-receiver scanner shared by Shortwave and Aviation (`Skywave.scan`). |
| `js/core/logbook.js` | Room-agnostic favourites/history store in `localStorage` with migration for legacy `{type:'bc'\|'sw'}` entries (`Skywave.logbook`). |
| `js/core/rooms.js` | Room registry, dynamic tab/panel mounting, hash router (`#room=` + legacy `#c=`/`#s=`/`#sw=`), and hook dispatch (`Skywave.rooms`). |
| `js/core/shell.js` | Clocks, home location / sky chip, global shortcuts, help dialog, `Skywave.api` for `timer.js`, service worker registration, and `boot()`. |
| `js/rooms/broadcast.js` | Broadcast room (Radio Browser countries, World Service desk, search, night-weighted Drift). |
| `js/rooms/shortwave.js` | Shortwave room (EiBi on-air schedule, band ribbon, paths, UberSDR live listening & band scan, local-mode KiwiSDR/Twente). |
| `js/rooms/aviation.js` | Aviation room (live flight map, OurAirports airports & VHF frequencies with LiveATC link-outs, live UberSDR HF oceanic ATC / VOLMET & family scan). |
| `js/rooms/logbook.js` | Logbook room (favourites, listening history, CSV export). |
| `js/timer.js` | Sleep timer and wake-up alarm consuming only `window.Skywave.api`. |
| `functions/api/flights.js` | Cloudflare Pages Function proxying `/api/flights` to `adsb.lol` → `adsb.fi` with `0.25°` tile snapping and 10 s per-PoP edge caching. |
| `data/*.js` | Generated classic-script snapshots: `world.js`, `eibi.js`, `uber.js` (loaded at boot); `kiwi.js`, `airports.js`, `aviation-hf.js` (lazy-loaded via `loadScript`). |
| `tools/build-data.mjs`, `tools/build-airports.mjs`, `tools/aviation-hf.json`, `tools/codes.json` | Node 18+ data builders and curated reference tables. |
| `build.sh`, `_headers`, `sw.js`, `manifest.webmanifest` | Cloudflare Pages build/cache-stamping, response headers, and PWA offline shell. |
| `.github/workflows/refresh-data.yml` | Weekly Monday GitHub Action running `build-data.mjs` and `build-airports.mjs` and committing updated `data/`. |

---

## 3. Script load order & boot sequence

`index.html` loads classic scripts in strict dependency order:

1. **Boot snapshots:** `data/world.js`, `data/eibi.js`, `data/uber.js`
2. **Engines:** `js/sky.js`, `js/audio.js`, `js/sdr.js`
3. **Core:** `util.js` → `radiobrowser.js` → `atlas.js` → `dial.js` → `player.js` → `scan.js` → `logbook.js` → `rooms.js`
4. **Rooms:** `broadcast.js`, `shortwave.js`, `aviation.js`, `logbook.js` (each calls `Skywave.rooms.register(...)`)
5. **Boot & extras:** `js/core/shell.js` → `js/timer.js`

`shell.js:boot()` initializes `atlas`, `dial`, `logbook`, and `player`, wires home/keys, draws the home pin and initial sky/clocks, kicks off `SkySDR.Receivers.refresh()` in the background, calls `Skywave.rooms.start('broadcast')` (which mounts every registered room's tab and panel, reads `location.hash`, or opens Broadcast), and registers `/sw.js` on HTTPS.

---

## 4. Core modules

- **`util.js` (`S.util`):** Shared utilities, `store` (`skywave.*` localStorage wrapper), `bus` (isolated pub/sub), `toast`, `fetchJSON`, `COUNTRIES`/`flagOf`, and `loadScript(src)`. `loadScript` extracts `?v=<commit8>` from `util.js`'s own `<script>` tag and appends it to lazy-loaded scripts so deploys never pair new room code with stale cached data.
- **`radiobrowser.js` (`S.radio`):** Discovers mirrors via `all.api.radio-browser.info/json/servers`, races `/json/stats`, and fails over sequentially across live hosts. Exposes `RB`, `normStation`, `stationQuery`, `dedupe`, and `findStream`.
- **`atlas.js` (`S.atlas`):** Equirectangular projection (`W=1000`, `LAT0=84`, `LAT1=-58`, `H=394.4`). Manages dynamic `<g data-layer="...">` containers under `#layers`, per-room cleanup (`clearRoom(prefix)`), per-room `maxZoom` (default `10`, Aviation `80`), user-interruptible `flyTo`/`lookAt` (with `{ silent: true }` for programmatic moves), and room-scoped `on('click'|'hover', cls, fn, owner)` dispatch. Provides `circle` (zoom-scaled), `dot` (constant CSS px), `text` (constant CSS px), `glyph` (constant CSS px rotated 24-unit path), and `path` (antimeridian-safe).
- **`dial.js` (`S.dial`):** Canvas tuning dial with drag coasting, wheel scroll, and arrow-key nudging. Rooms supply `{ key, x, label, good?, scale?, peek(), select() }` items and optional frequency segments `segs`. Emits `dial:grab` on interaction; retunes via `player.retune()` when live on a frequency scale, and suppresses `Ether` static whenever `player.live` is active.
- **`player.js` (`S.player`):** Enforces a single audio source across `SkyAudio.Player` (streams), `SkySDR.Live` (UberSDR), and `#sdr-drawer` (iframe). Owns dock text (`np`), oscilloscope (`scopeLoop`), volume/ether/vintage knobs, Media Session controls, 30 s auto-logging (`armLog`), and `#btn-fav` sync. Emits `player:state`, `player:now`, `player:rx`.
- **`scan.js` (`S.scan`):** Steps a single live UberSDR session through `items`, measuring median SNR over `probeMs` (discarding initial AGC settling third), holding up to `dwellMs` when `snr >= minSnr`, and moving on after 4 consecutive seconds below `fadeSnr`. Carries `owner`/`tag` in `scan.opts` and supports `forcePickRx` for cross-region/cross-room scans. Emits `scan:state`.
- **`logbook.js` (`S.logbook`):** Stores normalized `{ room, id, title, sub?, item, at }` entries in `skywave.favs` and `skywave.log` (capped at 300). Migrates legacy `{ type: 'bc' | 'sw' }` saves on `init()` and in `normalize()`.
- **`rooms.js` (`S.rooms`):** Maintains ordered room list, generates `.modes` tabs and `#panel > .view` containers, routes `#room=<id>&...` plus legacy `#c=`, `#s=`, `#sw=` hashes, dispatches hooks (`onCountryClick`, `countryTip`, `drift`, `resume`, `current`, `onEscape`, `search`, `keys`, `playable`), and clears leaving rooms' atlas layers.
- **`shell.js` (`S.sky`, `S.api`):** Owns UTC/local clocks, home location dialog, 60 s `skyMinute` loop (night raster + band advice), global keyboard handler, dynamic `#help-dialog`, and the stable `window.Skywave.api` facade consumed by `js/timer.js`.

---

## 5. Rooms

- **Broadcast (`js/rooms/broadcast.js`, order `10`):** Country choropleth (`tintCountries`), World Service desk, Radio Browser station lists/tags/search, night-weighted `drift()`, and `#c=`/`#s=` routes. Owns `playable` for internet streams; cancels in-flight directory fetches on `leave()`.
- **Shortwave (`js/rooms/shortwave.js`, order `20`):** Computes on-air EiBi transmissions each minute (`tick`), renders band activity ribbon, propagation score, great-circle paths (`shortwave:paths`), transmitter/receiver layers (`shortwave:tx`, `shortwave:rx`, `shortwave:labels`), live UberSDR playback + clearest-receiver probe, band `scan`, and local-mode-only KiwiSDR/Twente links.
- **Aviation (`js/rooms/aviation.js`, order `30`, `maxZoom: 80`):** Lazy-loads `data/airports.js` and `data/aviation-hf.js`. Three-way panel (**Flights · Airports · Oceanic HF**) with attributions and legal disclaimer. Polls `/api/flights` every 10 s while visible (`radiusNm <= 400`, 700 ms view debounce, 45 s error backoff, disabled on `file:`), renders rotated altitude-coded aircraft glyphs (`aviation:planes`), trails (`aviation:trail`), airport dots (`aviation:airports`), selection labels (`aviation:sel`), and HF family centres (`aviation:hf`). Airport cards group OurAirports VHF frequencies and link out to `https://www.liveatc.net/search/?icao=...`. Oceanic HF plays MWARA/VOLMET families live via UberSDR (`usb`, `[100, 2800]` Hz) with family scan and dial retuning.
- **Logbook (`js/rooms/logbook.js`, order `90`):** Displays favourites and heard history from all rooms via `rooms.describe()`, replays any entry via `rooms.play()`, exports CSV, and delegates `drift()` to Broadcast.

---

## 6. Key flows

### (a) Internet stream playback (`broadcast.js` → `player.playStream` → `SkyAudio.Player`)
`playStream` stops any live SDR/scan, closes `#sdr-drawer`, drops a map pin, plays `Ether` tuning static, and calls `SkyAudio.Player.play(url, { hls })`. Attempt 1 tries `crossOrigin = 'anonymous'` (9 s timeout, lazy-loading `hls.js@1.5.17` for `.m3u8` where Safari lacks native HLS) so Web Audio routing enables the oscilloscope and Vintage filter; non-HLS streams fall back without CORS (15 s timeout). After 30 s of playback, `armLog` records the entry in `logbook`.

### (b) Live UberSDR playback & clearest-receiver probe (`player.playLive` → `js/sdr.js`)
Unless `pinned`, `playLive` takes up to 3 top-ranked receivers from `choices()` (`SkySDR.Receivers.rank(khz, point, tx)`) and calls `SkySDR.Receivers.clearest()`, which runs `SDR.probe()` in parallel (~2.6 s per receiver, reading v4 header SNR without decoding audio, cached 10 min per `khz:mode`). `SDR.Live.connect(rx, khz, mode, bw)` reserves a slot (`POST https://<host>/connection`), opens `wss://<host>/ws?...&format=opus&version=4`, decodes Opus via WebCodecs `AudioDecoder` (or lazy `opus-decoder@0.7.7` WASM), and schedules mono PCM into a 300 ms jitter cushion.

### (c) Shared scan (`core/scan.js`)
`scan.start()` opens a single receiver via `playLive(..., { pinned: true, fromScan: true })` when nothing is live or `forcePickRx` is set, then loops through `items`, calling `player.retarget()` on each step, evaluating median SNR after `probeMs` (skipping below `minSnr`), and holding up to `dwellMs` until 4 s of median SNR `< fadeSnr`. Shortwave uses `probeMs: 2800, dwellMs: 15000, minSnr: 6`; Aviation HF uses `probeMs: 3500, dwellMs: 40000, minSnr: 4, fadeSnr: 2` to wait for intermittent voice.

### (d) Dial live retuning (`core/dial.js` → `player.retune` / `retarget`)
On a segmented frequency scale (Shortwave), dragging calls `player.retune(khz)` (throttled to 140 ms in `SDR.Live.tune`). On unsegmented live lists (Aviation HF), dragging stays silent of synthesized static and settling on another frequency in the same family calls `player.retarget(entry, khz, 'usb')` without re-probing.

### (e) Aviation flight polling & edge proxy (`aviation.js` → `functions/api/flights.js`)
The browser polls relative `api/flights?lat=&lon=&dist=` (`dist` clamped `5..250` nm) with an `AbortController` every 10 s when active and visible, backing off to 45 s on `503`/network failure. `functions/api/flights.js` validates `|lat| <= 90`, `|lon| <= 180`, snaps `(lat, lon)` to `0.25°`, pads upstream distance `min(250, ceil(dist/25)*25 + 25)`, checks Cloudflare's per-PoP `caches.default` under synthetic URL `https://cache.skywave.internal/flights/v1/${latQ}/${lonQ}/${distQ}`, and on miss queries `adsb.lol` then `adsb.fi` (3 s `AbortSignal.timeout` each, cancelling unread non-200 bodies). Valid responses compact up to 600 nearest aircraft with `seen_pos <= 60` into `{ t, src, ac: [[hex, flight, type, reg, lat, lon, alt, gs, track, vs, squawk, cat]] }`, cache at 10 s edge TTL, and return 5 s browser TTL. `400`/`503` responses return `Cache-Control: no-store` and are never cached.

---

## 7. UberSDR wire protocol & data pipeline

### UberSDR v4 protocol (`js/sdr.js`)
1. `POST https://<host>/connection` with `{ "user_session_id": "<uuid>" }` → `{ allowed, reason?, max_session_time? }`.
2. `wss://<host>/ws?frequency=<Hz>&mode=<mode>&bandwidthLow=<lo>&bandwidthHigh=<hi>&user_session_id=<uuid>&format=opus&version=4`.
3. Client text frames: `{ type: 'get_status' }`, `{ type: 'ping' }` (30 s), `{ type: 'tune', frequency, mode, bandwidthLow, bandwidthHigh }`.
4. Binary frames: `flags` (`u8`: bit 0 = quality follows, bit 1 = absolute metadata follows), timestamp/rate/channels (or zigzag delta), optional `baseband_power` + `noise` (`i16le` centi-dB, `-32768` = null), followed by raw Opus payload (length `< 3` skipped as comfort/squelch).

### Data builders (`tools/`)
- `tools/build-data.mjs` → `data/eibi.js` (EiBi season schedule), `data/kiwi.js` (KiwiSDR active list), `data/uber.js` (TLS UberSDR fallback), `data/world.js` (Natural Earth 110m shapes + country metadata + Radio Browser counts).
- `tools/build-airports.mjs` → downloads OurAirports `airports.csv` and `airport-frequencies.csv` (zero-dep RFC-4180 parser), keeps `large_airport` and scheduled `medium_airport` entries with 108–400 MHz frequencies (max 14 per airport, prioritised `ATIS → TWR → GND → APP → DEP → CTR → CLD`, stripping descriptions if >450 KB) into `data/airports.js`, and compiles `tools/aviation-hf.json` into `data/aviation-hf.js`.
- `.github/workflows/refresh-data.yml` runs both builders every Monday at `04:17 UTC` and commits updated `data/` to `main`.

---

## 8. Hosting, deployment & security rules

- **Cloudflare Pages:** Connected to `github.com/givewgun/skywave`. Pushing `main` deploys production (`skywave.givewgun.com` and `radio.givewgun.com`); non-`main` branches (e.g. `aviation`, `preview-*`) deploy isolated Pages Previews automatically.
- **Build & cache busting (`build.sh`):** Copies `index.html`, `css/`, `js/`, `data/`, `icons/`, `manifest.webmanifest`, `sw.js`, and `_headers` into `dist/` and stamps `?v=<commit8>` onto local asset URLs in `dist/index.html`. `util.js:loadScript()` reuses that `?v=` parameter for lazy-loaded `data/*.js`. Cloudflare automatically deploys `functions/` from repo root.
- **Headers (`_headers`) & Service Worker (`sw.js`):** Sets `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, and `Permissions-Policy: geolocation=(self), microphone=(), camera=()`. `sw.js` (HTTPS only) uses network-first (4 s timeout) for navigations, stale-while-revalidate keyed by full `?v=` URL for `/js/`, `/css/`, `/data/`, `/icons/`, and never intercepts `/api/*`, WebSockets, Range requests, or cross-origin traffic.
- **Security & legal rules:**
  - Never load, link, or embed `http://` on the HTTPS site (`SECURE = location.protocol === 'https:'` gates KiwiSDR, Twente, and non-upgradable streams).
  - Escape all external strings via `S.util.esc()` before `innerHTML`/`toast()`.
  - Same-origin `/api/flights` emits no CORS headers.
  - Third-party ATC audio (LiveATC, Broadcastify) is strictly outbound `https://` link-out only; OpenSky Network is not used.

---

## 9. Known limitations & next steps

- **Coarse coastline at airport zoom:** Natural Earth 110m land polygons are intentionally lightweight for the world atlas, so coastlines appear blocky at Aviation's `maxZoom: 80`.
- **Volunteer ADS-B coverage & per-PoP cache:** Aircraft coverage depends on volunteer `adsb.lol`/`adsb.fi` feeders (sparse over oceans and parts of Africa/Asia). `caches.default` is scoped per Cloudflare PoP rather than globally, so multi-region traffic can still multiply failover hits against `adsb.fi`'s 1 req/s limit.
- **Propagation model & UberSDR gaps:** `Sky.pathScore()` is a distance/frequency/darkness heuristic rather than VOACAP/MUF; public UberSDR nodes cluster in Europe and North America.
- **No automated tests yet:** Add `node --test` unit tests for `js/sky.js`, `js/sdr.js` header parsing, `tools/build-data.mjs`, `tools/build-airports.mjs` CSV parsing, and `functions/api/flights.js` validation/normalization.
