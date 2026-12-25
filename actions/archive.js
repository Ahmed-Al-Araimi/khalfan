'use strict';
// Zip and unzip. Zips are written with yazl and read with yauzl; only .zip files are opened.
// Entries are checked for paths that would escape the folder, Windows device names, and zip bombs.
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const yazl = require('yazl');
const yauzl = require('yauzl');
const U = require('./util');

// Files that are already compressed are stored as they are: zipping them again only costs time.
const STORE = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'avif', 'heic', 'mp4', 'mov', 'mkv', 'webm', 'm4v', 'mp3', 'm4a', 'aac',
  'ogg', 'opus', 'flac', 'zip', '7z', 'rar', 'gz', 'tgz', 'xz', 'zst', 'bz2', 'docx', 'xlsx', 'pptx', 'odt', 'ods', 'odp', 'pdf']);

// Limits for opening a zip.
const MAX_TOTAL = 20 * 1024 ** 3;          // 20 GB unpacked
const MAX_ENTRIES = 100000;

// Every file under root. Links (symbolic links and junctions) are not followed, so a folder can never loop; items
// that could not be read and links are counted in left, so the job can say what was left out.
async function walk(root, left, rel = '') {
  const out = [];
  let entries;
  try { entries = await fsp.readdir(path.join(root, rel), { withFileTypes: true }); } catch { left.unreadable++; return out; }
  if (!entries.length && rel) out.push({ rel: rel.split(path.sep).join('/') + '/', dir: true });
  for (const e of entries) {
    const r = rel ? path.join(rel, e.name) : e.name;
    if (e.isSymbolicLink()) { left.links++; continue; }
    if (e.isDirectory()) out.push(...await walk(root, left, r));
    else if (e.isFile()) {
      const abs = path.join(root, r);
      let st; try { st = await fsp.lstat(abs); } catch { left.unreadable++; continue; }
      if (st.isSymbolicLink()) { left.links++; continue; }
      out.push({ abs, rel: r.split(path.sep).join('/'), size: st.size, mtime: st.mtime });
    } else left.unreadable++;
  }
  return out;
}

function leftNotes(left) {
  const notes = [];
  if (left.unreadable) notes.push(`Left out ${left.unreadable} ${left.unreadable === 1 ? 'item' : 'items'} that could not be read.`);
  if (left.links) notes.push(`Left out ${left.links} ${left.links === 1 ? 'link' : 'links'} to other places (links are not followed).`);
  return notes;
}

function zipName(files) {
  const first = files[0];
  const stem = first.isDir ? first.name : U.stemOf(first.path);
  return files.length === 1 ? stem : `${stem} and ${files.length - 1} more`;
}

function readFailed(e, name) {
  if (e && (e.friendly || e.message === 'Cancelled')) return e;
  const why = e && e.code === 'EBUSY' ? ' because another program is using it'
    : e && e.code === 'ENOENT' ? ' because it was moved or deleted' : '';
  return new U.Nope(`${name} could not be read${why}, so the zip was not made.`);
}

// Returns { out, left } where left counts what was left out.
async function writeZip(files, outDir, stem, ctx) {
  const entries = [];
  const left = { unreadable: 0, links: 0 };
  const used = new Set();
  const uniq = (rel) => {               // two dropped files with the same name from different folders
    let r = rel, n = 2;
    while (used.has(r.toLowerCase())) { const e = path.posix.extname(rel); r = `${rel.slice(0, rel.length - e.length)} (${n++})${e}`; }
    used.add(r.toLowerCase());
    return r;
  };
  for (const f of files) {
    if (f.isDir) {
      const base = uniq(f.name);
      const inner = await walk(f.path, left);
      if (!inner.length) entries.push({ rel: base + '/', dir: true });
      for (const e of inner) entries.push({ ...e, rel: `${base}/${e.rel}` });
    } else {
      let st;
      try { st = await fsp.stat(f.path); } catch (e) { throw readFailed(e, f.name); }
      entries.push({ abs: f.path, rel: uniq(f.name), size: st.size, mtime: st.mtime });
    }
  }
  const total = entries.reduce((s, e) => s + (e.size || 0), 0) || 1;
  let done = 0;
  const tmp = U.tempIn(outDir, 'zip');
  const zip = new yazl.ZipFile();
  let fail = () => {};
  const finished = new Promise((resolve, reject) => {
    const ws = fs.createWriteStream(tmp, { flags: 'wx' });
    let over = false;
    const onAbort = () => fail(new Error('Cancelled'));
    fail = (e) => {
      if (over) return;
      over = true;
      ctx.signal.removeEventListener('abort', onAbort);
      try { zip.outputStream.unpipe(ws); } catch { /* fine */ }
      ws.destroy();
      ws.once('close', () => reject(e));
      if (ws.closed) reject(e);
    };
    zip.on('error', (e) => fail(readFailed(e, 'A file')));
    zip.outputStream.on('error', (e) => fail(e));
    ws.on('error', (e) => fail(e));
    ws.on('close', () => { if (!over) { over = true; ctx.signal.removeEventListener('abort', onAbort); resolve(); } });
    ctx.signal.addEventListener('abort', onAbort, { once: true });
    zip.outputStream.pipe(ws);
  });
  for (const e of entries) {
    if (e.dir) { zip.addEmptyDirectory(e.rel); continue; }
    const compress = !STORE.has(U.extOf(e.rel));
    zip.addReadStreamLazy(e.rel, { mtime: e.mtime, compress, size: e.size }, (cb) => {
      let s;
      try { s = fs.createReadStream(e.abs); } catch (err) { fail(readFailed(err, path.basename(e.abs))); return; }
      s.on('error', (err) => { fail(readFailed(err, path.basename(e.abs))); });
      s.on('data', (d) => { done += d.length; ctx.progress(done / total); });
      cb(null, s);
    });
  }
  zip.end();
  try { await finished; }
  catch (e) { await U.removeQuietly(tmp); throw e; }
  return { out: await U.finalize(tmp, outDir, stem, 'zip'), left };
}

