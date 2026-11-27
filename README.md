# Skywave — a night atlas of world radio

Listen to radio from every country, and to **real shortwave** through public software-defined receivers around the world — on a live map that shows where the sun has set.

**▶ [skywave-7do.pages.dev](https://skywave-7do.pages.dev)**

![Skywave in shortwave mode: world map with the greyline, transmitters on air, a signal path from Kashgar to Europe, and the tuning dial on the 31 m band](docs/screenshot.jpg)

## What it does

**Broadcast** — 50,000+ internet stations from the community [Radio Browser](https://www.radio-browser.info) directory. Click a country, sort by most loved, most played or trending, filter by genre, or search the whole world. A *World Service desk* puts the big international broadcasters one click away.

**Shortwave** — every transmission on the air *right now*, from the [EiBi](http://www.eibispace.de) schedule (≈9,000 entries per season, with real transmitter sites). Pick one and Skywave:

- draws the signal path from the transmitter to its target, with ionospheric hops, and a second path to you;
- estimates whether it can reach you, from distance, frequency and how much of the path lies in darkness;
- suggests live [KiwiSDR](http://kiwisdr.com/public/) receivers near the target area (and one near you) and opens them **already tuned** to the right frequency and mode — or the [Twente WebSDR](http://websdr.ewi.utwente.nl:8901/).

**Logbook** — favourites and every station you stayed with for 30 seconds or more, exportable as CSV. Stored only in your browser.

### Details that matter

- **Live greyline.** The day/night terminator and twilight band are computed per pixel every minute. The sky chip in the header reads the sun at your location and names the bands likely to be open.
- **A dial that sounds like one.** Dragging the dial plays synthesized band noise with slow fading, and a heterodyne whistle falls to zero-beat as you land on a carrier. Static also fills the gap while a stream buffers.
- **Drift** (`D`) follows the night: it favours countries where it is dark right now.
- **Ether** knob adds a quiet shortwave bed under clean streams; **Vintage** narrows the audio to AM bandwidth with a touch of tube warmth (on streams that allow audio processing).
- Shareable links: `#c=JP` (a country), `#s=<station id>`, `#sw=9410` (a frequency).

### Keys

`Space` play/stop · `←` `→` move along the dial · `D` drift · `F` favourite · `/` search · `1` `2` `3` switch rooms · `+` `−` `0` zoom · `?` help

## Run it locally

No build step. Either open `index.html` straight from disk, or serve the folder:

```sh
npx http-server -p 8080
```

Running over plain `http://` (or `file://`) unlocks two things HTTPS forbids: KiwiSDR receivers open **inside** the page instead of a new tab, and http-only streams play directly.

## Refresh the data

`data/` holds the shortwave schedule, a receiver snapshot, the map and directory counts as plain scripts. EiBi publishes a new schedule each season (late March and late October).

```sh
cd tools
npm install
node build-data.mjs        # or: node build-data.mjs a27
```

A GitHub Action (`.github/workflows/refresh-data.yml`) rebuilds `data/` every Monday and commits any change. Add `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` repository secrets to have it redeploy as well.

## Hosting

Hosted on Cloudflare Pages. `functions/api/kiwi.js` relays the live KiwiSDR list (published on a plain-http host) as cached JSON so the HTTPS site stays current.

```sh
mkdir dist && cp -r index.html css js data _headers dist/
npx wrangler pages deploy dist --project-name skywave
```

## Layout

```
index.html            page shell
css/skywave.css       ink, paper and phosphor
js/sky.js             sun position, terminator, great circles, propagation rules of thumb
js/audio.js           Ether (static synth) and Player (CORS → plain fallback, hls.js on demand)
js/app.js             map, dial, Broadcast / Shortwave / Logbook
functions/api/kiwi.js Cloudflare Pages Function
tools/                data builder
```

## Credits

- Station directory: [Radio Browser](https://www.radio-browser.info), a free community database.
- Shortwave schedule and transmitter sites: [EiBi](http://www.eibispace.de).
- Receivers: the [KiwiSDR public list](http://kiwisdr.com/public/) via rx.linkfanel.net, and the [University of Twente WebSDR](http://websdr.ewi.utwente.nl:8901/). Please be a good guest: receivers have a few listener slots each.
- Map: [Natural Earth](https://www.naturalearthdata.com) via world-atlas. Flags on Windows: Twemoji (CC-BY 4.0).
- Type: Fraunces, Inter, IBM Plex Mono.

Propagation hints are rules of thumb, not a MUF model. Station availability depends on the stations themselves.

## License

MIT for the code. Data belongs to its sources above.
