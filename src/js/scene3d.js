// 3D scenes: a 'scene3d' layer holds a small three.js scene (shapes, 3D text, pictures, imported models, lights and
// a camera). Every number that moves is an ordinary keyframed property, so scenes animate on the project's own
// timeline and export like any other layer. The editor (scene3d-editor.js) builds the same scene with SceneSync.
//
// clip.scene = { bg: 'transparent' | '#rrggbb', env: 'studio' | 'none', shadows: bool,
//   camera: { px, py, pz, tx, ty, tz, fov },             (props; t* = where it looks)
//   camMode: 'own' (the camera above) | 'timeline' (the timeline's 3D camera layer, as 3D layers use) | 'file' (the
//            first camera saved in an imported model, e.g. a Blender camera),
//   place: { x, y, z, scale }  (props, timeline mode only: where the scene's origin sits in the timeline's 3D space,
//            in project px like 3D layers, and how many px one scene unit is),
//   objects: [{ id, name, type, visible, parent, t: { px..pz, rx..rz (deg), sx..sz }, spin: [x, y, z] (deg/s),
//               geo: { ...type settings; models: mediaId, size, fit (false = keep the size and place from the
//                      file), anim (play), clip (which animation) }, mat: { kind, color, emissive, metal, rough, glow, opacity, wire },
//               mods: { array: { n, dx, dy, dz }, mirror: '' | 'x' | 'y' | 'z', outline: width, outlineColor },
//               light: { kind, color, intensity, shadow } }] }
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';
import { prop, evalProp } from './keyframes.js';
import { state, emit, newProject, loadProjectData, saveProject, makeClip, commit, media as mediaById } from './state.js';
import { uid, mediaUrl, toast, deepClone } from './util.js';

export { THREE };
const D2R = Math.PI / 180;
const ev = (p, t, d = 0) => { const v = evalProp(p, t); return typeof v === 'number' && Number.isFinite(v) ? v : d; };

// ---------- data ----------
const xf = (x = 0, y = 0, z = 0) => ({ px: prop(x), py: prop(y), pz: prop(z), rx: prop(0), ry: prop(0), rz: prop(0), sx: prop(1), sy: prop(1), sz: prop(1) });
const mat = (o = {}) => ({ kind: 'standard', color: '#d9dde3', emissive: '#ffffff', metal: prop(0.1), rough: prop(0.45), glow: prop(0), opacity: prop(1), wire: false, ...o }); // content colour
export const PRIMS = {
  box: ['Cube', { w: 1, h: 1, d: 1, bevel: 0.06 }], sphere: ['Sphere', { r: 0.6 }], cylinder: ['Cylinder', { r: 0.5, h: 1.2 }],
  cone: ['Cone', { r: 0.6, h: 1.2 }], torus: ['Torus', { r: 0.5, tube: 0.18 }], knot: ['Knot', { r: 0.45, tube: 0.14, p: 2, q: 3 }],
  capsule: ['Capsule', { r: 0.4, h: 0.8 }], ico: ['Gem', { r: 0.6, detail: 0 }], plane: ['Plane', { w: 4, h: 4 }],
};
export const LIGHTS = { dir: 'Sun', point: 'Point light', spot: 'Spotlight', hemi: 'Sky light', ambient: 'Ambient' };
export const MATS = [['standard', 'Standard'], ['toon', 'Toon (anime)'], ['glass', 'Glass'], ['metal', 'Chrome'], ['unlit', 'Flat colour'], ['normal', 'Rainbow normals'], ['shadow', 'Shadow catcher']];

