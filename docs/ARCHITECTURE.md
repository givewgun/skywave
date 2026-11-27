# Skywave Architecture

## 1. Overview

Skywave (`https://skywave.givewgun.com`, `github.com/givewgun/skywave`) is a static, no-build web application combining an internet radio atlas (backed by the community Radio Browser directory) with a live shortwave monitor (EiBi broadcast schedule, live greyline propagation map, in-page audio via public UberSDR receivers over WSS/Opus, and links/iframes to KiwiSDR and University of Twente WebSDR receivers). All browser code runs as classic `<script>` tags loaded from `index.html`, reading build-time snapshots from `data/*.js` and fetching live directories, audio streams, and lazy-loaded codecs directly from external services—with a single Cloudflare Pages Function (`functions/api/kiwi.js`) relaying the plain-HTTP KiwiSDR directory for HTTPS visitors.

```mermaid
flowchart LR
  subgraph Browser["Browser (index.html + css/skywave.css)"]
    Data["data/world.js, eibi.js,<br/>kiwi.js, uber.js"]
    App["js/sky.js · js/audio.js<br/>js/sdr.js · js/app.js"]
    Data --> App
  end

  subgraph Edge["Cloudflare Pages"]
    KiwiFn["/api/kiwi<br/>(functions/api/kiwi.js)"]
  end

  subgraph External["External Services"]
    RB["Radio Browser mirrors<br/>(all/de1/de2/fi1/at1/nl1.api.radio-browser.info)"]
    Streams["Internet station streams<br/>(HTTP/HTTPS audio & .m3u8)"]
    UberDir["instances.ubersdr.org<br/>(/api/instances)"]
    UberRx["UberSDR receivers<br/>(HTTPS POST /connection, WSS /ws)"]
    Linkfanel["rx.linkfanel.net<br/>(http://…/kiwisdr_com.js)"]
    KiwiWeb["KiwiSDR & Twente WebSDR<br/>(new tab on HTTPS, iframe on HTTP)"]
    CDN["cdn.jsdelivr.net<br/>(hls.js, opus-decoder, Twemoji flags)"]
    Fonts["fonts.googleapis.com<br/>(Fraunces, Inter, IBM Plex Mono)"]
  end

  App -->|"HTTPS JSON"| RB
  App -->|"audio / HLS"| Streams
  App -->|"HTTPS JSON"| UberDir
  App -->|"POST /connection -> WSS /ws (Opus)"| UberRx
  App -->|"HTTPS GET (when SECURE)"| KiwiFn
  KiwiFn -->|"HTTP GET (10m edge cache)"| Linkfanel
  App -.->|"script tag (HTTP/file:// only)"| Linkfanel
  App -->|"external link / iframe"| KiwiWeb
  App -->|"on-demand scripts + flag font"| CDN
  Browser -->|"CSS stylesheets"| Fonts
```

---

## 2. Repository layout

| Path | Responsibility |
| --- | --- |
| `index.html` | Page shell, SVG map layers, Broadcast/Shortwave/Logbook panels, SDR drawer, receiver dock, dialogs, and classic `<script>` load order. |
| `css/skywave.css` | Theme tokens, desktop/tablet/phone responsive layout, Twemoji flag `@font-face` polyfill (from jsDelivr), SVG map styling, and dock/card styles. |
| `js/sky.js` | Stateless solar position, day/night geometry, great-circle math, shortwave band table, and heuristic propagation scoring (`window.Sky`). |
| `js/audio.js` | Synthesized tuning static (`Ether`) and internet stream player (`Player`) with CORS-first Web Audio routing and lazy `hls.js` (`window.SkyAudio`). |
| `js/sdr.js` | In-page UberSDR client: v4 Opus header parser, WebCodecs/WASM decoders, live WebSocket session (`Live`), and receiver directory/ranker (`Receivers`) (`window.SkySDR`). |
| `js/timer.js` | Sleep timer and wake-up alarm, built only on `window.Skywave.api`. |
| `sw.js`, `manifest.webmanifest`, `icons/` | Installable app: service worker, install metadata, icons (rendered from SVG by `tools/make-icons.mjs`). |
| `js/app.js` | Application state, Radio Browser mirror discovery (`RB`), interactive SVG map, tuning dial (`Dial`), Broadcast/Shortwave/Logbook views, oscilloscope, hash routing, and boot (`window.Skywave`). |
| `data/world.js` | Generated snapshot (`window.WORLD`): Natural Earth 110m country SVG paths (excluding Antarctica), country metadata, and cached Radio Browser counts. |
| `data/eibi.js` | Generated snapshot (`window.EIBI`): seasonal EiBi schedule rows, language/country/ITU/target lookup tables, and season end date. |
| `data/kiwi.js` | Generated snapshot (`window.KIWI_SNAPSHOT`): active public KiwiSDR receivers as compact row arrays. |
| `data/uber.js` | Generated snapshot (`window.UBER_SNAPSHOT`): TLS-enabled UberSDR instances fallback list. |
| `functions/api/kiwi.js` | Cloudflare Pages Function (`GET /api/kiwi`) relaying `http://rx.linkfanel.net/kiwisdr_com.js` as edge-cached JSON. |
| `tools/build-data.mjs` | Node 18+ data pipeline script fetching EiBi, KiwiSDR, UberSDR, Radio Browser counts, and compiling Natural Earth shapes into `data/*.js`. |
| `tools/codes.json` | Static ITU-to-ISO/centroid (`itu`) and EiBi target-area coordinate/label (`target`) lookup tables used by `build-data.mjs`. |
| `tools/package.json` | Tooling manifest (`topojson-client`, `world-atlas`, `world-countries`); paired with `tools/package-lock.json`. |
| `build.sh` | Cloudflare Pages build script copying `index.html`, `css/`, `js/`, `data/`, and `_headers` into `dist/`. |
| `_headers` | Cloudflare Pages response headers (security headers and cache TTLs for `/data/*`, `/js/*`, `/css/*`). |
| `.github/workflows/refresh-data.yml` | Scheduled Monday GitHub Action that runs `tools/build-data.mjs` and commits updated `data/` files to trigger deployment. |
| `README.md`, `LICENSE`, `.gitignore` | Project overview, MIT license, and ignored build/tooling artifacts (`node_modules/`, `.wrangler/`, `dist/`). |
| `docs/screenshot.jpg`, `docs/ARCHITECTURE.md` | README screenshot and this architecture document. |

