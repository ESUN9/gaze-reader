// Gaze Scroll: eye-controlled scrolling on any website. Loaded by the personal bookmark made in the Gaze Reader app.
// Tapping the bookmark again switches it off.
import { GazeEngine, ENGINE_DEFAULTS, APP_BASE, clamp, orient, b64urlDecode, migrateCalibration } from '../engine.js';
import { runCalibration, runRecenter, adoptCSS } from '../calib-ui.js';

const WEB_DEFAULTS = { stepSize: 0.7, swipeStep: 0.85, recenterOnStart: true, webStayOn: true, webNextChapter: true, showRail: true };
const LS = 'gazeScroll:';
const lsGet = (k, d) => { try { const v = localStorage.getItem(LS + k); return v ? JSON.parse(v) : d; } catch (e) { return d; } };
const lsSet = (k, v) => { try { localStorage.setItem(LS + k, JSON.stringify(v)); } catch (e) {} };

export function toggle(cfgStr) {
  if (window.__gazeScroll) { window.__gazeScroll.stop(); return; }
  start(cfgStr).catch(e => { console.error(e); alert('Gaze Scroll: ' + (e.message || e)); });
}
if (new URL(import.meta.url).searchParams.has('auto')) toggle(window.__gazeCfg);

/* ---------------------------------------------------------------- overlay UI (shadow DOM, isolated from the site) */
const CSS = `
:host{all:initial}
*{box-sizing:border-box;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif}
.pill{position:fixed;left:10px;bottom:calc(env(safe-area-inset-bottom,0px) + 14px);display:flex;gap:4px;align-items:center;padding:4px;
  background:rgba(17,18,20,.92);border:1px solid #33363d;border-radius:24px;pointer-events:auto;transition:opacity .4s;color:#eee;font-size:13px;z-index:3}
.pill.dim{opacity:.45}
.pill button{all:unset;box-sizing:border-box;cursor:pointer;min-width:40px;height:40px;border-radius:20px;display:flex;align-items:center;justify-content:center;padding:0 8px;color:#f2f2f0;font-size:13px;font-weight:500}
.pill button:active{background:#2c2f35}
.pill .st{display:flex;align-items:center;gap:6px;padding:0 4px 0 8px;white-space:nowrap}
.pill .st i{width:9px;height:9px;border-radius:50%;background:#666}
.on i{background:#3ccf7a!important}.warn i{background:#ffc53d!important}.err i{background:#ff5a36!important}
.rail{position:fixed;right:0;top:0;bottom:0;width:6px;background:rgba(127,127,127,.12);pointer-events:none;z-index:1}
.zone{position:absolute;left:0;right:0;bottom:0;background:rgba(255,90,54,.22)}
.dot{position:absolute;right:0;width:12px;height:12px;margin-top:-6px;border-radius:50%;background:#ff5a36;box-shadow:0 0 0 3px rgba(255,90,54,.3);transition:top .08s linear,opacity .3s}
.bar{position:fixed;left:0;height:5px;width:0;background:#ff5a36;pointer-events:none;z-index:2}
.bar.b{bottom:0}.bar.t{top:0}.bar.g{background:#3ccf7a}
.glow{position:fixed;left:0;right:0;top:0;height:30vh;pointer-events:none;opacity:0;transition:opacity .2s;background:linear-gradient(rgba(60,207,122,.22),rgba(60,207,122,0));z-index:1}.glow.on{opacity:1}
.toast{position:fixed;left:50%;bottom:calc(env(safe-area-inset-bottom,0px) + 70px);transform:translateX(-50%);max-width:88vw;text-align:center;
  background:rgba(17,18,20,.95);color:#f2f2f0;border:1px solid #33363d;border-radius:20px;padding:8px 14px;font-size:14px;opacity:0;transition:opacity .2s;pointer-events:none;z-index:4}
.toast.show{opacity:1}
.load{position:fixed;left:10px;right:10px;bottom:calc(env(safe-area-inset-bottom,0px) + 64px);background:#1b1d21;color:#ccc;border:1px solid #33363d;border-radius:12px;padding:10px 12px;font-size:13px;z-index:4}
@media (prefers-reduced-motion:reduce){*{transition:none!important}}`;

