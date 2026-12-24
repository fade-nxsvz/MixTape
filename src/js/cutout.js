// Background removal editor: an AI cutout to start from, then brushes to fix it.
//   Erase / Restore: a plain soft brush.
//   Smart erase / Smart restore: paint roughly over a part; the brush spreads over pixels with the same
//   colours as the ones under its centre and stops at colour edges, so it follows outlines for you.
// "Keep" flips the result: keep the subject (background transparent) or keep the background.
import { el, icon, toast, mediaUrl, clamp, foldHints } from './util.js';
import { tok, tokA } from './theme.js';

const MAX_SIDE = 4096;
const UNDO_LIMIT = 24;
const prefs = Object.assign({ model: 'toonout', size: 40, hard: 0.6, soft: 1, quality: 'best' }, JSON.parse(localStorage.getItem('mixtape.cutout') || '{}'));
if (!prefs.v2) { prefs.model = 'toonout'; prefs.v2 = 1; } // ToonOut became the default for everyone once
const savePrefs = () => localStorage.setItem('mixtape.cutout', JSON.stringify({ model: prefs.model, size: prefs.size, hard: prefs.hard, soft: prefs.soft, quality: prefs.quality, tol: prefs.tol, v2: 1 }));

// Brush size slider: logarithmic, so the small sizes (where fixing happens) get most of its length.
// Slider 0..1000 maps to 2..400 px.
export const sizeToSlider = (s) => Math.round((Math.log(clamp(s, 2, 400) / 2) / Math.log(200)) * 1000);
export const sliderToSize = (v) => Math.round(2 * 200 ** (clamp(v, 0, 1000) / 1000));

// Grey-level dilation (max over a (2r+1)² square), separable. Grows a selection so it takes the drawn outline around a
// part, which its edge otherwise cuts through, leaving a faint ring behind.
export function growMask(m, W, H, r) {
  if (r <= 0) return m;
  const tmp = new Uint8ClampedArray(W * H); const out = new Uint8ClampedArray(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { let v = 0; for (let k = Math.max(0, x - r); k <= Math.min(W - 1, x + r); k++) v = Math.max(v, m[y * W + k]); tmp[y * W + x] = v; }
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { let v = 0; for (let k = Math.max(0, y - r); k <= Math.min(H - 1, y + r); k++) v = Math.max(v, tmp[k * W + x]); out[y * W + x] = v; }
  return out;
}

// Grow a selection into the dark ink touching its edge, up to reach px: takes a part's drawn outline along, without
// spreading over the paper or a light neighbour (a fingertip touching a ball). px: RGBA picture. With alpha (what the
// cutout shows now, 0..255), it also grows into pixels that are only partly kept: the soft halo the AI leaves around a
// part, which would otherwise stay behind as a faint ring when the part is removed.
export function growIntoInk(sel, px, W, H, reach, alpha = null) {
  const out = sel.slice(); const dist = new Int16Array(W * H).fill(-1); let cur = [];
  const ink = (i) => (alpha && alpha[i] > 0 && alpha[i] < 200) || 0.299 * px[i * 4] + 0.587 * px[i * 4 + 1] + 0.114 * px[i * 4 + 2] < 120;
  for (let i = 0; i < W * H; i++) if (sel[i] >= 128) { dist[i] = 0; const x = i % W; if ((x > 0 && sel[i - 1] < 128) || (x < W - 1 && sel[i + 1] < 128) || (i >= W && sel[i - W] < 128) || (i < W * (H - 1) && sel[i + W] < 128)) cur.push(i); }
  for (let d = 1; d <= reach && cur.length; d++) {
    const next = [];
    for (const i of cur) {
      const x = i % W;
      for (const j of [x > 0 ? i - 1 : -1, x < W - 1 ? i + 1 : -1, i - W, i + W]) {
        if (j < 0 || j >= W * H || dist[j] >= 0 || !ink(j)) continue;
        dist[j] = d; out[j] = 255; next.push(j);
      }
    }
    cur = next;
  }
  return out;
}

// Segment Anything's 256 x 256 logits (over the picture, stretched) to a 0..255 probability grid.
export function samProb(logits) { const o = new Uint8Array(logits.length); for (let i = 0; i < logits.length; i++) o[i] = Math.round(255 / (1 + Math.exp(-logits[i]))); return o; }

// ---------- mask maths (exported for the self-test) ----------
// AI mask (S x S, or sw x sh) to the picture's size, smoothly.
export function upscaleMask(small, S, W, H, sh = S) {
  const a = document.createElement('canvas'); a.width = S; a.height = sh;
  const ai = a.getContext('2d').createImageData(S, sh);
  for (let i = 0; i < S * sh; i++) { const v = small[i]; ai.data[i * 4] = v; ai.data[i * 4 + 1] = v; ai.data[i * 4 + 2] = v; ai.data[i * 4 + 3] = 255; }
  a.getContext('2d').putImageData(ai, 0, 0);
  const b = document.createElement('canvas'); b.width = W; b.height = H;
  const g = b.getContext('2d', { willReadFrequently: true }); g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high';
  g.drawImage(a, 0, 0, W, H);
  const d = g.getImageData(0, 0, W, H).data;
  const m = new Uint8ClampedArray(W * H);
  for (let i = 0; i < m.length; i++) m[i] = d[i * 4];
  return m;
}
// Box blur of a mask, twice (close to a Gaussian). r in pixels.
export function softenMask(m, W, H, r) {
  if (r <= 0) return m;
  const pass = (src) => {
    const tmp = new Float32Array(W * H); const out = new Uint8ClampedArray(W * H);
    const n = 2 * r + 1;
    for (let y = 0; y < H; y++) {
      let s = 0; const o = y * W;
      for (let x = -r; x <= r; x++) s += src[o + clamp(x, 0, W - 1)];
      for (let x = 0; x < W; x++) { tmp[o + x] = s / n; s += src[o + Math.min(W - 1, x + r + 1)] - src[o + Math.max(0, x - r)]; }
    }
    for (let x = 0; x < W; x++) {
      let s = 0;
      for (let y = -r; y <= r; y++) s += tmp[clamp(y, 0, H - 1) * W + x];
      for (let y = 0; y < H; y++) { out[y * W + x] = s / n; s += tmp[Math.min(H - 1, y + r + 1) * W + x] - tmp[Math.max(0, y - r) * W + x]; }
    }
    return out;
  };
  return pass(pass(m));
}

// ---------- refining the AI mask (Best quality) ----------
// The model sees the picture at 320 or 1024 px, so its mask is soft and a little off along edges once scaled up.
// Refining: drop stray specks and pinholes, then a colour guided filter (He, Sun & Tang) pulls the mask's edge onto
// the picture's own edges (ink lines in manga, colour edges in photos). Runs at up to REFINE_SIDE px on the long side.
const REFINE_SIDE = 1400;

// Mean over a (2r+1)² window, edges clamped. Separable running sums: cost does not grow with r.
function boxF(src, W, H, r, out = new Float32Array(W * H)) {
  const tmp = new Float32Array(W * H); const n = 2 * r + 1;
  for (let y = 0; y < H; y++) {
    const o = y * W; let s = 0;
    for (let x = -r; x <= r; x++) s += src[o + clamp(x, 0, W - 1)];
    for (let x = 0; x < W; x++) { tmp[o + x] = s / n; s += src[o + Math.min(W - 1, x + r + 1)] - src[o + Math.max(0, x - r)]; }
  }
  for (let x = 0; x < W; x++) {
    let s = 0;
    for (let y = -r; y <= r; y++) s += tmp[clamp(y, 0, H - 1) * W + x];
    for (let y = 0; y < H; y++) { out[y * W + x] = s / n; s += tmp[Math.min(H - 1, y + r + 1) * W + x] - tmp[Math.max(0, y - r) * W + x]; }
  }
  return out;
}
const mul = (a, b) => { const o = new Float32Array(a.length); for (let i = 0; i < a.length; i++) o[i] = a[i] * b[i]; return o; };

// Colour guided filter. I: [R, G, B] Float32 0..1, p: Float32 0..1 mask. Returns the filtered mask.
export function guidedFilter(I, p, W, H, r, eps) {
  const N = W * H; const [R, G, B] = I;
  const mR = boxF(R, W, H, r); const mG = boxF(G, W, H, r); const mB = boxF(B, W, H, r); const mP = boxF(p, W, H, r);
  const cR = boxF(mul(R, p), W, H, r); const cG = boxF(mul(G, p), W, H, r); const cB = boxF(mul(B, p), W, H, r);
  const rr = boxF(mul(R, R), W, H, r); const rg = boxF(mul(R, G), W, H, r); const rb = boxF(mul(R, B), W, H, r);
  const gg = boxF(mul(G, G), W, H, r); const gb = boxF(mul(G, B), W, H, r); const bb = boxF(mul(B, B), W, H, r);
  for (let i = 0; i < N; i++) {
    const mr = mR[i]; const mg = mG[i]; const mb = mB[i]; const mp = mP[i];
    const vr = cR[i] - mr * mp; const vg = cG[i] - mg * mp; const vb = cB[i] - mb * mp; // covariance of I and p
    const a11 = rr[i] - mr * mr + eps; const a12 = rg[i] - mr * mg; const a13 = rb[i] - mr * mb;
    const a22 = gg[i] - mg * mg + eps; const a23 = gb[i] - mg * mb; const a33 = bb[i] - mb * mb + eps;
    // inverse of the symmetric 3x3 (Sigma + eps U), times the covariance
    const i11 = a22 * a33 - a23 * a23; const i12 = a13 * a23 - a12 * a33; const i13 = a12 * a23 - a13 * a22;
    const i22 = a11 * a33 - a13 * a13; const i23 = a12 * a13 - a11 * a23; const i33 = a11 * a22 - a12 * a12;
    const det = a11 * i11 + a12 * i12 + a13 * i13;
    const ar = (i11 * vr + i12 * vg + i13 * vb) / det; const ag = (i12 * vr + i22 * vg + i23 * vb) / det; const ab = (i13 * vr + i23 * vg + i33 * vb) / det;
    cR[i] = ar; cG[i] = ag; cB[i] = ab; mP[i] = mp - ar * mr - ag * mg - ab * mb;
  }
  const aR = boxF(cR, W, H, r); const aG = boxF(cG, W, H, r); const aB = boxF(cB, W, H, r); const bM = boxF(mP, W, H, r);
  const q = new Float32Array(N);
  for (let i = 0; i < N; i++) q[i] = aR[i] * R[i] + aG[i] * G[i] + aB[i] * B[i] + bM[i];
  return q;
}

// Remove kept specks smaller than minIsland pixels and fill removed pinholes smaller than maxHole (not touching the edge).
export function cleanMask(m, W, H, minIsland, maxHole) {
  const lab = new Int32Array(W * H).fill(-1); const stack = new Int32Array(W * H);
  for (const keepSide of [true, false]) {
    const inSide = (i) => (m[i] >= 128) === keepSide;
    lab.fill(-1);
    for (let s = 0; s < W * H; s++) {
      if (lab[s] >= 0 || !inSide(s)) continue;
      let top = 0; stack[top++] = s; lab[s] = s; const members = []; let edge = false;
      while (top) {
        const i = stack[--top]; members.push(i);
        const x = i % W; const y = (i / W) | 0;
        if (!x || !y || x === W - 1 || y === H - 1) edge = true;
        if (x > 0 && lab[i - 1] < 0 && inSide(i - 1)) { lab[i - 1] = s; stack[top++] = i - 1; }
        if (x < W - 1 && lab[i + 1] < 0 && inSide(i + 1)) { lab[i + 1] = s; stack[top++] = i + 1; }
        if (y > 0 && lab[i - W] < 0 && inSide(i - W)) { lab[i - W] = s; stack[top++] = i - W; }
        if (y < H - 1 && lab[i + W] < 0 && inSide(i + W)) { lab[i + W] = s; stack[top++] = i + W; }
      }
      if (keepSide && members.length < minIsland) for (const i of members) m[i] = 0;
      if (!keepSide && !edge && members.length < maxHole) for (const i of members) m[i] = 255;
    }
  }
  return m;
}

// The AI result (bgRun) refined against the picture. px: RGBA at W x H. Returns the mask at W x H.
export function refineMask(px, W, H, r) {
  const k = Math.min(1, REFINE_SIDE / Math.max(W, H));
  const ww = Math.max(1, Math.round(W * k)); const wh = Math.max(1, Math.round(H * k));
  let wpx = px;
  if (k < 1) {
    const a = document.createElement('canvas'); a.width = W; a.height = H; a.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(px), W, H), 0, 0);
    const b = document.createElement('canvas'); b.width = ww; b.height = wh;
    const g = b.getContext('2d', { willReadFrequently: true }); g.imageSmoothingQuality = 'high'; g.drawImage(a, 0, 0, ww, wh);
    wpx = g.getImageData(0, 0, ww, wh).data;
  }
  const base = upscaleMask(r.mask, r.mw, ww, wh, r.mh);
  cleanMask(base, ww, wh, Math.round(ww * wh * 0.0015), Math.round(ww * wh * 0.0002));
  const N = ww * wh;
  const I = [new Float32Array(N), new Float32Array(N), new Float32Array(N)]; const p = new Float32Array(N);
  for (let i = 0; i < N; i++) { I[0][i] = wpx[i * 4] / 255; I[1][i] = wpx[i * 4 + 1] / 255; I[2][i] = wpx[i * 4 + 2] / 255; p[i] = base[i] / 255; }
  const rad = clamp(Math.round((1.5 * ww) / r.mw), 2, 12); // about the blur the upscale left
  const q = guidedFilter(I, p, ww, wh, rad, 8e-4);
  const out = new Uint8ClampedArray(N);
  for (let i = 0; i < N; i++) out[i] = clamp(((q[i] - 0.5) * 1.25 + 0.5) * 255, 0, 255); // a little firmer edge
  return k < 1 ? upscaleMask(out, ww, W, H, wh) : out;
}

