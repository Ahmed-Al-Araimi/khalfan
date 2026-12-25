/* his updates: the installed Khalfan looks at this repo's GitHub Releases a little after he starts, every few hours, and
 * when the PC wakes up. A new version downloads quietly in the background; then he waits for a good moment (nobody at the
 * PC, nobody holding him, no job on your file, no menu open) and changes into it: gone for a few seconds, back as the
 * new one, and he shows what is new (news.json). The tray says when one is ready, and changes him at once if you ask.
 * Run from source (npm start), he never updates himself. No network, no new version, GitHub down: he only notes it in
 * his log and carries on.
 */
'use strict';
const { app, powerMonitor } = require('electron');

const HOURS = 60 * 60 * 1000;

// busy(): true while he must not go (held, a job, a menu, his cloud...); changed(): the tray's words changed
module.exports = function startUpdates({ log, tray, quitting, busy = () => false, changed = () => {} }) {
  const state = { phase: 'idle', version: app.getVersion(), next: null, checkedAt: 0, asked: false };
  const api = { state, check: () => {}, now: () => {}, label: () => null };
  if (!app.isPackaged) return api;
  let U;
  try { ({ autoUpdater: U } = require('electron-updater')); } catch (e) { log('updates: not available:', e.message); return api; }
  const set = (phase, next) => { state.phase = phase; if (next !== undefined) state.next = next; changed(); };
  const balloon = (title, content) => { const t = tray(); try { if (t) t.displayBalloon({ title, content, iconType: 'info' }); } catch (e) { /* no balloon */ } };
  U.autoDownload = true;
  U.autoInstallOnAppQuit = true;                                  // (if he is quit before a good moment comes)
  U.logger = null;
  U.on('update-available', (i) => { log('updates: downloading', i.version); set('downloading', i.version); });
  U.on('update-not-available', () => { log('updates: up to date', app.getVersion()); set('idle'); if (state.asked) balloon('Khalfan ' + app.getVersion(), 'He is up to date.'); state.asked = false; });
  U.on('error', (e) => {
    log('updates: could not check:', String(e && e.message || e).split('\n')[0]);
    if (state.phase !== 'ready') set('idle');
    if (state.asked) balloon('Khalfan', 'Could not look for updates. Try again later.');
    state.asked = false;
  });
  U.on('update-downloaded', (i) => {
    if (state.phase === 'ready' && state.next === i.version) return;
    log('updates: ready', i.version); set('ready', i.version); state.asked = false;
    balloon('Khalfan ' + i.version + ' is here', 'He will change into it when you step away. Or do it now from his tray menu.');
    waitForMoment();
  });

  // the change: when nobody has touched the PC for two minutes and he is not busy (looked at every 5 s)
  let waiting = null;
  function waitForMoment() {
    clearInterval(waiting);
    waiting = setInterval(() => { let idle = 0; try { idle = powerMonitor.getSystemIdleTime(); } catch (e) { idle = 0; } if (idle >= 120 && !busy()) go('a quiet moment'); }, 5000);
  }
  function go(why) {
    if (state.phase !== 'ready') return;
    clearInterval(waiting);
    log('updates: changing into', state.next, '-', why); set('changing');
    quitting();
    U.quitAndInstall(true, true);
  }
  api.now = () => {                                               // asked for in the tray: at once, unless he is busy
    if (state.phase !== 'ready') return;
    const t = setInterval(() => { if (!busy()) { clearInterval(t); go('asked in the tray'); } }, 250);
  };
  api.check = (asked) => {
    if (['downloading', 'ready', 'changing'].includes(state.phase)) return;
    state.asked = !!asked; state.checkedAt = Date.now(); set('checking');
    U.checkForUpdates().then((r) => { if (r && r.downloadPromise) r.downloadPromise.catch(() => { /* logged by 'error' */ }); }).catch(() => { /* logged by 'error' */ });
  };
  api.label = () => ({ checking: 'Looking for updates...', downloading: `Downloading Khalfan ${state.next}...`, ready: `Change into Khalfan ${state.next} now`, changing: 'Changing...' })[state.phase] || `Look for updates (this is ${state.version})`;
  setTimeout(() => api.check(), 20 * 1000);
  setInterval(() => api.check(), 4 * HOURS);
  try { powerMonitor.on('resume', () => setTimeout(() => { if (Date.now() - state.checkedAt > 2 * HOURS) api.check(); }, 60 * 1000)); } catch (e) { /* no power events */ }
  return api;
};

// after he changed into a new version: what is new in him (news.json), once. He changes while nobody is at the PC, so he
// waits until somebody is back and he is on the screen. Somebody who just installed him gets no news
module.exports.whatsNew = function whatsNew({ settings, save, known, visible, show, log, after = 8000 }) {
  const v = app.getVersion(), told = () => { settings.version = v; save(); };
  if (settings.version === v) return;
  let news = null;
  try { news = require('./news.json')[v]; } catch (e) { news = null; }
  if (!known || !news) { told(); return; }
  const from = Date.now(), t = setInterval(() => {
    let idle = 999;
    try { idle = powerMonitor.getSystemIdleTime(); } catch (e) { idle = 0; }
    if (Date.now() - from < after || idle > 15 || !visible()) return;
    if (!show(news.title, news.lines)) return;                       // (not now: a menu, a card or a job is going on)
    clearInterval(t); told(); log('news: told what is new in', v);
  }, 2000);
};
