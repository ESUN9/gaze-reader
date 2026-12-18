// Calibration, quick re-centre and tracking-check screens, shared by the app and website mode.
import { buildCalibration, clamp } from './engine.js';

const CSS = `
.gc-ov{position:fixed;inset:0;z-index:2147483646;background:#000;color:#ddd;font:16px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;text-align:center}
.gc-ov.see{background:rgba(0,0,0,.55)}
.gc-dot{position:absolute;left:50%;width:34px;height:34px;margin:-17px 0 0 -17px;border-radius:50%;background:#ff5a36;transition:top .45s ease}
.gc-dot::after{content:"";position:absolute;inset:12px;border-radius:50%;background:#fff}
.gc-dot.c{animation:gcp .5s ease-in-out infinite alternate}@keyframes gcp{to{transform:scale(.7)}}
.gc-msg{position:absolute;left:20px;right:20px;top:50%;transform:translateY(-50%);max-width:480px;margin:0 auto}
.gc-msg h3{font-size:21px;color:#fff;margin:0 0 10px;font-weight:600}
.gc-msg p{margin:0 0 12px}.gc-msg small{color:#999;font-size:13px;display:block;margin-bottom:10px}
.gc-b{display:flex;flex-wrap:wrap;gap:10px;justify-content:center;margin-top:18px}
.gc-b button{font:inherit;color:#f2f2f0;background:#1b1d21;border:1px solid #2c2f35;border-radius:10px;min-height:46px;padding:0 18px;flex:1 1 140px;cursor:pointer}
.gc-b button.p{background:#ff5a36;border-color:#ff5a36;color:#fff;font-weight:600}
.gc-label{position:absolute;left:0;right:0;top:calc(50% + 30px);font-size:15px;color:#bbb}
.gc-band{position:absolute;left:0;right:0;height:33.34%;display:flex;align-items:flex-start;justify-content:center;padding-top:22px;font-size:17px;color:#777;border-bottom:1px solid #222;transition:background .15s,color .15s}
.gc-band.on{background:rgba(255,90,54,.22);color:#fff}.gc-band.done{color:#3ccf7a}
.gc-line{position:absolute;left:0;right:0;height:4px;margin-top:-2px;background:#ff5a36;box-shadow:0 0 12px #ff5a36;transition:top .08s linear}
.gc-bar{position:absolute;left:0;right:0;bottom:0;padding:8px 12px calc(env(safe-area-inset-bottom,0px) + 10px);background:rgba(17,17,17,.92);border-top:1px solid #222}
.gc-bar .gc-b{margin-top:0;gap:8px}.gc-bar .gc-b button{min-height:42px;flex:1 1 90px;padding:0 10px}
.gc-hint{position:absolute;left:20px;right:20px;top:calc(33.34% + 60px);font-size:14px;color:#999}
@media (prefers-reduced-motion:reduce){.gc-dot{transition:none}.gc-dot.c{animation:none}}`;

export function adoptCSS(root, css, fallbackParent) {
  const tgt = root.getRootNode ? root.getRootNode() : document;
  try { const sh = new CSSStyleSheet(); sh.replaceSync(css); tgt.adoptedStyleSheets = [...(tgt.adoptedStyleSheets || []), sh]; return; } catch (e) {}
  const st = document.createElement('style'); st.textContent = css; (fallbackParent || root).appendChild(st);
}
let cssDone = new WeakSet();
function overlay(root, cls = '') {
  const tgt = root.getRootNode ? root.getRootNode() : document;
  const ov = document.createElement('div'); ov.className = 'gc-ov ' + cls;
  if (!cssDone.has(tgt)) { adoptCSS(root, CSS, ov); cssDone.add(tgt); }
  root.appendChild(ov); return ov;
}
function buttons(parent, list) {
  const b = document.createElement('div'); b.className = 'gc-b';
  list.forEach(([label, fn, primary]) => { const x = document.createElement('button'); x.textContent = label; if (primary) x.className = 'p'; x.onclick = fn; b.appendChild(x); });
  parent.appendChild(b); return b;
}

const POINTS = [0.08, 0.92, 0.5, 0.28, 0.72, 0.92, 0.08];
const LABEL = { both: 'Eyes + head', eyes: 'Eyes only', head: 'Head tilt' };

