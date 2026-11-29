/*
 * app.js — UI wiring: task list, Done buttons, focus dialog, timer card,
 * sounds, notifications, wake lock, service worker.
 */
(function () {
  const $ = (id) => document.getElementById(id);
  let week = null; // { weekStart, tasks, carryOver } from the API
  // Set only inside the Android app (js/native-timer.js): the native timer and
  // home-screen widget, which handle alerts, notifications and session logging.
  const Native = window.NativePlanner || null;

  /* ================= Tasks ================= */

  async function loadWeek() {
    if (!Api.isConfigured()) {
      setStatus('Add your Apps Script URL and token in Settings.');
      openSettings();
      return;
    }
    setStatus('Loading…');
    try {
      const res = await Api.getWeek();
      week = res.data;
      setStatus(res.cached ? 'Offline — showing last saved copy. (' + res.error.message + ')' : '');
      render();
      if (Native && !res.cached) Native.setWeek(week); // keep the widget in step
      Api.flushOutbox(); // good moment to retry any unsent sessions
    } catch (err) {
      setStatus(err.message);
    }
  }

  /** Today's date as YYYY-MM-DD in local time (same format as the API). */
  function todayStr() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  const NO_DAY = '9999-99-99'; // sorts after every real date

  /**
   * The date a task is sorted by: its assigned_day. A task from an earlier
   * week with no assigned_day uses that week's Monday, so it still rolls over
   * to the top. A task of this week with no assigned_day goes to the end.
   */
  function sortKey(t) {
    if (t.assigned_day) return t.assigned_day;
    if (week && t.week_start && t.week_start < week.weekStart) return t.week_start;
    return NO_DAY;
  }

  /** Pending from an earlier day (or an earlier week): rolled over into today. */
  function isCarried(t) {
    const k = sortKey(t);
    return k !== NO_DAY && k < todayStr();
  }

  /**
   * All pending tasks, earliest assigned_day first, blank last. Every task is
   * equally important: ties keep the sheet's order (no ranking by category).
   */
  function pendingTasks() {
    if (!week) return [];
    const all = [...week.tasks, ...(week.carryOver || [])];
    return all
      .map((t, i) => ({ t, i }))
      .filter(({ t }) => t.status !== 'done')
      .sort((a, b) => (sortKey(a.t) < sortKey(b.t) ? -1 : sortKey(a.t) > sortKey(b.t) ? 1 : a.i - b.i))
      .map(({ t }) => t);
  }

  function render() {
    if (!week) return;
    $('weekLabel').textContent = weekLabel(week.weekStart);
    const done = week.tasks.filter((t) => t.status === 'done').length;
    $('progress').textContent = week.tasks.length ? `${done} of ${week.tasks.length} done` : '';

    const pending = pendingTasks();
    renderNow(pending[0], pending[1]);

    // The full list: Today (incl. carried over) · Later this week · No day yet · Done
    const today = todayStr();
    const list = $('taskList');
    list.innerHTML = '';
    const sections = [
      ['Today', pending.filter((t) => sortKey(t) <= today)],
      ['Later this week', pending.filter((t) => sortKey(t) > today && sortKey(t) !== NO_DAY)],
      ['No day yet', pending.filter((t) => sortKey(t) === NO_DAY)],
    ];
    if (!week.tasks.length && !pending.length) list.innerHTML = '<p class="empty">No tasks for this week yet.</p>';
    sections.forEach(([name, items]) => {
      if (!items.length) return;
      list.appendChild(heading(name));
      items.forEach((t) => list.appendChild(taskRow(t, pending[0] && t.id === pending[0].id)));
    });
    const doneTasks = week.tasks.filter((t) => t.status === 'done')
      .sort((a, b) => (a.done_at < b.done_at ? 1 : -1));
    if (doneTasks.length) {
      const sec = document.createElement('div');
      sec.className = 'done-section';
      sec.appendChild(heading('Done this week'));
      doneTasks.forEach((t) => sec.appendChild(taskRow(t, false)));
      list.appendChild(sec);
    }
    fillTaskSelect();
  }

  /** The big "Now" card with the next task under it. */
  function renderNow(current, next) {
    $('nowCard').hidden = !week;
    const btn = $('nowDone');
    resetDoneBtn(btn);
    if (!current) {
      $('nowLabel').textContent = 'Now';
      $('nowTask').textContent = week.tasks.length ? 'All done for this week' : 'No tasks this week';
      $('nowMeta').textContent = '';
      btn.hidden = true;
      $('nextRow').hidden = true;
      return;
    }
    $('nowLabel').textContent = isCarried(current) ? 'Now · carried over' : 'Now';
    $('nowCard').classList.toggle('carried', isCarried(current));
    $('nowTask').textContent = current.task;
    $('nowMeta').textContent = metaText(current);
    btn.hidden = false;
    btn.onclick = () => onDone(current, btn);
    $('nextRow').hidden = !next;
    if (next) $('nextTask').textContent = next.task + (next.assigned_day ? ' · ' + dayLabel(next.assigned_day) : '');
  }

  /** "Health · Tue 1 Dec" or "Health · carried over from Mon 30 Nov". */
  function metaText(t) {
    const parts = [];
    if (t.category) parts.push(t.category);
    if (t.status !== 'done') {
      const k = sortKey(t);
      if (isCarried(t)) parts.push('carried over from ' + dayLabel(k));
      else if (t.assigned_day) parts.push(dayLabel(t.assigned_day));
    }
    return parts.join(' · ');
  }

  function heading(text) {
    const h = document.createElement('h2');
    h.textContent = text;
    return h;
  }

  /** One task row with a single Done button (tap twice to confirm). */
  function taskRow(t, isCurrent) {
    const row = document.createElement('div');
    row.className = 'task' + (t.status === 'done' ? ' done' : '') + (isCurrent ? ' current' : '') +
      (t.status !== 'done' && isCarried(t) ? ' carried' : '');
    const title = document.createElement('div');
    title.className = 'title';
    title.textContent = t.task;
    const meta = metaText(t);
    if (meta) {
      const m = document.createElement('span');
      m.className = 'meta';
      m.textContent = meta;
      title.appendChild(m);
    }
    row.appendChild(title);

    if (t.status === 'done') {
      const tick = document.createElement('span');
      tick.className = 'tick';
      tick.textContent = '✓';
      row.appendChild(tick);
    } else {
      const btn = document.createElement('button');
      btn.className = 'done-btn';
      btn.textContent = 'Done';
      btn.addEventListener('click', () => onDone(t, btn));
      row.appendChild(btn);
    }
    return row;
  }

  function resetDoneBtn(btn) {
    btn.classList.remove('confirm');
    btn.disabled = false;
    btn.textContent = 'Done';
  }

  /**
   * There is no undo from the app, so the first tap only arms the button
   * ("Sure?"). The second tap marks it done straight away on screen — the next
   * task moves up immediately — and saves to the sheet in the background.
   * If saving fails, the task comes back and an error is shown.
   */
  async function onDone(t, btn) {
    if (!btn.classList.contains('confirm')) {
      btn.classList.add('confirm');
      btn.textContent = 'Sure?';
      setTimeout(() => { if (btn.isConnected && !btn.disabled && btn.textContent === 'Sure?') resetDoneBtn(btn); }, 3000);
      return;
    }
    btn.disabled = true;
    // A focus session on this task ends here (its time is logged).
    const v = Timer.view();
    if (v && v.taskId === t.id) Timer.stop();
    t.status = 'done';
    t.done_at = new Date().toISOString();
    render();
    if (Native) Native.setWeek(week);
    try {
      const res = await Api.markDone(t.id);
      if (res.done_at) t.done_at = res.done_at;
    } catch (err) {
      t.status = 'pending';
      t.done_at = '';
      render();
      if (Native) Native.setWeek(week);
      toast('Could not mark done: ' + err.message);
    }
  }

  /* ================= Focus (Pomodoro) ================= */

  function fillTaskSelect() {
    const sel = $('fTask');
    const current = sel.value;
    sel.innerHTML = '';
    pendingTasks().forEach((t) => {
      const o = document.createElement('option');
      o.value = t.id;
      o.textContent = t.task + (t.category ? ' — ' + t.category : '');
      sel.appendChild(o);
    });
    if (current) sel.value = current;
  }

  function openFocus() {
    if (!pendingTasks().length) return toast('No pending tasks to focus on.');
    const saved = JSON.parse(localStorage.getItem('planner.focusPrefs') || '{}');
    if (saved.total) $('fTotal').value = saved.total;
    if (saved.work) $('fWork').value = saved.work;
    if (saved.brk !== undefined) $('fBreak').value = saved.brk;
    $('fWake').checked = !!saved.wake;
    fillTaskSelect();
    $('fTask').value = pendingTasks()[0].id; // default to the current task
    updatePreview();
    $('focusDialog').showModal();
  }

  function updatePreview() {
    const total = +$('fTotal').value, work = +$('fWork').value, brk = +$('fBreak').value;
    if (!(total > 0 && work > 0)) return ($('fPreview').textContent = '');
    const cycle = work + brk;
    const full = Math.floor(total / cycle);
    const rest = total - full * cycle;
    const blocks = full + (rest > 0 ? 1 : 0);
    $('fPreview').textContent =
      `${blocks} work block${blocks === 1 ? '' : 's'} · ends around ${clock(Date.now() + total * 60000)}`;
  }

  async function startFocus() {
    const task = pendingTasks().find((t) => t.id === $('fTask').value);
    if (!task) return;
    const totalMin = clampNum($('fTotal').value, 5, 720, 180);
    const workMin = clampNum($('fWork').value, 1, 240, 40);
    const breakMin = clampNum($('fBreak').value, 0, 120, 20);
    const wake = $('fWake').checked;
    localStorage.setItem('planner.focusPrefs', JSON.stringify({ total: totalMin, work: workMin, brk: breakMin, wake }));

    unlockAudio(); // must happen inside the click
    await askNotificationPermission();
    Timer.start({ taskId: task.id, taskTitle: task.task, totalMin, workMin, breakMin });
    if (wake) requestWakeLock();
  }

  /** Data for the timer card and the pop-out widget. Also advances the timer. */
  function timerData() {
    Timer.tick();
    const v = Timer.view();
    if (!v) return null;
    const next = pendingTasks().find((t) => t.id !== v.taskId);
    return {
      phase: v.phase,
      paused: v.paused,
      task: v.taskTitle,
      clock: Timer.fmt(v.blockLeftMs),
      total: Timer.fmt(v.totalLeftMs) + ' left in session',
      next: next ? next.task : '',
    };
  }

  function renderTimer() {
    const d = timerData();
    $('timerCard').hidden = !d;
    $('focusBtn').hidden = !!d;
    if (!d) return;
    $('timerCard').classList.toggle('break', d.phase === 'break');
    $('tPhase').textContent = (d.paused ? 'Paused · ' : '') + (d.phase === 'break' ? 'Break' : 'Work');
    $('tTask').textContent = d.task;
    $('tClock').textContent = d.clock;
    $('tTotal').textContent = d.total;
    $('pauseBtn').textContent = d.paused ? 'Resume' : 'Pause';
    document.title = `${d.clock} · ${d.phase === 'break' ? 'Break' : 'Work'}`;
  }

  Timer.on('switch', ({ phase, first }) => {
    if (Native) return; // the Android app plays its own chime + notification
    const v = Timer.view();
    if (!first) chime(phase);
    notify(
      phase === 'break' ? 'Break time' : first ? 'Focus started' : 'Back to work',
      `${v.taskTitle}\n${phase === 'break' ? 'Break' : 'Work'} until ${clock(v.blockEnd)} · session ends ${clock(v.sessionEnd)}`,
      !first
    );
  });

  Timer.on('finish', (summary) => {
    releaseWakeLock();
    document.title = 'Week';
    if (!summary) return;
    if (summary.loggedNatively) { // Android: already chimed, notified and logged
      if (summary.work_min >= 1) toast(`Logged ${summary.work_min} min on “${summary.taskTitle}”`);
      return;
    }
    chime('done');
    notify('Session finished', `${summary.taskTitle} · ${summary.work_min} min worked`, true, false);
    if (summary.work_min >= 1) {
      const { taskTitle, ...row } = summary;
      Api.logSession(row)
        .then(() => toast(`Logged ${row.work_min} min on “${taskTitle}”`))
        .catch(() => toast('Session saved; will sync when online.'));
    }
  });

  Timer.on('change', renderTimer);

  /* ================= Sound ================= */

  let audioCtx = null;
  function unlockAudio() {
    audioCtx ||= new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume();
  }

  /** A soft two-note sine chime, generated (no audio files). */
  function chime(kind) {
    if (!audioCtx) return;
    const notes = kind === 'break' ? [660, 523] : kind === 'done' ? [523, 659, 784] : [523, 660];
    notes.forEach((f, i) => {
      const t = audioCtx.currentTime + i * 0.35;
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = 'sine';
      osc.frequency.value = f;
      gain.gain.setValueAtTime(0, t);
      gain.gain.linearRampToValueAtTime(0.18, t + 0.04);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 1.2);
      osc.connect(gain).connect(audioCtx.destination);
      osc.start(t);
      osc.stop(t + 1.3);
    });
  }

  /* ================= Notifications ================= */

  async function askNotificationPermission() {
    if (!('Notification' in window) || Notification.permission !== 'default') return;
    try { await Notification.requestPermission(); } catch { /* ignore */ }
  }

  /**
   * One notification with tag "timer" that is replaced at every switch.
   * `sticky` keeps it on screen (requireInteraction) while the session runs.
   * It goes through the service worker because Android Chrome only allows
   * notifications created that way.
   */
  async function notify(title, body, alert = true, sticky = true) {
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    try {
      const reg = await navigator.serviceWorker?.getRegistration();
      const opts = {
        body, tag: 'timer', renotify: alert, silent: !alert, requireInteraction: sticky,
        icon: 'icons/icon-192.png', badge: 'icons/icon-192.png', data: { url: location.href },
      };
      if (reg) await reg.showNotification(title, opts);
      else new Notification(title, opts);
    } catch (err) {
      console.warn('Notification failed', err);
    }
  }

  async function clearNotification() {
    const reg = await navigator.serviceWorker?.getRegistration();
    (await reg?.getNotifications({ tag: 'timer' }) || []).forEach((n) => n.close());
  }

  /* ================= Screen wake lock ================= */

  let wakeLock = null;
  async function requestWakeLock() {
    try { wakeLock = await navigator.wakeLock?.request('screen'); } catch { /* not supported / denied */ }
  }
  function releaseWakeLock() { wakeLock?.release(); wakeLock = null; }

  /* ================= Settings ================= */

  function openSettings() {
    const c = Api.getConfig();
    $('sUrl').value = c.url || '';
    $('sToken').value = c.token || '';
    $('sMsg').textContent = '';
    if (!$('settingsDialog').open) $('settingsDialog').showModal();
  }

  /* ================= Helpers ================= */

  function setStatus(msg) { $('status').textContent = msg; }
  let toastTimer;
  function toast(msg) {
    const t = $('toast');
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (t.hidden = true), 3500);
  }
  function clampNum(v, min, max, dflt) {
    const n = Math.round(Number(v));
    return isFinite(n) && n >= min ? Math.min(n, max) : dflt;
  }
  function clock(ms) { return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); }
  function addDays(ymd, n) {
    const d = new Date(ymd + 'T00:00');
    d.setDate(d.getDate() + n);
    return d;
  }
  function shortDate(d) {
    if (typeof d === 'string') d = new Date(d + 'T00:00');
    return d.toLocaleDateString([], { day: 'numeric', month: 'short' });
  }
  /** "Tue 1 Dec" */
  function dayLabel(ymd) {
    return new Date(ymd + 'T00:00').toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' });
  }
  function weekLabel(ymd) {
    return shortDate(addDays(ymd, 0)) + ' – ' + shortDate(addDays(ymd, 6));
  }

  /* ================= Wiring ================= */

  $('refreshBtn').addEventListener('click', loadWeek);
  $('settingsBtn').addEventListener('click', openSettings);
  $('focusBtn').addEventListener('click', openFocus);
  ['fTotal', 'fWork', 'fBreak'].forEach((id) => $(id).addEventListener('input', updatePreview));

  // Cancel buttons are type="button", so Enter in a field submits Save/Start.
  document.querySelectorAll('[data-close]').forEach((b) =>
    b.addEventListener('click', () => b.closest('dialog').close('cancel')));

  $('focusDialog').addEventListener('close', () => {
    if ($('focusDialog').returnValue === 'start') startFocus();
  });

  $('settingsForm').addEventListener('submit', async (e) => {
    if (e.submitter?.value !== 'save') return;
    e.preventDefault(); // keep the dialog open until the test call succeeds
    const url = $('sUrl').value.trim(), token = $('sToken').value.trim();
    const prev = Api.getConfig();
    Api.setConfig({ url, token });
    $('sMsg').textContent = 'Testing…';
    try {
      await Api.call('GET', { action: 'ping' });
      if (Native) Native.setConfig({ url, token });
      $('settingsDialog').close();
      loadWeek();
    } catch (err) {
      Api.setConfig(prev);
      $('sMsg').textContent = 'Failed: ' + err.message;
    }
  });


  $('pauseBtn').addEventListener('click', () => (Timer.view()?.paused ? Timer.resume() : Timer.pause()));
  $('skipBtn').addEventListener('click', () => { unlockAudio(); Timer.skip(); });
  $('stopBtn').addEventListener('click', () => {
    if (confirm('Stop this session? Time so far will be logged.')) {
      Timer.stop();
      clearNotification();
    }
  });
  $('pipBtn').addEventListener('click', () => {
    Widget.open(timerData).catch((err) => toast(err.message));
  });

  // Main 1-second loop. In a hidden tab the browser may slow this down;
  // the timer uses timestamps so it catches up on the next tick.
  setInterval(renderTimer, 1000);
  // If the app stays open past midnight, yesterday's tasks roll over.
  let lastDay = todayStr();
  setInterval(() => { if (todayStr() !== lastDay) { lastDay = todayStr(); render(); } }, 60000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      if (Native) { Timer.sync(); loadWeek(); } // things may have changed via the widget
      renderTimer();
      if (Timer.isRunning() && JSON.parse(localStorage.getItem('planner.focusPrefs') || '{}').wake) requestWakeLock();
    }
  });
  window.addEventListener('online', () => Api.flushOutbox());

  if (Native) {
    $('pipBtn').hidden = true; // the home-screen widget replaces the pop-out
    Native.onWeekChanged(loadWeek);
    if (Api.isConfigured()) Native.setConfig(Api.getConfig());
  } else if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').catch((err) => console.warn('SW failed', err));
  }

  renderTimer();
  loadWeek();
})();
