// Gaze Reader — hands-free comic reader driven by the front camera.
// Pipeline: camera (low res) -> MediaPipe Face Landmarker (iris landmarks + blendshapes)
// -> per-user calibrated vertical gaze (0 = top of screen, 1 = bottom) -> dwell zones + face gestures -> scroll.

const MP_VERSION = '1.4.0';
const LOCAL_MP = './vendor/mediapipe/vision_bundle.mjs';
const LOCAL_WASM = new URL('./vendor/mediapipe/wasm', location.href).href;
const CDN_MP = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MP_VERSION}/vision_bundle.mjs`;
const CDN_WASM = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MP_VERSION}/wasm`;
const LOCAL_MODEL = './models/face_landmarker.task';
const REMOTE_MODEL = 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';

const $ = (id) => document.getElementById(id);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const SIM = new URLSearchParams(location.search).has('sim'); // desktop testing: mouse Y = gaze

/* ------------------------------------------------------------------ settings */
const DEFAULTS = {
  input: 'both',        // eyes | head | both
  layout: 'scroll',     // scroll | page
  scrollStyle: 'step',  // step | glide
  stepSize: 0.7,        // fraction of the screen moved per step
  bottomZone: 0.22,     // bottom fraction of screen that counts as "at the bottom"
  dwellMs: 700,         // hold time in the bottom zone (scroll layout)
  pageDwellMs: 1400,    // hold time in the bottom zone (page layout)
  topZone: false,       // look at the top edge to go back
  topDwellMs: 1300,
  glideSpeed: 700,      // px per second at full depth
  g_longBlink: 'next', g_browRaise: 'prev', g_mouthOpen: 'pause', g_smile: 'none', g_winkLeft: 'none', g_winkRight: 'none',
  gestureSens: 1.0,     // >1 = easier to trigger
  fpsActive: 15, fpsIdle: 8, camRes: 'normal',
  showRail: true, showPreview: false, drift: false, wakeLock: true, autoHideBar: false,
};
const S = Object.assign({}, DEFAULTS, load('gr:settings', {}));
function save(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
function load(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } }
const saveSettings = () => save('gr:settings', S);

/* ------------------------------------------------------------------ ui helpers */
let toastT;
function toast(msg, ms = 1200) {
  const t = $('toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), ms);
}
function setStatus(kind, text) {
  const s = $('status'); s.className = 'grow ' + kind; s.querySelector('span').textContent = text;
}
function loading(text) { const l = $('loading'); if (!text) l.classList.add('hidden'); else { l.textContent = text; l.classList.remove('hidden'); } }
const reader = $('reader');
const viewH = () => reader.clientHeight;

/* ------------------------------------------------------------------ document model */
// doc.pages: array of { el, aspect, load(): Promise<Element>, unload(), loaded }
let doc = null;

function naturalSort(a, b) { return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }); }
const IMG_RE = /\.(jpe?g|png|webp|gif|bmp|avif)$/i;

async function openFiles(files) {
  files = [...files]; if (!files.length) return;
  closeDoc();
  const first = files[0], name = first.name.toLowerCase();
  try {
    loading('Opening ' + first.name + '…');
    if (files.length === 1 && (/\.(cbz|zip)$/.test(name) || first.type.includes('zip'))) await openZip(first);
    else if (files.length === 1 && (name.endsWith('.pdf') || first.type === 'application/pdf')) await openPdf(first);
    else if (/\.(cbr|rar|cb7|7z)$/.test(name)) throw new Error('RAR/7z comics (.cbr/.cb7) are not supported. Convert to .cbz (zip) first.');
    else {
      const imgs = files.filter(f => IMG_RE.test(f.name) || f.type.startsWith('image/')).sort((a, b) => naturalSort(a.name, b.name));
      if (!imgs.length) throw new Error('No readable pages found in that file.');
      buildDoc(files.length === 1 ? first.name : `${imgs.length} images`, imgs.map(f => blobPage(() => Promise.resolve(f))));
    }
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
  if (!pdfjs) {
    pdfjs = await import('./vendor/pdfjs/pdf.min.mjs');
    pdfjs.GlobalWorkerOptions.workerSrc = new URL('./vendor/pdfjs/pdf.worker.min.mjs', location.href).href;
  }
  const pdf = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
  const p1 = await pdf.getPage(1), v1 = p1.getViewport({ scale: 1 });
  const pages = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    let task = null;
    pages.push({
      aspect: v1.height / v1.width,
      async render(pg) {
        const page = await pdf.getPage(i);
        const vp1 = page.getViewport({ scale: 1 }); pg.aspect = vp1.height / vp1.width;
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const targetW = reader.clientWidth * dpr;
        const vp = page.getViewport({ scale: targetW / vp1.width });
        const c = document.createElement('canvas'); c.width = Math.round(vp.width); c.height = Math.round(vp.height);
        task = page.render({ canvasContext: c.getContext('2d'), viewport: vp });
        await task.promise; task = null; page.cleanup();
        return c;
      },
      release() { if (task) task.cancel(); task = null; },
    });
  }
  buildDoc(file.name, pages);
}

