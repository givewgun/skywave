// Skywave data builder.
// Downloads the EiBi shortwave schedule, the public KiwiSDR receiver list and
// Natural Earth country shapes, and writes them as small classic <script> files
// in ../data so the app works straight from file:// with no server.
//
//   node tools/build-data.mjs            # current season, auto-detected
//   node tools/build-data.mjs b26        # force a season
//
// Needs Node 18+ (global fetch). World shapes come from the world-atlas and
// world-countries npm packages: run `npm i` in tools/ once.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.join(here, '..', 'data');
const require = createRequire(import.meta.url);
fs.mkdirSync(out, { recursive: true });

const codes = JSON.parse(fs.readFileSync(path.join(here, 'codes.json'), 'utf8'));

// ---------- season ----------
function currentSeason(d = new Date()) {
  // A season: last Sunday of March -> last Sunday of October. B: the rest.
  const y = d.getUTCFullYear();
  const lastSun = (m) => { const t = new Date(Date.UTC(y, m + 1, 0)); t.setUTCDate(t.getUTCDate() - t.getUTCDay()); return t; };
  const aStart = lastSun(2), bStart = lastSun(9);
  const yy = (n) => String(n % 100).padStart(2, '0');
  if (d < aStart) return 'b' + yy(y - 1);
  if (d < bStart) return 'a' + yy(y);
  return 'b' + yy(y);
}
const season = (process.argv[2] || currentSeason()).toLowerCase();

async function get(url, enc = 'utf8') {
  const r = await fetch(url, { headers: { 'User-Agent': 'SkywaveAtlas/1.0 (data builder)' } });
  if (!r.ok) throw new Error(`${url} -> HTTP ${r.status}`);
  const buf = Buffer.from(await r.arrayBuffer());
  return buf.toString(enc);
}

