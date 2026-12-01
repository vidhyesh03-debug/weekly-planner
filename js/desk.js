/*
 * desk.js: the desk widget as a "dynamic island" (widget.html).
 *
 *   strip   a thin bar across the top of the screen: what you're on, the time
 *           left in the block, the week count, and a progress line along its
 *           bottom edge. Rest the mouse on the middle (the time) to open it.
 *   sheet   drops down from the strip. It opens compact: just the timer
 *           (what's running, flip clock, progress, Start/Pause/Stop). The
 *           arrow under it widens the sheet to show all three columns:
 *             Task   pick any task (this week's from the sheet, or one of your
 *                    own), set Focus / Break / Session to any time, Start,
 *                    Pause, Stop, Done
 *             Clock  flip clock, progress, what comes next
 *             Plan   the task split into steps, each with its own time
 *   full    a full-screen timer (button in the sheet, Esc to leave)
 *
 * Same rules as the main app for this week's tasks (order by assigned_day,
 * carried-over first, read-only apart from Done, sessions logged to the
 * Sessions tab). Your own tasks, plans and the choice of task are kept on
 * this computer only; sessions on your own tasks are not sent to the sheet
 * (the sheet only accepts its own task ids).
 *
 * window.desk exists only inside the Windows app (desktop/preload.js). There
 * the window is click-through except over the island itself, so the strip
 * never gets in the way of the windows underneath.
 */
