# Skywave PWA

## What is cached
- **App shell (precached on install):** `/`, `/index.html`, `/manifest.webmanifest`, `/icons/icon-192.png`.
- **Static assets (stale-while-revalidate):** same-origin `/js/`, `/css/`, `/data/`, and `/icons/`, keyed by the full URL including `?v=<commit8>`.
- **Navigations:** network-first with a 4 s timeout, falling back to cached `/index.html` offline.
- **Never intercepted:** cross-origin requests (radio streams, Radio Browser, UberSDR, fonts, CDNs), WebSockets, `/api/*`, `Range` requests, and non-GET requests.

## How updates propagate
- Each deploy stamps local asset URLs in `dist/index.html` with `?v=<commit8>` (`build.sh`).
- Because navigations are network-first, online visits fetch the new `index.html`, refresh the cached shell, request the new `?v=` URLs, and prune older `?v=` entries for the same pathname.
- Changing `sw.js` triggers an automatic update with `skipWaiting()` + `clients.claim()`; bumping `CACHE_VERSION` purges previous caches on activate.

## How to test
1. Run `cd tools && npm install && node make-icons.mjs` to generate PNG icons in `icons/`.
2. Serve the site over `localhost` or HTTPS (`file://` skips service worker registration).
3. Open **Chrome DevTools → Application**:
   - **Manifest:** verify name, icons (192, 512, maskable), and no installability warnings.
   - **Service Workers:** confirm `sw.js` is activated and running; test **Update on reload**.
   - **Cache Storage:** inspect `skywave-v1` entries and verify old `?v=` assets are pruned.
   - Toggle **Offline** and reload — the shell, map, and snapshots load; live streams stay network-only.
4. Click the address-bar install icon to verify standalone launch.

## iOS caveats
- Install via Safari **Share → Add to Home Screen** (Safari does not show an automatic install banner).
- iOS suspends web audio and WebSockets shortly after a standalone PWA is backgrounded or the screen locks, so broadcast streams and live UberSDR audio may stop until the app returns to the foreground.