function samplePages() {
  // A generated 8-page comic so the controls can be tried without a file.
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
          // speech bubble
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
    const pg = { el, src, i, aspect: src.aspect, loaded: false, loading: null, node: null };
    return pg;
  });
  doc = { title, pages, key: 'gr:pos:' + title + ':' + pages.length };
  pages.forEach(p => reader.appendChild(p.el));
  applyLayout();
  observePages();
  $('welcome').classList.add('hidden');
  $('bar').classList.remove('hidden');
  if (S.showRail) $('rail').classList.remove('hidden');
  // restore reading position
  const pos = load(doc.key, null);
  if (pos && pos.page > 0) {
    goToPage(pos.page, false).then(() => toast(`Resumed at page ${pos.page + 1}`));
  } else reader.scrollTop = 0;
  ensureTracking();
}

function closeDoc() {
  if (!doc) return;
  doc.pages.forEach(unloadPage);
  pageObserver && pageObserver.disconnect();
  doc = null; reader.innerHTML = '';
}

function sizePage(p) {
  if (S.layout === 'page') { p.el.style.height = ''; return; }
  if (!p.loaded) p.el.style.height = Math.round(reader.clientWidth * p.aspect) + 'px';
  else p.el.style.height = '';
}

function applyLayout() {
  reader.classList.toggle('page', S.layout === 'page');
  $('bMode').textContent = S.layout === 'page' ? 'Pages' : 'Scroll';
  if (doc) doc.pages.forEach(sizePage);
  updateRail();
}

let pageObserver;
function observePages() {
  pageObserver && pageObserver.disconnect();
  pageObserver = new IntersectionObserver((entries) => {
    for (const e of entries) if (e.isIntersecting) loadPage(doc.pages[+e.target.dataset.i]);
  }, { root: reader, rootMargin: '150% 0px 150% 0px' });
  doc.pages.forEach(p => pageObserver.observe(p.el));
}

