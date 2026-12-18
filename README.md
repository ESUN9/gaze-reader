# Gaze Reader: hands-free comic reader

## What's new in 3.0
- **Eye tracking is back on 1.0's method**, which worked well for you. 2.0 swapped it for a physics model that relied on the phone's estimate of your head's distance and position in centimetres. That estimate rests on assumptions about the camera and the size of a typical face, and it threw tracking off. If you calibrated in 1.0, that calibration is reused automatically.
- **It stays accurate when you shift around, without recalibrating:**
  - **Auto-adjust while reading:** it learns from how your eyes sweep the page as you read and quietly corrects drift. This is based on research showing that reading itself can calibrate an eye tracker.
  - **Centre** (toolbar button): look at a dot for 1 second. This fixes most "it's off since I moved" problems instantly.
  - **Re-centre when you move:** it notices when you shift position and shows the dot for you. It also does this once each time you open a comic.
  - **Learns from taps:** whenever you touch the screen, it uses that as a correction, because people look where they tap.
- **Eye-Swipe** (new default way to move on): when you reach the bottom, the top of the screen glows green; glance back up and it turns. In a 20-person phone study this technique (DynamicRead, 2023) was the most preferred and the least tiring, and it's much more forgiving of tracking error than holding your gaze on a small spot. Holding your gaze at the bottom still works as a backup, and the old dwell and glide options are in Settings.
- **Panel by panel** (tap the layout button until it says *Panels*): zooms to one panel at a time, like ComiXology's Guided View, and hides the rest of the page. Every "next" moves one panel. It only needs a "next" signal, so it's the easiest mode for eye control. There's a **manga (right-to-left)** option in Settings.
- **Check tracking** (⚙︎): three bands light up where it thinks you're looking, so you can see if it's right before reading.
- Calibration is back to a single 10-second round. **Add a position** (⚙︎) is there if you want to teach it another way you hold the phone.

## Updating your GitHub copy
1. Unzip the new download.
2. In your `gaze-reader` repo, click **Add file → Upload files**, drag in **everything inside** the new folder, then click **Commit changes**. Files with the same name are replaced automatically.
3. Wait 1–2 minutes, then fully close and reopen the app on your phone (twice if you still see the old version).
4. If you use the Gaze Scroll bookmark, copy its code again from the app (**Use it on websites**) and paste it over the old bookmark's address.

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
4. **Calibration (10 s, first time only):** keep your head still and follow the dot with your eyes. You get a quality score. If it says another input mode followed you better, tap **Use …**. Tap **Check it** to see it working.
5. Read normally. The thin rail on the right edge shows where the app thinks you're looking. Its shaded bottom part is the "move on" zone.
6. If it ever feels off, tap **Centre** and look at the dot for a second.

| You do | It does (default) |
|---|---|
| Look at the bottom (~½ s, the top edge glows green), then glance up to the top | Next screen, page or panel (**Eye-Swipe**). If you go back to reading instead, it cancels. |
| Keep looking at the bottom (~1.5 s) | Next as well (backup) |
| Long blink (close both eyes ~½ s, then open) | Next |
| Raise your eyebrows | Back |
| Open your mouth (~½ s) | Pause / resume eye control |

Everything is adjustable in **⚙︎ Settings**: how you move on (Eye-Swipe, dwell or glide), timings, zone size, step size, gesture assignments (smile and left/right wink are available too), gesture sensitivity, and the "staying accurate" helpers. Touch still works normally at any time.

**Layouts** (the second toolbar button cycles through them): *Scroll* shows pages one after another at full width, which works best for webtoons. *Pages* fits each whole page to the screen. *Panels* zooms to one panel at a time, which is best for standard comics on a phone. Panel detection works on the usual grid layouts with gutters (the gaps between panels). Pages it can't split, like splash pages or borderless art, are shown whole.

The app remembers where you stopped in each comic.

## Website mode (Gaze Scroll)

Gaze Scroll lets eye scrolling work on any website in Safari or Chrome: webtoon and manga sites, articles, anything that scrolls. It's a bookmark. You tap it on a page to turn tracking on there, and tap it again (or ✕) to turn it off.

**Set it up:** in the app, open **Use it on websites** (start screen, or ⚙︎ → Use on websites) and follow the steps for your phone. In short: copy the code, bookmark any page, then edit that bookmark and paste the code in as its address. Your calibration is built into the code, so there's nothing to calibrate on websites.

**Use it:** on any page, tap the address bar → **Gaze Scroll**. A small control bar appears at the bottom left with Pause, ◎ (tap: re-centre; press and hold: calibrate or add a position), App (opens Gaze Reader) and ✕ (off). Eye-Swipe and gestures work the same as in the app, and it re-centres for a second when it starts.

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
- **Scrolls by itself or never scrolls**: tap **Centre** first. If that doesn't fix it, use ⚙︎ → **Check tracking**, then **Add a position** while holding the phone the way you read now. If it's badly off, **Start calibration over**.
- **Eye-Swipe turns too easily or not at all**: adjust "Eye-Swipe: time at bottom" and "Bottom zone size", or switch "How to move on" to Dwell.
- **Panel mode cuts a panel wrongly**: switch to *Pages* for that comic. Detection needs visible gutters between panels. Make the bottom zone smaller (if it scrolls too early) or bigger (if it never triggers). Increase the dwell time.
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
| Gaze estimate | Eye-look blendshapes, iris position inside the eye, and head pitch from face landmarks, mapped to vertical screen position by a ridge regression fitted to your calibration (1.0's model). On top of that: implicit recalibration from reading (running 10th and 90th percentiles of your gaze while you read are mapped to the screen's reading band), a 1-dot drift correction offered automatically when the face's position in the camera changes, and corrections from taps. Smoothed with a One-Euro filter. |
| Moving on | Eye-Swipe (prime by looking at the bottom, fire on an upward glance), dwell, or glide. Face gestures from blendshape scores. |
| Panel detection | Recursive X-Y cut on background-coloured gutters (`panels.js`), at 360 px wide in about 15–35 ms per page. |
| Old 2.0 approach (removed) | Traced the head's line of sight using MediaPipe's metric 3-D head pose. It looked good in simulation but failed on a real phone, because that pose estimate assumes a typical camera and face size. Research on webcam gaze tracking reports the same pattern: purely geometric mappings degrade once the user moves, while learned ("hybrid") mappings hold up better. |
| Comic files | JSZip (cbz/zip), pdf.js (pdf), lazily loaded with far-away pages unloaded to save memory |
| Offline | Service worker caches the app, libraries and model |

Files: `index.html` (layout and styles), `app.js` (reader app), `engine.js` (shared eye-tracking engine), `calib-ui.js` (calibration, re-centre and check screens), `panels.js` (panel detection), `web/gaze-scroll.js` (website mode), `web/demo.html` (demo page), `sw.js` (offline cache), `manifest.webmanifest` + `icons/` (home-screen install), `vendor/` (bundled libraries and their licences), `models/` (optional local model).

Licences: MediaPipe (Apache 2.0), pdf.js (Apache 2.0), JSZip (MIT/GPLv3 dual). See the `vendor/` folders.