// Full calibration (or adding an angle to an existing one). Resolves with the new calibration or null.
export function runCalibration({ root, engine, existing = null, addAngle = false, intro = '' }) {
  return new Promise((resolve) => {
    const ov = overlay(root);
    const dot = document.createElement('div'); dot.className = 'gc-dot'; dot.style.display = 'none';
    const msg = document.createElement('div'); msg.className = 'gc-msg';
    ov.append(dot, msg);
    const done = (c) => { engine.collect = null; engine.hot = 0; ov.remove(); resolve(c); };
    const prev = addAngle && existing?.samples ? existing.samples : [];
    let samples = [...prev], blinks = addAngle && existing?.blinks ? [...existing.blinks] : [];
    let round = prev.length ? Math.max(...prev.map(s => s.r)) + 1 : 0;

    const view = (html, list) => { dot.style.display = 'none'; msg.style.display = ''; msg.innerHTML = html; buttons(msg, list); };
    const showDot = (y, collecting) => {
      if (y === null) { dot.style.display = 'none'; return; }
      msg.style.display = 'none'; dot.style.display = ''; dot.style.top = (y * 100) + '%'; dot.classList.toggle('c', !!collecting);
    };
    const doRound = async () => {
      const r = await engine.collectRound(POINTS, round, showDot);
      if (!r.ok) {
        view(`<h3>Couldn’t see your face well enough</h3><p>Check the lighting and make sure your whole face is in view of the front camera.</p>`,
          [['Try again', doRound, true], ['Cancel', () => done(null)]]);
        return;
      }
      samples.push(...r.samples); blinks.push(...r.blinks); round++;
      finish();
    };
    const finish = () => {
      const cal = buildCalibration(samples, blinks, engine.pos ? { ...engine.pos } : null);
      cal.samples = samples.slice(-900);
      cal.blinks = blinks.slice(-400).map(b => Math.round(b * 100) / 100);
      const m = cal.models[engine.S.input], e = m.err;
      const q = e < 0.08 ? 'great' : e < 0.13 ? 'good' : e < 0.2 ? 'okay' : 'poor';
      const best = Object.entries(cal.models).sort((a, b) => a[1].err - b[1].err)[0];
      let extra = cal.rounds > 1 ? `<small>Combined from ${cal.rounds} positions${m.xerr != null ? ` · ${Math.round(m.xerr * 100)}% error when tested on a position it hadn’t seen` : ''}.</small>` : '';
      const list = [['Check it', () => done({ ...cal, thenCheck: true }), true], ['Start reading', () => done(cal)]];
      if (best[0] !== engine.S.input && best[1].err < e * 0.75) {
        extra += `<p><b>${LABEL[best[0]]}</b> input followed you better (${Math.round(best[1].err * 100)}% vs ${Math.round(e * 100)}%).</p>`;
        list.push(['Use ' + LABEL[best[0]], () => done({ ...cal, suggestInput: best[0] })]);
      }
      if (q === 'poor') extra += `<p>Try more light on your face, keep the phone steady while the dot moves, and keep your head still. “Head tilt” input is the steadiest option.</p>`;
      list.push(['Redo', () => { samples = [...prev]; blinks = []; round = prev.length ? Math.max(...prev.map(s => s.r)) + 1 : 0; intro_(); }]);
      view(`<h3>Calibration ${q}</h3><small>Average error ${Math.round(e * 100)}% of screen height.</small>${extra}`, list);
    };
    const intro_ = () => view(addAngle && prev.length
      ? `<h3>Add a position</h3><p>Hold the phone the new way you like to read. Keep your head still and follow the dot with your eyes (10 seconds).</p><small>This adds to your saved calibration instead of replacing it.</small>`
      : `<h3>${intro || 'Calibrate'}</h3><p>Hold the phone the way you’ll read. Keep your head still and follow the dot with your eyes (10 seconds).</p><small>Saved for next time. It adjusts itself while you read.</small>`,
      [['Start', doRound, true], ['Cancel', () => done(null)]]);
    intro_();
  });
}

// One-second re-centre. auto=true when it was triggered because you moved.
export function runRecenter({ root, engine, auto = false }) {
  return new Promise(async (resolve) => {
    const ov = overlay(root, 'see');
    const dot = document.createElement('div'); dot.className = 'gc-dot'; dot.style.top = '50%';
    const lab = document.createElement('div'); lab.className = 'gc-label'; lab.textContent = auto ? 'You moved. Look at the dot…' : 'Look at the dot…';
    ov.append(dot, lab);
    const ok = await engine.quickRecenter((y, c) => { if (y === null) return; dot.classList.toggle('c', !!c); });
    lab.textContent = ok ? 'Re-centred ✓' : 'Couldn’t see your eyes';
    await new Promise(r => setTimeout(r, ok ? 450 : 1200));
    ov.remove(); resolve(ok);
  });
}

// Live check: three bands light up where the tracker thinks you're looking.
export function runCheck({ root, engine }) {
  return new Promise((resolve) => {
    const ov = overlay(root);
    const names = ['Top', 'Middle', 'Bottom'], seen = [false, false, false];
    const bands = names.map((n, i) => { const b = document.createElement('div'); b.className = 'gc-band'; b.style.top = (i * 33.33) + '%'; b.textContent = 'Look at the ' + n.toLowerCase(); ov.appendChild(b); return b; });
    const line = document.createElement('div'); line.className = 'gc-line'; ov.appendChild(line);
    const bar = document.createElement('div'); bar.className = 'gc-bar';
    const hint = document.createElement('div'); hint.className = 'gc-hint'; hint.textContent = 'Look at each band. It turns green when tracking finds you there.'; ov.appendChild(hint);
    const close = (r) => { clearInterval(t); engine.active = wasActive; ov.remove(); resolve(r); };
    buttons(bar, [['Looks good', () => close('ok'), true], ['Recalibrate', () => close('recal')], ['Re-centre', () => close('recenter')]]);
    ov.appendChild(bar);
    const wasActive = engine.active; engine.active = false;
    const t = setInterval(() => {
      const y = clamp(engine.gazeY, 0, 1), i = Math.min(2, Math.floor(y * 3));
      line.style.top = (y * 100) + '%';
      bands.forEach((b, k) => b.classList.toggle('on', k === i));
      if (!seen[i]) { seen[i] = true; bands[i].classList.add('done'); bands[i].textContent = names[i] + ' ✓'; }
    }, 60);
  });
}