async function zipOne(files, ctx) {
  const { dir, moved } = await U.writableDir(path.dirname(files[0].path));
  const { out, left } = await writeZip(files, dir, zipName(files), ctx);
  return { outputs: [out], moved, notes: leftNotes(left) };
}

async function zipEach(files, ctx) {
  const outputs = [];
  const left = { unreadable: 0, links: 0 };
  let moved = false;
  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    const w = await U.writableDir(path.dirname(f.path));
    moved = moved || w.moved;
    const sub = { ...ctx, progress: (p) => ctx.progress((i + p) / files.length) };
    const r = await writeZip([f], w.dir, zipName([f]), sub);
    outputs.push(r.out); left.unreadable += r.left.unreadable; left.links += r.left.links;
  }
  return { outputs, moved, notes: leftNotes(left) };
}

// ------------------------------------------------------------------ unzip
const BAD = /[<>:"|?*\x00-\x1f]/g;
const RESERVED = /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])\s*(\..*)?$/i;

// A safe relative path inside the folder, or null when the entry must be skipped.
function safeRel(name) {
  const n = String(name).replace(/\\/g, '/');
  if (/^[a-zA-Z]:/.test(n) || n.startsWith('/')) return null;
  const parts = [];
  for (const raw of n.split('/')) {
    if (raw === '' || raw === '.') continue;
    if (raw === '..') return null;
    const clean = raw.replace(BAD, '_').replace(/[. ]+$/, '') || '_';
    if (clean === '..' || RESERVED.test(clean)) return null;
    parts.push(clean);
  }
  return parts.length ? parts.join('/') + (n.endsWith('/') ? '/' : '') : null;
}

const utf8 = new TextDecoder('utf-8', { fatal: true });
function decodeName(entry) {
  const buf = entry.fileName;
  if (!(entry.generalPurposeBitFlag & 0x800) && !entry.extraFields.some((f) => f.id === 0x7075)) {
    try { return utf8.decode(buf); } catch { /* not UTF-8: old Windows zips use CP437 */ }
  }
  return yauzl.getFileNameLowLevel(entry.generalPurposeBitFlag, buf, entry.extraFields, false);
}

function openZip(p) {
  return new Promise((resolve, reject) => yauzl.open(p, { lazyEntries: true, decodeStrings: false, autoClose: false, strictFileNames: false, validateEntrySizes: true },
    (e, z) => e ? reject(e) : resolve(z)));
}

async function listZip(z) {
  const list = [];
  await new Promise((resolve, reject) => {
    z.on('entry', (e) => {
      list.push({ entry: e, name: decodeName(e) });
      if (list.length > MAX_ENTRIES) return reject(new U.Nope('This zip holds too many files to open safely.'));
      z.readEntry();
    });
    z.on('end', resolve);
    z.on('error', reject);
    z.readEntry();
  });
  return list;
}

async function freeSpace(dir) {
  try { const s = await fsp.statfs(dir); return Number(s.bavail) * Number(s.bsize); } catch { return Infinity; }
}