async function loadPage(p) {
  if (!p || p.loaded || p.loading) return p && p.loading;
  p.loading = (async () => {
    try {
      const node = await p.src.render(p);
      if (!doc || doc.pages[p.i] !== p) { p.src.release(); return; }
      const before = p.el.getBoundingClientRect();
      const above = before.top < reader.getBoundingClientRect().top;
      const oldH = before.height;
      p.el.querySelector('.ph')?.remove();
      p.node = node; p.el.appendChild(node); p.loaded = true; sizePage(p);
      // keep the reading position steady when a page above the viewport changes height (no scroll anchoring in Safari)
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

// free memory for pages far from view (big comics can crash mobile Safari otherwise)
let lastPosSave = 0;
reader.addEventListener('scroll', () => {
  if (!doc) return;
  const now = performance.now();
  if (now - lastPosSave > 800) {
    lastPosSave = now;
    const cur = currentPage();
    doc.pages.forEach(p => { if (p.loaded && Math.abs(p.i - cur) > 6) unloadPage(p); });
    save(doc.key, { page: cur });
  }
}, { passive: true });

async function goToPage(i, smooth = true) {
  if (!doc) return;
  i = clamp(i, 0, doc.pages.length - 1);
  // load the target and neighbours first so heights are known
  await Promise.all([loadPage(doc.pages[i]), loadPage(doc.pages[i - 1]), loadPage(doc.pages[i + 1])].filter(Boolean));
  const top = doc.pages[i].el.offsetTop;
  animateScrollTo(S.layout === 'scroll' ? Math.max(0, top - topPad()) : top, smooth ? 380 : 0);
}
const topPad = () => parseFloat(getComputedStyle(reader).paddingTop) || 0;

/* ------------------------------------------------------------------ scrolling */
let anim = null;
function animateScrollTo(target, dur = 420) {
  target = clamp(target, 0, reader.scrollHeight - viewH());
  if (anim) cancelAnimationFrame(anim.raf);
  if (!dur) { reader.scrollTop = target; anim = null; return; }
  const from = reader.scrollTop, t0 = performance.now();
  const snap = reader.style.scrollSnapType; reader.style.scrollSnapType = 'none';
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
  if (action === 'pause') { setPaused(!paused); return; }
  if (action === 'recenter') { recenter(); return; }
  if (action === 'recal') { startCalibration(); return; }
  if (paused || !doc) return;
  const dir = action === 'next' ? 1 : -1;
  if (S.layout === 'page') {
    const cur = currentPage(), nxt = cur + dir;
    if (nxt < 0 || nxt >= doc.pages.length) { toast(dir > 0 ? 'End of comic' : 'First page'); return; }
    goToPage(nxt);
    if (source) toast((dir > 0 ? '→ Page ' : '← Page ') + (nxt + 1), 700);
  } else {
    const atEnd = reader.scrollTop + viewH() >= reader.scrollHeight - 4;
    if (dir > 0 && atEnd) { toast('End of comic'); return; }
    animateScrollTo(reader.scrollTop + dir * viewH() * S.stepSize);
    if (source) toast(source, 600);
  }
}

// glide (continuous) scrolling — rAF only runs while actually moving
let glideV = 0, glideTarget = 0, glideRaf = 0, glideLast = 0;
function setGlide(v) {
  glideTarget = v;
  if (v !== 0 && !glideRaf) { glideLast = performance.now(); glideRaf = requestAnimationFrame(glideStep); }
}
function glideStep(t) {
  const dt = Math.min(0.05, (t - glideLast) / 1000); glideLast = t;
  glideV += (glideTarget - glideV) * Math.min(1, dt * (glideTarget === 0 ? 14 : 6));
  if (Math.abs(glideV) < 3 && glideTarget === 0) { glideV = 0; glideRaf = 0; return; }
  reader.scrollTop += glideV * dt;
  glideRaf = requestAnimationFrame(glideStep);
}

/* ------------------------------------------------------------------ gaze model (calibration) */
// Features: eye blendshapes (look down - look up), iris offset inside the eye, head pitch.
const FEATS = { eyes: [0, 1], head: [2], both: [0, 1, 2] };
const orient = () => (innerWidth > innerHeight ? 'land' : 'port');
let calib = load('gr:calib:' + orient(), null);
let bias = 0; // drift / re-center offset

function solve(A, b) { // Gaussian elimination, tiny systems
  const n = b.length, M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    const d = M[c][c] || 1e-9;
    for (let r = 0; r < n; r++) if (r !== c) { const f = M[r][c] / d; for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k]; }
  }
  return M.map((r, i) => r[n] / (r[i] || 1e-9));
}

function fitModel(samples, idx) {
  const X = samples.map(s => idx.map(j => s.f[j])), y = samples.map(s => s.y), n = X.length, d = idx.length;
  const mean = idx.map((_, j) => X.reduce((a, r) => a + r[j], 0) / n);
  const std = idx.map((_, j) => Math.sqrt(X.reduce((a, r) => a + (r[j] - mean[j]) ** 2, 0) / n) || 1);
  const Z = X.map(r => r.map((v, j) => (v - mean[j]) / std[j]));
  const ym = y.reduce((a, v) => a + v, 0) / n;
  const lambda = 0.05 * n;
  const A = Array.from({ length: d }, (_, i) => Array.from({ length: d }, (_, j) => Z.reduce((a, r) => a + r[i] * r[j], 0) + (i === j ? lambda : 0)));
  const b = Array.from({ length: d }, (_, i) => Z.reduce((a, r, k) => a + r[i] * (y[k] - ym), 0));
  const w = solve(A, b);
  const model = { idx, mean, std, w, b: ym };
  // error: median prediction per target vs target
  const byT = {};
  samples.forEach(s => (byT[s.y] = byT[s.y] || []).push(predict(model, s.f)));
  const errs = Object.entries(byT).map(([t, ps]) => { ps.sort((a, b) => a - b); return Math.abs(ps[ps.length >> 1] - +t); });
  model.err = errs.reduce((a, v) => a + v, 0) / errs.length;
  return model;
}
function predict(m, f) { let v = m.b; m.idx.forEach((j, k) => { v += m.w[k] * (f[j] - m.mean[k]) / m.std[k]; }); return v; }

/* ------------------------------------------------------------------ one-euro filter */
class OneEuro {
  constructor(minCut = 0.9, beta = 1.6, dCut = 1) { Object.assign(this, { minCut, beta, dCut, x: null, dx: 0, t: 0 }); }
  a(cut, dt) { const r = 2 * Math.PI * cut * dt; return r / (r + 1); }
  f(v, t) {
    if (this.x === null) { this.x = v; this.t = t; return v; }
    const dt = Math.max(1e-3, (t - this.t) / 1000); this.t = t;
    const dx = (v - this.x) / dt; this.dx += this.a(this.dCut, dt) * (dx - this.dx);
    const cut = this.minCut + this.beta * Math.abs(this.dx);
    this.x += this.a(cut, dt) * (v - this.x); return this.x;
  }
  reset() { this.x = null; this.dx = 0; }
}
const gazeFilter = new OneEuro();

/* ------------------------------------------------------------------ tracker */
let landmarker = null, stream = null, running = false, paused = false, loopT = 0;
let lastTs = 0, lastVideoTime = -1, faceSeen = 0, lastFaceAt = 0, frames = 0, fpsShown = 0, fpsT0 = 0;
let gazeY = 0.5, lastBS = {}, lastFeat = null, hot = 0; // hot = time until which we run at active fps
const cam = $('cam');

async function initLandmarker() {
  if (landmarker) return landmarker;
  loading('Loading the eye tracker… (first time only, ~20 MB)');
  let mp, wasm = LOCAL_WASM;
  try { mp = await import(LOCAL_MP); } catch (e) { mp = await import(CDN_MP); wasm = CDN_WASM; }
  const fileset = await mp.FilesetResolver.forVisionTasks(wasm);
  let modelPath = REMOTE_MODEL;
  try { const r = await fetch(LOCAL_MODEL, { method: 'HEAD' }); if (r.ok) modelPath = LOCAL_MODEL; } catch (e) {}
  const opts = (delegate) => ({
    baseOptions: { modelAssetPath: modelPath, delegate }, runningMode: 'VIDEO', numFaces: 1,
    outputFaceBlendshapes: true, outputFacialTransformationMatrixes: false,
    minFaceDetectionConfidence: 0.5, minFacePresenceConfidence: 0.5, minTrackingConfidence: 0.5,
  });
  try { landmarker = await mp.FaceLandmarker.createFromOptions(fileset, opts('GPU')); }
  catch (e) { console.warn('GPU delegate failed, using CPU', e); landmarker = await mp.FaceLandmarker.createFromOptions(fileset, opts('CPU')); }
  loading();
  return landmarker;
}

async function startCamera() {
  if (stream) return;
  const res = S.camRes === 'low' ? { width: 320, height: 240 } : { width: 480, height: 360 };
  stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { facingMode: 'user', width: { ideal: res.width }, height: { ideal: res.height }, frameRate: { ideal: Math.max(S.fpsActive, 15), max: 30 } },
  });
  cam.srcObject = stream; await cam.play().catch(() => {});
  if (S.showPreview) { $('preview').srcObject = stream; $('preview').play().catch(() => {}); }
}
function stopCamera() {
  if (stream) stream.getTracks().forEach(t => t.stop());
  stream = null; cam.srcObject = null; $('preview').srcObject = null;
}