---

## 3. Runtime modules

Scripts execute in the order declared in `index.html`: `data/*.js` → `js/sky.js` → `js/audio.js` → `js/sdr.js` → `js/app.js`. Each module wraps itself in an IIFE and attaches one global namespace to `window`.

### `js/sky.js` (`window.Sky`)
- **Responsibilities:** Astronomical calculations, spherical geometry, shortwave broadcast band definitions, and rule-of-thumb propagation hints.
- **Key functions & exports:**
  - `subsolar(date)` — NOAA-style low-precision subsolar `{ lat, lon }` (~0.1° accuracy).
  - `elevation(lat, lon, sun)` — Solar elevation in degrees.
  - `distance(a, b)` — Haversine great-circle distance in km.
  - `greatCircle(a, b, n)` — `n + 1` interpolated `[lat, lon]` points along the great circle (nudges near-antipodal endpoints).
  - `darkFraction(a, b, sun)` — Fraction (`0..1`) of 25 sampled great-circle points with sun elevation below `-6°` (civil dusk).
  - `BANDS`, `bandOf(khz)` — 16 broadcast bands from `LW` (148–285 kHz) and `MW` (520–1711 kHz) through `120m`–`11m` (2300–26150 kHz).
  - `pathScore(khz, km, dark)` — Heuristic `0..1` reception likelihood (Gaussian in `log(khz / ideal)` for HF; groundwave/night-skywave rule below 1800 kHz).
  - `bandAdvice(sunElev)` — Returns `{ mood: 'day'|'grey'|'night', text, bands }` for the header sky chip and band ribbon.
- **Owned state:** None (pure functions and constant `BANDS`).

### `js/audio.js` (`window.SkyAudio`: `{ Ether, Player, ac }`)
- **Responsibilities:** Shared lazy `AudioContext` (`ac()`), synthesized shortwave tuning noise (`Ether`), and internet radio stream playback (`Player`).
- **Key functions:**
  - `ac()` — Lazily instantiates `AudioContext` and calls `resume()` if suspended.
  - `Ether.init()`, `Ether.tune(level, beat)`, `Ether.settle(slow)`, `Ether.setBed(v)` — Generates a 4 s looping pink-ish noise buffer (Paul Kellet filter + sparse crackle impulses) routed through a bandpass (`1700 Hz`), highshelf (`4000 Hz`, `-9 dB`), dual-LFO QSB fading gain (`0.11 Hz` and `0.043 Hz`), and master `noiseGain`; adds a sine heterodyne oscillator (`osc` → `whistle`) that drops toward zero-beat near a carrier.
  - `loadHls()` — Lazily injects `hls.js@1.5.17` from jsDelivr on demand.
  - `Player.play(url, { hls })`, `Player.stop()`, `Player.route(el)`, `Player.setVintage(on)`, `Player.setVolume(v)`, `Player.on(ev, fn)`.
- **Owned state:** Module-level `ctx` and `hlsLoader`; `Ether` (`ready`, `bed`, `noiseGain`, `bp`, `osc`, `whistle`); `Player` (`el`, `hls`, `analyser`, `routed`, `vintage`, `volume`, `token`, `abortPending`, `nodes`, `filters`, `dry`, `wet`, `listeners`).

