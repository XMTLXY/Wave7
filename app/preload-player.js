'use strict';

// Runs in the hidden music.apple.com window. Forwards events posted by player-bridge.js
// (which lives in the page's world) to the main process.
const { ipcRenderer } = require('electron');

window.addEventListener('message', (event) => {
  const msg = event.data;
  if (event.source !== window || !msg || msg.__wave7 !== true) return;
  ipcRenderer.send('player-event', { type: msg.type, data: msg.data });
});
