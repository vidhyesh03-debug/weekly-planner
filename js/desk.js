/*
 * desk.js: the desk widget (widget.html).
 *
 * Shows one card:
 *   idle     NOW · current task · flip clock set to the work length ·
 *            week bar (one segment per task) · NEXT · [Start focus] [Done]
 *   running  Focus/Rest pill · task · flip clock counting down the block ·
 *            live block progress · time left in session · NEXT ·
 *            [Pause] [Stop] [Done]
 *   plan     a task split into steps, each with its own focus time and a
 *            break between steps (the list icon). Steps are kept on this
 *            computer only; the sheet just gets the usual session row.
 *
 * Same rules as the main app: tasks ordered by assigned_day (blank last),
 * anything from an earlier day carried over to the top, read-only apart from
 * Done, sessions logged to the Sessions tab. Uses api.js and timer.js.
 *
 * window.desk exists only inside the Windows app (desktop/preload.js); in a
 * browser the page works the same, minus always-on-top and start-at-sign-in.
 */
(function () {
  'use strict';

  const desk = window.desk || null;
  document.body.classList.add(desk ? 'desk' : 'web');

  // Element refs are cached once, because the card can move into a
  // Picture-in-Picture window (another document) when popped out.
  const el = {};
  for (const id of ['card', 'pill', 'corner', 'popBtn', 'planBtn', 'compactBtn', 'setBtn', 'hideBtn', 'label', 'task', 'meta',
    'clock', 'units', 'bar', 'barFill', 'segments', 'subLeft', 'subRight', 'nextRow', 'nextKey', 'next', 'startBtn', 'pauseBtn',
    'stopBtn', 'stepBtn', 'doneBtn', 'status', 'plan', 'closePlan', 'pTask', 'pSteps', 'pAdd', 'pNew', 'pNewMin',
    'pPresets', 'pBreak', 'pSum', 'pClear', 'pStart', 'pNote', 'settings', 'closeSet', 'sUrl', 'sToken', 'sTotal', 'sWork', 'sBreak', 'sTop',
    'sLogin', 'quitBtn']) el[id] = document.getElementById(id);

  let week = null;        // { weekStart, tasks, carryOver } from the API
  let statusMsg = '';
  let pipWin = null;      // Picture-in-Picture window when popped out (browser)

  /* ================= Preferences ================= */

  const PREFS_KEY = 'planner.focusPrefs'; // shared with the main app
  const UI_KEY = 'planner.widgetUi';

  function prefs() {
    const p = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}');
    return {
      ...p,
      total: +p.total || 180,
      work: +p.work || 40,
      brk: p.brk !== undefined && p.brk !== '' ? +p.brk : 20,
    };
  }
  function uiPrefs() { return JSON.parse(localStorage.getItem(UI_KEY) || '{}'); }
  function setUiPrefs(p) { localStorage.setItem(UI_KEY, JSON.stringify({ ...uiPrefs(), ...p })); }

  /* ================= Session plans (this computer only) ================= */

  // { [taskId]: { brk: 5, steps: [{ id, title, min, done }] } }
  const PLANS_KEY = 'planner.plans';
  const clamp = (n, lo, hi, dflt) => (Number.isFinite(+n) && n !== '' ? Math.min(hi, Math.max(lo, Math.round(+n))) : dflt);

  function allPlans() { try { return JSON.parse(localStorage.getItem(PLANS_KEY)) || {}; } catch { return {}; } }
  function defaultBreak() { return clamp(uiPrefs().planBreak, 0, 60, 5); }
  function getPlan(id) {
    const p = id === undefined || id === null ? null : allPlans()[id];
    return { brk: defaultBreak(), steps: [], ...(p || {}) };
  }
  function savePlan(id, plan) {
    const all = allPlans();
    if (plan.steps.length) all[id] = plan; else delete all[id];
    localStorage.setItem(PLANS_KEY, JSON.stringify(all));
  }
  const todo = (plan) => plan.steps.filter((x) => !x.done);
  /** Focus minutes plus the breaks between the steps. */
  const planMin = (steps, brk) => (steps.length ? steps.reduce((a, x) => a + x.min, 0) + brk * (steps.length - 1) : 0);
  function hm(min) {
    const h = Math.floor(min / 60), m = min % 60;
    return h ? (m ? `${h}h ${m}m` : `${h}h`) : `${m} min`;
  }
  const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

  /* ================= Task order (same rules as js/app.js) ================= */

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
  function findTask(id) {
    if (!week) return null;
    return [...week.tasks, ...(week.carryOver || [])].find((t) => String(t.id) === String(id)) || null;
  }
  function counts() {
    const tasks = week ? week.tasks : [];
    return { done: tasks.filter((t) => t.status === 'done').length, total: tasks.length };
  }

  function dayLabel(ymd) {
    const [y, m, d] = ymd.split('-').map(Number);
    return new Date(y, m - 1, d).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
  }
  function metaText(t) {
    const parts = [];
    if (t.category) parts.push(t.category);
    if (isCarried(t)) parts.push('carried over from ' + dayLabel(sortKey(t)));
    else if (t.assigned_day) parts.push(dayLabel(t.assigned_day));
    return parts.join(' · ');
  }
  function nextText(t) { return t ? t.task + (t.assigned_day ? ' · ' + dayLabel(t.assigned_day) : '') : ''; }

  /* ================= Flip clock ================= */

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

  /**
   * Flip one digit card to a new value. The static top half shows the new
   * digit and the static bottom the old one; the old top folds down and the
   * new bottom folds in, then everything settles on the new digit.
   */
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
    void d.offsetWidth; // restart the animation
    d.classList.add('flip');
    d._done = setTimeout(() => {
      [t, b, ft, fb].forEach((s) => (s.textContent = ch));
      d.classList.remove('flip');
    }, 460);
  }

  let clockShape = '';
  function setClock(text, animate) {
    const shape = text.replace(/\d/g, '0');
    if (shape !== clockShape) { // number of digits changed: rebuild
      clockShape = shape;
      el.clock.textContent = '';
      for (const ch of text) {
        if (ch === ':') {
          const c = document.createElement('div');
          c.className = 'colon';
          c.innerHTML = '<i></i><i></i>';
          el.clock.appendChild(c);
        } else el.clock.appendChild(makeDigit(ch));
      }
      return;
    }
    const digits = el.clock.querySelectorAll('.d');
    let i = 0;
    for (const ch of text) if (ch !== ':') flipTo(digits[i++], ch, animate);
  }

  /* ================= Render ================= */

  function show(node, on) { node.hidden = !on; node.style.display = on ? '' : 'none'; }

  function setPill(phase, paused) {
    el.pill.querySelectorAll('span').forEach((s) => s.classList.toggle('on', s.dataset.phase === phase));
    el.pill.classList.toggle('rest', phase === 'break');
    el.pill.classList.toggle('paused', !!paused);
  }

  let segKey = '';
  function setSegments(done, total, showNow) {
    const key = `w:${done}/${total}/${showNow}`;
    if (key === segKey) return;
    segKey = key;
    el.segments.classList.remove('steps-mode');
    el.segments.textContent = '';
    if (total > 24) { // too many for segments: a single bar instead
      const i = document.createElement('i');
      i.style.background = `linear-gradient(90deg, var(--accent) ${(done / total) * 100}%, var(--track) 0)`;
      el.segments.appendChild(i);
      return;
    }
    for (let n = 0; n < total; n++) {
      const i = document.createElement('i');
      if (n < done) i.className = 'done';
      else if (n === done && showNow) i.className = 'now';
      el.segments.appendChild(i);
    }
  }

  /**
   * One segment per step, as wide as its minutes. `cur` is the step in
   * progress (or -1); `curPct` fills it like a progress bar.
   */
  function setStepSegments(items, cur, curPct) {
    const key = 'p:' + items.map((x) => x.min + (x.done ? 'd' : '')).join(',') + '/' + cur;
    if (key !== segKey) {
      segKey = key;
      el.segments.classList.add('steps-mode');
      el.segments.textContent = '';
      items.forEach((x, n) => {
        const i = document.createElement('i');
        i.style.flex = `${x.min} 1 0`;
        if (x.done) i.className = 'done';
        else if (n === cur) i.className = 'now';
        el.segments.appendChild(i);
      });
    }
    const c = el.segments.children[cur];
    if (c) c.style.background = curPct === null ? '' : `linear-gradient(90deg, var(--accent) ${curPct}%, var(--accent-dim) 0)`;
  }

  // The bar glides forward each second, but snaps back when a new block starts.
  let barPct = 0;
  function setBar(pct) {
    if (pct < barPct) {
      el.barFill.style.transition = 'none';
      el.barFill.style.width = pct + '%';
      void el.barFill.offsetWidth;
      el.barFill.style.transition = '';
    } else el.barFill.style.width = pct + '%';
    barPct = pct;
  }

  function timerState() {
    try { return JSON.parse(localStorage.getItem('planner.timer')); } catch { return null; }
  }

  function render() {
    const v = Timer.view();
    const c = counts();
    el.corner.textContent = c.total ? `${c.done} OF ${c.total} DONE` : '';
    el.status.textContent = statusMsg;
    const visible = !document.hidden || !!pipWin;

    if (!Api.isConfigured()) {
      idleView({ label: 'SETUP', title: 'Add your Apps Script URL and token', meta: 'Open settings with the gear icon above.' });
      show(el.startBtn, false); show(el.doneBtn, false);
      return;
    }

    if (v) {
      const s = timerState() || {};
      const isBreak = v.phase === 'break';
      const blockLen = Math.max(1, (s.blockEnd || v.blockEnd) - (s.blockStart || v.blockEnd));
      const pct = Math.max(0, Math.min(100, Math.round(100 - (v.blockLeftMs / blockLen) * 100)));
      const t = findTask(v.taskId);

      setPill(v.phase, v.paused);
      if (v.plan) return planRunning(v, pct);
      show(el.stepBtn, false);
      el.nextKey.textContent = 'NEXT';
      el.label.textContent = v.paused ? 'PAUSED' : isBreak ? 'ON A BREAK FROM' : 'FOCUSING ON';
      el.label.className = 'label' + (v.paused || isBreak ? ' quiet' : '');
      el.task.textContent = v.taskTitle;
      el.meta.textContent = t ? metaText(t) : '';

      setClock(clockText(v.blockLeftMs), visible && !v.paused);
      el.clock.className = 'clock' + (isBreak ? ' rest' : '') + (v.paused ? ' paused' : '');

      show(el.bar, true); show(el.segments, false);
      el.bar.className = 'bar' + (isBreak ? ' rest' : '') + (v.paused ? ' paused' : '');
      setBar(pct);
      el.subLeft.textContent = `${Timer.fmt(v.totalLeftMs)} left in session`;
      el.subRight.textContent = pct + '%';

      const next = pendingTasks().find((x) => String(x.id) !== String(v.taskId));
      el.next.textContent = nextText(next);
      show(el.nextRow, !!next);

      show(el.startBtn, false); show(el.pauseBtn, true); show(el.stopBtn, true); show(el.doneBtn, true);
      if (!armedKey) el.pauseBtn.textContent = v.paused ? 'Resume' : 'Pause';
      return;
    }

    const pending = pendingTasks();
    const first = pending[0];
    if (!week) {
      idleView({ label: 'THIS WEEK', title: 'Loading…', meta: '' });
      show(el.startBtn, false); show(el.doneBtn, false);
    } else if (!first) {
      idleView({ label: 'THIS WEEK', title: c.total ? 'All done for this week' : 'No tasks this week', meta: c.total ? 'Nice work.' : 'Add tasks to the sheet.' });
      show(el.startBtn, false); show(el.doneBtn, false);
    } else {
      const carried = isCarried(first);
      idleView({ label: carried ? 'NOW · CARRIED OVER' : 'NOW', carried, title: first.task, meta: metaText(first), next: pending[1] });
      show(el.startBtn, true); show(el.doneBtn, true);
      planIdle(first, pending[1]);
    }
  }

  /** A planned session is running: the step is the headline, the task below it. */
  function planRunning(v, pct) {
    const P = v.plan, isBreak = v.phase === 'break';
    const n = P.stepCount;
    const base = isBreak ? `BREAK · THEN STEP ${P.step + 2} OF ${n}` : `STEP ${P.step + 1} OF ${n}`;
    el.label.textContent = (v.paused ? 'PAUSED · ' : '') + base;
    el.label.className = 'label' + (v.paused || isBreak ? ' quiet' : '');
    el.task.textContent = P.stepTitle;
    el.meta.textContent = v.taskTitle;

    setClock(clockText(v.blockLeftMs), (!document.hidden || !!pipWin) && !v.paused);
    el.clock.className = 'clock' + (isBreak ? ' rest' : '') + (v.paused ? ' paused' : '');

    show(el.bar, false); show(el.segments, true);
    setStepSegments(P.steps.map((x, i) => ({ min: x.min, done: i < P.stepsDone })), isBreak ? -1 : P.step, isBreak ? null : pct);
    el.subLeft.textContent = `${Timer.fmt(v.totalLeftMs)} left in plan`;
    el.subRight.textContent = (isBreak ? 'break ' : '') + pct + '%';

    const after = P.steps[P.stepsDone + 1];
    el.nextKey.textContent = 'THEN';
    el.next.textContent = after ? `${after.title} · ${after.min} min` : 'Last step';
    show(el.nextRow, true);

    show(el.startBtn, false); show(el.doneBtn, false);
    show(el.pauseBtn, true); show(el.stopBtn, true); show(el.stepBtn, true);
    if (!armedKey) el.pauseBtn.textContent = v.paused ? 'Resume' : 'Pause';
    el.stepBtn.textContent = isBreak ? 'Skip break' : 'Step done';
  }

  /** The current task has a plan: show its steps instead of the week. */
  function planIdle(t, nextTask) {
    const plan = getPlan(t.id);
    el.planBtn.classList.toggle('has', plan.steps.length > 0);
    if (!plan.steps.length) return;
    const left = todo(plan);
    const doneN = plan.steps.length - left.length;
    const firstIdx = plan.steps.findIndex((x) => !x.done);
    setStepSegments(plan.steps, firstIdx, null);
    show(el.segments, true);
    if (left.length) {
      setClock(clockText(left[0].min * 60000), false);
      el.subLeft.textContent = `Plan · ${doneN} of ${plan.steps.length} steps done`;
      el.subRight.textContent = hm(planMin(left, plan.brk)) + ' left';
      el.nextKey.textContent = `STEP ${firstIdx + 1}`;
      el.next.textContent = `${left[0].title} · ${left[0].min} min`;
      show(el.nextRow, true);
      el.startBtn.textContent = 'Start plan';
    } else {
      el.label.textContent = 'ALL STEPS DONE';
      el.label.className = 'label';
      el.subLeft.textContent = `All ${plan.steps.length} steps done · mark the task Done`;
      el.subRight.textContent = '100%';
      el.doneBtn.classList.add('primary');
      el.startBtn.classList.remove('primary');
    }
  }

  function idleView({ label, carried, title, meta, next }) {
    const c = counts();
    setPill(null);
    el.label.textContent = label;
    el.label.className = 'label' + (carried ? ' carried' : '');
    el.task.textContent = title;
    el.meta.textContent = meta;
    setClock(clockText(prefs().work * 60000), false);
    el.clock.className = 'clock idle';
    show(el.bar, false); show(el.segments, c.total > 0);
    setSegments(c.done, c.total, !!next || pendingTasks().length > 0);
    el.subLeft.textContent = c.total ? `${c.done} of ${c.total} done this week` : '';
    el.subRight.textContent = c.total ? Math.round((c.done / c.total) * 100) + '%' : '';
    el.next.textContent = nextText(next);
    el.nextKey.textContent = 'NEXT';
    show(el.nextRow, !!next);
    show(el.pauseBtn, false); show(el.stopBtn, false); show(el.stepBtn, false);
    el.startBtn.textContent = 'Start focus';
    el.startBtn.classList.add('primary');
    el.doneBtn.classList.remove('primary');
    el.planBtn.classList.remove('has');
  }

  /* ================= Actions ================= */

  // Done and Stop need a second tap within 3 s ("Sure?").
  let armedKey = null, armedTimer = 0;
  function confirmTap(btn, key, label) {
    if (armedKey === key) { disarm(); return true; }
    disarm();
    armedKey = key;
    btn.dataset.label = label;
    btn.textContent = 'Sure?';
    btn.classList.add('armed');
    armedTimer = setTimeout(disarm, 3000);
    return false;
  }
  function disarm() {
    clearTimeout(armedTimer);
    for (const b of [el.doneBtn, el.stopBtn, el.pClear]) {
      if (b.classList.contains('armed')) { b.textContent = b.dataset.label; b.classList.remove('armed'); }
    }
    armedKey = null;
  }

  function start() {
    const t = pendingTasks()[0];
    if (!t) return;
    if (todo(getPlan(t.id)).length) return startPlan(t);
    unlockAudio();
    askNotify();
    const p = prefs();
    Timer.start({ taskId: t.id, taskTitle: t.task, totalMin: p.total, workMin: p.work, breakMin: p.brk });
  }

  function askNotify() {
    if (!desk && 'Notification' in window && Notification.permission === 'default') Notification.requestPermission();
  }

  /** Runs the task's unticked steps in order, a break between each. */
  function startPlan(t) {
    const plan = getPlan(t.id);
    const steps = todo(plan);
    if (!steps.length || Timer.isRunning()) return false;
    unlockAudio();
    askNotify();
    Timer.start({
      taskId: t.id, taskTitle: t.task, breakMin: plan.brk,
      steps: steps.map(({ id, title, min }) => ({ id, title, min })),
    });
    return true;
  }

  function togglePause() {
    const v = Timer.view();
    if (!v) return;
    v.paused ? Timer.resume() : Timer.pause();
  }

  function stop() {
    if (!confirmTap(el.stopBtn, 'stop', 'Stop')) return;
    Timer.stop();
  }

  /** Marks the running task (or else the current one) done in the sheet. */
  async function done() {
    const v = Timer.view();
    const id = v ? v.taskId : (pendingTasks()[0] || {}).id;
    if (id === undefined) return;
    if (!confirmTap(el.doneBtn, 'done', 'Done')) return;
    if (v) Timer.stop(); // ends and logs the session first
    const t = findTask(id);
    const before = t ? t.status : null;
    if (t) t.status = 'done'; // show the next task straight away
    setStatus('');
    render();
    try {
      await Api.markDone(id);
      chime('done');
      loadWeek();
    } catch (err) {
      if (t) t.status = before;
      setStatus("Couldn't save: " + err.message);
      render();
    }
  }

  function setStatus(msg) { statusMsg = msg; el.status.textContent = msg; }

  /* ================= Timer events ================= */

  Timer.on('change', render);

  Timer.on('switch', ({ phase, first }) => {
    const v = Timer.view();
    if (first) return chime('work');
    chime(phase === 'break' ? 'break' : 'work');
    if (v && v.plan) {
      const P = v.plan;
      if (phase === 'break') notify('Step done · break time', `Up next: ${P.stepTitle}`);
      else notify(`Step ${P.step + 1} of ${P.stepCount}`, P.stepTitle);
      return;
    }
    notify(phase === 'break' ? 'Break time' : 'Back to focus', v ? v.taskTitle : '');
  });

  // A planned step's focus time ended (or "Step done" was pressed): tick it.
  Timer.on('step', (e) => {
    const plan = getPlan(e.taskId);
    const x = plan.steps.find((y) => y.id === e.id);
    if (x && !x.done) { x.done = true; savePlan(e.taskId, plan); }
    renderPlan();
  });

  Timer.on('finish', (s) => {
    if (!s) return;
    chime('done');
    const planned = getPlan(s.task_id);
    if (s.completed && planned.steps.length && !todo(planned).length) notify('All steps done', `${s.taskTitle} · mark it Done when you're happy with it`);
    else notify('Session finished', `${s.taskTitle} · ${s.work_min} min worked`);
    renderPlan();
    if (s.work_min >= 1) {
      const { taskTitle, ...row } = s;
      Api.logSession(row).catch(() => {});
    }
  });

  function notify(title, body) {
    try {
      if ('Notification' in window && Notification.permission === 'granted') new Notification(title, { body, silent: true });
    } catch { /* not supported here */ }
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
    }
  }

  /* ================= Settings ================= */

  async function openSettings() {
    closePlan();
    const cfg = Api.getConfig();
    const p = prefs();
    el.sUrl.value = cfg.url || '';
    el.sToken.value = cfg.token || '';
    el.sTotal.value = p.total; el.sWork.value = p.work; el.sBreak.value = p.brk;
    if (desk) {
      const s = await desk.getSettings();
      el.sTop.checked = s.alwaysOnTop;
      el.sLogin.checked = s.openAtLogin;
    }
    el.card.classList.add('setting');
    el.card.style.minHeight = '430px';
    el.settings.hidden = false;
  }
  function closeSettings() {
    el.settings.hidden = true;
    el.card.style.minHeight = '';
    el.card.classList.remove('setting');
  }

  el.settings.addEventListener('submit', async (e) => {
    e.preventDefault();
    const url = el.sUrl.value.trim(), token = el.sToken.value.trim();
    if (url && !/^https:\/\/|^http:\/\/localhost[:/]/.test(url)) return setStatus('The URL should start with https://');
    const total = +el.sTotal.value, work = +el.sWork.value, brk = +el.sBreak.value;
    if (!(total > 0 && work > 0 && brk >= 0)) return;
    localStorage.setItem(PREFS_KEY, JSON.stringify({ ...prefs(), total, work, brk }));
    Api.setConfig({ url, token });
    if (desk) await desk.setSettings({ alwaysOnTop: el.sTop.checked, openAtLogin: el.sLogin.checked });
    closeSettings();
    setStatus('');
    week = null;
    loadWeek();
  });

  /* ================= Session plan panel ================= */

  let planTaskId;

  /** Plans for tasks that left this week's list (done last week, deleted) are dropped. */
  function prunePlans() {
    const all = allPlans();
    const v = Timer.view();
    let changed = false;
    for (const id of Object.keys(all)) {
      if (!findTask(id) && !(v && String(v.taskId) === id)) { delete all[id]; changed = true; }
    }
    if (changed) localStorage.setItem(PLANS_KEY, JSON.stringify(all));
  }

  /** Tasks you can plan: the open ones, plus the one with a running session. */
  function planTasks() {
    const list = pendingTasks();
    const v = Timer.view();
    if (v && !list.some((t) => String(t.id) === String(v.taskId))) {
      const t = findTask(v.taskId);
      list.unshift(t || { id: v.taskId, task: v.taskTitle });
    }
    return list;
  }
  function planTask() { return planTasks().find((t) => String(t.id) === String(planTaskId)) || null; }

  function openPlan() {
    closeSettings();
    const tasks = planTasks();
    const v = Timer.view();
    if (v) planTaskId = v.taskId;
    if (!tasks.some((t) => String(t.id) === String(planTaskId))) planTaskId = tasks[0] ? tasks[0].id : undefined;
    el.pTask.textContent = '';
    for (const t of tasks) {
      const o = document.createElement('option');
      const n = todo(getPlan(t.id)).length;
      o.value = t.id;
      o.textContent = t.task + (t.assigned_day ? ' · ' + dayLabel(t.assigned_day) : '') + (n ? ` (${n} step${n > 1 ? 's' : ''})` : '');
      el.pTask.appendChild(o);
    }
    if (planTaskId !== undefined) el.pTask.value = String(planTaskId);
    el.pNewMin.value = clamp(uiPrefs().stepMin, 1, 240, 25);
    markPreset();
    el.card.classList.add('planning');
    el.plan.hidden = false;
    renderPlan();
    if (planTaskId !== undefined) setTimeout(() => el.pNew.focus(), 0);
  }
  function closePlan() {
    if (el.plan.hidden) return;
    el.plan.hidden = true;
    el.card.classList.remove('planning');
    render();
  }

  const GRIP = '<svg viewBox="0 0 8 14"><circle cx="2" cy="2" r="1.2"/><circle cx="6" cy="2" r="1.2"/><circle cx="2" cy="7" r="1.2"/>' +
    '<circle cx="6" cy="7" r="1.2"/><circle cx="2" cy="12" r="1.2"/><circle cx="6" cy="12" r="1.2"/></svg>';
  const TICK = '<svg viewBox="0 0 10 10"><path d="M2 5.2l2 2L8 3"/></svg>';
  const CROSS = '<svg viewBox="0 0 16 16"><path d="M5 5l6 6M11 5l-6 6"/></svg>';

  /** Redraws the step list (not while typing: edits only save + update the summary). */
  function renderPlan() {
    if (el.plan.hidden) return;
    const none = planTaskId === undefined;
    el.pTask.disabled = none;
    el.pNew.disabled = none;
    const plan = getPlan(planTaskId);
    const v = Timer.view();
    const live = v && v.plan && String(v.taskId) === String(planTaskId);
    const nowId = live && v.phase === 'work' ? v.plan.steps[v.plan.step].id : null;

    el.pSteps.textContent = '';
    if (!plan.steps.length) {
      const li = document.createElement('li');
      li.className = 'empty';
      li.textContent = none ? (week ? 'No open tasks to plan.' : 'Loading tasks…') : 'No steps yet. Add the first one below.';
      el.pSteps.appendChild(li);
    }
    plan.steps.forEach((x) => {
      const li = document.createElement('li');
      li.dataset.id = x.id;
      li.className = (x.done ? 'done' : '') + (x.id === nowId ? ' now' : '');
      li.innerHTML = `<span class="grip" title="Drag to reorder">${GRIP}</span>` +
        `<button type="button" class="tick" title="${x.done ? 'Mark as not done' : 'Mark as done'}">${TICK}</button>` +
        '<input class="title" maxlength="120" spellcheck="false">' +
        '<span class="p-min"><input class="min" type="number" min="1" max="240" step="5" title="Focus minutes"><i>min</i></span>' +
        `<button type="button" class="tool x" title="Remove step">${CROSS}</button>`;
      li.querySelector('.title').value = x.title;
      li.querySelector('.min').value = x.min;
      el.pSteps.appendChild(li);
    });
    el.pBreak.value = plan.brk;
    renderPlanSummary();
  }

  function renderPlanSummary() {
    if (el.plan.hidden) return;
    const plan = getPlan(planTaskId);
    const left = todo(plan);
    const v = Timer.view();
    const live = v && v.plan && String(v.taskId) === String(planTaskId);
    const focus = left.reduce((a, x) => a + x.min, 0);
    const breaks = left.length > 1 ? plan.brk * (left.length - 1) : 0;
    const at = (ms) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

    let html;
    if (live) {
      const where = v.phase === 'break' ? `break, then step <b>${v.plan.step + 2} of ${v.plan.stepCount}</b>` : `step <b>${v.plan.step + 1} of ${v.plan.stepCount}</b>`;
      html = `Session running · ${where}<br>Ends around <b>${at(Date.now() + v.totalLeftMs)}</b>`;
    }
    else if (!plan.steps.length) html = 'Split the task into steps. Each step gets its own focus time, with a break between steps.';
    else if (!left.length) html = '<b>Every step is ticked.</b><br>Mark the task Done from the card.';
    else {
      html = `<b>${left.length} step${left.length > 1 ? 's' : ''}</b> · <b>${hm(focus)}</b> focus` +
        (breaks ? ` + ${hm(breaks)} breaks` : '') +
        `<br>Start now and you're done around <b>${at(Date.now() + (focus + breaks) * 60000)}</b>`;
    }
    // a strip of the whole plan: steps as wide as their minutes, breaks between
    if (plan.steps.length) {
      const parts = [];
      plan.steps.forEach((x, i) => {
        if (i && plan.brk) parts.push(`<i class="br" style="flex:${plan.brk} 1 0"></i>`);
        parts.push(`<i class="${x.done ? 'done' : ''}" style="flex:${x.min} 1 0"></i>`);
      });
      html += `<div class="p-strip">${parts.join('')}</div>`;
    }
    el.pSum.innerHTML = html;

    const running = Timer.isRunning();
    el.pStart.disabled = running || !left.length;
    el.pStart.textContent = live ? 'Running' : 'Start session';
    el.pClear.disabled = !plan.steps.some((x) => x.done);
    el.pNote.textContent = running && !live ? 'Another session is running. Stop it to start this plan.' : '';
  }

  /** Changes the open plan and saves it. */
  function editPlan(fn, redraw = true) {
    if (planTaskId === undefined) return;
    const plan = getPlan(planTaskId);
    fn(plan);
    savePlan(planTaskId, plan);
    redraw ? renderPlan() : renderPlanSummary();
    render();
  }
  const stepOf = (plan, node) => plan.steps.find((x) => x.id === node.closest('li').dataset.id);

  function markPreset() {
    el.pPresets.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.min === String(el.pNewMin.value)));
  }

  el.pAdd.addEventListener('submit', (e) => {
    e.preventDefault();
    const title = el.pNew.value.trim();
    if (!title || planTaskId === undefined) return;
    const min = clamp(el.pNewMin.value, 1, 240, 25);
    setUiPrefs({ stepMin: min });
    editPlan((p) => p.steps.push({ id: newId(), title, min, done: false }));
    el.pNew.value = '';
    el.pNew.focus();
    el.pSteps.scrollTop = el.pSteps.scrollHeight;
  });
  el.pNewMin.addEventListener('input', markPreset);
  el.pPresets.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    el.pNewMin.value = b.dataset.min;
    markPreset();
    el.pNew.focus();
  });

  el.pSteps.addEventListener('click', (e) => {
    if (e.target.closest('.tick')) editPlan((p) => { const x = stepOf(p, e.target); x.done = !x.done; });
    else if (e.target.closest('.x')) editPlan((p) => { const x = stepOf(p, e.target); p.steps.splice(p.steps.indexOf(x), 1); });
  });
  el.pSteps.addEventListener('change', (e) => {
    const t = e.target;
    if (t.classList.contains('title')) {
      const title = t.value.trim();
      if (!title) { renderPlan(); return; } // an empty name puts the old one back
      editPlan((p) => { stepOf(p, t).title = title; }, false);
    } else if (t.classList.contains('min')) {
      const min = clamp(t.value, 1, 240, 25);
      t.value = min;
      editPlan((p) => { stepOf(p, t).min = min; }, false);
      renderPlan();
    }
  });
  el.pSteps.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.matches('input')) e.target.blur();
  });

  // Reorder by dragging the grip (pointer events: works the same with mouse, pen and touch).
  let drag = null;
  function clearOver() { el.pSteps.querySelectorAll('.over-top, .over-bottom').forEach((n) => n.classList.remove('over-top', 'over-bottom')); }
  el.pSteps.addEventListener('pointerdown', (e) => {
    const g = e.target.closest('.grip');
    if (!g || e.button !== 0) return;
    e.preventDefault();
    const li = g.closest('li');
    drag = { id: li.dataset.id, target: null, side: null };
    li.classList.add('drag');
    g.setPointerCapture(e.pointerId);
  });
  el.pSteps.addEventListener('pointermove', (e) => {
    if (!drag) return;
    clearOver();
    drag.target = null;
    for (const li of el.pSteps.querySelectorAll('li[data-id]')) {
      const r = li.getBoundingClientRect();
      if (e.clientY >= r.top && e.clientY < r.bottom) {
        if (li.dataset.id === drag.id) return;
        drag.target = li.dataset.id;
        drag.side = e.clientY < r.top + r.height / 2 ? 'top' : 'bottom';
        li.classList.add('over-' + drag.side);
        return;
      }
    }
  });
  function endDrag() {
    if (!drag) return;
    const { id, target, side } = drag;
    drag = null;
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
  el.pSteps.addEventListener('pointercancel', () => { if (drag) { drag.target = null; endDrag(); } });

  el.pBreak.addEventListener('change', () => {
    const brk = clamp(el.pBreak.value, 0, 60, 5);
    el.pBreak.value = brk;
    setUiPrefs({ planBreak: brk });
    editPlan((p) => { p.brk = brk; }, false);
  });
  el.pTask.addEventListener('change', () => { planTaskId = el.pTask.value; renderPlan(); });
  el.pClear.addEventListener('click', () => {
    if (!confirmTap(el.pClear, 'clear', 'Clear ticked')) return;
    editPlan((p) => { p.steps = p.steps.filter((x) => !x.done); });
  });
  el.pStart.addEventListener('click', () => {
    const t = planTask();
    if (t && startPlan(t)) closePlan();
  });
  el.closePlan.addEventListener('click', closePlan);

  /* ================= Pop out (browser only) ================= */

  // Document Picture-in-Picture: a small always-on-top window in Chrome/Edge.
  async function popOut() {
    if (pipWin) return pipWin.close();
    const w = await window.documentPictureInPicture.requestWindow({ width: 352, height: el.card.offsetHeight });
    const link = w.document.createElement('link');
    link.rel = 'stylesheet';
    link.href = new URL('widget.css', location.href).href;
    w.document.head.appendChild(link);
    w.document.body.className = 'pip';
    w.document.body.appendChild(el.card);
    pipWin = w;
    startTicker(w);
    w.addEventListener('pagehide', () => {
      document.body.appendChild(el.card);
      pipWin = null;
      startTicker(window);
    });
  }

  /* ================= Wiring ================= */

  el.startBtn.addEventListener('click', start);
  el.pauseBtn.addEventListener('click', togglePause);
  el.stopBtn.addEventListener('click', stop);
  el.stepBtn.addEventListener('click', () => { unlockAudio(); Timer.skip(); });
  el.planBtn.addEventListener('click', () => (el.plan.hidden ? openPlan() : closePlan()));
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !el.plan.hidden) closePlan();
  });
  el.doneBtn.addEventListener('click', done);
  el.setBtn.addEventListener('click', () => (el.settings.hidden ? openSettings() : closeSettings()));
  el.closeSet.addEventListener('click', closeSettings);
  el.compactBtn.addEventListener('click', () => {
    const on = el.card.classList.toggle('compact');
    setUiPrefs({ compact: on });
  });
  if (uiPrefs().compact) el.card.classList.add('compact');

  if (desk) {
    show(el.hideBtn, true);
    show(el.quitBtn, true);
    el.hideBtn.addEventListener('click', () => desk.hide());
    el.quitBtn.addEventListener('click', () => desk.quit());
    // Keep the window exactly the size of the card (+ room for its shadow).
    new ResizeObserver(() => {
      const r = el.card.getBoundingClientRect();
      desk.fit(Math.ceil(r.width) + 28, Math.ceil(r.height) + 28);
    }).observe(el.card);
  } else if ('documentPictureInPicture' in window) {
    show(el.popBtn, true);
    el.popBtn.addEventListener('click', popOut);
  }

  // Another tab (e.g. the main app) started or stopped a session.
  window.addEventListener('storage', (e) => {
    if (e.key === 'planner.timer' && !pipWin) location.reload();
  });

  // Refresh the week when the widget comes back into view, and every 5 min.
  window.addEventListener('focus', () => { if (Date.now() - lastLoad > 30000) loadWeek(); });
  setInterval(loadWeek, 5 * 60 * 1000);

  // One tick per second, on whichever window shows the card (a hidden tab
  // is throttled, a visible Picture-in-Picture window is not).
  let ticker = 0, tickHost = window;
  function startTicker(w) {
    tickHost.clearInterval(ticker);
    tickHost = w;
    ticker = w.setInterval(() => { Timer.tick(); render(); renderPlanSummary(); }, 1000);
  }
  startTicker(window);

  Timer.tick();
  render();
  loadWeek();
  if (!Api.isConfigured()) openSettings();
})();
