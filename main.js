/* Desktop Khalfan: the Electron shell.
 *
 * One transparent, click-through, always-on-top window over the main screen (1 px shorter than it, so Windows never
 * takes it for a full-screen app). It only takes the mouse while the cursor is on Khalfan. The pet itself lives in
 * app/pet.js; this file feeds it the cursor, the windows he can stand on, the taskbar and a few signals (idle time,
 * the foreground window, a full-screen app), and owns the tray and Ctrl+Alt+K.
 *
 *   npm start                 run him
 *   npm run review -- <name>  render a review sheet of one scenario into review/ (no live desktop needed)
 */
'use strict';
const { app, BrowserWindow, screen, ipcMain, Tray, Menu, nativeImage, globalShortcut } = require('electron');
const path = require('path');
const fs = require('fs');

app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');   // never throttled as "hidden"
app.commandLine.appendSwitch('enable-precise-memory-info');                       // (the meter's memory reading, KHALFAN_PERF=1)
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');      // his little sounds without a click first

const REVIEW = (() => { const i = process.argv.indexOf('--review'); return i > 0 ? (process.argv[i + 1] || 'all') : null; })();
if (REVIEW && /film/.test(REVIEW)) app.commandLine.appendSwitch('force-device-scale-factor', '1.5');   // films at his screen's 150%
const SECOND = !REVIEW && !app.requestSingleInstanceLock();                       // he runs already: that one is told (second-instance), this one only goes
if (SECOND) app.quit();

// ---------------------------------------------------------------- his log (userData\khalfan.log): starts, hides, shows, quits, errors
const LOG_FILE = path.join(app.getPath('userData'), 'khalfan.log');
const KNOWN = fs.existsSync(LOG_FILE);                               // (he has been on this PC before)
function log(...a) {
  const line = `${new Date().toISOString()} ${a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')}\n`;
  if (REVIEW) { process.stdout.write(line); return; }
  try {
    fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true });
    if (fs.existsSync(LOG_FILE) && fs.statSync(LOG_FILE).size > 300000) fs.renameSync(LOG_FILE, LOG_FILE + '.old');
    fs.appendFileSync(LOG_FILE, line);
  } catch (e) { /* never let the log stop him */ }
}
// an error anywhere in here is written down, and he carries on
process.on('uncaughtException', (e) => log('uncaught', e && e.stack || String(e)));
process.on('unhandledRejection', (e) => log('unhandled rejection', e && e.stack || String(e)));

let W32 = null, ICONS = null;
try { W32 = require('./win32'); } catch (e) { log('win32 bindings failed:', e.message); }
try { ICONS = require('./icons'); } catch (e) { log('icon bindings failed:', e.message); }

// ---------------------------------------------------------------- settings
const SETTINGS_FILE = () => path.join(app.getPath('userData'), 'settings.json');
const settings = { size: 'medium', sound: true, mischief: true, visible: true };
function loadSettings() {
  let s = null;
  try { s = JSON.parse(fs.readFileSync(SETTINGS_FILE(), 'utf8').replace(/^\uFEFF/, '')); } catch (e) { /* first run, or not readable: as new */ }
  if (!s || typeof s !== 'object' || Array.isArray(s)) return;
  Object.assign(settings, s);
  // a value that makes no sense counts as none (with a size he does not know there was nothing of him to draw)
  if (!['small', 'medium', 'large'].includes(settings.size)) settings.size = 'medium';
  for (const k of ['sound', 'mischief', 'visible']) if (typeof settings[k] !== 'boolean') settings[k] = true;
  if (settings.rageBurnStyle != null && !BURN_LOOKS.some(([k]) => k === settings.rageBurnStyle)) delete settings.rageBurnStyle;
}
// (written beside it and put in its place whole: a full disk or a power cut never leaves half a file, or an empty one)
function saveSettings() {
  const f = SETTINGS_FILE();
  try { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f + '.new', JSON.stringify(settings, null, 2)); fs.renameSync(f + '.new', f); } catch (e) { log('settings not saved:', e.message); }
}

// ---------------------------------------------------------------- the window
let win = null, tray = null, myHwnd = 0, area = null;
let interactive = false, tracked = 0, hiding = false, busyHidden = false;

function hwndOf(w) {
  const b = w.getNativeWindowHandle();
  return b.length >= 8 ? Number(b.readBigUInt64LE(0)) : b.readUInt32LE(0);
}