export function makeObject(type, o = {}) {
  const base = { id: uid('o3'), type, visible: true, parent: null, t: xf(0, 0.5, 0), spin: [0, 0, 0], mods: { array: { n: 1, dx: 1.5, dy: 0, dz: 0 }, mirror: '', outline: 0, outlineColor: '#000000' } }; // content colour
  if (PRIMS[type]) return { ...base, name: PRIMS[type][0], geo: { ...PRIMS[type][1] }, mat: mat(), ...o };
  if (type === 'text') return { ...base, name: 'Text', geo: { text: 'MixTape', font: 'Arial', weight: 700, size: 0.8, depth: 0.25, bevel: 0.02 }, mat: mat({ color: '#2ee6a6' }), ...o }; // content colour
  if (type === 'image') return { ...base, name: 'Picture', geo: { mediaId: null, w: 2 }, mat: mat({ kind: 'unlit', color: '#ffffff' }), ...o }; // content colour
  if (type === 'model') return { ...base, name: 'Model', geo: { mediaId: null, size: 2, anim: true, own: true }, mat: mat(), ...o };
  if (type === 'light') {
    const kind = o.kind || 'dir';
    const l = { ...base, name: LIGHTS[kind], t: xf(3, 5, 4), light: { kind, color: '#ffffff', intensity: prop(kind === 'ambient' ? 0.3 : kind === 'hemi' ? 0.8 : kind === 'dir' ? 2.2 : 15), shadow: kind === 'dir' }, ...o }; // content colour
    delete l.kind;
    return l;
  }
  throw new Error(`unknown 3D object ${type}`);
}
export function makeScene() {
  const floor = makeObject('plane', { name: 'Floor', t: xf(0, 0, 0), mat: mat({ kind: 'shadow' }) });
  floor.t.rx = prop(-90);
  return {
    bg: 'transparent', env: 'studio', shadows: true,
    camera: { px: prop(3.2), py: prop(2.2), pz: prop(5.2), tx: prop(0), ty: prop(0.5), tz: prop(0), fov: prop(40) },
    objects: [floor, { ...makeObject('box'), spin: [0, 30, 0] }, makeObject('light', { kind: 'dir' }), makeObject('light', { kind: 'hemi', t: xf(0, 6, 0) })],
  };
}
export { makePlace } from './scene3dhook.js';
export function cloneObject(o) { const c = deepClone(o); c.id = uid('o3'); c.name = `${o.name} copy`; return c; }

// New project: one 3D scene layer filling the frame.
export async function newScene3d({ file: at } = {}) {
  const d = new Date();
  const p = newProject({ name: `3D ${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`, aspect: '16:9', fps: 30 });
  p.kind = 'scene3d';
  const file = at || await window.api.newProjectPath(p.name);
  p.name = file.split(/[\\/]/).pop().replace(/\.mixtape$/, '');
  loadProjectData(p, file);
  const c = makeClip('scene3d', { name: '3D scene', start: 0, duration: 8, extra: { scene: makeScene() } });
  state.project.tracks[0].clips.push(c);
  commit();
  await saveProject();
  return c.id;
}

// ---------- assets ----------
const texCache = new Map();
function texture(path) {
  if (!texCache.has(path)) texCache.set(path, new Promise((res, rej) => new THREE.TextureLoader().load(mediaUrl(path), (t) => { t.colorSpace = THREE.SRGBColorSpace; res(t); }, undefined, rej)));
  return texCache.get(path);
}
const modelCache = new Map();
export const MODEL_EXT = ['glb', 'gltf', 'obj', 'fbx', 'stl'];
function loadModel(path) {
  if (!modelCache.has(path)) {
    const ext = path.split('.').pop().toLowerCase(); const url = mediaUrl(path);
    const p = new Promise((res, rej) => {
      if (ext === 'glb' || ext === 'gltf') new GLTFLoader().load(url, (g) => res({ scene: g.scene, anims: g.animations || [], cameras: g.cameras || [] }), undefined, rej);
      else if (ext === 'obj') new OBJLoader().load(url, (o) => res({ scene: o, anims: [] }), undefined, rej);
      else if (ext === 'fbx') new FBXLoader().load(url, (o) => res({ scene: o, anims: o.animations || [] }), undefined, rej);
      else if (ext === 'stl') new STLLoader().load(url, (g) => { g.computeVertexNormals(); res({ scene: new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: 0xcccccc })), anims: [] }); }, undefined, rej);
      else rej(new Error(`Can't read .${ext} models`));
    });
    modelCache.set(path, p);
  }
  return modelCache.get(path);
}

