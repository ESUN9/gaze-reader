// Gaze Reader app: comic reader UI on top of the shared gaze engine.
import { GazeEngine, ENGINE_DEFAULTS, ENGINE_KEYS, GESTURES, GNAME, APP_BASE, clamp, orient, stripCalib, b64urlEncode, b64urlDecode, migrateCalibration } from './engine.js';
import { runCalibration, runRecenter, runCheck } from './calib-ui.js';
import { detectPanels } from './panels.js';

const $ = (id) => document.getElementById(id);
const SIM = new URLSearchParams(location.search).has('sim');

/* ------------------------------------------------------------------ settings + storage */
const APP_DEFAULTS = { layout: 'scroll', stepSize: 0.7, swipeStep: 0.85, rtl: false, recenterOnStart: true, showRail: true, showPreview: false, autoHideBar: false, webStayOn: true, webNextChapter: true };
const DEFAULTS = { ...ENGINE_DEFAULTS, ...APP_DEFAULTS };
function save(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { console.warn('save failed', k, e); } }
function load(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } }
const S = Object.assign({}, DEFAULTS, load('gr:settings', {}));
const saveSettings = () => save('gr:settings', S);
// calibration storage: 3.0 key; 1.0 calibrations (same inputs) are carried over, 2.0's are not usable
const calKey = (o = orient()) => 'gr:calib3:' + o;
const loadCalib = (o = orient()) => {
  let c = load(calKey(o), null);
  if (!c) { c = migrateCalibration(load('gr:calib:' + o, null)); if (c) save(calKey(o), c); }
  return migrateCalibration(c);
};
const hadV2Calib = () => !!(load('gr:calib2:port', null) || load('gr:calib2:land', null));
if (S.drift !== undefined) delete S.drift;
if (S.scrollStyle !== undefined) { if (S.scrollStyle === 'glide') S.trigger = 'glide'; delete S.scrollStyle; }

// import settings + calibration from a transfer link (#sync=...)
if (location.hash.startsWith('#sync=')) {
  try {
    const d = b64urlDecode(location.hash.slice(6));
    if (d.s) { Object.assign(S, d.s); saveSettings(); }
    if (d.c) for (const o of ['port', 'land']) if (d.c[o]) save(calKey(o), d.c[o]);
    history.replaceState(null, '', location.pathname + location.search);
    setTimeout(() => toast('Settings and calibration imported', 2500), 300);
  } catch (e) { console.warn(e); }
}

