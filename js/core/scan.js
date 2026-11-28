/* Skywave · core/scan.js
   Scan engine for live receivers, shared by rooms (shortwave bands, aviation HF families…).
   One receiver, like a radio on your desk: step through a list of frequencies, listen briefly to
   each, skip what doesn't come through, hold what does, move on when it fades.

     scan.start({
       items: [{ khz, mode, bw?, entry, onStep() }],   // onStep: update the room's UI for this item
       pickRx: (item) => rx,                           // receiver to use if nothing is live yet
       startIndex, label,                              // label: what we're scanning, for the toast
       forcePickRx: false,                             // true: use pickRx even if a receiver is already live
       owner: 'shortwave', tag,                        // who started it (rooms read scan.opts.owner/.tag for their UI)
       probeMs: 2800, dwellMs: 15000, minSnr: 6, fadeSnr: 3,
       onHold(item, snr) {},                           // a station came through
     })
   Stops on 'dial:grab', player.stop(), or scan.stop(). Emits 'scan:state' (boolean). */
(function () {
  'use strict';
  const S = window.Skywave;
  const { bus, toast, esc, median, fmtKhz } = S.util;
  const SDR = window.SkySDR;

  const Scan = { on: false, req: 0, samples: [], opts: null };
  SDR.Live.on('quality', (s) => { if (Scan.on) Scan.samples.push(s); });
  SDR.Live.on('state', (s) => { if ((s === 'ended' || s === 'error') && Scan.on) Scan.stop(); });
  bus.on('dial:grab', () => Scan.stop(true));

  const wait = (ms, my) => new Promise((res) => {
    const t0 = performance.now();
    const tick = () => (my !== Scan.req || performance.now() - t0 >= ms ? res() : setTimeout(tick, 200));
    tick();
  });

  Scan.stop = function (hold = false) {
    if (!Scan.on) return;
    Scan.req++; Scan.on = false; bus.emit('scan:state', false);
    if (hold && S.player.live) { S.player.liveMeta(); toast('Scan stopped — staying on this station.'); }
  };

  Scan.start = async function (o) {
    const items = o.items || [];
    if (!items.length) { toast('Nothing to scan with these filters.'); return; }
    const opts = { probeMs: 2800, dwellMs: 15000, minSnr: 6, fadeSnr: 3, ...o };
    Scan.stop();
    const my = ++Scan.req; Scan.on = true; Scan.opts = opts; bus.emit('scan:state', true);
    let i = Math.max(0, opts.startIndex || 0) % items.length;
    if (!S.player.live || opts.forcePickRx) {
      const first = items[i];
      const rx = opts.pickRx && opts.pickRx(first);
      if (!rx) { Scan.stop(); toast('No live receiver is free right now.'); return; }
      if (first.onStep) first.onStep();
      const ok = await S.player.playLive(first.entry, { khz: first.khz, mode: first.mode, bw: first.bw, rx, pinned: true, fromScan: true });
      if (my !== Scan.req) return;
      if (!ok) { Scan.stop(); return; }
    }
    const rx = S.player.rx;
    toast(`Scanning ${items.length} ${esc(opts.label || 'frequencies')} through ${esc(rx ? rx.callsign || rx.name : 'the receiver')}${rx && rx.loc ? ` — what really reaches ${esc(rx.loc)}` : ''}.`, 4200);
    for (let n = 0; my === Scan.req; n++) {
      const it = items[i % items.length]; i++;
      Scan.samples = [];
      if (n > 0 || S.player.khz !== it.khz) { if (it.onStep) it.onStep(); S.player.retarget(it.entry, it.khz, it.mode); }
      S.player.np({ freq: fmtKhz(it.khz), meta: `Scanning · listening on ${fmtKhz(it.khz)}…` });
      await wait(opts.probeMs, my);
      if (my !== Scan.req) return;
      const snr = median(Scan.samples.slice(Math.floor(Scan.samples.length / 3)));
      if (snr < opts.minSnr) continue;
      S.player.np({ meta: `Scanning · holding ${fmtKhz(it.khz)} — ${Math.round(snr)} dB above noise` });
      if (opts.onHold) opts.onHold(it, snr);
      for (let t = 0, weak = 0; t < opts.dwellMs && my === Scan.req; t += 1000) {
        await wait(1000, my);
        const recent = Scan.samples.slice(-10);
        weak = recent.length && median(recent) < opts.fadeSnr ? weak + 1 : 0;
        if (weak >= 4) break; // faded out: move on
      }
    }
  };

  S.scan = Scan;
})();
