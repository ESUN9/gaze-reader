# Gaze Reader: hands-free comic reader

## What's new in 2.0
- **Calibrate once.** Tracking now accounts for your head's position, distance and tilt on every frame, so it keeps working when you shift around. The one-time setup takes about 15 seconds and covers two angles. It's saved permanently. If tracking ever drifts in a new position, **⚙︎ → Add an angle** tops it up in 6 seconds without starting over.
- **Use it on any website** (Safari or Chrome) with the **Gaze Scroll** bookmark. It carries your calibration with it. See "Website mode" below.
- **Continue reading:** the last comic you opened is kept on the phone. Next time, tap **Continue** on the start screen instead of picking the file again.
- **Transfer link** (⚙︎) copies your settings and calibration to another browser, for example from the home-screen app to a Safari tab.

## Updating your GitHub copy from 1.0
1. Unzip the new download.
2. In your `gaze-reader` repo, click **Add file → Upload files**, drag in **everything inside** the new folder (including the new `web` folder and the new `engine.js` and `calib-ui.js`), then click **Commit changes**. Files with the same name are replaced automatically.
3. Wait 1–2 minutes, then fully close and reopen the app on your phone (twice if you still see the old version). It asks for the new one-time calibration on first launch.

Gaze Reader is a web app you install on your phone. It uses the front camera to work out roughly where on the screen you're looking. When your eyes reach the bottom of the page, the comic moves along. Face gestures handle everything else: a long blink goes to the next page, raised eyebrows go back, and an open mouth pauses tracking.

- **No extra hardware.** You only need the phone. A stand or mount helps a lot.
- **Works on iPhone and Android**, in Safari or Chrome. You don't need an app store or a developer account.
- **Private.** The camera video is processed on the phone. Nothing is uploaded or saved.
- **Opens** `.cbz`, `.zip`, `.pdf`, and image files (jpg, png, webp, gif). For `.cbr` files, convert them to `.cbz` first (free tools like Calibre or "CBR to CBZ" converters can do this).

---

## 1. Put it online (one time, about 10 minutes, on a computer)

Phones only let a web page use the camera when the page is served over **HTTPS**, so the folder has to be hosted somewhere. GitHub Pages is free and permanent.

### Option A: GitHub Pages (recommended, free, permanent)
1. Make a free account at https://github.com.
2. Click **+ → New repository**. Name it `gaze-reader`, set it to **Public**, tick **Add a README**, and click **Create**.
3. In the new repo, click **Add file → Upload files**. Drag **everything inside** this `gaze-reader` folder (index.html, app.js, sw.js, manifest.webmanifest, and the `icons`, `vendor`, and `models` folders) into the browser window. Then click **Commit changes**.
   *If it asks to replace README.md, that's fine. Every file is under GitHub's 25 MB web-upload limit; the biggest is about 15 MB.*
4. Go to **Settings → Pages**. Under "Build and deployment", set Source to **Deploy from a branch**, Branch to **main**, folder **/ (root)**, then click **Save**.
5. Wait 1–2 minutes. Your app will be at `https://YOUR-USERNAME.github.io/gaze-reader/`.

### Option B: Netlify Drop (fastest)
1. Go to https://app.netlify.com/drop and drag the whole `gaze-reader` folder onto the page.
2. You get a link right away. **Sign up (free) and claim the site**, because unclaimed sites are deleted within about an hour.

