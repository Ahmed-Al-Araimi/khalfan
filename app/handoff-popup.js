/* The menu that comes out of Khalfan when you hand him a file, and the small job card after you pick.
 * Main (../handoff.js) sends the file and the tools; this page lays them out, says how big it is, and sends back
 * what you picked. Everything that touches files happens in main, with the tools in actions/.
 *
 * Two looks: "paper" (the default: a crumpled ball pops out of him and opens into a sheet, everything
 * written in ink; picking crumples it back into a ball that flies into him) and "glass" (the frosted Apple-like card).
 */
(function () {
  'use strict';
  const ho = window.ho;
  const $ = (s, r = document) => r.querySelector(s);
  const root = $('#root'), wrap = $('#wrap'), card = $('#card'), pagesEl = $('#pages'), crumpleEl = $('#crumple');
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const M = 22, TAIL = 10, MENU_W = 256, STATUS_W = 252;                // (small, compact paper)
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const frame = () => Promise.race([new Promise((r) => requestAnimationFrame(() => r())), wait(80)]);
  // a file's name: too long, its beginning is cut and its type stays; Arabic and Latin names each run their own way
  function nameHtml(name, more = '') {
    const m = /^(.+?)(\.[A-Za-z0-9]{1,6})$/.exec(String(name || ''));
    return `<span class="nm"><bdi class="nm-a">${esc(m ? m[1] : name)}</bdi><span class="nm-z">${esc((m ? m[2] : '') + more)}</span></span>`;
  }
  const own = (s) => `\u2068${s}\u2069`;                                // a name inside a sentence keeps to itself (right-to-left names)
  const short = (s, n = 64) => (s.length > n ? `${s.slice(0, Math.ceil(n * 0.6))}…${s.slice(-Math.floor(n * 0.4) + 1)}` : s);

  const S = { data: null, files: [], view: 'none', stack: [], flip: false, tailX: 160, job: null, winW: MENU_W + 2 * M, look: 'fold', sound: true, anim: 0, inkGen: 0, gen: 0, flat: true, speed: 1 };
  const paper = () => S.look !== 'glass';                              // both paper looks: ink on paper
  const folded = () => S.look === 'fold';

  // a few more icons for the menu (the rest are the tools', drop-icons.js)
  window.ICONS = window.ICONS || {};
  Object.assign(window.ICONS, {
    search: '<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.2-4.2"/>',
    trash: '<path d="M4.5 7h15M9.5 7V4.8a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1V7M6.5 7l.9 12.2a1.8 1.8 0 0 0 1.8 1.6h5.6a1.8 1.8 0 0 0 1.8-1.6L17.5 7"/><path d="M10 11v6M14 11v6"/>',
    open: '<path d="M14 4h6v6M20 4l-9 9"/><path d="M18 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4"/>',
    pencil: '<path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16z"/><path d="m13.5 6.5 4 4"/>',
  });
  if (!window.icon) window.icon = (n) => `<svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${window.ICONS[n] || ''}</svg>`;
  // on paper every stroke gets a length of 100, so the pen can draw it in
  const drawable = (svg) => svg.replace(/<(path|circle|rect|line|polyline|ellipse)\b/g, '<$1 pathLength="100"');
  const icon = (n, w = 1.9) => { const s = window.icon(n).replace('stroke-width="1.8"', `stroke-width="${paper() ? Math.max(1.7, w - 0.1) : w}"`); return paper() ? drawable(s) : s; };

  // ---------------------------------------------------------------- the pen: shapes that look drawn by hand
  function rng(seed) {
    let s = (seed >>> 0) || 1;
    return () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  }
  const hash = (str) => { let h = 2166136261; for (const ch of String(str)) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; };
  function smooth(pts) {                                                // Catmull-Rom through the points, as cubic curves
    let d = `M${pts[0][0].toFixed(1)} ${pts[0][1].toFixed(1)}`;
    for (let i = 0; i < pts.length - 1; i++) {
      const p0 = pts[i - 1] || pts[i], p1 = pts[i], p2 = pts[i + 1], p3 = pts[i + 2] || p2;
      d += ` C${(p1[0] + (p2[0] - p0[0]) / 6).toFixed(1)} ${(p1[1] + (p2[1] - p0[1]) / 6).toFixed(1)} ${(p2[0] - (p3[0] - p1[0]) / 6).toFixed(1)} ${(p2[1] - (p3[1] - p1[1]) / 6).toFixed(1)} ${p2[0].toFixed(1)} ${p2[1].toFixed(1)}`;
    }
    return d;
  }
  // a circle drawn in one go: it starts anywhere, wobbles, and overshoots where it began
  function ringPath(seed) {
    const R = rng(seed), n = 8, a0 = R() * Math.PI * 2, pts = [];
    for (let i = 0; i <= n + 1; i++) { const a = a0 + (i / n) * Math.PI * 2.12; const r = 25.5 * (0.93 + R() * 0.12); pts.push([29 + Math.cos(a) * r, 29 + Math.sin(a) * r]); }
    return smooth(pts);
  }
  const linePath = (seed, h = 8) => { const R = rng(seed), pts = []; for (let i = 0; i <= 5; i++) pts.push([i * 20 + (i && i < 5 ? (R() - 0.5) * 6 : 0), h / 2 + (R() - 0.5) * h * 0.7]); return smooth(pts); };
  function boxPath(seed) {                                              // four strokes that overshoot at the corners
    const R = rng(seed), j = () => (R() - 0.5) * 3;
    return `M${-2 + j()} ${2 + j()} L${102 + j()} ${1 + j()} M${99 + j()} ${-2 + j()} L${100 + j()} ${38 + j()} M${103 + j()} ${35 + j()} L${-1 + j()} ${36 + j()} M${1 + j()} ${38 + j()} L${0 + j()} ${-1 + j()}`;
  }
  const pen = (cls, vb, d, w = 1.6) => `<svg class="${cls}" viewBox="${vb}" preserveAspectRatio="none" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"><path pathLength="100" d="${d}"/></svg>`;
  const ink = {
    ring: (seed) => `<svg class="ring" viewBox="0 0 58 58" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path pathLength="100" d="${ringPath(seed)}"/></svg>`,
    under: (seed) => pen('ul', '0 0 100 8', linePath(seed), 1.5),
    rule: (seed) => pen('rule', '0 0 100 6', linePath(seed, 6), 1.3),
    sep: (seed) => `<div class="sep">${pen('', '0 0 100 8', linePath(seed), 1.2)}</div>`,
    box: (seed) => pen('box', '0 0 100 36', boxPath(seed), 1.5),
  };
  // the sheet's outline (a rough-edged rectangle) and the ball's (a crumpled blob where he is), with the same points
  // in the same order, so the one turns into the other
  const N = 44;
  function sheetPoly(seed = 7) {
    const R = rng(seed), segs = [[[50, 100], [0, 100], 0.5], [[0, 100], [0, 0], 1.7], [[0, 0], [100, 0], 1], [[100, 0], [100, 100], 1.7], [[100, 100], [50, 100], 0.5]];
    const total = segs.reduce((s, x) => s + x[2], 0);
    const counts = segs.map((x) => Math.max(1, Math.round(N * x[2] / total)));
    counts[counts.length - 1] += N - counts.reduce((a, b) => a + b, 0);
    const pts = [];
    segs.forEach(([a, b], k) => {
      for (let i = 0; i < counts[k]; i++) {
        const t = i / counts[k], x = a[0] + (b[0] - a[0]) * t, y = a[1] + (b[1] - a[1]) * t;
        const corner = i === 0 && k > 0;
        const dx = corner ? 0 : (x === 0 ? R() * 1.6 : x === 100 ? -R() * 1.6 : 0), dy = corner ? 0 : (y === 0 ? R() * 1.6 : y === 100 ? -R() * 1.6 : 0);
        pts.push(`calc(${x.toFixed(2)}% + ${dx.toFixed(1)}px) calc(${y.toFixed(2)}% + ${dy.toFixed(1)}px)`);
      }
    });
    return `polygon(${pts.join(', ')})`;
  }
  function ballPoly(r, seed = 3) {
    const R = rng(seed), ox = S.tailX - M, top = S.flip;
    const pts = [];
    for (let i = 0; i < N; i++) {
      const a = Math.PI / 2 + (i / N) * Math.PI * 2, rr = r * (0.84 + R() * 0.26);
      const x = ox + Math.cos(a) * rr, y = Math.sin(a) * rr + (top ? r + 3 : -(r + 3));
      pts.push(`calc(0% + ${x.toFixed(1)}px) calc(${top ? 0 : 100}% + ${y.toFixed(1)}px)`);
    }
    return `polygon(${pts.join(', ')})`;
  }
  // a crumpled ball in the middle of the card, with as many points as its outline so the one turns into the other:
  // the sheet's 44 (from the bottom middle, round by the left) or the scrap's 30 (along its top, back along its bottom)
  function ballAt(r, cx, cy, seed = 5) {
    const R = rng(seed), pts = [];
    for (let i = 0; i < N; i++) {
      const a = Math.PI / 2 + (i / N) * Math.PI * 2, rr = r * (0.82 + R() * 0.3);
      pts.push(`${(cx + Math.cos(a) * rr).toFixed(1)}px ${(cy + Math.sin(a) * rr).toFixed(1)}px`);
    }
    return `polygon(${pts.join(', ')})`;
  }
  function scrapBall(r, seed = 13) {
    const R = rng(seed), top = [], bottom = [];
    const at = (a) => { const rr = r * (0.82 + R() * 0.3); return `calc(50% + ${(Math.cos(a) * rr).toFixed(1)}px) calc(50% + ${(Math.sin(a) * rr).toFixed(1)}px)`; };
    for (let i = 0; i <= 14; i++) top.push(at(Math.PI + (i / 14) * Math.PI));
    for (let i = 0; i <= 14; i++) bottom.push(at((i / 14) * Math.PI));
    return `polygon(${top.concat(bottom).join(', ')})`;
  }
  function tornPoly(seed = 11) {                                        // the job card: a scrap torn top and bottom
    const R = rng(seed), top = [], bottom = [];
    for (let i = 0; i <= 14; i++) { top.push(`${(i / 14 * 100).toFixed(1)}% ${(R() * 5).toFixed(1)}px`); bottom.push(`${(100 - i / 14 * 100).toFixed(1)}% calc(100% - ${(R() * 5).toFixed(1)}px)`); }
    return `polygon(${top.concat(bottom).join(', ')})`;
  }

  // ---------------------------------------------------------------- the sound of paper (made here, no files)
  let actx = null, noise = null;
  function crinkle(len = 0.42, loud = 1) {
    if (!S.sound) return;
    try {
      actx = actx || new AudioContext();
      if (!noise) { noise = actx.createBuffer(1, actx.sampleRate * 2, actx.sampleRate); const d = noise.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1; }
      const t0 = actx.currentTime + 0.01;
      for (let i = 0; i < 18; i++) {
        const t = t0 + Math.pow(Math.random(), 1.4) * len, dur = 0.012 + Math.random() * 0.045;
        const src = actx.createBufferSource(), bp = actx.createBiquadFilter(), g = actx.createGain();
        src.buffer = noise; bp.type = 'bandpass'; bp.frequency.value = 1600 + Math.random() * 5200; bp.Q.value = 0.7 + Math.random() * 2.2;
        g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime((0.05 + Math.random() * 0.09) * loud, t + 0.004); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
        src.connect(bp).connect(g).connect(actx.destination); src.start(t, Math.random() * 1.5, dur + 0.03);
      }
    } catch (e) { /* no sound, no matter */ }
  }

  // ---------------------------------------------------------------- what the tools are
  const WORDS = {
    'zip.one': 'zip compress archive pack', 'zip.each': 'zip each separately', unzip: 'unzip extract open archive',
    'pdf.smart': 'pdf make convert', 'pdf.each': 'pdf each separate', 'pdf.merge': 'pdf merge combine join one',
    'image.shrink': 'shrink smaller compress reduce resize photo image', 'image.jpg': 'jpg jpeg convert', 'image.png': 'png convert',
    'image.webp': 'webp convert', 'image.1920': '1920 resize hd', 'image.1080': '1080 resize', 'image.clean': 'clean metadata location gps exif privacy',
    'image.square': 'square instagram',
    'path.full': 'path copy location', 'path.quoted': 'quoted path quotes', 'path.name': 'name copy filename',
    'file.rename': 'rename name', 'file.trash': 'delete remove trash bin recycle',
    show: 'show folder explorer reveal find where', open: 'open launch view',
  };
  const SHORT = { 'pdf.smart': 'PDF', 'path.full': 'Copy path', 'zip.one': 'Zip', unzip: 'Unzip', 'image.shrink': 'Shrink', 'pdf.merge': 'Merge', show: 'Show' };
  const QUICK = {
    image: ['image.shrink', 'pdf.smart', 'image.square', 'image.clean'], video: ['zip.one', 'path.full', 'show', 'open'],
    audio: ['zip.one', 'path.full', 'show', 'open'], pdf: ['zip.one', 'path.full', 'show', 'open'],
    office: ['zip.one', 'path.full', 'show', 'open'], markdown: ['pdf.smart', 'zip.one', 'path.full', 'show'],
    html: ['pdf.smart', 'zip.one', 'path.full', 'show'], text: ['pdf.smart', 'zip.one', 'path.full', 'show'],
    archive: ['unzip', 'path.full', 'show', 'zip.one'], folder: ['zip.one', 'path.full', 'show', 'open'],
    other: ['zip.one', 'path.full', 'show', 'open'],
  };
  const tile = (id) => S.data.tiles.find((t) => t.id === id);
  function accepts(rule) {
    if (rule === 'any' || !rule) return true;
    return S.files.some((f) => !f.isDir && rule.includes(f.kind));
  }
  // one runnable thing by id: { id, label, icon | badge, color, accepts, opts }
  function leaf(id) {
    if (id === 'show') return { id, label: 'Show in folder', icon: 'reveal', color: 'sky', accepts: 'any' };
    if (id === 'open') return { id, label: 'Open', icon: 'open', color: 'indigo', accepts: 'any' };
    const op = S.data.ops.find((o) => o.id === id);
    if (op) return { ...op, icon: id === 'file.rename' ? 'pencil' : op.icon };
    for (const t of S.data.tiles) {
      if (t.action === id && !t.subs) return { id, label: t.label, hint: t.hint, icon: t.icon, color: t.color, accepts: t.accepts, parent: t };
      for (const s of t.subs || []) if (s.id === id) return { ...s, color: t.color, accepts: s.accepts || t.accepts, parent: t };
      if (t.action === id) return { id, label: t.label, icon: t.icon, color: t.color, accepts: t.accepts, parent: t };
    }
    return null;
  }
  const glyph = (x, cls = 'sq', seed = 1) => {
    if (paper() && cls === 'sq' && x.badge) return `<div class="sq bullet"><svg class="i" viewBox="0 0 24 24"><path pathLength="100" d="M10.5 12.2c.3-1.6 2.6-1.9 3.2-.5.6 1.3-.9 2.6-2.2 2.1-1-.4-1.3-1-1-1.6" fill="currentColor" stroke="currentColor" stroke-width="1.4"/></svg></div>`;
    return `<div class="${cls}">${cls === 'circle' && paper() ? ink.ring(seed) : ''}${x.badge ? `<span class="badge">${esc(x.badge)}</span>` : icon(x.icon)}</div>`;
  };

  // ---------------------------------------------------------------- sizes: the card's height, the window round it
  function pageNow() { return S.stack[S.stack.length - 1]; }
  // the scrolling list gets all the room there is above (or below) him, and scrolls only past that
  function fitScroll(page) {
    for (const sc of page.querySelectorAll('.scroll')) {
      if (sc.offsetParent === null) continue;
      sc.style.maxHeight = 'none';
      const fixed = page.offsetHeight - sc.offsetHeight;
      sc.style.maxHeight = Math.max(96, (S.room || 640) - 2 * M - TAIL - fixed - 6) + 'px';
    }
  }
  function heightOf(page) { fitScroll(page); return Math.ceil(page.offsetHeight); }
  // (the window itself stays as tall as it may get: main only needs to know where the card is in it; see its placeMenu)
  let wantT = 0;
  function want(h, delay) {                                             // (a newer size cancels a shrink still waiting)
    const H = h + 2 * M + (S.view === 'menu' ? TAIL : 0);
    clearTimeout(wantT);
    if (delay) wantT = setTimeout(() => ho.size(S.winW, H), delay); else ho.size(S.winW, H);
  }
  function setHeight(h, animate = true) {
    const cur = parseFloat(card.style.height) || 0;
    if (!animate) card.style.transition = 'none';
    if (h >= cur) { want(h); card.style.height = h + 'px'; }               // grow the window first, then the card
    else { card.style.height = h + 'px'; want(h, animate ? 360 : 0); }     // shrink the card first, then the window
    if (!animate) { void card.offsetHeight; card.style.transition = ''; }
  }
  function refit() { const p = pageNow(); if (p) setHeight(heightOf(p)); }

  // ---------------------------------------------------------------- pages
  function newPage(cls, html) {
    const p = document.createElement('section');
    p.className = `page ${cls}`;
    p.innerHTML = html;
    return p;
  }
  function inkIn(ms = 1500) {                                          // the ink writes itself in on whatever page is new
    if (!paper()) return;
    root.classList.remove('inking'); void root.offsetWidth; root.classList.add('inking');
    const n = ++S.inkGen;
    setTimeout(() => { if (S.inkGen === n) root.classList.remove('inking'); }, ms);
  }
  function push(page) {
    const cur = pageNow();
    page.classList.add('off-right');
    pagesEl.appendChild(page);
    S.stack.push(page);
    setHeight(heightOf(page));
    requestAnimationFrame(() => requestAnimationFrame(() => { if (cur) cur.classList.add('off-left'); page.classList.remove('off-right'); focusFirst(page); }));
    if (paper()) { crinkle(0.18, 0.5); inkIn(1200); }
  }
  function pop() {
    if (S.stack.length < 2) { ho.close(); return; }
    const cur = S.stack.pop(), prev = pageNow();
    cur.classList.add('off-right'); prev.classList.remove('off-left');
    setHeight(heightOf(prev));
    setTimeout(() => cur.remove(), 400);
    focusFirst(prev);
    if (paper()) crinkle(0.15, 0.4);
  }

  function rowHtml(x, n) {
    const cls = `row c-${x.color}${x.danger ? ' danger' : ''}${x.off ? ' off' : ''}`;
    return `<div class="${cls} st" style="--n:${n}" data-id="${esc(x.id)}" data-key="${esc(x.key || x.id)}">${glyph(x)}<div class="lb">${esc(x.label)}</div>`
      + (x.hint ? `<div class="ht">${esc(x.hint)}</div>` : '')
      + (x.group ? `<svg class="chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">${window.ICONS.chevron || '<path d="M14.5 6 8.5 12l6 6"/>'}</svg>` : '')
      + (paper() ? ink.under(hash(x.key || x.id)) : '') + '</div>';
  }

  // the first page: his question, the file, "tell me", four quick ones, then everything
  const ITEMS = new Map();                                               // data-key -> what a click does
  function homeItems() {
    const out = { make: [], file: [], danger: [] };
    for (const t of S.data.tiles) {
      if (t.id === 'path' || !accepts(t.accepts)) continue;
      if (t.id === 'pdf' && S.files.length === 1 && S.files[0].kind === 'pdf') continue;   // (one PDF is a PDF already)
      out.make.push({ key: 'tile:' + t.id, id: t.id, label: t.label, hint: t.hint, icon: t.icon, color: t.color, group: !!t.subs, tile: t });
    }
    const many = S.files.length > 1;
    out.file.push({ key: 'file.rename', id: 'file.rename', label: many ? 'Rename all…' : 'Rename…', icon: 'pencil', color: 'slate' });
    out.file.push({ key: 'tile:path', id: 'path', label: many ? 'Copy paths' : 'Copy path', icon: 'link', color: 'slate', group: true, tile: tile('path') });
    out.file.push({ key: 'show', id: 'show', label: 'Show in folder', icon: 'reveal', color: 'sky' });
    out.file.push({ key: 'open', id: 'open', label: many ? 'Open them' : 'Open', icon: 'open', color: 'indigo' });
    out.danger.push({ key: 'file.trash', id: 'file.trash', label: 'Move to Recycle Bin', icon: 'trash', color: 'red', danger: true });
    return out;
  }
  function kindWord(f) {
    const w = { image: 'image', video: 'video', audio: 'sound', pdf: 'PDF', office: 'document', markdown: 'Markdown', html: 'web page', text: 'text', archive: 'archive', folder: 'folder' }[f.kind] || 'file';
    if (f.isDir) return 'Folder';
    return f.ext && f.kind !== 'pdf' ? `${f.ext.toUpperCase()} ${w}` : w[0].toUpperCase() + w.slice(1);
  }
  function human(b) { if (!b) return ''; const u = ['B', 'KB', 'MB', 'GB']; let i = 0, n = b; while (n >= 1024 && i < 3) { n /= 1024; i++; } return `${n >= 100 || i === 0 ? Math.round(n) : n.toFixed(1)} ${u[i]}`; }
  function quickFor() {
    const kinds = [...new Set(S.files.map((f) => (f.isDir ? 'folder' : f.kind)))];
    let ids = kinds.length === 1 ? (QUICK[kinds[0]] || QUICK.other).slice() : ['zip.one', 'path.full', 'show', 'open'];
    if (kinds.length === 1 && kinds[0] === 'pdf' && S.files.length > 1) ids = ['pdf.merge', 'zip.one', 'path.full', 'show'];
    if (kinds.length > 1 && S.files.every((f) => ['image', 'pdf', 'markdown', 'html', 'text'].includes(f.kind))) ids = ['pdf.smart', 'zip.one', 'path.full', 'show'];
    return ids.map(leaf).filter((x) => x && accepts(x.accepts)).slice(0, 4);
  }

  // a tool's options as little chips (Image: JPG, PNG, WebP...), shown when you click the tool
  function chipsHtml(x) {
    const t = x.tile;
    if (!t) return '';
    let list = [];
    list = (t.subs || []).filter((sb) => accepts(sb.accepts || t.accepts)).map((sb) => ({ key: 'chip:' + sb.id, id: sb.id, label: sb.label, hint: sb.hint }));
    if (list.length < 2) return '';
    return `<div class="chips" data-for="${esc(x.key)}">${list.map((c, i) => {
      ITEMS.set(c.key, c);
      return `<div class="chip" style="--n:${i};--r:${((hash(c.key) % 7) - 3) * 0.7}deg" data-key="${esc(c.key)}" title="${esc(c.hint || '')}">${esc(c.label)}</div>`;
    }).join('')}</div>`;
  }

  // The first page, compact: his
  // question, the file, "tell me", the quick four with a pencil line under them saying what the one under the cursor
  // does, then three ink tabs (Make, File, the bin) whose drawers open when you click them (a second click closes);
  // a tool with options shows them as chips when you click it.
  // Nothing opens or closes on hover (faster and more stable): every open was a window resize under the mouse, and the resize set off
  // more hovers. Now the paper changes size only when you click, at once, once.
  const HINT0 = 'or click a tab for the rest';
  function buildHome() {
    ITEMS.clear();
    const f = S.files[0], many = S.files.length > 1;
    const total = S.files.reduce((sum, x) => sum + (x.size || 0), 0);
    const KIND_ICON = { image: 'image', video: 'video', audio: 'audio', pdf: 'pdf', office: 'filetext', markdown: 'filetext', html: 'filetext', text: 'filetext', archive: 'zip', folder: 'folder' };
    const thumb = S.data.thumb ? `<img class="${/^data:image\/png/.test(S.data.thumb) && !/^(image|video)$/.test(f.kind) ? 'icon' : ''}" src="${S.data.thumb}" alt="">` : icon(KIND_ICON[f.isDir ? 'folder' : f.kind] || 'file');
    const quick = quickFor();
    const items = homeItems();
    const rowsOf = (list) => { let k = 0; return list.map((x) => { ITEMS.set(x.key, x); return rowHtml(x, k++) + (x.group ? chipsHtml(x) : ''); }).join(''); };   // (each drawer counts its own rows, for the ink)
    const TABS = [['make', 'Make', items.make], ['file', 'File', items.file], ['bin', '', items.danger]].filter((tb) => tb[2].length);
    const down = '<svg class="chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path pathLength="100" d="m6.5 9.5 5.5 5.5 5.5-5.5"/></svg>';
    const where = '';                                                   // (its folder is in the tooltip: nothing grows on hover)
    const tip = esc(many ? S.files.map((x) => x.name).join('\n') : f.dir ? `${f.name}\nin ${f.dir}` : f.name);
    const html = `
      <div class="ask st" style="--n:0"><img class="face" src="../khalfan.png" alt=""><div class="q">${esc(S.data.question)}</div></div>
      <div class="file st" style="--n:1" title="${tip}"><div class="thumb">${thumb}${many ? `<span class="count">${S.files.length}</span>` : ''}</div>
        <div class="fmeta"><div class="fname">${many ? esc(`${S.files.length} items`) : nameHtml(f.name)}</div>
        <div class="fsub">${esc(many ? `${own(short(f.name, 26))} and ${S.files.length - 1} more${total ? ` · ${human(total)}` : ''}` : [kindWord(f), human(f.size)].filter(Boolean).join(' · '))}</div>${where}</div></div>
      <div class="search st" style="--n:2">${icon('search', 2.1)}<input id="q" type="text" dir="auto" spellcheck="false" autocomplete="off" placeholder="Tell me: zip, pdf, rename…">${paper() ? ink.rule(91) : ''}</div>
      <div class="quick st" style="--n:3">${quick.map((x, i) => { ITEMS.set('q:' + x.id, x); return `<div class="qbtn c-${x.color}" data-key="q:${esc(x.id)}">${glyph(x, 'circle', hash(x.id) + i)}<div class="ql">${esc(SHORT[x.id] || x.label)}</div></div>`; }).join('')}</div>
      <div class="qhint st" style="--n:4"><span>${HINT0}</span></div>
      <div class="tray st" style="--n:5">
        <div class="tabs">${TABS.map(([k, label]) => `<div class="tab${k === 'bin' ? ' bin' : ''}" data-tab="${k}" title="${k === 'bin' ? 'Move to Recycle Bin' : ''}">${k === 'bin' ? icon('trash', 2) : `<span>${label}</span>${down}`}${paper() ? ink.under(hash('tab:' + k)) : ''}</div>`).join('')}</div>
        <div class="scroll list drawer">${TABS.map(([k, , list]) => `<div class="dpane c-${k}" data-tab="${k}">${rowsOf(list)}</div>`).join('')}</div>
      </div>`;
    const page = newPage('home', html);
    const input = $('#q', page);
    input.addEventListener('input', () => search(input.value));
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); const first = page.querySelector('.results .row.kfocus') || page.querySelector('.results .row'); if (first) activate(first); }
      if (e.key === 'Escape') { e.preventDefault(); if (input.value) { input.value = ''; search(''); } else ho.close(); }
      if (e.key === 'ArrowDown' || (e.key === 'Tab' && !e.shiftKey)) { e.preventDefault(); moveFocus(1); }
      if (e.key === 'ArrowUp' || (e.key === 'Tab' && e.shiftKey)) { e.preventDefault(); moveFocus(-1); }
    });

    // clicks: a tab opens its drawer (clicked again: closes it), a tool with options shows its chips; hovering a quick
    // one only says what it does, on the one fixed line under them
    const tray = $('.tray', page), hint = $('.qhint span', page);
    const openTab = (k, toggle) => {
      if (tray.dataset.open === k) { if (toggle) shutTabs(); return; }
      tray.dataset.open = k;
      tray.querySelectorAll('.tab').forEach((tb) => tb.classList.toggle('on', tb.dataset.tab === k));
      tray.querySelectorAll('.dpane').forEach((pn) => pn.classList.toggle('show', pn.dataset.tab === k));
      tray.querySelectorAll('.chips.show').forEach((c) => c.classList.remove('show'));
      tray.querySelectorAll('.confirm').forEach((c) => c.remove());
      if (paper()) crinkle(0.12, 0.3);
      refit();
    };
    const shutTabs = () => {
      if (!tray.dataset.open) return;
      delete tray.dataset.open;
      tray.querySelectorAll('.tab.on, .dpane.show, .chips.show').forEach((el) => el.classList.remove('on', 'show'));
      tray.querySelectorAll('.confirm').forEach((c) => c.remove());
      refit();
    };
    // a tool's chips, or (toggle, a second click) closed again; returns false when it has none
    const showChips = (row, toggle) => {
      const nx = row && row.nextElementSibling;
      const ch = nx && nx.classList.contains('chips') ? nx : null;
      if (!ch) return false;
      const cur = tray.querySelector('.chips.show');
      if (cur === ch) { if (toggle) { ch.classList.remove('show'); refit(); } return true; }
      if (cur) cur.classList.remove('show');
      ch.classList.add('show'); if (paper()) crinkle(0.08, 0.2);
      refit();
      return true;
    };
    const quickEl = $('.quick', page);
    quickEl.addEventListener('mouseover', (e) => {
      const qb = e.target.closest('.qbtn'); if (!qb) return;
      const x = ITEMS.get(qb.dataset.key);
      if (!x) return;
      const name = x.parent && x.parent.label !== x.label ? `${x.parent.label}: ${x.label}` : x.label;
      hint.textContent = name + (x.hint ? ` · ${x.hint}` : '');
      hint.parentElement.classList.add('on');
    });
    quickEl.addEventListener('mouseleave', () => { hint.textContent = HINT0; hint.parentElement.classList.remove('on'); });
    page.__openTab = openTab; page.__shutTabs = shutTabs; page.__showChips = showChips;
    return page;
  }

  // "tell me": the tools that match what you type; "rename new name" renames straight away
  function search(q) {
    const page = S.stack[0];
    const list = $('.tray', page), quick = $('.quick', page), qh = $('.qhint', page);
    let res = $('.results', page);
    q = q.trim().toLowerCase();
    if (!q) { if (res) res.remove(); list.style.display = ''; quick.style.display = ''; qh.style.display = ''; refit(); return; }
    list.style.display = 'none'; quick.style.display = 'none'; qh.style.display = 'none';
    if (!res) { res = document.createElement('div'); res.className = 'scroll results'; list.after(res); }
    const out = [];
    const m = /^rename\s+(.+)$/.exec(q);
    if (m) {
      const raw = $('#q', page).value.trim().replace(/^rename\s+/i, '');
      out.push({ key: 'rename-to', id: 'file.rename', label: `Rename to “${own(raw)}”`, icon: 'pencil', color: 'slate', opts: { name: raw }, direct: true });
    }
    const ids = new Set();
    for (const t of S.data.tiles) { if (!t.subs) ids.add(t.action); for (const s of t.subs || []) ids.add(s.id); }
    ['file.rename', 'file.trash', 'show', 'open'].forEach((x) => ids.add(x));
    const scored = [];
    for (const id of ids) {
      const x = leaf(id);
      if (!x || !accepts(x.accepts)) continue;
      const label = (x.parent && x.parent.label !== x.label ? `${x.parent.label} ${x.label}` : x.label).toLowerCase();
      const words = `${label} ${WORDS[id] || ''}`;
      let sc = 0;
      for (const part of q.split(/\s+/)) {
        if (label.startsWith(part)) sc += 3; else if (words.split(/\s+/).some((w) => w.startsWith(part))) sc += 2; else if (words.includes(part)) sc += 1; else { sc = 0; break; }
      }
      if (sc) scored.push([sc, { key: 's:' + id, ...x, hint: x.parent && x.parent.label !== x.label ? x.parent.label : x.hint, danger: id === 'file.trash' }]);
    }
    scored.sort((a, b) => b[0] - a[0]);
    for (const [, x] of scored.slice(0, 7)) out.push(x);
    res.innerHTML = out.length ? out.map((x, i) => { ITEMS.set(x.key, x); return rowHtml(x, i); }).join('') : `<div class="empty">Nothing for “${esc(own(q))}”. Try zip, pdf, shrink, rename.</div>`;
    const first = $('.row', res); if (first) first.classList.add('kfocus');   // (what Enter will do)
    refit();
  }

  function subPage(title, entries) {
    const html = `<div class="bar st" style="--n:0"><div class="back">${icon('back', 2.2)}<span>Back</span></div><div class="title">${esc(title)}</div></div>`
      + `<div class="scroll">${entries.map((x, i) => { ITEMS.set(x.key, x); return rowHtml(x, i + 1); }).join('')}</div>`;
    const p = newPage('sub', html);
    $('.back', p).addEventListener('click', pop);
    return p;
  }
  function openGroup(t) {
    const entries = (t.subs || []).map((s) => ({ key: 'sub:' + s.id, id: s.id, label: s.label, hint: s.hint, icon: s.icon, badge: s.badge, color: t.color, accepts: s.accepts || t.accepts }))
      .filter((x) => accepts(x.accepts));
    push(subPage(t.label, entries));
  }

  const btn = (cls, attr, label, seed) => `<div class="btn${cls ? ' ' + cls : ''}" ${attr}>${paper() ? ink.box(seed) : ''}${label}</div>`;
  // rename: the name to edit, with the name part selected (not the extension), like Explorer and Finder
  function renamePage() {
    const f = S.files[0], many = S.files.length > 1;
    const dot = f.isDir ? -1 : f.name.lastIndexOf('.');
    const stem = many ? '' : dot > 0 ? f.name.slice(0, dot) : f.name;
    const html = `<div class="bar st" style="--n:0"><div class="back">${icon('back', 2.2)}<span>Back</span></div><div class="title">${many ? `Rename ${S.files.length} items` : 'Rename'}</div></div>
      <div class="rename st" style="--n:1"><div class="fieldwrap"><input class="field" id="rn" type="text" dir="auto" spellcheck="false" value="${esc(many ? '' : f.name)}" placeholder="${many ? 'New name' : ''}">${paper() ? ink.rule(17) : ''}</div>
      <div class="note" id="rnote">${many ? 'They become “Name 1”, “Name 2”… in name order, each keeping its own type.' : 'Leave the extension off to keep the type.'}</div>
      <div class="btns">${btn('', 'id="rcancel"', 'Cancel', 31)}${btn('primary', 'id="rgo"', 'Rename', 37)}</div></div>`;
    const p = newPage('sub', html);
    const input = $('#rn', p), note = $('#rnote', p);
    const go = () => {
      const v = input.value.trim();
      if (!v) { note.textContent = 'Type a name first.'; note.className = 'note err'; return; }
      if (/[<>:"/\\|?*]/.test(v)) { note.textContent = 'A name cannot contain < > : " / \\ | ? *'; note.className = 'note err'; return; }
      if (!many && v === f.name) { ho.close(); return; }
      ho.run('file.rename', { name: v });
    };
    $('.back', p).addEventListener('click', pop);
    $('#rcancel', p).addEventListener('click', pop);
    $('#rgo', p).addEventListener('click', go);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } if (e.key === 'Escape') { e.preventDefault(); pop(); } if (e.key === 'Tab') e.preventDefault(); });
    push(p);
    setTimeout(() => { input.focus(); input.setSelectionRange(0, stem.length); }, 60);
  }

  // delete: asked once more, in place
  function confirmTrash(row) {
    const page = pageNow();
    const old = $('.confirm', page);
    if (old) { old.remove(); refit(); return; }
    const many = S.files.length > 1;
    const box = document.createElement('div');
    box.className = 'confirm st';
    box.innerHTML = `<div class="ct">Move ${many ? `<b>${S.files.length} items</b>` : `<b><bdi>${esc(short(S.files[0].name))}</bdi></b>`} to the Recycle Bin? You can restore ${many ? 'them' : 'it'} from there.</div>
      <div class="btns">${btn('', 'data-c="no"', 'Cancel', 41)}${btn('red', 'data-c="yes"', paper() ? 'Yes, move it' : 'Move to Recycle Bin', 43)}</div>`;
    row.after(box);
    if (row.classList.contains('kfocus')) { row.classList.remove('kfocus'); $('[data-c="no"]', box).classList.add('kfocus'); }   // (by keyboard: Cancel first, the arrow to Yes)
    box.addEventListener('click', (e) => {
      const c = e.target.closest('[data-c]'); if (!c) return;
      if (c.dataset.c === 'yes') ho.run('file.trash', {}); else { box.remove(); refit(); }
    });
    refit();
    inkIn(900);
    setTimeout(() => box.scrollIntoView({ block: 'nearest', behavior: 'smooth' }), 50);
  }

  // a click (or Enter) on a row or a quick button
  function activate(el) {
    if (el.classList.contains('tab')) {                                // a tab clicked (or Enter on it): its drawer, the first row in it
      const pg = pageNow();
      if (pg.__openTab) { pg.__openTab(el.dataset.tab, true); setTimeout(() => { const r = pg.querySelector(`.dpane[data-tab="${el.dataset.tab}"] .row`); if (r && el.classList.contains('kfocus')) { el.classList.remove('kfocus'); r.classList.add('kfocus'); } }, 60); }
      return;
    }
    if (el.classList.contains('btn')) { el.click(); return; }          // Cancel, Yes, move it
    const x = ITEMS.get(el.dataset.key);
    if (!x || el.classList.contains('off')) return;
    if (x.group && x.tile) { const pg = pageNow(); if (el.closest('.dpane') && pg.__showChips && pg.__showChips(el, true)) return; return openGroup(x.tile); }
    if (x.id === 'file.rename' && !x.direct) return renamePage();
    if (x.id === 'file.trash') return confirmTrash(el);
    el.animate([{ transform: 'scale(1)' }, { transform: 'scale(.97)' }, { transform: 'scale(1)' }], { duration: 180 });
    ho.run(x.id, x.opts || {});
  }
  pagesEl.addEventListener('click', (e) => {
    const el = e.target.closest('.row, .qbtn, .chip, .tab');
    if (el && S.view === 'menu') activate(el);
  });

  // ---------------------------------------------------------------- the keyboard
  function focusables(page) { return [...(page || pageNow()).querySelectorAll('.qbtn, .tab, .row:not(.off), .chips.show .chip, .confirm .btn')].filter((el) => el.offsetParent !== null); }
  function focusFirst(page) { focusables(page).forEach((el) => el.classList.remove('kfocus')); }
  function moveFocus(d) {
    const list = focusables();
    if (!list.length) return;
    let i = list.findIndex((el) => el.classList.contains('kfocus'));
    list.forEach((el) => el.classList.remove('kfocus'));
    i = i < 0 ? (d > 0 ? 0 : list.length - 1) : (i + d + list.length) % list.length;
    list[i].classList.add('kfocus');
    list[i].scrollIntoView({ block: 'nearest' });
    if (document.activeElement && document.activeElement.id === 'q') document.activeElement.blur();
  }
  document.addEventListener('keydown', (e) => {
    if (S.view !== 'menu') return;
    const inField = e.target && e.target.tagName === 'INPUT';
    if (inField) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowRight' || (e.key === 'Tab' && !e.shiftKey)) { e.preventDefault(); moveFocus(1); }
    else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft' || e.key === 'Tab') { e.preventDefault(); moveFocus(-1); }
    else if (e.key === 'Enter') { const f = pageNow().querySelector('.kfocus'); if (f) { e.preventDefault(); activate(f); } }
    else if (e.key === 'Escape' || (e.key === 'Backspace' && S.stack.length > 1)) { e.preventDefault(); pop(); }
    else if ((e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey || e.key === 'Backspace') && S.stack.length === 1) { const q = $('#q', S.stack[0]); if (q) { q.focus(); } }   // (you type: it goes into "tell me")
  });
  // You are quicker than the paper: a click or a key while it unfolds lays it flat at once. (And until it lies flat a
  // click only does that: the tools are there already, unseen, and a click on the letter used to pick one of them.)
  function openNow() {
    if (S.view !== 'menu' || S.flat) return;
    ++S.anim; S.opened = true; S.flat = true;
    resetPaper();
    root.classList.remove('stamping'); root.classList.add('open'); wrap.style.opacity = 1;
    if (S.look === 'crumple') card.style.clipPath = sheetPoly();
    inkIn(500);
    const q = $('#q'); if (q) q.focus({ preventScroll: true });
  }
  let swallow = false;
  for (const type of ['pointerdown', 'mousedown', 'click']) {
    document.addEventListener(type, (e) => {
      if (type === 'pointerdown') swallow = S.view === 'menu' && !S.flat;
      if (!swallow) return;
      e.stopPropagation(); e.preventDefault();
      if (type === 'pointerdown') openNow();
      if (type === 'click') swallow = false;
    }, true);
  }
  document.addEventListener('keydown', (e) => { if (S.view === 'menu' && !S.flat && !/^(Escape|Shift|Control|Alt|Meta)$/.test(e.key)) openNow(); }, true);
  // a click on the empty margin round the card: you meant "never mind"
  root.addEventListener('mousedown', (e) => { if (!card.contains(e.target)) ho.close(); });

  // ---------------------------------------------------------------- paper, folded: a sealed letter he tosses up, opening in five folds
  // The sheet is folded like a letter: the two doors (outer quarters) folded in over the middle, the top and bottom
  // thirds folded over the middle third, then the packet folded once more in half and sealed with his wax seal.
  // He tosses it up out of his kumma (or, with the hat basket out, it shoots up out of the hat: his page draws that part
  // and this one takes over where it ends); it spins up and floats, shivers as if something wants out, the seal pops off
  // like a cork, and it opens: the half fold, the bottom flap, the top flap, the left door, the right door, each with a
  // little flutter as it lands. Only blank paper turns
  // (a dozen panels, on the GPU); the real page takes over when the sheet lies flat, and the ink writes itself in.
  const foldEl = document.createElement('div');
  foldEl.className = 'fold';
  wrap.appendChild(foldEl);
  const Z = (deg, axis, z) => `rotate${axis}(${deg}deg) translateZ(${z}px)`;
  const DOOR_L = Z(180, 'Y', -0.3), DOOR_R = Z(-180, 'Y', -0.3), TOP_DOWN = Z(-180, 'X', -0.6), BOT_UP = Z(180, 'X', -1), HALF = Z(-180, 'Y', -0.4);
  // a flap opening with a flutter: it swings past flat a few degrees and settles
  const flutter = (axis, from, sign, z) => [
    { transform: Z(from, axis, z), offset: 0 },
    { transform: Z(sign * 7, axis, 0), offset: 0.78 },
    { transform: Z(sign * -2, axis, 0), offset: 0.9 },
    { transform: Z(0, axis, 0), offset: 1 },
  ];
  let FOLD = null;
  function buildFold() {
    const W = card.offsetWidth, H = card.offsetHeight;
    const q = Math.round(W / 4), t = Math.round(H / 3), cw = W - 2 * q, mid = Math.round(W / 2);
    Object.assign(foldEl.style, { left: card.offsetLeft + 'px', top: card.offsetTop + 'px', width: W + 'px', height: H + 'px' });
    const pane = (cls, x, w, h, bx, by, extra = '') => `<div class="pane ${cls}" style="left:${x}px;top:0;width:${w}px;height:${h}px;background-size:${W}px ${H}px;background-position:${-bx}px ${-by}px;${extra}"><div class="bk"></div><div class="sh"></div></div>`;
    const row = (cls, y, h) => `<div class="row ${cls}" style="left:0;top:${y}px;width:${W}px;height:${h}px">${pane('c', q, cw, h, q, y)}${pane('dl', 0, q, h, 0, y)}${pane('dr', W - q, q, h, W - q, y)}</div>`;
    // the packet (before its half fold opens): what you see is the back of the bottom flap, folded in half
    const packet = `<div class="packet" style="left:${q}px;top:${t}px;width:${cw}px;height:${t}px">`
      + `<div class="pane backside pl" style="left:0;top:0;width:${mid - q}px;height:${t}px"><div class="sh"></div></div>`
      + `<div class="pane backside pr" style="left:${mid - q}px;top:0;width:${W - q - mid}px;height:${t}px;transform-origin:0 50%"><div class="sh"></div></div>`
      + `<div class="seal" style="left:${Math.round((mid - q) / 2)}px;top:${Math.round(t / 2)}px"><img src="../khalfan.png" alt=""></div></div>`;
    foldEl.innerHTML = `<div class="ground"></div><div class="sheet3d">${row('mid', t, t)}${row('top', 0, t)}${row('bot', 2 * t, H - 2 * t)}${packet}</div>`;
    const F = {
      W, H, q, t,
      sheet: $('.sheet3d', foldEl), ground: $('.ground', foldEl),
      rows: [...foldEl.querySelectorAll('.row')], top: $('.row.top', foldEl), bot: $('.row.bot', foldEl),
      dl: [...foldEl.querySelectorAll('.row .pane.dl')], dr: [...foldEl.querySelectorAll('.row .pane.dr')],
      packet: $('.packet', foldEl), pr: $('.packet .pr', foldEl), seal: $('.seal', foldEl),
    };
    F.top.style.transformOrigin = '50% 100%';
    F.bot.style.transformOrigin = '50% 0%';
    F.dl.forEach((d) => { d.style.transformOrigin = '100% 50%'; });
    F.dr.forEach((d) => { d.style.transformOrigin = '0% 50%'; });
    return F;
  }
  // every panel in its folded place (the letter as it leaves his kumma)
  function foldAll(F) {
    F.dl.forEach((d) => { d.style.transform = DOOR_L; });
    F.dr.forEach((d) => { d.style.transform = DOOR_R; });
    F.top.style.transform = TOP_DOWN;
    F.bot.style.transform = BOT_UP;
    F.pr.style.transform = HALF;
    F.rows.forEach((r) => { r.style.visibility = 'hidden'; });            // under the packet until its half fold is open
  }
  function flap(loud = 1, pitch = 1) {                                  // the soft whoosh of a paper flap turning
    if (!S.sound) return;
    try {
      actx = actx || new AudioContext();
      if (!noise) { noise = actx.createBuffer(1, actx.sampleRate * 2, actx.sampleRate); const d = noise.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1; }
      const t = actx.currentTime + 0.005, src = actx.createBufferSource(), bp = actx.createBiquadFilter(), g = actx.createGain();
      src.buffer = noise; bp.type = 'bandpass'; bp.frequency.setValueAtTime(800 * pitch, t); bp.frequency.exponentialRampToValueAtTime(2500 * pitch, t + 0.15); bp.Q.value = 0.9;
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.085 * loud, t + 0.045); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.19);
      src.connect(bp).connect(g).connect(actx.destination); src.start(t, Math.random(), 0.25);
    } catch (e) { /* no sound */ }
  }
  function sealPop() {                                                  // the wax seal cracking off
    if (!S.sound) return;
    try {
      actx = actx || new AudioContext();
      const t = actx.currentTime + 0.005, o = actx.createOscillator(), g = actx.createGain();
      o.type = 'triangle'; o.frequency.setValueAtTime(520, t); o.frequency.exponentialRampToValueAtTime(140, t + 0.08);
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.12, t + 0.006); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.11);
      o.connect(g).connect(actx.destination); o.start(t); o.stop(t + 0.13);
    } catch (e) { /* no sound */ }
  }
  const at = (ms, fn) => setTimeout(fn, ms);
  const pace = (ms) => ms / S.speed;                                    // (quicker when he has just done this for you)
  const anim = (el, frames, ms, delay, ease) => el.animate(frames, { duration: pace(ms), delay: pace(delay), easing: ease, fill: 'both' });
  const shade = (els, ms, delay) => els.forEach((el) => {
    const sh = el.querySelector(':scope > .sh');
    if (sh) sh.animate([{ opacity: 0 }, { opacity: 0.6, offset: 0.45 }, { opacity: 0 }], { duration: pace(ms), delay: pace(delay), fill: 'both' });
  });
  function burst(F, x, y) {                                             // a few sparks where the seal popped off (no crumbs)
    let html = '';
    for (let i = 0; i < 5; i++) html += `<div class="spark" style="left:${x}px;top:${y}px"></div>`;
    F.packet.insertAdjacentHTML('beforeend', html);
    [...F.packet.querySelectorAll('.spark')].forEach((el, i) => {
      const a = -Math.PI / 2 + (i - 2) * 0.55 + Math.random() * 0.3, d = 22 + Math.random() * 22;
      el.animate([{ transform: 'translateZ(4px) translate(0,0) scale(1)', opacity: 1 },
        { transform: `translateZ(4px) translate(${Math.cos(a) * d}px, ${Math.sin(a) * d + 18}px) scale(.4)`, opacity: 0 }], { duration: 420 + Math.random() * 160, easing: 'cubic-bezier(.2,.6,.4,1)', fill: 'forwards' });
    });
  }
  async function foldOpen() {
    const n = ++S.anim;
    const live = () => S.anim === n;
    root.classList.add('open'); root.classList.remove('stamping');
    wrap.style.opacity = 1;
    pagesEl.style.transition = 'none'; pagesEl.style.opacity = 0;
    card.style.opacity = 0;
    const F = FOLD = buildFold();
    foldAll(F);
    foldEl.classList.add('on');
    // where the packet leaves his kumma: the bottom middle of the window, just over his head
    const fromY = (S.flip ? -1 : 1) * (F.H - F.t * 1.5 + M + TAIL), fromX = S.tailX - M - F.W / 2;
    const SWING = 'cubic-bezier(.45,.05,.3,1)';
    // each step starts when the one before has really got there (so a busy PC slows it down, never cuts it short)
    const done = (a) => a.finished.catch(() => {});
    // 1. tossed up out of his kumma, spinning, floating in 3D
    const fromHat = S.delay > 0;                                        // the letter is already flying (out of the hat), already turning
    const toss = anim(foldEl, [{ transform: `translate(${fromX}px, ${fromY}px) scale(.3) rotate(${fromHat ? -380 : -300}deg)`, opacity: fromHat ? 0.85 : 0 },
      { transform: `translate(${fromX * 0.3}px, ${fromHat ? -26 : -14}px) scale(${fromHat ? 1.04 : 0.9}) rotate(-18deg)`, opacity: 1, offset: 0.6 },
      { transform: 'translate(0, 4px) scale(1.02) rotate(3deg)', offset: 0.85 }, { transform: 'none', opacity: 1 }], 400, 0, 'cubic-bezier(.2,.7,.3,1)');
    anim(F.sheet, [{ transform: 'rotateX(38deg) rotateY(-26deg)' }, { transform: 'rotateX(18deg) rotateY(14deg)', offset: 0.45 }, { transform: 'rotateX(6deg) rotateY(-4deg)', offset: 0.8 }, { transform: 'none' }], 1150, 0, 'ease-out');
    anim(F.ground, [{ opacity: 0, transform: 'scaleX(.3)' }, { opacity: 0.6, transform: 'scaleX(.7)', offset: 0.35 }, { opacity: 1, transform: 'scaleX(1.5)' }], 1100, 150, 'ease-out');
    flap(0.6, 0.8);
    await done(toss);
    if (!live()) return;
    // 2. something wants out: the packet shivers, the seal swells, and pops off like a cork, tumbling away
    const shiver = anim(F.packet, [{ transform: 'none' }, { transform: 'rotate(-4deg) scale(1.03)', offset: 0.2 }, { transform: 'rotate(4.5deg) scale(1.06)', offset: 0.45 },
      { transform: 'rotate(-3deg) scale(1.04)', offset: 0.7 }, { transform: 'none' }], 260, 0, 'ease-in-out');
    anim(F.seal, [{ transform: 'translateZ(3px) scale(1)' }, { transform: 'translateZ(4px) scale(1.18)', offset: 0.6 }, { transform: 'translateZ(4px) scale(1.24)' }], 260, 0, 'ease-in');
    flap(0.4, 1.4);
    await done(shiver);
    if (!live()) return;
    anim(F.seal, [{ transform: 'translateZ(4px) translate(0, 0) rotate(0) scale(1.24)', opacity: 1 },
      { transform: 'translateZ(14px) translate(16px, -38px) rotate(200deg) scale(1.1)', opacity: 1, offset: 0.45 },
      { transform: 'translateZ(14px) translate(36px, -26px) rotate(330deg) scale(.8)', opacity: 1, offset: 0.75 },
      { transform: 'translateZ(14px) translate(48px, 6px) rotate(420deg) scale(.55)', opacity: 0 }], 380, 0, 'cubic-bezier(.2,.75,.45,1)');
    sealPop(); burst(F, parseFloat(F.seal.style.left), parseFloat(F.seal.style.top));
    await wait(pace(130));
    if (!live()) return;
    // 3. the half fold opens
    const half = anim(F.pr, flutter('Y', -180, -1, -0.4), 240, 0, SWING); shade([F.pr], 240, 0);
    flap(0.7, 1);
    await done(half);
    if (!live()) return;
    F.packet.style.display = 'none'; F.rows.forEach((r) => { r.style.visibility = ''; });
    // 4. the bottom flap swings down, 5. the top flap swings up (just after)
    anim(F.bot, flutter('X', 180, 1, -1), 270, 0, SWING); shade([...F.bot.children], 270, 0);
    flap(0.8, 0.9);
    await wait(pace(120));
    if (!live()) return;
    const top = anim(F.top, flutter('X', -180, -1, -0.6), 270, 0, SWING); shade([...F.top.children], 270, 0);
    flap(0.8, 1.05);
    await wait(pace(170));
    if (!live()) return;
    // 6. the left door, 7. the right door
    F.dl.forEach((d) => anim(d, flutter('Y', 180, 1, -0.3), 260, 0, SWING)); shade(F.dl, 260, 0);
    flap(0.9, 1.15);
    await wait(pace(110));
    if (!live()) return;
    const right = F.dr.map((d) => anim(d, flutter('Y', -180, -1, -0.3), 260, 0, SWING)); shade(F.dr, 260, 0);
    flap(1, 1.25);
    await Promise.all([done(top), ...right.map(done)]);
    if (!live()) return;
    card.style.opacity = '';                                            // the real sheet takes over, flat, creases and all
    foldEl.classList.remove('on'); foldEl.getAnimations({ subtree: true }).forEach((a) => a.cancel());
    pagesEl.style.opacity = 1; S.flat = true;
    root.classList.add('stamping');                                     // his sticker stamps itself on, then the ink
    setTimeout(() => root.classList.remove('stamping'), 600);
    inkIn(1500);
  }
  async function foldClose(why) {
    const n = ++S.anim;
    S.speed = Math.max(S.speed, 1.25);                                  // (you have picked: it is out of your way soon)
    root.classList.remove('inking', 'stamping');
    pagesEl.style.transition = 'opacity .1s'; pagesEl.style.opacity = 0;
    await wait(pace(90));
    if (S.anim !== n) return;
    const F = FOLD = buildFold();
    F.packet.style.display = 'none';
    foldEl.classList.add('on'); card.style.opacity = 0;
    const E = 'cubic-bezier(.5,0,.75,.5)', flat = (axis) => Z(0, axis, 0);
    F.dr.forEach((d) => anim(d, [{ transform: flat('Y') }, { transform: DOOR_R }], 170, 0, E)); shade(F.dr, 170, 0);
    F.dl.forEach((d) => anim(d, [{ transform: flat('Y') }, { transform: DOOR_L }], 170, 90, E)); shade(F.dl, 170, 90);
    flap(0.6, 1.2); at(pace(100), () => flap(0.6, 1.1));
    anim(F.top, [{ transform: flat('X') }, { transform: TOP_DOWN }], 180, 220, E); shade([...F.top.children], 180, 220);
    anim(F.bot, [{ transform: flat('X') }, { transform: BOT_UP }], 180, 320, E); shade([...F.bot.children], 180, 320);
    at(pace(230), () => flap(0.6, 1)); at(pace(330), () => flap(0.6, 0.9));
    anim(F.sheet, [{ transform: 'none' }, { transform: 'rotateX(16deg) rotateY(-12deg)' }], 520, 0, 'ease-in');
    await wait(pace(500));
    if (S.anim !== n) return;
    const toHim = (S.flip ? -1 : 1) * (F.H - F.t * 1.5 + M + TAIL), x = S.tailX - M - F.W / 2;
    const fly = why === 'run'
      ? [{ transform: 'none', opacity: 1 }, { transform: `translate(${x}px, ${toHim}px) scale(.18) rotate(-200deg)`, opacity: 0.2 }]   // back into his kumma
      : [{ transform: 'none', opacity: 1 }, { transform: `translate(40px, ${Math.abs(toHim) * 0.5}px) rotate(50deg) scale(.5)`, opacity: 0 }];   // tossed away
    const a = foldEl.animate(fly, { duration: pace(why === 'run' ? 260 : 280), easing: 'cubic-bezier(.5,0,.9,.6)', fill: 'forwards' });
    await a.finished.catch(() => {});
  }
  // the paper (and the handwriting) decoded now, so the first hand-off does not wait for them
  ['paper/smooth.png', 'paper/back.png', 'paper/scrap.png', 'paper/crumple.png'].forEach((src) => { const im = new Image(); im.src = src; if (im.decode) im.decode().catch(() => {}); });
  if (document.fonts) ['16px "Segoe Print"', 'bold 16px "Segoe Print"', '14px "Ink Free"'].forEach((f) => document.fonts.load(f).catch(() => {}));

  // ---------------------------------------------------------------- done with: crumpled up and thrown away
  // A card you are done with (the job card, or a menu you waved away) is crumpled into a ball and handed to his window
  // (it covers the screen), where he catches it and throws it off the screen, or it flies off by itself.
  async function crumpleAway(status) {
    const n = ++S.anim;
    root.classList.remove('inking', 'stamping');
    foldEl.getAnimations({ subtree: true }).forEach((a) => a.cancel()); foldEl.classList.remove('on');
    card.style.opacity = '';
    const W = card.offsetWidth, H = card.offsetHeight;
    const r = Math.round(Math.max(16, Math.min(26, Math.min(W, H) * 0.22)));
    card.style.transition = 'none';
    card.style.clipPath = status ? tornPoly() : sheetPoly();          // (from its own outline, point for point)
    void card.offsetWidth;
    pagesEl.style.transition = 'opacity .16s'; pagesEl.style.opacity = 0;
    crumpleEl.classList.add('show'); crumpleEl.style.transition = 'opacity .28s ease-in'; crumpleEl.style.opacity = 1;
    card.style.transition = 'clip-path .36s cubic-bezier(.55,0,.75,.55)';
    card.style.clipPath = status ? scrapBall(r) : ballAt(r, W / 2, H / 2);
    wrap.animate([{ transform: 'none' }, { transform: 'rotate(6deg) scale(.98)', offset: 0.5 }, { transform: 'rotate(-16deg) scale(.95)' }], { duration: 360, easing: 'ease-in', fill: 'forwards' });
    crinkle(0.4, 1);
    await wait(370);
    if (S.anim !== n) return;
    const rc = card.getBoundingClientRect();
    if (ho.fling) ho.fling({ x: rc.left + rc.width / 2, y: rc.top + rc.height / 2, r });
    wrap.getAnimations().forEach((a) => a.cancel()); wrap.style.opacity = 0;
  }

  // ---------------------------------------------------------------- paper: the ball opens into a sheet, and closes again
  function resetPaper() {
    wrap.getAnimations().forEach((a) => a.cancel());
    foldEl.getAnimations({ subtree: true }).forEach((a) => a.cancel()); foldEl.classList.remove('on'); foldEl.innerHTML = ''; card.style.opacity = '';
    card.style.transition = 'none'; card.style.clipPath = ''; card.style.transform = '';
    crumpleEl.style.transition = 'none'; crumpleEl.style.opacity = 0; crumpleEl.classList.remove('show');
    pagesEl.style.transition = 'none'; pagesEl.style.opacity = 1;
    wrap.style.opacity = '';
    void card.offsetWidth;
    card.style.transition = ''; crumpleEl.style.transition = ''; pagesEl.style.transition = '';
  }
  async function paperOpen() {
    const n = ++S.anim;
    root.classList.add('open');
    wrap.style.opacity = 1;
    card.style.transition = 'none'; crumpleEl.style.transition = 'none'; pagesEl.style.transition = 'none';
    card.style.clipPath = ballPoly(0.5);
    crumpleEl.style.opacity = 1; pagesEl.style.opacity = 0;
    void card.offsetWidth;
    // 1. a crumpled ball pops up out of him
    const lift = S.flip ? -46 : 46;
    wrap.animate([{ transform: `translateY(${lift}px) rotate(-30deg)` }, { transform: 'translateY(-6px) rotate(8deg)', offset: 0.7 }, { transform: 'none' }], { duration: 300, easing: 'cubic-bezier(.3,1.4,.5,1)' });
    card.style.transition = 'clip-path .26s cubic-bezier(.3,1.6,.5,1)';
    card.style.clipPath = ballPoly(27);
    crinkle(0.3, 0.7);
    await wait(290);
    if (S.anim !== n) return;
    // 2. it opens out into the sheet; the creases soften as it flattens
    card.style.transition = 'clip-path .62s cubic-bezier(.2,.9,.25,1)';
    card.style.clipPath = sheetPoly();
    crumpleEl.style.transition = 'opacity .75s ease-out'; crumpleEl.style.opacity = 0;
    wrap.animate([{ transform: 'rotate(-5deg) scale(.97)' }, { transform: 'rotate(1.6deg) scale(1.012)', offset: 0.55 }, { transform: 'rotate(-.4deg)', offset: 0.8 }, { transform: 'none' }], { duration: 760, easing: 'ease-out' });
    crinkle(0.5, 1);
    await wait(360);
    if (S.anim !== n) return;
    // 3. the ink writes itself in
    pagesEl.style.transition = 'none'; pagesEl.style.opacity = 1; S.flat = true;
    inkIn(1800);
  }
  async function paperClose(why) {
    const n = ++S.anim;
    root.classList.remove('inking');
    pagesEl.style.transition = 'opacity .14s'; pagesEl.style.opacity = 0;
    crumpleEl.style.transition = 'opacity .3s ease-in'; crumpleEl.style.opacity = 1;
    card.style.transition = 'clip-path .34s cubic-bezier(.6,0,.8,.5)';
    card.style.clipPath = ballPoly(25, 9);
    wrap.animate([{ transform: 'none' }, { transform: 'rotate(4deg) scale(.98)', offset: 0.5 }, { transform: 'rotate(-10deg)' }], { duration: 340, easing: 'ease-in', fill: 'forwards' });
    crinkle(0.36, 0.9);
    await wait(340);
    if (S.anim !== n) return;
    const toHim = S.flip ? -60 : 60;
    const fly = why === 'run'
      ? [{ transform: 'rotate(-10deg)', opacity: 1 }, { transform: `translateY(${toHim}px) rotate(-120deg) scale(.25)`, opacity: 0 }]   // back into him
      : [{ transform: 'rotate(-10deg)', opacity: 1 }, { transform: `translate(26px, ${Math.abs(toHim) * 0.7}px) rotate(60deg) scale(.6)`, opacity: 0 }]; // tossed away
    const a = wrap.animate(fly, { duration: why === 'run' ? 230 : 280, easing: 'cubic-bezier(.5,0,.9,.6)', fill: 'forwards' });
    await a.finished.catch(() => {});
  }

  // ---------------------------------------------------------------- the job card
  const SHRINKERS = new Set(['image.shrink', 'zip.one', 'zip.each', 'image.clean', 'image.webp', 'image.1920', 'image.1080']);
  const VERB_INK = { Compressing: 'Squeezing', Zipping: 'Packing', Shrinking: 'Shrinking' };
  function progHtml(j) {
    if (!paper()) return `<div class="prog${j.pct == null ? ' indet' : ''}"><i style="width:${Math.round((j.pct || 0) * 100)}%"></i></div>`;
    const d = linePath(57, 10);
    return `<div class="prog${j.pct == null ? ' indet' : ''}"><svg viewBox="0 0 100 10" preserveAspectRatio="none" fill="none" stroke="currentColor" stroke-linecap="round">
      <path class="track" pathLength="100" stroke-width="1.2" stroke-dasharray="2 4" d="${d}"/>
      <path class="done-line" pathLength="100" stroke-width="2.2" stroke-dasharray="100" stroke-dashoffset="${100 - Math.round((j.pct || 0) * 100)}" style="transition: stroke-dashoffset .3s ease" d="${d}"/></svg></div>`;
  }
  function statusHtml(j) {
    const color = j.state === 'error' ? 'red' : j.state === 'done' ? (j.action === 'file.trash' ? 'slate' : 'green') : j.color || 'slate';
    const ic = j.state === 'error' ? icon('alert') : j.state === 'done' ? icon('check', 2.4) : j.state === 'running' ? (j.badge ? `<span class="badge">${esc(j.badge)}</span>` : icon(j.icon || 'file')) : icon('info');
    let t1 = '', t2 = '';
    const nm = (name, more) => ({ html: nameHtml(name, more) });
    const n = (j.outputs || []).length;
    if (j.state === 'running') { t1 = `${(paper() && VERB_INK[j.verb]) || j.verb}…${j.pct != null ? ' ' + Math.round(j.pct * 100) + '%' : ''}`; t2 = j.title ? nm(j.title) : ''; }
    else if (j.state === 'error') { t1 = 'That did not work'; t2 = j.error || ''; }
    else if (j.state === 'cancelled') { t1 = 'Stopped'; t2 = j.title ? nm(j.title) : ''; }
    else if (j.state === 'skipped') { t1 = 'Nothing to do'; t2 = (j.notes || []).join(' '); }
    else if (j.action === 'file.trash') { t1 = 'In the Recycle Bin'; t2 = (j.notes || [])[0] || ''; }
    else if (j.action === 'file.rename') { t1 = n === 1 ? nm(j.outputs[0].name) : `Renamed ${n} items`; t2 = n === 1 ? 'Renamed' : (j.notes || []).join(' '); }
    else if (j.copied != null && !n) { t1 = 'Copied to the clipboard'; t2 = (j.notes || [])[0] || ''; }
    else {
      t1 = n ? nm(j.outputs[0].name, n > 1 ? ` +${n - 1}` : '') : j.title;
      if (SHRINKERS.has(j.action) && j.inputSize && j.outputSize && j.outputSize < j.inputSize) {
        const pct = Math.round((1 - j.outputSize / j.inputSize) * 100);
        const a = human(j.inputSize), b = human(j.outputSize), sameUnit = a.split(' ')[1] === b.split(' ')[1];   // (46.0 → 8.7 MB −81%: the unit once, so it all fits)
        t2 = `<span class="sizes"><span class="szs">${sameUnit ? a.split(' ')[0] : a} → ${b}</span>${pct > 0 ? `<span class="gain">−${pct}%</span>` : ''}</span>`;   // (how much lighter it got is never the part that is cut)
      } else t2 = esc(human(j.outputSize));
      const extra = (j.notes || []).filter((x) => !/^Copied to /.test(x));
      if (extra.length) t2 = [t2, esc(extra[0])].filter(Boolean).join(' · ');
      t2 = { html: t2 };
    }
    const t1html = typeof t1 === 'object' ? t1.html : esc(t1), t2html = typeof t2 === 'object' ? t2.html : esc(t2);
    if (j.state === 'news') {                                          // a word from himself: what is new
      return { cls: 'status news c-green', html: `<div class="top st" style="--n:0"><div class="sq pop">${icon('sparkle')}</div><div class="tx"><div class="t1">${esc(j.title)}</div></div><button class="ib" data-b="close" title="Close">${icon('x')}</button></div><ul>`
        + (j.notes || []).map((x, i) => `<li class="st" style="--n:${i + 1}">${esc(x)}</li>`).join('') + '</ul>' };
    }
    const tip = j.state === 'error' ? j.error || '' : n ? j.outputs.map((o) => o.name).slice(0, 20).join('\n') : '';
    const b = j.state === 'running' ? `<button class="ib" data-b="cancel" title="Stop">${icon('x')}</button>`
      : n && j.action !== 'file.trash' ? `<button class="ib" data-b="reveal" title="Show in folder">${icon('reveal')}</button>` : `<button class="ib" data-b="close" title="Close">${icon('x')}</button>`;
    return { cls: `status c-${color} ${j.state}`, html: `<div class="top st" style="--n:0"><div class="sq${j.state !== 'running' ? ' pop' : ''}">${ic}</div><div class="tx" title="${esc(tip)}"><div class="t1">${t1html}</div><div class="t2">${t2html}</div></div>${b}</div>`
      + (j.state === 'running' ? progHtml(j) : '')
      + (j.state === 'done' && n && j.action !== 'file.trash' ? `<div class="hint st" style="--n:1">${paper() ? `Drag this scrap anywhere to take the file${n > 1 ? 's' : ''} with you.` : `Drag this card anywhere to take the file${n > 1 ? 's' : ''} with you.`}</div>` : '') };
  }
  function renderStatus(j) {
    S.job = j;
    let p = pageNow();
    if (!p || !p.classList.contains('status')) {
      pagesEl.innerHTML = ''; S.stack = [];
      p = newPage('status', '');
      pagesEl.appendChild(p); S.stack.push(p);
    }
    const prevState = p.dataset.state, prevJob = p.dataset.job;
    const { cls, html } = statusHtml(j);
    if (prevState === j.state && j.state === 'running' && prevJob === String(j.id)) {   // progress only: no rebuild
      const bar = $('.prog i', p); if (bar) bar.style.width = `${Math.round((j.pct || 0) * 100)}%`;
      const pr = $('.prog', p); if (pr) pr.classList.toggle('indet', j.pct == null);
      const line = $('.prog .done-line', p); if (line) line.setAttribute('stroke-dashoffset', String(100 - Math.round((j.pct || 0) * 100)));
      $('.t1', p).textContent = `${(paper() && VERB_INK[j.verb]) || j.verb}…${j.pct != null ? ' ' + Math.round(j.pct * 100) + '%' : ''}`;
      return;
    }
    p.className = `page ${cls}`;
    p.dataset.state = j.state; p.dataset.job = String(j.id);
    p.innerHTML = html;
    card.draggable = j.state === 'done' && (j.outputs || []).length > 0 && j.action !== 'file.trash';
    setHeight(heightOf(p), false);
    if (prevJob === String(j.id) && j.state !== 'running') inkIn(900);
  }
  pagesEl.addEventListener('click', (e) => {
    const b = e.target.closest('[data-b]'); if (!b || !S.job) return;
    if (b.dataset.b === 'cancel') ho.cancelJob(S.job.id);
    else if (b.dataset.b === 'reveal' && S.job.outputs[0]) ho.showItem(S.job.outputs[0].path);
    else ho.close();
  });
  pagesEl.addEventListener('dblclick', () => { if (S.view === 'status' && S.job && S.job.outputs && S.job.outputs[0] && S.job.action !== 'file.trash') ho.openItem(S.job.outputs[0].path); });
  card.addEventListener('dragstart', (e) => {
    if (S.view !== 'status' || !S.job || !S.job.outputs || !S.job.outputs[0]) return;
    e.preventDefault();
    ho.dragOut(S.job.outputs[0].path);
  });
  card.addEventListener('mouseenter', () => { if (S.view === 'status') ho.hover(true); });
  card.addEventListener('mouseleave', () => { if (S.view === 'status') ho.hover(false); });

  // ---------------------------------------------------------------- from main
  function theme(t) { root.classList.toggle('theme-dark', t !== 'light'); root.classList.toggle('theme-light', t === 'light'); }
  function look(l) {
    S.look = l === 'glass' ? 'glass' : l === 'crumple' ? 'crumple' : 'fold';
    root.classList.toggle('look-paper', paper()); root.classList.toggle('look-fold', S.look === 'fold'); root.classList.toggle('look-crumple', S.look === 'crumple');
  }
  ho.on('ho-menu', (d) => {
    ++S.gen; S.flat = false; S.speed = d.quick ? 1.6 : 1.2;
    S.data = d; S.files = d.files; S.view = 'menu'; S.winW = MENU_W + 2 * M; S.job = null; S.room = d.room || 640; S.opened = false; S.delay = 0;
    S.sound = d.sound !== false;
    look(d.look); theme(d.theme);
    ++S.anim;
    root.classList.remove('open', 'closing', 'sucked', 'no-tail', 'view-status', 'inking');
    resetPaper();
    if (paper()) { wrap.style.opacity = 0; }
    pagesEl.innerHTML = ''; S.stack = [];
    const home = buildHome();
    pagesEl.appendChild(home); S.stack.push(home);
    card.draggable = false;
    setHeight(heightOf(home), false);
  });
  ho.on('ho-placed', (p) => {
    S.flip = !!p.flip; S.tailX = p.tailX;
    if (p.room && p.room !== S.room) { S.room = p.room; if (!p.first && S.view === 'menu') refit(); }
    root.classList.toggle('tail-top', S.flip); root.classList.toggle('tail-bottom', !S.flip);
    root.style.setProperty('--tail-x', `${p.tailX}px`);
    root.style.setProperty('--wox', `${p.tailX - M}px`); root.style.setProperty('--woy', S.flip ? '0%' : '100%');
    if (p.first && S.view === 'menu') {
      // with the hat basket out, his page first draws the file going in and a letter shooting up out of the hat: the
      // window is already here (instant), the paper opens when that letter reaches it
      S.delay = Math.max(0, Math.min(1500, p.delay || 0));
      const go = () => {
        S.opened = true;
        if (folded()) foldOpen();
        else if (paper()) paperOpen();
        else { root.classList.remove('closing', 'sucked'); void root.offsetWidth; root.classList.add('open'); S.flat = true; }
      };
      const n = S.anim;
      if (S.delay) setTimeout(() => { if (S.anim === n && S.view === 'menu') go(); }, S.delay); else go();
      setTimeout(() => { const q = $('#q'); if (q && S.view === 'menu') q.focus({ preventScroll: true }); }, S.delay + (paper() ? 760 : 120));
    }
  });
  ho.on('ho-hide', async (d) => {
    const why = d && d.why, gen = ++S.gen;
    const unopened = S.view === 'menu' && S.opened === false;           // closed before its paper even opened: nothing to fold up
    const wasMenu = S.view === 'menu' && !unopened, wasStatus = S.view === 'status';
    S.view = 'none';
    // gone: said only when an empty picture is up (Windows shows a hidden window's last picture for a moment when it
    // comes back, and that used to be the old paper), and not at all when something else has come up meanwhile
    const gone = async () => { if (S.gen !== gen) return; if (paper()) wrap.style.opacity = 0; await frame(); await frame(); if (S.gen === gen) ho.closed(d && d.n); };
    if (unopened) { ++S.anim; await gone(); return; }
    const picked = why === 'run' || why === 'show' || why === 'open';  // you picked something: the paper goes back into him
    if (paper() && (wasStatus || (wasMenu && !picked))) await crumpleAway(wasStatus);
    else if (folded() && wasMenu) await foldClose(why);
    else if (paper() && wasMenu) await paperClose(why);
    else if (paper()) { const a = wrap.animate([{ transform: 'none', opacity: 1 }, { transform: 'translateY(8px) rotate(-6deg) scale(.9)', opacity: 0 }], { duration: 220, easing: 'ease-in', fill: 'forwards' }); await a.finished.catch(() => {}); }
    else { root.classList.remove('open'); root.classList.add(why === 'run' ? 'sucked' : 'closing'); await wait(230); }
    await gone();
  });
  ho.on('ho-status', (d) => {
    ++S.gen; if (d.job) S.job = d.job;
    if (d.look) look(d.look); if (d.theme) theme(d.theme);
    S.view = 'status'; S.winW = STATUS_W + 2 * M;
    ++S.anim;
    root.classList.remove('closing', 'sucked', 'open', 'tail-top', 'inking');
    root.classList.add('no-tail', 'tail-bottom', 'view-status');
    root.style.setProperty('--wox', d.side === 'right' ? '0%' : '100%'); root.style.setProperty('--woy', '50%');
    resetPaper();
    pagesEl.innerHTML = ''; S.stack = [];
    renderStatus(S.job || { id: 0, state: 'running', verb: 'Working', title: S.files.length === 1 ? S.files[0].name : S.files.length ? `${S.files.length} items` : '', pct: null, outputs: [], notes: [], color: 'slate', icon: 'file' });
    if (paper()) {
      wrap.style.opacity = 1;
      card.style.clipPath = tornPoly();
      const side = d.side === 'right' ? -1 : 1;
      wrap.animate([{ transform: `translateX(${side * 40}px) rotate(${side * -25}deg) scale(.3)`, opacity: 0 }, { transform: `rotate(${side * 3}deg) scale(1.04)`, opacity: 1, offset: 0.65 }, { transform: 'none', opacity: 1 }], { duration: 420, easing: 'cubic-bezier(.3,1.3,.5,1)' });
      crinkle(0.2, 0.5);
      setTimeout(() => inkIn(1100), 150);
    } else { void root.offsetWidth; root.classList.add('open'); }
  });
  ho.on('ho-job', (j) => { S.job = j; if (S.view === 'status') renderStatus(j); });
  ho.on('ho-thumb', (d) => {                                            // made after the menu opened: it slides in
    if (!S.data || S.view !== 'menu' || !d || !d.thumb) return;
    S.data.thumb = d.thumb;
    const box = $('.home .thumb'); if (!box) return;
    const old = box.querySelector('img, svg');
    const img = new Image();
    img.className = /^data:image\/png/.test(d.thumb) && !/^(image|video)$/.test(d.kind) ? 'icon' : '';
    img.alt = ''; img.style.opacity = 0; img.style.transition = 'opacity .25s';
    img.onload = () => { if (old) old.remove(); box.prepend(img); requestAnimationFrame(() => { img.style.opacity = 1; }); };
    img.src = d.thumb;
  });

  // the review harness drives the page directly
  window.__hoReview = { S, renderStatus, openGroup: (id) => openGroup(tile(id)), renamePage, confirmTrash: () => { const pg = pageNow(); if (pg.__openTab) pg.__openTab('bin'); setTimeout(() => confirmTrash($('.row.danger')), 60); },
    openTab: (k) => pageNow().__openTab(k), showChips: (id) => pageNow().__showChips($(`.dpane .row[data-key="tile:${id}"]`)), hoverQuick: (i) => { const q = document.querySelectorAll('.qbtn')[i]; if (q) q.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })); }, search: (q) => { const i = $('#q'); i.value = q; search(q); }, paperClose, ballPoly, sheetPoly };
})();
