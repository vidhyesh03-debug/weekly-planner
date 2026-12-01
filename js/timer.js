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
 *   start({taskId, taskTitle, steps: [{id, title, min}], breakMin})
 *                     -> a planned session: each step is one focus block of
 *                        its own length, with a break between steps
 *   pause() / resume() / skip() / stop()
 *   tick()            -> advance blocks if due; call often
 *   view()            -> numbers for display (or null when idle)
 *   on(event, fn)     -> 'switch' (new phase), 'finish' (summary), 'change',
 *                        'step' (a planned step's focus block ended)
 */
(function () {
  const KEY = 'planner.timer';
  const MIN = 60 * 1000;
  const listeners = { switch: [], finish: [], change: [], step: [] };
  let s = load();

  function load() { try { return JSON.parse(localStorage.getItem(KEY)); } catch { return null; } }
  function save() { s ? localStorage.setItem(KEY, JSON.stringify(s)) : localStorage.removeItem(KEY); }
  function emit(ev, data) { listeners[ev].forEach((fn) => fn(data)); }
  function on(ev, fn) { listeners[ev].push(fn); }

  function start(o) {
    if (o.steps && o.steps.length) return startSteps(o);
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

  /* ---------- planned sessions (steps) ---------- */

  function startSteps(o) {
    const now = Date.now();
    const steps = o.steps.map((x) => ({ id: x.id, title: x.title, min: Math.max(1 / 6, +x.min || 1) })); // at least 10 s
    s = {
      taskId: o.taskId,
      taskTitle: o.taskTitle,
      steps,
      step: 0,
      workMin: steps[0].min,
      breakMin: Math.max(0, +o.breakMin || 0),
      startedAt: now,
      phase: 'work',
      blockStart: now,
      blockEnd: now + steps[0].min * MIN,
      paused: false,
      pausedAt: 0,
      workMs: 0,
      breakMs: 0,
    };
    s.totalMin = steps.reduce((a, x) => a + x.min, 0) + s.breakMin * (steps.length - 1);
    s.sessionEnd = s.blockEnd + restMs();
    save();
    emit('switch', { phase: 'work', first: true });
    emit('change');
  }

  /** Planned time after the current block (steps mode). */
  function restMs() {
    let ms = 0;
    for (let j = s.step + 1; j < s.steps.length; j++) {
      // the break before step j has already started if we are in it
      if (!(s.phase === 'break' && j === s.step + 1)) ms += s.breakMin * MIN;
      ms += s.steps[j].min * MIN;
    }
    return ms;
  }

  /** True when the current block is the last one of the session. */
  function lastBlock(at) {
    if (s.steps) return s.phase === 'work' && s.step >= s.steps.length - 1;
    return at >= s.sessionEnd;
  }

  // 'step' events are sent after the state is saved, so listeners see it.
  let stepQueue = [];
  function stepDone() {
    const x = s.steps[s.step];
    stepQueue.push({ taskId: s.taskId, index: s.step, id: x.id, title: x.title });
  }
  function flushSteps() {
    const q = stepQueue;
    stepQueue = [];
    q.forEach((e) => emit('step', e));
  }

  /** Adds the elapsed part of the current block to the totals. */
  function closeBlock(at) {
    const ms = Math.max(0, at - s.blockStart);
    if (s.phase === 'work') s.workMs += ms; else s.breakMs += ms;
  }

  /** Starts the next block at time `at` (work -> break -> work ...). */
  function nextBlock(at) {
    if (s.steps) return nextStep(at);
    const next = s.phase === 'work' && s.breakMin > 0 ? 'break' : 'work';
    const len = (next === 'work' ? s.workMin : s.breakMin) * MIN;
    s.phase = next;
    s.blockStart = at;
    s.blockEnd = Math.min(at + len, s.sessionEnd);
  }

  function nextStep(at) {
    if (s.phase === 'work') {
      stepDone();
      if (s.breakMin > 0) s.phase = 'break';
      else s.step++;
    } else {
      s.phase = 'work';
      s.step++;
    }
    const len = (s.phase === 'work' ? s.steps[s.step].min : s.breakMin) * MIN;
    s.workMin = s.steps[Math.min(s.step + (s.phase === 'break' ? 1 : 0), s.steps.length - 1)].min;
    s.blockStart = at;
    s.blockEnd = at + len;
    s.sessionEnd = s.blockEnd + restMs();
  }

  /** Moves through any blocks that have ended. Safe to call any time. */
  function tick() {
    if (!s || s.paused) return;
    const now = Date.now();
    let switched = false;
    // A while loop, because after a long sleep several blocks may have passed.
    while (s && now >= s.blockEnd) {
      closeBlock(s.blockEnd);
      if (lastBlock(s.blockEnd)) return finish(true);
      nextBlock(s.blockEnd);
      switched = true;
    }
    if (switched) {
      save();
      flushSteps();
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
    if (lastBlock(now)) return finish(true);
    nextBlock(now);
    save();
    flushSteps();
    emit('switch', { phase: s.phase });
    emit('change');
  }

  function stop() {
    if (!s) return;
    closeBlock(s.paused ? s.pausedAt : Date.now());
    finish(false);
  }

  function finish(completed) {
    if (completed && s.steps && s.phase === 'work') stepDone();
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
    flushSteps();
    emit('finish', summary);
    emit('change');
  }

  /** Numbers for the UI. */
  function view() {
    if (!s) return null;
    const now = s.paused ? s.pausedAt : Date.now();
    const plan = s.steps ? {
      step: s.step,
      stepCount: s.steps.length,
      steps: s.steps,
      // during a break, the step coming up
      stepTitle: s.steps[Math.min(s.step + (s.phase === 'break' ? 1 : 0), s.steps.length - 1)].title,
      stepsDone: s.step + (s.phase === 'break' ? 1 : 0),
    } : null;
    return {
      plan,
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