async function ensureTracking() {
  if (running) return;
  if (SIM) { running = true; setStatus('on', 'Simulated (mouse = gaze)'); startSim(); if (!calib) calib = { sim: true }; return; }
  if (!navigator.mediaDevices?.getUserMedia) { setStatus('err', 'No camera API'); toast('Camera needs HTTPS (or localhost). See README.', 5000); return; }
  try {
    await initLandmarker();
    await startCamera();
  } catch (e) {
    loading(); console.error(e);
    setStatus('err', 'Camera off');
    toast(e.name === 'NotAllowedError' ? 'Camera permission denied. Allow it in your browser settings, then reload.'
      : /fetch|network/i.test(String(e.message || e)) ? 'Could not download the face-tracking model. Connect to the internet once and reload.'
      : 'Could not start eye tracking: ' + (e.message || e), 6000);
    return;
  }
  running = true; setStatus('on', 'Starting…'); requestWake();
  tick();
  if (!calib) setTimeout(() => startCalibration(true), 400);
}

function stopTracking() { running = false; clearTimeout(loopT); stopCamera(); setGlide(0); setStatus('', 'Off'); }

function nextDelay(now) {
  if (paused) return 333;                                   // ~3 fps: only listening for the resume gesture
  if (now - lastFaceAt > 3000) return 500;                  // nobody there: 2 fps
  if (calibrating || now < hot) return 1000 / S.fpsActive;  // something happening
  return 1000 / S.fpsIdle;                                  // reading quietly in the middle
}

function tick() {
  if (!running) return;
  const now = performance.now();
  if (!SIM && cam.readyState >= 2 && cam.currentTime !== lastVideoTime) {
    lastVideoTime = cam.currentTime;
    const ts = Math.max(now, lastTs + 1); lastTs = ts;
    let res = null;
    try { res = landmarker.detectForVideo(cam, ts); } catch (e) { console.warn(e); }
    onResult(res, now);
  }
  loopT = setTimeout(tick, nextDelay(performance.now()));
}

function lm2px(p) { return { x: p.x * cam.videoWidth, y: p.y * cam.videoHeight, z: p.z * cam.videoWidth }; }
function irisOffset(L) {
  // vertical iris position inside each eye, normalised by eye width and corrected for head roll
  const eyes = [[33, 133], [362, 263]], irises = [468, 473];
  let sum = 0;
  for (const [a, b] of eyes) {
    const A = lm2px(L[a]), B = lm2px(L[b]), mx = (A.x + B.x) / 2, my = (A.y + B.y) / 2;
    const iris = irises.map(i => lm2px(L[i])).sort((p, q) => Math.hypot(p.x - mx, p.y - my) - Math.hypot(q.x - mx, q.y - my))[0];
    const w = Math.hypot(B.x - A.x, B.y - A.y) || 1, ux = (B.x - A.x) / w, uy = (B.y - A.y) / w;
    let nx = -uy, ny = ux; if (ny < 0) { nx = -nx; ny = -ny; }
    sum += ((iris.x - mx) * nx + (iris.y - my) * ny) / w;
  }
  return sum / 2;
}
function headPitch(L) { const f = lm2px(L[10]), c = lm2px(L[152]); return Math.atan2(c.z - f.z, c.y - f.y); }