/* ------------------------------------------------------------------ ui helpers */
let toastT;
function toast(msg, ms = 1200) { const t = $('toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), ms); }
function setStatus(kind, text) { const s = $('status'); s.className = 'grow ' + kind; s.querySelector('span').textContent = text; }
function loading(text) { const l = $('loading'); if (!text) l.classList.add('hidden'); else { l.textContent = text; l.classList.remove('hidden'); } }
const reader = $('reader');
const viewH = () => reader.clientHeight;
const show = (id) => $(id).classList.remove('hidden'), hide = (id) => $(id).classList.add('hidden');

/* ------------------------------------------------------------------ engine */
const engine = new GazeEngine({
  settings: S, calib: loadCalib(), sim: SIM,
  on: {
    status: setStatus, loading,
    error: (m) => toast(m, 6000),
    gaze: (y, visible) => { const d = $('dot'); d.style.opacity = visible ? 1 : 0.25; d.style.top = clamp(y, 0, 1) * 100 + '%'; },
    dwell: (zone, p) => {
      const primed = zone === 'primed';
      $('dwellB').style.width = zone === 'bottom' || primed ? p * 100 + '%' : '0';
      $('dwellB').classList.toggle('primed', primed); $('primeT').classList.toggle('on', primed);
      $('dwellT').style.width = zone === 'top' ? p * 100 + '%' : '0';
    },
    moved: () => { if (doc && !engine.paused && !busy) recenter(true); },
    glide: (v) => setGlide(v),
    action: (a, src) => act(a, src),
    stream: (st) => { if (S.showPreview) { $('preview').srcObject = st; st && $('preview').play().catch(() => {}); } },
    hud: (h) => { if (!S.showPreview) return; const el = $('hud'); el.classList.remove('hidden');
      el.textContent = `fps ${h.fps}  gaze ${h.gaze.toFixed(2)} raw ${h.raw.toFixed(2)}\nadjust ×${h.adj.a.toFixed(2)} ${h.adj.c >= 0 ? '+' : ''}${h.adj.c.toFixed(2)}${h.primed ? '  PRIMED' : ''}\nlook ${h.feat[0].toFixed(2)} iris ${h.feat[1].toFixed(3)} pitch ${h.feat[2].toFixed(2)}\nblink ${h.blink.toFixed(2)} brow ${(h.bs.browInnerUp || 0).toFixed(2)} jaw ${(h.bs.jawOpen || 0).toFixed(2)}`; },
  },
});
engine.layout = S.layout === 'scroll' ? 'scroll' : 'page';
let busy = false; // a calibration / re-centre screen is up
window.__gr = { engine, setGaze: (y) => { engine.simY = y; }, setBS: (b) => { engine.simBS = b || {}; }, bookmarklet: () => bookmarkletCode(), state: () => ({ gazeY: engine.gazeY, paused: engine.paused, scrollTop: reader.scrollTop, page: currentPage(), layout: S.layout }), act };

async function ensureTracking() {
  if (engine.running) return;
  const ok = await engine.start();
  if (!ok) return;
  if (SIM) { setStatus('on', 'Simulated (mouse = gaze)'); startSimInput(); return; }
  if (!engine.calib) setTimeout(() => calibrate(false, hadV2Calib() ? 'Back to the reliable tracking: one quick setup' : 'Quick setup'), 400);
  else if (S.recenterOnStart) setTimeout(() => { if (doc && !busy) recenter(false); }, 1200);
}

async function calibrate(addAngle = false, intro = '') {
  if (SIM) { toast('Simulator: no calibration needed'); return; }
  if (!engine.running) { await ensureTracking(); if (!engine.running || !engine.calib) return; }
  if (busy) return; busy = true;
  engine.active = false;
  const cal = await runCalibration({ root: document.body, engine, existing: load(calKey(), null), addAngle, intro });
  engine.active = true; busy = false;
  if (!cal) return;
  const then = cal.thenCheck; delete cal.thenCheck;
  if (cal.suggestInput) { S.input = cal.suggestInput; delete cal.suggestInput; saveSettings(); }
  save(calKey(), cal); engine.setCalibration(cal);
  updateWebNotice();
  if (then) checkTracking();
}
async function recenter(auto) {
  if (SIM || !engine.running || !engine.calib || busy) { if (!engine.calib && !SIM) calibrate(false); return; }
  busy = true; engine.active = false;
  await runRecenter({ root: document.body, engine, auto });
  engine.active = true; busy = false;
}
async function checkTracking() {
  if (SIM || !engine.running || !engine.calib || busy) return;
  busy = true;
  const r = await runCheck({ root: document.body, engine });
  busy = false;
  if (r === 'recal') calibrate(false); else if (r === 'recenter') recenter(false);
}

function setPaused(v) { engine.setPaused(v); $('bPause').textContent = v ? 'Resume' : 'Pause'; toast(v ? 'Eye control paused' : 'Eye control on'); setStatus(v ? 'warn' : 'on', v ? 'Paused' : 'Tracking'); }

/* ------------------------------------------------------------------ simulator input (desktop testing) */
function startSimInput() {
  addEventListener('pointermove', e => { engine.simY = e.clientY / innerHeight; });
  addEventListener('keydown', e => {
    if (e.key === 'b') engine.simBS = { eyeBlinkLeft: 0.9, eyeBlinkRight: 0.9 };
    if (e.key === 'e') engine.simBS = { browInnerUp: 0.9, browOuterUpLeft: 0.7, browOuterUpRight: 0.7 };
    if (e.key === 'm') engine.simBS = { jawOpen: 0.9 };
  });
  addEventListener('keyup', () => { engine.simBS = {}; });
}

/* ------------------------------------------------------------------ documents */
let doc = null;
const naturalSort = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
const IMG_RE = /\.(jpe?g|png|webp|gif|bmp|avif)$/i;

async function openFiles(files, fromRecent = false) {
  files = [...files]; if (!files.length) return;
  closeDoc();
  const first = files[0], name = first.name.toLowerCase();
  try {
    loading('Opening ' + first.name + '…');
    if (files.length === 1 && (/\.(cbz|zip)$/.test(name) || first.type.includes('zip'))) await openZip(first);
    else if (files.length === 1 && (name.endsWith('.pdf') || first.type === 'application/pdf')) await openPdf(first);
    else if (/\.(cbr|rar|cb7|7z)$/.test(name)) throw new Error('RAR/7z comics (.cbr/.cb7) aren’t supported. Convert to .cbz (zip) first.');
    else {
      const imgs = files.filter(f => IMG_RE.test(f.name) || f.type.startsWith('image/')).sort((a, b) => naturalSort(a.name, b.name));
      if (!imgs.length) throw new Error('No readable pages found in that file.');
      buildDoc(files.length === 1 ? first.name : `${imgs.length} images`, imgs.map(f => blobPage(() => Promise.resolve(f))));
    }
    if (!fromRecent && files.length === 1) rememberFile(first);
  } catch (e) { loading(); toast(e.message || String(e), 4000); console.error(e); return; }
  loading();
}

async function openZip(file) {
  if (!window.JSZip) throw new Error('ZIP library failed to load.');
  const zip = await JSZip.loadAsync(file);
  const names = Object.keys(zip.files).filter(n => !zip.files[n].dir && IMG_RE.test(n) && !n.startsWith('__MACOSX') && !/\/\._/.test(n)).sort(naturalSort);
  if (!names.length) throw new Error('No images found inside the archive.');
  buildDoc(file.name, names.map(n => blobPage(() => zip.file(n).async('blob'))));
}
function blobPage(getBlob) {
  let url = null;
  return {
    aspect: 1.5,
    async render(pg) {
      const blob = await getBlob(); url = URL.createObjectURL(blob);
      const img = new Image(); img.decoding = 'async'; img.src = url; img.alt = '';
      await img.decode().catch(() => new Promise(r => { img.onload = img.onerror = r; }));
      if (img.naturalWidth) pg.aspect = img.naturalHeight / img.naturalWidth;
      return img;
    },
    release() { if (url) URL.revokeObjectURL(url); url = null; },
  };
}
let pdfjs = null;
async function openPdf(file) {
  if (!pdfjs) { pdfjs = await import('./vendor/pdfjs/pdf.min.mjs'); pdfjs.GlobalWorkerOptions.workerSrc = new URL('./vendor/pdfjs/pdf.worker.min.mjs', import.meta.url).href; }
  const pdf = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
  const v1 = (await pdf.getPage(1)).getViewport({ scale: 1 });
  const pages = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    let task = null;
    pages.push({
      aspect: v1.height / v1.width,
      async render(pg) {
        const page = await pdf.getPage(i), vp1 = page.getViewport({ scale: 1 }); pg.aspect = vp1.height / vp1.width;
        const dpr = Math.min(window.devicePixelRatio || 1, 2), vp = page.getViewport({ scale: reader.clientWidth * dpr / vp1.width });
        const c = document.createElement('canvas'); c.width = Math.round(vp.width); c.height = Math.round(vp.height);
        task = page.render({ canvasContext: c.getContext('2d'), viewport: vp }); await task.promise; task = null; page.cleanup();
        return c;
      },
      release() { if (task) task.cancel(); task = null; },
    });
  }
  buildDoc(file.name, pages);
}
function samplePages() {
  const pal = ['#f4d35e', '#ee964b', '#f95738', '#0d3b66', '#5aa9e6', '#7fc8f8', '#9bc53d', '#c3423f'];
  return Array.from({ length: 8 }, (_, p) => ({
    aspect: 1.5,
    async render() {
      const W = 900, H = 1350, c = document.createElement('canvas'); c.width = W; c.height = H;
      const g = c.getContext('2d'); g.fillStyle = '#fbf8f0'; g.fillRect(0, 0, W, H);
      const rows = [[1], [0.55, 0.45], [1], [0.4, 0.6]]; let y = 40; const rh = (H - 80 - 3 * 24) / 4;
      rows.forEach((row, r) => {
        let x = 40;
        row.forEach((w, k) => {
          const pw = (W - 80 - (row.length - 1) * 24) * w;
          g.fillStyle = pal[(p + r + k) % pal.length]; g.globalAlpha = .35; g.fillRect(x, y, pw, rh); g.globalAlpha = 1;
          g.lineWidth = 6; g.strokeStyle = '#1a1a1a'; g.strokeRect(x, y, pw, rh);
          const bx = x + 30, by = y + 26, bw = Math.min(pw - 60, 330), bh = 84;
          g.fillStyle = '#fff'; g.beginPath(); g.ellipse(bx + bw / 2, by + bh / 2, bw / 2, bh / 2, 0, 0, Math.PI * 2); g.fill(); g.stroke();
          g.fillStyle = '#1a1a1a'; g.font = 'bold 30px Comic Sans MS, Chalkboard, sans-serif'; g.textAlign = 'center';
          g.fillText(`Panel ${r + 1}${row.length > 1 ? 'ABC'[k] : ''}`, bx + bw / 2, by + bh / 2 + 10);
          g.font = '28px sans-serif'; g.fillStyle = '#333';
          g.fillText(r === 3 && k === row.length - 1 ? 'Look down here and hold…' : 'Read me, then keep going', x + pw / 2, y + rh - 40);
          x += pw + 24;
        });
        y += rh + 24;
      });
      g.font = 'bold 34px sans-serif'; g.fillStyle = '#1a1a1a'; g.textAlign = 'right'; g.fillText(`${p + 1} / 8`, W - 44, H - 10);
      return c;
    },
    release() {},
  }));
}

function buildDoc(title, sources) {
  reader.innerHTML = '';
  const pages = sources.map((src, i) => {
    const el = document.createElement('div'); el.className = 'pg'; el.dataset.i = i;
    const ph = document.createElement('div'); ph.className = 'ph'; ph.textContent = `Page ${i + 1}`; el.appendChild(ph);
    return { el, src, i, aspect: src.aspect, loaded: false, loading: null, node: null };
  });
  doc = { title, pages, key: 'gr:pos:' + title + ':' + pages.length };
  pages.forEach(p => reader.appendChild(p.el));
  applyLayout(); observePages();
  hide('welcome'); show('bar'); updateRail(); applyBar();
  const pos = load(doc.key, null);
  if (pos && pos.page > 0) goToPage(pos.page, false).then(() => toast(`Resumed at page ${pos.page + 1}`));
  else reader.scrollTop = 0;
  ensureTracking();
}
function closeDoc() {
  if (!doc) return;
  doc.pages.forEach(unloadPage); pageObserver && pageObserver.disconnect();
  doc = null; reader.innerHTML = '';
}
function sizePage(p) {
  if (S.layout !== 'scroll') { p.el.style.height = ''; return; }
  p.el.style.height = p.loaded ? '' : Math.round(reader.clientWidth * p.aspect) + 'px';
}
const MODE_LABEL = { scroll: 'Scroll', page: 'Pages', panels: 'Panels' };
function applyLayout() {
  reader.classList.toggle('page', S.layout !== 'scroll'); reader.classList.toggle('panels', S.layout === 'panels');
  engine.layout = S.layout === 'scroll' ? 'scroll' : 'page';
  $('bMode').textContent = MODE_LABEL[S.layout] || 'Scroll';
  if (doc) { doc.pages.forEach(sizePage); doc.pages.forEach(p => showPanel(p, -1)); }
  pv.page = -1; pv.idx = -1;
  updateRail();
}

/* ------------------------------------------------------------------ panel-by-panel view */
const pv = { page: -1, idx: -1 };
function panelsOf(p) {
  if (!p.loaded || !p.node) return [];
  if (!p.panels || p.panelsRtl !== S.rtl) { try { p.panels = detectPanels(p.node, S.rtl); } catch (e) { p.panels = []; } p.panelsRtl = S.rtl; }
  return p.panels;
}
function showPanel(p, idx) {
  const n = p.node; if (!n) return;
  const list = idx >= 0 ? panelsOf(p) : [];
  if (S.layout !== 'panels' || idx < 0 || !list[idx]) { p.el.classList.remove('zoom'); n.style.transform = ''; n.style.width = ''; n.style.height = ''; n.style.clipPath = ''; return; }
  const r = list[idx], nw = n.naturalWidth || n.width, nh = n.naturalHeight || n.height;
  const top = S.autoHideBar ? 0 : ($('bar').getBoundingClientRect().bottom || 0);
  const vw = p.el.clientWidth, vh = p.el.clientHeight - top;
  const pw = r.w * nw, ph = r.h * nh, s = Math.min(vw * 0.97 / pw, vh * 0.97 / ph);
  const tx = vw / 2 - (r.x * nw + pw / 2) * s, ty = top + vh / 2 - (r.y * nh + ph / 2) * s;
  p.el.classList.add('zoom'); n.style.width = nw + 'px'; n.style.height = nh + 'px';
  // show only this panel (like Guided View), the rest of the page is masked off
  const px = r.x * nw, py = r.y * nh;
  n.style.clipPath = `inset(${py.toFixed(0)}px ${(nw - px - pw).toFixed(0)}px ${(nh - py - ph).toFixed(0)}px ${px.toFixed(0)}px round 6px)`;
  n.style.transform = `translate(${tx.toFixed(1)}px,${ty.toFixed(1)}px) scale(${s.toFixed(4)})`;
}
async function panelStep(dir, source) {
  const cur = currentPage(), p = doc.pages[cur];
  if (pv.page !== cur) { if (pv.page >= 0 && doc.pages[pv.page]) showPanel(doc.pages[pv.page], -1); pv.page = cur; pv.idx = -1; }
  await loadPage(p);
  if (Math.abs(reader.scrollTop - p.el.offsetTop) > 2) animateScrollTo(p.el.offsetTop, 250);   // line the page up first
  const n = panelsOf(p).length;
  if (dir > 0 && pv.idx < n - 1) { pv.idx++; showPanel(p, pv.idx); if (source) toast(source, 500); return; }
  if (dir < 0 && pv.idx > 0) { pv.idx--; showPanel(p, pv.idx); return; }
  if (dir < 0 && pv.idx === 0) { pv.idx = -1; showPanel(p, -1); return; }      // back to the whole page
  const nxt = cur + dir;
  if (nxt < 0 || nxt >= doc.pages.length) { toast(dir > 0 ? 'End of comic' : 'First page'); return; }
  showPanel(p, -1);
  await goToPage(nxt);
  const q = doc.pages[nxt]; await loadPage(q);
  const m = panelsOf(q).length;
  pv.page = nxt; pv.idx = m ? (dir > 0 ? 0 : m - 1) : -1;
  showPanel(q, pv.idx);
  toast((dir > 0 ? '→ Page ' : '← Page ') + (nxt + 1) + (m ? ` · ${m} panels` : ''), 900);
}
let pageObserver;
function observePages() {
  pageObserver && pageObserver.disconnect();
  pageObserver = new IntersectionObserver((entries) => { for (const e of entries) if (e.isIntersecting) loadPage(doc.pages[+e.target.dataset.i]); }, { root: reader, rootMargin: '150% 0px 150% 0px' });
  doc.pages.forEach(p => pageObserver.observe(p.el));
}
async function loadPage(p) {
  if (!p || p.loaded || p.loading) return p && p.loading;
  p.loading = (async () => {
    try {
      const node = await p.src.render(p);
      if (!doc || doc.pages[p.i] !== p) { p.src.release(); return; }
      const before = p.el.getBoundingClientRect(), above = before.top < reader.getBoundingClientRect().top, oldH = before.height;
      p.el.querySelector('.ph')?.remove();
      p.node = node; p.el.appendChild(node); p.loaded = true; p.panels = null; sizePage(p);
      if (S.layout === 'panels' && pv.page === p.i && pv.idx >= 0) showPanel(p, pv.idx);
      if (above && S.layout === 'scroll') reader.scrollTop += p.el.getBoundingClientRect().height - oldH;
    } catch (e) { console.warn('page', p.i, e); }
    p.loading = null;
  })();
  return p.loading;
}
function unloadPage(p) {
  if (!p.loaded) return;
  if (S.layout === 'scroll') p.el.style.height = p.el.getBoundingClientRect().height + 'px';
  p.node && p.node.remove(); p.node = null; p.loaded = false; p.src.release();
  const ph = document.createElement('div'); ph.className = 'ph'; ph.textContent = `Page ${p.i + 1}`; p.el.appendChild(ph);
}
function currentPage() {
  if (!doc) return 0;
  const mid = reader.scrollTop + viewH() * 0.35;
  let lo = 0, hi = doc.pages.length - 1;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (doc.pages[m].el.offsetTop <= mid) lo = m; else hi = m - 1; }
  return lo;
}
let lastPosSave = 0;
reader.addEventListener('scroll', () => {
  if (!doc) return;
  const now = performance.now();
  if (now - lastPosSave > 800) {
    lastPosSave = now; const cur = currentPage();
    doc.pages.forEach(p => { if (p.loaded && Math.abs(p.i - cur) > 6) unloadPage(p); });
    save(doc.key, { page: cur });
  }
}, { passive: true });
const topPad = () => parseFloat(getComputedStyle(reader).paddingTop) || 0;
async function goToPage(i, smooth = true) {
  if (!doc) return;
  i = clamp(i, 0, doc.pages.length - 1);
  await Promise.all([loadPage(doc.pages[i]), loadPage(doc.pages[i - 1]), loadPage(doc.pages[i + 1])].filter(Boolean));
  const top = doc.pages[i].el.offsetTop;
  animateScrollTo(S.layout === 'scroll' ? Math.max(0, top - topPad()) : top, smooth ? 380 : 0);
}