// 3D text from any font the app can draw (installed or added in MixTape): the text is drawn big, its outline traced
// (marching squares), and the outline extruded.
const textCache = new Map();
const RH = 160; // raster height of one line in px
function traceText(text, font, weight) {
  const key = `${font}|${weight}|${text}`;
  if (textCache.has(key)) return textCache.get(key);
  const lines = String(text || ' ').split('\n');
  const g0 = document.createElement('canvas').getContext('2d');
  const css = `${weight} ${RH}px "${font}", Arial, sans-serif`;
  g0.font = css;
  const W = Math.ceil(Math.max(...lines.map((l) => g0.measureText(l).width), 1) + RH * 0.4); const H = Math.ceil(lines.length * RH * 1.2 + RH * 0.4);
  const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  const g = cv.getContext('2d', { willReadFrequently: true });
  g.font = css; g.fillStyle = '#fff'; g.textBaseline = 'middle'; g.textAlign = 'center';
  lines.forEach((l, i) => g.fillText(l, W / 2, RH * 0.2 + RH * 0.6 + i * RH * 1.2));
  const d = g.getImageData(0, 0, W, H).data;
  const a = (x, y) => (x < 0 || y < 0 || x >= W || y >= H ? 0 : d[(y * W + x) * 4 + 3] / 255);
  // marching squares: segments between edge crossings, linked into loops
  const segs = new Map(); const kp = (p) => `${p[0].toFixed(2)},${p[1].toFixed(2)}`;
  const cross = (x0, y0, v0, x1, y1, v1) => { const t = (0.5 - v0) / (v1 - v0); return [x0 + (x1 - x0) * t, y0 + (y1 - y0) * t]; };
  for (let y = -1; y < H; y++) for (let x = -1; x < W; x++) {
    const v = [a(x, y), a(x + 1, y), a(x + 1, y + 1), a(x, y + 1)];
    const c = (v[0] > 0.5 ? 8 : 0) | (v[1] > 0.5 ? 4 : 0) | (v[2] > 0.5 ? 2 : 0) | (v[3] > 0.5 ? 1 : 0);
    if (c === 0 || c === 15) continue;
    const T = () => cross(x, y, v[0], x + 1, y, v[1]); const R = () => cross(x + 1, y, v[1], x + 1, y + 1, v[2]);
    const B = () => cross(x, y + 1, v[3], x + 1, y + 1, v[2]); const L = () => cross(x, y, v[0], x, y + 1, v[3]);
    // segments run with the inside on one consistent side
    const table = { 1: [[L, B]], 2: [[B, R]], 3: [[L, R]], 4: [[R, T]], 5: [[L, T], [R, B]], 6: [[B, T]], 7: [[L, T]], 8: [[T, L]], 9: [[T, B]], 10: [[T, R], [B, L]], 11: [[T, R]], 12: [[R, L]], 13: [[R, B]], 14: [[B, L]] };
    for (const [f, t] of table[c]) { const p = f(); const q = t(); segs.set(kp(p), { p, q }); }
  }
  const loops = [];
  while (segs.size) {
    const [k0, s0] = segs.entries().next().value; segs.delete(k0);
    const pts = [s0.p]; let q = s0.q;
    for (let n = 0; n < 200000; n++) { const s = segs.get(kp(q)); if (!s) break; segs.delete(kp(q)); pts.push(s.p); q = s.q; }
    if (pts.length > 4) loops.push(simplify(pts, 0.35));
  }
  // nesting decides outlines (even depth) and holes (odd depth)
  const inside = (pt, poly) => { let c = false; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) { const [xi, yi] = poly[i]; const [xj, yj] = poly[j]; if ((yi > pt[1]) !== (yj > pt[1]) && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi) c = !c; } return c; };
  const depth = loops.map((l, i) => loops.reduce((n, o, j) => n + (j !== i && inside(l[0], o) ? 1 : 0), 0));
  const area = (l) => Math.abs(l.reduce((s, p, i) => { const q = l[(i + 1) % l.length]; return s + p[0] * q[1] - q[0] * p[1]; }, 0) / 2);
  const toV = (l) => l.map(([x, y]) => new THREE.Vector2((x - W / 2) / RH, (H / 2 - y) / RH));
  const shapes = [];
  loops.forEach((l, i) => {
    if (depth[i] % 2) return;
    const pts = toV(l); if (THREE.ShapeUtils.isClockWise(pts)) pts.reverse();
    const sh = new THREE.Shape(pts);
    loops.forEach((h, j) => {
      if (depth[j] !== depth[i] + 1 || !inside(h[0], l)) return;
      // the smallest outline around it owns the hole
      const owner = loops.map((o, k) => [o, k]).filter(([o, k]) => depth[k] === depth[i] && inside(h[0], o)).sort((x, y) => area(x[0]) - area(y[0]))[0];
      if (owner && owner[1] !== i) return;
      const hp = toV(h); if (!THREE.ShapeUtils.isClockWise(hp)) hp.reverse();
      sh.holes.push(new THREE.Path(hp));
    });
    shapes.push(sh);
  });
  textCache.set(key, shapes);
  return shapes;
}
function simplify(pts, eps) {
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length); keep[0] = 1; keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop(); const [ax, ay] = pts[a]; const [bx, by] = pts[b];
    const dx = bx - ax; const dy = by - ay; const L = Math.hypot(dx, dy) || 1;
    let md = 0; let mi = -1;
    for (let i = a + 1; i < b; i++) { const d = Math.abs(dy * pts[i][0] - dx * pts[i][1] + bx * ay - by * ax) / L; if (d > md) { md = d; mi = i; } }
    if (md > eps && mi > 0) { keep[mi] = 1; stack.push([a, mi], [mi, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}

// ---------- materials and geometry ----------
let toonRamp = null;
function makeMaterial(m) {
  const color = new THREE.Color(m.color || '#cccccc');
  switch (m.kind) {
    case 'toon': {
      if (!toonRamp) { toonRamp = new THREE.DataTexture(new Uint8Array([90, 90, 90, 255, 180, 180, 180, 255, 255, 255, 255, 255]), 3, 1); toonRamp.minFilter = toonRamp.magFilter = THREE.NearestFilter; toonRamp.needsUpdate = true; }
      return new THREE.MeshToonMaterial({ color, gradientMap: toonRamp });
    }
    case 'glass': return new THREE.MeshPhysicalMaterial({ color, transmission: 1, thickness: 0.6, ior: 1.45, roughness: 0.05, metalness: 0 });
    case 'metal': return new THREE.MeshStandardMaterial({ color, metalness: 1, roughness: 0.15 });
    case 'unlit': return new THREE.MeshBasicMaterial({ color, toneMapped: false });
    case 'normal': return new THREE.MeshNormalMaterial();
    case 'shadow': return new THREE.ShadowMaterial({ opacity: 0.35 });
    default: return new THREE.MeshStandardMaterial({ color });
  }
}
function primGeometry(type, g) {
  switch (type) {
    case 'box': return g.bevel > 0 ? new RoundedBoxGeometry(g.w, g.h, g.d, 4, Math.min(g.bevel, Math.min(g.w, g.h, g.d) / 2 - 1e-3)) : new THREE.BoxGeometry(g.w, g.h, g.d);
    case 'sphere': return new THREE.SphereGeometry(g.r, 48, 32);
    case 'cylinder': return new THREE.CylinderGeometry(g.r, g.r, g.h, 48);
    case 'cone': return new THREE.ConeGeometry(g.r, g.h, 48);
    case 'torus': return new THREE.TorusGeometry(g.r, g.tube, 24, 72);
    case 'knot': return new THREE.TorusKnotGeometry(g.r, g.tube, 160, 20, g.p, g.q);
    case 'capsule': return new THREE.CapsuleGeometry(g.r, g.h, 8, 24);
    case 'ico': return new THREE.IcosahedronGeometry(g.r, g.detail);
    case 'plane': return new THREE.PlaneGeometry(g.w, g.h);
    default: return new THREE.BoxGeometry(1, 1, 1);
  }
}
const disposeTree = (o) => o.traverse((n) => { if (n.geometry && !n.userData.shared) n.geometry.dispose(); if (n.material && !n.userData.ownMat) (Array.isArray(n.material) ? n.material : [n.material]).forEach((m) => m.dispose()); });

// ---------- scene sync ----------
// Keeps a THREE.Scene in step with clip.scene at a time. Structure changes rebuild an object; numbers update in place.
export class SceneSync {
  constructor() {
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(40, 16 / 9, 0.05, 1000);
    this.nodes = new Map();
    this.pending = new Set();
    this.onAsync = null;
    this.envFor = null;
  }
  wait(p) { this.pending.add(p); p.catch(() => {}).finally(() => { this.pending.delete(p); if (this.onAsync) this.onAsync(); }); return p; }
  ready() { return Promise.all([...this.pending]).catch(() => {}); }

  // opts.cam3: the timeline's 3D camera at this moment (cam3d.cameraAt), opts.H: the project height (timeline mode)
  update(data, t, aspect, renderer, opts = {}) {
    const S = this.scene;
    S.background = data.bg && data.bg !== 'transparent' ? new THREE.Color(data.bg) : null;
    if (renderer && data.env === 'studio') {
      if (this.envFor !== renderer) { const pm = new THREE.PMREMGenerator(renderer); this.envTex = pm.fromScene(new RoomEnvironment(), 0.04).texture; pm.dispose(); this.envFor = renderer; }
      S.environment = this.envTex;
    } else S.environment = null;
    if (renderer) renderer.shadowMap.enabled = data.shadows !== false;

    const seen = new Set();
    for (const o of data.objects) {
      seen.add(o.id);
      const key = JSON.stringify([o.type, o.geo, o.mods, o.mat && o.mat.kind, o.mat && o.mat.wire, o.light && o.light.kind, o.light && o.light.shadow]);
      let n = this.nodes.get(o.id);
      if (!n || n.key !== key) { if (n) { n.root.removeFromParent(); disposeTree(n.root); } n = this.build(o, key); this.nodes.set(o.id, n); }
      this.apply(o, n, t);
    }
    for (const [id, n] of this.nodes) if (!seen.has(id)) { n.root.removeFromParent(); disposeTree(n.root); this.nodes.delete(id); }
    for (const o of data.objects) { // parents
      const n = this.nodes.get(o.id); const par = o.parent && this.nodes.get(o.parent);
      const want = par ? par.root : S;
      if (n.root.parent !== want) want.add(n.root);
    }
    this.mode = this.placeCamera(data, t, aspect, opts);
  }

  // The camera: the scene's own, the timeline's 3D camera, or one saved in a model file. Returns the mode used.
  placeCamera(data, t, aspect, opts) {
    const C = this.camera; C.aspect = aspect;
    const mode = data.camMode || 'own';
    if (mode === 'timeline' && opts.cam3) {
      // The timeline's 3D space is in project px with y down and z away from the viewer; three.js has y up and z
      // toward the viewer. Flipping y and z is a proper rotation, so the camera's roll and handedness survive.
      const P = data.place || {}; const cam = opts.cam3;
      const S = Math.max(1e-3, ev(P.scale, t, (opts.H || 1080) / 4.5));
      const o = [ev(P.x, t), ev(P.y, t), ev(P.z, t)];
      C.position.set((cam.pos[0] - o[0]) / S, -(cam.pos[1] - o[1]) / S, -(cam.pos[2] - o[2]) / S);
      const r = cam.right; const d = cam.down; const f = cam.fwd;
      const m = new THREE.Matrix4().makeBasis(new THREE.Vector3(r[0], -r[1], -r[2]), new THREE.Vector3(-d[0], d[1], d[2]), new THREE.Vector3(-f[0], f[1], f[2]));
      C.quaternion.setFromRotationMatrix(m);
      C.fov = Math.max(1, Math.min(170, 2 * Math.atan((opts.H || 1080) / 2 / cam.zoom) / D2R));
      const dist = cam.zoom / S; // the default camera's distance in scene units
      C.near = Math.max(1e-3, dist / 2000); C.far = Math.max(1000, dist * 50);
      C.updateProjectionMatrix();
      return 'timeline';
    }
    if (mode === 'file') {
      const n = [...this.nodes.values()].find((x) => x.fileCam);
      if (n) {
        this.scene.updateMatrixWorld(true);
        const fc = n.fileCam; const pos = new THREE.Vector3(); const q = new THREE.Quaternion(); const sc = new THREE.Vector3();
        fc.matrixWorld.decompose(pos, q, sc);
        C.position.copy(pos); C.quaternion.copy(q);
        C.fov = fc.isPerspectiveCamera ? fc.fov : 40;
        C.near = 0.01; C.far = 5000;
        C.updateProjectionMatrix();
        return 'file';
      }
    }
    const cam = data.camera;
    C.position.set(ev(cam.px, t), ev(cam.py, t, 2), ev(cam.pz, t, 5));
    C.lookAt(ev(cam.tx, t), ev(cam.ty, t), ev(cam.tz, t));
    C.fov = Math.max(5, Math.min(140, ev(cam.fov, t, 40))); C.near = 0.05; C.far = 1000;
    C.updateProjectionMatrix();
    return 'own';
  }

  build(o, key) {
    const root = new THREE.Group(); root.userData.objId = o.id;
    const n = { root, key, mats: [], light: null, mixer: null };
    const finish = (unit) => {
      // modifiers: outline (inverted hull), mirror, array
      if (o.mods && o.mods.outline > 0) unit.traverse((m) => { if (m.isMesh && !m.userData.hull) { const h = new THREE.Mesh(m.geometry, new THREE.MeshBasicMaterial({ color: o.mods.outlineColor || '#000', side: THREE.BackSide })); h.userData = { hull: true, shared: true }; h.scale.setScalar(1 + o.mods.outline); m.add(h); } });
      let body = unit;
      const mir = o.mods && o.mods.mirror;
      if (mir) { body = new THREE.Group(); const c = unit.clone(); c.scale[mir] = -1; c.position[mir] = 0; body.add(unit, c); c.traverse((m) => { m.userData.shared = true; m.userData.ownMat = true; }); }
      const arr = o.mods && o.mods.array;
      if (arr && arr.n > 1) {
        const g = new THREE.Group(); g.add(body);
        for (let i = 1; i < Math.min(200, arr.n); i++) { const c = body.clone(); c.position.set(arr.dx * i, arr.dy * i, arr.dz * i); c.traverse((m) => { m.userData.shared = true; m.userData.ownMat = true; }); g.add(c); }
        body = g;
      }
      root.add(body);
    };
    const meshOf = (geo) => { const m = makeMaterial(o.mat); m.wireframe = !!o.mat.wire; n.mats.push(m); const mesh = new THREE.Mesh(geo, m); mesh.castShadow = o.mat.kind !== 'shadow'; mesh.receiveShadow = true; return mesh; };
    if (PRIMS[o.type]) finish(meshOf(primGeometry(o.type, o.geo)));
    else if (o.type === 'text') {
      const g = o.geo; const fontStr = `${g.weight} ${RH}px "${g.font}"`;
      const make = () => {
        const shapes = traceText(g.text, g.font, g.weight);
        const geo = new THREE.ExtrudeGeometry(shapes, { depth: g.depth / g.size, bevelEnabled: g.bevel > 0, bevelThickness: g.bevel / g.size, bevelSize: (g.bevel / g.size) * 0.8, bevelSegments: 3, curveSegments: 2 });
        geo.translate(0, 0, -g.depth / g.size / 2); geo.scale(g.size, g.size, g.size);
        finish(meshOf(geo));
      };
      if (document.fonts.check(fontStr)) make();
      else this.wait(document.fonts.load(fontStr).then(() => { if (this.nodes.get(o.id) === n) make(); }));
    } else if (o.type === 'image') {
      const m = mediaById(o.geo.mediaId);
      const ar = m && m.width ? m.height / m.width : 1;
      const mesh = meshOf(new THREE.PlaneGeometry(o.geo.w, o.geo.w * ar)); mesh.material.side = THREE.DoubleSide; mesh.material.transparent = true;
      finish(mesh);
      if (m) this.wait(texture(m.path).then((tx) => { mesh.material.map = tx; mesh.material.needsUpdate = true; }));
    } else if (o.type === 'model') {
      const m = mediaById(o.geo.mediaId);
      if (m) this.wait(loadModel(m.path).then((res) => {
        if (this.nodes.get(o.id) !== n) return;
        const c = SkeletonUtils.clone(res.scene);
        const wrap = new THREE.Group(); wrap.add(c);
        if (o.geo.fit !== false) { // fit to Size and stand it on the floor; fit: false keeps the file's own size and place
          const box = new THREE.Box3().setFromObject(c); const size = box.getSize(new THREE.Vector3()); const ctr = box.getCenter(new THREE.Vector3());
          c.position.sub(new THREE.Vector3(ctr.x, box.min.y, ctr.z)); wrap.scale.setScalar(o.geo.size / Math.max(size.x, size.y, size.z, 1e-6));
        }
        c.traverse((x) => { if (x.isCamera && !n.fileCam) n.fileCam = x; });
        n.anims = res.anims.map((a) => a.name || 'Animation');
        c.traverse((x) => { if (x.isMesh) { x.castShadow = true; x.receiveShadow = true; x.userData.shared = true; if (o.geo.own) x.userData.ownMat = true; else { x.material = makeMaterial(o.mat); n.mats.push(x.material); } } });
        const ai = Math.min(res.anims.length - 1, Math.max(0, o.geo.clip | 0));
        if (res.anims.length && o.geo.anim) { n.mixer = new THREE.AnimationMixer(c); n.mixer.clipAction(res.anims[ai]).play(); }
        finish(wrap);
      }).catch((e) => toast(`Couldn't load the model: ${e.message || e}`, 'error')));
    } else if (o.type === 'light') {
      const L = o.light; let l;
      if (L.kind === 'dir') { l = new THREE.DirectionalLight(); l.castShadow = !!L.shadow; l.shadow.mapSize.set(2048, 2048); Object.assign(l.shadow.camera, { left: -8, right: 8, top: 8, bottom: -8, near: 0.1, far: 50 }); l.shadow.bias = -0.0004; l.shadow.normalBias = 0.02; }
      else if (L.kind === 'point') { l = new THREE.PointLight(); l.castShadow = !!L.shadow; }
      else if (L.kind === 'spot') { l = new THREE.SpotLight(); l.angle = 0.5; l.penumbra = 0.4; l.castShadow = !!L.shadow; }
      else if (L.kind === 'hemi') l = new THREE.HemisphereLight(0xffffff, 0x444450);
      else l = new THREE.AmbientLight();
      n.light = l; root.add(l);
      if (l.target) { this.scene.add(l.target); n.target = l.target; }
    }
    return n;
  }

  apply(o, n, t) {
    const T = o.t; const sp = o.spin || [0, 0, 0];
    n.root.visible = o.visible !== false;
    n.root.position.set(ev(T.px, t), ev(T.py, t), ev(T.pz, t));
    n.root.rotation.set((ev(T.rx, t) + sp[0] * t) * D2R, (ev(T.ry, t) + sp[1] * t) * D2R, (ev(T.rz, t) + sp[2] * t) * D2R);
    n.root.scale.set(ev(T.sx, t, 1), ev(T.sy, t, 1), ev(T.sz, t, 1));
    if (o.mat) for (const m of n.mats) {
      if (m.color && o.mat.kind !== 'shadow' && !m.map) m.color.set(o.mat.color);
      if ('metalness' in m && o.mat.kind === 'standard') { m.metalness = ev(o.mat.metal, t); m.roughness = ev(o.mat.rough, t, 0.5); }
      if (m.emissive) { m.emissive.set(o.mat.emissive || '#ffffff'); m.emissiveIntensity = ev(o.mat.glow, t); }
      const op = Math.max(0, Math.min(1, ev(o.mat.opacity, t, 1)));
      if (o.mat.kind !== 'shadow') { m.opacity = op; m.transparent = op < 1 || !!m.map; }
    }
    if (n.light) {
      n.light.color.set(o.light.color); n.light.intensity = ev(o.light.intensity, t, 1);
      if (n.target) { n.target.position.set(0, 0, 0); n.target.updateMatrixWorld(); }
    }
    if (n.mixer) n.mixer.setTime(t);
  }
}

// ---------- rendering for the compositor ----------
let R = null;
const syncs = new Map(); // clip id → SceneSync
function rendererFor() {
  if (!R) {
    R = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true, premultipliedAlpha: false });
    R.outputColorSpace = THREE.SRGBColorSpace; R.toneMapping = THREE.ACESFilmicToneMapping; R.shadowMap.type = THREE.PCFSoftShadowMap;
    R.setClearColor(0x000000, 0);
  }
  return R;
}
function syncFor(clip) {
  let s = syncs.get(clip.id);
  if (!s) { s = new SceneSync(); s.onAsync = () => emit('time', state.time); syncs.set(clip.id, s); }
  return s;
}
export function renderClip(clip, t, project, q = 1, opts = {}) {
  if (!clip.scene) return null;
  const r = rendererFor();
  const w = Math.max(2, Math.round(project.width * q)); const h = Math.max(2, Math.round(project.height * q));
  if (r.domElement.width !== w || r.domElement.height !== h) r.setSize(w, h, false);
  const s = syncFor(clip);
  s.update(clip.scene, t, project.width / project.height, r, { ...opts, H: project.height });
  r.render(s.scene, s.camera);
  return { canvas: r.domElement };
}
export function install(S3D) {
  S3D.render = renderClip;
  S3D.ready = (clip) => { const s = syncFor(clip); s.update(clip.scene, 0, state.project.width / state.project.height, rendererFor()); return s.ready(); };
}
