// Gaze engine shared by the Gaze Reader app and Gaze Scroll (website mode).  Version 3.
//
// Core (same as 1.0, which worked well): eye-look blendshapes + iris position in the eye + head pitch from
// face landmarks, mapped to vertical screen position by a ridge regression fitted to the user's calibration.
//
// New robustness layers (no dependence on MediaPipe's metric head-pose estimate, which sank 2.0):
//  • Auto-adjust while reading: slowly rescales/re-offsets the output so your gaze spread while reading
//    matches the screen (implicit calibration from natural reading).
//  • Quick re-centre: a 1-second single-dot offset correction, offered automatically when you move.
//  • Tap correction: when you touch the screen you're almost always looking there; used as a free sample.
//  • Eye-Swipe trigger: look at the bottom (primes), then glance up to turn. Relative eye movement is far
//    more tolerant of calibration error than holding gaze on a small zone.

const BASE = new URL('./', import.meta.url).href;
const MP_VERSION = '1.4.0';
const LOCAL_MP = BASE + 'vendor/mediapipe/vision_bundle.mjs';
const LOCAL_WASM = BASE + 'vendor/mediapipe/wasm';
const CDN_MP = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MP_VERSION}/vision_bundle.mjs`;
const CDN_WASM = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MP_VERSION}/wasm`;
const LOCAL_MODEL = BASE + 'models/face_landmarker.task';
const REMOTE_MODEL = 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';

export const CAL_VERSION = 3;
export const APP_BASE = BASE;
export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export const sleep = (ms) => new Promise(r => setTimeout(r, ms));

export const ENGINE_DEFAULTS = {
  input: 'both',          // both | eyes | head
  trigger: 'swipe',       // swipe (Eye-Swipe) | dwell | glide
  bottomZone: 0.25, dwellMs: 700, pageDwellMs: 1400, primeMs: 450,
  topZone: false, topDwellMs: 1300, glideSpeed: 700,
  g_longBlink: 'next', g_browRaise: 'prev', g_mouthOpen: 'pause', g_smile: 'none', g_winkLeft: 'none', g_winkRight: 'none',
  gestureSens: 1.0, fpsActive: 15, fpsIdle: 8, camRes: 'normal', wakeLock: true,
  autoAdjust: true, autoRecenter: true, tapCorrect: true,
};
export const ENGINE_KEYS = Object.keys(ENGINE_DEFAULTS);
export const GESTURES = ['longBlink', 'browRaise', 'mouthOpen', 'smile', 'winkLeft', 'winkRight'];
export const GNAME = { longBlink: 'Long blink', browRaise: 'Eyebrows', mouthOpen: 'Mouth open', smile: 'Smile', winkLeft: 'Left wink', winkRight: 'Right wink' };
const HOLD = { longBlink: 450, browRaise: 350, mouthOpen: 600, smile: 600, winkLeft: 300, winkRight: 300 };
export const FEATS = { both: [0, 1, 2], eyes: [0, 1], head: [2] };

