'use strict';
// PDF tools. Images are placed with pdf-lib; Markdown, HTML and text are laid out by Chromium (printToPDF) in a
// hidden window whose session refuses every request that would leave the PC. Several PDFs merge into one.
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { fileURLToPath } = require('url');
const { PDFDocument } = require('pdf-lib');
const U = require('./util');
const image = require('./image');

const CONVERTIBLE = new Set(['image', 'pdf', 'markdown', 'html', 'text']);
const PRODUCER = 'Khalfan';

// ------------------------------------------------------------------ one file to a PDF in a scratch folder
async function imagesToPdf(files, ctx, out) {
  const doc = await PDFDocument.create();
  for (let i = 0; i < files.length; i++) {
    if (ctx.signal.aborted) throw new Error('Cancelled');
    ctx.progress(i / files.length);
    const f = files[i];
    const src = await image.readable(f, ctx);
    try {
      const meta = await image.img(src.input).metadata();
      let transparent = false;
      if (meta.hasAlpha) { try { transparent = !(await image.img(src.input).stats()).isOpaque; } catch { transparent = true; } }
      const p = image.img(src.input).rotate().resize({ width: 3000, height: 3000, fit: 'inside', withoutEnlargement: true });
      const buf = transparent ? await p.png().toBuffer() : await p.flatten({ background: '#ffffff' }).jpeg({ quality: 90, mozjpeg: true }).toBuffer();
      const emb = transparent ? await doc.embedPng(buf) : await doc.embedJpg(buf);
      const k = 842 / Math.max(emb.width, emb.height);          // the long side as long as an A4 page
      const page = doc.addPage([emb.width * k, emb.height * k]);
      page.drawImage(emb, { x: 0, y: 0, width: emb.width * k, height: emb.height * k });
    } catch (e) {
      if (e.friendly || e.message === 'Cancelled') throw e;
      throw new U.Nope(`${f.name}: this picture could not be read.`);
    } finally { await src.cleanup(); }
  }
  doc.setProducer(PRODUCER); doc.setCreator(PRODUCER);
  await fsp.writeFile(out, await doc.save({ useObjectStreams: true }));
  return out;
}

// ---- Chromium layout for Markdown / HTML / text
const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const PRINT_CSS = `
  @page { size: A4; margin: 18mm 16mm 20mm; }
  html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  body { font-family: "Segoe UI Variable Text", "Segoe UI", Tahoma, "Noto Naskh Arabic", sans-serif; font-size: 11pt; line-height: 1.6; color: #1b1d22; margin: 0; }
  h1, h2, h3, h4 { line-height: 1.25; margin: 1.4em 0 .5em; color: #0f1115; break-after: avoid; }
  h1 { font-size: 22pt; margin-top: 0; } h2 { font-size: 16pt; border-bottom: 1px solid #e3e5ea; padding-bottom: .2em; } h3 { font-size: 13pt; }
  p, li { orphans: 3; widows: 3; } a { color: #2563eb; text-decoration: none; }
  code, pre, .mono { font-family: "Cascadia Code", Consolas, "Courier New", monospace; font-size: 9.5pt; }
  code { background: #f2f3f6; padding: .1em .35em; border-radius: 4px; }
  pre { background: #f6f7f9; border: 1px solid #e6e8ec; border-radius: 8px; padding: 10px 12px; white-space: pre-wrap; word-break: break-word; }
  pre code { background: none; padding: 0; }
  blockquote { margin: 1em 0; padding: .2em 1em; border-inline-start: 3px solid #cfd3da; color: #4a4f59; }
  table { border-collapse: collapse; width: 100%; margin: 1em 0; font-size: 10pt; } th, td { border: 1px solid #dfe2e7; padding: 5px 8px; text-align: start; } th { background: #f4f5f7; }
  img { max-width: 100%; } hr { border: 0; border-top: 1px solid #e3e5ea; margin: 2em 0; }
  .line { white-space: pre-wrap; word-break: break-word; min-height: 1.6em; }
`;
function page(body, baseDir, title) {
  const base = 'file:///' + encodeURI(baseDir.replace(/\\/g, '/')) + '/';
  return `<!doctype html><html><head><meta charset="utf-8"><base href="${base}"><title>${esc(title)}</title><style>${PRINT_CSS}</style></head><body dir="auto">${body}</body></html>`;
}