function placeWindow() {
  const d = screen.getPrimaryDisplay();
  area = { x: d.bounds.x, y: d.bounds.y, w: d.bounds.width, h: d.bounds.height - 1, work: d.workArea, scale: d.scaleFactor };
  if (win) { win.setBounds({ x: area.x, y: area.y, width: area.w, height: area.h }); coverScreen(); }
}
// over the whole main screen, the taskbar too (Electron alone stops the window at the taskbar's top, which cut him off
// there: no dangling over its edge). 1 px short of the bottom, so Windows never takes him for a full-screen app.
let coverTries = 0;
function coverScreen() {
  if (!win || win.isDestroyed() || !W32 || !myHwnd) return;
  try {
    const d = screen.getPrimaryDisplay();
    const p = screen.dipToScreenRect(null, d.bounds);
    const w = Math.floor(d.bounds.width * d.scaleFactor), h = Math.floor(d.bounds.height * d.scaleFactor) - 1;
    if (W32.placeOwn(myHwnd, p.x, p.y, w, h)) {
      coverTries = (coverTries || 0) + 1;
      if (coverTries <= 3) log('covered the screen', { x: p.x, y: p.y, w, h, try: coverTries });
    }
  } catch (e) { log('cover failed', e.message); }
}

function createWindow() {
  placeWindow();
  win = new BrowserWindow({
    x: area.x, y: area.y, width: area.w, height: area.h,
    transparent: true, backgroundColor: '#00000000', frame: false, hasShadow: false, thickFrame: false,
    resizable: false, movable: false, minimizable: false, maximizable: false, fullscreenable: false,
    skipTaskbar: true, focusable: false, alwaysOnTop: true, show: false, title: 'Khalfan', enableLargerThanScreen: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), backgroundThrottling: false, contextIsolation: true, nodeIntegration: false },
  });
  win.setAlwaysOnTop(true, 'screen-saver');
  // (never { forward: true }: that puts a hook on every mouse move of the whole PC and holds the cursor up whenever this
  // process is busy; the page is told where the cursor is by tick() anyway)
  win.setIgnoreMouseEvents(true);
  win.loadFile(path.join(__dirname, 'app', 'index.html'));
  win.once('ready-to-show', () => {
    const fs0 = fullScreenApp();
    log('ready', { visible: settings.visible, fullScreenApp: fs0, size: settings.size });
    if (settings.visible && !fs0) showWin(); else { busyHidden = !!settings.visible && fs0; win.webContents.send('visible', false); }
  });
  myHwnd = hwndOf(win);
  // his window was asked to close (a tool that ends or restarts him, politely): he quits. The hand-off's own window stays
  // open otherwise, and with it an app without him in it, that a new start only finds and leaves
  win.on('closed', () => { log('window closed'); win = null; app.quit(); });
  win.on('unresponsive', () => { log('page unresponsive'); setInteractive(false); });
  win.on('responsive', () => log('page responsive again'));
  win.webContents.on('render-process-gone', (e, d) => {
    log('page crashed', d);
    setInteractive(false);
    setTimeout(() => win && !win.isDestroyed() && win.reload(), 1500);
  });
}

// Is a full-screen app in front on his screen (a game, a video, a presentation, a browser in F11)? He steps aside.
// Decided from the window in front itself: it covers the whole main screen (taskbar too) and has no title bar.
// Windows' own "busy" flag is not trusted (an invisible overlay keeps it on; see win32.busy).
const SHELL = new Set(['Progman', 'WorkerW', 'Shell_TrayWnd', 'Shell_SecondaryTrayWnd', 'Windows.UI.Core.CoreWindow', 'XamlExplorerHostIslandWindow',
  'XamlExplorerHostIslandWindow_WASDK', 'MultitaskingViewFrame', 'ForegroundStaging', 'TopLevelWindowForOverflowXamlIsland', 'NotifyIconOverflowWindow']);