function makeOverlay() {
  const host = document.createElement('gaze-scroll-ui');
  host.style.cssText = 'all:initial;position:fixed;inset:0;z-index:2147483647;pointer-events:none;display:block';
  const root = host.attachShadow({ mode: 'open' });
  const el = (tag, cls, parent = root) => { const e = document.createElement(tag); if (cls) e.className = cls; parent.appendChild(e); return e; };
  adoptCSS(root, CSS, root);
  const ui = { host, root };
  ui.rail = el('div', 'rail'); ui.zone = el('div', 'zone', ui.rail); ui.dot = el('div', 'dot', ui.rail);
  ui.glow = el('div', 'glow'); ui.barB = el('div', 'bar b'); ui.barT = el('div', 'bar t');
  ui.toastEl = el('div', 'toast'); ui.loadEl = el('div', 'load'); ui.loadEl.style.display = 'none';
  ui.pill = el('div', 'pill');
  ui.st = el('div', 'st', ui.pill); el('i', '', ui.st); ui.stText = el('span', '', ui.st); ui.stText.textContent = 'Starting';
  const btn = (label, title) => { const b = el('button', '', ui.pill); b.textContent = label; b.title = title; b.setAttribute('aria-label', title); return b; };
  ui.bPause = btn('Pause', 'Pause eye control'); ui.bCal = btn('◎', 'Re-centre (long-press: calibrate)'); ui.bApp = btn('App', 'Open Gaze Reader'); ui.bOff = btn('✕', 'Turn Gaze Scroll off');
  let tt, dimT;
  ui.toast = (m, ms = 1400) => { ui.toastEl.textContent = m; ui.toastEl.classList.add('show'); clearTimeout(tt); tt = setTimeout(() => ui.toastEl.classList.remove('show'), ms); };
  ui.wake = () => { ui.pill.classList.remove('dim'); clearTimeout(dimT); dimT = setTimeout(() => ui.pill.classList.add('dim'), 3500); };
  ui.pill.addEventListener('pointerdown', ui.wake); ui.wake();
  ui.status = (kind, text) => { ui.st.className = 'st ' + kind; ui.stText.textContent = text; };
  ui.loading = (t) => { ui.loadEl.style.display = t ? '' : 'none'; ui.loadEl.textContent = t || ''; };
  document.documentElement.appendChild(host);
  return ui;
}

