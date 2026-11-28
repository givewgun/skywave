/**
 * Skywave · /api/flights — same-origin ADS-B proxy for the Aviation room.
 *
 * Purpose:
 *   Fetches live aircraft positions within a radius around (lat, lon) and
 *   returns a compact JSON payload so the browser never needs cross-origin
 *   CORS access to upstream community ADS-B aggregators. Same-origin only
 *   (no Access-Control-Allow-Origin headers are emitted).
 *
 * Upstream terms & attribution (displayed in the Aviation room footer):
 *   1. Primary: adsb.lol (https://adsb.lol) — Open Database License (ODbL 1.0);
 *      requires attribution to adsb.lol.
 *   2. Fallback: adsb.fi (https://adsb.fi) — personal, non-commercial use only;
 *      requires citing adsb.fi with a direct link to https://adsb.fi. Strict
 *      1 req/s rate limit; repeated 4xx/5xx bursts can trigger temporary IP bans.
 *
 * Caching strategy:
 *   - Incoming (lat, lon) are snapped to a 0.25° grid; upstream radius is
 *     rounded up to 25 nm buckets and padded by +25 nm (capped at 250 nm) so
 *     snapping never clips aircraft near the edge of zoomed-in views.
 *   - Responses are stored in Cloudflare's per-PoP `caches.default` under a
 *     canonical synthetic URL (`https://cache.skywave.internal/flights/v1/...`)
 *     with `Cache-Control: public, max-age=10` (10 s edge TTL).
 *   - Browser responses receive `Cache-Control: public, max-age=5`.
 *   - Errors (400 / 503) receive `Cache-Control: no-store` and are never cached.
 */

const USER_AGENT =
  'Skywave/1.0 (+https://skywave.givewgun.com; non-commercial radio atlas)';
const UPSTREAM_TIMEOUT_MS = 3000;
const MAX_STALE_POS_SEC = 60;
const MAX_AIRCRAFT = 600;
const EDGE_TTL_SEC = 10;
const BROWSER_TTL_SEC = 5;

const UPSTREAMS = [
  {
    name: 'adsb.lol',
    url: (lat, lon, dist) =>
      `https://api.adsb.lol/v2/lat/${lat}/lon/${lon}/dist/${dist}`,
  },
  {
    name: 'adsb.fi',
    url: (lat, lon, dist) =>
      `https://opendata.adsb.fi/api/v2/lat/${lat}/lon/${lon}/dist/${dist}`,
  },
];

function jsonResponse(body, status, cacheControl, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': cacheControl,
      ...extraHeaders,
    },
  });
}

function parseNumberParam(params, name) {
  const raw = params.get(name);
  if (raw == null || raw.trim() === '') return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : NaN;
}

function snapQuarter(v) {
  const q = Math.round(v * 4) / 4;
  return q === 0 ? 0 : q; // avoid -0
}

function roundDp(n, dp) {
  const f = 10 ** dp;
  return Math.round(n * f) / f;
}

function normalizeAircraft(rawList, centerLat, centerLon) {
  const valid = [];
  const cosLat = Math.cos((centerLat * Math.PI) / 180);

  for (const a of rawList) {
    if (!a || typeof a !== 'object') continue;
    const lat = a.lat;
    const lon = a.lon;
    if (
      typeof lat !== 'number' ||
      typeof lon !== 'number' ||
      !Number.isFinite(lat) ||
      !Number.isFinite(lon)
    ) {
      continue;
    }
    if (typeof a.seen_pos === 'number' && a.seen_pos > MAX_STALE_POS_SEC) {
      continue;
    }

    const hex = typeof a.hex === 'string' ? a.hex.trim() : '';
    const flight = typeof a.flight === 'string' ? a.flight.trim() : '';
    const type = typeof a.t === 'string' ? a.t.trim() : '';
    const reg = typeof a.r === 'string' ? a.r.trim() : '';

    let alt = null;
    if (a.alt_baro === 'ground') {
      alt = 'G';
    } else if (typeof a.alt_baro === 'number' && Number.isFinite(a.alt_baro)) {
      alt = Math.round(a.alt_baro);
    }

    const gs =
      typeof a.gs === 'number' && Number.isFinite(a.gs)
        ? Math.round(a.gs)
        : null;
    const track =
      typeof a.track === 'number' && Number.isFinite(a.track)
        ? ((Math.round(a.track) % 360) + 360) % 360
        : null;
    const vs =
      typeof a.baro_rate === 'number' && Number.isFinite(a.baro_rate)
        ? Math.round(a.baro_rate)
        : null;
    const squawk =
      typeof a.squawk === 'string' && a.squawk.trim() !== ''
        ? a.squawk.trim()
        : null;
    const cat =
      typeof a.category === 'string' && a.category.trim() !== ''
        ? a.category.trim()
        : null;

    const dLat = lat - centerLat;
    let dLon = lon - centerLon;
    if (dLon > 180) dLon -= 360;
    else if (dLon < -180) dLon += 360;
    const d2 = dLat * dLat + dLon * cosLat * (dLon * cosLat);

    valid.push({
      d2,
      row: [
        hex,
        flight,
        type,
        reg,
        roundDp(lat, 4),
        roundDp(lon, 4),
        alt,
        gs,
        track,
        vs,
        squawk,
        cat,
      ],
    });
  }

  if (valid.length > MAX_AIRCRAFT) {
    valid.sort((a, b) => a.d2 - b.d2);
    valid.length = MAX_AIRCRAFT;
  }

  return valid.map((item) => item.row);
}

