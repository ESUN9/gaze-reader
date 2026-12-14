// Gaze Reader app: comic reader UI on top of the shared gaze engine.
import { GazeEngine, ENGINE_DEFAULTS, ENGINE_KEYS, GESTURES, GNAME, APP_BASE, CAL_VERSION, clamp, orient, stripCalib, b64urlEncode, b64urlDecode } from './engine.js';
import { runCalibration } from './calib-ui.js';

const $ = (id) => document.getElementById(id);
const SIM = new URLSearchParams(location.search).has('sim');

/* ------------------------------------------------------------------ settings + storage */
const APP_DEFAULTS = { layout: 'scroll', stepSize: 0.7, showRail: true, showPreview: false, autoHideBar: false, webStayOn: true, webNextChapter: true };
const DEFAULTS = { ...ENGINE_DEFAULTS, ...APP_DEFAULTS };
function save(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { console.warn('save failed', k, e); } }
function load(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } }
const S = Object.assign({}, DEFAULTS, load('gr:settings', {}));
const saveSettings = () => save('gr:settings', S);
const calKey = (o = orient()) => 'gr:calib2:' + o;
const loadCalib = (o) => { const c = load(calKey(o), null); return c && c.v === CAL_VERSION ? c : null; };
const hadOldCalib = () => !!(load('gr:calib:port', null) || load('gr:calib:land', null));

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
    dwell: (zone, p) => { $('dwellB').style.width = zone === 'bottom' ? p * 100 + '%' : '0'; $('dwellT').style.width = zone === 'top' ? p * 100 + '%' : '0'; },
    glide: (v) => setGlide(v),
    action: (a, src) => act(a, src),
    stream: (st) => { if (S.showPreview) { $('preview').srcObject = st; st && $('preview').play().catch(() => {}); } },
    hud: (h) => { if (!S.showPreview) return; const el = $('hud'); el.classList.remove('hidden');
      el.textContent = `fps ${h.fps}  gaze ${h.gaze.toFixed(2)}\ndist ${h.dist.toFixed(0)}cm head ${h.feat[0].toFixed(1)}\neye ${h.feat[1].toFixed(2)} iris ${h.feat[2].toFixed(2)}\nblink ${h.blink.toFixed(2)} brow ${(h.bs.browInnerUp || 0).toFixed(2)} jaw ${(h.bs.jawOpen || 0).toFixed(2)}`; },
  },
});
engine.layout = S.layout;
window.__gr = { engine, setGaze: (y) => { engine.simY = y; }, setBS: (b) => { engine.simBS = b || {}; }, bookmarklet: () => bookmarkletCode(), state: () => ({ gazeY: engine.gazeY, paused: engine.paused, scrollTop: reader.scrollTop, page: currentPage(), layout: S.layout }), act };

async function ensureTracking() {
  if (engine.running) return;
  const ok = await engine.start();
  if (!ok) return;
  if (SIM) { setStatus('on', 'Simulated (mouse = gaze)'); startSimInput(); return; }
  if (!engine.calib) setTimeout(() => calibrate(false, hadOldCalib() ? 'Tracking upgrade: one quick setup' : 'Quick setup'), 400);
}

