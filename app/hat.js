/* Khalfan's hat basket: as a file is carried toward him he takes his kumma off, turns it over and holds it out as a
 * basket that grows, to catch what you hand him. Drawn from a 16-frame sheet;
 * its frames are the pose targets, played on the sharp pixel rig (RULES: soft sheets are pose targets, not frames).
 *
 * The kumma never touches the floor: the basket is always held clear of the ground.
 *
 * One number drives it: the progress u along the 16 frames (0 = kumma on, standing; 1 = the big basket held out).
 * Getting ready runs u forward, putting it back runs u backward from wherever it is, so a change of mind mid-way
 * just turns round. pet.js calls pose() before drawing (arms, hands, face, the kumma's place) and items() after the
 * rig has placed his parts (the upturned kumma replaces the worn one's picture). Legs, position and the head-follow
 * are left alone.
 */
(function () {
  'use strict';
  const R = window.KRig;
  if (!R) return;
  const KM = R.M;
  const clamp = (v, a = 0, b = 1) => (v < a ? a : v > b ? b : v);
  const lerp = (a, b, t) => a + (b - a) * t;
  const ss = (t) => { t = clamp(t); return t * t * (3 - 2 * t); };

  // ---------------------------------------------------------------- the upturned kumma, seen from a little above
  // Rim on top (an open ellipse: the white lip all round, the inside shaded from the lit far wall to the dark bottom),
  // the pattern upside down on the wall: the red line, the zigzag, the dots. Drawn fresh at each whole cell of width, so
  // the pixels stay crisp and it grows smoothly, one cell at a time. Each size also comes as a back half (the far lip
  // and the inside) and a front half (the near lip and the wall), so a file can be drawn going in between them.
  const KEYW = () => R.K.KW * R.K.KSCALE;                                 // the worn kumma's width in cells (size 1)
  const bowlMemo = R.memo(function (key) {
    const IDX = R.IDX;
    const s = key / KEYW();
    const Rw = key / 2;                                                  // half width
    const Hh = wallAt(s), ry = rimAt(s);                                 // the wall's height, the rim's half height
    const half = Math.ceil(Rw) + 2, top = Math.ceil(ry) + 2, bot = Math.ceil(Hh + ry) + 3;
    const spr = new R.Spr(2 * half, top + bot, half, top);
    const W = spr.w, H = spr.h;
    const put = (i, j, ch) => { if (i >= 0 && i < W && j >= 0 && j < H) spr.a[j * W + i] = IDX[ch]; };
    const LIP_B = 1.4, LIP_F = 1.6, LIP_S = 2.2;                          // the lip: behind (its top row becomes the outline), in front, at the sides
    const L0 = Math.max(0.6, Hh * 0.1), L1 = L0 + Math.max(0.8, Hh * 0.12);   // the red line under the lip
    const pot = Hh >= 8.5;
    const Z0 = Math.max(L1 + 2.0, Hh * 0.55), Z1 = Hh - 0.8;            // the zigzag's top and bottom
    const dotD = (L1 + Z0) / 2 + 0.1;                                    // the row of dots between the line and the zigzag
    const arcAt = (x) => { const u = x / Rw; return Math.abs(u) > 1 ? 0 : Math.sqrt(1 - u * u) * ry; };
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
      const x = i - half + 0.5, y = j - top + 0.5;
      const u = x / Rw;
      if (Math.abs(u) > 1) continue;
      const arc = arcAt(x);
      if (y < -arc || y > Hh + arc) continue;                            // outside the basket
      if (y <= arc) {                                                    // looking into it
        const inTop = -(arc - LIP_B), inBot = arc - LIP_F;
        if (Math.abs(x) > Rw - LIP_S || y < inTop || y > inBot) { put(i, j, y > arc - 0.6 ? 'k' : 'K'); continue; }   // the lip, white (its outer edge in front a shade darker)
        const v = (y - inTop) / Math.max(0.01, inBot - inTop);          // 0 at the far lip, 1 at the near lip
        put(i, j, v < 0.5 ? 'C' : v < 0.75 ? 'f' : 'X');                // the far wall's inside a lighter brown, the bottom dark (as in the sheet)
        continue;
      }
      const d = y - arc;                                                 // depth below the rim, down the front wall
      const side = Math.abs(u) > 0.86;
      let ch = side ? 'k' : 'K';
      const red = side ? 'r' : 'R';
      if (d >= L0 && d <= L1) ch = red;                                  // the line under the lip
      const th = Math.asin(clamp(u, -1, 1));                             // the zigzag along the wall: five points across the front
      const ph = ((th / Math.PI + 0.5) * 5 + 0.5) % 1;
      const zy = Z0 + Math.abs(ph * 2 - 1) * (Z1 - Z0);
      if (Math.abs(d - zy) <= (pot ? 0.62 : 0.66)) ch = red;
      put(i, j, ch);
    }
    // the dots: a row under the line (the worn kumma's crosses on the deep pot, small squares on the shallower bowl)
    const nDots = Math.max(7, Math.round(Rw / 3.4));
    const dotTh = Array.from({ length: nDots }, (_, q) => -74 + q * (148 / (nDots - 1)));
    for (const deg of dotTh) {
      const th = deg * Math.PI / 180;
      const x = Rw * Math.sin(th), y = Math.cos(th) * ry + dotD;
      const ci = Math.floor(x + half), cj = Math.floor(y + top);
      const big = Math.abs(th) < 1.05;
      const rows = pot ? (big ? ['.R.', 'RRR', '.R.'] : ['R', 'R']) : (big ? ['RR'] : ['R']);
      rows.forEach((row, yy) => [...row].forEach((c, xx) => { if (c !== '.') put(ci - Math.floor(row.length / 2) + xx, cj - Math.floor(rows.length / 2) + yy, big ? 'R' : 'r'); }));
    }
    // the far lip, all the way round: the outline pass (edge) turns every pixel touching the outside into outline, so in
    // each column the first pixel under that outline is made white (a lip of 1.4 cells would otherwise come and go)
    {
      const on = (i, j) => i >= 0 && i < W && j >= 0 && j < H && spr.a[j * W + i] > 0;
      const border = (i, j) => !(on(i, j - 1) && on(i, j + 1) && on(i - 1, j) && on(i + 1, j));
      const inside = new Set(['C', 'f', 'X'].map((c) => IDX[c]));
      for (let i = 0; i < W; i++) {
        let j = 0;
        while (j < H && !on(i, j)) j++;
        while (j < H && on(i, j) && border(i, j)) j++;
        if (j < H && j - top + 0.5 < 0 && inside.has(spr.a[j * W + i])) spr.a[j * W + i] = IDX.K;
      }
    }
    spr.edge('O');
    // the two halves: the near lip, the wall and the outline under them in front; the far lip and the inside behind
    const back = new R.Spr(W, H, half, top), front = new R.Spr(W, H, half, top);
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
      const v = spr.a[j * W + i];
      if (!v) continue;
      const x = i - half + 0.5, y = j - top + 0.5;
      const isFront = y > 0 && (Math.abs(x) > Rw - LIP_S || y > arcAt(x) - LIP_F - 1e-6);
      (isFront ? front : back).a[j * W + i] = v;
    }
    spr.back = back; spr.front = front; spr.depth = Hh + ry;             // (depth: rim middle to the bottom, in cells)
    return spr;
  });
  const bowl = (s) => bowlMemo(Math.round(clamp(s, 0.5, 2.2) * KEYW()));

  // ---------------------------------------------------------------- what goes in, what comes out
  // the file you hand him, as a little pixel icon of its kind; and the folded letter that shoots out of the hat
  function rowsSpr(rows) {
    const h = rows.length, w = Math.max(...rows.map((r) => r.length));
    const spr = new R.Spr(w, h, w / 2, h / 2);
    rows.forEach((row, j) => [...row].forEach((c, i) => { if (c !== '.' && R.IDX[c] !== undefined) spr.a[j * w + i] = R.IDX[c]; }));
    return spr;
  }
  const PAGE = (band) => ['OOOOOO...', 'ODDDDdO..', 'ODDDDdDO.', 'ODDDDOOOO'].concat(band, ['OOOOOOOOO']);
  const ICONS = {
    file: PAGE(['ODDDDDDdO', 'ODNNNNDdO', 'ODDDDDDdO', 'ODNNNNDdO', 'ODDDDDDdO', 'ODNNNDDdO']),
    text: PAGE(['ODDDDDDdO', 'ODNNNNDdO', 'ODDDDDDdO', 'ODNNNNDdO', 'ODDDDDDdO', 'ODNNNDDdO']),
    image: PAGE(['OZZZZZZdO', 'OZZZZGZdO', 'OZZZZZZdO', 'OZTZZZZdO', 'OTTTZTTdO', 'OTTTTTTdO']),
    pdf: PAGE(['ODDDDDDdO', 'ORRRRRRdO', 'ORDRDRRdO', 'ORRRRRRdO', 'ODNNNNDdO', 'ODNNNDDdO']),
    zip: PAGE(['ODDYDDDdO', 'ODDyDDDdO', 'ODDYDDDdO', 'ODDyDDDdO', 'ODYYYDDdO', 'ODYyYDDdO']),
    video: PAGE(['ODDDDDDdO', 'OUUUUUUdO', 'OUUDUUUdO', 'OUUDDUUdO', 'OUUDUUUdO', 'OUUUUUUdO']),
    audio: PAGE(['ODDDDDDdO', 'ODDDTTDdO', 'ODDDTDTdO', 'ODDDTDDdO', 'ODTTTDDdO', 'ODTTDDDdO']),
    folder: ['.OOOO......', 'OGGGGOOOOOO', 'OGGGGGGGGGO', 'OYYYYYYYYYO', 'OGGGGGGGGGO', 'OGGGGGGGGGO', 'OGGGGGGGGGO', 'OGGGGGGGGGO', 'OyyyyyyyyyO', 'OOOOOOOOOOO'],
  };
  const LETTER = ['OOOOOOOOOOOOO', 'ODdDDDDDDDdDO', 'ODDdDDDDDdDDO', 'ODDDdDDDdDDDO', 'ODDDDdRdDDDDO', 'ODDDDRRRDDDDO', 'ODDDDDRDDDDDO', 'ODDDDDDDDDDDO', 'OOOOOOOOOOOOO'];
  const sprMemo = new Map();
  const iconSpr = (kind) => { const k = ICONS[kind] ? kind : 'file'; if (!sprMemo.has(k)) sprMemo.set(k, rowsSpr(ICONS[k])); return sprMemo.get(k); };
  const letterSpr = () => { if (!sprMemo.has('letter')) sprMemo.set('letter', rowsSpr(LETTER)); return sprMemo.get('letter'); };
  // the beat, in seconds from the drop: it falls in, the hat gulps, the letter shoots out to where the menu opens
  const FALL = 0.5, SINK = 0.32, SHOOT0 = FALL + 0.08, SHOOT = 0.3, GULP = 0.6;   // SINK: the last part of the fall, going in

  // ---------------------------------------------------------------- the 16 frames as keys (body coordinates)
  // hands: [hlx, hly, hrx, hry]; kumma: worn | {free, x, y, rot} | {bowl, x, y, rot, s}; times are progress u (0..1)
  const BASE_HANDS = [-8.4, -4.1, 8.4, -4.1];
  const HIP = [0, -4];                                                   // the rig's hip (rig.js HIP): body coordinates start there
  const POT = [0.72, 9.6, 3.6], PAN = [0.9, 7.0, 3.6];                   // [size, wall, rim]: a pot at his side, a pan in front
  const potPan = (s) => ss((s - POT[0]) / (PAN[0] - POT[0]));
  function wallAt(s) { return lerp(POT[1], PAN[1], potPan(s)); }
  function rimAt(s) { return lerp(POT[2], PAN[2], potPan(s)); }
  const CLEAR = 1.4;                                                     // the basket's bottom this far above the floor, at least
  const HOLD_Y = -CLEAR - PAN[1] - PAN[2];                               // the rim's middle when held out (its far edge at his chin)
  const SIDE_Y = -CLEAR - 0.4 - POT[1] - POT[2];                         // the rim's middle for the pot at his side
  const GRIP = HOLD_Y + 4.6;                                             // hands (body coordinates) at the basket's sides, on the lip
  const sideX = (s) => Math.round(clamp(s, 0.5, 2.2) * KEYW()) / 2;      // the basket's half width at size s (as drawn)
  // z: arms behind his head and the kumma (1), hands in front (zh 2) so they hold its sides
  const KEYS = [
    { u: 0.00, hands: BASE_HANDS, hl: 'rest', hr: 'rest', z: [0, 0], zh: [-1, -1], expr: null, kumma: 'worn' },                         // 1 standing
    { u: 0.08, hands: [-9.5, -6.5, 9.5, -6.5], hl: 'rest', hr: 'rest', z: [0, 0], zh: [-1, -1], expr: 'curious', kumma: 'worn' },      // 2 he sees it, looks up
    { u: 0.19, hands: [-21, -26, 21, -26], hl: 'open', hr: 'open', z: [1, 1], zh: [2, 2], expr: 'grin', kumma: 'worn' },              // 3 hands to the kumma
    { u: 0.26, hands: [-21.5, -27.5, 21.5, -27.5], hl: 'open', hr: 'open', z: [1, 1], zh: [2, 2], expr: 'rest', kumma: 'worn' },      // 4 a good grip
    { u: 0.36, hands: [-22, -33, 22, -33], hl: 'open', hr: 'open', z: [1, 1], zh: [2, 2], expr: 'rest', kumma: { free: 1, x: 0, y: -35, rot: 0 } },    // 5 off it comes: the curls
    { u: 0.46, hands: [-22, -43, 22, -43], hl: 'open', hr: 'open', z: [1, 1], zh: [2, 2], expr: 'grin', kumma: { free: 1, x: 0, y: -45, rot: 0 } },    // 6 up high
    { u: 0.57, hands: [13, -16, 37, -21], hl: 'open', hr: 'open', z: [1, 1], zh: [-1, 2], expr: 'happy', kumma: { bowl: 1, x: 27, y: -22, rot: -32, s: 0.7 } },   // 7 turned over at his side
    { u: 0.65, hands: [11, SIDE_Y + 3.5, 42, SIDE_Y + 4.5], hl: 'open', hr: 'open', z: [1, 1], zh: [-1, 2], expr: 'rest', kumma: { bowl: 1, x: 26, y: SIDE_Y, rot: 0, s: 0.72 } },  // 8 a basket at his side
    { u: 0.75, hands: [-21, GRIP, 21, GRIP], hl: 'open', hr: 'open', z: [1, 1], zh: [2, 2], expr: 'rest', kumma: { bowl: 1, x: 0, y: HOLD_Y, rot: 0, s: 0.92 } },  // 9 held out in front
    { u: 0.83, hands: [-24, GRIP, 24, GRIP], hl: 'open', hr: 'open', z: [1, 1], zh: [2, 2], expr: 'grin', kumma: { bowl: 1, x: 0, y: HOLD_Y, rot: 0, s: 1.0 } },  // 10 it grows
    { u: 0.92, hands: [-28, GRIP, 28, GRIP], hl: 'open', hr: 'open', z: [1, 1], zh: [2, 2], expr: 'rest', kumma: { bowl: 1, x: 0, y: HOLD_Y, rot: 0, s: 1.08 } },  // 11
    { u: 1.00, hands: [-32, GRIP, 32, GRIP], hl: 'open', hr: 'open', z: [1, 1], zh: [2, 2], expr: 'grin', kumma: { bowl: 1, x: 0, y: HOLD_Y, rot: 0, s: 1.15 } },  // 12 the big basket, ready
  ];
  let handsFitted = false;
  function fitHands() {                                                  // hands at the basket's sides, once the rig knows its sizes
    if (handsFitted || !R.K) return;
    for (const k of KEYS) if (k.kumma.bowl && k.u >= 0.75) { k.hands[0] = -(sideX(k.kumma.s) + 1.2); k.hands[2] = sideX(k.kumma.s) + 1.2; }
    handsFitted = true;
  }
  const PREP_S = 1.75;                                    // seconds to get ready, to put it back

  // putting it back takes about a second. How it is shared out between the keys (the first number: from his head to
  // standing): the long reaches and the half turn get more of it, the little shifts less, so nothing whips past
  const BACK_T = [0.045, 0.125, 0.04, 0.1, 0.085, 0.25, 0.1, 0.145, 0.05, 0.05, 0.055];
  function backBy(u, dt) {
    for (let i = KEYS.length - 2; i >= 0 && dt > 1e-9; i--) {
      if (u <= KEYS[i].u) continue;
      const rate = (KEYS[i + 1].u - KEYS[i].u) / BACK_T[i], d = Math.min(dt, (u - KEYS[i].u) / rate);
      u -= d * rate; dt -= d;
      if (dt > 1e-9) u = KEYS[i].u;
    }
    return u < 1e-6 ? 0 : u;
  }
  function keyAt(u) {
    u = clamp(u);
    let i = 0;
    while (i < KEYS.length - 2 && KEYS[i + 1].u <= u) i++;
    const a = KEYS[i], b = KEYS[i + 1];
    return { a, b, w: (u - a.u) / (b.u - a.u || 1) };
  }
  // where the kumma is at progress u: worn, free (side view, turning over), or the basket
  function kummaAt(a, b, w) {
    const e = ss(w);
    const ka = a.kumma, kb = b.kumma;
    if (ka === 'worn' && kb === 'worn') return { worn: 1 };
    if (ka === 'worn') {                                                 // it lifts off with his hands, from the first moment (on: how much it still sits on his head, see items)
      const f = ss(w);
      return w < 0.02 ? { worn: 1 } : { free: 1, x: kb.x, y: lerp(-27, kb.y, f), rot: 0, on: 1 - f };
    }
    if (ka.free && kb.bowl) {                                            // turning it over, out at his side (never across his face)
      // the side view spins half a turn on the way out; upside down it already is the basket, so the basket takes over at
      // the same angle (165 - 180 = -15) and about the kumma's width, then settles into his hand
      if (w < 0.6) { const f = ss(w / 0.6); return { free: 1, x: lerp(ka.x, kb.x, f), y: lerp(ka.y, kb.y - 14, f), rot: lerp(0, 165, f) }; }
      const f = ss((w - 0.6) / 0.4);
      return { bowl: 1, x: kb.x, y: lerp(kb.y - 14, kb.y, f), rot: lerp(-15, kb.rot, f), s: lerp(0.95, kb.s, f) };
    }
    const mode = kb.bowl ? 'bowl' : 'free';
    return { [mode]: 1, x: lerp(ka.x, kb.x, e), y: lerp(ka.y, kb.y, e), rot: lerp(ka.rot, kb.rot, e), s: lerp(ka.s || 1, kb.s || 1, e) };
  }

  // his bare head while the kumma is off: one of his own hairstyle drawings (playroom/js/hair.js), the closest to the
  // full curls of the sheet; registered in the rig's HAIR table once, after the rig has its tables
  const HAIR = 'taper';
  let hairOk = false;
  function hairReady() { if (!hairOk && window.KHair && R.K) { try { window.KHair.init(); } catch (e) { /* the classic curls then */ } hairOk = true; } }

  // where the file, the hat and the letter are at fc seconds after the drop (f: his full pose; wx, wy: the rim's middle)
  function feedFx(f, fc, wx, wy) {
    const F = ST.feed, fx = { token: null, squash: null, letter: null };
    if (fc < FALL) {
      const from = F.from || [wx - 6, wy - 46];
      const g = fc / FALL, cut = 1 - SINK;
      if (g < cut) {                                                     // 1. it flies over: a little hop up, then down to just over the hat, spinning
        const h = g / cut;
        fx.token = { kind: F.kind, x: lerp(from[0], wx, ss(h)), y: lerp(from[1], wy - 7, h * h) - 8 * Math.sin(Math.PI * h) * (1 - h),
          rot: lerp(0, -350, ss(h)), s: 1, a: 1, count: F.count };
      } else {                                                           // 2. it sinks in, between the far lip and the near one, and is gone
        const h = (g - cut) / SINK;
        fx.token = { kind: F.kind, x: wx, y: lerp(wy - 7, wy + 4.5, h * h), rot: lerp(-350, -360, h), s: lerp(1, 0.75, h), a: h > 0.85 ? 1 - (h - 0.85) / 0.15 : 1, count: F.count };
      }
    }
    const c = fc - FALL;                                                 // 2. the hat gulps: squashed, then a springy wobble
    if (c >= 0 && c < GULP) { const am = Math.exp(-7 * c), w = Math.cos(17 * c); fx.squash = [1 + 0.16 * am * w, 1 - 0.3 * am * w]; }
    const g2 = (fc - SHOOT0) / SHOOT;                                    // 3. the letter shoots out, up to where the menu opens
    if (g2 >= 0 && g2 < 1) {
      const e = 1 - Math.pow(1 - g2, 3);
      const [tx, ty] = KM.ap(R.rootMatrix(f), 0, -60);                   // the top of his kumma's place: the menu's tail points there
      fx.letter = { x: lerp(wx, tx, e) + 8 * Math.sin(Math.PI * e), y: lerp(wy - 1, ty, e), rot: 720 * e - 20, s: lerp(0.5, 1.5, e) };
    }
    return fx;
  }

  // ---------------------------------------------------------------- state
  const ST = { u: 0, dir: 0, v: 0, faceT: -9, lastT: 0, holdT: 0, reach: 0, catchT: -9, onReady: null, onDone: null, face: null, feed: null, hoverKind: 'file', hoverCount: 1, hoverAt: null };
  const api = {
    // getting ready (true) or putting it back (false); onDone runs once it is fully back on his head
    want(on, onDone) {
      ST.dir = on ? 1 : -1;
      if (!on && onDone) ST.onDone = onDone;
      if (!on && ST.u <= 0) { ST.dir = 0; const f = ST.onDone; ST.onDone = null; if (f) f(); }
    },
    // straight back on his head, no animation (he was picked up, powered up, or flew off mid-way)
    reset() {
      ST.u = 0; ST.dir = 0; ST.v = 0; ST.reach = 0; ST.reachOn = false; ST.feed = null;
      const f = ST.onDone; ST.onDone = null; if (f) setTimeout(f, 0);
    },
    // the file over him (on), and what it is (kind: image, pdf, zip, folder...; count: how many): it shows in the hat's mouth
    reach(on, kind, count) { ST.reachOn = !!on; if (kind) ST.hoverKind = ICONS[kind] ? kind : 'file'; if (count) ST.hoverCount = count; },
    catchIt(t) { ST.catchT = t; },
    // the file goes into the hat (from: where it was dropped, world cells; kind: image, pdf, zip, folder...): it falls in,
    // the hat gulps, and a folded letter shoots out up to where the menu opens. Returns the milliseconds until the letter
    // gets there (the menu's own paper takes over then), or 0 when there is no basket out yet to catch it.
    feed(t, from, kind, force) {
      if (ST.u < 0.6 && !force) return 0;                                // (force: the review page, which draws by progress)
      if (ST.hoverAt && ST.reach > 0.2) from = ST.hoverAt.slice();       // it was already hovering in the hat's mouth: it falls in from there
      if (!ICONS[kind]) kind = ST.hoverKind;                             // (the drop's own guess loses to what was dragged)
      ST.feed = { t0: t, from: from || null, kind: ICONS[kind] ? kind : 'file', count: ST.hoverCount };
      ST.hoverAt = null;
      ST.reachOn = false;
      return Math.round((SHOOT0 + SHOOT - 0.06) * 1000);
    },
    active() { return ST.u > 0 || ST.dir > 0; },
    busy() { return ST.u > 0 || ST.dir !== 0; },                         // moving: draw every frame (pet.js calm())
    ready() { return ST.u >= 1; },
    progress() { return ST.u; },

    // the pose at time t (seconds), on top of the free pose p; ctx: { mouseX, mouseY, mouseIn } in world cells
    pose(p, t, dt, ctx = {}) {
      const step = clamp(dt || 0, 0, 0.1);
      // which way and how fast (-1..1): from a stop at once, but a change of mind mid-way slows down and turns round
      if (ST.dir) ST.v = ST.u <= 0 || ST.u >= 1 || !ST.v ? ST.dir : clamp(ST.v + ST.dir * step / 0.07, -1, 1);
      if (ST.dir > 0) ST.u = ST.v > 0 ? Math.min(1, ST.u + ST.v * step / PREP_S) : backBy(ST.u, -ST.v * step);
      else if (ST.dir < 0) {
        ST.u = ST.v < 0 ? backBy(ST.u, -ST.v * step) : Math.min(1, ST.u + ST.v * step / PREP_S);
        if (ST.u <= 0) { ST.dir = 0; const f = ST.onDone; ST.onDone = null; if (f) setTimeout(f, 0); }
      }
      ST.reach = lerp(ST.reach, ST.reachOn ? 1 : 0, clamp(step * 8));
      ST.lastT = t;
      if (ST.feed && t - ST.feed.t0 > 3) ST.feed = null;
      if (ST.u <= 0) { ST.feed = null; ST.face = null; return p; }
      const q = api.poseAt(p, ST.u, t, ctx);
      // a face stays a moment before the next one (they used to flash by on the way back); the catch keeps its own timing
      if (ST.face && q.expr !== ST.face && t - ST.faceT < 0.24 && !(ST.feed && t - ST.feed.t0 < 1)) q.expr = ST.face;
      if (q.expr !== ST.face) { ST.face = q.expr; ST.faceT = t; }
      return q;
    },

    // the pose at progress u (also used by the review page); t adds the hold's life (a bob, a face now and then)
    poseAt(p, u, t = 0, ctx = {}) {
      fitHands();
      const { a, b, w } = keyAt(u);
      const e = ss(w), q = Object.assign({}, p);
      // his hands come from wherever they were (mid-cheer, mid-stride), and go back there at the end
      const own = 1 - ss(u / 0.17), P0 = [p.hlx, p.hly, p.hrx, p.hry];
      const H = a.hands.map((v, i) => { const h = lerp(v, b.hands[i], e); return own > 0 && isFinite(P0[i]) ? lerp(h, P0[i], own) : h; });
      const k = kummaAt(a, b, w);
      const held = u >= 1, hw = ss((u - 0.88) / 0.12);                   // (hw: the held basket's own life fades in and out, never on and off)
      // holding the big basket: it breathes, lifts and grows a little when the file is right over him, dips on the catch
      let bob = 0, lift = 0, grow = 0, dip = 0;
      if (hw > 0) {
        bob = -Math.abs(Math.sin(t * 3.1)) * 0.7 * hw;                       // it bobs up (never down onto the floor)
        lift = ST.reach * 0.6 * hw; grow = ST.reach * 0.14 * hw;                   // a little up (his mouth stays clear) and a little bigger
        const c = t - ST.catchT;
        if (c >= 0 && c < 0.5) { dip = Math.sin(c / 0.5 * Math.PI) * 1.0; grow -= Math.sin(c / 0.5 * Math.PI) * 0.08; }
      }
      const dy = bob - lift + dip;
      q.hlx = H[0] - (k.bowl ? grow * 19 : 0); q.hly = H[1] + dy;
      q.hrx = H[2] + (k.bowl ? grow * 19 : 0); q.hry = H[3] + dy;
      q.hl = w < 0.5 ? a.hl : b.hl; q.hr = w < 0.5 ? a.hr : b.hr;
      const kz = w < 0.5 ? a : b;
      q.zl = kz.z[0]; q.zr = kz.z[1]; q.zhl = kz.zh[0]; q.zhr = kz.zh[1];
      q.hla = (p.hla || 0) * own; q.hra = (p.hra || 0) * own;
      const ex = w < 0.5 ? a.expr : b.expr;
      if (ex) q.expr = ex;
      const fc = ST.feed ? t - ST.feed.t0 : -1;                          // seconds since the file was dropped in
      if (held) {                                                        // the faces of the sheet's last row: a smile, a grin, eyes shut with joy
        const f = Math.floor(t / 1.7) % 4;
        q.expr = ST.reach > 0.5 ? 'grin' : ['rest', 'grin', 'rest', 'happy'][f];
        if (ST.reach > 0.5) q.eyes = 'lookup';                           // the file right over him: he looks up at it
      }
      if (fc >= 0 && fc < 1.6 && k.bowl) {                               // the feed: watching it fall in, a gulp of joy, then up at the letter
        q.expr = fc < FALL ? 'grin' : fc < SHOOT0 + 0.12 ? 'happy' : 'yay';
        q.eyes = fc >= SHOOT0 + 0.12 ? 'lookup' : null;
      }
      // he faces you while the kumma is off (every frame of the sheet is front on); his head still turns to the file
      const fw = ss(u / 0.15);
      q.yaw = lerp(p.yaw || 0, 0, fw); q.lean = (p.lean || 0) * (1 - 0.7 * fw);
      q.hatOn = k.on || 0;
      if (k.worn) { q.kfree = null; q.hatBowl = 0; q.hatHair = null; }
      else {
        q.hatHair = HAIR;                                                // his kumma off: a full head of curls, as in the sheet
        hairReady();
        // the kumma goes where his hands are: through the same body sway, lean, hop and bob as the hands
        const f = R.full(q);
        const [wx, wy] = KM.ap(R.mm(R.rootMatrix(f), R.bodyMatrix(f)), k.x - HIP[0], k.y + (k.bowl ? dy : 0) - HIP[1]);
        q.kfree = [wx, wy, k.rot + (f.rot || 0) + (f.lean || 0), 0, 16];
        q.hatBowl = k.bowl ? (k.s + grow) : 0;
        q.hatFx = k.bowl && fc >= 0 ? feedFx(f, fc, wx, wy) : null;
        // the file carried over him, shown on top of his hat: its icon hovers in the hat's mouth, bobbing, until it is let go (then the feed takes it in)
        if (hw > 0 && k.bowl && fc < 0 && ST.reach * hw > 0.04) {
          const side = sideX(k.s) * 0.8;                                 // on the rim beside his face, never over it
          const r = ST.reach * hw, ty = wy - 5.5 - 1.4 * Math.abs(Math.sin(t * 4.2)) - 3 * (1 - r), tx = wx + side + 1.0 * Math.sin(t * 2.3);
          ST.hoverAt = [tx, ty];
          q.hatFx = { token: { kind: ST.hoverKind, x: tx, y: ty, rot: 7 * Math.sin(t * 2.1), s: 0.55 + 0.45 * r, a: Math.min(1, r * 1.6), count: ST.hoverCount }, squash: null, letter: null };
        } else if (fc < 0) ST.hoverAt = null;
      }
      return q;
    },

    // after the rig has placed his parts: the upturned kumma takes the free kumma's place (its back half, anything going
    // in, its front half), and the letter flying out goes over everything
    items(items, p) {
      if (!p || !(p.hatBowl || p.hatOn) || !p.kfree) return items;
      const i = items.findIndex((it) => it.kind === 'kumma');
      if (i < 0) return items;
      if (!p.hatBowl) {                                                  // just off his head, or just about back on: it goes with his head (its turn, its tilt), so it lifts off and lands without a jump
        const hd = items.find((it) => it.kind === 'head'), on = p.hatOn;
        if (!hd || !hd.M) return items;
        const [wx, wy] = KM.ap(hd.M, 0, -13), wa = Math.atan2(hd.M[1], hd.M[0]) * 180 / Math.PI, hy = R.wrap(hd.yaw || 0) * on, kf = p.kfree, K = R.K;
        const tilt = hy >= 0 ? K.KTILT * Math.cos(hy * Math.PI / 180) : K.KTILT + (-K.KL_BACK - K.KTILT) * ss(-hy / K.KL_TURN);   // (the rig's worn tilt for that turn)
        items[i] = Object.assign({}, items[i], { spr: R.kumma(R.pyRound(hy), R.pyRound(tilt)), M: R.mm(KM.T(lerp(kf[0], wx, on), lerp(kf[1], wy, on)), KM.R(lerp(kf[2], wa, on))) });
        return items;
      }
      const kf = p.kfree, b = bowl(p.hatBowl), fx = p.hatFx;
      let M = R.mm(KM.T(kf[0], kf[1]), KM.R(kf[2]));
      if (fx && fx.squash) {                                             // the gulp: squashed from its bottom, then a wobble
        const d = b.depth;
        M = R.mm(M, KM.T(0, d), KM.S(fx.squash[0], fx.squash[1]), KM.T(0, -d));
      }
      const base = items[i];
      items[i] = Object.assign({}, base, { spr: b, M, bowl: true });
      const add = [];
      if (fx && fx.token) {
        const tk = fx.token, n = Math.min(3, tk.count || 1);
        for (let j = n - 1; j >= 1; j--) add.push(Object.assign({}, base, { spr: iconSpr(tk.kind), M: R.mm(KM.T(tk.x + 3 * j, tk.y + 1.5 * j), KM.R(tk.rot + 14 * j), KM.S(tk.s, tk.s)), alpha: tk.a, bowl: false }));   // several: a little stack
        add.push(Object.assign({}, base, { spr: iconSpr(tk.kind), M: R.mm(KM.T(tk.x, tk.y), KM.R(tk.rot), KM.S(tk.s, tk.s)), alpha: tk.a, bowl: false }));
      }
      add.push(Object.assign({}, base, { spr: b.front, M, bowl: true }));
      items.splice(i + 1, 0, ...add);
      if (fx && fx.letter) items.push(Object.assign({}, base, { spr: letterSpr(), M: R.mm(KM.T(fx.letter.x, fx.letter.y), KM.R(fx.letter.rot), KM.S(fx.letter.s, fx.letter.s)), bowl: false }));
      return items;
    },
    bowl,
    KEYS,
    iconSpr, letterSpr,
    FEED: { FALL, SHOOT0, SHOOT, GULP },
  };
  window.KhalfanHat = api;
})();