async function fetchUpstream(upstream, latQ, lonQ, distQ) {
  const res = await fetch(upstream.url(latQ, lonQ, distQ), {
    method: 'GET',
    headers: {
      'User-Agent': USER_AGENT,
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
  });
  if (!res.ok) {
    await res.body?.cancel().catch(() => {}); // free the connection before failing over
    throw new Error(`${upstream.name} HTTP ${res.status}`);
  }
  const data = await res.json();
  // readsb v2 (adsb.lol) uses `ac`; adsb.fi v2 `/api/v2/lat/...` uses `aircraft`.
  const list = Array.isArray(data?.ac)
    ? data.ac
    : Array.isArray(data?.aircraft)
      ? data.aircraft
      : null;
  if (!list) {
    throw new Error(`${upstream.name} malformed payload`);
  }
  return list;
}

export async function onRequestGet({ request, waitUntil }) {
  const url = new URL(request.url);
  const params = url.searchParams;

  const lat = parseNumberParam(params, 'lat');
  const lon = parseNumberParam(params, 'lon');
  if (
    lat === null ||
    lon === null ||
    Number.isNaN(lat) ||
    Number.isNaN(lon) ||
    Math.abs(lat) > 90 ||
    Math.abs(lon) > 180
  ) {
    return jsonResponse(
      { error: 'invalid lat or lon (required numbers, |lat|<=90, |lon|<=180)' },
      400,
      'no-store'
    );
  }

  const rawDist = parseNumberParam(params, 'dist');
  if (Number.isNaN(rawDist)) {
    return jsonResponse(
      { error: 'invalid dist (must be a number in nautical miles)' },
      400,
      'no-store'
    );
  }
  const dist = Math.max(5, Math.min(250, rawDist === null ? 100 : rawDist));

  const latQ = snapQuarter(lat);
  const lonQ = snapQuarter(lon);
  const distQ = Math.min(250, Math.ceil(dist / 25) * 25 + 25);

  const cache = typeof caches !== 'undefined' ? caches.default : null;
  const cacheKey = new Request(
    `https://cache.skywave.internal/flights/v1/${latQ.toFixed(2)}/${lonQ.toFixed(2)}/${distQ}`,
    { method: 'GET' }
  );

  if (cache) {
    try {
      const cached = await cache.match(cacheKey);
      if (cached) {
        return new Response(cached.body, {
          status: 200,
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': `public, max-age=${BROWSER_TTL_SEC}`,
          },
        });
      }
    } catch {
      // Cache lookup failed; fall through to live upstream fetch.
    }
  }

  let payload = null;
  for (const upstream of UPSTREAMS) {
    try {
      const rawList = await fetchUpstream(upstream, latQ, lonQ, distQ);
      payload = {
        t: Date.now(),
        src: upstream.name,
        ac: normalizeAircraft(rawList, latQ, lonQ),
      };
      break;
    } catch {
      // Try next upstream.
    }
  }

  if (!payload) {
    return jsonResponse({ error: 'flights unavailable' }, 503, 'no-store');
  }

  const bodyStr = JSON.stringify(payload);

  if (cache) {
    const toCache = new Response(bodyStr, {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': `public, max-age=${EDGE_TTL_SEC}`,
      },
    });
    const putPromise = cache.put(cacheKey, toCache).catch(() => {});
    if (typeof waitUntil === 'function') {
      waitUntil(putPromise);
    } else {
      await putPromise;
    }
  }

  return new Response(bodyStr, {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': `public, max-age=${BROWSER_TTL_SEC}`,
    },
  });
}
