'use strict';
// ----------------------------------------------------------------------------------------------------------------
// Khalfan file tools: the public, trimmed copy of the private tools engine.
// It keeps the same module surface (tileData, TILES, FILE_OPS, createRunner and its job events) but only the
// everyday set: zip, unzip (.zip only), PDF (pictures, PDFs, Markdown, HTML, text), picture tools, copy path,
// rename and Recycle Bin. It starts no other programs and nothing it does leaves the PC.
// ----------------------------------------------------------------------------------------------------------------
// The panel only sends "run <action> on <paths>" and listens to job events; everything that touches files lives here.
const path = require('path');
const EventEmitter = require('events');
const U = require('./util');
const archive = require('./archive');
const image = require('./image');
const pdf = require('./pdf');
const files = require('./files');

const TEXTY = ['image', 'pdf', 'markdown', 'html', 'text'];

// accepts: 'any' (files and folders) or a list of kinds. A sub-tile accepts what its parent accepts unless it says.
// verb: what the job row says while it works.
const TILES = [
  { id: 'zip', label: 'Zip', hint: 'One archive', icon: 'zip', color: 'amber', accepts: 'any', action: 'zip.one',
    subs: [
      { id: 'zip.one', label: 'One zip', hint: 'All together', icon: 'zip' },
      { id: 'zip.each', label: 'Zip each', hint: 'One per item', icon: 'stack' },
    ] },
  { id: 'unzip', label: 'Unzip', hint: 'zip', icon: 'unzip', color: 'orange', accepts: ['archive'], action: 'unzip' },
  { id: 'pdf', label: 'PDF', hint: 'Make a PDF', icon: 'pdf', color: 'red', accepts: TEXTY, action: 'pdf.smart',
    subs: [
      { id: 'pdf.smart', label: 'Smart', hint: 'Images join, PDFs merge', icon: 'pdf' },
      { id: 'pdf.each', label: 'Each', hint: 'One PDF per file', icon: 'stack' },
      { id: 'pdf.merge', label: 'One PDF', hint: 'All, by name', icon: 'merge' },
    ] },
  { id: 'image', label: 'Image', hint: 'Smaller copy', icon: 'image', color: 'teal', accepts: ['image'], action: 'image.shrink',
    subs: [
      { id: 'image.shrink', label: 'Shrink', hint: '2048 px, light', icon: 'shrink' },
      { id: 'image.jpg', label: 'JPG', hint: 'Convert', badge: 'JPG' },
      { id: 'image.png', label: 'PNG', hint: 'Convert', badge: 'PNG' },
      { id: 'image.webp', label: 'WebP', hint: 'Convert', badge: 'WEBP' },
      { id: 'image.1920', label: '1920 px', hint: 'Long side', badge: '1920' },
      { id: 'image.1080', label: '1080 px', hint: 'Long side', badge: '1080' },
      { id: 'image.clean', label: 'Clean', hint: 'No location data', icon: 'sparkle' },
      { id: 'image.square', label: 'Square', hint: 'For Instagram', icon: 'square' },
    ] },
  { id: 'path', label: 'Copy path', hint: 'To clipboard', icon: 'link', color: 'slate', accepts: 'any', action: 'path.full',
    subs: [
      { id: 'path.full', label: 'Path', hint: 'C:\\…\\file', icon: 'link' },
      { id: 'path.quoted', label: 'Quoted', hint: '"for commands"', icon: 'quote' },
      { id: 'path.name', label: 'Name', hint: 'Just the name', icon: 'tag' },
    ] },
];

// File operations offered by the hand-off menu (not tiles on the edge panel). Rename and delete change the
// person's own file, so they only ever run when the person picks them.
const FILE_OPS = [
  { id: 'file.rename', label: 'Rename', icon: 'tag', color: 'slate', accepts: 'any' },
  { id: 'file.trash', label: 'Move to Recycle Bin', icon: 'trash', color: 'red', accepts: 'any' },
];

const VERBS = {
  'zip.one': 'Zipping', 'zip.each': 'Zipping', unzip: 'Unzipping',
  'pdf.smart': 'Making PDF', 'pdf.each': 'Making PDFs', 'pdf.merge': 'Merging',
  'image.shrink': 'Shrinking', 'image.jpg': 'To JPG', 'image.png': 'To PNG', 'image.webp': 'To WebP', 'image.1920': 'Resizing',
  'image.1080': 'Resizing', 'image.clean': 'Cleaning', 'image.square': 'Squaring',
  'path.full': 'Copying', 'path.quoted': 'Copying', 'path.name': 'Copying',
  'file.rename': 'Renaming', 'file.trash': 'Deleting',
};

const KIND_WORD = {
  image: 'pictures', archive: 'zip files', pdf: 'PDFs', office: 'documents',
};

function tileOf(actionId) {
  const op = FILE_OPS.find((o) => o.id === actionId);
  if (op) return { tile: op, sub: null };
  for (const t of TILES) {
    if (t.action === actionId || t.id === actionId) return { tile: t, sub: null };
    for (const s of t.subs || []) if (s.id === actionId) return { tile: t, sub: s };
  }
  return null;
}

function accepts(rule, f) {
  if (rule === 'any') return true;
  if (f.isDir) return false;
  return rule.includes(f.kind);
}