// ---------- Fill tool: a whole region enclosed by lines, in one click ----------
// The picture lightly blurred (radius 2), per channel: screentone dots blend into an even grey, so a fill crosses
// them, while ink lines stay dark and stop it.
export function fillGuide(px, W, H) {
  const ch = [0, 1, 2].map((c) => { const a = new Uint8ClampedArray(W * H); for (let i = 0; i < W * H; i++) a[i] = px[i * 4 + c]; return softenMask(a, W, H, 2); });
  return ch;
}
// Takes screentone dots (small dark spots standing on their own) out of an ink map; lines are long and stay.
// Returns the places of the dots.
export function dropDots(ink, W, H, size = 14) {
  const seen = new Uint8Array(W * H); const q = new Int32Array(W * H); const dots = [];
  for (let s = 0; s < W * H; s++) {
    if (!ink[s] || seen[s]) continue;
    let head = 0; let tail = 0; q[tail++] = s; seen[s] = 1; let x0 = W; let x1 = 0; let y0 = H; let y1 = 0;
    while (head < tail) {
      const i = q[head++]; const x = i % W; const y = (i / W) | 0; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const nx = x + dx; const ny = y + dy; if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue; const j = ny * W + nx; if (ink[j] && !seen[j]) { seen[j] = 1; q[tail++] = j; } }
    }
    if (x1 - x0 < size && y1 - y0 < size) { for (let k = 0; k < tail; k++) ink[q[k]] = 0; dots.push([(x0 + x1) / 2, (y0 + y1) / 2]); }
  }
  return dots;
}
// Ink lines grown by gap px: a wall for the flood, so a fill can't leak through a small break in a drawn outline
// (manga lines often have gaps of a few pixels). The region's own outline is added back afterwards.
export function inkWall(px, W, H, seedLum, gap, seed = null) { // seed: [x, y] of the click; the result's .tone says it is on screentone
  const ink = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) ink[i] = 0.299 * px[i * 4] + 0.587 * px[i * 4 + 1] + 0.114 * px[i * 4 + 2] < seedLum - 50 ? 1 : 0;
  const dots = dropDots(ink, W, H); const tone = !!seed && dots.filter(([x, y]) => Math.hypot(x - seed[0], y - seed[1]) < 40).length >= 6;
  if (gap <= 0) { ink.tone = tone; return ink; }
  const tmp = new Uint8Array(W * H); const out = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) { const o = y * W; let last = -1e9; for (let x = 0; x < W; x++) { if (ink[o + x]) last = x; tmp[o + x] = x - last <= gap ? 1 : 0; } last = 1e9; for (let x = W - 1; x >= 0; x--) { if (ink[o + x]) last = x; if (last - x <= gap) tmp[o + x] = 1; } }
  for (let x = 0; x < W; x++) { let last = -1e9; for (let y = 0; y < H; y++) { if (tmp[y * W + x]) last = y; out[y * W + x] = y - last <= gap ? 1 : 0; } last = 1e9; for (let y = H - 1; y >= 0; y--) { if (tmp[y * W + x]) last = y; if (last - y <= gap) out[y * W + x] = 1; } }
  out.tone = tone;
  return out;
}
// Flood from (x, y) over colours within tol of the clicked one (on the blurred guide), walled off by the ink lines
// grown by gap px, then grow into the dark line pixels touching the region (up to 10 px), so its outline comes along.
// Writes target into mask; returns the count.
export function fillRegion(px, guide, mask, W, H, x, y, tol, target, wallGap = 5) {
  x = clamp(Math.round(x), 0, W - 1); y = clamp(Math.round(y), 0, H - 1);
  const s = y * W + x;
  // on screentone the paper between the dots is the reference for what counts as ink, or a click on a dot would find none
  let paper = 0; for (let dy = -6; dy <= 6; dy++) for (let dx = -6; dx <= 6; dx++) { const j = clamp(y + dy, 0, H - 1) * W + clamp(x + dx, 0, W - 1); paper = Math.max(paper, 0.299 * px[j * 4] + 0.587 * px[j * 4 + 1] + 0.114 * px[j * 4 + 2]); }
  let wall = inkWall(px, W, H, paper, wallGap, [x, y]); const tone = wall.tone;
  if (!tone) wall = inkWall(px, W, H, 0.299 * guide[0][s] + 0.587 * guide[1][s] + 0.114 * guide[2][s], wallGap);
  // and the dots are blurred away entirely, not just softened
  const [R, G, B] = tone ? guide.map((c) => softenMask(c, W, H, 7)) : guide;
  const sr = R[s]; const sg = G[s]; const sb = B[s]; const t2 = tol * tol;
  const inReg = new Uint8Array(W * H); const q = new Int32Array(W * H);
  let head = 0; let tail = 0; q[tail++] = s; inReg[s] = 1;
  const ok = (j) => { if (wall[j]) return false; const dr = R[j] - sr; const dg = G[j] - sg; const db = B[j] - sb; return dr * dr + dg * dg + db * db <= t2; };
  while (head < tail) {
    const i = q[head++]; const ix = i % W;
    for (const j of [ix > 0 ? i - 1 : -1, ix < W - 1 ? i + 1 : -1, i - W, i + W]) {
      if (j < 0 || j >= W * H || inReg[j] || !ok(j)) continue;
      inReg[j] = 1; q[tail++] = j;
    }
  }
  // the outline: dark pixels (in the sharp picture) connected to the region, out to 10 px
  const lum = (j) => 0.299 * px[j * 4] + 0.587 * px[j * 4 + 1] + 0.114 * px[j * 4 + 2];
  const seedLum = 0.299 * sr + 0.587 * sg + 0.114 * sb;
  const ink = (j) => lum(j) < (tone ? paper : seedLum) - 50; // clearly darker than the clicked colour: the line and its soft edge
  // The blurred fill stops a pixel or two short of a line. First bridge that gap (pixels like the clicked colour in
  // the sharp picture, up to 4 px), then follow the ink; once a path is on ink it stays on ink, so it can't cross
  // the line into the paper on the other side.
  const similar = (j) => { if (tone) return !ink(j); const dr = px[j * 4] - sr; const dg = px[j * 4 + 1] - sg; const db = px[j * 4 + 2] - sb; return dr * dr + dg * dg + db * db <= t2; };
  // the bridge has to cross the wall too (it stops the flood wallGap px short of the line)
  const bridge = Math.max(4, wallGap + 2);
  let gap = []; let line = [];
  for (let k = 0; k < tail; k++) gap.push(q[k]);
  for (let step = 0; step < bridge + 8 && (gap.length || line.length); step++) {
    const nGap = []; const nLine = [];
    const visit = (i, onInk) => {
      const ix = i % W;
      for (const j of [ix > 0 ? i - 1 : -1, ix < W - 1 ? i + 1 : -1, i - W, i + W]) {
        if (j < 0 || j >= W * H || inReg[j]) continue;
        if (ink(j)) { inReg[j] = 2; nLine.push(j); } else if (!onInk && step < bridge && similar(j)) { inReg[j] = 2; nGap.push(j); }
      }
    };
    for (const i of gap) visit(i, false);
    for (const i of line) visit(i, true);
    gap = nGap; line = nLine;
  }
  let n = 0;
  for (let i = 0; i < W * H; i++) if (inReg[i]) { mask[i] = target; n++; }
  return n;
}