/* ---------------------------------------------------------------- finding what to scroll */
function findScroller(doc) {
  const win = doc.defaultView, se = doc.scrollingElement || doc.documentElement;
  if (se.scrollHeight > win.innerHeight + 40) return se;
  let best = null, area = 0, n = 0;
  for (const e of doc.querySelectorAll('main,div,section,article')) {
    if (++n > 4000) break;
    if (e.scrollHeight <= e.clientHeight + 40 || e.clientHeight < win.innerHeight * 0.5) continue;
    const oy = win.getComputedStyle(e).overflowY;
    if (oy !== 'auto' && oy !== 'scroll' && oy !== 'overlay') continue;
    const a = e.clientWidth * e.clientHeight; if (a > area) { area = a; best = e; }
  }
  return best || se;
}
function findNextLink(doc) {
  const rel = doc.querySelector('a[rel~="next"][href]');
  if (rel) return { href: rel.href, text: (rel.textContent || 'Next').trim().slice(0, 40) };
  let best = null, bestScore = 0;
  for (const a of doc.querySelectorAll('a[href]')) {
    if (!a.getClientRects().length || /^(javascript:|#)/i.test(a.getAttribute('href') || '')) continue;
    const txt = (a.textContent || '').trim();
    const t = (txt + ' ' + (a.getAttribute('aria-label') || '') + ' ' + (a.title || '') + ' ' + (typeof a.className === 'string' ? a.className : '') + ' ' + a.id).toLowerCase();
    let sc = 0;
    if (/\bnext\b|nächste|suivant|siguiente|次/.test(t)) sc += 3;
    if (/chapter|episode|\bep\b|\bch\b|issue|part|page/.test(t)) sc += 2;
    if (/[›»→>]\s*$/.test(txt)) sc += 1;
    if (/prev|previous|back|first|last|«|‹|←|comment|login|sign/.test(t)) sc -= 6;
    if (sc > bestScore) { bestScore = sc; best = { href: a.href, text: txt.slice(0, 40) || 'next chapter' }; }
  }
  return bestScore >= 3 ? best : null;
}

/* ---------------------------------------------------------------- stay on across pages (same-site frame) */
async function canWrap() {
  if (window.top !== window || !/^https?:$/.test(location.protocol)) return false;
  try {
    const r = await fetch(location.href, { credentials: 'include', cache: 'force-cache' });
    if (!r.ok || !(r.headers.get('content-type') || '').includes('html')) return false;
    const xfo = (r.headers.get('x-frame-options') || '').toLowerCase();
    const csp = (r.headers.get('content-security-policy') || '').toLowerCase();
    if (xfo.includes('deny')) return false;
    const fa = /frame-ancestors([^;]*)/.exec(csp);
    if (fa && !/'self'|\*/.test(fa[1])) return false;
    return true;
  } catch (e) { return false; }
}
function wrapPage(onLoad) {
  const url = location.href, y = (document.scrollingElement || document.documentElement).scrollTop, title = document.title;
  try { window.stop(); } catch (e) {}
  const de = document.documentElement;
  [...de.attributes].forEach(a => de.removeAttribute(a.name));
  const head = document.createElement('head'), body = document.createElement('body');
  const meta = document.createElement('meta'); meta.name = 'viewport'; meta.content = 'width=device-width,initial-scale=1,viewport-fit=cover';
  const t = document.createElement('title'); t.textContent = title; head.append(meta, t);
  de.replaceChildren(head, body);
  de.style.cssText = 'margin:0;height:100%;overflow:hidden'; body.style.cssText = 'margin:0;height:100%;overflow:hidden;background:#fff';
  const f = document.createElement('iframe');
  f.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads allow-presentation');
  f.setAttribute('allow', 'fullscreen; autoplay; clipboard-write');
  f.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;border:0;display:block';
  let first = true;
  f.addEventListener('load', () => { onLoad(f, first ? y : 0); first = false; });
  f.src = url; body.appendChild(f);
  return f;
}

/* ---------------------------------------------------------------- main */
async function start(cfgStr) {
  const cfg = cfgStr ? b64urlDecode(cfgStr) : { a: APP_BASE, s: {}, c: {} };
  const S = Object.assign({}, ENGINE_DEFAULTS, WEB_DEFAULTS, cfg.s || {}, lsGet('settings', {}));
  const appUrl = cfg.a || APP_BASE;
  const calibFor = () => { const o = orient(); return migrateCalibration(lsGet('calib3:' + o, null)) || migrateCalibration(cfg.c && cfg.c[o]); };

  const state = { frame: null, doc: document, scroller: null, scT: 0, pendingNext: 0, offSite: false };
  let ui = null;
  window.__gazeScroll = { stop: () => stop() };

  // stay on across pages: show the site inside a same-site frame so this script survives navigation
  if (S.webStayOn && await canWrap()) {
    state.frame = wrapPage((f, restoreY) => {
      let d = null; try { d = f.contentDocument; void d.location.href; } catch (e) { d = null; }
      if (!d || d.location.href === 'about:blank') { state.offSite = true; ui && ui.toast('You left this site. Tap ✕, then Gaze Scroll again on the new site.', 4000); return; }
      state.offSite = false; state.doc = d; state.scroller = null; state.pendingNext = 0;
      try { history.replaceState(null, '', d.location.href); } catch (e) {}
      document.title = d.title;
      if (restoreY) setTimeout(() => { scroller().scrollTop = restoreY; }, 60);
      d.addEventListener('pointerdown', (e) => engine && engine.tapSample(e.clientY / f.clientHeight), { capture: true, passive: true });
      // links to other websites open normally instead of inside the frame
      d.addEventListener('click', (e) => {
        const a = e.target && e.target.closest && e.target.closest('a[href]');
        if (a && a.origin && a.origin !== location.origin && (!a.target || a.target === '_self')) { e.preventDefault(); location.href = a.href; }
      }, true);
    });
  }
  ui = makeOverlay();
  if (S.webStayOn && !state.frame) setTimeout(() => ui.toast('This site doesn’t allow staying on across pages. Tap Gaze Scroll again after each page.', 4500), 2500);
  // keep the address bar in sync for sites that change pages without reloading
  const syncT = state.frame && setInterval(() => { try { const h = state.frame.contentWindow.location.href; if (h !== location.href) history.replaceState(null, '', h); } catch (e) {} }, 2000);

  const scroller = () => {
    const now = performance.now();
    if (!state.scroller || now - state.scT > 3000 || !state.scroller.isConnected) { state.scroller = findScroller(state.doc); state.scT = now; }
    return state.scroller;
  };
  const viewport = (el) => (el === (state.doc.scrollingElement || state.doc.documentElement) ? state.doc.defaultView.innerHeight : el.clientHeight);

  let anim = 0;
  function scrollBy(dy, dur = 420) {
    const el = scroller(), from = el.scrollTop, to = clamp(from + dy, 0, el.scrollHeight - viewport(el)), t0 = performance.now();
    cancelAnimationFrame(anim);
    const step = (t) => { const k = Math.min(1, (t - t0) / dur), e = 1 - (1 - k) ** 3; el.scrollTop = from + (to - from) * e; if (k < 1) anim = requestAnimationFrame(step); };
    anim = requestAnimationFrame(step);
  }
  let gV = 0, gT = 0, gRaf = 0, gLast = 0;
  function glide(v) { gT = v; if (v !== 0 && !gRaf) { gLast = performance.now(); gRaf = requestAnimationFrame(gStep); } }
  function gStep(t) {
    const dt = Math.min(0.05, (t - gLast) / 1000); gLast = t;
    gV += (gT - gV) * Math.min(1, dt * (gT === 0 ? 14 : 6));
    if (Math.abs(gV) < 3 && gT === 0) { gV = 0; gRaf = 0; return; }
    scroller().scrollTop += gV * dt; gRaf = requestAnimationFrame(gStep);
  }

  function act(action, src) {
    if (action === 'pause') { setPaused(!engine.paused); return; }
    if (action === 'recenter') { if (engine.recenter()) ui.toast('Re-centred'); return; }
    if (action === 'recal') { calibrate(true); return; }
    if (engine.paused || state.offSite || (action !== 'next' && action !== 'prev')) return;
    const el = scroller(), vh = viewport(el), dir = action === 'next' ? 1 : -1;
    const atEnd = el.scrollTop + vh >= el.scrollHeight - 6;
    if (dir > 0 && atEnd) {
      const link = S.webNextChapter && findNextLink(state.doc);
      if (!link) { ui.toast('End of page'); return; }
      const now = performance.now();
      if (now - state.pendingNext < 8000) {
        state.pendingNext = 0; ui.toast('Opening: ' + link.text, 1500);
        if (state.frame) state.frame.src = link.href; else location.href = link.href;
      } else { state.pendingNext = now; ui.toast(`End of page. “Next” again to open: ${link.text}`, 3500); }
      return;
    }
    scrollBy(dir * vh * (S.trigger === 'swipe' && dir > 0 && !src ? S.swipeStep : S.stepSize));
    if (src) ui.toast(src, 600);
  }
  function setPaused(v) { engine.setPaused(v); ui.bPause.textContent = v ? 'Resume' : 'Pause'; ui.toast(v ? 'Eye control paused' : 'Eye control on'); }

  ui.zone.style.height = S.bottomZone * 100 + '%';
  ui.rail.style.display = S.showRail ? '' : 'none';
  const engine = new GazeEngine({
    settings: S, calib: calibFor(), videoParent: ui.root, sim: !!cfg.sim,
    on: {
      status: ui.status, loading: ui.loading, error: (m) => ui.toast(m, 6000),
      gaze: (y, vis) => { ui.dot.style.top = clamp(y, 0, 1) * 100 + '%'; ui.dot.style.opacity = vis ? 1 : 0.25; },
      dwell: (z, p) => {
        const pr = z === 'primed';
        ui.barB.style.width = z === 'bottom' || pr ? p * 100 + '%' : '0'; ui.barB.classList.toggle('g', pr); ui.glow.classList.toggle('on', pr);
        ui.barT.style.width = z === 'top' ? p * 100 + '%' : '0';
      },
      glide, action: act,
      moved: () => { if (!engine.paused && !busy) recenter(true); },
    },
  });
  engine.layout = 'scroll';

  let busy = false;
  async function recenter(auto) {
    if (busy || !engine.calib) { if (!engine.calib) calibrate(false); return; }
    busy = true; engine.active = false;
    await runRecenter({ root: ui.root, engine, auto });
    engine.active = true; busy = false;
  }
  async function calibrate(addAngle) {
    if (busy) return; busy = true;
    engine.active = false;
    const existing = lsGet('calib3:' + orient(), null) || calibFor();
    const cal = await runCalibration({ root: ui.root, engine, existing, addAngle: addAngle && !!existing?.samples, intro: 'Calibrate on this site' });
    engine.active = true; busy = false;
    if (!cal) return;
    delete cal.thenCheck;
    if (cal.suggestInput) { S.input = cal.suggestInput; delete cal.suggestInput; lsSet('settings', { ...lsGet('settings', {}), input: S.input }); }
    lsSet('calib3:' + orient(), cal); engine.setCalibration(cal);
    ui.toast('Saved for this site. Recalibrating in the app and re-copying the bookmark updates every site.', 4500);
  }

  function stop() {
    document.removeEventListener('pointerdown', onTap, { capture: true });
    clearInterval(syncT); cancelAnimationFrame(anim); glide(0);
    engine.destroy(); ui.host.remove(); delete window.__gazeScroll;
    if (state.frame) { location.reload(); return; }   // restores the normal page (address bar already shows the current one)
  }
  ui.bPause.onclick = () => setPaused(!engine.paused);
  let pressT = 0;
  ui.bCal.addEventListener('pointerdown', () => { pressT = setTimeout(() => { pressT = 0; calibrate(!!calibFor()); }, 700); });
  ui.bCal.addEventListener('pointerup', () => { if (pressT) { clearTimeout(pressT); pressT = 0; recenter(false); } });
  // touches are free calibration samples (you look where you tap)
  const onTap = (e) => engine.tapSample(e.clientY / (e.view?.innerHeight || innerHeight));
  document.addEventListener('pointerdown', onTap, { capture: true, passive: true });
  ui.bApp.onclick = () => { const a = document.createElement('a'); a.href = appUrl; a.target = '_blank'; a.rel = 'noopener'; document.documentElement.appendChild(a); a.click(); a.remove(); };
  ui.bOff.onclick = () => stop();
  addEventListener('orientationchange', () => setTimeout(() => { const c = calibFor(); engine.setCalibration(c); if (!c) ui.toast('New orientation: tap ◎ to calibrate once', 3000); }, 400));

  ui.toast('Gaze Scroll on. Look at the bottom of the screen to scroll.', 2500);
  const ok = await engine.start();
  if (!ok) return;
  if (!engine.calib && !cfg.sim) {
    ui.toast('No calibration in this bookmark yet', 2500);
    setTimeout(() => calibrate(false), 600);
  } else if (engine.calib && S.recenterOnStart && !cfg.sim) setTimeout(() => recenter(false), 900);
  window.__gazeScroll.engine = engine; window.__gazeScroll.act = act; window.__gazeScroll.state = state;
}
