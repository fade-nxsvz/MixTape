// 3D model files in projects: GLB, glTF, OBJ, FBX, STL, and Blender's .blend (converted to .glb by the user's own
// Blender, see blend.js). A model is a media item of type 'model' (it isn't media MixTape can play, but the file is
// tracked like any other, so packs, missing-file checks and collaboration see it).
//
// For a .blend, the media item's path is the converted .glb (so a collaborator gets the .glb and needs no Blender)
// and `source` remembers the .blend. When the project opens and the .blend has changed since, it is converted again.
// One-step import: importModelLayer() makes a 3D scene layer holding the model, lit, at the playhead, looking
// through the timeline's 3D camera, so it moves with 3D layers and camera moves.
import { state, on, commit, makeClip, placeClip, select, localNow, applyExternal } from './state.js';
import { toast, uid, basename } from './util.js';
import { makePlace } from './scene3dhook.js';
import { prop } from './keyframes.js';

export const MODEL_EXT = ['glb', 'gltf', 'obj', 'fbx', 'stl', 'blend'];
export const isModelPath = (p) => MODEL_EXT.includes(String(p).split('.').pop().toLowerCase());
const isBlend = (p) => String(p).toLowerCase().endsWith('.blend');

// .blend → .glb. Returns the .glb path, or null (the user was told why).
export async function convertBlend(file, { quiet = false } = {}) {
  let r;
  if (!quiet) toast(`Converting ${basename(file)} with Blender…`, 'info', 60000);
  try {
    r = await window.api.blendConvert(file);
    if (r.needBlender) {
      toast('Blender isn\'t installed (or MixTape can\'t find it). Pick blender.exe, or export a .glb from Blender: File › Export › glTF 2.0.', 'warn', 9000);
      const L = await window.api.blendLocate().catch((e) => { toast(e.message || String(e), 'error'); return {}; });
      if (!L.blender) return null;
      if (!quiet) toast(`Converting ${basename(file)} with Blender…`, 'info', 60000);
      r = await window.api.blendConvert(file);
      if (r.needBlender) return null;
    }
  } catch (e) {
    toast(`${String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')}`, 'error', 10000);
    return null;
  }
  if (!quiet) toast(r.warn || (r.cached ? `Using the converted ${basename(file)}.` : `Converted ${basename(file)}. Its lights are left out (the 3D layer has its own), and procedural materials, particles and simulations may not carry over: bake them in Blender for the best match.`), r.warn ? 'warn' : 'ok', 7000);
  return r.glb;
}

// The media item for a model file (an existing one is reused). null if it couldn't be read.
export async function addModelMedia(path) {
  const P = state.project;
  const old = P.media.find((x) => x.path === path || (x.source && x.source === path));
  if (old) return old;
  let file = path; let source;
  if (isBlend(path)) { file = await convertBlend(path); if (!file) return null; source = path; }
  if (state.project !== P) return null;
  const m = { id: uid('med'), path: file, name: basename(source || file), type: 'model', duration: 0, width: 0, height: 0, hasAudio: false, ...(source ? { source } : {}) };
  P.media.push(m);
  return m;
}

// A model on the timeline in one step: a 3D scene layer with the model at its own size, two lights and a shadow
// floor, seen through the timeline's 3D camera.
export async function importModelLayer(path, { at } = {}) {
  if (!state.project) return null;
  const m = await addModelMedia(path);
  if (!m) return null;
  const S3 = await import('./scene3d.js');
  const scene = S3.makeScene();
  scene.objects = scene.objects.filter((o) => o.type !== 'box'); // keep the floor and the lights
  // glTF and Blender files are in metres, so they keep their own size and place; OBJ, FBX and STL have no fixed unit
  // (FBX is often centimetres), so those are fitted to 2 units and stood on the floor
  const keep = /\.(glb|gltf|blend)$/i.test(m.source || path);
  const mo = S3.makeObject('model', { name: m.name.replace(/\.[^.]+$/, ''), geo: { mediaId: m.id, size: 2, anim: true, own: true, fit: !keep, clip: 0 } });
  mo.t.py = prop(0);
  scene.objects.push(mo);
  scene.camMode = 'timeline';
  scene.place = makePlace(state.project);
  const c = makeClip('scene3d', { name: m.name.replace(/\.[^.]+$/, ''), start: at != null ? at : localNow(), duration: 8, extra: { scene } });
  placeClip(c); select(c.id); commit();
  return c;
}

// When a project opens: convert .blend models again if the .blend changed (quietly; the old .glb stays otherwise).
async function refreshBlends() {
  const P = state.project;
  if (!P) return;
  for (const m of P.media.filter((x) => x.type === 'model' && x.source && isBlend(x.source))) {
    if (!(await window.api.exists(m.source).catch(() => false))) continue;
    const st = await window.api.blendStatus().catch(() => ({}));
    if (!st.blender) return;
    const glb = await convertBlend(m.source, { quiet: true });
    if (glb && glb !== m.path && state.project === P) {
      applyExternal(() => { m.path = glb; delete m.missing; });
      toast(`${basename(m.source)} changed in Blender: updated.`, 'ok');
    }
  }
}
export function initModels() { on('load', () => { refreshBlends().catch((e) => console.warn('blend refresh', e)); }); }
