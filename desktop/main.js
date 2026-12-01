/*
 * Week Widget for Windows: a "dynamic island" across the top of the screen.
 *
 *  - a transparent, frameless window as wide as the screen, pinned to the top
 *    edge; the page draws a thin strip and drops a sheet down from it
 *  - the window lets every click through except where the page asks for the
 *    mouse (the middle of the strip, or the open island), so it never blocks
 *    the title bars or apps underneath
 *  - "Keep windows below the strip" (on by default): the strip is registered
 *    with Windows as an app bar, like the taskbar, so maximised windows start
 *    just under it instead of being covered; when a full-screen app runs
 *    (video, slides, games) the island steps aside
 *  - full-screen timer: the window grows to cover the whole screen
 *  - always on top (can be turned off), no taskbar button: it lives in the
 *    tray; opens when you sign in (can be turned off)
 *
 * All the planner logic is in the web page (web/js/desk.js); this file only
 * manages the window. Data goes straight from the page to your Apps Script.
 */
const { app, BrowserWindow, Tray, Menu, ipcMain, screen, nativeImage } = require('electron');
const path = require('path');
const fs = require('fs');

// Windows can mistake a transparent always-on-top window for a hidden one and
// slow it right down (stale clock, slow requests). Turn that off.
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');

// A development run keeps its own settings, separate from the installed app.
if (!app.isPackaged) app.setPath('userData', path.join(app.getPath('appData'), 'Week Widget Dev'));

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.setAppUserModelId('com.weeklyplanner.widget'); // needed for notifications
  app.on('second-instance', showWidget);
  app.whenReady().then(start);
}

// Room for the strip, the open sheet and the task list under it. The empty
// part is transparent and lets clicks through.
const ISLAND_HEIGHT = 600;
const STRIP_HEIGHT = 30; // must match .strip in widget.css

let win = null;
let tray = null;
let full = false;

/* ---------- small JSON file for options ---------- */

const stateFile = () => path.join(app.getPath('userData'), 'window.json');
function readState() {
  try { return JSON.parse(fs.readFileSync(stateFile(), 'utf8')); } catch { return {}; }
}
function writeState(patch) {
  const s = { ...readState(), ...patch };
  fs.mkdirSync(path.dirname(stateFile()), { recursive: true });
  fs.writeFileSync(stateFile(), JSON.stringify(s));
  return s;
}

/* ---------- open at sign-in ---------- */

// The portable .exe unpacks itself to a temp folder; register the real file.
const exePath = () => process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;
function getLogin() {
  return app.getLoginItemSettings({ path: exePath() }).openAtLogin;
}
function setLogin(on) {
  if (!app.isPackaged) return; // never register a dev build
  app.setLoginItemSettings({ openAtLogin: on, path: exePath() });
}

/* ---------- app bar: reserve the strip's space, like the taskbar ---------- */

const ABM_NEW = 0, ABM_REMOVE = 1, ABM_QUERYPOS = 2, ABM_SETPOS = 3, ABE_TOP = 1;
const ABN_POSCHANGED = 1, ABN_FULLSCREENAPP = 2;
const APPBAR_MSG = 0x8000 + 0x51; // WM_APP + n: Windows tells us about the work area here

let shell = null; // { ABD, call } once loaded, false if it can't be
function shellApi() {
  if (shell !== null) return shell;
  try {
    const koffi = require('koffi');
    const RECT = koffi.struct('AB_RECT', { left: 'long', top: 'long', right: 'long', bottom: 'long' });
    const ABD = koffi.struct('APPBARDATA', {
      cbSize: 'uint32', hWnd: 'intptr', uCallbackMessage: 'uint32', uEdge: 'uint32', rc: RECT, lParam: 'intptr',
    });
    const call = koffi.load('shell32.dll').func('uintptr __stdcall SHAppBarMessage(uint32 msg, _Inout_ APPBARDATA *data)');
    shell = { size: koffi.sizeof(ABD), call };
  } catch (err) {
    console.error('App bar not available:', err.message);
    shell = false;
  }
  return shell;
}

let barOn = false;      // registered with Windows
let hiddenForFullscreenApp = false;
function barData() {
  const pr = screen.dipToScreenRect(null, display().bounds); // physical pixels
  const h = Math.round(STRIP_HEIGHT * display().scaleFactor);
  return {
    cbSize: shell.size, hWnd: Number(win.getNativeWindowHandle().readBigUInt64LE(0)),
    uCallbackMessage: APPBAR_MSG, uEdge: ABE_TOP,
    rc: { left: pr.x, top: pr.y, right: pr.x + pr.width, bottom: pr.y + h }, lParam: 0,
  };
}
/** Reserve (or give back) the strip's height at the top of the screen. */
function reserve(on) {
  if (!win || !shellApi()) return;
  try {
    if (on) {
      const d = barData();
      if (!barOn) { shell.call(ABM_NEW, d); barOn = true; }
      const h = d.rc.bottom - d.rc.top;
      shell.call(ABM_QUERYPOS, d);
      d.rc.bottom = d.rc.top + h;
      shell.call(ABM_SETPOS, d);
      pin(); // Windows nudges our own window below the reserved area: put it back
      setTimeout(pin, 400); // (it can do so a moment later, too)
    } else if (barOn) {
      shell.call(ABM_REMOVE, barData());
      barOn = false;
    }
  } catch (err) {
    console.error('App bar call failed:', err.message);
  }
}
const wantReserve = () => readState().reserve !== false;

/* ---------- window ---------- */

