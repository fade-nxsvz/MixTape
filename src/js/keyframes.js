// Keyframeable properties: { v: value, k: [{ t, v, e }] }
// t = seconds relative to clip start, e = easing for the segment that starts at this key.
import { clamp } from './util.js';

const PI = Math.PI;
const c1 = 1.70158; const c3 = c1 + 1;
function bounceOut(x) {
  const n1 = 7.5625; const d1 = 2.75;
  if (x < 1 / d1) return n1 * x * x;
  if (x < 2 / d1) return n1 * (x -= 1.5 / d1) * x + 0.75;
  if (x < 2.5 / d1) return n1 * (x -= 2.25 / d1) * x + 0.9375;
  return n1 * (x -= 2.625 / d1) * x + 0.984375;
}

export const EASINGS = {
  linear: { label: 'Linear', f: (x) => x },
  easeInOut: { label: 'Ease In & Out', f: (x) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2) },
  easeIn: { label: 'Ease In', f: (x) => x * x * x },
  easeOut: { label: 'Ease Out', f: (x) => 1 - Math.pow(1 - x, 3) },
  sineInOut: { label: 'Smooth (Sine)', f: (x) => -(Math.cos(PI * x) - 1) / 2 },
  expoIn: { label: 'Expo In', f: (x) => (x === 0 ? 0 : Math.pow(2, 10 * x - 10)) },
  expoOut: { label: 'Expo Out', f: (x) => (x === 1 ? 1 : 1 - Math.pow(2, -10 * x)) },
  expoInOut: { label: 'Expo In & Out (velocity)', f: (x) => (x === 0 ? 0 : x === 1 ? 1 : x < 0.5 ? Math.pow(2, 20 * x - 10) / 2 : (2 - Math.pow(2, -20 * x + 10)) / 2) },
  backIn: { label: 'Anticipate', f: (x) => c3 * x * x * x - c1 * x * x },
  backOut: { label: 'Overshoot', f: (x) => 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2) },
  bounce: { label: 'Bounce', f: bounceOut },
  elastic: { label: 'Elastic', f: (x) => (x === 0 ? 0 : x === 1 ? 1 : Math.pow(2, -10 * x) * Math.sin((x * 10 - 0.75) * ((2 * PI) / 3)) + 1) },
  hold: { label: 'Hold', f: () => 0 },
  bezier: { label: 'Custom curve (graph editor)', f: (x) => x },
  points: { label: 'Custom points (graph editor)', f: (x) => x },
  stutter: { label: 'Stutter', f: (x) => stutterFit(x, 4) },
  steps: { label: 'Steps', f: (x) => stepsW(x, 0.25) },
  cyclic: { label: 'Cyclic', f: (x) => cyclicW(x, 1 / 3, 0.5, 1) },
  random: { label: 'Random', f: (x) => randomW(x, 0.1, 0.3) },
  elasticSteps: { label: 'Elastic steps', f: (x) => elasticStepsW(x, 0.25) },
};

