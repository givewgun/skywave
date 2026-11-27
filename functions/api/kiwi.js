// Cloudflare Pages Function: GET /api/kiwi
// The public KiwiSDR list lives on a plain-http host, which an HTTPS page cannot fetch.
// This relays it as compact JSON rows, cached at the edge for 10 minutes.
// Row: [name, url, lat, lon, location, users, users_max, snr, antenna]

const SOURCE = 'http://rx.linkfanel.net/kiwisdr_com.js';
const TTL = 600;

export async function onRequestGet({ request, waitUntil }) {
  const cache = caches.default;
  const key = new Request(new URL('/api/kiwi', request.url).toString());
  const hit = await cache.match(key);
  if (hit) return hit;

  let rows;
  try {
    const r = await fetch(SOURCE, { headers: { 'User-Agent': 'SkywaveAtlas/1.0 (+https://github.com)' }, cf: { cacheTtl: TTL } });
    if (!r.ok) throw new Error('upstream ' + r.status);
    const js = await r.text();
    const list = JSON.parse(js.slice(js.indexOf('['), js.lastIndexOf(']') + 1).replace(/,\s*([\]}])/g, '$1'));
    rows = list
      .filter((k) => k.offline === 'no' && k.status === 'active' && /^https?:\/\/[^\s"'<>]+$/i.test(k.url || ''))
      .map((k) => {
        const g = (k.gps || '').match(/\(\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*\)/);
        if (!g) return null;
        return [String(k.name || '').replace(/\s+/g, ' ').trim().slice(0, 90), k.url.replace(/\/$/, ''), +(+g[1]).toFixed(3), +(+g[2]).toFixed(3),
          String(k.loc || '').slice(0, 60), +k.users || 0, +k.users_max || 4, +String(k.snr || '0').split(',')[0] || 0, String(k.antenna || '').slice(0, 70)];
      })
      .filter(Boolean);
  } catch (e) {
    return new Response(JSON.stringify({ error: 'receiver list unavailable' }), { status: 502, headers: { 'content-type': 'application/json' } });
  }

  const res = new Response(JSON.stringify(rows), {
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': `public, max-age=${TTL}` },
  });
  waitUntil(cache.put(key, res.clone()));
  return res;
}