// Smart brush. px: RGBA picture, mask: current subject mask, pts: stroke [[x,y],...] in picture pixels,
// r: brush radius, target: 0 or 255. Returns the dirty box [x0,y0,x1,y1] and writes into mask.
export function smartStroke(px, mask, W, H, pts, r, target, base = mask.slice()) {
  const R = Math.max(4, Math.round(r * 2.2)); // how far the brush may spread
  const core = Math.max(1.5, r * 0.55);
  let x0 = W; let y0 = H; let x1 = 0; let y1 = 0;
  pts.forEach(([x, y]) => { x0 = Math.min(x0, x - R); y0 = Math.min(y0, y - R); x1 = Math.max(x1, x + R); y1 = Math.max(y1, y + R); });
  x0 = clamp(Math.floor(x0), 0, W - 1); y0 = clamp(Math.floor(y0), 0, H - 1); x1 = clamp(Math.ceil(x1), 0, W - 1); y1 = clamp(Math.ceil(y1), 0, H - 1);
  const bw = x1 - x0 + 1; const bh = y1 - y0 + 1; const N = bw * bh;
  // band (reach of the brush) and seeds (under the brush centre), stamped along the stroke
  const band = new Uint8Array(N); const seed = new Uint8Array(N);
  const stamp = (cx, cy, rad, arr) => {
    const rr = rad * rad;
    for (let y = Math.max(y0, Math.floor(cy - rad)); y <= Math.min(y1, Math.ceil(cy + rad)); y++)
      for (let x = Math.max(x0, Math.floor(cx - rad)); x <= Math.min(x1, Math.ceil(cx + rad)); x++)
        if ((x - cx) ** 2 + (y - cy) ** 2 <= rr) arr[(y - y0) * bw + (x - x0)] = 1;
  };
  const walk = (fn) => {
    for (let i = 0; i < pts.length; i++) {
      const [ax, ay] = pts[Math.max(0, i - 1)]; const [bx, by] = pts[i];
      const steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / Math.max(1, core * 0.5)));
      for (let s = 1; s <= steps; s++) fn(ax + ((bx - ax) * s) / steps, ay + ((by - ay) * s) / steps);
    }
  };
  walk((x, y) => { stamp(x, y, R, band); stamp(x, y, core, seed); });
  // colours under the brush centre: a few clusters (k-means, 3 centres)
  const cols = [];
  for (let i = 0; i < N; i++) if (seed[i]) { const x = x0 + (i % bw); const y = y0 + Math.floor(i / bw); const p = (y * W + x) * 4; cols.push([px[p], px[p + 1], px[p + 2]]); }
  if (!cols.length) return [x0, y0, x1, y1];
  const K = Math.min(3, cols.length);
  let cen = Array.from({ length: K }, (_, k) => cols[Math.floor(((k + 0.5) * cols.length) / K)].slice());
  const near = (c) => { let best = 1e9; let bi = 0; cen.forEach((m, k) => { const d = (c[0] - m[0]) ** 2 + (c[1] - m[1]) ** 2 + (c[2] - m[2]) ** 2; if (d < best) { best = d; bi = k; } }); return [Math.sqrt(best), bi]; };
  const step = Math.max(1, Math.floor(cols.length / 4000));
  for (let it = 0; it < 6; it++) {
    const acc = cen.map(() => [0, 0, 0, 0]);
    for (let i = 0; i < cols.length; i += step) { const [, k] = near(cols[i]); const a = acc[k]; a[0] += cols[i][0]; a[1] += cols[i][1]; a[2] += cols[i][2]; a[3]++; }
    cen = cen.map((m, k) => (acc[k][3] ? [acc[k][0] / acc[k][3], acc[k][1] / acc[k][3], acc[k][2] / acc[k][3]] : m));
  }
  let spread = 0; let cnt = 0;
  for (let i = 0; i < cols.length; i += step) { spread += near(cols[i])[0]; cnt++; }
  const tol = clamp((spread / Math.max(1, cnt)) * 2.2, 14, 70);
  // grow from the seeds: cheap over similar colours, expensive across different ones (Dijkstra)
  // Float64: with Float32 the stored distance rounds, `nd < dist[j]` can pass again for the same value,
  // and the queue fills with copies of the same pixels until memory runs out.
  const dist = new Float64Array(N).fill(Infinity);
  const heap = []; // [d, i]
  const push = (d, i) => { heap.push([d, i]); let c = heap.length - 1; while (c > 0) { const p = (c - 1) >> 1; if (heap[p][0] <= heap[c][0]) break; [heap[p], heap[c]] = [heap[c], heap[p]]; c = p; } };
  const pop = () => { const top = heap[0]; const last = heap.pop(); if (heap.length) { heap[0] = last; let c = 0; for (;;) { const l = 2 * c + 1; const r2 = l + 1; let m = c; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r2 < heap.length && heap[r2][0] < heap[m][0]) m = r2; if (m === c) break; [heap[m], heap[c]] = [heap[c], heap[m]]; c = m; } } return top; };
  const costAt = (i) => { const x = x0 + (i % bw); const y = y0 + Math.floor(i / bw); const p = (y * W + x) * 4; const d = near([px[p], px[p + 1], px[p + 2]])[0]; return 1 + Math.max(0, d - tol) * 1.5; };
  for (let i = 0; i < N; i++) if (seed[i]) { dist[i] = 0; push(0, i); }
  const limit = R * 1.15;
  while (heap.length) {
    const [d, i] = pop();
    if (d !== dist[i] || d > limit + 30) continue;
    const x = i % bw; const y = (i / bw) | 0;
    const nb = [x > 0 ? i - 1 : -1, x < bw - 1 ? i + 1 : -1, y > 0 ? i - bw : -1, y < bh - 1 ? i + bw : -1];
    for (const j of nb) {
      if (j < 0 || !band[j]) continue;
      const nd = d + costAt(j);
      if (nd < dist[j]) { dist[j] = nd; push(nd, j); }
    }
  }
  // soft result: full strength well inside the reach, fading out at its edge
  const feather = Math.max(3, R * 0.25);
  for (let i = 0; i < N; i++) {
    if (!band[i] || dist[i] === Infinity) continue;
    const a = seed[i] ? 1 : clamp((limit - dist[i]) / feather, 0, 1);
    if (a <= 0) continue;
    const gi = (y0 + Math.floor(i / bw)) * W + x0 + (i % bw);
    const v = base[gi] + (target - base[gi]) * a;
    mask[gi] = target === 0 ? Math.min(mask[gi], v) : Math.max(mask[gi], v);
  }
  return [x0, y0, x1, y1];
}

