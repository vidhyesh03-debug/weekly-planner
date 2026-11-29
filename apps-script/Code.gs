/**
 * Weekly Planner — Google Apps Script API
 * ---------------------------------------
 * This script is bound to (or opens) your Google Sheet and is deployed as a
 * Web App. It is the ONLY thing the browser app talks to.
 *
 * Tasks columns (found by header name, so order doesn't matter):
 *   id | task | category | week_start | assigned_day | status | done_at
 *
 * What the client is allowed to do (nothing else is exposed):
 *   GET  ?action=week     -> read this week's tasks (+ unfinished tasks from earlier weeks)
 *   POST {action:"done"}  -> mark one task as done (only sets status + done_at)
 *   POST {action:"session"} -> append one Pomodoro session row
 *
 * There is no edit or delete endpoint. Every request must carry the secret
 * token, which is stored in Script Properties (never in the client code).
 *
 * Setup: see README.md. In short: paste this file, run setup() once,
 * copy the token from the log, deploy as Web App (Execute as: Me, Access: Anyone).
 */

// If this script is NOT bound to the sheet (created from script.google.com),
// put the spreadsheet ID here. If it's bound (Extensions > Apps Script), leave ''.
// Don't commit a real ID to a public repo.
const SPREADSHEET_ID = '';

const TABS = {
  Tasks: ['id', 'task', 'category', 'week_start', 'assigned_day', 'status', 'done_at'],
  ParkingLot: ['id', 'title', 'category', 'notes'],
  Sessions: ['date', 'task_id', 'work_min', 'break_min', 'completed'],
};

/* ------------------------------------------------------------------ */
/* One-time setup — run this manually from the Apps Script editor.     */
/* ------------------------------------------------------------------ */

/**
 * Creates missing tabs/headers and generates a secret token (if none yet).
 * Safe to run again: it never overwrites existing data or an existing token.
 */
function setup() {
  const ss = getSpreadsheet_();
  Object.keys(TABS).forEach(function (name) {
    let sh = ss.getSheetByName(name);
    if (!sh) sh = ss.insertSheet(name);
    if (sh.getLastRow() === 0) {
      sh.getRange(1, 1, 1, TABS[name].length).setValues([TABS[name]]).setFontWeight('bold');
      sh.setFrozenRows(1);
    }
  });
  // week_start and done_at as plain text avoids timezone surprises.
  const tasks = ss.getSheetByName('Tasks');
  // Date columns as plain text, so 30/11/2026 stays exactly as typed.
  const tCols = headerIndex_(tasks);
  ['week_start', 'assigned_day'].forEach(function (name) {
    if (tCols[name] !== undefined) tasks.getRange(1, tCols[name] + 1, tasks.getMaxRows(), 1).setNumberFormat('@');
  });
  const props = PropertiesService.getScriptProperties();
  if (!props.getProperty('TOKEN')) {
    props.setProperty('TOKEN', Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, ''));
  }
  Logger.log('Your API token (keep it secret): ' + props.getProperty('TOKEN'));
}

/** Run this if you ever need a new token (the old one stops working). */
function rotateToken() {
  PropertiesService.getScriptProperties().deleteProperty('TOKEN');
  setup();
}

/* ------------------------------------------------------------------ */
/* HTTP entry points                                                   */
/* ------------------------------------------------------------------ */

function doGet(e) {
  return handle_(function () {
    const p = (e && e.parameter) || {};
    checkToken_(p.token);
    if (p.action === 'week') return readWeek_(p.tz);
    if (p.action === 'ping') return { ok: true };
    throw new Error('Unknown action');
  });
}

function doPost(e) {
  return handle_(function () {
    // The client sends JSON as text/plain to avoid a CORS preflight.
    let body;
    try { body = JSON.parse(e.postData.contents); } catch (err) { throw new Error('Bad JSON'); }
    checkToken_(body.token);
    if (body.action === 'done') return markDone_(body.id, body.tz);
    if (body.action === 'session') return logSession_(body);
    throw new Error('Unknown action');
  });
}