let showAnywayFor = 0;                                              // he was asked to show over this full-screen window
function fullScreenApp() {
  if (!W32 || process.env.KHALFAN_SHOW_ALWAYS) return false;
  try {
    if (W32.busy()) return true;                                    // a Direct3D exclusive game, or presentation mode
    const fg = W32.foreground();
    // (asked for by hand, he stays over that window until another one is in front: the shell and his own windows are not one)
    if (showAnywayFor && fg && fg.hwnd !== showAnywayFor && !SHELL.has(fg.cls) && fg.proc !== path.basename(process.execPath).toLowerCase()) showAnywayFor = 0;
    if (!fg || !fg.rect || fg.iconic || fg.hwnd === myHwnd || SHELL.has(fg.cls) || fg.caption || fg.framed) return false;
    if (fg.hwnd === showAnywayFor) return false;
    const r = toDip(fg.rect);
    return r.x <= 1 && r.y <= 1 && r.x + r.w >= area.w - 1 && r.y + r.h >= area.h;
  } catch (e) { return false; }
}

let hitBox = null, boxAt = -1e9;                                    // his box on screen (DIP), sent with every change and ten times a second while he has the mouse; and when it came
function setInteractive(on) {
  if (!win || on === interactive) return;
  interactive = on;
  win.setIgnoreMouseEvents(!on);
}
// the safety net: the window takes the mouse only around him. If the page ever stalls with it on, main turns it off
// as soon as the cursor is away from him and no button is held, so your clicks always get through.
function guardClicks(pt) {
  if (!interactive) return;
  if (W32 && (W32.leftDown() || W32.rightDown())) return;
  // (a little room round him, he may have moved on since; none when his page has gone quiet: it is not going to let go itself)
  const b = hitBox, m = performance.now() - boxAt < 300 ? 40 : 2;
  const x = pt.x - area.x, y = pt.y - area.y;
  if (!b || x < b.x - m || x > b.x + b.w + m || y < b.y - m || y > b.y + b.h + m) setInteractive(false);
}

// ---------------------------------------------------------------- what he can see
// Physical pixels to DIP on his screen, exactly: the main screen starts at pixel (0, 0). (Electron's own conversion
// rounds to whole DIP: at 150 % a ledge was up to a pixel off, and a window dragged slowly went in uneven steps.)
function toDip(r) {
  const s = area.scale || 1;
  return { x: r.left / s, y: r.top / s, w: (r.right - r.left) / s, h: (r.bottom - r.top) / s };
}
function subtract(segs, a, b) {
  const out = [];
  for (const [x0, x1] of segs) {
    if (b <= x0 || a >= x1) { out.push([x0, x1]); continue; }
    if (a > x0) out.push([x0, a]);
    if (b < x1) out.push([b, x1]);
  }
  return out;
}
const isFav = () => false;                                     // (no window is special)

