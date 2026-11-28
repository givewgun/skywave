// Skywave airport & VHF ATC frequency builder.
// Downloads OurAirports public-domain CSV datasets (airports.csv and
// airport-frequencies.csv) and emits a compact classic <script> snapshot at
// ../data/airports.js (`window.AIRPORTS`) so Skywave works on file:// with no
// bundler or runtime CSV parsing.
//
//   node tools/build-airports.mjs
//
// Needs Node 18+ (global fetch). Zero npm dependencies.
// Data license: OurAirports — Public Domain (https://ourairports.com/data/).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.join(here, '..', 'data');
const outFile = path.join(outDir, 'airports.js');

const AIRPORTS_URL =
  'https://davidmegginson.github.io/ourairports-data/airports.csv';
const FREQS_URL =
  'https://davidmegginson.github.io/ourairports-data/airport-frequencies.csv';

const TARGET_MAX_BYTES = 450 * 1024;
const MAX_FREQS_PER_AIRPORT = 14;
const MAX_DESC_LEN = 30;

const COLS = [
  'ident',
  'icao',
  'iata',
  'name',
  'city',
  'cc',
  'lat',
  'lon',
  'size',
  'freqs',
];
const FREQ_COLS = ['type', 'desc', 'mhz'];

/**
 * RFC-4180-compatible CSV parser (quoted fields, embedded commas/newlines,
 * escaped `""` quotes, CRLF/LF, optional UTF-8 BOM).
 */
