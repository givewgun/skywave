/* Skywave · timer.js — sleep timer & wake-up alarm */
(function () {
  'use strict';

  // ================================================================ CONSTANTS
  const ALARM_STORAGE_KEY = 'skywave.alarm';
  const WAKELOCK_STORAGE_KEY = 'skywave.wakelock';
  const SLEEP_PRESETS = [15, 30, 45, 60, 90];
  const FADE_SECONDS = 30;
  const ALARM_POLL_MS = 15000;
  const SLEEP_TICK_MS = 1000;
  const DEFAULT_ALARM_TIME = '07:00';

  // ================================================================ HELPERS
  const esc = (s) =>
    String(s ?? '').replace(/[&<>"']/g, (c) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    }[c]));

  function readJSON(key) {
    try {
      const raw = localStorage.getItem(key);
      return raw == null ? null : JSON.parse(raw);
    } catch (e) {
      return null;
    }
  }

  function writeJSON(key, val) {
    try {
      if (val == null) localStorage.removeItem(key);
      else localStorage.setItem(key, JSON.stringify(val));
    } catch (e) {
      /* private browsing or storage quota */
    }
  }

  /** Format a local HH:MM string from a Date. */
  function fmtLocalHHMM(d) {
    return (
      String(d.getHours()).padStart(2, '0') +
      ':' +
      String(d.getMinutes()).padStart(2, '0')
    );
  }

  /** Format remaining milliseconds as MM:SS or H:MM:SS. */
  function fmtRemaining(ms) {
    const totalSec = Math.max(0, Math.ceil(ms / 1000));
    const h = Math.floor(totalSec / 3600);
    const m = Math.floor((totalSec % 3600) / 60);
    const s = totalSec % 60;
    const ss = String(s).padStart(2, '0');
    if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${ss}`;
    return `${String(m).padStart(2, '0')}:${ss}`;
  }

  /** Compute the next local Date for an "HH:MM" string (today if in the future, else tomorrow). */
  function computeNextOccurrence(timeStr, now = new Date()) {
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(timeStr || '').trim());
    if (!m) return null;
    const hh = Number(m[1]);
    const mm = Number(m[2]);
    if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
    const target = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hh, mm, 0, 0);
    if (target.getTime() <= now.getTime()) {
      target.setDate(target.getDate() + 1);
    }
    return target;
  }

  /** Return "Today" or "Tomorrow" relative to local calendar day. */
  function dayLabel(targetDate, now = new Date()) {
    const sameDay =
      targetDate.getFullYear() === now.getFullYear() &&
      targetDate.getMonth() === now.getMonth() &&
      targetDate.getDate() === now.getDate();
    return sameDay ? 'Today' : 'Tomorrow';
  }

  /** Stable fingerprint for matching opaque station items across refreshes. */
  function itemKey(entry) {
    if (!entry) return '';
    try {
      return JSON.stringify(entry.item);
    } catch (e) {
      return `${entry.kind || ''}|${entry.title || ''}`;
    }
  }

  // ================================================================ INIT GUARD
  function init() {
    const api = window.Skywave && window.Skywave.api;
    if (!api) return;

    const controls = document.querySelector('.controls');
    if (!controls) return;

    // ---------------------------------------------------------------- safe API wrappers
    const safeIsPlaying = () => {
      try { return Boolean(typeof api.isPlaying === 'function' && api.isPlaying()); }
      catch (e) { return false; }
    };
    const safeCurrent = () => {
      try {
        const cur = typeof api.current === 'function' ? api.current() : null;
        return cur && cur.item != null ? { kind: cur.kind || 'bc', title: String(cur.title || 'Current station'), item: cur.item } : null;
      } catch (e) {
        return null;
      }
    };
    const safeFavourites = () => {
      try {
        const list = typeof api.favourites === 'function' ? api.favourites() : [];
        if (!Array.isArray(list)) return [];
        return list
          .filter((x) => x && x.item != null)
          .map((x) => ({ kind: x.kind || 'bc', title: String(x.title || 'Station'), item: x.item }));
      } catch (e) {
        return [];
      }
    };
    const safeToast = (html) => {
      try { if (typeof api.toast === 'function') api.toast(html); }
      catch (e) { /* ignore */ }
    };

    // ================================================================ STATE
    const wakeLockSupported = Boolean(
      typeof navigator !== 'undefined' &&
      navigator.wakeLock &&
      typeof navigator.wakeLock.request === 'function'
    );

    const state = {
      sleepDuration: 0,      // selected minutes (0 = off)
      sleepEndAt: 0,         // epoch ms when fade begins
      sleepFading: false,    // true while fadeOutAndStop() is running
      sleepToken: 0,         // guards stale fadeOutAndStop completions
      sleepTimerId: 0,

      alarm: null,           // { time: 'HH:MM', item, title, targetAt: Date } | null
      alarmTimerId: 0,

      choices: [],           // populated options for alarm <select>
      wakeDesired: Boolean(readJSON(WAKELOCK_STORAGE_KEY)),
      wakeSentinel: null,
      wakeError: '',
      lastBtnLabel: '',
    };

    // ================================================================ DOM: DOCK BUTTON
    const btn = document.createElement('button');
    btn.id = 'btn-timer';
    btn.type = 'button';
    btn.className = 'ctl';
    btn.title = 'Sleep timer & alarm';
    btn.setAttribute('aria-label', 'Sleep timer & alarm');
    btn.setAttribute('aria-haspopup', 'dialog');
    btn.innerHTML =
      '<svg viewBox="0 0 24 24" aria-hidden="true">' +
        '<path d="M20 13.4A8.1 8.1 0 1 1 10.6 4a6.8 6.8 0 0 0 9.4 9.4z"/>' +
        '<path d="M16.5 4.5v3.5l2.3 1.4"/>' +
      '</svg>' +
      '<span class="timer-badge" hidden aria-hidden="true"></span>' +
      '<span class="timer-alarm-dot" hidden aria-hidden="true"></span>';

    const knobs = controls.querySelector('.knobs');
    if (knobs && knobs.parentNode === controls) {
      controls.insertBefore(btn, knobs);
    } else {
      controls.appendChild(btn);
    }

    const badgeEl = btn.querySelector('.timer-badge');
    const dotEl = btn.querySelector('.timer-alarm-dot');

    // ================================================================ DOM: DIALOG
    const dialog = document.createElement('dialog');
    dialog.id = 'timer-dialog';
    dialog.className = 'sheet timer-sheet';
    dialog.setAttribute('aria-labelledby', 'timer-sheet-title');

    const presetChipsHtml =
      SLEEP_PRESETS.map(
        (m) => `<button type="button" class="chip" data-min="${m}" aria-pressed="false">${m} min</button>`
      ).join('') +
      '<button type="button" class="chip" data-min="0" aria-pressed="true">Off</button>';

    dialog.innerHTML =
      '<div class="timer-head">' +
        '<h3 id="timer-sheet-title">Sleep &amp; alarm</h3>' +
        '<button type="button" class="timer-x" data-timer-close aria-label="Close">✕</button>' +
      '</div>' +

      '<section class="timer-sec" aria-labelledby="timer-sleep-heading">' +
        '<div class="timer-sec-head">' +
          '<span id="timer-sleep-heading" class="timer-lbl">Sleep timer</span>' +
          '<span id="timer-sleep-status" class="timer-status" aria-live="off">Off</span>' +
        '</div>' +
        '<div class="chips timer-chips" role="group" aria-label="Sleep timer duration">' +
          presetChipsHtml +
        '</div>' +
        '<p id="timer-sleep-note" class="timer-note">Fade out over 30 seconds and stop playback automatically.</p>' +
      '</section>' +

      '<section class="timer-sec" aria-labelledby="timer-alarm-heading">' +
        '<div class="timer-sec-head">' +
          '<span id="timer-alarm-heading" class="timer-lbl">Wake-up alarm</span>' +
          '<span id="timer-alarm-status" class="timer-status" aria-live="off">Off</span>' +
        '</div>' +
        '<div class="timer-grid">' +
          '<label class="timer-field" for="timer-alarm-time">' +
            '<span>Time</span>' +
            '<input id="timer-alarm-time" type="time" value="' + DEFAULT_ALARM_TIME + '" required>' +
          '</label>' +
          '<label class="timer-field" for="timer-alarm-station">' +
            '<span>Station</span>' +
            '<select id="timer-alarm-station"></select>' +
          '</label>' +
        '</div>' +
        '<p id="timer-alarm-hint" class="timer-hint" hidden></p>' +
        '<div class="timer-wake-row">' +
          '<label class="toggle" id="timer-wake-label">' +
            '<input type="checkbox" id="timer-wakelock">' +
            '<span>Keep screen awake</span>' +
          '</label>' +
          '<span id="timer-wake-state" class="timer-wake-state"></span>' +
        '</div>' +
        '<div class="timer-actions">' +
          '<button type="button" id="timer-alarm-set" class="btn">Set alarm</button>' +
          '<button type="button" id="timer-alarm-clear" class="btn ghost" disabled>Clear</button>' +
        '</div>' +
        '<p class="fine timer-caveat">The alarm only works while Skywave stays open in this tab. Phones may sleep background pages (iOS especially).</p>' +
      '</section>' +

      '<div class="timer-foot">' +
        '<span class="timer-kbd-hint"><kbd>T</kbd><span>sleep &amp; alarm</span></span>' +
        '<button type="button" class="btn ghost" data-timer-close>Close</button>' +
      '</div>';

    document.body.appendChild(dialog);

    const els = {
      sleepStatus: dialog.querySelector('#timer-sleep-status'),
      sleepNote: dialog.querySelector('#timer-sleep-note'),
      sleepChips: [...dialog.querySelectorAll('.timer-chips .chip')],
      alarmStatus: dialog.querySelector('#timer-alarm-status'),
      alarmTime: dialog.querySelector('#timer-alarm-time'),
      alarmStation: dialog.querySelector('#timer-alarm-station'),
      alarmHint: dialog.querySelector('#timer-alarm-hint'),
      alarmSet: dialog.querySelector('#timer-alarm-set'),
      alarmClear: dialog.querySelector('#timer-alarm-clear'),
      wakeCheck: dialog.querySelector('#timer-wakelock'),
      wakeLabel: dialog.querySelector('#timer-wake-label'),
      wakeState: dialog.querySelector('#timer-wake-state'),
    };

    // ================================================================ WAKE LOCK
    function updateWakeUI() {
      if (!wakeLockSupported) {
        els.wakeCheck.checked = false;
        els.wakeCheck.disabled = true;
        els.wakeLabel.classList.add('disabled');
        els.wakeState.textContent = 'unsupported';
        els.wakeState.classList.remove('on');
        return;
      }
      els.wakeCheck.disabled = false;
      els.wakeLabel.classList.remove('disabled');
      els.wakeCheck.checked = state.wakeDesired;

      if (state.wakeSentinel && !state.wakeSentinel.released) {
        els.wakeState.textContent = 'awake';
        els.wakeState.classList.add('on');
      } else if (state.wakeError && state.wakeDesired && state.alarm) {
        els.wakeState.textContent = state.wakeError;
        els.wakeState.classList.remove('on');
      } else if (state.wakeDesired && !state.alarm) {
        els.wakeState.textContent = 'when armed';
        els.wakeState.classList.remove('on');
      } else {
        els.wakeState.textContent = '';
        els.wakeState.classList.remove('on');
      }
    }

    async function acquireWakeLock() {
      if (!wakeLockSupported || !state.wakeDesired || !state.alarm) return;
      if (document.visibilityState !== 'visible') return;
      if (state.wakeSentinel && !state.wakeSentinel.released) return;
      try {
        const sentinel = await navigator.wakeLock.request('screen');
        if (!state.wakeDesired || !state.alarm) {
          try { await sentinel.release(); } catch (e) { /* ignore */ }
          return;
        }
        state.wakeSentinel = sentinel;
        state.wakeError = '';
        sentinel.addEventListener('release', () => {
          if (state.wakeSentinel === sentinel) state.wakeSentinel = null;
          updateWakeUI();
        });
        updateWakeUI();
      } catch (e) {
        state.wakeSentinel = null;
        state.wakeError = 'unavailable';
        updateWakeUI();
      }
    }

    async function releaseWakeLock() {
      const sentinel = state.wakeSentinel;
      state.wakeSentinel = null;
      state.wakeError = '';
      if (sentinel) {
        try { await sentinel.release(); } catch (e) { /* ignore */ }
      }
      updateWakeUI();
    }

    function syncWakeLock() {
      if (state.wakeDesired && state.alarm) {
        acquireWakeLock();
      } else {
        releaseWakeLock();
      }
    }

    // ================================================================ SLEEP TIMER
    function stopSleepTicker() {
      if (state.sleepTimerId) {
        clearInterval(state.sleepTimerId);
        state.sleepTimerId = 0;
      }
    }

    function clearSleep(notify) {
      const wasActive = Boolean(state.sleepEndAt || state.sleepFading || state.sleepDuration);
      state.sleepToken++;
      state.sleepDuration = 0;
      state.sleepEndAt = 0;
      state.sleepFading = false;
      stopSleepTicker();
      renderAll();
      if (notify && wasActive) safeToast('Sleep timer off');
    }

    function setSleep(minutes) {
      if (!minutes || minutes <= 0) {
        clearSleep(true);
        return;
      }
      state.sleepToken++;
      state.sleepDuration = minutes;
      state.sleepEndAt = Date.now() + minutes * 60 * 1000;
      state.sleepFading = false;
      stopSleepTicker();
      state.sleepTimerId = setInterval(checkSleep, SLEEP_TICK_MS);
      renderAll();
      const endStr = fmtLocalHHMM(new Date(state.sleepEndAt));
      safeToast(
        safeIsPlaying()
          ? `Sleep timer set · ${minutes} min (until ${endStr})`
          : `Sleep timer set · ${minutes} min`
      );
    }

    function checkSleep() {
      if (!state.sleepEndAt || state.sleepFading) return;
      const rem = state.sleepEndAt - Date.now();
      if (rem <= 0) {
        if (safeIsPlaying()) {
          const token = ++state.sleepToken;
          state.sleepEndAt = 0;
          state.sleepFading = true;
          stopSleepTicker();
          renderAll();
          safeToast('Sleep timer — fading out…');
          Promise.resolve()
            .then(() => (typeof api.fadeOutAndStop === 'function' ? api.fadeOutAndStop(FADE_SECONDS) : null))
            .catch(() => { /* ignore fade errors */ })
            .finally(() => {
              if (state.sleepToken !== token) return;
              state.sleepDuration = 0;
              state.sleepEndAt = 0;
              state.sleepFading = false;
              renderAll();
            });
        } else {
          clearSleep(false);
        }
        return;
      }
      renderButton();
      if (dialog.open) renderSleepSection();
    }

    // ================================================================ ALARM
    function stopAlarmTicker() {
      if (state.alarmTimerId) {
        clearInterval(state.alarmTimerId);
        state.alarmTimerId = 0;
      }
    }

    function startAlarmTicker() {
      if (!state.alarmTimerId) {
        state.alarmTimerId = setInterval(checkAlarm, ALARM_POLL_MS);
      }
    }

    function clearAlarm(notify) {
      const hadAlarm = Boolean(state.alarm);
      state.alarm = null;
      writeJSON(ALARM_STORAGE_KEY, null);
      stopAlarmTicker();
      syncWakeLock();
      if (dialog.open) populateStations(null);
      renderAll();
      if (notify && hadAlarm) safeToast('Alarm cleared');
    }

    function armAlarm(timeStr, choice) {
      const targetAt = computeNextOccurrence(timeStr);
      if (!targetAt || !choice || choice.item == null) return;
      const hhmm = fmtLocalHHMM(targetAt);
      const title = String(choice.title || 'Station');
      state.alarm = {
        time: hhmm,
        item: choice.item,
        title,
        targetAt,
      };
      writeJSON(ALARM_STORAGE_KEY, {
        time: hhmm,
        item: choice.item,
        title,
      });
      startAlarmTicker();
      syncWakeLock();
      renderAll();
      safeToast(`Alarm set for ${esc(hhmm)} (${dayLabel(targetAt).toLowerCase()}) — ${esc(title)}`);
    }

    function restoreAlarm() {
      const saved = readJSON(ALARM_STORAGE_KEY);
      if (!saved || typeof saved !== 'object') return;
      if (typeof saved.time !== 'string' || saved.item == null) return;
      const targetAt = computeNextOccurrence(saved.time);
      if (!targetAt) return;
      state.alarm = {
        time: fmtLocalHHMM(targetAt),
        item: saved.item,
        title: String(saved.title || 'Station'),
        targetAt,
      };
      startAlarmTicker();
      syncWakeLock();
    }

    function checkAlarm() {
      if (!state.alarm) return;
      if (Date.now() < state.alarm.targetAt.getTime()) {
        if (dialog.open) renderAlarmStatus();
        return;
      }
      const fired = state.alarm;
      // One-shot: clear before playing so a rejected play never causes a retry loop.
      clearAlarm(false);
      safeToast('Good morning — ' + esc(fired.title));
      Promise.resolve()
        .then(() => (typeof api.play === 'function' ? api.play(fired.item) : null))
        .catch(() => {
          safeToast('Good morning — ' + esc(fired.title) + ' · tap ▶ to start playback');
        });
    }

    // ================================================================ STATION SELECTOR
    function populateStations(preferredKey) {
      const prevIdx = els.alarmStation.value;
      const prevChoice = state.choices[Number(prevIdx)];
      const wantKey = preferredKey != null ? preferredKey : prevChoice ? itemKey(prevChoice) : '';

      const choices = [];
      const cur = safeCurrent();
      if (cur) {
        choices.push({
          source: 'current',
          kind: cur.kind,
          title: cur.title,
          item: cur.item,
          label: `What's playing now — ${cur.title}`,
        });
      }

      const favs = safeFavourites();
      for (const fav of favs) {
        choices.push({
          source: 'fav',
          kind: fav.kind,
          title: fav.title,
          item: fav.item,
          label: fav.title,
        });
      }

      if (state.alarm) {
        const armedKey = itemKey(state.alarm);
        const alreadyPresent = choices.some((c) => itemKey(c) === armedKey);
        if (!alreadyPresent) {
          choices.push({
            source: 'saved',
            kind: 'bc',
            title: state.alarm.title,
            item: state.alarm.item,
            label: `${state.alarm.title} (armed)`,
          });
        }
      }

      state.choices = choices;
      els.alarmStation.innerHTML = '';

      if (!choices.length) {
        const opt = document.createElement('option');
        opt.value = '';
        opt.textContent = 'No stations available';
        els.alarmStation.appendChild(opt);
        els.alarmStation.disabled = true;
        els.alarmSet.disabled = true;
        els.alarmHint.textContent = 'Tune to a station or save a favourite (★) to pick a wake-up station.';
        els.alarmHint.hidden = false;
        return;
      }

      choices.forEach((c, idx) => {
        const opt = document.createElement('option');
        opt.value = String(idx);
        opt.textContent = c.label;
        els.alarmStation.appendChild(opt);
      });

      els.alarmStation.disabled = false;
      els.alarmSet.disabled = false;
      els.alarmHint.hidden = true;

      let matchIdx = -1;
      if (wantKey) {
        matchIdx = choices.findIndex((c) => itemKey(c) === wantKey);
      }
      els.alarmStation.value = String(matchIdx >= 0 ? matchIdx : 0);
    }

    // ================================================================ RENDERING
    function renderButton() {
      const sleepActive = Boolean(state.sleepEndAt || state.sleepFading);
      const alarmActive = Boolean(state.alarm);
      const anyActive = sleepActive || alarmActive;

      btn.classList.toggle('on', anyActive);
      btn.classList.toggle('fading', state.sleepFading);

      if (state.sleepFading) {
        badgeEl.textContent = '…';
        badgeEl.hidden = false;
      } else if (state.sleepEndAt) {
        const minsLeft = Math.max(1, Math.ceil((state.sleepEndAt - Date.now()) / 60000));
        const txt = String(minsLeft);
        if (badgeEl.textContent !== txt) badgeEl.textContent = txt;
        badgeEl.hidden = false;
      } else {
        badgeEl.hidden = true;
      }

      dotEl.hidden = !alarmActive;
      dotEl.classList.toggle('with-sleep', alarmActive && sleepActive);

      const parts = [];
      if (state.sleepFading) {
        parts.push('fading out');
      } else if (state.sleepEndAt) {
        const m = Math.max(1, Math.ceil((state.sleepEndAt - Date.now()) / 60000));
        parts.push(`sleep ${m} min`);
      }
      if (state.alarm) {
        parts.push(`alarm ${state.alarm.time}`);
      }
      const label = parts.length ? `Sleep timer & alarm — ${parts.join(', ')}` : 'Sleep timer & alarm';
      if (state.lastBtnLabel !== label) {
        state.lastBtnLabel = label;
        btn.title = label;
        btn.setAttribute('aria-label', label);
      }
    }

    function renderSleepSection() {
      els.sleepChips.forEach((chip) => {
        const m = Number(chip.dataset.min);
        const pressed = m === 0 ? !state.sleepEndAt && !state.sleepFading : state.sleepDuration === m && (state.sleepEndAt > 0 || state.sleepFading);
        chip.setAttribute('aria-pressed', String(pressed));
      });

      if (state.sleepFading) {
        els.sleepStatus.textContent = 'Fading out…';
        els.sleepStatus.classList.add('on');
        els.sleepNote.textContent = 'Gently lowering volume over 30 seconds.';
      } else if (state.sleepEndAt) {
        const rem = Math.max(0, state.sleepEndAt - Date.now());
        const endStr = fmtLocalHHMM(new Date(state.sleepEndAt));
        els.sleepStatus.textContent = `${fmtRemaining(rem)} left`;
        els.sleepStatus.classList.add('on');
        els.sleepNote.textContent = safeIsPlaying()
          ? `Fades out over 30 seconds at ${endStr}.`
          : `Nothing playing right now — clears automatically at ${endStr} if silent.`;
      } else {
        els.sleepStatus.textContent = 'Off';
        els.sleepStatus.classList.remove('on');
        els.sleepNote.textContent = 'Fade out over 30 seconds and stop playback automatically.';
      }
    }

    function renderAlarmStatus() {
      if (state.alarm) {
        const when = `${dayLabel(state.alarm.targetAt)} · ${state.alarm.time}`;
        els.alarmStatus.textContent = when;
        els.alarmStatus.classList.add('on');
        els.alarmSet.textContent = 'Update alarm';
        els.alarmClear.disabled = false;
      } else {
        els.alarmStatus.textContent = 'Off';
        els.alarmStatus.classList.remove('on');
        els.alarmSet.textContent = 'Set alarm';
        els.alarmClear.disabled = true;
      }
      updateWakeUI();
    }

    function renderAll() {
      renderButton();
      if (dialog.open) {
        renderSleepSection();
        renderAlarmStatus();
      }
    }

    // ================================================================ OPEN / CLOSE
    function openSheet() {
      if (dialog.open) return;
      if (state.alarm) {
        els.alarmTime.value = state.alarm.time;
        populateStations(itemKey(state.alarm));
      } else {
        if (!els.alarmTime.value) els.alarmTime.value = DEFAULT_ALARM_TIME;
        populateStations(null);
      }
      renderSleepSection();
      renderAlarmStatus();
      dialog.showModal();
    }

    function closeSheet() {
      if (dialog.open) dialog.close();
    }

    // ================================================================ EVENTS
    btn.addEventListener('click', openSheet);

    dialog.addEventListener('click', (e) => {
      if (e.target === dialog) {
        closeSheet();
        return;
      }
      if (e.target.closest('[data-timer-close]')) {
        closeSheet();
        return;
      }
      const chip = e.target.closest('.timer-chips .chip');
      if (chip) {
        setSleep(Number(chip.dataset.min));
      }
    });

    // Prevent app.js global shortcuts from firing behind the open modal.
    dialog.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        return;
      }
      if (!e.metaKey && !e.ctrlKey && !e.altKey) {
        e.stopPropagation();
      }
    });

    els.alarmSet.addEventListener('click', () => {
      const timeVal = els.alarmTime.value;
      if (!timeVal) {
        els.alarmTime.focus();
        return;
      }
      const choice = state.choices[Number(els.alarmStation.value)];
      if (!choice) return;
      armAlarm(timeVal, choice);
    });

    els.alarmClear.addEventListener('click', () => {
      clearAlarm(true);
    });

    els.wakeCheck.addEventListener('change', () => {
      state.wakeDesired = Boolean(els.wakeCheck.checked);
      state.wakeError = '';
      writeJSON(WAKELOCK_STORAGE_KEY, state.wakeDesired);
      syncWakeLock();
      updateWakeUI();
    });

    // Global 'T' shortcut
    document.addEventListener('keydown', (e) => {
      if (e.key !== 't' && e.key !== 'T') return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const ae = document.activeElement;
      if (ae && (/^(INPUT|SELECT|TEXTAREA)$/.test(ae.tagName) || ae.isContentEditable)) return;
      if (dialog.open || document.querySelector('dialog[open]')) return;
      e.preventDefault();
      openSheet();
    });

    // Re-sync on playback / station changes
    if (typeof api.onChange === 'function') {
      try {
        api.onChange(() => {
          if (dialog.open) {
            populateStations(null);
            renderSleepSection();
          }
          renderButton();
        });
      } catch (e) {
        /* ignore */
      }
    }

    // Catch up timers and re-acquire Wake Lock when returning to the tab
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        checkSleep();
        checkAlarm();
        if (state.wakeDesired && state.alarm) acquireWakeLock();
      }
    });

    // ================================================================ BOOT
    restoreAlarm();
    renderButton();
    updateWakeUI();
  }

  function boot() {
    try {
      init();
    } catch (err) {
      if (typeof console !== 'undefined' && console.error) {
        console.error('[Skywave timer]', err);
      }
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }
})();
