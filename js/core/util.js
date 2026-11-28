/* Skywave · core/util.js
   Shared helpers every module uses: DOM shortcuts, escaping, storage, a tiny event bus,
   toast, formatting and country reference data. Loads first; everything hangs off window.Skywave. */
(function () {
  'use strict';
  const S = (window.Skywave = window.Skywave || {});

  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const median = (xs) => { const s = xs.slice().sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : -99; };

  /** Namespaced localStorage that never throws (private mode, quota). */
  const store = {
    get(k, d) { try { const v = localStorage.getItem('skywave.' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem('skywave.' + k, JSON.stringify(v)); } catch (e) { /* private mode */ } },
  };

  /** Minimal pub/sub. Listener errors are contained so one module can't break another. */
  const bus = {
    map: new Map(),
    on(ev, fn) { (this.map.get(ev) || this.map.set(ev, new Set()).get(ev)).add(fn); return () => this.off(ev, fn); },
    off(ev, fn) { const s = this.map.get(ev); if (s) s.delete(fn); },
    emit(ev, ...args) { const s = this.map.get(ev); if (s) [...s].forEach((fn) => { try { fn(...args); } catch (e) { console.error('[Skywave] ' + ev, e); } }); },
  };

  let toastT;
  function toast(html, ms = 3200) {
    const t = $('#toast'); if (!t) return;
    t.innerHTML = html; t.classList.add('show');
    clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), ms);
  }

  function fetchJSON(url, ms = 8000, opts = {}) {
    const c = new AbortController(); const t = setTimeout(() => c.abort(), ms);
    return fetch(url, { ...opts, signal: c.signal })
      .then((r) => { if (!r.ok) { const e = new Error('HTTP ' + r.status); e.status = r.status; throw e; } return r.json(); })
      .finally(() => clearTimeout(t));
  }

  const fmtKhz = (k) => (k >= 1000 ? k.toLocaleString('en-US', { maximumFractionDigits: 1 }) : String(k)) + ' kHz';
  const hhmm = (m) => String(Math.floor(m / 60) % 24).padStart(2, '0') + String(m % 60).padStart(2, '0');
  const ago = (t) => { const s = (Date.now() - t) / 1000; return s < 3600 ? Math.max(1, Math.round(s / 60)) + ' min ago' : s < 86400 ? Math.round(s / 3600) + ' h ago' : new Date(t).toLocaleDateString(); };

  /** Load a classic script once (data files, optional libraries). Resolves when it has run. */
  const loaded = new Map();
  const VERSION = ((document.querySelector('script[src*="js/core/util.js"]') || {}).src || '').match(/[?&]v=([^&#]+)/);
  function loadScript(src) {
    if (VERSION && !/[?]/.test(src)) src += '?v=' + VERSION[1]; // same cache-busting as the static tags
    if (!loaded.has(src)) loaded.set(src, new Promise((res, rej) => {
      const s = document.createElement('script'); s.src = src;
      s.onload = () => res(); s.onerror = () => { loaded.delete(src); s.remove(); rej(new Error('failed to load ' + src)); };
      document.head.appendChild(s);
    }));
    return loaded.get(src);
  }

  const COUNTRIES = new Map(window.WORLD.countries.map(([cc, name, flag, lat, lon, region]) => [cc, { cc, name, flag, lat, lon, region }]));
  const flagOf = (cc) => (COUNTRIES.get(cc) || {}).flag || '';

  S.util = {
    $, $$, esc, clamp, median, store, bus, toast, fetchJSON, fmtKhz, hhmm, ago, loadScript,
    COUNTRIES, flagOf,
    SECURE: location.protocol === 'https:',
    NS: 'http://www.w3.org/2000/svg',
  };
})();