export function parseCSV(text) {
  const s = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inQuotes) {
      if (ch === '"') {
        if (s[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && s[i + 1] === '\n') i++;
      row.push(field);
      field = '';
      if (row.length > 1 || row[0] !== '') rows.push(row);
      row = [];
    } else {
      field += ch;
    }
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  if (!rows.length) return [];

  const headers = rows[0].map((h) => h.trim());
  const out = [];
  for (let r = 1; r < rows.length; r++) {
    const vals = rows[r];
    const obj = {};
    for (let c = 0; c < headers.length; c++) {
      obj[headers[c]] = vals[c] ?? '';
    }
    out.push(obj);
  }
  return out;
}

function freqPriority(type) {
  const t = type.toUpperCase();
  if (t === 'ATIS' || t === 'D-ATIS') return 0;
  if (t === 'AWOS' || t === 'ASOS') return 1;
  if (t === 'TWR' || t === 'TOWER') return 2;
  if (t === 'GND' || t === 'GROUND') return 3;
  if (t === 'APP' || t === 'A/D' || t === 'APP/DEP' || t === 'ARR') return 4;
  if (t === 'DEP') return 5;
  if (t === 'CTR' || t === 'ACC' || t === 'CNTR' || t === 'ARTCC') return 6;
  if (t === 'CLD' || t === 'DEL' || t === 'CLNC' || t === 'CD') return 7;
  if (t === 'UNIC' || t === 'UNICOM' || t === 'CTAF') return 8;
  return 9;
}

function cleanText(s, maxLen) {
  const trimmed = String(s || '').replace(/\s+/g, ' ').trim();
  if (!maxLen || trimmed.length <= maxLen) return trimmed;
  return trimmed.slice(0, maxLen - 1).trimEnd() + '…';
}

function round3(n) {
  return Math.round(n * 1000) / 1000;
}

export function buildDataset(airportsCsv, freqsCsv, built = new Date().toISOString()) {
  const airportRecords = parseCSV(airportsCsv);
  const freqRecords = parseCSV(freqsCsv);

  // Index frequencies by airport_ident and airport_ref.
  const freqsByIdent = new Map();
  for (const f of freqRecords) {
    const ident = (f.airport_ident || '').trim();
    if (!ident) continue;
    const mhz = Number(f.frequency_mhz);
    if (!Number.isFinite(mhz) || mhz < 108 || mhz > 400) continue; // airband VHF (108–137) and military UHF (225–400) only; drops data-entry errors
    const type = cleanText((f.type || '').toUpperCase(), 12);
    if (!type) continue;
    const desc = cleanText(f.description, MAX_DESC_LEN);
    const list = freqsByIdent.get(ident) || [];
    list.push({ type, desc, mhz: round3(mhz) });
    freqsByIdent.set(ident, list);
  }

  const rows = [];
  let largeCount = 0;
  let mediumCount = 0;

  for (const a of airportRecords) {
    const isLarge = a.type === 'large_airport';
    const isMediumSched =
      a.type === 'medium_airport' &&
      String(a.scheduled_service || '').trim().toLowerCase() === 'yes';
    if (!isLarge && !isMediumSched) continue;

    const lat = Number(a.latitude_deg);
    const lon = Number(a.longitude_deg);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;

    const ident = (a.ident || '').trim();
    if (!ident) continue;

    const icao =
      (a.icao_code || '').trim() || (a.gps_code || '').trim() || ident;
    const iata = (a.iata_code || '').trim();
    const name = cleanText(a.name, 80);
    const city = cleanText(a.municipality, 50);
    const cc = (a.iso_country || '').trim().toUpperCase();
    const size = isLarge ? 'L' : 'M';

    if (isLarge) largeCount++;
    else mediumCount++;

    const rawFreqs = freqsByIdent.get(ident) || [];
    // Dedupe by type + 3dp frequency, preferring entries that have a description.
    const seen = new Map();
    for (const f of rawFreqs) {
      const key = `${f.type}|${f.mhz.toFixed(3)}`;
      const prev = seen.get(key);
      if (!prev || (!prev.desc && f.desc)) {
        seen.set(key, f);
      }
    }
    const freqs = [...seen.values()]
      .sort(
        (x, y) =>
          freqPriority(x.type) - freqPriority(y.type) ||
          x.type.localeCompare(y.type) ||
          x.mhz - y.mhz
      )
      .slice(0, MAX_FREQS_PER_AIRPORT)
      .map((f) => [f.type, f.desc, f.mhz]);

    rows.push([
      ident,
      icao,
      iata,
      name,
      city,
      cc,
      round3(lat),
      round3(lon),
      size,
      freqs,
    ]);
  }

  // Deterministic order: large airports first, then by ident.
  rows.sort((a, b) =>
    a[8] !== b[8] ? (a[8] === 'L' ? -1 : 1) : a[0].localeCompare(b[0])
  );

  return {
    data: { built, cols: COLS, freqCols: FREQ_COLS, rows },
    stats: { largeCount, mediumCount, total: rows.length },
  };
}

function serialize(data) {
  return `// generated by tools/build-airports.mjs on ${data.built}\nwindow.AIRPORTS = ${JSON.stringify(data)};\n`;
}

async function fetchText(url) {
  const res = await fetch(url, {
    headers: { 'User-Agent': 'SkywaveAtlas/1.0 (airport data builder)' },
  });
  if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
  return res.text();
}

async function main() {
  fs.mkdirSync(outDir, { recursive: true });
  const [airportsCsv, freqsCsv] = await Promise.all([
    fetchText(AIRPORTS_URL),
    fetchText(FREQS_URL),
  ]);

  const { data, stats } = buildDataset(airportsCsv, freqsCsv);
  let output = serialize(data);
  let droppedDesc = false;

  // Target < 450 KB: drop frequency descriptions first while preserving the
  // 3-element [type, desc, mhz] tuple shape.
  if (Buffer.byteLength(output, 'utf8') > TARGET_MAX_BYTES) {
    droppedDesc = true;
    for (const row of data.rows) {
      for (const f of row[9]) f[1] = '';
    }
    output = serialize(data);
  }

  fs.writeFileSync(outFile, output, 'utf8');
  const bytes = Buffer.byteLength(output, 'utf8');
  const totalFreqs = data.rows.reduce((sum, r) => sum + r[9].length, 0);
  console.log(
    `airports.js  ${(bytes / 1024).toFixed(1).padStart(6)} KB  ` +
      `(${stats.total} airports: ${stats.largeCount} large, ${stats.mediumCount} medium; ` +
      `${totalFreqs} freqs${droppedDesc ? '; descriptions stripped to stay < 450 KB' : ''})`
  );
  // Curated HF aviation families (tools/aviation-hf.json) for the Aviation room's live HF section.
  const hf = JSON.parse(fs.readFileSync(path.join(path.dirname(outFile), '..', 'tools', 'aviation-hf.json'), 'utf8'));
  const hfOut = `// generated by tools/build-airports.mjs on ${new Date().toISOString()} from tools/aviation-hf.json\nwindow.AVIATION_HF = ${JSON.stringify(hf)};\n`;
  fs.writeFileSync(path.join(path.dirname(outFile), 'aviation-hf.js'), hfOut, 'utf8');
  console.log(`aviation-hf.js ${(hfOut.length / 1024).toFixed(1)} KB  (${hf.families.length} families)`);
  if (bytes > TARGET_MAX_BYTES) {
    console.warn(
      `WARNING: airports.js (${(bytes / 1024).toFixed(1)} KB) still exceeds 450 KB target.`
    );
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  main().catch((err) => {
    console.error('build-airports failed:', err);
    process.exit(1);
  });
}