### `js/sdr.js` (`window.SkySDR`: `{ Live, Receivers }`)
- **Responsibilities:** Live in-page shortwave audio from public UberSDR instances, wire header decoding, Opus PCM decoding, and receiver discovery/ranking.
- **Key functions:**
  - `uvarint(b, o)`, `makeHeaderReader()` — Stateful UberSDR v4 binary frame header parser (tracks `rate`, `ch`, `power`, `noise` across delta frames).
  - `loadWasmOpus()`, `makeDecoder(rate, ch, onPcm, onError)` — Uses native WebCodecs `AudioDecoder` when `AudioDecoder.isConfigSupported` succeeds, otherwise lazy-loads `opus-decoder@0.7.7` WASM from jsDelivr.
  - `Live.chain()`, `Live.connect(rx, khz, mode)`, `Live.tune(khz, mode)`, `Live.stop(quiet)`, `Live.setVolume(v)`, `Live.on(ev, fn)` — Manages slot negotiation, WebSocket lifecycle, keepalive pings, retuning, PCM mono downmix, and jitter-buffered `AudioBufferSourceNode` scheduling.
  - `Receivers.fromApi(instances)`, `Receivers.refresh()`, `Receivers.rank(khz, point, tx)` — Parses UberSDR API/snapshot payloads, fetches live list from `https://instances.ubersdr.org/api/instances`, and ranks eligible receivers.
- **Owned state:** `wasmLoader`; `Live` (`ws`, `token`, `host`, `khz`, `mode`, `state`, `snr`, `gain`, `analyser`, `nextTime`, `decoder`, `pingT`, `tuneT`, `pendingTune`, `volume`, `listeners`); `Receivers` (`list`, initialized synchronously from `window.UBER_SNAPSHOT`, and `live`).

### `js/app.js` (`window.Skywave`: `{ state, Dial, RB }`)
- **Responsibilities:** Orchestrates UI state, data fetching, map rendering, tuning dial physics, all three rooms (Broadcast, Shortwave, Logbook), oscilloscope loop, hash links, keyboard shortcuts, and startup.
- **Owned state:**
  - `state` — `mode`, `home` (stored or guessed from timezone in `guessHome`), `country`, `stations`, `bcFilter`, `bcTag`, `bcQuery`, `bcSearch`, `current`, `favs`, `log`, `sw` (`band`, `lang`, `q`, `utility`, `sort`, `sel`, `site`, `rx`, `rxFor`), `onAirAll`, `onAir`, `kiwi`, `kiwiLive`, `counts`, `advice`, `rbFailed`, `deskCache`.
  - `localStorage` (`store`, prefix `skywave.`): `home`, `favs`, `log` (capped at 300 entries), `counts` (12 h TTL), `vol`, `ether`.
  - Module locals: `RB` mirror pool (`hosts`, `i`, `ready`), map `vb` viewBox & `shapes` map & `pickingHome`, `sun`, `liveFor`, `liveMetaT`, `logTimer`, `countryReq`, `driftReq`, `swShown`, `swList`, `hashLock`.
- **Key subsystems & functions:**
  - **Radio Browser (`RB`):** `RB.init()` fetches `all.api.radio-browser.info/json/servers`, races `/json/stats` against all mirrors, resolves on first responder, and falls over sequentially in `RB.get(path)`; `RB.click(id)` reports plays.
  - **Map:** `drawLand()`, `drawNight()` (per-pixel twilight/night rasterized on 720px offscreen canvases and placed in `<image id="night">`), `setView()`/`zoomAt()`/`focusOn()`, `wireMap()` (pointer pan/zoom/click), `hover()`, `mapClick()`, `drawHome()`, `drawPin()`, `paintCountries()`, `drawTransmitters()`, `drawRx()`, `drawPaths()`.
  - **Dial (`Dial`):** `set()`, `draw()`, `khzAt()`, `scan()`, `settle()`, `goto()`, `nudge()`, `wire()` (pointer drag with velocity coasting, wheel scroll, arrow keys, `ResizeObserver`). `bcDialItems()` spaces broadcast stations 90 px apart; `swDialItems()` lays out proportional frequency segments per active band.
  - **Broadcast:** `DESK` (16 international broadcasters), `loadCounts()`, `openCountry()`, `dedupe()`, `visibleStations()`, `renderBroadcast()`, `wireBroadcast()`, `playDesk()`, `playStation()`, `stopPlayback()`, `driftNow()`.
  - **Shortwave:** `computeOnAir()`, `swFiltered()`, `renderShortwave()`, `moreShortwave()` (120-row pagination), `selectBroadcast()`, `liveChoices()`, `renderDetail()`, `playLive()`, `armLiveLog()`, `liveMeta()`, `pickReceivers()`, `openReceiver()`, `wireShortwave()`, `loadKiwi()`.
  - **Logbook:** `toggleFav()`, `addLog()`, `renderLog()`, `wireLog()` (including client-side CSV download).
  - **Shell:** `setMode()`, `scopeLoop()` (drives `#scope` from `SDR.Live.analyser` or `Player.analyser`, or synthetic wave when unrouted/idle), `setMedia()` (Media Session API), `setHash()`/`readHash()` (`#c=`, `#s=`, `#sw=`), `wireKeys()`, `wireDock()`, `boot()`.

