/*
 * native-timer.js — only active inside the Android app.
 *
 * In the Android app the timer runs natively (it keeps going with the app
 * closed, drives the home-screen widget, alarms and notifications). This file
 * replaces window.Timer with a thin adapter that has the same API as
 * js/timer.js, so app.js doesn't need to know which one it is using.
 *
 * On the website (GitHub Pages) window.Capacitor doesn't exist and this file
 * does nothing.
 */
(function () {
  const Cap = window.Capacitor;
  if (!Cap || !Cap.isNativePlatform || !Cap.isNativePlatform()) return;

  const Planner = Cap.registerPlugin('Planner');
  const listeners = { switch: [], finish: [], change: [] };
  let s = null; // mirror of the native state (same fields as timer.js)
  let lastSync = 0;

  const emit = (ev, data) => listeners[ev].forEach((fn) => fn(data));
  const on = (ev, fn) => listeners[ev].push(fn);

  /** Applies a native answer {timer: {...}|null}. */
  function apply(res) {
    s = res && res.timer ? res.timer : null;
    lastSync = Date.now();
  }

  async function call(method, args) {
    try {
      apply(await Planner[method](args || {}));
    } catch (err) {
      console.warn('Planner.' + method, err);
    }
    emit('change');
  }

  // Native tells us when a block switches, the session ends, or state changes.
  Planner.addListener('timer', async ({ event, summary }) => {
    apply(await Planner.getState());
    if (event === 'switch') emit('switch', { phase: s ? s.phase : 'work', native: true });
    if (event === 'finish') emit('finish', summary);
    emit('change');
  });

  /** Re-sync when the app comes back to the front (it may have been closed). */
  function sync() { return call('getState'); }

  function view() {
    if (!s) return null;
    const now = s.paused ? s.pausedAt : Date.now();
    return {
      taskId: s.taskId,
      taskTitle: s.taskTitle,
      phase: s.phase,
      paused: s.paused,
      blockLeftMs: Math.max(0, s.blockEnd - now),
      totalLeftMs: Math.max(0, s.sessionEnd - now),
      blockEnd: s.blockEnd,
      sessionEnd: s.sessionEnd,
    };
  }

  /** The native alarm does the real work; just re-sync if a block looks over. */
  function tick() {
    if (s && !s.paused && Date.now() >= s.blockEnd + 1500 && Date.now() - lastSync > 3000) sync();
  }

  window.Timer = {
    start: (o) => call('start', o),
    pause: () => call('pause'),
    resume: () => call('resume'),
    skip: () => call('skip'),
    stop: () => call('stop'),
    tick,
    view,
    on,
    fmt: window.Timer.fmt,
    isRunning: () => !!s,
    sync,
  };

  window.NativePlanner = {
    /** Gives the widget the API URL + token. */
    setConfig: (cfg) => Planner.setConfig({ ...cfg, tz: Intl.DateTimeFormat().resolvedOptions().timeZone }),
    /** Gives the widget the week the app just loaded. */
    setWeek: (week) => Planner.setWeek({ week }),
    /** The widget marked a task done. */
    onWeekChanged: (fn) => Planner.addListener('week', fn),
  };

  sync();
})();
