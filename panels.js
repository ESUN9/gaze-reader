// Panel detection for panel-by-panel ("guided view") reading.
// Recursive X-Y cut on gutters: rows/columns made almost entirely of the page's background colour split the
// page into bands, then each band into panels, recursively. Works well on the common grid layouts with clear
// gutters; pages it can't split (splash pages, borderless art) are shown whole.

const W = 360;              // analysis width (px); small = fast
const BG_TOL = 30;          // luminance distance that still counts as background
const GUTTER_FILL = 0.985;  // share of a row/column that must be background to count as gutter

export function detectPanels(node, rtl = false) {
  const nw = node.naturalWidth || node.width, nh = node.naturalHeight || node.height;
  if (!nw || !nh) return [];
  const H = Math.max(1, Math.round(W * nh / nw));
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(node, 0, 0, W, H);
  const d = g.getImageData(0, 0, W, H).data, L = new Uint8Array(W * H);
  for (let i = 0, j = 0; i < L.length; i++, j += 4) L[i] = (d[j] * 77 + d[j + 1] * 150 + d[j + 2] * 29) >> 8;

  // background = most common luminance bucket around the page border
  const hist = new Uint32Array(32);
  for (let x = 0; x < W; x++) { hist[L[x] >> 3]++; hist[L[(H - 1) * W + x] >> 3]++; }
  for (let y = 0; y < H; y++) { hist[L[y * W] >> 3]++; hist[L[y * W + W - 1] >> 3]++; }
  let bi = 0; for (let i = 1; i < 32; i++) if (hist[i] > hist[bi]) bi = i;
  const bg = bi * 8 + 4;
  const isBg = (v) => Math.abs(v - bg) <= BG_TOL;
  const rowBg = (y, x0, x1) => { let n = 0; for (let x = x0; x < x1; x++) if (isBg(L[y * W + x])) n++; return n / (x1 - x0); };
  const colBg = (x, y0, y1) => { let n = 0; for (let y = y0; y < y1; y++) if (isBg(L[y * W + x])) n++; return n / (y1 - y0); };

  const minGap = Math.max(2, Math.round(W * 0.006));
  const out = [];
  const trim = (r) => {
    let { x0, y0, x1, y1 } = r;
    while (y0 < y1 && rowBg(y0, x0, x1) >= GUTTER_FILL) y0++;
    while (y1 > y0 && rowBg(y1 - 1, x0, x1) >= GUTTER_FILL) y1--;
    while (x0 < x1 && colBg(x0, y0, y1) >= GUTTER_FILL) x0++;
    while (x1 > x0 && colBg(x1 - 1, y0, y1) >= GUTTER_FILL) x1--;
    return { x0, y0, x1, y1 };
  };
  const splits = (r, horiz) => {          // returns content bands separated by gutters
    const a0 = horiz ? r.y0 : r.x0, a1 = horiz ? r.y1 : r.x1, bands = [];
    let start = a0, run = 0;
    for (let a = a0; a < a1; a++) {
      const gut = horiz ? rowBg(a, r.x0, r.x1) >= GUTTER_FILL : colBg(a, r.y0, r.y1) >= GUTTER_FILL;
      if (gut) run++;
      else { if (run >= minGap && a - run > start) { bands.push([start, a - run]); start = a; } run = 0; }
    }
    bands.push([start, a1 - run]);
    return bands.filter(([s, e]) => e - s > 2);
  };
  const rec = (r, depth, horizFirst) => {
    r = trim(r);
    if (r.x1 - r.x0 < 4 || r.y1 - r.y0 < 4) return;
    for (const horiz of horizFirst ? [true, false] : [false, true]) {
      const b = splits(r, horiz);
      if (b.length > 1 && depth < 6) {
        const parts = b.map(([s, e]) => horiz ? { x0: r.x0, x1: r.x1, y0: s, y1: e } : { y0: r.y0, y1: r.y1, x0: s, x1: e });
        if (!horiz && rtl) parts.reverse();
        parts.forEach(p => rec(p, depth + 1, !horiz));
        return;
      }
    }
    out.push(r);
  };
  rec({ x0: 0, y0: 0, x1: W, y1: H }, 0, true);

  const area = W * H;
  let panels = out.filter(r => (r.x1 - r.x0) * (r.y1 - r.y0) > area * 0.015 && (r.x1 - r.x0) > W * 0.06 && (r.y1 - r.y0) > H * 0.03)
    .map(r => ({ x: r.x0 / W, y: r.y0 / H, w: (r.x1 - r.x0) / W, h: (r.y1 - r.y0) / H }));
  if (panels.length < 2 || panels.length > 18) return [];   // whole page
  // pad slightly so borders aren't cut off
  return panels.map(p => { const px = 0.008, py = 0.006; const x = Math.max(0, p.x - px), y = Math.max(0, p.y - py); return { x, y, w: Math.min(1 - x, p.w + 2 * px), h: Math.min(1 - y, p.h + 2 * py) }; });
}