---

## 4. Key flows

### (a) Playing an internet station (`app.js:playStation` → `audio.js:Player.play`)
1. `playStation(s)` stops any active `SDR.Live` session, sets `state.current = s`, initializes `Ether`, updates Media Session/dock UI, drops a map pin (`drawPin`), updates `#s=<uuid>`, and starts tuning static (`Ether.tune(0.55, null)`).
2. `Player.play(url, { hls })` cancels any prior attempt (`this.stop()`, incrementing `this.token`), and decides `useHlsJs`: true when `hls` is set or URL matches `/\.m3u8(\?|$)/i` and `new Audio().canPlayType('application/vnd.apple.mpegurl')` is falsy.
3. **Attempt 1 (CORS-enabled, 9 s timeout):** Creates `new Audio()` with `crossOrigin = 'anonymous'`. If `useHlsJs`, calls `loadHls()` (lazy-loading `hls.js@1.5.17`), instantiates `new Hls({ liveDurationInfinity: true })`, attaches media, and calls `el.play()` on `MANIFEST_PARSED`. Otherwise sets `el.src = url` and calls `el.play()`.
4. **Attempt 2 (plain fallback, 15 s timeout):** If Attempt 1 fails (and is not superseded, not `NotAllowedError`, and not `useHlsJs`, since `hls.js` requires CORS regardless), `Player.play` retries without `crossOrigin`.
5. Once `playing` fires: if Attempt 1 succeeded (`cors === true`), `Player.route(el)` builds a Web Audio graph (`MediaElementAudioSourceNode` split into `dry` gain and `wet` Vintage chain `highpass 280 Hz → lowpass 3600 Hz → tanh WaveShaper → wet gain`, merged into `out → analyser → destination`). Without CORS, audio plays directly through `<audio>` (no oscilloscope waveform or Vintage filter).
6. `playStation` settles `Ether`, sets `body.playing`, updates `#np-meta` and `document.title`, pings `RB.click(s.id)`, and arms a 30 s `logTimer` to record the station via `addLog(s)`. On error under HTTPS with an `http:` stream URL, `#np-meta` shows a fallback link to open the stream in a new tab.

### (b) Listening to a shortwave broadcast live (`app.js` + `sdr.js`)
1. **On-air schedule (`app.js:computeOnAir`):** Runs at boot and every minute (`skyMinute`). Scans `window.EIBI.rows` against current UTC minute `m`, weekday `dow`, and `MMDD` date: handles 24 h entries (`s === e` or `0–1440`), same-day spans (`s < e`), midnight wraparound (`s > e`, checking previous weekday `prev` when `m < e`), weekday bitmask `days`, and season-ordered `from`/`to` date bounds (for B seasons, Jan–Jun sorts after Oct–Dec via prefix `'1'`/`'0'`). Computes `utility`, `distance(tx, home)`, `darkFraction(tx, home, sun)`, and `pathScore(khz, km, dark)`.
2. **Receiver ranking (`app.js:liveChoices` → `sdr.js:Receivers.rank`):** Selects target point `tp` (`targetPoint(b.target)`, else `[b.lat, b.lon]`, else `state.home`). `Receivers.rank` filters `Receivers.list` to `free > 0`, `load !== 'critical'`, and `lo <= khz*1000 <= hi`. Each candidate is scored (lower is better):
   ```
   score = distance(tp, rx)
         + (tx && khz > 3000 && 120 < distance(tx, rx) < 900 ? 2500 : 0)  // skip-zone penalty
         + (load === 'warning' ? 1500 : 0)
         + (free < 3 ? 800 : 0)
   ```
   Top 8 receivers populate the detail card dropdown (`#sw-detail`).