// ---------- Alight Motion style curves with settings ----------
// As in Alight Motion, the yellow handle mostly resizes the pattern: w is the width of one bounce, wobble, wave,
// wiggle or step as a share of the stretch, and the pattern repeats until the next keyframe (where it may be cut off).
// Settings live on the key as p:
//   bounce { w: where the first bounce lands, h: how deep it goes back (1 = all the way, every time) }
//   elastic { w: where the first dip is, a: how deep it dips below the end value }
//   cyclic { w: one wave, s: where in the wave the peak is (0.5 = even), m: 1 smooth, 0 straight lines }
//   random { w: width of one wiggle, a: how far it wanders }
//   stutter { r: bounces from 0 % to 100 % per second (fitted so it ends on the end value) }
//   steps / elasticSteps { w: width of one step }
// Bounce and elastic keys without p keep the fixed curves they always had.
export const CURVE_DEFAULTS = {
  bounce: { w: 0.3, h: 0.5 }, elastic: { w: 0.4, a: 0.3, h: 1 }, cyclic: { w: 1 / 3, s: 0.5, m: 1, e: 0 },
  random: { w: 0.1, a: 0.3, a0: 0.5, e: 1, sd: 0.4 },
  stutter: { r: 4 }, steps: { w: 0.25, sm: 0 }, elasticSteps: { w: 0.25, b: 1 },
};
// White handles (as in Alight Motion): elastic h = swing size, cyclic e = where the low line ends and m = round vs
// pointed waves, random e = end level / a0 = wiggle at the start / sd = which random pattern, steps sm = smoothing,
// elasticSteps b = wobble.
const pv = (key, k) => { const p = key.p; const d = CURVE_DEFAULTS[key.e] || {}; return p && typeof p[k] === 'number' ? p[k] : d[k]; };
// A dropped ball: falls from 0 to 1, then bounces back h deep, then h^2, h^3 ... The first bounce's lowest point is at w.
export function bounceW(u, w, h) {
  h = clamp(h, 0, 1); w = Math.max(0.005, w);
  const T = w / (1 + Math.sqrt(h));
  let s = Math.max(0, u) / T;
  if (s <= 1) return s * s;
  s -= 1;
  for (let k = 1, d = h; d > 1e-3 && k < 400; k++, d *= h) {
    const dur = 2 * Math.sqrt(d);
    if (s <= dur) { const x = s / dur; return 1 - d * 4 * x * (1 - x); }
    s -= dur;
    if (h >= 1) d = 1 / h; // full-depth bounces never shrink
  }
  return 1;
}
// Stutter: full bounces from 0 to 100 %, fitted so the last one lands on the end value at the next keyframe.
export function stutterFit(u, n) {
  n = Math.max(1, Math.round(n));
  return bounceW(clamp(u, 0, 1), 2 / (1 + 2 * n), 1);
}
// Swings past the end value and settles: the first dip is at w, a below the end value.
// h scales every swing after the first rise (1 = as set by w and a, 0 = no swing, 2 = twice as big).
export function elasticW(u, w, a, h = 1) {
  w = Math.max(0.01, w); a = clamp(a, 0.005, 1); h = clamp(h, 0, 3);
  const k = -Math.log(a) / w;
  let d = -Math.exp(-k * Math.max(0, u)) * Math.cos((2 * PI * u) / w);
  // fade the last swing out so the curve lands exactly on the key instead of jumping on the last frame
  const f0 = 1 - Math.min(0.25, w * 0.5);
  if (u > f0 && u > w / 4) { const x = Math.min(1, (u - f0) / (1 - f0)); d *= 1 - x * x * (3 - 2 * x); }
  return 1 + d * (u < w / 4 ? 1 : h); // the first crossing of 1 is at w/4, where d is 0
}
// A repeating wave between a low line (from 0 up to e) and the end value. m: 1 = round waves, 0 = pointed.
export function cyclicW(u, w, s, m, e = 0) {
  w = Math.max(0.01, w); s = clamp(s, 0.001, 0.999); m = clamp(m, 0, 1);
  const ph = (Math.max(0, u) / w) % 1;
  const x = ph < s ? ph / s : 1 - (ph - s) / (1 - s);
  const wave = m * (1 - Math.cos(PI * x)) / 2 + (1 - m) * x;
  const low = e * clamp(u, 0, 1);
  return low + (1 - low) * wave;
}
// Wanders around the line from the start to e. a0: how much it wiggles at the start compared with the middle.
// sd picks the pattern.
export function randomW(u, w, a, a0 = 0.5, e = 1, sd = 0.4) {
  u = clamp(u, 0, 1); const f = 1 / Math.max(0.01, w); const o = sd * 37.1;
  const n = Math.sin(f * u * 6.283 + 1.3 + o) * 0.5 + Math.sin(f * u * 11.17 + 4.1 + o * 1.7) * 0.3 + Math.sin(f * u * 17.9 + 2.2 + o * 2.3) * 0.2;
  const env = Math.sin(PI * u) * (clamp(a0, 0, 1) + (1 - clamp(a0, 0, 1)) * u);
  return u * e + a * n * env;
}
// sm smooths each jump: 0 = hard steps, 1 = each jump eases across a whole step, 2 = a straight line.
export function stepsW(u, w, sm = 0) {
  w = clamp(w, 0.01, 1); sm = clamp(sm, 0, 2);
  if (u >= 1) return 1;
  u = clamp(u, 0, 1);
  const k = Math.floor(u / w + 1e-9); const ph = u / w - k;
  let v;
  if (sm <= 0 || k === 0) v = Math.min(1, k * w);
  else { const t = Math.min(1, sm); const x = clamp(ph / t, 0, 1); v = Math.min(1, (k - 1) * w + w * x * x * (3 - 2 * x)); }
  return sm > 1 ? v + (u - v) * (sm - 1) : v;
}
// Steps whose jumps settle with a wobble. b: 0 = smooth jumps, 1 = a strong wobble.
export function elasticStepsW(u, w, b = 1) {
  w = clamp(w, 0.01, 1); b = clamp(b, 0, 1);
  if (u >= 1) return 1;
  const k = Math.floor(clamp(u, 0, 1) / w + 1e-9); const ph = u / w - k;
  if (k === 0) return 0;
  const x = clamp(ph, 0, 1);
  const smooth = x < 0.5 ? (() => { const y = x / 0.5; return y * y * (3 - 2 * y); })() : 1;
  const wob = 1 - Math.exp(-6 * x) * Math.cos(5 * PI * x);
  return Math.min(1.3, (k - 1) * w + w * (smooth + (wob - smooth) * b));
}
// Number of bounces a stutter makes over a stretch of `span` seconds.
export const stutterCount = (key, span) => Math.max(1, Math.round(((key.p && key.p.r) || CURVE_DEFAULTS.stutter.r) * span));
// Custom curves: a cubic bezier from (0,0) to (1,1) with handles (x1,y1) (x2,y2), like CSS cubic-bezier().
// y may leave 0..1 for overshoot. Stored on the key as b: [x1, y1, x2, y2].
export function bezierEase(b, x) {
  const [x1, y1, x2, y2] = b;
  const cy = 3 * y1; const by = 3 * (y2 - y1) - cy; const ay = 1 - cy - by;
  const s = bezierT(x1, x2, x);
  return ((ay * s + by) * s + cy) * s;
}
// How far along that bezier (0..1) its x is reached
export function bezierT(x1, x2, x) {
  const cx = 3 * x1; const bx = 3 * (x2 - x1) - cx; const ax = 1 - cx - bx;
  const X = (s) => ((ax * s + bx) * s + cx) * s;
  const dX = (s) => (3 * ax * s + 2 * bx) * s + cx;
  let s = x;
  for (let i = 0; i < 8; i++) { const e = X(s) - x; const d = dX(s); if (Math.abs(e) < 1e-6) break; if (Math.abs(d) < 1e-6) break; s -= e / d; }
  if (s < 0 || s > 1 || Math.abs(X(s) - x) > 1e-4) { // fall back to bisection
    let lo = 0; let hi = 1; s = x;
    for (let i = 0; i < 40; i++) { const v = X(s); if (Math.abs(v - x) < 1e-6) break; if (v < x) lo = s; else hi = s; s = (lo + hi) / 2; }
  }
  return s;
}
// A curve made of points with handles (curvepoints.js), at u. Handles never reach past the neighbouring point.
export function pointsValue(pts, u) {
  const n = pts.length - 1;
  if (u >= 1) return pts[n].y;
  let i = n - 1; while (i > 0 && u < pts[i].x) i--;
  const a = pts[i]; const b = pts[i + 1]; const w = b.x - a.x;
  if (!(w > 1e-9)) return b.y;
  const s = bezierT(clamp(a.ox, 0, w) / w, 1 + clamp(b.ix, -w, 0) / w, clamp((u - a.x) / w, 0, 1)); const t = 1 - s;
  return t * t * t * a.y + 3 * t * t * s * (a.y + a.oy) + 3 * t * s * s * (b.y + b.iy) + s * s * s * b.y;
}
// Bezier handles that resemble each preset, used when you start shaping a preset in the graph editor.
export const BEZIER_OF = {
  linear: [0.33, 0.33, 0.67, 0.67], easeInOut: [0.65, 0, 0.35, 1], easeIn: [0.32, 0, 0.67, 0], easeOut: [0.33, 1, 0.68, 1],
  sineInOut: [0.37, 0, 0.63, 1], expoIn: [0.7, 0, 0.84, 0], expoOut: [0.16, 1, 0.3, 1], expoInOut: [0.87, 0, 0.13, 1],
  backIn: [0.36, 0, 0.66, -0.56], backOut: [0.34, 1.56, 0.64, 1],
};
// span: the stretch's length in seconds (stutter bounces a set number of times per second).
export function easeValue(key, u, span = 1) {
  if (key.e === 'bezier' && key.b) return bezierEase(key.b, u);
  if (key.e === 'points' && key.pts) return pointsValue(key.pts, u);
  const p = key.p;
  switch (key.e) {
    case 'stutter': return stutterFit(u, stutterCount(key, span));
    case 'steps': return stepsW(u, p && p.n && !p.w ? 1 / p.n : pv(key, 'w'), pv(key, 'sm'));
    case 'elasticSteps': return elasticStepsW(u, pv(key, 'w'), pv(key, 'b'));
    case 'cyclic': return cyclicW(u, pv(key, 'w'), pv(key, 's'), pv(key, 'm'), pv(key, 'e'));
    case 'random': return randomW(u, pv(key, 'w'), pv(key, 'a'), pv(key, 'a0'), pv(key, 'e'), pv(key, 'sd'));
    case 'bounce': if (p) return bounceW(u, pv(key, 'w'), pv(key, 'h')); break;
    case 'elastic': if (p) return elasticW(u, pv(key, 'w'), pv(key, 'a'), pv(key, 'h')); break;
    default: break;
  }
  return (EASINGS[key.e] || EASINGS.linear).f(u);
}