/* ---------------------------------------------------------------- regression (1.0's model) */
function solve(A, b) {
  const n = b.length, M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    const d = M[c][c] || 1e-9;
    for (let r = 0; r < n; r++) if (r !== c) { const f = M[r][c] / d; for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k]; }
  }
  return M.map((r, i) => r[n] / (r[i] || 1e-9));
}
function ridge(rows, idx) {
  const X = rows.map(s => idx.map(j => s.f[j])), y = rows.map(s => s.y), n = X.length, d = idx.length;
  const mean = idx.map((_, j) => X.reduce((a, r) => a + r[j], 0) / n);
  const std = idx.map((_, j) => Math.sqrt(X.reduce((a, r) => a + (r[j] - mean[j]) ** 2, 0) / n) || 1);
  const Z = X.map(r => r.map((v, j) => (v - mean[j]) / std[j]));
  const ym = y.reduce((a, v) => a + v, 0) / n, lambda = 0.05 * n;
  const A = Array.from({ length: d }, (_, i) => Array.from({ length: d }, (_, j) => Z.reduce((a, r) => a + r[i] * r[j], 0) + (i === j ? lambda : 0)));
  const b = Array.from({ length: d }, (_, i) => Z.reduce((a, r, k) => a + r[i] * (y[k] - ym), 0));
  return { idx, mean, std, w: solve(A, b), b: ym };
}
export function predict(m, f) { let v = m.b; m.idx.forEach((j, k) => { v += m.w[k] * (f[j] - m.mean[k]) / m.std[k]; }); return v; }
function medianErr(m, rows) {
  const byT = {};
  rows.forEach(s => (byT[s.y] = byT[s.y] || []).push(predict(m, s.f)));
  const e = Object.entries(byT).map(([t, ps]) => { ps.sort((a, b) => a - b); return Math.abs(ps[ps.length >> 1] - +t); });
  return e.reduce((a, v) => a + v, 0) / Math.max(1, e.length);
}
export function fitModel(rows, idx) {
  let m = ridge(rows, idx);
  const res = rows.map(s => Math.abs(predict(m, s.f) - s.y)), sorted = [...res].sort((a, b) => a - b);
  const mad = sorted[sorted.length >> 1] || 0.05;
  const kept = rows.filter((_, i) => res[i] < Math.max(0.12, 3.5 * mad));
  if (kept.length >= rows.length * 0.6) m = ridge(kept, idx);
  m.err = medianErr(m, rows);
  const rounds = [...new Set(rows.map(s => s.r))];
  if (rounds.length > 1) {
    const errs = rounds.map(r => { const tr = rows.filter(s => s.r !== r), te = rows.filter(s => s.r === r); return tr.length > 10 && te.length ? medianErr(ridge(tr, idx), te) : null; }).filter(e => e !== null);
    if (errs.length) m.xerr = errs.reduce((a, v) => a + v, 0) / errs.length;
  }
  const r4 = (v) => Math.round(v * 1e4) / 1e4;
  return { idx, mean: m.mean.map(r4), std: m.std.map(r4), w: m.w.map(r4), b: r4(m.b), err: r4(m.err), xerr: m.xerr != null ? r4(m.xerr) : undefined };
}
export function buildCalibration(samples, blinks, ref) {
  const models = {}; for (const k in FEATS) models[k] = fitModel(samples, FEATS[k]);
  const bl = [...blinks].sort((a, b) => a - b), p95 = bl[Math.floor(bl.length * 0.95)] || 0.3;
  return { v: CAL_VERSION, models, blinkThr: Math.round(clamp(p95 + 0.22, 0.45, 0.85) * 100) / 100, rounds: new Set(samples.map(s => s.r)).size, ref, at: Date.now() };
}
// 1.0 calibrations use exactly the same features, so they carry over.
export function migrateCalibration(c) {
  if (!c) return null;
  if (c.v === CAL_VERSION) return c;
  if (!c.v && c.models && c.models.both && c.models.both.idx) return { v: CAL_VERSION, models: c.models, blinkThr: c.blinkThr || 0.5, rounds: 1, at: c.at || Date.now(), migrated: true };
  return null; // 2.0 calibrations used different inputs
}

class OneEuro {
  constructor(minCut = 0.9, beta = 1.6, dCut = 1) { Object.assign(this, { minCut, beta, dCut, x: null, dx: 0, t: 0 }); }
  a(cut, dt) { const r = 2 * Math.PI * cut * dt; return r / (r + 1); }
  f(v, t) {
    if (this.x === null) { this.x = v; this.t = t; return v; }
    const dt = Math.max(1e-3, (t - this.t) / 1000); this.t = t;
    const dx = (v - this.x) / dt; this.dx += this.a(this.dCut, dt) * (dx - this.dx);
    this.x += this.a(this.minCut + this.beta * Math.abs(this.dx), dt) * (v - this.x); return this.x;
  }
  reset() { this.x = null; this.dx = 0; }
}
const pct = (arr, q) => { const s = [...arr].sort((a, b) => a - b); return s[clamp(Math.round(q * (s.length - 1)), 0, s.length - 1)]; };

