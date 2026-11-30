/*
 * Week Widget for Windows: a small frameless window showing widget.html.
 *
 *  - always on top (can be turned off), no taskbar button: it lives in the tray
 *  - opens when you sign in to Windows (can be turned off)
 *  - remembers where you dragged it
 *  - the window is resized to fit the card (desk.js tells us its size)
 *
 * All the planner logic is in the web page (web/js/desk.js); this file only
 * manages the window. Data goes straight from the page to your Apps Script.
 */
const { app, BrowserWindow, Tray, Menu, ipcMain, screen, nativeImage } = require('electron');
const path = require('path');
const fs = require('fs');

// Windows can mistake a small transparent always-on-top window for a hidden
// one and slow it right down (stale clock, slow requests). Turn that off.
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

let win = null;
let tray = null;

/* ---------- small JSON file for window position and options ---------- */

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

/* ---------- window ---------- */

function start() {
  let st = readState();
  if (st.alwaysOnTop === undefined) { // first run: on top + open at sign-in
    st = writeState({ alwaysOnTop: true });
    setLogin(true);
  }

  const wa = screen.getPrimaryDisplay().workArea;
  const pos = onScreen(st.x, st.y) ? { x: st.x, y: st.y } : { x: wa.x + wa.width - 400, y: wa.y + 24 };

  win = new BrowserWindow({
    width: 380, height: 430, ...pos,
    frame: false, transparent: true, hasShadow: false, backgroundColor: '#00000000',
    resizable: false, maximizable: false, minimizable: false, fullscreenable: false,
    skipTaskbar: true, alwaysOnTop: st.alwaysOnTop !== false, show: false,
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
  win.loadFile(path.join(__dirname, 'web', 'widget.html'));
  win.once('ready-to-show', () => win.show());

  // Stay a widget: no navigating away, no new windows.
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  win.on('moved', () => {
    const [x, y] = win.getPosition();
    writeState({ x, y });
  });
  win.on('close', (e) => { // the window's close just hides it; Quit is in the tray
    if (!app.isQuitting) { e.preventDefault(); win.hide(); }
  });

  makeTray();
}

/** True when (x, y) is inside one of the connected screens. */
function onScreen(x, y) {
  if (typeof x !== 'number' || typeof y !== 'number') return false;
  return screen.getAllDisplays().some(({ workArea: a }) =>
    x >= a.x - 50 && y >= a.y - 20 && x < a.x + a.width - 100 && y < a.y + a.height - 100);
}

function showWidget() {
  if (!win) return;
  win.show();
  win.focus();
}

function makeTray() {
  const icon = nativeImage.createFromPath(path.join(__dirname, 'web', 'icons', 'icon-192.png')).resize({ width: 16, height: 16 });
  tray = new Tray(icon);
  tray.setToolTip('Week Widget');
  tray.on('click', () => (win.isVisible() ? win.hide() : showWidget()));
  refreshTrayMenu();
}

function refreshTrayMenu() {
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Show widget', click: showWidget },
    { type: 'separator' },
    {
      label: 'Always on top', type: 'checkbox', checked: win.isAlwaysOnTop(),
      click: (m) => { win.setAlwaysOnTop(m.checked); writeState({ alwaysOnTop: m.checked }); },
    },
    {
      label: 'Open when I sign in', type: 'checkbox', checked: getLogin(), enabled: app.isPackaged,
      click: (m) => setLogin(m.checked),
    },
    {
      label: 'Move to top-right corner',
      click: () => {
        const wa = screen.getPrimaryDisplay().workArea;
        win.setPosition(wa.x + wa.width - win.getSize()[0] - 16, wa.y + 16);
        showWidget();
      },
    },
    { type: 'separator' },
    { label: 'Quit', click: quit },
  ]));
}

function quit() {
  app.isQuitting = true;
  app.quit();
}

/* ---------- messages from the page (preload.js) ---------- */

ipcMain.on('fit', (_e, { w, h }) => {
  if (!win) return;
  const width = Math.max(200, Math.min(800, Math.round(w)));
  const height = Math.max(120, Math.min(1000, Math.round(h)));
  win.setContentSize(width, height);
  // keep the bottom edge on screen when the card grows
  const [x, y] = win.getPosition();
  const a = screen.getDisplayMatching(win.getBounds()).workArea;
  if (y + height > a.y + a.height) win.setPosition(x, Math.max(a.y, a.y + a.height - height));
});
ipcMain.on('hide', () => win && win.hide());
ipcMain.on('quit', quit);
ipcMain.handle('get-settings', () => ({ alwaysOnTop: win.isAlwaysOnTop(), openAtLogin: getLogin() }));
ipcMain.handle('set-settings', (_e, s) => {
  win.setAlwaysOnTop(!!s.alwaysOnTop);
  writeState({ alwaysOnTop: !!s.alwaysOnTop });
  setLogin(!!s.openAtLogin);
  refreshTrayMenu();
  return true;
});