// ---------- README: languages, countries, transmitter sites ----------
function parseReadme(txt) {
  const lines = txt.split(/\r?\n/);
  const idx = (re) => lines.findIndex((l, i) => i > 200 && re.test(l));
  const iLang = lines.findIndex((l, i) => i > 150 && /^\s+I\) Language codes/.test(l));
  const iCty = idx(/^\s+II\) Country codes/);
  const iTgt = idx(/^\s+III\) Target-area codes/);
  const iSite = idx(/^\s+IV\) Transmitter site codes/);

  const langs = {};
  for (const l of lines.slice(iLang + 1, iCty)) {
    const m = l.match(/^\s{3}(-?[A-Za-z0-9]{1,4})\s{2,}([^:\[(]+)/);
    if (m) langs[m[1]] = m[2].trim().replace(/[,.]$/, '');
  }
  const countries = {};
  for (const l of lines.slice(iCty + 1, iTgt)) {
    const m = l.match(/^\s{3}([A-Z]{1,3})\s{2,}(.+?)\s*$/);
    if (m) countries[m[1]] = m[2].replace(/\s*\(.*$/, '').trim();
  }

  // Coordinates look like 34N32-69E20 or 26S07'40"-28E12'20"
  const coordRe = /(\d{1,2})([NS])(\d{2})(?:'(\d{2})")?-(\d{1,3})([EW])(\d{2})(?:'(\d{2})")?/;
  const toDeg = (d, m, s, h) => { const v = +d + +m / 60 + (+s || 0) / 3600; return (h === 'S' || h === 'W') ? -v : v; };
  const sites = {}; // { ITU: { _: [lat,lon], code: [lat,lon,name] } }
  let cur = null;
  for (const l of lines.slice(iSite + 1)) {
    let m = l.match(/^\s{3}([A-Z]{1,3}):\s*(.*)$/);
    let body;
    if (m) { cur = m[1]; sites[cur] = sites[cur] || {}; body = m[2]; }
    else if (cur && /^\s{6,}\S/.test(l)) body = l.trim();
    else { if (l.trim() === '') continue; else continue; }
    const c = body.match(coordRe);
    if (!c) continue;
    const lat = +toDeg(c[1], c[3], c[4], c[2]).toFixed(2);
    const lon = +toDeg(c[5], c[7], c[8], c[6]).toFixed(2);
    const sm = body.match(/^([a-zA-Z0-9]{1,3})-(.+)/);
    if (sm && !/^\d/.test(sm[2])) {
      const name = sm[2].slice(0, sm[2].search(coordRe)).replace(/[\s,;:]+$/, '').trim();
      sites[cur][sm[1]] = [lat, lon, name];
      if (!sites[cur]._) sites[cur]._ = [lat, lon, name];
    } else {
      const name = body.slice(0, body.search(coordRe)).replace(/[\s,;:]+$/, '').trim();
      sites[cur]._ = [lat, lon, name]; // undesignated main site wins
      sites[cur]._main = true;
    }
  }
  return { langs, countries, sites };
}

// ---------- schedule ----------
const DAY = { mo: 0, tu: 1, we: 2, th: 3, fr: 4, sa: 5, su: 6 };
const MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
// Returns { mask, date } — mask: bit0 = Monday; date: 'MMDD' for one-off broadcasts like "22Nov".
function parseDays(s) {
  s = (s || '').trim();
  if (!s) return { mask: 127 };
  if (/^[1-7]+$/.test(s)) { let m = 0; for (const ch of s) m |= 1 << (+ch - 1); return { mask: m }; }
  const d = s.match(/^(\d{1,2})([A-Za-z]{3})$/);
  if (d && MON[d[2].toLowerCase()]) return { mask: 127, date: String(MON[d[2].toLowerCase()]).padStart(2, '0') + d[1].padStart(2, '0') };
  const nth = s.match(/^\d\.(Mo|Tu|We|Th|Fr|Sa|Su)$/i); // "1.Sa" = first Saturday of the month: keep the weekday
  if (nth) return { mask: 1 << DAY[nth[1].toLowerCase()] };
  let mask = 0;
  for (const tok of s.toLowerCase().split(/[,/]/).map((p) => p.trim())) {
    const r = tok.match(/^(mo|tu|we|th|fr|sa|su)-(mo|tu|we|th|fr|sa|su)$/);
    if (r) { for (let i = DAY[r[1]]; ; i = (i + 1) % 7) { mask |= 1 << i; if (i === DAY[r[2]]) break; } continue; }
    if (/^((mo|tu|we|th|fr|sa|su))+$/.test(tok)) { for (const p of tok.match(/../g)) mask |= 1 << DAY[p]; continue; }
    return { mask: 127 }; // irr, alt, USB, Last7…: possibly any day
  }
  return { mask: mask || 127 };
}
// EiBi start/stop columns are DDMM; "[MMYY]" is a last-logged note, not a date. Output MMDD or ''.
const ddmm = (s) => { s = (s || '').trim(); return /^\d{4}$/.test(s) ? s.slice(2) + s.slice(0, 2) : ''; };
const toMin = (hhmm) => +hhmm.slice(0, 2) * 60 + +hhmm.slice(2, 4);

function parseSchedule(csv, readme) {
  const rows = csv.split(/\r?\n/).slice(1).filter(Boolean).map((l) => l.split(';'));
  const out = [];
  for (const r of rows) {
    const [khz, time, days, itu, station, lng, target, remarks, , start, stop] = r;
    const f = parseFloat(khz);
    if (!(f >= 148) || !/^\d{4}-\d{4}$/.test(time)) continue;
    // Transmitter: "/ABC-s" relayed abroad, "s" home site, "/ABC" abroad default.
    let txc = itu, site = '';
    const rm = (remarks || '').trim();
    let m = rm.match(/^\/([A-Z]{1,3})(?:-([a-zA-Z0-9]{1,3}))?/);
    if (m) { txc = m[1]; site = m[2] || ''; }
    else if (/^[a-zA-Z0-9]{1,3}$/.test(rm)) site = rm;
    const s = readme.sites[txc] || {};
    let ll = (site && s[site]) || s._ || null;
    if (!ll && codes.itu[txc] && codes.itu[txc][0] !== '') ll = [codes.itu[txc][1], codes.itu[txc][2], ''];
    const [a, b] = time.split('-');
    const dd = parseDays(days);
    out.push([
      f, toMin(a), toMin(b), dd.mask, itu, station.trim(), (lng || '').trim(), (target || '').trim(),
      ll ? ll[0] : null, ll ? ll[1] : null, ll ? (ll[2] || '') : '', txc,
      dd.date || ddmm(start), dd.date || ddmm(stop),
    ]);
  }
  return out;
}

// ---------- KiwiSDR ----------
function parseKiwi(js) {
  const start = js.indexOf('['), end = js.lastIndexOf(']');
  const list = JSON.parse(js.slice(start, end + 1).replace(/,\s*([\]}])/g, '$1'));
  return list
    .filter((k) => k.offline === 'no' && k.status === 'active' && k.gps && /^https?:\/\/[^\s"'<>]+$/i.test(k.url || ''))
    .map((k) => {
      const g = k.gps.match(/\(\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*\)/);
      if (!g) return null;
      const snr = (k.snr || '').split(',').map(Number);
      return [k.name.replace(/\s+/g, ' ').trim().slice(0, 90), k.url.replace(/\/$/, ''), +(+g[1]).toFixed(3), +(+g[2]).toFixed(3),
        (k.loc || '').trim().slice(0, 60), +k.users || 0, +k.users_max || 4, snr[0] || 0, (k.antenna || '').trim().slice(0, 70)];
    })
    .filter(Boolean);
}

// ---------- World map ----------
function buildWorld() {
  const topo = require('world-atlas/countries-110m.json');
  const { feature } = require('topojson-client');
  const wc = require('world-countries');
  const byNum = Object.fromEntries(wc.map((c) => [c.ccn3, c]));
  const W = 1000, LAT0 = 84, LAT1 = -58, H = ((LAT0 - LAT1) / 360) * W;
  const px = (lon) => ((lon + 180) / 360) * W, py = (lat) => ((LAT0 - lat) / 360) * W;
  const fc = feature(topo, topo.objects.countries);
  const shapes = [];
  for (const f of fc.features) {
    if (f.id === '010') continue; // Antarctica: cropped out of the atlas
    const polys = f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates;
    let d = '';
    for (const poly of polys) for (const ring of poly) {
      let prev = null;
      ring.forEach(([lon, lat], i) => {
        const y = Math.min(Math.max(py(lat), -2), H + 2);
        const cmd = i === 0 || (prev !== null && Math.abs(lon - prev) > 180) ? 'M' : 'L';
        d += cmd + px(lon).toFixed(1) + ' ' + y.toFixed(1);
        prev = lon;
      });
      d += 'Z';
    }
    const c = byNum[f.id];
    shapes.push([c ? c.cca2 : '', f.properties.name, d.replace(/\.0(?=[ MLZ])/g, '')]);
  }
  const countries = wc.filter((c) => c.cca2 && c.latlng)
    .map((c) => [c.cca2, c.name.common, c.flag || '', +c.latlng[0].toFixed(1), +c.latlng[1].toFixed(1), c.region || '']);
  return { W, H: +H.toFixed(1), LAT0, LAT1, shapes, countries };
}

// ---------- write ----------
const write = (file, name, data) => {
  const s = `// generated by tools/build-data.mjs on ${new Date().toISOString()}\nwindow.${name} = ${JSON.stringify(data)};\n`;
  fs.writeFileSync(path.join(out, file), s);
  console.log(`${file.padEnd(12)} ${(s.length / 1024).toFixed(0).padStart(5)} KB`);
};

const readmeTxt = await get('http://www.eibispace.de/dx/README.TXT', 'latin1');
const readme = parseReadme(readmeTxt);
const csv = await get(`http://www.eibispace.de/dx/sked-${season}.csv`, 'latin1');
const sched = parseSchedule(csv, readme);
const seasonEnd = (() => {
  // Season ends on the last Sunday of March (b) or October (a) of the following/same year.
  const yy = 2000 + +season.slice(1);
  const y = season[0] === 'b' ? yy + 1 : yy, m = season[0] === 'b' ? 2 : 9;
  const t = new Date(Date.UTC(y, m + 1, 0)); t.setUTCDate(t.getUTCDate() - t.getUTCDay());
  return t.toISOString().slice(0, 10);
})();
write('eibi.js', 'EIBI', {
  season: season.toUpperCase(), ends: seasonEnd, built: new Date().toISOString(),
  langs: readme.langs, countries: readme.countries, itu: codes.itu, target: codes.target,
  cols: ['khz', 'start', 'end', 'days', 'itu', 'station', 'lng', 'target', 'lat', 'lon', 'site', 'txc', 'from', 'to'],
  rows: sched,
});

const kiwiJs = await get('http://rx.linkfanel.net/kiwisdr_com.js');
const kiwi = parseKiwi(kiwiJs);
write('kiwi.js', 'KIWI_SNAPSHOT', { built: new Date().toISOString(), cols: ['name', 'url', 'lat', 'lon', 'loc', 'users', 'max', 'snr', 'antenna'], rows: kiwi });

// UberSDR: HTTPS receivers Skywave can stream from inside the page. The app refreshes this
// live from the directory; the snapshot is the fallback.
try {
  const j = JSON.parse(await get('https://instances.ubersdr.org/api/instances'));
  const keep = ['host', 'name', 'callsign', 'location', 'country_code', 'latitude', 'longitude', 'public_url', 'tls', 'is_online',
    'max_clients', 'available_clients', 'load_status', 'tuning_range', 'antenna_connected'];
  const instances = (j.instances || []).filter((i) => i.tls && i.public_url).map((i) => Object.fromEntries(keep.map((k) => [k, i[k]])));
  for (const i of instances) if (i.tuning_range) i.tuning_range = { min_frequency: i.tuning_range.min_frequency, max_frequency: i.tuning_range.max_frequency };
  write('uber.js', 'UBER_SNAPSHOT', { built: new Date().toISOString(), instances });
} catch (e) {
  console.warn('UberSDR directory unavailable, keeping previous data/uber.js:', e.message);
}

const world = buildWorld();
for (const host of ['de1', 'de2', 'fi1', 'nl1', 'at1']) {
  try {
    const list = JSON.parse(await get(`https://${host}.api.radio-browser.info/json/countries?hidebroken=true`));
    world.rbCounts = list.map((c) => ({ iso_3166_1: c.iso_3166_1, stationcount: c.stationcount }));
    break;
  } catch (e) { /* try next mirror */ }
}
write('world.js', 'WORLD', world);
console.log(`season ${season.toUpperCase()} (ends ${seasonEnd}): ${sched.length} broadcasts, ${kiwi.length} receivers`);