/* ------------------------------------------------------------------ scrolling + actions */
let anim = null;
function animateScrollTo(target, dur = 420) {
  target = clamp(target, 0, reader.scrollHeight - viewH());
  if (anim) cancelAnimationFrame(anim.raf);
  if (!dur) { reader.scrollTop = target; anim = null; return; }
  const from = reader.scrollTop, t0 = performance.now(), snap = reader.style.scrollSnapType; reader.style.scrollSnapType = 'none';
  anim = {};
  const step = (t) => {
    const k = Math.min(1, (t - t0) / dur), e = 1 - Math.pow(1 - k, 3);
    reader.scrollTop = from + (target - from) * e;
    if (k < 1) anim.raf = requestAnimationFrame(step); else { anim = null; reader.style.scrollSnapType = snap; }
  };
  anim.raf = requestAnimationFrame(step);
}
function act(action, source) {
  if (!action || action === 'none') return;
  if (action === 'pause') { setPaused(!engine.paused); return; }
  if (action === 'recenter') { recenter(false); return; }
  if (action === 'recal') { calibrate(true); return; }
  if (engine.paused || !doc) return;
  const dir = action === 'next' ? 1 : -1;
  if (S.layout === 'panels') { panelStep(dir, source); return; }
  if (S.layout === 'page') {
    const nxt = currentPage() + dir;
    if (nxt < 0 || nxt >= doc.pages.length) { toast(dir > 0 ? 'End of comic' : 'First page'); return; }
    goToPage(nxt); if (source) toast((dir > 0 ? '→ Page ' : '← Page ') + (nxt + 1), 700);
  } else {
    if (dir > 0 && reader.scrollTop + viewH() >= reader.scrollHeight - 4) { toast('End of comic'); return; }
    const step = S.trigger === 'swipe' && dir > 0 && !source ? S.swipeStep : S.stepSize;
    animateScrollTo(reader.scrollTop + dir * viewH() * step);
    if (source) toast(source, 600);
  }
}
let glideV = 0, glideTarget = 0, glideRaf = 0, glideLast = 0;
function setGlide(v) { glideTarget = v; if (v !== 0 && !glideRaf) { glideLast = performance.now(); glideRaf = requestAnimationFrame(glideStep); } }
function glideStep(t) {
  const dt = Math.min(0.05, (t - glideLast) / 1000); glideLast = t;
  glideV += (glideTarget - glideV) * Math.min(1, dt * (glideTarget === 0 ? 14 : 6));
  if (Math.abs(glideV) < 3 && glideTarget === 0) { glideV = 0; glideRaf = 0; return; }
  reader.scrollTop += glideV * dt; glideRaf = requestAnimationFrame(glideStep);
}

