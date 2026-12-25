'use strict';
// Shared helpers for every tool. Two promises:
//   1. A tool never changes, moves, overwrites or deletes your file. Every result is a NEW file beside it.
//      (Rename and Recycle Bin are the only exceptions, and only when the person picks them.)
//   2. Nothing leaves this PC. Every tool runs offline and starts no other programs.
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const crypto = require('crypto');

// ------------------------------------------------------------------ what a file is
const KINDS = {
  image: ['jpg', 'jpeg', 'jfif', 'png', 'webp', 'gif', 'tif', 'tiff', 'avif'],
  pdf: ['pdf'],
  office: ['doc', 'docx', 'odt', 'rtf', 'xls', 'xlsx', 'ods', 'csv', 'ppt', 'pptx', 'odp', 'pps', 'ppsx', 'wpd'],
  markdown: ['md', 'markdown'],
  html: ['html', 'htm'],
  text: ['txt', 'log', 'json', 'xml', 'yaml', 'yml', 'ini', 'cfg', 'srt', 'vtt', 'js', 'py', 'css', 'sql', 'ps1', 'sh', 'bat'],
  archive: ['zip'],
};
const KIND_OF = new Map();
for (const [k, list] of Object.entries(KINDS)) for (const e of list) KIND_OF.set(e, k);

function extOf(p) { return path.extname(p).slice(1).toLowerCase(); }
function stemOf(p) { const b = path.basename(p); const e = path.extname(b); return e ? b.slice(0, -e.length) : b; }
function kindOf(p) { return KIND_OF.get(extOf(p)) || 'other'; }

