/* Khalfan's hands: you hand him a file, a menu comes out of him ("What do you want me to do with it?"), he does it.
 *
 * The tools are the app's own, in actions/ (zip, unzip, PDF, images, rename, copy path, Recycle Bin). This module
 * (main process):
 *   - notices a file drag anywhere (a mouse button held while the shell's drag image is up) and tells the page, so he
 *     turns to it and reaches for it; the drop itself lands on his window (it takes the mouse while the cursor is on him);
 *   - opens the menu window beside him when a file is dropped on him, or sent with Explorer's Send to;
 *   - runs the job and reports progress and the result to the menu and to him.
 * The menu is its own small window: a tool window with no title, so he never takes it for a ledge.
 * Promises: results are new files beside the original; nothing leaves the PC; rename and delete only ever run when
 * you pick them, and delete moves to the Recycle Bin.
 */
'use strict';
const { BrowserWindow, ipcMain, screen, shell, app, nativeTheme, clipboard, nativeImage } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const koffi = require('koffi');

const HERE = (() => { try { return fs.realpathSync(__dirname); } catch { return __dirname; } })();
const QUESTION = 'What do you want me to do with it?';                // what he asks
const OFFSCREEN = !!process.env.KHALFAN_HANDOFF_OFFSCREEN;              // the integration test: the menu is drawn but never shown

// ---------------------------------------------------------------- read-only Windows calls: mouse buttons, the drag image
const user32 = koffi.load('user32.dll');
const GetAsyncKeyState = user32.func('short __stdcall GetAsyncKeyState(int vk)');
const FindWindowW = user32.func('intptr_t __stdcall FindWindowW(const char16_t *cls, const char16_t *title)');
const IsWindowVisibleH = user32.func('bool __stdcall IsWindowVisible(intptr_t hwnd)');
const keyDown = (vk) => (GetAsyncKeyState(vk) & 0x8000) !== 0;
function dragImageUp() { const h = FindWindowW('SysDragImage', null); return !!h && IsWindowVisibleH(h); }

// ---------------------------------------------------------------- the file tools (actions/), loaded on first use
let E = null;
function engine() {
  if (E) return E;
  const A = require('./actions');
  E = { A, U: require('./actions/util'), image: require('./actions/image') };
  E.runner = A.createRunner({ clipboard: (t) => clipboard.writeText(t), log: (...a) => log('[job]', ...a) });
  E.runner.on('job', onJob);
  log('handoff: tools loaded');
  return E;
}
// his own settings: sound on or off, and the menu's look: folded paper, unless "handoffLook" is "crumple" or "glass"
function petPrefs() {
  try {
    const s = JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'settings.json'), 'utf8'));
    return { sound: s.sound !== false, look: ['glass', 'crumple'].includes(s.handoffLook) ? s.handoffLook : 'fold' };
  } catch { return { sound: true, look: 'fold' }; }
}

// ---------------------------------------------------------------- state
let pet = null, menu = null, menuReady = null, log = () => {}, showPet = null;
const H = {
  view: 'closed',            // closed | menu | status
  paths: [], anchor: null, size: { w: 380, h: 420 }, statusSize: { w: 300, h: 92 },
  dragging: false, ownDrag: false, jobId: 0, openedAt: 0, hover: false, closeAt: 0, placed: null,
  side: null,               // where the open menu is: 'up' over his kumma, 'down' under his feet, 'beside' him
  job: null, jobSeen: true, // the job on the card (as last told), and whether its end has been shown
  at: null, goal: null,     // the card's place on screen, and where it is gliding to
};
let quitting = false, remade = 0;
function writeState() { /* (the public build keeps no state file) */ }
const toPet = (m) => { if (pet && !pet.isDestroyed()) pet.webContents.send('handoff', m); };
const toMenu = (ch, m) => { if (menu && !menu.isDestroyed()) menu.webContents.send(ch, m); };
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

