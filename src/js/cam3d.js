// 3D layers and the 3D camera.
// A layer marked "3D" gets a depth (Position Z) and X / Y rotation on top of its normal 2D transform,
// and is drawn with perspective through the active camera layer (or a default camera if there is none).
// World space: x right, y down, z away from the viewer, in project pixels; the default camera sits at
// z = -zoom looking at the frame centre, so a 3D layer at z = 0 looks exactly like the same 2D layer.
import { prop, evalProp } from './keyframes.js';
import { apply } from './mat.js';

const D2R = Math.PI / 180;
export const defaultZoom = (project) => Math.round((project.width / 2) / Math.tan((39.6 * D2R) / 2)); // 50 mm on a 36 mm film back

export function makeCameraProps(project) {
  const z = defaultZoom(project);
  return { x: prop(0), y: prop(0), z: prop(-z), rx: prop(0), ry: prop(0), rz: prop(0), zoom: prop(z), tx: prop(0), ty: prop(0), tz: prop(0), poi: false };
}
// Ensure a layer has its 3D properties.
export function make3D(clip) {
  const T = clip.transform;
  if (!T.z) T.z = prop(0);
  if (!T.rotX) T.rotX = prop(0);
  if (!T.rotY) T.rotY = prop(0);
  clip.threeD = true;
}

// The camera layer in effect at time t on these tracks (the topmost one that is showing).
export function activeCamera(tracks, t) {
  for (const tr of tracks) {
    if (tr.type !== 'visual' || tr.hidden) continue;
    for (const c of tr.clips) if (c.kind === 'camera' && !c.hidden && t >= c.start - 1e-9 && t < c.start + c.duration - 1e-9) return c;
  }
  return null;
}

const norm = (v) => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
function rotAxis(v, k, ang) { // Rodrigues
  const c = Math.cos(ang); const s = Math.sin(ang); const kv = cross(k, v); const kd = dot(k, v);
  return [v[0] * c + kv[0] * s + k[0] * kd * (1 - c), v[1] * c + kv[1] * s + k[1] * kd * (1 - c), v[2] * c + kv[2] * s + k[2] * kd * (1 - c)];
}
function eulerBasis(rx, ry, rz) {
  // tilt (rx) about x, pan (ry) about y, roll (rz) about the view axis
  let right = [1, 0, 0]; let down = [0, 1, 0]; let fwd = [0, 0, 1];
  const ap = (f) => { right = f(right); down = f(down); fwd = f(fwd); };
  ap((v) => rotAxis(v, [0, 0, 1], rz));
  ap((v) => rotAxis(v, [1, 0, 0], -rx));
  ap((v) => rotAxis(v, [0, 1, 0], ry));
  return { right, down, fwd };
}

// Camera at a moment: position, basis and zoom (focal length in project px).
export function cameraAt(cam, t, project) {
  if (!cam) { const z = defaultZoom(project); return { pos: [0, 0, -z], ...eulerBasis(0, 0, 0), zoom: z }; }
  const C = cam.camera; const lt = t - cam.start;
  const pos = [evalProp(C.x, lt), evalProp(C.y, lt), evalProp(C.z, lt)];
  const zoom = Math.max(10, evalProp(C.zoom, lt));
  const roll = evalProp(C.rz, lt) * D2R;
  let basis;
  if (C.poi) {
    const fwd = norm([evalProp(C.tx, lt) - pos[0], evalProp(C.ty, lt) - pos[1], evalProp(C.tz, lt) - pos[2]]);
    let right = cross([0, 1, 0], fwd);
    if (Math.hypot(...right) < 1e-6) right = [1, 0, 0];
    right = norm(right);
    let down = cross(fwd, right);
    right = rotAxis(right, fwd, roll); down = rotAxis(down, fwd, roll);
    basis = { right, down, fwd };
  } else basis = eulerBasis(evalProp(C.rx, lt) * D2R, evalProp(C.ry, lt) * D2R, roll);
  return { pos, zoom, ...basis };
}

// Project a world point. Returns [screen x, screen y (project px, centre origin), w (depth / zoom)].
export function projectPoint(cam, P) {
  const d = [P[0] - cam.pos[0], P[1] - cam.pos[1], P[2] - cam.pos[2]];
  const x = dot(d, cam.right); const y = dot(d, cam.down); const z = dot(d, cam.fwd);
  const w = z / cam.zoom;
  return [x / (Math.abs(w) < 1e-6 ? 1e-6 : w), y / (Math.abs(w) < 1e-6 ? 1e-6 : w), w];
}

// World position of a point of a 3D layer (local layer px, centre origin), given its 2D world matrix W.
export function layerPoint3D(clip, W, lt, p) {
  const T = clip.transform;
  const ax = evalProp(T.anchorX, lt) || 0; const ay = evalProp(T.anchorY, lt) || 0;
  const rx = (evalProp(T.rotX, lt) || 0) * D2R; const ry = (evalProp(T.rotY, lt) || 0) * D2R;
  let x = p[0] - ax; let y = p[1] - ay; let z = 0;
  // X rotation (tilt), then Y rotation (swing), around the anchor point
  let y2 = y * Math.cos(rx) - z * Math.sin(rx); let z2 = y * Math.sin(rx) + z * Math.cos(rx); y = y2; z = z2;
  const x2 = x * Math.cos(ry) + z * Math.sin(ry); z2 = -x * Math.sin(ry) + z * Math.cos(ry); x = x2; z = z2;
  const xy = apply(W, [x + ax, y + ay]);
  const sc = Math.sqrt(Math.abs(W[0] * W[3] - W[1] * W[2]));
  return [xy[0], xy[1], z * sc + (evalProp(T.z, lt) || 0)];
}

// Depth of a 3D layer's anchor from the camera (for sorting far to near).
export function layerDepth(clip, W, lt, cam) {
  const T = clip.transform;
  const P = layerPoint3D(clip, W, lt, [evalProp(T.anchorX, lt) || 0, evalProp(T.anchorY, lt) || 0]);
  const d = [P[0] - cam.pos[0], P[1] - cam.pos[1], P[2] - cam.pos[2]];
  return dot(d, cam.fwd);
}
