'use strict';
// Paths to the clipboard, rename, and Recycle Bin. Rename and Recycle Bin change the person's own file, so they
// only ever run when the person picks them.
const fsp = require('fs').promises;
const path = require('path');
const U = require('./util');

function copyPaths(kind) {
  return async (files, ctx) => {
    const sorted = [...files].sort(U.byName);
    let lines;
    if (kind === 'quoted') lines = sorted.map((f) => `"${f.path}"`);
    else if (kind === 'name') lines = sorted.map((f) => f.name);
    else lines = sorted.map((f) => f.path);
    const text = lines.join('\r\n');
    ctx.clipboard(text);
    const what = kind === 'name' ? 'name' : 'path';
    const notes = [lines.length === 1 ? `Copied: ${lines[0]}` : `Copied ${lines.length} ${what}s.`];
    return { outputs: [], copied: text, notes };
  };
}

// ------------------------------------------------------------------ rename and Recycle Bin
const BAD_NAME = /[<>:"/\\|?*\x00-\x1f]/;
const RESERVED = /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])\s*(\..*)?$/i;
function cleanName(raw) {
  const name = String(raw == null ? '' : raw).trim().replace(/[. ]+$/, '');
  if (!name) throw new U.Nope('The new name is empty.');
  if (BAD_NAME.test(name)) throw new U.Nope('A name cannot contain < > : " / \\ | ? *');
  if (RESERVED.test(name)) throw new U.Nope(`Windows does not allow the name ${name}.`);
  if (name.length > 200) throw new U.Nope('That name is too long.');
  return name;
}

function taken() { const x = new Error('taken'); x.code = 'EEXIST'; return x; }
async function statOf(p) { try { return await fsp.stat(p, { bigint: true }); } catch { return null; } }

// Moves from to target, never replacing a file that is there. When the target name already points at the same
// file (a change of capitals only), a plain rename is used. Otherwise, for files, a hard link fails when the name
// is taken, so that is the safe way; folders (and disks without links) check first.
async function moveNoReplace(from, target, isDir) {
  const a = await statOf(from), b = await statOf(target);
  if (b) {
    if (a && a.dev === b.dev && a.ino === b.ino && a.ino !== 0n) return fsp.rename(from, target);
    throw taken();
  }
  if (!isDir) {
    try { await fsp.link(from, target); }
    catch (e) {
      if (e.code === 'EEXIST' || await U.exists(target)) throw taken();
      return fsp.rename(from, target);
    }
    try { await fsp.unlink(from); }
    catch {
      // the old name could not be let go (a read-only file, say): undo the link, then a plain rename
      await fsp.unlink(target);
      if (await U.exists(target)) throw taken();
      return fsp.rename(from, target);
    }
    return;
  }
  if (await U.exists(target)) throw taken();
  return fsp.rename(from, target);
}

// The typed name split into stem and extension. A typed extension counts only when it is the file's own or a
// known file type, so "Invoice v1.2" or "Trip 12.03" stay whole. Several files always keep their own extension.
function splitName(want, f, several) {
  const own = f.isDir ? '' : path.extname(f.name);
  const typed = path.extname(want);
  const known = typed && /^\.[a-z0-9]{1,6}$/i.test(typed)
    && (typed.toLowerCase() === own.toLowerCase() || U.KIND_OF.has(typed.slice(1).toLowerCase()));
  if (f.isDir || !known) return { stem: want, ext: own };
  return { stem: want.slice(0, -typed.length) || want, ext: several ? own : typed };
}

// Rename in place. No extension typed: the file keeps its own. Several files: "Name 1.jpg", "Name 2.jpg"... in name
// order, each keeping its own type. A name that is taken is never overwritten.
async function rename(files, ctx, opts = {}) {
  const want = cleanName(opts.name);
  const several = files.length > 1;
  const list = several ? [...files].sort(U.byName) : files;
  const outputs = [], notes = [];
  for (let i = 0; i < list.length; i++) {
    const f = list[i];
    const { stem, ext } = splitName(want, f, several);
    const name = several ? `${stem} ${i + 1}${ext}` : `${stem}${ext}`;
    const target = path.join(path.dirname(f.path), name);
    if (target === f.path) { notes.push(several ? `${f.name}: same name.` : 'It already has that name.'); continue; }
    try { await moveNoReplace(f.path, target, f.isDir); }
    catch (e) {
      if (e.code !== 'EEXIST') throw e;
      if (!several) throw new U.Nope(`There is already a file called ${name} there.`);
      notes.push(`${name} is taken, so ${f.name} kept its name.`); continue;
    }
    outputs.push(target);
  }
  return { outputs, notes };
}

// Delete = move to the Recycle Bin (it can be restored from there). Never a hard delete.
function makeTrash(trashItem) {
  return async (files) => {
    const put = trashItem || ((p) => require('electron').shell.trashItem(p));
    for (const f of files) {
      try { await put(f.path); }
      catch (e) { if (e.friendly || e.code) throw e; throw new U.Nope('Windows could not move it to the Recycle Bin.'); }
    }
    return { outputs: [], done: true, notes: [`Moved ${files.length === 1 ? files[0].name : files.length + ' items'} to the Recycle Bin.`] };
  };
}

module.exports = {
  rename, trash: makeTrash(null), makeTrash, cleanName, splitName,
  copyPath: copyPaths('full'), copyQuoted: copyPaths('quoted'), copyName: copyPaths('name'),
};