async function describe(p) {
  const st = await fsp.stat(p);
  const isDir = st.isDirectory();
  const ext = isDir ? '' : extOf(p);
  return { path: p, name: path.basename(p), ext, isDir, size: isDir ? 0 : st.size, kind: isDir ? 'folder' : (KIND_OF.get(ext) || 'other') };
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
function byName(a, b) { return collator.compare(a.name, b.name); }

// ------------------------------------------------------------------ never overwrite
const reserved = new Set();                       // names picked by jobs still running in this process

async function exists(p) { try { await fsp.access(p); return true; } catch { return false; } }

// "photo.jpg" + suffix "small" -> "photo (small).jpg", then "photo (small 2).jpg", ...
// no suffix -> "photo.pdf", then "photo (2).pdf", ...
async function freePath(dir, stem, ext, suffix) {
  const dot = ext ? (ext.startsWith('.') ? ext : '.' + ext) : '';
  for (let n = 1; n < 10000; n++) {
    let name;
    if (suffix) name = n === 1 ? `${stem} (${suffix})${dot}` : `${stem} (${suffix} ${n})${dot}`;
    else name = n === 1 ? `${stem}${dot}` : `${stem} (${n})${dot}`;
    const full = path.join(dir, name);
    if (reserved.has(full.toLowerCase())) continue;
    if (await exists(full)) continue;
    reserved.add(full.toLowerCase());
    return full;
  }
  throw new Nope('Could not find a free file name.');
}
function release(p) { if (p) reserved.delete(p.toLowerCase()); }

// A folder we may write into: next to the original, or the Downloads folder if that one is read-only.
async function canWrite(dir) {
  const probe = path.join(dir, `~khalfan-${crypto.randomBytes(4).toString('hex')}.probe`);
  try { await fsp.writeFile(probe, '', { flag: 'wx' }); } catch { return false; }
  await fsp.unlink(probe).catch(() => {});
  return true;
}
let fallbackOverride = null;                      // for tests: where results go when the folder is read-only
function setFallbackDirs(list) { fallbackOverride = Array.isArray(list) ? list : null; }
function fallbackDirs() {
  if (fallbackOverride) return fallbackOverride;
  const list = [];
  try { const { app } = require('electron'); if (app && app.getPath) list.push(app.getPath('downloads')); } catch { /* not in the app */ }
  list.push(path.join(os.homedir(), 'Downloads'));
  return [...new Set(list)];
}
async function writableDir(dir) {
  if (await canWrite(dir)) return { dir, moved: false };
  for (const d of fallbackDirs()) if (await canWrite(d)) return { dir: d, moved: true };
  throw new Nope('This folder cannot be written to, and neither can the Downloads folder.');
}

// A temporary path in the target folder (same drive, so the final rename is instant).
function tempIn(dir, ext) {
  const dot = ext ? (ext.startsWith('.') ? ext : '.' + ext) : '';
  return path.join(dir, `~khalfan-${crypto.randomBytes(5).toString('hex')}.part${dot}`);
}

// Move a finished temp file to its final name without ever replacing an existing file.
// A hard link fails if the name is taken (atomic); where links are not supported, check-then-rename.
async function finalize(tmp, dir, stem, ext, suffix) {
  for (let tries = 0; tries < 50; tries++) {
    const out = await freePath(dir, stem, ext, suffix);
    try { await fsp.link(tmp, out); }
    catch (e) {
      if (e.code === 'EEXIST' || await exists(out)) { release(out); continue; }
      try { await fsp.rename(tmp, out); }
      catch (e2) { release(out); await removeQuietly(tmp); throw e2; }
      release(out);
      return out;
    }
    // linked: the result is saved; letting go of the temp name is best effort (a scanner may hold it briefly)
    release(out);
    await unlinkSoon(tmp);
    return out;
  }
  await removeQuietly(tmp);
  throw new Nope('Could not save the result.');
}

async function unlinkSoon(p) {
  for (let i = 0; i < 5; i++) {
    try { await fsp.unlink(p); return; }
    catch (e) { if (e.code === 'ENOENT') return; await new Promise((r) => setTimeout(r, 150 * (i + 1))); }
  }
}

// Same for a finished temp folder.
async function finalizeDir(tmpDir, dir, name) {
  for (let tries = 0; tries < 50; tries++) {
    const out = await freePath(dir, name, '', '');
    try { await fsp.rename(tmpDir, out); release(out); return out; }
    catch (e) {
      release(out);
      if (e.code === 'EEXIST' || e.code === 'ENOTEMPTY' || await exists(out)) continue;
      throw e;
    }
  }
  throw new Nope('Could not save the folder.');
}

async function removeQuietly(p) { try { await fsp.rm(p, { recursive: true, force: true }); } catch { /* ignore */ } }

// A private scratch folder for one job, in the temp folder, outside the user's folders.
async function scratch() {
  const d = path.join(os.tmpdir(), 'khalfan', crypto.randomBytes(6).toString('hex'));
  await fsp.mkdir(d, { recursive: true });
  return d;
}

function human(bytes) {
  if (bytes == null) return '';
  const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0, n = bytes;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return `${n >= 100 || i === 0 ? Math.round(n) : n.toFixed(1)} ${u[i]}`;
}

async function sizeOf(p) { try { return (await fsp.stat(p)).size; } catch { return 0; } }

// A friendly error the panel can show as is.
class Nope extends Error { constructor(msg) { super(msg); this.friendly = true; } }

// Turns any error into a short sentence without paths or stack details.
const CODES = {
  ENOENT: 'A file or folder was not there any more.',
  EACCES: 'Windows did not allow access to a file or folder.',
  EPERM: 'Windows did not allow access to a file or folder.',
  EBUSY: 'A file is in use by another program. Close it and try again.',
  ENOSPC: 'The disk is full.',
  EROFS: 'The disk is read-only.',
  EMFILE: 'Too many files are open. Try again in a moment.',
  ENAMETOOLONG: 'A file name or path is too long for Windows.',
  EISDIR: 'A folder is in the way of a file.',
  ENOTDIR: 'A file is in the way of a folder.',
};
function friendly(e) {
  if (!e) return 'Something went wrong.';
  if (e.friendly) return e.message;
  if (e.code && CODES[e.code]) return CODES[e.code];
  return e.code ? `Something went wrong (${String(e.code).replace(/[^A-Z0-9_]/gi, '').slice(0, 24)}).` : 'Something went wrong.';
}

module.exports = {
  KINDS, KIND_OF, extOf, stemOf, kindOf, describe, byName, exists, freePath, release, writableDir, setFallbackDirs, fallbackDirs, tempIn,
  finalize, finalizeDir, removeQuietly, scratch, human, sizeOf, Nope, friendly,
};
