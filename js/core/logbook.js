/* Skywave · core/logbook.js
   Favourites and listening history, room-agnostic. Entries:
     { room, id, title, sub?, item, at }
   `item` is whatever the room needs to play it again (rooms.get(room).playable.play(item)).
   Older saves ({type:'bc'|'sw', …}) are migrated on load, so nothing anyone saved is lost.
   Emits 'logbook' on change. */
(function () {
  'use strict';
  const S = window.Skywave;
  const { store, bus, toast } = S.util;

  /** Accept new entries and every legacy shape; return a normalised entry or null. */
  function normalize(x) {
    if (!x || typeof x !== 'object') return null;
    if (x.room && x.id) return x;
    if (x.type === 'sw') {
      return { room: 'shortwave', id: `sw:${x.khz}:${x.name}`, title: x.name, item: { khz: x.khz, name: x.name, iso: x.iso, lng: x.lng, target: x.target, rx: x.rx }, at: x.at || Date.now() };
    }
    if (x.type === 'bc' || x.url) {
      return { room: 'broadcast', id: `bc:${x.id}`, title: x.name, item: x, at: x.at || Date.now() };
    }
    return null;
  }

  const L = {
    favs: [], log: [],
    init() {
      this.favs = (store.get('favs', []) || []).map(normalize).filter(Boolean);
      this.log = (store.get('log', []) || []).map(normalize).filter(Boolean);
      this.save();
    },
    save() { store.set('favs', this.favs); store.set('log', this.log); bus.emit('logbook'); },
    normalize,
    isFav(e) { e = normalize(e); return !!e && this.favs.some((f) => f.id === e.id); },
    toggleFav(e) {
      e = normalize(e); if (!e) { toast('Tune to something first.'); return; }
      if (this.isFav(e)) { this.favs = this.favs.filter((f) => f.id !== e.id); toast('Removed from favourites'); }
      else { this.favs.unshift({ ...e, at: Date.now() }); toast('★ Saved to your logbook'); }
      this.save();
    },
    /** Record a listen (deduplicates back-to-back repeats). */
    add(e) {
      e = normalize(e); if (!e) return;
      const entry = { ...e, at: Date.now() };
      if (this.log[0] && this.log[0].id === entry.id) this.log[0].at = entry.at; else this.log.unshift(entry);
      this.log = this.log.slice(0, 300); this.save();
    },
    clearLog() { this.log = []; this.save(); },
    /** Favourites, then recent history (deduplicated): what the alarm can wake you with. */
    choices(maxRecent = 6) {
      const seen = new Set(), out = [];
      this.favs.forEach((e) => { if (!seen.has(e.id)) { seen.add(e.id); out.push({ ...e, recent: false }); } });
      for (const e of this.log) { if (out.length >= this.favs.length + maxRecent) break; if (!seen.has(e.id)) { seen.add(e.id); out.push({ ...e, recent: true }); } }
      return out;
    },
  };

  S.logbook = L;
})();