function onResult(res, now) {
  frames++;
  if (now - fpsT0 > 1000) { fpsShown = Math.round(frames * 1000 / (now - fpsT0)); frames = 0; fpsT0 = now; }
  if (!res || !res.faceLandmarks || !res.faceLandmarks.length) {
    if (now - lastFaceAt > 800) { setStatus('warn', paused ? 'Paused' : 'No face'); setGlide(0); resetDwell(); $('dot').style.opacity = .25; }
    return;
  }
  lastFaceAt = now;
  const L = res.faceLandmarks[0];
  const bs = {}; (res.faceBlendshapes?.[0]?.categories || []).forEach(c => { bs[c.categoryName] = c.score; });
  lastBS = bs;
  const vert = ((bs.eyeLookDownLeft || 0) + (bs.eyeLookDownRight || 0) - (bs.eyeLookUpLeft || 0) - (bs.eyeLookUpRight || 0)) / 2;
  const feat = [vert, irisOffset(L), headPitch(L)];
  lastFeat = feat;
  processFrame(feat, bs, now);
}

// shared by the camera path and the simulator
function processFrame(feat, bs, now) {
  const blink = ((bs.eyeBlinkLeft || 0) + (bs.eyeBlinkRight || 0)) / 2;
  if (calibrating) { calibSample(feat, blink, now); return; }
  gestures(bs, now);
  setStatus(paused ? 'warn' : 'on', paused ? 'Paused' : `On · ${fpsShown} fps`);
  const blinkThr = calib?.blinkThr || 0.5;
  if (blink < blinkThr * 0.85 && calib) {
    let y;
    if (feat.sim !== undefined) y = feat.sim;
    else { const m = calib.models?.[S.input] || calib.models?.both; if (!m) return; y = predict(m, feat) + bias; }
    gazeY = gazeFilter.f(clamp(y, -0.2, 1.2), now);
    if (S.drift && !paused) driftCorrect(gazeY);
  }
  $('dot').style.opacity = 1;
  $('dot').style.top = clamp(gazeY, 0, 1) * 100 + '%';
  zones(gazeY, now);
  if (S.showPreview) hud(feat, bs, blink);
}

let driftEma = 0.47;
function driftCorrect(y) {
  driftEma += (y - driftEma) * 0.003; // ~30 s time constant at 10 fps
  const off = driftEma - 0.47;
  if (Math.abs(off) > 0.12) bias -= off * 0.004;
}
function recenter() {
  // "I'm looking at the middle right now"
  if (!calib || !lastFeat) return;
  const m = calib.models?.[S.input];
  if (m) bias = 0.5 - predict(m, lastFeat);
  gazeFilter.reset(); toast('Re-centred');
}

/* ------------------------------------------------------------------ dwell zones */
const dwell = { zone: 'mid', start: 0 };
function resetDwell() { dwell.zone = 'mid'; $('dwellB').style.width = '0'; $('dwellT').style.width = '0'; }

function zones(y, now) {
  if (paused || !doc || calibrating) { resetDwell(); setGlide(0); return; }
  let zone = 'mid';
  if (y > 1 - S.bottomZone) zone = 'bottom';
  else if (S.topZone && y < 0.12) zone = 'top';
  if (zone !== dwell.zone) { dwell.zone = zone; dwell.start = now; }
  if (zone !== 'mid') hot = now + 1500;
  const barB = $('dwellB'), barT = $('dwellT');
  if (zone === 'mid') { barB.style.width = barT.style.width = '0'; setGlide(0); return; }

  if (S.layout === 'scroll' && S.scrollStyle === 'glide') {
    barB.style.width = barT.style.width = '0';
    if (now - dwell.start < 250) return;
    const depth = zone === 'bottom' ? (y - (1 - S.bottomZone)) / S.bottomZone : (0.12 - y) / 0.12;
    setGlide((zone === 'bottom' ? 1 : -1) * S.glideSpeed * (0.35 + 0.65 * clamp(depth, 0, 1.3) ** 1.5));
    return;
  }
  const need = zone === 'top' ? S.topDwellMs : (S.layout === 'page' ? S.pageDwellMs : S.dwellMs);
  const prog = clamp((now - dwell.start) / need, 0, 1);
  (zone === 'bottom' ? barB : barT).style.width = prog * 100 + '%';
  (zone === 'bottom' ? barT : barB).style.width = '0';
  if (prog >= 1) {
    act(zone === 'bottom' ? 'next' : 'prev');
    dwell.start = now + 1200; // cool-down; looking away re-arms immediately
  }
}

/* ------------------------------------------------------------------ face gestures */
const G = {
  longBlink: { on: false, t: 0, fired: false },
  browRaise: { on: false, t: 0, fired: false }, mouthOpen: { on: false, t: 0, fired: false },
  smile: { on: false, t: 0, fired: false }, winkLeft: { on: false, t: 0, fired: false }, winkRight: { on: false, t: 0, fired: false },
};
let gestureCool = 0;
const GNAME = { longBlink: 'Long blink', browRaise: 'Eyebrows', mouthOpen: 'Mouth open', smile: 'Smile', winkLeft: 'Left wink', winkRight: 'Right wink' };