3. **Slot request (`sdr.js:Live.connect`):** User clicks "Listen live" (or `playLive(b, rx)`). `Player.stop()` runs; `Live.connect` sets `state = 'connecting'`, initializes `gain → analyser → destination`, generates `user_session_id`, and sends `POST https://${rx.host}/connection` (7 s timeout). If JSON returns `allowed: false`, connection aborts with `j.reason`; fetch/CORS/abort errors fall through to attempt the WebSocket directly.
4. **WebSocket open:** Connects to `wss://${rx.host}/ws?frequency=<Hz>&mode=<mode>&bandwidthLow=<lo>&bandwidthHigh=<hi>&user_session_id=<id>&format=opus&version=4` (`binaryType = 'arraybuffer'`, 12 s first-audio timeout). On open, sends `{type:'get_status'}` and schedules `{type:'ping'}` every 30 s.
5. **Header & quality parsing:** Binary frames are parsed by `makeHeaderReader()`. If `power` and `noise` are present, `Live.snr = power - noise` and `'quality'` emits (throttled to 1 s UI updates in `liveMeta()`). Frames with `body.length < 3` are skipped as squelch/comfort frames.
6. **Opus decoding (`makeDecoder`):** On the first audio packet (or if `rate`/`ch` changes), probes `AudioDecoder.isConfigSupported({ codec: 'opus', sampleRate: rate, numberOfChannels: ch })` for WebCodecs (`f32-planar` copy-out, synthetic 20 ms `timestamp` increments); falls back to lazy-loaded `opus-decoder@0.7.7` WASM (`dec.decodeFrame(u8)`).
7. **Jitter-buffered playback (`onPcm`):** Downmixes stereo to mono `AudioBuffer(1, n, sr)`. If `this.nextTime < now + 0.05` (underrun) or `this.nextTime > now + 1.5` (excess lag), resets `this.nextTime = now + 0.3` (300 ms cushion). Schedules `AudioBufferSourceNode` into `this.gain` at `this.nextTime` and advances `this.nextTime += buf.duration`. First buffer flips `Live.state` to `'playing'`, updates dock/MediaSession, and arms `armLiveLog(b, rx)` (30 s).

### (b2) Choosing the receiver by measured signal (`app.js:clearestReceiver` → `sdr.js:probe`)

