// The only bridge between the widget page and Windows (window.desk).
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desk', {
  mouse: (on) => ipcRenderer.send('mouse', !!on),         // catch the mouse (true) or let clicks through
  full: (on) => ipcRenderer.send('full', !!on),           // full-screen timer on / off
  hide: () => ipcRenderer.send('hide'),                     // back to the tray
  quit: () => ipcRenderer.send('quit'),
  getSettings: () => ipcRenderer.invoke('get-settings'),    // { alwaysOnTop, openAtLogin }
  setSettings: (s) => ipcRenderer.invoke('set-settings', s),
});