// the desktop's icons (the files on the desktop), read every 2 s while any of the desktop shows, every 10 s when windows
// cover it all: they hardly ever move, and reading them takes 6 ms (never in the middle of a drag, where it would show)
const iconCache = { t: 0, list: null, n: -1, open: true };
function desktopIcons() {
  const now = Date.now();
  if (now - iconCache.t > (iconCache.open ? 2000 : 10000) && !(iconCache.list && performance.now() - look.movedAt < 400)) {
    iconCache.t = now;
    // (undefined: Explorer was too busy to say. They are where they were, or he would fall off the one he stands on)
    try { const l = ICONS ? ICONS.listIcons() : null; if (l !== undefined) iconCache.list = l; } catch (e) { iconCache.list = null; }
    const n = iconCache.list ? iconCache.list.length : -1;
    if (n !== iconCache.n) { iconCache.n = n; log('desktop icons', n, iconCache.list ? '' : '(unreadable)'); }
  }
  return iconCache.list;
}
const overlaps = (a, b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

// the top edges he can stand on (their visible parts), plus every window as a rect (for the occlusion of what he does)
function world() {
  const at = stamp();
  const W = area.w, H = area.h;
  const work = area.work;
  const floorY = Math.min(H, work.y + work.height - area.y);
  const taskbar = floorY < H - 2 ? { x: work.x - area.x, y: floorY, w: work.width, h: H - floorY } : null;
  // one that hides itself takes nothing off the work area: where it is while it is out (its buttons stay yours to click)
  const tb = !taskbar && W32 ? W32.taskbarRect() : null, tr = tb && toDip(tb);
  const barOut = tr && tr.y < H - 4 && tr.y + tr.h > 4 && tr.x < W - 4 && tr.x + tr.w > 4 ? tr : null;
  const ledges = [], rects = [], icons = [];
  let fg = null;
  if (W32) {
    const skip = new Set([myHwnd]);
    let ws = [];
    try { ws = W32.listWindows(skip); } catch (e) { ws = []; }
    look.learn(ws);
    const occ = [];
    for (const w of ws) {
      const r = toDip(w.rect);
      if (r.x >= W - 1 || r.x + r.w <= 1 || r.y >= H - 1 || r.y + r.h <= 1) continue;   // not on this screen (one on the next monitor starts within a pixel of it)
      const fav = isFav(w);
      rects.push({ hwnd: w.hwnd, x: r.x, y: r.y, w: r.w, h: r.h, fav, max: w.max, ledge: !!w.ledge, z: rects.length,
        cls: w.cls, normal: !!w.title && (!!w.ledge || !!w.max) });     // (normal: an app's own window, one his rage may strike)   // (ledge: a real window, so also a room to drop him into)
      if (w.ledge && r.y > 70 && r.y < floorY - 60) {
        let segs = [[Math.max(0, r.x), Math.min(W, r.x + r.w)]];
        for (const o of occ) if (o.y < r.y + 1 && o.y + o.h > r.y - 1) segs = subtract(segs, o.x, o.x + o.w);
        for (const [x0, x1] of segs) {
          if (x1 - x0 >= 70) ledges.push({ hwnd: w.hwnd, x0, x1, y: r.y, kind: fav ? 'fav' : 'window', title: w.title.slice(0, 60), full: x0 <= r.x + 1 && x1 >= r.x + r.w - 1 });
        }
      }
      occ.push(r);
    }
    try { fg = W32.foreground(); } catch (e) { fg = null; }
    if (fg) fg = { hwnd: fg.hwnd, fav: isFav(fg), title: fg.title.slice(0, 60), proc: fg.proc };
    // the desktop's icons: each with whether it is in the open (no window over its picture or its name)
    const list = desktopIcons();
    if (list) {
      for (const ic of list) {
        const r = toDip(ic.icon), l = toDip(ic.label);
        if (r.x >= W || r.x + r.w <= 0 || r.y >= floorY || r.y + r.h <= 0) continue;
        const both = { x: Math.min(r.x, l.x), y: r.y, w: Math.max(r.x + r.w, l.x + l.w) - Math.min(r.x, l.x), h: l.y + l.h - r.y };
        icons.push({ i: ic.i, name: ic.name.slice(0, 40), x: r.x, y: r.y, w: r.w, h: r.h, yb: l.y + l.h, open: !rects.some((q) => overlaps(q, both)) });
      }
      iconCache.open = icons.some((ic) => ic.open);
    }
  }
  return {
    W, H, floorY, taskbar, barOut, ledges, rects, icons, fg, scale: area.scale, at,
    idle: W32 ? W32.idleMs() : 0,
    busy: false,
    hour: new Date().getHours(),
  };
}

// ---------------------------------------------------------------- the light look: the cursor, and every window on the move
// A full look at the desktop (world()) costs a millisecond or two; asking the windows it found "are you still there, and
// where?" costs a hundredth. So that is asked every tick: a window that moves is sent to his page at once, with the
// moment it was read (he sits on it, lands on it and jumps at it where it really is), and any change brings a full look
// forward. When nothing changes, a full look four times a second (twice when you are away from the PC) finds the rest.
const stamp = () => performance.timeOrigin + performance.now();
const look = {
  known: new Map(),                                                   // hwnd -> its plain rect at the last tick, and when it last moved
  hwnds: new Set(), front: 0, movedAt: -1e9, worldAt: -1e9, due: true, sent: '',
  q: new Int32Array(4),
  learn(ws) {                                                         // from a full look: the windows there are
    const now = performance.now(), next = new Map();
    this.hwnds = new Set();
    for (const w of ws) {
      if (w.ledge || w.max) this.hwnds.add(w.hwnd);                   // (apps' own windows: his paper menu and little tool windows may stay over him)
      const k = this.known.get(w.hwnd);
      if (k) { k.max = w.max; next.set(w.hwnd, k); continue; }
      if (W32.peek(w.hwnd, this.q)) next.set(w.hwnd, { r: Array.from(this.q), at: -1e9, max: w.max });
    }
    this.known = next; this.worldAt = now; this.due = false;
  },
  // the windows that moved in the last 0.3 s (a stop is news too), or are gone
  moving(now) {
    const mv = [], q = this.q;
    for (const [hwnd, k] of this.known) {
      const st = W32.peek(hwnd, q);
      if (!st) { mv.push({ hwnd, gone: true }); this.known.delete(hwnd); this.due = true; continue; }
      if (q[0] !== k.r[0] || q[1] !== k.r[1] || q[2] !== k.r[2] || q[3] !== k.r[3] || (st === 2) !== k.max) {
        k.r = Array.from(q); k.at = now; k.max = st === 2;
        this.movedAt = now; this.due = true;
      }
      if (now - k.at > 300) continue;
      const f = W32.windowRect(hwnd);                                 // (its visible frame: the plain rect has an unseen border)
      if (f) mv.push(Object.assign({ hwnd, max: k.max }, toDip(f)));
    }
    const front = W32.frontWindow();
    if (front !== this.front) { this.front = front; this.due = true; }
    return mv.length ? mv : null;
  },
};
// The cursor, the buttons and the windows on the move, to his page; nothing is sent when nothing changed.
let paceFast = true, lastSent = '', lastTickAt = -1e9, cursorAt = -1e9, cursorWas = '', lastPt = null;
function tick() {
  if (!win || win.isDestroyed() || !win.isVisible()) return;
  const now = performance.now(), at = stamp();
  lastTickAt = now;
  const c = W32 ? W32.cursor() : null, s = area.scale || 1;
  // (a locked screen or a permission prompt tells nobody where the cursor is: it is where it was)
  const pt = c ? { x: c.x / s + area.x, y: c.y / s + area.y } : W32 && lastPt || screen.getCursorScreenPoint();
  lastPt = pt;
  guardClicks(pt);
  if (cursorWas !== pt.x + ',' + pt.y) { cursorWas = pt.x + ',' + pt.y; cursorAt = now; }   // (his window hears of the mouse only from here: quick while it moves)
  let mv = null;
  if (W32) { try { mv = look.moving(now); } catch (e) { mv = null; } }
  const d = { mx: pt.x - area.x, my: pt.y - area.y, ld: W32 ? W32.leftDown() : null, rd: W32 ? W32.rightDown() : false, at, mv };
  // the user pressed the button somewhere else and is dragging: his window lets go of the mouse at once
  if (interactive && d.ld && !pageDrag) { const b = hitBox; if (!b || d.mx < b.x || d.mx > b.x + b.w || d.my < b.y || d.my > b.y + b.h) setInteractive(false); }
  const key = mv ? '' : `${d.mx},${d.my},${d.ld},${d.rd}`;               // (while a window moves every tick counts)
  if (key && key === lastSent) return;
  lastSent = key;
  win.webContents.send('tick', d);
}
// Windows' timers come in steps of 15.6 ms: 16 ms asked is 31 ms got (measured: 30 on average), so 60 a second is asked as 8
function tickLoop() {
  const now = performance.now(), hidden = !win || win.isDestroyed() || !win.isVisible();
  try {
    if (now - lastTickAt > 7) tick();
    const idle = W32 && !hidden ? W32.idleMs() : 0;
    if ((look.due && !hidden && now - look.worldAt > 45) || now - look.worldAt > (idle > 20000 ? 500 : 250)) { look.worldAt = now; worldTick(); }
  } catch (e) { log('tick failed', e && e.stack || String(e)); }
  setTimeout(tickLoop, hidden ? 100 : paceFast || tracked || interactive || now - look.movedAt < 1000 || now - cursorAt < 400 ? 8 : 24);
}
function worldTick() {
  if (!win || win.isDestroyed()) return;
  const busy = fullScreenApp();
  // a full-screen app (a game, a video, a presentation): he steps aside, and comes back after
  if (busy && !busyHidden && win.isVisible()) { busyHidden = true; log('hide: full-screen app in front', fgName()); hideWin(); }
  else if (!busy && busyHidden) {
    busyHidden = false; showAnywayFor = 0;
    if (settings.visible) { log('show: full-screen app gone'); showWin(); win.webContents.send('event', { type: 'hello' }); }
  }
  if (!win.isVisible()) return;                                       // hidden: nothing else to look at
  const wd = world();
  wd.busy = busy;
  // above the taskbar, even after it was clicked, and above your windows: only when one of them really is over him
  // (raising him four times a second shuffled every menu and tooltip on the screen)
  if (W32 && W32.overMe(myHwnd, look.hwnds)) win.moveTop();
  coverScreen();                                                      // (cheap when already right)
  // nothing changed since the last look: only the time and the idle clock go over
  const key = JSON.stringify([wd.W, wd.H, wd.floorY, wd.barOut, wd.ledges, wd.rects, wd.icons, wd.fg, busy]);
  if (key === look.sent) { win.webContents.send('world', { same: true, idle: wd.idle, hour: wd.hour }); return; }
  look.sent = key;
  win.webContents.send('world', wd);
}
// hidden, the page stops drawing altogether (its frame loop would otherwise keep running: background throttling is off)
function hideWin() { if (!win) return; win.hide(); setInteractive(false); win.webContents.send('visible', false); }
function showWin() { if (!win) return; look.sent = ''; win.webContents.send('world', world()); win.webContents.send('visible', true); win.showInactive(); coverScreen(); }

// ---------------------------------------------------------------- show / hide
function fgName() { try { const f = W32 && W32.foreground(); return f ? f.proc : ''; } catch (e) { return ''; } }
let byeTimer = 0;
function toggle(force, why = 'toggle') {
  if (!win) return;
  const show = force != null ? force : !(settings.visible && win.isVisible());
  log(show ? 'show asked' : 'hide asked', why);
  if (show) {
    settings.visible = true; hiding = false; saveSettings();
    // asked for by name: he shows even over a full-screen app (until that app is no longer in front)
    if (busyHidden || fullScreenApp()) { try { showAnywayFor = W32.foreground().hwnd; } catch (e) { showAnywayFor = 0; } busyHidden = false; }
    showWin(); win.webContents.send('event', { type: 'hello' });
  } else if (!hiding) {
    settings.visible = false; saveSettings();
    hiding = true;
    win.webContents.send('event', { type: 'bye' });                  // he waves first; the page says when he is gone
    clearTimeout(byeTimer);
    byeTimer = setTimeout(() => { if (hiding && win) { hideWin(); hiding = false; } }, 2200);
  }
  buildMenu();
}

// ---------------------------------------------------------------- tray
const sendEv = (ev) => { if (win && settings.visible) win.webContents.send('event', ev); };
// the looks of his window burn (app/burn-fx.js), for the tray
const BURN_LOOKS = [['fire', 'Real fire'], ['shatter', 'Glass shatter'], ['dust', 'Dust'], ['pixel', 'Pixel fire']];
let UPDATES = null;                                                 // (updater.js)
function buildMenu() {
  const size = (s, label) => ({ label, type: 'radio', checked: settings.size === s, click: () => { log('size', s); settings.size = s; saveSettings(); push(); } });
  const login = app.getLoginItemSettings({ args: app.isPackaged ? [] : [app.getAppPath()] });
  const loginOn = login.openAtLogin && login.executableWillLaunchAtLogin;   // (switched off in the Task Manager, his entry is still there but does nothing)
  const menu = Menu.buildFromTemplate([
    { label: settings.visible ? 'Hide Khalfan' : 'Show Khalfan', accelerator: 'Ctrl+Alt+K', click: () => toggle() },
    { label: 'Call him over', enabled: settings.visible, click: () => win && win.webContents.send('event', { type: 'call' }) },
    { label: 'Flying Nimbus', enabled: settings.visible, click: () => sendEv({ type: 'nimbus' }) },
    { label: 'Angry power-up', enabled: settings.visible, click: () => sendEv({ type: 'powerup' }) },
    { type: 'separator' },
    size('small', 'Small'), size('medium', 'Medium'), size('large', 'Large'),
    { type: 'separator' },
    { label: 'Sound', type: 'checkbox', checked: settings.sound, click: (i) => { settings.sound = i.checked; saveSettings(); push(); } },
    { label: 'Mischief (chases and rides your mouse)', type: 'checkbox', checked: settings.mischief, click: (i) => { settings.mischief = i.checked; saveSettings(); push(); } },
    { label: 'Rage burns a window (minimizes it)', type: 'checkbox', checked: settings.rageBurns !== false, click: (i) => { settings.rageBurns = i.checked; saveSettings(); push(); } },
    { label: 'Burn look', enabled: settings.rageBurns !== false, submenu: BURN_LOOKS.map(([k, label]) => ({ label, type: 'radio', checked: (settings.rageBurnStyle || 'dust') === k, click: () => { log('burn look', k); settings.rageBurnStyle = k; saveSettings(); push(); } })) },
    { label: 'Start with Windows', type: 'checkbox', checked: loginOn, click: (i) => {
      app.setLoginItemSettings({ openAtLogin: i.checked, path: process.execPath, args: app.isPackaged ? [] : [app.getAppPath()] });
      buildMenu();
    } },
    { type: 'separator' },
    ...(UPDATES && UPDATES.label() ? [{ label: UPDATES.label(), enabled: ['idle', 'ready'].includes(UPDATES.state.phase), click: () => (UPDATES.state.phase === 'ready' ? UPDATES.now() : UPDATES.check(true)) }] : []),
    { label: 'Quit', click: () => { log('quit from the tray'); app.isQuitting = true; app.quit(); } },
  ]);
  if (tray) tray.setContextMenu(menu);
  return menu;
}
function push() { if (win) win.webContents.send('settings', settings); buildMenu(); }

// ---------------------------------------------------------------- events from outside (renders)

// ---------------------------------------------------------------- IPC
let pageDrag = false;                                               // the page holds him with the mouse right now
// (hidden, never: a last word from the page on its way as he went would leave his window taking the mouse when he comes back)
ipcMain.on('interactive', (e, on, box, dragging) => { hitBox = box || null; boxAt = performance.now(); pageDrag = !!dragging; setInteractive(!!on && !!win && win.isVisible()); });
ipcMain.on('track', (e, hwnd) => { tracked = Number(hwnd) || 0; });
ipcMain.on('beat', () => { if (performance.now() - lastTickAt > 2) tick(); });   // his page, just before a frame while he rides something: a fresh reading
ipcMain.on('pace', (e, fast) => { paceFast = !!fast; });
ipcMain.on('menu', () => { const m = buildMenu(); if (win) m.popup({ window: win }); });

// ---------------------------------------------------------------- his ultra rage: a bolt into a window, which burns away
// In his ultra rage he shoots a lightning bolt into an open window (an Explorer window, say), and it burns,
// crumbles and goes away. As the power-up builds,
// his page asks for a picture of the window (rage-shot: taken here, in memory only, never saved); at the bolt's hit it
// asks for the window to go (rage-burn): minimized, never closed, so it waits in the taskbar with nothing lost, while
// his page burns its picture away exactly where it stood. Off with the tray's "Rage burns a window".
const RAGE = require('./rage-shot');
async function rageShot(hwnd) {
  const s = await RAGE.takeShot(hwnd, W32, area);
  return s ? Object.assign({ hwnd }, s) : null;
}
ipcMain.on('rage-shot', async (e, hwnd) => {
  if (!win || e.sender !== win.webContents || settings.rageBurns === false) return;
  const t0 = Date.now();
  let shot = null;
  try { shot = await rageShot(Number(hwnd)); } catch (err) { log('rage: no picture of the window:', err.message); }
  log('rage: picture of the window', shot ? `${shot.iw}x${shot.ih}${shot.top ? ' + its title bar' : ''} in ${Date.now() - t0} ms` : 'not taken');
  if (shot && win && !win.isDestroyed()) win.webContents.send('rage', Object.assign({ type: 'shot' }, shot));
});
ipcMain.on('rage-burn', (e, hwnd) => {
  if (!win || e.sender !== win.webContents || settings.rageBurns === false || !W32) return;
  let ok = false;
  try { ok = W32.minimizeQuiet(Number(hwnd)); } catch (err) { ok = false; }
  log('rage: burned a window away (minimized, not closed):', ok);
  // one that will not go (it runs as administrator, or hangs): he is told, and leaves it alone (he struck it again and again)
  setTimeout(() => { if (win && !win.isDestroyed() && W32.peek(Number(hwnd), new Int32Array(4))) win.webContents.send('rage', { type: 'stays', hwnd }); }, 400);
});
ipcMain.on('gone', () => { if (hiding && win) { hideWin(); hiding = false; } });
ipcMain.on('tray-icon', (e, url) => {
  try {
    const img = nativeImage.createFromDataURL(url);
    if (tray) tray.setImage(img.resize({ width: 16, height: 16, quality: 'best' }));
  } catch (err) { /* keep the old one */ }
});
ipcMain.handle('settings', () => settings);
// (off: started, or started over, out of sight; its 'visible' message went out before the page was there to hear it)
ipcMain.handle('first-world', () => Object.assign(world(), { off: !settings.visible || busyHidden }));

// review mode: the page draws its scenario and hands back PNG sheets
ipcMain.on('review-sheet', (e, name, url) => {
  const dir = path.join(__dirname, 'review');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name + '.png'), Buffer.from(url.split(',')[1], 'base64'));
  console.log('wrote review/' + name + '.png');
});
ipcMain.on('review-frame', (e, name, i, url) => {                    // a film's frames: review/film/<name>/0000.jpg..
  const dir = path.join(__dirname, 'review', 'film', String(name).replace(/[^\w-]/g, ''));
  if (i === 0 && fs.existsSync(dir)) for (const f of fs.readdirSync(dir)) if (/^\d+\.jpg$/.test(f)) fs.unlinkSync(path.join(dir, f));   // (last run's frames)
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, String(i).padStart(4, '0') + '.jpg'), Buffer.from(url.split(',')[1], 'base64'));
});
ipcMain.on('review-file', (e, file, url) => {                       // a film's other files (its sound track): review/film/<file>
  const dir = path.join(__dirname, 'review', 'film');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, String(file).replace(/[^\w.-]/g, '')), Buffer.from(url.split(',')[1], 'base64'));
  console.log('wrote review/film/' + file);
});
ipcMain.on('review-done', () => { app.quit(); });
ipcMain.on('log', (e, ...a) => log('[pet]', ...a));

