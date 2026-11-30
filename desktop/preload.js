// The only bridge between the widget page and Windows (window.desk).
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desk', {
  fit: (w, h) => ipcRenderer.send('fit', { w, h }),       // size the window to the card
  hide: () => ipcRenderer.send('hide'),                     // back to the tray
  quit: () => ipcRenderer.send('quit'),
  getSettings: () => ipcRenderer.invoke('get-settings'),    // { alwaysOnTop, openAtLogin }
  setSettings: (s) => ipcRenderer.invoke('set-settings', s),
});