const display = () => screen.getPrimaryDisplay();
function islandBounds() {
  const b = display().bounds;
  return { x: b.x, y: b.y, width: b.width, height: Math.min(ISLAND_HEIGHT, b.height) };
}
/** Puts the window back where it belongs (top edge, or the whole screen). */
function pin() {
  if (!win) return;
  const want = full ? display().bounds : islandBounds();
  const b = win.getBounds();
  if (b.x !== want.x || b.y !== want.y || b.width !== want.width || b.height !== want.height) win.setBounds(want);
}
function place() {
  if (!win) return;
  pin();
  if (barOn) reserve(true); // the screen changed: reserve again at the new size
}
function setOnTop(on) {
  // 'screen-saver' keeps it above maximised windows and the taskbar.
  if (on) win.setAlwaysOnTop(true, 'screen-saver'); else win.setAlwaysOnTop(false);
}

function start() {
  let st = readState();
  if (st.alwaysOnTop === undefined) { // first run: on top + open at sign-in
    st = writeState({ alwaysOnTop: true });
    setLogin(true);
  }

  win = new BrowserWindow({
    ...islandBounds(),
    frame: false, transparent: true, hasShadow: false, backgroundColor: '#00000000', thickFrame: false,
    resizable: false, movable: false, maximizable: false, minimizable: false, fullscreenable: false,
    skipTaskbar: true, show: false,
    title: 'Week Widget',
    icon: path.join(__dirname, 'web', 'icons', 'icon-192.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      autoplayPolicy: 'no-user-gesture-required', // so the chime can play
      backgroundThrottling: false, // keep the clock ticking when not focused
    },
  });
  setOnTop(st.alwaysOnTop !== false);
  win.setIgnoreMouseEvents(true, { forward: true }); // clicks go through until the page asks
  win.loadFile(path.join(__dirname, 'web', 'widget.html'));
  win.once('ready-to-show', () => win.showInactive());

  // Stay a widget: no navigating away, no new windows.
  win.webContents.on('will-navigate', (e) => e.preventDefault());

  // Keep windows below the strip; step aside for full-screen apps.
  if (wantReserve()) reserve(true);
  win.hookWindowMessage(APPBAR_MSG, (wParam, lParam) => {
    const code = Number(wParam.readBigUInt64LE(0));
    if (code === ABN_POSCHANGED && barOn) reserve(true);
    if (code === ABN_FULLSCREENAPP) {
      const fullApp = Number(lParam.readBigUInt64LE(0)) !== 0;
      if (fullApp && win.isVisible() && !full) { hiddenForFullscreenApp = true; win.hide(); }
      else if (!fullApp && hiddenForFullscreenApp) { hiddenForFullscreenApp = false; win.showInactive(); }
    }
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  win.on('moved', pin);
  win.on('close', (e) => { // closing just hides it; Quit is in the tray
    if (!app.isQuitting) { e.preventDefault(); hideWidget(); }
  });

  // Screen resolution, scaling or the main display changed: re-fit.
  screen.on('display-metrics-changed', place);
  screen.on('display-added', place);
  screen.on('display-removed', place);

  makeTray();
}

function showWidget() {
  if (!win) return;
  hiddenForFullscreenApp = false;
  if (wantReserve()) reserve(true);
  place();
  win.showInactive();
}
function hideWidget() {
  if (!win) return;
  reserve(false); // give the space back while hidden
  win.hide();
}

function makeTray() {
  const icon = nativeImage.createFromPath(path.join(__dirname, 'web', 'icons', 'icon-192.png')).resize({ width: 16, height: 16 });
  tray = new Tray(icon);
  tray.setToolTip('Week Widget');
  tray.on('click', () => (win.isVisible() ? hideWidget() : showWidget()));
  refreshTrayMenu();
}

function refreshTrayMenu() {
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Show island', click: showWidget },
    { label: 'Hide island', click: hideWidget },
    { type: 'separator' },
    {
      label: 'Always on top', type: 'checkbox', checked: win.isAlwaysOnTop(),
      click: (m) => { setOnTop(m.checked); writeState({ alwaysOnTop: m.checked }); },
    },
    {
      label: 'Keep windows below the strip', type: 'checkbox', checked: wantReserve(), enabled: !!shellApi(),
      click: (m) => { writeState({ reserve: m.checked }); reserve(m.checked); },
    },
    {
      label: 'Open when I sign in', type: 'checkbox', checked: getLogin(), enabled: app.isPackaged,
      click: (m) => setLogin(m.checked),
    },
    { type: 'separator' },
    { label: 'Quit', click: quit },
  ]));
}

function quit() {
  app.isQuitting = true;
  reserve(false); // always give the screen space back
  app.quit();
}
app.on('before-quit', () => reserve(false));

/* ---------- messages from the page (preload.js) ---------- */

ipcMain.on('mouse', (_e, on) => {
  if (!win) return;
  if (full) on = true; // the full-screen timer takes the whole screen
  // No focus change here: hovering never takes the keyboard from your app.
  // Clicking into the island activates the window as usual.
  win.setIgnoreMouseEvents(!on, { forward: true });
});
ipcMain.on('full', (_e, on) => {
  if (!win) return;
  full = !!on;
  place();
  win.setIgnoreMouseEvents(!full, { forward: true });
  if (full) win.focus();
});
ipcMain.on('hide', hideWidget);
ipcMain.on('quit', quit);
ipcMain.handle('get-settings', () => ({
  alwaysOnTop: win.isAlwaysOnTop(), openAtLogin: getLogin(), reserve: wantReserve(), canReserve: !!shellApi(),
}));
ipcMain.handle('set-settings', (_e, s) => {
  setOnTop(!!s.alwaysOnTop);
  writeState({ alwaysOnTop: !!s.alwaysOnTop, reserve: !!s.reserve });
  reserve(!!s.reserve);
  setLogin(!!s.openAtLogin);
  refreshTrayMenu();
  return true;
});
