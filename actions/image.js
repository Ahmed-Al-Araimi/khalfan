'use strict';
// Picture tools with sharp (libvips). "Clean" removes location and camera data WITHOUT re-compressing JPEG and PNG
// files (the pixels stay byte-identical), unless the photo must be turned upright first.
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const sharp = require('sharp');
const U = require('./util');

sharp.cache(false);                                  // never hold the user's files open after a job

// ------------------------------------------------------------------ opening
// Returns { input, cleanup } where input is something sharp can read. Kept as a step so callers stay the same.
async function readable(f) {
  return { input: f.path, cleanup: async () => {} };
}

function img(input, opts = {}) { return sharp(input, { failOn: 'none', limitInputPixels: 2 ** 31, ...opts }); }

async function isTransparent(input, meta) {
  if (!meta.hasAlpha) return false;
  try { const s = await img(input).stats(); return !s.isOpaque; } catch { return true; }
}

// The format a resized copy keeps: the same as the original where that makes sense.
function keepFormat(ext, transparent) {
  if (['jpg', 'jpeg', 'jfif'].includes(ext)) return 'jpg';
  if (ext === 'png') return 'png';
  if (ext === 'webp') return 'webp';
  if (ext === 'avif') return 'avif';
  if (ext === 'gif') return 'gif';
  return transparent ? 'png' : 'jpg';
}

function encode(pipeline, fmt) {
  switch (fmt) {
    case 'jpg': return pipeline.jpeg({ quality: 88, mozjpeg: true });
    case 'png': return pipeline.png({ compressionLevel: 9, adaptiveFiltering: true });
    case 'webp': return pipeline.webp({ quality: 85, effort: 5 });
    case 'avif': return pipeline.avif({ quality: 60, effort: 4 });
    case 'gif': return pipeline.gif();
    default: return pipeline.jpeg({ quality: 88, mozjpeg: true });
  }
}

async function save(pipeline, f, fmt, suffix) {
  const { dir, moved } = await U.writableDir(path.dirname(f.path));
  const tmp = U.tempIn(dir, fmt);
  try { await pipeline.toFile(tmp); }
  catch (e) { await U.removeQuietly(tmp); throw e; }
  const out = await U.finalize(tmp, dir, U.stemOf(f.path), fmt, suffix);
  return { out, moved };
}

// Run fn on each image, with progress across all of them. fn returns { out, moved } or { skip: 'reason' }.
async function each(files, ctx, fn) {
  const outputs = [], notes = [];
  let moved = false;
  for (let i = 0; i < files.length; i++) {
    if (ctx.signal.aborted) throw new Error('Cancelled');
    ctx.progress(i / files.length);
    const f = files[i];
    const src = await readable(f, ctx);
    try {
      let r;
      try { r = await fn(f, src.input); }
      catch (e) {
        if (e.friendly || e.code || e.message === 'Cancelled') throw e;
        throw new U.Nope(`${files.length > 1 ? f.name + ': ' : ''}This picture could not be read.`);
      }
      if (r.skip) notes.push(files.length > 1 ? `${f.name}: ${r.skip}` : r.skip);
      else { outputs.push(r.out); moved = moved || r.moved; if (r.note) notes.push(r.note); }
    } finally { await src.cleanup(); }
  }
  ctx.progress(1);
  return { outputs, moved, notes };
}

// ------------------------------------------------------------------ actions
// Smaller copy for sharing: at most 2048 px, JPEG (or a palette PNG when it has see-through parts), no metadata.
async function shrink(files, ctx) {
  return each(files, ctx, async (f, input) => {
    const meta = await img(input).metadata();
    const transparent = await isTransparent(input, meta);
    const fmt = transparent ? 'png' : 'jpg';
    let p = img(input).rotate().resize({ width: 2048, height: 2048, fit: 'inside', withoutEnlargement: true });
    p = transparent ? p.png({ palette: true, quality: 80, effort: 8, compressionLevel: 9 }) : p.jpeg({ quality: 80, mozjpeg: true });
    const r = await save(p, f, fmt, 'small');
    const before = f.size, after = await U.sizeOf(r.out);
    if (after >= before * 0.97) { await U.removeQuietly(r.out); return { skip: 'Already small. Nothing to gain.' }; }
    return r;
  });
}

function convertTo(fmt) {
  return (files, ctx) => each(files, ctx, async (f, input) => {
    const same = (fmt === 'jpg' && ['jpg', 'jpeg', 'jfif'].includes(f.ext)) || f.ext === fmt;
    if (same) return { skip: `Already a ${fmt.toUpperCase()}.` };
    const meta = await img(input).metadata();
    const animated = (meta.pages || 1) > 1 && (fmt === 'webp' || fmt === 'gif');
    let p = img(input, animated ? { animated: true } : {}).rotate().keepIccProfile();
    if (fmt === 'jpg') p = p.flatten({ background: '#ffffff' });
    return save(encode(p, fmt), f, fmt, '');
  });
}

function resizeTo(px) {
  return (files, ctx) => each(files, ctx, async (f, input) => {
    const meta = await img(input).metadata();
    const turned = (meta.orientation || 1) >= 5;
    const w = turned ? meta.height : meta.width, h = turned ? meta.width : meta.height;
    if (Math.max(w, h) <= px) return { skip: `Already ${Math.max(w, h)} px, smaller than ${px}.` };
    const transparent = await isTransparent(input, meta);
    const fmt = keepFormat(f.ext, transparent);
    let p = img(input).rotate().resize({ width: px, height: px, fit: 'inside', withoutEnlargement: true }).keepIccProfile();
    if (fmt === 'jpg') p = p.flatten({ background: '#ffffff' });
    return save(encode(p, fmt), f, fmt, `${px}`);
  });
}

