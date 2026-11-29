/*
 * api.js — the only code that talks to the Google Apps Script backend.
 * Exposes window.Api with three calls: getWeek, markDone, logSession.
 * URL + token are stored in localStorage (set via the Settings dialog).
 */
(function () {
  const CFG_KEY = 'planner.config';
  const CACHE_KEY = 'planner.weekCache';
  const OUTBOX_KEY = 'planner.sessionOutbox';
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;

  function getConfig() {
    try { return JSON.parse(localStorage.getItem(CFG_KEY)) || {}; } catch { return {}; }
  }
  function setConfig(cfg) { localStorage.setItem(CFG_KEY, JSON.stringify(cfg)); }
  function isConfigured() { const c = getConfig(); return !!(c.url && c.token); }

  /** Throws on network error or { ok:false } from the server. */
  async function call(method, params) {
    const { url, token } = getConfig();
    if (!url || !token) throw new Error('Open Settings and add your Apps Script URL and token.');
    let res;
    if (method === 'GET') {
      const q = new URLSearchParams({ ...params, token, tz });
      res = await fetch(url + '?' + q.toString(), { cache: 'no-store' });
    } else {
      // text/plain keeps this a "simple" request, so no CORS preflight
      // (Apps Script can't answer preflights).
      res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ ...params, token, tz }),
      });
    }
    if (!res.ok) throw new Error('Server error ' + res.status);
    const data = await res.json();
    if (!data.ok) throw new Error(data.error || 'Request failed');
    return data;
  }

  /** This week's tasks. Falls back to the last cached copy when offline. */
  async function getWeek() {
    try {
      const data = await call('GET', { action: 'week' });
      localStorage.setItem(CACHE_KEY, JSON.stringify({ at: Date.now(), data }));
      return { data, cached: false };
    } catch (err) {
      const cached = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
      if (cached) return { data: cached.data, cached: true, error: err };
      throw err;
    }
  }

  function markDone(id) { return call('POST', { action: 'done', id }); }

  /**
   * Logs a Pomodoro session. If it fails (offline, etc.) it is kept in an
   * outbox in localStorage and retried later by flushOutbox().
   */
  async function logSession(session) {
    const box = readOutbox();
    box.push(session);
    localStorage.setItem(OUTBOX_KEY, JSON.stringify(box));
    return flushOutbox();
  }

  function readOutbox() {
    try { return JSON.parse(localStorage.getItem(OUTBOX_KEY)) || []; } catch { return []; }
  }

  let flushing = false;
  async function flushOutbox() {
    if (flushing || !isConfigured()) return;
    flushing = true;
    try {
      let box = readOutbox();
      while (box.length) {
        try {
          await call('POST', { action: 'session', ...box[0] });
        } catch (err) {
          // Server rejected it as invalid -> drop it, otherwise keep and stop.
          if (/Unknown task_id|Bad date/.test(err.message)) console.warn('Dropping session', box[0], err);
          else return;
        }
        box = readOutbox().slice(1);
        localStorage.setItem(OUTBOX_KEY, JSON.stringify(box));
      }
    } finally {
      flushing = false;
    }
  }

  window.Api = { getConfig, setConfig, isConfigured, call, getWeek, markDone, logSession, flushOutbox };
})();