async function readText(p) {
  const buf = await fsp.readFile(p);
  if (buf[0] === 0xff && buf[1] === 0xfe) return buf.subarray(2).toString('utf16le');
  if (buf[0] === 0xfe && buf[1] === 0xff) { const b = Buffer.from(buf.subarray(2)); b.swap16(); return b.toString('utf16le'); }
  const s = buf.toString('utf8');
  return s.charCodeAt(0) === 0xfeff ? s.slice(1) : s;
}

async function markdownHtml(f) {
  const { marked } = require('marked');
  const md = await readText(f.path);
  let html = marked.parse(md, { gfm: true, breaks: false });
  html = html.replace(/<(p|h[1-6]|li|blockquote|td|th)>/g, '<$1 dir="auto">');
  return page(html, path.dirname(f.path), U.stemOf(f.path));
}

async function textHtml(f) {
  const t = await readText(f.path);
  const mono = f.ext !== 'txt';
  const body = t.replace(/\r\n?/g, '\n').split('\n').map((l) => `<div class="line${mono ? ' mono' : ''}" dir="auto">${esc(l) || '&nbsp;'}</div>`).join('');
  return page(body, path.dirname(f.path), f.name);
}

// ---- the offline session for the hidden print window
// Only local addresses load: data:, blob:, devtools:, and file: on this PC (never a network share). A file: address
// is allowed only for the page itself, and for pictures, style sheets and fonts inside the page's own folder (or the
// scratch folder); frames, objects and anything else from file: are cancelled, so other files on the PC cannot end
// up inside the PDF. Everything else is cancelled before it starts. A dead proxy is set as a second wall.
const SESSION_NAME = 'khalfan-print-offline';
const FILE_TYPES = new Set(['image', 'stylesheet', 'font']);
let printSes = null;
let proxyReady = null;
let watcher = null;                                  // test hook: called with (url, allowed, resourceType)
const rules = new Map();                             // webContents id -> { main, dirs } for each print job

function localUrl(u) {
  let url;
  try { url = new URL(u); } catch { return false; }
  if (url.protocol === 'data:' || url.protocol === 'blob:' || url.protocol === 'devtools:') return true;
  if (url.protocol === 'file:') return url.host === '' || url.host.toLowerCase() === 'localhost';
  return false;
}