/* ---------------------------------------------------------------- engine */
export class GazeEngine {
  constructor({ settings, calib, sim = false, on = {}, videoParent = null }) {
    this.S = settings; this.calib = migrateCalibration(calib); this.sim = sim; this.on = on;
    this.running = false; this.paused = false; this.active = true; this.layout = 'scroll';
    this.gazeY = 0.5; this.rawY = 0.5; this.filter = new OneEuro();
    this.bias = 0; this.adj = { a: 1, c: 0, buf: [], lastPush: 0, lastFit: 0 };
    this.lastFaceAt = 0; this.hot = 0; this.frames = 0; this.fps = 0; this.fpsT0 = 0; this.lastTs = 0; this.lastVT = -1;
    this.dwell = { zone: 'mid', start: 0 }; this.sw = { primed: false, at: 0, leftAt: 0 };
    this.G = {}; GESTURES.forEach(g => this.G[g] = { on: false, t: 0, fired: false });
    this.gCool = 0; this.collect = null; this.lastFeat = null; this.lastFeatAt = 0; this.simY = 0.5; this.simBS = {};
    this.pos = null; this.posRef = calib?.ref || null; this.movedSince = 0; this.lastMovedPrompt = 0;
    const v = this.video = document.createElement('video'); v.playsInline = true; v.muted = true; v.autoplay = true;
    v.setAttribute('playsinline', ''); v.setAttribute('muted', ''); v.setAttribute('aria-hidden', 'true');
    v.style.cssText = 'position:fixed;left:0;bottom:0;width:1px;height:1px;opacity:0.01;pointer-events:none;z-index:-1';
    (videoParent || document.body || document.documentElement).appendChild(v);
    this._vis = () => this.onVisibility(); document.addEventListener('visibilitychange', this._vis);
  }
  emit(name, ...a) { try { this.on[name] && this.on[name](...a); } catch (e) { console.error(e); } }
  status(kind, text) { this.emit('status', kind, text); }