function gestures(bs, now) {
  const k = 1 / S.gestureSens;
  const bl = bs.eyeBlinkLeft || 0, br = bs.eyeBlinkRight || 0;
  const blinkThr = Math.min(0.9, (calib?.blinkThr || 0.5) * (0.8 + 0.2 * k));
  const states = {
    longBlink: bl > blinkThr && br > blinkThr,
    browRaise: (bs.browInnerUp || 0) > 0.55 * k && ((bs.browOuterUpLeft || 0) + (bs.browOuterUpRight || 0)) / 2 > 0.3 * k,
    mouthOpen: (bs.jawOpen || 0) > 0.45 * k,
    smile: ((bs.mouthSmileLeft || 0) + (bs.mouthSmileRight || 0)) / 2 > 0.6 * k,
    // MediaPipe's Left/Right are the subject's own eyes
    winkLeft: bl > 0.6 * k && br < 0.3,
    winkRight: br > 0.6 * k && bl < 0.3,
  };
  const HOLD = { longBlink: 450, browRaise: 350, mouthOpen: 600, smile: 600, winkLeft: 300, winkRight: 300 };
  for (const g in G) {
    const s = G[g], action = S['g_' + g];
    if (states[g] && !s.on) { s.on = true; s.t = now; s.fired = false; hot = now + 1500; }
    else if (!states[g] && s.on) {
      s.on = false;
      // long blink fires on release so a slow natural blink (or falling asleep) does not trigger it
      if (g === 'longBlink' && !s.fired) { const d = now - s.t; if (d >= HOLD.longBlink && d < 2000) fire(g, action, now); }
    }
    if (s.on && !s.fired && g !== 'longBlink' && now - s.t >= HOLD[g]) { s.fired = true; fire(g, action, now); }
  }
}
function fire(g, action, now) {
  if (!action || action === 'none' || now < gestureCool) return;
  if (paused && action !== 'pause') return;
  gestureCool = now + 900;
  dwell.start = now; // a gesture shouldn't also complete a dwell
  act(action, GNAME[g]);
}

function setPaused(v) {
  paused = v; $('bPause').textContent = v ? 'Resume' : 'Pause';
  setGlide(0); resetDwell(); toast(v ? 'Eye control paused' : 'Eye control on');
  setStatus(v ? 'warn' : 'on', v ? 'Paused' : 'Tracking');
}

/* ------------------------------------------------------------------ calibration */
let calibrating = false, cSamples = [], cTarget = null, cPhase = '', cT0 = 0, cBlink = [];
const CAL_POINTS = [0.08, 0.92, 0.5, 0.28, 0.72, 0.92, 0.08];

function startCalibration(auto) {
  if (!running) { ensureTracking(); return; }
  if (SIM) { toast('Simulator: no calibration needed'); return; }
  const ov = $('calib'), msg = $('cmsg'), dot = $('cdot');
  ov.classList.remove('hidden'); dot.classList.add('hidden');
  msg.innerHTML = `<p style="font-size:20px;color:#fff;margin-bottom:8px">${auto ? 'Quick calibration' : 'Calibrate'}</p>
    <p>Hold the phone the way you’ll read. Keep your head still and follow the dot with your eyes.</p>
    <p class="small">For “Head tilt” input, point your face at the dot instead.</p>
    <div class="btns"><button class="primary" id="cGo">Start (10 s)</button><button id="cCancel">Cancel</button></div>`;
  $('cGo').onclick = runCalibration;
  $('cCancel').onclick = () => ov.classList.add('hidden');
}