const norm = (p) => path.resolve(p).toLowerCase();
function inside(p, dir) {
  const rel = path.relative(norm(dir), norm(p));
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function allowed(details) {
  if (!localUrl(details.url)) return false;
  const url = new URL(details.url);
  if (url.protocol !== 'file:') return true;
  const rule = rules.get(details.webContentsId);
  if (!rule) return false;
  let p;
  try { p = fileURLToPath(url.href.replace(/^file:\/\/localhost\//i, 'file:///')); } catch { return false; }
  if (details.resourceType === 'mainFrame') return norm(p) === norm(rule.main);
  if (!FILE_TYPES.has(details.resourceType)) return false;
  return rule.dirs.some((d) => inside(p, d));
}

function printSession() {
  if (printSes) return printSes;
  const { session } = require('electron');
  const ses = session.fromPartition(SESSION_NAME, { cache: false });
  ses.webRequest.onBeforeRequest((details, cb) => {
    let ok = false;
    try { ok = allowed(details); } catch { ok = false; }
    if (watcher) { try { watcher(details.url, ok, details.resourceType); } catch { /* ignore */ } }
    cb({ cancel: !ok });
  });
  ses.setPermissionRequestHandler((wc, perm, cb) => cb(false));
  ses.setPermissionCheckHandler(() => false);
  ses.on('will-download', (e) => e.preventDefault());
  try { ses.setSpellCheckerEnabled(false); } catch { /* not available */ }
  proxyReady = ses.setProxy({ mode: 'fixed_servers', proxyRules: 'socks5://127.0.0.1:9', proxyBypassRules: '<-loopback>' }).catch(() => {});
  printSes = ses;
  return ses;
}

// main: the file the window opens; dirs: folders whose pictures, style sheets and fonts it may use.
async function printToPdf(main, dirs, out, ctx, opts = {}) {
  const { BrowserWindow } = require('electron');
  const ses = printSession();
  await proxyReady;
  const w = new BrowserWindow({
    show: false, width: 1024, height: 1400,
    webPreferences: {
      session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false, webgl: false,
      plugins: false, spellcheck: false, backgroundThrottling: false, navigateOnDragDrop: false,
    },
  });
  const wcId = w.webContents.id;
  rules.set(wcId, { main, dirs });
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));  w.webContents.on('will-navigate', (e) => e.preventDefault());
  w.webContents.on('will-redirect', (e) => e.preventDefault());
  const abort = () => { try { w.destroy(); } catch { /* gone */ } };
  ctx.signal.addEventListener('abort', abort, { once: true });
  let timer;
  try {
    ctx.progress(null);
    await Promise.race([
      w.loadFile(main).catch(() => { throw new U.Nope('The page could not be opened.'); }),
      new Promise((_, rej) => { timer = setTimeout(() => rej(new U.Nope('The page took too long to load.')), 45000); }),
    ]);
    if (ctx.signal.aborted) throw new Error('Cancelled');
    await new Promise((r) => setTimeout(r, opts.settle || 250));
    const data = await w.webContents.printToPDF({ printBackground: true, pageSize: 'A4', preferCSSPageSize: true, generateDocumentOutline: true });
    const doc = await PDFDocument.load(data, { updateMetadata: false });
    doc.setProducer(PRODUCER); doc.setCreator(PRODUCER);
    await fsp.writeFile(out, await doc.save({ useObjectStreams: true }));
    return out;
  } catch (e) {
    if (ctx.signal.aborted) throw new Error('Cancelled');
    throw e;
  } finally {
    clearTimeout(timer); ctx.signal.removeEventListener('abort', abort);
    if (!w.isDestroyed()) w.destroy();
    rules.delete(wcId);
  }
}

async function chromiumToPdf(f, ctx, dir) {
  const out = path.join(dir, U.stemOf(f.path) + '.pdf');
  if (f.kind === 'html') return printToPdf(f.path, [path.dirname(f.path)], out, ctx, { settle: 600 });
  const html = f.kind === 'markdown' ? await markdownHtml(f) : await textHtml(f);
  const tmpHtml = path.join(dir, 'page.html');
  await fsp.writeFile(tmpHtml, html, 'utf8');
  return printToPdf(tmpHtml, [path.dirname(f.path), dir], out, ctx);
}

// Any convertible file -> a PDF path in dir (a PDF is returned as it is).
async function oneToPdf(f, ctx, dir) {
  switch (f.kind) {
    case 'pdf': return f.path;
    case 'image': return imagesToPdf([f], ctx, path.join(dir, U.stemOf(f.path) + '.pdf'));
    case 'markdown': case 'html': case 'text': return chromiumToPdf(f, ctx, dir);
    default: throw new U.Nope(`${f.name} cannot be turned into a PDF.`);
  }
}

async function mergePdfs(paths, out, ctx) {
  const doc = await PDFDocument.create();
  for (let i = 0; i < paths.length; i++) {
    if (ctx.signal.aborted) throw new Error('Cancelled');
    ctx.progress(i / paths.length);
    let src;
    try { src = await PDFDocument.load(await fsp.readFile(paths[i]), { updateMetadata: false }); }
    catch (e) {
      if (e.code) throw e;
      if (/encrypt/i.test(e.message)) throw new U.Nope(`${path.basename(paths[i])} is password-locked, so it cannot be merged.`);
      throw new U.Nope(`${path.basename(paths[i])} is not a readable PDF.`);
    }
    const pages = await doc.copyPages(src, src.getPageIndices());
    for (const pg of pages) doc.addPage(pg);
  }
  doc.setProducer(PRODUCER); doc.setCreator(PRODUCER);
  await fsp.writeFile(out, await doc.save({ useObjectStreams: true }));
  return out;
}

// Copy a finished scratch file next to the original, under a name that is free.
async function place(src, f, stem, suffix) {
  const { dir, moved } = await U.writableDir(path.dirname(f.path));
  const tmp = U.tempIn(dir, 'pdf');
  await fsp.copyFile(src, tmp, fs.constants.COPYFILE_EXCL);
  const out = await U.finalize(tmp, dir, stem, 'pdf', suffix);
  return { out, moved };
}

const groupStem = (files) => files.length === 1 ? U.stemOf(files[0].path) : `${U.stemOf(files[0].path)} and ${files.length - 1} more`;

// ------------------------------------------------------------------ actions
// Each file to its own PDF.
async function eachToPdf(files, ctx) {
  const outputs = [], notes = [];
  let moved = false;
  const dir = await U.scratch();
  try {
    for (let i = 0; i < files.length; i++) {
      const f = files[i];
      const sub = { ...ctx, progress: (p) => ctx.progress(p == null ? null : (i + p) / files.length) };
      if (f.kind === 'pdf') { notes.push(`${files.length > 1 ? f.name + ': ' : ''}Already a PDF.`); continue; }
      const one = await oneToPdf(f, sub, await fsp.mkdtemp(path.join(dir, 'f')));
      const r = await place(one, f, U.stemOf(f.path), '');
      outputs.push(r.out); moved = moved || r.moved;
    }
  } finally { await U.removeQuietly(dir); }
  return { outputs, moved, notes };
}

// Everything, in name order, into one PDF.
async function mergeAll(files, ctx) {
  if (files.length === 1) return eachToPdf(files, ctx);
  const sorted = [...files].sort(U.byName);
  const dir = await U.scratch();
  try {
    const parts = [];
    for (let i = 0; i < sorted.length; i++) {
      const sub = { ...ctx, progress: (p) => ctx.progress(p == null ? null : 0.9 * (i + p) / sorted.length) };
      parts.push(await oneToPdf(sorted[i], sub, await fsp.mkdtemp(path.join(dir, 'f'))));
    }
    const merged = await mergePdfs(parts, path.join(dir, 'merged.pdf'), { ...ctx, progress: (p) => ctx.progress(0.9 + 0.1 * p) });
    const r = await place(merged, sorted[0], groupStem(sorted), '');
    return { outputs: [r.out], moved: r.moved, notes: [] };
  } finally { await U.removeQuietly(dir); }
}

// The direct drop: several images become one PDF, several PDFs merge, anything else gets its own PDF.
async function smart(files, ctx) {
  // one PDF among other files: everything goes into one PDF, in name order, so the PDF is never left out
  if (files.filter((f) => f.kind === 'pdf').length === 1 && files.length > 1) return mergeAll(files, ctx);
  const images = files.filter((f) => f.kind === 'image').sort(U.byName);
  const pdfs = files.filter((f) => f.kind === 'pdf').sort(U.byName);
  const others = files.filter((f) => f.kind !== 'image' && f.kind !== 'pdf');
  const outputs = [], notes = [];
  let moved = false;
  const steps = (images.length ? 1 : 0) + (pdfs.length > 1 ? 1 : 0) + others.length || 1;
  let step = 0;
  const sub = () => { const s = step++; return { ...ctx, progress: (p) => ctx.progress(p == null ? null : (s + p) / steps) }; };
  const dir = await U.scratch();
  try {
    if (images.length) {
      const one = await imagesToPdf(images, sub(), path.join(dir, 'images.pdf'));
      const r = await place(one, images[0], groupStem(images), ''); outputs.push(r.out); moved = moved || r.moved;
    }
    if (pdfs.length > 1) {
      const m = await mergePdfs(pdfs.map((f) => f.path), path.join(dir, 'merged.pdf'), sub());
      const r = await place(m, pdfs[0], groupStem(pdfs), ''); outputs.push(r.out); moved = moved || r.moved;
    } else if (pdfs.length === 1 && files.length === 1) notes.push('Already a PDF. Drop several PDFs to merge them.');
    for (const f of others) {
      const one = await oneToPdf(f, sub(), await fsp.mkdtemp(path.join(dir, 'f')));
      const r = await place(one, f, U.stemOf(f.path), ''); outputs.push(r.out); moved = moved || r.moved;
    }
  } finally { await U.removeQuietly(dir); }
  return { outputs, moved, notes };
}

// Test hook: watch every address the print window tries to load, with the verdict. Pass null to stop.
function watchRequests(fn) { watcher = typeof fn === 'function' ? fn : null; }

module.exports = { smart, eachToPdf, mergeAll, oneToPdf, readText, CONVERTIBLE, printSession, localUrl, watchRequests };