async function calibrate(addAngle = false, intro = '') {
  if (SIM) { toast('Simulator: no calibration needed'); return; }
  if (!engine.running) { await ensureTracking(); if (!engine.running) return; if (!engine.calib) return; }
  engine.active = false;
  const cal = await runCalibration({ root: document.body, engine, existing: load(calKey(), null), addAngle, intro });
  engine.active = true;
  if (!cal) return;
  if (cal.suggestInput) { S.input = cal.suggestInput; delete cal.suggestInput; saveSettings(); }
  save(calKey(), cal); engine.setCalibration(cal);
  updateWebNotice();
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
  if (S.layout === 'page') { p.el.style.height = ''; return; }
  p.el.style.height = p.loaded ? '' : Math.round(reader.clientWidth * p.aspect) + 'px';
}
function applyLayout() {
  reader.classList.toggle('page', S.layout === 'page'); engine.layout = S.layout;
  $('bMode').textContent = S.layout === 'page' ? 'Pages' : 'Scroll';
  if (doc) doc.pages.forEach(sizePage);
  updateRail();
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
      p.node = node; p.el.appendChild(node); p.loaded = true; sizePage(p);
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
  if (action === 'recenter') { if (engine.recenter()) toast('Re-centred'); return; }
  if (action === 'recal') { calibrate(true); return; }
  if (engine.paused || !doc) return;
  const dir = action === 'next' ? 1 : -1;
  if (S.layout === 'page') {
    const nxt = currentPage() + dir;
    if (nxt < 0 || nxt >= doc.pages.length) { toast(dir > 0 ? 'End of comic' : 'First page'); return; }
    goToPage(nxt); if (source) toast((dir > 0 ? '→ Page ' : '← Page ') + (nxt + 1), 700);
  } else {
    if (dir > 0 && reader.scrollTop + viewH() >= reader.scrollHeight - 4) { toast('End of comic'); return; }
    animateScrollTo(reader.scrollTop + dir * viewH() * S.stepSize);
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
const WEB_KEYS = [...ENGINE_KEYS, 'stepSize', 'webStayOn', 'webNextChapter', 'showRail'];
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
  ['layout', 'Layout', 'select', [['scroll', 'Continuous scroll'], ['page', 'One page at a time']], 'Scroll suits webtoons and phones; pages suit tablets'],
  ['scrollStyle', 'Scroll style', 'select', [['step', 'Step'], ['glide', 'Glide']], 'Step jumps after a dwell; glide moves smoothly while you look down'],
  ['stepSize', 'Step size', 'range', [0.3, 0.95, 0.05, v => Math.round(v * 100) + '%'], 'How far one step moves'],
  ['glideSpeed', 'Glide speed', 'range', [200, 1600, 50, v => v + ' px/s']],
  ['h', 'Eye control'],
  ['input', 'Input', 'select', [['both', 'Eyes + head (default)'], ['eyes', 'Eyes only'], ['head', 'Head tilt (steadiest)']]],
  ['bottomZone', 'Bottom zone size', 'range', [0.1, 0.4, 0.01, v => Math.round(v * 100) + '%'], 'Shaded part of the right-edge rail'],
  ['dwellMs', 'Dwell time (scroll)', 'range', [250, 2000, 50, v => v + ' ms']],
  ['pageDwellMs', 'Dwell time (pages)', 'range', [400, 3000, 50, v => v + ' ms']],
  ['topZone', 'Look at top edge to go back', 'check', null, 'Off by default: you naturally look up to start reading'],
  ['topDwellMs', 'Dwell time (top)', 'range', [500, 3000, 50, v => v + ' ms']],
  ['drift', 'Auto drift correction', 'check', null, 'Slowly re-centres if tracking drifts (experimental)'],
  ['h', 'Face gestures'],
  ...GESTURES.map(g => ['g_' + g, GNAME[g], 'select', [['none', 'Nothing'], ['next', 'Next'], ['prev', 'Back'], ['pause', 'Pause / resume'], ['recenter', 'Re-centre gaze'], ['recal', 'Add an angle']]]),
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
  if (key === 'showRail' || key === 'bottomZone' || key === 'topZone') updateRail();
  if (key === 'camRes' && engine.stream) { engine.stopCamera(); engine.startCamera(); }
  if (key === 'showPreview') {
    $('preview').classList.toggle('hidden', !S.showPreview); $('hud').classList.toggle('hidden', !S.showPreview);
    if (S.showPreview && engine.stream) { $('preview').srcObject = engine.stream; $('preview').play().catch(() => {}); }
  }
  if (key === 'input') { engine.bias = 0; engine.filter.reset(); }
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
$('bMode').onclick = () => { S.layout = S.layout === 'page' ? 'scroll' : 'page'; saveSettings(); changed('layout'); toast(S.layout === 'page' ? 'One page at a time' : 'Continuous scroll'); };
$('bCal').onclick = () => calibrate(!!engine.calib);
$('bPause').onclick = () => setPaused(!engine.paused);
$('bSet').onclick = () => { renderSettings(); show('settings'); };
$('sDone').onclick = () => hide('settings');
$('sAngle').onclick = () => { hide('settings'); calibrate(true); };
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
  if (!c && engine.running && !SIM) toast('First time in this orientation: tap Calibrate once', 3000);
  if (doc) doc.pages.forEach(sizePage);
}, 400));
addEventListener('resize', () => { if (doc && S.layout === 'scroll') doc.pages.forEach(p => { if (!p.loaded) sizePage(p); }); });

if (S.showPreview) show('preview');
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
if (SIM) toast('Simulator: mouse = gaze · keys b / e / m', 4000);
showRecent(); updateWebNotice();
