/* Desktop Khalfan: the pet.
 *
 * The same Khalfan as the videos: drawn live by the pixel rig (../playroom/js/rig.js) from a pose of numbers each
 * frame, with his data from ../playroom/data/khalfan-data.js. The handling (pick up, swing, throw, bounce, moods,
 * temper) comes from his original game, moved from the room onto the desktop.
 *
 * The world is in rig cells (1 cell = CELLPX device pixels, 2 DIP at medium). He stands on platforms:
 *   the taskbar's top edge (the floor), and the visible top edge of every window (main.js finds them)
 * Modes:
 *   free   standing, walking, running, sitting (legs dangling), asleep, peeking out of the taskbar
 *   clip   one of the library moves
 *   held   picked up with the mouse, or riding the cursor by his kumma (mischief)
 *   air    thrown, falling, or jumping on purpose; he can catch a ledge on the way
 *   hang   hanging from a window's top edge by his hands; then he climbs up or drops
 * His mischief is visual only: he never clicks, types, moves the mouse, or moves or closes anything.
 */
(function () {
  'use strict';
  const R = window.KRig, KM = R.M;
  const desk = window.desk || null;
  const REVIEW = new URLSearchParams(location.search).get('review');

  // ---------------------------------------------------------------- maths (k2anim's helpers)
  const clamp = (v, a = 0, b = 1) => (v < a ? a : v > b ? b : v);
  const lerp = (a, b, t) => a + (b - a) * t;
  const ss = (t) => { t = clamp(t); return t * t * (3 - 2 * t); };
  const easeIO = (t) => { t = clamp(t); return t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2; };
  const win = (t, a, b) => (b > a ? clamp((t - a) / (b - a)) : +(t >= a));
  const bump = (t, a, b) => (t <= a || t >= b ? 0 : Math.sin(Math.PI * (t - a) / (b - a)));
  const wrapd = (a) => R.pyMod(a + 180, 360) - 180;
  const sind = (d) => Math.sin(d * Math.PI / 180), cosd = (d) => Math.cos(d * Math.PI / 180);
  const rnd = (a, b) => a + Math.random() * (b - a);
  const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
  const approach = (v, to, step) => (v < to ? Math.min(to, v + step) : Math.max(to, v - step));

  // ---------------------------------------------------------------- data
  async function gunzipB64(b64) {
    const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const stream = new Blob([bin]).stream().pipeThrough(new DecompressionStream('gzip'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }
  let D = null, BASE = null, NUMKEYS = null;
  const CLIPS = {};
  let EXSPR = [];
  function decodeClip(c) {
    const n = c.n;
    const num = {};
    for (const [k, v] of Object.entries(c.num_fields)) {
      if (Array.isArray(v)) {
        const a = new Float32Array(n);
        let acc = 0;
        for (let i = 0; i < n; i++) { acc += v[i]; a[i] = acc / 100; }
        num[k] = a;
      } else num[k] = v;
    }
    const sw = {};
    for (const [k, runs] of Object.entries(c.switches)) {
      const a = new Array(n);
      let r = 0;
      for (let i = 0; i < n; i++) { while (r + 1 < runs.length && runs[r + 1][0] <= i) r++; a[i] = runs[r][1]; }
      sw[k] = a;
    }
    c.nums = num; c.sw = sw;
    delete c.num_fields; delete c.switches;
    return c;
  }
  function clipPose(c, t) {
    const f = t * D.fps;
    let i0 = Math.floor(f);
    const w = f - i0;
    if (c.loop) i0 = R.pyMod(i0, c.n); else i0 = clamp(i0, 0, c.n - 1);
    const i1 = c.loop ? (i0 + 1) % c.n : Math.min(i0 + 1, c.n - 1);
    const p = {};
    for (const k of NUMKEYS) {
      const v = c.nums[k];
      p[k] = (typeof v === 'number') ? v : lerp(v[i0], v[i1], w);
    }
    for (const k in c.sw) p[k] = c.sw[k][i0];
    p.kfree = null;
    if (c.kfree) {
      const a = c.kfree[i0], b = c.kfree[i1];
      if (a && b) p.kfree = a.map((v, j) => (j === 3 && Math.abs(b[j] - v) > 180 ? v : lerp(v, b[j], w)));
      else p.kfree = a ? a.slice() : null;
    }
    p.props = c.props ? (c.props[i0] || []) : [];
    return p;
  }

  // ---------------------------------------------------------------- palettes (his classic outfit)
  const LUTS = new Map();
  function lutFor(over) {
    const key = JSON.stringify(over);
    let L = LUTS.get(key);
    if (L) return L;
    const lut = new Uint8ClampedArray(256 * 4);
    R.KEYS.forEach((k, i) => {
      if (!i) return;
      const c = over[k] || R.T.PAL[k];
      lut[i * 4] = c[0]; lut[i * 4 + 1] = c[1]; lut[i * 4 + 2] = c[2]; lut[i * 4 + 3] = 255;
    });
    L = { key, lut };
    LUTS.set(key, L);
    return L;
  }
  let BASE_LUT = null;
  const baseLut = () => BASE_LUT || (BASE_LUT = lutFor({}));
  function lutForKind(kind, clip) {
    if (kind === 'arm' && clip && clip.sleeves) return lutFor({ D: R.T.PAL[clip.sleeves[0]], d: R.T.PAL[clip.sleeves[1]] });
    return baseLut();
  }
  // His pictures, made at the size they are drawn: a sprite in its colours, every cell a square of CELLPX device pixels,
  // trimmed to what is in it, a clear cell all round. Square on the screen a picture is copied pixel for pixel; turned or
  // stretched it is smoothed, which touches only the last pixel of an edge, so his cells stay big and crisp and their edges
  // glide instead of crawling. He makes a thousand new ones an hour (every turn of his head is one): past PIX.MAX the ones
  // not used for longest go.
  const PIX = { all: [], px: 0, now: 0, made: 0, MAX: 6e6, buf: new Uint32Array(0), cv: null, g: null };   // (MAX in device pixels, 4 bytes each)
  function picFor(spr, L) {
    const m = spr.pix || (spr.pix = new Map());
    let c = m.get(L);
    if (!c || c.n !== CELLPX) { if (c) dropPic(c); c = makePic(spr, L, CELLPX); m.set(L, c); }
    c.used = PIX.now;
    return c;
  }
  function makePic(spr, L, n) {
    const a = spr.a, w = spr.w, h = spr.h;
    let x0 = w, x1 = -1, y0 = h, y1 = -1;
    for (let j = 0, k = 0; j < h; j++) for (let i = 0; i < w; i++, k++) if (a[k]) { if (i < x0) x0 = i; if (i > x1) x1 = i; if (j < y0) y0 = j; y1 = j; }
    const c = { spr, L, n, id: ++PIX.made, x: x0 - 1, y: y0 - 1, w: 0, h: 0, img: null, used: PIX.now };
    if (x1 < 0) return c;                                                // an empty one: nothing to draw
    const W = c.w = (x1 - x0 + 3) * n, H = c.h = (y1 - y0 + 3) * n;
    if (PIX.buf.length < W * H) PIX.buf = new Uint32Array(W * H * 2);    // (one drawing board for all of them)
    const d = PIX.buf, lut = L.u32 || (L.u32 = new Uint32Array(L.lut.buffer));
    d.fill(0, 0, W * H);
    for (let j = y0; j <= y1; j++) {
      const row = (j - y0 + 1) * n * W;
      for (let i = x0; i <= x1; i++) { const v = a[j * w + i]; if (v) { const o = row + (i - x0 + 1) * n; d.fill(lut[v], o, o + n); } }
      for (let r = 1; r < n; r++) d.copyWithin(row + r * W, row, row + W);
    }
    if (!PIX.cv) { PIX.cv = new OffscreenCanvas(1, 1); PIX.g = PIX.cv.getContext('2d', { willReadFrequently: true }); }
    PIX.cv.width = W; PIX.cv.height = H;
    PIX.g.putImageData(new ImageData(new Uint8ClampedArray(d.buffer, 0, W * H * 4), W, H), 0, 0);
    c.img = PIX.cv.transferToImageBitmap();
    PIX.all.push(c); PIX.px += W * H;
    if (PIX.px > PIX.MAX) {
      PIX.all.sort((p, q) => q.used - p.used);
      while (PIX.px > PIX.MAX * 0.75 && PIX.all[PIX.all.length - 1].used < PIX.now) dropPic(PIX.all.pop());
    }
    return c;
  }
  function dropPic(c) {                                                // (its memory back at once, not when the collector comes)
    if (!c.img) return;
    c.img.close(); c.img = null; PIX.px -= c.w * c.h;
    if (c.spr.pix.get(c.L) === c) c.spr.pix.delete(c.L);
    const i = PIX.all.indexOf(c); if (i >= 0) PIX.all.splice(i, 1);
  }

  // ---------------------------------------------------------------- settings, the screen, the world
  const S = { size: 'medium', sound: true, mischief: true };
  const SIZE_DIP = { small: 1.4, medium: 2.0, large: 2.7 };            // DIP per rig cell (he is ~52 cells tall)
  let DPR = window.devicePixelRatio || 1, CELLPX = 3;
  const cv = document.getElementById('stage');
  const g = cv.getContext('2d');
  cv.addEventListener('contextrestored', () => { HIM.still = false; });   // (the graphics driver restarted: draw him again)
  // whole device pixels per cell: crisp. (Large is always a step up from medium: at 125 % both came to 3, and picking it did nothing)
  function cellPx() { const px = (s) => Math.max(1, Math.round(SIZE_DIP[s] * DPR)); return S.size === 'large' ? Math.max(px('large'), px('medium') + 1) : px(S.size); }
  const kDip = () => DPR / CELLPX;                                     // DIP -> cells

  // platforms: the floor (the taskbar's top edge, or the screen's bottom) and the visible top edges of windows
  const WD = { W: 853, H: 479, floor: null, plats: [], rects: [], taskbar: null, fg: null, idle: 0, hour: 12, raw: null };
  WD.floor = { id: 'floor', kind: 'floor', hwnd: 0, x0: 0, x1: WD.W, y: WD.H - 1 };
  WD.plats = [WD.floor];

  const KH = {
    x: 200, yaw: 0, yawTarget: 0, faceUsAt: 0, dist: 0, speed: 0, lastDir: 1,
    plat: null, missing: 0,
    mode: 'free', clip: null, clipT: 0, clipPrev: 0, anchor: 0, clipMirror: false, clipUntil: 0,
    jump: null, leap: null, landT: -9, landHard: 0.5, walkTo: null, held: null, air: null, hang: null, dizzyUntil: 0,
    pose: null, blend: null,
    spring: { st: [0, 0, 0, 0, 0, 0], hist: [] },
    pokes: [], react: null, blinkAt: 2, blinkT: null, idleSince: 0, lastStepPh: 0, turnPh: 0,
    limb: null, fun: 0, fear: 0, after: null, ghosts: [], hitUntil: 0, shake: null,
    anger: 0, angerStage: 0, rage: null, rageOnLand: false, bubble: null, fury: 0,
    sit: null, sitW: 0, sink: 0, peek: null, gone: false, sayOnLand: null, wobbleT: -9,
    wvx: 0, wvy: 0,
    bit: null, lookAt: null, lazy: { yaw: 0, to: 0, t: 0, seen: -9 }, hoverT0: null, hoverT: -9, hoverW: 0,
  };
  let NBX = null;                                                        // the Flying Nimbus (../playroom/js/nimbus.js), made at boot
  const groundY = () => (KH.plat || WD.floor).y;
  const EDGE = 7;                                                       // he keeps this far from a ledge's end
  // the walkable range of a ledge: a desktop icon is small, he stands right on it
  const qlo = (Q) => Q.x0 + (Q.kind === 'icon' ? 4 : EDGE);
  const qhi = (Q) => Q.x1 - (Q.kind === 'icon' ? 4 : EDGE);
  const standable = (Q) => Q.kind !== 'bar';

  // A ledge, a wall, a room, a file stays the SAME object from one look at the desktop to the next (its numbers change in
  // place). His plans hold on to them: "walk there, then jump onto that window" used to come to nothing whenever the walk
  // outlasted the look, a quarter of a second, because the window he meant was "another one" by then.
  const same = (old, now) => (old ? Object.assign(old, now) : now);
  function applyWorld(raw) {
    if (raw.same) { WD.idle = raw.idle; WD.hour = raw.hour; return; }   // (nothing changed but the time)
    const k = kDip();
    // the windows that moved since the last look go through seeWindow, like the ones main reports as they move: they
    // glide (and carry him) from where they are drawn now, they never jump there
    const at = raw.at ? stampOf(raw.at) : null;
    if (at == null || k !== WD.k) MV.clear();                            // (a look with no time on it, the review's, or his size just changed: as it says, at once)
    else if (WD.raw) for (const r of raw.rects) { const m = MV.get(r.hwnd); if (!m || at - m.s[m.s.length - 1][0] > 0.05) seeWindow(r.hwnd, r, at); }   // (the ones he is being told about already: those readings are better)
    const W0 = WD.W;
    WD.raw = raw; WD.k = k;
    WD.W = raw.W * k; WD.H = raw.H * k;
    const was = { plats: WD.plats, walls: WD.walls || [], rooms: WD.rooms || new Map(), icons: WD.icons || [], cols: WD.cols || [] };
    const used = new Set();
    const again = (list, fits) => { const o = list.find((q) => !used.has(q) && fits(q)); if (o) used.add(o); return o; };
    same(WD.floor, { id: 'floor', kind: raw.taskbar ? 'taskbar' : 'floor', hwnd: 0, x0: 0, x1: WD.W, y: raw.floorY * k });
    WD.barOut = raw.barOut ? { x: raw.barOut.x * k, y: raw.barOut.y * k, w: raw.barOut.w * k, h: raw.barOut.h * k } : null;   // (a taskbar that hides itself, while it is out)
    WD.taskbar = raw.taskbar ? { x: raw.taskbar.x * k, y: raw.taskbar.y * k, w: raw.taskbar.w * k, h: raw.taskbar.h * k } : null;
    WD.bar = same(WD.bar, { id: 'bar', kind: 'bar', hwnd: 0, x0: 0, x1: WD.W, y: 0 });   // the top of the screen: a bar to hang from
    // (of a window's top cut in pieces by others in front, the piece that overlaps most is the same piece)
    const over = (Q, l) => Math.min(Q.x1, l.x1 * k) - Math.max(Q.x0, l.x0 * k);
    WD.plats = [WD.floor].concat(raw.ledges.map((l) => {
      const mine = was.plats.filter((Q) => Q.hwnd === l.hwnd && l.hwnd && !used.has(Q)).sort((a, b) => over(b, l) - over(a, l))[0];
      if (mine) used.add(mine);
      const wr = raw.rects.find((r) => r.hwnd === l.hwnd);
      return same(mine, { id: l.hwnd + ':' + Math.round(l.x0), hwnd: l.hwnd, kind: l.kind, x0: l.x0 * k, x1: l.x1 * k, y: l.y * k, full: l.full, title: l.title, dy: 0,
        l: !wr || l.x0 <= Math.max(0, wr.x) + 1, r: !wr || l.x1 >= Math.min(raw.W, wr.x + wr.w) - 1 });   // (l, r: this end is the window's own corner)
    }));
    WD.rects = raw.rects.map((r) => ({ hwnd: r.hwnd, x: r.x * k, y: r.y * k, w: r.w * k, h: r.h * k, fav: r.fav, max: r.max, ledge: r.ledge !== false, z: r.z, cls: r.cls || '', normal: !!r.normal }));
    // the desktop's icons (the files): the picture is a square the icon cell's height, centred in the cell. Each one in
    // the open is a little ledge; those too near the top of the screen are only for hands (he would stand off the top)
    WD.icons = [];
    for (const ic of raw.icons || []) {
      if (!ic.open) continue;
      const side = ic.h * k, cx = (ic.x + ic.w / 2) * k;
      WD.icons.push(same(again(was.icons, (o) => o.name === ic.name), { id: 'icon:' + ic.name, kind: 'icon', hwnd: 0, name: ic.name, cx, x0: cx - side / 2, x1: cx + side / 2, y: ic.y * k, h: side, rung: 0, col: null,
        ax: ic.x * k, aw: ic.w * k, yb: (ic.yb || ic.y + ic.h * 2.2) * k }));   // (the whole cell, the name included: never his to click)
    }
    // columns: icons stacked over each other (the usual desktop grid), bottom first; the rungs of a ladder
    WD.cols = [];
    for (const ic of WD.icons.slice().sort((a, b) => b.y - a.y)) {
      let col = WD.cols.find((c) => Math.abs(c.cx - ic.cx) < 4 && ic.y < c.icons[c.icons.length - 1].y - 20 && ic.y > c.icons[c.icons.length - 1].y - 90);
      if (!col) { col = { cx: ic.cx, icons: [] }; WD.cols.push(col); }
      ic.col = col; ic.rung = col.icons.length; col.icons.push(ic);
    }
    WD.cols = WD.cols.map((c) => { const o = again(was.cols, (q) => Math.abs(q.cx - c.cx) < 4 && q.icons.some((ic) => c.icons.includes(ic))); if (!o) return c; Object.assign(o, c); for (const ic of o.icons) ic.col = o; return o; });
    for (const ic of WD.icons) if (ic.y >= 58 && ic.x1 - ic.x0 >= 10) WD.plats.push(ic);
    // walls: the visible sides of the windows he could stand on top of (climbed hand over hand, see wallPose)
    WD.walls = [];
    for (const r of WD.rects) {
      if (r.max || !WD.plats.some((Q) => Q.hwnd === r.hwnd)) continue;
      for (const side of [-1, 1]) {
        const x = side < 0 ? r.x : r.x + r.w;
        if (x < 14 || x > WD.W - 14) continue;
        WD.walls.push(same(again(was.walls, (o) => o.hwnd === r.hwnd && o.side === side), { hwnd: r.hwnd, x, side, y0: r.y, y1: Math.min(r.y + r.h, WD.floor.y), z: r.z, rect: r }));
      }
    }
    // rooms: dropped inside a window, he stands on its bottom edge (its sill). Kept apart from WD.plats: only the window
    // he is in counts, so nothing ever lands on, leaps to or catches a window's bottom edge from outside it
    WD.rooms = new Map();
    for (const r of WD.rects) {
      if (!r.ledge || r.max || r.w < 90) continue;
      const Q = roomFloor(r.hwnd, r.x, r.y, r.w, r.h);
      if (Q) WD.rooms.set(r.hwnd, same(was.rooms.get(r.hwnd), Q));
    }
    for (const [hwnd, m] of MV) placeWindow(hwnd, m.e, false);           // a window on the move: where he has it now, not where it was read
    WD.idle = raw.idle; WD.hour = raw.hour;
    // a narrower screen all of a sudden (the big one unplugged) and he was at the far end of the other: he drops in at the edge of this one
    if (W0 && WD.W < W0 - 1 && KH.pose && KH.mode !== 'held' && (KH.mode === 'air' && KH.air ? KH.air.x > WD.W + 5 : KH.x > WD.W - 8)) dropIn(T, KH.x);
    const prevFg = WD.fg;
    WD.fg = raw.fg;
    if (prevFg && raw.fg && prevFg.hwnd !== raw.fg.hwnd) BR.fgChanged = T;
    // a window you touch while he is charged, instead of giving him his coffee, is the one he burns next
    if (KH.rage && !KH.rage.out && raw.fg && (!prevFg || prevFg.hwnd !== raw.fg.hwnd)) KH.rage.touched = raw.fg.hwnd;
    rebind();
  }
  // a window's inside as a room (cells): its bottom edge to stand and sit on, its sides and title bar to bounce off
  function roomFloor(hwnd, x, y, w, h) {
    const fy = Math.min(y + h - 1, WD.floor.y - 1), top = Math.max(y, 0) + 16;
    const x0 = Math.max(0, x) + 2, x1 = Math.min(WD.W, x + w) - 2;
    if (fy - top < 64 || x1 - x0 < 60) return null;                     // too small to stand up in
    return { id: 'room:' + hwnd, kind: 'room', hwnd, x0, x1, y: fy, top };
  }
  // the room his feet are in at (x, y): the frontmost window there, if it is one he can be dropped into
  function roomAt(x, y) {
    for (const r of WD.rects) {                                          // (front to back)
      if (x < r.x || x > r.x + r.w || y - 20 < r.y || y - 20 > r.y + r.h) continue;
      const Q = WD.rooms.get(r.hwnd);
      return Q && x > Q.x0 + 4 && x < Q.x1 - 4 && y > Q.top + 4 && y < Q.y + 2 ? Q : null;
    }
    return null;
  }
  const inRoom = () => !!(KH.plat && KH.plat.kind === 'room');
  // is the point (x, y) in the open, with no window in front of window z over it?
  function openAt(x, y, z) {
    for (const r of WD.rects) if (r.z < z && x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h) return false;
    return true;
  }
  // can he climb this wall from ledge Q? the foot of the wall must be on Q, and the edge open all the way up
  function wallFrom(w, Q) {
    if (!Q || Q.y <= w.y0 + 60 || Q.y > w.y1 + 40) return false;          // (a window floating a little above his ledge is fine)
    const bx = w.x + w.side * 11;                                       // where he stands, just outside the window
    if (bx < qlo(Q) || bx > qhi(Q)) return false;
    for (let y = w.y0 + 2; y < Q.y - 2; y += 18) if (!openAt(w.x - w.side * 5, y, w.z) || !openAt(w.x + w.side * 5, y, w.z)) return false;
    const top = WD.plats.find((P2) => P2.hwnd === w.hwnd && (w.side < 0 ? Math.abs(P2.x0 - w.x) < 3 : Math.abs(P2.x1 - w.x) < 3));
    return top ? { w, bx, top } : false;
  }
  // after a look at the desktop: the same window (or file) under his feet or hands, else he has a moment to notice, and goes
  function rebind() {
    const P = KH.plat;
    if (!P || P === WD.floor || P.id === 'floor') { KH.plat = WD.floor; KH.missT = null; trackPlat(); return; }
    const x = KH.mode === 'hang' && KH.hang ? KH.hang.hx : KH.x;
    let best = null, bd = 1e9;
    if (P.kind === 'room') {                                            // the same window's inside (its top ledge shares the hwnd)
      best = WD.rooms.get(P.hwnd) || null;
      bd = best ? 0 : 1e9;
    } else if (P.kind === 'icon' || P.kind === 'bar') {
      best = P.kind === 'bar' ? WD.bar : WD.plats.includes(P) ? P : WD.plats.find((Q) => Q.id === P.id) || null;
      bd = best ? 0 : 1e9;
    } else {
      for (const Q of WD.plats) {
        if (Q.hwnd !== P.hwnd) continue;
        const d = x < Q.x0 ? Q.x0 - x : x > Q.x1 ? x - Q.x1 : 0;
        if (d < bd) { bd = d; best = Q; }
      }
    }
    if (best && bd < 4) {
      KH.plat = best; KH.missT = null;
      if (KH.hang) KH.hang.P = best;
      if (KH.climb) KH.climb.col = best.col || KH.climb.col;
      if (KH.hide) KH.hide.icon = WD.icons.find((ic) => ic.id === KH.hide.icon.id) || KH.hide.icon;
      return;
    }
    // his bit of ledge is not there any more. The window is gone (closed, minimised, maximised): he falls. It is still
    // there but another one came over this bit of it: often only for a moment, so he waits, on a bit of ground of his
    // own under his feet, then hops off (see moveWindows)
    const w = P.hwnd ? WD.rects.find((r) => r.hwnd === P.hwnd) : null;
    KH.missWhy = P.kind === 'icon' || (P.kind !== 'room' && w && !w.max && x > w.x - 4 && x < w.x + w.w + 4) ? 'covered' : 'gone';
    if (KH.missT == null) { KH.missT = T; BR.next = Math.max(BR.next, T + 1.2); }   // (and starts nothing new meanwhile)
    if (KH.missWhy === 'covered' && !P.lone) KH.plat = Object.assign({}, P, { x0: Math.min(P.x0, x - 12), x1: Math.max(P.x1, x + 12), l: false, r: false, lone: true });
    if (KH.hang) KH.hang.P = KH.plat;
  }
  // covered for good: over to the nearest bit of that window still in the open if a jump gets him there, else a hop down
  function hopOff(t) {
    const Q0 = KH.plat, near = (Q) => clamp(KH.x, qlo(Q) + 6, Math.max(qlo(Q) + 6, qhi(Q) - 6));
    if (KH.mode === 'free' && !KH.rage && Q0.hwnd) {
      const Q = WD.plats.filter((P2) => P2.hwnd === Q0.hwnd && P2.x1 - P2.x0 > 40).sort((a, b) => Math.abs(near(a) - KH.x) - Math.abs(near(b) - KH.x))[0];
      const plan = Q && leapPlan(KH.x, Q0.y, near(Q), Q.y, 'land');
      if (plan) {
        if (KH.sit && KH.sit.sleep) wake(t, false);
        KH.sit = null; KH.peek = null; KH.walkTo = null; KH.jump = null; KH.reach = null;
        KH.leap = { t0: t, plan, Q, tx: near(Q), kind: 'land', charge: 0.2, dir: Math.sign(near(Q) - KH.x) || 1, then: null };
        return;
      }
    }
    loseFooting('covered');
  }
  function trackPlat() { if (desk) desk.track(KH.plat && KH.plat.hwnd ? KH.plat.hwnd : 0); }

  // ---------------------------------------------------------------- windows on the move
  // main reads a window every time it moves and sends where it was and when (onTick). He has to sit on it as if nailed
  // there, so each frame puts it where it will be when that frame reaches the screen: the line through its last few
  // places, run on a few milliseconds. What the next reading corrects melts away over a few frames, so he never judders.
  // Everything of the window goes with it (its top, sides, room), and he does too; its edges are followed one by one, so
  // a window resized from any side is right as well.
  const MV = new Map();                                                  // hwnd -> { s: readings [t, left, top, right, bottom], e: its edges as he has them, v: their speed, off: what is melting }
  const RIDE = { lead: null, span: 0.034, melt: 0.01, jump: 60 };       // lead: how far ahead a frame is seen (null: one frame of this screen)
  let stampOff = null, frameGap = 1 / 60, lastTr = null;
  // main's clock on ours: the quickest message of the last while had next to no delay
  function stampOf(at) {
    if (manualClock) return at / 1000;
    const now = performance.now(), d = now - at;
    stampOff = stampOff == null || Math.abs(d - stampOff) > 1000 ? d : Math.min(d, stampOff + 0.02);
    return Math.min(now, at + stampOff) / 1000 - PACE.lost;             // (his own clock leaves out the time he was hidden or the PC slept, so this does too)
  }
  const edgesOf = (r, k = 1) => [r.x * k, r.y * k, (r.x + r.w) * k, (r.y + r.h) * k];
  function seeWindow(hwnd, r, at) {
    const E = edgesOf(r, kDip());
    let m = MV.get(hwnd);
    if (!m) {
      const R0 = WD.rects.find((q) => q.hwnd === hwnd);
      if (!R0 || R0.max || r.max) return;                               // (not one he knows yet: the next look brings it)
      const e = edgesOf(R0);
      if (e.every((v, i) => Math.abs(v - E[i]) < 0.02)) return;         // it has not moved
      m = { s: [[at - 0.012, ...e]], e, v: [0, 0, 0, 0], off: [0, 0, 0, 0], moved: at, fast: null, tf: null };
      MV.set(hwnd, m);
    }
    const l = m.s[m.s.length - 1];
    if (at <= l[0] + 0.0005) return;                                    // (an older reading, come in late)
    const step = Math.max(...E.map((v, i) => Math.abs(v - l[i + 1])));
    if (step > 0.02) m.moved = at;
    // not dragged but put somewhere else at once (snapped to a side, restored): no line leads there
    if (step > RIDE.jump && step / (at - l[0]) > 3 * Math.max(...m.v.map(Math.abs)) + 1500) { m.leapt = true; m.s = []; }
    m.s.push([at, ...E]);
    while (m.s.length > 2 && m.s[1][0] < at - RIDE.span) m.s.shift();
    m.fresh = true;
  }
  // the speed of its edges: the line through the last readings (the later ones count more); standing still for two
  // readings is standing still
  function lineOf(m) {
    const s = m.s, n = s.length, l = s[n - 1];
    if (n < 2) { m.v = [0, 0, 0, 0]; return; }
    let i = n - 2;
    while (i > 0 && s[i].every((v, j) => !j || Math.abs(v - l[j]) < 0.02)) i--;
    const still = l[0] - s[i + 1][0];
    let W = 0, mt = 0; const mx = [0, 0, 0, 0];
    const wt = (q) => Math.exp((q[0] - l[0]) / 0.012);
    for (const q of s) { const w = wt(q); W += w; mt += w * q[0]; for (let j = 0; j < 4; j++) mx[j] += w * q[j + 1]; }
    mt /= W;
    let tt = 0; const tx = [0, 0, 0, 0];
    for (const q of s) { const w = wt(q), d = q[0] - mt; tt += w * d * d; for (let j = 0; j < 4; j++) tx[j] += w * d * (q[j + 1] - mx[j] / W); }
    const f = clamp(1 - (still - 0.006) / 0.012);
    m.v = tx.map((v) => (tt > 0 && Math.abs(v / tt) > 0.5 ? f * v / tt : 0));
  }
  const ahead = (m, tf) => { const l = m.s[m.s.length - 1], h = clamp(tf - l[0], 0, 0.045); return m.v.map((v, j) => l[j + 1] + v * h); };
  // the geometry of one window (and, when it carries him, him)
  function placeWindow(hwnd, E, carry = true) {
    const r = WD.rects.find((q) => q.hwnd === hwnd);
    if (!r) return;
    const e0 = edgesOf(r), d = E.map((v, i) => v - e0[i]);
    if (d.every((v) => Math.abs(v) < 1e-6)) return;
    const P = KH.plat, on = carry && P && P.hwnd === hwnd && KH.mode !== 'held' && !inFlight(), y0 = on ? P.y : 0;
    const dx = Math.abs(d[0] - d[2]) < 0.4 ? d[0] : 0;                   // moved as a whole, or resized (then he stays where he is)
    r.x = E[0]; r.y = E[1]; r.w = E[2] - E[0]; r.h = E[3] - E[1];
    const shift = (Q) => {
      Q.dy = E[1] - Q.y; Q.y = E[1];
      if (Q.lone) { Q.x0 = clamp(Math.max(Q.x0 + dx, E[0]), 0, WD.W - 30); Q.x1 = clamp(Math.min(Q.x1 + dx, E[2]), 30, WD.W); }   // (his own bit of ground while he waits: rebind; it ends where the window does)
      if (Q.l) Q.x0 = Math.max(0, E[0]);
      if (Q.r) Q.x1 = Math.min(WD.W, E[2]);
    };
    for (const Q of WD.plats) if (Q.hwnd === hwnd) shift(Q);
    if (P && P.hwnd === hwnd && P.kind !== 'room' && !WD.plats.includes(P)) shift(P);   // (covered, while he waits on it)
    for (const w of WD.walls) if (w.hwnd === hwnd) { w.x = w.side < 0 ? E[0] : E[2]; w.y0 = E[1]; w.y1 = Math.min(E[3], WD.floor.y); }
    const rm = WD.rooms.get(hwnd), N = rm && roomFloor(hwnd, r.x, r.y, r.w, r.h);
    if (N) Object.assign(rm, N); else if (rm) { WD.rooms.delete(hwnd); if (P === rm) { KH.missT = T; KH.missWhy = 'gone'; } }   // (too small to stand up in now: out he falls)
    if (on) carryHim(dx, P.y - y0);
  }
  // he goes along: everything about him that is a place on the screen
  function carryHim(dx, dy) {
    const go = (p) => { p.x += dx; p.y += dy; if (p.kfree) { p.kfree = p.kfree.slice(); p.kfree[0] += dx; p.kfree[1] += dy; } };
    KH.x += dx; KH.anchor += dx; KH.rodeX += dx; KH.rodeY += dy;
    if (KH.walkTo) KH.walkTo.x += dx;                                    // (where he was walking to on it)
    if (KH.hang) { KH.hang.hx += dx; const G = KH.hang.grips; if (G) for (const k in G) { G[k][0] += dx; G[k][1] += dy; } }   // (his hands hold on)
    if (KH.pose) go(KH.pose);
    if (KH.blend && KH.blend.from && KH.blend.from !== KH.pose) go(KH.blend.from);
    if (KH.rage) KH.rageShiftX = (KH.rageShiftX || 0) + dx;
    // a side pulled in, or the screen's edge, pushes him along
    const Q = KH.plat, keep = (x) => clamp(x, qlo(Q), Math.max(qlo(Q), qhi(Q)));
    if (KH.mode === 'free') KH.x = keep(KH.x);
    else if (KH.mode === 'clip') { const by = keep(KH.anchor) - KH.anchor; KH.anchor += by; KH.x += by; }
    else if (KH.hang) { const by = clamp(KH.hang.hx, Q.x0 + 4, Math.max(Q.x0 + 4, Q.x1 - 4)) - KH.hang.hx; if (by) { KH.hang.hx += by; const G = KH.hang.grips; if (G) for (const j in G) G[j][0] += by; } }
  }
  // main says this window went (closed, minimised), or fills the screen now: its ledges are no ledges from this moment
  function windowGone(hwnd, max) {
    const r0 = WD.rects.find((r) => r.hwnd === hwnd);
    if (!r0 || r0.max) return;
    MV.delete(hwnd);
    if (max) { r0.max = true; const E = edgesOf(max, kDip()); r0.x = E[0]; r0.y = E[1]; r0.w = E[2] - E[0]; r0.h = E[3] - E[1]; }   // (it still hides what is behind it)
    else WD.rects = WD.rects.filter((r) => r !== r0);
    WD.plats = WD.plats.filter((Q) => Q.hwnd !== hwnd);
    WD.walls = WD.walls.filter((w) => w.hwnd !== hwnd);
    WD.rooms.delete(hwnd);
    if (KH.plat && KH.plat.hwnd === hwnd) { KH.missT = KH.missT == null ? T : KH.missT; KH.missWhy = 'gone'; }
  }
  // is he on a window that is being moved just now?
  const inFlight = () => KH.mode === 'air' && !(KH.air && KH.air.ground);   // (landing, his feet are on the ledge already: it carries him, and he can lose it)
  const riding = () => { const m = KH.plat && KH.plat.hwnd && MV.get(KH.plat.hwnd); return !!m && T - m.moved < 0.3; };
  let aim = null;                                                        // the window a jump of his is meant for
  function moveWindows(t, dt) {
    KH.rodeX = KH.rodeY = 0;                                             // (how far a window carried him this frame: a move of the window's, not a jump of his)
    if (dt > 0 && dt < 0.02) frameGap += (dt - frameGap) * 0.1;
    const tf = t + (RIDE.lead != null ? RIDE.lead : clamp(frameGap, 0.006, 0.017));
    for (const Q of WD.plats) Q.dy = 0;
    const tgt = KH.leap ? KH.leap.Q : aim, tx0 = tgt ? (tgt.x0 + tgt.x1) / 2 : 0, ty0 = tgt ? tgt.y : 0;
    const own = KH.plat, oy0 = own ? own.y : 0;
    for (const [hwnd, m] of MV) {
      if (!WD.rects.some((r) => r.hwnd === hwnd)) { MV.delete(hwnd); continue; }
      const mine = KH.plat && KH.plat.hwnd === hwnd && KH.mode !== 'held' && !inFlight();
      let leapt = false;
      if (m.fresh) {
        m.fresh = false;
        const was = m.e;
        leapt = !!m.leapt;
        lineOf(m);
        if (m.leapt) {                                                   // it is somewhere else all of a sudden: he is left in the air where it was
          m.leapt = false; m.off = [0, 0, 0, 0];
          if (mine) loseFooting('gone');
        } else if (m.tf != null) { const p = ahead(m, m.tf); m.off = p.map((v, j) => was[j] - v); }   // from where it was drawn, onto the new line
      }
      const f = Math.exp(-dt / RIDE.melt);
      m.off = m.off.map((v) => v * f);
      const done = t - m.moved > 0.35;
      if (done) { m.off = [0, 0, 0, 0]; m.v = [0, 0, 0, 0]; }
      m.e = ahead(m, tf).map((v, j) => v + m.off[j]);
      m.tf = tf;
      placeWindow(hwnd, m.e);
      if (leapt) for (const Q of WD.plats) if (Q.hwnd === hwnd) Q.dy = 0;   // (it did not come up under him: it scoops nobody out of the air)
      if (mine && KH.plat.hwnd === hwnd) {
        const vx = Math.abs(m.v[0] - m.v[2]) < 60 ? m.v[0] : 0, vy = KH.plat.kind === 'room' ? m.v[3] : m.v[1], sp = Math.hypot(vx, vy);
        KH.wvx = vx; KH.wvy = vy;
        let stopped = 0; const F = m.fast;
        if (sp > 600) {                                                  // (the fastest of the last moment: on a quick screen the last look above 600 is already half braked, and he flew off half as far)
          if (F && sp < F.sp && t - F.top < 0.05) F.t = t; else m.fast = { t, top: t, sp, vx, vy };
        }
        else if (F && sp < 60) { if (t - F.t < 0.08) stopped = Math.hypot(F.vx, F.vy); m.fast = null; }   // from fast to nothing at once
        windowShake(sp, stopped, F ? F.vx : 0, F ? F.vy : 0);
      }
      if (done) MV.delete(hwnd);
    }
    if (!riding()) { KH.wvx = KH.wvy = 0; }
    swayStep(dt);
    // a jump he is crouching for, or in the middle of: the window he means has moved, so he aims again (or thinks better
    // of it); in the air he bends his way after it, as far as a jump can be bent
    const L = KH.leap;
    if (L && !L.Q) aim = null;                                           // (a hop out of a window's room is a jump at nothing)
    else if (L) {
      aim = L.Q;
      const mx = (L.Q.x0 + L.Q.x1) / 2 - tx0, my = L.Q.y - ty0, oy = own && own === KH.plat ? own.y - oy0 : 0;
      if (!WD.plats.includes(L.Q)) L.plan = null;
      else if (mx || my || oy) {
        const m = MV.get(L.Q.hwnd), v = m ? m.v : [0, 0, 0, 0];
        L.tx += mx;
        L.plan = leapPlan(KH.x, groundY(), clamp(L.tx + v[0] * 0.25, qlo(L.Q) + 2, qhi(L.Q) - 2), L.Q.y + (L.kind === 'catch' ? 46 : 0), L.kind);
      }
      if (!L.plan) { KH.leap = null; aim = null; KH.blend = KH.pose ? { from: KH.pose, t0: t, dur: 0.25 } : null; KH.react = { t0: t, dur: 0.9, face: 'curious' }; }
    } else if (aim) {
      const A = KH.air;
      if (KH.mode !== 'air' || !A || !A.leap) aim = null;
      else {
        const mx = (aim.x0 + aim.x1) / 2 - tx0;
        if (WD.plats.includes(aim)) { A.bend = clamp((A.bend || 0) + mx, -160, 160); if (Math.abs(aim.y - ty0) > 0.01) A.rose = true; if (A.rose && A.vy > 100) A.canCatch = true; }   // (it moved up or down: coming down past its corner, its edge will do as well)
        else { A.fall = true; A.leap = false; aim = null; }              // it went: he sees that he will not land on it
        if (A.bend || A.bendV) {                                         // (it picks up and lets go gently)
          A.bendV = approach(A.bendV || 0, clamp((A.bend || 0) * 9, -240, 240), 3600 * dt);
          const by = A.bendV * dt;
          A.bend = (A.bend || 0) - by; A.x += by; if (A.exact) A.x0 += by;
        }
      }
    }
    // the ledge that went from under him
    if (KH.missT != null) {
      if (KH.mode === 'held' || inFlight() || KH.nimbus || KH.plat === WD.floor) KH.missT = null;
      else if (KH.leap) { /* off he goes already */ }
      else if (KH.missWhy === 'gone') { if (t - KH.missT > 0.03) { KH.missT = null; loseFooting('gone'); } }
      else if (t - KH.missT > 0.45) hopOff(t);
    }
  }
  // his weight on it: a window pulled away under him leaves his head a beat behind, one that stops carries it on over,
  // and he rocks back upright; pushed up he is pressed down a little, dropped he stretches. His feet stay where they are
  // (drawn only, like his gaze: KH.pose stays plain)
  const SWAY = { a: 0, w: 0, s: 0, u: 0, vx: 0, vy: 0 };
  function swayStep(dt) {
    const Y = SWAY, on = (KH.mode === 'free' && !KH.nimbus) || KH.mode === 'clip', dvx = on ? KH.wvx - Y.vx : 0, dvy = on ? KH.wvy - Y.vy : 0;
    Y.vx = KH.wvx; Y.vy = KH.wvy;
    if (!on) { Y.a = Y.w = Y.s = Y.u = 0; return; }
    if (!dvx && !dvy && !Y.a && !Y.w && !Y.s && !Y.u) return;
    Y.w -= clamp(dvx, -400, 400) * 0.26; Y.u += clamp(dvy, -400, 400) * 0.0022;
    const n = Math.max(4, Math.ceil(dt * 240)), h = Math.min(dt, 0.1) / n;   // (a slow PC's long frames in full, too: cut at a thirtieth he swayed in slow motion there)
    for (let i = 0; i < n; i++) { Y.w += (-95 * Y.a - 9 * Y.w) * h; Y.a += Y.w * h; Y.u += (-190 * Y.s - 15 * Y.u) * h; Y.s += Y.u * h; }
    if (Math.abs(Y.a) > 10) { Y.a = Math.sign(Y.a) * 10; Y.w *= 0.5; }
    Y.s = clamp(Y.s, -0.07, 0.07);
    if (Math.abs(Y.a) < 0.02 && Math.abs(Y.w) < 0.2 && Math.abs(Y.s) < 0.0005 && Math.abs(Y.u) < 0.005) Y.a = Y.w = Y.s = Y.u = 0;
  }
  function swayPose(p) {
    if ((!SWAY.a && !SWAY.s) || KH.sink > 0.5 || (KH.mode !== 'free' && KH.mode !== 'clip')) return p;
    return Object.assign({}, p, { rot: (p.rot || 0) + SWAY.a, sy: p.sy * (1 + SWAY.s), sx: p.sx * (1 - SWAY.s * 0.6) });
  }
  // (review mode: the window under him moved, by hand)
  function onTrackedRect(tr, dt) {
    if (!tr) return;
    if (tr.gone) windowGone(tr.hwnd); else seeWindow(tr.hwnd, tr, T + dt);
  }

  // ---------------------------------------------------------------- poses (k2anim ports)
  function P(kw) { return Object.assign({}, BASE, { expr: 'rest', mouth: null, eyes: null, brow: null, hl: 'rest', hr: 'rest', kfree: null, props: [] }, kw); }
  const armZ = (yaw) => { const s = sind(yaw); return s > 0.45 ? [1, 0] : s < -0.45 ? [0, 1] : [0, 0]; };
  function stand(yaw = 0, x = 0, y = 0) {
    const c = cosd(yaw), s = sind(yaw);
    const p = P({ x, y, yaw });
    p.flx = -4 * c; p.frx = 4 * c; p.fly = p.fry = 0;
    if (Math.abs(s) > 0.3) { p.flx += 1.2 * s; p.frx -= 1.2 * s; }
    p.hlx = -8.4 * c + 0.8 * s; p.hrx = 8.4 * c + 0.8 * s;
    p.hly = p.hry = -4.1;
    [p.zl, p.zr] = armZ(yaw);
    return p;
  }
  function breathe(p, t, amt = 1, rate = 2.4) {
    const w = 2 * Math.PI / rate;
    p.bdy += 0.35 * amt * Math.sin(w * t);
    p.hdy += 0.25 * amt * Math.sin(w * (t - 0.18));
    p.hly += 0.3 * amt * Math.sin(w * (t - 0.1));
    p.hry += 0.3 * amt * Math.sin(w * (t - 0.1));
  }
  // his walk above the feet (they are planted by stepFeet): the rise and fall, the swinging arms, the waddle when he
  // faces us. ph = where he is in the stride (his left foot lands at 0, the right at 0.5), k = 0 walking .. 1 running
  function gait(p, ph, yaw, k, w) {
    const s = sind(yaw), side = Math.abs(s), dirx = s >= 0 ? 1 : -1, c2 = cosd(yaw) ** 2;
    // walking he is highest over the standing leg; running, between two steps with both feet off the ground
    p.y -= w * lerp(0.9, 2.4, k) * (0.5 + 0.5 * Math.cos(4 * Math.PI * (ph - lerp(0.3, 0.46, k))));
    const a = Math.cos(2 * Math.PI * ph), arm = lerp(2.6, 3.4, k) * w;   // each arm goes with the other side's leg
    p.hlx -= dirx * arm * a * side; p.hrx += dirx * arm * a * side;
    p.hly -= w * k * (1.5 + 2 * Math.max(0, -a) * side); p.hry -= w * k * (1.5 + 2 * Math.max(0, a) * side);
    p.hrot += w * dirx * 1.1 * side * Math.sin(4 * Math.PI * ph - 1.2);   // the head nods along with each step
    const sw = Math.sin(2 * Math.PI * ph) * c2 * w;
    p.x += 0.45 * sw; p.lean += 1.8 * sw;
    p.hly -= arm * 0.8 * Math.max(0, sw); p.hry -= arm * 0.8 * Math.max(0, -sw);
    p.hem = Math.max(p.hem, k * w);
  }
  function mixPose(a, b, w) {
    if (w >= 1) return b;
    if (w <= 0) return a;
    const q = Object.assign({}, w > 0.5 ? b : a);
    for (const k of NUMKEYS) {
      if (k === 'yaw') q.yaw = a.yaw + wrapd(b.yaw - a.yaw) * w;
      else q[k] = lerp(a[k], b[k], w);
    }
    return q;
  }
  // the pose he is melting out of. Thrown or falling (fly) it goes along with his flight from the first moment: held where he
  // left it, he stopped dead in the air and then had to catch himself up, the worse the faster he was thrown
  function blendFrom(B) {
    const A = KH.air;
    if (B.fly && KH.mode === 'air' && A && A.sx != null) { B.dx = A.x - A.sx; B.dy = A.y - A.sy; }
    if (!B.dx && !B.dy) return B.from;
    const q = Object.assign({}, B.from, { x: B.from.x + B.dx, y: B.from.y + B.dy });
    if (q.kfree) { q.kfree = q.kfree.slice(); q.kfree[0] += B.dx; q.kfree[1] += B.dy; }
    return q;
  }
  function mirrorPose(p, cx) {
    const q = Object.assign({}, p);
    q.x = 2 * cx - p.x; q.pvx = -p.pvx; q.rot = -p.rot; q.yaw = -p.yaw; q.lean = -p.lean;
    q.hrot = -p.hrot; q.hdx = -p.hdx; q.kdx = -p.kdx; q.krot = -p.krot; q.look = -p.look;
    q.hlx = -p.hrx; q.hly = p.hry; q.hrx = -p.hlx; q.hry = p.hly; q.hla = -p.hra; q.hra = -p.hla;
    q.zl = p.zr; q.zr = p.zl; q.zhl = p.zhr; q.zhr = p.zhl; q.hl = p.hr; q.hr = p.hl;
    q.flx = -p.frx; q.fly = p.fry; q.frx = -p.flx; q.fry = p.fly; q.fla = -p.fra; q.fra = -p.fla;
    if (Array.isArray(p.eyes)) q.eyes = [p.eyes[1], p.eyes[0]];
    if (p.kfree) { const k = p.kfree.slice(); k[0] = 2 * cx - k[0]; k[2] = -k[2]; k[3] = -k[3]; if (k.length > 4) k[4] = -k[4]; q.kfree = k; }
    if (p.props && p.props.length) q.props = p.props.map(([n, hold, home]) => [n, hold ? (hold === 'l' ? 'r' : 'l') : hold, home ? [2 * cx - home[0], home[1]] : home]);
    return q;
  }
  // ---------------------------------------------------------------- the cursor
  const mouse = { x: -999, y: -999, in: false, ld: false, rd: false, hist: [], moveT: -9, stillSince: 0 };

  // ---------------------------------------------------------------- sound (quiet: he lives beside your work)
  const AUD = { ctx: null, master: null, buf: {}, peak: {} };
  function audioInit() {
    if (AUD.ctx) { if (AUD.ctx.state === 'suspended') AUD.ctx.resume(); return; }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC || REVIEW) return;
    AUD.ctx = new AC();
    AUD.master = AUD.ctx.createGain();
    AUD.master.gain.value = 0.32;
    AUD.master.connect(AUD.ctx.destination);
    for (const [kind, [peak, b64]] of Object.entries(D.sounds)) {
      const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      AUD.peak[kind] = peak;
      AUD.ctx.decodeAudioData(bin.buffer).then((b) => { AUD.buf[kind] = b; }).catch(() => {});
    }
    const o = AUD.ctx.createOscillator(), lfo = AUD.ctx.createOscillator(), lg = AUD.ctx.createGain(), wg = AUD.ctx.createGain();
    o.type = 'triangle'; o.frequency.value = 600;
    lfo.frequency.value = 6.5; lg.gain.value = 9;
    lfo.connect(lg); lg.connect(o.frequency);
    wg.gain.value = 0;
    o.connect(wg); wg.connect(AUD.master);
    o.start(); lfo.start();
    AUD.wo = o; AUD.wg = wg;
    const nb = AUD.ctx.createBuffer(1, AUD.ctx.sampleRate * 2, AUD.ctx.sampleRate);
    const ch = nb.getChannelData(0);
    for (let i = 0; i < ch.length; i++) ch[i] = Math.random() * 2 - 1;
    AUD.noise = nb;
    const rs = AUD.ctx.createBufferSource(), rf = AUD.ctx.createBiquadFilter(), rgn = AUD.ctx.createGain();
    rs.buffer = nb; rs.loop = true; rf.type = 'lowpass'; rf.frequency.value = 520; rf.Q.value = 0.8; rgn.gain.value = 0;
    rs.connect(rf); rf.connect(rgn); rgn.connect(AUD.master); rs.start();
    AUD.roarG = rgn; AUD.roarF = rf;
  }
  function whistle(level, pitch, loud = 0.05) {
    if (!AUD.wg) return;
    const now = AUD.ctx.currentTime;
    AUD.wg.gain.setTargetAtTime(S.sound ? clamp(level) * loud : 0, now, 0.06);
    AUD.wo.frequency.setTargetAtTime(clamp(pitch, 260, 2600), now, 0.05);
  }
  // where a sound goes: the speakers, or, in a review film (no live sound there), the film's list of sounds, which
  // filmSound plays into the film's own sound track afterwards (AUD.out)
  function sndOut() {
    if (AUD.out) return AUD.out;
    return S.sound && AUD.ctx ? { ac: AUD.ctx, dest: AUD.master, at: AUD.ctx.currentTime } : null;
  }
  const sndRec = (...a) => { if (!AUD.rec) return false; AUD.rec.push([T, ...a]); return true; };
  function sfx(kind, gain = 1) {
    if (sndRec('sfx', kind, gain)) return;
    const o = sndOut();
    if (!o || !AUD.buf[kind]) return;
    const src = o.ac.createBufferSource();
    src.buffer = AUD.buf[kind];
    const g2 = o.ac.createGain();
    g2.gain.value = Math.min(1.6, gain * Math.min(1, AUD.peak[kind] || 1) / 0.9);
    src.playbackRate.value = 1 + (Math.random() - 0.5) * 0.06;
    src.connect(g2); g2.connect(o.dest);
    src.start(o.at);
  }

  // ---------------------------------------------------------------- particles
  let parts = [];
  const SMALL = {};
  const circ = R.memo((r) => {
    const n = Math.ceil(r) * 2 + 1;
    const s = new R.Spr(n, n, n / 2, n / 2);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) if (Math.hypot(i + 0.5 - n / 2, j + 0.5 - n / 2) <= r) s.a[j * n + i] = R.IDX.V;
    return s;
  });
  const PX = {};
  const pxSpr = (k, n = 1) => PX[k + n] || (PX[k + n] = R.sprite(Array(n).fill(k.repeat(n))));
  const SMOKE_LUT = () => lutFor({ V: [116, 106, 100] });
  const STEAM_LUT = () => lutFor({ V: [250, 250, 248] });
  const DUST_LUT = () => lutFor({ V: [214, 206, 196] });
  function puff(x, y, n = 6, spread = 1) {
    for (let k = 0; k < n; k++) {
      const side = k % 2 ? 1 : -1;
      parts.push({ kind: 'dust', t0: T, x: x + side * (2 + Math.random() * 4), y: y - 0.5, vx: side * (8 + Math.random() * 10) * spread, vy: -(3 + Math.random() * 5), life: 0.35 + Math.random() * 0.25, size: 1.6 + Math.random() * 1.2 });
    }
  }
  function floaty(kind, x, y, n = 3) {
    for (let k = 0; k < n; k++) parts.push({ kind, t0: T + k * 0.12, x: x + (Math.random() - 0.5) * 14, y: y - Math.random() * 6, vx: (Math.random() - 0.5) * 6, vy: -10 - Math.random() * 6, life: 1.1 });
  }
  function particleItems(t) {
    const out = [];
    parts = parts.filter((q) => t - q.t0 <= q.life);
    for (const q of parts) {
      const age = t - q.t0;
      if (age < 0) continue;
      const f = age / q.life;
      const x = q.x + q.vx * age;
      let y = q.y + q.vy * age;
      if (q.kind === 'dust') { y += 6 * age * age; out.push({ spr: circ(Math.round((q.size * (1 - f) + 0.4) * 2) / 2), M: KM.T(x, y), L: DUST_LUT() }); }
      else if (q.kind === 'heart') out.push({ spr: SMALL.heart, M: KM.T(x + 1.5 * Math.sin(age * 9), y) });
      else if (q.kind === 'sweatfly') out.push({ spr: SMALL.sweat, M: KM.T(Math.round(x), Math.round(y + 70 * age * age)), alpha: 1 - ss((f - 0.6) / 0.4) });
      else if (q.kind === 'star') out.push({ spr: SMALL.star, M: KM.T(x, y) });
      else if (q.kind === 'spark') out.push({ spr: f < 0.55 ? SMALL.spark : SMALL.spark_s, M: KM.T(x, y) });
      else if (q.kind === 'note') out.push({ spr: SMALL.note, M: KM.T(x + 1.2 * Math.sin(age * 7), y) });
      else if (q.kind === 'zed') { const s = 0.6 + 0.6 * f; out.push({ spr: SMALL.zed, M: KM.mul(KM.T(x + 2 * Math.sin(age * 3), y), KM.S(s, s)), alpha: 1 - f * f }); }
      else if (q.kind === 'qmark' || q.kind === 'excl') out.push({ spr: SMALL[q.kind], M: KM.T(x, q.y - 3 * ss(age / 0.2)), alpha: 1 - ss((age - q.life + 0.25) / 0.25) });
      else if (q.kind === 'ember') out.push({ spr: pxSpr(q.c), M: KM.T(Math.round(x + 1.5 * Math.sin(age * 9 + q.ph)), Math.round(y - 20 * age * age)) });
      else if (q.kind === 'rock') out.push({ spr: pxSpr(q.c, 2), M: KM.T(Math.round(x), Math.round(Math.min(q.floor - 1, y + 160 * age * age))) });
      else if (q.kind === 'smoke') {
        const r = q.size * (0.7 + 1.6 * f);
        out.push({ spr: circ(Math.max(0.5, Math.round(r * 2) / 2)), M: KM.T(x + 2 * Math.sin(age * 3 + q.ph), y), L: SMOKE_LUT(), alpha: 0.55 * (1 - f) });
      } else if (q.kind === 'steam') {
        const r = q.size * (0.6 + 1.5 * f);
        out.push({ spr: circ(Math.max(0.5, Math.round(r * 2) / 2)), M: KM.T(x, y - 14 * age * age), L: STEAM_LUT(), alpha: 0.85 * (1 - f) });
      }
    }
    return out;
  }
  // a little ? or ! over his head
  function mark(kind, dur = 1.0) {
    const top = KH.pose ? KM.ap(R.rootMatrix(R.full(KH.pose)), 0, -60) : [KH.x, groundY() - 60];
    parts = parts.filter((q) => q.kind !== 'qmark' && q.kind !== 'excl');
    parts.push({ kind, t0: T, x: top[0] + 4, y: top[1], vx: 0, vy: 0, life: dur });
  }

  // ---------------------------------------------------------------- clips (the library moves)
  let T = 0;
  // moves that read well on a ledge: no set pieces (bench, bar, wall, box), not flying off across the screen
  const DESK_MOVES = ['wave-bow', 'hand-signs', 'presenter', 'think-idea', 'attitude', 'kumma-tip', 'kumma-off', 'joy-wonder', 'pride-love',
    'playful', 'talk-look', 'groove-loop', 'dance-loop', 'shuffle-loop', 'disco-loop', 'robot-loop', 'silly-loop', 'balance', 'squash-pop',
    'celebrate', 'power-up', 'hero-stance', 'reading', 'football', 'wizard', 'chef', 'pirate', 'cyber-guardian', 'breakdance', 'sit-poses',
    'lie-back', 'turnaround', 'annoyed-happy', 'surprise', 'cartwheel-flip', 'roll-recover', 'leap-tuck', 'space',
    // the game's set pieces and flights too; the
    // feelings (sad-cry, angry-calm, scared) and peek-sneak's door are only played from the tray's Moves menu
    'bench-sit', 'bar-hang', 'push-pull', 'detective', 'dash-brake', 'hero-flight', 'cape-hero', 'ninja'];
  const SLEEPY_MOVES = ['sleepy', 'lie-back', 'reading', 'sit-poses'];
  // the anchor range on platform Q where clip c fits (its extent, mirrored or not), or null
  function clipRange(c, Q, mirror) {
    let b0 = c.bbox[0] - c.x0, b1 = c.bbox[1] - c.x0;
    if (mirror) [b0, b1] = [-b1, -b0];
    const lo = Q.x0 + 3 - b0, hi = Q.x1 - 3 - b1;
    if (lo > hi) return null;
    if (Q.y + c.bbox[2] < (Q.kind === 'room' ? Q.top : 2)) return null;  // would go off the top of the screen (or out of his room)
    return [lo, hi];
  }
  function playMove(key, opts = {}) {
    const c = CLIPS[key];
    if (c && NBX && NBX.active() && !NBX.lifted() && NBX.state.phase !== 'leave') cloudOff(T);   // (still waiting for his cloud: it goes without him)
    if (c && NBX && NBX.active()) { NBX.leave(key); return true; }      // off the Nimbus first, then the move
    KH.nimbus = false;
    if (!c || KH.mode !== 'free' || KH.rage) return false;
    const Q = KH.plat || WD.floor;
    let mirror = opts.mirror != null ? opts.mirror : Math.random() < 0.5;
    const walk = (m) => { const rg = clipRange(c, Q, m); return rg ? Math.abs(clamp(KH.x, rg[0], rg[1]) - KH.x) : 1e9; };
    if (walk(mirror) > (opts.mirror != null ? 1e8 : walk(!mirror) + 40)) mirror = !mirror;   // the way round that fits (or needs far less walking)
    if (walk(mirror) > 1e8 || KH.leap || KH.reach) return false;
    KH.sit = null; KH.peek = null; KH.walkTo = null; KH.bit = null;
    KH.next = { c, mirror, dur: opts.dur, hwnd: Q.hwnd, kind: Q.kind, name: Q.name, t0: T, tries: 0, walk: null };
    moveStep(T);
    return true;
  }
  // the move he is about to do (KH.next): he walks to where it fits, stops, stands on both feet facing the way it begins,
  // and only then starts. (Started mid-stride, or straight off a seat, he jumped into its first frame. And the ledges are
  // made anew four times a second, so the one he set off from is known by its window, not by its object.)
  function moveStep(t) {
    const N = KH.next;
    if (!N) return;
    if (N.job && !(HANDS.work && HANDS.lastWork === N.job)) { if (KH.walkTo === N.walk) KH.walkTo = null; KH.next = null; return; }   // (the job is done before he got to it)
    const Q = KH.plat || WD.floor;
    if (KH.mode !== 'free' || KH.rage || KH.nimbus || KH.gone || KH.sit || KH.peek || KH.leap || KH.reach || hatOn() || (KH.walkTo && KH.walkTo !== N.walk)
      || Q.hwnd !== N.hwnd || Q.name !== N.name || (Q.kind === 'room') !== (N.kind === 'room') || t - N.t0 > 25) { KH.next = null; return; }   // something else came up
    BR.next = Math.max(BR.next, t + 1);                                  // (no other plan till it has begun)
    if (KH.walkTo) return;                                               // on his way
    const rg = clipRange(N.c, Q, N.mirror);
    if (!rg) { KH.next = null; return; }                                  // (his ledge got too small for it)
    const want = clamp(KH.x, rg[0], rg[1]);
    if (Math.abs(want - KH.x) > 2) {
      if (++N.tries > 3) KH.next = null;
      else KH.walkTo = N.walk = { x: want, speed: Math.abs(want - KH.x) > 110 ? 32 : 15, then: null };
      return;
    }
    const y0 = wrapd(typeof N.c.nums.yaw === 'number' ? N.c.nums.yaw : N.c.nums.yaw[0]) * (N.mirror ? -1 : 1);
    KH.yawTarget = y0; KH.faceUsAt = Math.max(KH.faceUsAt, t + 0.1);
    if (KH.speed > 0.3 || KH.sitW > 0 || KH.sink > 0.01 || KH.jump || t - KH.landT < 0.4 || Math.abs(wrapd(KH.yaw - y0)) > 14) return;
    KH.next = null;
    startClip(N.c, KH.x, N.mirror, N.dur);
  }
  // how long a change of pose takes: a small one a fifth of a second, hands coming down from over his head half a second
  function blendDur(a, b) {
    let d = Math.max(Math.abs(wrapd(a.yaw - b.yaw)) / 7, Math.abs(wrapd(a.rot - b.rot)) / 6, Math.abs(a.lean - b.lean) / 2);
    for (const k of ['hl', 'hr', 'fl', 'fr', '']) d = Math.max(d, Math.hypot(a[k + 'x'] - b[k + 'x'], a[k + 'y'] - b[k + 'y']));
    return clamp(0.2 + d / 70, 0.22, 0.5);
  }
  // a dance stops on a beat where he is nearly standing anyway, not wherever the seconds run out
  function loopEnd(c, want) {
    if (!c.still) {
      const s = stand(0, 0, 0), at = (k, i) => { const a = c.nums[k]; return typeof a === 'number' ? a : a[i % c.n]; };
      c.still = Array.from({ length: c.n }, (_, i) => {
        let v = Math.abs(wrapd(at('yaw', i))) / 6 + Math.abs(at('y', i)) + Math.abs(at('lean', i)) / 2 + Math.abs(at('rot', i)) / 4;
        for (const k of ['hlx', 'hly', 'hrx', 'hry', 'flx', 'fly', 'frx', 'fry']) v += Math.abs(at(k, i) - s[k]) * 0.5 + Math.abs(at(k, i + 1) - at(k, i)) * 6;
        return v;
      });
    }
    const F = D.fps, lo = Math.round((want - 1.2) * F), hi = Math.round((want + 1.2) * F);
    let best = lo;
    for (let i = lo; i <= hi; i++) if (c.still[i % c.n] < c.still[best % c.n]) best = i;
    return best / F;
  }
  function startClip(c, anchor, mirror, dur) {
    const p0 = KH.pose;
    KH.mode = 'clip'; KH.clip = c; KH.clipT = 0; KH.clipPrev = -1e-6; KH.anchor = anchor; KH.clipMirror = !!mirror; KH.clipV = [0, 0];
    KH.clipUntil = c.loop ? loopEnd(c, dur || rnd(6, 10)) : c.dur;
    KH.walkTo = null; KH.jump = null; KH.idleSince = T; KH.next = null;
    KH.speed = 0; KH.sitW = 0;                                           // (left over, he slid off or sat down again after the move)
    KH.blend = p0 ? { from: p0, t0: T, dur: blendDur(p0, clipRoomPose(c, 0)) } : null;
    propsPuff(c, 0);
  }
  // where he is in the middle of a move: over which spot, how far off his ledge, how he is turned
  function clipPlace() {
    const q = R.full(KH.pose), m = KM.ap(R.rootMatrix(q), 0, -20);
    return { x: m[0], y: m[1] + 20, up: groundY() - lowest(KH.pose, FOOT_PTS.concat(KUMMA_PTS)), rot: wrapd(q.rot) };
  }
  function endClip(toFree = true) {
    const c = KH.clip;
    if (!c) return;
    propsLeave(); kummaHome();
    if (toFree && KH.pose) {
      const at = clipPlace(), Q = KH.plat || WD.floor;
      if (at.up > 9 || Math.abs(at.rot) > 40) { clipFall(at); return; }   // cut short up in the air: he falls from there
      KH.x = clamp(at.x, qlo(Q), qhi(Q));                                // right where the move left him
      KH.yaw = wrapd(KH.pose.yaw);
      KH.yawTarget = 0; KH.speed = 0;
      KH.blend = { from: KH.pose, t0: T, dur: blendDur(KH.pose, stand(0, KH.x, Q.y)) };
      BR.next = Math.max(BR.next, T + rnd(1.2, 3));                      // (a moment to himself before the next idea)
    }
    KH.mode = 'free'; KH.clip = null; KH.idleSince = T;
  }
  // a move cut short while he is off his feet (on the bar, in a flip, flying), or his ledge gone from under it: he falls
  // from right there, still going the way he was going, his arms and legs from where they were
  function clipFall(at, o) {
    propsLeave(); kummaHome();
    const p = KH.pose, v = KH.clipV || [0, 0], gy = groundY();
    KH.clip = null;
    startAir(Object.assign({ x: at.x, y: Math.min(at.y, gy - 0.01), rot: at.rot, vx: clamp(v[0] * 0.6, -240, 240), vy: clamp(v[1] * 0.6, -160, 200), self: true, fall: true, canCatch: true }, o));
    limbsFrom(p);
    KH.blend = { from: p, t0: T, dur: 0.16, fly: true };
  }
  // a move cut short with his kumma up in the air (tossed, spinning on a finger): it flies back onto his head
  function kummaHome() {
    if (!KH.pose || !KH.pose.kfree) return;
    KH.kback = { k: KH.pose.kfree.slice(), t0: T };
    KH.pose = Object.assign({}, KH.pose, { kfree: null });
  }
  function kummaBack(p, t) {
    const B = KH.kback, f = (t - B.t0) / 0.3;
    if (f >= 1 || p.kfree) { if (!p.kfree) sfx('tick', 0.25); KH.kback = null; return p; }
    const q = R.full(p), M0 = R.mm(R.rootMatrix(q), R.headMatrix(q), KM.T(q.kdx, q.kdy - 13), KM.R(q.krot)), w = ss(f);
    const yaw = p.yaw + (p.hyaw || 0), tilt = kummaTiltFor(yaw), rot = Math.atan2(M0[1], M0[0]) * 180 / Math.PI;
    return Object.assign({}, p, { kfree: [lerp(B.k[0], M0[4], w), lerp(B.k[1], M0[5], w) - 7 * Math.sin(Math.PI * f), B.k[2] + wrapd(rot - B.k[2]) * w, B.k[3] + wrapd(yaw - B.k[3]) * w, lerp(B.k.length > 4 ? B.k[4] : kummaTiltFor(B.k[3]), tilt, w)] });
  }
  function clipRoomPose(c, t) {
    let q = clipPose(c, t);
    const dx = KH.anchor - c.x0, fy = groundY();
    q.x += dx; q.y += fy;
    if (q.kfree) { q.kfree = q.kfree.slice(); q.kfree[0] += dx; q.kfree[1] += fy; }
    if (q.props && q.props.length) q.props = q.props.map(([n, h, home]) => [n, h, home ? [home[0] + dx, home[1] + fy] : home]);
    if (KH.clipMirror) q = mirrorPose(q, KH.anchor);
    q.rot = wrapd(q.rot);                                                // (a move that ends a whole turn round is upright: he used to spin all the way back)
    return q;
  }
  function clipExtras(c, t) {
    const i = c.loop ? R.pyMod(Math.round(t * D.fps), c.n) : clamp(Math.round(t * D.fps), 0, c.n - 1);
    const fr = c.frames[i];
    const dx = KH.anchor - c.x0, fy = groundY();
    let base = KM.T(dx, fy);
    if (KH.clipMirror) base = KM.mul(KM.mul(KM.T(KH.anchor, 0), KM.S(-1, 1)), KM.mul(KM.T(-KH.anchor, 0), base));
    const out = {};
    for (const k in fr) {
      const s = propsAt(c, k, i, t);
      if (s < 0.02) continue;
      out[k] = fr[k].map((it) => ({ spr: EXSPR[it[0]], M: KM.mul(base, it.slice(1)) }));
      if (s !== 1) out[k] = propsScale(out[k], s, k);
    }
    return out;
  }
  // his set pieces and costumes come and go like things do in a cartoon: they pop up out of the ledge, or onto him, and
  // drop away again at the end, instead of being there from one frame to the next
  const PROP_IN = 0.24, PROP_OUT = 0.18, PROP_LAYERS = new Set(['setB', 'setF', 'back', 'mid', 'front']);
  function propsAt(c, layer, i, t) {                                     // how much of a layer is there at frame i: 0 .. 1 (a little over as it pops)
    let a, b;
    if (PROP_LAYERS.has(layer)) {
      const runs = c.runs || (c.runs = {});
      if (!runs[layer]) {                                                 // the stretches of the move that have it
        const r = runs[layer] = [];
        c.frames.forEach((f, j) => { if (!(f[layer] || []).length) return; const l = r[r.length - 1]; if (l && l[1] === j - 1) l[1] = j; else r.push([j, j]); });
      }
      const run = runs[layer].find((r) => i >= r[0] && i <= r[1]);
      if (!run) return 1;
      a = t - run[0] / D.fps; b = (run[1] + 1) / D.fps - t;
    } else { a = KH.clipT; b = KH.clipUntil - KH.clipT; }                 // (stars and notes: only where the whole move starts and ends)
    const x = a / PROP_IN;
    return x < 0.7 ? 1.12 * ss(x / 0.7) : x < 1 ? 1.12 - 0.12 * ss((x - 0.7) / 0.3) : b < PROP_OUT ? ss(b / PROP_OUT) : 1;
  }
  function propsScale(items, s, layer) {
    const set = layer === 'setB' || layer === 'setF', gy = groundY();
    return items.map((it) => {
      const [cx, cy] = KM.ap(it.M, it.spr.w / 2 - it.spr.ox, it.spr.h / 2 - it.spr.oy), foot = cy + it.spr.h / 2;
      const [px, py, sx, sy] = !set ? [cx, cy, s, s] : foot > gy - 4 && it.spr.h > 10 ? [cx, foot, 0.6 + 0.4 * s, s] : [cx, cy, s, it.spr.h > 10 ? s : 1];   // a set grows up from its foot, a bar out from its middle
      return Object.assign({}, it, { M: KM.mul(KM.mul(KM.mul(KM.T(px, py), KM.S(sx, sy)), KM.T(-px, -py)), it.M) });
    });
  }
  function propsPuff(c, i) {                                             // a little puff as they come or go
    const fr = c.frames[i] || {}, gy = groundY(), m = KH.clipMirror ? -1 : 1, x = (v) => KH.anchor + (v - c.x0) * m;
    for (const it of (fr.setB || []).concat(fr.setF || [])) { const s = EXSPR[it[0]]; if (s.h > 10) puff(x(it[5] + s.w / 2 - s.ox), gy, 6, 1.5); }
    if ((fr.back || []).length + (fr.mid || []).length === 0) return;
    const p = clipRoomPose(c, i / D.fps);
    for (let j = 0; j < 9; j++) { const a = j / 9 * Math.PI * 2; parts.push({ kind: 'steam', t0: T, x: p.x + Math.cos(a) * 6, y: p.y - 9 + Math.sin(a) * 5, vx: Math.cos(a) * 34, vy: Math.sin(a) * 20 - 4, life: 0.28 + Math.random() * 0.14, size: 1.5 + Math.random() }); }
    sfx('pop', 0.16);
  }
  function propsLeave() {                                                // a move cut short: what he had shrinks away where it was
    if (KH.clip && KH.exNow && Object.keys(KH.exNow).length) KH.exOut = { ex: KH.exNow, t0: T };
    KH.exNow = null;
  }
  function propsOut(t) {
    const O = KH.exOut;
    if (!O) return null;
    const s = 1 - ss((t - O.t0) / PROP_OUT), ex = {};
    if (s < 0.02) { KH.exOut = null; return null; }
    for (const k in O.ex) ex[k] = propsScale(O.ex[k], s, k);
    return ex;
  }

  // ---------------------------------------------------------------- the free pose: standing, walking, sitting, peeking
  function idleYaw(t) {
    if (KH.after && KH.after.kind === 'grumpy' && KH.after.turn != null) return KH.after.turn;
    if (KH.lookYaw && t < KH.lookYaw.until) return KH.lookYaw.yaw;
    if (KH.lookAt && t < KH.lookAt.until && !KH.sit) return clamp((KH.lookAt.x - KH.x) * 0.12, -20, 20);
    // a little toward the cursor (he still faces us), and lazily: only his head follows every move. His body comes round
    // when you have stayed to one side of him a moment, in one small turn, and back when he has lost interest
    const dx = mouse.x - KH.x, L = KH.lazy;
    const want = !mouse.in || KH.sit || KH.sink > 4 || Math.abs(dx) > 420 || t - mouse.moveT > 8 ? 0 : clamp(dx * 0.1, -18, 18);
    if (t - L.seen > 0.2) { L.yaw = L.to = clamp(KH.yaw, -18, 18); L.t = t; }   // (he was doing something else)
    if (Math.abs(want - L.to) < 7) L.t = t;
    else if (t - L.t > 0.35) { L.to = want; L.t = t; }
    L.yaw = approach(L.yaw, L.to, 80 * clamp(t - L.seen, 0, 0.1));
    L.seen = t;
    return L.yaw;
  }

  // ---------------------------------------------------------------- his gaze: his head follows the cursor anywhere on the screen
  // In every direction (right, left, up, down, the corners), his head turns the way the cursor goes.
  // The rig turns the head with the body, so the head's own turn (hyaw) and nod (hpitch) are drawn by swapping the head
  // and kumma pictures in khalfanItems. Up and down: his eyes, the head's height, the kumma's tilt (more of its top when
  // he looks down); in a corner the head also rolls a little toward the cursor. A spring moves it, so it lags and settles.
  const GZ = { yaw: 0, vyaw: 0, up: 0, vup: 0, w: 0, moving: false };
  const GAZE_EYES = new Set(['rest', 'neutral', 'curious', 'sneaky', 'determined', 'focus', 'thinking', 'intrigued', 'wonder']);
  function gazeWeight(t) {
    if (KH.gone || KH.rage || KH.emote || KH.nimbus) return 0;
    if (KH.mode === 'clip') return 0;                                    // a move has its own head
    if (KH.mode === 'held') return KH.held && KH.held.ride ? 0 : 0.6;   // held: he looks up at your hand
    if (KH.mode === 'air') return 0.35;
    if (KH.mode === 'hang') return KH.hang && KH.hang.rear ? 0 : 0.9;
    if (KH.mode === 'wall') return 0.55;
    if (KH.sit && KH.sit.sleep) return 0;
    if (KH.reach || KH.leap || t < KH.dizzyUntil || KH.coffee) return 0;
    if (KH.lookAt && t < KH.lookAt.until) return 1;                      // his eyes are on something he noticed
    if (KH.lookYaw && KH.lookYaw.only && t < KH.lookYaw.until) return 0;
    if (KH.bit && KH.bit.want.eyes) return 0;
    let w = 1 - 0.55 * clamp(KH.speed / 20);                            // walking: mostly where he goes
    if (KH.react) w *= 0.4;                                              // a reaction's face wins while it runs
    return w;
  }
  function gazeStep(p, t, dt) {
    const GR = KH.gazeRect;                                            // the paper he is thinking over with you (KhalfanHands)
    const onPaper = GR && mouse.in && mouse.x >= GR.x && mouse.x <= GR.x + GR.w && mouse.y >= GR.y && mouse.y <= GR.y + GR.h;
    const LA = !GR && KH.lookAt && t < KH.lookAt.until ? KH.lookAt : null;   // (something he noticed: see lookAt)
    const fresh = !!GR || !!LA || (mouse.in && t - mouse.moveT < 8);   // a cursor left still a while: he loses interest
    GZ.w = approach(GZ.w, fresh ? (GR ? 1 : gazeWeight(t)) : 0, dt / 0.35);
    let ty = 0, tu = 0;
    if (fresh) {
      const hp = KM.ap(R.rootMatrix(R.full(p)), 0, -34);              // his eyes
      const gx = LA ? LA.x : GR && !onPaper ? GR.x + GR.w / 2 : mouse.x, gy = LA ? LA.y : GR && !onPaper ? GR.y + GR.h * 0.55 : mouse.y;   // on the paper: what you point at
      const dx = gx - hp[0], dy = gy - hp[1], d = Math.hypot(dx, dy);
      const reach = clamp((d - 6) / 30);                               // right on his face: he looks straight out at you
      ty = 44 * Math.tanh(dx / 55) * reach;
      tu = clamp(-dy / Math.max(d, 1) * 1.35, -1, 1) * reach;
    }
    const sub = Math.max(1, Math.ceil(dt * 120)), h = dt / sub;
    for (let i = 0; i < sub; i++) {
      GZ.vyaw += ((ty - GZ.yaw) * 260 - GZ.vyaw * 26) * h; GZ.yaw += GZ.vyaw * h;
      GZ.vup += ((tu - GZ.up) * 260 - GZ.vup * 26) * h; GZ.up += GZ.vup * h;
    }
    GZ.moving = GZ.w > 0.02 && (Math.abs(GZ.vyaw) > 6 || Math.abs(GZ.vup) > 0.1 || Math.abs(ty - GZ.yaw) > 1.5 || Math.abs(tu - GZ.up) > 0.03);
    const w = ss(GZ.w);
    if (w < 0.01) return p;
    const q = Object.assign({}, p);
    const off = clamp(GZ.yaw - p.yaw, -42, 42) * w + (p.hyaw || 0) * (1 - w);
    q.hyaw = Math.round(off / 2) * 2;                                    // in 2° steps: fewer head pictures to make
    const up = GZ.up * w;
    q.hpitch = up;
    q.hdy -= 1.3 * up;
    q.hrot += 7 * clamp(GZ.yaw / 40, -1, 1) * up;                       // a corner: the head rolls toward it
    // his eyes: up, down, left, right. They change over late and change back later still, so they never flicker on the line
    const lid = Math.abs(up), lx = Math.abs(GZ.yaw);
    GZ.lid = lid > (GZ.lid ? 0.34 : 0.45) ? Math.sign(up) : 0; GZ.side = lx > (GZ.side ? 5 : 9) ? Math.sign(GZ.yaw) : 0;
    if (w > 0.5 && !KH.react && !q.eyes && GAZE_EYES.has(q.expr) && GZ.lid) q.eyes = GZ.lid > 0 ? 'lookup' : 'lookdown';
    const tot = p.yaw + off;
    if (w > 0.5 && Math.abs(cosd(tot)) > 0.8) q.look = GZ.side * Math.sign(cosd(tot));
    return q;
  }
  // the worn kumma's apparent tilt for a head yaw (the rig's kummaTilt, which it keeps to itself)
  function kummaTiltFor(yaw) {
    const K = R.K;
    yaw = R.wrap(yaw);
    if (yaw >= 0) return K.KTILT * cosd(yaw);
    const d = -yaw;
    if (d <= K.KL_TURN) return K.KTILT + (-K.KL_BACK - K.KTILT) * ss(d / K.KL_TURN);
    if (d <= 90) return -K.KL_BACK;
    return -K.KL_BACK + (K.KL_BACK - K.KTILT) * ss((d - 90) / 90);
  }
  // the head and the kumma, turned and nodded on their own (see the gaze above)
  function turnHead(items, p) {
    const hy = R.wrap(R.pyRound(p.yaw + (p.hyaw || 0)));
    const q = R.full(p);
    let eyes = q.eyes, mouth = q.mouth;
    if (q.blink > 0.5) eyes = 'closed'; else if (q.blink > 0.2) eyes = 'half';
    if (q.talk > 0) mouth = R.T.MOUTH_CYCLE[Math.trunc(q.talk * 9) % R.T.MOUTH_CYCLE.length];
    for (const it of items) {
      if (it.kind === 'head') { it.spr = R.head(hy, q.expr, mouth, eyes, Math.trunc(R.pyRound(q.look)), q.brow, 1, false, false, p.hatHair || null, q.kfree == null); it.yaw = hy; }
      else if (it.kind === 'kumma' && !it.free) {
        const tilt = R.pyRound(kummaTiltFor(hy));                        // (tilt is the kumma's worn angle, not a nod)
        it.spr = R.kumma(R.pyRound(hy), tilt); it.yaw = hy; it.tilt = tilt;
      }
    }
  }
  // ---------------------------------------------------------------- his footing: what carries over from frame to frame
  // The place of each foot (against his middle, so a window under him carries them along), where he is in his stride, and
  // the springs that give him weight. They step at a fixed rate inside, so 24, 60 and 120 frames a second move alike.
  const FT = { t: -9 };
  // a damped spring, s = [value, speed]: w how quick (rad/s), z how damped (1: no overshoot)
  function springTo(s, to, w, z, dt) {
    const n = Math.max(1, Math.round(dt * 240)), h = dt / n;
    for (let i = 0; i < n; i++) { s[1] += ((to - s[0]) * w * w - 2 * z * w * s[1]) * h; s[0] += s[1] * h; }
    return s[0];
  }
  function footing(t, dt) {
    if (t - FT.t > dt + 0.12 || t < FT.t) {                              // on his feet again after something else: a fresh stance
      Object.assign(FT, { yaw: [KH.yaw, 0], head: [KH.yaw, 0], lean: [0, 0], nod: [0, 0], dip: [0, 0], rise: null, faceT: -9, rc: KH.react, ry: 0, left: [0, 0], sway: [0, 0], arms: null, feet: null,
        ph: 0, going: false, short: false, top: 0, turning: false, side: 0, shiftAt: t + rnd(2, 5), fid: null, fidAt: t + rnd(5, 12),
        slp: KH.sit && KH.sit.sleep ? 1 : 0, dizzy: 0, cross: 0, hov: 0, grin: false });
      if (FT.br == null) FT.br = 0;
    }
    FT.t = t;
  }
  // his feet: a planted foot stays where it is while he passes over it, the other swings to where it will be wanted next.
  // Standing, a foot that is off its place (he turned, he stopped mid-stride) takes one small step there
  function stepFeet(p, t, dt, dx, dir, togo) {
    const s = KH.speed, k = clamp((s - 15) / 17), md = s > 0.5 || !dir ? KH.lastDir : dir;
    const stance = lerp(0.6, 0.42, k), stride = s < 15 ? lerp(5, 11, s / 15) : lerp(11, 22, k) + 4 * clamp((s - 32) / 12);
    const home = { l: p.flx, r: p.frx }, OFF = { l: 0, r: 0.5 };
    const F = FT.feet || (FT.feet = { l: { o: home.l, up: 0, g: null }, r: { o: home.r, up: 0, g: null } });
    const going = dir !== 0 || s > 5;
    if (going && s < 6 && (!FT.going || md !== FT.md)) {                // off he goes (or back the way he came): the foot behind steps first
      const back = F.l.g != null ? 'l' : F.r.g != null ? 'r' : (F.l.o - F.r.o) * md < 0 ? 'l' : 'r';
      FT.ph = 1 + stance + (F[back].g || 0) * (1 - stance) - OFF[back];
      F.l.done = F.r.done = false;
    }
    FT.going = going; FT.md = md;
    FT.ph = R.pyMod(FT.ph + Math.abs(dx) / stride, 1);
    const run = clamp(k * 3), rest = dir ? togo : s * s / 180;          // how far he still goes
    for (const key of ['l', 'r']) {
      const f = F[key], other = F[key === 'l' ? 'r' : 'l'], at = R.pyMod(FT.ph + OFF[key], 1);
      f.o -= dx;                                                        // it stays on its spot
      if (at < stance) f.done = false;
      if (f.g == null) {
        const err = Math.abs(f.o - home[key]);
        const lift = going ? (at >= stance && !f.done && (other.g == null || run > 0.3)) || (err > stance * stride / 2 + 2.5 && other.g == null)
          : other.g == null && err > 0.5 && err >= Math.abs(other.o - home[key === 'l' ? 'r' : 'l']) - 0.01;
        if (lift) { f.g = 0; f.to = null; f.h = going ? 0 : 1.2; }
      }
      f.up = 0; f.a = 0;
      if (f.g != null) {
        const g0 = ss(f.g);
        f.g = Math.min(1, f.g + (going ? Math.max(Math.abs(dx) / stride / (1 - stance), dt / 0.3) : dt / 0.17));
        const lead = Math.min((1 - f.g) * (1 - stance) * stride, rest), reach = going ? Math.min(stance * stride / 2, Math.max(0, rest - lead)) : 0;
        const to = home[key] + md * (reach + (going ? lead : 0)), most = 70 * dt * (1 - g0);
        f.to = f.to == null ? to : f.to - dx + clamp(to - f.to + dx, -most, most);   // (he may change his mind mid-step: the spot moves over a little, the foot never jumps)
        f.o += (f.to - f.o) * (g0 < 1 ? (ss(f.g) - g0) / (1 - g0) : 1);   // (g0 is 1 when the last step ended a hair short of the end: 0/0, and the foot was gone for good)
        f.a = going ? md * Math.abs(sind(KH.yaw)) * lerp(0.6, 1, k) * (24 * bump(f.g, 0, 0.6) - 12 * bump(f.g, 0.55, 1)) : 0;   // toes last off the floor, heel first on it
        const top = f.h || lerp(1.9, 3.6, k) * (0.6 + 0.4 * clamp(s / 10));
        f.up = top * Math.sin(Math.PI * f.g);
        if (f.g >= 1) { f.g = null; f.done = true; f.up = 0; f.a = 0; if (going && s > 3) sfx('step', s > 30 ? 0.22 : 0.14); }
      }
      p['f' + key + 'x'] = f.o; p['f' + key + 'y'] = -f.up; p['f' + key + 'a'] = f.a;
    }
  }
  // standing about he is never a statue: his weight goes from one leg to the other, and now and then a small thing a
  // child does while he waits: up on his toes and back, a tapping foot, a twist that swings his arms
  function idleLife(p, t, dt, moving) {
    const still = !moving && KH.speed === 0 && !KH.sit && KH.sitW === 0 && !KH.jump && !KH.leap && !KH.reach && !KH.react && !(KH.after && !KH.after.idle) && !KH.peek
      && KH.sink === 0 && !KH.nimbus && !KH.rage && !KH.angerStage && t >= KH.dizzyUntil && !hatOn() && !KH.gazeRect;
    if (!still) { FT.side = 0; if (FT.fid && !FT.fid.cut) FT.fid.cut = t; FT.shiftAt = Math.max(FT.shiftAt, t + 1.2); FT.fidAt = Math.max(FT.fidAt, t + 3); }
    else {
      if (t > FT.shiftAt) { FT.side = FT.side && Math.random() < 0.35 ? 0 : FT.side ? -FT.side : pick([-1, 1]); FT.shiftAt = t + rnd(3, 7); }
      if (!FT.fid && t > FT.fidAt) FT.fid = { t0: t, kind: pick(['toes', 'tap', 'twist']), n: pick([2, 3]), foot: FT.sway[0] > 0 ? 'l' : 'r' };
    }
    const sw = springTo(FT.sway, FT.side + (still ? 0.14 * Math.sin(t * 0.9) : 0), still ? 5.5 : 11, 0.9, dt);
    const sv = Math.sign(FT.sway[1]) * Math.max(0, Math.abs(FT.sway[1]) - 0.3);
    p.x += 1.2 * sw; p.hdx -= 0.4 * sw; p.lean -= 0.45 * sv; p.hrot += 1.1 * sv;   // over the standing leg; his head tips as he goes over and is straight again there (a held tilt would blur his pixels)
    const Fd = FT.fid;
    if (!Fd) return;
    const u = t - Fd.t0, dur = Fd.kind === 'twist' ? 0.62 * Fd.n : 0.5 * Fd.n;
    const cut = Fd.cut ? 1 - (t - Fd.cut) / 0.12 : 1;                     // (something else came up: it fades quickly)
    if (u >= dur || cut <= 0) { FT.fid = null; FT.fidAt = t + rnd(7, 16); return; }
    const e = ss(u / 0.2) * (1 - ss((u - dur + 0.25) / 0.25)) * ss(cut);
    if (Fd.kind === 'toes') p.y -= 1.3 * e * Math.sin(Math.PI * u / 0.5) ** 2;
    else if (Fd.kind === 'tap') p['f' + Fd.foot + 'y'] -= 1.2 * e * Math.sin(Math.PI * u / 0.25) ** 2;   // (the foot with no weight on it)
    else { const tw = e * Math.sin(2 * Math.PI * u / 0.62); p.yaw += Math.round(5.5 * tw) * 2; p.hyaw = (p.hyaw || 0) - Math.round(4.5 * tw) * 2; p.hlx -= 1.8 * tw; p.hrx -= 1.8 * tw; p.hly -= 0.7 * Math.abs(tw); p.hry -= 0.7 * Math.abs(tw); }
  }
  // his arms have weight: whatever a gesture asks of them, they swing there (never a jump, a touch of follow-through)
  const ARM_KEYS = ['hlx', 'hly', 'hrx', 'hry'];
  function swingArms(p, dt) {
    if (!FT.arms) { const from = KH.pose || p; FT.arms = ARM_KEYS.map((k) => [from[k], 0]); }
    const n = Math.max(1, Math.round(dt * 240)), h = dt / n;
    ARM_KEYS.forEach((k, i) => {
      const s = FT.arms[i];
      for (let j = 0; j < n; j++) { s[1] += clamp((p[k] - s[0]) * 1156 - s[1] * 50, -5500, 5500) * h; s[0] += s[1] * h; }   // (and only so much strength)
      p[k] = s[0];
    });
  }
  function freePose(t, dt) {
    const Q = KH.plat || WD.floor;
    const gy = Q.y;
    footing(t, dt);
    if (KH.rage) KH.walkTo = null;
    // where he is going: he turns into it, sets off, and slows down to stop on the spot; only then is he there
    const seated = KH.sitW > 0.02;
    let dir = 0, togo = 0, v = KH.speed * KH.lastDir, want = 0, brake = 60;
    if (KH.walkTo && !seated && !(KH.react && t - KH.react.t0 < (KH.react.first || 0))) {   // (first: a feeling he has before he goes)
      const W = KH.walkTo, ex = clamp(W.x, qlo(Q), qhi(Q)) - KH.x;
      togo = Math.max(0, Math.abs(ex) - (W.near || 0));
      if (KH.speed < 1 && togo < (FT.going ? 0.02 : 0.6)) {
        KH.walkTo = null;
        if (W.then) W.then(t);
        if (KH.mode === 'wall') return wallPose(t, dt);                   // (onto a wall or over an edge from his last step: no standing frame between)
        if (KH.mode === 'hang') return hangPose(t, dt);
      } else {
        const fast = W.speed || 15;
        dir = Math.sign(ex) || 1; brake = fast > 20 ? 90 : 60;
        if (KH.speed < 2) FT.short = togo < 7; else if (togo > 9) FT.short = false;
        const face = FT.short ? 30 : 70;                                 // a step or two: sideways, still facing us
        if (v * dir > -14) KH.yawTarget = dir * face;
        want = dir * Math.min(fast, Math.sqrt(2 * brake * togo)) * clamp((KH.yaw * dir - 4) / (face * 0.5));
        if (!FT.going && KH.speed < 1) FT.dip[1] += fast > 20 ? 46 : 26;   // he gathers himself
        KH.faceUsAt = t + (FT.short ? 0.12 : 0.35); KH.idleSince = t;
      }
    }
    const moving = dir !== 0;
    if (!moving && (t > KH.faceUsAt || KH.sit)) KH.yawTarget = idleYaw(t);
    if (moving && KH.after && KH.after.kind !== 'grumpy') KH.after = null;
    const v0 = v;
    v = approach(v, want, dt * (want * v >= 0 && Math.abs(want) > Math.abs(v) ? (Math.abs(want) > 20 ? 110 : 80) : moving ? 140 : 100));
    if (v !== 0) {
      let nx = KH.x + v * dt;
      if (moving && v * dir > 0 && Math.abs(v * dt) >= togo && Math.abs(v) < 9) { nx = KH.x + dir * togo; v = 0; }
      const lo = Math.min(qlo(Q), KH.x), hi = Math.max(qhi(Q), KH.x);   // (a ledge that shrank: he walks back onto it, no jump)
      if (nx < lo || nx > hi) { nx = clamp(nx, lo, hi); v = 0; }
      if (v) KH.lastDir = Math.sign(v);
      KH.dist += Math.abs(nx - KH.x);
      togo = Math.max(0, togo - (nx - KH.x) * dir);
      FT.dx = nx - KH.x; KH.x = nx;
    } else FT.dx = 0;
    KH.speed = Math.abs(v);
    if (FT.top > 24 && !hatOn()) {                                       // braking from a run: dust from under his heels as long as it lasts
      if (Math.abs(v0) > 24 && KH.speed <= 24) sfx('scuff', 0.12);
      if (KH.speed < Math.abs(v0) && KH.speed > 6 && !(t - FT.dustT < 0.12)) { FT.dustT = t; puff(KH.x + KH.lastDir * 5, gy, 2, 0.8); }
    }
    FT.top = Math.max(FT.top, KH.speed);
    if (KH.speed === 0 && FT.top > 0) { FT.dip[1] += lerp(8, 34, clamp((FT.top - 8) / 24)); FT.top = 0; }   // his weight settles as he stops
    // turning: the head goes first, the body follows, eased at both ends
    if (KH.yaw !== FT.yaw[0]) { FT.yaw = [KH.yaw, 0]; FT.head = [KH.yaw, 0]; }   // (put somewhere else by a landing, a clip)
    const dyaw = wrapd(KH.yawTarget - KH.yaw);
    if (Math.abs(dyaw) > 45 && !FT.turning) { FT.turning = true; if (!moving) FT.dip[1] += 14; if (Math.random() < 0.5) KH.blinkT = t; } else if (Math.abs(dyaw) < 8) FT.turning = false;
    springTo(FT.head, KH.yaw + dyaw, 32, 0.95, dt);
    springTo(FT.yaw, KH.yaw + dyaw, 19, 0.9, dt);
    KH.yaw = wrapd(FT.yaw[0]); FT.head[0] += KH.yaw - FT.yaw[0]; FT.yaw[0] = KH.yaw;

    const p = stand(KH.yaw, KH.x, gy), spin = Math.abs(FT.yaw[1]) > 90;
    if (spin) p.yaw = Math.round(KH.yaw / 4) * 4;                        // (spinning round, in steps of 4 degrees: a third of the pictures to make, and none to see)
    const asleep = KH.sit && KH.sit.sleep;
    FT.slp = approach(FT.slp, asleep ? 1 : 0, dt / (asleep ? 1.4 : 0.22));   // nodding off takes a moment
    FT.br += dt * 2.4 / lerp(2.4, 3.6, FT.slp);
    breathe(p, FT.br, 1 + 0.4 * FT.slp);
    const lead = clamp(wrapd(FT.head[0] - KH.yaw), -30, 30);
    if (Math.abs(lead) > 1.5) p.hyaw = Math.round((KH.yaw + lead) / 4) * 4 - p.yaw;
    if (KH.sitW < 1) stepFeet(p, t, dt, FT.dx, dir, togo); else FT.feet = null;
    // his weight: he leans into setting off and back to stop, his head a beat behind
    const skid = FT.top > 24 && KH.speed > 4 && Math.abs(v) < Math.abs(v0);   // out of a run he throws his weight back against it
    const run = clamp((KH.speed - 15) / 17), walkW = clamp(KH.speed / 6), acc = dt > 0 ? clamp((v - v0) / dt, -140, 140) : 0;
    if (dt > 0) {
      springTo(FT.lean, lerp(2.5, 10, run) * walkW * KH.lastDir * Math.abs(sind(KH.yaw)) + acc * (skid ? 0.13 : 0.05), 15, 0.55, dt);
      springTo(FT.nod, -acc * 0.011, 17, 0.45, dt);
      springTo(FT.dip, 0, 21, 0.5, dt);
    }
    p.lean += FT.lean[0]; p.hdx += FT.nod[0]; p.hrot += 1.8 * FT.nod[0];
    const y0 = p.y, x0 = p.x;
    if (walkW > 0) gait(p, FT.ph, KH.yaw, run, walkW);
    idleLife(p, t, dt, moving);
    p.y += FT.dip[0];
    { const ux = p.x - x0, uy = p.y - y0; p.flx -= ux; p.frx -= ux; p.fly -= uy; p.fry -= uy; }   // (his body did all that, his feet stay)
    p.sy -= 0.016 * FT.dip[0]; p.sx += 0.01 * FT.dip[0];
    // a little hop on the spot (anticipation crouch first)
    if (KH.jump) {
      const J = KH.jump, u = t - J.t0;
      if (J.pre == null) J.pre = u < -0.1 ? 1 : 0;                        // (up from behind an edge there is no crouch before it)
      const d = 1.8 * J.pre * bump(u, -0.16, 0.02) + 1.6 * bump(u, J.dur, J.dur + 0.22);
      const sq = 0.09 * J.pre * bump(u, -0.16, 0.02) + 0.1 * bump(u, J.dur, J.dur + 0.2);
      p.y += d; p.sy -= sq; p.sx += sq * 0.6; p.fly -= d; p.fry -= d;
      const f = win(u, 0, J.dur);
      if (f > 0 && f < 1) {
        const s = Math.sin(Math.PI * f);
        p.y -= J.h * s;
        p.fly -= 1.6 * s; p.fry -= 1.6 * s;
        p.hem = Math.max(p.hem, 0.9 * s);
        p.hly -= 3 * s; p.hry -= 3 * s; p.hlx -= 2 * s; p.hrx += 2 * s;
        if (J.reach) { p.hlx = lerp(p.hlx, -24, s); p.hly = lerp(p.hly, -24, s); p.hrx = lerp(p.hrx, 24, s); p.hry = lerp(p.hry, -24, s); if (s > 0.35) { p.zl = p.zr = 1; p.hl = p.hr = 'open'; } }
      }
      if (!J.landed && u >= J.dur) { J.landed = true; sfx('land', 0.5); puff(p.x, gy, 4); }
      if (u > J.dur + 0.25) KH.jump = null;
    }
    // the crouch before a jump to another ledge: down with his arms back, then a push up onto his toes, arms swinging up
    if (KH.leap) {
      const Lp = KH.leap, u = t - Lp.t0, PUSH = 0.085;
      const dn = ss(u / Math.min(0.17, Lp.charge - PUSH)), up = clamp((u - Lp.charge + PUSH) / PUSH) ** 2, c = dn * (1 - up);
      const big = Lp.kind === 'super' ? 1.5 : Lp.kind === 'hop' || Lp.kind === 'out' ? 0.8 : 1.1;
      const d = 3 * c * big, e = Lp.plan ? 0.14 * clamp((Math.hypot(Lp.plan.vx, Lp.plan.vy) - 160) / 520) : 0;   // (he leaves the ground as stretched as he flies)
      p.y += d; p.fly -= d; p.fry -= d; p.sy += -0.11 * c * big + e * up; p.sx += 0.07 * c * big - 0.5 * e * up;
      p.hlx -= 5 * c; p.hrx += 5 * c; p.hly += 2.5 * c - 7 * up; p.hry += 2.5 * c - 7 * up;
      KH.yawTarget = Lp.dir * 30; KH.faceUsAt = t + 0.3;
      p.lean += 3 * Lp.dir * c;
      p.expr = 'determined';
      if (Lp.kind === 'super') {                                          // charging up: trembling, sparks gathering
        p.x += 0.4 * Math.sin(t * 60) * c;
        if (Math.floor(u / 0.12) !== Lp.sparkK) { Lp.sparkK = Math.floor(u / 0.12); parts.push({ kind: 'spark', t0: T, x: p.x + rnd(-16, 16), y: p.y - rnd(0, 40), vx: 0, vy: -20, life: 0.4 }); }
      }
      if (Lp.ease) Object.assign(p, easeIn(Lp.ease, p, t));
    }
    // reaching up for the ledge over his head: a look up at it, arms up for it either side of his kumma, a crouch, and
    // (grabFromReach) the jump
    if (KH.reach) {
      const u = t - KH.reach.t0, a = ss(u / 0.18), toes = bump(u, 0.04, 0.24), cr = 3 * ss((u - 0.2) / 0.12);
      const hy = -clamp((KH.reach.up || 46) + 2, 30, 46);
      p.hlx = lerp(p.hlx, -24, a); p.hly = lerp(p.hly, hy, a); p.hrx = lerp(p.hrx, 24, a); p.hry = lerp(p.hry, hy, a);
      if (a > 0.3) { p.zl = p.zr = 1; p.hl = p.hr = 'open'; }
      p.y += cr - 1.8 * toes; p.fly += 1.8 * toes - cr; p.fry += 1.8 * toes - cr; p.sy -= 0.035 * cr; p.sx += 0.02 * cr;
      KH.yawTarget = 0; KH.faceUsAt = 0;
      if (KH.reach.ease) Object.assign(p, easeIn(KH.reach.ease, p, t));
    }
    // landing squash
    const lu = t - KH.landT;
    if (lu < 0.45) {
      const d = 3.2 * KH.landHard * bump(lu, 0, 0.42);
      p.y += d; p.fly -= d; p.fry -= d; p.sy -= 0.12 * KH.landHard * bump(lu, 0, 0.4); p.sx += 0.08 * KH.landHard * bump(lu, 0, 0.4);
    }
    // sitting on the ledge, legs dangling over it (bench-sit's pose). Down: a little bend, a hop back onto the edge, and
    // the legs swing out; up again the same way round, and only then does he walk off
    const toSit = !!KH.sit && !moving && KH.speed < 1 && !KH.jump && !KH.leap;
    KH.sitW = approach(KH.sitW, toSit ? 1 : 0, dt / (toSit ? 0.44 : 0.36));
    if (KH.sit) { FT.sitPh = KH.sit.ph; FT.sitT = KH.sit.t0; }
    if (KH.sitW > 0) {
      const u = KH.sitW, w = ss(win(u, 0.2, 0.84)), bend = 1.5 * bump(u, 0, 0.36), plop = bump(u, 0.74, 1);
      p.y += bend; p.fly -= bend; p.fry -= bend; p.sy -= 0.05 * bump(u, 0, 0.36);
      const q = Object.assign({}, p), sl = ss(FT.slp);
      const sw = lerp(Math.sin(t * 2.5 + FT.sitPh) * (0.8 + 0.2 * Math.sin(t * 0.43 + FT.sitPh)) * ss((t - FT.sitT - 0.3) / 0.9), 0.15 * Math.sin(t * 1.1), sl);
      q.y = gy + 0.6 - 3 * bump(u, 0.2, 0.86) + 0.5 * plop; q.sy -= 0.05 * plop; q.sx += 0.03 * plop;       // the hop up onto the edge, and the plop
      q.hlx = -10.4; q.hly = 2.2; q.hrx = 10.4; q.hry = 2.2; q.zl = q.zr = 0; q.hl = q.hr = 'rest';   // hands on the edge beside him
      q.flx = -3.4; q.frx = 3.4; q.fly = 6.2 + 1.3 * sw; q.fry = 6.2 - 1.3 * sw;                           // legs dangling over it, swinging
      q.yaw = clamp(q.yaw, -26, 26); q.lean = 0;
      // asleep: his head sinks, comes up once with a start, and sinks for good
      q.hrot += (9 + 1.5 * Math.sin(t * 1.7)) * sl - 4 * bump(FT.slp, 0.4, 0.75); q.hdy += 1.1 * sl; q.lean += 2 * sl;
      Object.assign(p, mixPose(p, q, w));
    }
    // peekaboo: he is behind the edge of what he stood on (drawn clipped there), his hands over it either side of his face
    if (KH.sink || KH.peek) {
      const Pk = KH.peek, file = Q.kind === 'icon', sk = KH.sink, h = Pk ? ss(Pk.hold || 0) : 0;
      p.y += sk;
      if (Pk && (Pk.stage === 'set' || (Pk.stage === 'duck' && !Pk.ducks))) { const c = 2.4 * ss((t - Pk.t0) / 0.2) * (1 - ss(sk / 14)); p.y += c; p.fly -= c; p.fry -= c; p.sy -= 0.035 * c; p.sx += 0.02 * c; }
      if (Pk && Pk.ease) { if (t - Pk.t0 > 0.6) Pk.ease = null; else Object.assign(p, easeIn(Pk.ease, p, t)); }
      if (sk < 0) { const s = clamp(-sk / 8); p.hem = Math.max(p.hem, 0.9 * s); p.fly -= 1.6 * s; p.fry -= 1.6 * s; }
      if (Pk && Pk.stage === 'pop') {                                     // out he springs, arms up
        const a = ss((8 - sk) / 14) * (KH.sinkV < 0 ? 1 : 1 - ss(KH.sinkV / 90));
        p.hlx = lerp(p.hlx, -24, a); p.hly = lerp(p.hly, -20, a); p.hrx = lerp(p.hrx, 24, a); p.hry = lerp(p.hry, -20, a);
        if (a > 0.3) { p.zl = p.zr = 1; p.hl = p.hr = 'open'; }
        p.sy += 0.07 * clamp(-(KH.sinkV || 0) / 180);
      }
      if (file) { const q = ss((sk - 10) / 20); p.sx *= 1 - 0.5 * q; p.sy *= 1 + 0.12 * bump(sk, 8, 50); }   // squeezed to the file's width on his way in and out
      if (h > 0) {
        const w = file ? clamp((Q.x1 - Q.x0) / 2 - 1, 7, 13) : lerp(19, PK.GRIP, ss((sk + 3) / 15));   // (wider as his head comes down between them)
        handTo(p, 'l', p.x - w, gy - 0.5 + 6 * ss(Pk.tips[0]), h); handTo(p, 'r', p.x + w, gy - 0.5 + 6 * ss(Pk.tips[1]), h);
        if (h > 0.4) { p.zl = p.zr = 1; p.hl = p.hr = 'fist'; }
      }
    }

    // face, eyes, mouth
    p.expr = p.expr === 'determined' && KH.leap ? 'determined' : 'rest';
    if (KH.sit && KH.sitW > 0.5) p.expr = KH.sit.face || 'rest';
    if (asleep && FT.slp < 0.4) p.eyes = 'half';                         // his eyes get heavy first
    else if (asleep) { p.expr = 'asleep'; if (T - (KH.sit.zT || 0) > 1.5) { KH.sit.zT = T; const hp = KM.ap(R.rootMatrix(R.full(p)), 8, -50); parts.push({ kind: 'zed', t0: T, x: hp[0], y: hp[1], vx: 6, vy: -9, life: 1.8 }); } }
    if (KH.peek) p.expr = KH.peek.face || 'sneaky';
    FT.dizzy = approach(FT.dizzy, t < KH.dizzyUntil ? 1 : 0, dt / 0.25);
    if (t < KH.dizzyUntil) p.expr = 'dizzy';
    p.hrot += 5 * Math.sin(t * 9) * FT.dizzy;
    const yb = p.y;
    if (KH.react !== FT.rc) { FT.left[0] += FT.ry; FT.rc = KH.react; }     // one feeling cut short by the next: he comes down from its hop, no jump
    if (KH.react && t - KH.react.t0 < KH.react.dur) {
      const u = t - KH.react.t0, Rc = KH.react;
      p.expr = Rc.face;
      if (Rc.hop) { const s = bump(u, 0.05, 0.35); p.y -= 3 * s; p.fly -= 1 * s; p.fry -= 1 * s; }
      if (Rc.shake) p.hrot += 6 * Math.sin(u * 30) * (1 - u / Rc.dur);
      if (Rc.sigh) {                                                      // shoulders drop with a long breath out
        const b2 = bump(u, 0.05, 0.75);
        p.y += 1.0 * b2; p.fly -= 1.0 * b2; p.fry -= 1.0 * b2; p.hly += 1.4 * b2; p.hry += 1.4 * b2; p.hdy += 0.6 * b2; p.sy *= 1 - 0.03 * b2;
      }
      if (Rc.wave) { const a = ss(win(u, 0, 0.15)) * (1 - ss(win(u, Rc.dur - 0.2, Rc.dur))); const w = u * 2 * Math.PI * 2.4, s = Math.sin(w); p.hrx = lerp(p.hrx, 28.4 - 1.5 * s, a); p.hry = lerp(p.hry, -24 - 3 * s, a); p.zr = 1; p.hr = 'open'; p.hra = -24 * Math.sin(w - 0.7) * a; }   // (up beside his curls the whole time, his hand a beat behind: lower down it is a long bare arm)
      if (Rc.arms) { const a = ss(win(u, 0, 0.12)) * (1 - ss(win(u, Rc.dur - 0.25, Rc.dur))); const y = -24 - 2.6 * Math.sin((u - 0.12) * 2 * Math.PI * 2.8); p.hlx = lerp(p.hlx, -26, a); p.hly = lerp(p.hly, y, a); p.hrx = lerp(p.hrx, 26, a); p.hry = lerp(p.hry, y, a); if (a > 0.5) { p.hl = p.hr = 'open'; p.zl = p.zr = 1; } }
      if (Rc.windmill) {                                                  // keeping his balance: the arms go round, and come down as he has it
        const a = 1 - u / Rc.dur, e = ss(u / 0.1) * (1 - ss((u - Rc.dur + 0.22) / 0.22)), A = u * 18;
        p.hlx = lerp(p.hlx, -16 + 4 * Math.sin(A), e); p.hly = lerp(p.hly, -12 + 6 * Math.cos(A), e);
        p.hrx = lerp(p.hrx, 16 - 4 * Math.sin(A + 1), e); p.hry = lerp(p.hry, -12 + 6 * Math.cos(A + 1), e);
        if (e > 0.4) { p.zl = p.zr = 1; p.hl = p.hr = 'open'; }
        p.lean += 6 * Math.sin(u * 11) * a;
      }
      if (Rc.yawn) {                                                      // a yawn and a stretch: arms up and out past his curls, then all of it let go
        const a = ss(win(u, 0.1, 0.6)) * (1 - ss(win(u, Rc.dur - 0.45, Rc.dur - 0.1))), out = bump(u, Rc.dur - 0.4, Rc.dur);
        p.mouth = u > 0.12 && u < Rc.dur - 0.3 ? 'yawn' : null; p.eyes = u < Rc.dur - 0.15 ? 'closed' : 'half';
        p.hlx = lerp(p.hlx, -28, a); p.hly = lerp(p.hly, -23 - 1.5 * Math.sin(u * 9), a); p.hrx = lerp(p.hrx, 28, a); p.hry = lerp(p.hry, -27 + 1.5 * Math.sin(u * 9), a);
        if (a > 0.4) { p.zl = p.zr = 1; p.hl = p.hr = 'fist'; }
        const up = 1.2 * a - 1.1 * out;
        p.y -= up; if (!KH.sit) { p.fly += up; p.fry += up; }
        p.hrot -= 4 * a; p.hdy += 0.8 * out;
      }
      if (Rc.toss) {                                                      // catching a crumpled card and throwing it off the screen
        const d = Rc.toss, k = d > 0 ? 'r' : 'l';
        const catchA = ss(win(u, 0, 0.2)), wind = ss(win(u, 0.28, 0.52)), thr = ss(win(u, 0.52, 0.66)), back = ss(win(u, 0.95, Rc.dur));
        let hx = lerp(d * 22, d * 27, wind), hy = lerp(-24, -40, wind);   // up beside his head to catch it, then wound up high (out past his curls)
        hx = lerp(hx, d * 30, thr); hy = lerp(hy, -14, thr);             // the throw: out and down
        const a = catchA * (1 - back);
        p['h' + k + 'x'] = lerp(p['h' + k + 'x'], hx, a); p['h' + k + 'y'] = lerp(p['h' + k + 'y'], hy, a);
        if (a > 0.4) { p['z' + k] = 1; p['h' + k] = u < 0.6 ? 'fist' : 'open'; }
        p.lean += d * (-4 * wind + 9 * thr) * (1 - back);
        p.y -= 1.6 * bump(u, 0.5, 0.75);
        p.expr = u < 0.26 ? 'surprise' : u < 0.55 ? 'determined' : u < 0.95 ? 'yay' : 'happy';
      }
      if (Rc.read) {                                                      // leaning over to read the file's name, tapping it
        const a = ss(win(u, 0, 0.25)) * (1 - ss(win(u, Rc.dur - 0.3, Rc.dur)));
        p.hdy += 1.6 * a; p.hrot += 4 * a; p.eyes = 'lookdown';
        p.hlx = lerp(p.hlx, -9, a); p.hly = lerp(p.hly, -2, a); p.hrx = lerp(p.hrx, 9, a); p.hry = lerp(p.hry, -2, a);
        const tap = Math.max(0, Math.sin(u * 9)) * a;
        p.fry -= 1.4 * tap;
        if (u > 0.4 && Math.floor(u * 9 / Math.PI) !== Rc.tapK && Math.sin(u * 9) > 0.95) { Rc.tapK = Math.floor(u * 9 / Math.PI); sfx('tick', 0.12); }
      }
      FT.face = p.expr; FT.faceT = t;
    } else {
      KH.react = null;
      if (t - FT.faceT < 0.16 && p.expr === 'rest') p.expr = FT.face;     // (the look stays a blink longer: two feelings in a row do not flash his plain face between them)
    }
    FT.ry = yb - p.y; p.y -= springTo(FT.left, 0, 20, 1, dt);
    if (t >= KH.dizzyUntil && !KH.rage) afterPose(p, t);
    FT.cross = approach(FT.cross, !KH.rage && KH.angerStage >= 2 && t >= KH.dizzyUntil ? 1 : 0, dt / 0.16);
    actPose(p, t, dt);
    if (!KH.rage && KH.angerStage >= 1 && t >= KH.dizzyUntil) {          // still cross: it shows until it cools off
      if (KH.angerStage >= 2) {
        p.expr = Math.floor(t / 0.5) % 2 ? 'furious' : 'angry'; p.mouth = 'bigah';
        p.hlx = -13; p.hly = -8; p.hrx = 13; p.hry = -8; p.hl = p.hr = 'fist'; p.zl = p.zr = 1;
        const tr = 0.3 * Math.sin(t * 50) * FT.cross;                    // trembling, on feet that stay put
        p.x += tr; if (KH.sitW === 0) { p.flx -= tr; p.frx -= tr; }
      } else { p.expr = 'angry'; p.mouth = 'puff'; }
      if (KH.after && KH.after.kind === 'again') KH.after = null;
    }
    // up or down, his head comes a beat behind his body
    { const up = gy + KH.sink - p.y; if (!FT.rise) FT.rise = [up, 0]; p.hdy += clamp((up - springTo(FT.rise, up, 30, 0.6, dt)) * 0.7, -1.5, 1.5); }
    // the cursor over him: he knows what is coming (a grin, hands up a little). It has to stay a moment, and the grin
    // lasts a moment: a cursor on its way across him is not a tickle
    const on = !asleep && !KH.after && !KH.react && !KH.rage && !KH.bit && !KH.nimbus && KH.angerStage < 1 && t >= KH.dizzyUntil && !KH.peek && mouse.in && !drag && hitKhalfan(mouse.x, mouse.y);
    if (on) { if (KH.hoverT0 == null) KH.hoverT0 = t; KH.hoverT = t; } else if (t - KH.hoverT > 0.4 || KH.react || KH.bit) KH.hoverT0 = null;
    const tickled = KH.hoverT0 != null && t - KH.hoverT0 > 0.15;
    KH.hoverW = approach(KH.hoverW, tickled ? 1 : 0, dt / 0.16);
    if (tickled) p.expr = 'grin';
    { const up = 1.4 * ss(KH.hoverW) * (1 - KH.sitW); p.hly -= up; p.hry -= up; }
    if (!asleep) {
      if (t > KH.blinkAt) { KH.blinkT = t; KH.blinkAt = t + 1.8 + Math.random() * 3.2; }
      if (KH.blinkT != null && t - KH.blinkT < 0.14) p.blink = bump(t - KH.blinkT, 0, 0.14) * 1.2;
      // (his eyes and head on the cursor: gazeStep, after the pose)
    }
    if (KH.reach && !KH.rage) { p.expr = 'determined'; p.eyes = 'lookup'; p.look = 0; }
    if (NBX && KH.nimbus && !KH.rage) NBX.pose(p, t);
    FT.busy = Math.abs(FT.yaw[1]) > 6 || Math.abs(FT.dip[1]) > 1 || Math.abs(FT.lean[1]) > 2 || !!FT.fid || !!(FT.feet && (FT.feet.l.g != null || FT.feet.r.g != null)) || (FT.slp > 0 && FT.slp < 1);
    if (KH.rage || KH.sink > 0.01) FT.arms = null; else swingArms(p, dt);
    if (KH.rage) emotePose(p, t);
    if (NBX && KH.nimbus && KH.rage) NBX.pose(p, t);
    if (KH.rage || KH.nimbus || KH.melt) melt(p, t, dt);
    return p;
  }
  // The cloud's poses (playroom/js/nimbus.js) and the power-up's are set outright, state by state: hands up, hands at his
  // sides, pointing. Wherever one of them would put a hand or a foot somewhere new from one frame to the next, the jump is
  // taken off here and let go over a quarter of a second, starting at the speed the limb already had
  const MELT = { hlx: 0.5, hly: 0.5, hrx: 0.5, hry: 0.5, flx: 0.5, fly: 0.5, frx: 0.5, fry: 0.5, hla: 14, hra: 14, lean: 1.5, hrot: 2.5, hdy: 0.4, y: 0.4 };
  function melt(p, t, dt) {
    let Mt = KH.melt, busy = !!(KH.rage || KH.nimbus);
    const base = KH.rage ? rageY() : KH.nimbus ? NBX.feetY() : groundY();   // (his height is over his ledge, or over the cloud)
    if (!Mt || t - Mt.t > 0.2) {
      Mt = KH.melt = { t, k: {} };
      for (const k in MELT) Mt.k[k] = { raw: KH.pose ? KH.pose[k] - (k === 'y' ? base : 0) : null, v: 0, o: 0, ov: 0 };
    }
    Mt.t = t;
    for (const k in MELT) {
      const q = Mt.k[k];
      const raw = p[k] - (k === 'y' ? base : 0);
      if (q.raw == null) q.raw = raw;
      if (dt > 0) {
        const jump = raw - q.raw - q.v * dt;
        if (Math.abs(jump) > MELT[k] * Math.max(1, dt * 60)) { q.o -= raw - q.raw; q.ov += q.v; q.v = 0; } else q.v = (raw - q.raw) / dt;
        const W = 17, e = Math.exp(-W * dt), c = q.ov + W * q.o;            // critically damped: there without swinging past
        q.o = (q.o + c * dt) * e; q.ov = (q.ov - W * c * dt) * e;
      }
      q.raw = raw;
      p[k] += q.o;
      if (Math.abs(q.o) > 0.04 || Math.abs(q.ov) > 0.5) busy = true;
    }
    if (!busy) KH.melt = null;
  }

  // ---------------------------------------------------------------- handling him (from his original game)
  const LIMB_KEYS = ['hlx', 'hly', 'hrx', 'hry', 'flx', 'fly', 'frx', 'fry'];
  const LIMB_BASE = {
    surprise: [-19, -16, 19, -16, -5.5, 0.5, 5.5, 0.5],
    nervous: [-15, -10, 15, -10, -3.6, 1.2, 3.6, 1.2],
    joy: [-18, -12, 18, -12, -4.5, 0.6, 4.5, 0.6],
    scared: [-17, -18, 17, -18, -4, 0, 4, 0],
    high: [-16, -13, 16, -13, -3.8, 0.6, 3.8, 0.6],
    bored: [-3.6, -7.6, 3.6, -7.0, -3.2, 1.4, 3.2, 1.4],
    floor: [-14, -6, 14, -6, -3.2, 3.4, 3.2, 3.4],
    dizzy: [-10, -1, 10, -1, -3.4, 1.8, 3.4, 1.8],
    air: [-17, -13, 17, -13, -4, 1.0, 4, 1.0],
    fall: [-21, -19, 21, -19, -4.6, 0.2, 4.6, 0.2],
    leap: [-12, -16, 18, -8, -4, -2.5, 4, 0.5],
    apex: [-19, -13, 19, -13, -4.4, -4.2, 4.4, -4.2],                   // a jump of his own: knees up at the top of it, then his feet reach for the ledge
    reachdown: [-20, -17, 20, -17, -4.6, 0.8, 4.6, 0.8],
    reachup: [-23, -34, 23, -34, -3.6, -1.6, 3.8, 0.8],                 // straight up for an edge: both hands out for it, beside his kumma
    tuck: [-6, -1.5, 6, -1.5, -3, -5, 3, -5],
    ride: [-19, -10, 16, -26, -3.6, 1.2, 3.6, 1.2],
    land: [-13, -4, 13, -4, -4, 0, 4, 0],
  };
  function limbTarget(base) {
    const b = LIMB_BASE[base] || LIMB_BASE.nervous, o = {};
    LIMB_KEYS.forEach((k, i) => { o[k] = b[i]; });
    return o;
  }
  function limbsFrom(p) {
    KH.limb = {};
    for (const k of LIMB_KEYS) KH.limb[k] = [p[k], 0];
  }
  function limbsStep(p, tgt, dt, stiff = 170, damp = 12) {
    if (!KH.limb) limbsFrom(p);
    const sub = Math.max(1, Math.ceil(dt * 240)), h = dt / sub;          // small steps: the same swing at any frame rate
    for (const k of LIMB_KEYS) {
      const s = KH.limb[k];
      for (let i = 0; i < sub; i++) { s[1] += (-(s[0] - tgt[k]) * stiff - s[1] * damp) * h; s[0] += s[1] * h; }
      p[k] = s[0];
    }
  }
  function addPhysics(tgt, rotDeg, ax, ay, vx, vy, sag = 1) {
    const a = rotDeg * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
    const gx = s, gy = c;
    const bax = c * ax + s * ay, bay = -s * ax + c * ay;
    const bvx = c * vx + s * vy, bvy = -s * vx + c * vy;
    const lagx = clamp(-bax * 0.0026 - bvx * 0.012, -7, 7), lagy = clamp(-bay * 0.0026 - bvy * 0.012, -7, 7);
    for (const side of ['l', 'r']) {
      tgt['h' + side + 'x'] += lagx + gx * 3 * sag; tgt['h' + side + 'y'] += lagy + (gy - 1) * 3 * sag;
      tgt['f' + side + 'x'] += 0.6 * lagx + gx * 2.2 * sag; tgt['f' + side + 'y'] += 0.4 * lagy + (gy - 1) * 2.2 * sag;
    }
  }
  const KUMMA_PTS = [[0, -52], [-14, -40], [14, -40]], FOOT_PTS = [[-4, 0], [4, 0], [-10, -5], [10, -5]];
  function lowest(p, pts) {
    const MR = R.rootMatrix(R.full(p));
    let low = -1e9;
    for (const [lx, ly] of pts) low = Math.max(low, KM.ap(MR, lx, ly)[1]);
    return low;
  }
  // put the point (lx, ly) of his own frame, stretch and turn and all, at (x, y)
  function pinAt(p, lx, ly, x, y) {
    p.x = 0; p.y = 0;
    const c = KM.ap(R.rootMatrix(p), lx, ly);
    p.x = x - c[0]; p.y = y - c[1];
  }
  // passed from one way of being handled to the next: his place, his turn and his limbs carry on by themselves, the rest
  // (how he is stretched, his head, his hem, the way he faces) melts over from the pose he was in
  const CARRIED = new Set(['x', 'y', 'pvx', 'pvy', 'rot'].concat(LIMB_KEYS));
  function meltFrom(p, C, t) {
    const w = C && C.from ? ss((t - C.t0) / C.dur) : 1;
    if (w >= 1) return;
    for (const k of NUMKEYS) if (!CARRIED.has(k)) p[k] = k === 'yaw' ? C.from.yaw + wrapd(p.yaw - C.from.yaw) * w : lerp(C.from[k], p[k], w);
  }
  // his knees: h is how far he is squashed (1 = a good landing), hv how fast
  function kneesStep(A, dt, hold = 0) {
    const n = Math.max(1, Math.ceil(dt * 480)), h = dt / n;
    for (let i = 0; i < n; i++) { A.hv += (625 * (hold - A.h) - 25 * A.hv) * h; A.h += A.hv * h; }
  }
  const kneesBy = (A) => (A.h > 0 ? 1.4 * Math.tanh(A.h / 1.4) : 0.5 * Math.tanh(A.h / 0.5));
  // a face stays up at least a quarter of a second: none of them flash by
  function holdFace(H, want, t, least = 0.25) {
    if (want !== H.face && (H.face == null || t - H.faceT >= least)) { H.face = want; H.faceT = t; }
    return H.face;
  }
  function hitstop(t, d) { KH.hitUntil = Math.max(KH.hitUntil, t + d); }
  function shake(t, amp) {
    const left = KH.shake ? KH.shake.amp * Math.exp(-(t - KH.shake.t0) * 12) : 0;
    if (amp > left) KH.shake = { t0: t, amp };
  }
  function bonk(t, A, side, sp) {
    A.bonkT = t; A.bonkSide = side;
    sfx('thud', 0.8); sfx('boing', 0.5);
    shake(t, clamp(sp / 900, 0.3, 0.7));
    floaty('star', A.x, A.y - (side === 'top' ? 52 : 40), 3);
    if (!A.self) addAnger(side === 'side' ? 0.45 : 0.2);
    if (side === 'side') { A.sideBonk = true; KH.fear += 0.4; } else { A.trick = null; KH.fun += 0.2; }
  }
  function settleMood(H, want, t) {
    if (want === H.mood) { H.cand = null; return H.mood; }
    if (H.cand !== want) { H.cand = want; H.candT = t; }
    const alarm = want === 'dizzy' || want === 'scared';                 // these show sooner; any mood lasts a moment
    if (!H.mood || (t - H.candT > (alarm ? 0.05 : 0.16) && t - H.moodT > (alarm ? 0.25 : 0.5))) {
      H.mood = want; H.moodT = t; H.cand = null;
      if (want === 'joy') sfx('heart', 0.2);
      else if (want === 'scared') sfx('boing', 0.25);
      else if (want === 'bored') sfx('tick', 0.2);
    }
    return H.mood;
  }

  // ---------------------------------------------------------------- his temper (from his original game), and his few words
  // What he says: «بسك» and «لا تخليني أعصب», «هلا» «يلا» «زين» «باي باي»
  // Poked and shaken he gets cross in steps (a pout and «بسك», then fists up, shouting «لا تخليني أعصب»). Left alone a
  // second he cools off, a step at a time: a huff of steam out of his kumma and a pout, then a sigh, and he is himself
  // again (about 4 s from a shout). Pushed past that he blows: the game's angry power-up, below.
  const LINES = { hello: 'هلا', go: 'يلا', good: 'زين', bye: 'باي باي', angry1: 'بسك', angry2: 'لا تخليني أعصب' };
  let VEIN = null;
  const veinSpr = () => VEIN || (VEIN = R.sprite(['.R.R.', 'RR.RR', '.....', 'RR.RR', '.R.R.']));
  const backOut = (x, s = 1.7) => { x = clamp(x) - 1; return 1 + x * x * ((s + 1) * x + s); };
  function say(text, stage = 0) { KH.bubble = { text, t0: T, dur: stage === 2 ? 2.3 : 1.9, stage }; sfx('talk', 0.5); }
  function addAnger(v) {
    if (KH.rage || v <= 0) return;
    KH.anger = Math.min(3.2, KH.anger + v);
    KH.lastAngerT = T;
    if (KH.anger >= 1 && KH.angerStage < 1) { KH.angerStage = 1; say(LINES.angry1, 1); }
    if (KH.anger >= 2 && KH.angerStage < 2) { KH.angerStage = 2; say(LINES.angry2, 2); sfx('stomp', 0.5); }
    if (KH.anger >= 3 && KH.angerStage < 3) {
      KH.angerStage = 3;
      if (KH.mode === 'held') KH.held.breakFree = true;               // he wriggles free, and blows when he lands
      else if ((KH.mode === 'free' && !KH.nimbus) || KH.mode === 'clip') blowUp();
      else KH.rageOnLand = true;                                        // in the air, hanging, climbing: once he is on his feet
    }
  }
  function blowUp() {
    KH.anger = 0; KH.angerStage = 0; KH.bubble = null;
    if (!KH.rage) playEmote();
  }
  function coolDown(dt) {
    if (KH.rage || KH.mode === 'air' || !KH.anger) return;
    if (KH.mode === 'held' && KH.held && (KH.held.energy || 0) > 70) return;   // still being swung about
    if (T - (KH.lastAngerT || -9) < 1.0) return;
    const before = KH.angerStage;
    KH.anger = Math.max(0, KH.anger - dt * 0.7);
    if (KH.anger < 0.6) KH.angerStage = 0;
    else if (KH.anger < 1.6) KH.angerStage = Math.min(KH.angerStage, 1);
    else if (KH.anger < 2.6) KH.angerStage = Math.min(KH.angerStage, 2);
    if (KH.angerStage < before) calmStep(KH.angerStage);
  }
  function calmStep(stage) {
    if (KH.bubble && KH.bubble.stage > stage) KH.bubble = null;
    if (KH.pose) {                                                      // a puff of steam out from under the kumma
      const q = R.full(KH.pose), hm = R.mm(R.rootMatrix(q), R.headMatrix(q));
      for (const sd of [-1, 1]) {
        for (let j = 0; j < (stage === 0 ? 4 : 6); j++) {
          const [sx0, sy0] = KM.ap(hm, sd * 21, -33);
          parts.push({ kind: 'steam', t0: T + j * 0.03, x: sx0, y: sy0, vx: sd * (30 + Math.random() * 30), vy: -(10 + Math.random() * 20), life: 0.5 + Math.random() * 0.3, size: 1.4 + Math.random() });
        }
      }
    }
    if (stage === 0) { KH.react = { t0: T, dur: 1.0, face: 'relief', sigh: true }; sfx('whoosh', 0.3); }   // a sigh: back to himself
    else sfx('whoosh', 0.22);                                           // a huff: down to a pout
  }

  // ---------------------------------------------------------------- the angry power-up (the game's)
  // Ahmed's 60-frame sheet, cut down to its effects (the gold aura, the ring, the
  // rocks, the sparks, the blue lightning; behind and in front of him: ../playroom/data/khalfan-emote-angry.js), with
  // the rig standing in the drawn boy's place. He simmers, squeezes, the ring winds up, the gold aura bursts and flashes
  // navy and white, a bolt turns him white, and he floats in blue lightning, still angry, until he is given a coffee: tap
  // the bubble, or drag the finjan from it onto him. On the desktop its light stays round him (never your whole screen),
  // and if no coffee comes he gets over it by himself after a while. KH.rage holds it while it plays.
  const EM = window.KHALFAN_EMOTE_ANGRY || null;
  let EMIMG = null;
  if (EM) { EMIMG = new Image(); EMIMG.src = EM.src; }
  const EM_SEQ = { parts: [[1, 16, 0.11], [17, 42, 0.085], [43, 60, 0.09]], loop: [49, 60, 0.09],
    navy: new Set([24, 30, 40]), white: new Set([27, 36, 37, 42]), gold: [17, 42], blue: 43 };
  const EM_TL = (() => {                                                // (first frame, last, seconds a frame), then back and forth
    const steps = [];
    let t = 0;
    for (const [a, b, d] of EM_SEQ.parts) for (let f = a; f <= b; f++) { steps.push([t, f]); t += d; }
    const [la, lb, ld] = EM_SEQ.loop, seq = [];
    for (let f = la; f <= lb; f++) seq.push(f);
    for (let f = lb - 1; f > la; f--) seq.push(f);
    return { steps, intro: t, seq, ld };
  })();
  const EM_WAIT = 30;                                                   // seconds he waits for his coffee before letting it go
  function playEmote() {
    if (!EM || KH.rage || KH.gone) return false;
    if (KH.mode === 'held' || KH.mode === 'air' || KH.mode === 'hang' || KH.mode === 'wall') { KH.rageOnLand = true; return false; }
    if (KH.mode === 'clip') endClip();
    if (KH.mode !== 'free' || KH.jump || KH.leap || KH.reach) { KH.rageOnLand = true; return false; }   // off his feet: once he is on them again
    KH.next = null;
    KH.rage = { key: 'angry', t0: T, frame: 1, ff: 1, last: 0, flash: null, glow: 0, glowCol: null, nextCrackle: 0, acc: 0, hover: 0, out: false,
      awaiting: false, askedT: null, prompt: null, cup: null, served: false, serveT: null, cupFrom: null, sipped: 0, aah: false, hopped: false, gone: false };
    KH.walkTo = null; KH.jump = null; KH.after = null; KH.react = null; KH.sit = null; KH.peek = null; KH.leap = null; KH.reach = null; KH.later = null;
    KH.yawTarget = 0; KH.faceUsAt = 0; KH.lookYaw = null;               // he turns to face us for it
    KH.rageOnLand = false;
    FX.shots.clear();
    audioInit();
    return true;
  }
  function stopEmote() {                                                // over it by himself: out in a puff of smoke, and a sigh
    const E = KH.rage;
    if (!E) return;
    KH.rage = null; KH.anger = 0; KH.angerStage = 0;
    const cx = KH.x, cy = groundY() - 26 - (E.hover || 0);
    for (let j = 0; j < 16; j++) {
      const a = (j / 16) * Math.PI * 2;
      parts.push({ kind: 'smoke', t0: T, x: cx + Math.cos(a) * 12, y: cy + Math.sin(a) * 18, vx: Math.cos(a) * 22, vy: Math.sin(a) * 12 - 14,
        life: 0.8 + Math.random() * 0.3, size: 2.2 + Math.random() * 1.2, ph: Math.random() * 6 });
    }
    sfx('whoosh', 0.5);
    KH.react = { t0: T, dur: 1.1, face: 'relief', sigh: true };
    BR.next = Math.max(BR.next, T + rnd(2, 4));
  }
  function emoteStep(t, dt) {
    const E = KH.rage, q = EM_SEQ, tl = EM_TL;
    const u = t - E.t0, v = E.served ? t - E.serveT : -1;               // since the coffee
    if (E.drop) {                                                       // sinking to the ledge below (rageSink)
      const f = (t - E.sinkT) / E.sinkDur;
      E.drop = f >= 1 ? 0 : E.sinkD * (1 - easeIO(f));
      if (f >= 1) { sfx('land', 0.35); puff(KH.x, groundY(), 6); }
    }
    if (v >= SV.END && !E.drop) {                                       // himself again, and happy
      KH.rage = null; KH.anger = 0; KH.angerStage = 0;
      KH.react = { t0: t, dur: 1.4, face: 'happy' };
      BR.next = Math.max(BR.next, t + rnd(2, 4));
      return;
    }
    if (E.awaiting && t - Math.max(E.askedT, E.waitT || 0) > EM_WAIT && !(E.cup && E.cup.held) && !E.drop) { stopEmote(); return; }   // (never with the cup in your hand)
    if (v >= SV.FLY && !E.out) {                                        // the cup in his hands: the power goes out of him in steam
      E.out = true; E.hover0 = E.hover;
      if (E.strike && !E.strike.hit) E.strike.done = true;              // (a bolt still on its way ends with it)
      const cx = KH.x, cy = rageY() - (26 + E.hover);
      for (let j = 0; j < 22; j++) {
        const a = (j / 22) * Math.PI * 2;
        parts.push({ kind: 'steam', t0: T, x: cx + Math.cos(a) * 12, y: cy + Math.sin(a) * 18, vx: Math.cos(a) * 46, vy: Math.sin(a) * 30 - 18,
          life: 0.55 + Math.random() * 0.3, size: 2.2 + Math.random() * 1.4 });
      }
      sfx('whoosh', 0.7); sfx('clink', 0.5);
    }
    let f = tl.steps[0][1];
    if (u < tl.intro) {
      let i = 0;
      for (let j = 0; j < tl.steps.length; j++) { if (tl.steps[j][0] <= u) { f = tl.steps[j][1]; i = j; } else break; }
      const nx = tl.steps[i + 1];
      E.ff = nx && nx[1] === f + 1 ? f + (u - tl.steps[i][0]) / (nx[0] - tl.steps[i][0]) : f;
    } else { f = tl.seq[Math.floor((u - tl.intro) / tl.ld) % tl.seq.length]; E.ff = f; }   // he holds it
    E.frame = f;
    // floating in the white form, as high as the drawn boy, gliding between the heights of his drawings
    if (!E.out) E.hover = lerp(E.hover, f >= q.blue ? (EM.hover[f - 1] || 6) : 0, 1 - Math.exp(-dt * 7));
    E.awaiting = !E.served && u >= tl.intro + 0.3;
    if (E.awaiting && E.askedT == null) { E.askedT = t; sfx('pop', 0.5); sfx('clink', 0.4); }
    E.flash = E.out ? null : q.navy.has(f) ? 'navy' : q.white.has(f) ? 'white' : null;
    const goldOn = !E.out && f >= q.gold[0] && f <= q.gold[1], blueOn = !E.out && f >= q.blue;
    const calm = v < 0 ? 0 : ss(win(v, SV.FLY, SV.FLY + 1.1));          // the coffee taking effect
    E.glow = lerp(E.glow, (goldOn || blueOn ? 1 : f > 8 ? 0.3 : 0) * (1 - calm), 1 - Math.exp(-dt * 8));
    E.glowCol = f >= q.blue ? [120, 180, 255] : [255, 196, 70];
    if (f !== E.last && !E.out) {                                       // a sound and a jolt as each drawing lands
      if (f <= 16 && f % 3 === 0) sfx('tick', 0.3);
      if (f === 9) sfx('stomp', 0.5);
      if (f === 17) { sfx('whoosh', 0.7); shake(t, 0.6); }
      if (f === 21) { sfx('thud', 0.8); shake(t, 1.0); hitstop(t, 0.05); }
      if (E.flash === 'navy') sfx('blip', 0.3);
      if (E.flash === 'white') sfx('shimmer', 0.25);
      if (f === q.blue && E.last < q.blue) { thunder(); hitstop(t, 0.1); shake(t, 1.4); E.boltT = t; sfx('sparkle', 0.5); }
      E.last = f;
    }
    if (goldOn && Math.random() < dt * 2.5) { shake(t, 0.3); sfx('stomp', 0.25); }
    if (blueOn && t >= E.nextCrackle) {                                 // the lightning crackles; only now and then while he waits
      const hold = u >= tl.intro;
      E.nextCrackle = t + (hold ? 0.9 + Math.random() * 1.2 : 0.12 + Math.random() * 0.2);
      sfx('tick', hold ? 0.12 : 0.3);
    }
    if (E.glow > 0.4) {                                                 // sparks rising off him: gold, then blue
      E.acc += (goldOn ? 22 : 14) * dt;
      while (E.acc >= 1) {
        E.acc -= 1;
        parts.push({ kind: 'ember', t0: T, x: KH.x + (Math.random() * 2 - 1) * 26, y: rageY() - Math.random() * 50,
          vx: (Math.random() * 2 - 1) * 8, vy: -(30 + Math.random() * 40), life: 0.5 + Math.random() * 0.4,
          c: goldOn ? ['G', 'Y', 'W'][Math.floor(Math.random() * 3)] : ['B', 'b', 'W'][Math.floor(Math.random() * 3)], ph: Math.random() * 6 });
      }
    }
    strikeStep(t, E);                                                    // his ultra rage strikes a window
  }
  // where his ledge is for the power-up: when the window he raged on goes (he burned it, you closed it), he does not
  // drop out of his own light. He floats down in it to whatever is below
  const rageY = () => groundY() - ((KH.rage && KH.rage.drop) || 0);
  function rageSink() {
    const E = KH.rage, y0 = rageY(), old = KH.plat;
    KH.plat = supportBelow(KH.x, y0 + 1, null, old); trackPlat(); lastTr = null;
    const d = Math.max(0, KH.plat.y - y0);
    KH.x = clamp(KH.x, qlo(KH.plat), qhi(KH.plat));
    Object.assign(E, { drop: d, sinkD: d, sinkT: T, sinkDur: clamp(0.5 + d / 260, 0.5, 1.7) });
  }
  // his pose and face for each of the sheet's drawings: standing as the drawn boy stands (fists at his sides); in the
  // white form he floats as high as the drawn boy
  const EM_SCREAM = new Set([21, 25, 26, 33, 38, 39]);                 // eyes squeezed shut and roaring, as on the sheet
  function emotePose(p, t) {
    const E = KH.rage, f = E.frame, u = t - E.t0;
    p.blink = 0; p.talk = 0; p.look = 0;
    p.y -= E.drop || 0;
    if (E.out) {                                                        // the coffee: he settles to the ledge and drinks it
      const v = t - E.serveT;
      E.hover = (E.hover0 || 0) * (1 - ss((v - SV.FLY) / 0.3));
      p.y -= E.hover;
      coffeePose(p, t, v);
      return;
    }
    const fist = (x, y) => { p.hlx = -x; p.hly = y; p.hrx = x; p.hry = y; p.hl = p.hr = 'fist'; p.zl = p.zr = 1; };
    const crouch = (c) => { p.y += c; p.fly -= c; p.fry -= c; };
    const tremble = (a) => { p.x += a * Math.sin(t * 53); p.hdy += 0.6 * a * Math.sin(t * 41); };
    if (f <= 8) {                                                       // simmering: a pout, then clenched teeth
      p.expr = 'angry'; p.mouth = f <= 4 ? 'pout' : 'teeth'; p.eyes = f <= 2 ? 'open' : null;
      fist(9.5, -2.5);
      if (f >= 3) tremble(0.3);
    } else if (f <= 16) {                                               // squeezing: eyes shut tight, shoulders up
      p.expr = 'furious';
      fist(9, -3.4); p.hdy += 0.7; crouch(0.6); tremble(0.5);
    } else if (f <= 20) {                                               // the ring winds up round him, his mouth opens
      p.expr = 'furious'; p.mouth = f >= 19 ? 'bigah' : 'teeth';
      fist(10, -2.4); crouch(0.8); tremble(0.6);
    } else if (f <= 42) {                                               // powered up, roaring
      p.expr = EM_SCREAM.has(f) ? 'furious' : 'angry'; p.mouth = E.flash ? 'teeth' : 'bigah';
      fist(10.5, -2.2); crouch(0.6); p.hdy -= 0.4;
      if (f === 21) { p.sx = 1.06; p.sy = 0.94; }                        // the burst
      tremble(0.45);
    } else {                                                            // the white form: he floats, arms down, a cold glare
      p.expr = 'angry'; p.mouth = 'frown';
      fist(9.6, -2.2); p.flx = -3.4; p.frx = 3.4;
      p.y -= E.hover;
      strikePose(p, t, E);
    }
  }
  // the forms: the whole of him redrawn in one set of colours, by palette key
  const lum = (c) => (0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2]) / 255;
  const FORMS = {
    white(k, c) {                                                       // white all over, navy lines, the kumma's pattern in blue
      if (k === 'O' || k === 'E') return [28, 42, 108];
      if (k === 'R' || k === 'r' || k === 'M') return [64, 96, 196];
      if (k === 'H') return [238, 243, 255];                            // his hair white, its curls blue
      if (k === 'h') return [120, 150, 218];
      const w = ss((lum(c) - 0.2) / 0.55);
      return [Math.round(182 + 73 * w), Math.round(204 + 51 * w), Math.round(246 + 9 * w)];
    },
    navy(k, c) {                                                        // the navy flash: a navy figure in pale blue lines
      if (k === 'O' || k === 'E') return [156, 192, 255];
      if (k === 'W') return [240, 246, 255];
      return lum(c) > 0.5 ? [36, 46, 112] : [22, 28, 76];
    },
    flash(k, c) {                                                       // the white flash in the gold aura: cream, golden lines
      if (k === 'O' || k === 'E') return [178, 122, 42];
      if (k === 'R' || k === 'r') return [232, 190, 104];
      return lum(c) > 0.5 ? [255, 251, 236] : [246, 230, 186];
    },
  };
  const FORM_LUTS = new Map();
  function formLut(L, form) {
    const key = L.key + '|' + form;
    let F = FORM_LUTS.get(key);
    if (F) return F;
    const lut = new Uint8ClampedArray(L.lut.length);
    R.KEYS.forEach((k, i) => {
      if (!i) return;
      const c = FORMS[form](k, [L.lut[i * 4], L.lut[i * 4 + 1], L.lut[i * 4 + 2]]);
      lut[i * 4] = c[0]; lut[i * 4 + 1] = c[1]; lut[i * 4 + 2] = c[2]; lut[i * 4 + 3] = 255;
    });
    F = { key, lut };
    FORM_LUTS.set(key, F);
    return F;
  }
  function emoteForm(items) {
    const E = KH.rage;
    if (!E || E.out) return items;
    const form = E.frame >= EM_SEQ.blue ? 'white' : E.flash === 'navy' ? 'navy' : E.flash === 'white' ? 'flash' : null;
    return form ? items.map((it) => Object.assign({}, it, { L: formLut(it.L || baseLut(), form) })) : items;
  }
  function drawEmoteFx(C, front) {                                      // this drawing's effects, round his feet on his ledge
    const E = KH.rage;
    if (!E || E.out || !EMIMG || !EMIMG.complete) return;
    const m = EM, k = (E.frame - 1) * m.per + (front ? 1 : 0), c = k % m.cols, r = Math.floor(k / m.cols);
    g.setTransform(C[0], 0, 0, C[3], C[4], C[5]);
    g.imageSmoothingEnabled = false;
    g.drawImage(EMIMG, c * m.tw, r * m.th, m.tw, m.th, KH.x - m.anchor[0], rageY() - m.anchor[1], m.tw, m.th);
  }
  // its light: the air dims and glows round him only, the white flash and the bolt's flash too (never your whole screen)
  function drawEmoteLight(C, t, front) {
    const E = KH.rage, x = KH.x, fy = rageY(), cy = fy - 26;
    g.setTransform(C[0], 0, 0, C[3], C[4], C[5]);
    const halo = (r, rgb, a) => {
      const gr = g.createRadialGradient(x, cy, 4, x, cy, r);
      gr.addColorStop(0, `rgba(${rgb},${a.toFixed(3)})`); gr.addColorStop(1, `rgba(${rgb},0)`);
      g.fillStyle = gr; g.fillRect(x - r, cy - r, r * 2, r * 2);
    };
    if (!front) {
      const dim = E.flash === 'navy' ? 0.32 : 0.1 * E.glow;
      if (dim > 0.01) halo(120, '12,8,30', dim * 1.6);
      if (E.glow > 0.02) {                                              // the glow round him and on his ledge
        const [r0, g0, b0] = E.glowCol, rr = 58;
        g.save(); g.globalCompositeOperation = 'lighter';
        const gr = g.createRadialGradient(x, cy, 2, x, cy, rr);
        gr.addColorStop(0, `rgba(${r0},${g0},${b0},${(0.34 * E.glow).toFixed(3)})`); gr.addColorStop(1, `rgba(${r0},${g0},${b0},0)`);
        g.fillStyle = gr; g.fillRect(x - rr, cy - rr, rr * 2, rr * 2);
        const gf = g.createRadialGradient(x, fy, 1, x, fy, 44);
        gf.addColorStop(0, `rgba(${r0},${g0},${b0},${(0.38 * E.glow).toFixed(3)})`); gf.addColorStop(1, `rgba(${r0},${g0},${b0},0)`);
        g.fillStyle = gf; g.translate(x, fy); g.scale(1, 0.3); g.translate(-x, -fy); g.fillRect(x - 44, fy - 44, 88, 88);
        g.restore();
      }
      return;
    }
    if (E.flash === 'white') halo(110, '255,250,230', 0.3);
    if (E.boltT != null && t - E.boltT < 0.3) {                         // he turns white: a bolt from high above him onto him
      const age = t - E.boltT, hy = fy - 56;
      if (!E.bolt || t - (E.boltAt || 0) > 0.045) { E.bolt = makeBolt(x + (Math.random() * 2 - 1) * 14, Math.max(-2, hy - 120), x, hy, 7, 5); E.boltAt = t; }
      if (Math.floor(age / 0.04) % 3 !== 2) strokeBolt(E.bolt, '#FFFFFF', 'rgba(140,190,255,0.75)', 2.0);
      halo(115, '220,235,255', 0.85 * Math.exp(-age * 12));
    }
  }


  // ---------------------------------------------------------------- his ultra rage strikes a window
  // In the white form he turns on a
  // window (an Explorer window first, else the one in front; the window he stands on only when it
  // is the only one), raises his hand, and a bolt of his lightning hits it. Main took a picture of it as the power built;
  // at the hit main minimizes the real window (never closes it: it waits in the taskbar, nothing in it lost) and this
  // page burns its picture away where it stood, in the look picked in the tray (app/burn-fx.js). All of it is drawn on
  // a layer over the whole screen (FX).
  // Off with the tray's "Rage burns a window" (S.rageBurns).
  const STRIKE_AT = 4.4, CHARGE = 0.3, BOLT = 0.45;
  const FX = { cv: null, g: null, shots: new Map(), burn: null, on: false };
  function fxLayer() {
    if (FX.cv) return FX.g;
    const c = document.createElement('canvas');
    Object.assign(c.style, { position: 'fixed', left: '0', top: '0', width: '100%', height: '100%', pointerEvents: 'none', zIndex: '4', display: 'none' });
    document.body.appendChild(c);
    FX.cv = c; FX.g = c.getContext('2d');
    return FX.g;
  }
  const dip = (cells) => cells / kDip();
  function strikeTarget(also = () => true) {
    const ok = WD.rects.filter((r) => also(r) && r.normal && !r.fav && r.w > 110 && r.h > 80 && r.x + r.w > 30 && r.x < WD.W - 30 && r.y < WD.floor.y - 30 && r.y + r.h > 20);
    if (!ok.length) return null;
    const rank = (r) => (r.cls === 'CabinetWClass' ? 0 : 50) + r.z + (KH.plat && KH.plat.hwnd === r.hwnd ? 20 : 0);
    return ok.sort((a, b) => rank(a) - rank(b))[0];
  }
  function strikeHand(p, dir) {                                          // his striking hand, in page pixels
    const q = R.full(p), k = dir > 0 ? 'r' : 'l';
    const [hx, hy] = KM.ap(R.mm(R.rootMatrix(q), R.bodyMatrix(q)), q['h' + k + 'x'], q['h' + k + 'y']);
    return [dip(hx), dip(hy)];
  }
  // called from emoteStep: the picture asked for as the white form comes, the strike a moment later, the hit
  function strikeStep(t, E) {
    if (E.out) return;
    if (!E.warmed && E.frame >= 3 && S.rageBurns !== false) { E.warmed = true; if (window.KhalfanBurn && window.KhalfanBurn.warm) window.KhalfanBurn.warm(S.rageBurnStyle || 'dust'); }   // (the burn made ready while he simmers)
    if (!E.strikeAsked && E.frame >= EM_SEQ.gold[0] && S.rageBurns !== false) {   // (asked at the gold burst: a first picture can take a second)
      E.strikeAsked = true;
      const tg = strikeTarget();
      if (tg) { E.target = tg; if (desk && desk.rageShot && !REVIEW) desk.rageShot(tg.hwnd); }
    }
    const u = t - E.t0;
    const touched = () => E.touched != null ? strikeTarget((r) => r.hwnd === E.touched && !(E.missed && E.missed.has(r.hwnd))) : null;
    if (E.touched != null && E.touched !== E.touchShot) {                // (its picture asked for at once, so the bolt need not wait)
      E.touchShot = E.touched;
      if (touched() && desk && desk.rageShot && !REVIEW) desk.rageShot(E.touched);
    }
    if (E.target && !E.strike && u >= STRIKE_AT) {
      const tg = touched() || E.target;
      if (tg !== E.target) { E.target = tg; E.touched = null; }
      E.strike = { t0: t, tg, dir: dip(tg.x + tg.w / 2) >= dip(KH.x) ? 1 : -1, hit: false, fired: false };
      sfx('sparkle', 0.4);
    }
    // A grudge: while he is still raging, a window he burned that comes back from the taskbar is struck
    // again, as often as it comes back. A coffee ends it (so does his calming down by himself); each new strike starts
    // his patience for the coffee over.
    // And not only that one: while he rages, every window is his, one at a time: one that was open
    // already, one you open while he is still angry, one that was not there when he got angry. A window whose picture
    // never came is left alone (he would only strike it over and over).
    if (S.rageBurns !== false && u >= STRIKE_AT && (!E.strike || (E.strike.hit && E.strike.done)) && t - (E.lastHitT || -9) > 0.5) {
      const free = (r) => !(E.missed && E.missed.has(r.hwnd)) && !(E.burnedAt && t - (E.burnedAt.get(r.hwnd) ?? -9) < 1.2);   // (one just burned may still be in the last list from main)
      const back = touched() || (E.grudge && WD.rects.find((r) => E.grudge.has(r.hwnd) && free(r))) || strikeTarget(free);
      if (back) {
        if (back.hwnd === E.touched) E.touched = null;
        E.target = back;
        if (desk && desk.rageShot && !REVIEW) desk.rageShot(back.hwnd);
        E.strike = { t0: t, tg: back, dir: dip(back.x + back.w / 2) >= dip(KH.x) ? 1 : -1, hit: false, fired: false, again: true };
        E.waitT = t;                                                      // (his patience starts over; the bubble stays up)
        mark('excl', 0.7); sfx('stomp', 0.4);
      }
    }
    const St = E.strike;
    if (!St || St.hit) return;
    const v = t - St.t0;
    if (v >= CHARGE && !St.fired) { St.fired = true; thunder(); sfx('thud', 0.7); shake(t, 1.0); hitstop(t, 0.06); }
    if (v >= CHARGE + 0.08) {
      const shot = FX.shots.get(St.tg.hwnd);
      if (shot || v > CHARGE + (St.again ? 2.2 : 1.2)) {                // (it waits a moment for the window's picture)
        St.hit = true; St.hitT = t;
        if (shot) {
          startBurn(shot, St.impact || [shot.x + shot.w / 2, shot.y + shot.h / 2]);
          FX.shots.delete(St.tg.hwnd);                                    // (a fresh picture next time it comes back)
          (E.grudge || (E.grudge = new Set())).add(St.tg.hwnd); E.lastHitT = t;
          (E.burnedAt || (E.burnedAt = new Map())).set(St.tg.hwnd, t);
          if (desk && desk.rageBurn && !REVIEW) desk.rageBurn(St.tg.hwnd);
          if (REVIEW && RV.burned) RV.burned(St.tg.hwnd);
          shake(t, 0.8);
        } else (E.missed || (E.missed = new Set())).add(St.tg.hwnd);
        if (!shot) E.lastHitT = t;
      }
    }
  }
  // his pose while he strikes: turned a little toward it, the hand raised at it, open, a kick as the bolt leaves it
  function strikePose(p, t, E) {
    const St = E.strike;
    if (!St) return;
    const v = t - St.t0, a = ss(v / 0.2) * (1 - ss((v - CHARGE - BOLT - 0.15) / 0.35));
    if (a <= 0) return;
    const d = St.dir, k = d > 0 ? 'r' : 'l';
    p['h' + k + 'x'] = lerp(p['h' + k + 'x'], d * 26, a); p['h' + k + 'y'] = lerp(p['h' + k + 'y'], -24, a);
    if (a > 0.3) { p['h' + k] = 'open'; p['z' + k] = 1; }
    p.lean += d * 6 * a; p.yaw = d * 14 * a;
    p.expr = 'furious'; p.mouth = v > CHARGE ? 'bigah' : 'teeth';
    if (v > CHARGE && v < CHARGE + 0.12) p.x -= d * 1.4 * Math.sin((v - CHARGE) / 0.12 * Math.PI);
  }

  // the bolt: a jagged line from his hand to the hit, redrawn every few hundredths of a second, with two branches
  function boltPath(a, b, jag) {
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]), n = Math.max(4, Math.round(len / 26));
    const nx = -(b[1] - a[1]) / (len || 1), ny = (b[0] - a[0]) / (len || 1), pts = [a.slice()];
    for (let i = 1; i < n; i++) {
      const f = i / n, j = (Math.random() * 2 - 1) * jag * Math.sin(Math.PI * f) + (Math.random() * 2 - 1) * 3;
      pts.push([a[0] + (b[0] - a[0]) * f + nx * j, a[1] + (b[1] - a[1]) * f + ny * j]);
    }
    pts.push(b.slice());
    return pts;
  }
  function strokeBoltOn(ctx, pts, w) {
    ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    for (const [col, lw] of [['rgba(110,160,255,.28)', w * 5.5], ['rgba(160,205,255,.6)', w * 2.6], ['#ffffff', w]]) {
      ctx.strokeStyle = col; ctx.lineWidth = lw;
      ctx.beginPath(); pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y))); ctx.stroke();
    }
  }
  function glowAt(ctx, x, y, r, rgb, a) {
    const gr = ctx.createRadialGradient(x, y, 0, x, y, r);
    gr.addColorStop(0, `rgba(${rgb},${a.toFixed(3)})`); gr.addColorStop(1, `rgba(${rgb},0)`);
    ctx.fillStyle = gr; ctx.fillRect(x - r, y - r, r * 2, r * 2);
  }
  function drawStrikeBolt(ctx, t) {
    const E = KH.rage, St = E && E.strike;
    if (!St || St.done || !KH.pose) return;
    const v = t - St.t0;
    const hand = strikeHand(KH.pose, St.dir);
    const tg = FX.shots.get(St.tg.hwnd) || { x: dip(St.tg.x), y: dip(St.tg.y), w: dip(St.tg.w), h: dip(St.tg.h) };
    if (!St.impact) St.impact = [clamp(hand[0], tg.x + tg.w * 0.12, tg.x + tg.w * 0.88), clamp(hand[1], tg.y + tg.h * 0.18, tg.y + tg.h * 0.82)];
    ctx.save(); ctx.globalCompositeOperation = 'lighter';
    if (v < CHARGE) glowAt(ctx, hand[0], hand[1], 8 + 18 * (v / CHARGE), '150,200,255', 0.55 * (v / CHARGE));   // gathering in his hand
    else if (v < CHARGE + BOLT || !St.hit) {
      if (!St.pts || t - St.ptsT > 0.045) {
        St.pts = boltPath(hand, St.impact, 22); St.ptsT = t;
        St.br = [0, 1].map(() => { const i = 1 + Math.floor(Math.random() * (St.pts.length - 2)), o = St.pts[i], a = Math.atan2(St.impact[1] - hand[1], St.impact[0] - hand[0]) + (Math.random() < 0.5 ? -1 : 1) * (0.5 + Math.random() * 0.5);
          return boltPath(o, [o[0] + Math.cos(a) * (40 + Math.random() * 60), o[1] + Math.sin(a) * (40 + Math.random() * 60)], 10); });
      }
      if (Math.floor((v - CHARGE) / 0.04) % 4 !== 3) {
        for (const b of St.br) strokeBoltOn(ctx, b, 1.2);
        strokeBoltOn(ctx, St.pts, 2.4);
      }
      glowAt(ctx, hand[0], hand[1], 26, '170,210,255', 0.5);
      glowAt(ctx, St.impact[0], St.impact[1], 70, '200,225,255', 0.45);
    } else St.done = true;
    if (St.hitT != null) { const age = t - St.hitT; if (age < 0.5) glowAt(ctx, St.impact[0], St.impact[1], 170, '255,250,235', 0.85 * Math.exp(-age * 7)); }   // the flash of the hit
    ctx.restore();
  }

  // the burn itself is app/burn-fx.js, in four looks: real fire, glass shatter, dust, pixel fire, picked in the
  // tray's "Burn look" (S.rageBurnStyle). Dust is the default.
  function startBurn(shot, impact) {
    const KB = window.KhalfanBurn, St = KH.rage && KH.rage.strike;
    if (!KB) return;
    FX.burn = KB.start(S.rageBurnStyle || 'dust', shot, impact, T, {
      dpr: DPR, cell: 1 / kDip(), dir: St ? St.dir : 1, floor: dip(WD.floor.y),
      audio: AUD.ctx ? { ctx: AUD.ctx, master: AUD.master, on: !!S.sound } : null,
    });
    if (!FX.burn) sfx('whoosh', 0.9);
  }
  function drawBurn(ctx, t) {
    if (FX.burn && !window.KhalfanBurn.draw(ctx, FX.burn, t)) FX.burn = null;
  }
  const fxActive = () => !!((KH.rage && KH.rage.strike && !KH.rage.strike.done) || FX.burn);
  function fxFrame(t) {
    const active = fxActive();
    let ctx = null;
    if (REVIEW) {                                                        // (on a clear layer of its own, as live, then over the stage)
      if (!active) return;
      ctx = fxLayer();
      if (FX.cv.width !== cv.width || FX.cv.height !== cv.height) { FX.cv.width = cv.width; FX.cv.height = cv.height; }
      ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, FX.cv.width, FX.cv.height);
    } else {
      if (!active) { if (FX.on) { FX.g.setTransform(1, 0, 0, 1, 0, 0); FX.g.clearRect(0, 0, FX.cv.width, FX.cv.height); FX.cv.style.display = 'none'; FX.on = false; } return; }
      ctx = fxLayer();
      const W = Math.round(innerWidth * DPR), H = Math.round(innerHeight * DPR);
      if (FX.cv.width !== W || FX.cv.height !== H) { FX.cv.width = W; FX.cv.height = H; }
      if (!FX.on) { FX.cv.style.display = 'block'; FX.on = true; }
      ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, W, H);
    }
    ctx.save(); ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    drawBurn(ctx, t);
    drawStrikeBolt(ctx, t);
    ctx.restore();
    if (REVIEW) { g.save(); g.setTransform(1, 0, 0, 1, 0, 0); g.drawImage(FX.cv, 0, 0); g.restore(); }
  }

  // ---------------------------------------------------------------- the coffee that calms him (the game's)
  // a bubble with a steaming finjan pops up over him; drag the cup onto him (or tap the bubble) and it flies to his hands;
  // the power goes out of him in steam, he sips twice with his eyes shut, then "aah", hearts, a happy hop
  const SV = { FLY: 0.3, SIP1: 0.6, SIP2: 1.3, AAH: 1.8, HOP: 2.6, GONE: 3.0, END: 3.5 };
  const brew = () => KH.rage || null;
  function coffeePose(p, t, v) {
    const G0 = brew();
    if (v >= SV.GONE && !G0.gone) { G0.gone = true; const [hx, hy] = KM.ap(R.mm(R.rootMatrix(R.full(p)), R.bodyMatrix(R.full(p))), -9.6, -3.4); floaty('spark', hx, hy - 4, 4); sfx('sparkle', 0.4); }
    // the cup is held at his chest, then up beside his face, tipped to his mouth
    const atMouth = ss(win(v, SV.SIP1 - 0.25, SV.SIP1)) * (1 - ss(win(v, SV.AAH - 0.2, SV.AAH + 0.05)));
    p.hlx = lerp(-9.6, -17.5, atMouth); p.hly = lerp(-3.4, -11.5, atMouth); p.hl = 'open'; p.zl = 1;
    G0.sip = atMouth;
    const tip = bump(v, SV.SIP1, SV.SIP1 + 0.45) + bump(v, SV.SIP2, SV.SIP2 + 0.45);   // he tips his head back to drink
    p.hrot -= 5 * tip; p.hdy -= 0.6 * tip;
    for (const [k, at] of [[1, SV.SIP1], [2, SV.SIP2]]) if (v >= at && G0.sipped < k) { G0.sipped = k; sfx('sip', 0.7); }
    if (v < SV.SIP1 - 0.25) p.expr = 'surprise';                        // a coffee? for me?
    else if (v < SV.AAH) p.expr = 'calm';                               // eyes shut, drinking it in
    else if (v < SV.HOP) {
      p.expr = 'relief';
      if (!G0.aah) {
        G0.aah = true; sfx('heart', 0.45);
        const top = KM.ap(R.rootMatrix(R.full(p)), 0, -50); floaty('heart', top[0], top[1], 3);
      }
      const ex = bump(v, SV.AAH, SV.AAH + 0.6);                         // a long breath out
      p.sy = (p.sy || 1) * (1 - 0.04 * ex); p.hdy += 0.5 * ex;
    } else {
      p.expr = 'happy';
      const hp = bump(v, SV.HOP, SV.HOP + 0.36);
      p.y -= 4 * hp; p.fly -= 1.3 * hp; p.fry -= 1.3 * hp;
      if (!G0.hopped) { G0.hopped = true; sfx('hop', 0.45); }
    }
  }
  // give him the coffee: a tap on the bubble, or the cup dropped on him; dropped anywhere else it floats back
  function giveCoffee(d) {
    const G0 = brew();
    if (!G0 || G0.served) return;
    const c = G0.cup, fy = rageY();
    const onHim = c && Math.abs(c.x - KH.x) < 32 && c.y > fy - 70 - (G0.hover || 0) && c.y < fy + 6;
    if (!d.moved || onHim) {
      G0.served = true; G0.serveT = T; G0.awaiting = false;
      G0.cupFrom = c ? [c.x, c.y] : G0.prompt ? [G0.prompt.x, G0.prompt.cy] : [KH.x, fy - 70];
      G0.cup = null;
      sfx('pop', 0.5);
      BR.touched = T;
    } else if (c) { c.held = false; c.ret = T; c.rx = c.x; c.ry = c.y; G0.waitT = Math.max(G0.waitT || 0, T - EM_WAIT + 8); sfx('tick', 0.3); }   // (you were giving it to him: a few seconds more)
  }
  // is (x, y) on the coffee bubble?
  function overCoffee(x, y) {
    const B = brew();
    if (!B || !B.awaiting || !B.prompt) return false;
    const P0 = B.prompt;
    return Math.abs(x - P0.x) < P0.w / 2 + 4 && Math.abs(y - P0.y) < P0.h / 2 + 6;
  }
  let FJ = null;
  const finjanSpr = () => FJ || (FJ = R.sprite(R.T.FINJAN, 3.5, 5));
  function drawFinjan(C, x, y, k, t, steam = true) {                    // the cup, its bottom at (x, y), with two curls of steam
    drawItems([{ spr: finjanSpr(), M: KM.mul(KM.T(x, y), KM.S(k, k)) }], C);
    if (!steam) return;
    g.setTransform(C[0], 0, 0, C[3], C[4], C[5]);
    g.fillStyle = 'rgba(255,255,255,0.85)';
    const u2 = Math.max(1, Math.round(k / 2)), a0 = g.globalAlpha;
    for (const sd of [-1, 1]) {
      for (let j = 0; j < 5; j++) {
        const yy = y - 5.6 * k - j * 1.5 * u2 - ((t * 6) % 1.5) * u2;
        const xx = x + sd * 1.3 * k + 1.1 * u2 * Math.sin(j * 1.3 + t * 5 + sd);
        g.globalAlpha = a0 * 0.85 * (1 - j / 5);
        g.fillRect(Math.round(xx), Math.round(yy), u2, u2);
      }
    }
    g.globalAlpha = a0;
  }

  function drawCoffee(C, t) {
    const G0 = brew();
    if (!G0) return;
    const fy = rageY(), k = 2;
    const lift = (G0.hover || 0) + 4;                                    // over him as he floats in the power-up
    const hands = [KH.x - 4, fy - 25 - lift];
    if (G0.awaiting) {
      const age = t - G0.askedT;
      // the shared pixel bubble (playroom/js/bubble.js): pops in by steps, bobs a cell, hops when he has waited a while
      const grow = window.KhalfanBubble.grow(age), w = Math.round(22 * grow), h = Math.round(19 * grow);
      const top = KH.pose ? KM.ap(R.rootMatrix(R.full(KH.pose)), 0, -52) : [KH.x, fy - 56 - lift];   // over his kumma
      const tx = Math.round(clamp(top[0], w / 2 + 4, WD.W - w / 2 - 4));
      const hop = age > 3 && ((age - 3) % 1.2) < 0.1 ? 1 : 0;
      const y1 = Math.max(Math.round(top[1]) - 4, h + 3) + Math.round(Math.sin(t * 3)) - hop, y0 = y1 - h + 1, x0 = tx - (w >> 1);
      G0.prompt = { x: tx, y: (y0 + y1) / 2, w, h, cy: y1 - 2 };
      g.setTransform(C[0], 0, 0, C[3], C[4], C[5]);
      window.KhalfanBubble.box(g, x0, y0, w, h, 1, { side: 'down', at: tx - x0 });
      if (!G0.cup && grow >= 1) drawFinjan(C, tx, y1 - 2, k, t);
      if (!G0.cup && age > 2.5) {                                       // the hint: a ghost cup slides down to his hands now and then
        const ph2 = ((age - 2.5) % 1.8) / 1.8;
        if (ph2 < 0.7) {
          const f2 = ss(ph2 / 0.7);
          g.globalAlpha = 0.5 * (1 - f2 * f2);
          drawFinjan(C, lerp(tx, hands[0], f2), lerp(y1 - 2, hands[1], f2) - 10 * Math.sin(Math.PI * f2), k * lerp(1, 0.8, f2), t, false);
          g.globalAlpha = 1;
        }
      }
    } else G0.prompt = null;
    if (G0.cup) {                                                       // in your hand, or floating back to the bubble
      const c = G0.cup;
      let cx = c.x, cy = c.y;
      if (!c.held && c.ret != null) {
        const f2 = ss((t - c.ret) / 0.25);
        const P0 = G0.prompt || { x: KH.x, cy: fy - 66 };
        cx = lerp(c.rx, P0.x, f2); cy = lerp(c.ry, P0.cy, f2);
        if (f2 >= 1) G0.cup = null;
      }
      drawFinjan(C, cx, cy, k, t);
    }
    if (G0.served && t - G0.serveT < SV.FLY) {                          // given: it flies to his hands
      const f2 = ss((t - G0.serveT) / SV.FLY);
      drawFinjan(C, lerp(G0.cupFrom[0], hands[0], f2), lerp(G0.cupFrom[1], hands[1], f2) - 10 * Math.sin(Math.PI * f2), k * lerp(1, 0.7, f2), t);
    }
  }
  // the finjan in his left hand while he drinks, a size up so it reads, tipped as he sips
  function drawCupInHand(q, C, t) {
    const B = brew();
    if (!B || !B.out || T - B.serveT < SV.FLY || T - B.serveT >= SV.GONE) return;
    const [hx, hy] = KM.ap(R.mm(R.rootMatrix(q), R.bodyMatrix(q)), q.hlx, q.hly);
    const tilt = 38 * (B.sip || 0), k = 1.6;
    drawItems([{ spr: finjanSpr(), M: KM.mul(KM.mul(KM.T(hx + 0.5, hy + 1.6), KM.R(tilt)), KM.S(k, k)) }], C);
    if ((B.sip || 0) < 0.3) {                                           // steam off it while he holds it at his chest
      g.setTransform(C[0], 0, 0, C[3], C[4], C[5]);
      g.fillStyle = 'rgba(255,255,255,0.8)';
      for (let j = 0; j < 4; j++) {
        g.globalAlpha = 0.8 * (1 - j / 4);
        g.fillRect(Math.round(hx + 0.8 * Math.sin(j * 1.4 + t * 5)), Math.round(hy - 6 - j * 1.4 - (t * 6) % 1.4), 1, 1);
      }
      g.globalAlpha = 1;
    }
  }
  function makeBolt(x0, y0, x1, y1, step = 6, jag = 4.5) {
    const pts = [[x0, y0]];
    const n = Math.max(2, Math.round(Math.hypot(x1 - x0, y1 - y0) / step));
    for (let i = 1; i < n; i++) {
      const f = i / n;
      pts.push([x0 + (x1 - x0) * f + (Math.random() * 2 - 1) * jag, y0 + (y1 - y0) * f + (Math.random() * 2 - 1) * jag * 0.3]);
    }
    pts.push([x1, y1]);
    return pts.map(([x, y]) => [Math.round(x) + 0.5, Math.round(y) + 0.5]);
  }
  function strokeBolt(pts, core, glow, w) {
    g.lineJoin = 'miter'; g.lineCap = 'square';
    for (const [col, lw] of [[glow, w * 2.6], [core, w]]) {
      g.strokeStyle = col; g.lineWidth = lw;
      g.beginPath(); pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); g.stroke();
    }
  }
  function drawTemperMarks(q, t, level, C) {
    const MR = R.rootMatrix(q);
    const [bx, by] = KM.ap(MR, 0, -14), [hx, hy] = KM.ap(MR, 0, -34);
    const fl = Math.floor(t * 14) % 2;
    g.setTransform(C[0], 0, 0, C[3], C[4], C[5]);
    g.fillStyle = 'rgba(46,28,18,0.85)';
    for (const sd of [-1, 1]) for (let k = 0; k < 3; k++) {
      const x = bx + sd * (17 + k * 2.5 + fl), y = by - 6 + k * 3 + (fl ? 1 : 0);
      g.fillRect(Math.round(x), Math.round(y), 1, 4);
    }
    if (level >= 2) {
      g.fillStyle = '#E5322D';
      for (let k = 0; k < 7; k++) {
        const a = -Math.PI * (0.08 + 0.84 * k / 6) + 0.12 * Math.sin(t * 9 + k);
        const r0 = 31 + fl, r1 = r0 + 4;
        for (let r = r0; r <= r1; r += 1) g.fillRect(Math.round(hx + Math.cos(a) * r * 1.15), Math.round(hy + Math.sin(a) * r), 1, 1);
      }
    }
  }
  function thunder() {
    if (!S.sound || !AUD.ctx || !AUD.noise) return;
    const c = AUD.ctx, now = c.currentTime;
    const crack = c.createBufferSource(); crack.buffer = AUD.noise;
    const hp = c.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 1200;
    const cg = c.createGain();
    cg.gain.setValueAtTime(0.0001, now); cg.gain.exponentialRampToValueAtTime(0.8, now + 0.005); cg.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
    crack.connect(hp); hp.connect(cg); cg.connect(AUD.master); crack.start(now); crack.stop(now + 0.3);
    const rum = c.createBufferSource(); rum.buffer = AUD.noise; rum.loop = true;
    const lp = c.createBiquadFilter(); lp.type = 'lowpass';
    lp.frequency.setValueAtTime(1400, now); lp.frequency.exponentialRampToValueAtTime(110, now + 1.6);
    const rg = c.createGain();
    rg.gain.setValueAtTime(0.0001, now); rg.gain.exponentialRampToValueAtTime(0.9, now + 0.03); rg.gain.exponentialRampToValueAtTime(0.001, now + 2.4);
    rum.connect(lp); lp.connect(rg); rg.connect(AUD.master); rum.start(now); rum.stop(now + 2.5);
  }
  function roar(level) {
    if (!AUD.roarG) return;
    const now = AUD.ctx.currentTime;
    AUD.roarG.gain.setTargetAtTime(S.sound ? clamp(level) * 0.4 : 0, now, 0.08);
    AUD.roarF.frequency.setTargetAtTime(420 + 260 * Math.random(), now, 0.05);
  }

  // a speech bubble over his head, in pixels on his grid (playroom/js/bubble.js, the game's too); the angry one has a
  // red rim, red words and a throbbing anger mark, and it trembles a cell
  function drawBubble(headM, C) {
    const B = KH.bubble;
    if (!B) return;
    const u = T - B.t0;
    if (u > B.dur) { KH.bubble = null; return; }
    const KB = window.KhalfanBubble, angry = B.stage === 2, look = angry ? KB.ANGRY : KB.PLAIN;
    const fs = 7.2, grow = KB.grow(u);
    g.setTransform(C[0], 0, 0, C[3], C[4], C[5]);
    g.font = `800 ${fs}px Alexandria, "Segoe UI", sans-serif`;
    g.direction = 'rtl';
    const tw = g.measureText(B.text).width;
    const bw = Math.round((Math.ceil(tw) + 8) * grow), bh = Math.round((Math.ceil(fs) + 7) * grow);
    const head = KM.ap(headM, 0, -14), top = KM.ap(headM, 0, -36);   // his face; just over his kumma
    let cx = head[0], cy = top[1] - bh / 2 - 4, tail = 'down';
    if (cy - bh / 2 < 3) {                                               // no room above him: beside his face instead
      tail = head[0] > WD.W / 2 ? 'right' : 'left';
      cx = head[0] + (tail === 'left' ? 1 : -1) * (bw / 2 + 30); cy = head[1];
    }
    cx = clamp(cx, bw / 2 + 4, WD.W - bw / 2 - 4); cy = clamp(cy, bh / 2 + 4, WD.H - bh / 2 - 4);
    const ease = B.px == null ? 1 : 1 - Math.exp(-Math.max(0, T - B.pt) * 7);
    B.px = B.px == null ? cx : lerp(B.px, cx, ease); B.py = B.py == null ? cy : lerp(B.py, cy, ease); B.pt = T;
    const jx = angry ? Math.round(0.7 * Math.sin(T * 53)) : 0, jy = angry ? Math.round(0.7 * Math.sin(T * 41)) : 0;
    const x0 = Math.round(B.px - bw / 2) + jx, y0 = Math.round(B.py - bh / 2) + jy;
    const tl = tail === 'down' ? { side: 'down', at: Math.round(bw / 2 + (head[0] - B.px) * 0.3) } : { side: tail, at: Math.round(bh / 2) + 1 };
    g.save();
    g.globalAlpha = 1 - ss((u - (B.dur - 0.25)) / 0.25);
    KB.box(g, x0, y0, bw, bh, 1, tl, look);
    if (grow >= 1) {
      g.fillStyle = look.text; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText(B.text, x0 + bw / 2, y0 + (bh - 1) / 2);
      if (angry) KB.mark(g, x0 + bw - 1, y0, 1, T);
    }
    g.restore();
  }

  // ---------------------------------------------------------------- held: picked up with the mouse, or riding the cursor
  const VS = 0.45;                                                      // desktop cells are bigger than the game room's
  // the hand: how fast it goes and how hard it pulls, smoothed over a few hundredths of a second (worked out exactly for
  // each frame, so a 1000 Hz mouse, a slow one, 60 or 120 frames all feel the same)
  function handStep(H, t, dt) {
    // (riding, the cursor comes by post from main.js, two places in one frame and none in the next: he follows the line
    // through them, a moment behind, and his own speed makes up the moment)
    const [cx, cy] = H.ride ? cursorAt(t - RIDE_LAG) : [mouse.x, mouse.y];
    if (H.mx == null) {
      H.mx = H.hx = H.gx = cx; H.my = H.hy = H.gy = cy; H.gvx = H.gvy = 0;
      if (H.ride && KH.pose) { const g0 = KM.ap(R.rootMatrix(R.full(KH.pose)), H.pvx, H.pvy); H.ox = g0[0] - cx; H.oy = g0[1] - cy; }
    }
    if (dt <= 0) return;
    const w = 55, ex = Math.exp(-w * dt);
    const axis = (m0, m1, h0, v0) => {                                   // a critically damped follower of a hand moving steadily from m0 to m1
      const u = (m1 - m0) / dt, d = h0 - m0 + 2 * u / w, dv = v0 - u, j = (dv + w * d) * dt;
      return [m1 - 2 * u / w + (d + j) * ex, u + (dv - w * j) * ex];
    };
    const [hx, vx] = axis(H.mx, cx, H.hx, H.vx), [hy, vy] = axis(H.my, cy, H.hy, H.vy);
    H.ax = clamp((vx - H.vx) / dt, -30000, 30000); H.ay = clamp((vy - H.vy) / dt, -30000, 30000);
    H.hx = hx; H.hy = hy; H.vx = vx; H.vy = vy;
    H.mx = cx; H.my = cy;
    if (!H.ride) return;
    const n = Math.max(1, Math.ceil(dt * 240)), h = dt / n, r = 40;
    for (let i = 0; i < n; i++) {
      const dx = cx - H.gx, dy = cy - H.gy;
      H.gvx += r * r * dx * h; H.gvy += r * r * dy * h;
      H.gx += (H.gvx + 2 * r * dx) * h; H.gy += (H.gvy + 2 * r * dy) * h;
    }
  }
  const RIDE_LAG = 0.02;
  // where the cursor was at time t, on the line through the places main.js sent (and a little way on along it if the next
  // one is late)
  function cursorAt(t) {
    const mh = mouse.hist;
    let i = mh.length - 1;
    if (i < 1) return [mouse.x, mouse.y];
    while (i > 1 && mh[i - 1][0] > t) i--;
    const a = mh[i - 1], b = mh[i], d = clamp(b[0] - a[0], 0.004, 0.045), late = t - b[0];
    const f = late <= 0 ? clamp(1 + late / d) : 1 + (late < 0.018 ? late : Math.max(0, 0.036 - late)) / d;
    return [lerp(a[1], b[1], f), lerp(a[2], b[2], f)];
  }
  function heldPose(t, dt) {
    const H = KH.held;
    handStep(H, t, dt);
    // he hangs from your hand like a body, not a bead on a string: taken by the kumma he swings, by the tummy he only
    // sways. His weight sits low, so held anywhere above his shoes he hangs more or less upright
    const vx0 = 0 - H.pvx, vy0 = -4 - H.pvy;
    const L = Math.max(6, Math.hypot(0 - H.pvx, -20 - H.pvy)), Lh = Math.max(9, Math.hypot(vx0, vy0)), arm = Lh / (Lh * Lh + 250);
    const eq = Math.atan2(vx0, vy0) * 180 / Math.PI;
    let phi = (H.rot - eq) * Math.PI / 180;
    const ax = (H.ax || 0) * VS * (H.ride ? 0.35 : 1);
    if (dt > 0) {
      const sub = Math.max(1, Math.ceil(dt * 240)), h = dt / sub, damp = H.ride ? 4.2 : 1.9;   // riding by his kumma: a gentle dangle, not a spin
      const pull = clamp(460 - 0.3 * (H.ay || 0), 120, 1500) * arm;      // lifted fast he is heavier, let down fast lighter
      const push = 2100 * Math.tanh((0.3 * (H.ax || 0) + 0.45 * H.vx) / 2100) * (H.ride ? 0.35 : 1) * arm;   // pulled along he trails behind, stopped he swings on (a wild tug swings him high, not round and round)
      // whirled round and round (the hand's direction keeps turning the same way) he goes round with it; a shake to and fro does not count
      const v2 = H.vx * H.vx + H.vy * H.vy, going = v2 > 14000 && !H.ride ? clamp((H.vx * H.ay - H.vy * H.ax) / v2, -20, 20) : 0;
      H.whirl = lerp(H.whirl || 0, going, 1 - Math.exp(-dt * 4));
      const round = 9 * clamp((Math.abs(H.whirl) - 4) / 4);
      for (let k = 0; k < sub; k++) {
        H.w += (-pull * Math.sin(phi) + push * Math.cos(phi) - (damp + 0.1 * Math.abs(H.w)) * H.w + round * (0.85 * H.whirl - H.w)) * h;
        phi += H.w * h;
      }
      if (H.ride && Math.abs(phi) > 0.9) { phi = Math.sign(phi) * 0.9; H.w *= Math.exp(-dt * 70); }
    }
    H.rot = eq + phi * 180 / Math.PI;
    const p = stand(0, 0, 0);
    p.pvx = H.pvx; p.pvy = H.pvy; p.rot = wrapd(H.rot);
    const u = t - H.t0, hgt = H.hgt == null ? 20 : H.hgt;                // (his height over the floor, as last placed)
    const hvx = H.vx * VS, hvy = H.vy * VS;
    const E0 = Math.hypot(hvx, hvy) + Math.abs(H.w) * L * 0.6;
    H.energy = lerp(H.energy || 0, E0, 1 - Math.exp(-dt * 5));
    const E = H.energy;
    H.still = E < 28 ? (H.still || 0) + dt : 0;
    const spin = Math.abs(H.w);
    H.spinAcc = clamp((H.spinAcc || 0) + (spin > 5.5 ? dt : -dt * 0.5), 0, 3);
    if (!H.ride) addAnger(dt * (clamp((E - 90) / 300) * 0.42 + (spin > 5.5 ? 0.25 : 0)));
    // the mood: each one is a little harder to leave than to enter, so he never dithers between two
    const was = H.mood, over = (v, m, on, off) => v > (was === m ? off : on);
    let want;
    if (H.ride) want = over(E, 'scared', 300, 230) ? 'scared' : 'joy';      // his own idea: it is all fun
    else if (over(H.spinAcc, 'dizzy', 0.9, 0.4)) want = 'dizzy';
    else if (u < 0.45) want = 'surprise';
    else if (over(E, 'scared', 340, 250) || (over(hgt, 'scared', 140, 120) && over(E, 'scared', 140, 100))) want = 'scared';
    else if (over(E, 'joy', 75, 48)) want = 'joy';
    else if (hgt < (was === 'floor' ? 13 : 9)) want = 'floor';
    else if (over(hgt, 'high', 120, 104)) want = 'high';
    else if (H.still > 1.2) want = 'bored';
    else want = 'nervous';
    const mood = settleMood(H, want, t);
    if (!H.ride) {
      if (mood === 'joy') KH.fun += dt;
      else if (mood === 'scared') { KH.fear += dt * 0.4; KH.fun += dt * 0.4; }
      else if (mood === 'dizzy') KH.fun += dt * 0.3;
      else if (mood === 'high') KH.fear += dt * 0.5;
    }
    const tgt = limbTarget(H.ride ? 'ride' : mood === 'surprise' && (H.caught || H.glad) ? 'joy' : mood);
    const mt = t - (H.moodT || H.t0);
    if (H.ride) {                                                          // one hand on his kumma, the other waving, legs kicking
      tgt.hly += 3 * Math.sin(t * 8); tgt.hlx += 2 * Math.sin(t * 8 + 1);
      const k = Math.sin(t * 7);
      tgt.fly += 1.8 * k; tgt.fry -= 1.8 * k;
    } else if (mood === 'joy') {
      const k = Math.sin(t * 9);
      tgt.fly += 1.6 * k; tgt.fry -= 1.6 * k; tgt.hly += 2.2 * Math.sin(t * 7); tgt.hry += 2.2 * Math.sin(t * 7 + 0.6);
    } else if (mood === 'scared' || mood === 'high') {
      const r = mood === 'scared' ? 15 : 9;
      tgt.fly += -1 + 2.2 * Math.sin(t * r); tgt.fry += -1 + 2.2 * Math.sin(t * r + Math.PI);
      tgt.flx += 1.2 * Math.cos(t * r); tgt.frx += 1.2 * Math.cos(t * r + Math.PI);
      if (mood === 'scared') { tgt.hlx += 2.5 * Math.sin(t * 17); tgt.hrx -= 2.5 * Math.sin(t * 17 + 1); }
    } else if (mood === 'floor' && Math.abs(hvx) > 30) {
      H.runPh = (H.runPh || 0) + Math.abs(hvx) * dt / 7;
      const d = Math.sign(hvx);
      tgt.fly -= 2.6 * Math.max(0, Math.sin(H.runPh)); tgt.fry -= 2.6 * Math.max(0, Math.sin(H.runPh + Math.PI));
      tgt.flx += d * 2 * Math.cos(H.runPh); tgt.frx += d * 2 * Math.cos(H.runPh + Math.PI);
      const stp = Math.floor(H.runPh / Math.PI);
      if (stp !== H.runStep) { H.runStep = stp; sfx('step', 0.15); }
    } else if (mood === 'bored') {
      tgt.fry -= 1.6 * Math.max(0, Math.sin(t * 4.2));
    }
    const stg = KH.angerStage;
    if (stg >= 1 && !H.ride) {
      const w = stg >= 2 ? 1 : 0.6;
      tgt.hly += 3.5 * w * Math.sin(t * 15); tgt.hry += 3.5 * w * Math.sin(t * 15 + Math.PI);
      tgt.fly += 2.2 * w * Math.sin(t * 12); tgt.fry -= 2.2 * w * Math.sin(t * 12);
    }
    addPhysics(tgt, H.rot, clamp(ax, -4000, 4000), clamp((H.ay || 0) * VS, -4000, 4000), hvx, hvy, mood === 'dizzy' ? 1.3 : 1);
    limbsStep(p, tgt, dt);
    p.hl = p.hr = mood === 'bored' ? 'rest' : 'open';
    p.zl = p.zr = 1;
    if (H.ride) p.hr = 'fist';
    if (!H.toes) H.toes = KH.pose ? [KH.pose.fla, KH.pose.fra] : [0, 0];   // (his toes from how they were, mid-step perhaps)
    [KH.limb.flx, KH.limb.frx].forEach((L2, i) => { H.toes[i] = lerp(H.toes[i], clamp(L2[1] * 1.5, -14, 14), 1 - Math.exp(-dt * 24)); });
    [p.fla, p.fra] = H.toes;
    // stretched by the pick-up (a pull and a bounce back), by speed, and by a hard pull up
    if (H.st == null) { H.st = 0; H.stv = H.ride ? 2.5 : 5.5; }
    if (dt > 0) {
      const n = Math.max(1, Math.ceil(dt * 240)), h = dt / n, goal = 0.13 * clamp((E - 60) / 420) + clamp(-(H.ay || 0) * 6e-6, -0.07, 0.09);
      for (let i = 0; i < n; i++) { H.stv += ((goal - H.st) * 520 - H.stv * 19) * h; H.st += H.stv * h; }
    }
    const st = clamp(H.st, -0.12, 0.26);
    p.sy = 1 + st; p.sx = 1 - st * 0.55;
    p.hem = 0.6 + 1.1 * clamp(E / 320);
    p.hrot = clamp(-H.w * 2.6, -12, 12) + (mood === 'bored' ? 6 : 0);
    p.look = Math.abs(hvx) > 40 ? Math.sign(hvx) : 0;
    const stgFace = stg >= 2 ? (Math.floor(t / 0.5) % 2 ? 'furious' : 'angry') : 'angry';
    p.expr = holdFace(H, stg >= 1 && !H.ride ? stgFace : H.ride ? (Math.floor(mt / 0.6) % 2 ? 'yay' : 'laugh') : {
      dizzy: 'dizzy', surprise: H.caught ? 'relief' : H.glad ? 'yay' : 'surprise', scared: 'scared',
      joy: Math.floor(mt / 0.55) % 2 ? 'yay' : 'laugh', floor: Math.abs(hvx) > (H.face === 'laugh' ? 20 : 34) ? 'laugh' : 'curious', high: 'worried',
      bored: mt > 2.2 ? 'whatever' : 'bored', nervous: 'nervous',
    }[mood], t);
    if (p.expr === 'worried') p.eyes = 'lookdown';
    if (stg >= 1 && !H.ride) {
      if (p.expr === 'furious' || p.expr === 'angry') p.mouth = stg >= 2 ? 'bigah' : 'puff';
      p.eyes = null;
      p.hl = p.hr = 'fist';
    }
    H.dizzy = mood === 'dizzy' && stg < 1 && !H.ride;
    meltFrom(p, H.carry, t);
    // the spot you took him by stays right under the cursor (what he moved before the drag began is made up in a blink)
    const k0 = 45 * u, lag = H.ox || H.oy ? (1 + k0) * Math.exp(-k0) : 0;
    pinAt(p, H.pvx, H.pvy, (H.ride ? H.gx + H.gvx * RIDE_LAG : mouse.x) + (H.ox || 0) * lag, (H.ride ? H.gy + H.gvy * RIDE_LAG : mouse.y) + (H.oy || 0) * lag);
    p.x = clamp(p.x, -30, WD.W + 30);
    // held, his shoes keep a little air under them. They leave the floor (or the edge he sat on) in a moment, not between
    // one frame and the next; his kumma stays off it always
    const fl = WD.floor.y - 2, lowF = lowest(p, FOOT_PTS), lowK = lowest(p, KUMMA_PTS), low = Math.max(lowF, lowK);
    if (H.stood == null) H.stood = clamp(lowF - fl, 0, 12);
    const deep = Math.max(lowF - fl - H.stood * (1 - ss(u / 0.18)), lowK - fl);
    if (deep > 0) p.y -= deep;
    H.hgt = fl - Math.min(low, fl);
    whistle(clamp((E - 90) / 320) * 0.9, 480 + H.hgt * 3 + clamp(-hvy, -300, 300) * 0.6);
    return p;
  }

  // ---------------------------------------------------------------- air: thrown, falling, or a jump he meant
  const GRAV = 520;
  // what he lands on: the highest ledge under him. A jump aimed at one file lands on that file only (not on the files
  // above it in the same column), and a hop down off a file falls through it
  function supportBelow(x, yFrom, only, skip) {
    let best = WD.floor;
    for (const Q of WD.plats) {
      if (Q === WD.floor || sameLedge(Q, skip) || (only && Q.kind === 'icon' && !sameLedge(Q, only))) continue;
      if (x >= Q.x0 + 2 && x <= Q.x1 - 2 && Q.y - Math.min(0, Q.dy || 0) >= yFrom - 1 && Q.y < best.y) best = Q;   // (dy: the window came up under him this frame)
    }
    return best;
  }
  function startAir(o) {
    if (!KH.limb && KH.pose) {                                            // his arms and legs go on from where they are (within their reach)
      limbsFrom(KH.pose);
      for (const k of LIMB_KEYS) KH.limb[k][0] = k[0] === 'f' ? clamp(KH.limb[k][0], -9, 9) : k[2] === 'x' ? clamp(KH.limb[k][0], -27, 27) : clamp(KH.limb[k][0], -48, 8);
    }
    KH.air = Object.assign({ rot: 0, w: 0, t0: T, vx: 0, vy: 0, canCatch: true, bounces: 0, age: 0, h: 0, hv: 0, ex: 0, ey: 0, yaw: KH.pose ? wrapd(KH.pose.yaw) : 0 }, o);
    KH.mode = 'air'; KH.held = null; KH.hang = null; KH.sit = null; KH.sitW = 0; KH.peek = null; KH.sink = 0; KH.leap = null; KH.jump = null;
    KH.walkTo = null;
    if (KH.clip) { KH.clip = null; }
    KH.plat = WD.floor; trackPlat(); lastTr = null;
    KH.air.lowPrev = o.y; KH.air.sx = o.x; KH.air.sy = o.y;
    KH.air.ygPrev = o.y - 46;
    if (o.leap) Object.assign(KH.air, { exact: true, tau: 0, x0: o.x, y0: o.y, vy0: o.vy });
  }
  // his weight in the air: a little lighter at the top of a throw, so he hangs there a moment, not of a bounce (A.up: a toss that would
  // leave the screen starts just as fast and is held back on the way up instead)
  const airG = (A, vy) => (A.leap || A.bounces ? GRAV : GRAV * (1 - 0.55 * Math.exp(-((vy / 70) ** 2))) * (A.up > 1 && vy < 0 ? 1 + (A.up - 1) * clamp(-vy / 260) : 1));
  // the same fall run ahead: how long until something is under his feet, and how high he gets
  function fallTime(A) {
    const RM = A.room ? WD.rooms.get(A.room) : null;
    const lx = RM ? RM.x0 + 10 : 10, hx = RM ? RM.x1 - 10 : WD.W - 10, roof = RM ? RM.top + 52 : 56, h = 1 / 60;
    let x = A.x, y = A.y, vx = A.vx, vy = A.vy, tt = 0, top = y;
    while (tt < 4) {
      const a = airG(A, vy), y0 = y;
      y += vy * h + 0.5 * a * h * h; vy += a * h; x += vx * h; tt += h;
      if (x < lx || x > hx) { x = clamp(x, lx, hx); vx *= -0.45; }
      if (y < roof && vy < 0) { y = roof; vy *= -0.3; }
      top = Math.min(top, y);
      if (vy > 0 && y >= (RM ? RM.y : supportBelow(x, y0, A.only, A.skip).y)) break;
    }
    return [tt, top];
  }
  // every throw is a turn that ends on his feet: from the angle and the spin he was let go with, round to upright the way
  // he is already turning, spread over the fall (done a little early, so he sees the ground coming). flip = at least once round
  function planTurn(A, t, flip) {
    const [tt] = fallTime(A);
    const dir = Math.abs(A.w) > 50 ? Math.sign(A.w) : Math.abs(A.vx) > 15 ? Math.sign(A.vx) : wrapd(A.rot) > 0 ? -1 : 1;
    const dur = clamp(tt * 0.86, 0.2, 2.4), near = 360 * Math.round(A.rot / 360);
    let to = 360 * Math.round((A.rot + A.w * Math.min(tt, 1.2) * 0.5) / 360);
    if (flip) {
      to = dir > 0 ? 360 * Math.ceil((A.rot + 230) / 360) : 360 * Math.floor((A.rot - 230) / 360);
      if (dur > 1.45) to += dir * 360;                                   // a high one: twice round
    }
    if (Math.abs(to - A.rot) > dur * 480) to = near;                     // no time for that: the short way up
    A.turn = { u: 0, dur, rot0: A.rot, w0: clamp(A.w, -600, 600), to };
    A.tuck = Math.abs(to - A.rot) > 200;
  }
  function turnStep(A, dt) {
    const B = A.turn, r0 = A.rot;
    if (B && B.u < B.dur) {
      B.u = Math.min(B.dur, B.u + dt);
      const f = B.u / B.dur, e = f * f * f * (10 - 15 * f + 6 * f * f);
      A.rot = B.rot0 + B.w0 * B.dur * f * (1 - f) ** 3 + (B.to - B.rot0) * e;
      A.w = (A.rot - r0) / dt;
    } else {                                                            // upright: held there
      const n = Math.max(1, Math.ceil(dt * 240)), h = dt / n, up = 360 * Math.round(A.rot / 360);
      for (let i = 0; i < n; i++) { A.w += (-(A.rot - up) * 26 - A.w * 5.5) * h; A.rot += A.w * h; }
    }
  }
  // into an edge (the screen's side or top, a window's side or title bar): he goes flat against it for a moment, then
  // comes off it. dir = which way he was going, past = how far beyond it the frame would have taken him
  function hitEdge(t, A, side, dir, sp, past) {
    A.exact = false;
    if (sp > 90) { A.hit = { side, dir, sp, c: 0, cv: sp / 8 }; hitStep(t, Math.min(past / sp, 0.03), A, true); }
    else if (side === 'side') A.vx = -dir * sp * 0.45;
    else A.vy = sp * 0.3;
    if (sp > (side === 'side' ? 300 : 250)) bonk(t, A, side, sp); else if (sp > 40) sfx('thud', 0.3);
  }
  function hitStep(t, dt, A, made) {                                     // (made: the bit of this frame after the touch. He has moved for all of the frame already: only the squash is still to do)
    const B = A.hit, n = Math.max(1, Math.ceil(dt * 480)), h = dt / n;
    for (let i = 0; i < n; i++) { B.cv += (-1150 * B.c - 20 * B.cv) * h; B.c += B.cv * h; }
    if (made) { /* nothing more to go */ } else if (B.side === 'side') { A.vy += GRAV * 0.5 * dt; A.y += A.vy * dt; } else A.x += A.vx * dt * (B.side === 'top' ? 0.7 : 1);
    if (B.c > 0 || B.cv > 0) return;
    A.hit = null;
    if (B.side === 'floor') return;                                      // (his bounce is planned already)
    if (B.side === 'side') { A.vx = -B.dir * B.sp * 0.45; A.w = -B.dir * clamp(B.sp * 0.35, 0, 260); } else A.vy = B.sp * 0.3;
    if (!A.leap) planTurn(A, t, B.side === 'side' && B.sp > 480 && fallTime(A)[0] > 0.8);   // a hard one: head over heels off it
  }
  function faceTo(A, yaw, dt) { const d = wrapd(yaw - A.yaw); A.yaw = wrapd(A.yaw + clamp(d * (1 - Math.exp(-dt * 14)), -720 * dt, 720 * dt)); }
  function airPose(t, dt) {
    const A = KH.air;
    if (A.ground) return groundPose(t, dt);
    if (dt > 0) {
      A.age += dt;
      // (never lost up there: whatever went wrong, he drops in afresh)
      if (A.age > 9 || !Number.isFinite(A.x + A.y + A.rot)) { dropIn(t, Number.isFinite(A.x) ? A.x : null); return airPose(t, 0); }
      const x0 = A.x, y0 = A.y;
      A.vx = clamp(A.vx, -1300, 1300); A.vy = clamp(A.vy, -1300, 1300);   // (whatever threw him: never just a blur)
      if (A.hit) hitStep(t, dt, A);
      else if (A.exact) {                                                 // a jump he planned: the exact arc, so he lands where he aimed
        // off the ground over a few frames (launchLeap), and a little longer at the top: the same path, so he lands where he aimed
        A.tau += dt * (1 - 0.3 * Math.exp(-((A.vy / 90) ** 2))) * (A.push ? Math.min(1, A.push.r0 + (1 - A.push.r0) * (t - A.t0) / A.push.T) : 1);
        if (A.missY != null && A.vy > 0 && A.y - 20 > A.missY) A.canCatch = true;   // the window moved from under him: he grabs for its edge
        A.x = A.x0 + A.vx * A.tau; A.y = A.y0 + A.vy0 * A.tau + 0.5 * GRAV * A.tau * A.tau; A.vy = A.vy0 + GRAV * A.tau;
      } else {
        const gv = airG(A, A.vy);
        A.x += A.vx * dt; A.y += A.vy * dt + 0.5 * gv * dt * dt; A.vy += gv * dt;
      }
      turnStep(A, dt);
      kneesStep(A, dt);
      const RMa = A.room ? WD.rooms.get(A.room) : null;
      if (A.room && (!RMa || A.x < RMa.x0 - 8 || A.x > RMa.x1 + 8)) A.room = null;   // the window went, or moved off, while he was falling in it
      // the sides of the screen, or of the room he is in, and its title bar
      const lx = RMa ? RMa.x0 + 10 : 10, hx = RMa ? RMa.x1 - 10 : WD.W - 10;
      if (!A.hit && (A.x < lx || A.x > hx)) {
        const dir = A.x < lx ? -1 : 1, sp = A.vx * dir;
        if (x0 < lx || x0 > hx) {                                        // let go beyond it: he goes no further, and comes back in
          A.exact = false;
          if (sp > 90) { A.x = x0; hitEdge(t, A, 'side', dir, sp, 0); } else A.vx = -dir * Math.max(140, -sp);
        }
        else if (sp > 0) { const past = Math.abs(A.x - clamp(A.x, lx, hx)); A.x = clamp(A.x, lx, hx); hitEdge(t, A, 'side', dir, sp, past); }
      }
      if (RMa && !A.hit && A.y - 52 < RMa.top && A.vy < 0 && y0 - 52 >= RMa.top - 0.5) { const past = RMa.top + 52 - A.y; A.y = RMa.top + 52; hitEdge(t, A, 'top', -1, -A.vy, past); }
      if (!A.hit && A.vy < 0 && y0 - 52 < 3.5) { A.y = y0; if (A.vy < -90) hitEdge(t, A, 'top', -1, -A.vy, 0); else A.vy = 0; }   // (let go with his head already over the top of the screen)
      else if (!A.hit && A.y - 52 < 4 && A.vy < 0) {
        // the top of the screen, reached gently: he grabs it like a monkey bar instead of bonking it
        if (A.canCatch && !A.trick && Math.abs(wrapd(A.rot)) < 40 && Math.abs(A.vy) < 560 && Math.abs(A.vx) < 520 && WD.bar) { startHang(WD.bar, A, t); return hangPose(t, 0); }
        const past = 4 + 52 - A.y;
        A.y = 4 + 52; hitEdge(t, A, 'top', -1, -A.vy, past);
      }
    }
    const p = stand(0, A.x, A.y);
    const rot = wrapd(A.rot);
    p.pvx = 0; p.pvy = -20; p.rot = rot;
    const speed = Math.hypot(A.vx, A.vy), B = A.turn;
    const tuck = !!(A.tuck && B && B.u < B.dur * 0.8);
    const base = tuck ? 'tuck' : A.leap ? (A.canCatch || (A.vy < -130 && Math.abs(A.vx) < 50) ? 'reachup' : A.vy < -130 ? 'leap' : A.vy < 90 ? 'apex' : 'reachdown') : (A.fall && A.vy > 60) ? 'fall' : 'air';
    const tgt = limbTarget(base);
    if (base === 'leap' && A.vx < 0) { const tl = tgt.hlx, tly = tgt.hly; tgt.hlx = -tgt.hrx; tgt.hly = tgt.hry; tgt.hrx = -tl; tgt.hry = tly; }
    addPhysics(tgt, rot, 0, 0, A.vx * VS, A.vy * VS, tuck ? 0 : 1);
    if ((!A.trick && A.hard) || (A.fall && A.vy > 60)) {
      tgt.hlx += 2.5 * Math.sin(t * 17); tgt.hrx -= 2.5 * Math.sin(t * 17 + 1);
      tgt.fly += 1.5 * Math.sin(t * 15); tgt.fry -= 1.5 * Math.sin(t * 15);
    }
    limbsStep(p, tgt, dt, 200, 13);
    p.hl = p.hr = 'open'; p.zl = p.zr = 1;
    p.hem = A.hem = lerp(A.hem == null ? (KH.pose ? KH.pose.hem : 0) : A.hem, 0.8 + 0.9 * clamp(speed / 500), 1 - Math.exp(-dt * 16));   // (the air takes a moment to fill it)
    // turned a little the way he flies (from whichever way he faced: off a window's edge he comes round from his back)
    faceTo(A, clamp(A.vx * (A.leap ? 0.12 : 0.05), A.leap ? -35 : -18, A.leap ? 35 : 18), dt);
    p.yaw = A.yaw;
    const c = cosd(rot), s = sind(rot), c2 = c * c, s2 = s * s;
    const bvx = c * A.vx + s * A.vy, bvy = -s * A.vx + c * A.vy;
    const e = A.hit ? 0 : 0.14 * clamp((speed - 160) / 520);
    A.ex = lerp(A.ex, e * Math.abs(bvx) / (speed + 1e-6), 1 - Math.exp(-dt * 25)); A.ey = lerp(A.ey, e * Math.abs(bvy) / (speed + 1e-6), 1 - Math.exp(-dt * 25));
    p.sx = 1 + A.ex - A.ey * 0.5; p.sy = 1 + A.ey - A.ex * 0.5;
    const q = kneesBy(A);
    p.sy -= 0.12 * q; p.sx += 0.08 * q;
    let ox = 0, oy = 0;
    if (A.hit) {                                                          // flat against it, whichever way up he is
      const f = Math.tanh(A.hit.c), side = A.hit.side === 'side';
      const wx = side ? 1 - 0.46 * f : 1 + 0.2 * f, wy = side ? 1 + 0.18 * f : 1 - 0.32 * f;
      p.sx *= wx * c2 + wy * s2; p.sy *= wy * c2 + wx * s2;
      if (side) ox = A.hit.dir * 7 * f; else oy = A.hit.dir * 8 * f;
    }
    p.expr = holdFace(A, A.bonkT != null && t - A.bonkT < 0.7 ? 'dizzy'
      : A.face && A.age < 0.3 && B && B.dur < 0.27 && !A.bounces ? A.face   // (set down from low: no time for another face)
      : A.tuck && B ? (B.u < B.dur * 0.6 ? 'determined' : 'happy')
      : A.leap ? (A.vy < 0 ? 'determined' : 'yay')
      : A.fall ? (A.vy > 120 ? 'scared' : 'surprise')
      : A.hard ? 'scared' : (A.vy < (A.face === 'yay' ? (A.bounces ? 1e9 : 160) : -40) ? 'yay' : 'surprise'), t, A.bonkT === t ? 0 : 0.25);
    if (!A.self) { if (A.hard) KH.fear += dt; else if (!A.trick) KH.fun += dt * 0.8; }
    if (!A.self) whistle(clamp((speed - 160) / 400), 640 - A.vy * 0.8);
    meltFrom(p, A.carry, t);
    pinAt(p, 0, -20, A.x + ox, A.y - 20 + oy);
    // catching a ledge on the way: rising up past its edge, or falling past its corner (the right way up, with a hand free)
    const yg = A.y - 46, handy = A.canCatch && dt > 0 && !A.trick && !A.hit && Math.abs(rot) < 40 && Math.abs(A.w) < 260;
    if (handy && WD.bar && yg < 14 && Math.abs(A.vy) < 90 && Math.abs(A.vx) < 520 && t - A.t0 > 0.2) { startHang(WD.bar, A, t); return hangPose(t, 0); }
    if (handy && t - A.t0 > 0.1) {
      for (const Q of WD.plats) {
        if (Q === WD.floor || (A.leap && A.vy < 0 && A.only && !sameLedge(Q, A.only))) continue;
        const inside = A.x >= Q.x0 - 3 && A.x <= Q.x1 + 3;
        const nearEnd = !inside && ((A.x > Q.x1 && A.x < Q.x1 + 18) || (A.x < Q.x0 && A.x > Q.x0 - 18));
        const crossUp = A.vy < 0 && A.vy > -460 && A.ygPrev > Q.y && yg <= Q.y;
        const crossDown = A.vy > 0 && A.ygPrev < Q.y && yg >= Q.y;
        const atApex = Math.abs(A.vy) < 90 && yg - Q.y > -2 && yg - Q.y < 5;   // topping out a hand's width short: still a grab
        if (((crossUp || atApex) && inside) || (crossDown && nearEnd)) {
          if (Math.abs(A.vx) < 700 && Math.abs(A.vy) < 800 && Math.random() < 0.88) { startHang(Q, A, t); return hangPose(t, 0); }
        }
      }
    }
    A.ygPrev = yg;
    // touching down on whatever is under him
    const lowF = lowest(p, FOOT_PTS), lowK = lowest(p, KUMMA_PTS), low = Math.max(lowF, lowK);
    const RMs = A.room ? WD.rooms.get(A.room) : null;
    const Q = RMs && RMs.y >= A.lowPrev - 1 ? RMs : supportBelow(A.x, A.exact && A.only.y > A.y0 + 4 ? Math.max(A.lowPrev, A.y0 + 1) : A.lowPrev, A.only, A.skip);   // (jumping down, never onto one higher than where he left)
    A.lowPrev = low;
    if (low >= Q.y && A.vy > 0) {
      const impact = A.vy, up = Math.abs(rot) < 50 && lowK < Q.y - 4, rem = Math.min(dt, (low - Q.y) / impact);   // (rem: the bit of this frame after the touch)
      A.y -= low - Q.y; p.y -= low - Q.y;
      if (A.hit) { if (A.hit.side === 'side') A.vx = -A.hit.dir * A.hit.sp * 0.45; A.hit = null; }
      if (up || A.bounces >= 4) return touchDown(t, rem, A, p, Q, impact);
      // not the right way up yet: a bounce, and round onto his feet in it
      A.exact = false;
      A.vy = -Math.max(165, impact * 0.34); A.vx *= 0.7;
      A.bounces++;
      A.lowPrev = Q.y - 1;
      planTurn(A, t, false);
      if (impact > 120) { A.hit = { side: 'floor', dir: 1, sp: impact, c: 0, cv: impact / 8 }; hitStep(t, rem, A, true); }
      sfx('boing', clamp(impact / 600, 0.3, 0.8)); puff(p.x, Q.y, 5, 0.8);
      return p;
    }
    if (A.y > WD.H + 120) { respawn(); return airPose(t, 0); }
    return p;
  }
  // the landing itself: his feet stay where they touched, his knees take the fall, what speed he has left goes into a
  // skid (off a jump of his own, a lean), and out of it he bounces once more or stands up. He is on the ledge now: it carries him
  const roughLanding = (A, impact) => !A.self && (A.hard || !!A.sideBonk || (!A.trick && impact > 600));
  function touchDown(t, dt, A, p, Q, impact) {
    const f = KM.ap(R.rootMatrix(p), 0, 0);
    KH.plat = Q; trackPlat(); lastTr = null;
    KH.x = f[0];
    const again = !A.self && !A.trick && A.bounces < 2 && impact > (A.bounces ? 210 : 330);   // (a flip he sticks)
    A.hv += impact / 9.4;                                                 // (all the way down his head has about 9 cells to stop in)
    A.ground = { u: 0, impact, again, rot: wrapd(A.rot), ex: p.sx - 1, ey: p.sy - 1, v0: Math.abs(A.vx), vx: A.vx * (A.self ? 1 : 0.9), dir: Math.sign(A.vx) || 1, k: 0, dust: 0, y0: f[1] - Q.y + 4 * Math.abs(sind(A.rot)) };
    A.exact = false; A.hit = null; A.turn = null; A.carry = null;
    const hard = clamp((impact - 300) / 500);
    if (again) {
      sfx('boing', clamp(impact / 600, 0.3, 0.8)); puff(KH.x, Q.y, 6, 1);
      if (impact > 600) shake(t, 0.6);
    } else if (A.self) { sfx('land', 0.4 + 0.4 * hard); puff(KH.x, Q.y, 5 + Math.round(6 * hard), 0.8 + hard); }
    else if (roughLanding(A, impact)) { sfx('thud', 0.8); puff(KH.x, Q.y, 10, 1.4); shake(t, 0.7); } else { sfx('land', 0.7); puff(KH.x, Q.y, 6); }
    return groundPose(t, dt);                                             // (dt here: what is left of the frame)
  }
  function groundPose(t, dt) {
    const A = KH.air, G = A.ground, Q = KH.plat || WD.floor;
    let off = false;
    if (dt > 0) {
      A.age += dt; G.u += dt;
      kneesStep(A, dt, G.again ? 0 : 0.3 * clamp(Math.abs(G.vx) / 220));
      const wide = Q.kind === 'room' || Q.id === 'floor', lo = wide ? Q.x0 + 10 : Q.x0, hi = wide ? Q.x1 - 10 : Q.x1, out = KH.x < lo || KH.x > hi, xw = KH.x;
      G.vx = approach(G.vx, 0, (A.self ? Math.max(4500, G.v0 * G.v0 / 24) : G.again ? 300 : 900) * dt);
      KH.x += G.vx * dt;
      const fast = clamp(Math.abs(G.vx) / 170);
      G.k = lerp(G.k, A.self ? clamp(G.v0 / 300) * (G.u < 0.09 ? 1 : 0) : fast, 1 - Math.exp(-dt * 20));
      G.rot *= Math.exp(-dt * 16); G.y0 *= Math.exp(-dt * 30);
      if (!A.self && !G.again && fast > 0.25 && (G.dust += dt) > 0.045) { G.dust = 0; puff(KH.x + G.dir * 5, Q.y, 2, 0.7); }
      if (out && (A.self || wide)) { KH.x = approach(xw, clamp(xw, lo, hi), 240 * dt); G.vx = 0; }   // come down beyond the end of it: he slides back onto it
      else if (KH.x < lo || KH.x > hi) {
        if (A.self) { KH.x = clamp(KH.x, qlo(Q), qhi(Q)); G.vx = 0; }
        else if (wide) { KH.x = clamp(KH.x, lo, hi); G.vx *= -0.3; }
        else off = true;                                                 // over the end of it: off he goes
      }
    }
    const p = stand(0, KH.x, Q.y + G.y0 - 4 * Math.abs(sind(G.rot)));
    p.pvx = p.pvy = 0; p.rot = wrapd(G.rot);                               // (turned about his feet now)
    faceTo(A, A.self ? 0 : G.dir * 18 * G.k, dt);
    p.yaw = A.yaw;
    const tgt = limbTarget('land');
    addPhysics(tgt, G.rot, 0, 0, G.vx * VS, 0, 0.5);
    limbsStep(p, tgt, dt, 200, 13);
    const f = ss(G.u / 0.05), k = A.self ? 0 : G.k;                       // feet down flat, the front one out ahead of a skid
    const lf = -4 + G.dir * k * (G.dir < 0 ? 4 : 1.5), rf = 4 + G.dir * k * (G.dir > 0 ? 4 : 1.5);
    p.flx = lerp(p.flx, lf, f); p.frx = lerp(p.frx, rf, f); p.fly = lerp(p.fly, 0, f); p.fry = lerp(p.fry, 0, f);
    KH.limb.flx[0] = p.flx; KH.limb.frx[0] = p.frx; KH.limb.fly[0] = p.fly; KH.limb.fry[0] = p.fry;
    p.lean = G.dir * G.k * (A.self ? 9 : -13);
    p.hrot = -0.45 * p.lean;
    p.hl = p.hr = 'open'; p.zl = p.zr = 1;
    p.hem = A.hem = lerp(A.hem == null ? p.hem : A.hem, 0.5 + 0.8 * clamp(Math.abs(G.vx) / 300), 1 - Math.exp(-dt * 16));
    const q = kneesBy(A), m = Math.exp(-G.u * 28);
    p.sx = (1 + 0.08 * q) * (1 + G.ex * m); p.sy = (1 - 0.12 * q) * (1 + G.ey * m);
    p.y += 3.2 * q; p.fly -= 3.2 * q; p.fry -= 3.2 * q;
    p.expr = holdFace(A, roughLanding(A, G.impact) || A.dizzy ? 'dizzy' : A.trick ? 'triumph' : A.self || G.again ? (A.face || 'rest')   // (the face he will stand up with)
      : KH.fear > KH.fun + 0.5 ? 'huff' : KH.fun > 0.35 ? 'yay' : A.face, t);
    const spring = G.again && A.hv < 0 && A.h < 0.4;
    if (off || spring || A.age > 9) {                                     // up again, or off the end of the ledge
      if (spring) A.bounces++; else { A.fall = true; A.skip = null; }
      offGround(p, spring ? -G.impact * 0.36 : 20);
      return p;
    }
    if (!G.again && G.u > 0.045 && A.hv <= 3 && Math.abs(G.vx) < 14) return land(t, dt, p, A, G.impact, Q, Math.max(0, q));
    return p;
  }
  // off the ledge he was landing on, from pose p: up in a bounce, or on down (over its end, or it went from under him)
  function offGround(p, vy) {
    const A = KH.air, c = KM.ap(R.rootMatrix(R.full(p)), 0, -20), y = c[1] + 20;
    Object.assign(A, { x: c[0], y, vx: A.ground.vx, vy, rot: p.rot, w: 0, ground: null, lowPrev: Math.min(KH.plat.y, y) - 1, ygPrev: y - 46 });
    KH.plat = WD.floor; trackPlat(); lastTr = null;
    planTurn(A, T, false);
    A.carry = { from: p, t0: T, dur: 0.12 };
  }
  function land(t, dt, p, A, impact, Q, squash) {
    const fy = Q.y;
    KH.mode = 'free'; KH.air = null;
    KH.plat = Q; trackPlat(); lastTr = null;
    KH.x = clamp(KH.x, qlo(Q), qhi(Q));
    KH.yaw = p.yaw; KH.yawTarget = 0; KH.speed = 0;
    KH.limb = null;
    // he is at the bottom of the squash: the free pose takes it from there (its landing is a bump 0.42 s long) and stands up
    KH.landT = t - 0.21; KH.landHard = squash;
    KH.blend = { from: KH.blend && KH.pose ? KH.pose : p, t0: t, dur: 0.22 };   // (as he was last seen, if he was still melting into the fall)
    if (KH.sayOnLand) { const s = KH.sayOnLand; KH.sayOnLand = null; if (A.self && !KH.rageOnLand) setTimeout(() => say(s), 250); }   // (caught and thrown on his way in: he does not say it an hour later)
    if (KH.rageOnLand && !KH.nimbus) {                                   // (his cloud on its way to him: that is sent off first, nimbusStep)
      KH.rageOnLand = false; KH.fun = 0; KH.fear = 0; KH.after = null;
      blowUp();
      return freePose(t, dt);
    }
    KH.after = null;
    if (A.self) {                                                         // his own jump or fall: a cushioned landing
      if (A.fall && impact > 500) KH.react = { t0: t + 0.2, dur: 1.0, face: 'relief' };
      else if (A.leap) KH.react = { t0: t + 0.15, dur: 0.6, face: 'proud' };
    } else {
      const hard = clamp((impact - 300) / 500);
      const rough = roughLanding(A, impact);
      if (A.trick && !rough) {
        KH.after = { kind: 'tada', t0: t, dur: 1.4 };
        sfx('tada', 0.5); floaty('spark', KH.x, fy - 48, 5);
        KH.fun += 1.5;
      } else if (rough) {
        KH.dizzyUntil = t + 1.2 + hard; floaty('star', KH.x, fy - 50, 2);
        addAnger(0.3);
      } else if (A.dizzy) KH.dizzyUntil = t + 1.3;
      if (!KH.after) {
        if (rough || KH.fear > KH.fun + 0.5) KH.after = { kind: 'grumpy', t0: t + (rough ? 1.2 + hard : 0.2), dur: 5 };
        else if (KH.fun > 0.35) KH.after = { kind: 'again', t0: Math.max(t, KH.dizzyUntil), dur: 7 };
      }
      BR.touched = t;
    }
    if (Q.kind === 'room') {                                              // dropped into a window: a look round his new room
      KH.roomSince = t; KH.roomNew = true; KH.roomStay = null;
      if (!KH.after && !A.hard && t >= KH.dizzyUntil) { KH.react = { t0: t + 0.25, dur: 1.1, face: 'curious' }; KH.lookYaw = { yaw: pick([-20, 20]), until: t + 1.2 }; }
    }
    KH.fun = 0; KH.fear = 0;
    whistle(0, 500);
    if (A.thenLand) KH.pendingThen = A.thenLand;
    BR.next = Math.max(BR.next, t + rnd(1.5, 3));
    return freePose(t, dt);
  }
  // a hop on the spot: a dip of the knees, a real arc, a little give on the way down
  function hopBy(p, u, t0, dur, h) {
    const a = u - t0, f = win(a, 0, dur), y = 4 * h * f * (1 - f), dip = 1.2 * bump(a, -0.1, 0.04) + 1.4 * bump(a, dur - 0.02, dur + 0.17);
    p.y += dip - y;
    p.fly -= dip + 0.35 * y; p.fry -= dip + 0.35 * y;
    p.sy -= 0.03 * dip; p.sx += 0.02 * dip;
  }
  // after a ride: a ta-da, "again!" with his arms up for you, or a sulk with his back half turned
  function afterPose(p, t) {
    // his arms go up, or fold, and come down again at their own pace, whatever ends the act
    const W = KH.arms || (KH.arms = { up: 0, fold: 0, press: 0, t: -9 });
    const gap = t - W.t;
    W.t = t;
    if (gap > 0.15) W.up = W.fold = W.press = 0;                                   // (he has been doing something else)
    let AF = KH.after, up = 0, fold = 0, wave = 0;
    const near = mouse.in && Math.abs(mouse.x - KH.x) < (AF && AF.near ? 60 : 46) && mouse.y > groundY() - (AF && AF.near ? 108 : 95) && mouse.y < groundY() + 10;
    if (AF && t - AF.t0 > AF.dur) AF = KH.after = AF.kind === 'tada' && near ? { kind: 'again', t0: t - 1, dur: 6 } : null;
    const u = AF ? t - AF.t0 : -1;
    if (AF && u >= 0) {
      AF.near = near; AF.idle = AF.kind === 'again' && u > 1.5 && !near;   // (nobody there: he shifts about as he waits)
      if (AF.kind === 'tada') {
        up = u < AF.dur - 0.25 ? 1 : 0;
        hopBy(p, u, 0.14, 0.3, 4);
        p.expr = u < 0.9 ? 'triumph' : 'proud';
      } else if (AF.kind === 'again') {
        if (u < 1) {
          up = wave = 1;
          hopBy(p, u, 0.16, 0.28, 4); hopBy(p, u, 0.58, 0.28, 4);
          p.expr = 'yay';
          if (!AF.hop1 && u > 0.16) { AF.hop1 = true; sfx('hop', 0.3); }
          if (!AF.hop2 && u > 0.58) { AF.hop2 = true; sfx('hop', 0.3); }
        } else if (near) {
          up = 1;
          const bo = Math.sin(t * 10) ** 2;
          p.y -= 1.4 * bo; p.fly -= 0.6 * bo; p.fry -= 0.6 * bo;
          p.look = mouse.x > KH.x ? 1 : -1;
          p.expr = Math.floor(t * 2.2) % 3 ? 'grin' : 'yay';
          if (t - mouse.moveT < 8) AF.dur = Math.max(AF.dur, u + 1.5);  // (the mouse left lying there: he gives up after a while)
        } else {                                                         // you went off: he waits for you, eyes open, up on his toes now and then
          const v = (u - 1.3) % 1.8, b = u > 1.3 && v < 0.6 ? 1.4 * Math.sin(Math.PI * v / 0.3) ** 2 : 0;
          p.y -= b; if (!KH.sit) { p.fly += b; p.fry += b; }
          p.expr = u < 1.5 ? 'happy' : u < 3.8 ? 'grin' : 'rest';
        }
      } else if (AF.kind === 'grumpy') {
        if (!AF.stomped) { AF.stomped = true; sfx('stomp', 0.5); }
        fold = 1;
        p.expr = u < 1.2 ? 'huff' : 'sideeye';
        AF.turn = near && u < AF.dur - 0.3 ? (mouse.x > KH.x ? -32 : 32) : 0;
        const hf = bump(u, 0.25, 1), v = (u - 1.4) % 1.7, tp = !KH.sit && u > 1.4 && u < AF.dur - 0.4 && v < 1.05 ? Math.sin(Math.PI * v / 0.35) ** 2 : 0;
        p.y += 0.9 * hf; if (!KH.sit) { p.fly -= 0.9 * hf; p.fry -= 0.9 * hf; } p.sy -= 0.03 * hf;   // a huff that sinks his shoulders, and then a foot that taps
        p.fry -= 1.5 * tp;
      }
    }
    const dt = clamp(gap, 0, 0.1);
    W.up = approach(W.up, up, dt / (up ? 0.17 : 0.26)); W.fold = approach(W.fold, fold, dt / 0.24); W.wave = lerp(W.wave || 0, wave, 1 - Math.exp(-dt * 14));
    // your finger on him: he gives a little under it at once, before he knows if it is a poke or a pick-up
    W.press = lerp(W.press, drag && !drag.moved ? 1 : 0, 1 - Math.exp(-dt * 30));
    if (W.press > 0.01) { p.sy *= 1 - 0.07 * W.press; p.sx *= 1 + 0.045 * W.press; }
    if (W.fold > 0) {
      const f = ss(W.fold);
      p.hlx = lerp(p.hlx, -3.6, f); p.hly = lerp(p.hly, -7.6, f); p.hrx = lerp(p.hrx, 3.6, f); p.hry = lerp(p.hry, -7.0, f);
      if (f > 0.5) { p.hl = p.hr = 'rest'; p.zl = p.zr = 1; }
    }
    if (W.up > 0) {
      const f = ss(W.up);
      p.hlx = lerp(p.hlx, -28, f); p.hly = lerp(p.hly, -25, f); p.hrx = lerp(p.hrx, 28, f); p.hry = lerp(p.hry, -25, f);
      if (f > 0.5) { p.hl = p.hr = 'open'; p.zl = p.zr = 1; }
      p.hla = 12 * Math.sin(t * 12) * f * W.wave; p.hra = -12 * Math.sin(t * 12 + 0.8) * f * W.wave;
    }
  }

  // ---------------------------------------------------------------- hanging from a window's top edge
  // the world is read afresh four times a second, so a ledge is known by what it is (its window, its file), never by which
  // object it was a moment ago
  const sameLedge = (a, b) => !!a && !!b && (a === b || (a.kind === b.kind && (a.hwnd ? a.hwnd === b.hwnd : a.id === b.id)));
  function ledgeNow(Q, x) {                                             // that ledge as it is now, or null (a window's top can be in pieces: the nearest)
    if (!Q || Q.id === 'floor') return WD.floor;
    let best = null, bd = 1e9;
    for (const L of WD.plats.concat(WD.icons || [])) {
      if (!sameLedge(L, Q)) continue;
      const d = x < L.x0 ? L.x0 - x : x > L.x1 ? x - L.x1 : 0;
      if (d < bd) { bd = d; best = L; }
    }
    return best;
  }
  // the same pose turned about another point of his, so two poses can be compared number by number
  function repivot(p, px, py) {
    const a = p.rot * Math.PI / 180, c = Math.cos(a), s = Math.sin(a), dx = p.pvx - px, dy = p.pvy - py;
    return Object.assign({}, p, { x: p.x + dx - (c * dx - s * dy), y: p.y + dy - (s * dx + c * dy), pvx: px, pvy: py });
  }
  // a hand on a point of the world, whatever his body does (w: how much of it)
  function handTo(p, k, wx, wy, w = 1) {
    const q = R.full(p), [hx, hy] = KM.ap(KM.inv(R.mm(R.rootMatrix(q), R.bodyMatrix(q))), wx, wy);
    p['h' + k + 'x'] = lerp(p['h' + k + 'x'], hx, w); p['h' + k + 'y'] = lerp(p['h' + k + 'y'], hy, w);
  }
  // out of the pose he was in, with the speed he had, into a new one: what is left between the two melts away like a
  // spring let go. Nothing jumps, and a catch in mid-flight keeps its weight
  let DT = 1 / 60;                                                      // (the last frame's length)
  const TK = { t: 0, pose: null };                                      // (this frame's time, and the pose he had when it began)
  const poseTime = () => (T !== TK.t ? TK.t : KH.pose === TK.pose ? T - DT : T);   // when KH.pose was: the frame before, or this one once it is drawn
  const EASED = ['x', 'y', 'rot', 'sx', 'sy', 'yaw', 'lean', 'bdy', 'hrot', 'hdx', 'hdy', 'hem', 'hlx', 'hly', 'hrx', 'hry', 'hla', 'hra', 'flx', 'fly', 'frx', 'fry', 'fla', 'fra'];
  const easeFrom = (from, t, v = {}, w = 13) => (from ? { from, t0: from === KH.pose ? poseTime() : t - DT, v, w, d: null } : null);
  function easeIn(E, p, t) {
    if (!E.d) {
      const f = repivot(E.from, p.pvx, p.pvy);
      E.d = {};
      for (const k of EASED) E.d[k] = k === 'yaw' || k === 'rot' ? wrapd(f[k] - p[k]) : f[k] - p[k];
    }
    const u = t - E.t0, e = Math.exp(-E.w * u), q = Object.assign({}, p);
    for (const k of EASED) { const d = E.d[k]; q[k] = p[k] + (d + ((E.v[k] || 0) + E.w * d) * u) * e; }
    return q;
  }
  // he stops where he is for something he does on the spot (a jump, a reach, a peek): out of his last step both feet come
  // down where they belong, instead of the walk running on under him
  function plant(o) {
    o.ease = easeFrom(KH.pose, T, { x: KH.speed * KH.lastDir * 0.6 }, 20);
    KH.speed = 0; KH.after = null; KH.react = null;
  }
  // where he can hang on this ledge near x: both hands on it (a file is held by its two top corners)
  function holdX(Q, x) {
    const m = Math.min((Q.x1 - Q.x0) / 2, (rearLedge(Q) ? RG.HX : gripOf(Q).hw) + 1);
    return clamp(x, Q.x0 + m, Q.x1 - m);
  }
  function startHang(Q, A, t) {
    const hx = holdX(Q, A.x);
    const user = !A.self;
    const meant = !!A.leap;                                               // a jump that aimed for the edge: straight up and over
    const bar = Q.kind === 'bar';                                         // the top of the screen: nothing to climb onto, he drops
    // (he swings on the way he was flying: under a fixed point, moving right means turning the other way)
    KH.hang = { P: Q, hx, t0: t, ang: clamp(wrapd(A.rot), -40, 40), w: clamp(-(A.vx || 0) / 60, -3, 3),
      dur: bar ? rnd(1.8, 3.4) : meant ? rnd(0.5, 0.9) : user ? rnd(1.6, 3.2) : rnd(1.4, 2.6), user, then: A.thenLand,
      next: bar ? 'drop' : user || meant ? 'climb' : (Math.random() < 0.75 ? 'climb' : 'drop'),
      travel: bar ? (A.x < WD.W / 2 ? 1 : -1) : 0, rear: rearLedge(Q), grabT: t };
    // the catch: his body carries on past the edge with the speed it had, and his arms take it up
    KH.hang.ease = easeFrom(KH.pose, t, { x: clamp(A.vx || 0, -420, 420), y: clamp(A.vy || 0, -260, 360), rot: clamp(A.w || 0, -200, 200) });
    KH.mode = 'hang'; KH.air = null;
    KH.plat = Q; trackPlat(); lastTr = null;
    KH.limb = null;
    sfx('grab', 0.7);
    if (user) { KH.fun += 0.6; BR.touched = t; }
    KH.blend = null;
    whistle(0, 500);
  }
  // he lets himself down over the edge he stands on, to hang from it
  function letDown(t, Q, x, o) {
    KH.hang = Object.assign({ P: Q, hx: holdX(Q, x), t0: t, ang: 0, w: 0, user: false, self: true, rear: rearLedge(Q) }, o);
    const Hg = KH.hang;
    Hg.low = { t0: t, dx: KH.x - Hg.hx, dur: Hg.rear ? RL.CROUCH + RL.HOP : 0.6 };
    Hg.t0 = t + Hg.low.dur;                                             // (hanging starts when he is down)
    Hg.grabT = Hg.t0 - 0.1;
    Hg.ease = easeFrom(KH.pose, t, { x: KH.speed * KH.lastDir }, 20);
    KH.mode = 'hang'; KH.sit = null; KH.sitW = 0; KH.limb = null; KH.walkTo = null; KH.speed = 0;
    KH.blend = null;
    sfx('scuff', 0.3);
  }
  // he hangs off this end of the ledge on purpose (to climb down)
  function hangOff(Q, side, t) {
    letDown(t, Q, KH.x, { kick: side * 0.8, dur: rnd(1.2, 2.4), next: Math.random() < 0.7 ? 'drop' : 'climb' });
  }
  // ---------------------------------------------------------------- the hang on a window's edge
  // From behind, both hands on the edge beside his head (no arms), he swings like a pendulum
  // from his hands (his dishdasha trailing, his body leaning into it, a little pump at the bottom to keep it going);
  // to get up he pulls himself up, springs off his hands, turns round in the air and lands on the edge facing us, a
  // squash and a puff. (The taskbar keeps the chin-up, the top of the screen the monkey bars, files the old hang.)
  const rearLedge = (Q) => !!(Q && (Q.kind === 'window' || Q.kind === 'fav'));
  const RL = { CROUCH: 0.15, HOP: 0.5 };                               // getting down onto it: a crouch, a hop back off the edge turning round
  const RG = { HY: -37, HX: 26 };                                      // his hands on the edge, in his frame: by his kumma, either side
  const RC = { PULL: 0.24, LAND: 0.82, SETTLE: 1.05 };                 // the getting up: the pull, the jump and turn, the landing
  const RS = { CYCLE: 1.95, TRIES: 2, HEAVE: 0.3, PADDLE: 2.2, SWAY: 2, SWAYT: 1.9 };   // the struggle: its cycle, the tries that fail, when he heaves, the kicking, the slow sway (deg, s)
  // getting down: he crouches, hops back off the edge turning his back to us, and his hands catch it
  function rearDown(t, Hg, Q) {
    const s = t - Hg.low.t0, cr = ss(s / RL.CROUCH), f = clamp((s - RL.CROUCH) / RL.HOP), T1 = RL.HOP, drop = -RG.HY;
    const vy = (drop - 0.5 * GRAV * T1 * T1) / T1, u = f * T1;          // (an arc that ends just where he hangs)
    const p = stand(180 * ss((f - 0.05) / 0.8), Hg.hx + Hg.low.dx * (1 - f), Q.y + (f > 0 ? vy * u + 0.5 * GRAV * u * u : 0));
    const d = 2.6 * cr * (1 - ss(f / 0.2)), tuck = bump(f, 0, 0.8);
    p.y += d; p.fly -= d + 2 * tuck; p.fry -= d + 2 * tuck; p.sy = 1 - 0.09 * cr * (1 - ss(f / 0.25)) + 0.04 * bump(f, 0.1, 0.7);
    p.hem = 0.8 * tuck;
    const up = ss((f - 0.1) / 0.7), k = -cosd(p.yaw);                   // his hands come up for the edge as it passes him, and round with him as he turns
    p.hlx = lerp(p.hlx, k * 20, up); p.hrx = lerp(p.hrx, -k * 20, up); p.hly = lerp(p.hly + 2 * cr, -24, up); p.hry = lerp(p.hry + 2 * cr, -24, up);
    p.expr = 'determined';
    if (t + DT >= Hg.t0) { Hg.ease = easeFrom(p, t + DT, { y: vy + GRAV * T1, x: -Hg.low.dx / T1 }, 14); Hg.w = Hg.kick || 0; sfx('grab', 0.5); }
    return p;
  }
  function rearHangPose(t, dt) {
    const Hg = KH.hang, Q = Hg.P;
    Hg.hx = clamp(Hg.hx, 30, WD.W - 30);
    const c = Hg.climbT != null ? t - Hg.climbT : -1;
    // the swing is only what his struggling (or a fling) gives it, and it settles fast ("don't make it swing like he is
    // in the wind"); it dies as he pulls up
    Hg.grips = { l: [Hg.hx + RG.HX, Q.y + 0.5], r: [Hg.hx - RG.HX, Q.y + 0.5] };   // his hands' places on the edge (every frame: the window may move)
    if (t < Hg.t0) return rearDown(t, Hg, Q);
    // about 5 s from catching the edge to standing: two tries that fail and
    // the third gets him up, so a hang that lasts more than a quick pull lasts exactly RS.TRIES cycles
    if (!Hg.fit) { Hg.fit = true; if (Hg.dur > 0.5) Hg.dur = RS.TRIES * RS.CYCLE; }
    // the struggle is one smooth cycle (RS): a beat hanging, heave up with his feet kicking, hold, sink back with a
    // little bounce; a drop of sweat as he sinks. The struggle
    // sound, without a voice.
    const u = t - Hg.t0, cyc = u % RS.CYCLE, nTry = Math.floor((u - RS.HEAVE) / RS.CYCLE);
    if (c < 0 && dt > 0 && u >= RS.HEAVE && nTry !== Hg.cyc) { Hg.cyc = nTry; Hg.sweatAt = t + 0.7; }
    if (Hg.sweatAt && t >= Hg.sweatAt) { Hg.sweatAt = 0; rhSweat(Hg, t); }
    let phi = Hg.ang * Math.PI / 180;
    if (dt > 0) {
      const sub = 4, h = dt / sub;
      for (let k = 0; k < sub; k++) {
        const acc = -(GRAV / 30) * Math.sin(phi) - (c >= 0 ? 9 : 2.6) * Hg.w;
        Hg.w += acc * h; phi += Hg.w * h;
      }
    }
    Hg.ang = phi * 180 / Math.PI;
    let drop = false;
    if (c < 0 && dt > 0 && t - Hg.t0 > Hg.dur && !REVIEW_HOLD.hang) {
      if (Hg.next === 'climb') { Hg.climbT = t; Hg.sweatAt = 0; sfx('grab', 0.35); } else drop = true;
    }
    if (c < RC.PULL) {
      // hanging (and pulling up): from behind, turning about the middle of his hands
      const up = c >= 0 ? ss(c / RC.PULL) : 0;
      const p = stand(180, 0, 0);
      // the effort: up in 0.3 s, held, down by 0.95 s, a little dip and back (eased all the way: no shakes)
      const ce = cyc - RS.HEAVE;
      const effort = (ss(ce / 0.3) * (1 - ss((ce - 0.55) / 0.4)) - 0.18 * bump(ce, 0.95, 1.35)) * (1 - up);
      const upY = c >= 0 ? Math.pow(clamp(c / RC.PULL), 3) : 0;         // (faster and faster: it ends at the jump's speed)
      const hy = RG.HY + 4 * effort + 16 * upY;                          // (pulling: his body rises toward his hands)
      p.hlx = RG.HX; p.hly = hy + 4; p.hrx = -RG.HX; p.hry = hy + 4; p.hl = p.hr = 'rest'; p.zl = p.zr = 1;   // (body frame: 4 below his root's; behind his head, also as he is taken off the edge)
      // the struggle, smooth (like the ledge hangs of games and cartoons):
      // in the effort his feet kick in even strokes below his hem, one then the other, toes swinging (lifted only a
      // little: higher, his dishdasha hides them); at rest they hang and trail a beat behind his slow sway; a soft
      // breath; his head tips up as he pulls
      const ef = Math.max(0, effort), rest = (1 - ef) * (1 - up), ph = u * Math.PI * 2 * RS.PADDLE;
      const sway = RS.SWAY * Math.sin(u * Math.PI * 2 / RS.SWAYT) * (1 - up), lag = RS.SWAY * Math.sin(u * Math.PI * 2 / RS.SWAYT - 0.9);
      Hg.env = ef;
      p.flx += 1.8 * Math.cos(ph) * ef - 0.35 * lag * rest; p.frx += 1.8 * Math.cos(ph + Math.PI) * ef - 0.35 * lag * rest;
      p.fly -= 0.9 * (0.5 + 0.5 * Math.sin(ph)) * ef; p.fry -= 0.9 * (0.5 + 0.5 * Math.sin(ph + Math.PI)) * ef;
      p.fla = 14 * Math.sin(ph) * ef; p.fra = 14 * Math.sin(ph + Math.PI) * ef;
      p.hem = 0.2 + 0.6 * ef;
      p.lean = clamp(-Hg.w * 4, -6, 6) - 0.6 * lag * rest + 1.2 * Math.sin(ph) * ef;
      p.hrot = -3 * ef + 0.5 * lag;
      p.sy = 1 + 0.05 * up + 0.02 * ef + 0.012 * Math.sin(u * Math.PI * 2 / 2.2) * rest;
      p.expr = 'effort';
      p.pvx = 0; p.pvy = hy; p.rot = Hg.ang * (1 - up) + sway + 0.8 * Math.sin(ph) * ef;
      p.x = Hg.hx; p.y = Q.y - hy;
      return drop ? dropFromHang(t, p, Hg) : p;
    }
    // the jump: off his hands, up in an arc, turning round in the air, and down onto the edge facing us
    const y0 = Q.y - (RG.HY + 16), sj = clamp((c - RC.PULL) / (RC.LAND - RC.PULL));
    if (!Hg.hopped) { Hg.hopped = true; sfx('hop', 0.45); }
    const yaw = 180 * (1 - ss((sj - 0.1) / 0.75));
    if (yaw < 90) Hg.arms = true;                                       // (facing us again: his sleeves are back)
    const p = stand(yaw, 0, 0);
    p.x = Hg.hx;
    if (c < RC.LAND) {
      p.y = lerp(y0, Q.y, sj) - 24 * 4 * sj * (1 - sj);
      const tuck = bump(sj, 0.1, 0.9);
      p.fly -= 2.5 * tuck; p.fry -= 2.5 * tuck; p.hem = 0.6 * tuck;
      const on = 1 - ss((c - RC.PULL) / 0.2), k = -cosd(yaw);            // his hands leave the edge last, and come down to his sides as he turns
      p.hlx = lerp(p.hlx, k * RG.HX, on); p.hrx = lerp(p.hrx, -k * RG.HX, on); p.hly = lerp(p.hly, RG.HY + 20, on); p.hry = lerp(p.hry, RG.HY + 20, on);
      p.sy = 1 + 0.06 * bump(sj, 0, 0.5); p.sx = 1 - 0.04 * bump(sj, 0, 0.5);
      p.expr = sj < 0.6 ? 'determined' : 'happy';
      return p;
    }
    // landed: a squash, a puff, a settle
    Hg.arms = true;
    if (!Hg.landed) { Hg.landed = true; sfx('scuff', 0.45); puff(Hg.hx, Q.y, 7, 1); }
    const v = (c - RC.LAND) / (RC.SETTLE - RC.LAND);
    const sq = Math.min(1, (c - RC.LAND) / 0.05) * (1 - ss(v));          // (pressed down over three frames, not in one)
    p.y = Q.y; p.sy = 1 - 0.15 * sq + 0.03 * bump(v, 0.5, 1); p.sx = 1 + 0.08 * sq;
    p.expr = 'happy';
    if (v >= 1) return finishClimb(t, p, Q, Hg);
    return p;
  }
  // a review film's sound track: its listed sounds played into an offline context: review/film/<name>.wav
  // (t0: the film's first frame)
  async function filmSound(name, ev, t0, dur) {
    const sr = 44100, keep = AUD.buf;
    const ac = new OfflineAudioContext(1, Math.ceil(sr * dur), sr), m = ac.createGain();
    m.gain.value = 0.32; m.connect(ac.destination);
    AUD.buf = {};
    for (const [k, [peak, b64]] of Object.entries(D.sounds)) {
      try { AUD.buf[k] = await ac.decodeAudioData(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)).buffer); AUD.peak[k] = peak; } catch (e) { /* (a sound that will not decode is left out) */ }
    }
    for (const [te, what, ...a] of ev) {
      AUD.out = { ac, dest: m, at: Math.max(0, te - t0) };
      if (what === 'sfx') sfx(...a);
    }
    AUD.out = null;
    desk.reviewFile(name + '.wav', wavURL(await ac.startRendering()));
    AUD.buf = keep;
  }
  function wavURL(b) {                                                 // mono 16-bit WAV, raised to a peak of 0.7 (a preview)
    const d = b.getChannelData(0), n = d.length, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
    const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
    let pk = 1e-6;
    for (let i = 0; i < n; i++) pk = Math.max(pk, Math.abs(d[i]));
    const k = 0.7 / pk;
    w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, b.sampleRate, true); v.setUint32(28, b.sampleRate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n * 2, true);
    for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, clamp(d[i] * k, -1, 1) * 32767, true);
    const u8 = new Uint8Array(buf);
    let s = '';
    for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
    return 'data:audio/wav;base64,' + btoa(s);
  }
  function rhSweat(Hg, t) {                                            // a few drops flying off his head
    const p = KH.pose;
    if (!p) return;
    const [cx, cy] = KM.ap(R.rootMatrix(R.full(p)), 0, -30);
    const sd = -1;                                                     // (on his left: the worry lines are on his right)
    parts.push({ kind: 'sweatfly', t0: t, x: cx + sd * 18, y: cy - 8, vx: sd * 10, vy: -12, life: 0.75 });
  }
  const RHM = {};
  // the three worry lines of cartoons and anime, fanning
  // out from the top corner of his kumma on his right while he hangs: they fade in as he catches the edge, step one
  // cell further out while he heaves (and back), and go as he climbs. Still, never shaking.
  const worrySpr = () => RHM.worry || (RHM.worry = (() => {          // three ink strokes (O) fanning out, the kumma's corner at the middle
    const n = 12, rows = Array.from({ length: n }, () => Array(n).fill('.'));
    for (const a of [75, 40, 5]) for (let r = 4; r <= 10.5; r += 0.25) rows[n - 1 - Math.round(r * Math.sin(a * Math.PI / 180))][Math.round(r * Math.cos(a * Math.PI / 180))] = 'O';
    return R.sprite(rows.map((r) => r.join('')), 0, n);
  })());
  const KCORN = new Map();
  function kummaCorner(spr) {                                          // the top of the kumma's rightmost column, in its frame
    if (KCORN.has(spr.id)) return KCORN.get(spr.id);
    let c = null;
    for (let x = spr.w - 1; x >= 0 && !c; x--) for (let y = 0; y < spr.h; y++) if (spr.a[y * spr.w + x]) { c = [x + 1 - spr.ox, y - spr.oy]; break; }
    KCORN.set(spr.id, c);
    return c;
  }
  function rearHangFx(items, t) {
    const Hg = KH.hang, out = [];
    const km = items.find((it) => it.kind === 'kumma');
    if (!Hg || !km) return out;
    const c = Hg.climbT != null ? t - Hg.climbT : -1;
    const a = ss((t - Hg.t0 - 0.16) / 0.25) * (c < 0 ? 1 : 1 - ss(c / 0.15));   // (once he has turned)
    const kc = kummaCorner(km.spr);
    if (a <= 0 || !kc) return out;
    const [x, y] = KM.ap(km.M, kc[0], kc[1]), push = (Hg.env || 0) > 0.5 ? 1 : 0;
    out.push({ spr: worrySpr(), M: KM.T(Math.round(x) + push, Math.round(y) - push), alpha: a });
    return out;
  }
  const rhOn = () => KH.mode === 'hang' && KH.hang && KH.hang.rear;
  // his hands beside his head with no arms; while they hold the edge they stay put on it (fixed on the ledge), upright,
  // a size bigger, whatever his body does under them. They are always BEHIND his head (the head is always in front;
  // the hands show on the left and the right), peeking out either side of it
  const RG_HAND = 1.4;
  function rhTrim(items) {
    const Hg = KH.hang, G = Hg && Hg.grips;
    if (!Hg || T < Hg.grabT || Hg.arms) return;                         // (not on the edge yet, or up and facing us: all of him as usual)
    for (let i = items.length - 1; i >= 0; i--) if (items[i].kind === 'arm') items.splice(i, 1);
    // catching the edge: each hand goes to the grip on its own side (from behind his left and right change places, his hands do not)
    const on = ss((T - Hg.grabT + DT) / 0.14);
    if (!Hg.from) {
      const hs = items.filter((it) => it.kind === 'hand').sort((a, b) => a.M[4] - b.M[4]);
      Hg.from = hs.length > 1 ? { r: hs[0].M.slice(), l: hs[hs.length - 1].M.slice() } : {};
      for (const k in Hg.from) { Hg.from[k][4] -= Hg.hx; Hg.from[k][5] -= Hg.P.y; }
    }
    const off = Hg && Hg.climbT != null ? ss((T - Hg.climbT - RC.PULL) / 0.15) : 0;   // (his hands leaving the edge as he springs)
    if (!G || off >= 1) return;
    // (caught by a corner his body still has a way to go: until it is there his hands stay within his reach and move along
    // the edge with him, never a hand gone ahead on its own)
    const H0 = items.find((it) => it.kind === 'head'), far = RG.HX + 4 + 60 * ss((T - Hg.grabT - 0.2) / 0.4);
    const reach = (x) => (H0 ? clamp(x, H0.M[4] - far, H0.M[4] + far) : x);
    const hands = [];
    for (let i = items.length - 1; i >= 0; i--) {
      const it = items[i];
      if (it.kind === 'hand' && G[it.side]) {
        const sq = RG_HAND + 0.07 * (Hg.env || 0);                     // (gripping harder as he pulls)
        const Mg = [sq, 0, 0, sq, reach(G[it.side][0]), G[it.side][1]], Mf = on < 1 && Hg.from[it.side];
        if (Mf) for (let j = 0; j < 6; j++) Mg[j] = lerp(Mf[j] + (j === 4 ? Hg.hx : j === 5 ? Hg.P.y : 0), Mg[j], on);
        it.M = off > 0 ? Mg.map((v, j) => v + (it.M[j] - v) * off) : Mg; hands.push(it); items.splice(i, 1);
      }
    }
    const hi = items.findIndex((it) => it.kind === 'head');
    items.splice(hi < 0 ? 0 : hi, 0, ...hands);                         // (under his head and his kumma)
  }
  // ---------------------------------------------------------------- the front hang: the taskbar, the top of the screen, files, a room's sill
  // Both hands stay on the points of the edge they hold, whatever his body does under them (handTo). Getting up is one
  // move: a dip, a pull that gathers speed, a push off his hands beside his hips, a little hop and a soft landing on the
  // edge. Getting down is a crouch, hands on the edge, and he lets himself down.
  // half the width between his hands, and how far under the edge his feet hang (on the taskbar he hangs in a chin-up:
  // straight-armed, the screen's bottom would cut his face; on a file his hands are over his kumma, on its two corners)
  function gripOf(Q) {
    if (Q.kind === 'icon') return { hw: clamp((Q.x1 - Q.x0) / 2 - 1, 7, 13), hang: 61 };
    if (Q.kind === 'bar') return { hw: 25, hang: 60 };                    // (his kumma under the top of the screen, not cut by it)
    return Q.id === 'floor' ? { hw: 26, hang: 38 } : { hw: 25, hang: 50 };
  }
  const BAR_SWING = 24 * Math.PI / 180;
  const CU = { HIPS: 7, OVER: 6, DIP: 0.1 };                            // the pull ends with his hands by his hips; the hop clears the edge by this
  // the ledge he holds is moved under him: he swings after it
  function swingWith(Hg, L) {
    const v = Hg.P && Hg.P.hwnd ? KH.wvx : 0;
    if (Hg.pv != null) Hg.w = clamp(Hg.w + clamp((v - Hg.pv) / L, -0.7, 0.7), -7, 7);
    Hg.pv = v;
  }
  function hangPose(t, dt) {
    const Hg = KH.hang;
    if (Hg.P.id === 'floor') Hg.P = WD.floor;                            // (read afresh four times a second)
    if (dt > 0) swingWith(Hg, 40);
    const E0 = Hg.ease, p = Hg.rear ? rearHangPose(t, dt) : frontHangPose(t, dt);
    if (KH.hang !== Hg || !Hg.ease || Hg.ease !== E0) return p;          // (up on the ledge, let go, or just caught it: that starts from here)
    if (t - Hg.ease.t0 > 0.8) { Hg.ease = null; return p; }
    const q = easeIn(Hg.ease, p, t);
    // his hands reach the edge first, and then they stay there while the rest of him catches up
    if (!Hg.rear && Hg.held) { const w = ss((t - Hg.ease.t0) / 0.17) * Hg.held.w; handTo(q, 'l', Hg.held.l, Hg.held.y + (Hg.dl || 0), w); handTo(q, 'r', Hg.held.r, Hg.held.y + (Hg.dr || 0), w); }
    return q;
  }
  function frontHangPose(t, dt) {
    const Hg = KH.hang, Q = Hg.P, G = gripOf(Q);
    Hg.hx = clamp(Hg.hx, G.hw + 3, WD.W - G.hw - 3);                     // both hands on the screen (a file column hugs the edge)
    const p = stand(0, 0, 0), ey = Q.y;
    let hl = Hg.hx - G.hw, hr = Hg.hx + G.hw, hold = 1;                  // where his hands are on the edge, and how firmly
    p.zl = p.zr = 1; p.hl = p.hr = 'fist';
    let D = G.hang, x = Hg.hx, rot = 0;                                  // his feet under the edge
    if (Hg.climbT != null) {
      // up: the pull from where he hangs, then a flight of its own weight over the edge
      const c = t - Hg.climbT;
      if (!Hg.up) {
        const D0 = Hg.D0 != null ? Hg.D0 : Hg.D != null ? Hg.D : G.hang;
        Hg.up = { D0, dip: Hg.D0 != null ? 0 : CU.DIP, T1: clamp((D0 - CU.HIPS) / 130, 0.15, 0.42), ang: Hg.ang, xo: Hg.xo || 0, v: Math.sqrt(2 * GRAV * (CU.HIPS + CU.OVER)) };
        Hg.up.T2 = (Hg.up.v + Math.sqrt(2 * GRAV * CU.OVER)) / GRAV;
      }
      const U = Hg.up, c1 = c - U.dip, f = clamp(c1 / U.T1), fl = c1 - U.T1, g2 = clamp(fl / U.T2);
      if (fl <= 0) {                                                     // (a curve from rest to the hop's own speed)
        const h1 = 2 * f ** 3 - 3 * f * f + 1;
        D = U.D0 * h1 + CU.HIPS * (1 - h1) - U.v * U.T1 * (f ** 3 - f * f) + 1.6 * bump(c, 0, U.dip + 0.06);
      } else D = CU.HIPS - U.v * fl + 0.5 * GRAV * fl * fl;
      const over = ss(clamp(c1 / (U.T1 + U.T2 * 0.75)));
      x = Hg.hx + U.xo * (1 - over); rot = U.ang * (1 - ss(f));
      hold = 1 - ss((fl - 0.02) / 0.18);
      const nar = G.hw > 16 ? 9 * ss((16 - D) / 9) : 0; hl += nar; hr -= nar;   // (his head past them, his hands come in under him to push)
      if (Hg.corner) { hl = Hg.hx + Hg.corner[0]; hr = Hg.hx + Hg.corner[1]; }
      const tuck = ss(f) * (1 - ss((g2 - 0.5) / 0.4)), air = ss((fl - 0.03) / 0.14) * (1 - 0.7 * ss((g2 - 0.6) / 0.4));
      p.fly = p.fry = -4.2 * tuck; p.hem = 0.3 + 0.7 * bump(g2, 0, 1);
      p.hlx = lerp(p.hlx, -20, air); p.hrx = lerp(p.hrx, 20, air); p.hly = lerp(p.hly, -9, air); p.hry = lerp(p.hry, -9, air);   // arms out for balance
      p.sy = 1 + 0.06 * bump(c1, U.T1 * 0.3, U.T1 + 0.16) - 0.05 * bump(c, 0, U.dip + 0.08); p.sx = 1 - (p.sy - 1) * 0.6;
      p.expr = g2 < 0.45 ? 'effort' : 'happy';
      if (!Hg.push && fl > 0) { Hg.push = true; sfx('hop', 0.35); }
      if (g2 > 0.3) p.hl = p.hr = 'open';
      if (fl >= U.T2) { p.x = Hg.hx; p.y = ey; return finishClimb(t, p, Q, Hg); }
    } else if (t < Hg.t0) {
      // down: a crouch at the edge, hands on it, then he lets himself down
      const s = t - Hg.low.t0, k = ss((s - 0.17) / (Hg.low.dur - 0.17)), cr = 2.6 * ss(s / 0.15) * (1 - k);
      D = G.hang * k;
      x = Hg.hx + Hg.low.dx * (1 - ss(s / 0.25));
      hold = ss(s / 0.17);
      const hw = lerp(Math.min(13, G.hw), G.hw, ss((D - 2) / 12));       // (spread as his head comes down between them)
      hl = x - hw; hr = x + hw;
      p.y = cr; p.fly -= cr; p.fry -= cr; p.sy = 1 - 0.035 * cr; p.sx = 1 + 0.02 * cr;
      p.expr = 'determined';
      if (t + DT >= Hg.t0) Hg.w = Hg.kick || 0;
    } else {
      if (dt > 0) {
        const sub = 4, h = dt / sub, L = 30;
        let phi = Hg.ang * Math.PI / 180;
        // (on the bar both hands stay where they hold, so the further out he swings the longer the far arm gets: what is more
        // than BAR_SWING of a swing he brakes away, quickly but never between two frames)
        const far = Q.kind === 'bar' ? (GRAV / L) * (1 - Math.cos(BAR_SWING)) : 0;
        for (let k = 0; k < sub; k++) {
          Hg.w += (-(GRAV / L) * Math.sin(phi) - 1.4 * Hg.w) * h;
          if (far) { const E = Hg.w * Hg.w / 2 + (GRAV / L) * (1 - Math.cos(phi)); if (E > far && Hg.w * phi > 0) Hg.w *= Math.exp(-h * 26 * Math.min(1, E / far - 1)); }
          phi += Hg.w * h;
        }
        Hg.ang = clamp(phi * 180 / Math.PI, -70, 70);
      }
      rot = Hg.ang;
      const u = t - Hg.t0, on = ss(u / 0.4), kick = Math.sin(u * 7.5), lively = (Hg.user ? 1 : 0.6) * on;
      p.fly = -0.4 - 1.8 * Math.max(0, kick) * lively; p.fry = -0.4 - 1.8 * Math.max(0, -kick) * lively;
      p.flx = -3.6 + 1.2 * Math.cos(u * 7.5) * lively; p.frx = 3.6 + 1.2 * Math.cos(u * 7.5 + Math.PI) * lively;
      p.hem = 0.5 + 0.3 * Math.abs(sind(Hg.ang));
      p.expr = u < 0.5 ? (Hg.user ? 'relief' : 'determined') : u > Hg.dur - 0.6 && Hg.next === 'drop' ? 'nervous' : Math.floor(u / 1.2) % 2 ? 'effort' : 'determined';
      if (u > 0.6 && Math.floor(u / 1.5) % 2) p.eyes = 'lookdown';
      p.hrot = clamp(-Hg.w * 3, -10, 10);
      if (Hg.travel) {
        // monkey bars along the top of the screen: one hand holds while the other swings past to the next grip. The grips
        // are worked out from where he is, so the hand that holds never slides
        if (dt > 0) {
          if (Hg.hx < 34) Hg.travel = 1; else if (Hg.hx > WD.W - 34) Hg.travel = -1;
          Hg.tv = approach(Hg.tv || 0, Hg.travel * 26, 90 * dt);
          Hg.hx += Hg.tv * dt; x = Hg.hx;
          Hg.w -= 0.35 * Math.cos(Hg.hx / MB.S * 2 * Math.PI) * Math.abs(Hg.tv) / 26 * dt * 8;
        }
        const grip = (ph) => {                                           // [along the bar, off the bar]
          const f = R.pyMod(Hg.hx / MB.S + ph, 1), A = MB.S * MB.HOLD / 2;
          if (f < MB.HOLD) return [A - 2 * A * f / MB.HOLD, 0];
          const g3 = (f - MB.HOLD) / (1 - MB.HOLD);
          return [-A + 2 * A * ss(g3), 5 * Math.sin(Math.PI * g3)];
        };
        const a = grip(0), b = grip(0.5);
        hl = x - G.hw + a[0]; hr = x + G.hw + b[0]; Hg.dl = a[1]; Hg.dr = b[1];
        D += 1.2 * Math.cos(Hg.hx / MB.S * 4 * Math.PI);
        p.yaw = 14 * (Hg.tv || 0) / 26;
      } else if (Q.id === 'floor') D -= 3.5 * bump(u % 2.4, 1.1, 2.1);   // on the taskbar: a pull up for a look at you, and down again
      Hg.D = D;
      if (dt > 0 && u > Hg.dur && !REVIEW_HOLD.hang) {
        if (Hg.next === 'climb') { Hg.climbT = t; sfx('scuff', 0.4); }
        else {
          p.pvy = -D; p.rot = rot; p.x = x; p.y += ey + D;
          handTo(p, 'l', hl, ey + 0.5 + (Hg.dl || 0)); handTo(p, 'r', hr, ey + 0.5 + (Hg.dr || 0));
          return dropFromHang(t, p, Hg);
        }
      }
    }
    p.pvx = 0; p.pvy = -Math.max(D, 0); p.rot = rot;                     // (turning about the middle of his hands)
    p.x = x; p.y += ey + D;
    if (hold > 0) { handTo(p, 'l', hl, ey + 0.5 + (Hg.dl || 0), hold); handTo(p, 'r', hr, ey + 0.5 + (Hg.dr || 0), hold); }
    Hg.held = { l: hl, r: hr, y: ey + 0.5, w: hold };
    return p;
  }
  const MB = { S: 24, HOLD: 0.58 };                                     // the monkey bars: a hand's reach, and how much of it the hand holds
  function finishClimb(t, p, Q, Hg) {
    KH.mode = 'free'; KH.hang = null;
    KH.plat = Q; trackPlat();
    KH.x = clamp(Hg.hx, qlo(Q), qhi(Q));
    if (!Hg.rear) { KH.landT = t; KH.landHard = 0.4; puff(KH.x, Q.y, 4, 0.7); }   // (the hang on a window has had its own landing)
    KH.yaw = 0; KH.yawTarget = 0; KH.speed = 0;
    KH.blend = { from: Object.assign({}, p), t0: t, dur: 0.22 };
    sfx(Hg.rear ? 'hop' : 'land', Hg.rear ? 0.4 : 0.3);
    if (Hg.user) KH.react = { t0: t + 0.3, dur: 1.0, face: 'proud', arms: true };
    if (Hg.then) KH.pendingThen = Hg.then;
    BR.next = Math.max(BR.next, t + rnd(1, 2.5));
    return freePose(t, 0);
  }
  // his last pose holding on, as the start of a fall: turning about his middle, his hands behind his head, and (seen from
  // behind) each hand going to the side it is already on
  function letGo(p) {
    const f = repivot(p, 0, -20);
    f.zl = f.zr = 1;
    if (Math.abs(wrapd(p.yaw)) > 90) { [f.hlx, f.hly, f.hrx, f.hry] = [f.hrx, f.hry, f.hlx, f.hly]; KH.cut = true; }   // (his left hand is his right one now: no jump to smooth over)
    return f;
  }
  // he lets go: off he falls with the swing he had, his hands trailing up after the edge
  function dropFromHang(t, p, Hg) {
    const f = letGo(p), w = clamp(Hg.w, -5, 5);
    startAir({ x: f.x, y: f.y, vx: -w * (f.y - 20 - Hg.P.y), vy: 15, rot: wrapd(f.rot), w: w * 35, self: true, fall: false, canCatch: false });
    KH.air.t0 = t;
    limbsFrom(f);
    KH.blend = { from: f, t0: t, dur: 0.14, fly: true };
    sfx('whoosh', 0.3);
    return airPose(t, 0);
  }
  function loseFooting(why) {
    if (KH.mode === 'held' || inFlight()) return;
    if (KH.mode === 'air') { offGround(KH.pose, 20); return; }              // just landing on it: down he goes on
    if (KH.mode === 'free' && KH.rage) { rageSink(); return; }            // the power holds him up: he sinks to whatever is below
    if (KH.mode === 'free' && cloudHolds()) return;                       // he is on his cloud (or in the air over it), not on that ledge
    if (KH.mode === 'clip' && KH.pose) {                                 // mid-move: from where he is in it
      clipFall(clipPlace(), why === 'thrown' ? { self: false, fall: false, vx: 0, vy: 0 } : { skip: KH.plat });
      if (why === 'thrown') sfx('whoosh', 0.5); else { mark('excl', 0.8); sfx('boing', 0.35); }
      return;
    }
    const p = KH.pose;
    const clip = KH.mode === 'clip';
    if (clip) endClip(false);
    const q = p && (KH.mode === 'hang' || KH.mode === 'wall') ? letGo(p) : null;   // (from where he is drawn: off a wall, an edge, or behind a ledge)
    const x = q ? q.x : KH.x, y = q ? q.y : p && !clip ? p.y : groundY();
    if (KH.mode === 'wall') KH.wallc = null;
    // (the window went: a startled little jump, and down he goes. Covered: he hops off it on purpose, toward the open side)
    const hop = why === 'covered' && !q, Q0 = KH.plat;
    const side = hop && Q0 ? (x > WD.W - 60 ? -1 : x < 60 ? 1 : Math.sign(x - (Q0.x0 + Q0.x1) / 2) || 1) : 0;
    startAir({ x, y, rot: q ? wrapd(q.rot) : 0, vx: hop ? side * 45 : clamp(KH.wvx * 0.6, -500, 500), vy: why === 'thrown' ? Math.min(-140, KH.wvy) : hop ? -165 : q ? 0 : -70, self: why !== 'thrown', fall: !hop, canCatch: !hop });
    KH.plat = WD.floor; trackPlat(); lastTr = null;
    if (why === 'thrown') { KH.air.self = false; KH.air.fall = false; sfx('whoosh', 0.5); }
    else if (hop) sfx('hop', 0.35);
    else { mark('excl', 0.8); sfx('boing', 0.35); }
    if (q) limbsFrom(q);
    KH.blend = p ? { from: q || p, t0: T, dur: 0.14, fly: true } : null;
  }
  // the window under him dragged about: he wobbles, and a hard shake throws him off
  function windowShake(v, prevV, pvx, pvy) {
    if (KH.mode !== 'free' && KH.mode !== 'clip' && KH.mode !== 'hang') return;
    if (KH.rage || (KH.nimbus && NBX && NBX.lifted())) return;           // nothing shakes him off while he rages, or off his cloud
    // a window stopped dead under him keeps him going (inertia); a wild shake throws him anyway
    const stop = prevV > 600;
    if (v > 1600 || stop) {
      const vx = stop ? pvx : KH.wvx, vy = stop ? pvy : KH.wvy;
      if (KH.mode === 'hang') { const Hg = KH.hang; Hg.w += clamp(-vx / 120, -6, 6); if (v > 2000) { const p = KH.pose; dropFromHang(T, p || stand(), Hg); KH.air.vx = vx * 0.7; KH.air.self = false; } return; }
      loseFooting('thrown');
      KH.air.vx = clamp(vx * 0.8, -900, 900); KH.air.vy = clamp(Math.min(vy * 0.7, 0) - 180, -700, -120);
      KH.fun += 0.8;
      return;
    }
    if (v > 450 && T - KH.wobbleT > 0.8 && KH.mode === 'free') {
      KH.wobbleT = T;
      KH.sit = null;
      KH.react = { t0: T, dur: 0.9, face: v > 900 ? 'scared' : 'surprise', windmill: true };
    }
  }

  // ---------------------------------------------------------------- climbing: files, columns of files, the taskbar's edge, window sides
  // something to do a moment from now, once he is standing free again (dropped if he is picked up or thrown first)
  function later(sec, fn) { KH.later = { at: T + sec, fn }; }
  // a ledge just over his head (the next file up a column, a window edge close above): no jump, he stretches up on his
  // toes, grabs it and pulls himself up. opts.next 'drop' + opts.hangFor: he only hangs there (a ledge too high to stand on)
  function reachable(cur, Q) {
    const up = cur.y - Q.y;
    return up >= 14 && up <= 56 && Q.x1 - 3 > qlo(cur) && Q.x0 + 3 < qhi(cur);
  }
  function climbUpTo(Q, then, opts = {}) {
    if (KH.mode !== 'free') return false;
    const cur = KH.plat || WD.floor;
    if (!reachable(cur, Q)) return false;
    const under = (L) => clamp(L.kind === 'icon' ? L.cx : clamp(KH.x, L.x0 + 12, L.x1 - 12), qlo(KH.plat || WD.floor), qhi(KH.plat || WD.floor));
    KH.sit = null; KH.peek = null;
    let tries = 0;
    const go = () => {
      const L = ledgeNow(Q, KH.x);
      if (KH.mode !== 'free' || !sameLedge(KH.plat, cur) || !L || !reachable(KH.plat, L)) return;   // (gone, or moved out of reach, while he walked over)
      const hx = under(L);
      if (Math.abs(hx - KH.x) > 1.5) { if (tries++ < 3) KH.walkTo = { x: hx, speed: 15, then: go }; return; }
      KH.reach = Object.assign({ t0: T, Q: L, up: KH.plat.y - L.y, then }, opts);
      plant(KH.reach); KH.walkTo = null;
    };
    go();
    return true;
  }
  function grabFromReach(t) {
    const Rc = KH.reach;
    KH.reach = null;
    const cur = KH.plat || WD.floor, Q = ledgeNow(Rc.Q, KH.x);
    const up = (Rc.next || 'climb') === 'climb', hx = !Q ? 0 : Q.kind === 'icon' ? Q.cx : holdX(Q, KH.x);
    if (!Q || Q === cur || Math.abs(hx - KH.x) > 34 || cur.y - Q.y < 6 || cur.y - Q.y > 75) { KH.blend = KH.pose ? { from: KH.pose, t0: t, dur: 0.25 } : null; return; }   // (gone while he stretched)
    // a jump, hands on the edge, and up over it, all in one go (facing us, on a window too: it is not a hang)
    KH.hang = { P: Q, hx, xo: KH.x - hx, t0: t, ang: 0, w: up ? 0 : 0.9 * (Math.random() < 0.5 ? -1 : 1), D0: up ? Math.max(8, cur.y - Q.y) : null,
      dur: Rc.hangFor || 0.3, user: false, next: Rc.next || 'climb', then: Rc.then, self: true, rear: !up && rearLedge(Q), grabT: t, climbT: up ? t : null };
    KH.hang.ease = easeFrom(KH.pose, t, {}, up ? 20 : 12);
    KH.mode = 'hang'; KH.limb = null; KH.speed = 0;
    KH.plat = Q; trackPlat(); lastTr = null;
    KH.blend = null;
    sfx('grab', 0.45);
  }
  // hanging on the edge he stands on (the taskbar's top, a window's top, a file), legs dangling over it, then back up
  function dangle(t) {
    const Q = KH.plat || WD.floor;
    if (KH.mode !== 'free') return;
    letDown(t, Q, Q.kind === 'icon' ? Q.cx : KH.x, { kick: 0.9 * (Math.random() < 0.5 ? -1 : 1), dur: rnd(2.2, 4), next: Q.kind === 'icon' && Math.random() < 0.3 ? 'drop' : 'climb' });
  }
  // a column of files climbed like a ladder: onto the bottom one, then hand over hand up the rungs (a look up and a
  // breath between them); at the top he hangs from the last one he can only reach, or sits on top, proud
  function climbColumn(col) {
    if (col && !WD.cols.includes(col)) { const id = col.icons[0].id; col = WD.cols.find((c) => c.icons.some((ic) => ic.id === id)); }   // (the column as it is now)
    if (KH.mode !== 'free' || !col) return false;
    const rungs = col.icons;
    const on = rungs.findIndex((ic) => sameLedge(ic, KH.plat));
    if (on < 0) {
      const first = rungs.find((ic) => WD.plats.includes(ic));
      if (!first) return false;
      return goTo(first, first.cx, 15, () => later(rnd(0.4, 0.9), () => climbColumn(col)));
    }
    const next = rungs[on + 1];
    if (!next) { sitDown(rnd(10, 22), 'proud'); sfx('tada', 0.25); return true; }
    if (WD.plats.includes(next)) {
      KH.lookYaw = { yaw: 0, until: T + 0.6 };
      return climbUpTo(next, () => later(rnd(0.25, 0.8), () => climbColumn(col)));
    }
    // the last rung is too near the top of the screen to stand on: he hangs from it, kicking, then lets go
    return climbUpTo(next, null, { next: 'drop', hangFor: rnd(2, 3.4) });
  }
  // down a column: little hops from file to file
  function hopDown() {
    const Q = KH.plat;
    if (!Q || Q.kind !== 'icon' || KH.mode !== 'free') return false;
    const below = Q.col && Q.col.icons[Q.col.icons.indexOf(Q) - 1];
    const tgt = below && WD.plats.includes(below) ? below : null;
    KH.sit = null; KH.peek = null; KH.jump = null; KH.walkTo = null;
    // a small jump he means: a crouch, then an arc that comes down in the middle of the next file (or on the taskbar)
    const L = tgt || WD.floor, tx = tgt ? tgt.cx : Q.cx + (Q.cx < WD.W / 2 ? 34 : -34);
    KH.leap = { t0: T, Q: L, tx, kind: 'hop', charge: 0.2, dir: Math.sign(tx - KH.x) || 1, plan: { vx: 0, vy: -90 },
      then: tgt ? () => later(rnd(0.3, 0.8), () => { if (Math.random() < 0.7) hopDown(); }) : null };
    plant(KH.leap);
    sfx('scuff', 0.2);
    return true;
  }
  // his favourite files first: his own (a name with Khalfan in it), then the ones in a column he can climb
  function iconScore(ic) {
    let s = 1;
    if (/khalfan|خلفان/i.test(ic.name || '')) s *= 5;
    if (ic.col && ic.col.icons.length > 1) s *= 1.5;
    return s;
  }
  function visitIcon(t, what) {
    const icons = WD.icons.filter((ic) => WD.plats.includes(ic));
    if (!icons.length) return false;
    const ic = weighted(icons, iconScore);
    const act = what || weighted(['climb', 'sit', 'peek', 'read'], (a) => ({ climb: ic.col && ic.col.icons.length > 1 ? 4 : 0, sit: 3, peek: 2.5, read: 1.5 })[a]);
    if (act === 'climb') return climbColumn(ic.col);
    const after = {
      sit: () => later(rnd(0.3, 0.8), () => sitDown(rnd(12, 30), /khalfan/i.test(ic.name) ? 'proud' : Math.random() < 0.4 ? 'whistle' : null)),
      peek: () => later(rnd(0.4, 1.0), () => startPeek()),
      read: () => later(0.3, () => readIcon()),
    }[act];
    if (sameLedge(KH.plat, ic)) { after(); return true; }
    return goTo(ic, ic.cx, 15, after);
  }
  // up the side of a window, hand over hand on its edge, then a pull-up onto its top. He climbs nearly facing us (turned
  // only a little towards the edge: he faces us), both hands on the window's side, the feet stepping up
  function startWall(wf, then) {
    if (KH.mode !== 'free') return false;
    const cur = KH.plat || WD.floor;
    KH.sit = null; KH.peek = null;
    let tries = 0;
    const go = () => {
      if (KH.mode !== 'free' || !sameLedge(KH.plat, cur)) return;
      const now = WD.walls.find((q) => q.hwnd === wf.w.hwnd && q.side === wf.w.side), f = now && wallFrom(now, KH.plat);
      if (!f) return;                                                    // (covered while he walked over)
      if (Math.abs(f.bx - KH.x) > 4) { if (tries++ < 3) KH.walkTo = { x: f.bx, speed: 32, then: go }; return; }   // (moved: after it, a few times)
      const w = Object.assign({}, f.w);
      KH.wallc = { wf: { w, bx: f.bx, top: f.top }, y: KH.plat.y, d: 0, v: 0, t0: T, then, ease: easeFrom(KH.pose, T, { x: KH.speed * KH.lastDir }, 12) };
      KH.mode = 'wall'; KH.walkTo = null; KH.limb = null; KH.speed = 0;
      KH.plat = f.top; trackPlat(); lastTr = null;
      KH.blend = null;
      sfx('scuff', 0.35);
    };
    KH.walkTo = { x: clamp(wf.bx, qlo(cur), qhi(cur)), speed: Math.abs(wf.bx - KH.x) > 120 ? 32 : 15, then: go };
    return true;
  }
  function wallFor(cur, Q) {
    for (const w of WD.walls) { const f = wallFrom(w, cur); if (f && (!Q || f.top === Q)) return f; }
    return null;
  }
  // beside the window, leaning back off its edge like a climber: both hands on the edge itself, one holding while the
  // other goes up past it, his shoes pattering up the window's side. What holds does not slide: the grips are worked out
  // from how far he has climbed
  const WC = { OUT: 17, TILT: 17, RISE: 26, HOLD: 0.6, V: 54, STEP: 8 };
  function wallPose(t, dt) {
    const Wc = KH.wallc, w = Wc.wf.w, s = w.side, u = t - Wc.t0;
    const cur = WD.walls.find((q) => q.hwnd === w.hwnd && q.side === s);
    if (cur) { Wc.y += cur.y0 - w.y0; w.x = cur.x; w.y0 = cur.y0; w.y1 = cur.y1; }   // (the window dragged or resized: its side goes, and he on it)
    KH.x = w.x - s * 9;                                                 // (over the ledge he climbs to: the world looks for him there)
    if (dt > 0) {                                                       // a pull, a breath, a pull
      const pull = 0.5 - 0.5 * Math.cos(4 * Math.PI * Wc.d / WC.RISE - 0.6);
      Wc.v = approach(Wc.v, u < 0.32 ? 0 : WC.V * (0.45 + 1.1 * pull), 420 * dt);
      Wc.d += Wc.v * dt; Wc.y -= Wc.v * dt;
    }
    const ph = Wc.d / WC.RISE, p = stand(-s * 20, 0, 0), on = ss(u / 0.3);
    const rock = Math.sin(2 * Math.PI * ph) * on;
    p.pvx = 0; p.pvy = -20; p.rot = s * (WC.TILT + 2 * rock);
    p.x = w.x + s * WC.OUT; p.y = Wc.y;
    p.hrot = -s * (7 + 2 * rock); p.lean = -s * 3;                       // his head stays nearly upright
    p.flx = -s * 6 - 2.6; p.frx = -s * 6 + 2.6;                          // his shoes against the window's side
    const foot = (o) => { const f = R.pyMod(Wc.d / WC.STEP / 2 + o, 1), A = WC.STEP * WC.HOLD; return f < WC.HOLD ? [-A + 2 * A * f / WC.HOLD, 0] : [A - 2 * A * ss((f - WC.HOLD) / (1 - WC.HOLD)), Math.sin(Math.PI * (f - WC.HOLD) / (1 - WC.HOLD))]; };
    const fa = foot(0), fb = foot(0.5);
    p.fly = -2.6 + 0.55 * fa[0]; p.fry = -2.6 + 0.55 * fb[0]; p.flx += s * 2.2 * fa[1]; p.frx += s * 2.2 * fb[1];
    p.hem = 0.5; p.zl = p.zr = 1; p.hl = p.hr = 'fist';
    // the near hand works above his head's side, the other one under his chin
    const near = s < 0 ? 'r' : 'l', far = s < 0 ? 'l' : 'r', A = WC.RISE * WC.HOLD;
    const grip = (o, top) => {
      const f = R.pyMod(ph + o, 1);
      if (f < WC.HOLD) return [w.x, Wc.y + top + A * f / WC.HOLD];
      const g = (f - WC.HOLD) / (1 - WC.HOLD);
      return [w.x + s * 3.5 * Math.sin(Math.PI * g), Wc.y + top + A * (1 - ss(g))];
    };
    const a = grip(0.1, -47), b = grip(0.6, -18);
    p.expr = u < 0.5 ? 'determined' : Math.floor(u / 0.9) % 2 ? 'effort' : 'determined';
    const k = Math.floor(ph * 2 + 0.2);
    if (k !== Wc.stepK) { Wc.stepK = k; if (u > 0.3) sfx('step', 0.12); }
    let q = p;
    if (Wc.ease) { if (u > 0.8) Wc.ease = null; else q = easeIn(Wc.ease, p, t); }
    const hold = ss(u / 0.16);
    const on2 = (y) => clamp(y, w.y0, Math.max(w.y0, w.y1 - 3));         // (only where there is an edge to hold: a window may end above his shoes)
    handTo(q, near, a[0], on2(a[1]), hold); handTo(q, far, b[0], on2(b[1]), hold);
    // his hands at the top: both on the corner, and up and over it onto the window
    if (Wc.y - 40 <= w.y0) {
      const top = KH.plat, hx = s < 0 ? top.x0 + 10 : top.x1 - 10;
      KH.hang = { P: top, hx, xo: p.x - hx, corner: s < 0 ? [-9, 5] : [-5, 9], D0: Wc.y - w.y0, t0: t, ang: 0, w: 0, dur: 0.3, user: false, next: 'climb', then: Wc.then, self: true, climbT: t };
      KH.hang.ease = easeFrom(q, t + DT, { y: -Wc.v }, 13);
      KH.mode = 'hang'; KH.wallc = null; KH.limb = null; KH.blend = null;
      sfx('grab', 0.45);
    }
    return q;
  }
  // standing on a file, he leans over to look at its name, curious, and taps it with his foot
  function readIcon() {
    if (KH.mode !== 'free') return;
    KH.react = { t0: T, dur: 1.8, face: Math.random() < 0.5 ? 'curious' : 'thinking', read: true };
    mark('qmark', 1.2);
  }

  // ---------------------------------------------------------------- the kumma's follow-through (xrender's spring)
  function springStep(M, dt, reset) {
    const Sg = KH.spring;
    const x = M[4], y = M[5], a = Math.atan2(M[1], M[0]);
    if (reset) { Sg.st = [0, 0, 0, 0, 0, 0]; Sg.hist = []; return [0, 0, 0]; }
    const H = Sg.hist;
    if (H.length) { const last = H[H.length - 1]; if (Math.hypot(x - last.x, y - last.y) > 25) H.length = 0; }
    let aa = a;
    if (H.length) { const la = H[H.length - 1].a; aa = la + R.pyMod(a - la + Math.PI, 2 * Math.PI) - Math.PI; }
    H.push({ x, y, a: aa, dt });
    if (H.length > 3) H.shift();
    let ax = 0, ay = 0, al = 0;
    if (H.length === 3) {
      const [h0, h1, h2] = H;
      const d1 = Math.max(h1.dt, 1e-3), d2 = Math.max(h2.dt, 1e-3), dm = (d1 + d2) / 2;
      ax = ((h2.x - h1.x) / d2 - (h1.x - h0.x) / d1) / dm * VS;
      ay = ((h2.y - h1.y) / d2 - (h1.y - h0.y) / d1) / dm * VS;
      al = ((h2.a - h1.a) / d2 - (h1.a - h0.a) / d1) / dm;
    }
    const sm = 1 - Math.exp(-dt * 55);                                  // (0.6 a frame at 60, the same feel at 24 or 144)
    Sg.ax = lerp(Sg.ax || 0, ax, sm); Sg.ay = lerp(Sg.ay || 0, ay, sm);
    // a dead stop or a jerk of your hand throws the kumma over in a few frames, never from one frame to the next
    const jolt = Math.min(1, 4500 / Math.max(1, Math.hypot(Sg.ax, Sg.ay)));
    const ca = Math.cos(-a), sa = Math.sin(-a);
    const lx = (ca * Sg.ax - sa * Sg.ay) * jolt, ly = (sa * Sg.ax + ca * Sg.ay) * jolt;
    let [dx, dy, dr, vx, vy, vr] = Sg.st;
    const k = 324, cc = 12.6, mmm = 0.3, kr = 200, cr = 9, mr = 1.6, mra = 0.25;
    const sub = Math.max(1, Math.ceil(dt * 240)), h = dt / sub;
    for (let i = 0; i < sub; i++) {
      vx += (-k * dx - cc * vx - mmm * lx) * h;
      vy += (-k * dy - cc * vy - mmm * ly) * h;
      vr += (-kr * dr - cr * vr - mr * lx - mra * (al * 180 / Math.PI) * 0.01) * h;
      dx += vx * h; dy += vy * h; dr += vr * h;
    }
    // as far as it may go it slows down into the stop, instead of hitting it
    if (Math.abs(dx) > 4) { dx = Math.sign(dx) * 4; vx = 0; }
    if (dy < -6.4 || dy > 1.6) { dy = clamp(dy, -6.4, 1.6); vy = 0; }
    if (Math.abs(dr) > 22) { dr = Math.sign(dr) * 22; vr = 0; }
    Sg.st = [dx, dy, dr, vx, vy, vr];
    const soft = (v, top) => { const u = Math.abs(v) / top; return u < 0.6 ? v : Math.sign(v) * top * (0.6 + 0.4 * Math.tanh((u - 0.6) / 0.4)); };
    return [soft(dx, 2.5), soft(dy, dy < 0 ? 4 : 1), soft(dr, 14)];
  }

  // ---------------------------------------------------------------- what is drawn
  const SIGN_HANDS = new Set(['thumb', 'thumbdown', 'peace']);
  function khalfanItems(p, extra, clip, ex) {
    const items = R.parts(p, { extra, hair: p.hatHair || null });      // (hatHair: curls while the hat basket has his kumma)
    if (p.hyaw || p.hpitch) turnHead(items, p);
    for (const it of items) {
      if (it.kind === 'hand' && SIGN_HANDS.has(it.shape)) it.M = KM.mul(it.M, KM.S(1.5, 1.5));
      it.L = lutForKind(it.kind, clip);
    }
    const back = [], mid = [], front = [];
    if (ex) { back.push(...ex.back || []); mid.push(...ex.mid || []); front.push(...ex.front || []); }
    for (const it of back.concat(mid, front)) if (!it.L) it.L = baseLut();
    const bi = items.findIndex((it) => it.kind === 'body');
    return back.concat(items.slice(0, bi + 1), mid, items.slice(bi + 1), front);
  }
  // Where a part goes on the screen (device pixels), into PUT. A square part sits on whole pixels; a turned or stretched one
  // is smoothed where it is, and in between (the first degree or two) the one runs into the other. (rx, ry) is the
  // rounding of the part it hangs from, taken over, so his parts step together instead of each a pixel on its own.
  const PUT = { pic: null, a: 1, b: 0, c: 0, d: 1, e: 0, f: 0, smooth: false, rx: 0, ry: 0 };
  function place(it, base, rx = 0, ry = 0) {
    const pic = picFor(it.spr, it.L || baseLut()), M = it.M, n = CELLPX;
    let a = (base[0] * M[0] + base[2] * M[1]) / n, b = (base[1] * M[0] + base[3] * M[1]) / n;
    let c = (base[0] * M[2] + base[2] * M[3]) / n, d = (base[1] * M[2] + base[3] * M[3]) / n;
    const ox = (pic.x - it.spr.ox) * n, oy = (pic.y - it.spr.oy) * n;
    const e = base[0] * M[4] + base[2] * M[5] + base[4] + a * ox + c * oy, f = base[1] * M[4] + base[3] * M[5] + base[5] + b * ox + d * oy;
    const turn = Math.max(Math.abs(b), Math.abs(c)), size = Math.max(Math.abs(Math.abs(a) - 1), Math.abs(Math.abs(d) - 1));
    PUT.pic = pic; PUT.smooth = false;
    if (base[0] !== n) { rx = ry = 0; }                                  // (not at his size: a review picture, cell for cell)
    else if (turn < 0.003 && (size < 0.003 || (whole(a * n) && whole(d * n)))) {
      if (size < 0.003) { a = Math.sign(a); d = Math.sign(d); }
      b = c = 0; rx = Math.round(e + rx) - e; ry = Math.round(f + ry) - f;
    } else {
      const w = 1 - ss((Math.max(turn, size) - 0.003) / 0.04);
      if (w > 0) { rx += (Math.round(e + rx) - e - rx) * w; ry += (Math.round(f + ry) - f - ry) * w; }
      PUT.smooth = true;
    }
    PUT.a = a; PUT.b = b; PUT.c = c; PUT.d = d; PUT.e = e + rx; PUT.f = f + ry; PUT.rx = rx; PUT.ry = ry;
    return PUT;
  }
  const whole = (v) => Math.abs(v - Math.round(v)) < 0.01;
  function drawPut(q, alpha) {
    if (!q.pic.img) return;
    if (g.imageSmoothingEnabled !== q.smooth) g.imageSmoothingEnabled = q.smooth;
    g.setTransform(q.a, q.b, q.c, q.d, q.e, q.f);
    if (alpha == null) { g.drawImage(q.pic.img, 0, 0); return; }
    const a0 = g.globalAlpha;
    g.globalAlpha = a0 * alpha; g.drawImage(q.pic.img, 0, 0); g.globalAlpha = a0;
  }
  function drawItems(list, base) {
    for (const it of list) if (it.spr) drawPut(place(it, base), it.alpha);
    g.imageSmoothingEnabled = false;
  }
  // him: his arms, hands, legs and head take the body's rounding, the kumma the head's; his feet stay where they stand
  const HIM = { n: 0, puts: [], sig: [], last: [], still: false, same: 0 };
  function placeHim(items, base) {
    let bx = 0, by = 0, hx = 0, hy = 0;
    const B = items.find((it) => it.kind === 'body'), H = items.find((it) => it.kind === 'head');
    if (B) { const q = place(B, base); bx = q.rx; by = q.ry; }
    if (H) { const q = place(H, base, bx, by); hx = q.rx; hy = q.ry; }
    HIM.n = 0;
    for (const it of items) {
      if (!it.spr) continue;
      const k = it.kind, onHead = k === 'kumma' && !it.free, onBody = k === 'head' || k === 'arm' || k === 'hand' || k === 'leg';
      const q = place(it, base, onHead ? hx : onBody ? bx : 0, onHead ? hy : onBody ? by : 0);
      const o = HIM.puts[HIM.n] || (HIM.puts[HIM.n] = {});
      HIM.n++;
      o.pic = q.pic; o.a = q.a; o.b = q.b; o.c = q.c; o.d = q.d; o.e = q.e; o.f = q.f; o.smooth = q.smooth; o.alpha = it.alpha;
    }
  }
  function drawHim() {
    for (let i = 0; i < HIM.n; i++) drawPut(HIM.puts[i], HIM.puts[i].alpha);
    g.imageSmoothingEnabled = false;
  }
  // a soft shadow on the ledge under him (on a window's title bar or the taskbar)
  function drawShadow(p, C) {
    const q = R.full(p);
    const MR = R.rootMatrix(q);
    let fy = groundY();
    if (KH.mode === 'air' || KH.mode === 'held' || KH.mode === 'hang' || KH.mode === 'wall') {
      const cx0 = KM.ap(MR, 0, -20)[0];
      fy = supportBelow(cx0, KM.ap(MR, 0, 0)[1] - 2).y;
    }
    const lowestY = Math.max(KM.ap(MR, q.flx, q.fly)[1], KM.ap(MR, q.frx, q.fry)[1], KM.ap(MR, 0, -20)[1] + 6);
    const kk = clamp(1 - Math.max(0, fy - lowestY) / 90);
    if (kk < 0.03 || KH.sink > 3) return;
    const cx = KM.ap(MR, 0, -20)[0];
    g.setTransform(C[0], 0, 0, C[3], C[4], C[5]);
    g.fillStyle = `rgba(20,12,8,${(0.2 * kk).toFixed(3)})`;
    g.beginPath();
    g.ellipse(cx, fy, 13 * (0.55 + 0.45 * kk), 1.8 * (0.6 + 0.4 * kk), 0, 0, Math.PI * 2);
    g.fill();
  }

  // ---------------------------------------------------------------- the pointer: poke, pick up, throw
  let drag = null, cupDrag = null;                                       // (cupDrag: the finjan taken from his coffee bubble)
  let manualClock = false;
  const clockNow = () => (manualClock ? T : performance.now() / 1000 - PACE.lost);
  // the things you click on stay yours, even with him in front of them: the taskbar's buttons, and every file and its name
  function userTargetAt(x, y) {
    if (drag) return false;
    if (WD.floor.kind === 'taskbar' && y >= WD.floor.y) return true;
    const B = WD.barOut;
    if (B && x >= B.x && x <= B.x + B.w && y >= B.y && y <= B.y + B.h) return true;
    for (const ic of WD.icons) if (x > ic.ax && x < ic.ax + ic.aw && y > ic.y - 2 && y < ic.yb) return true;
    return false;
  }
  function hitKhalfan(x, y) {
    if (!KH.pose || KH.gone) return false;
    if (KH.sink > 0.5 && y > groundY()) return false;
    const q = R.full(KH.pose);
    const inv = KM.inv(R.rootMatrix(q));
    const [lx, ly] = KM.ap(inv, x, y);
    return lx > -15 && lx < 15 && ly > -52 && ly < 5;
  }
  function grabAt(x0, y0, caught) {
    if (KH.mode === 'clip') endClip(false);
    const q = R.full(KH.pose), A = KH.mode === 'air' ? KH.air : null;
    const [lx, ly] = KM.ap(KM.inv(R.rootMatrix(q)), x0, y0);               // the spot on him under the cursor
    const glad = !!(KH.after && KH.after.kind === 'again');
    // (ox, oy: how far the cursor has come since; carry: the pose he was in, melting into the hanging one)
    KH.held = { pvx: lx, pvy: ly, rot: q.rot || 0, w: 0, t0: T, vx: 0, vy: 0, caught, glad, ox: x0 - mouse.x, oy: y0 - mouse.y, carry: { from: KH.pose, t0: T, dur: 0.16 } };
    if (A && !A.ground) {                                                 // caught in flight: the speed he had swings him round your hand
      const a = (q.rot || 0) * Math.PI / 180, dx = 0 - lx, dy = -20 - ly, rx = Math.cos(a) * dx - Math.sin(a) * dy, ry = Math.sin(a) * dx + Math.cos(a) * dy;
      KH.held.w = clamp((A.w || 0) * Math.PI / 180 * 0.4 + 0.5 * (rx * A.vy - ry * A.vx) / (rx * rx + ry * ry + 250), -9, 9);
    }
    KH.blend = null; KH.react = null;
    KH.mode = 'held'; KH.walkTo = null; KH.jump = null; KH.air = null; KH.hang = null; KH.after = null; KH.leap = null; KH.wallc = null; KH.reach = null; KH.later = null;
    KH.sit = null; KH.sitW = 0; KH.peek = null; KH.sink = 0;
    KH.plat = WD.floor; trackPlat(); lastTr = null;
    if (!caught) { KH.fun = glad ? 0.5 : 0; KH.fear = 0; }
    limbsFrom(KH.pose);
    sfx('grab', 0.7);
    if (caught) sfx('pop', 0.4); else if (glad) sfx('heart', 0.25);
    BR.touched = T;
  }
  // how fast the hand was going when it let go: over the last hundredths of a second of the drag, not the last jitter.
  // A flick still speeding up counts at its end, one already slowing keeps most of its speed; a hand that stopped is a drop
  function handSpeed(H, now) {
    const tr = H.track || [];
    if (tr.length < 2) return [0, 0];
    const last = tr[tr.length - 1], end = now - last[0] < 0.035 ? last[0] : now;
    const over = (win0) => {
      const t1 = end - win0;
      let i = tr.length - 1;
      while (i > 0 && tr[i - 1][0] > t1) i--;
      const b = tr[i], a = i ? tr[i - 1] : b, f = b[0] > a[0] ? clamp((t1 - a[0]) / (b[0] - a[0])) : 0;
      const d = Math.max(end - Math.max(t1, a[0]), 0.012);
      return [(last[1] - lerp(a[1], b[1], f)) / d, (last[2] - lerp(a[2], b[2], f)) / d];
    };
    const v1 = over(0.026), v2 = over(0.07);
    return Math.hypot(v1[0], v1[1]) >= Math.hypot(v2[0], v2[1]) ? v1 : [lerp(v1[0], v2[0], 0.6), lerp(v1[1], v2[1], 0.6)];
  }
  function throwHeld(soft, now = clockNow()) {
    if (KH.mode !== 'held') return;
    const H = KH.held, from = KH.pose;
    const com = KM.ap(R.rootMatrix(R.full(from)), 0, -20);
    let [vx, vy] = H.breakFree || H.ride ? [H.vx, H.vy] : handSpeed(H, now);
    const hand = Math.hypot(vx, vy);
    // he leaves with the hand's own speed (a wild one eased off, or he would only be a blur), and the swing he had on it
    const k = hand > 1 ? 1400 * Math.tanh(hand / 1400) / hand : 1;
    const g0 = KM.ap(R.rootMatrix(R.full(from)), H.pvx, H.pvy), sw = clamp(H.w, -8, 8) * 0.8;
    vx = vx * k - sw * (com[1] - g0[1]); vy = vy * k + sw * (com[0] - g0[0]);
    const speed = Math.hypot(vx, vy);
    const ry = com[1] + 20;
    startAir({ x: com[0], y: ry, vx, vy, rot: H.rot, w: H.w * 57.3, hard: hand > 900, self: !!soft || !!H.ride, canCatch: true, carry: { from, t0: T, dur: 0.14 }, face: H.face, faceT: H.faceT });
    KH.blend = null;
    const A = KH.air;
    A.dizzy = (H.spinAcc || 0) > 0.8;
    // let go inside a window (dropped, or a gentle toss): he is in its room. He falls to its bottom edge, bounces off its
    // sides and its title bar, and stays in there; thrown hard, he flies out across the screen as before
    const room = speed < 600 ? roomAt(com[0], ry) : null;
    const low = lowest(from, FOOT_PTS);
    A.lowPrev = Math.max(low, lowest(from, KUMMA_PTS));                    // (a ledge already higher than his feet does not catch him)
    if (room && (ry - 52 >= room.top || vy > -60)) { A.room = room.hwnd; A.canCatch = false; A.lowPrev = Math.min(A.lowPrev, room.y - 1); }
    let flip = false;
    if (!A.room && !A.self && A.vy < -220 && Math.abs(A.vx) < 0.6 * Math.abs(A.vy)) {
      // tossed straight up: he makes a flip of it, topping out under the screen's top, timed to land on his feet
      A.up = 1;
      for (let i = 0; i < 40 && fallTime(A)[1] < 16 + 52; i++) if (A.up < 6) A.up *= 1.2; else { A.vy *= 0.92; A.vx *= 0.92; }
      A.trick = true; flip = true;
      A.hard = false; A.canCatch = false;
      sfx('spin', 0.45);
    }
    // let go on his side or head down, close to the ground: a wriggle up, so there is time to get his feet under him
    if (!A.room && speed < 250) {                                          // set down a little under a ledge's edge: he hops up onto it
      const Q = WD.plats.find((q) => q.kind !== 'floor' && q !== WD.floor && com[0] > q.x0 + 4 && com[0] < q.x1 - 4 && q.y < low && q.y > low - 16);
      if (Q) A.vy = Math.min(A.vy, -Math.sqrt(2 * GRAV * (low - Q.y + 5)));
    }
    if (A.vy < 150 && Math.abs(wrapd(A.rot)) > 40 + 650 * Math.max(0, fallTime(A)[0] - 0.04)) A.vy = Math.min(A.vy, -130 - 0.4 * Math.abs(wrapd(A.rot)));
    planTurn(A, T, flip);
    if (speed > 260) sfx('whoosh', 0.5);
  }
  // poked again in the middle of a hop: it goes on from the height he is at, never from the floor
  function hopFrom(now) {
    const u = KH.react && KH.react.hop ? now - KH.react.t0 : 9;
    return u > 0.05 && u < 0.35 ? now - Math.min(u, 0.4 - u) : now;
  }
  function poke() {
    const now = T;
    KH.pokes = KH.pokes.filter((x) => now - x < 2.2);
    KH.pokes.push(now);
    const n = KH.pokes.length;
    const top = KH.pose ? KM.ap(R.rootMatrix(R.full(KH.pose)), 0, -50) : [KH.x, 70];
    BR.touched = now;
    if (KH.mode === 'clip') return;
    if (KH.mode === 'hang') { dropFromHang(now, KH.pose, KH.hang); KH.air.fall = true; mark('excl', 0.6); return; }
    if (KH.sit && KH.sit.sleep) { wake(now, true); return; }
    if (KH.peek) { KH.peek = null; KH.react = { t0: now, dur: 0.9, face: 'laugh', hop: true }; sfx('pop', 0.5); return; }
    if (KH.after && KH.after.kind === 'grumpy') {
      KH.after = null; KH.pokes = [];
      KH.react = { t0: hopFrom(now), dur: 0.9, face: 'laugh', hop: true }; sfx('pop', 0.5); floaty('heart', top[0], top[1], 3);
      return;
    }
    addAnger(0.22);
    if (KH.rage) return;
    if (n >= 7) { KH.react = { t0: now, dur: 1.6, face: 'dizzy', shake: true }; KH.dizzyUntil = now + 1.6; sfx('spin', 0.5); floaty('star', top[0], top[1], 3); KH.pokes = []; }
    else if (n >= 4) { const t0 = hopFrom(now); KH.react = { t0, dur: 1.2, face: 'huff', shake: true, hop: t0 !== now }; sfx('stomp', 0.45); }
    else { KH.react = { t0: hopFrom(now), dur: 0.7, face: n === 1 ? 'happy' : 'laugh', hop: true }; sfx(n === 1 ? 'pop' : 'blip', 0.5); floaty('heart', top[0], top[1], 2); }
  }
  function heldMove(x, y, now) {                                       // (where the hand has been: throwHeld reads its speed off this)
    const tr = KH.held.track || (KH.held.track = []);
    if (tr.length && now - tr[tr.length - 1][0] < 5e-4) tr.pop();
    tr.push([now, x, y]);
    while (tr.length > 2 && now - tr[1][0] > 0.12) tr.shift();
  }
  // the moment a mouse event really happened (a busy page hands them over late, several at a time)
  const eventTime = (e) => { const n = clockNow(), s = e && e.timeStamp / 1000; return !manualClock && s > n - 0.1 && s <= n ? s : n; };
  const toCells = (cx, cy) => [cx * kDip(), cy * kDip()];
  // The button can come up where this page never hears of it: the screen locked, a permission prompt or a game in front, his
  // window hidden with him in your hand. Then he hung there for ever, and his window went on asking for your mouse. Windows
  // says the button is up (onTick), and a quarter of a second later there is still no word of it: he is let go of.
  // (press: the mouse button that is down on him. A finger or a pen never shows as the button, so not theirs)
  let press = null;
  function missedUp() {
    const p0 = press;
    if (!p0 || p0.asked) return;
    p0.asked = true;
    setTimeout(() => { p0.asked = false; if (press === p0 && mouse.ld === false) pointerEnd({}); }, 250);
  }
  cv.addEventListener('pointerdown', (e) => {
    audioInit(); hurry();
    press = e.button === 0 && e.pointerType === 'mouse' ? { asked: false } : null;
    const [x, y] = toCells(e.clientX, e.clientY);
    mouse.x = x; mouse.y = y; mouse.in = true;
    if (e.button === 2) { if (desk) desk.menu(); return; }
    if (e.button === 0 && overCoffee(x, y)) {                          // the coffee: take the cup from the bubble
      cv.setPointerCapture(e.pointerId);
      cupDrag = { x0: x, y0: y, sx: e.clientX, sy: e.clientY, moved: false };
      brew().cup = { x, y, held: true };
      sfx('clink', 0.45);
      return;
    }
    if (e.button === 0 && NBX && KH.nimbus && (NBX.lifted() ? hitKhalfan(x, y) || onCloud(x, y) : onCloud(x, y) && !hitKhalfan(x, y))) {   // on his cloud: drag him through the air
      cv.setPointerCapture(e.pointerId);
      NBX.down(x, y, e); NBA.drag = true;
      return;
    }
    if (e.button !== 0 || !hitKhalfan(x, y)) return;
    cv.setPointerCapture(e.pointerId);
    if (KH.rage) { shake(T, 0.5); sfx('thud', 0.35); return; }        // not now
    if (KH.mode === 'air' || KH.mode === 'hang') { drag = { x0: x, y0: y, sx: e.clientX, sy: e.clientY, moved: true }; grabAt(x, y, KH.mode === 'air'); return; }
    if (KH.mode === 'held') return;
    drag = { x0: x, y0: y, sx: e.clientX, sy: e.clientY, moved: false };
    // pressed: he keeps his grin (a click or a pick-up, he will know in a moment)
    if (KH.mode === 'free' && !KH.react && !KH.after && KH.angerStage < 1 && !(KH.sit && KH.sit.sleep)) KH.react = { t0: T, dur: 30, face: 'grin', press: true };
  });
  cv.addEventListener('pointermove', (e) => {
    const [x, y] = toCells(e.clientX, e.clientY);
    mouse.x = x; mouse.y = y; mouse.in = true;
    if (NBA.drag) { NBX.move(x, y, e); cv.style.cursor = 'grabbing'; return; }
    if (cupDrag) {
      const B = brew();
      if (B && B.cup) { B.cup.x = x; B.cup.y = y; }
      if (!cupDrag.moved && Math.hypot(e.clientX - cupDrag.sx, e.clientY - cupDrag.sy) > 5) cupDrag.moved = true;
      cv.style.cursor = 'grabbing';
      return;
    }
    if (!drag) { cv.style.cursor = hitKhalfan(x, y) || overCoffee(x, y) ? 'grab' : 'default'; return; }
    if (!drag.moved && (KH.rage || KH.gone)) { drag = null; return; }     // (pressed, and then he powered up or went: not now)
    cv.style.cursor = 'grabbing';
    if (!drag.moved && Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) > 5) { drag.moved = true; grabAt(drag.x0, drag.y0, false); }
    if (KH.mode === 'held' && KH.held && !KH.held.ride) heldMove(x, y, eventTime(e));
  });
  function pointerEnd(e) {
    press = null;
    if (NBA.drag) { NBA.drag = false; cv.style.cursor = 'default'; if (NBX) NBX.up(); return; }
    if (cupDrag) { const d = cupDrag; cupDrag = null; cv.style.cursor = 'default'; giveCoffee(d); return; }
    if (!drag) return;
    const d = drag;
    drag = null;
    cv.style.cursor = 'default';
    if (!d.moved) { if (KH.react && KH.react.press) KH.react = null; poke(); return; }
    throwHeld(false, eventTime(e));
  }
  cv.addEventListener('pointerup', pointerEnd);
  cv.addEventListener('pointercancel', pointerEnd);
  cv.addEventListener('contextmenu', (e) => e.preventDefault());

  // ---------------------------------------------------------------- the Flying Nimbus (the game's)
  // Khalfan's golden cloud: ../playroom/js/nimbus.js and its 60-frame cloud, by reference. He whistles with a hand up,
  // points, the cloud streaks in from the edge of your screen, brakes beside him, he hops on. On the desktop he never
  // reads your keys and a tap anywhere else is your own click, so you fly him by dragging him (or the cloud) through
  // the air and letting go; left alone he flies a little tour of your screen and lands on a ledge (his favourite window,
  // the window you use, the taskbar). The tray's "Flying Nimbus" calls it and sends it away; now and then, when you
  // have stepped back from the PC a moment, he calls it himself.
  const NB_DATA = window.KHALFAN_NIMBUS || null;
  const NB_S = { size: 1, run: false, face: 'rest' };                  // the module's own settings: desktop cells are rig cells
  const NBA = { next: 0, legs: 0, target: null, landSet: false, drag: false, aimT: 0 };
  const nbMed = (a) => { const q = a.slice().sort((u, v) => u - v); return q[q.length >> 1]; };
  const NB_BOTTOM = NB_DATA ? nbMed(NB_DATA.bottom) : 21.5, NB_PARK = 3;
  function makeNimbus() {
    if (!window.KhalfanNimbus || !NB_DATA) return null;
    return window.KhalfanNimbus({
      KH, S: NB_S, g, keys: new Set(),
      get T() { return T; },
      get RM() { const Q = KH.plat || WD.floor; return { W: WD.W, H: WD.H, WALK: { x0: qlo(Q), x1: qhi(Q) } }; },
      floorY: () => groundY(), inputDir: () => [0, 0],
      sfx, whistle, puff, floaty, poke, audioInit, hitKhalfan,
      playClip: (k) => { const job = NBA.job; NBA.job = null; if (!job) playFromMenu(k); else if (HANDS.work && HANDS.lastWork === job) jobMove(k, job); }, endClip: () => endClip(),
      refreshUI() {}, plate() {}, redraw() {},
    });
  }
  function nimbusCall() {
    if (!NBX || KH.gone || KH.rage) return false;
    if (NBX.active()) { if (NBX.state.phase === 'ride') { NBX.leave(null); NBA.target = null; } return true; }   // again: back down
    if (KH.mode === 'clip') endClip();
    if (KH.mode === 'air' && KH.air.self) { KH.air.thenLand = () => nimbusCall(); return true; }   // (on his way down: once he has landed)
    if (KH.mode !== 'free') { if (KH.mode !== 'held') KH.pendingCall = { t: T, go: () => nimbusCall() }; return false; }   // (hanging, climbing: once he stands)
    if (KH.sit && KH.sit.sleep) wake(T, false);
    KH.sit = null; KH.peek = null; KH.sink = 0; KH.leap = null; KH.reach = null; KH.later = null; KH.jump = null;
    NBX.call();
    if (!NBX.active()) return false;
    KH.nimbus = true;
    Object.assign(NBA, { next: 0, legs: 3 + Math.floor(Math.random() * 3), target: null, landSet: false, job: null });
    BR.nimbusCool = T + rnd(1200, 2400);
    return true;
  }
  // the ledge under the cloud as it comes down: the highest one under his feet (not a file: too small for a cloud)
  function landingUnder(x, y) {
    let best = WD.floor;
    for (const Q of WD.plats) if (Q !== WD.floor && Q.kind !== 'icon' && standable(Q) && Q.x1 - Q.x0 > 60 && x >= Q.x0 + 12 && x <= Q.x1 - 12 && Q.y >= y - 3 && Q.y < best.y) best = Q;
    return best;
  }
  function nimbusStep(t, dt) {
    if (!NBX) return;
    const N0 = NBX.state, down = N0 && !NBX.lifted() && N0.phase !== 'leave';   // he is still on his ledge, waiting for it
    if (N0 && KH.mode !== 'free') {
      if (down && KH.mode === 'air' && KH.air.self) NBA.fell = true;    // his ledge went: the cloud waits for him to land
      else if (N0.phase !== 'leave') cloudOff(t);                       // picked up, thrown: it streaks off without him
    } else if (NBA.fell && N0) {                                         // on his feet again, somewhere else: it comes over to him
      NBA.fell = false;
      if (down) {
        const w = NB_BOTTOM / 21.5, lo = 8 + 34 * w, at = (s) => clamp(KH.x + s * 54 * w, lo, WD.W - lo);
        if (Math.abs(at(N0.side) - KH.x) < 44 * w) N0.side = -N0.side;
        N0.park.x = at(N0.side); N0.stopT = null;
        if (N0.phase === 'board') { N0.phase = 'arrive'; N0.t0 = t; }
      }
    }
    if (N0 && KH.mode === 'free') {                                      // his window dragged along under him: the cloud keeps to it
      const dx = NBA.kx == null || !(down || N0.phase === 'hopoff') ? 0 : KH.x - NBA.kx;
      if (dx) { N0.park.x += dx; if (N0.x0 != null && !N0.on) N0.x0 += dx; if (N0.tx != null) N0.tx += dx; }
      if (down) { N0.park.y = groundY() - NB_PARK - NB_BOTTOM; if (N0.phase === 'board') N0.y0 = groundY(); }
      const sp = Math.hypot(N0.vx, N0.vy);
      if (N0.phase === 'land' && !NBA.landSet && sp > 16) {              // sent down in full flight: it glides to a stop first
        N0.phase = 'ride'; NBA.brake = t; N0.goal = { x: N0.x + N0.vx * 0.3, y: N0.y + N0.vy * 0.3 };
      } else if (NBA.brake != null && N0.phase === 'ride') {
        if (N0.drag) { NBA.brake = null; N0.then = null; }               // (you took hold of him again)
        else if (sp < 12 || t - NBA.brake > 1.6) { NBA.brake = null; N0.phase = 'land'; N0.t0 = t; N0.goal = null; }
      }
      if (N0.phase === 'land' && N0.y < groundY() - NB_PARK - NB_BOTTOM - 5 && t - N0.t0 > 1) N0.t0 = t - 1;   // (still high up: all the way down before he hops off)
      if (KH.rageOnLand && down) cloudOff(t);                            // too angry for a ride
      else if (KH.rageOnLand && N0.phase === 'ride') NBX.leave(null);
      else if (N0.then && N0.phase === 'ride' && NBA.brake == null) NBX.leave();   // (a move asked for as he hopped on: down again for it)
    }
    if (!(NBA.fell && KH.mode !== 'free' && N0 && (N0.phase === 'board' || (N0.stopT && t - N0.stopT > 0.4)))) NBX.step(t, dt);
    const NB = NBX.state;
    // from a ledge high up the screen the cloud has to come down a little for his kumma to stay on it: it sinks there, it is not there at once
    if (NB && NB.phase === 'ride' && NB.on && NBA.y != null && dt > 0) {
      const more = NB.y - NBA.y - Math.abs(NB.vy) * dt;
      if (more > 0.6) { const up = Math.max(0, more - 80 * dt); NB.y -= up; NB.feetY -= up; NB.pivotY = NB.feetY; }
    }
    NBA.y = NB && NB.on ? NB.y : null;
    if (NB && NB.phase === 'land' && dt > 0) {                           // the way down starts gently (the module sets off at full speed)
      const v = NBA.v || [0, 0], d = Math.hypot(NB.vx - v[0], NB.vy - v[1]), lim = 260 * dt;
      const f = d > lim && Math.hypot(NB.vx, NB.vy) > Math.hypot(v[0], v[1]) ? lim / d : 1;
      const nv = [lerp(v[0], NB.vx, f), lerp(v[1], NB.vy, f)], cx = (nv[0] - NB.vx) * dt, cy = (nv[1] - NB.vy) * dt;
      NB.x += cx; NB.feetX += cx; NB.y += cy; NB.feetY += cy; NBA.v = nv;
      if (NB.on) { KH.x = NB.feetX; NB.pivotY = NB.feetY; }
    } else NBA.v = NB ? [NB.vx, NB.vy] : null;
    KH.nimbus = !!NB;
    NBA.kx = NB ? KH.x : null;
    if (!NB) { NBA.landSet = false; NBA.fell = false; NBA.brake = null; return; }
    if (NB.phase === 'ride' && KH.plat !== WD.floor) { KH.plat = WD.floor; trackPlat(); lastTr = null; }   // up and away: the whole screen is his
    if (NB.phase === 'land' && !NBA.landSet) {                          // coming down: onto the ledge under the cloud
      NBA.landSet = true;
      KH.plat = landingUnder(NB.feetX, NB.feetY); trackPlat(); lastTr = null;
    }
    if (NB.phase === 'ride') nimbusPilot(t, NB);
  }
  // sent off without him: it streaks away over the nearer edge (still too far off to be seen: it never came)
  function cloudOff(t) {
    const NB = NBX.state;
    if (!NB) return;
    if (!NB.spawned) { NBX.reset(); return; }
    Object.assign(NB, { phase: 'leave', t0: t - 0.35, on: false, lift: false, goal: null, drag: null, then: null, stopT: null, dir: NB.x > WD.W / 2 ? 1 : -1, anim: 'go', acc: 0 });
    NB.vx = NB.dir * 60;
    NBA.drag = false;
    sfx('whoosh', 0.6);
  }
  // his ledge is gone, but he is on the cloud or hopping onto it: only the ledge he would come down on changes. (False:
  // he is standing on it after all, or hopping off onto it)
  function cloudHolds() {
    const NB = NBX && NBX.state;
    if (!NB || !NBX.lifted() || NB.phase === 'hopoff') return false;
    KH.plat = supportBelow(KH.x, NB.y, null, KH.plat); trackPlat(); lastTr = null;
    return true;
  }
  // left alone on it, he flies himself: a few swoops round your screen (now and then past your cursor, never onto it),
  // then over to a ledge he likes, and down
  function nimbusPilot(t, NB) {
    if (NB.drag || NBA.drag) { NBA.next = t + 4; NBA.target = null; return; }   // you are flying him: he leaves it to you a while
    if (t < NBA.next || NBA.brake != null) return;
    const yTop = 110, yLow = WD.floor.y - NB_PARK - NB_BOTTOM - 4;
    if (NBA.legs > 0) {
      NBA.legs--;
      let gx = rnd(100, WD.W - 100), gy = rnd(yTop + 20, yLow);
      if (mouse.in && Math.random() < 0.35) { gx = clamp(mouse.x + pick([-90, 90]), 100, WD.W - 100); gy = clamp(mouse.y - 40, yTop, yLow); }
      NB.goal = { x: gx, y: gy };
      NBA.next = t + rnd(2.4, 4.2);
    } else if (!NBA.target) {
      const cands = WD.plats.filter((Q) => Q.kind !== 'icon' && standable(Q) && Q.x1 - Q.x0 > 90);
      const Q = weighted(cands, platScore) || WD.floor;
      NBA.target = Q; NBA.aimT = t;
      NB.goal = { x: clamp(rnd(Q.x0 + 40, Q.x1 - 40), 100, WD.W - 100), y: clamp(Q.y - NB_PARK - NB_BOTTOM - 2, yTop, yLow) };
    } else if (!NB.goal || t - NBA.aimT > 14) { NBX.leave(null); NBA.target = null; NBA.next = t + 1e9; }
  }
  // is (x, y) on the cloud? (the module's own test, for his window taking the mouse)
  function onCloud(x, y) {
    const NB = NBX && NBX.state;
    if (!NB || !NB.spawned) return false;
    const k = NB.frame - 1, cy = NB.y + NB.bobY + NB.dip;
    return Math.abs(x - NB.x) < NB_DATA.bodyW[k] * 0.5 && y > cy + NB_DATA.deck[k] - 2 && y < cy + NB_DATA.bottom[k] + 2;
  }

  // ---------------------------------------------------------------- his little acts (a few beats, one after another)
  // A boy with time on his hands: he walks a window's edge with his arms out, looks down over the end of it, races along
  // the taskbar, tiptoes past a resting cursor (and freezes when it stirs), hops along, stretches after a long sit, rocks
  // on his heels, kicks a pebble. Each act is a little script (a generator, one step a frame). It only says how he wants
  // to hold himself (KH.bit.want) and where he walks; actPose eases him there and back again, so an act can be cut short
  // at any moment without a jump.
  const AP_REST = { arm: 0, lx: -20, ly: -12, rx: 20, ry: -12, lean: 0, down: 0, tip: 0, nod: 0, tilt: 0, fl: 0, fr: 0, kick: 0 };
  const AP_HAND = new Set(['lx', 'ly', 'rx', 'ry']);
  const AP = { shape: 'open', z: 1 };
  function actRest() { for (const k in AP_REST) AP[k] = { x: AP_REST[k], v: 0 }; }
  actRest();
  function actPose(p, t, dt) {
    const W = KH.bit ? KH.bit.want : null, w = (W && W.rate) || 12, e = Math.exp(-w * dt);
    for (const k in AP_REST) {
      const s = AP[k];
      let to = W && W[k] != null ? W[k] : AP_HAND.has(k) ? s.x : AP_REST[k];
      if (AP_HAND.has(k) && AP.arm.x < 0.02) { s.x = to; s.v = 0; }        // hands down: the next act's place at once
      const x = s.x - to, b = s.v + w * x;                               // a critically damped spring, solved exactly
      s.x = to + (x + b * dt) * e; s.v = (s.v - w * b * dt) * e;
    }
    if (W) { AP.shape = W.hand || 'open'; AP.z = W.z != null ? W.z : 1; }
    const a = clamp(AP.arm.x);
    if (a > 0.01) {
      p.hlx = lerp(p.hlx, AP.lx.x, a); p.hly = lerp(p.hly, AP.ly.x, a); p.hrx = lerp(p.hrx, AP.rx.x, a); p.hry = lerp(p.hry, AP.ry.x, a);
      if (a > 0.4) { p.hl = p.hr = AP.shape; p.zl = p.zr = AP.z; }
    }
    const d = AP.down.x, up = AP.tip.x;
    p.lean += AP.lean.x; p.hrot += AP.tilt.x; p.hdy += AP.nod.x;
    p.y += d - up; p.fly += 0.9 * up - d - AP.fl.x; p.fry += 0.9 * up - d - AP.fr.x; p.frx += AP.kick.x;
    p.sy -= 0.03 * d; p.sx += 0.02 * d;
    if (W && !KH.react) { if (W.face) p.expr = W.face; if (W.eyes) p.eyes = W.eyes; }
  }
  function act(kind, script) { KH.bit = { kind, t0: T, want: {}, script, touched: BR.touched, walk: null, dt: 0 }; did(kind); return true; }
  function actStep(t, dt) {
    const B = KH.bit;
    if (!B) return;
    // anything bigger takes over: picked up, poked, cross, a file handed to him, a seat, a jump
    const off = KH.mode !== 'free' || KH.rage || KH.nimbus || KH.gone || KH.sit || KH.peek || KH.leap || KH.reach || KH.angerStage > 0
      || BR.touched !== B.touched || handsBusy() || (KH.react && KH.react.toss) || t < KH.dizzyUntil || t - B.t0 > 25;
    B.dt = dt;
    if (!off && !B.script.next().done) return;
    if (off && B.walk && KH.walkTo === B.walk) KH.walkTo = null;
    KH.bit = null;
  }
  function* pause(sec) { const e = T + sec; while (T < e) yield; }
  function* stroll(x, speed = 15) {                                       // walks there and stops; false when something else called him away
    const G = KH.walkTo = { x, speed };
    KH.bit.walk = G;
    while (KH.walkTo === G) yield;
    if (KH.walkTo) return false;
    while (KH.speed > 0.5) yield;
    return true;
  }
  // along a window's edge as along a wall beside the road: arms out, a wobble half-way, and he made it
  function* edgeWalk(Q) {
    const W = KH.bit.want, dir = KH.x - qlo(Q) > qhi(Q) - KH.x ? -1 : 1;
    const end = clamp(KH.x + dir * rnd(55, 90), qlo(Q) + 4, qhi(Q) - 4), slip = lerp(KH.x, end, rnd(0.4, 0.6));
    const sway = (a, f) => { const s = Math.sin(T * f) * a; W.lean = s * 0.5; W.ly = -15 - s; W.ry = -15 + s; };
    Object.assign(W, { arm: 1, lx: -24, ly: -15, rx: 24, ry: -15, face: 'focus' });
    yield* pause(0.45);
    for (const x of [slip, end]) {
      const G = KH.walkTo = { x, speed: 11 };
      KH.bit.walk = G;
      while (KH.walkTo === G) { sway(3.5, 3.4); yield; }
      if (KH.walkTo) return;
      if (x === end) break;
      const t0 = T;
      W.face = 'surprise'; sfx('scuff', 0.18);
      while (T - t0 < 1.1) { sway(12 * (1 - (T - t0) / 1.1), 10); yield; }
      W.face = 'relief'; yield* pause(0.4); W.face = 'focus';
    }
    Object.assign(W, { lean: 0, lx: -26, ly: -24, rx: 26, ry: -24, face: 'triumph' });
    yield* pause(0.9);
  }
  // to the end of the edge, and a long look down over it
  function* overEdge(Q) {
    const W = KH.bit.want, side = KH.x - Q.x0 < Q.x1 - KH.x ? -1 : 1;
    if (!(yield* stroll(side < 0 ? qlo(Q) : qhi(Q)))) return;
    lookAt(KH.x + side * 46, groundY() + 70, 1.9);
    Object.assign(W, { arm: 1, lx: -19, ly: -9, rx: 19, ry: -9, lean: side * 11, nod: 1.2, eyes: 'lookdown', face: 'curious', rate: 7 });
    yield* pause(1.7);
    KH.lookAt = null;
    Object.assign(W, { lean: -side * 4, nod: -0.6, eyes: null, face: 'surprise', rate: 14 });   // that is high
    yield* pause(0.55);
    Object.assign(W, { arm: 0, lean: 0, nod: 0, face: null, rate: 10 });
    if (!(yield* stroll(KH.x - side * rnd(18, 34)))) return;
    W.face = 'relief';
    yield* pause(0.8);
  }
  // on your marks, off he goes, and a little victory at the other end
  function* race(x) {
    const W = KH.bit.want, dir = Math.sign(x - KH.x) || 1;
    KH.lookYaw = { yaw: dir * 20, until: T + 0.8, only: true };
    Object.assign(W, { arm: 1, lx: -13, ly: -7, rx: 13, ry: -7, hand: 'fist', down: 2.2, lean: dir * 5, face: 'determined' });
    yield* pause(0.7);
    Object.assign(W, { arm: 0, down: 0, lean: 0 });
    sfx('whoosh', 0.14);
    if (!(yield* stroll(x, 42))) return;
    W.face = 'yay';
    yield* pause(0.12);
    for (const h of [9, 6]) {
      const J = KH.jump = { t0: T + 0.16, dur: 0.32, h, reach: true };
      while (KH.jump === J) yield;
    }
    W.face = 'proud';
    yield* pause(0.8);
  }
  // past a cursor at rest, on his toes; it stirs: he stands stock still and looks innocent
  function* tiptoe(x) {
    const W = KH.bit.want, dir = Math.sign(x - KH.x) || 1, mx = mouse.x, my = mouse.y;
    KH.lookYaw = { yaw: dir * 14, until: T + 0.5, only: true };
    Object.assign(W, { arm: 1, lx: -13, ly: -9, rx: 13, ry: -9, hand: 'rest', tip: 1.2, face: 'sneaky' });
    yield* pause(0.5);
    for (let stops = 0; ;) {
      const G = KH.walkTo = { x, speed: 11 };
      KH.bit.walk = G;
      while (KH.walkTo === G && T - mouse.moveT > 0.1) yield;
      if (KH.walkTo && KH.walkTo !== G) return;
      if (!KH.walkTo) break;                                              // he is past it
      KH.walkTo = null;
      Object.assign(W, { tip: 0, face: 'innocent' });
      yield* pause(0.9);
      const e = T + 2.5;
      while (T - mouse.moveT < 0.7 && T < e) yield;
      if (T >= e || ++stops > 2 || Math.hypot(mouse.x - mx, mouse.y - my) > 60) {   // caught: a giggle, and that was that
        W.arm = 0; KH.react = { t0: T, dur: 0.9, face: 'laugh', hop: true }; sfx('blip', 0.15);
        yield* pause(0.9);
        return;
      }
      Object.assign(W, { tip: 1.2, face: 'sneaky' });
    }
    Object.assign(W, { arm: 0, tip: 0, face: 'cheeky' });
    yield* pause(1.0);
  }
  // hop, hop, hop along his ledge: one foot, two feet
  function* hopAlong(Q) {
    const W = KH.bit.want, dir = KH.x - qlo(Q) > qhi(Q) - KH.x ? -1 : 1, n = 3 + Math.floor(Math.random() * 3);
    KH.lookYaw = { yaw: dir * 20, until: T + 0.3 + n * 0.7, only: true };
    Object.assign(W, { arm: 1, lx: -18, ly: -10, rx: 18, ry: -10, face: 'happy' });
    yield* pause(0.25);
    for (let i = 0; i < n; i++) {
      const J = KH.jump = { t0: T + 0.16, dur: 0.3, h: 6, landed: true };
      let down = false;
      W[dir > 0 ? 'fl' : 'fr'] = i % 2 ? 0 : 3;
      while (KH.jump === J) {
        const u = T - J.t0;
        if (u > 0 && u < J.dur) KH.x = clamp(KH.x + dir * 34 * KH.bit.dt, qlo(Q) + 3, qhi(Q) - 3);
        if (!down && u >= J.dur) { down = true; sfx('step', 0.2); puff(KH.x, groundY(), 2, 0.6); }
        yield;
      }
      W.fl = W.fr = 0;
    }
    W.arm = 0;
    yield* pause(0.5);
  }
  // up from a long sit or a nap: arms up, on his toes, a yawn, his neck one way and the other. Back after a good while:
  // he sees you, and waves
  function* stretch(back, hello) {
    const W = KH.bit.want;
    Object.assign(W, { rate: 7, arm: 1, lx: -27, ly: -27, rx: 27, ry: -27, tip: 1.3, nod: -0.8, face: 'yawning' });
    yield* pause(1.4);
    Object.assign(W, { lx: -24, ly: -13, rx: 24, ry: -13, tip: 0, nod: 0.3, tilt: 7, face: 'relief' });
    yield* pause(0.5);
    Object.assign(W, { arm: 0, tilt: -6 });
    yield* pause(0.45);
    Object.assign(W, { tilt: 0, nod: 0, face: 'happy' });
    yield* pause(0.4);
    if (!back) return;
    W.face = 'aha';
    yield* pause(0.4);
    KH.react = { t0: T, dur: 1.5, face: 'happy', wave: true };
    if (hello) say(LINES.hello);
    yield* pause(1.5);
  }
  // he looks, looks away, and looks again: what was that?
  function* twice(x, y) {
    const W = KH.bit.want;
    lookAt(x, y, 0.7); W.face = 'rest';
    yield* pause(0.7);
    KH.lookYaw = { yaw: 0, until: T + 0.5, only: true }; KH.lookAt = null; W.face = 'neutral';
    yield* pause(0.5);
    KH.lookYaw = null; lookAt(x, y, 1.3); W.face = 'intrigued'; W.tip = 1.2; W.nod = -0.6;
    mark('excl', 0.7);
    yield* pause(0.5);
    W.tip = 0; W.nod = 0;
    yield* pause(0.9);
  }
  // nothing to do: hands behind his back, rocking from side to side; a pebble to kick; a look at his shoes
  function* rock() {
    const W = KH.bit.want, t0 = T, dur = rnd(2.8, 4.6);
    Object.assign(W, { arm: 1, lx: -5.5, ly: -3.4, rx: 5.5, ry: -3.4, hand: 'rest', z: 0, face: Math.random() < 0.5 ? 'whistle' : 'innocent' });
    while (T - t0 < dur) { const s = Math.sin((T - t0) * 2.7); W.lean = 3.4 * s; W.fl = 0.9 * Math.max(0, s); W.fr = 0.9 * Math.max(0, -s); yield; }
    Object.assign(W, { arm: 0, lean: 0, fl: 0, fr: 0 });
    yield* pause(0.35);
  }
  function* kick() {
    const W = KH.bit.want, x0 = KH.x, gy = groundY();
    Object.assign(W, { eyes: 'lookdown', nod: 1, face: 'bored' });
    yield* pause(0.7);
    Object.assign(W, { rate: 16, kick: -3, fr: 2.4, lean: -3 });
    yield* pause(0.26);
    Object.assign(W, { rate: 26, kick: 6, fr: 2.2, lean: 2 });
    yield* pause(0.09);
    sfx('tick', 0.12);
    parts.push({ kind: 'rock', c: 's', t0: T, x: x0 + 11, y: gy - 3, vx: 62, vy: -58, floor: gy, life: 0.9 });   // off it goes
    Object.assign(W, { eyes: null, nod: 0, face: 'curious' });
    lookAt(x0 + 90, gy - 10, 1.1);
    yield* pause(0.16);
    Object.assign(W, { rate: 10, kick: 0, fr: 0, lean: 0 });
    yield* pause(1.0);
  }
  function* shoes() {
    const W = KH.bit.want;
    Object.assign(W, { eyes: 'lookdown', nod: 1.3, tilt: 4, face: 'curious' });
    yield* pause(0.6);
    for (let i = 0; i < 3; i++) { W.fr = 2; yield* pause(0.16); W.fr = 0; sfx('tick', 0.06); yield* pause(0.2); }
    Object.assign(W, { eyes: null, nod: 0, tilt: 0, face: 'happy' });
    yield* pause(0.6);
  }

  // ---------------------------------------------------------------- his routines (the brain)
  // A quiet buddy and a pestering kid: he potters about, sits on your windows, peeks out of the taskbar, jumps to the
  // window you are using, sleeps when you are away, and (mischief) chases your cursor and rides it by his kumma.
  // One thing at a time: what he starts he finishes (unless you call him away), then a breath, then something else than
  // what he just did. He has so much go in him: running and jumping spend it, sitting brings it back.
  const BR = { next: 4, touched: 0, fgChanged: null, chaseUntil: 0, chaseCool: 6, rideCool: 25, focusCool: 0, attnCool: 600,
    typingSince: null, keyT: -99, keyN: 0, clicks: [], lastLd: false, newWinCool: 0, seenHwnds: null,
    iconsOpen: 0, lastClickT: -99, hoverIconT: null, nudgeCool: 0, nimbusCool: 900,
    raw: null, inputT: -99, workT: -99, lastClick: null, energy: 0.7, recent: [], moves: [], diary: null, freeT: null, pauseFor: 2, chase: null,
    stirT: null, drowsy: false, idleMax: 0, up: null, filesT: null, filesCool: 0, names: null, newFile: null, newFileCool: 0, startles: 0, startleT: -99, waveCool: 0, from: null };
  const LATE = () => WD.hour >= 23 || WD.hour < 5;
  // how much go the hour gives him: sleepy at night, slow after lunch
  const dayGo = () => (LATE() ? 0.4 : WD.hour < 7 ? 0.75 : WD.hour >= 13 && WD.hour < 15 ? 0.7 : WD.hour >= 21 ? 0.7 : 1);
  function did(name) {
    BR.recent.push([name, T]);
    if (BR.recent.length > 14) BR.recent.shift();
    if (BR.diary) BR.diary.push([T, name]);
  }
  // what he may do next: how much he likes it, what it costs him (below 0: a rest), how long before he does it again (s)
  const DO = {
    wander: [20, 0.08, 6], sit: [17, -0.5, 25], company: [16, 0.1, 80], move: [15, 0.25, 25], look: [9, 0, 12], leap: [17, 0.25, 40], peek: [7, 0.1, 110], hangoff: [6, 0.2, 110],
    dangle: [5, 0.15, 100], wall: [8, 0.35, 120], icons: [15, 0.3, 70], read: [10, 0, 45], hopdown: [10, 0.1, 5], climbcol: [14, 0.3, 40], leave: [40, 0.1, 5],
    yawn: [3, -0.1, 90], nimbus: [6, 0.2, 60], race: [7, 0.5, 170], edge: [10, 0.15, 130], over: [7, 0.05, 110], tiptoe: [20, 0.1, 150], hopalong: [6, 0.25, 120],
    rock: [6, -0.05, 60], kick: [4, 0, 120], shoes: [3, 0, 120],
  };
  const LOUD = new Set(['race', 'hopalong', 'leap', 'icons', 'wall', 'hangoff', 'climbcol', 'nimbus', 'peek', 'tiptoe']);
  const CALM_MOVES = ['think-idea', 'reading', 'sit-poses', 'lie-back', 'kumma-tip', 'talk-look', 'hand-signs', 'pride-love', 'attitude', 'bench-sit', 'wave-bow'];
  // how much he feels like it now: never the same thing twice running, seldom what he did a moment ago; lively things
  // when he is full of go, a seat when he is not; the big ones wait while you are busy
  function likes(name, w, t) {
    const [w0, cost, cool] = DO[name], E = BR.energy;
    w = w == null ? w0 : w;
    for (let i = BR.recent.length - 1, back = 0; i >= 0; i--, back++) {
      if (BR.recent[i][0] !== name) continue;
      w *= (back === 0 ? 0 : back === 1 ? 0.3 : back === 2 ? 0.6 : 1) * clamp((t - BR.recent[i][1]) / cool, 0.02, 1);
      break;
    }
    w *= cost > 0 ? lerp(1, clamp(E * 1.8 - 0.25, 0.05, 1.3), clamp(cost * 4)) : cost < -0.2 ? lerp(2.2, 0.55, E) : 1;
    if (LOUD.has(name) && t - BR.workT < 15) w *= 0.3;
    return w;
  }
  function platScore(Q) {
    if (Q === WD.floor) return 1;
    let s = 1;
    if (Q.kind === 'fav') s *= 4;                                      // his favourite window
    if (WD.fg && Q.hwnd === WD.fg.hwnd) s *= 2;
    if (Q.x1 - Q.x0 < 90) s *= 0.4;
    if (Q === BR.from) s *= 0.25;                                         // (not straight back where he came from)
    return s;
  }
  function weighted(items, wfn) {
    const ws = items.map(wfn), sum = ws.reduce((a, b) => a + b, 0);
    if (sum <= 0) return null;
    let r = Math.random() * sum;
    for (let i = 0; i < items.length; i++) { r -= ws[i]; if (r <= 0) return items[i]; }
    return items[items.length - 1];
  }
  // can he jump from here to (x, y)? returns the take-off velocity or null.
  //   land   up to 230 cells up: he lands on top
  //   catch  up to 340: the jump tops out with his hands at the edge; he grabs it and pulls himself up
  //   super  higher still: he charges up first, then one big jump
  function leapPlan(x0, y0, x1, y1, kind = 'land') {
    const dx = x1 - x0;
    if (Math.abs(dx) > 520) return null;
    // (down from a ledge so near the top of the screen that there is no room over his head: only a little hop off it.
    // Without this he could not come down from such a window at all)
    const low = kind === 'land' && y1 > y0 + 20 ? y0 - 5 : 1e9;
    const apexY = kind === 'catch' ? y1 - 3 : kind === 'super' ? y1 - 26
      : Math.min(low, Math.max(60, Math.min(y0, y1) - (22 + 0.12 * Math.abs(dx) + Math.max(0, y0 - y1) * 0.08)));
    if (apexY >= y0 || (apexY < 56 && low > 1e8)) return null;
    const vy = -Math.sqrt(2 * GRAV * (y0 - apexY));
    const tUp = -vy / GRAV, tDown = kind === 'catch' ? 0 : Math.sqrt(2 * Math.max(0, y1 - apexY) / GRAV);
    const vx = dx / (tUp + tDown);
    if (Math.abs(vx) > 520) return null;
    return { vx, vy, tt: tUp + tDown };
  }
  // where did it go? (what he was on his way to is not there any more)
  function puzzled(x, y) { lookAt(x, y, 1.3); if (!KH.react) KH.react = { t0: T, dur: 1.2, face: pick(['confused', 'shrug', 'disappoint']) }; }
  function goTo(Q, x, speed = 15, then = null, again = false) {
    if (KH.mode !== 'free') return false;
    KH.sit = null; KH.peek = null; KH.bit = null;
    const cur = KH.plat || WD.floor;
    if (Q === cur) { KH.walkTo = { x, speed, then }; return true; }
    // a ledge just over his head: he reaches up for it; a high one with a climbable side: up the side
    if (reachable(cur, Q) && Math.random() < 0.8) return climbUpTo(Q, then);
    const up = cur.y - Q.y;
    if (up > 150) { const wf = wallFor(cur, Q); if (wf && Math.random() < 0.75) return startWall(wf, then); }
    // pick the take-off spot on this ledge nearest the landing spot, walk there, then leap
    const kind = up <= 230 ? 'land' : up <= 340 ? 'catch' : 'super';
    let tx = clamp(x, qlo(Q) + 2, qhi(Q) - 2), ty = Q.y;
    if (kind === 'catch') {                                              // aim for the end of the edge nearest him (room for both hands)
      tx = holdX(Q, KH.x);
      ty = Q.y + 46;
    }
    const fromX = clamp(tx, qlo(cur), qhi(cur));
    let best = null;
    for (const off of [0, -60, 60, -140, 140, -260, 260]) {
      const sx = clamp(fromX + off, qlo(cur), qhi(cur));
      const plan = leapPlan(sx, cur.y, tx, ty, kind);
      if (plan && (!best || Math.abs(sx - KH.x) < Math.abs(best.sx - KH.x))) best = { sx, plan };
      if (best && off === 0) break;
    }
    if (!best) return false;
    const leapNow = () => {
      const L = ledgeNow(Q, tx);                                         // (the world has been read again since: that ledge, where it is now)
      if (KH.mode !== 'free' || !sameLedge(KH.plat, cur)) return;
      if (!L) { puzzled(tx, ty); return; }                               // covered or closed while he walked there
      const lx = L.x1 - L.x0 === Q.x1 - Q.x0 ? tx + L.x0 - Q.x0 : clamp(tx, qlo(L) + 2, qhi(L) - 2);
      const plan = leapPlan(KH.x, groundY(), lx, ty + L.y - Q.y, kind);
      if (!plan) { if (again || !goTo(L, lx, speed, then, true)) puzzled(lx, L.y); return; }   // it moved off: after it, once
      KH.leap = { t0: T, plan, Q: L, tx: lx, kind, charge: kind === 'super' ? 0.62 : 0.25, dir: Math.sign(lx - KH.x) || 1, then, again };
      plant(KH.leap);
      sfx('scuff', 0.3);
    };
    KH.walkTo = { x: best.sx, speed: Math.abs(best.sx - KH.x) > 160 ? 32 : speed, then: leapNow };
    return true;
  }
  function launchLeap(t) {
    const L = KH.leap, p = KH.pose, cur = KH.plat || WD.floor;
    KH.leap = null;
    if (KH.mode !== 'free' || KH.rage || KH.nimbus) return;              // (picked up, or into something else, mid crouch)
    if (L.kind === 'out') {                                              // off a window's sill, down to whatever is there
      startAir(Object.assign({ x: KH.x, y: groundY() - 0.01, self: true, fall: false, canCatch: true }, L.plan));
      if (p) limbsFrom(p);
      KH.blend = p ? { from: p, t0: t, dur: 0.12 } : null;
      sfx('jump', 0.4);
      return;
    }
    // worked out afresh as he leaves the ground: from where he stands now to where the ledge is now, so he lands where he aimed
    const Q = ledgeNow(L.Q, L.tx);
    if (!Q) { KH.blend = p ? { from: p, t0: t, dur: 0.25 } : null; KH.react = { t0: t, dur: 0.9, face: 'curious' }; return; }   // the ledge went: he straightens up
    const tx = L.kind === 'catch' ? L.tx + (Q.x1 - Q.x0 === L.Q.x1 - L.Q.x0 ? Q.x0 - L.Q.x0 : 0) : clamp(L.tx + (Q.x1 - Q.x0 === L.Q.x1 - L.Q.x0 ? Q.x0 - L.Q.x0 : 0), qlo(Q), qhi(Q));
    const plan = (L.kind === 'hop' ? hopPlan(KH.x, groundY(), tx, Q.y) : leapPlan(KH.x, groundY(), tx, L.kind === 'catch' ? Q.y + 46 : Q.y, L.kind)) || L.plan;
    startAir({ x: KH.x, y: groundY() - 0.01, vx: plan.vx, vy: plan.vy, self: true, leap: true, canCatch: L.kind === 'catch', only: Q, missY: Q.kind === 'icon' || Q === WD.floor ? null : Q.y, skip: cur.kind === 'icon' || Q.y > cur.y + 4 ? cur : null });   // (down in front of the ledge he leaves, not back onto it)
    // what he meant to do there, there only: come down on something in the way he tries once more from it
    KH.air.thenLand = L.then && (() => { const N = ledgeNow(Q, tx); if (sameLedge(KH.plat, Q)) L.then(); else if ((L.again && KH.plat.y <= cur.y + 4) || !N || !goTo(N, tx, 32, L.then, true)) puzzled(tx, Q.y); });
    // his legs push him off over a few frames (his arms already swinging up), then he flies the arc he worked out
    const v = Math.hypot(plan.vx, plan.vy);
    KH.air.push = { r0: clamp(70 / v, 0.05, 1), T: Math.max(0.05, v / 5400) };
    KH.air.yaw0 = p ? wrapd(p.yaw) : 0;
    if (p) { limbsFrom(p); KH.limb.hlx[1] = 118; KH.limb.hrx[1] = -118; KH.limb.hly[1] = KH.limb.hry[1] = -224; }
    KH.blend = null;
    sfx('jump', L.kind === 'hop' ? 0.3 : 0.45);
    if (L.kind === 'super') { puff(KH.x, groundY(), 10, 1.5); floaty('spark', KH.x, groundY() - 20, 4); }
    else if (L.kind !== 'hop') puff(p ? p.x : KH.x, cur.y, 4, 0.7);
    if (Math.abs(plan.vx) > 300 || plan.vy < -420) sfx('whoosh', 0.3);
    if (L.kind !== 'hop') BR.leapCool = t + rnd(6, 14);
  }
  // a small hop down to the next file, or off onto the taskbar
  function hopPlan(x0, y0, x1, y1) {
    const top = Math.min(y0, y1) - 13, apexY = top < 57 ? Math.min(y0 - 2, 57) : top;
    const vy = -Math.sqrt(2 * GRAV * (y0 - apexY)), tt = -vy / GRAV + Math.sqrt(2 * Math.max(0, y1 - apexY) / GRAV);
    return { vx: (x1 - x0) / tt, vy, tt };
  }
  function sitDown(dur = rnd(12, 35), face = null) {
    if (KH.mode !== 'free') return;
    KH.walkTo = null;
    KH.sit = { t0: T, until: T + dur, ph: Math.random() * 6, face, sleep: false };
    sfx('sit', 0.35);
  }
  function standUp() { if (KH.sit) { KH.sit = null; } }
  function sleep() {
    if (KH.mode !== 'free') return;
    if (!KH.sit) sitDown(1e9);
    KH.sit.sleep = true; KH.sit.until = 1e9; KH.sit.sleepT = T;
    if (KH.pose) KH.blend = { from: KH.pose, t0: T, dur: 0.9 };           // his head sinks slowly
    sfx('tick', 0.15);
  }
  function wake(t, poked) {
    if (!KH.sit || !KH.sit.sleep) return;
    const slept = t - (KH.sit.sleepT || t);
    BR.stirT = null;
    if (KH.pose) KH.blend = { from: KH.pose, t0: t, dur: 0.35 };
    if (!poked) {                                                       // you are back: his eyes open, a moment, then up (and a stretch: see the brain)
      KH.sit = Object.assign(KH.sit, { sleep: false, until: t + 1.1, face: 'tired', woke: slept });
      return;
    }
    KH.sit = null;                                                      // poked awake: a start
    KH.react = { t0: t, dur: 0.8, face: 'startle', hop: true };
    mark('excl', 0.7);
    sfx('boing', 0.3);
    setTimeout(() => { if (!KH.rage) say(LINES.hello); }, 700);
    BR.next = t + rnd(2, 4);
  }
  // peekaboo behind whatever he stands on: the taskbar, a window's top edge, a file. A sneaky look, his hands on the edge,
  // and he drops behind it (drawn cut off there), his fingers last. He moves along behind it, his fingers feel for the
  // edge, then his kumma, then his eyes: a look round, down again if you come close, and out he springs. A file is
  // narrower than he is: he squeezes down into it, and comes up out of it, or out of another one
  const PK = { HIDE: 58, HAT: 39, EYES: 17, FILE: 9, GRIP: 27 };
  function startPeek() {
    const Q = KH.plat || WD.floor, m = Q.kind === 'icon' ? 0 : PK.GRIP + 2;
    if (KH.mode !== 'free' || (Q === WD.floor && WD.floor.kind !== 'taskbar') || Q.kind === 'room') return false;
    if (m && Q.x1 - Q.x0 < 2 * m + 4) return false;                       // too short to hide behind
    KH.sit = null; KH.walkTo = null;
    const x = m ? clamp(KH.x, Q.x0 + m, Q.x1 - m) : Q.cx;
    const go = () => {
      if (KH.mode !== 'free' || !sameLedge(KH.plat, Q)) return;
      KH.peek = { t0: T, stage: 'set', next: T + 0.3, ducks: 0, face: 'sneaky', hold: 0, tips: [0, 0], waits: 0 };
      plant(KH.peek);
      KH.sinkV = 0;
    };
    if (Math.abs(x - KH.x) > 1.5) KH.walkTo = { x, speed: 15, then: go }; else go();
    return true;
  }
  function peekStep(t, dt) {
    DT = dt || DT; TK.t = t; TK.pose = KH.pose;
    const Pk = KH.peek;
    const glide = (to, w) => {                                           // a spring with no bounce: he eases out of one place and into the next
      const n = Math.max(1, Math.ceil(dt * 120)), h = dt / n;
      for (let i = 0; i < n; i++) { KH.sinkV = (KH.sinkV || 0) + ((to - KH.sink) * w * w - 2 * w * (KH.sinkV || 0)) * h; KH.sink += KH.sinkV * h; }
    };
    if (!Pk) {
      if (!KH.sink || KH.mode !== 'free') { KH.sink = 0; KH.sinkV = 0; return; }
      glide(0, 16);
      if (Math.abs(KH.sink) < 0.15 && Math.abs(KH.sinkV) < 4) { KH.sink = 0; KH.sinkV = 0; }
      return;
    }
    const Q = KH.plat || WD.floor, ey = Q.y, file = Q.kind === 'icon';
    const near = mouse.in && Math.abs(mouse.x - KH.x) < 50 && mouse.y > ey - 110 && mouse.y < ey + 30;
    const stage = (s, wait) => { Pk.stage = s; Pk.at = t; Pk.next = t + wait; };
    if (Pk.at == null) Pk.at = t;
    if (Pk.was === 'pop') Pk.stage = 'pop';                              // (sent down again by your cursor while he is in the air: once he has landed)
    if (Pk.was && Pk.was !== Pk.stage) Pk.at = t;                        // (sent up or down from outside, by a file, by your cursor: that begins now)
    const u = t - Pk.at;
    let hold = 1, tl = 0, tr = 0;                                        // his hands on the edge; his fingertips over it (0) or hidden (1)
    if (Pk.stage === 'set') {
      if (t > Pk.next) { stage('duck', 0); sfx('whoosh', 0.25); }
    } else if (Pk.stage === 'duck') {
      glide(PK.HIDE + 8, 11);
      if (KH.sink >= PK.HIDE - 0.5) { KH.sink = PK.HIDE; KH.sinkV = 0; if (t > Pk.next) { stage('under', rnd(0.8, 1.8)); Pk.to = null; } }
    } else if (Pk.stage === 'under') {
      KH.sink = PK.HIDE; KH.sinkV = 0;
      tl = tr = u > 0.1 ? 1 : 0;                                         // (his fingers let go last)
      if (u > 0.3) {
        if (Pk.to == null) {
          Pk.to = KH.x + (Math.random() < 0.5 ? -1 : 1) * rnd(40, 160);
          if (file) {                                                    // whack-a-mole: he comes up out of another file
            const others = WD.icons.filter((ic) => ic.id !== Q.id && WD.plats.includes(ic));
            if (others.length && Math.random() < 0.8) { KH.plat = pick(others); KH.x = KH.plat.cx; KH.cut = true; return; }
          }
        }
        if (!file) KH.x = approach(KH.x, clamp(Pk.to, Math.max(Q.x0, 0) + PK.GRIP + 2, Math.min(Q.x1, WD.W) - PK.GRIP - 2), dt * 90);
      }
      if (t > Pk.next) {
        if (near && Pk.waits < 6) { Pk.waits++; Pk.next = t + 0.6; Pk.to = file ? null : mouse.x + (KH.x < mouse.x ? -120 : 120); }   // you are right there: he tries further along (never for long)
        else stage(file ? 'rise' : 'tips', 0.55);
      }
    } else if (Pk.stage === 'tips') {                                    // one hand feels for the edge, then the other
      KH.sink = PK.HIDE;
      tr = u > 0.22 ? 0 : 1;
      if (near && u > 0.3 && Pk.waits < 6) { Pk.waits++; stage('under', 0.7); Pk.to = mouse.x + (KH.x < mouse.x ? -120 : 120); }
      else if (t > Pk.next) stage('rise', rnd(2.6, 4.4));
    } else if (Pk.stage === 'rise') {                                    // his kumma, a wait, then his eyes over the edge
      if (file && !Pk.out) { Pk.out = true; Pk.next = t + rnd(1.6, 3); }
      glide(file ? PK.FILE : u < 0.65 ? PK.HAT : PK.EYES, file ? 11 : 9);
      Pk.face = 'sneaky';
      if (!file && (KH.x < Math.max(Q.x0, 0) + 16 || KH.x > Math.min(Q.x1, WD.W) - 16)) { stage('duck', 0.2); return; }   // (the window went from in front of him: down, and along behind what is left)
      const look = t - mouse.moveT > 2.5 ? (u < 1.4 ? 0 : u < 2.1 ? -16 : u < 2.8 ? 16 : 0) : 0;   // nobody about? left, right (or his eyes on your cursor)
      KH.lookYaw = { yaw: look, until: t + 0.1 };
      if (near && u > 0.45) { Pk.ducks++; Pk.out = false; if (Pk.ducks >= 3) stage('pop', 0); else { stage('duck', 0.2); sfx('whoosh', 0.25); } }
      else if (t > Pk.next) stage('pop', 0);
    } else if (Pk.stage === 'pop') {                                     // a dip, and he springs out over the edge and lands on it
      const HIGH = Pk.ducks >= 3 ? 15 : 9, DIP = 0.15, PUSH = 0.08;
      Pk.face = Pk.ducks >= 3 ? 'laugh' : 'cheeky';
      if (Pk.s0 == null) Pk.s0 = KH.sink;
      const s1 = Pk.s0 + 4;
      if (u < DIP) { KH.sink = Pk.s0 + 4 * ss(u / DIP); hold = 1; } else {
        if (!Pk.up) { Pk.up = true; sfx('pop', 0.4); }
        const k = GRAV * PUSH / 2, v = Math.sqrt(k * k + 2 * GRAV * (s1 + HIGH)) - k, f = u - DIP - PUSH;   // (off his hands, faster and faster, then his own weight)
        KH.sink = f < 0 ? s1 - v * (f + PUSH) ** 2 / (2 * PUSH) : s1 - v * PUSH / 2 - v * f + 0.5 * GRAV * f * f; KH.sinkV = f < 0 ? -v * (f + PUSH) / PUSH : -v + GRAV * f;
        hold = KH.sink > 5 ? 1 : 0;
        if (f > v / GRAV && KH.sink >= 0) {
          KH.sink = 0; KH.sinkV = 0; KH.peek = null;
          KH.landT = t; KH.landHard = 0.45; sfx('land', 0.4); puff(KH.x, ey, 4);
          if (Pk.ducks >= 3) KH.react = { t0: t, dur: 0.9, face: 'laugh' };
          BR.next = t + rnd(3, 6);
          return;
        }
      }
    }
    Pk.was = Pk.stage;
    Pk.hold = approach(Pk.hold || 0, hold, dt / 0.16);
    Pk.tips[0] = approach(Pk.tips[0], tl, dt / 0.12); Pk.tips[1] = approach(Pk.tips[1], tr, dt / 0.12);
  }
  function nearestPlatUnder(x, y) {
    let best = null;
    for (const Q of WD.plats) if (x >= Q.x0 + 4 && x <= Q.x1 - 4 && Q.y >= y - 4 && (!best || Q.y < best.y)) best = Q;
    return best || WD.floor;
  }
  function startRide(t) {
    // a jump up at the cursor; he catches it by the top of his kumma and hangs there
    KH.sit = null; KH.walkTo = null;
    KH.jump = { t0: t + 0.16, dur: 0.3, h: 10, reach: true, thenRide: true };
    mark('excl', 0.5);
  }
  function beginRide(t) {
    KH.held = { pvx: 0, pvy: -50, rot: 0, w: 0, t0: t, vx: 0, vy: 0, ride: true, until: t + rnd(7, 16) };
    KH.blend = { from: KH.pose, t0: t, dur: 0.15 };
    KH.mode = 'held'; KH.jump = null; KH.plat = WD.floor; trackPlat();
    limbsFrom(KH.pose);
    sfx('grab', 0.6); sfx('heart', 0.25);
    BR.rideCool = t + rnd(150, 300);
  }

  // out of a window's room: a hop off its bottom edge, and down he drops onto whatever is below it
  function hopOut(t) {
    const Q = KH.plat;
    if (KH.mode !== 'free' || !Q || Q.kind !== 'room') return false;
    KH.sit = null; KH.roomStay = null; KH.walkTo = null;
    KH.react = { t0: t, dur: 0.45, face: 'determined' };
    const dir = KH.x - Q.x0 < Q.x1 - KH.x ? 1 : -1;                       // toward the middle of the screen side
    KH.leap = { t0: t, Q: null, kind: 'out', charge: 0.32, dir, plan: { vx: dir * rnd(30, 70), vy: -170 } };
    plant(KH.leap);
    return true;
  }
  // his eyes and head on a spot of your screen for a moment (a window that opened, a file), then back
  function lookAt(x, y, sec) { KH.lookAt = { x, y, until: T + sec }; }
  // a look round at something that is really there: the window you use, a file, along his ledge, up at the sky
  function glance(t) {
    const spots = [[KH.x + pick([-1, 1]) * rnd(120, 260), groundY() - 24, 2], [KH.x + rnd(-120, 120), 10, 1]];
    const f = WD.fg && WD.rects.find((r) => r.hwnd === WD.fg.hwnd);
    if (f) spots.push([f.x + f.w * rnd(0.25, 0.75), f.y + f.h * rnd(0.15, 0.6), 3]);
    if (WD.icons.length) { const ic = pick(WD.icons); spots.push([ic.cx, ic.y + 10, 1.5]); }
    const s = weighted(spots, (q) => q[2]);
    lookAt(s[0], s[1], rnd(1.1, 2.2));
    if (Math.random() < 0.45 && !KH.react) KH.react = { t0: t + 0.25, dur: 1.2, face: pick(['curious', 'intrigued', 'thinking', 'soft']) };
    return true;
  }
  // would he be in your way there? In front of where you last clicked (you may be typing there), or by a window's buttons
  function inTheWay(x, Q) {
    const c = BR.lastClick, top = Q === WD.floor ? Q.y - 2 : Q.y + 14;
    if (c && T - BR.lastClickT < 120 && Math.abs(c.x - x) < 58 && c.y > Q.y - 62 && c.y < top) return true;
    return !!(Q.hwnd && Q.kind !== 'room' && Q.full && x > Q.x1 - 74);
  }
  // he sits down here, or first walks on to the nearest spot where he is out of your way
  function settleDown(dur, face) {
    const Q = KH.plat || WD.floor;
    let x = KH.x;
    if (Q.kind !== 'icon' && inTheWay(x, Q)) {
      for (const d of [70, -70, 110, -110, 160, -160, 230, -230]) {
        const nx = KH.x + d;
        if (nx > qlo(Q) + 6 && nx < qhi(Q) - 6 && !inTheWay(nx, Q)) { x = nx; break; }
      }
    }
    if (Math.abs(x - KH.x) < 3) sitDown(dur, face);
    else KH.walkTo = { x, speed: 15, then: () => sitDown(dur, face) };
    return true;
  }
  // what each of his ideas does; false when it cannot be done here (he thinks of something else at once)
  const TRY = {
    wander(t, Q) {
      const lo = qlo(Q) + Math.min(16, (Q.x1 - Q.x0) / 8), hi = qhi(Q) - Math.min(16, (Q.x1 - Q.x0) / 8), L = KH.x - lo, Rr = hi - KH.x;
      if (hi - lo < 44) return false;
      const run = BR.energy > 0.55 && t - BR.workT > 15 && Math.random() < 0.2;
      let dir = Math.random() < clamp(Rr / (hi - lo), 0.12, 0.88) ? 1 : -1;
      if ((dir > 0 ? Rr : L) < 36) dir = -dir;
      // a real stroll, never a shuffle of a few steps, and never up against the end of the ledge; then a look round
      const far = Math.min(dir > 0 ? Rr : L, run ? rnd(110, 240) : rnd(45, 150));
      KH.walkTo = { x: KH.x + dir * far, speed: run ? 32 : 15, idle: true, then: Math.random() < 0.5 ? () => glance(T) : null };
      return true;
    },
    sit() {
      const tired = 1 - BR.energy;
      return settleDown((LATE() ? rnd(25, 55) : rnd(12, 24)) + 14 * tired, Math.random() < 0.3 ? 'whistle' : tired > 0.6 && Math.random() < 0.5 ? 'calm' : null);
    },
    company(t, Q) {                                                       // over to the window you work in, and a seat on its edge
      const P2 = WD.fg && Q.hwnd !== WD.fg.hwnd && WD.plats.find((q) => q.hwnd === WD.fg.hwnd && q.x1 - q.x0 > 90);
      if (!P2) return false;
      BR.from = Q;
      return goTo(P2, lerp(P2.x0, P2.x1, rnd(0.2, 0.6)), 15, () => later(rnd(0.4, 1), () => settleDown(rnd(20, 40), P2.kind === 'fav' ? 'soft' : null)));
    },
    look(t) { return glance(t); },
    leap(t, Q) {
      const cands = WD.plats.filter((P2) => P2 !== Q && P2.x1 - P2.x0 > 40);
      for (let i = 0; i < 4 && cands.length; i++) {
        const tgt = weighted(cands, (P2) => platScore(P2) * clamp(1.25 - Math.max(0, P2.x0 - KH.x, KH.x - P2.x1) / 320, 0.06, 1));   // (rather one close by)
        if (!tgt) return false;
        cands.splice(cands.indexOf(tgt), 1);
        const then = () => later(rnd(0.5, 1.3), () => { if (Math.random() < 0.55) settleDown(rnd(12, 28), null); else glance(T); });
        if (goTo(tgt, rnd(tgt.x0 + 20, Math.max(tgt.x0 + 21, tgt.x1 - 20)), 15, then)) { BR.from = Q; if (Math.random() < 0.15) say(LINES.go); return true; }
      }
      return false;
    },
    peek() { return startPeek() !== false; },
    hangoff(t, Q) {
      const side = KH.x - Q.x0 < Q.x1 - KH.x ? -1 : 1;
      if (Math.abs((side > 0 ? qhi(Q) : qlo(Q)) - KH.x) > 160) return false;
      KH.walkTo = { x: holdX(Q, side > 0 ? Q.x1 : Q.x0), speed: 15, then: () => { if (KH.mode === 'free' && sameLedge(KH.plat, Q)) hangOff(KH.plat, side, T); } };
      return true;
    },
    dangle(t) { dangle(t); return KH.mode === 'hang'; },
    wall(t, Q) { const wf = wallFor(Q, null); return !!wf && startWall(wf, () => later(rnd(0.4, 1), () => { if (Math.random() < 0.6) sitDown(rnd(10, 25), 'proud'); })); },
    icons(t) { return visitIcon(t) !== false; },
    climbcol(t, Q) { return climbColumn(Q.col) !== false; },
    hopdown() { return hopDown(); },
    read() { readIcon(); return true; },
    leave(t) { return hopOut(t); },
    nimbus(t) { if (nimbusCall()) return true; BR.nimbusCool = t + 120; return false; },
    yawn(t) { KH.react = { t0: t, dur: 1.6, face: 'yawning', yawn: true }; return true; },
    race(t, Q) {
      const dir = KH.x - Q.x0 > Q.x1 - KH.x ? -1 : 1, room = dir > 0 ? qhi(Q) - 14 - KH.x : KH.x - qlo(Q) - 14;
      return room > 130 && act('race', race(KH.x + dir * Math.min(room, rnd(170, 330))));
    },
    edge: (t, Q) => act('edge', edgeWalk(Q)),
    over: (t, Q) => act('over', overEdge(Q)),
    tiptoe(t, Q) {
      const dir = Math.sign(mouse.x - KH.x) || 1, x = mouse.x + dir * rnd(48, 74);
      return x > qlo(Q) + 6 && x < qhi(Q) - 6 && act('tiptoe', tiptoe(x));
    },
    hopalong: (t, Q) => act('hopalong', hopAlong(Q)),
    rock: () => act('rock', rock()),
    kick: () => act('kick', kick()),
    shoes: () => act('shoes', shoes()),
  };
  function chooseAction(t) {
    const Q = KH.plat || WD.floor, wide = Q.x1 - Q.x0, late = LATE(), onWin = Q.kind === 'window' || Q.kind === 'fav';
    if (KH.after) { KH.after = null; if (KH.pose) KH.blend = { from: KH.pose, t0: t, dur: 0.2 }; }
    const opts = [];
    const may = (name, w) => { w = likes(name, w, t); if (w > 0) opts.push([name, w]); };
    if (Q.kind === 'room' && KH.roomNew) {                                // in a window's room, first: off to the nearer corner, to sit by the edge
      KH.roomNew = false;
      const dl = KH.x - Q.x0, dr = Q.x1 - KH.x, side = dl < dr ? -1 : 1;
      const sit = () => { if (inRoom() && KH.mode === 'free') sitDown(rnd(25, 50), Math.random() < 0.4 ? 'soft' : null); };
      if (Math.min(dl, dr) < 170 && Math.random() < 0.75) KH.walkTo = { x: side < 0 ? qlo(Q) + 3 : qhi(Q) - 3, speed: 15, then: sit };
      else sit();
      did('settle in');
      return;
    }
    if (Q.kind === 'icon') {                                              // standing on a file: file things
      may('sit'); may('look', 6); may('read'); may('peek', 12); may('dangle', 7); may('hopdown'); may('leap', 5); may('shoes', 3);
      if (Q.col && Q.col.icons[Q.col.icons.indexOf(Q) + 1]) may('climbcol');
    } else if (Q.kind === 'room') {                                       // in a window's room: he makes himself at home
      may('sit', 28); may('wander', 9); may('look', 10); may('rock'); may('shoes');
      may('dangle', 6);                                                   // hanging off the window's bottom edge, then back in
      if (t - (KH.roomSince || t) > (KH.roomStay || (KH.roomStay = rnd(80, 200)))) may('leave');
    } else {
      may('wander'); may('sit', late ? 30 : null); may('look'); may('company'); may('rock'); may('kick'); may('shoes');
      may('yawn', late ? 10 : null);
      if (WD.plats.length > 1) may('leap');
      if (onWin || WD.floor.kind === 'taskbar') may('peek', onWin ? 5 : 8);   // behind the taskbar, or a window's top edge
      if (onWin) { may('hangoff'); if (wide > 110) may('edge'); may('over'); }
      may('dangle');                                                      // over the taskbar's edge, a window's edge
      if (wallFor(Q, null)) may('wall');
      const near = Math.min(1e9, ...WD.icons.filter((ic) => WD.plats.includes(ic)).map((ic) => Math.abs(ic.cx - KH.x)));
      if (near < 1e9) may('icons', near > 480 ? 0 : near > 300 ? 4 : 17);                  // the files on the desktop, whenever they are in the open: his favourite playground
      if (wide > 240) may('race');
      if (wide > 130) may('hopalong');
      // a cursor at rest just along his ledge
      if (S.mischief && wide > 200 && mouse.in && !mouse.ld && t - mouse.moveT > 1.5 && t - mouse.moveT < 60 && mouse.y > Q.y - 120 && mouse.y < Q.y - 4 && Math.abs(mouse.x - KH.x) > 45 && Math.abs(mouse.x - KH.x) < 125) may('tiptoe');
      if (NBX && S.mischief && t > BR.nimbusCool && WD.idle > 20000 && WD.idle < 180000) may('nimbus');
    }
    while (opts.length) {
      const a = weighted(opts, (o) => o[1]);
      if (!a) break;
      opts.splice(opts.indexOf(a), 1);
      if (TRY[a[0]](t, Q)) {
        if (!KH.bit) did(a[0]);
        BR.energy = clamp(BR.energy - Math.max(0, DO[a[0]][1]) * 0.6, 0, 1);
        return;
      }
    }
    BR.next = t + rnd(1.5, 3);                                            // nothing to be done here just now
  }

  // a file in play (his kumma out, its menu open): nothing else until it is over
  function handsBusy() { return HANDS.hold || hatOn() || (HANDS.offer && T - HANDS.nearT < 2); }
  // in the middle of something he means to finish
  const engaged = () => !!(KH.bit || KH.later || KH.next || (KH.walkTo && KH.walkTo.then && !KH.walkTo.idle));

  // what he notices of you: your clicks, the keyboard (only that a key was pressed, never which), how long you were gone
  function senses(t, dt) {
    if (WD.raw !== BR.raw) {
      // when the last input was (main looks four times a second). An input the mouse did not make is a key: reckoned from
      // its time, not from "something happened lately", which took every stop of the mouse for a keystroke
      BR.raw = WD.raw;
      const at = t - WD.idle / 1000;
      if (at > BR.inputT + 0.05) {
        BR.inputT = at;
        if (at > mouse.moveT + 0.35 && at > BR.lastClickT + 0.35 && !mouse.ld) { BR.keyT = at; BR.keyN++; if (BR.typingSince == null) BR.typingSince = at; }
      }
      BR.idleMax = WD.idle < 1500 ? BR.idleMax : WD.idle;
      if (WD.idle < 10000) BR.drowsy = false;
      // a new file on your desktop (one or two at a time: not the whole list read again)
      const names = new Set((WD.raw && WD.raw.icons || []).map((ic) => ic.name));
      if (BR.names && BR.names.size && names.size > BR.names.size && names.size <= BR.names.size + 2) {
        const nw = WD.icons.find((ic) => !BR.names.has(ic.name));
        if (nw) BR.newFile = { ic: nw, t };
      }
      if (names.size) BR.names = names;
    }
    if (t - BR.keyT > 3) { BR.typingSince = null; BR.keyN = 0; }
    BR.typing = BR.typingSince != null && BR.keyN >= 4 && t - BR.typingSince > 3;
    BR.click = mouse.ld && !BR.lastLd;
    if (BR.click) {
      BR.lastClickT = t;
      if (!hitKhalfan(mouse.x, mouse.y)) { BR.lastClick = { x: mouse.x, y: mouse.y }; BR.workT = t; }
    }
    if (BR.typing) BR.workT = t;
    BR.lastLd = mouse.ld;
    const dE = KH.sit ? (KH.sit.sleep ? 0.03 : 0.02) : KH.mode !== 'free' || KH.bit ? 0 : KH.walkTo ? -0.004 : 0.006;
    BR.energy = clamp(BR.energy + dE * dt, 0, Math.max(dayGo(), BR.energy - 0.002 * dt));
  }
  // how far the cursor has travelled in the last second (cells)
  function mousePath() { let s = 0; const mh = mouse.hist; for (let i = 1; i < mh.length; i++) s += Math.hypot(mh[i][1] - mh[i - 1][1], mh[i][2] - mh[i - 1][2]); return s; }

  // The chase, as a small boy does it: he picks a way and runs it out. You cross over him: he skids, sees which way you
  // went, and sets off again. You stop: he stops under you and reaches up for it, once. Then he has had enough.
  function chaseStep(t, Q) {
    const C = BR.chase, tx = clamp(mouse.x, qlo(Q) + 2, qhi(Q) - 2), ex = tx - KH.x;
    const lost = !mouse.in || mouse.y < Q.y - 230 || mouse.y > Q.y + 40 || mouse.x < Q.x0 - 40 || mouse.x > Q.x1 + 40;
    if (!lost) C.seenT = t;
    const over = t > BR.chaseUntil || t - C.seenT > 0.9;
    const go = () => { C.stage = 'run'; C.runs++; C.dir = Math.sign(ex) || 1; C.wrongT = null; C.t = t; KH.walkTo = C.walk = { x: tx, speed: 42, near: 7 }; };
    if (C.stage === 'run') {
      if (KH.walkTo === C.walk) {
        if (ex * C.dir > 7) { C.wrongT = null; if (!lost) C.walk.x = tx; }   // (only ever further along the way he runs)
        else if (ex * C.dir < -20) { if (C.wrongT == null) C.wrongT = t; }
        if ((C.wrongT != null && t - C.wrongT > 0.15 && t - C.t > 0.45) || over) { KH.walkTo = null; C.stage = 'skid'; C.t = t; sfx('scuff', 0.16); }
      } else { C.stage = 'under'; C.t = t; }
    } else if (C.stage === 'skid') {
      if (t - C.t > (C.runs ? 0.45 : 0.3) && KH.speed < 1) { if (!over && C.runs < 4 && Math.abs(ex) > 38) go(); else { C.stage = 'under'; C.t = t; } }
    } else {                                                              // under it
      if (Math.abs(ex) > 44 && !over && C.runs < 4 && t - C.t > 0.4 && !KH.react) go();
      else if (!C.cheer && !lost && t - C.t > 0.25 && t - mouse.moveT > 0.3 && mouse.y < Q.y - 50 && !KH.react) {
        C.cheer = t; KH.react = { t0: t, dur: 0.95, face: 'yay', arms: true, hop: true };
      } else if (over || (C.cheer && t - C.cheer > 1.6) || t - C.t > 3) endChase(t, lost && !C.cheer);
    }
  }
  function endChase(t, lost) {
    BR.chase = null; BR.chaseUntil = 0;
    if (lost && !KH.react) { lookAt(mouse.x, mouse.y, 1.1); KH.react = { t0: t, dur: 1.0, face: pick(['disappoint', 'shrug', 'curious']) }; }   // where did it go?
    BR.next = Math.max(BR.next, t + rnd(1.5, 3));
  }

  function brain(t, dt) {
    senses(t, dt);
    const idle = WD.idle, typing = BR.typing, click = BR.click;

    if (KH.mode === 'held' && KH.held && KH.held.ride) {
      const H = KH.held;
      if (click || t > H.until || !mouse.in) {                         // a click (or he has had enough): he lets go
        throwHeld(true);
        KH.air.fall = false;
        if (Math.random() < 0.5) KH.sayOnLand = null;
      }
    }
    if (KH.mode !== 'free') { endChaseQuiet(); if (KH.bit || AP.arm.x > 0) { KH.bit = null; actRest(); } }
    // manners: your cursor heading for the file (or the bit of taskbar) he is on means you want it. He gets out of the way
    // rather than make you click round him: a duck to another file, a hop off, or back up from dangling over the taskbar
    // (not with your file in his hat, or its menu open: your cursor is on him because you just gave him something, and
    // hopping off would snap the kumma back onto his head in one frame)
    if (handsBusy()) BR.hoverIconT = null;
    else if (mouse.in && !drag && t > BR.nudgeCool && !KH.rage && !KH.nimbus && !KH.gone) {
      const Q = KH.plat;
      // the file under the cursor, if he is standing, hanging or sitting over it (a column's files are closer together
      // than he is tall, so standing on one he covers the one above)
      let overIt = false;
      if (KH.pose && (KH.mode === 'free' || KH.mode === 'hang')) {
        const ic = WD.icons.find((c) => mouse.x > c.ax && mouse.x < c.ax + c.aw && mouse.y > c.y - 2 && mouse.y < c.yb);
        if (ic) {
          const cs = [[-15, -52], [15, -52], [-15, 5], [15, 5]].map(([lx, ly]) => KM.ap(R.rootMatrix(R.full(KH.pose)), lx, ly));
          const bx0 = Math.min(...cs.map((c) => c[0])), bx1 = Math.max(...cs.map((c) => c[0])), by0 = Math.min(...cs.map((c) => c[1])), by1 = Math.max(...cs.map((c) => c[1]));
          overIt = mouse.x > bx0 - 6 && mouse.x < bx1 + 6 && mouse.y > by0 - 6 && mouse.y < by1 + 6;   // the cursor on a file, and on him
        }
      }
      const dangling = KH.mode === 'hang' && KH.hang && KH.hang.P === WD.floor && mouse.y > WD.floor.y - 6 && Math.abs(mouse.x - KH.hang.hx) < 40;
      // in a window's room he sits in front of its buttons: the cursor resting on him a while (not grabbing) moves him on
      const roomHover = inRoom() && KH.mode === 'free' && !mouse.ld && hitKhalfan(mouse.x, mouse.y);
      const passing = !roomHover && t - mouse.moveT < 0.05 && mousePath() > 140;   // (only on its way across: nothing to do with him)
      if ((overIt || dangling || roomHover) && !passing) { if (BR.hoverIconT == null) BR.hoverIconT = t; } else BR.hoverIconT = null;
      if (BR.hoverIconT != null && t - BR.hoverIconT > (roomHover && !overIt && !dangling ? 1.2 : 0.35)) {
        BR.hoverIconT = null; BR.nudgeCool = t + 1.5;
        if (dangling) { KH.hang.dur = 0; KH.hang.next = 'climb'; }
        else if (KH.peek) { KH.peek.stage = 'duck'; KH.peek.next = t + 0.15; sfx('whoosh', 0.2); }
        else if (KH.mode === 'hang') { KH.hang.dur = 0; KH.hang.next = 'drop'; }
        else {
          did('nudged');
          KH.sit = null; KH.bit = null; KH.walkTo = null; KH.react = { t0: t, dur: 0.5, face: 'surprise' };
          later(0.2, () => {
            if (Q && Q.kind === 'icon') { if (!hopDown()) goTo(WD.floor, Q.cx + 30); }
            else if (Q && Q.kind === 'room') {                            // along the sill, away from the cursor (or the other way)
              let tx = clamp(KH.x + (mouse.x < KH.x ? 70 : -70), qlo(Q), qhi(Q));
              if (Math.abs(tx - KH.x) < 30) tx = clamp(KH.x + (mouse.x < KH.x ? -70 : 70), qlo(Q), qhi(Q));
              KH.walkTo = { x: tx, speed: 32, then: () => { if (inRoom()) sitDown(rnd(20, 40)); } };
            } else KH.walkTo = { x: clamp(KH.x + (mouse.x < KH.x ? 45 : -45), qlo(Q || WD.floor), qhi(Q || WD.floor)), speed: 32 };   // a step aside along his ledge
          });
        }
      }
    }
    // the desktop's files just came into view (everything minimised, or Win+D): he lights up and runs to his favourite.
    // Once they have stayed a moment and he is on his feet again (his window may just have gone from under him)
    const nOpen = WD.icons.filter((ic) => WD.plats.includes(ic)).length;
    if (nOpen && !BR.iconsOpen) BR.filesT = t; else if (!nOpen) BR.filesT = null;
    BR.iconsOpen = nOpen;
    if (BR.filesT != null && t - BR.filesT > 0.6) {
      if (t - BR.filesT > 8 || t < BR.filesCool || t < 3 || typing) BR.filesT = null;
      else if (KH.mode === 'free' && !inRoom() && !KH.rage && !KH.nimbus && !KH.peek && !KH.leap && !KH.reach && !KH.jump && !KH.after && !engaged() && !handsBusy() && t > KH.dizzyUntil && !(KH.sit && KH.sit.sleep)) {
        BR.filesT = null; BR.filesCool = t + rnd(60, 120); did('files!');
        KH.sit = null; KH.walkTo = null; endChaseQuiet();
        KH.react = { t0: t, dur: 0.8, face: 'yay', hop: true }; mark('excl', 0.7); sfx('pop', 0.3);
        const ic = WD.icons.filter((c) => WD.plats.includes(c)).sort((a, b) => Math.abs(a.cx - KH.x) - Math.abs(b.cx - KH.x))[0];
        if (Math.abs(ic.cx - KH.x) < 480) later(0.9, () => visitIcon(T, Math.random() < 0.5 ? 'climb' : 'sit'));
        else lookAt(ic.cx, ic.y, 1.6);                                    // (the other end of the screen: a longing look)
      }
    }
    actStep(t, dt);
    if (KH.mode !== 'free' || KH.rage || KH.leap || KH.jump || KH.gone || KH.reach || KH.nimbus) return;
    if (handsBusy()) { endChaseQuiet(); return; }

    // asleep: he stirs at the first touch, and wakes when you go on (you are really back)
    if (KH.sit && KH.sit.sleep) {
      if (idle >= 1500) BR.stirT = null;
      else if (BR.stirT == null) BR.stirT = t;
      else if (t - BR.stirT > 1.7) wake(t, false);
      return;
    }
    // you are long gone: a yawn, he sits down, and falls asleep there
    const nap = LATE() ? 120000 : 180000;
    if (idle > nap - 20000 && !KH.walkTo && !KH.peek && !engaged()) {
      if (idle > nap) { did('sleep'); sleep(); return; }
      if (!BR.drowsy && !KH.sit) { BR.drowsy = true; did('drowsy'); KH.react = { t0: t, dur: 1.6, face: 'yawning', yawn: true }; later(1.7, () => { if (WD.idle > 60000) sitDown(60, 'drowsy'); }); return; }
      if (KH.sit) { KH.sit.until = Math.max(KH.sit.until, t + 5); KH.sit.face = 'drowsy'; }
    }
    if (KH.peek) return;

    const Q = KH.plat || WD.floor;
    // a click near him (not on him) startles him a little. The next ones only turn his head: he is used to it
    if (click && mouse.in && !inRoom() && Math.hypot(mouse.x - KH.x, mouse.y - (groundY() - 26)) < 70 && !hitKhalfan(mouse.x, mouse.y) && !KH.react && !KH.bit) {
      BR.startles = t - BR.startleT > 90 ? 1 : BR.startles + 1; BR.startleT = t;
      if (BR.startles === 1 && !typing) KH.react = { t0: t, dur: 0.6, face: 'startle', hop: !KH.sit };
      else lookAt(mouse.x, mouse.y, 0.9);
    }

    // a new window opened: he looks at it (now and then he looks twice)
    if (WD.rects.length && BR.seenHwnds) {
      const r = WD.rects.find((q) => !BR.seenHwnds.has(q.hwnd));
      if (r && !r.max) {
        const x = r.x + r.w / 2, y = r.y + r.h * 0.3;
        if (t < BR.newWinCool || typing || engaged() || KH.walkTo || KH.react) lookAt(x, y, 1.2);
        else if (!KH.sit && KH.sitW === 0 && !KH.after && Math.random() < 0.4) act('twice', twice(x, y));
        else { lookAt(x, y, 1.6); KH.react = { t0: t, dur: 1.2, face: 'curious' }; mark('qmark', 1.0); }
        BR.newWinCool = t + 20;
      }
    }
    BR.seenHwnds = new Set(WD.rects.map((r) => r.hwnd));
    // a new file on your desktop: he goes over to read what it is
    if (BR.newFile) {
      const { ic, t: t1 } = BR.newFile;
      if (t - t1 > 12 || !WD.icons.includes(ic)) BR.newFile = null;
      else if (!engaged() && !KH.react) {
        BR.newFile = null;
        lookAt(ic.cx, ic.y + 10, 1.6); KH.react = { t0: t, dur: 1.2, face: 'intrigued' }; mark('qmark', 1.0);
        if (t > BR.newFileCool && !typing && !inRoom() && WD.plats.includes(ic) && !mouse.ld && Math.abs(ic.cx - KH.x) < 480) {
          BR.newFileCool = t + 90; KH.sit = null; KH.walkTo = null; did('new file');
          later(1.3, () => { if (WD.plats.includes(ic)) goTo(ic, ic.cx, 32, () => later(0.3, () => readIcon())); });
        }
      }
    }

    const mischief = S.mischief && !typing;
    // mischief 1: the cursor parked just over his head for a moment: he jumps up and rides it by his kumma. Only over the
    // bare desktop and when you have not clicked for a while: never over a window you are working in
    if (mischief && t > BR.rideCool && mouse.in && !KH.sit && !engaged() && t - BR.lastClickT > 15) {
      const top = groundY() - 52;
      const dx = mouse.x - KH.x, dy = top - mouse.y;
      if (Math.abs(dx) < 14 && dy > 6 && dy < 34 && t - mouse.moveT > 1.0 && !WD.rects.some((r) => mouse.x >= r.x && mouse.x <= r.x + r.w && mouse.y >= r.y && mouse.y <= r.y + r.h)) { did('ride'); endChaseQuiet(); startRide(t); return; }
    }
    // mischief 2: the cursor zipping about near his ledge: he gives chase (and stops under it, arms up)
    if (mischief && !BR.chase && t > BR.chaseCool && mouse.in && !mouse.ld && !engaged() && !inRoom() && Q.kind !== 'icon' && Q.x1 - Q.x0 > 90 && (!KH.sit || t - KH.sit.t0 > 6)
      && mouse.y > Q.y - 160 && mouse.y < Q.y - 2 && mouse.x > Q.x0 && mouse.x < Q.x1 && Math.abs(mouse.x - KH.x) > 20 && t > KH.dizzyUntil && mousePath() > 180) {
      BR.chaseUntil = t + rnd(6, 10); BR.chaseCool = BR.chaseUntil + rnd(35, 90);
      BR.chase = { stage: 'skid', t, dir: 0, seenT: t, wrongT: null, cheer: 0, walk: null, runs: 0 };   // (a beat to see where it is going, and off)
      KH.sit = null; KH.walkTo = null; did('chase');
      if (Math.random() < 0.5) mark('excl', 0.6);
    }
    if (BR.chase) {
      if (typing || t - BR.chaseUntil > 6 || (KH.walkTo && KH.walkTo !== BR.chase.walk)) endChaseQuiet();
      else { chaseStep(t, Q); return; }
    }

    // he follows you to the window you switch to (sometimes); else a look at it. Not while you still have hold of it
    if (BR.fgChanged && t - BR.fgChanged < 4 && WD.fg && !mouse.ld && t - BR.fgChanged > 0.4) {
      BR.fgChanged = null;
      const tgt = WD.plats.filter((P2) => P2.hwnd === WD.fg.hwnd && P2.x1 - P2.x0 > 60)[0], r = WD.rects.find((q) => q.hwnd === WD.fg.hwnd);
      if (tgt && tgt !== Q && t > BR.focusCool && !typing && !inRoom() && !engaged() && (!KH.sit || t - KH.sit.t0 > 8) && Math.random() < (WD.fg.fav ? 0.7 : 0.35)) {   // (in a room he stays put)
        const seat = () => later(rnd(0.4, 1), () => settleDown(rnd(16, 34), WD.fg && WD.fg.fav ? 'soft' : null));
        if (goTo(tgt, lerp(tgt.x0, tgt.x1, rnd(0.2, 0.65)), 32, seat)) { BR.focusCool = t + rnd(60, 150); BR.from = Q; did('follow'); return; }
      }
      if (r && !KH.react && !KH.bit) lookAt(r.x + r.w / 2, r.y + r.h * 0.3, 1.1);
    }

    // typing: he settles down and keeps you company quietly (on his favourite window if he is there), out of the way
    if (typing) {
      if (!KH.sit && !KH.walkTo && !engaged() && KH.sitW === 0) { did('keep company'); settleDown(rnd(20, 50), Q.kind === 'fav' ? 'soft' : null); }
      return;
    }
    if (KH.sit) {
      if (t > KH.sit.until) {
        const sat = t - KH.sit.t0, woke = KH.sit.woke;
        BR.up = woke != null ? { back: woke > 25, hello: woke > 40 } : sat > 20 && t > (BR.stretchCool || 0) && Math.random() < 0.6 ? {} : null;
        if (BR.up) BR.stretchCool = t + 140;
        standUp();
      }
      return;
    }
    if (KH.walkTo || engaged() || KH.sitW > 0) { BR.freeT = null; return; }
    if (BR.up) { const u = BR.up; BR.up = null; BR.idleMax = 0; act(u.back ? 'welcome' : 'stretch', stretch(u.back, u.hello)); return; }   // after a long sit, a stretch
    if (KH.react || (KH.lookAt && t < KH.lookAt.until) || KH.speed > 0.5 || t < KH.dizzyUntil || KH.angerStage > 0 || (KH.after && t - KH.after.t0 < (inRoom() && KH.roomNew ? 1.8 : mouse.in && Math.abs(mouse.x - KH.x) < 46 ? 8 : 4.5))) { BR.freeT = null; return; }

    // you were away a few minutes (he did not sleep yet), and here you are: a wave
    if (idle < 1500 && BR.idleMax > 75000) {
      BR.idleMax = 0;
      if (t > BR.waveCool) { BR.waveCool = t + 300; did('wave'); KH.react = { t0: t, dur: 1.4, face: 'happy', wave: true }; return; }
    }
    // he wants you: left alone a long while (you are busy, he has not been touched), he tries to get your attention
    if (t > BR.attnCool && t - BR.touched > 900 && idle < 5000) {
      BR.attnCool = t + rnd(700, 1200); did('attention');
      KH.react = { t0: t, dur: 1.6, face: 'happy', wave: true };
      return;
    }

    // a breath between one thing and the next: longer when he is tired
    if (BR.freeT == null) { BR.freeT = t; BR.pauseFor = rnd(0.9, 3.2) * lerp(1.6, 0.8, BR.energy); }
    if (t > BR.next && t - BR.freeT > (KH.roomNew ? 0.3 : BR.pauseFor)) chooseAction(t);
  }
  function endChaseQuiet() { if (!BR.chase) return; if (KH.walkTo && KH.walkTo === BR.chase.walk) KH.walkTo = null; BR.chase = null; BR.chaseUntil = 0; }

  // ---------------------------------------------------------------- events: hello, bye, call him, a render finished
  let byeTimer = 0;                                                      // the rest of a goodbye, still to come: off when he is asked back in the middle of his wave (or he went after all, and stayed gone)
  const byeIn = (ms, fn) => { clearTimeout(byeTimer); byeTimer = setTimeout(fn, ms); };
  function onEvent(ev) {
    if (!ev || !D) return;
    const t = T;
    if (ev.type === 'hello') {
      const stays = KH.leaving && !KH.gone;
      clearTimeout(byeTimer); KH.leaving = null;
      if (stays) { if (KH.mode === 'free' && !KH.rage) KH.react = { t0: t, dur: 1.0, face: 'yay', arms: true, hop: true }; say(LINES.hello); return; }   // shown again while he was still waving goodbye: he never left
      KH.gone = false; dropIn(t); KH.sayOnLand = LINES.hello;
    }
    else if (ev.type === 'bye') {
      if (KH.mode !== 'free' || KH.nimbus) { KH.gone = true; if (NBX) NBX.reset(); KH.nimbus = false; byeIn(200, () => desk && desk.gone()); return; }
      if (KH.leap && KH.pose) KH.blend = { from: KH.pose, t0: t, dur: 0.25 };   // (up out of the crouch)
      KH.sit = null; KH.walkTo = null; KH.bit = null; KH.leap = null; KH.reach = null; KH.later = null; KH.next = null; KH.pendingCall = null; BR.next = t + 5;
      KH.react = { t0: t, dur: 1.3, face: 'happy', wave: true };
      say(LINES.bye);
      KH.leaving = {};                                                   // (asked back before he went: he never left)
      byeIn(1350, () => { KH.leaving = null; puff(KH.x, groundY(), 12, 1.6); puff(KH.x, groundY() - 30, 8, 1.2); KH.gone = true; sfx('pop', 0.4); byeIn(450, () => desk && desk.gone()); });
    } else if (ev.type === 'call') {
      if (KH.nimbus) {                                                  // on his cloud: he flies over to your cursor
        const NB = NBX.state;
        if (NB && NB.phase === 'ride' && mouse.in) { NB.goal = { x: clamp(mouse.x + (mouse.x < WD.W / 2 ? 70 : -70), 100, WD.W - 100), y: clamp(mouse.y - 30, 110, WD.floor.y - NB_PARK - NB_BOTTOM - 4) }; NBA.next = T + 5; }
        return;
      }
      if (KH.rage) return;                                              // not now
      if (KH.mode === 'clip') endClip();
      if (KH.mode === 'air' && KH.air.self) KH.air.thenLand = () => onEvent(ev);   // (called out of a flip: he lands first)
      if (KH.mode !== 'free' || KH.leap || KH.reach) { if (KH.mode !== 'held') KH.pendingCall = { t, go: () => onEvent(ev) }; return; }   // (hanging, climbing, off in a jump: as soon as he stands)
      // he heard you: a start, a look at you, and only then off he goes
      if (KH.sit && KH.sit.sleep) wake(t, true);
      else { KH.react = { t0: t, dur: 0.8, face: 'grin', hop: true }; mark('excl', 0.6); sfx('hop', 0.2); }
      KH.react.first = 0.42; lookAt(mouse.x, mouse.y, 0.5);
      const Q = nearestPlatUnder(mouse.x, mouse.y), mx = mouse.x;
      const here = () => { KH.react = { t0: T, dur: 1.0, face: 'yay', arms: true, hop: true }; };
      if (goTo(Q, mx, 32, here)) return;
      // no jump of his gets there from here: down to the ground first, along to under your cursor, and up from there if he
      // can (never gone from one place and falling out of the sky at another)
      const up = () => { if (Q === WD.floor || !WD.plats.includes(Q) || !goTo(Q, mx, 32, here)) here(); };
      if (inRoom()) { if (hopOut(t)) KH.pendingCall = { t, go: () => { if (KH.mode === 'free') { if (!goTo(WD.floor, mx, 32, up)) here(); } } }; return; }
      if (KH.plat !== WD.floor ? goTo(WD.floor, mx, 32, up) : goTo(WD.floor, mx, 32, here)) return;
      // (your cursor farther along than he can jump, from a file up in the corner: down where he can, and along the ground)
      const near = clamp(mx, qlo(KH.plat) - 300, qhi(KH.plat) + 300);
      if (KH.plat !== WD.floor && goTo(WD.floor, near, 32, () => goTo(WD.floor, mx, 32, up))) return;
      puff(KH.x, groundY(), 10, 1.4); dropIn(t, mx);
    } else if (ev.type === 'done' || ev.type === 'render-done') {
      if (KH.mode !== 'free' || KH.rage) return;
      if (KH.sit && KH.sit.sleep) return;                                // asleep: let him sleep
      if (t - (BR.doneT || -99) < 20) return;                            // several chats finishing at once: one cheer
      BR.doneT = t;
      KH.bit = null;
      KH.react = { t0: t, dur: 1.3, face: pick(['yay', 'triumph', 'happy']), arms: true, hop: !KH.sit };   // (sitting, he cheers in his seat)
      const top = KM.ap(R.rootMatrix(R.full(KH.pose || stand(0, KH.x, groundY()))), 0, -50);
      floaty('spark', top[0], top[1], 4);
      sfx('tada', 0.35);
      BR.doneCount = (BR.doneCount || 0) + 1;
      if (BR.doneCount % 4 === 1) setTimeout(() => say(LINES.good), 450);
      BR.next = Math.max(BR.next, t + 3);
    } else if (ev.type === 'say' && ev.text) say(ev.text);
    else if (ev.type === 'nimbus') nimbusCall();
    else if (ev.type === 'powerup') {
      if (KH.rage) return;
      if (KH.nimbus) { KH.rageOnLand = true; if (NBX.state && NBX.state.phase === 'ride') NBX.leave(null); return; }
      if (KH.sit && KH.sit.sleep) wake(t, false);
      if (!playEmote()) KH.rageOnLand = true;
    }
  }
  // a move picked in the tray: here if it fits on his ledge, else down on the taskbar (the widest ledge) first
  function playFromMenu(key) {
    if (KH.rage || KH.gone) return;
    if (KH.mode === 'clip') endClip();
    if (KH.sit && KH.sit.sleep) wake(T, false);
    if (KH.mode !== 'free' || KH.leap || KH.reach || hatOn()) { KH.pendingCall = { t: T, go: () => playFromMenu(key) }; return; }   // (in the middle of a climb or a fall: once he stands)
    KH.sit = null; KH.peek = null; NBA.job = null;
    if (playMove(key, { mirror: false }) || playMove(key)) return;
    if (KH.plat !== WD.floor && goTo(WD.floor, clamp(KH.x, 200, WD.W - 200), 32, () => playMove(key))) return;
    KH.react = { t0: T, dur: 0.9, face: 'curious' };                    // nowhere wide enough
  }
  function dropIn(t, x) {
    if (NBX) NBX.reset();
    drag = cupDrag = null; NBA.drag = false;                             // (hidden with him in your hand, he never heard you let go)
    Object.assign(KH, { nimbus: false, rage: null, next: null, later: null, pendingCall: null, pendingThen: null, rageOnLand: false, reach: null, wallc: null, after: null, react: null, blend: null });   // (nothing of before comes along)
    const xx = x != null ? x : rnd(WD.W * 0.2, WD.W * 0.8);
    if (KH.mode === 'clip') endClip(false);
    startAir({ x: clamp(xx, 30, WD.W - 30), y: -10, vx: 0, vy: 60, self: true, fall: false, canCatch: false });
    KH.cut = true;                                                       // (another place, on purpose)
    KH.air.t0 = t;
    sfx('whoosh', 0.3);
  }
  function respawn() { dropIn(T); }

  // ---------------------------------------------------------------- his hands: files you hand him (the file hand-off)
  // You drag a file onto him, a menu comes out of him ("What do you want me to do with it?"), he does it. The menu and
  // the jobs live in ../handoff.js (main) and app/handoff.js (this page); this block is only what HE does: offer,
  // reach, receive, hold, work, done, fail, shrug, nod.
  const HANDS = { offer: false, reach: false, hold: false, work: false, saved: null, timer: 0, reachT: -9, lastWork: null, nearT: -9, caught: false, caughtT: -9, hatU: 0, thinkW: 0 };
  function handsPose() { return KH.pose || stand(0, KH.x, groundY()); }
  // the hat basket (app/hat.js): as a file comes near he takes his kumma off, turns it over and holds
  // it out as a basket that grows; it catches the file, stays out while the menu is open, and goes back on his head
  // before he gets to work. Mid-way picked up, powered up or off on his cloud: the kumma is simply back on.
  const HAT = () => window.KhalfanHat || null;
  function hatOn() { const H = HAT(); return !!(H && H.active()); }
  function hatBack() { if (!HANDS.hold) { HANDS.caught = false; hatWant(false); } }   // no menu after all: the kumma goes back on
  function hatWant(on, then) {
    const H = HAT();
    if (!H) { if (then) then(); return; }
    if (on) { if (handsFree() && KH.mode !== 'clip') { KH.sit = null; H.want(true); } }
    else if (H.active()) H.want(false, then);
    else if (then) then();
  }
  function handsFree() { return KH.mode === 'free' && !KH.rage && !KH.gone && !KH.reach && !KH.later && !KH.nimbus; }   // never mid-climb (KH.reach / KH.later); KH.rage = the power-up and its coffee; KH.nimbus = on his cloud
  function handsQuiet(on) {                                            // no mischief while a file is in play
    if (on && !HANDS.saved) {
      HANDS.saved = { chase: BR.chaseCool, ride: BR.rideCool, attn: BR.attnCool };
      BR.chaseCool = BR.rideCool = BR.attnCool = T + 1e6; BR.chaseUntil = 0;
      if (KH.mode === 'held' && KH.held && KH.held.ride) { throwHeld(true); KH.air.fall = false; }
    } else if (!on && HANDS.saved && !HANDS.offer && !HANDS.hold && !HANDS.work) {
      BR.chaseCool = Math.max(HANDS.saved.chase, T + 20); BR.rideCool = Math.max(HANDS.saved.ride, T + 60); BR.attnCool = HANDS.saved.attn;
      HANDS.saved = null; BR.next = Math.max(BR.next, T + rnd(2, 4));
    }
  }
  function handsTimer(on) {
    clearInterval(HANDS.timer); HANDS.timer = 0;
    if (!on) return;
    HANDS.timer = setInterval(handsTick, 120);
  }
  function handsTick() {                                               // five to eight times a second while a file is in play
    {
      if (!D) return;
      const Q0 = KH.plat || WD.floor;
      if (HANDS.offer && !HANDS.hold && mouse.in && Math.abs(mouse.x - KH.x) < 300 && mouse.y > Q0.y - 240 && mouse.y < Q0.y + 20) {
        if (KH.mode === 'clip' && !KH.rage) endClip();                 // in the middle of a move: he leaves it for your file
        if (KH.peek && KH.peek.stage !== 'pop') { KH.peek.stage = 'pop'; KH.peek.ducks = 0; }   // hiding behind the edge: up he comes first
      }
      if (HANDS.offer && !HANDS.hold && handsFree() && mouse.in && !KH.peek && KH.sink < 2) {
        // a file is being carried: if it comes along his ledge he trots under it and reaches up for it
        const Q = KH.plat || WD.floor;
        const near = Math.abs(mouse.x - KH.x) < 300 && mouse.y > Q.y - 240 && mouse.y < Q.y + 20;
        if (near) {
          HANDS.nearT = T;
          hatWant(true);                                               // about to be handed something: the hat comes off
          if (!HANDS.dragAsked && window.handoff && window.handoff.dragInfo) { HANDS.dragAsked = true; window.handoff.dragInfo(); }   // what is it? (main looks)
          const tx = clamp(mouse.x, qlo(Q), qhi(Q));
          // he sets off once it is a good step away, steers while he walks, and stops before he turns round
          const dx = tx - KH.x, W0 = KH.walkTo && KH.walkTo.hands ? KH.walkTo : null;
          if (W0 && Math.sign(dx) !== KH.lastDir && KH.speed > 6) KH.walkTo = null;
          else if (W0) W0.x = tx;
          else if (Math.abs(dx) > 16 && !HANDS.reach) KH.walkTo = { x: tx, speed: 32, near: 7, hands: true };
          else if (!HAT() && T - HANDS.reachT > 1.1) { HANDS.reachT = T; KH.react = { t0: T, dur: 1.0, face: HANDS.reach ? 'yay' : 'curious', arms: true }; }
          KH.lookYaw = { yaw: clamp((mouse.x - KH.x) * 0.15, -20, 20), until: T + 0.4 };
        }
      }
      // the file went away again (still dragging): after a moment the kumma goes back on
      if (hatOn() && !HANDS.hold && !HANDS.caught && !HANDS.reach && T - HANDS.nearT > 1.2) hatWant(false);
      if (HANDS.work && handsFree() && KH.mode !== 'clip' && T - HANDS.reachT > 2.2) {
        HANDS.reachT = T;                                              // still working: a little sparkle of effort
        const top = KM.ap(R.rootMatrix(R.full(handsPose())), 0, -56);
        floaty('spark', top[0], top[1], 2);
        if (!KH.react) KH.react = { t0: T, dur: 1.4, face: 'thinking' };
      }
    }
  }
  // thinking it over with you: a fist under his chin, the other hand holding that elbow, the head tilted, now and then a
  // tap on the chin and a curious look; his eyes and head go up to the paper (gazeStep, KH.gazeRect)
  function thinkPose(p, t, a) {                                        // a: how far into it he is (0..1: it eases in, and out again)
    const u = HANDS.think ? t - HANDS.think.t0 : 0;
    const q = Object.assign({}, p);
    const tap = (Math.floor(t / 2.6) % 2 ? 1 : 0) * Math.max(0, Math.sin(t * 6.4));
    q.hrx = lerp(q.hrx, 8.2, a); q.hry = lerp(q.hry, -10.4 - 0.9 * tap, a);   // a fist at the corner of his chin
    q.hlx = lerp(q.hlx, 4.2, a); q.hly = lerp(q.hly, -4.4, a);          // the other hand under that elbow
    if (a > 0.4) { q.zr = q.zl = 1; q.zhr = q.zhl = -1; q.hr = 'fist'; q.hl = 'rest'; }   // (in front of him, but never of his head)
    q.hrot = (q.hrot || 0) - a * (8 + 1.6 * Math.sin(t * 0.9));        // the head tilted, away from the chin hand
    q.hdy = (q.hdy || 0) - 0.8 * a;                                     // chin up, to the paper
    q.lean = (q.lean || 0) - 2 * a;                                     // leaning back a little to look up
    if (!KH.react && HANDS.think) q.expr = Math.floor(t / 3.1) % 3 === 2 ? 'curious' : 'thinking';
    if (u > 0.5 && Math.floor(u / 4.2) !== HANDS.think.dotK) {          // a little thought now and then
      HANDS.think.dotK = Math.floor(u / 4.2);
      const top = KM.ap(R.rootMatrix(R.full(q)), 9, -58);
      parts.push({ kind: 'qmark', t0: T, x: top[0], y: top[1], vx: 0, vy: 0, life: 0.9 });
    }
    return q;
  }
  // the move for a job of his (a walk to where it fits, or down off his cloud, comes first: by then the job may be done)
  function jobMove(move, action) {
    if (!playMove(move, { mirror: false })) return false;
    if (KH.next) KH.next.job = action; else if (KH.nimbus) NBA.job = action;
    return true;
  }
  const WORK_MOVES = { zip: 'squash-pop', unzip: 'squash-pop', pdf: 'reading', text: 'reading', image: 'wizard', video: 'wizard', audio: 'wizard', file: 'think-idea' };
  window.KhalfanHands = {
    // is (cx, cy), page pixels, on him? a little wider than his body, so a file is easy to hand over
    hit(cx, cy) {
      if (!KH.pose || KH.gone || !D) return false;
      const k = kDip();
      const [lx, ly] = KM.ap(KM.inv(R.rootMatrix(R.full(KH.pose))), cx * k, cy * k);
      const half = KH.pose.hatBowl ? Math.max(24, 21.15 * KH.pose.hatBowl + 4) : 24;   // his basket out: all of it catches
      return lx > -half && lx < half && ly > -62 && ly < 10;
    },
    // where the menu comes out of him: x of his middle, the top of his kumma, his feet (page pixels)
    anchor() {
      if ((KH.mode === 'free' || KH.mode === 'clip') && !KH.nimbus) {   // on his feet: where he stands, so no hop or breath of his shakes the menu
        const k1 = 1 / kDip(), gy = groundY();
        return { x: (KH.mode === 'clip' && KH.pose ? KH.pose.x : KH.x) * k1, top: (gy - 60) * k1, bottom: (gy + 4) * k1 };
      }
      const M = R.rootMatrix(R.full(handsPose())), s = 1 / kDip();
      const mid = KM.ap(M, 0, -26), top = KM.ap(M, 0, -60), feet = KM.ap(M, 0, 4);
      return { x: mid[0] * s, top: top[1] * s, bottom: feet[1] * s };
    },
    offer(on) {                                                        // a file drag started (or ended) anywhere
      HANDS.offer = !!on;
      if (on) {
        HANDS.caught = false; HANDS.dragKind = null; HANDS.dragCount = 0; HANDS.dragAsked = false;
        if (KH.sit && KH.sit.sleep) wake(T, false);
        else if (handsFree() && !HANDS.hold) { KH.sit = null; if (Math.random() < 0.5) mark('qmark', 0.8); }
        handsQuiet(true); handsTimer(true);
      } else {
        HANDS.reach = false; if (!HANDS.work) handsTimer(false); if (!HANDS.hold && handsFree()) KH.walkTo = null; handsQuiet(false);
        const H = HAT(); if (H) H.reach(false);
        // let go somewhere else (not on him): the kumma goes back on (a moment's grace: the drop on him may land just after)
        setTimeout(() => { if (!HANDS.offer && !HANDS.caught && !HANDS.hold) hatWant(false); }, 350);
      }
    },
    // the file is over him: hands up, he wants it (kind, count: the drag's own guess; main's answer, dragInfo, wins)
    reach(on, kind, count) {
      if (kind && !HANDS.dragKind) HANDS.guessKind = kind;
      if (count) HANDS.guessCount = count;
      if (!!on === HANDS.reach) return;
      HANDS.reach = !!on;
      const H = HAT();
      if (H) {                                                         // the basket lifts and grows a little, he looks up at it, the file shows in its mouth
        if (on) { HANDS.nearT = T; hatWant(true); if (handsFree()) KH.walkTo = null; sfx('blip', 0.3); HANDS.reachT = T; }
        H.reach(on, HANDS.dragKind || HANDS.guessKind || 'file', HANDS.dragCount || HANDS.guessCount || 1);
        return;
      }
      if (on && handsFree()) { KH.walkTo = null; KH.react = { t0: T, dur: 1.2, face: 'yay', arms: true }; sfx('blip', 0.3); HANDS.reachT = T; }
    },
    receive(drop) {                                                    // dropped on him: he catches it (drop: page x, y and its kind)
      HANDS.reach = false;
      if (KH.mode === 'clip') endClip();
      if (KH.sit && KH.sit.sleep) wake(T, false); else KH.sit = null;
      if (KH.peek) { KH.peek.stage = 'pop'; KH.peek.ducks = 0; }
      const H = HAT();
      if (H && H.active() && handsFree()) {                            // into the hat basket
        HANDS.caught = true; HANDS.caughtT = T; H.reach(false);
        KH.walkTo = null; KH.lookYaw = { yaw: 0, until: T + 1.6 };
        const k = kDip();
        const from = drop && isFinite(drop.x) && isFinite(drop.y) ? [drop.x * k, drop.y * k] : null;
        const ms = H.feed(T, from, drop && drop.kind);
        HANDS.feedEnd = T + (ms || 0) / 1000 + 0.12;                    // (the letter out of the hat: then the kumma goes back on)
        if (ms) {
          // it falls in (an icon of what it is), the hat gulps, and a letter shoots up out of it: the menu's paper takes
          // over where the letter ends (main passes it the delay)
          const F = H.FEED, rim = () => KH.pose && KH.pose.kfree;
          sfx('whoosh', 0.22);
          setTimeout(() => { sfx('pop', 0.5); const kf = rim(); if (kf) floaty('spark', kf[0], kf[1] - 2, 2); }, F.FALL * 1000);
          setTimeout(() => { sfx('whoosh', 0.4); const kf = rim(); if (kf) floaty('spark', kf[0], kf[1] - 4, 4); }, F.SHOOT0 * 1000);
          return Object.assign(this.anchor(), { delay: ms });
        }
        H.catchIt(T);                                                  // (the basket was not out in front yet: it dips with the catch)
        const kf = KH.pose && KH.pose.kfree;
        if (kf) floaty('spark', kf[0], kf[1] - 3, 3);
        sfx('pop', 0.5); sfx('whoosh', 0.3);
        return this.anchor();
      }
      // arms up and a hop as the folded letter leaves his kumma (the menu window plays the letter itself)
      if (handsFree()) { KH.walkTo = null; KH.lookYaw = { yaw: 0, until: T + 1.2 }; KH.react = { t0: T, dur: 1.0, face: 'yay', arms: true, hop: true }; }
      const top = KM.ap(R.rootMatrix(R.full(handsPose())), 0, -54);
      floaty('spark', top[0], top[1], 3);
      sfx('pop', 0.5); sfx('whoosh', 0.35);
      return this.anchor();
    },
    // The menu is open: he stands still and faces you. Once the letter is out of the hat, the kumma goes
    // back on his head, and he looks up at the paper with you,
    // a hand at his chin, his head tilted, his eyes on whatever you point at in it (thinkPose, the gaze's paper target).
    hold(on) {
      HANDS.hold = !!on;
      if (on) {
        if (handsFree()) KH.walkTo = null;
        KH.lookYaw = { yaw: 0, until: T + 1e6 }; handsQuiet(true); BR.next = T + 1e6;
        HANDS.thinkAt = hatOn() ? Math.max(T, HANDS.feedEnd || 0) : T;   // (his clock: see pose)
        HANDS.thinkAsked = false;
      } else {
        HANDS.think = null; HANDS.menuRect = null; KH.gazeRect = null;
        KH.lookYaw = null; BR.next = T + rnd(2, 4); handsQuiet(false); HANDS.caught = false; hatWant(false);   // the menu closed: the kumma goes back on
      }
    },
    // a card crumpled into a ball (app/handoff.js draws the ball): if he is free, he catches it and throws it off the
    // nearer edge of the screen. Returns which way, when he has it, when he lets go, and where his throwing hand is
    // (page pixels); null when he cannot (busy, asleep, his hat out): then it flies off on its own
    toss(pt) {
      if (!handsFree() || hatOn() || (KH.sit && KH.sit.sleep) || KH.mode !== 'free') return null;
      const dir = KH.x < WD.W / 2 ? -1 : 1;
      KH.walkTo = null; KH.sit = null;
      KH.react = { t0: T, dur: 1.25, face: 'surprise', toss: dir };
      KH.lookYaw = { yaw: dir * 14, until: T + 1.3 };
      setTimeout(() => sfx('pop', 0.25), 260);                         // the catch
      setTimeout(() => { sfx('whoosh', 0.6); }, 600);                  // the throw
      const side = dir > 0 ? 'r' : 'l';
      return { dir, catchAt: 0.26, throwAt: 0.6, hand: () => {
        const q = R.full(KH.pose || handsPose());
        const [hx, hy] = KM.ap(R.mm(R.rootMatrix(q), R.bodyMatrix(q)), q['h' + side + 'x'], q['h' + side + 'y']);
        return [hx / kDip(), hy / kDip() - 2];
      } };
    },
    // what is being dragged, from main (the selection in the Explorer window or on the desktop it came from)
    dragInfo(m) {
      if (!m || !m.kind) return;
      HANDS.dragKind = m.kind; HANDS.dragCount = m.count || 1;
      const H = HAT();
      if (H && HANDS.reach) H.reach(true, HANDS.dragKind, HANDS.dragCount);
    },
    // where the menu is (page pixels), from main each time it is placed: what he looks up at while he thinks
    menuAt(r) {
      if (!r || !isFinite(r.x)) { HANDS.menuRect = null; return; }
      const k = kDip();
      HANDS.menuRect = { x: r.x * k, y: r.y * k, w: r.w * k, h: r.h * k };
    },
    work(action) {                                                     // he is on it (once his kumma is back on his head)
      HANDS.work = true; HANDS.lastWork = action;
      handsQuiet(true); handsTimer(true);
      hatWant(false, () => {
        if (!HANDS.work || HANDS.lastWork !== action) return;          // already finished (a fast job) or a newer one: the cheer covers it
        const kind = String(action || '').split('.')[0];
        const move = action === 'file.trash' ? null : WORK_MOVES[kind];
        if (action === 'file.trash') { if (handsFree()) { KH.react = { t0: T, dur: 0.9, face: 'huff', hop: true }; puff(KH.x + 12, groundY() - 30, 8, 1.2); sfx('whoosh', 0.4); } return; }
        if (!(move && CLIPS[move] && jobMove(move, action)) && handsFree()) KH.react = { t0: T, dur: 1.4, face: 'thinking' };
      });
    },
    // pet.js's tick, before drawing: the hat routine's pose on top of his own (a no-op unless the hat is off)
    pose(p, t, dt) {
      const H = HAT();
      // a file in his hands, or the menu open over him: nothing else he might think of now (sitting down to keep you
      // company while you type a new name, running after the window you switched to)
      if (HANDS.hold || (H && H.active())) { BR.next = Math.max(BR.next, t + 1); BR.typingSince = null; BR.fgChanged = null; }
      if (HANDS.caught && !HANDS.hold && t - HANDS.caughtT > 3) hatBack();   // caught it, but no menu came: he does not stand there with his hat out
      if (HANDS.hold && !HANDS.think && !HANDS.thinkAsked && t >= (HANDS.thinkAt || 0)) {   // the letter is out: the kumma back on, then he thinks
        HANDS.thinkAsked = true; HANDS.caught = false;
        hatWant(false, () => { if (HANDS.hold) HANDS.think = { t0: T }; });
      }
      KH.gazeRect = HANDS.think && HANDS.hold ? HANDS.menuRect : null;
      // thinking it over: it eases in and eases out again (picked up, or off into a move: that has its own way out)
      const able = handsFree() && KH.mode !== 'clip', thinking = !!HANDS.think && HANDS.hold && able && !(H && H.active());
      HANDS.thinkW = able ? approach(HANDS.thinkW, thinking ? 1 : 0, dt / (thinking ? 0.45 : 0.3)) : 0;
      if (HANDS.thinkW > 0) p = thinkPose(p, t, ss(HANDS.thinkW));
      if (!H || !H.active()) { HANDS.hatU = 0; return p; }
      if (!handsFree() || KH.mode === 'clip') {                        // something else came up: it flies back onto his head
        const bare = (q) => (q && q.hatHair ? Object.assign({}, q, { kfree: null, hatBowl: 0, hatHair: null, hatOn: 0, hatFx: null }) : q);
        kummaHome(); KH.pose = bare(KH.pose); if (KH.blend) KH.blend.from = bare(KH.blend.from);
        H.reset(); HANDS.hatU = 0;
        return bare(p);
      }
      if (BR.next < t + 1) BR.next = t + 1;                            // no idle plans while he has it in his hands
      const q = H.pose(p, t, dt, {});
      const u = H.progress(), u0 = HANDS.hatU;                          // a sound at the turns of it
      if (u0 < 0.33 && u >= 0.33) sfx('pop', 0.22);                    // off it comes
      else if (u0 < 0.52 && u >= 0.52) sfx('whoosh', 0.25);            // turned over
      else if (u0 < 1 && u >= 1) sfx('blip', 0.2);                     // ready
      else if (u0 > 0.3 && u <= 0.3) sfx('pop', 0.22);                 // back on
      HANDS.hatU = u;
      return q;
    },
    // pet.js's tick, after his parts are placed: the upturned kumma takes the free kumma's place
    items(items, p) { const H = HAT(); if (H && p && (p.hatBowl || p.hatOn)) H.items(items, p); },
    _tick: handsTick,                                                  // (the review steps time itself: it calls this)
    _hat: () => ({ u: HAT() ? +HAT().progress().toFixed(2) : null, caught: HANDS.caught, hold: HANDS.hold, work: HANDS.work, think: !!HANDS.think, mode: KH.mode }),
    done() {                                                           // finished: a cheer, and زين
      HANDS.work = false; if (!HANDS.offer) handsTimer(false);
      hatBack();
      if (KH.mode === 'clip') endClip();
      if (handsFree()) {
        KH.react = { t0: T, dur: 1.3, face: pick(['yay', 'triumph', 'proud']), arms: true, hop: true };
        const top = KM.ap(R.rootMatrix(R.full(handsPose())), 0, -50);
        floaty('spark', top[0], top[1], 4);
        sfx('tada', 0.35);
        setTimeout(() => { if (!KH.rage) say(LINES.good); }, 450);
      }
      handsQuiet(false);
    },
    fail() {                                                           // it did not work: «!» and a startle
      HANDS.work = false; if (!HANDS.offer) handsTimer(false);
      hatBack();
      if (KH.mode === 'clip') endClip();
      mark('excl', 1.1);
      if (handsFree()) KH.react = { t0: T, dur: 1.2, face: 'startle' };
      sfx('boing', 0.3);
      handsQuiet(false);
    },
    shrug() { HANDS.work = false; hatBack(); if (handsFree()) KH.react = { t0: T, dur: 0.9, face: 'curious' }; handsQuiet(false); },
    nod() { HANDS.work = false; hatBack(); if (handsFree()) KH.react = { t0: T, dur: 0.7, face: 'happy', hop: true }; sfx('blip', 0.3); handsQuiet(false); },
    visible() { return !KH.gone && !PAUSED; },
  };

  // ---------------------------------------------------------------- the frame
  let lastFrameT = 0, frameSkip = 0, lastInteractive = false, PAUSED = false;
  const REVIEW_HOLD = {};
  const live = () => !REVIEW || !!RV.live;                              // drawn as on the real desktop (the simulator can ask for it)
  // The patch of screen that is drawn round him (cells; "up" of it above his middle). Standing, sitting and walking he
  // needs a small one; with something big about him (his cloud, the power-up, a move with its set pieces, a bubble, the hat
  // basket, a flight with his shadow far below) the full one. A sixth of the area is a sixth of the work for the graphics
  // card, and for Windows, which lays it over your screen.
  const VIEW = { big: { w: 280, h: 290, up: 160 }, small: { w: 132, h: 112, up: 62 }, bigT: -9 };
  function viewFor(t, centre) {
    let big = KH.mode !== 'free' || KH.gone || !!KH.nimbus || !!KH.rage || !!KH.bubble || !!KH.jump || !!cupDrag || !!(KH.pose && KH.pose.hatBowl)
      || !!(window.KhalfanHat && window.KhalfanHat.busy()) || Math.abs(groundY() - centre[1] - 26) > 14;
    const S0 = VIEW.small;
    if (!big) for (const q of parts) {                                  // something flying off out of the small one
      const u = Math.max(0, t - q.t0), dx = Math.abs(q.x + q.vx * u - centre[0]), dy = q.y + q.vy * u - centre[1];
      if (dx > S0.w / 2 - 14 || dy < 14 - S0.up || dy > S0.h - S0.up - 10) { big = true; break; }
    }
    if (big) VIEW.bigT = t;
    const N = KH.nimbus && NBX.state;                                   // his cloud racing in or away, far from him: the whole screen, a second or two
    if (N && N.spawned && (Math.abs(N.x - centre[0]) > 76 || Math.abs(N.y - centre[1]) > 84)) return { x: 0, y: 0, w: Math.ceil(WD.W) + 1, h: Math.ceil(WD.H) + 1 };
    return t - VIEW.bigT < 1.5 ? VIEW.big : S0;                          // (back to the small one a moment after)
  }
  function sizeCanvas(w, h) {
    if (cv.width === w && cv.height === h && VIEW.dpr === DPR) return;
    if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
    VIEW.dpr = DPR;                                                     // (from 150 % to 125 % his cells stay 3 pixels, but a pixel is another size in the page)
    if (live()) Object.assign(cv.style, { inset: 'auto', left: '0', top: '0', width: w / DPR + 'px', height: h / DPR + 'px', willChange: 'transform' });
  }
  // Standing about he is the same picture for several frames running (his breath moves him a pixel at a time): then nothing
  // is drawn, the page has nothing new to show, and neither the graphics card nor Windows does anything.
  function sameAsBefore(t, p, C) {
    if (!calm() || KH.gone || KH.angerStage || KH.nimbus || KH.shake || t < KH.dizzyUntil || FX.on) { HIM.still = false; return false; }
    // against the last picture that was drawn: the same parts, none of them moved by a visible bit (half a pixel, two degrees)
    const s = HIM.sig, L = HIM.last, k = CELLPX;
    let n = 0;
    const add = (v, tol) => { s[n++] = v; s[n++] = tol; };
    add(C[4], 0); add(C[5], 0); add(cv.width, 0); add(p.x * k, 0.3); add(p.y * k, 0.3); add(groundY() * k, 0.3); add(KH.sink * k, 0.3);
    for (let i = 0; i < HIM.n; i++) {
      const q = HIM.puts[i];
      add(q.pic.id, 0); add(q.alpha == null ? 1 : q.alpha, 0); add(q.e, 0.6); add(q.f, 0.6); add(q.a, 0.035); add(q.b, 0.035); add(q.c, 0.035); add(q.d, 0.035);
    }
    let same = HIM.still && L.length === n;
    for (let i = 0; same && i < n; i += 2) if (Math.abs(L[i] - s[i]) > s[i + 1]) same = false;
    if (!same) { L.length = n; for (let i = 0; i < n; i++) L[i] = s[i]; }
    HIM.still = true;
    if (same) HIM.same++;
    return same;
  }
  // his after-image in a fast throw: him as he was so many seconds ago, whatever the frame rate
  function ghostAt(at) { for (let i = KH.ghosts.length - 1; i >= 0; i--) if (KH.ghosts[i].t <= at + 0.002) return KH.ghosts[i].items; return null; }
  function tick(t, dt) {
    T = t;
    DPR = window.devicePixelRatio || 1;
    const wantPx = cellPx();
    if (wantPx !== CELLPX) resizeCells(wantPx);
    if (!live()) sizeCanvas(Math.max(1, Math.round(innerWidth * DPR)), Math.round(959 * DPR));   // (a review draws the whole desktop)

    moveWindows(t, dt);                                                  // every window on the move, and him on it, where this frame will show it
    if (!REVIEW || RV.brain) brain(t, dt);
    if (KH.leap && t - KH.leap.t0 >= KH.leap.charge) launchLeap(t);
    if (KH.reach && KH.mode === 'free' && t - KH.reach.t0 >= 0.34) grabFromReach(t);
    if (KH.reach && KH.mode !== 'free') KH.reach = null;
    if (KH.later && KH.mode !== 'free') KH.later = null;                   // picked up, thrown, his window gone: the plan is off
    if (KH.later && KH.mode === 'free' && !KH.walkTo && !KH.leap && !KH.reach && !KH.jump && t >= KH.later.at) { const f = KH.later.fn; KH.later = null; f(); }
    if (KH.jump && KH.jump.thenRide && t - KH.jump.t0 > KH.jump.dur * 0.5) beginRide(t);
    if (KH.sit && KH.mode !== 'free') KH.sit = null;
    if (KH.rageOnLand && KH.mode === 'free' && !KH.rage && !KH.nimbus) { KH.rageOnLand = false; blowUp(); }   // (after a hang or a climb)
    if (KH.rage) emoteStep(t, t < KH.hitUntil ? 0 : dt);
    nimbusStep(t, t < KH.hitUntil ? 0 : dt);
    peekStep(t, dt);
    moveStep(t);                                                         // the move he is about to do

    let p, clip = null, ex = null;
    const sdt = t < KH.hitUntil ? 0 : dt;
    if (KH.mode === 'clip') {
      const c = KH.clip;
      KH.clipT += sdt;
      if (KH.clipT >= KH.clipUntil) { endClip(); p = freePose(t, dt); }
      else {
        const ct = c.loop ? R.pyMod(KH.clipT, c.dur) : KH.clipT;
        p = clipRoomPose(c, ct);
        const at = KM.ap(R.rootMatrix(R.full(p)), 0, -20);               // KH.x goes with him through the move: whatever cuts it short finds him where he is
        if (sdt > 0) KH.clipV = [(at[0] - KH.x) / sdt, KH.clipY == null ? 0 : (at[1] - KH.clipY) / sdt];
        KH.x = at[0]; KH.clipY = at[1];
        ex = KH.exNow = clipExtras(c, ct);
        clip = c.sleeves && (KH.clipT < 0.08 || KH.clipUntil - KH.clipT < 0.08) ? null : c;   // (the coat's sleeves with the coat)
        if (!c.loop && c.dur - ct < PROP_OUT && !KH.exPuff) { KH.exPuff = true; propsPuff(c, c.n - 1); } else if (c.dur - ct >= PROP_OUT) KH.exPuff = false;
        const prev = KH.clipPrev;
        for (const [st, kind, gain] of c.sfx) if ((prev < st && st <= ct) || (ct < prev && (st > prev || st <= ct))) sfx(kind, gain * 0.7);
        KH.clipPrev = ct;
      }
    } else if (KH.mode === 'held') p = heldPose(t, sdt);
    else if (KH.mode === 'air') p = airPose(t, sdt);
    else if (KH.mode === 'hang') p = hangPose(t, sdt);
    else if (KH.mode === 'wall') p = wallPose(t, sdt);
    else p = freePose(t, sdt);
    if (KH.mode !== 'clip') { KH.clipY = null; if (KH.exOut) ex = propsOut(t); }
    const RGs = KH.rage;
    if (NBX && NBX.whistle()) { /* calling the cloud: two rising notes */ }
    else if (RGs || (KH.mode !== 'held' && KH.mode !== 'air')) whistle(0, 500);
    roar(RGs && !RGs.out && RGs.frame >= 17 && RGs.frame <= 42 ? 0.5 : NBX && KH.nimbus ? NBX.wind() : 0);
    coolDown(sdt);
    if (KH.mode === 'held' && KH.held && KH.held.breakFree) {
      drag = null; cv.style.cursor = 'default';
      KH.held.vx = (Math.random() - 0.5) * 120; KH.held.vy = -80;
      KH.rageOnLand = true;
      throwHeld();
      sfx('boing', 0.6); shake(t, 0.9);
    }
    if (KH.blend) {
      const bw = ss((t - KH.blend.t0) / KH.blend.dur);
      if (bw >= 1) KH.blend = null; else p = mixPose(blendFrom(KH.blend), p, bw);
    }
    if (window.KhalfanHands && window.KhalfanHands.pose) p = window.KhalfanHands.pose(p, t, sdt) || p;   // (the hat-basket routine: app/hat.js)
    KH.pose = p;
    // a landing he aimed for: whatever he meant to do there
    if (KH.mode === 'free' && KH.pendingThen) { const f = KH.pendingThen; KH.pendingThen = null; f(); }
    if (KH.pendingCall) { const c = KH.pendingCall; if (t - c.t > 12 || KH.mode === 'held' || KH.gone) KH.pendingCall = null; else if (KH.mode === 'free' && !KH.leap && !KH.reach && !KH.rage && !KH.nimbus && t - c.t > 0.1 && t - KH.landT > 0.35) { KH.pendingCall = null; c.go(); } }
    p = swayPose(p);                                                     // (his weight on a window you drag; drawn only)
    p = gazeStep(p, t, dt);                                              // his head on the cursor (drawn only; KH.pose stays plain)
    p = faceStep(p, t);
    p = inertia(p, dt);
    if (KH.kback) p = kummaBack(p, t);

    const q = R.full(p);
    const headM = R.mm(R.rootMatrix(q), R.headMatrix(q));
    const extra = springStep(headM, dt, q.kfree != null);

    // the screen: everything is drawn in cells, CELLPX device pixels each. Live, the canvas is a small window onto the
    // world that follows him (moved by the compositor), so a frame redraws a patch round him, not your whole screen.
    const MRq = R.rootMatrix(q);
    const centre = KM.ap(MRq, 0, -26);
    let vx0 = 0, vy0 = 0;
    if (live()) {
      const V = viewFor(t, centre);
      sizeCanvas(V.w * CELLPX, V.h * CELLPX);
      vx0 = V.x != null ? V.x : Math.round(centre[0] - V.w / 2); vy0 = V.y != null ? V.y : Math.round(centre[1] - V.up);
      if (vx0 !== KH.viewX || vy0 !== KH.viewY || CELLPX / DPR !== KH.viewPx) {
        KH.viewX = vx0; KH.viewY = vy0; KH.viewPx = CELLPX / DPR;
        cv.style.transform = `translate(${vx0 * CELLPX / DPR}px, ${vy0 * CELLPX / DPR}px)`;
      }
    }
    g.imageSmoothingEnabled = false;
    const sh = KH.shake ? KH.shake.amp * Math.exp(-(t - KH.shake.t0) * 12) : 0;
    if (KH.shake && sh < 0.02) KH.shake = null;
    if (RV.quiet || RV.keep) { RV.last = { p, extra, clip, ex }; if (RV.quiet && !RV.draws()) { particleItems(t); return; } }   // (the life simulator, app/review-soak.js: measured, hardly ever drawn)
    const jolt = KH.shake;                                              // (60 jolts a second on any screen, by whole pixels)
    if (jolt && !(t - jolt.at < 1 / 60 - 0.001)) { jolt.at = t; jolt.x = Math.random() * 2 - 1; jolt.y = Math.random() * 2 - 1; }
    const C = [CELLPX, 0, 0, CELLPX, -vx0 * CELLPX + (jolt ? Math.round(jolt.x * sh * CELLPX) : 0), -vy0 * CELLPX + (jolt ? Math.round(jolt.y * sh * CELLPX) : 0)];
    PIX.now++;
    let kItems = null;
    if (!KH.gone) {
      kItems = khalfanItems(p, extra, clip, ex);
      if (rhOn()) rhTrim(kItems);                                      // (on a window's edge: his hands beside his head, no arms)
      if (window.KhalfanHands && window.KhalfanHands.items) window.KhalfanHands.items(kItems, p);
      if (KH.rage) kItems = emoteForm(kItems);
      placeHim(kItems, C);
    }
    if (!live() || !sameAsBefore(t, p, C)) drawScene(t, sdt, p, q, headM, ex, C, kItems);
    if (KH.gone) return;
    mouseThrough(t, MRq);
    // lost somewhere off the screen: back he comes
    if (KH.mode === 'free' && (KH.x < -40 || KH.x > WD.W + 40)) respawn();
  }
  // one frame of him, the things about him and their light
  function drawScene(t, sdt, p, q, headM, ex, C, kItems) {
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, cv.width, cv.height);
    if (!live()) drawReviewDesktop(C);
    if (KH.gone) { drawItems(particleItems(t), C); return; }

    const RGx = KH.rage;
    if (RGx) drawEmoteLight(C, t, false);                               // the power-up's light, round him only
    if (NBX && KH.nimbus) NBX.draw(C, 'back');                          // the cloud under him
    if (!(NBX && NBX.lifted())) drawShadow(p, C);
    const clipped = KH.sink > 0.5;
    if (clipped) { g.save(); g.setTransform(1, 0, 0, 1, 0, 0); g.beginPath(); g.rect(0, 0, cv.width, Math.round(groundY() * CELLPX + C[5])); g.clip(); }
    if (ex) { drawItems(ex.setB || [], C); drawItems(ex.partB || [], C); }
    if (KH.angerStage >= 2 && !RGx) {
      KH.steamAcc = (KH.steamAcc || 0) + 2.5 * sdt;
      while (KH.steamAcc >= 1) {
        KH.steamAcc -= 1;
        const sd = Math.random() < 0.5 ? -1 : 1;
        const [sx0, sy0] = KM.ap(headM, sd * 21, -33);
        parts.push({ kind: 'steam', t0: T, x: sx0, y: sy0, vx: sd * (40 + Math.random() * 45), vy: -(8 + Math.random() * 26), life: 0.4 + Math.random() * 0.3, size: (1.4 + Math.random() * 1.1) });
      }
    }
    const spd = KH.mode === 'air' && KH.air ? Math.hypot(KH.air.vx, KH.air.vy) * VS * 1.4 : KH.mode === 'held' && KH.held ? (KH.held.energy || 0) : 0;
    if (spd > 230) {
      const a = clamp((spd - 230) / 320);
      for (const [ago, al] of [[0.067, 0.1], [0.033, 0.2]]) { const G = ghostAt(t - ago); if (G) { g.globalAlpha = al * a; drawItems(G, C); } }
      g.globalAlpha = 1;
    }
    if (RGx) drawEmoteFx(C, false);                                     // the sheet's effects round him
    drawHim();
    if (RGx) drawEmoteFx(C, true);
    drawCupInHand(q, C, t);
    if (NBX && KH.nimbus) NBX.draw(C, 'front');                         // its front puffs over his feet
    if (spd > 150) KH.ghosts.push({ t, items: kItems }); else KH.ghosts.length = 0;
    while (KH.ghosts.length && t - KH.ghosts[0].t > 0.09) KH.ghosts.shift();
    if (ex) { drawItems(ex.partF || [], C); drawItems(ex.setF || [], C); }
    if (clipped) g.restore();
    drawItems(particleItems(t), C);
    if (rhOn()) drawItems(rearHangFx(kItems, t), C);
    if ((KH.mode === 'held' && KH.held && KH.held.dizzy) || (KH.mode === 'free' && t < KH.dizzyUntil)) {
      const hp = KM.ap(headM, 0, -28), its = [];
      for (let k = 0; k < 3; k++) { const a = t * 6 + k * 2.094; its.push({ spr: SMALL.star, M: KM.T(hp[0] + 13 * Math.cos(a), hp[1] + 3.5 * Math.sin(a)) }); }
      drawItems(its, C);
    }
    if (KH.angerStage >= 1 && !KH.rage) {
      const [vx0, vy0] = KM.ap(headM, 16, -25);
      const vs = 1 + 0.3 * Math.abs(Math.sin(t * 9));
      drawItems([{ spr: veinSpr(), M: KM.mul(KM.T(vx0, vy0), KM.S(vs, vs)) }], C);
    }
    const marks = KH.rage ? 0 : KH.angerStage >= 2 ? 2 : KH.angerStage >= 1 ? 1 : 0;
    if (marks) drawTemperMarks(q, t, marks, C);
    drawBubble(headM, C);
    if (RGx) { drawEmoteLight(C, t, true); drawCoffee(C, t); }
    fxFrame(t);                                                          // the bolt and the burning window, over the whole screen
    if (!live()) drawReviewCursor(C);
  }
  // the mouse goes through the window everywhere except on him (and never while he rides the cursor)
  function mouseThrough(t, MRq) {
    if (desk && !REVIEW) {
      const onCup = mouse.in && overCoffee(mouse.x, mouse.y);
      // a file carried to him: all of his hat basket catches it (KhalfanHands.hit's zone), so
      // the window takes the mouse there too; a file let go over the basket's rim used to fall through to the window behind
      const bowlHalf = KH.pose && KH.pose.hatBowl ? Math.max(24, 21.15 * KH.pose.hatBowl + 4) : 24;
      const bowlOn = !!KH.pose && !KH.gone && (HANDS.offer || !!KH.pose.hatBowl);
      const onBowl = bowlOn && mouse.in && (() => { const [lx, ly] = KM.ap(KM.inv(MRq), mouse.x, mouse.y); return lx > -bowlHalf && lx < bowlHalf && ly > -62 && ly < 10; })();
      const over = onBowl || onCup ||(mouse.in && KH.nimbus && onCloud(mouse.x, mouse.y)) || (mouse.in && !(KH.mode === 'held' && KH.held && KH.held.ride) && hitKhalfan(mouse.x, mouse.y) && !userTargetAt(mouse.x, mouse.y));
      const want = !!drag || !!cupDrag || NBA.drag || over;
      // tell main, with his box on screen (it keeps the click-through safety net); refreshed while he has the mouse
      if (want !== lastInteractive || (want && t - (KH.boxSentT || 0) > 0.1)) {
        lastInteractive = want; KH.boxSentT = t;
        let box = null;
        if (want) {
          const k = 1 / kDip();
          const cs = [[-15, -52], [15, -52], [-15, 5], [15, 5]].map(([lx, ly]) => KM.ap(MRq, lx, ly));
          if (bowlOn) cs.push(...[[-bowlHalf, -62], [bowlHalf, -62], [-bowlHalf, 10], [bowlHalf, 10]].map(([lx, ly]) => KM.ap(MRq, lx, ly)));   // and the basket
          const B = brew();
          if (B && B.prompt) { const P0 = B.prompt; cs.push([P0.x - P0.w / 2 - 4, P0.y - P0.h / 2 - 6], [P0.x + P0.w / 2 + 4, P0.y + P0.h / 2 + 6]); }   // and his coffee bubble
          const NBs = KH.nimbus && NBX.state;
          if (NBs && NBs.spawned) { const k2 = NBs.frame - 1, cy2 = NBs.y + NBs.bobY + NBs.dip, hw = NB_DATA.bodyW[k2] * 0.5; cs.push([NBs.x - hw, cy2 + NB_DATA.deck[k2] - 2], [NBs.x + hw, cy2 + NB_DATA.bottom[k2] + 2]); }   // and his cloud
          const xs = cs.map((c) => c[0]), ys = cs.map((c) => c[1]);
          box = { x: Math.min(...xs) * k, y: Math.min(...ys) * k, w: (Math.max(...xs) - Math.min(...xs)) * k, h: (Math.max(...ys) - Math.min(...ys)) * k };
        }
        desk.interactive(want, box, !!drag || !!cupDrag || NBA.drag);
      }
    }
  }
  // ---------------------------------------------------------------- the last line against jumps: inertia
  // Whatever moves him (a pose, a move, a hand-over between two of them), nothing of him may jump from one frame to the
  // next. When a number does, the difference is kept as an offset with the speed it had, and melts away in a fifth of a
  // second (a critically damped spring), so the old motion flows into the new one. Fast motion that is really motion
  // passes untouched: only a step it could not have made at its speed counts. Drawn only: KH.pose stays plain.
  const IN = { raw: null, vel: {}, off: {}, key: '', keyT: 0, w: 24, hits: 0 };
  const IN_CELL = ['hlx', 'hly', 'hrx', 'hry', 'flx', 'fly', 'frx', 'fry', 'hdx', 'hdy', 'kdx', 'kdy', 'bdy'];
  const IN_DEG = ['yaw', 'lean', 'hrot', 'krot', 'hla', 'hra', 'fla', 'fra'];
  const IN_ALL = IN_CELL.concat(IN_DEG, ['sx', 'sy', 'hem', 'cx', 'cy', 'rot']);
  const inCentre = (p) => KM.ap(R.rootMatrix(p), 0, -26);
  function inertia(p, dt) {
    const c = inCentre(p), n = { cx: c[0], cy: c[1], rot: p.rot }, held = KH.mode === 'held';
    for (const k of IN_CELL) n[k] = p[k];
    for (const k of IN_DEG) n[k] = p[k];
    n.sx = p.sx; n.sy = p.sy; n.hem = p.hem;
    // what he is doing: inside a library move or his power-up the motion is as it was drawn; only its first moments count
    const key = KH.mode + (KH.clip ? KH.clip.key : '') + (KH.rage ? 'rage' : '') + (KH.gone ? 'gone' : '');
    if (key !== IN.key) { IN.key = key; IN.keyT = T; }
    const last = IN.raw;
    IN.raw = n;
    // (another place altogether is another place: he does not glide across the screen to it)
    if (last && Math.hypot(n.cx - last.cx - (KH.rodeX || 0), n.cy - last.cy - (KH.rodeY || 0)) > 40 && KH.mode !== 'held') KH.cut = true;
    if (!last || dt <= 0 || KH.cut || KH.gone) { KH.cut = false; if (dt > 0) { IN.vel = {}; IN.off = {}; } return p; }
    const drawn = (KH.clip || KH.rage) && T - IN.keyT > 0.05, A = KH.mode === 'air' ? KH.air : null;
    let any = false;
    for (const k of IN_ALL) {
      const deg = k === 'rot' || IN_DEG.includes(k), root = k === 'cx' || k === 'cy' || k === 'rot';
      let d = n[k] - last[k];
      if (k === 'yaw' || k === 'rot') d = wrapd(d);
      if (k === 'cx') d -= KH.rodeX || 0; else if (k === 'cy') d -= KH.rodeY || 0;   // (a window carried him: its move, not his)
      const v0 = IN.vel[k] || 0, v = d / dt;
      let jump = false;
      if (!drawn && !(root && held)) {                                   // (in your hand he goes where the hand goes)
        const slack = deg ? 9 + 26000 * dt * dt : k === 'sx' || k === 'sy' ? 0.07 + 90 * dt * dt : k === 'hem' ? 0.5 : 1 + 7000 * dt * dt;
        const own = root && A ? Math.abs(k === 'cx' ? A.vx : k === 'cy' ? A.vy : A.w) : 0;
        jump = Math.abs(d) > slack + 1.6 * Math.max(Math.abs(v0), own) * dt;
      }
      let o = IN.off[k];
      if (jump) {
        o = o || (IN.off[k] = { x: 0, v: 0 });
        const carry = clamp(v0, deg ? -900 : -260, deg ? 900 : 260);
        o.x += carry * dt - d; o.v += carry;
        if (k === 'yaw' || k === 'rot') o.x = wrapd(o.x);
        IN.hits++; if (RV.jumps) RV.jumps(k, d);
      } else IN.vel[k] = v;
      if (o && root && held) { delete IN.off[k]; continue; }
      if (!o) continue;
      const w = IN.w, e = Math.exp(-w * dt), b = o.v + w * o.x;          // the spring, solved exactly (any frame rate)
      o.x = (o.x + b * dt) * e; o.v = (o.v - w * b * dt) * e;
      if (Math.abs(o.x) < (deg ? 0.05 : 0.004) && Math.abs(o.v) < 0.5) { delete IN.off[k]; continue; }
      any = true;
    }
    if (!any) return p;
    const q = Object.assign({}, p), of = (k) => (IN.off[k] ? IN.off[k].x : 0);
    for (const k of IN_CELL) q[k] += of(k);
    for (const k of IN_DEG) q[k] += of(k);
    q.sx += of('sx'); q.sy += of('sy'); q.hem = Math.max(0, q.hem + of('hem'));
    q.rot += of('rot');
    const c2 = inCentre(q);                                              // turned about his middle, then moved
    q.x += c[0] + of('cx') - c2[0]; q.y += c[1] + of('cy') - c2[1];
    return q;
  }

  // A face stays at least a fifth of a second: two feelings in a row never flash one between them. (Not in a drawn move.)
  const FACE = { cur: null, at: -9 };
  function faceStep(p, t) {
    if (p.expr === FACE.cur) return p;
    if (FACE.cur && !KH.clip && !KH.rage && t - FACE.at < 0.2 && t >= FACE.at) return Object.assign({}, p, { expr: FACE.cur });
    FACE.cur = p.expr; FACE.at = t;
    return p;
  }

  // still moments run at 30 fps (sitting, asleep, standing about), the rest at the screen's rate
  function calm() {
    return KH.mode === 'free' && KH.speed < 0.1 && !KH.bit && !KH.jump && !KH.leap && !KH.reach && !KH.react && !KH.bubble && !KH.after && !KH.peek && !KH.rage && !KH.nimbus && !KH.melt && !KH.next && !KH.kback && !KH.exOut && !KH.blend
      && !riding() && parts.length === 0 && KH.sink < 0.01 && (KH.sitW === 0 || KH.sitW === 1) && T - KH.landT > 0.5 && !drag && KH.anger < 1 && !fxActive()
      && !FT.busy && !(KH.arms && (KH.arms.up > 0 || KH.arms.fold > 0))   // (turning, settling, a fidget, arms coming down)
      && !(window.KhalfanHat && window.KhalfanHat.busy());              // (the hat basket out: every frame, so it moves smoothly)
  }
  // His pace, in step with the screen. The screen's refresh is measured (60 a second on most laptops, 120 on others, 75, 144,
  // 240...) and he is drawn on every n-th one, n whole, so his steps are always even: never 48 a second with a limp.
  // Flying, held, running or riding a window: every refresh, up to 120 or so a second. Any other movement: about 60.
  // Standing or sitting about: about 24. Asleep: 10. Between two far-apart frames the page sleeps. A PC that cannot keep up
  // with every refresh of a fast screen gets every second one for half a minute: an even 60 looks better than a ragged 90.
  const PACE = { ref: 1 / 60, gaps: [], last: 0, n: 1, asked: false, hurry: false, timer: 0, lost: 0, hidAt: 0, seen: 0, late: 0, easyT: 0 };
  const everyNth = (fps) => Math.max(1, Math.floor(1 / (PACE.ref * fps) + 0.1));
  const quick = () => !!drag || !!cupDrag || NBA.drag || KH.mode === 'air' || KH.mode === 'held' || !!KH.jump || !!KH.nimbus || KH.speed > 18
    || (!!KH.plat && !!KH.plat.hwnd && Math.abs(KH.wvx) + Math.abs(KH.wvy) > 5);
  function askFrame() { if (!PACE.asked) { PACE.asked = true; requestAnimationFrame(frame); } }
  function askIn(refreshes) {                                            // the next frame, so many refreshes from now
    if (refreshes < 4) { askFrame(); return; }
    PACE.last = 0;                                                      // (the gap over a sleep says nothing about the screen)
    PACE.timer = setTimeout(() => { PACE.timer = 0; askFrame(); }, (refreshes - 1.6) * PACE.ref * 1000);
  }
  function wakeFrame() { if (PACE.timer) { clearTimeout(PACE.timer); PACE.timer = 0; } askFrame(); }
  function hurry() { PACE.hurry = true; wakeFrame(); }                   // something happened: he is drawn at the very next refresh
  function measureScreen(at) {                                           // the refresh interval: a low middle of the last gaps (a missed one is long)
    const gap = at - PACE.last;
    if (PACE.last && gap > 0.002 && gap < 0.05) PACE.gaps.push(gap);
    PACE.last = at;
    if (PACE.gaps.length < 20) return;
    PACE.ref = PACE.gaps.sort((a, b) => a - b)[7];
    PACE.gaps.length = 0;
  }
  // time he was not there for (hidden, the PC asleep, a long stall) is left out of his clock: he goes on where he was
  function loseTime(sec) {
    if (!(sec > 0)) return;
    PACE.lost += sec;
    mouse.hist.length = 0; mouse.tickT = 0;
    if (KH.held) KH.held.pt = null;
    // (where the windows were read to be in that time is news of this moment: dated ahead of his clock, it made him deaf to those windows for as long as he had been away)
    const n = clockNow();
    for (const m of MV.values()) { for (const q of m.s) q[0] = Math.min(q[0], n); m.moved = Math.min(m.moved, n); }
  }
  function frame(now) {
    PACE.asked = false;
    if (PAUSED) { lastFrameT = 0; return; }                             // hidden: no frames at all until he is shown again
    measureScreen(now / 1000);
    if (manualClock) { askFrame(); return; }
    let t = now / 1000 - PACE.lost;
    if (lastFrameT && t - lastFrameT > 0.25) { loseTime(t - lastFrameT - 1 / 30); t = now / 1000 - PACE.lost; }
    const asleep = KH.sit && KH.sit.sleep && KH.mode === 'free' && !KH.react && !KH.bubble && FT.slp >= 1;   // (nodding off is still a movement)
    const ride = riding();                                               // on a window you are dragging: every frame the screen has, asleep or not
    if (ride && desk && desk.beat) setTimeout(desk.beat, clamp(frameGap * 600, 3, 10));   // (and a reading of it asked for just before the next one, so it is fresh)
    const n = everyNth(ride ? 120 : asleep ? 10 : calm() ? (GZ.moving ? 60 : 24) : quick() && t > PACE.easyT ? 120 : 60);
    const since = lastFrameT ? Math.round((t - lastFrameT) / PACE.ref) : n;
    if (since < n && !(PACE.hurry && since > 0)) { askIn(n - since); return; }
    PACE.hurry = false;
    askIn(n);
    const dt = clamp(t - (lastFrameT || t), 0, asleep ? 0.2 : 1 / 12), gap = lastFrameT ? t - lastFrameT : 0, m0 = METER ? performance.now() : 0;
    lastFrameT = t;
    if (n === 1 && PACE.n === 1 && PACE.ref < 1 / 90 && gap) {
      if (gap > PACE.ref * 1.5) PACE.late++;
      if (++PACE.seen >= 60) { if (PACE.late > 12) PACE.easyT = t + 30; PACE.seen = PACE.late = 0; }
    }
    try { tick(t, dt); } catch (e) {
      // written to his log (the first few), and he starts over from a fresh drop rather than freezing
      KH.errors = (KH.errors || 0) + 1;
      if (desk && KH.errors <= 5) desk.log('frame error', e && e.stack || String(e));
      try { KH.mode = 'clip' === KH.mode ? 'free' : KH.mode; KH.clip = null; KH.blend = null; dropIn(t); } catch (e2) { /* next frame */ }
    }
    if (METER) METER.frame(now / 1000, gap, n, performance.now() - m0);
    if (RV.onFrame) RV.onFrame(t, n);
    PACE.n = n;
    const fast = (!calm() && !asleep) || !!drag || KH.mode !== 'free';
    if (desk && fast !== KH.fastSent) { KH.fastSent = fast; desk.pace(fast); }
    if (fast) wakeFrame();                                              // (this frame set him moving: not a long sleep now)
  }
  // The meter (start him with KHALFAN_PERF=1): every ten seconds a line in his log says how smooth he really was. For each
  // of his paces: seconds spent, frames a second reached and wanted, the 95th and 99th percentile gap between frames (ms),
  // frames that came late; then what a frame costs the page, stalls (over 50 ms late), his pictures and the page's memory.
  const METER = !(desk && desk.perf) ? null : (() => {
    const NAMES = { 1: 'every refresh' }, by = new Map();
    let from = 0, ms = [], stalls = 0, prev = 0, same = 0, made = 0;
    const pc = (a, f) => a[Math.min(a.length - 1, Math.floor(a.length * f))];
    return {
      frame(at, gap, n, cost) {
        if (!from) { from = at; made = PIX.made; same = HIM.same; }
        ms.push(cost);
        if (gap && prev === n) { let b = by.get(n); if (!b) by.set(n, b = []); b.push(gap); }
        if (gap && gap > Math.max(n, prev) * PACE.ref + 0.05) stalls++;
        prev = n;
        if (at - from < 10) return;
        const paces = [...by].sort((a, b) => a[0] - b[0]).map(([k, a]) => {
          a.sort((x, y) => x - y);
          const s = a.reduce((x, y) => x + y, 0), want = 1 / (k * PACE.ref);
          return { pace: NAMES[k] || 'every ' + k, s: +s.toFixed(1), fps: +(a.length / s).toFixed(1), want: +want.toFixed(1), p95: +(pc(a, 0.95) * 1000).toFixed(1), p99: +(pc(a, 0.99) * 1000).toFixed(1), late: a.filter((v) => v > (k + 0.5) * PACE.ref).length };
        });
        ms.sort((x, y) => x - y);
        desk.log('perf', JSON.stringify({ hz: +(1 / PACE.ref).toFixed(1), paces, tick: { n: ms.length, avg: +(ms.reduce((x, y) => x + y, 0) / ms.length).toFixed(2), p95: +pc(ms, 0.95).toFixed(2), max: +pc(ms, 1).toFixed(1) }, unchanged: HIM.same - same, stalls,
          pictures: { made: PIX.made - made, kept: PIX.all.length, mb: +(PIX.px * 4 / 1048576).toFixed(1) }, heapMB: performance.memory ? +(performance.memory.usedJSHeapSize / 1048576).toFixed(1) : null, canvas: cv.width + 'x' + cv.height, doing: KH.mode }));
        by.clear(); ms = []; stalls = 0; same = HIM.same; from = at; made = PIX.made;
      },
    };
  })();
  // The pictures he will need in his first minutes (his head, kumma and robe at every degree of a turn, his eyes blinking and
  // following you), made while the page has nothing to do, a few at a time: so his first walk or look round has no hitch.
  function warmUp() {
    const jobs = [], face = (yaw, eyes, look) => () => R.head(yaw, 'rest', null, eyes, look, null, 1, false, false);
    for (let y = 0; y <= 44; y += 2) for (const s of y ? [1, -1] : [1]) for (const [eyes, look] of [[null, 0], [null, s], ['half', 0], ['closed', 0], ['lookup', s], ['lookdown', s], ['half', s], ['closed', s]]) jobs.push(face(s * y, eyes, look));
    for (let y = 0; y <= 90; y++) for (const s of y ? [1, -1] : [1]) jobs.push(() => R.parts(stand(s * y, 0, 0), {}));
    const go = (idle) => {
      const until = performance.now() + Math.min(4, idle && idle.timeRemaining ? Math.max(1, idle.timeRemaining() - 2) : 2);
      while (jobs.length && performance.now() < until) { try { jobs.shift()(); } catch (e) { jobs.length = 0; } }
      if (jobs.length) requestIdleCallback(go); else PIX.warm = true;
    };
    requestIdleCallback(go);
  }
  function resizeCells(px) {
    const old = CELLPX;
    CELLPX = px;
    for (const c of PIX.all.slice()) dropPic(c);                         // (his pictures were made for the old size)
    if (!WD.raw) return;
    const f = old / px;
    KH.x *= f;
    mouse.x *= f; mouse.y *= f; for (const q of mouse.hist) { q[1] *= f; q[2] *= f; }   // (every place he knows is in cells)
    WD.W = 0;                                                            // (the same screen in other cells, not a narrower one)
    applyWorld(WD.raw);
    parts = [];
    if (KH.mode === 'free' || KH.mode === 'clip') { if (KH.mode === 'clip') endClip(false); dropIn(T, KH.x); }
    else if (inFlight()) { const A = KH.air; A.x *= f; A.y *= f; A.lowPrev = A.y; A.ygPrev = A.y - 46; A.exact = false; A.carry = KH.blend = null; KH.cut = true; }   // (his planned arc was in the old cells: he falls on from here)
    else if (KH.mode === 'held' && KH.held) { const H = KH.held; if (H.ride) dropIn(T, mouse.x); else { H.mx = null; H.ox = H.oy = 0; H.vx = H.vy = 0; } }
    else { KH.hang = null; KH.wallc = null; dropIn(T, KH.x); }
  }

  // ---------------------------------------------------------------- the cursor and the world, from main.js
  function onTick(d) {
    const k = kDip();
    const x = d.mx * k, y = d.my * k;
    const inside = d.mx >= 0 && d.my >= 0 && d.mx < innerWidth && d.my < innerHeight;
    if (!drag) { mouse.x = x; mouse.y = y; }
    mouse.in = inside;
    const now = clockNow();
    const at = d.at ? stampOf(d.at) : now;
    const mh = mouse.hist;
    const last = mh[mh.length - 1];
    if (!last || Math.hypot(x - last[1], y - last[2]) > 0.5) { mouse.moveT = T; }
    mh.push([Math.max(at, last ? last[0] : at), x, y]);                 // (when the cursor was there, not when the news came: after a slow frame several come at once, and the line through them led far past it)
    while (mh.length && now - mh[0][0] > 1.0) mh.shift();
    mouse.ld = d.ld; mouse.rd = d.rd;
    if (d.ld === false) missedUp();
    if (KH.mode === 'held' && KH.held && KH.held.ride) heldMove(x, y, now);
    // the windows that are moving, or just went (they go before the next full look says so)
    for (const r of d.mv || []) { if (r.gone) windowGone(r.hwnd); else if (r.max) windowGone(r.hwnd, r); else seeWindow(r.hwnd, r, at); }
    // waiting for a far-off frame, and the cursor comes right by him (you may be about to pick him up) or his window moved: now
    if (PACE.n * PACE.ref > 0.025 && (KH.mode !== 'free' || (d.mv && KH.plat && d.mv.some((r) => r.hwnd === KH.plat.hwnd)) || (inside && Math.abs(x - KH.x) < 60 && Math.abs(y - groundY() + 26) < 60 && T - mouse.moveT < 0.1))) hurry();
  }

  // ---------------------------------------------------------------- the tray icon: his face, drawn by the rig
  function trayIcon(n = 64) {
    const c2 = document.createElement('canvas');
    c2.width = c2.height = n;
    const g2 = c2.getContext('2d');
    g2.imageSmoothingEnabled = false;
    const p = stand(0, 0, 0);
    p.expr = 'happy';
    const items = R.parts(p, {});
    const s = Math.max(1, Math.floor(n / 62));                           // whole pixels per cell: crisp
    const base = [s, 0, 0, s, n / 2, n / 2 + 36 * s];                    // his head and kumma (cells -58 to -14) centred
    for (const it of items) {
      if (it.kind !== 'head' && it.kind !== 'kumma') continue;
      const m = R.mm(base, it.M);
      g2.setTransform(m[0], m[1], m[2], m[3], m[4], m[5]);
      const c = picFor(it.spr, baseLut());                               // (its cells are CELLPX pixels: drawn back to one unit each)
      if (c.img) g2.drawImage(c.img, c.x - it.spr.ox, c.y - it.spr.oy, c.w / c.n, c.h / c.n);
    }
    return c2.toDataURL('image/png');
  }

  // hidden, he stands still and makes no sound until he is shown again
  function onVisible(v) {
    const was = PAUSED;
    PAUSED = !v;
    if (PAUSED) { if (!was) PACE.hidAt = performance.now(); whistle(0, 500); roar(0); if (AUD.ctx) AUD.ctx.suspend(); }
    else if (was) { loseTime((performance.now() - PACE.hidAt) / 1000); lastFrameT = 0; if (AUD.ctx) AUD.ctx.resume(); wakeFrame(); }
  }

  // The font of his bubbles comes from the internet, so he never waits for it (until it is here, Segoe UI). Named in
  // index.html it held up everything after it: with a network that is there but does not answer, he never came at all
  function bubbleFont() {
    const el = document.createElement('link');
    el.rel = 'stylesheet'; el.href = 'https://fonts.googleapis.com/css2?family=Alexandria:wght@700;800&display=swap';
    document.head.appendChild(el);
  }

  // ---------------------------------------------------------------- boot
  async function boot() {
    let startOff = false;
    const raw = window.KHALFAN_DATA;
    const [json, spr] = await Promise.all([gunzipB64(raw.json), gunzipB64(raw.spr)]);
    D = JSON.parse(new TextDecoder().decode(json));
    D.tables.EYES.rageeye = ['EE....', 'EWEE..', 'EWWWEE', 'EWWWWE', 'EWWWWE', '.EEEE.'];
    R.init(D.tables);
    BASE = D.tables.BASE;
    NUMKEYS = Object.keys(BASE);
    for (const [k, rows] of Object.entries(D.tables.SMALL)) SMALL[k] = R.sprite(rows);
    EXSPR = D.sprites.map(([w, h, ox, oy, off]) => ({ w, h, ox, oy, a: spr.subarray(off, off + w * h), id: 'x' + off }));
    // (public build: no library move is decoded; the moves and costumes come in later updates)
    NBX = makeNimbus();
    bubbleFont();
    if (REVIEW) { document.body.classList.add('review'); await new Promise((r) => setTimeout(r, 500)); return runReview(REVIEW); }   // (its pictures decoded first)
    if (desk) {
      Object.assign(S, await desk.settings());
      CELLPX = cellPx();
      const first = await desk.firstWorld();
      applyWorld(first); startOff = !!first.off;
      desk.onWorld(applyWorld);
      desk.onTick(onTick);
      desk.onEvent(onEvent);
      desk.onSettings((s) => { Object.assign(S, s); if (!S.sound) whistle(0, 500); });
      if (desk.onRage) desk.onRage((m) => {                              // the picture of the window his rage will strike
        if (m && m.type === 'stays' && KH.rage) { const E = KH.rage; (E.missed || (E.missed = new Set())).add(m.hwnd); if (E.grudge) E.grudge.delete(m.hwnd); }   // (it would not go: he lets it be)
        if (!m || m.type !== 'shot' || !m.body) return;
        const load = (u) => new Promise((res) => { if (!u) { res(null); return; } const im = new Image(); im.onload = () => res(im); im.onerror = () => res(null); im.src = u; });
        Promise.all([load(m.body), load(m.top)]).then(([body, top]) => {
          if (!body) return;
          // put it together: the title bar's strip (cut from the screen) over the window's own picture, at its full size
          const c = document.createElement('canvas');
          c.width = Math.max(1, Math.round(m.w * DPR)); c.height = Math.max(1, Math.round(m.h * DPR));
          const cg = c.getContext('2d'), th = top ? Math.round(m.topH * DPR) : 0;
          if (top) cg.drawImage(top, 0, 0, c.width, th);
          cg.drawImage(body, 0, th, c.width, c.height - th);
          FX.shots.set(m.hwnd, { img: c, x: m.x, y: m.y, w: m.w, h: m.h });
          if (KH.rage && window.KhalfanBurn && window.KhalfanBurn.warm) window.KhalfanBurn.warm(S.rageBurnStyle || 'dust', c);
        });
      });
      desk.onVisible(onVisible);
      try { desk.trayIcon(trayIcon()); } catch (e) { /* no icon */ }
    }
    audioInit();
    if (desk) {
      window.addEventListener('error', (e) => desk.log('error', e.message, e.filename + ':' + e.lineno));
      window.addEventListener('unhandledrejection', (e) => desk.log('unhandled rejection', String(e.reason && e.reason.stack || e.reason)));
      desk.log('ready', JSON.stringify({ cellPx: CELLPX, dpr: DPR, W: Math.round(WD.W), H: Math.round(WD.H), floor: WD.floor.kind + '@' + Math.round(WD.floor.y), ledges: WD.plats.length - 1 }));
    }
    KH.plat = WD.floor;
    KH.x = WD.W * 0.7;
    dropIn(0.001, KH.x);
    KH.sayOnLand = LINES.hello;
    if (startOff) onVisible(false);                                      // (started hidden, or with a game in front)
    askFrame();
    warmUp();
  }

  // ================================================================ review mode (npm run review -- <scenario>)
  // A pretend desktop (wallpaper, a chat window, a folder window, the taskbar), the clock stepped by hand, and
  // contact sheets of the frames: for checking every move without anyone's real screen.
  function drawReviewDesktop(C) {
    const k = 1 / kDip();
    g.setTransform(1, 0, 0, 1, 0, 0);
    if (RV.wall && window.KhalfanReviewProps) window.KhalfanReviewProps.wallpaper(g, cv.width, cv.height);   // (the films)
    else {
      const gr = g.createLinearGradient(0, 0, cv.width, cv.height);
      gr.addColorStop(0, '#2b4c7e'); gr.addColorStop(1, '#88a7cf');
      g.fillStyle = gr; g.fillRect(0, 0, cv.width, cv.height);
    }
    g.setTransform(C[0], 0, 0, C[3], C[4], C[5]);
    for (const r of RV.windows.slice().reverse()) {
      if (r.paint) { g.drawImage(r.paint, r.x, r.y, r.w, r.h); continue; }
      g.fillStyle = r.fav ? '#F4F0E6' : '#FBFBFB';
      g.fillRect(r.x, r.y, r.w, r.h);
      g.fillStyle = r.fav ? '#E9E3D4' : '#EDEFF3';
      g.fillRect(r.x, r.y, r.w, 15);
      g.fillStyle = '#3a3a3a';
      g.font = '600 7px "Segoe UI", sans-serif';
      g.textBaseline = 'middle'; g.direction = 'ltr'; g.textAlign = 'left';
      g.fillText(r.title, r.x + 8, r.y + 7.5);
      g.fillStyle = r.fav ? '#D97757' : '#9aa4b2';
      g.fillRect(r.x + 14, r.y + 30, r.w * 0.5, 4); g.fillRect(r.x + 14, r.y + 40, r.w * 0.35, 4);
      g.strokeStyle = 'rgba(0,0,0,0.25)'; g.lineWidth = 0.5; g.strokeRect(r.x, r.y, r.w, r.h);
    }
    for (const ic of RV.icons || []) {                                   // the files: a folder picture and its name
      const k2 = kDip(), cx = (ic.x + ic.w / 2) * k2, side = ic.h * k2, y = ic.y * k2;
      if (/zip/i.test(ic.name)) { g.fillStyle = '#7d6bd8'; g.fillRect(cx - side * 0.36, y + side * 0.08, side * 0.72, side * 0.86); g.fillStyle = '#d9d2ff'; g.fillRect(cx - 1, y + side * 0.08, 2, side * 0.86); }
      else { g.fillStyle = '#e8b33f'; g.fillRect(cx - side * 0.46, y + side * 0.18, side * 0.92, side * 0.72); g.fillStyle = '#f6cf63'; g.fillRect(cx - side * 0.46, y + side * 0.3, side * 0.92, side * 0.6); }
      g.fillStyle = '#fff'; g.font = '600 6px "Segoe UI", sans-serif'; g.textAlign = 'center'; g.textBaseline = 'top'; g.direction = 'ltr';
      g.fillText(ic.name.length > 14 ? ic.name.slice(0, 13) + '…' : ic.name, cx, y + side + 1);
    }
    if (WD.taskbar) {
      const tb = WD.taskbar;
      g.fillStyle = 'rgba(28,32,40,0.92)'; g.fillRect(tb.x, tb.y, tb.w, tb.h);
      for (let i = 0; i < 7; i++) { g.fillStyle = i === 3 ? '#D97757' : '#5d6b80'; g.fillRect(WD.W / 2 - 60 + i * 18, tb.y + 6, 12, 12); }
    }
    void k;
  }
  // a stand-in arrow cursor for the review sheets (the real one is Windows' own, drawn over everything)
  function drawReviewCursor(C) {
    if (!mouse.in) return;
    g.setTransform(C[0], 0, 0, C[3], C[4], C[5]);
    g.beginPath();
    const x = mouse.x, y = mouse.y;
    g.moveTo(x, y); g.lineTo(x, y + 11); g.lineTo(x + 2.6, y + 8.4); g.lineTo(x + 4.6, y + 12.4); g.lineTo(x + 6, y + 11.7); g.lineTo(x + 4.1, y + 7.9); g.lineTo(x + 7.6, y + 7.9); g.closePath();
    g.fillStyle = '#fff'; g.fill(); g.strokeStyle = '#000'; g.lineWidth = 0.6; g.stroke();
  }
  const RV = { windows: [] };
  const RV_ICONS = ['Recycle Bin', 'Photos', 'Homework', 'Games', 'Music', 'Notes', 'Pictures.zip']
    .map((name, i) => ({ i, name, x: 0, y: 3 + i * 76, w: 77, h: 30, yb: 3 + i * 76 + 50 }));
  function reviewWorld(wins, icons = RV_ICONS) {
    RV.windows = wins; RV.icons = icons;
    const W = 1707, H = 959, floorY = 911;
    const ledges = [], occ = [];
    for (const r of wins) {
      let segs = [[Math.max(0, r.x), Math.min(W, r.x + r.w)]];
      for (const o of occ) if (o.y < r.y + 1 && o.y + o.h > r.y - 1) segs = segs.flatMap(([a, b]) => { const out = []; if (o.x + o.w <= a || o.x >= b) return [[a, b]]; if (o.x > a) out.push([a, o.x]); if (o.x + o.w < b) out.push([o.x + o.w, b]); return out; });
      for (const [x0, x1] of segs) if (x1 - x0 >= 70) ledges.push({ hwnd: r.hwnd, x0, x1, y: r.y, kind: r.fav ? 'fav' : 'window', title: r.title, full: true });
      occ.push(r);
    }
    const k = kDip();
    RV.windows = wins.map((r) => Object.assign({}, r, { x: r.x * k, y: r.y * k, w: r.w * k, h: r.h * k }));
    const ov = (a, b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
    const icons2 = icons.map((ic) => Object.assign({}, ic, { open: !wins.some((r) => ov(r, { x: ic.x, y: ic.y, w: ic.w, h: ic.yb - ic.y })) }));
    applyWorld({ W, H, floorY, taskbar: { x: 0, y: floorY, w: W, h: H - floorY }, ledges, rects: wins.map((r, z) => Object.assign({ max: false, z, normal: true, cls: /Explorer/.test(r.title) ? 'CabinetWClass' : 'Chrome_WidgetWin_1' }, r)), icons: icons2, fg: null, idle: 2000, hour: 15 });
  }
  function moveReviewWindow(hwnd, dx, dy) {
    const k = kDip();
    const r = RV.windows.find((w) => w.hwnd === hwnd);
    if (!r) return;
    r.x += dx * k; r.y += dy * k;
    const tr = { hwnd, x: r.x / k, y: r.y / k, w: r.w / k, h: r.h / k };
    onTrackedRect(tr, 1 / 60);
  }
  async function runReview(name) {
    manualClock = true;
    DPR = window.devicePixelRatio || 1;
    CELLPX = cellPx();
    cv.width = Math.round(innerWidth * DPR); cv.height = Math.round(959 * DPR);
    const WINS = [
      { hwnd: 11, title: 'Chat', fav: true, x: 960, y: 250, w: 660, h: 560 },
      { hwnd: 22, title: 'Homework — File Explorer', fav: false, x: 260, y: 470, w: 520, h: 410 },
    ];
    reviewWorld(WINS);
    const sheetFrames = [];
    let t = 0;
    const step = (sec, each) => { const n = Math.max(1, Math.round(sec * 60)); for (let i = 0; i < n; i++) { t += 1 / 60; if (each) each(t); tick(t, 1 / 60); } };
    const snap = (label, full) => {
      const c2 = document.createElement('canvas');
      const p = KH.pose;
      const cx = p ? KM.ap(R.rootMatrix(R.full(p)), 0, -26) : [KH.x, groundY() - 26];
      if (full === true || full === 'big') {
        const bw = full === 'big' ? 800 : 400;
        c2.width = bw; c2.height = bw * 0.75;
        const g2 = c2.getContext('2d');
        g2.fillStyle = '#20242c'; g2.fillRect(0, 0, c2.width, c2.height);
        g2.drawImage(cv, 0, 0, cv.width, cv.height, 0, bw * 0.1, bw, bw * 0.5625);
        sheetFrames.push({ c: c2, label });
        return;
      }
      const cw = full === 'wide' ? 160 : 100, ch = full === 'wide' ? 120 : 75;   // cells around him, drawn big
      const sx = (cx[0] - cw / 2) * CELLPX, sy = (cx[1] - ch / 2 - (full === 'wide' ? 24 : 4)) * CELLPX;
      c2.width = 400; c2.height = 300;
      const g2 = c2.getContext('2d');
      g2.imageSmoothingEnabled = false;
      g2.fillStyle = '#20242c'; g2.fillRect(0, 0, c2.width, c2.height);
      g2.drawImage(cv, sx, sy, cw * CELLPX, ch * CELLPX, 0, 0, c2.width, c2.height);
      sheetFrames.push({ c: c2, label });
    };
    const sheet = (nm, cols = 6) => {
      const W0 = Math.max(...sheetFrames.map((f) => f.c.width)), H0 = Math.max(...sheetFrames.map((f) => f.c.height)) + 18;
      const rows = Math.ceil(sheetFrames.length / cols);
      const s2 = document.createElement('canvas');
      s2.width = cols * W0; s2.height = rows * H0;
      const g2 = s2.getContext('2d');
      g2.fillStyle = '#111'; g2.fillRect(0, 0, s2.width, s2.height);
      sheetFrames.forEach((f, i) => {
        const x = (i % cols) * W0, y = Math.floor(i / cols) * H0;
        g2.drawImage(f.c, x, y);
        g2.fillStyle = '#ddd'; g2.font = '12px Consolas, monospace'; g2.fillText(f.label, x + 4, y + H0 - 5);
      });
      desk.reviewSheet(nm, s2.toDataURL('image/png'));
      sheetFrames.length = 0;
    };
    const lbl = () => `${t.toFixed(2)}s ${KH.mode}${KH.sit ? (KH.sit.sleep ? ' sleep' : ' sit') : ''}${KH.peek ? ' peek:' + KH.peek.stage : ''}${KH.hang ? ' hang' : ''}`;
    const fav = () => WD.plats.find((Q) => Q.kind === 'fav');
    const folder = () => WD.plats.find((Q) => Q.hwnd === 22);
    const settle = () => { KH.plat = WD.floor; KH.mode = 'free'; KH.x = 700; KH.air = null; KH.hang = null; KH.held = null; KH.sit = null; KH.sitW = 0; KH.peek = null; KH.sink = 0; KH.blend = null; KH.react = null; KH.after = null; KH.anger = 0; KH.angerStage = 0; KH.rage = null; KH.dizzyUntil = 0; KH.jump = null; KH.leap = null; parts = []; KH.bubble = null; };
    if (/^soak/.test(name)) {                                           // the life simulator: minutes of a pretend desktop, measured
      await new Promise((ok, no) => { const el = document.createElement('script'); el.src = 'review-soak.js'; el.onload = ok; el.onerror = no; document.head.appendChild(el); });
      settle(); DPR = 1.5; CELLPX = cellPx(); reviewWorld(WINS);
      try {
        await window.KhalfanSoak(name, { KH, WD, BR, S, R, KM, mouse, RV, desk, cv, GZ, FT, tick, onTick, applyWorld, riding, RIDE, MV, SWAY, onEvent, khalfanItems, rhTrim, rhOn, hitKhalfan, userTargetAt, groundY, qlo, qhi, kDip, playMove, HANDS, CLIPS, goTo, startPeek, hangOff, addAnger, FX,
          acts: { dangle, hangOff, startPeek, goTo, climbUpTo, climbColumn, hopDown, visitIcon, startWall, wallFor, hopOut, startAir, reachable, sitDown, sleep, TRY }, beginRide,
          PIX: () => ({ made: PIX.made, kept: PIX.all.length }), T: () => T, CELLPX: () => CELLPX, NBX: () => NBX,
          visible: onVisible, ask: askFrame, manual: (on) => { manualClock = on; }, parts: () => parts, resize: () => { DPR = window.devicePixelRatio || 1; CELLPX = cellPx(); } });
      } catch (e) { desk.log('soak failed', e && e.stack || String(e)); }
      desk.reviewDone();
      return;
    }
    if (/^perf/.test(name)) {                                           // how smooth he is: his real frame loop at the page's rate (review-perf.js)
      await new Promise((ok, no) => { const el = document.createElement('script'); el.src = 'review-perf.js'; el.onload = ok; el.onerror = no; document.head.appendChild(el); });
      settle(); DPR = window.devicePixelRatio || 1; CELLPX = cellPx(); reviewWorld(WINS);
      askFrame();
      try {
        await window.KhalfanPerf(name, { KH, WD, BR, S, R, KM, mouse, RV, desk, cv, GZ, PIX, PACE, HIM, picFor, baseLut, groundY, grabAt, heldMove, throwHeld, clockNow, drawItems, khalfanItems, placeHim, drawHim, stand, tick, warmUp, onTick, calm, kDip, moveReviewWindow, g,
          T: () => T, CELLPX: () => CELLPX, manual: (on) => { manualClock = on; }, sleep: (n) => new Promise((r) => setTimeout(r, n)) });
      } catch (e) { desk.log('perf failed', e && e.stack || String(e)); }
      desk.reviewDone();
      return;
    }
    const scen = name === 'all' ? ['tour', 'fling', 'ride', 'window', 'peek', 'moves', 'temper'] : name.split(',');
    for (const sc of scen) {
      settle();
      mouse.in = true; mouse.x = 400; mouse.y = 200;
      try {
      if (sc === 'tour') {
        step(0.5); snap('stand ' + lbl());
        KH.walkTo = { x: 760, speed: 15 }; step(0.6); snap('walk ' + lbl()); step(0.6); snap('walk ' + lbl());
        KH.walkTo = { x: 640, speed: 32 }; step(0.5); snap('run ' + lbl());
        step(2); sitDown(20); step(0.15); snap('sitting ' + lbl()); step(0.6); snap(lbl()); step(1.0); snap(lbl());
        sleep(); step(2.5); snap('asleep ' + lbl());
        WD.idle = 100; step(0.1); wake(t, true); step(0.3); snap('wake ' + lbl()); step(1.2); snap(lbl());
        desk.log('goTo fav', goTo(fav(), 700)); step(0.2); snap('to fav ' + lbl());
        for (let i = 0; i < 16; i++) { step(0.25); snap(lbl()); if (KH.plat && KH.plat.kind === 'fav' && KH.mode === 'free' && T - KH.landT > 0.5) break; }
        step(2); snap('on fav ' + lbl(), true);
        sitDown(20); step(1.2); snap('sit on fav ' + lbl());
        KH.sit = null; step(0.6);
        const Q = fav(); KH.plat = Q; KH.x = qhi(Q) - 20; KH.walkTo = { x: qhi(Q), speed: 15, then: () => hangOff(Q, 1, T) };
        REVIEW_HOLD.hang = true;
        step(1.8); snap('hang off ' + lbl()); step(0.5); snap(lbl());
        desk.log('tour: before climb', lbl(), 'plat', KH.plat && KH.plat.kind, 'x', KH.x.toFixed(1));
        REVIEW_HOLD.hang = false; if (KH.hang) { KH.hang.next = 'climb'; KH.hang.dur = 0; } step(0.25); snap('climb ' + lbl()); step(0.3); snap(lbl()); step(0.6); snap(lbl());
        sheet('tour');
      } else if (sc === 'fling') {
        step(0.4);
        const p = KH.pose; const hp = KM.ap(R.rootMatrix(R.full(p)), 0, -40);
        mouse.x = hp[0]; mouse.y = hp[1]; grabAt(hp[0], hp[1], false);
        for (let i = 0; i < 16; i++) { step(1 / 30, () => { mouse.y -= 7; mouse.x += 2; heldMove(mouse.x, mouse.y, t); }); }
        snap('lift ' + lbl());
        for (let i = 0; i < 24; i++) step(1 / 30, () => { mouse.x += 3 * Math.sin(t * 9); heldMove(mouse.x, mouse.y, t); });
        snap('swing ' + lbl());
        for (let i = 0; i < 8; i++) step(1 / 60, () => { mouse.x += 14; mouse.y -= 7; heldMove(mouse.x, mouse.y, t); });
        snap('throw ' + lbl());
        throwHeld();
        for (let i = 0; i < 18; i++) { step(0.12); snap(lbl()); if (KH.mode === 'hang') { REVIEW_HOLD.hang = true; } }
        step(1.0); snap(lbl());
        REVIEW_HOLD.hang = false;
        for (let i = 0; i < 6; i++) { step(0.3); snap(lbl()); }
        snap('end ' + lbl(), true);
        sheet('fling');
      } else if (sc === 'ride') {
        step(0.3);
        mouse.x = KH.x + 2; mouse.y = groundY() - 70; mouse.moveT = t - 2;
        S.mischief = true; BR.rideCool = 0;
        startRide(t); step(0.08); snap('jump ' + lbl()); step(0.2); snap(lbl());
        const mx0 = mouse.x;
        for (let i = 0; i < 12; i++) { step(0.15, () => { mouse.x = mx0 + 60 * Math.sin(t * 1.6); mouse.y -= 0.4; if (KH.held) heldMove(mouse.x, mouse.y, t); }); snap('ride ' + lbl()); }
        throwHeld(true); for (let i = 0; i < 5; i++) { step(0.2); snap('let go ' + lbl()); }
        sheet('ride');
      } else if (sc === 'window') {
        KH.plat = folder(); KH.x = (folder().x0 + folder().x1) / 2; step(0.5); snap('on folder ' + lbl());
        for (let i = 0; i < 20; i++) { step(1 / 60, () => moveReviewWindow(22, 4, 0)); }
        snap('dragged slow ' + lbl());
        for (let i = 0; i < 12; i++) { step(1 / 60, () => moveReviewWindow(22, 24, -6)); }
        snap('dragged fast ' + lbl());
        for (let i = 0; i < 4; i++) { step(1 / 60, () => moveReviewWindow(22, 0, 0)); }
        snap('stopped dead ' + lbl());
        for (let i = 0; i < 12; i++) { step(0.12); snap(lbl()); }
        sheet('window');
      } else if (sc === 'jump') {
        KH.x = 640; step(0.3);
        desk.log('goTo', goTo(fav(), 640), JSON.stringify(KH.walkTo && { x: KH.walkTo.x }));
        for (let i = 0; i < 40; i++) {
          step(0.05);
          if (KH.mode === 'air' && KH.air) desk.log(t.toFixed(2), 'air y', KH.air.y.toFixed(1), 'vy', KH.air.vy.toFixed(0), 'yg', (KH.air.y - 46).toFixed(1), 'Qy', fav().y, 'catch', KH.air.canCatch, 'leap', KH.air.leap);
          else desk.log(t.toFixed(2), KH.mode, KH.leap ? 'leap ' + KH.leap.kind + ' ' + JSON.stringify(KH.leap.plan) : '');
          if (i % 3 === 0) snap(lbl());
        }
        sheet('jump');
        settle(); KH.plat = fav(); KH.x = fav().x1 - 30; step(0.2);
        REVIEW_HOLD.hang = true; hangOff(fav(), 1, T); step(0.6); snap('hang ' + lbl());
        REVIEW_HOLD.hang = false; KH.hang.dur = 0; KH.hang.next = 'climb';
        for (let i = 0; i < 14; i++) { step(0.05); snap(lbl()); }
        snap('full ' + lbl(), true);
        sheet('climb');
      } else if (sc === 'files') {
        // from the taskbar to his favourite file (his own zip), sit on it, read its name, hop down
        KH.x = 90; step(0.3); snap('start ' + lbl());
        desk.log('visit', visitIcon(t, 'sit'));
        for (let i = 0; i < 12; i++) { step(0.3); snap(lbl() + ' ' + (KH.plat && KH.plat.name || KH.plat.kind)); if (KH.sit && KH.sitW > 0.9) break; }
        step(0.8); snap('sitting on ' + (KH.plat.name || '') + ' ' + lbl(), false);
        snap('full ' + lbl(), true);
        KH.sit = null; step(0.5); readIcon(); step(0.6); snap('reading ' + lbl()); step(0.6); snap(lbl());
        hopDown(); for (let i = 0; i < 6; i++) { step(0.25); snap('hop down ' + lbl()); }
        sheet('files');
      } else if (sc === 'ladder') {
        const col = WD.cols.find((c) => c.icons.length > 3);
        KH.plat = col.icons[0]; KH.x = col.icons[0].cx; step(0.3); snap('bottom rung ' + lbl());
        desk.log('climb', climbColumn(col));
        for (let i = 0; i < 40; i++) { step(0.25); if (i % 2 === 0) snap(lbl() + ' ' + (KH.plat && (KH.plat.name || KH.plat.kind))); }
        snap('full ' + lbl(), true);
        sheet('ladder');
      } else if (sc === 'peekfile') {
        const ic = WD.icons.find((c) => /Homework$/.test(c.name));
        KH.plat = ic; KH.x = ic.cx; step(0.3); startPeek();
        for (let i = 0; i < 24; i++) { step(0.25); snap(lbl() + ' ' + (KH.plat.name || '')); }
        sheet('peekfile');
      } else if (sc === 'dangle') {
        KH.x = 500; step(0.3); dangle(T);
        for (let i = 0; i < 14; i++) { step(0.3); snap('taskbar ' + lbl()); if (i === 3) { const c3 = document.createElement('canvas'); c3.width = 600; c3.height = 200; const g3 = c3.getContext('2d'); g3.imageSmoothingEnabled = false; g3.drawImage(cv, (KH.hang ? KH.hang.hx : KH.x) * CELLPX - 300, cv.height - 200, 600, 200, 0, 0, 600, 200); desk.reviewSheet('dangle-raw', c3.toDataURL('image/png')); } if (i < 3) desk.log('dangle', JSON.stringify({ y: KH.pose.y, pvy: KH.pose.pvy, sink: KH.sink, floor: WD.floor.y, H: WD.H, gone: KH.gone, mode: KH.mode, items: khalfanItems(KH.pose, [0,0,0], null, null).length })); }
        settle(); KH.plat = fav(); KH.x = fav().x0 + 200; step(0.3); dangle(T);
        for (let i = 0; i < 8; i++) { step(0.35); snap('fav ' + lbl()); }
        sheet('dangle');
      } else if (sc === 'bar') {
        startAir({ x: 420, y: 230, vx: 40, vy: -420, self: false, canCatch: true });
        for (let i = 0; i < 26; i++) { step(0.2); snap(lbl()); }
        snap('full ' + lbl(), true);
        sheet('bar');
      } else if (sc === 'wall') {
        const wf0 = wallFor(WD.floor, null);
        desk.log('wall', wf0 ? JSON.stringify({ x: wf0.w.x, side: wf0.w.side, bx: wf0.bx, top: wf0.top.kind }) : 'none');
        if (wf0) {
          KH.x = wf0.bx - wf0.w.side * 40; step(0.3); startWall(wf0, null);
          for (let i = 0; i < 40; i++) { step(0.25); if (i % 2 === 0 || KH.mode === 'hang') snap(lbl() + ' y' + (KH.wallc ? Math.round(KH.wallc.y) : '')); if (KH.mode === 'free' && KH.plat === wf0.top && i > 4) { step(0.6); snap('on top ' + lbl()); break; } }
          snap('full ' + lbl(), true);
        }
        sheet('wall');
      } else if (sc === 'manners') {
        const ic = WD.icons.find((c) => /Homework$/.test(c.name));
        KH.plat = ic; KH.x = ic.cx; step(0.3); sitDown(30); step(1.0); snap('sitting ' + lbl());
        RV.brain = true; BR.next = 1e9; BR.iconsOpen = 99; BR.rideCool = 1e9; BR.chaseCool = 1e9;
        mouse.in = true; mouse.x = ic.cx + 2; mouse.y = ic.y + 6; mouse.moveT = t;
        for (let i = 0; i < 24; i++) { step(0.2); if (i % 2 === 0) snap('cursor on his file ' + lbl() + ' ' + (KH.plat && (KH.plat.name || KH.plat.kind))); }
        RV.brain = false;
        desk.log('manners: over a file =', userTargetAt(ic.cx, ic.y + 6), 'over taskbar =', userTargetAt(400, WD.floor.y + 4), 'over wallpaper =', userTargetAt(400, 200));
        sheet('manners');
      } else if (sc === 'resize') {
        // the tray's sizes while he is in every state: standing, sitting, on a window, hanging, in the air, held
        const states = [
          ['stand', () => {}],
          ['sit', () => sitDown(30)],
          ['fav', () => { KH.plat = fav(); KH.x = fav().x0 + 100; }],
          ['hang', () => { KH.plat = fav(); KH.x = fav().x1 - 20; hangOff(fav(), 1, T); REVIEW_HOLD.hang = true; }],
          ['air', () => dropIn(T, 500)],
          ['held', () => { const hp = KM.ap(R.rootMatrix(R.full(KH.pose)), 0, -40); mouse.x = hp[0]; mouse.y = hp[1]; grabAt(hp[0], hp[1], false); }],
        ];
        for (const [nm, setup] of states) {
          for (const sz of ['large', 'small', 'medium']) {
            settle(); S.size = 'medium'; step(0.2); setup(); step(0.2);
            S.size = sz; step(0.4); snap(`${nm} -> ${sz} ${lbl()} px${CELLPX}`);
            REVIEW_HOLD.hang = false;
          }
        }
        S.size = 'medium';
        sheet('resize');
      } else if (sc === 'done') {
        KH.plat = fav(); KH.x = fav().x0 + 160; step(0.4); snap('on fav ' + lbl());
        onEvent({ type: 'done' }); for (let i = 0; i < 7; i++) { step(0.2); snap('done ' + lbl()); }
        onEvent({ type: 'done' }); step(0.3); snap('2nd done in 20 s: ignored ' + lbl());
        sheet('done');
      } else if (sc === 'room') {
        // picked up off the taskbar and let go inside his favourite window: he falls to its bottom edge, goes to sit by the
        // corner; the window moved and resized carries him; a shake throws him out; dropped in the folder he hops out later
        const resizeWin = (hwnd, dw, dh) => { const k = kDip(); const r = RV.windows.find((w) => w.hwnd === hwnd); r.w += dw * k; r.h += dh * k; onTrackedRect({ hwnd, x: r.x / k, y: r.y / k, w: r.w / k, h: r.h / k }, 1 / 60); };
        const carry = (tx, ty, sec) => {
          const p0 = KH.pose; const hp = KM.ap(R.rootMatrix(R.full(p0)), 0, -40);
          mouse.x = hp[0]; mouse.y = hp[1]; grabAt(hp[0], hp[1], false);
          const n = Math.round(sec * 30), x0 = mouse.x, y0 = mouse.y;
          for (let i = 1; i <= n; i++) step(1 / 30, () => { const f = ss(i / n); mouse.x = lerp(x0, tx, f); mouse.y = lerp(y0, ty, f); heldMove(mouse.x, mouse.y, t); });
          step(0.3, () => heldMove(mouse.x, mouse.y, t));
        };
        KH.x = 560; step(0.4);
        carry(700, 230, 1.2); snap('carried into the chat window ' + lbl(), true);
        throwHeld();
        for (let i = 0; i < 6; i++) { step(0.15); snap('let go ' + lbl() + ' ' + KH.plat.kind); }
        RV.brain = true; BR.next = 0;
        for (let i = 0; i < 10; i++) { step(0.5); snap('settles ' + lbl() + ' ' + KH.plat.kind); if (KH.sit && KH.sitW > 0.95) break; }
        RV.brain = false;
        snap('by the edge ' + lbl(), true);
        for (let i = 0; i < 30; i++) step(1 / 60, () => moveReviewWindow(11, -3, 1));
        snap('window moved ' + lbl() + ' ' + KH.plat.kind, true);
        for (let i = 0; i < 30; i++) step(1 / 60, () => resizeWin(11, 0, -2));
        snap('window shorter ' + lbl());
        for (let i = 0; i < 30; i++) step(1 / 60, () => resizeWin(11, -4, 0));
        snap('window narrower ' + lbl());
        for (let i = 0; i < 10; i++) step(1 / 60, () => moveReviewWindow(11, 36, -10));
        for (let i = 0; i < 4; i++) step(1 / 60, () => moveReviewWindow(11, 0, 0));
        for (let i = 0; i < 6; i++) { step(0.15); snap('shaken out ' + lbl() + ' ' + KH.plat.kind); }
        settle(); KH.x = 400; step(0.4);
        carry(300, 330, 1.0); throwHeld();
        for (let i = 0; i < 4; i++) { step(0.25); snap('into the folder ' + lbl() + ' ' + KH.plat.kind); }
        step(1.0); hopOut(T);
        for (let i = 0; i < 8; i++) { step(0.2); snap('hops out ' + lbl() + ' ' + KH.plat.kind); }
        snap('full ' + lbl(), true);
        sheet('room');
      } else if (sc === 'nimbus') {
        // the Flying Nimbus: he calls it from the taskbar, it streaks in, he hops on; dragged through the air and let
        // go; then left alone he flies his little tour and lands on a ledge
        KH.x = 600; step(0.4);
        desk.log('nimbus: call', nimbusCall(), 'NBX', !!NBX);
        const ph = () => (NBX.state ? NBX.state.phase : 'none');
        for (let i = 0; i < 24; i++) { step(0.3); if (i % 2 === 0 || ph() === 'board') snap('call ' + ph() + ' ' + lbl(), 'wide'); if (ph() === 'ride') break; }
        step(0.6); snap('riding ' + ph(), 'wide');
        // you drag him up and to the left, and let go
        const p0 = KH.pose, hp = KM.ap(R.rootMatrix(R.full(p0)), 0, -30);
        const ev = (x, y) => ({ clientX: x / kDip(), clientY: y / kDip() });
        mouse.x = hp[0]; mouse.y = hp[1];
        NBX.down(hp[0], hp[1], ev(hp[0], hp[1])); NBA.drag = true;
        for (let i = 1; i <= 20; i++) step(1 / 30, () => { mouse.x -= 9; mouse.y -= 5; NBX.move(mouse.x, mouse.y, ev(mouse.x, mouse.y)); });
        snap('dragged ' + ph(), 'wide');
        NBA.drag = false; NBX.up();
        step(0.6); snap('let go, gliding ' + ph(), 'wide');
        snap('full ' + ph(), true);
        for (let i = 0; i < 90; i++) {
          step(0.5);
          if (i % 5 === 0 || ph() === 'land' || ph() === 'hopoff') snap('pilot ' + ph() + ' ' + Math.round(NBX.state ? NBX.state.x : KH.x) + ',' + Math.round(NBX.state ? NBX.state.y : 0) + ' ' + (KH.plat.kind || ''), 'wide');
          if (!NBX.active()) { step(0.6); snap('landed on ' + KH.plat.kind + ' ' + lbl(), 'wide'); break; }
        }
        snap('full end ' + lbl() + ' ' + KH.plat.kind, true);
        desk.log('nimbus end', ph(), KH.mode, KH.plat.kind, Math.round(KH.x), Math.round(groundY()));
        sheet('nimbus', 6);
      } else if (sc === 'allmoves') {
        // the game's moves the desktop never played before (set pieces, flights, feelings), on the taskbar
        for (const key of ['bench-sit', 'bar-hang', 'push-pull', 'detective', 'peek-sneak', 'dash-brake', 'hero-flight', 'cape-hero', 'ninja', 'sad-cry', 'angry-calm', 'scared']) {
          settle(); KH.x = 420; step(0.2);
          const ok = playMove(key, { mirror: false });
          const c = CLIPS[key];
          for (let i = 0; i < 40 && KH.mode !== 'clip'; i++) step(0.25);   // (he walks to where it fits first)
          step(c.dur * 0.25); snap(key + ' ' + (ok ? '' : 'NO ROOM ') + lbl(), 'wide'); step(c.dur * 0.3); snap(key + ' ' + lbl(), 'wide'); step(c.dur * 0.3); snap(key + ' ' + lbl(), 'wide');
        }
        sheet('allmoves', 6);
      } else if (sc === 'gaze') {
        // his head on the cursor: eight directions round him, on his face, far away; then sitting and hanging
        const DIRS = [['right', 44, -8], ['up-right', 40, -34], ['up', 0, -36], ['up-left', -40, -34], ['left', -44, -8], ['down-left', -40, 28], ['down', 0, 30], ['down-right', 40, 28], ['on his face', 2, -8], ['far right', 420, -30], ['far up-left', -380, -300]];
        const look = (nm, dx, dy, pre) => {
          const p0 = KH.pose; const c0 = KM.ap(R.rootMatrix(R.full(p0)), 0, -26);
          mouse.in = true; mouse.x = c0[0] + dx; mouse.y = c0[1] + dy;
          step(0.7, () => { mouse.moveT = t; }); snap(pre + nm + ' yaw' + Math.round(GZ.yaw) + ' up' + GZ.up.toFixed(2));
          { const gp = gazeStep(KH.pose, t, 0); const its = khalfanItems(gp, [0, 0, 0], null, null); const hk = its.find((it) => it.kind === 'kumma'); desk.log('gaze', pre + nm, JSON.stringify({ yaw: +KH.pose.yaw.toFixed(1), hyaw: gp.hyaw, hrot: +(gp.hrot || 0).toFixed(1), hdy: +gp.hdy.toFixed(2), eyes: gp.eyes, expr: gp.expr, look: gp.look, ktilt: hk && hk.tilt, kyaw: hk && hk.yaw, spring: KH.spring.st.map((v) => +v.toFixed(2)) })); }
        };
        KH.x = 700; step(0.4);
        for (const [nm, dx, dy] of DIRS) look(nm, dx, dy, '');
        settle(); KH.plat = fav(); KH.x = fav().x0 + 200; step(0.3); sitDown(60); step(1.0);
        for (const [nm, dx, dy] of DIRS.slice(0, 8)) look(nm, dx, dy, 'sit ');
        settle(); KH.plat = fav(); KH.x = fav().x1 - 20; REVIEW_HOLD.hang = true; hangOff(fav(), 1, T); step(1.0);
        for (const [nm, dx, dy] of [DIRS[0], DIRS[2], DIRS[4], DIRS[6]]) look(nm, dx, dy, 'hang ');
        REVIEW_HOLD.hang = false;
        sheet('gaze', 7);
      } else if (/^acts/.test(sc)) {                                       // his little acts, one row each: acts, or acts:race+edge
        const pickd = sc.includes(':') ? sc.split(':')[1].split('+') : ['edge', 'over', 'race', 'tiptoe', 'hopalong', 'stretch', 'twice', 'rock', 'kick', 'shoes', 'seat', 'nap'];
        for (const k of pickd) {
          settle(); KH.x = 500; RV.brain = true; BR.next = 1e9; BR.chaseCool = BR.rideCool = 1e9; BR.recent.length = 0; BR.names = null;
          mouse.in = true; mouse.x = 560; mouse.y = 200; mouse.moveT = t - 20;
          if (k === 'edge' || k === 'over') { KH.plat = fav(); KH.x = k === 'over' ? fav().x0 + 40 : fav().x0 + 60; }
          if (k === 'tiptoe') { mouse.x = 560; mouse.y = WD.floor.y - 60; }
          step(0.5);
          if (k === 'seat' || k === 'nap') {                              // something is done while he sits; asleep, and you come back
            KH.plat = fav(); KH.x = fav().x0 + 90; sitDown(k === 'seat' ? 4 : 1e9); step(0.8); snap(k);
            if (k === 'seat') onEvent({ type: 'done' }); else { sleep(); for (let i = 0; i < 5; i++) { step(0.25); snap('dozing ' + lbl()); } step(41); wake(t, false); }
            for (let i = 0; i < (k === 'seat' ? 14 : 46); i++) { step(0.15); if (k === 'seat' || i % 2 === 0) snap(k + ' ' + lbl()); }
            sheet('acts-' + k, 8);
            continue;
          }
          if (k === 'stretch') act('welcome', stretch(true, true)); else if (k === 'twice') act('twice', twice(700, 150)); else TRY[k](t, KH.plat);
          let i = 0; const slow = ['edge', 'race', 'tiptoe'].includes(k);
          while (KH.bit && i < 200) { step(slow ? 0.12 : 0.15); if (k === 'tiptoe' && i === 22) { mouse.x += 6; mouse.moveT = t; } if (!slow || i % 3 === 0 || KH.jump) snap(k + ' ' + (KH.bit ? KH.bit.want.face || '' : 'done') + ' ' + t.toFixed(2)); i++; }
          step(0.3); snap(k + ' after');
          sheet('acts-' + k, 8);
        }
        RV.brain = false;
      } else if (sc === 'icon') {
        desk.reviewSheet('icon', trayIcon(260));
      } else if (sc === 'sit') {
        KH.plat = fav(); KH.x = fav().x0 + 120; step(0.3); snap('stand ' + lbl());
        sitDown(30); for (let i = 0; i < 5; i++) { step(0.3); snap(lbl()); }
        sleep(); for (let i = 0; i < 3; i++) { step(0.8); snap(lbl()); }
        settle(); step(0.3); sitDown(30); step(1.0); snap('on taskbar ' + lbl()); step(0.5); snap(lbl());
        sheet('sit');
      } else if (sc === 'peek') {
        step(0.3); startPeek();
        for (let i = 0; i < 20; i++) { step(0.25); snap(lbl()); }
        sheet('peek');
      } else if (sc === 'moves') {
        for (const key of ['wave-bow', 'groove-loop', 'kumma-tip', 'reading', 'celebrate', 'lie-back']) {
          settle(); step(0.2); playMove(key, { mirror: false, dur: 4 }); step(1.2); snap(key + ' ' + lbl()); step(1.4); snap(key + ' ' + lbl());
        }
        sheet('moves');
      } else if (sc === 'temper') {
        // cross in two steps, then cooling off by himself (a huff, a sigh); then pushed past it: the angry power-up, and
        // the coffee carried from its bubble onto him
        step(0.3);
        addAnger(1.05); step(0.6); snap('stage1 ' + lbl());
        addAnger(1.0); step(0.6); snap('stage2 ' + lbl());
        for (let i = 0; i < 4; i++) { step(0.8); snap('cooling st' + KH.angerStage + ' ' + lbl()); }
        addAnger(1.05); addAnger(1.0); addAnger(1.3);
        const fr = () => (KH.rage ? ' f' + KH.rage.frame + (KH.rage.flash ? ' ' + KH.rage.flash : '') : '');
        for (let i = 0; i < 17; i++) { step(i < 12 ? 0.33 : 0.5); snap('power-up' + fr() + ' ' + lbl()); }
        snap('full' + fr(), true);
        const B = KH.rage;
        if (B && B.prompt) {
          const P0 = B.prompt; B.cup = { x: P0.x, y: P0.y, held: true };
          for (let i = 1; i <= 12; i++) step(1 / 30, () => { B.cup.x = lerp(P0.x, KH.x + 2, i / 12); B.cup.y = lerp(P0.y, groundY() - 34, i / 12); });
          snap('carrying the coffee ' + lbl());
          giveCoffee({ moved: true });
        } else desk.log('temper: no coffee bubble', !!B);
        for (let i = 0; i < 12; i++) { step(0.3); snap('coffee' + fr() + ' ' + lbl()); }
        sheet('temper', 7);
        // nobody brings coffee: after a while he gets over it by himself
        settle(); step(0.3); blowUp(); step(EM_TL.intro + 0.5); snap('waiting' + fr() + ' ' + lbl()); step(3.5); snap('the coffee bubble' + fr(), 'wide');
        step(EM_WAIT + 0.2); snap('gave up waiting' + fr() + ' ' + lbl()); step(0.6); snap(lbl()); step(1.0); snap(lbl());
        sheet('temper-wait');
      } else if (sc === 'refshot') {
        // clean pictures of him for an image AI: one art pixel to a cell, standing as usual (front, three-quarter, back),
        // on white and enlarged 8 times with no smoothing; also the 1:1 pixels on clear (review/ref-*.png)
        const poses = [['front', stand(0, 0, 0)], ['three-quarter', stand(40, 0, 0)], ['back', stand(180, 0, 0)]];
        const shots = [];
        for (const [nm, p] of poses) {
          p.x = 60; p.y = 90; p.expr = 'rest';
          const its = khalfanItems(p, [0, 0, 0], null, null);
          g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, 200, 120); g.imageSmoothingEnabled = false;
          drawItems(its, [1, 0, 0, 1, 0, 0]);
          g.setTransform(1, 0, 0, 1, 0, 0);
          const d = g.getImageData(0, 0, 200, 120).data;
          let x0 = 200, y0 = 120, x1 = 0, y1 = 0;
          for (let j = 0; j < 120; j++) for (let i = 0; i < 200; i++) if (d[(j * 200 + i) * 4 + 3] > 0) { x0 = Math.min(x0, i); y0 = Math.min(y0, j); x1 = Math.max(x1, i); y1 = Math.max(y1, j); }
          const w = x1 - x0 + 1, h = y1 - y0 + 1, one = document.createElement('canvas');
          one.width = w; one.height = h; one.getContext('2d').drawImage(cv, x0, y0, w, h, 0, 0, w, h);
          desk.reviewSheet('ref-' + nm + '-1x', one.toDataURL('image/png'));
          shots.push([nm, one]);
          desk.log('refshot', nm, w + ' x ' + h + ' pixels');
        }
        const k = 8, pad = 6, W2 = shots.reduce((a2, [, c2]) => a2 + (c2.width + pad * 2) * k, 0), H2 = Math.max(...shots.map(([, c2]) => c2.height)) * k + pad * 2 * k;
        const big = document.createElement('canvas');
        big.width = W2; big.height = H2;
        const bg2 = big.getContext('2d');
        bg2.fillStyle = '#ffffff'; bg2.fillRect(0, 0, W2, H2); bg2.imageSmoothingEnabled = false;
        let ox = 0;
        for (const [nm, c2] of shots) {
          bg2.drawImage(c2, 0, 0, c2.width, c2.height, ox + pad * k, H2 - pad * k - c2.height * k, c2.width * k, c2.height * k);
          const solo = document.createElement('canvas');
          solo.width = (c2.width + pad * 2) * k; solo.height = (c2.height + pad * 2) * k;
          const sg = solo.getContext('2d'); sg.fillStyle = '#ffffff'; sg.fillRect(0, 0, solo.width, solo.height); sg.imageSmoothingEnabled = false;
          sg.drawImage(c2, 0, 0, c2.width, c2.height, pad * k, pad * k, c2.width * k, c2.height * k);
          desk.reviewSheet('ref-' + nm + '-8x', solo.toDataURL('image/png'));
          ox += (c2.width + pad * 2) * k;
        }
        desk.reviewSheet('ref-sheet-8x', big.toDataURL('image/png'));
      } else if (sc === 'ledgefilm') {
        // the rear hang filmed at 30 frames a second on the lifelike Explorer, close up and doubled (crisp pixels):
        // review/film/ledge/0000.jpg..
        if (!window.KhalfanReviewProps) await new Promise((res) => { const el = document.createElement('script'); el.src = 'review-props.js'; el.onload = res; el.onerror = res; document.head.appendChild(el); });
        const kd = kDip(), EXP = { hwnd: 22, title: 'Homework — File Explorer', fav: false, x: 140, y: 330, w: 760, h: 500 };
        settle(); if (window.KhalfanHat) window.KhalfanHat.reset();
        reviewWorld([Object.assign({}, EXP)], []);
        RV.wall = true; RV.windows[0].paint = window.KhalfanReviewProps.explorer(EXP.w, EXP.h, DPR);
        KH.x = 700 * kd; step(0.4);
        const Q = WD.plats.find((P0) => P0.hwnd === 22), hx = 660 * kd;
        const crop = { x: 660 - 320, y: 330 - 160, w: 640, h: 360 };
        const fc = document.createElement('canvas');
        fc.width = Math.round(crop.w * DPR * 2); fc.height = Math.round(crop.h * DPR * 2);
        const fg = fc.getContext('2d'); fg.imageSmoothingEnabled = false;
        let i = 0;
        const frame = () => { fg.drawImage(cv, crop.x * DPR, crop.y * DPR, crop.w * DPR, crop.h * DPR, 0, 0, fc.width, fc.height); desk.reviewFrame('ledge', i++, fc.toDataURL('image/jpeg', 0.92)); };
        AUD.rec = [];                                                   // (its sounds, for its sound track)
        const tS = t;
        startHang(Q, { x: hx, rot: -8, vx: -20, self: false }, t);
        KH.hang.dur = 2; KH.hang.next = 'climb';                       // (a hang as long as they come: it is fitted to the tries)
        KH.blend = null;                                                // (on the edge from the first frame: no setting up to cut)
        const motion = [];                                              // (for checking the motion: his head and shoes, each frame)
        const track = () => {
          const q = R.full(KH.pose), MR = R.rootMatrix(q), r1 = (v) => Math.round(v * 100) / 100;
          const hd = KM.ap(MR, 0, -30), fl = KM.ap(MR, q.flx, q.fly), fr = KM.ap(MR, q.frx, q.fry);
          motion.push([r1(hd[0]), r1(hd[1]), r1(fl[0]), r1(fl[1]), r1(fr[0]), r1(fr[1]), r1(q.rot), KH.mode !== 'hang' ? 0 : KH.hang.climbT != null ? 2 : t - KH.hang.t0 < 0.4 ? 3 : 1]);   // (1: the struggle)
        };
        while (KH.mode === 'hang' && i < 400) { step(1 / 30); frame(); track(); }
        for (let k = 0; k < 30; k++) { step(1 / 30); frame(); track(); }
        desk.log('ledgefilm: frames', i);
        desk.log('MOTION ' + JSON.stringify(motion));
        const ev = AUD.rec; AUD.rec = null;
        desk.log('SOUNDS ' + JSON.stringify(ev.map((e) => [Math.round((e[0] - tS - 1 / 30) * 1000) / 1000, ...e.slice(1)])));
        await filmSound('ledge', ev, tS + 1 / 30, i / 30 + 0.5);
        RV.wall = false; reviewWorld(WINS);
      } else if (sc === 'ledge') {
        // the rear hang on a window's edge (Ahmed's 16-pose sheet): the struggle, then the climb and the turn to us
        reviewWorld(WINS); settle(); step(0.3);
        const Q = WD.plats.find((P0) => P0.hwnd === 22);
        startHang(Q, { x: Q.x0 + 70, rot: 0, vx: 0, self: false }, t);
        KH.hang.dur = 3.25; KH.hang.next = 'climb';
        for (let i = 0; i < 16; i++) { step(0.1); snap('hang ' + (t - KH.hang.t0).toFixed(1) + 's', 'wide'); }
        step(1.6);
        for (let i = 0; i < 40 && KH.mode === 'hang'; i++) {
          step(0.1);
          const Hg = KH.hang;
          snap(Hg && Hg.climbT != null ? 'climb ' + (t - Hg.climbT).toFixed(2) + 's' : 'hang', 'wide');
        }
        step(0.3); snap('stood, ' + KH.mode, 'wide');
        sheet('ledge', 7);
      } else if (sc === 'bubbles') {
        // his speech bubbles in pixels (playroom/js/bubble.js): one popping in, the angry one throbbing, the side tails,
        // and the coffee bubble over him in the power-up
        const keep = S.rageBurns; S.rageBurns = false;
        settle(); step(0.4);
        say(LINES.hello);
        for (const d2 of [0.03, 0.06, 0.06, 0.4]) { step(d2); snap('say +' + Math.round((t - KH.bubble.t0) * 1000) + 'ms', 'wide'); }
        step(2);
        say(LINES.angry2, 2); step(0.3); snap('angry', 'wide'); step(0.06); snap('angry, throbbing', 'wide');
        step(2.5);
        const KB = window.KhalfanBubble, gy = groundY();
        g.setTransform(CELLPX, 0, 0, CELLPX, 0, 0);
        KB.box(g, Math.round(KH.x) + 30, Math.round(gy) - 40, 22, 15, 1, { side: 'left', at: 8 });
        KB.box(g, Math.round(KH.x) - 54, Math.round(gy) - 40, 22, 15, 1, { side: 'right', at: 8 }, KB.ANGRY);
        snap('side tails (drawn by hand)', 'wide');
        blowUp(); step(EM_TL.intro + 4); snap('the coffee bubble', 'wide');
        S.rageBurns = keep;
        sheet('bubbles', 4);
      } else if (sc.startsWith('burnfilm')) {
        // his window burn in each of its looks, filmed one after another on a lifelike Explorer window (review-props.js;
        // never a picture of a real window), 30 frames a second: review/film/<look>/0000.jpg..
        // burnfilm:fire+dust films only those.
        if (!window.KhalfanReviewProps) await new Promise((res) => { const el = document.createElement('script'); el.src = 'review-props.js'; el.onload = res; el.onerror = res; document.head.appendChild(el); });
        const KB = window.KhalfanBurn, looks = sc.includes(':') ? sc.split(':')[1].split('+') : KB.STYLES;
        const kd = kDip(), EXP = { hwnd: 22, title: 'Homework — File Explorer', fav: false, x: 140, y: 330, w: 760, h: 500 };
        const paint = window.KhalfanReviewProps.explorer(EXP.w, EXP.h, DPR), crop = { x: 40, y: 239, w: 1280, h: 720 };
        const fc = document.createElement('canvas');
        fc.width = Math.round(crop.w * DPR); fc.height = Math.round(crop.h * DPR);
        const fg = fc.getContext('2d');
        const frame = (look, n, i) => {
          fg.drawImage(cv, crop.x * DPR, crop.y * DPR, fc.width, fc.height, 0, 0, fc.width, fc.height);
          const lab = `${n + 1}   ${KB.LABELS[look] || look}`, z = DPR;
          fg.font = `600 ${Math.round(20 * z)}px "Segoe UI", sans-serif`; fg.textBaseline = 'middle'; fg.textAlign = 'left';
          const tw = fg.measureText(lab).width;
          fg.fillStyle = 'rgba(12,14,20,.62)'; fg.beginPath(); fg.roundRect(18 * z, 16 * z, tw + 32 * z, 38 * z, 19 * z); fg.fill();
          fg.fillStyle = '#ffffff'; fg.fillText(lab, 34 * z, 35.5 * z);
          desk.reviewFrame(look, i, fc.toDataURL('image/jpeg', 0.93));
        };
        desk.log('burnfilm: dpr', DPR, 'cell', CELLPX, 'looks', looks.join(','));
        for (const [n, look] of looks.entries()) {
          settle(); if (window.KhalfanHat) window.KhalfanHat.reset();
          reviewWorld([Object.assign({}, EXP)], []);
          RV.wall = true; RV.windows[0].paint = paint;
          KH.x = 1130 * kd; step(0.6);
          RV.burned = (h) => { RV.windows = RV.windows.filter((w) => w.hwnd !== h); WD.rects = WD.rects.filter((r) => r.hwnd !== h); };
          S.rageBurnStyle = look;
          blowUp();
          FX.shots.set(22, { img: paint, x: EXP.x, y: EXP.y, w: EXP.w, h: EXP.h });
          step(STRIKE_AT - 0.75);
          let i = 0, after = -1, drawn = '-';
          for (; i < 300; i++) {
            step(1 / 30);
            frame(look, n, i);
            const St = KH.rage && KH.rage.strike;
            if (FX.burn) drawn = FX.burn.style;
            if (St && St.hit && !FX.burn && after < 0) after = i;
            if (after >= 0 && i - after > 12) break;
          }
          desk.log('burnfilm:', look, 'frames', i + 1, 'drawn as', drawn, 'gl', KB.lastError || 'ok');
          RV.burned = null; RV.wall = false; FX.burn = null; FX.shots.clear();
        }
        delete S.rageBurnStyle; reviewWorld(WINS);
      } else if (sc === 'grudge') {
        // the window he burned comes back from the taskbar while he still rages: he strikes it again, and again
        reviewWorld(WINS); settle(); if (window.KhalfanHat) window.KhalfanHat.reset(); KH.x = 640; step(0.4);   // (the desktop as it was)
        const kd = kDip(), fw0 = RV.windows.find((w) => w.hwnd === 22), keep = Object.assign({}, fw0), rect0 = WD.rects.find((r) => r.hwnd === 22);
        const pic = document.createElement('canvas');
        pic.width = Math.round(fw0.w / kd * DPR); pic.height = Math.round(fw0.h / kd * DPR);
        pic.getContext('2d').drawImage(cv, fw0.x / kd * DPR, fw0.y / kd * DPR, pic.width, pic.height, 0, 0, pic.width, pic.height);
        const give = () => FX.shots.set(22, { img: pic, x: keep.x / kd, y: keep.y / kd, w: keep.w / kd, h: keep.h / kd });
        RV.burned = (h) => { RV.windows = RV.windows.filter((w) => w.hwnd !== h); WD.rects = WD.rects.filter((r) => r.hwnd !== h); };
        const lb2 = () => { const E = KH.rage, St = E && E.strike; return St ? `${St.again ? 'again ' : ''}strike +${Math.round((t - St.t0) * 1000)}ms${St.hit ? ' hit' : ''}` : E ? 'f' + E.frame : 'calm'; };
        blowUp(); give();
        step(STRIKE_AT + 0.6); snap('first strike ' + lb2(), 'big');
        step(2.2); snap('burnt, minimized ' + lb2(), 'big');
        for (let round = 1; round <= 2; round++) {
          RV.windows.push(Object.assign({}, keep)); WD.rects.push(Object.assign({}, rect0)); step(0.3);   // you open it again
          snap(`you open it again (${round})`, 'big');
          step(0.4); give();                                              // (live: main takes a fresh picture)
          for (const d2 of [0.25, 0.35, 0.5, 0.8]) { step(d2); snap(lb2() + ' burn ' + (FX.burn ? Math.round((t - FX.burn.t0) * 100) / 100 : '-'), 'big'); }
          step(1.0);
        }
        desk.log('grudge: windows struck', KH.rage && KH.rage.grudge ? [...KH.rage.grudge].join(',') : '-');
        RV.burned = null;
        sheet('grudge', 4);
      } else if (sc === 'everywin') {
        // while he rages every window is his: the folder first, then another window that was open already, then one
        // you open while he is still angry
        const kd = kDip();
        const photos = { hwnd: 44, title: 'Photos', fav: false, x: 120, y: 110, w: 520, h: 300 };
        const notes = { hwnd: 33, title: 'Notes', fav: false, x: 1000, y: 520, w: 600, h: 360 };
        reviewWorld([...WINS, photos]); settle(); if (window.KhalfanHat) window.KhalfanHat.reset(); KH.x = 640; step(0.4);
        const give = (h) => {                                             // (live: main takes the window's picture)
          const w = RV.windows.find((x) => x.hwnd === h); if (!w) return;
          const pic = document.createElement('canvas');
          pic.width = Math.round(w.w / kd * DPR); pic.height = Math.round(w.h / kd * DPR);
          pic.getContext('2d').drawImage(cv, w.x / kd * DPR, w.y / kd * DPR, pic.width, pic.height, 0, 0, pic.width, pic.height);
          FX.shots.set(h, { img: pic, x: w.x / kd, y: w.y / kd, w: w.w / kd, h: w.h / kd });
        };
        const struck = [];
        RV.burned = (h) => { struck.push(h); RV.windows = RV.windows.filter((w) => w.hwnd !== h); WD.rects = WD.rects.filter((r) => r.hwnd !== h); };
        const lb2 = () => { const E = KH.rage, St = E && E.strike; return St ? `${St.again ? 'next ' : ''}strike #${St.tg.hwnd} +${Math.round((t - St.t0) * 1000)}ms${St.hit ? ' hit' : ''}` : E ? 'f' + E.frame : 'calm'; };
        const watch = (sec) => { for (let k = 0; k < Math.round(sec / 0.1); k++) { step(0.1); const St = KH.rage && KH.rage.strike; if (St && !St.hit && !FX.shots.has(St.tg.hwnd)) give(St.tg.hwnd); } };
        blowUp(); give(22);
        watch(STRIKE_AT + 0.6); snap('first strike ' + lb2(), 'big');
        watch(2.4); snap('then the other open window ' + lb2(), 'big');
        watch(2.4); snap('both gone ' + lb2(), 'big');
        reviewWorld([...WINS.filter((w) => !struck.includes(w.hwnd)), notes]); step(0.3);   // (the desktop as main reports it, with the new window)
        snap('you open a new window', 'big');
        watch(1.2); snap('he turns on it ' + lb2(), 'big');
        watch(2.4); snap('the new one burned ' + lb2(), 'big');
        desk.log('everywin: windows struck in order', struck.join(',') || '-', '| still raging', !!KH.rage);
        RV.burned = null;
        sheet('everywin', 3);
      } else if (sc === 'touch') {
        // charged, he would go for the folder; you click the Photos window instead of giving him his coffee: that one
        // burns first
        const kd = kDip();
        const photos = { hwnd: 44, title: 'Photos', fav: false, x: 120, y: 110, w: 520, h: 300 };
        reviewWorld([...WINS, photos]); settle(); if (window.KhalfanHat) window.KhalfanHat.reset(); KH.x = 640; step(0.4);
        const give = (h) => {
          const w = RV.windows.find((x) => x.hwnd === h); if (!w) return;
          const pic = document.createElement('canvas');
          pic.width = Math.round(w.w / kd * DPR); pic.height = Math.round(w.h / kd * DPR);
          pic.getContext('2d').drawImage(cv, w.x / kd * DPR, w.y / kd * DPR, pic.width, pic.height, 0, 0, pic.width, pic.height);
          FX.shots.set(h, { img: pic, x: w.x / kd, y: w.y / kd, w: w.w / kd, h: w.h / kd });
        };
        const struck = [];
        RV.burned = (h) => { struck.push(h); RV.windows = RV.windows.filter((w) => w.hwnd !== h); WD.rects = WD.rects.filter((r) => r.hwnd !== h); };
        const lb2 = () => { const E = KH.rage, St = E && E.strike; return St ? `strike #${St.tg.hwnd} +${Math.round((t - St.t0) * 1000)}ms${St.hit ? ' hit' : ''}` : E ? 'f' + E.frame : 'calm'; };
        const watch = (sec) => { for (let k = 0; k < Math.round(sec / 0.1); k++) { step(0.1); const St = KH.rage && KH.rage.strike; if (St && !St.hit && !FX.shots.has(St.tg.hwnd)) give(St.tg.hwnd); } };
        blowUp(); give(22);
        watch(2.0); snap('charged, about to go for the folder ' + lb2(), 'big');
        applyWorld(Object.assign({}, WD.raw, { fg: { hwnd: 44 } })); give(44);   // you click the Photos window
        snap('you click Photos', 'big');
        watch(STRIKE_AT - 2.0 + 0.6); snap('he burns what you touched ' + lb2(), 'big');
        watch(1.0); snap(lb2() + ' burn ' + (FX.burn ? Math.round((t - FX.burn.t0) * 100) / 100 : '-'), 'big');
        watch(1.6); snap('then the folder ' + lb2(), 'big');
        watch(1.6); snap(lb2(), 'big');
        desk.log('touch: windows struck in order', struck.join(',') || '-');
        RV.burned = null;
        sheet('touch', 3);
      } else if (sc === 'burn') {
        // his ultra rage strikes the folder window: a bolt from his hand, the window burns from the hit and crumbles away
        // (the picture here is the pretend desktop's own window, which then is not drawn; live, main takes the real
        // window's picture and minimizes it)
        reviewWorld(WINS); settle(); if (window.KhalfanHat) window.KhalfanHat.reset(); KH.x = 640; step(0.4);   // (the desktop as it was)
        const kd = kDip(), fw = RV.windows.find((w) => w.hwnd === 22);
        const pic = document.createElement('canvas');
        pic.width = Math.round(fw.w / kd * DPR); pic.height = Math.round(fw.h / kd * DPR);
        pic.getContext('2d').drawImage(cv, fw.x / kd * DPR, fw.y / kd * DPR, pic.width, pic.height, 0, 0, pic.width, pic.height);
        RV.burned = (h) => { RV.windows = RV.windows.filter((w) => w.hwnd !== h); WD.rects = WD.rects.filter((r) => r.hwnd !== h); };
        blowUp();
        FX.shots.set(22, { img: pic, x: fw.x / kd, y: fw.y / kd, w: fw.w / kd, h: fw.h / kd });
        const lb2 = () => { const E = KH.rage, St = E && E.strike; return St ? `strike +${Math.round((t - St.t0) * 1000)}ms${St.hit ? ' hit' : ''}` : E ? 'f' + E.frame : 'calm'; };
        step(STRIKE_AT - 0.05); snap('white form, about to strike', 'big');
        for (const dt2 of [0.15, 0.12, 0.08, 0.1, 0.12, 0.15, 0.2, 0.25, 0.3, 0.35, 0.45, 0.6]) { step(dt2); snap(lb2() + ' burn ' + (FX.burn ? Math.round((t - FX.burn.t0) * 100) / 100 : '-'), 'big'); }
        desk.log('burn: target', KH.rage && KH.rage.target && KH.rage.target.hwnd, 'look', FX.burn ? FX.burn.style : '-', window.KhalfanBurn.lastError || '');
        RV.burned = null;
        sheet('burn', 4);
      } else if (sc === 'hover') {
        // a folder (three of them) carried over his basket: it hovers in the hat's mouth; let go, it falls in from there
        const KHH = window.KhalfanHands;
        const ticking = (sec, each) => step(sec, (tt) => { if (each) each(tt); if (Math.round(tt * 60) % 7 === 0) KHH._tick(); });
        step(0.4);
        KHH.offer(true);
        const gy = groundY(), kd = kDip();
        mouse.x = KH.x + 20; mouse.y = gy - 110;
        ticking(2.4); snap('basket out', 'wide');
        KHH.dragInfo({ kind: 'folder', count: 3 });
        KHH.reach(true, null, 3);
        for (let i = 0; i < 4; i++) { ticking(0.25); snap('folders over the hat', 'wide'); }
        KHH.reach(false); ticking(0.4); snap('carried away again', 'wide');
        KHH.reach(true, 'image', 1); KHH.dragInfo({ kind: 'image', count: 1 }); ticking(0.6); snap('a photo over the hat', 'wide');
        const an = KHH.receive({ x: mouse.x / kd, y: mouse.y / kd, kind: 'image' });
        for (let i = 0; i < 8; i++) { ticking(0.1); snap('let go ' + Math.round((i + 1) * 100) + 'ms', 'wide'); }
        KHH.offer(false);
        desk.log('hover: menu delay', an && an.delay);
        sheet('hover', 7);
      } else if (sc === 'toss') {
        // the job card crumpled: he catches the ball and throws it off the nearer edge of the screen (the ball is drawn
        // here as a stand-in: the real one is a page element, app/handoff.js, with the same flight)
        const KHH = window.KhalfanHands;
        const kd = kDip();
        for (const xAt of [0.7, 0.25]) {
          settle(); if (window.KhalfanHat) window.KhalfanHat.reset(); KH.x = WD.W * xAt; step(0.5);
          const card = [KH.x / kd + 150, (groundY() - 70) / kd];         // the job card beside his head (page pixels)
          const plan = KHH.toss({ x: card[0], y: card[1] });
          let bx = card[0], by = card[1], vx = 0, vy = 0, flying = !plan, u = 0;
          const R0 = 20, dir = plan ? plan.dir : 1;
          const ball = () => {
            const C2 = [CELLPX, 0, 0, CELLPX, -(KH.viewX || 0) * CELLPX, -(KH.viewY || 0) * CELLPX];
            g.setTransform(C2[0], 0, 0, C2[3], C2[4], C2[5]);
            g.fillStyle = '#efe4c8'; g.strokeStyle = '#7a6a50'; g.lineWidth = 0.6;
            const sc = flying ? 7 / R0 : 1 + (7 / R0 - 1) * Math.min(1, u / plan.catchAt);
            g.beginPath(); g.arc(bx * kd, by * kd, R0 * sc * kd, 0, Math.PI * 2); g.fill(); g.stroke();
          };
          for (let i = 0; i < 18; i++) {
            step(1 / 15, () => {
              u += 1 / 60;
              if (!flying) {
                const h = plan.hand();
                if (u < plan.catchAt) { const f = u / plan.catchAt, e = 1 - (1 - f) * (1 - f); bx = card[0] + (h[0] - card[0]) * e; by = card[1] + (h[1] - card[1]) * e - 36 * Math.sin(Math.PI * f); }
                else { bx = h[0]; by = h[1]; }
                if (u >= plan.throwAt) { flying = true; vx = dir * 1550; vy = -1000; }
              } else { vy += 2500 / 60; bx += vx / 60; by += vy / 60; }
            });
            ball();
            snap(`${xAt > 0.5 ? 'right side' : 'left side'} ${Math.round(u * 1000)}ms ${flying ? 'thrown' : u < (plan ? plan.catchAt : 0) ? 'catching' : 'in his hand'}`, 'wide');
          }
          desk.log('toss: plan', !!plan, 'dir', dir, 'ball at', Math.round(bx), Math.round(by));
        }
        sheet('toss', 6);
      } else if (sc === 'think') {
        // the menu open over him: the letter out of the hat, the kumma back on, then he looks up at the
        // paper and thinks it over with you; his eyes follow the cursor across the paper
        const KHH = window.KhalfanHands;
        const ticking = (sec, each) => step(sec, (tt) => { if (each) each(tt); if (Math.round(tt * 60) % 7 === 0) KHH._tick(); });
        const flush = () => new Promise((r) => setTimeout(r, 5));
        const hs = () => { const h = KHH._hat(); return `u${h.u}${h.hold ? ' menu' : ''} ${lbl()}`; };
        step(0.4);
        KHH.offer(true);
        const gy = groundY(), kd = kDip();
        mouse.x = KH.x + 20; mouse.y = gy - 110;
        ticking(2.4); KHH.reach(true); ticking(0.4); snap('basket out ' + hs(), 'wide');
        const an = KHH.receive({ x: mouse.x / kd, y: mouse.y / kd, kind: 'folder' });
        KHH.offer(false); KHH.hold(true);
        const mw = 256, mh = 210;                                        // the menu over his kumma, in page pixels
        KHH.menuAt({ x: KH.x / kd - mw / 2, y: (gy - 66) / kd - mh - 8, w: mw, h: mh });
        mouse.x = KH.x + 300; mouse.y = gy - 300;                         // the cursor off the paper: he looks at the paper itself
        for (let i = 0; i < 10; i++) { ticking(0.2); await flush(); snap((i < 4 ? 'letter out ' : 'hat back on ') + hs(), 'wide'); }
        ticking(0.8); await flush(); snap('thinking ' + hs(), 'wide');
        const R0 = { x: KH.x - mw * kd / 2, y: gy - 66 - (mh + 8) * kd };
        for (const [nm, fx, fy] of [['you point at Make', 0.25, 0.85], ['at the file', 0.3, 0.3], ['at the right', 0.9, 0.5]]) {
          mouse.x = R0.x + mw * kd * fx; mouse.y = R0.y + mh * kd * fy; mouse.moveT = t;
          ticking(0.7, () => { mouse.moveT = t; }); await flush(); snap(nm + ' ' + hs(), 'wide');
        }
        ticking(2.6); await flush(); snap('still thinking ' + hs(), 'wide');
        KHH.hold(false); ticking(0.5); snap('menu closed ' + hs(), 'wide');
        desk.log('think: menu delay', an && an.delay);
        sheet('think', 6);
      } else if (sc === 'hat') {
        // a file carried toward him: the kumma comes off and becomes a basket that grows;
        // over him it lifts, dropped in it dips; held while the menu is open, back on his head before the work move.
        // Then a file that comes near and goes away again, and one picked up mid-way.
        const KHH = window.KhalfanHands;
        const hs = () => { const h = KHH._hat(); return `u${h.u}${h.caught ? ' caught' : ''}${h.hold ? ' menu' : ''}${h.work ? ' work' : ''} ${lbl()}`; };
        const ticking = (sec, each) => step(sec, (tt) => { if (each) each(tt); if (Math.round(tt * 60) % 7 === 0) KHH._tick(); });
        step(0.4); snap('standing ' + hs());
        KHH.offer(true);
        const gy = groundY();
        mouse.x = KH.x - 260; mouse.y = gy - 200;
        for (let i = 0; i < 9; i++) { ticking(0.25, () => { mouse.x += (KH.x + 30 - mouse.x) * 0.05; mouse.y += (gy - 110 - mouse.y) * 0.05; }); snap('carried near ' + hs()); }
        mouse.x = KH.x - 8; mouse.y = gy - 66; KHH.reach(true);
        ticking(0.3); snap('over him ' + hs()); ticking(0.4); snap(hs());
        const kd = kDip();
        const an = KHH.receive({ x: mouse.x / kd, y: mouse.y / kd, kind: 'image' });
        desk.log('hat: the menu opens after', an && an.delay, 'ms');
        for (let i = 0; i < 12; i++) { ticking(0.08); snap((i ? 'in the hat ' : 'dropped in ') + Math.round((i + 1) * 80) + 'ms ' + hs()); }
        KHH.offer(false); KHH.hold(true); ticking(0.8); snap('menu open ' + hs()); ticking(1.7); snap(hs());
        KHH.hold(false); KHH.work('zip.make');
        const flush = () => new Promise((r) => setTimeout(r, 5));        // (hat.js hands its "back on" over on the next task)
        for (let i = 0; i < 5; i++) { ticking(0.22); await flush(); snap('back on, then work ' + hs()); }
        ticking(0.6); snap(hs());
        KHH.done(); ticking(0.8); snap('done ' + hs());
        sheet('hat');
        // came near, went away: after a moment it goes back on; then picked up mid-way: straight back on
        settle(); mouse.in = true; step(0.3);
        KHH.offer(true); mouse.x = KH.x + 40; mouse.y = groundY() - 100;
        ticking(0.9); snap('near ' + hs());
        mouse.x = KH.x + 700; mouse.y = groundY() - 400;
        for (let i = 0; i < 6; i++) { ticking(0.4); snap('went away ' + hs()); }
        mouse.x = KH.x + 40; mouse.y = groundY() - 100; ticking(1.0); snap('near again ' + hs());
        const hp = KM.ap(R.rootMatrix(R.full(KH.pose)), 0, -30);
        mouse.x = hp[0]; mouse.y = hp[1]; grabAt(hp[0], hp[1], false); step(0.2); snap('picked up ' + hs());
        throwHeld(true); for (let i = 0; i < 3; i++) { step(0.4); snap('let go ' + hs()); }
        KHH.offer(false);
        sheet('hat-away');
      }
      } catch (e) {
        desk.log('scenario', sc, 'failed at', t.toFixed(2), e && e.stack || String(e));
        if (sheetFrames.length) sheet(sc + '-FAILED');
      }
    }
    desk.reviewDone();
  }

  boot().catch((e) => { if (desk) { desk.log('boot failed', e && e.stack || String(e)); if (REVIEW) desk.reviewDone(); } console.error(e); });
})();