export const prop = (v) => ({ v, k: [] });

function mix(a, b, u) {
  if (typeof a === 'number' && typeof b === 'number') return a + (b - a) * u;
  if (Array.isArray(a) && Array.isArray(b)) return a.map((x, i) => (typeof x === 'number' ? x + ((b[i] ?? x) - x) * u : x));
  return u < 1 ? a : b;
}

export function evalProp(p, t) {
  if (p === undefined || p === null) return p;
  if (typeof p !== 'object' || !('v' in p)) return p;
  const k = p.k;
  if (!k || k.length === 0) return p.v;
  // p.cyc: the keys repeat every cyc seconds (manga motions: their first and last keys are equal, so it's seamless)
  if (p.cyc > 0 && t > p.cyc) t %= p.cyc;
  if (t <= k[0].t) return k[0].v;
  const last = k[k.length - 1];
  if (t >= last.t) return last.v;
  let i = 0;
  while (i < k.length - 2 && t >= k[i + 1].t) i++;
  const a = k[i]; const b = k[i + 1];
  const span = b.t - a.t;
  const u = span > 0 ? clamp((t - a.t) / span, 0, 1) : 1;
  return mix(a.v, b.v, easeValue(a, u, span));
}

// The property added up from 0 to t: a keyframed Frequency (Hz) gives the swings made so far.
export function integralProp(p, t) {
  const k = p && typeof p === 'object' ? p.k : null;
  if (!k || !k.length) return (Number(evalProp(p, 0)) || 0) * t;
  if (p.cyc > 0 && t > p.cyc) return Math.floor(t / p.cyc) * integralProp({ v: p.v, k }, p.cyc) + integralProp({ v: p.v, k }, t % p.cyc);
  let sum = k[0].v * Math.min(t, k[0].t);
  for (let i = 0; i < k.length && t > k[i].t; i++) {
    const a = k[i]; const b = k[i + 1];
    if (!b) { sum += a.v * (t - a.t); break; }
    const span = b.t - a.t; if (!(span > 0)) continue;
    const u = Math.min(1, (t - a.t) / span); let area = 0;
    if (a.e === 'linear') area = (u * u) / 2;
    else if (a.e !== 'hold') {
      // cells sit at fixed places in the stretch (not relative to t), so the sum never jitters from frame to frame
      const N = 64;
      for (let j = 0; j < N && j / N < u; j++) { const lo = j / N; const hi = Math.min(u, (j + 1) / N); area += easeValue(a, (lo + hi) / 2, span) * (hi - lo); }
    }
    sum += (a.v * u + (b.v - a.v) * area) * span;
  }
  return sum;
}

