// Masks.
// Shape masks: shapes drawn in the layer's own space (they move, scale and rotate with the layer) that cut it out.
//   Each mask is keyframeable (position, size, rotation, feather, expansion, opacity) and combines with the ones
//   above it by Add, Subtract or Intersect, optionally inverted.
// Layer masks (track mattes): another layer's alpha or brightness decides where this layer shows.
import { prop, evalProp } from './keyframes.js';
import { shapeD, SHAPE_LIST, SHAPE_DEFAULTS } from './shapes.js';
import { uid } from './util.js';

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
export function activeMasks(clip) { return (clip.masks || []).filter((m) => m.on !== false); }

// Mask geometry at local time lt, in the layer's local pixels (origin at the layer's centre, y down).
export function maskShapeAt(m, lt) {
  const ex = evalProp(m.expand, lt) * 2;
  const w = Math.max(1, evalProp(m.w, lt) + ex); const h = Math.max(1, evalProp(m.h, lt) + ex);
  return { x: evalProp(m.x, lt), y: evalProp(m.y, lt), w, h, rot: (evalProp(m.rotation, lt) * Math.PI) / 180, d: shapeD({ type: m.type, w, h, radius: m.radius, points: m.points, inner: m.inner }) };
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
export function matteSources(tracks) {
  const out = new Set();
  for (const tr of tracks) for (const c of tr.clips) if (c.matte && c.matte.layer && c.matte.hide !== false) out.add(c.matte.layer);
  return out;
}
