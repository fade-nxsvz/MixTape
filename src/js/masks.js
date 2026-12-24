// Masks.
// Shape masks: shapes drawn in the layer's own space (they move, scale and rotate with the layer) that cut it out.
//   Each mask is keyframeable (position, size, rotation, feather, expansion, opacity) and combines with the ones
//   above it by Add, Subtract or Intersect, optionally inverted.
// Layer masks (track mattes): another layer's alpha or brightness decides where this layer shows.
import { prop, evalProp } from './keyframes.js';
import { shapeD, SHAPE_LIST, SHAPE_DEFAULTS } from './shapes.js';
import { uid } from './util.js';
import { state } from './state.js';

export const MASK_MODES = [['add', 'Add'], ['subtract', 'Subtract'], ['intersect', 'Intersect']];
export const MATTE_MODES = [['alpha', 'Alpha (shows where the mask layer is)'], ['alpha_inv', 'Alpha inverted (hides where it is)'], ['luma', 'Brightness (shows where it is bright)'], ['luma_inv', 'Brightness inverted (shows where it is dark)']];
export const MATTE_INDEX = { alpha: 0, alpha_inv: 1, luma: 2, luma_inv: 3 };
export const MASK_SHAPES = ['rect', 'roundrect', 'ellipse', 'triangle', 'star', 'heart', 'hexagon', 'polygon'].filter((t) => SHAPE_LIST.some((s) => s.type === t));

export function makeMask(type = 'rect', size = [400, 300]) {
  const d = SHAPE_DEFAULTS[type] || {};
  return {
    id: uid('mask'), on: true, type, mode: 'add', invert: false,
    radius: d.radius ?? 40, points: d.points ?? 5, inner: d.inner ?? 0.5,
    x: prop(0), y: prop(0), w: prop(size[0]), h: prop(size[1]), rotation: prop(0),
    feather: prop(0), expand: prop(0), opacity: prop(100),
  };
}
export const MASK_PROPS = ['x', 'y', 'w', 'h', 'rotation', 'feather', 'expand', 'opacity'];
// A pen (path) mask: points drawn by hand, stored as [x0, y0, x1, y1, ...] in 0..1 of the mask's box, so Position,
// Size and Rotation still move it. pts is keyframeable: keys with the same number of points blend point by point.
export function makePathMask(size = [400, 300]) {
  const m = makeMask('rect', size);
  m.type = 'path'; m.pts = prop([]); m.smooth = true; m.closed = true;
  return m;
}
// a path cuts once it has an area, but not while it is first being drawn: the whole picture is needed to trace
const pathReady = (m) => m.type !== 'path' || (!(m.drawing && state.penMask === m.id) && Array.isArray(m.pts && m.pts.v) && ((m.pts.k && m.pts.k.length ? m.pts.k[0].v : m.pts.v).length >= 6));
export function activeMasks(clip) { return (clip.masks || []).filter((m) => m.on !== false && pathReady(m)); }

// SVG path through the points (box px). smooth: a curve through every point (Catmull-Rom as cubic Beziers).
export function pathD(flat, w, h, smooth = true, closed = true) {
  const P = []; for (let i = 0; i + 1 < flat.length; i += 2) P.push([flat[i] * w, flat[i + 1] * h]);
  if (!P.length) return '';
  const f = (v) => +v.toFixed(2);
  let d = `M${f(P[0][0])} ${f(P[0][1])}`;
  const n = P.length; const segs = closed ? n : n - 1;
  for (let i = 0; i < segs; i++) {
    const p1 = P[i]; const p2 = P[(i + 1) % n];
    if (!smooth || n < 3) { d += ` L${f(p2[0])} ${f(p2[1])}`; continue; }
    const p0 = P[(i - 1 + n) % n]; const p3 = P[(i + 2) % n];
    const a = !closed && i === 0 ? p1 : p0; const b = !closed && i === segs - 1 ? p2 : p3;
    const c1 = [p1[0] + (p2[0] - a[0]) / 6, p1[1] + (p2[1] - a[1]) / 6];
    const c2 = [p2[0] - (b[0] - p1[0]) / 6, p2[1] - (b[1] - p1[1]) / 6];
    d += ` C${f(c1[0])} ${f(c1[1])} ${f(c2[0])} ${f(c2[1])} ${f(p2[0])} ${f(p2[1])}`;
  }
  return closed ? `${d} Z` : d;
}

// The edge of a path under a point (all in box px): { i: the point it starts from, d: distance }, or null
export function pathEdgeAt(flat, w, h, x, y, smooth = true, closed = true) {
  const P = []; for (let i = 0; i + 1 < flat.length; i += 2) P.push([flat[i] * w, flat[i + 1] * h]);
  const n = P.length; let best = null;
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const p1 = P[i]; const p2 = P[(i + 1) % n]; const p0 = smooth && n > 2 && (closed || i) ? P[(i - 1 + n) % n] : null; const p3 = smooth && n > 2 && (closed || i < n - 2) ? P[(i + 2) % n] : null;
    const straight = !smooth || n < 3;
    for (let k = 1; k < 24; k++) {
      const t = k / 24; const u = 1 - t;
      const q = [0, 1].map((a) => {
        if (straight) return u * p1[a] + t * p2[a];
        const c1 = p1[a] + (p2[a] - (p0 || p1)[a]) / 6; const c2 = p2[a] - ((p3 || p2)[a] - p1[a]) / 6;
        return u * u * u * p1[a] + 3 * u * u * t * c1 + 3 * u * t * t * c2 + t * t * t * p2[a];
      });
      const d = Math.hypot(q[0] - x, q[1] - y); if (!best || d < best.d) best = { i, d, t };
    }
  }
  return best;
}