// ---------- cut-out without the editor ----------
// The saved model and quality on one picture. Returns PNG bytes (subject on transparency), or null when the
// editor was opened for a model download and then closed without saving.
export async function autoCutout(path) {
  const st = await window.api.bgStatus();
  const m = st.models.find((x) => x.id === prefs.model) || st.models[0];
  if (!m.installed) {
    toast('Download the cut-out model, press Auto cutout, then save.', 'warn', 8000);
    return new Promise((resolve) => {
      openCutout({ path, name: path.split(/[\\/]/).pop(), saveLabel: 'Save and use here', onClose: () => resolve(null),
        onSaved: async (f) => resolve(new Uint8Array(await (await fetch(mediaUrl(f))).arrayBuffer())) }).then((h) => { if (!h) resolve(null); });
    });
  }
  const img = new Image(); img.crossOrigin = 'anonymous'; img.src = mediaUrl(path); await img.decode();
  const k = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
  const W = Math.round(img.naturalWidth * k); const H = Math.round(img.naturalHeight * k);
  const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  const g = cv.getContext('2d', { willReadFrequently: true }); g.drawImage(img, 0, 0, W, H);
  const data = g.getImageData(0, 0, W, H);
  const best = prefs.quality !== 'fast';
  const r = await window.api.bgRun(m.id, path, best ? 'best' : 'fast');
  const mask = softenMask(best ? refineMask(data.data, W, H, r) : upscaleMask(r.mask, r.mw, W, H, r.mh), W, H, prefs.soft);
  for (let i = 0; i < W * H; i++) data.data[i * 4 + 3] = Math.min(data.data[i * 4 + 3], mask[i]);
  g.putImageData(data, 0, 0);
  return new Uint8Array(await (await new Promise((res) => cv.toBlob(res, 'image/png'))).arrayBuffer());
}

