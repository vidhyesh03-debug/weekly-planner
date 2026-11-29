/*
 * timer.js — Pomodoro engine (no UI here).
 *
 * The timer is based on absolute timestamps ("this block ends at 14:40"),
 * not on counting ticks. Browsers slow down or freeze timers in background
 * tabs; with timestamps the countdown is always correct when we next look,
 * and a reload resumes exactly where it was (state lives in localStorage).
 *
 * Window.Timer API:
 *   start({taskId, taskTitle, totalMin, workMin, breakMin})
 *   pause() / resume() / skip() / stop()
 *   tick()            -> advance blocks if due; call often
 *   view()            -> numbers for display (or null when idle)
 *   on(event, fn)     -> 'switch' (new phase), 'finish' (summary), 'change'
 */
(function () {
  const KEY = 'planner.timer';
  const MIN = 60 * 1000;
  const listeners = { switch: [], finish: [], change: [] };
  let s = load();

  function load() { try { return JSON.parse(localStorage.getItem(KEY)); } catch { return null; } }
  function save() { s ? localStorage.setItem(KEY, JSON.stringify(s)) : localStorage.removeItem(KEY); }
  function emit(ev, data) { listeners[ev].forEach((fn) => fn(data)); }
  function on(ev, fn) { listeners[ev].push(fn); }

  function start(o) {
    const now = Date.now();
    const total = o.totalMin * MIN;
    s = {
      taskId: o.taskId,
      taskTitle: o.taskTitle,
      workMin: o.workMin,
      breakMin: o.breakMin,
      totalMin: o.totalMin,
      startedAt: now,
      sessionEnd: now + total,
      phase: 'work',
      blockStart: now,
      blockEnd: now + Math.min(o.workMin * MIN, total),
      paused: false,
      pausedAt: 0,
      workMs: 0,   // finished work time
      breakMs: 0,  // finished break time
    };
    save();
    emit('switch', { phase: 'work', first: true });
    emit('change');
  }

  /** Adds the elapsed part of the current block to the totals. */
  function closeBlock(at) {
    const ms = Math.max(0, at - s.blockStart);
    if (s.phase === 'work') s.workMs += ms; else s.breakMs += ms;
  }

  /** Starts the next block at time `at` (work -> break -> work ...). */
  function nextBlock(at) {
    const next = s.phase === 'work' && s.breakMin > 0 ? 'break' : 'work';
    const len = (next === 'work' ? s.workMin : s.breakMin) * MIN;
    s.phase = next;
    s.blockStart = at;
    s.blockEnd = Math.min(at + len, s.sessionEnd);
  }

  /** Moves through any blocks that have ended. Safe to call any time. */
  function tick() {
    if (!s || s.paused) return;
    const now = Date.now();
    let switched = false;
    // A while loop, because after a long sleep several blocks may have passed.
    while (s && now >= s.blockEnd) {
      closeBlock(s.blockEnd);
      if (s.blockEnd >= s.sessionEnd) return finish(true);
      nextBlock(s.blockEnd);
      switched = true;
    }
    if (switched) {
      save();
      emit('switch', { phase: s.phase });
      emit('change');
    }
  }

  function pause() {
    if (!s || s.paused) return;
    s.paused = true;
    s.pausedAt = Date.now();
    save(); emit('change');
  }

  /** Pausing pushes the block end and session end later by the paused time. */
  function resume() {
    if (!s || !s.paused) return;
    const d = Date.now() - s.pausedAt;
    s.blockStart += d; s.blockEnd += d; s.sessionEnd += d;
    s.paused = false;
    save(); emit('change');
  }

  /** Ends the current block now and starts the next one. */
  function skip() {
    if (!s) return;
    if (s.paused) resume();
    const now = Date.now();
    closeBlock(now);
    if (now >= s.sessionEnd) return finish(true);
    nextBlock(now);
    save();
    emit('switch', { phase: s.phase });
    emit('change');
  }

  function stop() {
    if (!s) return;
    closeBlock(s.paused ? s.pausedAt : Date.now());
    finish(false);
  }

  function finish(completed) {
    const d = new Date(s.startedAt);
    const pad = (n) => String(n).padStart(2, '0');
    const summary = {
      date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`,
      task_id: s.taskId,
      taskTitle: s.taskTitle,
      work_min: Math.round(s.workMs / MIN),
      break_min: Math.round(s.breakMs / MIN),
      completed,
    };
    s = null;
    save();
    emit('finish', summary);
    emit('change');
  }

  /** Numbers for the UI. */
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

  /** "mm:ss" or "h:mm:ss". */
  function fmt(ms) {
    const t = Math.ceil(ms / 1000);
    const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), sec = t % 60;
    const p = (n) => String(n).padStart(2, '0');
    return h ? `${h}:${p(m)}:${p(sec)}` : `${p(m)}:${p(sec)}`;
  }

  window.Timer = { start, pause, resume, skip, stop, tick, view, on, fmt, isRunning: () => !!s };
})();