// clipboard(text) puts text on the clipboard; log(...) gets counts, action ids and error codes only (no names or
// paths); trash(path) is optional and replaces the Recycle Bin call (for tests).
function createRunner({ clipboard, log, trash } = {}) {
  const ev = new EventEmitter();
  const jobs = new Map();
  let seq = 0;

  const ACTIONS = {
    'zip.one': archive.zipOne, 'zip.each': archive.zipEach, unzip: archive.unzip,
    'pdf.smart': pdf.smart, 'pdf.each': pdf.eachToPdf, 'pdf.merge': pdf.mergeAll,
    'image.shrink': image.shrink, 'image.jpg': image.toJpg, 'image.png': image.toPng, 'image.webp': image.toWebp,
    'image.1920': image.to1920, 'image.1080': image.to1080, 'image.clean': image.clean, 'image.square': image.square,
    'path.full': files.copyPath, 'path.quoted': files.copyQuoted, 'path.name': files.copyName,
    'file.rename': files.rename, 'file.trash': typeof trash === 'function' ? files.makeTrash(trash) : files.trash,
  };

  function emit(job) {
    const { abort, ...pub } = job;
    ev.emit('job', pub);
  }

  async function run(actionId, paths, opts = {}) {
    const fn = Object.prototype.hasOwnProperty.call(ACTIONS, actionId) ? ACTIONS[actionId] : null;
    const where = fn ? tileOf(actionId) : null;
    const id = ++seq;
    const job = {
      id, action: String(actionId), tile: where ? where.tile.id : String(actionId), color: where ? where.tile.color : 'slate',
      icon: where ? (where.sub && (where.sub.icon || null)) || where.tile.icon : 'file', badge: where && where.sub ? where.sub.badge || null : null,
      verb: VERBS[actionId] || 'Working', title: '', state: 'running', pct: null, outputs: [], notes: [], error: null,
      started: Date.now(), finished: 0, inputSize: 0, outputSize: 0, copied: null,
    };
    const ac = new AbortController();
    job.abort = () => ac.abort();
    jobs.set(id, job);
    paths = Array.isArray(paths) ? paths : [];
    try {
      await null;                                                       // (events always come after run() has returned its job id)
      if (!fn) throw new U.Nope('That tool is not part of this app.');
      const described = [];
      for (const p of paths) { try { described.push(await U.describe(String(p))); } catch { /* vanished */ } }
      if (!described.length) throw new U.Nope('The file is not there any more.');
      const rule = (where && where.sub && where.sub.accepts) || (where ? where.tile.accepts : 'any');
      const ok = described.filter((f) => accepts(rule, f));
      const skipped = described.length - ok.length;
      job.title = ok.length === 1 ? ok[0].name : ok.length ? `${ok.length} items` : described[0].name;
      if (!ok.length) {
        const word = Array.isArray(rule) && rule.length <= 2 ? rule.map((k) => KIND_WORD[k] || k).join(' or ') : 'files this tool can use';
        throw new U.Nope(described.length === 1 ? `This tool takes ${word}.` : `None of these are ${word}.`);
      }
      job.inputSize = ok.reduce((s, f) => s + f.size, 0);
      emit(job);
      let lastEmit = 0;
      const ctx = {
        signal: ac.signal,
        progress(p) {
          job.pct = p == null ? null : Math.max(0, Math.min(1, p));
          const now = Date.now();
          if (now - lastEmit > 120) { lastEmit = now; emit(job); }
        },
        clipboard(t) { if (clipboard) clipboard(t); },
      };
      const r = await fn(ok, ctx, opts || {});
      job.outputs = (r.outputs || []).map((p) => ({ path: p, name: path.basename(p) }));
      for (const o of job.outputs) o.size = await U.sizeOf(o.path);
      job.outputSize = job.outputs.reduce((s, o) => s + (o.size || 0), 0);
      job.notes = [...(r.notes || [])];
      if (r.moved) job.notes.push('The folder was read-only, so the result went to Downloads.');
      if (skipped) job.notes.push(`Skipped ${skipped} that ${skipped === 1 ? 'is' : 'are'} not for this tool.`);
      job.copied = r.copied ? r.copied.slice(0, 2000) : null;
      job.state = job.outputs.length || r.copied || r.done ? 'done' : 'skipped';
      job.pct = 1;
    } catch (e) {
      job.state = e && e.message === 'Cancelled' ? 'cancelled' : 'error';
      job.error = job.state === 'cancelled' ? 'Cancelled.' : U.friendly(e);
      job.errorCode = e && e.code ? String(e.code) : (e && e.friendly ? 'friendly' : 'other');
      log && log('job failed', fn ? job.action : 'unknown', job.errorCode);
    }
    job.finished = Date.now();
    emit(job);
    log && log('job', fn ? job.action : 'unknown', job.state, `${paths.length} in`, `${job.outputs.length} out`, `${job.finished - job.started} ms`);
    return job;
  }

  function cancel(id) { const j = jobs.get(id); if (j && j.state === 'running') j.abort(); }
  function running() { return [...jobs.values()].filter((j) => j.state === 'running').length; }

  return { run, cancel, running, on: (...a) => ev.on(...a), jobs };
}

// What the panel needs to draw itself (plain data, no functions).
function tileData() { return JSON.parse(JSON.stringify(TILES)); }

module.exports = { TILES, FILE_OPS, VERBS, tileData, tileOf, createRunner };
