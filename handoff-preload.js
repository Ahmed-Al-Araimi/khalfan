'use strict';
// The bridge for the hand-off menu window (app/handoff-popup.html).
const { contextBridge, ipcRenderer } = require('electron');

const IN = new Set(['ho-menu', 'ho-placed', 'ho-hide', 'ho-status', 'ho-job', 'ho-thumb']);
contextBridge.exposeInMainWorld('ho', {
  on: (ch, fn) => { if (IN.has(ch)) ipcRenderer.on(ch, (e, d) => fn(d)); },
  size: (w, h) => ipcRenderer.send('ho-size', w, h),
  run: (action, opts) => ipcRenderer.send('ho-run', action, opts || {}),
  close: () => ipcRenderer.send('ho-close'),
  closed: (n) => ipcRenderer.send('ho-closed', n),                       // (n: which goodbye this answers)
  hover: (on) => ipcRenderer.send('ho-hover', !!on),
  showItem: (p) => ipcRenderer.send('ho-show-item', p),
  openItem: (p) => ipcRenderer.send('ho-open-item', p),
  dragOut: (p) => ipcRenderer.send('ho-drag-out', p),
  cancelJob: (id) => ipcRenderer.send('ho-cancel-job', id),
  log: (...a) => ipcRenderer.send('ho-log', ...a),
  fling: (b) => ipcRenderer.send('ho-fling', b),                         // a crumpled card, handed to his window to throw away
});
