// Calibration screen shared by the app and website mode. Renders into any element or shadow root.
import { buildCalibration, CM_PER_CSS_PX } from './engine.js';

const CSS = `
.gc-ov{position:fixed;inset:0;z-index:2147483646;background:#000;color:#ddd;font:16px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;text-align:center}
.gc-dot{position:absolute;left:50%;width:34px;height:34px;margin:-17px 0 0 -17px;border-radius:50%;background:#ff5a36;transition:top .45s ease}
.gc-dot::after{content:"";position:absolute;inset:12px;border-radius:50%;background:#fff}
.gc-dot.c{animation:gcp .5s ease-in-out infinite alternate}@keyframes gcp{to{transform:scale(.7)}}
.gc-msg{position:absolute;left:20px;right:20px;top:50%;transform:translateY(-50%);max-width:480px;margin:0 auto}
.gc-msg h3{font-size:21px;color:#fff;margin:0 0 10px;font-weight:600}
.gc-msg p{margin:0 0 12px}.gc-msg small{color:#999;font-size:13px;display:block;margin-bottom:10px}
.gc-b{display:flex;flex-wrap:wrap;gap:10px;justify-content:center;margin-top:18px}
.gc-b button{font:inherit;color:#f2f2f0;background:#1b1d21;border:1px solid #2c2f35;border-radius:10px;min-height:46px;padding:0 18px;flex:1 1 140px;cursor:pointer}
.gc-b button.p{background:#ff5a36;border-color:#ff5a36;color:#fff;font-weight:600}
.gc-steps{font-size:13px;color:#888;margin-bottom:6px}
@media (prefers-reduced-motion:reduce){.gc-dot{transition:none}.gc-dot.c{animation:none}}`;

// Constructable stylesheets are not blocked by a website's Content-Security-Policy; <style> is the fallback.
export function adoptCSS(root, css, fallbackParent) {
  const tgt = root.getRootNode ? root.getRootNode() : document;
  try {
    const sh = new CSSStyleSheet(); sh.replaceSync(css);
    tgt.adoptedStyleSheets = [...(tgt.adoptedStyleSheets || []), sh];
    return;
  } catch (e) {}
  const st = document.createElement('style'); st.textContent = css; (fallbackParent || root).appendChild(st);
}

const POINTS = [0.08, 0.92, 0.5, 0.28, 0.72, 0.92, 0.08];
const LABEL = { both: 'Eyes + head', eyes: 'Eyes only', head: 'Head tilt' };

// existing: previous calibration (with samples) when adding an angle. Resolves with the new calibration or null.
export function runCalibration({ root, engine, existing = null, addAngle = false, intro = '' }) {
  return new Promise((resolve) => {
    const ov = document.createElement('div'); ov.className = 'gc-ov';
    adoptCSS(root, CSS, ov);
    const dot = document.createElement('div'); dot.className = 'gc-dot'; dot.style.display = 'none';
    const msg = document.createElement('div'); msg.className = 'gc-msg';
    ov.append(dot, msg); root.appendChild(ov);
    const done = (c) => { engine.collect = null; engine.hot = 0; ov.remove(); resolve(c); };
    const prev = addAngle && existing?.samples ? existing.samples : [];
    const prevBlinks = addAngle && existing?.blinks ? existing.blinks : [];
    let round = prev.length ? Math.max(...prev.map(s => s.r)) + 1 : 0;
    let samples = [...prev], blinks = [...prevBlinks];

    const view = (html, buttons) => {
      dot.style.display = 'none'; msg.style.display = ''; msg.innerHTML = html;
      const b = document.createElement('div'); b.className = 'gc-b';
      buttons.forEach(([label, fn, primary]) => { const x = document.createElement('button'); x.textContent = label; if (primary) x.className = 'p'; x.onclick = fn; b.appendChild(x); });
      msg.appendChild(b);
    };
    const showDot = (y, collecting) => {
      if (y === null) { dot.style.display = 'none'; return; }
      msg.style.display = 'none'; dot.style.display = ''; dot.style.top = (y * 100) + '%'; dot.classList.toggle('c', !!collecting);
    };
    const doRound = async (next) => {
      const r = await engine.collectRound(POINTS, round, showDot);
      if (!r.ok) {
        view(`<h3>Couldn’t see your face well enough</h3><p>Check the lighting and make sure your whole face is in view of the front camera.</p>`,
          [['Try again', () => doRound(next), true], ['Cancel', () => done(null)]]);
        return;
      }
      samples.push(...r.samples); blinks.push(...r.blinks); round++;
      next();
    };
    const finish = () => {
      const cal = buildCalibration(samples, blinks, innerHeight * CM_PER_CSS_PX);
      cal.samples = samples.slice(-900);
      cal.blinks = blinks.slice(-400).map(b => Math.round(b * 100) / 100);
      const m = cal.models[engine.S.input], e = m.xerr ?? m.err;
      const q = e < 0.08 ? 'great' : e < 0.13 ? 'good' : e < 0.2 ? 'okay' : 'poor';
      const best = Object.entries(cal.models).sort((a, b) => (a[1].xerr ?? a[1].err) - (b[1].xerr ?? b[1].err))[0];
      const be = best[1].xerr ?? best[1].err;
      let extra = cal.rounds > 1 ? `<small>Tested across ${cal.rounds} angles.</small>` : '';
      const btns = [['Start reading', () => done(cal), true], ['Add another angle', () => { view(`<h3>Add another angle</h3><p>Hold the phone a different way (closer, farther, higher, lower or tilted), then follow the dot.</p>`, [['Go', () => doRound(finish), true]]); }]];
      if (best[0] !== engine.S.input && be < e * 0.75) {
        extra += `<p><b>${LABEL[best[0]]}</b> input followed you better (${Math.round(be * 100)}% vs ${Math.round(e * 100)}%).</p>`;
        btns.splice(1, 0, ['Use ' + LABEL[best[0]], () => { cal.suggestInput = best[0]; done(cal); }]);
      }
      if (q === 'poor') extra += `<p>Try more light on your face and keep the phone steady while the dot moves. “Head tilt” input is the steadiest option.</p>`;
      view(`<h3>Calibration ${q}</h3><small>Average error ${Math.round(e * 100)}% of screen height.</small>${extra}`, btns);
    };

    const fullIntro = () => {
      samples = []; blinks = []; round = 0;
      view(`<div class="gc-steps">One-time setup · about 15 seconds</div><h3>${intro || 'Calibrate'}</h3>
        <p>Hold the phone the way you’ll read. Keep your head still and follow the dot with your eyes.</p>
        <small>You only do this once. It’s saved, and it adjusts when you shift around.</small>`,
        [['Start', () => doRound(() => view(`<div class="gc-steps">Step 2 of 2</div><h3>Now a different angle</h3>
          <p>Change how you hold it: a bit closer or farther, higher or lower, or tilted. Then follow the dot again.</p>
          <small>This teaches it to cope with different positions, so you don’t have to calibrate again.</small>`,
          [['Continue', () => doRound(finish), true], ['Skip', finish]])), true], ['Cancel', () => done(null)]]);
    };
    if (addAngle && prev.length) {
      view(`<h3>Add an angle</h3><p>Hold the phone the new way you like to read, keep your head still and follow the dot with your eyes. About 6 seconds.</p>
        <small>This adds to your saved calibration. If tracking is badly off, start over instead.</small>`,
        [['Start', () => doRound(finish), true], ['Start over', fullIntro], ['Cancel', () => done(null)]]);
    } else fullIntro();
  });
}
