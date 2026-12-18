// Offline cache: the app, its libraries and the face model are stored after the first visit,
// so later launches start fast and work without a connection.
const CACHE = 'gaze-reader-v3';
const SHELL = [
  './', './index.html', './app.js', './engine.js', './calib-ui.js', './panels.js', './web/gaze-scroll.js', './web/demo.html', './manifest.webmanifest', './icons/icon.svg', './icons/icon-180.png', './icons/icon-512.png',
  './vendor/jszip.min.js', './vendor/pdfjs/pdf.min.mjs', './vendor/pdfjs/pdf.worker.min.mjs',
  './vendor/mediapipe/vision_bundle.mjs', './vendor/mediapipe/wasm/vision_wasm_internal.js', './vendor/mediapipe/wasm/vision_wasm_internal.wasm',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  const cacheable = url.origin === location.origin || url.hostname === 'storage.googleapis.com' || url.hostname === 'cdn.jsdelivr.net';
  if (!cacheable) return;
  // app code: network first (so updates arrive), fall back to cache offline
  if (url.origin === location.origin && /\.(html|js|webmanifest)$|\/$/.test(url.pathname) && !url.pathname.includes('/vendor/')) {
    e.respondWith(fetch(req).then((r) => { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); return r; }).catch(() => caches.match(req)));
    return;
  }
  // big static assets (libraries, wasm, model): cache first
  e.respondWith(caches.match(req).then((hit) => hit || fetch(req).then((r) => {
    if (r.ok) { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); }
    return r;
  })));
});
