/* Skywave · core/radiobrowser.js
   Client for the community Radio Browser directory (radio-browser.info). Used by the Broadcast
   room and by any room that wants a station's internet stream (e.g. Shortwave). */
(function () {
  'use strict';
  const S = window.Skywave;
  const { fetchJSON } = S.util;

  const RB = {
    hosts: ['de1.api.radio-browser.info', 'de2.api.radio-browser.info', 'fi1.api.radio-browser.info', 'at1.api.radio-browser.info', 'nl1.api.radio-browser.info'],
    i: 0, ready: null,
    /** Mirrors come and go: ask the discovery list, ping every mirror at once, keep the ones that
        answer (fastest first). Resolves as soon as the first healthy mirror replies. */
    init() {
      if (this.ready) return this.ready;
      this.ready = fetchJSON('https://all.api.radio-browser.info/json/servers', 4000)
        .then((list) => [...new Set(list.map((s) => s.name))], () => [])
        .then((found) => {
          const all = [...new Set([...found, ...this.hosts])];
          const alive = [];
          return new Promise((resolve) => {
            let pending = all.length;
            const done = () => { if (--pending === 0) { if (alive.length) this.hosts = alive; resolve(); } };
            all.forEach((h) => fetchJSON(`https://${h}/json/stats`, 6000)
              .then(() => { alive.push(h); this.hosts = [...alive, ...all.filter((x) => !alive.includes(x))]; this.i = 0; if (alive.length === 1) resolve(); })
              .catch(() => {})
              .finally(done));
          });
        });
      return this.ready;
    },
    async get(path) {
      await this.init();
      let err;
      for (let k = 0; k < this.hosts.length; k++) {
        const host = this.hosts[(this.i + k) % this.hosts.length];
        try { const r = await fetchJSON(`https://${host}/json/${path}`, 20000); this.i = (this.i + k) % this.hosts.length; return r; }
        catch (e) { err = e; }
      }
      throw err || new Error('directory unreachable');
    },
    /** Tell the directory a station was played (keeps its popularity data useful). */
    click(id) { this.init().then(() => fetch(`https://${this.hosts[this.i]}/json/url/${id}`).catch(() => {})); },
  };

  const normStation = (s) => ({
    type: 'bc', id: s.stationuuid, name: (s.name || '').trim() || 'Unnamed station', url: s.url_resolved || s.url, hls: !!s.hls,
    favicon: s.favicon || '', cc: (s.countrycode || '').toUpperCase(), country: s.country || '', state: s.state || '',
    tags: (s.tags || '').split(',').map((t) => t.trim()).filter(Boolean).slice(0, 6), codec: String(s.codec || '').slice(0, 12), bitrate: Number(s.bitrate) || 0,
    lat: s.geo_lat, lon: s.geo_long, votes: s.votes || 0, homepage: s.homepage || '', lang: s.language || '',
  });
  const stationQuery = (params) => 'stations/search?' + new URLSearchParams({ hidebroken: 'true', ...params });
  const dedupe = (list) => {
    const seen = new Set();
    return list.filter((s) => { const k = (s.name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '') || s.id) + '|' + s.cc; if (seen.has(k) || !s.url) return false; seen.add(k); return true; });
  };
  /** Best-voted stream for a station name, preferring a country. */
  async function findStream(name, cc) {
    const list = (await RB.get(stationQuery({ name, order: 'votes', reverse: 'true', limit: '10' }))).map(normStation);
    return list.find((x) => x.cc === cc) || list[0] || null;
  }

  S.radio = { RB, normStation, stationQuery, dedupe, findStream };
})();