/** Wraps a handler: always returns JSON, never leaks a stack trace. */
function handle_(fn) {
  let out;
  try {
    out = fn();
  } catch (err) {
    out = { ok: false, error: String(err && err.message || err) };
  }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

/** Compares the request token with the stored one. */
function checkToken_(token) {
  const real = PropertiesService.getScriptProperties().getProperty('TOKEN');
  if (!real) throw new Error('Server not set up: run setup()');
  if (typeof token !== 'string' || token.length !== real.length) throw new Error('Unauthorized');
  // Constant-time-ish comparison.
  let diff = 0;
  for (let i = 0; i < real.length; i++) diff |= real.charCodeAt(i) ^ token.charCodeAt(i);
  if (diff !== 0) throw new Error('Unauthorized');
}

/* ------------------------------------------------------------------ */
/* Actions                                                             */
/* ------------------------------------------------------------------ */

/**
 * Returns tasks whose week_start is this week's Monday, plus pending tasks
 * from earlier weeks (carry-over). "This week" is computed here on the server
 * in the caller's timezone, so the client cannot ask for arbitrary weeks.
 */
function readWeek_(tz) {
  tz = safeTz_(tz);
  const monday = mondayOf_(new Date(), tz);
  const rows = readTasks_(tz);
  const week = [];
  const carry = [];
  rows.forEach(function (t) {
    if (!t.id || !t.task) return;
    if (t.week_start === monday) week.push(publicTask_(t));
    else if (t.week_start && t.week_start < monday && t.status !== 'done') carry.push(publicTask_(t));
  });
  return { ok: true, weekStart: monday, tasks: week, carryOver: carry };
}

/** Sets status=done and done_at=now on one task. Touches nothing else. */
function markDone_(id, tz) {
  tz = safeTz_(tz);
  id = String(id || '').trim();
  if (!id) throw new Error('Missing id');
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const sh = getSpreadsheet_().getSheetByName('Tasks');
    const cols = headerIndex_(sh);
    const monday = mondayOf_(new Date(), tz);
    const t = readTasks_(tz).find(function (r) { return r.id === id; });
    if (!t) throw new Error('Task not found');
    // Only tasks visible to the client (this week or carry-over) can be marked.
    if (!(t.week_start === monday || (t.week_start && t.week_start < monday))) {
      throw new Error('Task is not in the current week');
    }
    if (t.status === 'done') return { ok: true, already: true };
    const now = Utilities.formatDate(new Date(), tz, "yyyy-MM-dd'T'HH:mm:ss");
    sh.getRange(t._row, cols.status + 1).setValue('done');
    sh.getRange(t._row, cols.done_at + 1).setNumberFormat('@').setValue(now);
    return { ok: true, done_at: now };
  } finally {
    lock.releaseLock();
  }
}

/** Appends one row to Sessions after validating every field. */
function logSession_(b) {
  const date = String(b.date || '');
  if (!/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2})?)?$/.test(date)) throw new Error('Bad date');
  const taskId = String(b.task_id || '').trim().slice(0, 100);
  const work = clampInt_(b.work_min, 0, 24 * 60);
  const brk = clampInt_(b.break_min, 0, 24 * 60);
  const completed = b.completed === true;
  // The task must exist (prevents filling the sheet with junk ids).
  if (!readTasks_('UTC').some(function (t) { return t.id === taskId; })) throw new Error('Unknown task_id');

  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const sh = getSpreadsheet_().getSheetByName('Sessions');
    const cols = headerIndex_(sh);
    const row = new Array(sh.getLastColumn()).fill('');
    row[cols.date] = date;
    row[cols.task_id] = taskId;
    row[cols.work_min] = work;
    row[cols.break_min] = brk;
    row[cols.completed] = completed;
    // Write the date as text so Sheets doesn't reinterpret it.
    sh.appendRow(row.map(function (v, i) { return i === cols.date ? "'" + v : v; }));
    return { ok: true };
  } finally {
    lock.releaseLock();
  }
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function getSpreadsheet_() {
  return SPREADSHEET_ID ? SpreadsheetApp.openById(SPREADSHEET_ID) : SpreadsheetApp.getActiveSpreadsheet();
}