/* ------------------------------------------------------------------ recent comic (IndexedDB) */
function idb() {
  return new Promise((res, rej) => { const r = indexedDB.open('gaze-reader', 1); r.onupgradeneeded = () => r.result.createObjectStore('files'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
}
async function idbOp(mode, fn) { const db = await idb(); return new Promise((res, rej) => { const tx = db.transaction('files', mode); const q = fn(tx.objectStore('files')); tx.oncomplete = () => res(q && q.result); tx.onerror = () => rej(tx.error); }); }
async function rememberFile(f) {
  if (f.size > 600 * 1024 * 1024) return;
  try { await idbOp('readwrite', st => st.put({ name: f.name, type: f.type, blob: f, at: Date.now() }, 'last')); navigator.storage?.persist?.(); } catch (e) { console.warn('could not keep comic', e); }
}
async function showRecent() {
  try {
    const r = await idbOp('readonly', st => st.get('last'));
    if (!r) return;
    const b = $('wContinue'); b.textContent = 'Continue: ' + r.name; b.classList.remove('hidden');
    b.onclick = () => openFiles([new File([r.blob], r.name, { type: r.type })], true);
  } catch (e) {}
}

/* ------------------------------------------------------------------ website mode (bookmarklet) */
const WEB_KEYS = [...ENGINE_KEYS, 'stepSize', 'swipeStep', 'webStayOn', 'webNextChapter', 'showRail'];
function webConfig() {
  const s = {}; WEB_KEYS.forEach(k => { if (S[k] !== DEFAULTS[k]) s[k] = S[k]; });
  return { a: APP_BASE, s, c: { port: stripCalib(loadCalib('port')), land: stripCalib(loadCalib('land')) } };
}
const calibStamp = () => [loadCalib('port')?.at || 0, loadCalib('land')?.at || 0].join('/');
function bookmarkletCode() {
  const cfg = b64urlEncode(webConfig()), u = APP_BASE + 'web/gaze-scroll.js';
  return `javascript:(()=>{var c='${cfg}',u='${u}';window.__gazeCfg=c;import(u).then(m=>m.toggle(c)).catch(()=>{var s=document.createElement('script');s.type='module';s.src=u+'?auto';s.onerror=()=>alert('Gaze Scroll cannot run on this site. It blocks add-ons like this.');document.head.appendChild(s)})})()`;
}
function syncLink() { return APP_BASE + '#sync=' + b64urlEncode({ s: S, c: { port: loadCalib('port'), land: loadCalib('land') } }); }
async function copyText(text, what) {
  try { await navigator.clipboard.writeText(text); toast(what + ' copied', 1800); return true; }
  catch (e) {
    const ta = $('copyBox'); ta.value = text; show('copyWrap'); ta.focus(); ta.select();
    toast('Select all and copy the text in the box', 3000); return false;
  }
}
function updateWebNotice() {
  const n = $('webNotice'); if (!n) return;
  const copied = load('gr:bmStamp', null);
  n.classList.toggle('hidden', !(copied && copied !== calibStamp()));
}
function openWebMode() {
  hide('copyWrap');
  const hasCal = !!loadCalib('port') || !!loadCalib('land');
  $('webNoCal').classList.toggle('hidden', hasCal);
  $('bmLink').href = bookmarkletCode();
  $('demoUrl').textContent = APP_BASE + 'web/demo.html';
  updateWebNotice(); show('webmode');
}
$('wWeb').onclick = openWebMode;
$('sWeb').onclick = () => { hide('settings'); openWebMode(); };
$('webDone').onclick = () => hide('webmode');
$('bmCopy').onclick = async () => { if (await copyText(bookmarkletCode(), 'Gaze Scroll code')) save('gr:bmStamp', calibStamp()); updateWebNotice(); };
$('bmLink').onclick = (e) => { e.preventDefault(); toast('Drag this button to your bookmarks bar (on a computer), or use Copy', 3000); };
$('demoCopy').onclick = () => copyText(APP_BASE + 'web/demo.html', 'Demo link');
$('webCal').onclick = () => { hide('webmode'); calibrate(false); };
$('sSync').onclick = () => copyText(syncLink(), 'Transfer link');

/* ------------------------------------------------------------------ rail */
function updateRail() {
  $('rail').classList.toggle('hidden', !S.showRail || !doc);
  $('zoneB').style.cssText = `bottom:0;height:${S.bottomZone * 100}%`;
  $('zoneT').style.cssText = `top:0;height:${S.topZone ? 12 : 0}%`;
}

/* ------------------------------------------------------------------ settings form */
const FORM = [
  ['h', 'Reading'],
  ['layout', 'Layout', 'select', [['scroll', 'Continuous scroll'], ['page', 'One page at a time'], ['panels', 'Panel by panel']], 'Panel by panel zooms to each panel, like Guided View'],
  ['rtl', 'Manga order (right to left)', 'check', null, 'Panel order for manga'],
  ['trigger', 'How to move on', 'select', [['swipe', 'Eye-Swipe: look down, then up'], ['dwell', 'Dwell: hold gaze at the bottom'], ['glide', 'Glide: scrolls while you look down']], 'Eye-Swipe is the most forgiving if tracking is a little off'],
  ['swipeStep', 'Eye-Swipe step', 'range', [0.5, 1, 0.05, v => Math.round(v * 100) + '%'], 'How far a swipe moves (scroll layout)'],
  ['stepSize', 'Dwell / gesture step', 'range', [0.3, 0.95, 0.05, v => Math.round(v * 100) + '%']],
  ['glideSpeed', 'Glide speed', 'range', [200, 1600, 50, v => v + ' px/s']],
  ['h', 'Eye control'],
  ['input', 'Input', 'select', [['both', 'Eyes + head (default)'], ['eyes', 'Eyes only'], ['head', 'Head tilt (steadiest)']]],
  ['bottomZone', 'Bottom zone size', 'range', [0.1, 0.45, 0.01, v => Math.round(v * 100) + '%'], 'Shaded part of the right-edge rail'],
  ['primeMs', 'Eye-Swipe: time at bottom', 'range', [200, 1200, 50, v => v + ' ms'], 'How long you look down before a glance up turns'],
  ['dwellMs', 'Dwell time (scroll)', 'range', [250, 2000, 50, v => v + ' ms']],
  ['pageDwellMs', 'Dwell time (pages / panels)', 'range', [400, 3000, 50, v => v + ' ms']],
  ['topZone', 'Look at top edge to go back', 'check', null, 'Off by default: you naturally look up to start reading'],
  ['topDwellMs', 'Dwell time (top)', 'range', [500, 3000, 50, v => v + ' ms']],
  ['h', 'Staying accurate'],
  ['autoAdjust', 'Auto-adjust while reading', 'check', null, 'Learns from how your eyes move while reading and corrects drift'],
  ['recenterOnStart', 'Re-centre when I open a comic', 'check', null, 'A 1-second dot at the start of each session'],
  ['autoRecenter', 'Re-centre when I move', 'check', null, 'Notices when you shift position and shows the dot'],
  ['tapCorrect', 'Learn from taps', 'check', null, 'When you touch the screen, it fine-tunes itself'],
  ['h', 'Face gestures'],
  ...GESTURES.map(g => ['g_' + g, GNAME[g], 'select', [['none', 'Nothing'], ['next', 'Next'], ['prev', 'Back'], ['pause', 'Pause / resume'], ['recenter', 'Re-centre'], ['recal', 'Add a position']]]),
  ['gestureSens', 'Gesture sensitivity', 'range', [0.6, 1.6, 0.05, v => v.toFixed(2) + '×'], 'Higher = easier to trigger'],
  ['h', 'Websites (Gaze Scroll)'],
  ['webStayOn', 'Stay on across pages', 'check', null, 'Keeps tracking when you go to the next chapter on the same site'],
  ['webNextChapter', 'Find the next chapter', 'check', null, 'At the end of a page, “next” twice opens the next chapter/episode link'],
  ['h', 'Battery & display'],
  ['fpsActive', 'Frame rate when active', 'range', [5, 30, 1, v => v + ' fps']],
  ['fpsIdle', 'Frame rate while reading', 'range', [2, 20, 1, v => v + ' fps'], 'Lower saves battery; reacts a bit slower'],
  ['camRes', 'Camera resolution', 'select', [['normal', '480×360 (accurate)'], ['low', '320×240 (battery saver)']]],
  ['wakeLock', 'Keep screen awake', 'check'],
  ['autoHideBar', 'Hide toolbar while reading', 'check', null, 'Tap ☰ in the corner to bring it back'],
  ['showRail', 'Show gaze marker', 'check'],
  ['showPreview', 'Show camera + debug numbers', 'check'],
];
function renderSettings() {
  const f = $('sForm'); f.innerHTML = '';
  for (const row of FORM) {
    if (row[0] === 'h') { const h = document.createElement('h2'); h.textContent = row[1]; f.appendChild(h); continue; }
    const [key, label, type, opt, hint] = row;
    const lab = document.createElement('label'); lab.className = 'row';
    const sp = document.createElement('span'); sp.textContent = label;
    if (hint) { const sm = document.createElement('small'); sm.textContent = hint; sp.appendChild(sm); }
    lab.appendChild(sp);
    let input;
    if (type === 'select') {
      input = document.createElement('select');
      opt.forEach(([v, t]) => { const o = document.createElement('option'); o.value = v; o.textContent = t; input.appendChild(o); });
      input.value = S[key]; input.onchange = () => { S[key] = input.value; changed(key); };
      lab.appendChild(input);
    } else if (type === 'range') {
      const wrap = document.createElement('span'); wrap.style.cssText = 'display:flex;align-items:center;gap:6px';
      input = document.createElement('input'); input.type = 'range'; [input.min, input.max, input.step] = opt; input.value = S[key];
      const out = document.createElement('output'); out.textContent = opt[3](S[key]);
      input.oninput = () => { S[key] = +input.value; out.textContent = opt[3](S[key]); changed(key); };
      wrap.append(input, out); lab.appendChild(wrap);
    } else {
      input = document.createElement('input'); input.type = 'checkbox'; input.checked = !!S[key];
      input.onchange = () => { S[key] = input.checked; changed(key); };
      lab.appendChild(input);
    }
    input.id = 's_' + key; f.appendChild(lab);
  }
}
function changed(key) {
  saveSettings();
  if (key === 'layout') { const p = currentPage(); applyLayout(); goToPage(p, false); }
  if (key === 'rtl' && doc) { doc.pages.forEach(p => { p.panels = null; showPanel(p, -1); }); pv.idx = -1; }
  if (key === 'showRail' || key === 'bottomZone' || key === 'topZone') updateRail();
  if (key === 'camRes' && engine.stream) { engine.stopCamera(); engine.startCamera(); }
  if (key === 'showPreview') {
    $('preview').classList.toggle('hidden', !S.showPreview); $('hud').classList.toggle('hidden', !S.showPreview);
    if (S.showPreview && engine.stream) { $('preview').srcObject = engine.stream; $('preview').play().catch(() => {}); }
  }
  if (key === 'input') { engine.bias = 0; engine.resetAdjust(); engine.filter.reset(); }
  if (key === 'autoAdjust') engine.resetAdjust();
  if (key === 'autoHideBar') applyBar();
}

/* ------------------------------------------------------------------ toolbar + wiring */
function applyBar() {
  const h = S.autoHideBar && doc;
  $('bar').classList.toggle('tuck', !!h); $('pill').classList.toggle('hidden', !h);
  if (doc) doc.pages.forEach(p => p.el.classList.toggle('bar-hidden', !!h));
}
$('pill').onclick = () => { $('bar').classList.remove('tuck'); hide('pill'); setTimeout(applyBar, 5000); };
const fileIn = $('file');
const pick = () => { fileIn.value = ''; fileIn.click(); };
fileIn.onchange = () => openFiles(fileIn.files);
$('wOpen').onclick = pick; $('bOpen').onclick = pick;
$('wSample').onclick = () => { closeDoc(); buildDoc('Sample comic', samplePages()); };
$('bMode').onclick = () => {
  S.layout = { scroll: 'page', page: 'panels', panels: 'scroll' }[S.layout] || 'scroll'; saveSettings(); changed('layout');
  toast({ scroll: 'Continuous scroll', page: 'One page at a time', panels: 'Panel by panel' }[S.layout]);
};
$('bCal').onclick = () => engine.calib ? recenter(false) : calibrate(false);
$('bPause').onclick = () => setPaused(!engine.paused);
$('bSet').onclick = () => { renderSettings(); show('settings'); };
$('sDone').onclick = () => hide('settings');
$('sAngle').onclick = () => { hide('settings'); calibrate(true); };
$('sCheck').onclick = () => { hide('settings'); if (!engine.running) { toast('Open a comic first'); return; } checkTracking(); };
$('sCenter').onclick = () => { hide('settings'); recenter(false); };
$('sRecal').onclick = () => { hide('settings'); calibrate(false); };
$('sReset').onclick = () => { Object.assign(S, DEFAULTS); saveSettings(); renderSettings(); applyLayout(); updateRail(); applyBar(); toast('Settings reset'); };
addEventListener('dragover', e => e.preventDefault());
addEventListener('drop', e => { e.preventDefault(); if (e.dataTransfer.files.length) openFiles(e.dataTransfer.files); });
addEventListener('keydown', e => {
  if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT' || e.target.tagName === 'TEXTAREA') return;
  if (e.key === 'ArrowDown' || e.key === 'PageDown' || e.key === ' ') { e.preventDefault(); act('next'); }
  if (e.key === 'ArrowUp' || e.key === 'PageUp') { e.preventDefault(); act('prev'); }
  if (e.key === 'p') setPaused(!engine.paused);
});
addEventListener('orientationchange', () => setTimeout(() => {
  const c = loadCalib(); engine.setCalibration(c);
  if (doc && S.layout === 'panels' && pv.page >= 0) showPanel(doc.pages[pv.page], pv.idx);
  if (!c && engine.running && !SIM) toast('First time in this orientation: tap Calibrate once', 3000);
  if (doc) doc.pages.forEach(sizePage);
}, 400));
addEventListener('resize', () => {
  if (doc && S.layout === 'scroll') doc.pages.forEach(p => { if (!p.loaded) sizePage(p); });
  if (doc && S.layout === 'panels' && pv.page >= 0) showPanel(doc.pages[pv.page], pv.idx);
});
// touches are free calibration samples (you look where you tap)
document.addEventListener('pointerdown', (e) => engine.tapSample(e.clientY / innerHeight), { capture: true, passive: true });

if (S.showPreview) show('preview');
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
if (SIM) toast('Simulator: mouse = gaze · keys b / e / m', 4000);
showRecent(); updateWebNotice();
