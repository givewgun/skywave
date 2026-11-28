# Skywave — a night atlas of world radio

Listen to radio from every country, to **real shortwave**, and to **oceanic aviation radio** alongside a live flight map — through public software-defined receivers around the world, on a map that shows where the sun has set.

**▶ [skywave.givewgun.com](https://skywave.givewgun.com)** (also at radio.givewgun.com)

![Skywave in shortwave mode: world map with the greyline, transmitters on air, a signal path from Kashgar to Europe, and the tuning dial on the 31 m band](docs/screenshot.jpg)

## What it does

Skywave is organized as pluggable **rooms** over one shared map, tuning dial, and receiver dock:

**Broadcast** — 50,000+ internet stations from the community [Radio Browser](https://www.radio-browser.info) directory. Click a country, sort by most loved, most played or trending, filter by genre, or search the whole world. A *World Service desk* puts the big international broadcasters one click away.

**Shortwave** — every transmission on the air *right now*, from the [EiBi](http://www.eibispace.de) schedule (≈9,000 entries per season, with real transmitter sites). Pick one and Skywave:

- draws the signal path from the transmitter to its target, with ionospheric hops, and a second path to you;
- estimates whether it can reach you, from distance, frequency and how much of the path lies in darkness;
- **plays it live, right in the page**: press *Listen live* and Skywave briefly measures the signal on the three best-placed public [UberSDR](https://ubersdr.org) receivers, then streams from the clearest one. No receiver software, no waterfall, no new tab.

While you listen, **the dial tunes the real receiver**: drag it and you hear the actual band — fading, static and all — until you land on the next station. You can switch receivers from the card (measured signals are shown next to each) or by clicking a cyan ring on the map.

**Scan** (`S`) turns Skywave into a scanning radio: one receiver near you steps through what's on the air, listens about three seconds to each frequency, skips the ones that don't reach, and stays fifteen seconds on the ones that do. Touch the dial and it stops on the current station.

Want the full receiver controls? *More ways to listen* opens the receiver's own page (waterfall, filters), pre-tuned, inside Skywave — over a secure connection.

**Aviation** — live aircraft radar, airports with their VHF ATC frequencies, and real oceanic HF radio in one room:

- **Flights** (`L`): live ADS-B traffic within up to 250 nm of the map centre (via [adsb.lol](https://adsb.lol), fallback [adsb.fi](https://adsb.fi)), coloured by altitude band, with callsign/type/altitude/speed, emergency squawk alerts (`7500`/`7600`/`7700`), click-to-follow, and a session trail.
- **Airports** (`A`): major and scheduled airports from [OurAirports](https://ourairports.com) with grouped VHF frequencies (`ATIS`, `TWR`, `GND`, `APP`, `DEP`, `CTR`/`CLD`) and outbound links to [LiveATC.net](https://www.liveatc.net) (VHF airport radio is not reachable via 0–30 MHz HF receivers, and Skywave never embeds or proxies third-party ATC streams).
- **Oceanic HF** (`H`): live transatlantic and transpacific MWARA voice families (`NAT-A`–`F`, `CEP`, `CWP`, `NP`, `SP`) and HF VOLMET weather broadcasts (Shannon, New York, RAF, Tokyo, Auckland) played in-page in USB mode through public UberSDR receivers near each ocean, plus per-family **Scan** (`S`) tuned for intermittent voice.

**Logbook** — favourites and every station or HF frequency you stayed with for 30 seconds or more, across all rooms, exportable as CSV. Stored only in your browser.

**Sleep timer & alarm** (`T`, the moon button) — fade out after 15–90 minutes, or wake up to a favourite or recently played station (internet, shortwave, or oceanic HF). The alarm needs Skywave left open.

**Install it** — Skywave is a PWA: *Install app* in Chrome/Edge, or *Add to Home Screen* on iOS. It opens full-screen and the app shell works offline.

### Details that matter

- **Live greyline.** The day/night terminator and twilight band are computed per pixel every minute. The sky chip in the header reads the sun at your location and names the bands likely to be open.
- **A dial that sounds like one.** Dragging the dial plays synthesized band noise with slow fading, and a heterodyne whistle falls to zero-beat as you land on a carrier. Static also fills the gap while a stream buffers.
- **Drift** (`D`) follows the night in Broadcast, picks an audible shortwave path in Shortwave, or jumps to a random oceanic HF frequency in Aviation.
- **Ether** knob adds a quiet shortwave bed under clean streams; **Vintage** narrows the audio to AM bandwidth with a touch of tube warmth (on streams that allow audio processing).
- Shareable links: `#room=broadcast&c=JP`, `#room=shortwave&sw=9410`, `#room=aviation&a=KJFK`, `#room=aviation&hf=8906`, `#room=aviation&f=<icao hex>` (legacy `#c=`, `#s=`, `#sw=` links still work).

### Keys

`Space` play/stop · `←` `→` move along the dial · `D` drift · `S` scan (Shortwave / Aviation HF) · `A` `L` `H` Airports / Flights / Oceanic HF (Aviation) · `T` sleep & alarm · `F` favourite · `/` search · `1` `2` `3` `4` switch rooms · `+` `−` `0` zoom · `Esc` back/deselect · `?` help

## Run it locally

No build step. Either open `index.html` straight from disk, or serve the folder:

```sh
npx http-server -p 8080
```

The public site never sends you to an insecure (`http://`) page. Running locally over plain `http://` (or `file://`) additionally offers the http-only [KiwiSDR](http://kiwisdr.com/public/) receivers and the [Twente WebSDR](http://websdr.ewi.utwente.nl:8901/), and plays http-only streams directly. Live shortwave and oceanic HF (UberSDR) work everywhere. Live aircraft positions use the same-origin `/api/flights` Pages Function, so they require the hosted site (or `npx wrangler pages dev .`); on `file://` the Aviation room notes this while Airports and Oceanic HF continue to work.

Works on phones too: the map, the list and a docked receiver in one column, with lock-screen controls.

## Refresh the data

`data/` holds the shortwave schedule, receiver snapshots (KiwiSDR, UberSDR), the map, directory counts, and OurAirports / HF aviation snapshots as plain scripts. EiBi publishes a new schedule each season (late March and late October).

```sh
cd tools
npm install
node build-data.mjs        # or: node build-data.mjs a27
node build-airports.mjs    # refreshes data/airports.js and data/aviation-hf.js
```

A GitHub Action (`.github/workflows/refresh-data.yml`) rebuilds `data/` every Monday and commits any change; the push redeploys the site.

## Hosting

Cloudflare Pages, connected to this repository: every push to `main` runs `build.sh` (copies the site into `dist/` and stamps asset versions) and deploys, alongside one Pages Function (`functions/api/flights.js`) that proxies and edge-caches ADS-B queries.

## Layout

How it fits together, protocols and trade-offs: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Want to add a room (e.g. space, maritime, time signals)? See [docs/ROOMS.md](docs/ROOMS.md).

```
index.html               page shell
css/skywave.css          ink, paper and phosphor (+ css/timer.css, css/rooms/*.css)
js/sky.js                sun position, terminator, great circles, propagation rules of thumb
js/audio.js              Ether (static synth) and Player (CORS → plain fallback, hls.js on demand)
js/sdr.js                live shortwave: UberSDR client (WSS + Opus, WebCodecs or WASM) and receiver ranking
js/core/                 shared engine: util, radiobrowser, atlas, dial, player, scan, logbook, rooms, shell
js/rooms/                pluggable rooms: broadcast, shortwave, aviation, logbook
js/timer.js              sleep timer and wake-up alarm (via window.Skywave.api)
functions/api/flights.js Cloudflare Pages Function proxying ADS-B queries with 10 s PoP cache
data/                    generated classic-script snapshots (world, eibi, uber, kiwi, airports, aviation-hf)
sw.js                    service worker (offline shell, versioned asset cache) — see docs/PWA.md
manifest.webmanifest     install metadata; icons/ rendered by tools/make-icons.mjs
build.sh                 Pages build step
tools/                   data builders (build-data.mjs, build-airports.mjs, aviation-hf.json)
```

## Credits

- Station directory: [Radio Browser](https://www.radio-browser.info), a free community database.
- Shortwave schedule and transmitter sites: [EiBi](http://www.eibispace.de).
- Live receivers: [UberSDR](https://ubersdr.org) ([ka9q_ubersdr](https://github.com/madpsy/ka9q_ubersdr)) and its [instance directory](https://instances.ubersdr.org/). Skywave connects only when you press play and disconnects when you stop.
- More receivers: the [KiwiSDR public list](http://kiwisdr.com/public/) via rx.linkfanel.net, and the [University of Twente WebSDR](http://websdr.ewi.utwente.nl:8901/). Please be a good guest: these receivers run on volunteers' bandwidth.
- Live flight positions: [adsb.lol](https://adsb.lol) ([ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/)), fallback via [adsb.fi](https://adsb.fi) (non-commercial use).
- Airports & VHF frequencies: [OurAirports](https://ourairports.com) (Public Domain).
- Map: [Natural Earth](https://www.naturalearthdata.com) via world-atlas. Flags on Windows: Twemoji (CC-BY 4.0).
- Type: Fraunces, Inter, IBM Plex Mono.

Propagation hints are rules of thumb, not a MUF model. Flight and airport data are for hobbyist use only — not for aviation navigation. Radio monitoring laws differ by country; listeners are responsible for complying with local regulations.

## License

MIT for the code. Data belongs to its sources above.