const EPS = 1 / 240;
export const keyIndexAt = (p, t) => (p && p.k ? p.k.findIndex((key) => Math.abs(key.t - t) < EPS) : -1);
export const hasKeys = (p) => !!(p && p.k && p.k.length);

const copyVal = (v) => (Array.isArray(v) ? v.slice() : v);

// Another easing on a key: it is no longer an edit of the preset it had (key.from, see grapheditor.js)
export function setEase(key, e) { key.e = e; delete key.from; }

export function setKey(p, t, v, e) {
  if (p.cyc && t > p.cyc + 1e-6) delete p.cyc; // a key past the loop: the property stops repeating
  const i = keyIndexAt(p, t);
  if (i >= 0) { p.k[i].v = copyVal(v); if (e) setEase(p.k[i], e); return; }
  const prev = p.k.filter((key) => key.t < t).pop();
  p.k.push({ t, v: copyVal(v), e: e || (prev ? prev.e : 'linear') });
  p.k.sort((a, b) => a.t - b.t);
}

// Changing a value: auto-key when the property is animated, otherwise set the static value.
export function setValue(p, t, v) {
  if (hasKeys(p)) setKey(p, t, v);
  else p.v = copyVal(v);
}

export function toggleKey(p, t) {
  const i = keyIndexAt(p, t);
  if (i >= 0) {
    const v = p.k[i].v;
    p.k.splice(i, 1);
    if (!p.k.length) p.v = copyVal(v);
    return false;
  }
  setKey(p, t, evalProp(p, t));
  return true;
}