// Writes one entry. A name that is already taken (a duplicate, or the same name in other capitals) gets " (2)".
async function writeEntry(z, entry, target, ctx, onBytes) {
  for (let tries = 0; tries < 50; tries++) {
    let out = target;
    if (tries > 0) out = await U.freePath(path.dirname(target), U.stemOf(target), path.extname(target), '');
    try {
      await new Promise((resolve, reject) => {
        z.openReadStream(entry, (err, rs) => {
          if (err) return reject(err);
          const ws = fs.createWriteStream(out, { flags: 'wx' });
          const abort = () => { rs.destroy(); ws.destroy(); reject(new Error('Cancelled')); };
          ctx.signal.addEventListener('abort', abort, { once: true });
          const done = (fn) => (v) => { ctx.signal.removeEventListener('abort', abort); fn(v); };
          rs.on('data', (d) => onBytes(d.length));
          rs.on('error', done((e) => { ws.destroy(); reject(e); }));
          ws.on('error', done((e) => { rs.destroy(); reject(e); }));
          ws.on('close', done(resolve));
          rs.pipe(ws);
        });
      });
      if (tries > 0) U.release(out);
      return out;
    } catch (e) {
      if (tries > 0) U.release(out);
      if (e.code === 'EEXIST' || e.code === 'EISDIR') continue;
      if (e.code !== 'EEXIST') await U.removeQuietly(out).catch(() => {});
      throw e;
    }
  }
  throw new U.Nope('Too many files in this zip have the same name.');
}

async function extractZip(p, dest, ctx) {
  let z;
  try { z = await openZip(p); } catch { throw new U.Nope('This zip file is damaged, or it is not really a zip.'); }
  let skipped = 0;
  try {
    if (z.entryCount > MAX_ENTRIES) throw new U.Nope('This zip holds too many files to open safely.');
    let list;
    try { list = await listZip(z); } catch (e) { if (e.friendly) throw e; throw new U.Nope('This zip file is damaged.'); }
    if (list.some((x) => x.entry.isEncrypted())) throw new U.Nope('This zip has a password, so it cannot be opened.');
    const total = list.reduce((s, x) => s + x.entry.uncompressedSize, 0);
    if (total > MAX_TOTAL) throw new U.Nope(`This zip would unpack to ${U.human(total)}, which is too big to open safely.`);
    if (total > await freeSpace(dest)) throw new U.Nope(`This zip needs ${U.human(total)} of free space, and the disk does not have that much.`);
    let done = 0;
    const onBytes = (n) => { done += n; ctx.progress(done / (total || 1)); };
    for (const { entry, name } of list) {
      if (ctx.signal.aborted) throw new Error('Cancelled');
      const rel = safeRel(name);
      if (!rel) { skipped++; continue; }                     // a path that would escape the folder, or a device name
      const target = path.join(dest, ...rel.split('/').filter(Boolean));
      const inside = path.relative(dest, target);
      if (!inside || inside.startsWith('..') || path.isAbsolute(inside)) { skipped++; continue; }
      try {
        if (rel.endsWith('/')) { await fsp.mkdir(target, { recursive: true }); continue; }
        await fsp.mkdir(path.dirname(target), { recursive: true });
      } catch (e) {
        if (e.code === 'EEXIST' || e.code === 'ENOTDIR') { skipped++; continue; }   // a file is where a folder should be
        throw e;
      }
      let out;
      try { out = await writeEntry(z, entry, target, ctx, onBytes); }
      catch (e) {
        if (e.friendly || e.message === 'Cancelled' || e.code) throw e;
        throw new U.Nope('This zip file is damaged.');
      }
      try { const t = entry.getLastModDate(); await fsp.utimes(out, t, t); } catch { /* keep now */ }
    }
  } finally { z.close(); }
  return { skipped };
}

async function unzipOne(f, ctx) {
  if (f.isDir || f.ext !== 'zip') throw new U.Nope(`Only .zip files can be opened${f.ext ? `, not .${f.ext}` : ''}.`);
  const { dir, moved } = await U.writableDir(path.dirname(f.path));
  const tmp = path.join(dir, `~khalfan-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}.part`);
  await fsp.mkdir(tmp);
  try {
    const { skipped } = await extractZip(f.path, tmp, ctx);
    const top = await fsp.readdir(tmp, { withFileTypes: true });
    if (!top.length) throw new U.Nope(skipped ? 'Nothing in this zip was safe to unpack.' : 'The zip is empty.');
    let out;
    if (top.length === 1 && top[0].isDirectory()) {
      // one folder inside: put that folder beside the zip (no "folder inside a folder")
      out = await U.finalizeDir(path.join(tmp, top[0].name), dir, top[0].name);
      await U.removeQuietly(tmp);
    } else {
      out = await U.finalizeDir(tmp, dir, U.stemOf(f.path));
    }
    return { out, moved, skipped };
  } catch (e) { await U.removeQuietly(tmp); throw e; }
}

async function unzip(files, ctx) {
  const outputs = [], notes = [];
  let moved = false, skipped = 0;
  for (let i = 0; i < files.length; i++) {
    const sub = { ...ctx, progress: (p) => ctx.progress(p == null ? null : (i + p) / files.length) };
    const r = await unzipOne(files[i], sub);
    outputs.push(r.out); moved = moved || r.moved; skipped += r.skipped;
  }
  if (skipped) notes.push(`Skipped ${skipped} ${skipped === 1 ? 'entry' : 'entries'} with an unsafe name.`);
  return { outputs, moved, notes };
}

module.exports = { zipOne, zipEach, unzip, safeRel };