  async init() {
    if (this.landmarker || this.sim) return;
    this.emit('loading', 'Loading the eye tracker… (first time ~20 MB)');
    let mp, wasm = LOCAL_WASM;
    try { mp = await import(LOCAL_MP); } catch (e) { mp = await import(CDN_MP); wasm = CDN_WASM; }
    const fileset = await mp.FilesetResolver.forVisionTasks(wasm);
    let model = REMOTE_MODEL;
    try { const r = await fetch(LOCAL_MODEL, { method: 'HEAD' }); if (r.ok) model = LOCAL_MODEL; } catch (e) {}
    const opts = (delegate) => ({
      baseOptions: { modelAssetPath: model, delegate }, runningMode: 'VIDEO', numFaces: 1,
      outputFaceBlendshapes: true, outputFacialTransformationMatrixes: false,
      minFaceDetectionConfidence: 0.5, minFacePresenceConfidence: 0.5, minTrackingConfidence: 0.5,
    });
    try { this.landmarker = await mp.FaceLandmarker.createFromOptions(fileset, opts('GPU')); }
    catch (e) { console.warn('GPU delegate failed, using CPU', e); this.landmarker = await mp.FaceLandmarker.createFromOptions(fileset, opts('CPU')); }
    this.emit('loading', null);
  }
  async startCamera() {
    if (this.stream || this.sim) return;
    const r = this.S.camRes === 'low' ? [320, 240] : [480, 360];
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: 'user', width: { ideal: r[0] }, height: { ideal: r[1] }, frameRate: { ideal: 15, max: 30 } } });
    this.video.srcObject = this.stream; await this.video.play().catch(() => {});
    this.emit('stream', this.stream);
  }
  stopCamera() { if (this.stream) this.stream.getTracks().forEach(t => t.stop()); this.stream = null; this.video.srcObject = null; this.emit('stream', null); }

  async start() {
    if (this.running) return true;
    if (!this.sim) {
      if (!navigator.mediaDevices?.getUserMedia) { this.status('err', 'No camera'); this.emit('error', 'This page can’t use the camera (it must be HTTPS).'); return false; }
      try { await this.init(); await this.startCamera(); }
      catch (e) {
        this.emit('loading', null); console.error(e); this.status('err', 'Camera off');
        const m = String(e && (e.message || e));
        this.emit('error', e && e.name === 'NotAllowedError' ? 'Camera permission denied. Allow it in the browser’s settings, then try again.'
          : /fetch|network|load/i.test(m) ? 'Couldn’t download the face-tracking model. Connect to the internet and try again.'
          : /CompileError|WebAssembly|wasm|Content Security|Trusted/i.test(m) ? 'This website blocks the eye tracker. It works on most other sites.'
          : 'Couldn’t start eye tracking: ' + m);
        return false;
      }
    }
    this.running = true; this.status('on', 'Starting…'); this.requestWake(); this.tick();
    return true;
  }
  stop() { this.running = false; clearTimeout(this.loopT); this.stopCamera(); this.emit('glide', 0); this.status('', 'Off'); this.releaseWake(); }
  destroy() { this.stop(); document.removeEventListener('visibilitychange', this._vis); this.video.remove(); try { this.landmarker && this.landmarker.close(); } catch (e) {} }

  async onVisibility() {
    if (document.visibilityState === 'hidden') {
      this.wasRunning = this.running;
      if (this.running && !this.sim) { this.running = false; clearTimeout(this.loopT); this.stopCamera(); }
    } else if (this.wasRunning && !this.sim && !this.running) {
      try { await this.startCamera(); this.running = true; this.tick(); this.requestWake(); } catch (e) { this.status('err', 'Camera off'); }
    }
  }
  async requestWake() {
    if (!this.S.wakeLock || !('wakeLock' in navigator) || document.visibilityState !== 'visible') return;
    try { this.wake = await navigator.wakeLock.request('screen'); } catch (e) {}
  }
  releaseWake() { try { this.wake && this.wake.release(); } catch (e) {} this.wake = null; }

  nextDelay(now) {
    if (this.paused) return 333;
    if (now - this.lastFaceAt > 3000) return 500;
    if (this.collect || now < this.hot || this.sw.primed) return 1000 / this.S.fpsActive;
    return 1000 / this.S.fpsIdle;
  }
  tick() {
    if (!this.running) return;
    const now = performance.now();
    if (this.sim) {
      this.lastFaceAt = now; this.countFps(now);
      const f = [0, 0, 0]; f.sim = this.simY; this.frame(f, this.simBS, now);
    } else if (this.video.readyState >= 2 && this.video.currentTime !== this.lastVT) {
      this.lastVT = this.video.currentTime;
      const ts = Math.max(now, this.lastTs + 1); this.lastTs = ts;
      let res = null; try { res = this.landmarker.detectForVideo(this.video, ts); } catch (e) { console.warn(e); }
      this.onResult(res, now);
    }
    this.loopT = setTimeout(() => this.tick(), this.nextDelay(performance.now()));
  }
  countFps(now) { this.frames++; if (now - this.fpsT0 > 1000) { this.fps = Math.round(this.frames * 1000 / (now - this.fpsT0)); this.frames = 0; this.fpsT0 = now; } }

  px(p) { const v = this.video; return { x: p.x * v.videoWidth, y: p.y * v.videoHeight, z: p.z * v.videoWidth }; }
  irisOffset(L) {
    let sum = 0;
    for (const [a, b] of [[33, 133], [362, 263]]) {
      const A = this.px(L[a]), B = this.px(L[b]), mx = (A.x + B.x) / 2, my = (A.y + B.y) / 2;
      const iris = [468, 473].map(i => this.px(L[i])).sort((p, q) => Math.hypot(p.x - mx, p.y - my) - Math.hypot(q.x - mx, q.y - my))[0];
      const w = Math.hypot(B.x - A.x, B.y - A.y) || 1, ux = (B.x - A.x) / w, uy = (B.y - A.y) / w;
      let nx = -uy, ny = ux; if (ny < 0) { nx = -nx; ny = -ny; }
      sum += ((iris.x - mx) * nx + (iris.y - my) * ny) / w;
    }
    return sum / 2;
  }
  headPitch(L) { const f = this.px(L[10]), c = this.px(L[152]); return Math.atan2(c.z - f.z, c.y - f.y); }
  // where the face is in the camera picture: used only to notice that you've moved, never for the gaze maths
  facePos(L) {
    const a = this.px(L[33]), b = this.px(L[263]), v = this.video;
    return { scale: Math.hypot(b.x - a.x, b.y - a.y) / (v.videoWidth || 1), y: (a.y + b.y) / 2 / (v.videoHeight || 1), x: (a.x + b.x) / 2 / (v.videoWidth || 1) };
  }

  onResult(res, now) {
    this.countFps(now);
    if (!res || !res.faceLandmarks || !res.faceLandmarks.length) {
      if (now - this.lastFaceAt > 800) { this.status('warn', this.paused ? 'Paused' : 'No face'); this.emit('glide', 0); this.resetDwell(); this.emit('gaze', this.gazeY, false); }
      return;
    }
    this.lastFaceAt = now;
    const L = res.faceLandmarks[0], bs = {};
    (res.faceBlendshapes?.[0]?.categories || []).forEach(c => { bs[c.categoryName] = c.score; });
    const vert = ((bs.eyeLookDownLeft || 0) + (bs.eyeLookDownRight || 0) - (bs.eyeLookUpLeft || 0) - (bs.eyeLookUpRight || 0)) / 2;
    const p = this.facePos(L);
    this.pos = this.pos ? { scale: this.pos.scale * 0.85 + p.scale * 0.15, y: this.pos.y * 0.85 + p.y * 0.15, x: this.pos.x * 0.85 + p.x * 0.15 } : p;
    this.frame([vert, this.irisOffset(L), this.headPitch(L)], bs, now);
  }

  frame(feat, bs, now) {
    const blink = ((bs.eyeBlinkLeft || 0) + (bs.eyeBlinkRight || 0)) / 2;
    if (this.collect) {
      this.collect.blinks.push(blink);
      if (this.collect.y !== null && blink < 0.75) this.collect.samples.push({ f: feat.map(v => Math.round(v * 1e5) / 1e5), y: this.collect.y, r: this.collect.round });
      if (this.collect.raw && this.collect.y !== null && blink < 0.6 && this.calib) this.collect.raw.push(this.rawPredict(feat));
      return;
    }
    this.gestures(bs, now);
    this.status(this.paused ? 'warn' : 'on', this.paused ? 'Paused' : `On · ${this.fps} fps`);
    const thr = this.calib?.blinkThr || 0.5;
    if (blink < thr * 0.85 && (this.calib || feat.sim !== undefined)) {
      this.lastFeat = feat; this.lastFeatAt = now;
      const raw = feat.sim !== undefined ? feat.sim : this.rawPredict(feat);
      this.rawY = raw;
      const y = feat.sim !== undefined ? raw : this.correct(raw);
      this.gazeY = this.filter.f(clamp(y, -0.2, 1.2), now);
      if (feat.sim === undefined && this.active && !this.paused) this.learnFromReading(raw, now);
    }
    this.checkMoved(now);
    this.emit('gaze', this.gazeY, true);
    this.zones(this.gazeY, now);
    this.emit('hud', { fps: this.fps, gaze: this.gazeY, raw: this.rawY, feat, blink, bs, adj: this.adj, primed: this.sw.primed });
  }
  rawPredict(feat) { const m = this.calib.models[this.S.input] || this.calib.models.both; return predict(m, feat) + this.bias; }
  correct(raw) { return this.S.autoAdjust ? this.adj.a * raw + this.adj.c : raw; }

  // Implicit calibration: while reading, gaze should cover roughly the 15–80% band of the screen.
  learnFromReading(raw, now) {
    const A = this.adj;
    if (now - A.lastPush > 180) { A.buf.push(raw); A.lastPush = now; if (A.buf.length > 500) A.buf.shift(); }
    if (!this.S.autoAdjust || A.buf.length < 120 || now - A.lastFit < 2000) return;
    A.lastFit = now;
    const p10 = pct(A.buf, 0.1), p90 = pct(A.buf, 0.9), med = pct(A.buf, 0.5);
    let a = A.a, c;
    if (p90 - p10 > 0.12) { a = clamp(0.65 / (p90 - p10), 0.7, 1.5); c = 0.15 - a * p10; }
    else c = 0.47 - a * med;                       // not scanning much: only fix the offset
    c = clamp(c, -0.35 - (a - 1) * 0.5, 0.35 - (a - 1) * 0.5);
    A.a += (a - A.a) * 0.15; A.c += (c - A.c) * 0.15;  // move slowly
  }
  resetAdjust() { this.adj.a = 1; this.adj.c = 0; this.adj.buf = []; }

  // A touch is a free calibration sample: people look where they tap.
  tapSample(yFrac) {
    if (!this.S.tapCorrect || !this.calib || this.sim || !this.lastFeat || performance.now() - this.lastFeatAt > 400 || this.paused) return;
    const cur = this.correct(this.rawPredict(this.lastFeat)), err = yFrac - cur;
    if (Math.abs(err) > 0.5) return;               // probably wasn't looking there
    this.bias += clamp(err * 0.35, -0.08, 0.08) / (this.S.autoAdjust ? this.adj.a : 1);
  }

  // Noticing you've moved (closer/farther/higher/lower/tilted) compared with when tracking was last centred.
  setReference() { if (this.pos) this.posRef = { ...this.pos }; this.movedSince = 0; }
  checkMoved(now) {
    if (!this.S.autoRecenter || !this.posRef || !this.pos || this.paused || !this.active) { this.movedSince = 0; return; }
    const r = this.posRef, p = this.pos;
    const moved = Math.abs(p.scale / r.scale - 1) > 0.2 || Math.abs(p.y - r.y) > 0.12 || Math.abs(p.x - r.x) > 0.18;
    if (!moved) { this.movedSince = 0; return; }
    if (!this.movedSince) this.movedSince = now;
    if (now - this.movedSince > 2500 && now - this.lastMovedPrompt > 45000) { this.lastMovedPrompt = now; this.movedSince = 0; this.emit('moved'); }
  }

  // 1-dot re-centre: look at the middle for ~1 s; fixes the offset that a change of position causes.
  async quickRecenter(showDot) {
    if (!this.calib || this.sim) return false;
    const c = this.collect = { samples: [], blinks: [], raw: [], y: null, round: -1 };
    this.hot = Infinity; showDot(0.5, false); await sleep(650);
    c.y = 0.5; showDot(0.5, true); await sleep(1000);
    this.collect = null; this.hot = 0; showDot(null);
    if (c.raw.length < 4) return false;
    const med = pct(c.raw, 0.5), a = this.S.autoAdjust ? this.adj.a : 1, cc = this.S.autoAdjust ? this.adj.c : 0;
    this.bias += (0.5 - (a * med + cc)) / a;
    this.adj.buf = this.adj.buf.map(v => v + (0.5 - (a * med + cc)) / a);
    this.filter.reset(); this.setReference();
    return true;
  }
  recenter() { // instant version for the gesture: "I'm looking at the middle right now"
    if (!this.calib || !this.lastFeat) return false;
    const cur = this.correct(this.rawPredict(this.lastFeat)), a = this.S.autoAdjust ? this.adj.a : 1;
    this.bias += (0.5 - cur) / a; this.filter.reset(); this.setReference(); return true;
  }
  setCalibration(c) { this.calib = migrateCalibration(c); this.bias = 0; this.resetAdjust(); this.filter.reset(); this.posRef = this.calib?.ref || (this.pos ? { ...this.pos } : null); }
  setPaused(v) { this.paused = v; this.emit('glide', 0); this.resetDwell(); }

  /* ------------------------------------------------ scroll triggers */
  resetDwell() { this.dwell.zone = 'mid'; this.sw.primed = false; this.emit('dwell', 'mid', 0); }
  zones(y, now) {
    const S = this.S;
    if (this.paused || !this.active) { this.resetDwell(); this.emit('glide', 0); return; }
    let zone = 'mid';
    if (y > 1 - S.bottomZone) zone = 'bottom'; else if (S.topZone && y < 0.12) zone = 'top';
    const prevZone = this.dwell.zone;
    if (zone !== prevZone) { this.dwell.zone = zone; this.dwell.start = now; if (prevZone === 'bottom') this.sw.leftAt = now; }
    if (zone !== 'mid') this.hot = now + 1500;
    const trig = (this.layout === 'scroll' && S.trigger === 'glide') ? 'glide' : S.trigger === 'dwell' ? 'dwell' : (S.trigger === 'glide' ? 'dwell' : 'swipe');

    if (trig === 'glide') {
      this.emit('dwell', 'mid', 0);
      if (zone === 'mid' || now - this.dwell.start < 250) { this.emit('glide', 0); return; }
      const depth = zone === 'bottom' ? (y - (1 - S.bottomZone)) / S.bottomZone : (0.12 - y) / 0.12;
      this.emit('glide', (zone === 'bottom' ? 1 : -1) * S.glideSpeed * (0.35 + 0.65 * clamp(depth, 0, 1.3) ** 1.5));
      return;
    }
    this.emit('glide', 0);
    const fireNext = () => { this.sw.primed = false; this.emit('dwell', 'mid', 0); this.emit('action', 'next', null); this.dwell.start = now + 1200; this.hot = now + 1500; };

    if (trig === 'swipe') {
      const sw = this.sw;
      if (sw.primed) {
        if (y < 0.42) { fireNext(); return; }                                  // glanced up: turn
        if (now - sw.at > 5000 || (zone === 'mid' && now - sw.leftAt > 900)) { sw.primed = false; this.emit('dwell', 'mid', 0); return; }
        this.hot = now + 1500;
        if (zone === 'bottom') {   // still looking down: a long dwell also works, as a fallback
          const need = (this.layout === 'page' ? S.pageDwellMs : S.dwellMs) * 2.2;
          if (now - this.dwell.start >= need) { fireNext(); return; }
        }
        this.emit('dwell', 'primed', 1); return;
      }
      if (zone === 'bottom') {
        const prog = clamp((now - this.dwell.start) / S.primeMs, 0, 1);
        this.emit('dwell', 'bottom', prog);
        if (prog >= 1) { sw.primed = true; sw.at = now; this.emit('dwell', 'primed', 1); }
        return;
      }
    }
    if (zone === 'mid') { if (!this.sw.primed) this.emit('dwell', 'mid', 0); return; }
    if (trig === 'swipe' && zone === 'bottom') return;
    const need = zone === 'top' ? S.topDwellMs : (this.layout === 'page' ? S.pageDwellMs : S.dwellMs);
    const prog = clamp((now - this.dwell.start) / need, 0, 1);
    this.emit('dwell', zone, prog);
    if (prog >= 1) { this.emit('action', zone === 'bottom' ? 'next' : 'prev', null); this.dwell.start = now + 1200; }
  }

  gestures(bs, now) {
    const k = 1 / this.S.gestureSens, bl = bs.eyeBlinkLeft || 0, br = bs.eyeBlinkRight || 0;
    const thr = Math.min(0.9, (this.calib?.blinkThr || 0.5) * (0.8 + 0.2 * k));
    const st = {
      longBlink: bl > thr && br > thr,
      browRaise: (bs.browInnerUp || 0) > 0.55 * k && ((bs.browOuterUpLeft || 0) + (bs.browOuterUpRight || 0)) / 2 > 0.3 * k,
      mouthOpen: (bs.jawOpen || 0) > 0.45 * k,
      smile: ((bs.mouthSmileLeft || 0) + (bs.mouthSmileRight || 0)) / 2 > 0.6 * k,
      winkLeft: bl > 0.6 * k && br < 0.3, winkRight: br > 0.6 * k && bl < 0.3,
    };
    for (const g of GESTURES) {
      const s = this.G[g], action = this.S['g_' + g];
      if (st[g] && !s.on) { s.on = true; s.t = now; s.fired = false; this.hot = now + 1500; }
      else if (!st[g] && s.on) {
        s.on = false;
        if (g === 'longBlink' && !s.fired) { const d = now - s.t; if (d >= HOLD.longBlink && d < 2000) this.fire(g, action, now); }
      }
      if (s.on && !s.fired && g !== 'longBlink' && now - s.t >= HOLD[g]) { s.fired = true; this.fire(g, action, now); }
    }
  }
  fire(g, action, now) {
    if (!action || action === 'none' || now < this.gCool) return;
    if (this.paused && action !== 'pause') return;
    this.gCool = now + 900; this.dwell.start = now; this.sw.primed = false;
    this.emit('action', action, GNAME[g]);
  }

  // Calibration round: dots at `points` (screen fractions).
  async collectRound(points, round, showDot) {
    const c = this.collect = { samples: [], blinks: [], y: null, round };
    this.hot = Infinity;
    for (const y of points) {
      c.y = null; showDot(y, false); await sleep(800);
      c.y = y; showDot(y, true); await sleep(900);
    }
    this.collect = null; this.hot = 0; showDot(null);
    const per = new Set(c.samples.map(s => s.y)).size;
    return { samples: c.samples, blinks: c.blinks, ok: per >= 3 && c.samples.length >= 15 };
  }
}

/* ---------------------------------------------------------------- storage + transfer helpers */
export const orient = () => (innerWidth > innerHeight ? 'land' : 'port');
export function stripCalib(c) { if (!c) return null; const { samples, blinks, ...rest } = c; return rest; }
export function b64urlEncode(obj) {
  const s = unescape(encodeURIComponent(JSON.stringify(obj)));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function b64urlDecode(str) {
  const s = atob(str.replace(/-/g, '+').replace(/_/g, '/'));
  return JSON.parse(decodeURIComponent(escape(s)));
}
