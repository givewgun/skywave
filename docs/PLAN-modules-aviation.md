# Plan: pluggable rooms + Aviation room

Status: delivered (branch `aviation`, merged to main). Owner: Claude (lead), Gemini (partner).

## Goals
1. Skywave becomes a set of **rooms** (Broadcast, Shortwave, Logbook, Aviation, later Space…) plugged into a small **core**. Adding a room = one new folder, one `<script>` line, no edits to other rooms.
2. Ship an **Aviation room**: live flight map + airports with their ATC frequencies + live HF oceanic ATC / VOLMET audio in-page.
3. Keep every current feature working, the no-build/classic-script/file:// property, and the HTTPS security rule (never load/link/embed http:// on the secure site).

## Constraints (from research, docs/ARCHITECTURE.md)
- Static site, classic `<script>` tags (file:// support), no bundler. Server-side only via Cloudflare Pages Functions in `functions/`.
- LiveATC / Broadcastify: **no in-page audio, no proxying** (their terms). Link-out only (https deep links).
- OpenSky: not allowed for live apps without agreement → not used. airplanes.live: 403 from our probe → not used.
- adsb.lol (ODbL, attribution) primary, adsb.fi (non-commercial, attribution + link) fallback. Both lack CORS → same-origin Pages Function `/api/flights` with edge cache (tile-quantised, 10 s TTL). No API keys.
- OurAirports (public domain): build-time snapshot → `data/airports.js` (large + medium airports with scheduled service, plus their frequencies).
- HF aviation voice/VOLMET: USB on UberSDR (0–30 MHz), existing `SDR.Live` + probe + scan.
- Monitoring laws differ by country → disclaimer in the room.

## Architecture

### Core (`js/core/`), loaded first
| File | Provides (on `window.Skywave`) |
|---|---|
| `util.js` | `$`, `$$`, `esc`, `clamp`, `fmtKhz`, `store` (namespaced localStorage), `bus` (tiny pub/sub: `on/off/emit`) |
| `atlas.js` | the map: projection, land, night, zoom/pan, `flyTo`, **layers registry** `atlas.layer(id) → {el, clear(), circle(), label(), path(), image()}`, per-layer click/hover handlers, `atlas.onViewChange(fn)` (bounds + zoom) |
| `dial.js` | the tuning dial (unchanged behaviour), fed by the active room via `dial.set(items, segs, kind)`; emits `dial:select`, `dial:scan` |
| `player.js` | one **playback manager** over `SkyAudio.Player` (streams), `SkySDR.Live` (live receivers) and the receiver drawer: `player.playStream(station)`, `player.playLive(rx, khz, mode, meta)`, `player.openReceiverPage(url, title)`, `player.stop()`, `player.state`, `player.nowPlaying`; emits `player:state`. Dock UI (np line, scope, buttons, volume) lives here. Guarantees one audio source at a time. |
| `rooms.js` | the **room registry** and router (tabs, keys 1-9, `#room=` hash, enter/leave lifecycle, per-room panel containers) |
| `shell.js` | clocks, sky chip / home location, help, toast, boot order |

### Room contract (`Skywave.rooms.register(room)`)
```js
{
  id: 'aviation', label: 'Aviation', order: 40,          // tab order
  icon: '<svg…>',                                        // optional
  panel(el, ctx) {},                                     // build the side panel once
  enter(ctx, params) {}, leave(ctx) {},                  // lifecycle (params from the hash)
  tick(ctx, now) {},                                     // every 60 s while active (optional)
  keys: { s: fn },                                       // room-local shortcuts (optional)
  hash(ctx) { return {…} },                              // state for shareable links (optional)
  playable: { play(item), describe(item) },              // logbook / favourites / alarm integration (optional)
}
```
`ctx` = `{ atlas, dial, player, sdr, sky, store, bus, toast, home, secure, rooms }`.

### Rooms (`js/rooms/<id>.js` + `css/rooms/<id>.css`)
- `broadcast.js`, `shortwave.js`, `logbook.js` — moved out of today's `app.js` with behaviour unchanged.
- `aviation.js` — new.
- Logbook/favourites become generic: entries carry `{room, item, title}`; each room's `playable.play(item)` restores it. Timer API (`window.Skywave.api`) is kept as a thin adapter over player/rooms.

### Aviation room (v1)
Panel:
1. **Near you / map view:** live aircraft list (callsign, type, altitude, speed, distance), sorted by distance; click → highlight + follow on map.
2. **Airports:** nearest large/medium airports to the map centre; airport card = name, ICAO/IATA, frequencies from OurAirports (TWR/GND/APP/ATIS…), buttons: *Listen on LiveATC ↗* (https deep link, new tab), and nothing that embeds third-party ATC audio.
3. **Oceanic ATC & VOLMET (live, in page):** curated families (NAT-A…F, CEP, CWP, NP, SP; Shannon, New York, RAF, Tokyo VOLMET) with *Listen live* via UberSDR (USB, receiver chosen near the region, probe) and **Scan family** (reuse shortwave scan engine on the family's frequencies; voice is intermittent → longer dwell, lower threshold).
Map layers: aircraft (rotated glyph, colour by altitude band, label on hover/selected), airports (zoom-dependent), selected-aircraft track (from successive polls).
Data refresh: poll `/api/flights?lat&lon&dist` every 10 s while the room is visible and the tab is visible; dist from zoom (≤ 250 nm); at world zoom show a hint instead of polling.
Footer: attributions (adsb.lol ODbL, adsb.fi link, OurAirports) + "not for navigation; monitoring laws vary".

### Server: `functions/api/flights.js`
- Validates/clamps lat, lon, dist (≤ 250 nm); quantises to 0.5° tile + dist bucket; Cache API key per tile; TTL 10 s.
- Upstream adsb.lol → fallback adsb.fi; 4 s timeout each; descriptive User-Agent; maps to a compact schema `{t, src, ac:[[hex, flight, type, reg, lat, lon, alt_ft|'ground', gs_kt, track, vs, squawk, cat]]}`.
- Same-origin, so no CORS headers needed; `Cache-Control: max-age=5`.
- No secrets, no keys.

### Build: `tools/build-data.mjs` gains airports
- OurAirports airports.csv + airport-frequencies.csv → `data/airports.js` (types large/medium with scheduled_service=yes; fields id, icao, iata, name, city, cc, lat, lon, type; freqs by type).
- `data/aviation-hf.js`: the curated HF families (hand-maintained JSON in `tools/aviation-hf.json`, copied).

## Delivery phases
1. **Core extraction** (Claude): util/bus, atlas layers, dial, player manager, room registry; port Broadcast/Shortwave/Logbook into rooms. Gate: every existing feature re-tested (stations, live SW + probe + scan, drawer, timer/alarm, hash links, mobile, PWA).
2. **Aviation module** (Gemini, strict file ownership: `js/rooms/aviation.js`, `css/rooms/aviation.css`, `functions/api/flights.js`, `tools/aviation-hf.json`, airports part of build) against the frozen core API. Claude reviews the diff.
3. **Integration, dual review, docs** (ARCHITECTURE.md "how to add a room" + a 30-line example room), deploy, live verification.

## Risks
- Regressions from the refactor → phase-1 gate, small commits.
- Upstream ADS-B blocking Cloudflare egress → test deployed Function early (phase 2 day 1); fallback order; graceful "flights unavailable".
- Request volume → tile cache + 10 s polling only while visible; stop when hidden.
- Payload size: airports data must stay small (target < 400 KB).

## Review merged (Gemini neon-high critique, adopted)
- **Atlas zoom**: max zoom raised to `W/80` with per-room `maxZoom`; `atlas.glyph()` (rotated marker) and antimeridian-safe `atlas.polyline()`.
- **Storage migration**: legacy `{type:'bc'|'sw'}` entries in favs/log/alarm are normalised on read to `{room, item, title}`; `Skywave.api` keeps accepting both.
- **Shared engines in core**: `core/scan.js` (parameterised: probeMs, dwellMs, minSnr, mode) and `SkySDR.Receivers.clearest()` (probe + 10-min cache); `player.playLive(rx, khz, {mode, bw})` with custom passband. Dial is generic: items carry `peek()`/`select()`; live retune via `player`, no `kind === 'sw'` checks in the dial.
- **No hijacking**: country click/hover go to the active room (`onCountryClick`); default opens Broadcast only from rooms that don't override.
- **Room hooks added**: `legend`, `drift`, `onEscape`, `searchEl`, `maxZoom`, `help` (shortcut lines), `resume` (play button with nothing playing). Tabs, panels and help lines are generated from the registry. `player.owner` (room that started playback) is separate from the active room.
- **Hash**: `#room=<id>&…`; legacy `#c=`, `#s=`, `#sw=` still parsed.
- **Lazy data**: `data/airports.js` injected on first Aviation enter; flights need http(s) — on file:// the room says so.
- **Flights Function**: 0.25° snap + upstream dist padded by 25 nm (≤ 250); canonical synthetic cache key; never cache errors (503 + no-store, client backs off to 30–60 s); 3 s upstream timeouts; strict lat/lon validation; tested deployed on day 0.
- **Split**: Gemini starts day 0 with `functions/api/flights.js`, `tools/build-airports.mjs`, `tools/aviation-hf.json` (no shared files). Airports build is its own script.
