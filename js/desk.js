/*
 * desk.js: the desk widget (widget.html).
 *
 * Shows one card:
 *   idle     NOW · current task · flip clock set to the work length ·
 *            week bar (one segment per task) · NEXT · [Start focus] [Done]
 *   running  Focus/Rest pill · task · flip clock counting down the block ·
 *            live block progress · time left in session · NEXT ·
 *            [Pause] [Stop] [Done]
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
  for (const id of ['card', 'pill', 'corner', 'popBtn', 'compactBtn', 'setBtn', 'hideBtn', 'label', 'task', 'meta',
    'clock', 'units', 'bar', 'barFill', 'segments', 'subLeft', 'subRight', 'nextRow', 'next', 'startBtn', 'pauseBtn',
    'stopBtn', 'doneBtn', 'status', 'settings', 'closeSet', 'sUrl', 'sToken', 'sTotal', 'sWork', 'sBreak', 'sTop',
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
    const key = `${done}/${total}/${showNow}`;
    if (key === segKey) return;
    segKey = key;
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
    show(el.nextRow, !!next);
    show(el.pauseBtn, false); show(el.stopBtn, false);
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
    for (const b of [el.doneBtn, el.stopBtn]) {
      if (b.classList.contains('armed')) { b.textContent = b.dataset.label; b.classList.remove('armed'); }
    }
    armedKey = null;
  }

  function start() {
    const t = pendingTasks()[0];
    if (!t) return;
    unlockAudio();
    if (!desk && 'Notification' in window && Notification.permission === 'default') Notification.requestPermission();
    const p = prefs();
    Timer.start({ taskId: t.id, taskTitle: t.task, totalMin: p.total, workMin: p.work, breakMin: p.brk });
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
    notify(phase === 'break' ? 'Break time' : 'Back to focus', v ? v.taskTitle : '');
  });

  Timer.on('finish', (s) => {
    if (!s) return;
    chime('done');
    notify('Session finished', `${s.taskTitle} · ${s.work_min} min worked`);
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
    ticker = w.setInterval(() => { Timer.tick(); render(); }, 1000);
  }
  startTicker(window);

  Timer.tick();
  render();
  loadWeek();
  if (!Api.isConfigured()) openSettings();
})();
