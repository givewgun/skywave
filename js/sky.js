/* Skywave · sky.js
   The sky above the map: where the sun is, where night falls, how far a signal
   travels, and which shortwave bands are likely to carry right now. */
(function () {
  'use strict';
  const RAD = Math.PI / 180, DEG = 180 / Math.PI;

  /** Subsolar point (lat, lon in degrees) for a Date. Low-precision NOAA-style formula, ~0.1° accuracy. */
  function subsolar(date = new Date()) {
    const d = date.getTime() / 86400000 + 2440587.5 - 2451545.0;
    const g = (357.529 + 0.98560028 * d) * RAD;
    const q = 280.459 + 0.98564736 * d;
    const L = (q + 1.915 * Math.sin(g) + 0.020 * Math.sin(2 * g)) * RAD;
    const e = (23.439 - 0.00000036 * d) * RAD;
    const ra = Math.atan2(Math.cos(e) * Math.sin(L), Math.cos(L)) * DEG;
    const dec = Math.asin(Math.sin(e) * Math.sin(L)) * DEG;
    const gmst = (18.697374558 + 24.06570982441908 * d) % 24;
    let lon = ra - gmst * 15;
    lon = ((lon + 540) % 360) - 180;
    return { lat: dec, lon };
  }

  /** Sun elevation in degrees at (lat, lon) given the subsolar point. */
  function elevation(lat, lon, sun) {
    const p = lat * RAD, d = sun.lat * RAD, h = (lon - sun.lon) * RAD;
    return Math.asin(Math.max(-1, Math.min(1, Math.sin(p) * Math.sin(d) + Math.cos(p) * Math.cos(d) * Math.cos(h)))) * DEG;
  }

  /** Great-circle distance in km. */
  function distance(a, b) {
    const p1 = a[0] * RAD, p2 = b[0] * RAD, dp = p2 - p1, dl = (b[1] - a[1]) * RAD;
    const x = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
    return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(x)));
  }

  /** n+1 points along the great circle from a to b, as [lat, lon]. */
  function greatCircle(a, b, n = 64) {
    const p1 = a[0] * RAD, l1 = a[1] * RAD, p2 = b[0] * RAD, l2 = b[1] * RAD;
    const d = distance(a, b) / 6371;
    if (d < 1e-6) return [a, b];
    if (Math.PI - d < 1e-4) return greatCircle(a, [b[0] + 0.01, b[1] + 0.01], n); // antipodes: path undefined, nudge
    const pts = [];
    for (let i = 0; i <= n; i++) {
      const f = i / n;
      const A = Math.sin((1 - f) * d) / Math.sin(d), B = Math.sin(f * d) / Math.sin(d);
      const x = A * Math.cos(p1) * Math.cos(l1) + B * Math.cos(p2) * Math.cos(l2);
      const y = A * Math.cos(p1) * Math.sin(l1) + B * Math.cos(p2) * Math.sin(l2);
      const z = A * Math.sin(p1) + B * Math.sin(p2);
      pts.push([Math.atan2(z, Math.hypot(x, y)) * DEG, Math.atan2(y, x) * DEG]);
    }
    return pts;
  }

  /** Fraction (0..1) of a path that lies in darkness (sun below -6°, civil dusk). */
  function darkFraction(a, b, sun) {
    const pts = greatCircle(a, b, 24);
    return pts.filter(([la, lo]) => elevation(la, lo, sun) < -6).length / pts.length;
  }

  const BANDS = [
    { id: 'LW', lo: 148, hi: 285, m: 'LW' },
    { id: 'MW', lo: 520, hi: 1711, m: 'MW' },
    { id: '120m', lo: 2300, hi: 2500 }, { id: '90m', lo: 3200, hi: 3400 },
    { id: '75m', lo: 3900, hi: 4050 }, { id: '60m', lo: 4750, hi: 5100 },
    { id: '49m', lo: 5800, hi: 6300 }, { id: '41m', lo: 7200, hi: 7600 },
    { id: '31m', lo: 9300, hi: 9950 }, { id: '25m', lo: 11550, hi: 12160 },
    { id: '22m', lo: 13550, hi: 13900 }, { id: '19m', lo: 15000, hi: 15850 },
    { id: '16m', lo: 17450, hi: 17950 }, { id: '15m', lo: 18850, hi: 19050 },
    { id: '13m', lo: 21400, hi: 21900 }, { id: '11m', lo: 25600, hi: 26150 },
  ];
  const bandOf = (khz) => BANDS.find((b) => khz >= b.lo && khz <= b.hi) || null;

  /** Rough "where would this frequency land" score 0..1 for a path. Rule of thumb, not a MUF model:
      night paths want 5-10 MHz, daylight paths want 11-19 MHz, long daylight paths go higher. */
  function pathScore(khz, km, dark) {
    if (khz < 1800) return dark > 0.6 ? Math.max(0, 1 - km / 2500) : km < 150 ? 0.7 : 0.02; // MW groundwave / night skywave
    const ideal = (15000 - 8000 * dark) * (km > 6000 && dark < 0.5 ? 1.15 : 1) * (km < 1200 ? 0.55 : 1);
    const x = Math.log(khz / ideal);
    return Math.exp(-(x * x) / 0.16);
  }

  /** Bands worth trying for a sky condition at one place. */
  function bandAdvice(sunElev) {
    if (sunElev > 6) return { mood: 'day', text: 'Daylight overhead — the high bands carry far.', bands: ['19m', '16m', '13m', '25m'] };
    if (sunElev > -8) return { mood: 'grey', text: 'Greyline. Signals slide along the dusk line — best DX hour.', bands: ['31m', '25m', '41m', '49m'] };
    return { mood: 'night', text: 'Night sky — low bands wake up, tropical stations drift in.', bands: ['49m', '41m', '31m', '60m', '90m'] };
  }

  window.Sky = { subsolar, elevation, distance, greatCircle, darkFraction, BANDS, bandOf, pathScore, bandAdvice };
})();