// ---------------------------------------------------------------- the menu window
function ensureMenu() {
  if (menu && !menu.isDestroyed()) return menuReady;
  menu = new BrowserWindow({
    width: H.size.w, height: H.size.h, show: false, frame: false, transparent: true, backgroundColor: '#00000000', hasShadow: false,
    resizable: false, movable: false, minimizable: false, maximizable: false, fullscreenable: false, skipTaskbar: true,
    type: 'toolbar', alwaysOnTop: true, focusable: true, title: '',
    webPreferences: { preload: path.join(HERE, 'handoff-preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false, spellcheck: false, offscreen: OFFSCREEN },
  });
  const me = menu;
  menu.setAlwaysOnTop(true, 'screen-saver', 2);                      // above his own window
  menu.setMenu(null);
  menu.webContents.on('will-navigate', (e) => e.preventDefault());
  menu.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  menu.webContents.on('console-message', (e) => { if (e.level === 'error' || e.level === 3) log('handoff menu console', e.message); });
  menu.on('blur', () => { if (H.view === 'menu' && Date.now() - H.openedAt > 350) closeMenu('blur'); });
  menu.on('close', (e) => { if (!quitting) { e.preventDefault(); if (H.view === 'menu') closeMenu('cancel'); else closeStatus(); } });   // Alt+F4 on the paper: never mind, the window stays for the next file
  // the menu's page gone (it crashed, or its window was taken away): he does not go on waiting for an answer, and a new one is made
  menu.webContents.on('render-process-gone', (e, d) => { log('handoff: the menu page went:', d && d.reason); if (!me.isDestroyed()) me.destroy(); });
  menu.on('closed', () => {
    if (menu !== me) return;                                          // (an older one, already replaced)
    const was = H.view;
    menu = null; menuReady = null; H.view = 'closed'; H.placed = null; closedWaiter = null;
    if (was === 'menu') { toPet({ type: 'hold', on: false }); toPet({ type: 'shrug' }); }
    if (was !== 'closed') toPet({ type: 'track', on: false });
    if (!quitting && ++remade < 5) setTimeout(() => { if (!quitting) ensureMenu(); }, 500);
  });
  through = null; boxNow = '';
  menuReady = new Promise((r) => menu.webContents.once('did-finish-load', r));
  menu.loadFile(path.join(HERE, 'app', 'handoff-popup.html'));
  return menuReady;
}

// Where the menu goes: over his kumma, under his feet when there is more room there, or beside him when neither has
// enough (a small screen, and he half way up it). The side is chosen once, as it opens, so a drawer never sends the
// paper jumping from over him to under him. And the window is as tall as that side allows from the start and never
// changes size: only the card inside it grows, from the edge next to him. (A see-through window that grows upward shows
// its old picture in its new place for a moment, so the whole paper used to jump at every click.) The empty part lets
// the mouse through (watch).
const GAP = 2, ROOMY = 440, TIGHT = 330, TALLEST = 820;
const areaAt = (a) => screen.getDisplayNearestPoint({ x: Math.round(a.x), y: Math.round(a.top) }).workArea;
function roomUp(a) { return a.top - GAP - areaAt(a).y; }
function roomDown(a) { const wa = areaAt(a); return wa.y + wa.height - a.bottom - GAP; }
function pickSide(a) {
  const up = roomUp(a), down = roomDown(a);
  if (Math.max(up, down) < TIGHT) return 'beside';
  return up >= ROOMY || up >= down ? 'up' : 'down';
}
// the window, the card's own part of it (tight), and what the page needs to know
function placeMenu(size, side) {
  const a = H.anchor, s = size || H.size, wa = areaAt(a);
  let top, bottom;
  if (side === 'down') { top = a.bottom + GAP; bottom = Math.min(top + TALLEST, wa.y + wa.height); }
  else { bottom = side === 'up' ? a.top - GAP : Math.min(wa.y + wa.height, a.bottom + 40); top = Math.max(wa.y, bottom - TALLEST); }
  top = Math.round(top); bottom = Math.round(bottom);
  const right = a.x + 30 + s.w <= wa.x + wa.width;
  const x = side === 'beside' ? clamp(Math.round(right ? a.x + 30 : a.x - 30 - s.w), wa.x, wa.x + wa.width - s.w) : clamp(Math.round(a.x - s.w / 2), wa.x, wa.x + wa.width - s.w);
  const bounds = { x, y: top, width: s.w, height: bottom - top }, h = Math.min(s.h, bounds.height);
  return { bounds, tight: { x, y: side === 'down' ? top : bottom - h, width: s.w, height: h }, flip: side === 'down', tailX: Math.round(clamp(a.x - x, 0, s.w)), room: bounds.height };
}
// the small status card: beside his head (left or right, wherever there is room), so his «زين» bubble stays clear.
// It keeps its side while he walks about, unless there is no room for it any more
function placeStatus() {
  const a = H.anchor, s = H.statusSize, wa = areaAt(a), off = Math.round(clamp((a.bottom - a.top) * 0.27, 24, 60));   // (clear of his head at every size: 34 at medium, 46 at large)
  const fits = a.x + off + 10 + s.w <= wa.x + wa.width;
  H.cardRight = H.cardRight == null ? fits : H.cardRight ? fits : a.x - off - s.w < wa.x || a.x + 200 + s.w <= wa.x + wa.width;
  const x = clamp(H.cardRight ? a.x + off : a.x - off - s.w, wa.x, Math.max(wa.x, wa.x + wa.width - s.w));
  const y = clamp(a.top - 6, wa.y, wa.y + wa.height - s.h);
  return { bounds: { x: Math.round(x), y: Math.round(y), width: s.w, height: s.h }, side: H.cardRight ? 'right' : 'left' };
}
// the card goes along with him: it glides after him instead of stepping
let glideTimer = null;
function glide() {
  glideTimer = null;
  const g = H.goal, on = menu && !menu.isDestroyed() && H.view === 'status';
  if (!g || !on || !H.at) { H.goal = null; return; }
  const dx = g.x - H.at.x, dy = g.y - H.at.y, d = Math.hypot(dx, dy), k = d < 1 ? 1 : 0.3;
  H.at.x += dx * k; H.at.y += dy * k;
  setBox(menu, { x: Math.round(H.at.x), y: Math.round(H.at.y), width: H.statusSize.w, height: H.statusSize.h });
  if (k === 1) H.goal = null; else glideTimer = setTimeout(glide, 16);
}
function glideTo(b) { H.goal = { x: b.x, y: b.y }; if (!glideTimer) glide(); }
let boxNow = '';                                                       // (as last asked for: read back, a scaled screen answers a pixel off)
function setBox(w, b) { const key = `${b.x},${b.y},${b.width},${b.height}`; if (key !== boxNow) { boxNow = key; w.setBounds(b); } }
function cardAt(b) { H.at = { x: b.x, y: b.y }; H.goal = null; setBox(menu, b); }
// the mouse goes through the menu's window (on) or not
let through = null;
function mouseThrough(on) { if (on === through || !menu || menu.isDestroyed()) return; through = on; menu.setIgnoreMouseEvents(on); }

// ---------------------------------------------------------------- opening
function fallbackAnchor() {
  const p = screen.getCursorScreenPoint();
  return { x: p.x, top: p.y - 10, bottom: p.y + 10 };
}
function petToScreen(a) {
  if (!a || !pet) return null;
  const b = pet.getBounds();
  return { x: b.x + a.x, top: b.y + a.top, bottom: b.y + a.bottom, delay: Math.max(0, Math.min(1500, +a.delay || 0)) };
}

async function thumbFor(f) {
  const { image } = engine();
  if (f.isDir) return null;                                           // (Windows answers with a picture of a disk: the inked folder is better)
  // a file that is only in the cloud (OneDrive, Drive: a size, but nothing of it on this disk) keeps its Windows icon:
  // looking inside would download it
  const st = await fs.promises.stat(f.path).catch(() => null);
  const here = !!st && (st.blocks > 0 || st.size < 4096);
  try {
    if (!here) throw new Error('not on this disk');
    if (f.kind === 'image') {
      const src = await image.readable(f, { signal: new AbortController().signal, progress() {} });
      try {
        const buf = await image.img(src.input).rotate().resize(144, 144, { fit: 'cover' }).jpeg({ quality: 82 }).toBuffer();
        return 'data:image/jpeg;base64,' + buf.toString('base64');
      } finally { await src.cleanup(); }
    }
  } catch (e) { /* fall back to the Windows icon */ }
  try { return (await app.getFileIcon(f.path, { size: 'large' })).toDataURL(); } catch { return null; }
}

// Opening is instant: everything the menu needs is at hand already; only the thumbnail is made afterwards and sent
// in when ready (a moment later, while the paper is still unfolding)
let openSeq = 0;
const inTime = (p, ms) => Promise.race([p, new Promise((r) => setTimeout(() => r(null), ms))]);   // (a dead network drive can take half a minute to say so)
async function open(paths, anchor) {
  const t0 = Date.now(), seq = ++openSeq;                              // (a second file while the first is still being looked at: the second one wins)
  let eng, files = [];
  try {
    eng = engine();
    files = (await Promise.all((paths || []).map((p) => inTime(eng.U.describe(p), 3000).catch(() => null)))).filter(Boolean);
    if (files.length) await ensureMenu();
  } catch (e) { log('handoff:', e.message); files = []; }
  if (seq !== openSeq) return;
  H.anchor = anchor || H.anchor || fallbackAnchor();
  if (!files.length) {                                                 // it is gone, or cannot be reached: he says so, and his kumma goes back on
    log('handoff: nothing to open of', (paths || []).length, 'item(s)');
    if (H.view === 'menu') closeMenu('cancel');
    toPet({ type: 'fail' });
    if (!jobRunning()) problem('The file is not there any more.');
    return;
  }
  H.paths = files.map((f) => f.path);
  H.openDelay = (anchor && anchor.delay) || 0;                        // the hat basket: the paper opens when his letter reaches it
  H.goal = null; H.side = pickSide(H.anchor);
  if (!TILES) TILES = { tiles: eng.A.tileData(), ops: eng.A.FILE_OPS };
  const payload = {
    question: QUESTION,
    files: files.map((f) => ({ name: f.name || f.path, kind: f.kind, ext: f.ext, size: f.size, isDir: f.isDir, dir: path.basename(path.dirname(f.path)) })),   // (dir: shown when you hover the file)
    thumb: null, thumbKind: files[0].kind,
    tiles: TILES.tiles, ops: TILES.ops,
    theme: nativeTheme.shouldUseDarkColors ? 'dark' : 'light',
    room: placeMenu(null, H.side).room,
    quick: Date.now() - (H.openedAt || 0) < 180000,                   // (another file soon after the last: the paper opens quicker)
    ...petPrefs(),
  };
  H.view = 'menu'; H.openedAt = Date.now(); H.placed = null; H.openT0 = t0;
  toPet({ type: 'hold', on: true });
  toPet({ type: 'track', on: true });
  toMenu('ho-menu', payload);                                         // the page lays it out, then asks for its size
  log('handoff: menu for', files.length, 'item(s)');
  thumbFor(files[0]).then((thumb) => { if (seq === openSeq && thumb && H.view === 'menu') toMenu('ho-thumb', { thumb, kind: files[0].kind }); }).catch(() => {});
}
let TILES = null;

function showMenuAt(size) {
  const first = !H.placed;
  H.size = size;
  // the side it opened on, unless the card does not fit there any more (he moved)
  if (!first && size.h > placeMenu(size, H.side).room + 1) H.side = pickSide(H.anchor);
  const p = placeMenu(size, H.side), was = H.placed;
  setBox(menu, p.bounds);
  H.placed = p;
  if (first || p.flip !== was.flip || p.tailX !== was.tailX || p.room !== was.room) toMenu('ho-placed', { flip: p.flip, tailX: p.tailX, room: p.room, first, delay: first ? H.openDelay || 0 : 0 });
  if (pet && !pet.isDestroyed()) { const pb = pet.getBounds(), mb = p.tight; toPet({ type: 'menu-at', x: mb.x - pb.x + 22, y: mb.y - pb.y + 22, w: mb.width - 44, h: mb.height - 44 }); }   // (the card, inside its margins: he looks up at it)
  if (first) { H.paperAt = Date.now() + (H.openDelay || 0); H.openDelay = 0; mouseThrough(true); }   // (nothing to click until the paper is there)
  if (first && !OFFSCREEN) { menu.show(); menu.focus(); }
  if (first && H.openT0) { H.openMs = Date.now() - H.openT0; log('handoff: menu up in', H.openMs, 'ms'); H.openT0 = 0; }
}

// the page says when its closing animation is over (the paper crumpling up takes about half a second); a fallback
// timer covers a page that never answers
let closedWaiter = null, hideSeq = 0;                                 // (each goodbye has its number: a late answer to an older one says nothing)
function afterClosed(fn, ms = 1200) {
  if (closedWaiter) clearTimeout(closedWaiter.t);
  const w = { fn, n: hideSeq };
  w.fire = () => { if (closedWaiter !== w) return; closedWaiter = null; clearTimeout(w.t); try { w.fn(); } catch (e) { log('handoff:', e.message); } };
  w.t = setTimeout(w.fire, ms);
  closedWaiter = w;
}
function closeMenu(why) {
  if (H.view !== 'menu') return;
  H.view = 'closed';
  mouseThrough(true);                                                 // (it is on its way out: the click goes to what is behind it)
  toMenu('ho-hide', { why, n: ++hideSeq });
  toPet({ type: 'hold', on: false });
  if (why !== 'run') { toPet({ type: why === 'show' || why === 'open' ? 'nod' : 'shrug' }); toPet({ type: 'track', on: false }); }
  afterClosed(() => {
    if (!menu || menu.isDestroyed() || H.view !== 'closed') return;
    if (!H.jobSeen) showStatus();                                     // a job from before is still going (or ended meanwhile): its card comes back
    else menu.hide();
  });
  log('handoff: menu closed,', why);
}

// ---------------------------------------------------------------- jobs
const jobRunning = () => !H.jobSeen && (!H.job || H.job.state === 'running');
function run(action, opts) {
  const eng = engine();
  const paths = H.paths.slice();
  H.hover = false; H.closeAt = 0;                                     // (a fast job may finish before the card is up)
  H.job = null; H.jobSeen = false;
  H.jobId = Math.max(0, ...eng.runner.jobs.keys()) + 1;                // (its number, before it says its first word)
  closeMenu('run');                                                   // (once the paper is back in him: the job card)
  toPet({ type: 'work', action });
  Promise.resolve(eng.runner.run(String(action), paths, opts || {})).catch((e) => {   // (the tools catch their own errors: this one is for the unthinkable)
    log('handoff: job', e && e.stack || e); toPet({ type: 'fail' }); problem(String(e && e.message || ''));
  });
}
// the job card, beside him
function showStatus() {
  if (!menu || menu.isDestroyed() || H.view === 'menu') return;
  if (!OFFSCREEN && pet && !pet.isDestroyed() && !pet.isVisible()) return;   // (he is hidden, a game in front: it waits until he is back)
  H.view = 'status'; H.hover = false; H.cardRight = null; H.placed = null;
  const p = placeStatus();
  if (!OFFSCREEN) menu.hide();                                        // (hand the keyboard back to where you were)
  cardAt(p.bounds); mouseThrough(false);
  if (!OFFSCREEN) menu.showInactive();
  toMenu('ho-status', { side: p.side, job: H.job, look: petPrefs().look, theme: nativeTheme.shouldUseDarkColors ? 'dark' : 'light' });   // (its look too: after an update his own card is the first thing this page ever shows)
  toPet({ type: 'track', on: true });
  if (H.job && H.job.state !== 'running') { H.jobSeen = true; H.closeAt = Math.max(H.closeAt, Date.now() + (H.job.state === 'error' ? 7000 : 4500)); }
}
// something went wrong before there was a job: the same card says so
function problem(text) {
  H.jobId = -1; H.jobSeen = false; H.closeAt = 0;
  H.job = { id: -1, action: '', state: 'error', title: '', error: kindly(text), outputs: [], notes: [], color: 'red', icon: 'file' };
  if (H.view === 'status') { toMenu('ho-job', H.job); H.jobSeen = true; H.closeAt = Date.now() + 9000; }
  else if (H.view === 'closed') Promise.resolve(ensureMenu()).then(() => { if (H.view === 'closed' && !closedWaiter) showStatus(); });
}
// what Windows says about a file, in plain words (a tool's own message is left as it is)
const PLAIN = [[/ENOENT/, 'A file or folder was not there any more.'], [/EACCES|EPERM/, 'Windows did not allow access to a file or folder.'],
  [/EBUSY/, 'A file is in use by another program. Close it and try again.'], [/ENOSPC/, 'The disk is full.'], [/EROFS/, 'The disk is read-only.'],
  [/EMFILE|ENOMEM/, 'Too many files are open. Try again in a moment.'], [/ENAMETOOLONG/, 'A file name or path is too long for Windows.']];
function kindly(text) {
  const s = String(text || '').replace(/^Something went wrong: /, '');
  const hit = PLAIN.find(([re]) => re.test(s));
  if (hit) return hit[1];
  return s ? (s.length > 180 ? s.slice(0, 177) + '…' : s) : 'Something went wrong.';
}

function onJob(j) {
  if (j.state === 'error') j = Object.assign({}, j, { error: kindly(j.error) });
  if (j.id === H.jobId && j.state === 'done') H.outs = (j.outputs || []).map((o) => o && o.path).filter(Boolean);
  if (j.id === H.jobId) { H.lastJob = { id: j.id, action: j.action, state: j.state, outputs: (j.outputs || []).map((o) => o.name), error: j.error }; writeState(); }
  if (j.id !== H.jobId) { if (j.state !== 'running') toPet({ type: j.state === 'error' ? 'fail' : 'done' }); return; }
  H.job = j;
  if (H.view !== 'menu') toMenu('ho-job', j);                          // (while you choose for another file, its card waits)
  if (j.state === 'running') return;
  toPet({ type: j.state === 'error' ? 'fail' : j.state === 'done' ? 'done' : 'skip' });
  H.closeAt = Date.now() + (j.state === 'error' ? 9000 : 6500);
  if (H.view === 'status') H.jobSeen = true;
  else if (H.view === 'closed' && !closedWaiter) showStatus();        // (its card was put away while it worked: here is the result)
}

// something to tell you himself, on the same scrap of paper (what a new version of him can do). False when it is not the
// moment: he is hidden, or a menu, a card or a job is going on
function news(title, lines) {
  if (H.view !== 'closed' || closedWaiter || !H.jobSeen || H.dragging || !pet || pet.isDestroyed() || (!OFFSCREEN && !pet.isVisible())) return false;
  H.jobId = -2; H.jobSeen = false; H.closeAt = 0;
  H.job = { id: -2, action: '', state: 'news', title: String(title), notes: lines.map(String), outputs: [], color: 'green', icon: 'sparkle' };
  H.anchor = null; toPet({ type: 'track', on: true });                // (where is he? his page answers within a blink)
  const t0 = Date.now(), go = () => {
    if (H.view !== 'closed' || !H.job || H.job.state !== 'news') { if (H.job && H.job.state === 'news') H.jobSeen = true; return; }   // (a file came in between: that goes first)
    if (!H.anchor && Date.now() - t0 < 3000) { setTimeout(go, 50); return; }
    if (!H.anchor) { H.jobSeen = true; toPet({ type: 'track', on: false }); return; }
    H.closeAt = Date.now() + 18000; showStatus();
  };
  Promise.resolve(ensureMenu()).then(go);
  return true;
}

function closeStatus() {
  if (H.view !== 'status') return;
  H.view = 'closed'; H.jobSeen = !jobRunning();                       // (closed while it still works: the card comes back with the result)
  mouseThrough(true);
  toMenu('ho-hide', { why: 'status done', n: ++hideSeq });
  toPet({ type: 'track', on: false });
  afterClosed(() => { if (menu && !menu.isDestroyed() && H.view === 'closed') menu.hide(); }, 700);
}

// ---------------------------------------------------------------- what is being dragged (best effort, read only)
// Before the drop the page only learns a file's type (and nothing for a folder), so when a drag comes near him his page
// asks, and this looks at the selection on the desktop when the drag came from there. His hat then shows a folder as a
// folder, a photo as a photo (a drag out of a folder window shows as a file).
let W32x = null, ICONSx = null;
try { W32x = require('./win32'); } catch (e) { W32x = null; }
try { ICONSx = require('./icons'); } catch (e) { ICONSx = null; }
const KIND_EXT = { image: /^(jpe?g|jfif|png|gif|webp|tiff?|avif)$/, video: /^(mp4|mov|mkv|avi|webm|m4v|wmv)$/, audio: /^(mp3|wav|m4a|aac|flac|ogg|opus)$/,
  pdf: /^pdf$/, zip: /^zip$/, text: /^(txt|md|markdown|csv|json|log|html?)$/ };
function kindOfPath(p) {
  try { if (fs.statSync(p).isDirectory()) return 'folder'; } catch (e) { return 'file'; }
  const ext = path.extname(p).slice(1).toLowerCase();
  for (const [k, re] of Object.entries(KIND_EXT)) if (re.test(ext)) return k;
  return 'file';
}
function desktopPaths(names) {
  const dirs = [app.getPath('desktop'), path.join(process.env.PUBLIC || 'C:/Users/Public', 'Desktop')];
  const out = [];
  for (const n of names) {
    for (const d of dirs) {
      const p = path.join(d, n);
      if (fs.existsSync(p)) { out.push(p); break; }
      let m = null;
      try { m = fs.readdirSync(d).find((f) => path.parse(f).name === n); } catch (e) { m = null; }   // (names shown without their extension)
      if (m) { out.push(path.join(d, m)); break; }
    }
  }
  return out;
}
let dragSeq = 0;
async function dragInfo() {
  const seq = ++dragSeq;
  let fg = null;
  try { fg = W32x && W32x.foreground(); } catch (e) { fg = null; }
  if (!fg) return;
  let paths = [];
  if ((fg.cls === 'Progman' || fg.cls === 'WorkerW') && ICONSx && ICONSx.selectedNames) paths = desktopPaths(ICONSx.selectedNames() || []);
  if (seq !== dragSeq || !H.dragging || !paths.length) return;
  const kind = kindOfPath(paths[0]);
  toPet({ type: 'drag-info', kind, count: paths.length });
  log('handoff: dragging', paths.length, 'item(s), the first:', kind);
}

// ---------------------------------------------------------------- the watcher: file drags, clicks outside, the status timer
function watch() {
  let busy = false;
  try {
    const btn = !OFFSCREEN && (keyDown(1) || keyDown(2));             // (the test has no mouse: a real click somewhere on the PC is not its business)
    if (!btn) H.ownDrag = false;
    if (!H.dragging && btn && !H.ownDrag && dragImageUp()) { H.dragging = true; toPet({ type: 'offer', on: true }); }
    else if (H.dragging && !btn) { H.dragging = false; toPet({ type: 'offer', on: false }); }
    if (H.view === 'menu' && H.placed && menu) {                       // the mouse is the card's only over the card, once its paper is out
      const pt = screen.getCursorScreenPoint(), b = H.placed.tight;
      const onIt = pt.x >= b.x && pt.x <= b.x + b.width && pt.y >= b.y && pt.y <= b.y + b.height && Date.now() >= H.paperAt;
      mouseThrough(!onIt);
      if (btn && !onIt && !H.dragging && Date.now() - H.openedAt > 400) closeMenu('click outside');
    }
    if (H.view === 'status' && H.closeAt && !H.hover && Date.now() > H.closeAt) closeStatus();
    busy = btn || H.dragging || H.view !== 'closed';
    if (busy || H.lastWritten !== H.view) { H.lastWritten = H.view; writeState(); }
  } catch (e) { /* next round */ }
  setTimeout(watch, H.view === 'menu' ? 24 : busy ? 40 : 100);
}

// ---------------------------------------------------------------- IPC
function wire() {
  // from his page
  ipcMain.on('ho-open', (e, paths, anchor) => { if (Array.isArray(paths) && paths.length) open(paths.map(String), petToScreen(anchor)); });
  ipcMain.on('ho-anchor', (e, a) => {
    const s = petToScreen(a);
    if (!s) return;
    H.anchor = s; writeState();
    if (!menu || menu.isDestroyed() || !(OFFSCREEN || menu.isVisible())) return;
    if (H.view === 'menu' && H.placed) { const p = placeMenu(null, H.side).tight, o = H.placed.tight; if (Math.abs(p.x - o.x) + Math.abs(p.y - o.y) > 3) showMenuAt(H.size); }
    else if (H.view === 'status') glideTo(placeStatus().bounds);
  });
  // from the menu
  ipcMain.on('ho-size', (e, w, h) => {
    if (!menu || e.sender !== menu.webContents) return;
    if (H.view === 'menu') showMenuAt({ w: Math.round(w), h: Math.round(h) });
    else if (H.view === 'status') { H.statusSize = { w: Math.round(w), h: Math.round(h) }; if (H.at) setBox(menu, { x: Math.round(H.at.x), y: Math.round(H.at.y), width: H.statusSize.w, height: H.statusSize.h }); glideTo(placeStatus().bounds); }
  });
  ipcMain.on('ho-run', (e, action, opts) => {
    if (!menu || e.sender !== menu.webContents || H.view !== 'menu') return;
    if (action === 'show') { shell.showItemInFolder(H.paths[0]); closeMenu('show'); return; }
    if (action === 'open') { for (const p of H.paths.slice(0, 5)) shell.openPath(p); closeMenu('open'); return; }
    run(action, opts);
  });
  ipcMain.on('ho-closed', (e, n) => { if (menu && e.sender === menu.webContents && closedWaiter && (n == null || n === closedWaiter.n)) closedWaiter.fire(); });
  ipcMain.on('ho-close', (e) => { if (menu && e.sender === menu.webContents) { if (H.view === 'menu') closeMenu('cancel'); else closeStatus(); } });
  const fromMenu = (e) => !!menu && !menu.isDestroyed() && e.sender === menu.webContents;
  const known = (p) => typeof p === 'string' && (H.paths.includes(p) || (H.outs || []).includes(p)) && fs.existsSync(p);
  ipcMain.on('ho-hover', (e, on) => { if (!fromMenu(e)) return; H.hover = !!on; if (!on && H.closeAt) H.closeAt = Math.max(H.closeAt, Date.now() + 1500); });
  ipcMain.on('ho-show-item', (e, p) => { if (fromMenu(e) && known(p)) shell.showItemInFolder(p); });
  ipcMain.on('ho-open-item', (e, p) => { if (fromMenu(e) && known(p)) shell.openPath(p); });
  ipcMain.on('ho-drag-out', (e, p) => {
    if (!fromMenu(e) || !known(p)) return;
    // the whole result goes along (thirty photos shrunk: all thirty), not only the first
    const all = H.job && (H.job.outputs || []).some((o) => o.path === p) ? H.job.outputs.map((o) => o.path).filter((q) => fs.existsSync(q)) : [p];
    H.ownDrag = true;
    try { e.sender.startDrag({ file: p, files: all, icon: nativeImage.createFromPath(path.join(HERE, 'khalfan.png')) }); } catch (err) { log('handoff: drag', err.message); }
  });
  ipcMain.on('ho-cancel-job', (e, id) => { if (E && fromMenu(e)) E.runner.cancel(Number(id)); });
  ipcMain.on('ho-log', (e, ...a) => { if (fromMenu(e)) log('[handoff]', ...a.map((x) => String(x).slice(0, 200))); });
  ipcMain.on('ho-fling', (e, b) => {                                  // the card crumpled: the ball, in his window's own pixels
    if (!menu || e.sender !== menu.webContents || !pet || pet.isDestroyed() || !b) return;
    const mb = menu.getBounds(), pb = pet.getBounds();
    toPet({ type: 'fling', x: mb.x - pb.x + (+b.x || 0), y: mb.y - pb.y + (+b.y || 0), r: clamp(+b.r || 20, 8, 40) });
  });
  ipcMain.on('ho-drag-info', (e) => { if (pet && e.sender === pet.webContents) dragInfo().catch(() => {}); });
}

// ---------------------------------------------------------------- start
exports.init = (opts) => {
  pet = opts.win; log = opts.log || log; showPet = opts.show || null;
  wire();
  app.on('before-quit', () => { quitting = true; });
  pet.on('session-end', () => { quitting = true; });                  // (Windows is shutting down: nothing here holds it up)
  // he went (hidden, or his page broke): the menu has nobody to come out of
  pet.on('hide', () => exports.closeAll('hidden'));
  pet.on('show', () => { if (!H.jobSeen && H.view === 'closed' && !closedWaiter && !jobRunning()) showStatus(); });
  pet.webContents.on('render-process-gone', () => exports.closeAll('his page went'));
  watch();
  ensureMenu();                                                       // ready before the first drop, so it opens at once
  setTimeout(() => {                                                  // load the tools now, not on the first drop
    try {
      const eng = engine();
      TILES = { tiles: eng.A.tileData(), ops: eng.A.FILE_OPS };
      eng.image.img(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"/>')).resize(4).jpeg().toBuffer().catch(() => {});
    } catch (e) { log('handoff: warm-up', e.message); }
  }, 1500);
  log('handoff: ready');
};

// Explorer's Send to (a second start with files): he takes them as if handed over
exports.openWith = (paths) => {
  // (he takes them and asks for the menu; if his page is not there to do it, the menu opens anyway)
  const go = () => { const n = openSeq; toPet({ type: 'summon', paths }); setTimeout(() => { if (openSeq === n) open(paths, null); }, 2500); };
  if (pet && !pet.isVisible() && showPet) { showPet(); setTimeout(go, 1800); } else go();
};
exports.news = news;
exports._state = H;                                                   // for the integration test
exports._menu = () => menu;
exports._place = { pickSide, placeMenu, placeStatus };                // (for the tests)
exports.closeAll = (why) => { if (H.view === 'menu') closeMenu(why || 'hidden'); else if (H.view === 'status') closeStatus(); };
exports.busy = () => !!E && E.runner.running() > 0;                   // (a job is going on: not the moment to restart him)
exports.filesFromArgv = (argv) => {
  const appDir = path.resolve(app.getAppPath()).toLowerCase(), exe = path.resolve(process.execPath).toLowerCase();
  return argv.filter((a) => a && !a.startsWith('-') && path.isAbsolute(a))
    .filter((a) => { const r = path.resolve(a).toLowerCase(); return r !== appDir && r !== exe && r !== HERE.toLowerCase(); })
    .filter((a) => { try { return fs.existsSync(a); } catch { return false; } });
};