export function shiftKeys(p, dt) {
  if (hasKeys(p)) p.k.forEach((key) => { key.t += dt; });
}

// Walk every keyframeable property of a clip (transform + effect params).
export function forEachProp(clip, fn) {
  for (const [name, p] of Object.entries(clip.transform || {})) if (p && typeof p === 'object' && 'v' in p) fn(p, `transform.${name}`);
  for (const fx of clip.effects || []) for (const [name, p] of Object.entries(fx.params || {})) if (p && typeof p === 'object' && 'v' in p) fn(p, `fx.${fx.id}.${name}`);
  for (const m of clip.masks || []) for (const [name, p] of Object.entries(m)) if (p && typeof p === 'object' && 'v' in p) fn(p, `mask.${m.id}.${name}`);
  if (clip.camera) for (const [name, p] of Object.entries(clip.camera)) if (p && typeof p === 'object' && 'v' in p) fn(p, `camera.${name}`);
  if (clip.volume && typeof clip.volume === 'object' && 'v' in clip.volume) fn(clip.volume, 'audio.volume');
  if (clip.audioFx) for (const [name, p] of Object.entries(clip.audioFx)) if (p && typeof p === 'object' && 'v' in p) fn(p, `afx.${name}`);
  if (clip.remap && typeof clip.remap === 'object' && 'v' in clip.remap) fn(clip.remap, 'time.remap');
  if (clip.scene) {
    const each = (o, path) => { for (const [name, p] of Object.entries(o || {})) if (p && typeof p === 'object' && 'v' in p) fn(p, `${path}.${name}`); };
    each(clip.scene.camera, 'scene.camera');
    for (const ob of clip.scene.objects || []) { each(ob.t, `scene.${ob.id}.t`); each(ob.mat, `scene.${ob.id}.mat`); each(ob.light, `scene.${ob.id}.light`); }
  }
}

// ---------- time remapping ----------
// clip.remap is an ordinary keyframed property whose value is a time in the source video (seconds). With keyframes
// it decides which frame shows at each moment of the clip, and the curve between two keyframes (graph editor) shapes
// the motion: ease in for a ramp, hold for a freeze, a lower value for reverse. Without keyframes, speed decides.
export const remapped = (c) => !!(c && c.remap && c.remap.k && c.remap.k.length);
export function srcTime(c, lt) {
  return remapped(c) ? Math.max(0, Number(evalProp(c.remap, lt)) || 0) : (c.in || 0) + lt * (c.speed || 1);
}
// How fast the source plays at a moment (1 = normal, 0 = frozen, below 0 = backwards).
export function srcRate(c, lt) {
  if (!remapped(c)) return c.speed || 1;
  const h = 1 / 120;
  return (srcTime(c, lt + h) - srcTime(c, lt - h)) / (2 * h);
}
// The part of the source a clip shows, [from, to], sampled so eased and bouncy curves are covered.
export function srcRange(c) {
  if (!remapped(c)) { const a = c.in || 0; return [a, a + c.duration * (c.speed || 1)]; }
  let lo = Infinity; let hi = -Infinity;
  const n = Math.max(64, Math.ceil(c.duration * 60));
  for (let i = 0; i <= n; i++) { const s = srcTime(c, (c.duration * i) / n); lo = Math.min(lo, s); hi = Math.max(hi, s); }
  return [lo, hi];
}
// The slowest forward speed in the clip (for how many in-between frames smooth slow-mo needs).
// win (seconds, optional): average the speed over that stretch, so the instant an eased key stops for doesn't count
// as the clip's slowest part (the export note uses 3 frames).
export function slowestRate(c, win = 0) {
  if (!remapped(c)) return c.speed || 1;
  let lo = Infinity;
  const n = Math.max(32, Math.ceil(c.duration * 30));
  for (let i = 0; i <= n; i++) {
    const t = (c.duration * i) / n;
    const r = win > 0 ? Math.abs((srcTime(c, Math.min(c.duration, t + win / 2)) - srcTime(c, Math.max(0, t - win / 2))) / (Math.min(c.duration, t + win / 2) - Math.max(0, t - win / 2) || 1)) : Math.abs(srcRate(c, t));
    // a window half over a freeze would average it in and read as slow motion that isn't there
    if (win > 0 && [t - win / 2, t + win / 2].some((x) => Math.abs(srcRate(c, Math.max(0.01, Math.min(c.duration - 0.01, x)))) < 0.02)) continue;
    if (r > 0.02) lo = Math.min(lo, r);
  }
  return Number.isFinite(lo) ? lo : 1;
}