/** Maps header names (lower-case) to 0-based column indexes. Column order doesn't matter. */
function headerIndex_(sh) {
  const header = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  const idx = {};
  header.forEach(function (h, i) { idx[String(h).trim().toLowerCase()] = i; });
  return idx;
}

/** Reads every Tasks row into plain objects with normalised values. */
function readTasks_(tz) {
  const sh = getSpreadsheet_().getSheetByName('Tasks');
  if (!sh || sh.getLastRow() < 2) return [];
  const cols = headerIndex_(sh);
  ['id', 'task', 'category', 'week_start', 'status', 'done_at'].forEach(function (c) {
    if (cols[c] === undefined) throw new Error('Tasks tab is missing column: ' + c);
  });
  const values = sh.getRange(2, 1, sh.getLastRow() - 1, sh.getLastColumn()).getValues();
  return values.map(function (r, i) {
    return {
      _row: i + 2,
      id: String(r[cols.id]).trim(),
      task: String(r[cols.task]).trim(),
      category: String(r[cols.category]).trim(),
      week_start: toDateStr_(r[cols.week_start], tz),
      // Optional column: the day (Mon–Sat) the task is planned for, or ''.
      assigned_day: cols.assigned_day === undefined ? '' : toDateStr_(r[cols.assigned_day], tz),
      status: String(r[cols.status]).trim().toLowerCase() === 'done' ? 'done' : 'pending',
      done_at: r[cols.done_at] instanceof Date
        ? Utilities.formatDate(r[cols.done_at], tz, "yyyy-MM-dd'T'HH:mm:ss")
        : String(r[cols.done_at]).trim(),
    };
  });
}

/** Only these fields ever leave the server. */
function publicTask_(t) {
  return {
    id: t.id, task: t.task, category: t.category, week_start: t.week_start,
    assigned_day: t.assigned_day, status: t.status, done_at: t.done_at,
  };
}

/**
 * Accepts a Date cell or a typed string; returns 'YYYY-MM-DD' or ''.
 * Typed formats: 2026-11-30 (year first) or 30/11/2026, 30-11-2026, 30.11.2026 (day first).
 */
function toDateStr_(v, tz) {
  if (v instanceof Date) return Utilities.formatDate(v, tz, 'yyyy-MM-dd');
  const s = String(v).trim();
  const pad = function (n) { return ('0' + n).slice(-2); };
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return m[1] + '-' + pad(m[2]) + '-' + pad(m[3]);
  m = s.match(/^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{4})$/);
  if (m) return m[3] + '-' + pad(m[2]) + '-' + pad(m[1]);
  return '';
}

/** Monday of the week containing `date`, in timezone `tz`, as 'YYYY-MM-DD'. */
function mondayOf_(date, tz) {
  const ymd = Utilities.formatDate(date, tz, 'yyyy-MM-dd').split('-').map(Number);
  const d = new Date(Date.UTC(ymd[0], ymd[1] - 1, ymd[2]));
  const dow = (d.getUTCDay() + 6) % 7; // Monday = 0
  d.setUTCDate(d.getUTCDate() - dow);
  return Utilities.formatDate(d, 'UTC', 'yyyy-MM-dd');
}

/** Accepts an IANA timezone like 'Asia/Kolkata'; falls back to the script's timezone. */
function safeTz_(tz) {
  if (typeof tz === 'string' && /^[A-Za-z_]+(\/[A-Za-z0-9_+\-]+){0,2}$/.test(tz)) {
    try { Utilities.formatDate(new Date(), tz, 'yyyy'); return tz; } catch (e) { /* fall through */ }
  }
  return Session.getScriptTimeZone();
}

function clampInt_(v, min, max) {
  const n = Math.round(Number(v));
  if (!isFinite(n)) return min;
  return Math.max(min, Math.min(max, n));
}
