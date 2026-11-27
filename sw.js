// Skywave Service Worker
//
// Caching strategy:
// - Install: precache the unversioned app shell (/, /index.html, /manifest.webmanifest,
//   /icons/icon-192.png) and skipWaiting(). Versioned assets (?v=<commit8>) are NOT
//   precached because their query string changes on every deploy.
// - Activate: delete caches from older CACHE_VERSIONs and clients.claim().
// - Fetch (GET, same-origin only; never intercepts cross-origin streams/APIs/CDNs/fonts,
//   WebSockets, /api/*, Range requests, or non-GET):
//   1. Navigations (mode === 'navigate'): network-first with a 4 s timeout, falling back
//      to cached /index.html when offline or slow. Successful responses refresh the cached
//      /index.html so offline launches track the latest ?v= asset references.
//   2. Same-origin /js/, /css/, /data/, /icons/ (and /manifest.webmanifest):
//      stale-while-revalidate keyed by the FULL URL including ?v=. When a newly fetched
//      asset is cached, older cached entries for the same pathname with a different ?v=
//      query string are pruned.
//   3. Failures in the Cache API always fall back to the live network so playback and
//      normal browsing are never broken.

const CACHE_VERSION = 'v1';
const CACHE_NAME = `skywave-${CACHE_VERSION}`;
const NAV_TIMEOUT_MS = 4000;

const APP_SHELL = [
  '/',
  '/index.html',
  '/manifest.webmanifest',
  '/icons/icon-192.png',
];

const ASSET_PREFIXES = ['/js/', '/css/', '/data/', '/icons/'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) =>
        Promise.all(APP_SHELL.map((url) => cache.add(url).catch(() => {})))
      )
      .catch(() => {})
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== CACHE_NAME)
            .map((key) => caches.delete(key))
        )
      )
      .catch(() => {})
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;

  // Only handle same-origin GET requests without Range or Upgrade headers.
  if (request.method !== 'GET') return;
  if (request.headers.has('range') || request.headers.has('upgrade')) return;

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') return;
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;

  if (request.mode === 'navigate') {
    event.respondWith(handleNavigate(request, event));
    return;
  }

  if (
    ASSET_PREFIXES.some((prefix) => url.pathname.startsWith(prefix)) ||
    url.pathname === '/manifest.webmanifest'
  ) {
    event.respondWith(handleAsset(request, url, event));
  }
});

function handleNavigate(request, event) {
  let timer;
  let cacheUpdate = Promise.resolve();

  const networkPromise = fetch(request).then((response) => {
    if (response && response.ok && response.type === 'basic') {
      const copy = response.clone();
      cacheUpdate = caches
        .open(CACHE_NAME)
        .then((cache) => cache.put('/index.html', copy))
        .catch(() => {});
    }
    return response;
  });

  // Keep the worker alive until network + cache refresh finish, even if the timeout wins.
  event.waitUntil(networkPromise.then(() => cacheUpdate, () => {}));

  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('Navigation timeout')), NAV_TIMEOUT_MS);
  });

  return Promise.race([networkPromise, timeoutPromise]).then(
    (response) => {
      clearTimeout(timer);
      return response;
    },
    async () => {
      clearTimeout(timer);
      try {
        const cached = await caches.match('/index.html');
        if (cached) return cached;
      } catch {
        // Cache unavailable; fall back to network.
      }
      return networkPromise;
    }
  );
}

function handleAsset(request, url, event) {
  let cacheUpdate = Promise.resolve();

  const networkPromise = fetch(request).then((response) => {
    if (response && response.ok && response.type === 'basic') {
      const copy = response.clone();
      cacheUpdate = caches
        .open(CACHE_NAME)
        .then((cache) =>
          cache.put(request, copy).then(() => pruneOldVersions(cache, url))
        )
        .catch(() => {});
    }
    return response;
  });

  event.waitUntil(networkPromise.then(() => cacheUpdate, () => {}));

  return caches
    .open(CACHE_NAME)
    .then((cache) => cache.match(request))
    .then((cached) => cached || networkPromise)
    .catch(() => networkPromise);
}

async function pruneOldVersions(cache, currentUrl) {
  const keys = await cache.keys();
  await Promise.all(
    keys.map((req) => {
      try {
        const cachedUrl = new URL(req.url);
        if (
          cachedUrl.origin === currentUrl.origin &&
          cachedUrl.pathname === currentUrl.pathname &&
          cachedUrl.search !== currentUrl.search
        ) {
          return cache.delete(req);
        }
      } catch {
        // Ignore malformed keys.
      }
      return undefined;
    })
  );
}
