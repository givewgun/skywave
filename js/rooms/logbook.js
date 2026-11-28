/* Skywave · rooms/logbook.js — favourites and listening history from every room. */
(function () {
  'use strict';
  const S = window.Skywave;
  const { $, esc, ago, bus } = S.util;
  let el;
  const isActive = () => S.rooms.active() && S.rooms.active().id === 'logbook';

  function row(e, i, src) {
    const d = S.rooms.describe(e);
    const room = S.rooms.get(e.room);
    return `<button class="row-item ${d.rowClass || ''}" data-log="${src}:${i}">
      <span class="${d.rowClass ? '' : 'logo'}">${d.badge || ''}</span>
      <span class="t"><div class="n">${esc(d.title || e.title)}</div><div class="s">${esc(d.sub || '')}${room ? ` · ${esc(room.label)}` : ''}</div></span>
      <span class="r">${ago(e.at)}</span></button>`;
  }
  function render() {
    const L = S.logbook;
    $('#log-chips', el).innerHTML = `<button class="chip" data-export>Export CSV</button>${L.log.length ? '<button class="chip" data-clear>Clear history</button>' : ''}`;
    $('#log-list', el).innerHTML = `<div class="sec-label">Favourites · ${L.favs.length}</div>`
      + (L.favs.length ? L.favs.map((e, i) => row(e, i, 'f')).join('') : '<div class="empty">No favourites yet.<small>Press ★ or F while listening.</small></div>')
      + `<div class="sec-label">Heard · ${L.log.length}</div>`
      + (L.log.length ? L.log.map((e, i) => row(e, i, 'l')).join('') : '<div class="empty">Your log fills itself as you listen.</div>');
  }
  function exportCsv() {
    const rows = [['when_utc', 'room', 'title', 'details']];
    S.logbook.log.forEach((e) => { const d = S.rooms.describe(e); rows.push([new Date(e.at).toISOString(), e.room, e.title, d.sub || e.sub || '']); });
    const csv = rows.map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n');
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([csv], { type: 'text/csv' })), download: `skywave-log-${new Date().toISOString().slice(0, 10)}.csv` });
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  S.rooms.register({
    id: 'logbook', label: 'Logbook', order: 90,
    panel(view) {
      el = view;
      el.innerHTML = `<div class="panel-head">
          <h2 class="sw-title">Logbook</h2>
          <p class="sw-sub">Favourites and every station you stayed with for more than half a minute. Stored only in this browser.</p>
          <div class="chips" id="log-chips"></div>
        </div>
        <div class="list" id="log-list"></div>`;
      $('#log-list', el).addEventListener('click', (e) => {
        const b = e.target.closest('[data-log]'); if (!b) return;
        const [src, i] = b.dataset.log.split(':');
        const entry = (src === 'f' ? S.logbook.favs : S.logbook.log)[+i];
        if (entry) { window.SkyAudio.Ether.init(); S.rooms.play(entry); }
      });
      $('#log-chips', el).addEventListener('click', (e) => {
        if (e.target.closest('[data-clear]')) S.logbook.clearLog();
        if (e.target.closest('[data-export]')) exportCsv();
      });
      bus.on('logbook', () => { if (isActive()) render(); });
    },
    enter() { render(); S.dial.set([], []); },
    drift() { S.rooms.open('broadcast'); S.rooms.drift(); },
  });
})();