// A property that may still be a plain value: make it keyframeable in place and return it.
export function ensureProp(obj, key, d) {
  const v = obj[key];
  if (!(v && typeof v === 'object' && 'v' in v)) obj[key] = prop(v === undefined ? d : v);
  return obj[key];
}

// Speed change: every keyframe time is multiplied by ratio (2 = the animation takes twice as long).
// orig (optional) is a snapshot from keySnapshot(), so a drag can scale from the same starting times each move.
export function keySnapshot(clip) {
  const out = [];
  forEachProp(clip, (p) => { if (hasKeys(p)) out.push([p, p.k.map((k) => k.t)]); });
  return out;
}
export function scaleKeys(clip, ratio, orig = keySnapshot(clip)) {
  for (const [p, ts] of orig) p.k.forEach((k, i) => { k.t = ts[i] * ratio; });
}

// A group's speed: its layers are re-timed to match, so preview, export and audio need no special case.
export function retimeContents(g, ratio) {
  if (g.manga && g.manga.loop) g.manga.loop *= ratio;
  for (const t of g.tracks || []) for (const c of t.clips) {
    c.start *= ratio; c.duration *= ratio; c.speed = (c.speed || 1) / ratio;
    scaleKeys(c, ratio);
    if (c.fadeIn) c.fadeIn *= ratio;
    if (c.fadeOut) c.fadeOut *= ratio;
    for (const a of [c.animIn, c.animOut]) if (a && a.dur) a.dur *= ratio;
    if (c.kind === 'group') retimeContents(c, ratio);
  }
}

// How far the layers after a re-timed group move: along with its end when they butt against it, otherwise only
// as far as needed to stay clear of it. later = their original start times.
export function followShift(later, oldEnd, newEnd) {
  const first = Math.min(...later);
  return first - oldEnd < 1e-6 ? newEnd - oldEnd : Math.max(0, newEnd - first);
}

// Points [t, value] that trace a property between local times a and b as straight pieces (eased pieces are cut
// into short steps, held ones into a step). t is measured from a. Used to build the export's audio automation.
export function tracePoints(p, a, b, steps = 16) {
  const at = (t) => Number(evalProp(p, t));
  if (!hasKeys(p) || b <= a) return [[0, at(a)]];
  const pts = [[0, at(a)]];
  const add = (t, v) => { if (t > a && t < b) pts.push([t - a, v]); };
  const k = p.k;
  for (let i = 0; i < k.length; i++) {
    const key = k[i]; const next = k[i + 1];
    add(key.t, Number(key.v));
    if (!next || next.t <= a || key.t >= b) continue;
    if (key.e === 'hold') { add(next.t - 1e-4, Number(key.v)); continue; }
    if (key.e === 'linear' || !key.e) continue;
    // bouncy curves and steps change fast: sample them at least 60 times a second
    const n = ['stutter', 'bounce', 'elastic', 'steps', 'cyclic', 'random', 'elasticSteps'].includes(key.e) ? Math.max(steps, Math.ceil((next.t - key.t) * 60)) : steps;
    for (let s = 1; s < n; s++) { const t = key.t + ((next.t - key.t) * s) / n; add(t, at(t)); }
  }
  pts.push([b - a, at(b)]);
  pts.sort((x, y) => x[0] - y[0]);
  return pts;
}

export function keyTimes(clip) {
  const set = new Set();
  forEachProp(clip, (p) => { if (p.k) p.k.forEach((key) => set.add(Math.round(key.t * 1000) / 1000)); });
  return [...set].sort((a, b) => a - b);
}
