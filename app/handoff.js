/* Files handed to Khalfan: the page's half (main's half is ../handoff.js, his own part is window.KhalfanHands in pet.js).
 *
 * His window takes the mouse while the cursor is on him, also during a file drag, so a file carried onto him lands
 * here. Dropped on him: he catches it and the menu window opens out of him. Dropped anywhere else in his window
 * (it only takes the mouse round him), nothing happens: the drop is refused, never opened in here.
 */
(function () {
  'use strict';
  const HO = window.handoff;
  if (!HO || new URLSearchParams(location.search).get('review')) return;
  const K = () => window.KhalfanHands || null;
  let over = false, tracking = false, offering = false, following = false, lastSent = '', movedAt = -1e9;

  function hitAt(e) { const k = K(); return !!(k && k.hit(e.clientX, e.clientY)); }
  function setOver(on, kind, count) { if (on === over) return; over = on; const k = K(); if (k) k.reach(on, kind, count); }
  // what the drag says it carries before the drop (only its type; a folder says nothing, main finds that out)
  function kindOfType(t) {
    if (/^image\//.test(t)) return 'image';
    if (/^video\//.test(t)) return 'video';
    if (/^audio\//.test(t)) return 'audio';
    if (t === 'application/pdf') return 'pdf';
    if (/zip|compressed|x-7z|x-rar|x-tar/.test(t)) return 'zip';
    if (/^text\//.test(t) || /msword|officedocument|rtf/.test(t)) return 'text';
    return null;
  }
  function onOver(e) {
    e.preventDefault();
    const hit = hitAt(e);
    try { e.dataTransfer.dropEffect = hit ? 'copy' : 'none'; } catch (err) { /* read-only phase */ }
    const items = (e.dataTransfer && e.dataTransfer.items) || [];
    setOver(hit, items.length ? kindOfType(items[0].type || '') : null, items.length || 1);
  }
  document.addEventListener('dragenter', onOver);
  document.addEventListener('dragover', onOver);
  document.addEventListener('dragleave', (e) => { if (!e.relatedTarget) setOver(false); });
  document.addEventListener('drop', (e) => {
    e.preventDefault();                                                // a file must never open inside his window
    const k = K();
    const hit = hitAt(e);
    setOver(false);
    if (!k || !hit) return;
    const files = [...((e.dataTransfer && e.dataTransfer.files) || [])];
    const paths = files.map((f) => HO.pathFor(f)).filter(Boolean);
    if (!paths.length) { k.shrug(); return; }                          // text or a link, not a file
    // where it was let go and what it is: with his hat basket out he draws it falling in (an icon of its kind)
    HO.open(paths, k.receive({ x: e.clientX, y: e.clientY, kind: kindOf(files[0]) }));
  });
  function kindOf(f) {
    const t = (f && f.type) || '', n = String((f && f.name) || '').toLowerCase();
    const ext = n.includes('.') ? n.split('.').pop() : '';
    if (/^image\//.test(t)) return 'image';
    if (/^video\//.test(t)) return 'video';
    if (/^audio\//.test(t)) return 'audio';
    if (t === 'application/pdf' || ext === 'pdf') return 'pdf';
    if (/^(zip|rar|7z|tar|gz|tgz)$/.test(ext) || /zip|compressed/.test(t)) return 'zip';
    if (/^text\//.test(t) || /^(txt|md|csv|json|log|docx?|rtf)$/.test(ext)) return 'text';
    if (!t && !ext) return 'folder';
    return 'file';
  }

  // ---------------------------------------------------------------- a card you were done with, crumpled: thrown away
  // The menu window crumples it into a ball and hands it over (his window covers the screen). If he is free he catches
  // it, winds up and throws it off the nearer edge of the screen; if not, it flies off on its own.
  const BALL = (() => {
    let sd = 7; const rnd = () => ((sd = (sd * 16807) % 2147483647) / 2147483647);
    const pts = [];
    for (let i = 0; i < 26; i++) { const a = (i / 26) * Math.PI * 2, rr = 50 * (0.84 + rnd() * 0.24); pts.push(`${(50 + Math.cos(a) * rr).toFixed(1)}% ${(50 + Math.sin(a) * rr).toFixed(1)}%`); }
    return `polygon(${pts.join(', ')})`;
  })();
  function flingBall(m) {
    if (!m || !isFinite(m.x) || !isFinite(m.y)) return;
    const k = K(), R0 = m.r || 20;
    const el = document.createElement('div');
    Object.assign(el.style, {
      position: 'fixed', left: '0', top: '0', width: 2 * R0 + 'px', height: 2 * R0 + 'px', margin: `${-R0}px 0 0 ${-R0}px`, pointerEvents: 'none', zIndex: '10',
      background: 'radial-gradient(circle at 34% 30%, rgba(255,255,255,.55), rgba(255,255,255,0) 46%), radial-gradient(circle at 66% 74%, rgba(70,45,15,.4), rgba(70,45,15,0) 58%), url("paper/crumple.png") center / 260% auto, #efe4c8',
      clipPath: BALL, filter: 'drop-shadow(0 5px 5px rgba(50,30,10,.35))', willChange: 'transform', transform: `translate(${m.x}px, ${m.y}px)`,
    });
    document.body.appendChild(el);
    const plan = k && k.toss ? k.toss({ x: m.x, y: m.y }) : null;
    const W = innerWidth, Hh = innerHeight, t0 = performance.now(), HAND_R = 7;
    const dir = plan ? plan.dir : (m.x < W / 2 ? -1 : 1);
    let x = m.x, y = m.y, rot = -16, sc = 1, vx = 0, vy = 0, flying = !plan, lastT = t0;
    if (!plan) { vx = dir * 1250; vy = -720; }
    function frame(now) {
      const u = (now - t0) / 1000, dt = Math.min(0.05, Math.max(0, (now - lastT) / 1000));
      lastT = now;
      if (!flying) {
        const h = plan.hand();
        if (u < plan.catchAt) {                                         // over to his hand, in a little arc, shrinking to fist size
          const f = u / plan.catchAt, e = 1 - (1 - f) * (1 - f);
          x = m.x + (h[0] - m.x) * e; y = m.y + (h[1] - m.y) * e - 36 * Math.sin(Math.PI * f);
          sc = 1 + (HAND_R / R0 - 1) * e; rot += 420 * dt;
        } else { x = h[0]; y = h[1]; sc = HAND_R / R0; rot += 80 * dt; }   // in his hand as he winds up
        if (u >= plan.throwAt) { flying = true; vx = dir * 1550; vy = -1000; }
      } else {
        vy += 2500 * dt; x += vx * dt; y += vy * dt; rot += dir * 980 * dt;
        if (!plan) sc = Math.max(0.5, sc - 0.3 * dt);
      }
      el.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) rotate(${rot.toFixed(0)}deg) scale(${sc.toFixed(3)})`;
      if (x < -90 || x > W + 90 || y > Hh + 90 || u > 4) { el.remove(); return; }
      requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
  }
  { const im = new Image(); im.src = 'paper/crumple.png'; if (im.decode) im.decode().catch(() => {}); }   // (ready before the first throw)
  window.__flingBall = flingBall;                                        // (the review page throws one too)

  // while the menu or a job card is up, main keeps it beside him: where he is, when it changed. Five looks a second while
  // he stands, thirty while he is on the move, so the card goes along with him and does not step after him
  function follow() {
    if (!tracking && !offering) { following = false; return; }
    following = true;
    const k = K();
    if (k) {
      const a = k.anchor();
      const key = `${Math.round(a.x)},${Math.round(a.top)},${Math.round(a.bottom)}`;
      if (key !== lastSent) { lastSent = key; movedAt = performance.now(); HO.anchor(a); }
    }
    setTimeout(follow, performance.now() - movedAt < 400 ? 33 : 120);
  }

  HO.on((m) => {
    const k = K();
    if (!m || !k) return;
    switch (m.type) {
      case 'offer': k.offer(m.on); offering = !!m.on; if (m.on) { lastSent = ''; if (!following) follow(); } break;
      case 'hold': k.hold(m.on); break;
      case 'work': k.work(m.action); break;
      case 'done': k.done(); break;
      case 'fail': k.fail(); break;
      case 'skip': case 'shrug': k.shrug(); break;
      case 'nod': k.nod(); break;
      case 'drag-info': if (k.dragInfo) k.dragInfo(m); break;
      case 'fling': flingBall(m); break;
      case 'menu-at': if (k.menuAt) k.menuAt(m); break;
      case 'track': tracking = !!m.on; lastSent = ''; if (tracking && !following) follow(); break;
      case 'summon': if (Array.isArray(m.paths) && m.paths.length) HO.open(m.paths, k.receive()); break;
      default: break;
    }
  });
})();
