// Gaze engine shared by the Gaze Reader app and the Gaze Scroll website mode.
//
// How it estimates where you look (vertically) without needing recalibration when you shift:
//   MediaPipe gives, per frame, the head's 3-D pose relative to the camera (position in cm + rotation)
//   and eye-in-head signals (iris position, eye-look blendshapes). We trace the head's line of sight
//   to the screen plane (the camera sits in that plane), then add the eye rotation scaled by distance.
//   Calibration only learns the constant parts (your eyes' gain, the screen's size/offset), so changes
//   in distance, height and tilt are handled by geometry instead of breaking the fit.

const BASE = new URL('./', import.meta.url).href;
const MP_VERSION = '1.4.0';
const LOCAL_MP = BASE + 'vendor/mediapipe/vision_bundle.mjs';
const LOCAL_WASM = BASE + 'vendor/mediapipe/wasm';
const CDN_MP = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MP_VERSION}/vision_bundle.mjs`;
const CDN_WASM = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MP_VERSION}/wasm`;
const LOCAL_MODEL = BASE + 'models/face_landmarker.task';
const REMOTE_MODEL = 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';

export const CAL_VERSION = 2;
export const APP_BASE = BASE;
export const CM_PER_CSS_PX = 0.0159;
export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

export const ENGINE_DEFAULTS = {
  input: 'both',        // both | eyes | head
  scrollStyle: 'step',  // step | glide
  bottomZone: 0.22, dwellMs: 700, pageDwellMs: 1400,
  topZone: false, topDwellMs: 1300, glideSpeed: 700,
  g_longBlink: 'next', g_browRaise: 'prev', g_mouthOpen: 'pause', g_smile: 'none', g_winkLeft: 'none', g_winkRight: 'none',
  gestureSens: 1.0, fpsActive: 15, fpsIdle: 8, camRes: 'normal', drift: false, wakeLock: true,
};
export const ENGINE_KEYS = Object.keys(ENGINE_DEFAULTS);
export const GESTURES = ['longBlink', 'browRaise', 'mouthOpen', 'smile', 'winkLeft', 'winkRight'];
export const GNAME = { longBlink: 'Long blink', browRaise: 'Eyebrows', mouthOpen: 'Mouth open', smile: 'Smile', winkLeft: 'Left wink', winkRight: 'Right wink' };
const HOLD = { longBlink: 450, browRaise: 350, mouthOpen: 600, smile: 600, winkLeft: 300, winkRight: 300 };

// feature columns: 0 head ray hit (cm) · 1 eye blendshape × distance · 2 iris offset × distance
const FEATS = { both: [0, 1, 2], eyes: [1, 2], head: [0] };

