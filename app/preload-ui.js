'use strict';

// Bridge between the Wave7 UI (ui/) and the main process.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('md', {
  // Calls a method of player-bridge.js inside the hidden Apple Music page.
  call: (method, ...args) => ipcRenderer.invoke('player-call', { method, args }),
  // App-level commands: settings, theme, showing the web player.
  app: (cmd, ...args) => ipcRenderer.invoke('app-call', { cmd, args }),
  onPlayer: (cb) => ipcRenderer.on('player-event', (_e, msg) => cb(msg)),
  onApp: (cb) => ipcRenderer.on('app-event', (_e, msg) => cb(msg)),
});