// Mask geometry at local time lt, in the layer's local pixels (origin at the layer's centre, y down).
export function maskShapeAt(m, lt) {
  const ex = evalProp(m.expand, lt) * 2;
  const w = Math.max(1, evalProp(m.w, lt) + ex); const h = Math.max(1, evalProp(m.h, lt) + ex);
  const d = m.type === 'path'
    ? pathD(evalProp(m.pts, lt) || [], w, h, m.smooth !== false, m.closed !== false)
    : shapeD({ type: m.type, w, h, radius: m.radius, points: m.points, inner: m.inner });
  return { x: evalProp(m.x, lt), y: evalProp(m.y, lt), w, h, rot: (evalProp(m.rotation, lt) * Math.PI) / 180, d };
}

let cv = null;
// Rasterize a clip's shape masks into a canvas the size of the render target.
// W is the layer's world matrix (layer px -> project px); s is render px per project px.
export function drawMaskCanvas(clip, W, lt, w, h, project) {
  const masks = activeMasks(clip);
  if (!cv) cv = document.createElement('canvas');
  if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
  const g = cv.getContext('2d');
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.filter = 'none';
  g.globalAlpha = 1;
  g.globalCompositeOperation = 'source-over';
  g.clearRect(0, 0, w, h);
  if (!masks.length) return cv;
  const s = w / project.width;
  // the first mask decides the starting point: subtracting starts from a fully visible layer
  if (masks[0].mode === 'subtract') { g.fillStyle = '#fff'; g.fillRect(0, 0, w, h); } // content colour
  const layerScale = Math.sqrt(Math.abs(W[0] * W[3] - W[1] * W[2])) * s;
  for (const m of masks) {
    const sh = maskShapeAt(m, lt);
    const feather = Math.max(0, evalProp(m.feather, lt)) * layerScale;
    const op = Math.max(0, Math.min(1, evalProp(m.opacity, lt) / 100));
    // draw this mask alone on a scratch layer, then combine
    const one = scratch(w, h);
    const q = one.getContext('2d');
    q.setTransform(1, 0, 0, 1, 0, 0); q.clearRect(0, 0, w, h);
    q.filter = feather > 0.3 ? `blur(${(feather / 2).toFixed(2)}px)` : 'none';
    q.setTransform(s, 0, 0, s, w / 2, h / 2); // project px -> canvas px
    q.transform(W[0], W[1], W[2], W[3], W[4], W[5]); // layer px -> project px
    q.translate(sh.x, sh.y); q.rotate(sh.rot); q.translate(-sh.w / 2, -sh.h / 2);
    q.fillStyle = '#fff'; // content colour
    const path = new Path2D(sh.d);
    if (m.invert) {
      const big = new Path2D();
      big.rect(-1e5, -1e5, 2e5, 2e5);
      big.addPath(path);
      q.fill(big, 'evenodd');
    } else q.fill(path);
    g.globalAlpha = op;
    g.globalCompositeOperation = m.mode === 'subtract' ? 'destination-out' : m.mode === 'intersect' ? 'destination-in' : 'source-over';
    if (m.mode === 'intersect' && op < 1) {
      // partial intersect: keep (1 - op) of what lies outside
      const keep = scratch2(w, h); const k = keep.getContext('2d');
      k.globalCompositeOperation = 'copy'; k.globalAlpha = 1; k.drawImage(cv, 0, 0);
      g.globalAlpha = 1; g.drawImage(one, 0, 0);
      g.globalCompositeOperation = 'source-over'; g.globalAlpha = 1 - op; g.drawImage(keep, 0, 0);
    } else g.drawImage(one, 0, 0);
  }
  g.globalAlpha = 1; g.globalCompositeOperation = 'source-over';
  return cv;
}
let sc1 = null; let sc2 = null;
function scratch(w, h) { if (!sc1) sc1 = document.createElement('canvas'); if (sc1.width !== w || sc1.height !== h) { sc1.width = w; sc1.height = h; } return sc1; }
function scratch2(w, h) { if (!sc2) sc2 = document.createElement('canvas'); if (sc2.width !== w || sc2.height !== h) { sc2.width = w; sc2.height = h; } return sc2; }

// Layers used as a layer mask (and hidden for that reason) in a list of tracks.
// Layers inside groups count too, so a mask layer left outside a group stays hidden.
export function matteSources(tracks, out = new Set(), depth = 0) {
  for (const tr of tracks) for (const c of tr.clips) {
    if (c.matte && c.matte.layer && c.matte.hide !== false) out.add(c.matte.layer);
    if (c.tracks && depth < 8) matteSources(c.tracks, out, depth + 1);
  }
  return out;
}
