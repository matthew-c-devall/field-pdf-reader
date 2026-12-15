// Field PDF Reader v1 - runs entirely in the browser. No network calls except to this local folder.
import * as pdfjsLib from './vendor/pdfjs/pdf.min.mjs';

pdfjsLib.GlobalWorkerOptions.workerSrc = './vendor/pdfjs/pdf.worker.min.mjs';
const Tesseract = window.Tesseract;
const $ = (id) => document.getElementById(id);

// ---------- state ----------
// Several PDFs can be open at once. `S` always points at the document being viewed; every document keeps its own
// pages, zoom, scroll position and (for "This PDF" searches) its own search chain.
let docSeq = 0;
function mkDoc(name) { return { id: ++docSeq, name, doc: null, hash: null, pages: [], zoom: 1, zoomMode: 'fitw', current: 1, chain: [], activeHit: null, scrollTop: 0, status: 'opening', closed: false, sections: null, secState: 'pending', secInfo: null, pagesEl: null, thumbsEl: null, io: null, tio: null }; }
let S = mkDoc('');                       // placeholder until a PDF is open
const docs = [];                         // open documents, in tab order
const G = { chain: [], activeHit: null };// search chain used when the scope is "All open PDFs"
const allMode = () => !!settings.searchAll;
const Q = {                              // the search state in use right now
  get chain() { return (allMode() ? G : S).chain; }, set chain(v) { (allMode() ? G : S).chain = v; },
  get activeHit() { return (allMode() ? G : S).activeHit; }, set activeHit(v) { (allMode() ? G : S).activeHit = v; },
};
const scopePages = () => (allMode() ? docs.flatMap((d) => d.pages) : S.pages);
Object.defineProperty(window, '__S', { get: () => S }); window.__docs = docs;
const stats = { ocrPages: [] }; window.__stats = stats;

const settings = Object.assign({ autoOcr: true, scale: 3, psm: 11, workers: 'auto', case: false, word: false, look: true, scope: 'section', pages: 2, radius: 72, textMode: 'regions', vectorFallback: true, searchAll: false },
  JSON.parse(localStorage.getItem('fpr.settings') || '{}'));
if (!(settings.sv >= 2)) settings.workers = 'auto';   // v1.2: worker count is chosen from this computer's cores unless set again
// v1.4.3: "Same section" is the default refine scope. A saved "page" is the old default (it cannot be told apart from a choice), so it moves to the new default.
if (!(settings.sv >= 3)) { if (!settings.scope || settings.scope === 'page') settings.scope = 'section'; }
settings.sv = 3;   // v1.2: worker count is chosen from this computer's cores unless set again
function saveSettings() { localStorage.setItem('fpr.settings', JSON.stringify(settings)); }

// ---------- small utils ----------
function toast(msg, ms = 3000) { const t = $('toast'); t.textContent = msg; t.hidden = false; clearTimeout(t._h); t._h = setTimeout(() => (t.hidden = true), ms); }
const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const union = (a, b) => (a ? [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])] : b.slice());
function rectGap(a, b) { const dx = Math.max(0, a[0] - b[2], b[0] - a[2]); const dy = Math.max(0, a[1] - b[3], b[1] - a[3]); return Math.hypot(dx, dy); }
function overlapFrac(a, b) { // fraction of a covered by b
  const w = Math.min(a[2], b[2]) - Math.max(a[0], b[0]); const h = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
  if (w <= 0 || h <= 0) return 0; return (w * h) / Math.max(1e-6, (a[2] - a[0]) * (a[3] - a[1]));
}
async function hashBuffer(buf) {
  if (crypto?.subtle) { const d = await crypto.subtle.digest('SHA-256', buf); return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join(''); }
  let h = 2166136261 >>> 0; const u = new Uint8Array(buf); const step = Math.max(1, Math.floor(u.length / 2000000));
  for (let i = 0; i < u.length; i += step) { h ^= u[i]; h = Math.imul(h, 16777619) >>> 0; }
  return 'fnv' + h.toString(16) + '_' + u.length;
}