// ---------------------------------------------------------------- start
app.whenReady().then(() => {
  if (SECOND) return;                                                 // (quitting takes a moment: no second window, tray icon or hotkey in the meantime)
  loadSettings();
  if (REVIEW) {
    placeWindow();
    win = new BrowserWindow({
      width: 1707, height: 959, show: false, paintWhenInitiallyHidden: true, frame: false, useContentSize: true,
      webPreferences: { preload: path.join(__dirname, 'preload.js'), backgroundThrottling: false, offscreen: true, zoomFactor: 1 },
    });
    win.loadFile(path.join(__dirname, 'app', 'index.html'), { query: { review: REVIEW } });
    setTimeout(() => app.quit(), 600000);
    return;
  }
  log('start', { electron: process.versions.electron, display: screen.getPrimaryDisplay().bounds, scale: screen.getPrimaryDisplay().scaleFactor, settings });
  createWindow();
  // nothing may open inside his window (a file dropped on him, a link): he is not a browser
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  // files handed to him: the menu out of him and his file tools (handoff.js, actions/)
  try {
    HANDOFF = require('./handoff');
    HANDOFF.init({ win, log, show: () => toggle(true, 'files sent to him') });
    const sent = HANDOFF.filesFromArgv(process.argv);                 // started by Explorer's Send to, with files
    if (sent.length) win.webContents.once('dom-ready', () => setTimeout(() => HANDOFF.openWith(sent), 3000));
  } catch (e) { HANDOFF = null; log('handoff failed:', e && (e.code || e.message)); }
  tray = new Tray(nativeImage.createFromPath(path.join(__dirname, 'khalfan.ico')));
  tray.setToolTip('Khalfan');
  tray.on('click', () => toggle(undefined, 'tray click'));
  // his updates: not while he is held, or a job, a menu or a card is going on; the tray says when one is ready
  const updater = require('./updater');
  UPDATES = updater({ log, tray: () => tray, quitting: () => { app.isQuitting = true; }, changed: () => buildMenu(),
    busy: () => pageDrag || (!!HANDOFF && (HANDOFF.busy() || HANDOFF._state.view !== 'closed')) });
  updater.whatsNew({ settings, save: saveSettings, known: KNOWN, log, visible: () => !!win && win.isVisible(), show: (title, lines) => !!HANDOFF && HANDOFF.news(title, lines) });
  buildMenu();
  if (!globalShortcut.register('Control+Alt+K', () => toggle(undefined, 'Ctrl+Alt+K'))) log('Ctrl+Alt+K is taken by another app');
  tickLoop();                                                          // (the cursor, the windows on the move, and the full look when it is due)
  screen.on('display-metrics-changed', placeWindow);
  screen.on('display-added', placeWindow);
  screen.on('display-removed', placeWindow);
});
let HANDOFF = null;
app.on('second-instance', (e, argv) => {
  const files = HANDOFF ? HANDOFF.filesFromArgv(argv) : [];
  if (files.length) HANDOFF.openWith(files);                          // Explorer's Send to: he takes the files
  else toggle(true, 'started again (shortcut)');
});
app.on('window-all-closed', () => { log('all windows closed: quitting'); app.quit(); });
app.on('will-quit', () => { if (!REVIEW) log('quit'); globalShortcut.unregisterAll(); });