async function runCalibration() {
  const ov = $('calib'), msg = $('cmsg'), dot = $('cdot');
  msg.innerHTML = ''; dot.classList.remove('hidden');
  cSamples = []; cBlink = []; calibrating = true; hot = Infinity;
  for (const y of CAL_POINTS) {
    dot.style.top = (y * 100) + '%'; dot.classList.remove('collect');
    cTarget = null; await sleep(800);           // let the eyes settle on the dot
    cTarget = y; dot.classList.add('collect');
    await sleep(900);                            // collect samples
  }
  calibrating = false; cTarget = null; hot = 0; dot.classList.add('hidden');
  const perT = {}; cSamples.forEach(s => perT[s.y] = (perT[s.y] || 0) + 1);
  if (Object.keys(perT).length < 3 || cSamples.length < 15) {
    msg.innerHTML = `<p style="color:#fff">Couldn’t see your face well enough.</p><p>Check the lighting, make sure your whole face is in view of the front camera, and try again.</p>
      <div class="btns"><button class="primary" id="cRetry">Try again</button><button id="cClose">Close</button></div>`;
    $('cRetry').onclick = runCalibration; $('cClose').onclick = () => ov.classList.add('hidden');
    return;
  }
  const models = { eyes: fitModel(cSamples, FEATS.eyes), head: fitModel(cSamples, FEATS.head), both: fitModel(cSamples, FEATS.both) };
  // blink threshold sits above how "closed" the eyes look when gazing at the bottom
  cBlink.sort((a, b) => a - b);
  const p95 = cBlink[Math.floor(cBlink.length * 0.95)] || 0.3;
  calib = { models, blinkThr: clamp(p95 + 0.22, 0.45, 0.85), at: Date.now() };
  save('gr:calib:' + orient(), calib);
  bias = 0; gazeFilter.reset();
  const best = Object.entries(models).sort((a, b) => a[1].err - b[1].err)[0];
  const err = models[S.input].err;
  const q = err < 0.08 ? 'great' : err < 0.15 ? 'good' : err < 0.25 ? 'okay' : 'poor';
  let tip = q === 'poor' ? '<p>Try better light on your face, prop the phone so it doesn’t move, or set Input to “Head tilt” in Settings and point your face at the dot.</p>' : '';
  if (best[0] !== S.input && best[1].err < err * 0.75) tip = `<p>Tip: <b>${best[0] === 'head' ? 'Head tilt' : best[0] === 'eyes' ? 'Eyes only' : 'Eyes + head'}</b> input tracked you better (${Math.round(best[1].err * 100)}% vs ${Math.round(err * 100)}%).</p>
    <div class="btns"><button id="cSwitch">Switch to it</button></div>`;
  msg.innerHTML = `<p style="font-size:20px;color:#fff">Calibration ${q}</p><p class="small">Average error ${Math.round(err * 100)}% of screen height.</p>${tip}
    <div class="btns"><button class="primary" id="cClose">Start reading</button><button id="cRetry">Redo</button></div>`;
  $('cClose').onclick = () => ov.classList.add('hidden');
  $('cRetry').onclick = runCalibration;
  if ($('cSwitch')) $('cSwitch').onclick = () => { S.input = best[0]; saveSettings(); ov.classList.add('hidden'); toast('Input: ' + best[0]); };
}

function calibSample(feat, blink, now) {
  cBlink.push(blink);
  if (cTarget === null || blink > 0.75) return;
  cSamples.push({ f: feat.slice(), y: cTarget });
}
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

/* ------------------------------------------------------------------ simulator (desktop testing) */
let simY = 0.5, simBS = {};
function startSim() {
  addEventListener('pointermove', e => { simY = e.clientY / innerHeight; });
  addEventListener('keydown', e => {
    if (e.key === 'b') simBS = { eyeBlinkLeft: 0.9, eyeBlinkRight: 0.9 };
    if (e.key === 'e') simBS = { browInnerUp: 0.9, browOuterUpLeft: 0.7, browOuterUpRight: 0.7 };
    if (e.key === 'm') simBS = { jawOpen: 0.9 };
  });
  addEventListener('keyup', () => { simBS = {}; });
  const loop = () => {
    if (!running) return;
    const now = performance.now(); lastFaceAt = now; frames++;
    if (now - fpsT0 > 1000) { fpsShown = Math.round(frames * 1000 / (now - fpsT0)); frames = 0; fpsT0 = now; }
    const f = [0, 0, 0]; f.sim = simY;
    processFrame(f, simBS, now);
    loopT = setTimeout(loop, nextDelay(performance.now()));
  };
  loop();
}
window.__gr = { setGaze: (y) => { simY = y; }, setBS: (b) => { simBS = b || {}; }, state: () => ({ gazeY, paused, scrollTop: reader.scrollTop, page: currentPage(), layout: S.layout }), act };

/* ------------------------------------------------------------------ debug hud */
function hud(f, bs, blink) {
  const h = $('hud'); h.classList.remove('hidden');
  h.textContent = `fps ${fpsShown}  gaze ${gazeY.toFixed(2)}\nlook ${f[0].toFixed(2)} iris ${f[1].toFixed(3)}\npitch ${f[2].toFixed(2)} blink ${blink.toFixed(2)}\nbrow ${(bs.browInnerUp || 0).toFixed(2)} jaw ${(bs.jawOpen || 0).toFixed(2)}`;
}