// ---------- IndexedDB picture-text cache ----------
let dbP = null;
function db() {
  if (!dbP) dbP = new Promise((res, rej) => {
    const r = indexedDB.open('field-pdf-reader', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('ocr');
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
  return dbP;
}
async function idb(mode, fn) { const d = await db(); return new Promise((res, rej) => { const tx = d.transaction('ocr', mode); const st = tx.objectStore('ocr'); const r = fn(st); tx.oncomplete = () => res(r?.result); tx.onerror = () => rej(tx.error); }); }
const ocrKey = (p) => `${p.d.hash}|${p.num}|s${settings.scale}|psm${settings.psm}`;
const cacheGet = (k) => idb('readonly', (st) => st.get(k)).catch(() => null);
const cachePut = (k, v) => idb('readwrite', (st) => st.put(v, k)).catch((e) => console.warn('cache put', e));

// v1.4.2: saved picture text of PDFs that were not opened for CACHE_MAX_AGE_DAYS days is forgotten automatically.
// Last-opened time per PDF is kept in the same store under the key "doc:<hash>" = { lastUsed, name }.
// Older saved pages (before v1.4.2) have no such record; then the newest "at" (time the page was read) counts as last used.
const CACHE_MAX_AGE_DAYS = 90;
const DAY_MS = 86400000;
const docKey = (hash) => 'doc:' + hash;
const keyHash = (k) => { k = String(k); if (k.startsWith('doc:')) return k.slice(4); const i = k.indexOf('|'); return i < 0 ? k : k.slice(0, i); };
const isDocKey = (k) => String(k).startsWith('doc:');
function touchDocUsed(hash, name) {
  if (!hash) return Promise.resolve();
  return idb('readwrite', (st) => st.put({ lastUsed: Date.now(), name: name || '' }, docKey(hash))).catch((e) => console.warn('cache touch', e));
}
// Walk every record once (cursor: no big array in memory). cb(key, value) ; resolves when done.
async function cacheScan(mode, cb) {
  const d = await db();
  return new Promise((res, rej) => {
    const tx = d.transaction('ocr', mode); const st = tx.objectStore('ocr');
    const req = st.openCursor(); let n = 0;
    req.onsuccess = () => { const c = req.result; if (!c) return; try { cb(c.key, c.value, c); } catch (e) { console.warn(e); } n++; c.continue(); };
    tx.oncomplete = () => res(n); tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error);
  });
}
const enc = new TextEncoder();
function valueBytes(v) {                        // approximate stored size: UTF-8 length of the JSON form
  try { return enc.encode(JSON.stringify(v)).length; } catch { return 0; }
}
// per-PDF summary of the saved picture text: Map hash -> { pages, bytes, lastUsed, name, hasDocRec }
async function cacheSummary() {
  const m = new Map();
  await cacheScan('readonly', (k, v) => {
    const h = keyHash(k); let e = m.get(h);
    if (!e) { e = { pages: 0, bytes: 0, lastUsed: 0, name: '', hasDocRec: false }; m.set(h, e); }
    if (isDocKey(k)) { e.hasDocRec = true; if (v && v.lastUsed) e.docUsed = Math.max(e.docUsed || 0, v.lastUsed); if (v && v.name && !e.name) e.name = v.name; return; }
    e.pages++; e.bytes += valueBytes(v) + String(k).length * 2;
    if (v && v.at) e.atMax = Math.max(e.atMax || 0, v.at);
    if (v && v.name && !e.name) e.name = v.name;
  });
  // the last-opened record wins; older saved pages (no such record) fall back to the newest read time "at"
  for (const e of m.values()) { e.lastUsed = e.hasDocRec ? (e.docUsed || e.atMax || 0) : (e.atMax || 0); if (!e.pages) e.empty = true; }
  return m;
}
function fmtSize(b) {
  if (b < 1024) return b + ' bytes';
  if (b < 1024 * 1024) return (b / 1024).toFixed(b < 10240 ? 1 : 0) + ' KB';
  return (b / 1048576).toFixed(1) + ' MB';
}
async function refreshCacheInfo() {
  const el = $('cacheSize'); if (!el) return;
  try {
    const m = await cacheSummary(); let bytes = 0, pdfs = 0, pages = 0;
    for (const e of m.values()) { if (!e.pages) continue; bytes += e.bytes; pdfs++; pages += e.pages; }
    el.textContent = pdfs ? `Saved picture text: ${fmtSize(bytes)} for ${pdfs} PDF${pdfs === 1 ? '' : 's'} (${fmtN(pages)} page${pages === 1 ? '' : 's'})` : 'Saved picture text: none';
    el.title = 'Approximate size of the saved picture text stored by this browser for this reader.';
  } catch (e) { el.textContent = 'Saved picture text: size not available'; }
}
const cleanup = { running: false, visible: false, removedPdfs: 0, removedPages: 0, ms: 0 };
// Forget saved picture text of PDFs not opened in CACHE_MAX_AGE_DAYS days. Runs quietly at startup; open PDFs are never touched.
async function cleanupOldCache(now = Date.now()) {
  if (cleanup.running) return cleanup;
  cleanup.running = true; const t0 = performance.now();
  const showT = setTimeout(() => { cleanup.visible = true; showOcrProgress(); }, 1000);   // only shown if it takes over a second
  try {
    const m = await cacheSummary();
    const limit = now - CACHE_MAX_AGE_DAYS * DAY_MS;
    const open = new Set(docs.map((d) => d.hash).filter(Boolean));
    const old = [...m.entries()].filter(([h, e]) => e.lastUsed && e.lastUsed < limit && !open.has(h)).map(([h]) => h);
    // records without any time at all are kept (cannot tell how old they are)
    if (old.length) {
      const oldSet = new Set(old);
      // re-check just before deleting: a PDF opened (and touched) while we were scanning is kept
      const fresh = await cacheSummary(); const openNow = new Set(docs.map((d) => d.hash).filter(Boolean));
      for (const h of old) { const e = fresh.get(h); if (openNow.has(h) || (e && e.lastUsed >= limit)) oldSet.delete(h); }
      if (oldSet.size) await cacheScan('readwrite', (k, v, c) => { if (oldSet.has(keyHash(k))) { if (!isDocKey(k)) cleanup.removedPages++; c.delete(); } });
      cleanup.removedPdfs += [...oldSet].filter((h) => m.get(h).pages).length;
    }
  } catch (e) { console.warn('cache cleanup', e); }
  clearTimeout(showT); cleanup.visible = false;
  cleanup.ms = Math.round(performance.now() - t0); cleanup.running = false;
  if (cleanup.removedPdfs) console.info(`Saved picture text: forgot ${cleanup.removedPdfs} PDF(s) not opened in ${CACHE_MAX_AGE_DAYS} days (${cleanup.removedPages} pages) in ${cleanup.ms} ms`);
  refreshCacheInfo(); showOcrProgress();
  return cleanup;
}

// ---------- line model ----------
// Coordinates are page points at zoom 1 (rotation applied), origin top-left.
let lineSeq = 0;
function newLine(page, source, dir, d) { return { id: ++lineSeq, page, source, dir, d, text: '', words: [], box: null }; }
function addWord(line, t, box, sep, font) {
  if (line.text.length && sep) line.text += ' ';
  const s = line.text.length; line.text += t;
  line.words.push({ t, s, e: line.text.length, box, font }); line.box = union(line.box, box);
}

// Map a PDF text item to a CSS font and measure a substring as a fraction of the run's width.
// Character-count ratios are wrong for Times and other proportional fonts (the highlight sits off the word).
const _mctx = document.createElement('canvas').getContext('2d');
function cssFontFor(it, styles) {
  const st = styles?.[it.fontName] || {};
  const fam = (st.fontFamily || '').toLowerCase();
  const name = (it.fontName || '').toLowerCase();
  const n = fam + ' ' + name;
  const italic = /italic|oblique/.test(n);
  const bold = /bold|black|heavy/.test(n);
  let family;
  if (fam === 'monospace' || /courier|mono/.test(n)) family = '"Courier New", Courier, "Liberation Mono", "Nimbus Mono PS", monospace';
  else if (fam === 'sans-serif' || /helvetica|arial|verdana|tahoma|calibri|roboto/.test(n) || /sans/.test(name)) family = 'Helvetica, Arial, "Liberation Sans", "Nimbus Sans", sans-serif';
  else if (fam === 'serif' || /times|georgia|garamond|palatino|roman|serif/.test(n)) family = '"Times New Roman", Times, "Liberation Serif", "Nimbus Roman", serif';
  else family = (st.fontFamily ? st.fontFamily + ', ' : '') + '"Times New Roman", Helvetica, Arial, sans-serif';
  return `${italic ? 'italic ' : ''}${bold ? 'bold ' : ''}16px ${family}`;
}
function widthRatio(str, a, b, font) {
  const L = str.length; if (!L) return [0, 0];
  a = Math.max(0, a); b = Math.max(a, Math.min(L, b));
  if (a <= 0 && b >= L) return [0, 1];
  if (font) {
    try {
      _mctx.font = font;
      const total = _mctx.measureText(str).width;
      if (total > 0) {
        const w0 = a <= 0 ? 0 : _mctx.measureText(str.slice(0, a)).width;
        const w1 = b >= L ? total : _mctx.measureText(str.slice(0, b)).width;
        return [w0 / total, w1 / total];
      }
    } catch {}
  }
  return [a / L, b / L];
}
function sliceBox(box, dir, t0, t1) {
  const [x0, y0, x1, y1] = box;
  if (dir === 'h') return [x0 + (x1 - x0) * t0, y0, x0 + (x1 - x0) * t1, y1];
  if (dir === 'vd') return [x0, y0 + (y1 - y0) * t0, x1, y0 + (y1 - y0) * t1];
  return [x0, y1 - (y1 - y0) * t1, x1, y1 - (y1 - y0) * t0];
}

async function extractNative(pageObj) {
  const page = await pageObj.d.doc.getPage(pageObj.num);
  const vp = page.getViewport({ scale: 1 });
  const tc = await page.getTextContent();
  const lines = []; let cur = null; let last = null; let chars = 0;
  for (const it of tc.items) {
    if (!('str' in it)) continue;
    const str = it.str;
    if (!str || !str.trim()) { if (it.hasEOL) cur = null; continue; }
    const tx = pdfjsLib.Util.transform(vp.transform, it.transform);
    const fh = Math.hypot(tx[2], tx[3]) || 1;
    let dn = Math.hypot(tx[0], tx[1]); const d = dn ? [tx[0] / dn, tx[1] / dn] : [1, 0];
    const up = [tx[2] / fh, tx[3] / fh];
    const w = it.width > 0 ? it.width : 0.55 * fh * str.length;
    const p0 = [tx[4], tx[5]];
    const dir = Math.abs(d[0]) >= Math.abs(d[1]) ? 'h' : (d[1] > 0 ? 'vd' : 'vu');
    const font = cssFontFor(it, tc.styles);
    const boxAt = (a, b) => { // box of chars a..b along the run, by measured glyph width (not character count)
      const [t0, t1] = widthRatio(str, a, b, font); const f0 = t0 * w, f1 = t1 * w; const pts = [];
      for (const f of [f0, f1]) for (const u of [-0.22 * fh, 0.92 * fh]) pts.push([p0[0] + d[0] * f + up[0] * u, p0[1] + d[1] * f + up[1] * u]);
      const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
      return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
    };
    // decide if this run continues the current line
    let cont = false, sep = true;
    if (cur && last && last.dir === dir) {
      const dx = p0[0] - last.end[0], dy = p0[1] - last.end[1];
      const along = dx * d[0] + dy * d[1], perp = Math.abs(dx * up[0] + dy * up[1]);
      const ref = Math.max(fh, last.fh);
      if (perp < 0.4 * ref && along > -0.6 * ref && along < 1.5 * ref) { cont = true; sep = along > 0.18 * ref || /^\s/.test(str); }
    }
    if (!cont) { cur = newLine(pageObj.num, 'text', dir, pageObj.d); lines.push(cur); }
    const re = /\S+/g; let m; let first = true;
    while ((m = re.exec(str))) { addWord(cur, m[0], boxAt(m.index, m.index + m[0].length), first ? sep : true, font); first = false; chars += m[0].length; }
    last = { dir, fh, end: [p0[0] + d[0] * w, p0[1] + d[1] * w] };
    if (it.hasEOL) cur = null;
  }
  pageObj.nativeLines = lines; pageObj.nativeChars = chars;
  try { page.cleanup(); } catch {}
}

// ---------- open ----------
const isPdfFile = (f) => /\.pdf$/i.test(f.name) || f.type === 'application/pdf';
// v1.4.1: every dropped/selected file gets its tab right away ("Waiting"), then the files are loaded one after another in
// the background. Each document reports its stage (Waiting / Opening / Loading pages / Reading text / Checking saved pictures)
// with a count, shown in its tab, in the page area (when it is the one being viewed) and in the progress strip.
const LOAD_STAGES = { waiting: 'Waiting', opening: 'Opening file', pages: 'Loading pages', sections: 'Finding sections', text: 'Reading text', saved: 'Checking saved pictures' };
const yieldUI = () => new Promise((r) => setTimeout(r, 0));
const fmtN = (n) => n.toLocaleString('en-US');
const loadQueue = []; let loadRunning = false;
async function openFiles(files) {
  const list = [...files].filter(isPdfFile);
  if (!list.length) { toast('That is not a PDF file.'); return; }
  if (list.length < files.length) toast('Skipped ' + (files.length - list.length) + ' file(s) that are not PDFs.');
  const added = [];
  for (const f of list) {                                   // all tabs first, in drop order
    const D = mkDoc(f.name); D.file = f; D.status = 'waiting'; D.loadDone = 0; D.loadTotal = 0;
    D.pagesEl = document.createElement('div'); D.pagesEl.className = 'docpages hidden'; $('pages').appendChild(D.pagesEl);
    D.thumbsEl = document.createElement('div'); D.thumbsEl.className = 'thumbgrid hidden'; $('thumbs').appendChild(D.thumbsEl);
    docs.push(D); added.push(D); loadQueue.push(D);
  }
  $('emptyState').hidden = true;
  if (added.length) switchDoc(added[0]);                    // the first of this drop is shown
  renderTabs(); updateLoadUI();
  pumpLoads();
  return added;
}
const openFile = (f) => openFiles(f ? [f] : []);
async function pumpLoads() {
  if (loadRunning) return;
  loadRunning = true;
  try {
    while (loadQueue.length) {
      const D = loadQueue.shift();
      if (D.closed) continue;
      try { await loadDoc(D); }
      catch (e) { if (!D.closed) console.error(e); if (!D.closed) { toast('Could not open ' + D.name + ': ' + (e.message || e), 6000); removeDoc(D); if (S === D || !docs.length) { if (docs.length) switchDoc(docs[0]); else showEmpty(); } } }
      updateLoadUI();
    }
  } finally { loadRunning = false; }
}
function setLoad(D, status, done = 0, total = 0) { D.status = status; D.loadDone = done; D.loadTotal = total; updateLoadUI(); }
async function loadDoc(D) {
  setLoad(D, 'opening');
  await yieldUI();
  const buf = await D.file.arrayBuffer();
  if (D.closed) return;
  const hash = await hashBuffer(buf);
  if (D.closed) return;
  const dup = docs.find((d) => d !== D && d.hash === hash && !d.closed);
  if (dup) {
    touchDocUsed(hash, dup.name);
    toast(`"${D.name}" is already open.`);
    const wasActive = S === D;
    removeDoc(D);
    if (wasActive) switchDoc(dup); else if (!docs.length) showEmpty();
    return;
  }
  D.hash = hash; touchDocUsed(hash, D.name);
  try {
    D.doc = await pdfjsLib.getDocument({ data: new Uint8Array(buf), cMapUrl: './vendor/pdfjs/cmaps/', cMapPacked: true, standardFontDataUrl: './vendor/pdfjs/standard_fonts/', isEvalSupported: false }).promise;
  } catch (e) { toast('Could not open ' + D.name + ': ' + e.message, 6000); const wasActive = S === D; removeDoc(D); if (wasActive) { if (docs.length) switchDoc(docs[0]); else showEmpty(); } return; }
  if (D.closed) { try { D.doc.destroy(); } catch {} return; }
  const n = D.doc.numPages;
  setLoad(D, 'pages', 0, n);
  let tick = performance.now();
  for (let i = 1; i <= n; i++) {
    if (D.closed) return;
    const pg = await D.doc.getPage(i); const vp = pg.getViewport({ scale: 1 });
    D.pages.push({ d: D, num: i, w: vp.width, h: vp.height, nativeLines: [], ocrLines: [], ocrRaw: null, nativeChars: 0, ocr: 'none', ocrMs: 0, textPending: true });
    if (performance.now() - tick > 80 || i === n) { setLoad(D, 'pages', i, n); await yieldUI(); tick = performance.now(); }
  }
  if (D.closed) return;
  D.zoomMode = settings.zoomMode || 'fitw'; D.zoom = zoomFor(D, D.zoomMode);
  buildPageEls(D); buildThumbs(D); sizePages(D);
  if (S === D) { $('pageCount').textContent = '/ ' + D.pages.length; $('pageInput').value = 1; syncZoomSelect(); observeThumbs(D); rerenderVisible(); }
  await findSections(D);                                   // v1.4.3: bookmarks -> sections (quick; shows "Finding sections")
  if (D.closed) return;
  setLoad(D, 'text', 0, n);
  tick = performance.now();
  for (let i = 0; i < D.pages.length; i++) {
    if (D.closed) return;
    await extractNative(D.pages[i]); D.pages[i].textPending = false; updatePageStatus(D.pages[i]);
    if (performance.now() - tick > 80 || i === D.pages.length - 1) { setLoad(D, 'text', i + 1, n); if (Q.chain.length) scheduleRefresh(); await yieldUI(); tick = performance.now(); }
  }
  if (D.closed) return;
  setLoad(D, 'saved', 0, n);
  tick = performance.now();
  for (let i = 0; i < D.pages.length; i++) {
    if (D.closed) return;
    const p = D.pages[i];
    const c = await cacheGet(ocrKey(p));
    if (cacheUsable(c)) { p.ocrMode = c.mode || 'full'; p.ocrRegions = c.regions || 0; setOcrResult(p, c.lines, c.ms, true); }
    if (performance.now() - tick > 80 || i === D.pages.length - 1) { setLoad(D, 'saved', i + 1, n); await yieldUI(); tick = performance.now(); }
  }
  if (D.closed) return;
  // v1.4: every opened PDF is read in the background right away (saved pages are skipped). The picture queue serves the PDF being viewed first.
  if (settings.autoOcr) { const need = D.pages.filter((p) => p.ocr === 'none'); if (need.length) queueOcr(need); }
  D.status = 'ready'; updateLoadUI(); refreshSearch();
  window.__loaded = true;
}
// ---------- v1.4.3: sections from the PDF's bookmarks ----------
// The outline (bookmarks) is flattened in reading order. Each bookmark that points to a page starts a section at its page and
// vertical position; the section ends where the next bookmark starts (a later bookmark of the same level or higher, or the first
// child of a nested one). So a hit belongs to the FINEST section: the last bookmark that starts at or before it.
// Bookmarks without a usable destination are skipped (their children still count). A PDF has "discernible sections" when at least
// two bookmarks resolve to at least two different pages.
const SEC_TOL = 4;                                          // points: a bookmark's top is often a little above its heading line
async function resolveDest(D, it, n) {
  let dest = it.dest;
  if (typeof dest === 'string') dest = await D.doc.getDestination(dest);
  if (!Array.isArray(dest) || !dest.length) return null;
  const ref = dest[0]; let idx;
  if (typeof ref === 'number') idx = ref;
  else if (ref && typeof ref === 'object') idx = await D.doc.getPageIndex(ref);
  else return null;
  if (!(idx >= 0 && idx < n)) return null;
  const t = dest[1] && dest[1].name; let left = 0, top = null;
  if (t === 'XYZ') { left = dest[2]; top = dest[3]; } else if (t === 'FitH' || t === 'FitBH') top = dest[2]; else if (t === 'FitR') top = dest[5];
  let y = 0;
  if (typeof top === 'number') {
    const page = await D.doc.getPage(idx + 1); const vp = page.getViewport({ scale: 1 });
    if (!vp.rotation) { const pt = vp.convertToViewportPoint(typeof left === 'number' ? left : 0, top); y = Math.max(0, pt[1]); }   // rotated pages: use the top of the page
  }
  return { page: idx + 1, y };
}
async function findSections(D) {
  D.secState = 'pending'; D.sections = null; D.secInfo = { bookmarks: 0, used: 0, missing: 0, ms: 0 }; const t0 = performance.now();
  let outline = null;
  setLoad(D, 'sections', 0, 0);
  try { outline = await D.doc.getOutline(); } catch (e) { outline = null; }
  if (D.closed) return;
  if (!outline || !outline.length) { D.secState = 'none'; updateScopeNote(); return; }
  const flat = [];
  (function walk(items, lvl) { for (const it of items) { flat.push({ it, lvl }); if (it.items && it.items.length) walk(it.items, lvl + 1); } })(outline, 1);
  D.secInfo.bookmarks = flat.length;
  const n = D.doc.numPages, found = [];
  setLoad(D, 'sections', 0, flat.length);
  let tick = performance.now();
  for (let i = 0; i < flat.length; i++) {
    if (D.closed) return;
    const { it, lvl } = flat[i];
    let r = null;
    try { r = await resolveDest(D, it, n); } catch (e) { r = null; }
    if (r) found.push({ page: r.page, y: r.y, title: String(it.title || '').trim(), level: lvl, order: i }); else D.secInfo.missing++;
    if (performance.now() - tick > 80 || i === flat.length - 1) { setLoad(D, 'sections', i + 1, flat.length); await yieldUI(); tick = performance.now(); }
  }
  found.sort((a, b) => a.page - b.page || a.y - b.y || a.order - b.order);
  D.secInfo.used = found.length; D.secInfo.ms = Math.round(performance.now() - t0);
  if (found.length >= 2 && new Set(found.map((f) => f.page)).size >= 2) { D.sections = found; D.secState = 'ready'; } else D.secState = 'none';
  if (Q.chain.length) scheduleRefresh();
  updateScopeNote();
}
const hasSections = (d) => !!(d && d.secState === 'ready' && d.sections);
// index of the finest section holding a point (page number, y in page points from the top), or -1
function sectionAt(d, page, y) {
  const a = d.sections; let lo = 0, hi = a.length - 1, r = -1;
  while (lo <= hi) { const m = (lo + hi) >> 1; const e = a[m]; if (e.page < page || (e.page === page && e.y <= y + SEC_TOL)) { r = m; lo = m + 1; } else hi = m - 1; }
  return r;
}
const hitSection = (h) => (hasSections(h.d) ? sectionAt(h.d, h.page, h.box ? h.box[1] : 0) : -1);
// what a refine level really does for one PDF: 'section' | 'page' | 'line' | 'near' | 'pages'
function effScope(scope, d) { return scope === 'section' ? (hasSections(d) ? 'section' : 'page') : scope; }
function sectionTitle(h) { const i = hitSection(h); return i >= 0 ? h.d.sections[i].title : ''; }
// one sentence for the Refine panel: which mode is in effect for the PDF in view (or for every open PDF)
function scopeNoteText() {
  const sc = settings.scope, list = allMode() ? docs.filter((d) => !d.closed) : (S.doc || S.pagesEl ? [S] : []);
  if (!list.length) return '';
  const pend = list.filter((d) => d.secState === 'pending' && d.status !== 'ready' && !d.closed);
  if (sc === 'section') {
    if (pend.length === list.length) return 'Looking for bookmarks…';
    const withS = list.filter(hasSections), without = list.filter((d) => !hasSections(d) && d.secState !== 'pending');
    if (list.length === 1) return withS.length ? 'Same section (from bookmarks)' : 'No bookmarks found, using page options (same page)';
    const parts = [];
    if (withS.length) parts.push(`same section in ${withS.length} PDF${withS.length === 1 ? '' : 's'} (from bookmarks)`);
    if (without.length) parts.push(`same page in ${without.length} PDF${without.length === 1 ? '' : 's'} (no bookmarks found)`);
    if (pend.length) parts.push(`${pend.length} still being checked`);
    const t = parts.join('; '); return t.charAt(0).toUpperCase() + t.slice(1);
  }
  const names = { page: 'same page', line: 'same line', near: `nearby on page (${settings.radius / 72} in)`, pages: `within ${settings.pages} page${settings.pages === 1 ? '' : 's'}` };
  return 'Your choice: ' + (names[sc] || sc);
}
function updateScopeNote() { const el = $('scopeNote'); if (!el) return; const t = scopeNoteText(); el.textContent = t; el.hidden = !t; el.classList.toggle('fallback', /No bookmarks|same page in/.test(t) && settings.scope === 'section'); }
// text for a document's load stage, e.g. "Reading text 1200 of 2721"
function loadText(D) {
  const label = LOAD_STAGES[D.status] || 'Loading';
  if (D.loadTotal > 0 && D.status !== 'waiting' && D.status !== 'opening') return `${label} ${fmtN(D.loadDone)} of ${fmtN(D.loadTotal)}`;
  if (D.status === 'opening') return `Opening file (${(D.file.size / 1048576).toFixed(1)} MB)…`;
  return label + (D.status === 'waiting' ? '' : '…');
}
const isLoading = (D) => D && !D.closed && D.status !== 'ready';
// the loading panel in the page area (active document still loading) and the shared progress strip
let loadUiT = 0;
function updateLoadUI() {
  renderTabs();
  const panel = $('docLoading');
  const activeLoading = isLoading(S) && docs.includes(S);
  panel.hidden = !activeLoading;
  if (activeLoading) {
    $('dlName').textContent = S.name;
    $('dlStage').textContent = loadText(S);
    const known = S.loadTotal > 0 && S.status !== 'waiting';
    $('dlBar').style.width = known ? (S.loadDone / S.loadTotal * 100).toFixed(1) + '%' : '0%';
    $('dlBar').classList.toggle('indet', !known);
    const waitingAhead = loadQueue.filter((d) => !d.closed).length;
    $('dlNote').textContent = S.status === 'waiting'
      ? (waitingAhead ? `Waiting for ${waitingAhead === 1 ? 'the PDF' : 'the PDFs'} before it to finish loading.` : 'Starting…')
      : 'You can switch to another tab or search meanwhile. Search results fill in as the text is read.';
  }
  showOcrProgress();
}
function removeDoc(D) {
  D.closed = true; const i = docs.indexOf(D); if (i >= 0) docs.splice(i, 1);
  D.pagesEl?.remove(); D.thumbsEl?.remove(); renderTabs();
}
function closeDoc(D) {
  if (!D || D.closed) return;
  // drop this document's pages from the reading queue; jobs already running for it stop at their next step
  const before = ocr.queue.length; ocr.queue = ocr.queue.filter((p) => p.d !== D);
  const running = (ocr.busy || []).filter((p) => p && p.d === D).length;
  ocr.total = Math.max(0, ocr.total - (before - ocr.queue.length) - running);
  const wasActive = S === D; const idx = docs.indexOf(D);
  const wasLoading = isLoading(D); const qi = loadQueue.indexOf(D); if (qi >= 0) loadQueue.splice(qi, 1);
  if (D.io) D.io.disconnect(); if (D.tio) D.tio.disconnect();
  for (const p of D.pages) { if (p.task) { try { p.task.cancel(); } catch {} } }
  removeDoc(D);
  try { D.doc?.destroy(); } catch {}
  D.pages = []; D.chain = [];
  if (wasActive) {
    S = mkDoc('');
    if (docs.length) switchDoc(docs[Math.min(idx, docs.length - 1)]); else showEmpty();
  }
  refreshSearch(); updateLoadUI();
  if (wasLoading) toast(`Closed ${D.name} while it was loading.`);
}
function showEmpty() {
  $('emptyState').hidden = false; $('fileName').textContent = 'No file open'; $('fileName').title = ''; document.title = 'Field PDF Reader v1.4.3';
  $('pageCount').textContent = '/ 0'; $('pageInput').value = 0; renderChain(); renderResults(); $('thumbs').scrollTop = 0;
}
// Switch the viewer to another open PDF. The one we leave gives back its page and thumbnail canvases.
function switchDoc(D) {
  if (!D || S === D || D.closed) return;
  if (S.pagesEl) { S.scrollTop = $('viewer').scrollTop; S.viewW = $('viewer').clientWidth; releaseDocMemory(S); S.pagesEl.classList.add('hidden'); S.thumbsEl.classList.add('hidden'); }
  S = D; D.pagesEl.classList.remove('hidden'); D.thumbsEl.classList.remove('hidden');
  $('emptyState').hidden = true; $('fileName').textContent = D.name; $('fileName').title = D.name; document.title = D.name + ' - Field PDF Reader v1.4.3';
  $('pageCount').textContent = '/ ' + (D.doc ? D.doc.numPages : D.pages.length); $('pageInput').value = D.current;
  if (D.pages.length) {
    if (['fitw', 'fitp'].includes(D.zoomMode)) { const z = zoomFor(D, D.zoomMode); if (D.viewW && D.viewW !== $('viewer').clientWidth && Math.abs(z - D.zoom) > 0.001) { D.scrollTop *= z / D.zoom; D.zoom = z; sizePages(D); } }
    syncZoomSelect(); observeThumbs(D);
    $('viewer').scrollTop = D.scrollTop; rerenderVisible();
    document.querySelectorAll('.thumb.current').forEach((t) => t.classList.remove('current'));
    D.thumbsEl.querySelector(`.thumb[data-page="${D.current}"]`)?.classList.add('current');
  }
  renderChain(); renderResults(); markActiveRow(); updateLoadUI();
}
function releaseDocMemory(D) {
  for (const p of D.pages) {
    p.visible = false;
    if (p.canvas && (p.renderedZoom != null || p.task || p.canvas.width > 1)) unrenderPage(p);
    const c = p.thumb?.querySelector('canvas'); if (c) { c.width = c.height = 0; c.remove(); } p.thumbDone = false;
  }
  if (D.tio) D.tio.disconnect();
}
// ---------- tab strip ----------
let tabsT = null; function scheduleTabs() { if (tabsT) return; tabsT = setTimeout(() => { tabsT = null; renderTabs(); }, 1000); }
function renderTabs() {
  const bar = $('doctabs'); bar.hidden = !docs.length; bar.innerHTML = '';
  for (const D of docs) {
    const busy = D.pages.some((p) => p.ocr === 'running' || p.ocr === 'queued');
    const t = document.createElement('div'); t.className = 'dtab' + (D === S ? ' active' : '');
    let st = '', cls = '';
    if (D.status !== 'ready') { st = LOAD_STAGES[D.status] || 'Loading'; cls = D.status === 'waiting' ? ' wait' : ''; }
    else if (busy) { st = 'Reading pictures'; cls = ' busy'; }
    t.title = `${D.name}${D.pages.length ? ' · ' + D.pages.length + ' pages' : ''} · ${st || 'Ready'}` + (D.status !== 'ready' && D.loadTotal ? ` (${fmtN(D.loadDone)} of ${fmtN(D.loadTotal)})` : '');
    t.innerHTML = `<span class="dname">${esc(D.name)}</span>` + (st ? `<span class="dstat${cls}"><span class="spin"></span>${esc(st)}</span>` : '<span class="dstat ready" title="Ready">✓</span>');
    const x = document.createElement('button'); x.className = 'dclose'; x.title = 'Close this PDF'; x.textContent = '×'; x.onclick = (e) => { e.stopPropagation(); closeDoc(D); };
    t.appendChild(x); t.onclick = () => switchDoc(D); t.onauxclick = (e) => { if (e.button === 1) closeDoc(D); };
    bar.appendChild(t);
  }
  const add = document.createElement('button'); add.className = 'dadd'; add.title = 'Open another PDF (Ctrl+O)'; add.textContent = '+'; add.onclick = () => $('fileInput').click(); bar.appendChild(add);
  const act = bar.querySelector('.dtab.active'); if (act) act.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

// ---------- viewer ----------
function buildPageEls(D) {
  const wrap = D.pagesEl; wrap.innerHTML = '';
  if (D.io) D.io.disconnect();
  D.io = new IntersectionObserver((ents) => { for (const e of ents) { const p = D.pages[+e.target.dataset.page - 1]; if (!p) continue; p.visible = e.isIntersecting && D === S; if (p.visible) renderPage(p); else unrenderPage(p); } }, { root: $('viewer'), rootMargin: '800px 0px' });
  for (const p of D.pages) {
    const el = document.createElement('div'); el.className = 'page'; el.dataset.page = p.num; el.id = `page-${D.id}-${p.num}`;
    el.innerHTML = `<span class="plabel">Page ${p.num}</span><span class="pstat"></span><canvas></canvas><div class="ovl"></div>`;
    p.el = el; p.canvas = el.querySelector('canvas'); p.ovl = el.querySelector('.ovl'); p.stat = el.querySelector('.pstat');
    wrap.appendChild(el); D.io.observe(el);
  }
}
function sizePages(D = S) { for (const p of D.pages) { p.el.style.width = p.w * D.zoom + 'px'; p.el.style.height = p.h * D.zoom + 'px'; } }
async function renderPage(p) {
  const D = p.d; const zoom = D.zoom;
  if (!D.doc || D !== S || p.renderedZoom === zoom || p.renderingZoom === zoom) return;
  p.renderingZoom = zoom;
  if (p.task) { try { p.task.cancel(); } catch {} p.task = null; }
  const page = await D.doc.getPage(p.num);
  if (p.renderingZoom !== zoom || D !== S) { if (p.renderingZoom === zoom) p.renderingZoom = null; return; }
  let scale = zoom * (window.devicePixelRatio || 1);
  const maxPx = 16e6; if (p.w * p.h * scale * scale > maxPx) scale = Math.sqrt(maxPx / (p.w * p.h));
  const vp = page.getViewport({ scale });
  const c = document.createElement('canvas'); c.width = Math.floor(vp.width); c.height = Math.floor(vp.height);
  const task = page.render({ canvasContext: c.getContext('2d'), viewport: vp }); p.task = task;
  try { await task.promise; } catch (e) { if (e?.name !== 'RenderingCancelledException') console.warn(e); if (p.renderingZoom === zoom) p.renderingZoom = null; c.width = c.height = 0; return; }
  if (p.renderingZoom !== zoom || D !== S) { c.width = c.height = 0; return; }
  p.renderingZoom = null; p.renderedZoom = zoom; p.task = null;
  p.canvas.replaceWith(c); p.canvas = c;
  drawHighlights(p);
}
function unrenderPage(p) { if (p.task) { try { p.task.cancel(); } catch {} p.task = null; } p.renderedZoom = null; p.renderingZoom = null; const old = p.canvas; const c = document.createElement('canvas'); old.replaceWith(c); old.width = old.height = 0; p.canvas = c; }
function rerenderVisible() { for (const p of S.pages) if (p.visible) renderPage(p); }
function zoomFor(D, mode) {
  const viewer = $('viewer'); const vw = Math.max(200, viewer.clientWidth - 48), vh = Math.max(200, viewer.clientHeight - 48);
  const ref = D.pages[Math.max(0, D.current - 1)] || D.pages[0]; if (!ref) return 1;
  let z; if (mode === 'fitw') z = vw / ref.w; else if (mode === 'fitp') z = Math.min(vw / ref.w, vh / ref.h); else z = +mode;
  return Math.max(0.1, Math.min(8, z));
}
function syncZoomSelect() {
  const sel = $('zoomSelect'); const opt = [...sel.options].find((o) => o.value === String(S.zoomMode));
  if (opt && opt.value !== 'custom') sel.value = opt.value; else { const c = sel.querySelector('[value=custom]'); c.textContent = Math.round(S.zoom * 100) + '%'; c.hidden = false; sel.value = 'custom'; }
}
function applyZoom(mode, keepTop) {
  if (!S.pages.length) return;
  const anchor = S.current; const z = zoomFor(S, mode);
  S.zoom = z; S.zoomMode = mode; settings.zoomMode = ['fitw', 'fitp'].includes(mode) ? mode : 'fitw'; saveSettings();
  syncZoomSelect(); sizePages(S); if (!keepTop) gotoPage(anchor, true); rerenderVisible();
}
function zoomStep(dir) { const steps = [0.25, 0.33, 0.5, 0.67, 0.75, 1, 1.25, 1.5, 2, 2.5, 3, 4, 5, 6, 8]; let z = S.zoom; const nz = dir > 0 ? steps.find((s) => s > z + 0.01) || 8 : [...steps].reverse().find((s) => s < z - 0.01) || 0.25; applyZoom(String(nz)); }

function gotoPage(n, instant) {
  n = Math.max(1, Math.min(S.pages.length, n | 0)); const p = S.pages[n - 1]; if (!p) return;
  $('viewer').scrollTo({ top: p.el.offsetTop - 22, behavior: instant ? 'auto' : 'smooth' }); setCurrent(n);
}
function setCurrent(n) {
  if (S.current === n && $('pageInput').value == n) return;
  S.current = n; $('pageInput').value = n;
  document.querySelectorAll('.thumb.current').forEach((t) => t.classList.remove('current'));
  const t = S.thumbsEl?.querySelector(`.thumb[data-page="${n}"]`); if (t) t.classList.add('current');
}
$('viewer').addEventListener('scroll', () => {
  if (!S.pages.length) return; const v = $('viewer'); const y = v.scrollTop + v.clientHeight / 3; let n = 1;
  for (const p of S.pages) { if (p.el.offsetTop <= y) n = p.num; else break; }
  setCurrent(n); S.scrollTop = v.scrollTop;
});

// thumbnails (one grid per document; only the grid of the document being viewed holds canvases)
function buildThumbs(D) {
  const box = D.thumbsEl; box.innerHTML = ''; if (D.tio) D.tio.disconnect();
  D.tio = new IntersectionObserver((ents) => { for (const e of ents) if (e.isIntersecting && D === S) { const p = D.pages[+e.target.dataset.page - 1]; if (p && !p.thumbDone) renderThumb(p); D.tio.unobserve(e.target); } }, { root: $('thumbs'), rootMargin: '300px' });
  for (const p of D.pages) {
    const t = document.createElement('div'); t.className = 'thumb'; t.dataset.page = p.num;
    const ar = p.h / p.w; t.innerHTML = `<div class="tc" style="aspect-ratio:${1 / ar}"><span class="tb"></span></div><div>${p.num}</div>`;
    t.onclick = () => gotoPage(p.num); p.thumb = t; box.appendChild(t);
  }
}
function observeThumbs(D) { if (!D.tio) return; for (const p of D.pages) if (!p.thumbDone && p.thumb) D.tio.observe(p.thumb); }
async function renderThumb(p) {
  p.thumbDone = true; const D = p.d;
  const page = await D.doc.getPage(p.num); const vp0 = page.getViewport({ scale: 1 }); const vp = page.getViewport({ scale: 260 / Math.max(vp0.width, vp0.height) });
  const c = document.createElement('canvas'); c.width = vp.width; c.height = vp.height;
  await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
  if (D !== S || D.closed) { c.width = c.height = 0; p.thumbDone = false; return; }
  p.thumb.querySelector('.tc').prepend(c);
}
function updatePageStatus(p) {
  let txt = '', col = '';
  if (p.ocr === 'running') { txt = 'Reading pictures…'; col = '#b35400'; }
  else if (p.ocr === 'queued') { txt = 'Waiting to read pictures'; col = '#6b7480'; }
  else if (p.ocr === 'done') { if (p.ocrMode === 'none') { txt = 'No pictures to read'; col = '#6b7480'; } else { txt = p.ocrMode === 'regions' ? `Pictures read · ${p.ocrLines.length} lines in ${p.ocrRegions} picture area${p.ocrRegions === 1 ? '' : 's'}` : `Pictures read · ${p.ocrLines.length} lines`; col = '#1e7b34'; } }
  else if (p.ocr === 'error') { txt = 'Couldn’t read pictures'; col = '#c62828'; }
  else if (p.textPending) { txt = 'Reading text…'; col = '#6b7480'; }
  else if (p.nativeChars < 25) { txt = 'No text (read pictures)'; col = '#b35400'; }
  else txt = 'Text layer';
  if (p.stat) { p.stat.textContent = txt; p.stat.style.color = col; }
  const tb = p.thumb?.querySelector('.tb'); if (tb) tb.innerHTML = p.ocr === 'done' ? (p.ocrLines.length ? '<span class="badge ocr">picture</span>' : '') : (p.textPending ? '' : p.nativeChars < 25 ? '<span class="badge ocr">no text</span>' : '');
}

// ---------- picture text ----------
// v1.2: pages WITH a text layer only get their picture regions read (fast). Pages with no text layer
// (scans) are read whole. Results use the same cache key and line format as v1.0/v1.1.
const RULES_VERSION = 1;            // bump if the picture-finding rules change, so old "no pictures" results are redone
const THR = { side: 36, short: 14, area: 1500 };  // page points: skip icons, bullets, logos smaller than this
const CFG = { recycle: 25 };        // fresh tesseract worker after this many reads (keeps memory flat on long runs)
const ocr = { prog: [], queue: [], workers: [], jobs: [], dpi: [], running: 0, total: 0, done: 0, gen: 0, startedAt: 0, doneTimes: [], counts: {} };
const maxWorkers = () => (settings.workers === 'auto' || !settings.workers)
  ? Math.max(1, Math.min(3, (navigator.hardwareConcurrency || 4) - 1)) : +settings.workers;

async function getWorker(i) {
  if (ocr.workers[i] && ocr.jobs[i] >= CFG.recycle) { // recycle: terminate and start clean
    const old = ocr.workers[i]; ocr.workers[i] = null; old.then((w) => w.terminate()).catch(() => {});
  }
  if (!ocr.workers[i]) {
    ocr.jobs[i] = 0; ocr.dpi[i] = null;
    ocr.workers[i] = (async () => {
      const w = await Tesseract.createWorker('eng', 1, {
        workerPath: new URL('./vendor/tesseract/worker.min.js', location.href).href,
        corePath: new URL('./vendor/tesseract/core/', location.href).href,
        langPath: new URL('./vendor/tesseract/lang', location.href).href,
        workerBlobURL: false, cacheMethod: 'none', gzip: true,
        logger: (m) => { if (m.status === 'recognizing text' && ocr.prog[i]) ocr.prog[i](m.progress); },
      });
      return w;
    })();
  }
  ocr.jobs[i]++;
  return ocr.workers[i];
}
function queueOcr(pages) {                       // pages: page objects, from any open document
  for (const p of pages) { if (!p || p.d.closed || p.ocr === 'queued' || p.ocr === 'running') continue; p.ocr = 'queued'; ocr.queue.push(p); ocr.total++; updatePageStatus(p); }
  if (!ocr.startedAt) { ocr.startedAt = performance.now(); ocr.doneTimes = []; ocr.counts = { regions: 0, whole: 0, none: 0 }; }
  showOcrProgress(); pumpOcr();
}
function takeNextPage() {                         // the PDF you are looking at goes first, then the others in the order they were opened
  const q = ocr.queue; let best = -1, bestNum = Infinity, wrapBest = -1, wrapNum = Infinity;
  for (let i = 0; i < q.length; i++) {
    const p = q[i]; if (p.d !== S) continue;
    if (p.num >= S.current) { if (p.num < bestNum) { bestNum = p.num; best = i; } } else if (p.num < wrapNum) { wrapNum = p.num; wrapBest = i; }
  }
  if (best < 0) best = wrapBest;
  if (best < 0) best = 0;
  return q.splice(best, 1)[0];
}
function pumpOcr() {
  const max = maxWorkers(); ocr.busy = ocr.busy || [];
  while (ocr.running < max && ocr.queue.length) {
    let slot = 0; while (ocr.busy[slot]) slot++;                 // first free worker slot
    const pg = takeNextPage(); ocr.busy[slot] = pg; ocr.running++; const gen = ocr.gen;
    runOcrPage(pg, slot, gen).finally(() => {
      if (gen !== ocr.gen) return;                               // left over from a cancelled run: ignore
      ocr.busy[slot] = null; ocr.running--; pumpOcr(); showOcrProgress();
    });
  }
  if (!ocr.running && !ocr.queue.length && ocr.total) finishOcrRun();
}
function finishOcrRun() {
  const c = ocr.counts || {}; const n = ocr.total;
  const secs = (performance.now() - ocr.startedAt) / 1000;
  ocr.total = 0; ocr.done = 0; ocr.startedAt = 0; ocr.doneTimes = []; etaShown = null; showOcrProgress();
}
const fmtDur = (sec) => sec < 90 ? `${Math.max(1, Math.round(sec))} sec` : sec < 5400 ? `${Math.round(sec / 60)} min` : `${Math.floor(sec / 3600)} hr ${Math.round((sec % 3600) / 60)} min`;
// rolling pace: the last 90 finished pages or the last 45 seconds, whichever covers more pages (quick no-picture pages count too)
function pace() {
  const t = ocr.doneTimes; if (t.length < 5) return null;
  const now = performance.now(); let k = Math.min(t.length, 90);
  while (k < t.length && t[t.length - k - 1] >= now - 45000) k++;
  const before = t.length > k ? t[t.length - k - 1] : ocr.startedAt;
  const span = (now - before) / 1000; return span > 0 ? span / k : null; // seconds per page
}
let etaShown = null;                                  // smoothed time-left so the number does not jump around
function smoothEta(raw) { const now = performance.now(); if (etaShown) { const decayed = Math.max(0, etaShown.v - (now - etaShown.t) / 1000); if (now - etaShown.t < 1500) return decayed; raw = decayed * 0.7 + raw * 0.3; } etaShown = { v: raw, t: now }; return raw; }
function showOcrProgress() {
  scheduleTabs();
  // v1.4.1: while PDFs are still being loaded (and no pictures are being read), the strip shows the loading step of the PDF
  // being loaded. While pictures are being read, the picture progress and Stop stay, with the loading step added at the end.
  if (cleanup.visible && !docs.length) {
    $('ocrProgress').hidden = false; $('ocrCancel').hidden = true; $('ocrProgress').classList.add('loading');
    $('ocrBar').style.width = '0%'; $('ocrBar').classList.add('indet');
    $('ocrText').textContent = 'Checking saved picture text…';
    return;
  }
  const loading = docs.filter(isLoading);
  const ocrActive = ocr.running || ocr.queue.length;
  const L = ocrActive ? null : (loading.find((d) => d.status !== 'waiting') || loading[0]);   // picture reading keeps its strip (with Stop)
  $('ocrProgress').classList.toggle('loading', !!L);
  if (L) {
    $('ocrProgress').hidden = false; $('ocrCancel').hidden = true;
    const known = L.loadTotal > 0 && L.status !== 'waiting';
    $('ocrBar').style.width = known ? (L.loadDone / L.loadTotal * 100).toFixed(1) + '%' : '0%';
    $('ocrBar').classList.toggle('indet', !known);
    const more = loading.length - 1;
    const extra = more > 0 ? (more === loading.length ? ` · ${more} waiting` : ` · ${more} more PDF${more === 1 ? '' : 's'} waiting`) : '';
    $('ocrText').textContent = `${docs.length > 1 ? L.name + ': ' : ''}${loadText(L)}` + extra;
    return;
  }
  $('ocrCancel').hidden = false; $('ocrBar').classList.remove('indet');
  const active = ocr.running || ocr.queue.length; $('ocrProgress').hidden = !active;
  if (!active) return;
  const partial = (ocr.partial ? Object.values(ocr.partial).reduce((a, b) => a + b, 0) : 0);
  const frac = ocr.total ? (ocr.done + partial) / ocr.total : 0;
  $('ocrBar').style.width = (frac * 100).toFixed(1) + '%';
  const sp = pace(); const left = ocr.total - ocr.done;
  const cur = (ocr.busy || []).find((p) => p); let txt = `Reading pictures… page ${Math.min(ocr.done + 1, ocr.total)} of ${ocr.total}` + (cur && docs.length > 1 ? ` (${cur.d.name.length > 26 ? cur.d.name.slice(0, 24) + '…' : cur.d.name})` : '');
  if (sp) txt += ` · ${sp < 0.1 ? sp.toFixed(2) : sp.toFixed(1)} s/page · ~${fmtDur(smoothEta(sp * left))} left`; else txt += ' · estimating time…';
  if (loading.length) { const LD = loading.find((d) => d.status !== 'waiting') || loading[0]; txt += ` · also loading ${LD.name}: ${loadText(LD)}` + (loading.length > 1 ? ` (+${loading.length - 1} waiting)` : ''); }
  $('ocrText').textContent = txt;
}

// --- finding pictures on a page with a text layer ---
const matMul = (m, n) => pdfjsLib.Util.transform(m, n);
async function findPictureRegions(p) {
  const page = await p.d.doc.getPage(p.num); const OPS = pdfjsLib.OPS;
  const vp = page.getViewport({ scale: 1 });
  const ol = await page.getOperatorList();
  let ctm = [1, 0, 0, 1, 0, 0]; const stack = []; const boxes = []; let paths = 0;
  const addImage = (w, h) => {
    const m = matMul(vp.transform, ctm); const xs = [], ys = [];
    for (const [u, v] of [[0, 0], [1, 0], [0, 1], [1, 1]]) { xs.push(m[0] * u + m[2] * v + m[4]); ys.push(m[1] * u + m[3] * v + m[5]); }
    const b = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
    const bw = b[2] - b[0], bh = b[3] - b[1];
    if (!(bw > 0 && bh > 0)) return;
    const nat = w && h ? Math.max(w / bw, h / bh) : 0;       // source pixels per page point
    boxes.push({ b, bw, bh, nat });
  };
  for (let i = 0; i < ol.fnArray.length; i++) {
    const fn = ol.fnArray[i], a = ol.argsArray[i];
    if (fn === OPS.save) stack.push(ctm);
    else if (fn === OPS.restore) { if (stack.length) ctm = stack.pop(); }
    else if (fn === OPS.transform) ctm = matMul(ctm, a);
    else if (fn === OPS.paintFormXObjectBegin) { stack.push(ctm); if (a && a[0]) ctm = matMul(ctm, a[0]); }
    else if (fn === OPS.paintFormXObjectEnd) { if (stack.length) ctm = stack.pop(); }
    else if (fn === OPS.paintImageXObject || fn === OPS.paintImageXObjectRepeat || fn === OPS.paintJpegXObject) addImage(a?.[1], a?.[2]);
    else if (fn === OPS.paintInlineImageXObject) addImage(a?.[0]?.width, a?.[0]?.height);
    else if (fn === OPS.paintImageMaskXObject) addImage(a?.[0]?.width, a?.[0]?.height);
    else if (fn === OPS.constructPath) paths++;
  }
  try { page.cleanup(); } catch {}
  // keep real pictures, drop icons / bullets / hairline strips
  let keep = boxes.filter((o) => Math.max(o.bw, o.bh) >= THR.side && Math.min(o.bw, o.bh) >= THR.short && o.bw * o.bh >= THR.area);
  keep = keep.map((o) => ({ b: [Math.max(0, o.b[0]), Math.max(0, o.b[1]), Math.min(p.w, o.b[2]), Math.min(p.h, o.b[3])], nat: o.nat })).filter((o) => o.b[2] > o.b[0] && o.b[3] > o.b[1]);
  // merge boxes that touch or nearly touch (diagrams are often sliced into many strips)
  const GAP = 8; let merged = true;
  while (merged) {
    merged = false;
    outer: for (let i = 0; i < keep.length; i++) for (let j = i + 1; j < keep.length; j++) {
      if (rectGap(keep[i].b, keep[j].b) <= GAP) { keep[i] = { b: union(keep[i].b, keep[j].b), nat: Math.max(keep[i].nat, keep[j].nat) }; keep.splice(j, 1); merged = true; break outer; }
    }
  }
  let regions = keep.map((o) => ({ b: [Math.max(0, o.b[0] - 6), Math.max(0, o.b[1] - 6), Math.min(p.w, o.b[2] + 6), Math.min(p.h, o.b[3] + 6)], nat: o.nat }));
  const area = regions.reduce((a, r) => a + (r.b[2] - r.b[0]) * (r.b[3] - r.b[1]), 0);
  if (regions.length > 4 || area > 0.6 * p.w * p.h) regions = regions.length ? [{ b: regions.reduce((u, r) => union(u, r.b), null), nat: Math.max(...regions.map((r) => r.nat)) }] : [];
  return { regions, paths, images: boxes.length };
}

// --- reading one canvas with tesseract; returns lines in PAGE POINTS (offsets in page points) ---
async function readCanvas(w, full, scale, offX, offY, slot, gen, progBase, progSpan, minConf = 15) {
  const TILE = 2400, OV = 160; const tiles = [];
  const nx = Math.max(1, Math.ceil((full.width - OV) / (TILE - OV))), ny = Math.max(1, Math.ceil((full.height - OV) / (TILE - OV)));
  const tw = Math.ceil((full.width + (nx - 1) * OV) / nx), th = Math.ceil((full.height + (ny - 1) * OV) / ny);
  for (let iy = 0; iy < ny; iy++) for (let ix = 0; ix < nx; ix++) {
    const x = Math.min(ix * (tw - OV), full.width - tw), y = Math.min(iy * (th - OV), full.height - th);
    tiles.push({ x: Math.max(0, x), y: Math.max(0, y), w: Math.min(tw, full.width), h: Math.min(th, full.height),
      cx0: ix ? x + OV / 2 : 0, cy0: iy ? y + OV / 2 : 0, cx1: ix < nx - 1 ? x + tw - OV / 2 : 1e9, cy1: iy < ny - 1 ? y + th - OV / 2 : 1e9 });
  }
  const lines = [];
  for (let ti = 0; ti < tiles.length; ti++) {
    const T = tiles[ti]; const tc = document.createElement('canvas'); tc.width = T.w; tc.height = T.h;
    tc.getContext('2d').drawImage(full, T.x, T.y, T.w, T.h, 0, 0, T.w, T.h);
    ocr.prog[slot] = (pr) => { ocr.partial[slot] = progBase + progSpan * (ti + pr) / tiles.length; showOcrProgress(); };
    let data; try { ({ data } = await w.recognize(tc, {}, { blocks: true, text: false })); } finally { tc.width = tc.height = 0; }
    if (gen !== ocr.gen) return null;
    for (const b of data.blocks || []) for (const par of b.paragraphs) for (const ln of par.lines) {
      const words = [];
      for (const wd of ln.words) {
        const t = (wd.text || '').trim(); if (!t) continue;
        if (wd.confidence < 30 && !/[A-Za-z0-9]{2,}/.test(t)) continue;
        if (wd.confidence < minConf) continue;
        const bb = wd.bbox; const gx0 = bb.x0 + T.x, gy0 = bb.y0 + T.y, gx1 = bb.x1 + T.x, gy1 = bb.y1 + T.y;
        const cx = (gx0 + gx1) / 2, cy = (gy0 + gy1) / 2;
        if (cx < T.cx0 || cx >= T.cx1 || cy < T.cy0 || cy >= T.cy1) continue; // belongs to a neighbour tile
        words.push({ t, box: [gx0 / scale + offX, gy0 / scale + offY, gx1 / scale + offX, gy1 / scale + offY].map((v) => Math.round(v * 100) / 100), c: Math.round(wd.confidence) });
      }
      if (words.length) lines.push(words);
    }
  }
  return lines;
}
// render a rectangle of the page (page points) to a canvas at `scale`
async function renderRegion(page, rect, scale) {
  const x0 = rect ? rect[0] : 0, y0 = rect ? rect[1] : 0;
  const vp0 = page.getViewport({ scale: 1 });
  const wpt = rect ? rect[2] - rect[0] : vp0.width, hpt = rect ? rect[3] - rect[1] : vp0.height;
  const vp = page.getViewport({ scale, offsetX: -x0 * scale, offsetY: -y0 * scale });
  const c = document.createElement('canvas'); c.width = Math.max(1, Math.ceil(wpt * scale)); c.height = Math.max(1, Math.ceil(hpt * scale));
  const cx = c.getContext('2d'); cx.fillStyle = '#fff'; cx.fillRect(0, 0, c.width, c.height);
  await page.render({ canvasContext: cx, viewport: vp }).promise;
  return c;
}

async function runOcrPage(p, slot, gen) {
  const stale = () => gen !== ocr.gen || p.d.closed;
  if (p.d.closed) return;
  p.ocr = 'running'; updatePageStatus(p); ocr.partial = ocr.partial || {}; ocr.partial[slot] = 0;
  const t0 = performance.now(); let mode = 'full', regions = [], nImg = 0, nPaths = 0, w = null;
  try {
    // 1) decide what to read on this page
    const hasText = p.nativeChars >= 25;
    if (hasText && settings.textMode !== 'whole') {
      const f = await findPictureRegions(p); regions = f.regions; nImg = f.images; nPaths = f.paths;
      if (stale()) return;
      if (!regions.length) {
        // vector-drawn diagrams are not pictures; only fall back to a whole-page read for pages that are mostly drawing
        if (settings.vectorFallback && p.nativeChars < 150 && nPaths > 400) { mode = 'full'; }
        else mode = 'none';
      } else mode = 'regions';
    }
    let lines = [];
    if (mode !== 'none') {
      w = await getWorker(slot); if (stale()) return;
      const dpi = String(Math.round(72 * settings.scale));
      const want = `${settings.psm}|${dpi}`;
      if (ocr.dpi[slot] !== want) { await w.setParameters({ tessedit_pageseg_mode: String(settings.psm), preserve_interword_spaces: '1', user_defined_dpi: dpi }); ocr.dpi[slot] = want; }
      const page = await p.d.doc.getPage(p.num);
      const jobs = mode === 'full' ? [{ b: null, nat: 0 }] : regions;
      for (let ji = 0; ji < jobs.length; ji++) {
        const j = jobs[ji]; const wpt = j.b ? j.b[2] - j.b[0] : p.w, hpt = j.b ? j.b[3] - j.b[1] : p.h;
        let scale = +settings.scale;
        if (j.b && j.nat) scale = Math.min(scale, Math.max(2, j.nat * 2));          // no point rendering far above the picture's own resolution
        const maxSide = 12000; if (Math.max(wpt, hpt) * scale > maxSide) scale = maxSide / Math.max(wpt, hpt);
        const c = await renderRegion(page, j.b, scale);
        if (stale()) { c.width = c.height = 0; return; }
        let got; try { got = await readCanvas(w, c, scale, j.b ? j.b[0] : 0, j.b ? j.b[1] : 0, slot, gen, ji / jobs.length, 1 / jobs.length, (hasText && mode === 'full') ? 60 : 15); } finally { c.width = c.height = 0; }
        if (got === null) return;
        lines = lines.concat(got);
      }
      try { page.cleanup(); } catch {}
    }
    const ms = Math.round(performance.now() - t0);
    stats.ocrPages.push({ doc: p.d.name, page: p.num, ms, mode, regions: regions.length, images: nImg, paths: nPaths, lines: lines.length });
    p.ocrMode = mode; p.ocrRegions = regions.length;
    setOcrResult(p, lines, ms, false);
    cachePut(ocrKey(p), { lines, ms, at: Date.now(), name: p.d.name, v: 2, mode, rv: RULES_VERSION, regions: regions.length });
    touchDocUsed(p.d.hash, p.d.name);
    ocr.counts[mode === 'none' ? 'none' : mode === 'regions' ? 'regions' : 'whole']++;
    ocr.done++; ocr.doneTimes.push(performance.now());
  } catch (e) {
    if (stale()) return; console.error('picture read failed', e); p.ocr = 'error'; updatePageStatus(p); ocr.done++; ocr.doneTimes.push(performance.now());
    toast('Couldn’t read pictures on page ' + p.num + ': ' + (e.message || e), 6000);
  } finally { if (ocr.partial) ocr.partial[slot] = 0; }
}
// is a saved result still good under the current settings?
function cacheUsable(c) {
  if (!c || !Array.isArray(c.lines)) return false;
  if (!c.mode) return true;                                  // v1.0 / v1.1 entry: whole-page read, always valid
  if (c.mode === 'full') return true;
  if (settings.textMode === 'whole') return false;           // user wants whole pages now
  return c.rv === RULES_VERSION;
}
function setOcrResult(p, rawLines, ms, fromCache) {
  p.ocrRaw = rawLines; p.ocrMs = ms; p.ocr = 'done'; p.ocrCached = fromCache;
  // drop picture-text words that duplicate native text already on the page
  const nat = p.nativeLines.flatMap((l) => l.words.map((w) => w.box));
  p.ocrLines = [];
  for (const ws of rawLines) {
    const keep = nat.length ? ws.filter((w) => !nat.some((nb) => overlapFrac(w.box, nb) > 0.5)) : ws;
    if (!keep.length) continue;
    const ln = newLine(p.num, 'ocr', 'h', p.d); for (const w of keep) addWord(ln, w.t, w.box, true); p.ocrLines.push(ln);
  }
  updatePageStatus(p); if (!fromCache) scheduleRefresh();
}
function cancelOcr(silent) {
  const had = ocr.running || ocr.queue.length;
  ocr.gen++; for (const p of ocr.queue) { p.ocr = 'none'; updatePageStatus(p); }
  ocr.queue = [];
  for (const p of ocr.busy || []) if (p && p.ocr === 'running') { p.ocr = 'none'; updatePageStatus(p); }
  const ws = ocr.workers; ocr.workers = []; ocr.jobs = []; ocr.dpi = []; ws.forEach((wp) => wp && wp.then((w) => w.terminate()).catch(() => {}));
  ocr.running = 0; ocr.busy = []; ocr.total = 0; ocr.done = 0; ocr.startedAt = 0; ocr.doneTimes = []; etaShown = null; ocr.partial = {}; showOcrProgress();
  if (had && !silent) toast('Stopped reading pictures. Finished pages are kept.');
}
let refreshT = null, lastRefresh = 0;
function scheduleRefresh() { if (refreshT) return; const wait = Math.max(250, 2500 - (performance.now() - lastRefresh)); refreshT = setTimeout(() => { refreshT = null; lastRefresh = performance.now(); refreshSearch(); }, wait); }

// ---------- search ----------
const isWordCh = (c) => !!c && /[A-Za-z0-9_]/.test(c);
// Picture reading often swaps look-alike characters (CAT5E -> CATSE, 10174 -> IO174). Length-preserving fold for those lines.
const LOOK = { '0': 'o', 'o': 'o', 'q': 'o', '1': 'i', 'l': 'i', 'i': 'i', '|': 'i', '!': 'i', '5': 's', 's': 's', '8': 'b', 'b': 'b', '2': 'z', 'z': 'z' };
const fold = (t) => { let r = ''; for (const ch of t.toLowerCase()) r += LOOK[ch] || ch; return r.length === t.length ? r : t.toLowerCase(); };
function findHits(lvl) {
  const out = []; if (!lvl.term) return out;
  const plain = lvl.case ? lvl.term : lvl.term.toLowerCase(); const folded = fold(lvl.term);
  for (const p of scopePages()) for (const ln of [...p.nativeLines, ...p.ocrLines]) {
    const useFold = lvl.look && ln.source === 'ocr' && !lvl.case;
    const needle = useFold ? folded : plain;
    const hay = useFold ? (ln.folded ??= fold(ln.text)) : lvl.case ? ln.text : (ln.lower ??= ln.text.toLowerCase()); let i = hay.indexOf(needle);
    while (i >= 0) {
      const e = i + needle.length;
      if (!lvl.word || (!isWordCh(ln.text[i - 1]) && !isWordCh(ln.text[e]))) out.push(makeHit(ln, i, e));
      i = hay.indexOf(needle, i + 1);
    }
  }
  return out;
}
function makeHit(ln, s, e) {
  let box = null;
  for (const w of ln.words) {
    if (w.e <= s || w.s >= e) continue;
    const a = Math.max(s, w.s) - w.s, b = Math.min(e, w.e) - w.s;
    const [t0, t1] = widthRatio(w.t, a, b, w.font);
    const bx = sliceBox(w.box, ln.dir, t0, t1);
    box = union(box, bx);
  }
  return { page: ln.page, d: ln.d, line: ln, s, e, box: box || ln.box, source: ln.source };
}
const pageKey = (h) => h.d.id + ':' + h.page;
function computeChain() {
  let prev = null;
  for (const lvl of Q.chain) {
    let hits = findHits(lvl);
    if (prev) {
      if (lvl.scope === 'section') {
        // same section (PDFs with bookmarks) - a hit outside every section, or in a PDF without usable bookmarks, uses the same page
        const key = (h) => { const i = hitSection(h); return i >= 0 ? 's' + h.d.id + ':' + i : 'p' + pageKey(h); };
        const ks = new Set(prev.map(key)); hits = hits.filter((h) => ks.has(key(h)));
      }
      else if (lvl.scope === 'pages') {
        const N = lvl.pages || 2, by = new Map(); for (const h of prev) { if (!by.has(h.d.id)) by.set(h.d.id, new Set()); by.get(h.d.id).add(h.page); }
        hits = hits.filter((h) => { const st = by.get(h.d.id); if (!st) return false; for (let k = -N; k <= N; k++) if (st.has(h.page + k)) return true; return false; });
      }
      else if (lvl.scope === 'page') { const pg = new Set(prev.map(pageKey)); hits = hits.filter((h) => pg.has(pageKey(h))); }
      else if (lvl.scope === 'line') { const ls = new Set(prev.map((h) => h.line.id)); hits = hits.filter((h) => ls.has(h.line.id)); }
      else { const by = new Map(); for (const h of prev) { const k = pageKey(h); if (!by.has(k)) by.set(k, []); by.get(k).push(h.box); }
        hits = hits.filter((h) => (by.get(pageKey(h)) || []).some((b) => rectGap(b, h.box) <= lvl.radius)); }
    }
    lvl.hits = hits; prev = hits;
  }
}
function doSearch(refine) {
  const term = $('searchInput').value.trim(); if (!term || !docs.length) return;
  const lvl = { term, case: $('optCase').checked, word: $('optWord').checked, look: $('optLook').checked, scope: settings.scope, radius: +settings.radius, pages: +settings.pages, hits: [] };
  if (refine && Q.chain.length) Q.chain.push(lvl); else { lvl.scope = null; Q.chain = [lvl]; }
  $('searchInput').value = ''; Q.activeHit = null; refreshSearch();
  const last = Q.chain[Q.chain.length - 1]; if (last.hits.length) selectHit(0);
}
let hitIdx = new Map();                           // page object -> [{li, h}] so highlights are drawn without scanning every hit
function refreshSearch() {
  computeChain();
  if (Q.activeHit) { const L = curHits(); const k = L.findIndex((h) => h.line.id === Q.activeHit.line.id && h.s === Q.activeHit.s); Q.activeHit = k >= 0 ? L[k] : null; }
  const old = hitIdx; hitIdx = new Map();
  Q.chain.forEach((l, li) => { for (const h of l.hits) { const p = h.d.pages[h.page - 1]; if (!p) continue; if (!hitIdx.has(p)) hitIdx.set(p, []); hitIdx.get(p).push({ li, h }); } });
  renderChain(); renderResults(); markActiveRow();
  for (const p of old.keys()) drawHighlights(p); for (const p of hitIdx.keys()) if (!old.has(p)) drawHighlights(p);
}
const curHits = () => (Q.chain.length ? Q.chain[Q.chain.length - 1].hits : []);
function scopeLabel(l) {
  if (l.scope === 'section') { const ds = allMode() ? docs : [S]; return ds.some(hasSections) ? (ds.every(hasSections) ? 'section' : 'section/page') : 'page'; }
  return l.scope === 'page' ? 'page' : l.scope === 'line' ? 'line' : l.scope === 'near' ? `≤${l.radius / 72}"` : l.scope === 'pages' ? `±${l.pages} pg` : '';
}
function scopeDesc(l) {
  if (l.scope === 'section') { const ds = allMode() ? docs : [S]; return ds.some(hasSections) ? 'the same section (from the PDF\'s bookmarks; a PDF without bookmarks uses the same page)' : 'the same page (no bookmarks found)'; }
  return l.scope === 'near' ? `nearby (${l.radius / 72} in)` : l.scope === 'pages' ? `${l.pages} page${l.pages === 1 ? '' : 's'} of each other` : 'the same ' + l.scope;
}
function renderChain() {
  const c = $('crumbs'); c.innerHTML = '';
  Q.chain.forEach((l, i) => {
    if (i) { const s = document.createElement('span'); s.className = 'crumb-sep'; s.textContent = '›'; c.appendChild(s); }
    const b = document.createElement('button'); b.className = 'crumb' + (i === Q.chain.length - 1 ? ' current' : '');
    b.title = i ? `Refined within ${scopeDesc(l)}. Click to go back to this level.` : 'Click to go back to this level';
    b.innerHTML = (i ? `<span class="scope">${scopeLabel(l)}</span>` : '') + esc(l.term) + `<span class="cnt">${l.hits.length}</span>`;
    b.onclick = () => { Q.chain = Q.chain.slice(0, i + 1); Q.activeHit = null; refreshSearch(); };
    c.appendChild(b);
  });
  if (Q.chain.length) {
    if (Q.chain.length > 1) { const x = document.createElement('button'); x.className = 'crumb-x'; x.title = 'Remove last term'; x.textContent = '×'; x.onclick = () => { Q.chain.pop(); Q.activeHit = null; refreshSearch(); }; c.appendChild(x); }
    const cl = document.createElement('button'); cl.className = 'crumb-clear'; cl.textContent = 'Clear'; cl.onclick = () => { Q.chain = []; Q.activeHit = null; refreshSearch(); }; c.appendChild(cl);
  }
  $('refineBtn').disabled = !Q.chain.length; updateScopeNote();
  $('searchInput').placeholder = Q.chain.length ? `Search within "${Q.chain.map((l) => l.term).join(' › ')}"…` : 'Search text and pictures…';
}
function nearbyText(h) {
  if (h.line.text.length >= 28) return '';
  const p = h.d.pages[h.page - 1]; const near = [];
  for (const ln of [...p.nativeLines, ...p.ocrLines]) { if (ln === h.line || !/[A-Za-z0-9]{2}/.test(ln.text)) continue; const g = rectGap(ln.box, h.box); if (g <= 30) near.push([g, ln.text]); }
  near.sort((a, b) => a[0] - b[0]);
  const txt = near.slice(0, 4).map((n) => n[1].length > 30 ? n[1].slice(0, 30) + '…' : n[1]).join(' · ');
  return txt ? `<span class="near" title="Text close to this result on the page">near: ${esc(txt)}</span>` : '';
}
function snippet(h) {
  const t = h.line.text; const a = Math.max(0, h.s - 45), b = Math.min(t.length, h.e + 70);
  return (a ? '…' : '') + esc(t.slice(a, h.s)) + '<mark>' + esc(t.slice(h.s, h.e)) + '</mark>' + esc(t.slice(h.e, b)) + (b < t.length ? '…' : '');
}
function renderResults() {
  const ol = $('results'); ol.innerHTML = ''; ol.classList.toggle('grouped', allMode()); const hits = curHits(); const sp = scopePages();
  const pendingOcr = sp.filter((p) => p.ocr === 'queued' || p.ocr === 'running').length;
  const loadingN = (allMode() ? docs : [S]).filter(isLoading).length;
  const needOcr = sp.filter((p) => p.ocr !== 'done' && p.nativeChars < 25 && !isLoading(p.d)).length;   // pages of a PDF still loading are covered by the loading note
  let sum = '';
  if (Q.chain.length) {
    const pages = new Set(hits.map(pageKey)).size; const nd = new Set(hits.map((h) => h.d)).size;
    sum = (loadingN ? 'Results so far - ' : '') + `${hits.length} result${hits.length === 1 ? '' : 's'} on ${pages} page${pages === 1 ? '' : 's'}` + (allMode() ? ` in ${nd} of ${docs.length} PDF${docs.length === 1 ? '' : 's'}` : '');
    if (pendingOcr) sum += ` · still reading pictures on ${pendingOcr} page(s), results will update`;
    else if (needOcr) sum += ` · ${needOcr} image page(s) not read yet`;
    if (loadingN) sum += ` - ${loadingN} PDF${loadingN === 1 ? ' is' : 's are'} still loading, results will update`;
  } else if (docs.some(isLoading)) { const n = docs.filter(isLoading).length; sum = `${n} PDF${n === 1 ? ' is' : 's are'} still loading`; }
  else if (docs.length) sum = allMode() ? `${docs.length} PDF${docs.length === 1 ? '' : 's'} open · ${sp.length} pages · ${sp.filter((p) => p.ocr === 'done').length} with pictures read` : `${S.pages.length} pages · ${S.pages.filter((p) => p.ocr === 'done').length} with pictures read` + (pendingOcr ? ` · reading pictures` : '');
  $('resultSummary').textContent = sum; $('hitNav').hidden = !hits.length;
  const perDoc = new Map(); for (const h of hits) perDoc.set(h.d, (perDoc.get(h.d) || 0) + 1);
  const MAX = 600; let lastPage = 0, lastDoc = null;
  hits.slice(0, MAX).forEach((h, i) => {
    if (allMode() && h.d !== lastDoc) { const li = document.createElement('li'); li.className = 'res-doc'; li.innerHTML = `<span class="rdn">${esc(h.d.name)}</span><span class="rdc">${perDoc.get(h.d)} hit${perDoc.get(h.d) === 1 ? '' : 's'}</span>`; ol.appendChild(li); lastDoc = h.d; lastPage = 0; }
    if (h.page !== lastPage) { const li = document.createElement('li'); li.className = 'res-page'; const st = sectionTitle(h); li.textContent = 'Page ' + h.page + (st ? ' · ' + st : ''); if (st) li.title = 'Section: ' + st; ol.appendChild(li); lastPage = h.page; }
    const li = document.createElement('li'); li.className = 'res-hit'; li.dataset.idx = i;
    li.innerHTML = `<span class="badge ${h.source}">${h.source === 'ocr' ? 'picture' : 'text'}</span>${snippet(h)}${nearbyText(h)}`;
    li.onclick = () => selectHit(i); ol.appendChild(li);
  });
  if (hits.length > MAX) { const li = document.createElement('li'); li.className = 'res-more'; li.textContent = `Showing first ${MAX} of ${hits.length}. Refine to narrow down.`; ol.appendChild(li); }
}
function markActiveRow() {
  document.querySelectorAll('.res-hit.active').forEach((e) => e.classList.remove('active'));
  if (!Q.activeHit) return; const i = curHits().indexOf(Q.activeHit);
  const row = document.querySelector(`.res-hit[data-idx="${i}"]`); if (row) { row.classList.add('active'); row.scrollIntoView({ block: 'nearest' }); }
}
function selectHit(i) {
  const hits = curHits(); if (!hits.length) return; i = (i + hits.length) % hits.length; const h = hits[i];
  const prev = Q.activeHit; Q.activeHit = h; markActiveRow();
  if (h.d !== S) switchDoc(h.d);                       // jump to the PDF the result is in
  if (prev) { const pp = prev.d.pages[prev.page - 1]; if (pp && pp !== h.d.pages[h.page - 1]) drawHighlights(pp); }
  const p = h.d.pages[h.page - 1]; if (!p) return; drawHighlights(p);
  const hh = Math.min(h.box[3] - h.box[1], h.box[2] - h.box[0]);
  if ($('optAutoZoom').checked && hh * S.zoom < 13) applyZoom(String(Math.min(4, Math.round((18 / hh) * 4) / 4)), true);
  const v = $('viewer'); const cx = (h.box[0] + h.box[2]) / 2 * S.zoom, cy = (h.box[1] + h.box[3]) / 2 * S.zoom;
  v.scrollTo({ top: p.el.offsetTop + cy - v.clientHeight / 2, left: p.el.offsetLeft + cx - v.clientWidth / 2, behavior: 'auto' });
  setCurrent(h.page);
}
function drawHighlights(p) {
  if (!p?.ovl) return; p.ovl.innerHTML = ''; const list = hitIdx.get(p); if (!list || !Q.chain.length) return;
  const last = Q.chain.length - 1; const frag = document.createDocumentFragment();
  for (const { li, h } of list) {
    const d = document.createElement('div'); const pad = 1.5;
    d.className = 'hl ' + (li === last ? 'cur' : 'lv' + (li % 3)) + (h === Q.activeHit ? ' active' : '');
    d.style.left = ((h.box[0] - pad) / p.w * 100) + '%'; d.style.top = ((h.box[1] - pad) / p.h * 100) + '%';
    d.style.width = ((h.box[2] - h.box[0] + 2 * pad) / p.w * 100) + '%'; d.style.height = ((h.box[3] - h.box[1] + 2 * pad) / p.h * 100) + '%';
    d.title = `${Q.chain[li].term} (${h.source === 'ocr' ? 'picture' : 'text'})`; frag.appendChild(d);
  }
  p.ovl.appendChild(frag);
}

// ---------- UI wiring ----------
$('fileInput').onchange = (e) => { const f = [...e.target.files]; e.target.value = ''; openFiles(f); };
let dragN = 0;
window.addEventListener('dragenter', (e) => { if ([...(e.dataTransfer?.types || [])].includes('Files')) { dragN++; $('dropOverlay').hidden = false; } e.preventDefault(); });
window.addEventListener('dragleave', () => { if (--dragN <= 0) { dragN = 0; $('dropOverlay').hidden = true; } });
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => { e.preventDefault(); dragN = 0; $('dropOverlay').hidden = true; const fs = [...e.dataTransfer.files].filter(isPdfFile); if (fs.length) openFiles(fs); else toast('Drop a PDF file.'); });
$('prevPage').onclick = () => gotoPage(S.current - 1); $('nextPage').onclick = () => gotoPage(S.current + 1);
$('pageInput').onchange = () => gotoPage(+$('pageInput').value);
$('zoomIn').onclick = () => zoomStep(1); $('zoomOut').onclick = () => zoomStep(-1);
$('zoomSelect').onchange = (e) => { if (e.target.value !== 'custom') applyZoom(e.target.value); };
window.addEventListener('resize', () => { if (['fitw', 'fitp'].includes(S.zoomMode)) applyZoom(S.zoomMode); });
$('newSearchBtn').onclick = () => doSearch(false); $('refineBtn').onclick = () => doSearch(true);
$('searchInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); doSearch(!(e.ctrlKey || e.metaKey)); } });
$('prevHit').onclick = () => selectHit(curHits().indexOf(Q.activeHit) - 1); $('nextHit').onclick = () => selectHit(curHits().indexOf(Q.activeHit) + 1);
$('optCase').checked = settings.case; $('optLook').checked = settings.look; $('optWord').checked = settings.word; $('optScope').value = settings.scope; $('optRadius').value = String(settings.radius); $('optRadius').hidden = settings.scope !== 'near'; $('optPages').value = String(settings.pages); $('optPages').hidden = settings.scope !== 'pages'; updateScopeNote();
$('optLook').onchange = (e) => { settings.look = e.target.checked; saveSettings(); };
$('optCase').onchange = (e) => { settings.case = e.target.checked; saveSettings(); };
$('optWord').onchange = (e) => { settings.word = e.target.checked; saveSettings(); };
$('optSearchIn').value = settings.searchAll ? 'all' : 'doc';
$('optSearchIn').onchange = (e) => { settings.searchAll = e.target.value === 'all'; saveSettings(); refreshSearch(); updateScopeNote(); };
function syncScopeUI() { $('optRadius').hidden = settings.scope !== 'near'; $('optPages').hidden = settings.scope !== 'pages'; updateScopeNote(); }
$('optScope').onchange = (e) => { settings.scope = e.target.value; saveSettings(); syncScopeUI(); };
$('optRadius').onchange = (e) => { settings.radius = +e.target.value; saveSettings(); updateScopeNote(); };
$('optPages').onchange = (e) => { settings.pages = +e.target.value; saveSettings(); updateScopeNote(); };
document.querySelectorAll('.tab').forEach((t) => (t.onclick = () => {
  document.querySelectorAll('.tab,.tabpane').forEach((x) => x.classList.remove('active')); t.classList.add('active'); $(t.dataset.tab).classList.add('active');
}));
$('ocrCancel').onclick = () => cancelOcr(false);
$('settingsBtn').onclick = (e) => { e.stopPropagation(); $('settingsPanel').hidden = !$('settingsPanel').hidden; };
document.addEventListener('click', (e) => { if (!$('settingsPanel').hidden && !$('settingsPanel').contains(e.target) && e.target !== $('settingsBtn')) $('settingsPanel').hidden = true; });
$('optAutoOcr').checked = settings.autoOcr; $('optScale').value = String(settings.scale); $('optPsm').value = String(settings.psm); $('optWorkers').value = String(settings.workers); $('optTextMode').value = settings.textMode; $('optVector').checked = settings.vectorFallback;
$('optAutoOcr').onchange = (e) => { settings.autoOcr = e.target.checked; saveSettings(); };
$('optScale').onchange = (e) => { settings.scale = +e.target.value; saveSettings(); };
$('optPsm').onchange = (e) => { settings.psm = +e.target.value; saveSettings(); };
$('optWorkers').onchange = (e) => { settings.workers = e.target.value === 'auto' ? 'auto' : +e.target.value; saveSettings(); };
$('optTextMode').onchange = (e) => { settings.textMode = e.target.value; saveSettings(); };
$('optVector').onchange = (e) => { settings.vectorFallback = e.target.checked; saveSettings(); };
$('clearCacheBtn').onclick = async () => { await idb('readwrite', (st) => st.clear()); $('cacheInfo').textContent = 'Cache cleared.'; refreshCacheInfo(); };
$('settingsBtn').addEventListener('click', () => { if (!$('settingsPanel').hidden) refreshCacheInfo(); });
// startup: forget saved picture text of PDFs not opened in 90 days, in the background
setTimeout(() => { cleanupOldCache(); }, 1500);
window.addEventListener('keydown', (e) => {
  if (e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight') && docs.length > 1) { e.preventDefault(); const i = docs.indexOf(S); switchDoc(docs[(i + (e.key === 'ArrowRight' ? 1 : docs.length - 1)) % docs.length]); return; }
  const inInput = /INPUT|SELECT|TEXTAREA/.test(document.activeElement?.tagName);
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') { e.preventDefault(); $('searchInput').focus(); }
  else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'o') { e.preventDefault(); $('fileInput').click(); }
  else if (e.altKey && (e.key === 'ArrowRight' || e.key === 'ArrowLeft') && docs.length > 1) { e.preventDefault(); const i = docs.indexOf(S); switchDoc(docs[(i + (e.key === 'ArrowRight' ? 1 : docs.length - 1)) % docs.length]); }
  else if ((e.ctrlKey || e.metaKey) && (e.key === '=' || e.key === '+')) { e.preventDefault(); zoomStep(1); }
  else if ((e.ctrlKey || e.metaKey) && e.key === '-') { e.preventDefault(); zoomStep(-1); }
  else if (e.key === 'F3') { e.preventDefault(); const i = curHits().indexOf(Q.activeHit); selectHit(e.shiftKey ? i - 1 : i + 1); }
  else if (!inInput && e.key === 'PageDown' && e.altKey) gotoPage(S.current + 1);
  else if (!inInput && e.key === 'PageUp' && e.altKey) gotoPage(S.current - 1);
});
$('viewer').addEventListener('wheel', (e) => { if (e.ctrlKey && S.doc) { e.preventDefault(); zoomStep(e.deltaY < 0 ? 1 : -1); } }, { passive: false });
// Tells the local server that a tab is still open, so the installed version can close itself when you are done.
(function keepAlive() {
  const ping = () => { fetch('__ping', { cache: 'no-store' }).catch(() => {}); };
  setInterval(ping, 15000); document.addEventListener('visibilitychange', () => { if (!document.hidden) ping(); }); ping();
})();
window.__openFile = openFile; window.__openFiles = openFiles; window.__switchDoc = (i) => switchDoc(docs[i]); window.__closeDoc = (i) => closeDoc(docs[i]); window.__cancelOcr = cancelOcr; window.__doSearch = (t, refine, scope, pages) => { if (scope) { settings.scope = scope; $('optScope').value = scope; } if (pages) { settings.pages = pages; $('optPages').value = String(pages); } syncScopeUI(); $('searchInput').value = t; doSearch(refine); return Q.chain.map((l) => ({ term: l.term, scope: l.scope, hits: l.hits.length, pages: [...new Set(l.hits.map((h) => h.page))], docs: [...new Set(l.hits.map((h) => h.d.name))] })); };
window.__findPictureRegions = findPictureRegions;
window.__setMode = (m) => { settings.textMode = m; }; window.__queue = (n) => queueOcr(n.map((k) => S.pages[k - 1]));

window.__THR = THR;
window.__CFG = CFG; window.__ocr = ocr;
window.__sections = (i) => { const d = docs[i]; return d && { state: d.secState, info: d.secInfo, list: d.sections && d.sections.map((x) => [x.page, Math.round(x.y), x.level, x.title]) }; }; window.__note = scopeNoteText; window.__cache = { summary: cacheSummary, cleanup: cleanupOldCache, refresh: refreshCacheInfo, touch: touchDocUsed, info: cleanup, maxAgeDays: CACHE_MAX_AGE_DAYS };
