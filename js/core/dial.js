/* Skywave · core/dial.js
   The tuning dial, shared by every room. A room feeds it with
     dial.set(items, segments, { keepKey })
   items:    [{ key, x, label, good?, scale?, peek(), select() }]  — x in dial pixels
   segments: [{ x0, x1, lo, hi, scale, step, label }]               — optional frequency scale (kHz)
   Dragging plays synthesized static and a heterodyne whistle; if a live receiver is open and the
   dial has a frequency scale, it retunes the receiver instead (real band noise).
   Emits: 'dial:grab' when the user takes the dial (scans stop on it). */
(function () {
  'use strict';
  const S = window.Skywave;
  const { $, clamp, bus } = S.util;
  const { Ether } = window.SkyAudio;

  const Dial = {
    cv: null, items: [], segs: [], offset: 0, vel: 0, dragging: false, anim: 0, lastKey: null, settleT: 0, targetKey: null, peekKey: null,

    set(items, segs = [], { keepKey } = {}) {
      if (!this.dragging) { cancelAnimationFrame(this.anim); clearTimeout(this.settleT); }
      this.items = items; this.segs = segs; this.targetKey = null;
      const k = (keepKey != null && items.find((i) => i.key === keepKey)) || items.find((i) => i.key === this.lastKey);
      if (!this.dragging) this.offset = k ? k.x : items.length ? items[0].x : 0;
      this.offset = clamp(this.offset, 0, this.width());
      this.draw();
    },
    width() { return this.items.length ? Math.max(this.items[this.items.length - 1].x, (this.segs[this.segs.length - 1] || { x1: 0 }).x1) : 0; },
    nearest(x = this.offset) {
      let best = null, bd = Infinity;
      for (const it of this.items) { const d = Math.abs(it.x - x); if (d < bd) { bd = d; best = it; } }
      return best ? { it: best, d: bd } : null;
    },
    /** Frequency under the needle on a frequency scale, or null between segments / no scale. */
    khzAt(x = this.offset) {
      const s = this.segs.find((g) => x >= g.x0 && x <= g.x1);
      return s ? Math.round(s.lo + (x - s.x0) / s.scale) : null;
    },
    draw() {
      const cv = this.cv; if (!cv) return;
      const dpr = devicePixelRatio || 1, w = cv.clientWidth, h = cv.clientHeight;
      const cw = Math.round(w * dpr), ch = Math.round(h * dpr);
      if (cv.width !== cw || cv.height !== ch) { cv.width = cw; cv.height = ch; }
      const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h);
      const ox = w / 2 - this.offset;
      g.font = '10px "IBM Plex Mono", monospace'; g.textBaseline = 'alphabetic';
      if (this.segs.length) {
        for (const s of this.segs) {
          if (s.x1 + ox < -50 || s.x0 + ox > w + 120) continue;
          g.fillStyle = 'rgba(255,181,71,0.035)'; g.fillRect(s.x0 + ox, 0, s.x1 - s.x0, h);
          for (let f = Math.ceil(s.lo / s.step) * s.step; f <= s.hi; f += s.step) {
            const x = s.x0 + (f - s.lo) * s.scale + ox; if (x < -5 || x > w + 5) continue;
            const major = f % (s.step * 10) === 0, mid = f % (s.step * 5) === 0;
            g.strokeStyle = major ? 'rgba(236,227,207,0.5)' : 'rgba(236,227,207,0.18)';
            g.beginPath(); g.moveTo(x + 0.5, h); g.lineTo(x + 0.5, h - (major ? 14 : mid ? 9 : 5)); g.stroke();
            if (major) { g.fillStyle = 'rgba(236,227,207,0.45)'; g.textAlign = 'center'; g.fillText(f >= 2000 ? (f / 1000).toFixed(1) : String(f), x, h - 17); }
          }
          g.fillStyle = 'rgba(255,207,133,0.75)'; g.textAlign = 'right'; g.font = 'italic 15px Fraunces, Georgia, serif';
          g.fillText(s.label, s.x0 + ox - 14, 40); g.font = '10px "IBM Plex Mono", monospace';
        }
      } else {
        for (let x = (Math.floor((-ox) / 15)) * 15; x < -ox + w + 15; x += 15) {
          const X = x + ox, major = Math.round(x / 15) % 6 === 0;
          g.strokeStyle = major ? 'rgba(236,227,207,0.35)' : 'rgba(236,227,207,0.14)';
          g.beginPath(); g.moveTo(X + 0.5, h); g.lineTo(X + 0.5, h - (major ? 10 : 5)); g.stroke();
        }
      }
      const near = this.nearest();
      let lastLabel = -1e9;
      g.textAlign = 'center';
      for (const it of this.items) {
        const X = it.x + ox; if (X < -60 || X > w + 60) continue;
        const isNear = near && near.it === it && near.d < 6;
        g.fillStyle = isNear ? '#fff1c9' : it.good ? 'rgba(159,207,138,0.9)' : 'rgba(255,181,71,0.85)';
        g.fillRect(X - 1, 25, 2, this.segs.length ? 10 : 12);
        if (X - lastLabel > 74 || isNear) {
          g.fillStyle = isNear ? '#fff1c9' : 'rgba(236,227,207,0.55)';
          g.font = (isNear ? '500 ' : '') + '10.5px Inter, system-ui, sans-serif';
          const t = it.label.length > 13 ? it.label.slice(0, 12) + '…' : it.label;
          g.fillText(t, X, 19);
          lastLabel = X;
        }
      }
    },
    /** Called on every movement: sound feedback, live retune, preview of the nearest item. */
    scan() {
      const n = this.nearest(); if (!n) return;
      const dist = n.d;
      if (S.player && S.player.live) {
        const k = this.segs.length ? this.khzAt() : null; // real retune only on a frequency scale
        if (k) S.player.retune(k);
      } else {
        const beat = this.segs.length ? (dist / (n.it.scale || 1)) * 1000 : dist * 45;
        Ether.tune(clamp(0.25 + dist / 30, 0.25, 1), dist < 60 ? beat : null);
      }
      if (dist < 6 && n.it.key !== this.peekKey) { this.peekKey = n.it.key; if (n.it.peek) n.it.peek(); }
    },
    settle() {
      const n = this.nearest(); if (!n) { Ether.settle(); return; }
      const target = n.it.x, from = this.offset, t0 = performance.now();
      cancelAnimationFrame(this.anim); clearTimeout(this.settleT);
      const step = (t) => {
        const k = clamp((t - t0) / 260, 0, 1), e = 1 - (1 - k) ** 3;
        this.offset = from + (target - from) * e; this.draw(); this.scan();
        if (k < 1) this.anim = requestAnimationFrame(step);
        else { this.lastKey = n.it.key; Ether.settle(0.2); if (n.it.select) n.it.select({ fromDial: true }); }
      };
      this.anim = requestAnimationFrame(step);
    },
    /** Animate to an item; select=true also activates it when the needle arrives. */
    goto(key, select = false) {
      const it = this.items.find((i) => i.key === key); if (!it) return;
      cancelAnimationFrame(this.anim); clearTimeout(this.settleT); this.targetKey = key;
      const from = this.offset, t0 = performance.now(), dur = clamp(Math.abs(it.x - from) / 3, 200, 700);
      const step = (t) => {
        const k = clamp((t - t0) / dur, 0, 1), e = k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2;
        this.offset = from + (it.x - from) * e; this.draw();
        if (select && Ether.ready) this.scan();
        if (k < 1) this.anim = requestAnimationFrame(step);
        else { this.lastKey = key; this.targetKey = null; if (select) { Ether.settle(0.2); if (it.select) it.select({ fromDial: true }); } }
      };
      this.anim = requestAnimationFrame(step);
    },
    nudge(dir) {
      if (!this.items.length) return;
      bus.emit('dial:grab');
      const pending = this.targetKey && this.items.find((i) => i.key === this.targetKey);
      const n = pending ? { it: pending, d: 0 } : this.nearest(); let idx = this.items.indexOf(n.it);
      if (n.d < 3 || Math.sign(n.it.x - this.offset) !== dir) idx += dir;
      idx = clamp(idx, 0, this.items.length - 1);
      this.goto(this.items[idx].key, true);
    },
    init() {
      const cv = (this.cv = $('#dial')); let lastX = 0, lastT = 0;
      cv.addEventListener('pointerdown', (e) => {
        bus.emit('dial:grab');
        cancelAnimationFrame(this.anim); clearTimeout(this.settleT); this.targetKey = null; this.dragging = true; lastX = e.clientX; lastT = performance.now(); this.vel = 0;
        cv.setPointerCapture(e.pointerId); Ether.init();
      });
      cv.addEventListener('pointermove', (e) => {
        if (!this.dragging) return;
        const dx = e.clientX - lastX, now = performance.now();
        this.vel = dx / Math.max(1, now - lastT); lastX = e.clientX; lastT = now;
        this.offset = clamp(this.offset - dx, 0, this.width()); this.draw(); this.scan();
      });
      const up = () => {
        if (!this.dragging) return; this.dragging = false;
        let v = performance.now() - lastT > 80 ? 0 : clamp(this.vel * 16, -28, 28), last = performance.now(); // capped: a flick crosses a band, not the whole scale
        const coast = (t = performance.now()) => {
          const dt = Math.max(1, t - last); last = t;
          if (Math.abs(v) < 0.6) { this.settle(); return; }
          const next = clamp(this.offset - v * dt / 16.7, 0, this.width());
          if (next === this.offset) { this.settle(); return; }
          this.offset = next; v *= Math.pow(0.93, dt / 16.7); this.draw(); this.scan();
          this.anim = requestAnimationFrame(coast);
        };
        this.anim = requestAnimationFrame(coast);
      };
      cv.addEventListener('pointerup', up); cv.addEventListener('pointercancel', up);
      cv.addEventListener('wheel', (e) => {
        e.preventDefault(); bus.emit('dial:grab'); Ether.init(); cancelAnimationFrame(this.anim);
        this.offset = clamp(this.offset + (Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY) * 0.6, 0, this.width());
        this.draw(); this.scan();
        clearTimeout(this.settleT); this.settleT = setTimeout(() => this.settle(), 260);
      }, { passive: false });
      cv.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); e.stopPropagation(); this.nudge(e.key === 'ArrowLeft' ? -1 : 1); }
      });
      new ResizeObserver(() => this.draw()).observe(cv);
    },
  };

  S.dial = Dial;
})();