/* ---------------------------------------------------------------- maths */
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
// Ridge regression in raw units with optional prior weights (prior: {featureIndex: [weight, priorVariance]}).
// The prior on the head-ray feature encodes the screen's physical size, so a one-angle calibration
// still knows how head movement maps to the screen; more angles let the data override it.
function ridge(rows, idx, prior = {}, lambdaK = 0.02) {
  const X = rows.map(s => idx.map(j => s.f[j])), y = rows.map(s => s.y), n = X.length, d = idx.length;
  const mean = idx.map((_, j) => X.reduce((a, r) => a + r[j], 0) / n);
  const v = idx.map((_, j) => X.reduce((a, r) => a + (r[j] - mean[j]) ** 2, 0) / n);
  const std = v.map(x => Math.sqrt(x) || 1);
  const C = X.map(r => r.map((x, j) => x - mean[j]));
  const ym = y.reduce((a, t) => a + t, 0) / n;
  const lam = idx.map((f, j) => prior[f] ? n * prior[f][1] : lambdaK * n * (v[j] || 1));
  const w0 = idx.map(f => prior[f] ? prior[f][0] : 0);
  const A = Array.from({ length: d }, (_, i) => Array.from({ length: d }, (_, j) => C.reduce((a, r) => a + r[i] * r[j], 0) + (i === j ? lam[i] : 0)));
  const b = Array.from({ length: d }, (_, i) => C.reduce((a, r, k) => a + r[i] * (y[k] - ym), 0) + lam[i] * w0[i]);
  const wRaw = solve(A, b);
  return { idx, mean, std, w: wRaw.map((w, j) => w * std[j]), b: ym };
}
export function predict(m, f) { let v = m.b; m.idx.forEach((j, k) => { v += m.w[k] * (f[j] - m.mean[k]) / m.std[k]; }); return v; }
function medianErr(m, rows) {
  const byT = {};
  rows.forEach(s => (byT[s.y] = byT[s.y] || []).push(predict(m, s.f)));
  const e = Object.entries(byT).map(([t, ps]) => { ps.sort((a, b) => a - b); return Math.abs(ps[ps.length >> 1] - +t); });
  return e.reduce((a, v) => a + v, 0) / Math.max(1, e.length);
}
// fit, drop gross outliers (blinks/glances caught mid-collection), refit
export function fitModel(rows, idx, prior = {}) {
  let m = ridge(rows, idx, prior);
  const res = rows.map(s => Math.abs(predict(m, s.f) - s.y)), sorted = [...res].sort((a, b) => a - b);
  const mad = sorted[sorted.length >> 1] || 0.05;
  const kept = rows.filter((_, i) => res[i] < Math.max(0.12, 3.5 * mad));
  if (kept.length >= rows.length * 0.6) m = ridge(kept, idx, prior);
  m.err = medianErr(m, rows);
  // generalisation: train on all rounds but one, test on the held-out round
  const rounds = [...new Set(rows.map(s => s.r))];
  if (rounds.length > 1) {
    const errs = rounds.map(r => { const tr = rows.filter(s => s.r !== r), te = rows.filter(s => s.r === r); return tr.length > 10 && te.length ? medianErr(ridge(tr, idx, prior), te) : null; }).filter(e => e !== null);
    if (errs.length) m.xerr = errs.reduce((a, v) => a + v, 0) / errs.length;
  }
  const r4 = (v) => Math.round(v * 1e4) / 1e4;
  return { idx, mean: m.mean.map(r4), std: m.std.map(r4), w: m.w.map(r4), b: r4(m.b), err: r4(m.err), xerr: m.xerr != null ? r4(m.xerr) : undefined };
}
// cmPerScreen: physical height of the area the dots covered (CSS px × ~0.0159 cm on phones)
export function buildCalibration(samples, blinks, cmPerScreen = 14) {
  const prior = { 0: [-1 / cmPerScreen, 4] };
  const models = {}; for (const k in FEATS) models[k] = fitModel(samples, FEATS[k], prior);
  const bl = [...blinks].sort((a, b) => a - b), p95 = bl[Math.floor(bl.length * 0.95)] || 0.3;
  return { v: CAL_VERSION, models, blinkThr: Math.round(clamp(p95 + 0.22, 0.45, 0.85) * 100) / 100, rounds: new Set(samples.map(s => s.r)).size, at: Date.now() };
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

/* ---------------------------------------------------------------- features */
export function poseFromMatrix(data) {
  if (!data || data.length < 16) return null;
  const colMajor = Math.abs(data[3]) + Math.abs(data[7]) + Math.abs(data[11]) < 1e-4;
  const at = (r, c) => colMajor ? data[c * 4 + r] : data[r * 4 + c];
  return { t: [at(0, 3), at(1, 3), at(2, 3)], fwd: [at(0, 2), at(1, 2), at(2, 2)] };
}
// geometric features from pose + eye signals (exported for tests)
export function geomFeatures(pose, vertBS, iris) {
  const d = Math.max(10, Math.abs(pose.t[2]));                       // cm from camera
  const fz = Math.abs(pose.fwd[2]) < 0.2 ? Math.sign(pose.fwd[2] || 1) * 0.2 : pose.fwd[2];
  const tanP = clamp(pose.fwd[1] / fz, -1.5, 1.5);                    // head pitch as a slope
  const sec2 = 1 + tanP * tanP;
  return [pose.t[1] + d * tanP, d * sec2 * vertBS, d * sec2 * iris];
}

/* ---------------------------------------------------------------- engine */
export class GazeEngine {
  constructor({ settings, calib, sim = false, on = {}, videoParent = null }) {
    this.S = settings; this.calib = calib && calib.v === CAL_VERSION ? calib : null; this.sim = sim; this.on = on;
    this.running = false; this.paused = false; this.active = true; this.layout = 'scroll';
    this.gazeY = 0.5; this.bias = 0; this.filter = new OneEuro();
    this.lastFaceAt = 0; this.hot = 0; this.frames = 0; this.fps = 0; this.fpsT0 = 0; this.lastTs = 0; this.lastVT = -1;
    this.dwell = { zone: 'mid', start: 0 }; this.G = {}; GESTURES.forEach(g => this.G[g] = { on: false, t: 0, fired: false });
    this.gCool = 0; this.driftEma = 0.47; this.collect = null; this.lastFeat = null; this.simY = 0.5; this.simBS = {};
    // iOS Safari only delivers camera frames to a <video> that is in the page, so keep a 1px invisible one attached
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
      outputFaceBlendshapes: true, outputFacialTransformationMatrixes: true,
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
    if (this.collect || now < this.hot) return 1000 / this.S.fpsActive;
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
    const pose = poseFromMatrix(res.facialTransformationMatrixes?.[0]?.data);
    if (!pose) return;
    this.pose = pose;
    this.frame(geomFeatures(pose, vert, this.irisOffset(L)), bs, now);
  }

  frame(feat, bs, now) {
    const blink = ((bs.eyeBlinkLeft || 0) + (bs.eyeBlinkRight || 0)) / 2;
    if (this.collect) {
      this.collect.blinks.push(blink);
      if (this.collect.y !== null && blink < 0.75) this.collect.samples.push({ f: feat.map(v => Math.round(v * 1e4) / 1e4), y: this.collect.y, r: this.collect.round });
      return;
    }
    this.lastFeat = feat;
    this.gestures(bs, now);
    this.status(this.paused ? 'warn' : 'on', this.paused ? 'Paused' : `On · ${this.fps} fps`);
    const thr = this.calib?.blinkThr || 0.5;
    if (blink < thr * 0.85 && (this.calib || feat.sim !== undefined)) {
      let y;
      if (feat.sim !== undefined) y = feat.sim;
      else { const m = this.calib.models[this.S.input] || this.calib.models.both; y = predict(m, feat) + this.bias; }
      this.gazeY = this.filter.f(clamp(y, -0.2, 1.2), now);
      if (this.S.drift && !this.paused) this.driftCorrect(this.gazeY);
    }
    this.emit('gaze', this.gazeY, true);
    this.zones(this.gazeY, now);
    this.emit('hud', { fps: this.fps, gaze: this.gazeY, feat, blink, bs, dist: this.pose ? Math.abs(this.pose.t[2]) : 0 });
  }

  driftCorrect(y) {
    this.driftEma += (y - this.driftEma) * 0.003;
    const off = this.driftEma - 0.47; if (Math.abs(off) > 0.12) this.bias -= off * 0.004;
  }
  recenter() {
    if (!this.calib || !this.lastFeat) return false;
    const m = this.calib.models[this.S.input] || this.calib.models.both;
    this.bias = 0.5 - predict(m, this.lastFeat); this.filter.reset(); return true;
  }
  setCalibration(c) { this.calib = c; this.bias = 0; this.filter.reset(); }
  setPaused(v) { this.paused = v; this.emit('glide', 0); this.resetDwell(); }

  resetDwell() { this.dwell.zone = 'mid'; this.emit('dwell', 'mid', 0); }
  zones(y, now) {
    const S = this.S;
    if (this.paused || !this.active) { this.resetDwell(); this.emit('glide', 0); return; }
    let zone = 'mid';
    if (y > 1 - S.bottomZone) zone = 'bottom'; else if (S.topZone && y < 0.12) zone = 'top';
    if (zone !== this.dwell.zone) { this.dwell.zone = zone; this.dwell.start = now; }
    if (zone !== 'mid') this.hot = now + 1500;
    if (zone === 'mid') { this.emit('dwell', 'mid', 0); this.emit('glide', 0); return; }
    if (this.layout === 'scroll' && S.scrollStyle === 'glide') {
      this.emit('dwell', 'mid', 0);
      if (now - this.dwell.start < 250) return;
      const depth = zone === 'bottom' ? (y - (1 - S.bottomZone)) / S.bottomZone : (0.12 - y) / 0.12;
      this.emit('glide', (zone === 'bottom' ? 1 : -1) * S.glideSpeed * (0.35 + 0.65 * clamp(depth, 0, 1.3) ** 1.5));
      return;
    }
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
    this.gCool = now + 900; this.dwell.start = now;
    this.emit('action', action, GNAME[g]);
  }

  // Calibration: show dots at `points` (screen fractions); returns collected samples for one round.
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
export const sleep = (ms) => new Promise(r => setTimeout(r, ms));

/* ---------------------------------------------------------------- calibration storage + transfer */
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