> Testing on a computer: run `python3 -m http.server 8000` inside this folder and open `http://localhost:8000`. Camera access works on `localhost`. Add `?sim=1` to the address to drive it with your mouse instead of the camera (mouse height = where you're looking; hold **b** = blink, **e** = eyebrows, **m** = mouth).

## 2. Install it on your phone

1. Open your link on the phone.
   - **iPhone:** in Safari, tap **Share → Add to Home Screen**.
   - **Android:** in Chrome, tap **⋮ → Add to Home screen / Install app**.
2. Open it from the home screen icon. It runs full-screen like a normal app.
3. The first launch downloads the face-tracking engine (about 20 MB). After that it's cached and works offline.

## 3. Read (in the app)

1. **Prop the phone up** about 30–40 cm from your face (a stand, gooseneck mount, or pillow), with light on your face. A phone held in a moving hand tracks much worse.
2. Tap **Open a comic**, or **Try the sample comic** first.
3. Allow camera access.
4. **One-time calibration (about 15 s):** keep your head still and follow the dot with your eyes. Then hold the phone a different way (closer, farther, higher, lower or tilted) and follow it once more. You get a quality score. If it says another input mode followed you better, tap **Use …**.
5. Read normally. The thin rail on the right edge shows where the app thinks you're looking. Its shaded bottom part is the "move on" zone.

| You do | It does (default) |
|---|---|
| Look at the bottom of the screen and hold ~0.7 s | Next screen (scroll layout) or next page (page layout). An orange bar fills along the bottom edge first; look away to cancel. |
| Long blink (close both eyes ~½ s, then open) | Next |
| Raise your eyebrows | Back |
| Open your mouth (~½ s) | Pause / resume eye control |

Everything is adjustable in **⚙︎ Settings**: dwell times, zone size, step size, smooth "glide" scrolling instead of steps, gesture assignments (smile and left/right wink are available too), and gesture sensitivity. Touch still works normally at any time.

**Layouts:** *Continuous scroll* shows pages one after another at full width, which works best on phones and for webtoons. *One page at a time* fits each whole page to the screen, which works best on tablets.

The app remembers where you stopped in each comic.

## Website mode (Gaze Scroll)

Gaze Scroll lets eye scrolling work on any website in Safari or Chrome: webtoon and manga sites, articles, anything that scrolls. It's a bookmark. You tap it on a page to turn tracking on there, and tap it again (or ✕) to turn it off.

**Set it up:** in the app, open **Use it on websites** (start screen, or ⚙︎ → Use on websites) and follow the steps for your phone. In short: copy the code, bookmark any page, then edit that bookmark and paste the code in as its address. Your calibration is built into the code, so there's nothing to calibrate on websites.

**Use it:** on any page, tap the address bar → **Gaze Scroll**. A small control bar appears at the bottom left with Pause, ◎ (calibrate or add an angle), App (opens Gaze Reader) and ✕ (off). Gestures and the bottom-of-screen dwell work the same as in the app.

- **It stays on across pages** on the same site (for example, when you open the next chapter). It does this by showing the site inside a full-screen frame. Sites that forbid framing fall back to "tap Gaze Scroll again after each page".
- **Next chapter:** when you're at the very bottom of a page, "next" (dwell or long blink) shows the next-chapter link it found; "next" again within 8 seconds opens it.
- **Camera prompts:** Safari asks for camera permission per website. To stop the prompts, go to Settings → Apps → Safari → Camera → **Allow**.
- **Data:** the first time you use it on each website, the eye tracker downloads again (about 20 MB). Browsers keep a separate copy for every site. After that it's cached.
- **Sites it can't run on:** a few sites have strict security rules that block outside scripts. You'll see a message saying so.
- **If you recalibrate in the app,** the app reminds you to copy the code again. Paste it over the old bookmark's address so websites get the new calibration.
- **iPhone home-screen app vs Safari:** iOS keeps them separate, so they don't share saved data. The bookmark doesn't need the app's storage. To get your calibration into the Safari-tab version of the app, use ⚙︎ → **Copy transfer link** and open the link in Safari.

Try it on the demo page at `https://YOUR-USERNAME.github.io/gaze-reader/web/demo.html` (open it in Safari or Chrome, then tap Gaze Scroll).

## Battery

Constant camera use is the main power cost, so the app is built to use the camera as little as possible:
- The camera runs at low resolution (480×360, or 320×240 with the "battery saver" setting). That's enough for eye landmarks.
- Face tracking runs at **8 fps while you're reading** and only rises to 15 fps when you're near a zone or making a gesture. Both numbers are adjustable.
- It **drops to 2 fps when no face is visible** and to 3 fps when paused.
- The camera is **switched off completely** when you leave the app or lock the phone, and comes back on when you return.
- Inference runs on the GPU (WebGL) where available and falls back to the CPU.
- The camera preview isn't drawn on screen unless you turn on the debug view.

The screen is kept awake while reading, because you aren't touching it. You can turn that off in Settings and set Auto-Lock instead.

## Troubleshooting

- **"Could not download the face-tracking model"**: the first launch needs internet. Or, for fully offline hosting, download the official model from
  `https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task`
  and put it in the `models/` folder before uploading. The app uses a local copy automatically when there is one.
- **Camera permission denied**: iPhone: Settings → Safari → Camera → Allow (or the "aA" menu → Website Settings). Android: Chrome → ⋮ → Settings → Site settings → Camera.
- **Scrolls by itself or never scrolls**: use ⚙︎ → **Add an angle** while holding the phone the way you read now. If it's badly off, **Start calibration over**. Make the bottom zone smaller (if it scrolls too early) or bigger (if it never triggers). Increase the dwell time.
- **Eyes are jittery**: set Input to **Head tilt**. Then you nod slightly toward the bottom to advance, which is very stable.
- **Long blink triggers when looking down**: lower the gesture sensitivity, or re-calibrate (the blink threshold is set during calibration).
- **Changed from portrait to landscape**: each orientation keeps its own calibration. Calibrate once in each.
- **Gaze Scroll does nothing when tapped (iPhone)**: make sure the bookmark's address starts with `javascript:` and contains the whole code. Paste it again from the app. Also check that you're in a normal Safari tab, not the home-screen app.
- **Turn on "Show camera + debug numbers"** in Settings to see the live values.

## How it works

| Piece | What's used |
|---|---|
| Language | JavaScript (ES modules), HTML, CSS: a Progressive Web App (PWA) |
| Face / eye tracking | Google **MediaPipe Face Landmarker** (`@mediapipe/tasks-vision` 1.4.0, WebAssembly + WebGL). It gives 478 face landmarks including the irises, plus 52 "blendshape" scores (eyeLookDown, eyeBlink, browInnerUp, jawOpen…) |
| Gaze estimate | Geometric and pose-aware. Each frame, MediaPipe's 3-D head pose (position in cm and rotation) is used to trace the head's line of sight to the screen plane, which the camera sits in. Eye rotation (blendshapes and iris position) is then added, scaled by distance. A small regression fitted to your calibration learns only the constants (eye gain, screen size and offset), with a physics-based default for the screen's real size. Because of that, changes in distance, height and tilt are handled by geometry instead of needing recalibration. Smoothed with a One-Euro filter. Only *vertical* gaze is estimated, because that's what a phone camera can do reliably. In a simulated test, error at angles not seen during calibration dropped from up to 37% of screen height (1.0) to 6–12% (2.0). |
| Comic files | JSZip (cbz/zip), pdf.js (pdf), lazily loaded with far-away pages unloaded to save memory |
| Offline | Service worker caches the app, libraries and model |

Files: `index.html` (layout and styles), `app.js` (reader app), `engine.js` (shared eye-tracking engine), `calib-ui.js` (shared calibration screen), `web/gaze-scroll.js` (website mode), `web/demo.html` (demo page), `sw.js` (offline cache), `manifest.webmanifest` + `icons/` (home-screen install), `vendor/` (bundled libraries and their licences), `models/` (optional local model).

Licences: MediaPipe (Apache 2.0), pdf.js (Apache 2.0), JSZip (MIT/GPLv3 dual). See the `vendor/` folders.