(function () {
  'use strict';

  const desk = window.desk || null;
  document.body.classList.add(desk ? 'desk' : 'web', 'collapsed');

  const el = {};
  for (const id of ['island', 'strip', 'dot', 'mLabel', 'mTitle', 'hot', 'mTime', 'mRight', 'mProg', 'sheetWrap', 'sheet',
    'fullBtn', 'pinBtn', 'setBtn', 'hideBtn', 'closeBtn', 'cols', 'picker', 'pickBtn', 'pickName', 'pickMeta', 'menu',
    'weekCount', 'weekList', 'ownList', 'ownForm', 'ownNew', 'label', 'headline', 'lengths', 'lWork', 'lBreak', 'lTotal',
    'startBtn', 'pauseBtn', 'stopBtn', 'stepBtn', 'doneBtn', 'status', 'clock', 'pbar', 'pbarFill', 'segments', 'subLeft',
    'subRight', 'thenRow', 'thenKey', 'then', 'planCount', 'pSteps', 'pAdd', 'pNew', 'pNewDur', 'pBreak', 'pSum', 'pClear',
    'pStart', 'settings', 'sUrl', 'sToken', 'sAlpha', 'sAlphaV', 'sFull', 'sFullV', 'sTop', 'sLogin', 'sReserve', 'quitBtn', 'cancelSet',
    'full', 'fLabel', 'fExit', 'fTask', 'fHead', 'fClock', 'fBar', 'fBarFill', 'fSegments', 'fSub', 'fStart', 'fPause',
    'fStop', 'fStep', 'cLabel', 'cName', 'cStart', 'cPause', 'cStop', 'cStep', 'moreBtn']) el[id] = document.getElementById(id);

  let week = null;        // { weekStart, tasks, carryOver } from the API
  let statusMsg = '';

  /* ================= Stored preferences ================= */

  const PREFS_KEY = 'planner.focusPrefs'; // Focus / Break / Session, shared with the main app
  const UI_KEY = 'planner.widgetUi';      // selected task, transparency, …
  const OWN_KEY = 'planner.ownTasks';     // your own tasks: [{ id, task }]
  const PLANS_KEY = 'planner.plans';      // { [taskId]: { brk, steps: [{ id, title, min, done }] } }

  const readJSON = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
  const writeJSON = (k, v) => localStorage.setItem(k, JSON.stringify(v));

  function prefs() {
    const p = readJSON(PREFS_KEY, {});
    return { ...p, total: +p.total || 180, work: +p.work || 40, brk: p.brk !== undefined && p.brk !== '' ? +p.brk : 20 };
  }
  function uiPrefs() { return readJSON(UI_KEY, {}); }
  function setUiPrefs(p) { writeJSON(UI_KEY, { ...uiPrefs(), ...p }); }
  const pct01 = (v, d) => (Number.isFinite(+v) && v !== null && v !== '' ? Math.min(100, Math.max(0, +v)) : d);
  function stripAlpha() { return pct01(uiPrefs().alpha, 62); }   // semi see-through
  function fullAlpha() { return pct01(uiPrefs().fullAlpha, 85); }
  function applyLook(a = stripAlpha(), f = fullAlpha()) {
    document.documentElement.style.setProperty('--alpha', a / 100);
    document.documentElement.style.setProperty('--full-alpha', f / 100);
  }

  /* ================= Durations: any time ================= */

  /**
   * "25" / "25m" / "7 min" -> minutes, "1h", "1h 30m", "1:30" (h:mm),
   * "90s", "2m 30s". Returns minutes (a fraction for seconds) or null.
   */
  function parseDur(text, { allowZero = false, max = 24 * 60 } = {}) {
    const s = String(text).trim().toLowerCase().replace(/\s+/g, ' ');
    if (!s) return null;
    let min = null, m;
    if ((m = s.match(/^(\d+(?:\.\d+)?)$/))) min = +m[1];
    else if ((m = s.match(/^(\d+):([0-5]?\d)$/))) min = +m[1] * 60 + +m[2];
    else if (/^(\d+(\.\d+)?\s*(h|hr|hrs|hour|hours|m|min|mins|minute|minutes|s|sec|secs|seconds?)\s*)+$/.test(s)) {
      min = 0;
      for (const [, n, u] of s.matchAll(/(\d+(?:\.\d+)?)\s*([a-z]+)/g)) {
        min += u[0] === 'h' ? +n * 60 : u[0] === 's' ? +n / 60 : +n;
      }
    }
    if (min === null || !Number.isFinite(min)) return null;
    min = Math.round(min * 60) / 60; // whole seconds
    if (min > max) return null;
    if (min === 0) return allowZero ? 0 : null;
    if (min < 10 / 60) return null; // at least 10 seconds
    return min;
  }
  /** 25 -> "25m", 90 -> "1h 30m", 2.5 -> "2m 30s", 0 -> "0m". */
  function fmtDur(min) {
    const total = Math.round(min * 60);
    const h = Math.floor(total / 3600), mm = Math.floor((total % 3600) / 60), ss = total % 60;
    const parts = [];
    if (h) parts.push(h + 'h');
    if (mm || (!h && !ss)) parts.push(mm + 'm');
    if (ss) parts.push(ss + 's');
    return parts.join(' ');
  }

  /* ================= Tasks: this week's + your own ================= */

  const NO_DAY = '9999-99-99';
  const pad = (n) => String(n).padStart(2, '0');
  function todayStr() { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }

  function sortKey(t) {
    if (t.assigned_day) return t.assigned_day;
    if (week && t.week_start && t.week_start < week.weekStart) return t.week_start;
    return NO_DAY;
  }
  function isCarried(t) { const k = sortKey(t); return k !== NO_DAY && k < todayStr(); }

  function pendingTasks() {
    if (!week) return [];
    return [...week.tasks, ...(week.carryOver || [])]
      .map((t, i) => ({ t, i }))
      .filter(({ t }) => t.status !== 'done')
      .sort((a, b) => (sortKey(a.t) < sortKey(b.t) ? -1 : sortKey(a.t) > sortKey(b.t) ? 1 : a.i - b.i))
      .map(({ t }) => t);
  }
  function findSheetTask(id) {
    if (!week) return null;
    return [...week.tasks, ...(week.carryOver || [])].find((t) => String(t.id) === String(id)) || null;
  }
  const isOwn = (id) => String(id).startsWith('own-');
  function ownTasks() { return readJSON(OWN_KEY, []); }
  function findTask(id) {
    if (id === undefined || id === null) return null;
    return isOwn(id) ? ownTasks().find((t) => t.id === id) || null : findSheetTask(id);
  }
  function counts() {
    const tasks = week ? week.tasks : [];
    return { done: tasks.filter((t) => t.status === 'done').length, total: tasks.length };
  }

  /** The task on screen: the running one, else the one you picked, else the first open one. */
  function currentTask() {
    const v = Timer.view();
    if (v) return findTask(v.taskId) || { id: v.taskId, task: v.taskTitle };
    const t = findTask(uiPrefs().selected);
    if (t && t.status !== 'done') return t;
    return pendingTasks()[0] || null;
  }

  function dayLabel(ymd) {
    const [y, m, d] = ymd.split('-').map(Number);
    return new Date(y, m - 1, d).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
  }
  function metaText(t) {
    if (isOwn(t.id)) return 'Your own task · this PC';
    const parts = [];
    if (t.category) parts.push(t.category);
    if (isCarried(t)) parts.push('carried over from ' + dayLabel(sortKey(t)));
    else if (t.assigned_day) parts.push(dayLabel(t.assigned_day));
    return parts.join(' · ');
  }

  /* ================= Plans (steps) ================= */

  function allPlans() { return readJSON(PLANS_KEY, {}); }
  function defaultBreak() { const b = uiPrefs().planBreak; return Number.isFinite(+b) && b !== null ? +b : 5; }
  function getPlan(id) {
    const p = id === undefined || id === null ? null : allPlans()[id];
    return { brk: defaultBreak(), steps: [], ...(p || {}) };
  }
  function savePlan(id, plan) {
    const all = allPlans();
    if (plan.steps.length) all[id] = plan; else delete all[id];
    writeJSON(PLANS_KEY, all);
  }
  const todo = (plan) => plan.steps.filter((x) => !x.done);
  const planMin = (steps, brk) => (steps.length ? steps.reduce((a, x) => a + x.min, 0) + brk * (steps.length - 1) : 0);
  const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

  /* ================= Flip clocks ================= */

  /** "38:12": minutes (any number of digits) and seconds. */
  function clockText(ms) {
    const t = Math.max(0, Math.ceil(ms / 1000));
    return `${pad(Math.floor(t / 60))}:${pad(t % 60)}`;
  }

  function makeDigit(ch) {
    const d = document.createElement('div');
    d.className = 'd';
    d.innerHTML = '<div class="h t"><span></span></div><div class="h b"><span></span></div>' +
      '<div class="h ft"><span></span></div><div class="h fb"><span></span></div>';
    d.querySelectorAll('span').forEach((s) => (s.textContent = ch));
    d.dataset.v = ch;
    return d;
  }

  /** Old top half folds down, new bottom half folds in, then all settle. */
  function flipTo(d, ch, animate) {
    if (d.dataset.v === ch) return;
    const [t, b, ft, fb] = d.querySelectorAll('span');
    const old = d.dataset.v;
    d.dataset.v = ch;
    clearTimeout(d._done);
    if (!animate) {
      [t, b, ft, fb].forEach((s) => (s.textContent = ch));
      d.classList.remove('flip');
      return;
    }
    t.textContent = ch; b.textContent = old; ft.textContent = old; fb.textContent = ch;
    d.classList.remove('flip');
    void d.offsetWidth;
    d.classList.add('flip');
    d._done = setTimeout(() => {
      [t, b, ft, fb].forEach((s) => (s.textContent = ch));
      d.classList.remove('flip');
    }, 460);
  }

  function makeClock(node) {
    let shape = '';
    return function set(text, animate) {
      const sh = text.replace(/\d/g, '0');
      if (sh !== shape) {
        shape = sh;
        node.textContent = '';
        for (const ch of text) {
          if (ch === ':') {
            const c = document.createElement('div');
            c.className = 'colon';
            c.innerHTML = '<i></i><i></i>';
            node.appendChild(c);
          } else node.appendChild(makeDigit(ch));
        }
        return;
      }
      const digits = node.querySelectorAll('.d');
      let i = 0;
      for (const ch of text) if (ch !== ':') flipTo(digits[i++], ch, animate);
    };
  }
  const setClock = makeClock(el.clock);
  const setFullClock = makeClock(el.fClock);

  /* ================= Progress pieces ================= */

  function show(node, on) { node.hidden = !on; }

  /** One segment per step, as wide as its time; `cur` fills like a bar. */
  function setSteps(node, items, cur, curPct) {
    const key = items.map((x) => x.min + (x.done ? 'd' : '')).join(',') + '/' + cur;
    if (node._key !== key) {
      node._key = key;
      node.textContent = '';
      items.forEach((x, n) => {
        const i = document.createElement('i');
        i.style.flex = `${x.min} 1 0`;
        if (x.done) i.className = 'done';
        else if (n === cur) i.className = 'now';
        node.appendChild(i);
      });
    }
    const c = node.children[cur];
    if (c) c.style.background = curPct === null ? '' : `linear-gradient(90deg, var(--accent) ${curPct}%, var(--accent-dim) 0)`;
  }

  /** Bars glide forward each second but snap back when a new block starts. */
  function setBar(fill, pct) {
    if (pct < (fill._pct || 0)) {
      fill.style.transition = 'none';
      fill.style.width = pct + '%';
      void fill.offsetWidth;
      fill.style.transition = '';
    } else fill.style.width = pct + '%';
    fill._pct = pct;
  }

  function timerState() { return readJSON('planner.timer', null); }

  /* ================= Render ================= */

  /** Everything the views need, worked out once per tick. */
  function snapshot() {
    const v = Timer.view();
    const c = counts();
    const t = currentTask();
    const s = { v, c, t };
    if (v) {
      const st = timerState() || {};
      const len = Math.max(1, (st.blockEnd || v.blockEnd) - (st.blockStart || v.blockEnd));
      s.pct = Math.max(0, Math.min(100, Math.round(100 - (v.blockLeftMs / len) * 100)));
      s.isBreak = v.phase === 'break';
    }
    s.plan = t ? getPlan(t.id) : null;
    s.left = s.plan ? todo(s.plan) : [];
    return s;
  }

  function render() {
    const s = snapshot();
    renderStrip(s);
    renderTaskCol(s);
    renderClockCol(s);
    renderFull(s);
    el.status.textContent = statusMsg;
    const n = s.left.length;
    el.planCount.textContent = n ? `· ${n} step${n > 1 ? 's' : ''} left` : '';
  }

  const weekText = (c) => (c.total ? `${c.done} OF ${c.total} DONE` : '');

  function renderStrip(s) {
    const { v, c, t } = s;
    el.dot.className = 'dot' + (v ? (v.paused ? ' paused' : s.isBreak ? ' break' : ' work') : '');
    el.mProg.className = 'm-prog' + (v && v.paused ? ' paused' : s.isBreak ? ' break' : '');
    if (!Api.isConfigured()) {
      el.mLabel.textContent = 'SETUP';
      el.mTitle.textContent = 'Open the island and add your URL and token in Settings';
      el.mTime.textContent = 'open'; el.mRight.textContent = ''; el.mProg.style.width = '0';
      return;
    }
    if (v) {
      const P = v.plan;
      const tag = P ? (s.isBreak ? `BREAK · THEN ${P.step + 2}/${P.stepCount}` : `STEP ${P.step + 1}/${P.stepCount}`) : s.isBreak ? 'BREAK' : 'FOCUS';
      el.mLabel.textContent = (v.paused ? 'PAUSED · ' : '') + tag;
      el.mLabel.className = 'm-label' + (v.paused || s.isBreak ? ' quiet' : '');
      el.mTitle.textContent = P ? `${P.stepTitle}  ·  ${v.taskTitle}` : v.taskTitle;
      el.mTime.textContent = Timer.fmt(v.blockLeftMs);
      el.mTime.className = 'm-time' + (s.isBreak ? ' break' : '') + (v.paused ? ' idle' : '');
      el.mRight.textContent = `${Timer.fmt(v.totalLeftMs)} LEFT` + (c.total ? '  ·  ' + weekText(c) : '');
      el.mProg.style.width = s.pct + '%';
      return;
    }
    el.mProg.style.width = '0';
    el.mRight.textContent = weekText(c);
    el.mTime.className = 'm-time idle';
    if (!t) {
      el.mLabel.textContent = 'THIS WEEK'; el.mLabel.className = 'm-label quiet';
      el.mTitle.textContent = week ? (c.total ? 'All done for this week' : 'No tasks this week') : 'Loading…';
      el.mTime.textContent = 'open';
      return;
    }
    el.mLabel.textContent = s.left.length ? `PLAN · ${s.left.length} STEP${s.left.length > 1 ? 'S' : ''}` : 'UP NEXT';
    el.mLabel.className = 'm-label quiet';
    el.mTitle.textContent = t.task;
    el.mTime.textContent = Timer.fmt((s.left.length ? s.left[0].min : prefs().work) * 60000);
  }

  function renderTaskCol(s) {
    const { v, t } = s;
    el.pickName.textContent = t ? t.task : (week ? 'Nothing open this week' : 'Loading…');
    el.pickMeta.textContent = t ? (v ? 'In session · ' : '') + metaText(t) : 'Pick one below or add your own';
    el.pickBtn.disabled = !!v;
    if (v) closeMenu();

    const P = v && v.plan;
    if (v) {
      el.label.textContent = (v.paused ? 'PAUSED · ' : '') + (P ? (s.isBreak ? `BREAK · THEN STEP ${P.step + 2} OF ${P.stepCount}` : `STEP ${P.step + 1} OF ${P.stepCount}`) : s.isBreak ? 'ON A BREAK' : 'FOCUSING');
      el.label.className = 'label' + (v.paused || s.isBreak ? ' quiet' : '');
      el.headline.textContent = P ? P.stepTitle : v.taskTitle;
      show(el.headline, true);
    } else {
      const carried = t && !isOwn(t.id) && isCarried(t);
      el.label.textContent = !t ? '' : s.left.length ? `READY · PLAN OF ${s.left.length} STEP${s.left.length > 1 ? 'S' : ''}` :
        s.plan && s.plan.steps.length ? 'ALL STEPS DONE' : carried ? 'READY · CARRIED OVER' : 'READY · POMODORO';
      el.label.className = 'label' + (carried && !s.left.length ? ' carried' : '');
      el.headline.textContent = s.left.length ? `${fmtDur(planMin(s.left, s.plan.brk))} with breaks` : '';
      show(el.headline, !!s.left.length);
    }

    // Focus / Break / Session: only for a normal Pomodoro that isn't running
    const lengths = !v && t && !s.left.length;
    show(el.lengths, !!lengths);
    if (lengths && !el.lengths.contains(document.activeElement)) {
      const p = prefs();
      el.lWork.value = fmtDur(p.work); el.lBreak.value = fmtDur(p.brk); el.lTotal.value = fmtDur(p.total);
    }

    show(el.startBtn, !v && !!t);
    el.startBtn.textContent = s.left.length ? 'Start plan' : 'Start';
    show(el.pauseBtn, !!v); show(el.stopBtn, !!v);
    show(el.stepBtn, !!P);
    el.stepBtn.textContent = s.isBreak ? 'Skip break' : 'Step done';
    show(el.doneBtn, !!t && !P);
    el.doneBtn.classList.toggle('primary', !v && !!s.plan && s.plan.steps.length > 0 && !s.left.length);
    if (!armedKey) el.pauseBtn.textContent = v && v.paused ? 'Resume' : 'Pause';

    // the compact (timer-only) view shows the same, smaller
    el.cLabel.textContent = el.label.textContent;
    el.cLabel.className = el.label.className;
    el.cName.textContent = v ? (P ? P.stepTitle : v.taskTitle) : t ? t.task : (week ? 'Nothing open this week' : 'Loading…');
    show(el.cStart, !v && !!t);
    el.cStart.textContent = el.startBtn.textContent;
    show(el.cPause, !!v); show(el.cStop, !!v); show(el.cStep, !!P);
    el.cStep.textContent = el.stepBtn.textContent;
    if (!armedKey) el.cPause.textContent = el.pauseBtn.textContent;
  }

  function renderClockCol(s) {
    const { v } = s;
    const open = document.body.classList.contains('open');
    if (v) {
      const P = v.plan;
      setClock(clockText(v.blockLeftMs), open && !v.paused && !document.hidden);
      el.clock.className = 'clock' + (s.isBreak ? ' rest' : '') + (v.paused ? ' paused' : '');
      if (P) {
        show(el.pbar, false); show(el.segments, true);
        setSteps(el.segments, P.steps.map((x, i) => ({ min: x.min, done: i < P.stepsDone })), s.isBreak ? -1 : P.step, s.isBreak ? null : s.pct);
        const after = P.steps[P.stepsDone + 1];
        el.thenKey.textContent = 'THEN';
        el.then.textContent = after ? `${after.title} · ${fmtDur(after.min)}` : 'Last step';
        show(el.thenRow, true);
      } else {
        show(el.pbar, true); show(el.segments, false);
        el.pbar.className = 'pbar' + (s.isBreak ? ' rest' : '') + (v.paused ? ' paused' : '');
        setBar(el.pbarFill, s.pct);
        show(el.thenRow, false);
      }
      el.subLeft.textContent = `${Timer.fmt(v.totalLeftMs)} left in ${P ? 'plan' : 'session'}`;
      el.subRight.textContent = (s.isBreak ? 'break ' : '') + s.pct + '%';
      return;
    }
    const first = s.left[0];
    setClock(clockText((first ? first.min : prefs().work) * 60000), false);
    el.clock.className = 'clock idle';
    show(el.pbar, false);
    if (s.plan && s.plan.steps.length) {
      show(el.segments, true);
      setSteps(el.segments, s.plan.steps, s.plan.steps.findIndex((x) => !x.done), null);
      const doneN = s.plan.steps.length - s.left.length;
      el.subLeft.textContent = `${doneN} of ${s.plan.steps.length} steps done`;
      el.subRight.textContent = s.left.length ? fmtDur(planMin(s.left, s.plan.brk)) + ' left' : '100%';
    } else {
      show(el.segments, false);
      const p = prefs();
      el.subLeft.textContent = s.t ? `${fmtDur(p.work)} focus · ${fmtDur(p.brk)} break` : '';
      el.subRight.textContent = s.t ? `${fmtDur(p.total)} session` : '';
    }
    if (first) {
      el.thenKey.textContent = 'FIRST';
      el.then.textContent = `${first.title} · ${fmtDur(first.min)}`;
      show(el.thenRow, true);
    } else show(el.thenRow, false);
  }

  function renderFull(s) {
    if (!document.body.classList.contains('fullscreen')) return;
    const { v, t, c } = s;
    if (v) {
      const P = v.plan;
      el.fLabel.textContent = (v.paused ? 'PAUSED' : s.isBreak ? 'BREAK' : 'FOCUS') + (P ? ` · STEP ${Math.min(P.stepsDone + 1, P.stepCount)} OF ${P.stepCount}` : '');
      el.fTask.textContent = v.taskTitle;
      el.fTask.className = 'f-task' + (s.isBreak || v.paused ? ' quiet' : '');
      el.fHead.textContent = P ? (s.isBreak ? 'Up next: ' + P.stepTitle : P.stepTitle) : s.isBreak ? 'Take a break' : 'Focus';
      setFullClock(clockText(v.blockLeftMs), !v.paused && !document.hidden);
      el.fClock.className = 'clock big' + (s.isBreak ? ' rest' : '') + (v.paused ? ' paused' : '');
      if (P) {
        show(el.fBar, false); show(el.fSegments, true);
        setSteps(el.fSegments, P.steps.map((x, i) => ({ min: x.min, done: i < P.stepsDone })), s.isBreak ? -1 : P.step, s.isBreak ? null : s.pct);
      } else {
        show(el.fBar, true); show(el.fSegments, false);
        el.fBar.className = 'pbar' + (s.isBreak ? ' rest' : '') + (v.paused ? ' paused' : '');
        setBar(el.fBarFill, s.pct);
      }
      el.fSub.textContent = `${Timer.fmt(v.totalLeftMs)} left in ${P ? 'plan' : 'session'} · ${s.pct}%`;
    } else {
      el.fLabel.textContent = 'READY' + (c.total ? ' · ' + weekText(c) : '');
      el.fTask.textContent = t ? metaText(t) : '';
      el.fTask.className = 'f-task quiet';
      el.fHead.textContent = t ? t.task : 'Nothing to start';
      setFullClock(clockText((s.left[0] ? s.left[0].min : prefs().work) * 60000), false);
      el.fClock.className = 'clock big idle';
      show(el.fBar, false);
      show(el.fSegments, !!(s.plan && s.plan.steps.length));
      if (s.plan && s.plan.steps.length) setSteps(el.fSegments, s.plan.steps, s.plan.steps.findIndex((x) => !x.done), null);
      el.fSub.textContent = s.left.length ? `${s.left.length} steps · ${fmtDur(planMin(s.left, s.plan.brk))} with breaks` : '';
    }
    show(el.fStart, !v && !!t);
    el.fStart.textContent = s.left.length ? 'Start plan' : 'Start';
    show(el.fPause, !!v); show(el.fStop, !!v); show(el.fStep, !!(v && v.plan));
    el.fStep.textContent = s.isBreak ? 'Skip break' : 'Step done';
    if (!armedKey) el.fPause.textContent = v && v.paused ? 'Resume' : 'Pause';
  }

  /* ================= Open / close the island ================= */

  // In the Windows app the window lets clicks through except where we say.
  // Closed: only the middle of the strip (the time) catches the mouse, so the
  // title bars of maximised windows underneath stay usable. Open: the island.
  let captured = null;
  function capture(on) {
    if (!desk || captured === on) return;
    captured = on;
    desk.mouse(on);
  }

  let pinned = false, openTimer = 0, closeTimer = 0;
  const isOpen = () => document.body.classList.contains('open');
  const isFull = () => document.body.classList.contains('fullscreen');

  function openIsland() {
    clearTimeout(closeTimer);
    if (isOpen() || isFull()) return;
    document.body.classList.add('open');
    document.body.classList.remove('collapsed');
    capture(true);
    render();
    renderPlan();
  }
  /** Show or hide the Task and Plan blocks either side of the timer. */
  function setWide(on) {
    if (document.body.classList.contains('wide') === on) return;
    document.body.classList.add('widening'); // clip while the width animates
    document.body.classList.toggle('wide', on);
    el.moreBtn.title = on ? 'Hide Task and Plan' : 'Show Task and Plan';
    clearTimeout(setWide._t);
    setWide._t = setTimeout(() => document.body.classList.remove('widening'), 420);
    if (on) renderPlan();
  }
  el.moreBtn.addEventListener('click', () => setWide(!document.body.classList.contains('wide')));

  function closeIsland(force) {
    if (!isOpen()) return;
    if (!force && (pinned || busy())) return;
    setWide(false);
    pinned = false;
    el.pinBtn.classList.remove('on');
    closeMenu();
    closeSettings();
    document.body.classList.remove('open');
    if (document.activeElement && el.island.contains(document.activeElement)) document.activeElement.blur();
    setTimeout(() => { if (!isOpen()) document.body.classList.add('collapsed'); }, 320);
    if (!isFull()) capture(false);
  }
  /** Don't fold away while you're typing, a list is open or a step is being dragged. */
  function busy() {
    const a = document.activeElement;
    return (a && el.island.contains(a) && a.matches('input')) || !el.menu.hidden || !!dragging;
  }

  el.hot.addEventListener('mouseenter', () => {
    capture(true);
    clearTimeout(openTimer);
    openTimer = setTimeout(openIsland, 220);
  });
  el.hot.addEventListener('mouseleave', () => { clearTimeout(openTimer); if (!isOpen()) capture(false); });
  el.strip.addEventListener('click', openIsland); // e.g. in a browser
  el.island.addEventListener('mouseenter', () => { if (isOpen()) { clearTimeout(closeTimer); capture(true); } });
  // Fold away a moment after the mouse leaves (checked again when the time
  // comes, so moving back in, typing, or an open list keeps it open).
  el.island.addEventListener('mouseleave', () => {
    if (!isOpen()) return;
    capture(false); // clicks outside the island go to the apps underneath
    clearTimeout(closeTimer);
    closeTimer = setTimeout(() => { if (!el.island.matches(':hover')) closeIsland(false); }, 650);
  });
  // You clicked into another app: fold away (unless kept open).
  window.addEventListener('blur', () => {
    if (isOpen() && !pinned && !isFull() && !el.island.matches(':hover')) closeIsland(true);
  });
  el.pinBtn.addEventListener('click', () => { pinned = !pinned; el.pinBtn.classList.toggle('on', pinned); });
  el.closeBtn.addEventListener('click', () => closeIsland(true));

  /* ================= Task picker ================= */

  function openMenu() {
    if (el.pickBtn.disabled) return;
    buildMenu();
    el.menu.hidden = false;
  }
  function closeMenu() { el.menu.hidden = true; }
  el.pickBtn.addEventListener('click', (e) => { e.stopPropagation(); el.menu.hidden ? openMenu() : closeMenu(); });
  document.addEventListener('click', (e) => { if (!el.menu.hidden && !el.picker.contains(e.target)) closeMenu(); });

  const CROSS = '<svg viewBox="0 0 16 16"><path d="M5 5l6 6M11 5l-6 6"/></svg>';

  function taskItem(t) {
    const li = document.createElement('li');
    li.dataset.id = t.id;
    const cur = currentTask();
    if (cur && String(cur.id) === String(t.id)) li.className = 'sel';
    const name = document.createElement('span');
    name.className = 't';
    name.textContent = t.task;
    li.appendChild(name);
    const n = todo(getPlan(t.id)).length;
    if (n) { const b = document.createElement('span'); b.className = 'badge'; b.textContent = `${n} step${n > 1 ? 's' : ''}`; li.appendChild(b); }
    if (!isOwn(t.id)) {
      const d = document.createElement('span');
      d.className = 'd' + (isCarried(t) ? ' carried' : '');
      d.textContent = isCarried(t) ? 'carried over' : t.assigned_day ? dayLabel(t.assigned_day) : 'any day';
      li.appendChild(d);
    } else {
      const x = document.createElement('button');
      x.type = 'button'; x.className = 'tool x'; x.title = 'Remove this task'; x.innerHTML = CROSS;
      li.appendChild(x);
    }
    return li;
  }

  function buildMenu() {
    const c = counts();
    el.weekCount.textContent = c.total ? `${c.done} of ${c.total} done` : '';
    el.weekList.textContent = '';
    const pending = pendingTasks();
    if (!pending.length) {
      const li = document.createElement('li');
      li.className = 'empty';
      li.textContent = week ? 'Nothing open this week.' : 'Loading…';
      el.weekList.appendChild(li);
    }
    pending.forEach((t) => el.weekList.appendChild(taskItem(t)));
    el.ownList.textContent = '';
    ownTasks().forEach((t) => el.ownList.appendChild(taskItem(t)));
  }

  function selectTask(id) {
    setUiPrefs({ selected: id });
    closeMenu();
    render();
    renderPlan();
  }
  for (const list of [el.weekList, el.ownList]) {
    list.addEventListener('click', (e) => {
      const li = e.target.closest('li[data-id]');
      if (!li) return;
      e.stopPropagation();
      if (e.target.closest('.x')) { removeOwn(li.dataset.id); buildMenu(); render(); renderPlan(); return; }
      selectTask(li.dataset.id);
    });
  }
  el.ownForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const task = el.ownNew.value.trim();
    if (!task) return;
    const t = { id: 'own-' + newId(), task };
    writeJSON(OWN_KEY, [...ownTasks(), t]);
    el.ownNew.value = '';
    el.ownNew.blur();
    selectTask(t.id);
  });
  function removeOwn(id) {
    const v = Timer.view();
    if (v && String(v.taskId) === id) { setStatus('Stop the session first.'); return; }
    writeJSON(OWN_KEY, ownTasks().filter((t) => t.id !== id));
    savePlan(id, { steps: [] });
    if (uiPrefs().selected === id) setUiPrefs({ selected: null });
  }

  /* ================= Focus / Break / Session lengths ================= */

  function saveLengths() {
    const work = parseDur(el.lWork.value), brk = parseDur(el.lBreak.value, { allowZero: true });
    let total = parseDur(el.lTotal.value);
    el.lWork.classList.toggle('bad', work === null);
    el.lBreak.classList.toggle('bad', brk === null);
    el.lTotal.classList.toggle('bad', total === null);
    if (work === null || brk === null || total === null) return;
    if (total < work) total = work;
    writeJSON(PREFS_KEY, { ...prefs(), work, brk, total });
    el.lWork.value = fmtDur(work); el.lBreak.value = fmtDur(brk); el.lTotal.value = fmtDur(total);
    render();
  }
  for (const i of [el.lWork, el.lBreak, el.lTotal]) {
    i.addEventListener('change', saveLengths);
    i.addEventListener('keydown', (e) => { if (e.key === 'Enter') i.blur(); });
  }

  /* ================= Actions ================= */

  // Done, Stop and Clear need a second press within 3 s ("Sure?").
  let armedKey = null, armedTimer = 0;
  function confirmTap(btn, key, label) {
    if (armedKey === key) { disarm(); return true; }
    disarm();
    armedKey = key;
    btn.dataset.label = label;
    btn.textContent = 'Sure?';
    btn.classList.add('armed');
    armedTimer = setTimeout(() => { disarm(); render(); }, 3000);
    return false;
  }
  function disarm() {
    clearTimeout(armedTimer);
    for (const b of [el.doneBtn, el.stopBtn, el.fStop, el.cStop, el.pClear]) {
      if (b.classList.contains('armed')) { b.textContent = b.dataset.label; b.classList.remove('armed'); }
    }
    armedKey = null;
  }

  function askNotify() {
    if (!desk && 'Notification' in window && Notification.permission === 'default') Notification.requestPermission();
  }

  /** Start on the task on screen: its plan if it has unticked steps, else a Pomodoro. */
  function start() {
    const t = currentTask();
    if (!t || Timer.isRunning()) return;
    unlockAudio();
    askNotify();
    const plan = getPlan(t.id);
    const steps = todo(plan);
    if (steps.length) {
      Timer.start({ taskId: t.id, taskTitle: t.task, breakMin: plan.brk, steps: steps.map(({ id, title, min }) => ({ id, title, min })) });
    } else {
      const p = prefs();
      Timer.start({ taskId: t.id, taskTitle: t.task, totalMin: p.total, workMin: p.work, breakMin: p.brk });
    }
  }

  function togglePause() {
    const v = Timer.view();
    if (v) v.paused ? Timer.resume() : Timer.pause();
  }
  function stop(btn) {
    if (!confirmTap(btn, 'stop', 'Stop')) return;
    Timer.stop();
  }
  function stepDone() { unlockAudio(); Timer.skip(); }

  /** Marks the task on screen done: in the sheet, or removes your own task. */
  async function done() {
    const t = currentTask();
    if (!t) return;
    if (!confirmTap(el.doneBtn, 'done', 'Done')) return;
    if (Timer.view()) Timer.stop(); // ends and logs the session first
    if (uiPrefs().selected === t.id) setUiPrefs({ selected: null });
    if (isOwn(t.id)) {
      removeOwn(t.id);
      chime('done');
      render(); renderPlan();
      return;
    }
    const task = findSheetTask(t.id);
    const before = task ? task.status : null;
    if (task) task.status = 'done';
    setStatus('');
    render(); renderPlan();
    try {
      await Api.markDone(t.id);
      chime('done');
      loadWeek();
    } catch (err) {
      if (task) task.status = before;
      setStatus("Couldn't save: " + err.message);
      render();
    }
  }

  function setStatus(msg) { statusMsg = msg; el.status.textContent = msg; }

  el.startBtn.addEventListener('click', start);
  el.pauseBtn.addEventListener('click', togglePause);
  el.stopBtn.addEventListener('click', () => stop(el.stopBtn));
  el.stepBtn.addEventListener('click', stepDone);
  el.doneBtn.addEventListener('click', done);
  el.fStart.addEventListener('click', start);
  el.fPause.addEventListener('click', togglePause);
  el.fStop.addEventListener('click', () => stop(el.fStop));
  el.fStep.addEventListener('click', stepDone);
  el.cStart.addEventListener('click', start);
  el.cPause.addEventListener('click', togglePause);
  el.cStop.addEventListener('click', () => stop(el.cStop));
  el.cStep.addEventListener('click', stepDone);

  /* ================= Timer events ================= */

  Timer.on('change', () => { render(); renderPlanSummary(); });

  Timer.on('switch', ({ phase, first }) => {
    const v = Timer.view();
    if (first) return chime('work');
    chime(phase === 'break' ? 'break' : 'work');
    if (v && v.plan) {
      if (phase === 'break') notify('Step done · break time', `Up next: ${v.plan.stepTitle}`);
      else notify(`Step ${v.plan.step + 1} of ${v.plan.stepCount}`, v.plan.stepTitle);
      return;
    }
    notify(phase === 'break' ? 'Break time' : 'Back to focus', v ? v.taskTitle : '');
  });

  // A planned step's time ended (or Step done was pressed): tick it.
  Timer.on('step', (e) => {
    const plan = getPlan(e.taskId);
    const x = plan.steps.find((y) => y.id === e.id);
    if (x && !x.done) { x.done = true; savePlan(e.taskId, plan); }
    renderPlan();
  });

  Timer.on('finish', (s) => {
    if (!s) return;
    chime('done');
    const plan = getPlan(s.task_id);
    if (s.completed && plan.steps.length && !todo(plan).length) notify('All steps done', `${s.taskTitle} · mark it Done when you're happy with it`);
    else notify('Session finished', `${s.taskTitle} · ${s.work_min} min worked`);
    // The sheet only takes its own tasks; sessions on your own tasks stay here.
    if (s.work_min >= 1 && !isOwn(s.task_id)) {
      const { taskTitle, ...row } = s;
      Api.logSession(row).catch(() => {});
    }
    renderPlan();
  });

  function notify(title, body) {
    try {
      if ('Notification' in window && Notification.permission === 'granted') new Notification(title, { body, silent: true });
    } catch { /* not supported */ }
  }

  /* ================= Sound: a soft generated chime ================= */

  let audioCtx = null;
  function unlockAudio() {
    try {
      audioCtx ||= new (window.AudioContext || window.webkitAudioContext)();
      if (audioCtx.state === 'suspended') audioCtx.resume();
    } catch { /* no audio */ }
  }
  function chime(kind) {
    if (!audioCtx) unlockAudio();
    if (!audioCtx) return;
    const notes = kind === 'break' ? [660, 523] : kind === 'done' ? [523, 659, 784] : [523, 660];
    notes.forEach((f, i) => {
      const t = audioCtx.currentTime + i * 0.35;
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = 'sine';
      osc.frequency.value = f;
      gain.gain.setValueAtTime(0, t);
      gain.gain.linearRampToValueAtTime(0.16, t + 0.04);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 1.2);
      osc.connect(gain).connect(audioCtx.destination);
      osc.start(t);
      osc.stop(t + 1.3);
    });
  }

  /* ================= Plan column ================= */

  const GRIP = '<svg viewBox="0 0 8 14"><circle cx="2" cy="2" r="1.2"/><circle cx="6" cy="2" r="1.2"/><circle cx="2" cy="7" r="1.2"/>' +
    '<circle cx="6" cy="7" r="1.2"/><circle cx="2" cy="12" r="1.2"/><circle cx="6" cy="12" r="1.2"/></svg>';
  const TICK = '<svg viewBox="0 0 10 10"><path d="M2 5.2l2 2L8 3"/></svg>';

  const planId = () => { const t = currentTask(); return t ? t.id : undefined; };

  /** Redraws the step list (not while typing in it). */
  function renderPlan() {
    const id = planId();
    const none = id === undefined;
    el.pNew.disabled = none; el.pNewDur.disabled = none; el.pBreak.disabled = none;
    if (el.pSteps.contains(document.activeElement)) { renderPlanSummary(); return; }
    const plan = getPlan(id);
    const v = Timer.view();
    const live = v && v.plan && String(v.taskId) === String(id);
    const nowId = live && v.phase === 'work' ? v.plan.steps[v.plan.step].id : null;

    el.pSteps.textContent = '';
    if (!plan.steps.length) {
      const li = document.createElement('li');
      li.className = 'empty';
      li.textContent = none ? 'Pick a task first.' : 'Split this task into steps, each with its own time.';
      el.pSteps.appendChild(li);
    }
    plan.steps.forEach((x) => {
      const li = document.createElement('li');
      li.dataset.id = x.id;
      li.className = (x.done ? 'done' : '') + (x.id === nowId ? ' now' : '');
      li.innerHTML = `<span class="grip" title="Drag to reorder">${GRIP}</span>` +
        `<button type="button" class="tick" title="${x.done ? 'Mark as not done' : 'Mark as done'}">${TICK}</button>` +
        '<input class="title" maxlength="120" spellcheck="false">' +
        '<input class="dur" title="Any time: 25, 7m, 1h 30m, 1:30, 90s" spellcheck="false">' +
        `<button type="button" class="tool x" title="Remove step">${CROSS}</button>`;
      li.querySelector('.title').value = x.title;
      li.querySelector('.dur').value = fmtDur(x.min);
      el.pSteps.appendChild(li);
    });
    if (document.activeElement !== el.pBreak) el.pBreak.value = fmtDur(plan.brk);
    if (document.activeElement !== el.pNewDur && !el.pNewDur.value) el.pNewDur.value = fmtDur(uiPrefs().stepMin || 25);
    renderPlanSummary();
  }

  function renderPlanSummary() {
    const id = planId();
    const plan = getPlan(id);
    const left = todo(plan);
    const v = Timer.view();
    const live = v && v.plan && String(v.taskId) === String(id);
    const focus = left.reduce((a, x) => a + x.min, 0);
    const breaks = left.length > 1 ? plan.brk * (left.length - 1) : 0;
    const at = (ms) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

    let html = '';
    if (live) {
      const where = v.phase === 'break' ? `break, then step <b>${v.plan.step + 2} of ${v.plan.stepCount}</b>` : `step <b>${v.plan.step + 1} of ${v.plan.stepCount}</b>`;
      html = `Running · ${where} · ends around <b>${at(Date.now() + v.totalLeftMs)}</b>`;
    } else if (plan.steps.length && !left.length) html = '<b>Every step is ticked.</b> Mark the task Done.';
    else if (left.length) {
      html = `<b>${left.length} step${left.length > 1 ? 's' : ''}</b> · <b>${fmtDur(focus)}</b> focus` +
        (breaks ? ` + ${fmtDur(breaks)} breaks` : '') + ` · done around <b>${at(Date.now() + (focus + breaks) * 60000)}</b>`;
    }
    if (plan.steps.length) {
      const parts = [];
      plan.steps.forEach((x, i) => {
        if (i && plan.brk) parts.push(`<i class="br" style="flex:${plan.brk} 1 0"></i>`);
        parts.push(`<i class="${x.done ? 'done' : ''}" style="flex:${x.min} 1 0"></i>`);
      });
      html += `<div class="p-strip">${parts.join('')}</div>`;
    }
    if (el.pSum._html !== html) { el.pSum.innerHTML = html; el.pSum._html = html; }

    const running = Timer.isRunning();
    el.pStart.disabled = running || !left.length;
    el.pStart.textContent = live ? 'Running' : 'Start plan';
    el.pClear.disabled = !plan.steps.some((x) => x.done);
  }

  function editPlan(fn, redraw = true) {
    const id = planId();
    if (id === undefined) return;
    const plan = getPlan(id);
    fn(plan);
    savePlan(id, plan);
    if (redraw) { const a = document.activeElement; if (el.pSteps.contains(a)) a.blur(); renderPlan(); } else renderPlanSummary();
    render();
  }
  const stepOf = (plan, node) => plan.steps.find((x) => x.id === node.closest('li').dataset.id);

  el.pAdd.addEventListener('submit', (e) => {
    e.preventDefault();
    const title = el.pNew.value.trim();
    const min = parseDur(el.pNewDur.value);
    el.pNewDur.classList.toggle('bad', min === null);
    if (!title || min === null) return;
    setUiPrefs({ stepMin: min });
    el.pNewDur.value = fmtDur(min);
    editPlan((p) => p.steps.push({ id: newId(), title, min, done: false }));
    el.pNew.value = '';
    el.pNew.focus();
    el.pSteps.scrollTop = el.pSteps.scrollHeight;
  });
  el.pNewDur.addEventListener('change', () => {
    const min = parseDur(el.pNewDur.value);
    el.pNewDur.classList.toggle('bad', min === null);
    if (min !== null) el.pNewDur.value = fmtDur(min);
  });

  el.pSteps.addEventListener('click', (e) => {
    if (e.target.closest('.tick')) editPlan((p) => { const x = stepOf(p, e.target); x.done = !x.done; });
    else if (e.target.closest('.x')) editPlan((p) => { const x = stepOf(p, e.target); p.steps.splice(p.steps.indexOf(x), 1); });
  });
  el.pSteps.addEventListener('change', (e) => {
    const t = e.target;
    if (t.classList.contains('title')) {
      const title = t.value.trim();
      if (!title) { t.value = stepOf(getPlan(planId()), t).title; return; }
      editPlan((p) => { stepOf(p, t).title = title; }, false);
    } else if (t.classList.contains('dur')) {
      const min = parseDur(t.value);
      t.classList.toggle('bad', min === null);
      if (min === null) return;
      t.value = fmtDur(min);
      editPlan((p) => { stepOf(p, t).min = min; }, false);
    }
  });
  el.pSteps.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.matches('input')) e.target.blur(); });
  el.pSteps.addEventListener('focusout', () => setTimeout(() => { if (!el.pSteps.contains(document.activeElement)) renderPlan(); }, 0));

  // Reorder by dragging the grip (pointer events).
  let dragging = null;
  function clearOver() { el.pSteps.querySelectorAll('.over-top, .over-bottom').forEach((n) => n.classList.remove('over-top', 'over-bottom')); }
  el.pSteps.addEventListener('pointerdown', (e) => {
    const g = e.target.closest('.grip');
    if (!g || e.button !== 0) return;
    e.preventDefault();
    const li = g.closest('li');
    dragging = { id: li.dataset.id, target: null, side: null };
    li.classList.add('drag');
    g.setPointerCapture(e.pointerId);
  });
  el.pSteps.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    clearOver();
    dragging.target = null;
    for (const li of el.pSteps.querySelectorAll('li[data-id]')) {
      const r = li.getBoundingClientRect();
      if (e.clientY >= r.top && e.clientY < r.bottom) {
        if (li.dataset.id === dragging.id) return;
        dragging.target = li.dataset.id;
        dragging.side = e.clientY < r.top + r.height / 2 ? 'top' : 'bottom';
        li.classList.add('over-' + dragging.side);
        return;
      }
    }
  });
  function endDrag() {
    if (!dragging) return;
    const { id, target, side } = dragging;
    dragging = null;
    clearOver();
    el.pSteps.querySelectorAll('.drag').forEach((n) => n.classList.remove('drag'));
    if (!target) return;
    editPlan((p) => {
      const [x] = p.steps.splice(p.steps.findIndex((y) => y.id === id), 1);
      const to = p.steps.findIndex((y) => y.id === target);
      p.steps.splice(side === 'top' ? to : to + 1, 0, x);
    });
  }
  el.pSteps.addEventListener('pointerup', endDrag);
  el.pSteps.addEventListener('pointercancel', () => { if (dragging) { dragging.target = null; endDrag(); } });

  el.pBreak.addEventListener('change', () => {
    const brk = parseDur(el.pBreak.value, { allowZero: true, max: 240 });
    el.pBreak.classList.toggle('bad', brk === null);
    if (brk === null) return;
    el.pBreak.value = fmtDur(brk);
    setUiPrefs({ planBreak: brk });
    editPlan((p) => { p.brk = brk; }, false);
  });
  el.pBreak.addEventListener('keydown', (e) => { if (e.key === 'Enter') el.pBreak.blur(); });
  el.pClear.addEventListener('click', () => {
    if (!confirmTap(el.pClear, 'clear', 'Clear ticked')) return;
    editPlan((p) => { p.steps = p.steps.filter((x) => !x.done); });
  });
  el.pStart.addEventListener('click', start);

  /** Plans for tasks that have gone (done last week, removed) are dropped. */
  function prunePlans() {
    const all = allPlans();
    const v = Timer.view();
    let changed = false;
    for (const id of Object.keys(all)) {
      if (!findTask(id) && !(v && String(v.taskId) === id)) { delete all[id]; changed = true; }
    }
    if (changed) writeJSON(PLANS_KEY, all);
  }

  /* ================= Full screen ================= */

  function enterFull() {
    closeIsland(true);
    document.body.classList.add('fullscreen');
    show(el.full, true);
    if (desk) { captured = null; capture(true); desk.full(true); }
    else if (document.documentElement.requestFullscreen) document.documentElement.requestFullscreen().catch(() => {});
    render();
  }
  function exitFull() {
    if (!isFull()) return;
    document.body.classList.remove('fullscreen');
    show(el.full, false);
    if (desk) { desk.full(false); captured = null; capture(false); }
    else if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    render();
  }
  el.fullBtn.addEventListener('click', enterFull);
  el.fExit.addEventListener('click', exitFull);
  document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement && !desk) exitFull(); });

  /* ================= Settings ================= */

  async function openSettings() {
    const cfg = Api.getConfig();
    el.sUrl.value = cfg.url || '';
    el.sToken.value = cfg.token || '';
    el.sAlpha.value = stripAlpha(); el.sFull.value = fullAlpha();
    showLook();
    if (desk) {
      const s = await desk.getSettings();
      el.sTop.checked = s.alwaysOnTop;
      el.sLogin.checked = s.openAtLogin;
      el.sReserve.checked = s.reserve;
      el.sReserve.disabled = !s.canReserve;
    }
    setWide(true);
    show(el.cols, false);
    show(el.settings, true);
    el.setBtn.classList.add('on');
  }
  function closeSettings() {
    if (el.settings.hidden) return;
    show(el.settings, false);
    show(el.cols, true);
    el.setBtn.classList.remove('on');
    applyLook(); // undo an unsaved preview
  }
  function showLook() {
    el.sAlphaV.textContent = `${el.sAlpha.value}% dark · ${100 - el.sAlpha.value}% see-through`;
    el.sFullV.textContent = `${el.sFull.value}% dark`;
    applyLook(+el.sAlpha.value, +el.sFull.value);
  }
  el.sAlpha.addEventListener('input', showLook);
  el.sFull.addEventListener('input', showLook);
  el.setBtn.addEventListener('click', () => (el.settings.hidden ? openSettings() : closeSettings()));
  el.cancelSet.addEventListener('click', closeSettings);

  el.settings.addEventListener('submit', async (e) => {
    e.preventDefault();
    const url = el.sUrl.value.trim(), token = el.sToken.value.trim();
    if (url && !/^https:\/\/|^http:\/\/localhost[:/]/.test(url)) return setStatus('The URL should start with https://');
    setUiPrefs({ alpha: +el.sAlpha.value, fullAlpha: +el.sFull.value });
    const cfg = Api.getConfig();
    const changed = url !== cfg.url || token !== cfg.token;
    Api.setConfig({ url, token });
    if (desk) await desk.setSettings({ alwaysOnTop: el.sTop.checked, openAtLogin: el.sLogin.checked, reserve: el.sReserve.checked });
    closeSettings();
    setStatus('');
    if (changed) { week = null; loadWeek(); }
  });

  /* ================= Data ================= */

  let loading = false, lastLoad = 0;
  async function loadWeek() {
    if (!Api.isConfigured()) { render(); return; }
    if (loading) return;
    loading = true;
    try {
      const r = await Api.getWeek();
      week = r.data;
      setStatus(r.cached ? 'Offline: showing the last saved tasks.' : '');
      if (!r.cached) prunePlans();
      lastLoad = Date.now();
      Api.flushOutbox();
    } catch (err) {
      setStatus(err.message);
    } finally {
      loading = false;
      render();
      renderPlan();
      if (!el.menu.hidden) buildMenu();
    }
  }

  /* ================= Wiring ================= */

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (isFull()) return exitFull();
    if (!el.menu.hidden) return closeMenu();
    if (isOpen()) closeIsland(true);
  });

  if (desk) {
    show(el.hideBtn, true);
    show(el.quitBtn, true);
    el.hideBtn.addEventListener('click', () => { closeIsland(true); desk.hide(); });
    el.quitBtn.addEventListener('click', () => desk.quit());
  }

  // Another tab (e.g. the main app) started or stopped a session.
  window.addEventListener('storage', (e) => { if (e.key === 'planner.timer') location.reload(); });

  // Refresh the week when coming back, and every 5 minutes.
  window.addEventListener('focus', () => { if (Date.now() - lastLoad > 30000) loadWeek(); });
  setInterval(loadWeek, 5 * 60 * 1000);
  setInterval(() => { Timer.tick(); render(); renderPlanSummary(); }, 1000);

  applyLook();
  Timer.tick();
  render();
  renderPlan();
  loadWeek();
  if (!Api.isConfigured()) { openIsland(); pinned = true; el.pinBtn.classList.add('on'); openSettings(); }
})();