Unless the listener picked a receiver themselves (`state.sw.rxPinned`), `playLive` takes the top 3 of `liveChoices(b)` and calls `SDR.probe()` on each in parallel: `POST /connection`, open `/ws` at the broadcast frequency, read the v4 header quality fields for ~2.6 s without decoding audio, close. The median SNR (ignoring the first third of readings while the receiver's AGC settles) decides; results are cached per frequency for 10 minutes and shown in the receiver picker. Then the normal `Live.connect` starts.

### (b3) Scan (`app.js:startScan`)

One live session on a receiver near the listener (`Receivers.rank(khz, home)`) — a radio on your desk, not a different receiver per station. `scanList()` takes the on-air broadcasts in the current filters (shortwave ≥ 2.3 MHz unless MW is selected), one per frequency, ascending. For each: `selectBroadcast(b, {fromDial:true})` retunes the open session, quality readings are collected for `SCAN_PROBE_MS` (2.8 s); median below `SCAN_MIN_SNR` (6 dB) skips; otherwise it holds for `SCAN_DWELL_MS` (15 s), leaving early after 4 s of median SNR < 3 dB. Any dial drag/wheel/nudge, list click or Stop calls `stopScan()`; the loop is cancelled by a request counter (`scan.req`).

### (c) Dial retuning while live (`app.js:Dial.scan` / `selectBroadcast` → `sdr.js:Live.tune`)
1. While `Dial.kind === 'sw'` and `SDR.Live.active`, dragging, wheeling, or coasting `#dial` runs `Dial.scan()` instead of playing synthesized `Ether` static.
2. `Dial.khzAt()` maps `Dial.offset` into the enclosing band segment's frequency (`Math.round(s.lo + (x - s.x0) / s.scale)`), updates `#np-freq`, and calls `SDR.Live.tune(k, SDR.Live.mode)`.
3. `Live.tune()` sends `{ type: 'tune', frequency: Math.round(khz * 1000), mode, bandwidthLow, bandwidthHigh }` over the open WebSocket (designed with a 140 ms `tuneT`/`pendingTune` throttle).
4. When the dial settles (`Dial.settle()` → `onDialSelect()` → `selectBroadcast(b, { fromDial: true })`), it calls `SDR.Live.tune(b.khz, liveMode(b))` for the exact station frequency/mode, updates `liveFor`, and re-arms `armLiveLog`.

### (d) Drift (`app.js:driftNow`)
1. **Shortwave mode:** Filters `state.onAir` to non-utility broadcasts with `score >= 0.5` (falls back to all `state.onAir`), picks one uniformly, focuses the map on the transmitter (`selectBroadcast(b, { focus: true })`), and starts `playLive(b)`.
2. **Broadcast/Logbook mode with an open country:** With 70% probability, picks randomly from the first 150 `visibleStations()`, animates the dial (`Dial.goto`), and calls `playStation(s)`.
3. **Broadcast/Logbook world drift ("follow the night"):** Collects countries present in `state.counts` and `COUNTRIES`, identifies dark countries (`Sky.elevation(lat, lon, sun) < -6°`), chooses the dark pool 75% of the time (when non-empty), and samples a country weighted by `Math.sqrt(stationcount)`. Queries Radio Browser `stations/search?hidebroken=true&countrycode=<cc>&order=random&limit=1` (adding `is_https=true` on HTTPS), retrying up to 5 times if empty. Opens the country, prepends the station if not in the top-400 list, moves the dial, and plays it.

---

### (e) Sleep timer & alarm (`js/timer.js`)

Self-contained; talks to the app only through `window.Skywave.api` (`app.js`, "PUBLIC API"): `isPlaying`, `current`, `favourites` (favourites, then recent logbook entries), `play(item)`, `fadeOutAndStop(seconds)`, `toast`, `onChange`. Sleep fades over 30 s then stops. The alarm (one-shot, persisted in `localStorage['skywave.alarm']`) is checked every 15 s and can hold a Screen Wake Lock; it only works while the page stays open.

### (f) Installable app (`manifest.webmanifest`, `sw.js`)

Registered by `app.js` on HTTPS only. Network-first navigations with an offline fallback to the cached page; stale-while-revalidate for same-origin `/js`, `/css`, `/data`, `/icons` keyed by the full `?v=<commit>` URL. Cross-origin requests (streams, directories, receivers), `/api/*` and Range requests are never intercepted. Details: `docs/PWA.md`.

## 5. The UberSDR wire protocol as implemented in `js/sdr.js`

Implemented in `js/sdr.js` against `ka9q_ubersdr` (`github.com/madpsy/ka9q_ubersdr`):

1. **Slot reservation:** `POST https://<host>/connection` with JSON body `{ "user_session_id": "<uuid>" }`. Response JSON `{ "allowed": boolean, "reason"?: string, "max_session_time"?: number }`.
2. **Stream endpoint:** `wss://<host>/ws?frequency=<Hz>&mode=<mode>&bandwidthLow=<lo>&bandwidthHigh=<hi>&user_session_id=<uuid>&format=opus&version=4`.
   - Modes mapped by `app.js:liveMode(b)`: `'-CW'` → `cwu`; `/^-(TY|HF|DG)/` or out-of-band → `usb`; otherwise `am`.
   - Passbands (`sdr.js:BW`): `am`/`sam` `[-5000, 5000]`, `usb` `[100, 2800]`, `lsb` `[-2800, -100]`, `cwu` `[400, 900]`, `cwl` `[-900, -400]` Hz.
3. **Text frames (JSON):**
   - Client → server: `{ type: 'get_status' }` on open; `{ type: 'ping' }` every 30 s; `{ type: 'tune', frequency, mode, bandwidthLow, bandwidthHigh }` on retune.
   - Server → client: `{ type: 'status' | 'error' | 'pong', ... }`. `sdr.js` handles `type === 'error'` (fails session) and ignores other text frames.
4. **Binary frames (v4 Opus header + payload, `makeHeaderReader`):**

| Offset | Field | Encoding | Presence | Notes |
| --- | --- | --- | --- | --- |
| `0` | `flags` | `u8` | Always | Bit 0 (`0x01`): quality follows. Bit 1 (`0x02`): absolute metadata follows. Bits 2–7 must be `0` (else throws `unknown header flags`). |
| `1` | `timestamp` | `u64le` (8 bytes) | `flags & 2` | Skipped (`o += 8`); not used for playback scheduling. |
| `9` | `sample_rate` | `uvarint` (LEB128) | `flags & 2` | Sample rate in Hz; persisted across subsequent delta frames. |
| `9 + len` | `channels` | `u8` | `flags & 2` | Channel count; sets `have = true` and persists across delta frames. |
| `1` | `timestamp_delta` | `uvarint` (zigzag) | `!(flags & 2)` | Requires prior metadata (`have === true`, else throws `delta before metadata`); value read and discarded. |
| `o` | `baseband_power` | `i16le` | `flags & 1` | Centi-dB (`value / 100`); `-32768` (`-0x8000`) denotes `null`. |
| `o + 2` | `noise` | `i16le` | `flags & 1` | Centi-dB (`value / 100`); `-32768` denotes `null`. SNR computed as `power - noise`. |
| `o` (end) | `body` | Raw bytes | Always | Raw Opus frame (`u8.subarray(o)`). Frames with `body.length < 3` are ignored (squelch/comfort). |

---

## 6. Data pipeline

`tools/build-data.mjs` (Node 18+, ESM) builds all four classic-script snapshots in `data/`. Each file writes `window.<NAME> = <JSON>;`.

### Inputs and outputs
- **EiBi → `data/eibi.js` (`window.EIBI`):** Fetches `http://www.eibispace.de/dx/README.TXT` and `http://www.eibispace.de/dx/sked-<season>.csv` in `latin1`. Season auto-detects (`currentSeason`) using ITU A/B boundaries (A: last Sunday of March → last Sunday of October; B: remainder) or accepts an explicit CLI arg (e.g. `node build-data.mjs b26`). Emits `{ season, ends, built, langs, countries, itu, target, cols, rows }`, where each row is `[khz, startMin, endMin, dayMask, itu, station, lng, target, lat, lon, site, txc, fromMMDD, toMMDD]`.
- **KiwiSDR → `data/kiwi.js` (`window.KIWI_SNAPSHOT`):** Fetches `http://rx.linkfanel.net/kiwisdr_com.js`, strips trailing commas before `JSON.parse`, keeps `offline === 'no'` and `status === 'active'` with valid GPS and `http(s)` URL. Emits `{ built, cols, rows }`.
- **UberSDR → `data/uber.js` (`window.UBER_SNAPSHOT`):** Fetches `https://instances.ubersdr.org/api/instances`, keeps `tls && public_url` instances with 15 selected fields. If unreachable, logs a warning and preserves any existing `data/uber.js`.
- **Natural Earth + Radio Browser → `data/world.js` (`window.WORLD`):** Reads `world-atlas/countries-110m.json` via `topojson-client` and `world-countries`, projects equirectangular SVG paths (`W=1000`, `LAT0=84`, `LAT1=-58`, `H=394.4`, Antarctica `'010'` omitted, antimeridian jumps emit `'M'`), and attaches `rbCounts` from the first responsive Radio Browser mirror.

### EiBi parsing rules (`build-data.mjs`)
- **README sections (`parseReadme`):** Parses Section I (`langs`), Section II (`countries`), and Section IV (`sites`). Coordinates matching `DD[NS]MM['SS"]-DDD[EW]MM['SS"]` convert to decimal degrees (2 decimals) and populate `sites[ITU][code]` and `sites[ITU]._` (undesignated main site takes precedence over first named site).
- **Transmitter site resolution (`parseSchedule`):** Drops rows with `khz < 148` or non-`HHMM-HHMM` times. Parses `remarks`: `/ABC-s` sets abroad transmitter country `txc = ABC` and site `s`; `/ABC` sets `txc = ABC`; bare 1–3 alphanumeric token sets home site `s`. Looks up `(site && sites[txc][site]) || sites[txc]._`, falling back to `tools/codes.json` `itu[txc]` centroid.
- **Dates (`ddmm`) and day masks (`parseDays`):** Start/stop `DDMM` strings invert to `MMDD`; `[MMYY]` last-logged notes become `''`. `parseDays` returns `{ mask, date }` where bit 0 = Monday (`127` = all days):
  - Digit strings `1`–`7` → corresponding weekday bits.
  - One-off dates like `22Nov` → `{ mask: 127, date: '1122' }` (copied into both `from` and `to`).
  - Monthly nth-weekday like `1.Sa` → keeps only the weekday bit (`1 << 5`).
  - Ranges (`Mo-Fr`, wrapping across Sunday), concatenated abbreviations (`SaSu`), and comma/slash-separated tokens → combined bitmask.
  - Unrecognized tokens (`irr`, `alt`, `USB`, `Last7`) → `127`.

### Weekly refresh & runtime freshness
`.github/workflows/refresh-data.yml` runs every Monday at `04:17 UTC` (and via `workflow_dispatch`) on Ubuntu with Node 22, installs `tools/` deps, runs `node build-data.mjs`, and commits `data/` as `skywave-bot` if changed; the push to `main` triggers Cloudflare Pages redeployment.

| Dataset | Build-time snapshot | Runtime refresh |
| --- | --- | --- |
| World map & country metadata | `data/world.js` (`shapes`, `countries`) | Snapshot only |
| EiBi shortwave schedule | `data/eibi.js` | Snapshot only |
| Radio Browser country counts | `data/world.js` (`rbCounts`) | Live via `RB.get('countries?hidebroken=true')`, cached 12 h in `localStorage` |
| Internet station lists & search | None | Live only via `RB.get(...)` |
| KiwiSDR receiver directory | `data/kiwi.js` | Live on boot via `/api/kiwi` (HTTPS) or `http://rx.linkfanel.net/kiwisdr_com.js` (HTTP/`file://`) |
| UberSDR receiver directory | `data/uber.js` | Live on boot via `https://instances.ubersdr.org/api/instances` |

---

## 7. Hosting & deployment

- **Cloudflare Pages:** Connected to `github.com/givewgun/skywave` (`main`). Push to `main` runs `bash build.sh`, which wipes/creates `dist/` and copies `index.html`, `css/`, `js/`, `data/`, and `_headers`. Cloudflare Pages automatically detects and deploys `functions/` from the repo root.
- **Custom domains:** `https://skywave.givewgun.com` (main) and `https://radio.givewgun.com`, both CNAMEs to `skywave-radio.pages.dev` in the givewgun.com zone.
- **Headers (`_headers`):** Sets `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, and `Permissions-Policy: geolocation=(self), microphone=(), camera=()` on `/*`, plus `Cache-Control: public, max-age=3600` on `/data/*` and `max-age=600` on `/js/*` and `/css/*`.
- **`functions/api/kiwi.js` (`GET /api/kiwi`):** The public KiwiSDR directory (`http://rx.linkfanel.net/kiwisdr_com.js`) is only served over plain HTTP, which browsers block as mixed content on HTTPS pages. This Pages Function fetches it server-side (`cf: { cacheTtl: 600 }`), parses the JS array, filters active/online receivers with valid GPS and `http(s)` URLs, returns compact 9-column JSON arrays, and caches the response in `caches.default` for 10 minutes (`TTL = 600`). Returns `502` on upstream failure (client silently keeps `KIWI_SNAPSHOT`).

### Mixed-content behavior (HTTPS vs `http://` / `file://`)

| Capability | `https://skywave.givewgun.com` (`SECURE = true`) | Local `http://` or `file://` (`SECURE = false`) |
| --- | --- | --- |
| UberSDR in-page live shortwave | Works (HTTPS `/connection` + WSS `/ws`; `fromApi` requires `tls` & `https://`). | Works. |
| KiwiSDR live directory refresh | Fetches `/api/kiwi` Pages Function. | Injects `<script src="http://rx.linkfanel.net/kiwisdr_com.js">`. |
| KiwiSDR & Twente WebSDR UI | Opens in a new browser tab (`window.open` / `target="_blank"`). | Embeds in-page inside `#sdr-drawer` `<iframe>`. |
| Plain-`http:` internet radio streams | The browser first retries the stream over https (mixed-content auto-upgrade); if the host has no https, `playStation` shows an "Open the stream in a tab" link. `driftNow` asks Radio Browser for `is_https=true` stations. | Plays directly in `<audio>`. |

---

## 8. Design decisions & trade-offs

- **Classic scripts instead of ES modules:** `index.html` loads `data/*.js` and `js/*.js` as plain `<script>` tags sharing globals (`Sky`, `SkyAudio`, `SkySDR`, `Skywave`). Trade-off: manual load-order coupling and global namespaces, chosen so `index.html` opens directly from `file://` without CORS module errors.
- **Data snapshots as JS instead of JSON:** `build-data.mjs` emits `window.<NAME> = ...` scripts rather than `.json` files because `fetch()` is blocked on `file://` origins. Trade-off: all four snapshots (~hundreds of KB) parse synchronously on page load before `app.js` boots.
- **No build step / zero runtime bundling:** `build.sh` only copies files into `dist/`, and heavy optional codecs (`hls.js`, `opus-decoder`) lazy-load from jsDelivr only when needed. Trade-off: no TypeScript checking, tree-shaking, or cache-busting content hashes (mitigated by short 10-minute cache TTLs on `/js/*` and `/css/*`).
- **WebCodecs-first with WASM fallback (`sdr.js:makeDecoder`):** Uses native `AudioDecoder` when Opus is supported to avoid downloading the WASM decoder; falls back to `opus-decoder@0.7.7` for browsers without WebCodecs Opus support.
- **Why UberSDR instead of OpenWebRX/WebSpy/KiwiSDR for in-page audio:** UberSDR instances cover 0–30 MHz wideband over HTTPS/WSS with high concurrent listener limits, making browser-native playback reliable from an HTTPS origin. KiwiSDR and Twente WebSDR are largely plain-HTTP and slot-limited; OpenWebRX/WebSpy receivers are shared/narrowband (re-tuning can disrupt other listeners or restrict frequency access).
- **Public receiver etiquette:** `js/sdr.js` never connects to a receiver on boot, hover, or broadcast selection—only after explicit user action (`playLive` / Drift / clicking a `.ux` marker). `stopPlayback()` and switching to an internet station immediately close the WebSocket (`1000`), and dial dragging retunes the open session with `tune` frames throttled to one per 140 ms (`Live.tune`) rather than reconnecting.

---

## 9. Known limitations & next steps

- **Rule-of-thumb propagation model:** `Sky.pathScore()` and `Sky.bandAdvice()` use distance, frequency, and path darkness heuristics—not a true MUF/VOACAP model (no solar flux, geomagnetic Kp, antenna gain, or transmitter power).
- **UberSDR geographic gaps:** Coverage is concentrated in Europe and North America, with major blind spots (e.g., no receivers in Africa and sparse coverage in parts of Asia/South America), so signals beamed there fall back to distant receivers or external KiwiSDR links.
- **Schedule freshness & simplified date rules:** EiBi season rollovers (late March and late October) rely on the weekly Monday GitHub Action or a manual `build-data.mjs` run (`#sw-sub` warns after `E.ends`). Monthly nth-weekday entries like `1.Sa` are simplified to every matching weekday (`build-data.mjs:103`).
- **HTTPS mixed-content limits:** Plain-HTTP KiwiSDR/WebSDR receivers still open in a separate tab on `https://skywave.givewgun.com`, plain-HTTP internet streams cannot play inline, and non-CORS streams disable the oscilloscope and Vintage filter.
- **No automated tests:** There is no test suite or CI check covering `sky.js` math, `sdr.js` v4 header parsing/state transitions, or `build-data.mjs` EiBi parsing.
- **Next steps:**
  1. Add lightweight `node --test` unit tests for `js/sky.js`, `js/sdr.js` (`uvarint`/`makeHeaderReader`/`Receivers.rank`), and `tools/build-data.mjs` (`parseReadme`/`parseDays`/`parseSchedule`).
  2. KiwiSDR in-page audio for the few receivers that serve HTTPS.
