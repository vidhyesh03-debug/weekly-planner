/*
 * app.js — UI wiring: task list, Done buttons, focus dialog, timer card,
 * sounds, notifications, wake lock, service worker.
 */
(function () {
  const $ = (id) => document.getElementById(id);
  const GROUP_KEY = 'planner.groupBy';
  const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

  let week = null; // { weekStart, tasks, carryOver }
  // Set only inside the Android app (js/native-timer.js): the native timer and
  // home-screen widget, which handle alerts, notifications and session logging.
  const Native = window.NativePlanner || null;
  let groupBy = localStorage.getItem(GROUP_KEY) || 'category';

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

  function render() {
    if (!week) return;
    $('weekLabel').textContent = weekLabel(week.weekStart);
    const done = week.tasks.filter((t) => t.status === 'done').length;
    $('progress').textContent = week.tasks.length ? `${done} of ${week.tasks.length} done` : '';

    const list = $('taskList');
    list.innerHTML = '';
    if (!week.tasks.length) list.innerHTML = '<p class="empty">No tasks for this week yet.</p>';
    else if (groupBy === 'category') renderByCategory(list, week.tasks);
    else renderByDay(list, week.tasks);

    const carry = week.carryOver || [];
    $('carrySection').hidden = !carry.length;
    $('carryList').innerHTML = '';
    carry.forEach((t) => $('carryList').appendChild(taskRow(t, 'from week of ' + shortDate(t.week_start))));

    document.querySelectorAll('.seg button').forEach((b) =>
      b.setAttribute('aria-selected', String(b.dataset.group === groupBy)));
    fillTaskSelect();
  }

  function renderByCategory(list, tasks) {
    const groups = {};
    tasks.forEach((t) => (groups[t.category || 'Other'] ||= []).push(t));
    Object.keys(groups).sort().forEach((cat) => {
      list.appendChild(heading(cat));
      // pending first, done at the bottom of each group
      groups[cat].sort((a, b) => (a.status === 'done') - (b.status === 'done'))
        .forEach((t) => list.appendChild(taskRow(t)));
    });
  }

  /**
   * The sheet has no "day" column, so the day view shows open tasks first,
   * then Monday..Sunday with the tasks completed on each day.
   */
  function renderByDay(list, tasks) {
    const open = tasks.filter((t) => t.status !== 'done');
    list.appendChild(heading('Open'));
    if (!open.length) list.insertAdjacentHTML('beforeend', '<p class="empty">All done 🎉</p>');
    open.forEach((t) => list.appendChild(taskRow(t, t.category)));

    const byDay = DAYS.map(() => []);
    tasks.filter((t) => t.status === 'done').forEach((t) => {
      // Days since this week's Monday; done earlier/later/unknown -> clamp into Mon..Sun
      const d = t.done_at ? new Date(t.done_at.slice(0, 10) + 'T00:00') : null;
      let idx = d && !isNaN(d) ? Math.round((d - addDays(week.weekStart, 0)) / 86400000) : 6;
      idx = Math.max(0, Math.min(6, idx));
      byDay[idx].push(t);
    });
    const today = (new Date().getDay() + 6) % 7;
    DAYS.forEach((name, i) => {
      if (!byDay[i].length && i > today) return; // hide empty future days
      list.appendChild(heading(name + ' · ' + shortDate(addDays(week.weekStart, i))));
      if (!byDay[i].length) list.insertAdjacentHTML('beforeend', '<p class="empty">—</p>');
      byDay[i].forEach((t) => list.appendChild(taskRow(t, t.category)));
    });
  }

  function heading(text) {
    const h = document.createElement('h2');
    h.textContent = text;
    return h;
  }

  /** One task row with a single Done button (tap twice to confirm). */
  function taskRow(t, meta) {
    const row = document.createElement('div');
    row.className = 'task' + (t.status === 'done' ? ' done' : '');
    const title = document.createElement('div');
    title.className = 'title';
    title.textContent = t.task;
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

  /** There is no undo from the app, so the first tap only arms the button. */
  async function onDone(t, btn) {
    if (!btn.classList.contains('confirm')) {
      btn.classList.add('confirm');
      btn.textContent = 'Sure?';
      setTimeout(() => { if (btn.isConnected && !btn.disabled) { btn.classList.remove('confirm'); btn.textContent = 'Done'; } }, 3000);
      return;
    }
    btn.disabled = true;
    btn.textContent = '…';
    try {
      const res = await Api.markDone(t.id);
      t.status = 'done';
      t.done_at = res.done_at || new Date().toISOString();
      // a finished carry-over task simply disappears from the carry list
      if (week.carryOver) week.carryOver = week.carryOver.filter((c) => c.status !== 'done');
      if (Native) Native.setWeek(week);
      render();
    } catch (err) {
      btn.disabled = false;
      btn.classList.remove('confirm');
      btn.textContent = 'Done';
      toast('Could not mark done: ' + err.message);
    }
  }

  /** Pending tasks in display order (this week, then carry-over). */
  function pendingTasks() {
    if (!week) return [];
    return [...week.tasks, ...(week.carryOver || [])].filter((t) => t.status !== 'done');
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

  document.querySelectorAll('.seg button').forEach((b) =>
    b.addEventListener('click', () => {
      groupBy = b.dataset.group;
      localStorage.setItem(GROUP_KEY, groupBy);
      render();
    }));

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