// ---------- editor ----------
// opts: { path, name, onSaved(file), onClose() (closed without saving), saveLabel,
// takeSelection: saving with a Click select selection that wasn't used yet saves that part }
export async function openCutout(opts) {
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.src = mediaUrl(opts.path);
  try { await img.decode(); } catch { toast('Could not open that picture', 'error'); return null; }
  const k = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
  const W = Math.round(img.naturalWidth * k); const H = Math.round(img.naturalHeight * k);
  const srcCv = document.createElement('canvas'); srcCv.width = W; srcCv.height = H;
  const sg = srcCv.getContext('2d', { willReadFrequently: true }); sg.drawImage(img, 0, 0, W, H);
  const px = sg.getImageData(0, 0, W, H).data;
  let mask = new Uint8ClampedArray(W * H).fill(255); // 255 = subject (kept when Keep = Subject)
  let shown = mask; // mask after edge smoothing
  let keep = 'subject'; let view = 'cutout';
  let tool = 'smartErase';
  // Click select: pts [{ u, v, label }] (0..1 picture coords), box { u0, v0, u1, v1 }, mask (W x H, 0..255) once worked out
  const sel = { pts: [], box: null, mask: null, used: false, cv: null, drag: null, busy: false, seq: 0 };
  let spaceDown = false;
  const undo = []; const redo = [];
  const comp = document.createElement('canvas'); comp.width = W; comp.height = H;
  const cg = comp.getContext('2d');
  const compData = cg.createImageData(W, H);
  compData.data.set(px);

  // UI
  const cv = el('canvas', { class: 'cut-canvas' });
  const stage = el('div', { class: 'cut-stage' }, cv);
  const status = el('div', { class: 'muted small cut-status' }, 'Start with Auto cutout, or paint with the brushes.');
  const bgSt = await window.api.bgStatus();
  const modelSel = el('select', {}, ...bgSt.models.map((m) => el('option', { value: m.id }, `${m.label} · ${m.sizeMB} MB${m.installed ? '' : ' (download)'}`)));
  modelSel.value = bgSt.models.some((m) => m.id === prefs.model) ? prefs.model : bgSt.models[0].id;
  const autoBtn = el('button', { class: 'btn accent block' }, icon('sparkle', 15), 'Auto cutout');
  const dlRow = el('div', { class: 'cut-dl' });
  const seg = (items, get, set) => { const s = el('div', { class: 'seg' }); const draw = () => { s.innerHTML = ''; items.forEach(([v, l, tip]) => s.append(el('button', { class: get() === v ? 'active' : '', title: tip || '', onclick: () => { set(v); draw(); } }, l))); }; draw(); s.redraw = draw; return s; };
  const qualitySeg = seg([['best', 'Best (slower)', 'Four passes averaged, then the edges are snapped to the picture\'s own lines and colour edges, and stray specks and pinholes removed. Takes several times longer, needs less fixing.'], ['fast', 'Fast', 'One pass, edges scaled up as they come']], () => prefs.quality, (v) => { prefs.quality = v; savePrefs(); });
  const keepSeg = seg([['subject', 'Subject', 'Keep the subject, remove the background'], ['background', 'Background', 'Keep the background, remove the subject']], () => keep, (v) => { keep = v; refreshAll(); });
  const viewSeg = seg([['cutout', 'Cutout'], ['overlay', 'Red overlay', 'Removed parts show in red over the picture'], ['original', 'Original']], () => view, (v) => { view = v; refreshAll(); });
  const toolBtns = el('div', { class: 'cut-tools' });
  const TOOLS = [['select', 'Click select', 'Click a part to select it (AI). Alt+click a part to leave it out, or drag a box around a part. Then keep it, remove it, or make it its own picture.'],
    ['smartErase', 'Smart erase', 'Paint over what to remove; the brush follows colour edges'], ['smartRestore', 'Smart restore', 'Paint over what to bring back; the brush follows colour edges'], ['erase', 'Erase', 'Plain brush that removes'], ['restore', 'Restore', 'Plain brush that brings back'],
    ['fillRemove', 'Fill: remove', 'Click a region to remove all of it, up to the lines around it (screentone counts as one tone)'], ['fillKeep', 'Fill: keep', 'Click a region to keep all of it, with its outline: for a part the AI missed']];
  const showRows = () => {
    hardRow.style.display = tool === 'erase' || tool === 'restore' ? '' : 'none'; tolRow.style.display = tool.startsWith('fill') ? '' : 'none';
    sizeRow.style.display = tool.startsWith('fill') || tool === 'select' ? 'none' : ''; selBox.style.display = tool === 'select' ? '' : 'none';
    if (tool === 'select') drawSelDl();
  };
  const setTool = (v) => { tool = v; drawTools(); showRows(); drawView(); };
  const drawTools = () => { toolBtns.innerHTML = ''; TOOLS.forEach(([v, l, tip]) => toolBtns.append(el('button', { class: `chip ${tool === v ? 'active' : ''}`, title: tip, onclick: () => setTool(v) }, l))); };
  const range = (min, max, step, val, on) => { const r = el('input', { type: 'range', min, max, step, value: val }); r.addEventListener('input', () => on(Number(r.value))); return r; };
  const sizeLab = el('span', { class: 'muted small' }, `${prefs.size}px`);
  const sizeIn = range(0, 1000, 1, sizeToSlider(prefs.size), (v) => { prefs.size = sliderToSize(v); sizeLab.textContent = `${prefs.size}px`; savePrefs(); drawView(); });
  const setSize = (s) => { prefs.size = clamp(Math.round(s), 2, 400); sizeIn.value = sizeToSlider(prefs.size); sizeLab.textContent = `${prefs.size}px`; savePrefs(); drawView(); };
  // Click select (Segment Anything): points and an optional box; the selection is refined against the picture
  const selDl = el('div', { class: 'cut-dl' });
  const selInfo = el('div', { class: 'muted small' }, 'Click a part of the picture.');
  const selAct = (label, tip, fn) => el('button', { class: 'btn small', title: tip, onclick: () => fn() }, label);
  const keepSelBtn = selAct('Keep only this', 'Remove everything except the selection', () => applySel('keep'));
  const removeSelBtn = selAct('Remove this', 'Remove the selection', () => applySel('remove'));
  const layerSelBtn = el('button', { class: 'btn small accent', title: 'Save the selected part (as it shows now) as its own picture in Media, so it can be animated on its own. The editor stays open.', onclick: () => makeLayer() }, icon('layers', 14), 'Make layer from it');
  const clearSelBtn = selAct('Clear', 'Forget the clicks (Backspace removes the last one)', () => { sel.pts = []; sel.box = null; sel.mask = null; selShow(); });
  const selBox = el('div', { class: 'cut-sel' }, selDl, selInfo, el('div', { class: 'field-row' }, keepSelBtn, removeSelBtn), el('div', { class: 'field-row' }, layerSelBtn, clearSelBtn));
  const hardLab = el('span', { class: 'muted small' }, `${Math.round(prefs.hard * 100)}%`);
  const hardRow = el('div', { class: 'cut-row' }, el('label', {}, 'Hardness'), range(0, 1, 0.05, prefs.hard, (v) => { prefs.hard = v; hardLab.textContent = `${Math.round(v * 100)}%`; savePrefs(); }), hardLab);
  const softLab = el('span', { class: 'muted small' }, `${prefs.soft}px`);
  const softIn = range(0, 12, 1, prefs.soft, (v) => { prefs.soft = v; softLab.textContent = `${v}px`; savePrefs(); });
  softIn.addEventListener('change', () => refreshAll());
  const undoBtn = el('button', { class: 'btn small', title: 'Undo (Ctrl+Z)', onclick: () => doUndo() }, 'Undo');
  const redoBtn = el('button', { class: 'btn small', title: 'Redo (Ctrl+Y)', onclick: () => doRedo() }, 'Redo');
  const resetBtn = el('button', { class: 'btn small', title: 'Keep the whole picture again', onclick: () => { pushUndo(); mask.fill(255); refreshAll(); } }, 'Reset');
  const saveBtn = el('button', { class: 'btn accent' }, icon('check', 15), opts.saveLabel || 'Save cutout');
  const cancelBtn = el('button', { class: 'btn' }, 'Cancel');
  const tolLab = el('span', { class: 'muted small' }, `${prefs.tol || 36}`);
  const tolRow = el('div', { class: 'cut-row' }, el('label', { title: 'How different a colour may be and still be filled' }, 'Tolerance'), range(4, 120, 1, prefs.tol || 36, (v) => { prefs.tol = v; tolLab.textContent = `${v}`; savePrefs(); }), tolLab);
  const sizeRow = el('div', { class: 'cut-row' }, el('label', {}, 'Size'), sizeIn, sizeLab);
  let guide = null; // blurred picture for the fill tool, made on first use

  const side = el('div', { class: 'cut-side' },
    el('div', { class: 'sect-title' }, 'AI cutout'), modelSel, dlRow, el('div', { class: 'cut-row' }, el('label', {}, 'Quality'), qualitySeg), autoBtn,
    el('div', { class: 'sect-title' }, 'Keep'), keepSeg,
    el('div', { class: 'sect-title' }, 'Tools'), toolBtns,
    selBox, sizeRow, hardRow, tolRow,
    el('div', { class: 'cut-row' }, el('label', {}, 'Smooth edges'), softIn, softLab),
    el('div', { class: 'field-row' }, undoBtn, redoBtn, resetBtn),
    el('div', { class: 'sect-title' }, 'View'), viewSeg,
    el('div', { class: 'hint' }, 'Click select: click a part (the ball, a person) to select it; Alt+click leaves a part out. Smart brushes: paint roughly over a part; the brush stops at edges. Fill: click a region enclosed by lines to keep or remove all of it. Wheel to zoom, Space+drag or right-drag to move around, [ and ] change the brush size.'),
    status);
  foldHints(side, side.querySelectorAll(':scope > .sect-title')[2]); // the how-to goes on the Tools title
  const modal = el('div', { class: 'modal cut-modal' },
    el('div', { class: 'modal-head' }, el('span', { style: { display: 'flex', alignItems: 'center', gap: '8px' } }, icon('mask', 16), `Remove background · ${opts.name || ''}`), el('button', { class: 'icon-btn', onclick: () => { close(); if (opts.onClose) opts.onClose(); } }, icon('x', 16))),
    el('div', { class: 'cut-body' }, side, stage),
    el('div', { class: 'modal-foot' }, el('span', { class: 'muted small', style: { marginRight: 'auto' } }, `${W} × ${H}${k < 1 ? ` (scaled from ${img.naturalWidth} × ${img.naturalHeight})` : ''}`), cancelBtn, saveBtn));
  const back = el('div', { class: 'modal-back' }, modal);
  document.getElementById('modal-root').appendChild(back);

  // model download row
  const drawDl = async () => {
    dlRow.innerHTML = '';
    const st = await window.api.bgStatus();
    if (!st.runtime) { dlRow.append(el('div', { class: 'hint warn' }, `The AI runtime did not load. The brushes still work. ${st.runtimeError || ''}`)); autoBtn.disabled = true; return; }
    const m = st.models.find((x) => x.id === modelSel.value);
    autoBtn.disabled = !m.installed;
    if (m.installed) return;
    const bar = el('div'); const prog = el('div', { class: 'progress hidden' }, bar);
    const dl = el('button', { class: 'btn small accent' }, `Download ${m.sizeMB} MB`);
    dl.onclick = async () => {
      dl.disabled = true; prog.classList.remove('hidden');
      const off = window.api.onEngineProgress((name, p) => { if (name === `bg-${m.id}`) bar.style.width = `${(p.pct * 100).toFixed(1)}%`; });
      try { await window.api.bgInstall(m.id); toast('Model downloaded', 'ok'); [...modelSel.options].forEach((o) => { if (o.value === m.id) o.textContent = o.textContent.replace(' (download)', ''); }); }
      catch (e) { toast(`Download failed: ${e.message || e}`, 'error', 7000); }
      finally { off(); drawDl(); }
    };
    dlRow.append(el('div', { class: 'muted small' }, `This model is not downloaded yet (from ${m.src}).`), dl, prog);
  };
  modelSel.addEventListener('change', () => { prefs.model = modelSel.value; savePrefs(); drawDl(); window.api.bgWarm(modelSel.value).catch(() => {}); });
  drawDl();
  drawTools(); showRows();
  // load the models in the background now, so the first Auto cutout or click doesn't wait for them
  window.api.bgWarm(modelSel.value).catch(() => {});
  if (bgSt.sam && bgSt.sam.installed) window.api.bgWarm('sam').catch(() => {});

  // Click select's model row: a download button until Segment Anything is there
  async function drawSelDl() {
    selDl.innerHTML = '';
    const st = await window.api.bgStatus();
    const ready = st.runtime && st.sam && st.sam.installed;
    [keepSelBtn, removeSelBtn, layerSelBtn, clearSelBtn].forEach((b) => { b.disabled = !ready || !sel.mask; });
    clearSelBtn.disabled = !sel.pts.length && !sel.box;
    if (ready || !st.runtime) return;
    const bar = el('div'); const prog = el('div', { class: 'progress hidden' }, bar);
    const dl = el('button', { class: 'btn small accent' }, `Download ${st.sam.sizeMB} MB`);
    dl.onclick = async () => {
      dl.disabled = true; prog.classList.remove('hidden');
      const off = window.api.onEngineProgress((name, p) => { if (name === 'bg-sam') bar.style.width = `${(p.pct * 100).toFixed(1)}%`; });
      try { await window.api.samInstall(); toast('Click select is ready', 'ok'); window.api.bgWarm('sam').catch(() => {}); }
      catch (e) { toast(`Download failed: ${e.message || e}`, 'error', 7000); }
      finally { off(); drawSelDl(); }
    };
    selDl.append(el('div', { class: 'muted small' }, `Click select needs ${st.sam.label}, not downloaded yet (from ${st.sam.src}).`), dl, prog);
  }

  // ---------- drawing ----------
  let zoom = 1; let panX = 0; let panY = 0; let cursor = null;
  const fit = () => {
    const r = stage.getBoundingClientRect();
    cv.width = Math.max(10, Math.round(r.width * devicePixelRatio)); cv.height = Math.max(10, Math.round(r.height * devicePixelRatio));
    cv.style.width = `${r.width}px`; cv.style.height = `${r.height}px`;
    zoom = Math.min(cv.width / W, cv.height / H) * 0.95; panX = (cv.width - W * zoom) / 2; panY = (cv.height - H * zoom) / 2;
  };
  const outA = (v) => (keep === 'subject' ? v : 255 - v);
  function writeComp(x0 = 0, y0 = 0, x1 = W - 1, y1 = H - 1) {
    const d = compData.data;
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const i = y * W + x; const a = outA(shown[i]); const p = i * 4;
      if (view === 'cutout') { d[p] = px[p]; d[p + 1] = px[p + 1]; d[p + 2] = px[p + 2]; d[p + 3] = a; }
      else if (view === 'overlay') { const t = (255 - a) / 255 * 0.6; d[p] = px[p] * (1 - t) + 255 * t; d[p + 1] = px[p + 1] * (1 - t); d[p + 2] = px[p + 2] * (1 - t); d[p + 3] = 255; }
      else { d[p] = px[p]; d[p + 1] = px[p + 1]; d[p + 2] = px[p + 2]; d[p + 3] = 255; }
    }
    cg.putImageData(compData, 0, 0, x0, y0, x1 - x0 + 1, y1 - y0 + 1);
  }
  let checker = null;
  function drawView() {
    const g = cv.getContext('2d');
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.fillStyle = tok('--stage-bg'); g.fillRect(0, 0, cv.width, cv.height);
    if (!checker) { const c = document.createElement('canvas'); c.width = c.height = 16; const cc = c.getContext('2d'); cc.fillStyle = tok('--checker-b'); cc.fillRect(0, 0, 16, 16); cc.fillStyle = tok('--checker-a'); cc.fillRect(0, 0, 8, 8); cc.fillRect(8, 8, 8, 8); checker = g.createPattern(c, 'repeat'); }
    g.fillStyle = checker; g.fillRect(panX, panY, W * zoom, H * zoom);
    g.imageSmoothingEnabled = zoom < 2;
    g.drawImage(comp, panX, panY, W * zoom, H * zoom);
    if (tool === 'select') {
      if (sel.mask && sel.cv) g.drawImage(sel.cv, panX, panY, W * zoom, H * zoom);
      const b = sel.drag && sel.drag.box ? sel.drag.box : sel.box;
      if (b) { g.setLineDash([6, 4]); g.strokeStyle = tok('--accent'); g.lineWidth = 1.5; g.strokeRect(panX + Math.min(b.u0, b.u1) * W * zoom, panY + Math.min(b.v0, b.v1) * H * zoom, Math.abs(b.u1 - b.u0) * W * zoom, Math.abs(b.v1 - b.v0) * H * zoom); g.setLineDash([]); }
      for (const p of sel.pts) {
        const x = panX + p.u * W * zoom; const y = panY + p.v * H * zoom;
        g.fillStyle = p.label ? tok('--ok') : tok('--danger'); g.strokeStyle = tok('--handle'); g.lineWidth = 2;
        g.beginPath(); g.arc(x, y, 7, 0, Math.PI * 2); g.fill(); g.stroke();
        g.strokeStyle = tok('--handle'); g.beginPath(); g.moveTo(x - 3.5, y); g.lineTo(x + 3.5, y); if (p.label) { g.moveTo(x, y - 3.5); g.lineTo(x, y + 3.5); } g.stroke();
      }
    }
    if (stroke && stroke.smart && stroke.pts.length) {
      g.strokeStyle = stroke.target === 0 ? tokA('--danger', 0.55) : tokA('--ok', 0.55); g.lineCap = 'round'; g.lineJoin = 'round'; g.lineWidth = prefs.size * 2 * zoom;
      g.beginPath(); stroke.pts.forEach(([x, y], i) => (i ? g.lineTo(panX + x * zoom, panY + y * zoom) : g.moveTo(panX + x * zoom, panY + y * zoom))); g.stroke();
    }
    // Fill and Select have no brush ring, so show a crosshair; brushes keep the hidden cursor plus ring.
    const pointTool = tool.startsWith('fill') || tool === 'select';
    if (!spaceDown && cv.style.cursor !== 'grabbing') cv.style.cursor = pointTool ? 'crosshair' : '';
    if (cursor && !pointTool && !spaceDown) { g.strokeStyle = tok('--handle'); g.lineWidth = 1.5; g.beginPath(); g.arc(cursor[0], cursor[1], prefs.size * zoom, 0, Math.PI * 2); g.stroke(); g.strokeStyle = tok('--gizmo-edge'); g.lineWidth = 0.75; g.stroke(); }
  }
  function refreshAll() { shown = softenMask(mask, W, H, prefs.soft); writeComp(); drawView(); }
  const toImg = (e) => { const r = cv.getBoundingClientRect(); const sx = (e.clientX - r.left) * devicePixelRatio; const sy = (e.clientY - r.top) * devicePixelRatio; return [(sx - panX) / zoom, (sy - panY) / zoom, sx, sy]; };

  // ---------- undo ----------
  const pushUndo = () => { undo.push(mask.slice()); if (undo.length > UNDO_LIMIT) undo.shift(); redo.length = 0; };
  const doUndo = () => { if (!undo.length) return; redo.push(mask); mask = undo.pop(); refreshAll(); };
  const doRedo = () => { if (!redo.length) return; undo.push(mask); mask = redo.pop(); refreshAll(); };

  // ---------- fill ----------
  function doFill(x, y, keepIt) {
    if (x < 0 || y < 0 || x >= W || y >= H) return 0;
    pushUndo();
    const t0 = performance.now();
    if (!guide) guide = fillGuide(px, W, H);
    // "keep" means bring it into what is shown; with Keep = Background that is the other side of the subject mask
    const target = (keep === 'subject') === keepIt ? 255 : 0;
    const n = fillRegion(px, guide, mask, W, H, x, y, prefs.tol || 36, target);
    status.textContent = `Fill: ${keepIt ? 'kept' : 'removed'} ${Math.round((n / (W * H)) * 100)}% of the picture · ${Math.round(performance.now() - t0)} ms`;
    refreshAll();
    return n;
  }

  // ---------- click select ----------
  // The selection drawn over the picture: tinted inside, dimmed outside, a solid line along its edge.
  function selShow() {
    if (sel.mask) {
      if (!sel.cv) { sel.cv = document.createElement('canvas'); sel.cv.width = W; sel.cv.height = H; }
      const g = sel.cv.getContext('2d'); const id = g.createImageData(W, H); const d = id.data; const m = sel.mask;
      for (let i = 0; i < W * H; i++) {
        const a = m[i]; const p = i * 4; const x = i % W;
        const inside = a >= 128;
        const edge = inside && ((x > 0 && m[i - 1] < 128) || (x < W - 1 && m[i + 1] < 128) || (i >= W && m[i - W] < 128) || (i < W * (H - 1) && m[i + W] < 128));
        if (edge) { d[p] = 56; d[p + 1] = 214; d[p + 2] = 214; d[p + 3] = 255; }
        else if (inside) { d[p] = 56; d[p + 1] = 214; d[p + 2] = 214; d[p + 3] = (a / 255) * 70; }
        else { d[p] = 0; d[p + 1] = 0; d[p + 2] = 0; d[p + 3] = (1 - a / 255) * 110; }
      }
      g.putImageData(id, 0, 0);
    }
    const has = !!sel.mask && !sel.busy;
    [keepSelBtn, removeSelBtn, layerSelBtn].forEach((b) => { b.disabled = !has; });
    clearSelBtn.disabled = !sel.pts.length && !sel.box;
    if (!sel.pts.length && !sel.box) selInfo.textContent = 'Click a part of the picture. Alt+click leaves a part out; drag to draw a box.';
    drawView();
  }
  async function runSel() {
    const my = ++sel.seq;
    if (!sel.pts.length && !sel.box) { sel.mask = null; selShow(); return null; }
    sel.busy = true; selInfo.textContent = 'Selecting…'; selShow();
    try {
      const t0 = performance.now();
      const enc = await window.api.samEncode(opts.path, opts.path);
      const r = await window.api.samDecode(opts.path, sel.pts, sel.box);
      if (my !== sel.seq) return null; // a newer click is on its way
      const side = Math.max(W, H);
      const grown = growMask(refineMask(px, W, H, { mask: samProb(r.logits), mw: r.mw, mh: r.mh }), W, H, Math.max(1, Math.round(side / 600)));
      const shownA = new Uint8ClampedArray(W * H); for (let i = 0; i < W * H; i++) shownA[i] = outA(mask[i]);
      // a firm edge (in or out, then 1 px of smoothing): a soft selection edge would take pixels only part way out on
      // Remove, leaving a faint ring around the part
      const firm = growIntoInk(grown, px, W, H, Math.max(4, Math.round(side / 120)), shownA);
      for (let i = 0; i < firm.length; i++) firm[i] = firm[i] >= 128 ? 255 : 0;
      sel.mask = softenMask(firm, W, H, 1); sel.used = false;
      let n = 0; for (let i = 0; i < W * H; i += 4) if (sel.mask[i] >= 128) n++;
      const parts = [`${sel.pts.filter((p) => p.label).length} in`, sel.pts.some((p) => !p.label) ? `${sel.pts.filter((p) => !p.label).length} out` : '', sel.box ? 'box' : ''].filter(Boolean).join(', ');
      selInfo.textContent = `Selected ${Math.round((n * 400) / (W * H))}% of the picture (${parts}) · ${((performance.now() - t0) / 1000).toFixed(1)} s${enc.ms ? ' (first click reads the picture)' : ''}. Click more to add, Alt+click to take away.`;
      return r;
    } catch (e) {
      selInfo.textContent = '';
      toast(`Click select failed: ${String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')}`, 'error', 8000);
      return null;
    } finally { if (my === sel.seq) { sel.busy = false; selShow(); } }
  }
  const clearSel = () => { sel.pts = []; sel.box = null; sel.mask = null; sel.seq++; selShow(); };
  // keep: only the selection stays (of what shows now); remove: the selection goes.
  function applySel(mode) {
    if (!sel.mask) return;
    pushUndo();
    for (let i = 0; i < W * H; i++) {
      const s = sel.mask[i]; const a = outA(mask[i]);
      const na = mode === 'keep' ? Math.min(a, s) : Math.min(a, 255 - s);
      mask[i] = keep === 'subject' ? na : 255 - na;
    }
    status.textContent = mode === 'keep' ? 'Kept only the selection.' : 'Removed the selection.';
    clearSel(); refreshAll();
  }
  // The selected part, as it shows now (edges smoothed), saved as its own transparent picture.
  async function makeLayer() {
    if (!sel.mask) return null;
    layerSelBtn.disabled = true;
    try {
      const out = document.createElement('canvas'); out.width = W; out.height = H;
      const og = out.getContext('2d'); const od = og.createImageData(W, H);
      const fin = softenMask(mask, W, H, prefs.soft);
      for (let i = 0; i < W * H; i++) { const p = i * 4; od.data[p] = px[p]; od.data[p + 1] = px[p + 1]; od.data[p + 2] = px[p + 2]; od.data[p + 3] = Math.min(outA(fin[i]), sel.mask[i]); }
      og.putImageData(od, 0, 0);
      const blob = await new Promise((r) => out.toBlob(r, 'image/png'));
      const file = await window.api.bgSave(opts.name || 'picture', new Uint8Array(await blob.arrayBuffer()), 'part');
      if (opts.onPart) await opts.onPart(file);
      else { const { importPaths } = await import('./media.js'); await importPaths([file]); }
      sel.used = true; cancelBtn.textContent = 'Done';
      toast('The selected part is now its own picture in Media', 'ok');
      status.textContent = 'Made a layer from the selection. Remove this takes it out of the main cutout.';
      return file;
    } finally { layerSelBtn.disabled = false; }
  }

  // ---------- brushes ----------
  // The value a brush writes into the subject mask: erasing what is shown means the opposite when keeping the background.
  const targetFor = (t) => { const erase = t === 'erase' || t === 'smartErase'; return (keep === 'subject') === erase ? 0 : 255; };
  let stroke = null;
  function dab(x, y) {
    const r = prefs.size; const hard = prefs.hard;
    const xa = Math.max(0, Math.floor(x - r)); const xb = Math.min(W - 1, Math.ceil(x + r));
    const ya = Math.max(0, Math.floor(y - r)); const yb = Math.min(H - 1, Math.ceil(y + r));
    for (let yy = ya; yy <= yb; yy++) for (let xx = xa; xx <= xb; xx++) {
      const d = Math.hypot(xx - x, yy - y) / r;
      if (d > 1) continue;
      const a = d <= hard ? 1 : 1 - (d - hard) / Math.max(1e-3, 1 - hard);
      const i = yy * W + xx;
      if (a > stroke.alpha[i]) { stroke.alpha[i] = a; mask[i] = stroke.base[i] + (stroke.target - stroke.base[i]) * a; shown[i] = mask[i]; }
    }
    writeComp(xa, ya, xb, yb);
  }
  cv.addEventListener('pointerdown', (e) => {
    if (e.button === 2 || e.button === 1 || (e.button === 0 && spaceDown)) { // pan: right or middle drag, or Space + drag
      const sx = e.clientX; const sy = e.clientY; const px0 = panX; const py0 = panY;
      if (spaceDown) cv.style.cursor = 'grabbing';
      const mv = (ev) => { panX = px0 + (ev.clientX - sx) * devicePixelRatio; panY = py0 + (ev.clientY - sy) * devicePixelRatio; drawView(); };
      const up = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); cv.style.cursor = spaceDown ? 'grab' : ''; drawView(); };
      window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up);
      return;
    }
    if (e.button !== 0) return;
    if (tool === 'select') { // a click adds a point (Alt: leave out); a drag draws a box
      const [x0, y0, sx0, sy0] = toImg(e);
      const alt = e.altKey;
      sel.drag = { box: null };
      const mv = (ev) => { const [x, y, sx, sy] = toImg(ev); if (Math.hypot(sx - sx0, sy - sy0) > 6 * devicePixelRatio) { sel.drag.box = { u0: x0 / W, v0: y0 / H, u1: x / W, v1: y / H }; drawView(); } };
      const up = () => {
        window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up);
        const b = sel.drag.box; sel.drag = null;
        if (b) sel.box = { u0: clamp(b.u0, 0, 1), v0: clamp(b.v0, 0, 1), u1: clamp(b.u1, 0, 1), v1: clamp(b.v1, 0, 1) };
        else if (x0 >= 0 && y0 >= 0 && x0 < W && y0 < H) sel.pts.push({ u: x0 / W, v: y0 / H, label: alt ? 0 : 1 });
        else { drawView(); return; }
        runSel();
      };
      window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up);
      return;
    }
    if (tool.startsWith('fill')) { const [fx, fy] = toImg(e); doFill(fx, fy, tool === 'fillKeep'); return; }
    cv.setPointerCapture(e.pointerId);
    pushUndo();
    const [x, y] = toImg(e);
    const smart = tool.startsWith('smart');
    stroke = { smart, target: targetFor(tool), pts: [[x, y]], base: mask.slice(), alpha: smart ? null : new Float32Array(W * H) };
    if (shown !== mask) { shown = mask.slice(); writeComp(); }
    if (!smart) dab(x, y);
    drawView();
  });
  cv.addEventListener('pointermove', (e) => {
    const [x, y, sx, sy] = toImg(e);
    cursor = [sx, sy];
    if (stroke) {
      const [lx, ly] = stroke.pts[stroke.pts.length - 1];
      const dd = Math.hypot(x - lx, y - ly);
      if (dd >= Math.max(1, prefs.size * (stroke.smart ? 0.35 : 0.2))) {
        if (!stroke.smart) { const n = Math.ceil(dd / Math.max(1, prefs.size * 0.2)); for (let s = 1; s <= n; s++) dab(lx + ((x - lx) * s) / n, ly + ((y - ly) * s) / n); }
        stroke.pts.push([x, y]);
      }
    }
    drawView();
  });
  cv.addEventListener('pointerleave', () => { cursor = null; drawView(); });
  cv.addEventListener('pointerup', () => {
    if (!stroke) return;
    const s = stroke;
    if (s.smart) {
      status.textContent = 'Working…';
      const t0 = performance.now();
      smartStroke(px, mask, W, H, s.pts, prefs.size, s.target, s.base);
      status.textContent = `Smart ${s.target === targetFor('smartErase') ? 'erase' : 'restore'} · ${Math.round(performance.now() - t0)} ms`;
    }
    stroke = null;
    refreshAll();
  });
  cv.addEventListener('contextmenu', (e) => e.preventDefault());
  cv.addEventListener('wheel', (e) => {
    e.preventDefault();
    const r = cv.getBoundingClientRect(); const sx = (e.clientX - r.left) * devicePixelRatio; const sy = (e.clientY - r.top) * devicePixelRatio;
    const f = Math.exp(-e.deltaY * 0.0015);
    const nz = clamp(zoom * f, 0.02, 40);
    panX = sx - ((sx - panX) * nz) / zoom; panY = sy - ((sy - panY) * nz) / zoom; zoom = nz;
    drawView();
  }, { passive: false });
  const onKey = (e) => {
    if (!back.isConnected) { window.removeEventListener('keydown', onKey, true); return; }
    if (e.target && (e.target.tagName === 'INPUT' && e.target.type !== 'range')) return;
    const stop = () => { e.preventDefault(); e.stopPropagation(); };
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { stop(); doUndo(); }
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') { stop(); doRedo(); }
    else if (e.key === '[') { stop(); setSize(Math.min(prefs.size - 1, prefs.size / 1.2)); }
    else if (e.key === ']') { stop(); setSize(Math.max(prefs.size + 1, prefs.size * 1.2)); }
    else if (e.key === ' ') { stop(); if (!spaceDown) { spaceDown = true; cv.style.cursor = 'grab'; drawView(); } }
    else if (e.key === 'Backspace' && tool === 'select') { stop(); if (sel.box && !sel.pts.length) sel.box = null; else sel.pts.pop(); runSel(); }
    else if (e.key === 'Escape') { stop(); if (tool === 'select' && (sel.pts.length || sel.box)) clearSel(); else { close(); if (opts.onClose) opts.onClose(); } }
    else if (!e.ctrlKey && !e.altKey) stop(); // keep timeline shortcuts away while editing
  };
  const onKeyUp = (e) => { if (e.key === ' ') { spaceDown = false; cv.style.cursor = ''; if (back.isConnected) drawView(); } };
  window.addEventListener('keydown', onKey, true);
  window.addEventListener('keyup', onKeyUp, true);

  // ---------- AI ----------
  async function auto() {
    const best = prefs.quality !== 'fast';
    autoBtn.disabled = true; status.textContent = best ? 'Finding the subject (4 passes)…' : 'Finding the subject…';
    try {
      const t0 = performance.now();
      const r = await window.api.bgRun(modelSel.value, opts.path, best ? 'best' : 'fast');
      pushUndo();
      if (best) {
        status.textContent = 'Refining the edges…';
        await new Promise((res) => requestAnimationFrame(() => setTimeout(res, 0))); // let the message show
        mask = refineMask(px, W, H, r);
      } else mask = upscaleMask(r.mask, r.mw, W, H, r.mh);
      refreshAll();
      status.textContent = `Auto cutout (${best ? 'Best' : 'Fast'}) done in ${((performance.now() - t0) / 1000).toFixed(1)} s on the ${r.provider}. Fix any mistakes with the brushes.`;
      return r;
    } catch (e) {
      status.textContent = '';
      toast(`Auto cutout failed: ${String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')}`, 'error', 8000);
      return null;
    } finally { autoBtn.disabled = false; }
  }
  autoBtn.onclick = auto;

  // ---------- save ----------
  const close = () => { window.removeEventListener('keydown', onKey, true); window.removeEventListener('keyup', onKeyUp, true); back.remove(); };
  cancelBtn.onclick = () => { close(); if (opts.onClose) opts.onClose(); };
  async function save() {
    if (opts.takeSelection && sel.busy) { toast('Still selecting, one moment.', 'warn'); return null; }
    if (opts.takeSelection && sel.mask && !sel.used) applySel('keep');
    saveBtn.disabled = true;
    const out = document.createElement('canvas'); out.width = W; out.height = H;
    const og = out.getContext('2d'); const od = og.createImageData(W, H);
    const fin = softenMask(mask, W, H, prefs.soft);
    for (let i = 0; i < W * H; i++) { const p = i * 4; od.data[p] = px[p]; od.data[p + 1] = px[p + 1]; od.data[p + 2] = px[p + 2]; od.data[p + 3] = outA(fin[i]); }
    og.putImageData(od, 0, 0);
    const blob = await new Promise((r) => out.toBlob(r, 'image/png'));
    const file = await window.api.bgSave(opts.name || 'picture', new Uint8Array(await blob.arrayBuffer()));
    close();
    toast('Cutout saved', 'ok');
    if (opts.onSaved) await opts.onSaved(file);
    return file;
  }
  saveBtn.onclick = save;

  await new Promise((r) => requestAnimationFrame(r));
  fit(); refreshAll();
  new ResizeObserver(() => { if (back.isConnected) { fit(); drawView(); } }).observe(stage);
  // handles for the self-test
  return { auto, save, close, get mask() { return mask; }, set keep(v) { keep = v; keepSeg.redraw(); refreshAll(); }, W, H, smart: (pts, r, erase) => { pushUndo(); smartStroke(px, mask, W, H, pts, r, targetFor(erase ? 'smartErase' : 'smartRestore')); refreshAll(); }, setModel: (m) => { modelSel.value = m; drawDl(); }, setQuality: (q) => { prefs.quality = q; qualitySeg.redraw(); }, fill: doFill, px,
    setTool, select: async (pts, box = null) => { sel.pts = pts; sel.box = box; return runSel(); }, get selMask() { return sel.mask; }, applySel, makeLayer, clearSel };
}