/* ------------------------------------------------------------------ power management */
let wake = null;
async function requestWake() {
  if (!S.wakeLock || !('wakeLock' in navigator) || document.visibilityState !== 'visible') return;
  try { wake = await navigator.wakeLock.request('screen'); } catch (e) {}
}
let wasRunning = false;
document.addEventListener('visibilitychange', async () => {
  if (document.visibilityState === 'hidden') {
    // free the camera and stop all inference the moment the app isn't visible
    wasRunning = running; if (running && !SIM) { running = false; clearTimeout(loopT); stopCamera(); }
  } else if (wasRunning && !SIM) {
    try { await startCamera(); running = true; tick(); requestWake(); } catch (e) { setStatus('err', 'Camera off'); }
  }
});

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
  ['drift', 'Auto drift correction', 'check', null, 'Slowly re-centres if you shift your grip (experimental)'],
  ['h', 'Face gestures'],
  ...['longBlink', 'browRaise', 'mouthOpen', 'smile', 'winkLeft', 'winkRight'].map(g => ['g_' + g, GNAME[g], 'select',
    [['none', 'Nothing'], ['next', 'Next'], ['prev', 'Back'], ['pause', 'Pause / resume'], ['recenter', 'Re-centre gaze'], ['recal', 'Recalibrate']]]),
  ['gestureSens', 'Gesture sensitivity', 'range', [0.6, 1.6, 0.05, v => v.toFixed(2) + '×'], 'Higher = easier to trigger'],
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
      input.value = S[key];
      input.onchange = () => { S[key] = input.value; changed(key); };
      lab.appendChild(input);
    } else if (type === 'range') {
      const wrap = document.createElement('span'); wrap.style.display = 'flex'; wrap.style.alignItems = 'center'; wrap.style.gap = '6px';
      input = document.createElement('input'); input.type = 'range'; [input.min, input.max, input.step] = opt; input.value = S[key];
      const out = document.createElement('output'); out.textContent = opt[3](S[key]);
      input.oninput = () => { S[key] = +input.value; out.textContent = opt[3](S[key]); changed(key); };
      wrap.append(input, out); lab.appendChild(wrap);
    } else {
      input = document.createElement('input'); input.type = 'checkbox'; input.checked = !!S[key];
      input.onchange = () => { S[key] = input.checked; changed(key); };
      lab.appendChild(input);
    }
    input.id = 's_' + key;
    f.appendChild(lab);
  }
}
function changed(key) {
  saveSettings();
  if (key === 'layout') { const p = currentPage(); applyLayout(); goToPage(p, false); }
  if (key === 'showRail' || key === 'bottomZone' || key === 'topZone') updateRail();
  if (key === 'camRes' && stream) { stopCamera(); startCamera(); }
  if (key === 'showPreview') {
    $('preview').classList.toggle('hidden', !S.showPreview); $('hud').classList.toggle('hidden', !S.showPreview);
    if (S.showPreview && stream) { $('preview').srcObject = stream; $('preview').play().catch(() => {}); }
  }
  if (key === 'input') { bias = 0; gazeFilter.reset(); }
  if (key === 'autoHideBar') applyBar();
}

/* ------------------------------------------------------------------ toolbar */
function applyBar() {
  const hide = S.autoHideBar && doc;
  $('bar').classList.toggle('tuck', !!hide);
  $('pill').classList.toggle('hidden', !hide);
  if (doc) doc.pages.forEach(p => p.el.classList.toggle('bar-hidden', !!hide));
}
$('pill').onclick = () => { $('bar').classList.remove('tuck'); $('pill').classList.add('hidden'); setTimeout(applyBar, 5000); };

const fileIn = $('file');
const pick = () => { fileIn.value = ''; fileIn.click(); };
fileIn.onchange = () => openFiles(fileIn.files);
$('wOpen').onclick = pick; $('bOpen').onclick = pick;
$('wSample').onclick = () => { closeDoc(); buildDoc('Sample comic', samplePages()); applyBar(); };
$('bMode').onclick = () => { S.layout = S.layout === 'page' ? 'scroll' : 'page'; saveSettings(); changed('layout'); toast(S.layout === 'page' ? 'One page at a time' : 'Continuous scroll'); };
$('bCal').onclick = () => startCalibration(false);
$('bPause').onclick = () => setPaused(!paused);
$('bSet').onclick = () => { renderSettings(); $('settings').classList.remove('hidden'); };
$('sDone').onclick = () => $('settings').classList.add('hidden');
$('sRecal').onclick = () => { $('settings').classList.add('hidden'); startCalibration(false); };
$('sReset').onclick = () => { Object.assign(S, DEFAULTS); saveSettings(); renderSettings(); applyLayout(); updateRail(); applyBar(); toast('Settings reset'); };
fileIn.addEventListener('change', () => setTimeout(applyBar, 50));

// drag & drop for desktop testing
addEventListener('dragover', e => e.preventDefault());
addEventListener('drop', e => { e.preventDefault(); if (e.dataTransfer.files.length) openFiles(e.dataTransfer.files); });

// keyboard (desktop / Bluetooth remotes)
addEventListener('keydown', e => {
  if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
  if (e.key === 'ArrowDown' || e.key === 'PageDown' || e.key === ' ') { e.preventDefault(); act('next'); }
  if (e.key === 'ArrowUp' || e.key === 'PageUp') { e.preventDefault(); act('prev'); }
  if (e.key === 'p') setPaused(!paused);
});

addEventListener('orientationchange', () => setTimeout(() => {
  const c = load('gr:calib:' + orient(), null);
  if (c) calib = c; else if (running && !SIM) { toast('New orientation — please recalibrate', 2500); }
  if (doc) doc.pages.forEach(sizePage);
}, 400));
addEventListener('resize', () => { if (doc && S.layout === 'scroll') doc.pages.forEach(p => { if (!p.loaded) sizePage(p); }); });

if (S.showPreview) { $('preview').classList.remove('hidden'); }
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
if (SIM) toast('Simulator: mouse = gaze · keys b / e / m', 4000);