// Square for Instagram: the whole picture, centred on a blurred, darker copy of itself.
async function square(files, ctx) {
  return each(files, ctx, async (f, input) => {
    const base = await img(input).rotate().toBuffer({ resolveWithObject: true });
    const { width: w, height: h } = base.info;
    if (Math.abs(w - h) <= 2) return { skip: 'Already square.' };
    const S = Math.min(Math.max(w, h), 2160);
    const bg = await img(base.data).resize(S, S, { fit: 'cover' }).blur(Math.max(20, S / 40)).modulate({ brightness: 0.72, saturation: 1.1 }).toBuffer();
    const fg = await img(base.data).resize(S, S, { fit: 'inside' }).toBuffer();
    const p = img(bg).composite([{ input: fg, gravity: 'centre' }]).jpeg({ quality: 90, mozjpeg: true });
    return save(p, f, 'jpg', 'square');
  });
}

// ------------------------------------------------------------------ clean (remove location and camera data)
// JPEG: drop APP1 (EXIF, XMP), APP13 (IPTC/Photoshop), COM and the other APPn blocks; keep JFIF (APP0),
// the colour profile (APP2 ICC_PROFILE) and Adobe (APP14, needed for CMYK colours). The image data is untouched.
function cleanJpeg(buf) {
  if (buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  const parts = [buf.subarray(0, 2)];
  let i = 2, removed = 0;
  while (i < buf.length) {
    if (buf[i] !== 0xff) return null;
    const m = buf[i + 1];
    if (m === 0xff) { i++; continue; }                                 // fill byte
    if (m === 0xd8 || (m >= 0xd0 && m <= 0xd7) || m === 0x01) { parts.push(buf.subarray(i, i + 2)); i += 2; continue; }
    if (m === 0xda) { parts.push(buf.subarray(i)); break; }           // start of scan: the rest is image data
    const len = buf.readUInt16BE(i + 2);
    const seg = buf.subarray(i, i + 2 + len);
    let keep = true;
    if (m >= 0xe1 && m <= 0xef) {
      const id = seg.subarray(4, 16).toString('latin1');
      keep = (m === 0xe2 && id.startsWith('ICC_PROFILE')) || (m === 0xee && id.startsWith('Adobe'));
    } else if (m === 0xfe) keep = false;
    if (keep) parts.push(seg); else removed++;
    i += 2 + len;
  }
  return { data: Buffer.concat(parts), removed };
}

// PNG: drop text chunks, the EXIF chunk and the timestamp. Pixels untouched.
function cleanPng(buf) {
  const sig = buf.subarray(0, 8);
  if (sig.toString('hex') !== '89504e470d0a1a0a') return null;
  const parts = [sig];
  let i = 8, removed = 0;
  const DROP = new Set(['tEXt', 'zTXt', 'iTXt', 'eXIf', 'tIME']);
  while (i + 8 <= buf.length) {
    const len = buf.readUInt32BE(i);
    const type = buf.subarray(i + 4, i + 8).toString('latin1');
    const chunk = buf.subarray(i, i + 12 + len);
    if (DROP.has(type)) removed++; else parts.push(chunk);
    i += 12 + len;
    if (type === 'IEND') break;
  }
  return { data: Buffer.concat(parts), removed };
}

async function clean(files, ctx) {
  return each(files, ctx, async (f, input) => {
    const meta = await img(input).metadata();
    const isJpeg = ['jpg', 'jpeg', 'jfif'].includes(f.ext) && input === f.path;
    const isPng = f.ext === 'png' && input === f.path;
    if ((isJpeg && (meta.orientation || 1) === 1) || isPng) {
      const buf = await fsp.readFile(f.path);
      const r = isJpeg ? cleanJpeg(buf) : cleanPng(buf);
      if (r) {
        if (!r.removed) return { skip: 'No location or camera data in it.' };
        const { dir, moved } = await U.writableDir(path.dirname(f.path));
        const tmp = U.tempIn(dir, f.ext);
        try { await fsp.writeFile(tmp, r.data, { flag: 'wx' }); }
        catch (e) { await U.removeQuietly(tmp); throw e; }
        const out = await U.finalize(tmp, dir, U.stemOf(f.path), f.ext, 'clean');
        return { out, moved };
      }
    }
    // everything else, or a photo that must be turned upright: re-encode at high quality (sharp drops metadata)
    const transparent = await isTransparent(input, meta);
    const fmt = keepFormat(f.ext, transparent);
    let p = img(input).rotate().keepIccProfile();
    if (fmt === 'jpg') p = p.flatten({ background: '#ffffff' }).jpeg({ quality: 95, mozjpeg: true, chromaSubsampling: '4:4:4' });
    else p = encode(p, fmt);
    const r = await save(p, f, fmt, 'clean');
    return { ...r, note: (meta.orientation || 1) !== 1 ? 'Turned upright, then cleaned.' : undefined };
  });
}

module.exports = {
  shrink, square, clean, cleanJpeg, cleanPng,
  toJpg: convertTo('jpg'), toPng: convertTo('png'), toWebp: convertTo('webp'),
  to1920: resizeTo(1920), to1080: resizeTo(1080),
  readable, img,
};
