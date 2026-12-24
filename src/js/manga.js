// Manga / comic panel projects: bring one still picture to life without drawing frames.
// The workflow follows the usual Alight Motion manga edit: cut the panel into parts (hair, arms, eyes, cloth), fill
// the panel behind them, set each part's pivot where it attaches, link parts to each other, then give each part a
// small looping motion (sway, breathe, blink, hair and cloth waves, bends, glow, shade) and a slow camera drift.
// Every motion loops: its keys start and end on the same value at 0 and at the loop length.
//
// Clips made here carry c.manga: 'base' (the panel), 'part', 'camera' (the drift null) or 'shade'.
// Where the tools work (the scope): in a manga project, the whole project (kind: 'manga', loop in seconds). In any
// other project, one manga panel: a group with group.manga = { loop } ("Make a manga panel" turns a picture into
// one, and a manga project added as a layer arrives as one). Each panel has its own parts, fill, camera and loop.
// Motion keys repeat (prop.cyc = the loop), so a panel stretched on the timeline keeps moving.
import { state, commit, emit, select, selectedClip, findClip, makeClip, newTrack, newProject, loadProjectData, saveProject, media as mediaById, walkClips, ctxGroups } from './state.js';
import { el, icon, toast, mediaUrl, basename } from './util.js';
import { prop, setKey, evalProp, hasKeys, scaleKeys, forEachProp } from './keyframes.js';
import { newEffect } from './ops.js';
import { setParent, parentCandidates, groupClips } from './layers.js';
import { localMatrix, apply } from './xform.js';
import { DEFAULT_SHAPE } from './presets.js';

const even = (n) => Math.max(2, Math.round(n / 2) * 2);
export const isManga = () => !!(state.project && state.project.kind === 'manga');
// The manga panel group the selection is in (or is, or the open group is), in a normal project.
export function panelGroup() {
  if (!state.project || isManga()) return null;
  let f = findClip(state.sel);
  if (f && f.clip.kind === 'group' && f.clip.manga) return f.clip;
  while (f && f.owner) { if (f.owner.manga) return f.owner; f = findClip(f.owner.id); }
  return ctxGroups().reverse().find((g) => g.manga) || null;
}
function scope() {
  if (!state.project) return null;
  if (isManga()) return { tracks: state.project.tracks, group: null, loop: state.project.loop || 4 };
  const g = panelGroup();
  return g ? { tracks: g.tracks, group: g, loop: (g.manga && g.manga.loop) || 4 } : null;
}
export const loopLen = () => { const s = scope(); return (s && s.loop) || 4; };
// How long clips made here last: the loop in a manga project, the whole panel group elsewhere.
const spanLen = () => { const s = scope(); return s && s.group ? s.group.duration : loopLen(); };
const mangaClips = (kind) => { const s = scope(); const out = []; if (s) walkClips((c) => { if (c.manga && (!kind || c.manga === kind)) out.push(c); }, s.tracks); return out; };
const baseClip = () => mangaClips('base')[0] || null;

// ---------- new project ----------
// A project the size of the picture (long side at most 1920), with the picture as the panel layer.
export async function newMangaProject(path, { file: at } = {}) {
  const info = await window.api.probe(path).catch(() => null);
  if (!info || !info.width || !info.height) { toast('Pick a picture: PNG, JPG or WebP.', 'warn'); return false; }
  const k = Math.min(1, 1920 / Math.max(info.width, info.height));
  const stem = basename(path).replace(/\.[^.]+$/, '') || 'Panel';
  const p = newProject({ name: stem, aspect: 'custom', fps: 30 });
  p.width = even(info.width * k); p.height = even(info.height * k);
  p.kind = 'manga'; p.loop = 4;
  const file = at || await window.api.newProjectPath(stem);
  p.name = basename(file).replace(/\.mixtape$/, '');
  loadProjectData(p, file);
  const { importPaths, fitFor } = await import('./media.js');
  const [m] = await importPaths([path]);
  if (!m || m.type !== 'image') { toast('That file is not a picture MixTape can read.', 'error'); return false; }
  const c = makeClip('image', { name: 'Panel', mediaId: m.id, start: 0, duration: p.loop, fit: fitFor(m, 'fill') });
  c.fitMode = 'fill'; c.manga = 'base';
  state.project.tracks[0].clips.push(c);
  commit();
  await saveProject();
  return true;
}

// ---------- picture helpers ----------
async function loadImage(path) {
  const img = new Image(); img.crossOrigin = 'anonymous'; img.src = mediaUrl(path);
  await img.decode();
  return img;
}
// Box around the visible pixels of a picture, in 0..1 picture coordinates [x0, y0, x1, y1].
async function alphaBox(path) {
  const img = await loadImage(path);
  const s = Math.min(1, 400 / Math.max(img.naturalWidth, img.naturalHeight));
  const w = Math.max(1, Math.round(img.naturalWidth * s)); const h = Math.max(1, Math.round(img.naturalHeight * s));
  const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
  const g = cv.getContext('2d', { willReadFrequently: true }); g.drawImage(img, 0, 0, w, h);
  const d = g.getImageData(0, 0, w, h).data;
  let x0 = w; let y0 = h; let x1 = -1; let y1 = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (d[(y * w + x) * 4 + 3] > 24) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  if (x1 < 0) return [0, 0, 1, 1];
  return [x0 / w, y0 / h, (x1 + 1) / w, (y1 + 1) / h];
}

// ---------- parts ----------
// A cut-out part goes on its own track at the top, lined up with the panel (parts are saved at the panel's size).
export async function addPart(file, name) {
  const b = baseClip();
  const bm = b && mediaById(b.mediaId);
  if (!b || !bm) { toast('This project has no panel layer to cut from.', 'warn'); return null; }
  const { importPaths } = await import('./media.js');
  const [m] = await importPaths([file]);
  if (!m) return null;
  const n = mangaClips('part').length + 1;
  const c = makeClip('image', { name: name || `Part ${n}`, mediaId: m.id, start: b.start, duration: b.duration, fit: (b.fit || 1) * (bm.width / Math.max(1, m.width)) });
  c.fitMode = b.fitMode; c.manga = 'part';
  for (const k of ['x', 'y', 'scale', 'scaleX', 'scaleY', 'rotation']) c.transform[k] = prop(evalProp(b.transform[k], 0));
  if (b.parent) c.parent = b.parent; // ride on the same camera as the panel
  const tracks = scope().tracks;
  const t = newTrack('visual');
  tracks.splice(Math.max(0, tracks.findIndex((x) => x.type === 'visual')), 0, t);
  t.clips.push(c);
  try { c.partBox = await alphaBox(file); setPivot(c, 'center'); } catch (e) { console.warn('part box', e); }
  select(c.id);
  commit();
  return c;
}

export async function cutPart() {
  const b = baseClip();
  const m = b && mediaById(b.mangaSrc || b.mediaId);
  if (!m) { toast('This project has no panel picture.', 'warn'); return; }
  const { openCutout } = await import('./cutout.js');
  openCutout({ path: m.path, name: m.name, saveLabel: 'Add as part', takeSelection: true, onPart: (f) => addPart(f), onSaved: (f) => addPart(f) });
}

// Pivot (anchor) at a spot of the part's visible box, without moving the part on screen.
export const PIVOTS = [['center', 'Center'], ['top', 'Top'], ['bottom', 'Bottom'], ['left', 'Left'], ['right', 'Right']];
export function setPivot(c, where) {
  const m = mediaById(c.mediaId);
  if (!m || !m.width) return;
  const [x0, y0, x1, y1] = c.partBox || [0, 0, 1, 1];
  const cx = (x0 + x1) / 2; const cy = (y0 + y1) / 2;
  const [u, v] = { center: [cx, cy], top: [cx, y0], bottom: [cx, y1], left: [x0, cy], right: [x1, cy] }[where] || [cx, cy];
  const ax = (u - 0.5) * m.width; const ay = (v - 0.5) * m.height;
  const rest = { scale: 1, sx: 1, rot: 0, dx: 0, dy: 0 };
  const [px, py] = apply(localMatrix(c, 0, rest, null), [ax, ay]);
  const tr = c.transform;
  const dx = px - evalProp(tr.x, 0); const dy = py - evalProp(tr.y, 0);
  const shift = (p, d) => { if (hasKeys(p)) p.k.forEach((k) => { k.v += d; }); else p.v += d; };
  shift(tr.x, dx); shift(tr.y, dy);
  tr.anchorX = prop(ax); tr.anchorY = prop(ay);
  c.pivot = where;
}
// The pivot in 0..1 picture coordinates (y down).
function pivotUV(c) {
  const m = mediaById(c.mediaId);
  if (!m || !m.width) return [0.5, 0.5];
  return [evalProp(c.transform.anchorX, 0) / m.width + 0.5, evalProp(c.transform.anchorY, 0) / m.height + 0.5];
}
// Where a point of the part's picture (0..1) is on the canvas, before parents, in project px.
function canvasPoint(c, u, v) {
  const m = mediaById(c.mediaId);
  return apply(localMatrix(c, 0, { scale: 1, sx: 1, rot: 0, dx: 0, dy: 0 }, null), [(u - 0.5) * m.width, (v - 0.5) * m.height]);
}
// The middle of the part's visible box as an offset from its pivot, in canvas px (what point effect controls use).
function centerOffset(c) {
  const m = mediaById(c.mediaId);
  if (!m || !m.width) return [0, 0];
  const [x0, y0, x1, y1] = c.partBox || [0, 0, 1, 1];
  const [pu, pv] = pivotUV(c);
  const a = canvasPoint(c, (x0 + x1) / 2, (y0 + y1) / 2); const b = canvasPoint(c, pu, pv);
  return [a[0] - b[0], a[1] - b[1]];
}

// A red ellipse over the part (an eye or iris cut out on its own), multiplied in and linked to the part so it
// follows a blink. The colour and size are an ordinary shape layer's, to change in the inspector.
function addEyeColor(part) {
  const f = findClip(part.id);
  const m = mediaById(part.mediaId);
  if (!f || !m) return;
  const [x0, y0, x1, y1] = part.partBox || [0.45, 0.45, 0.55, 0.55];
  const a = canvasPoint(part, x0, y0); const b = canvasPoint(part, x1, y1);
  const w = Math.max(8, Math.abs(b[0] - a[0]) * 0.8); const h = Math.max(8, Math.abs(b[1] - a[1]) * 0.8);
  const s = makeClip('shape', { name: `${part.name} color`, start: part.start, duration: part.duration,
    extra: { shape: { ...DEFAULT_SHAPE, type: 'ellipse', w, h, fill: '#e0262f', radius: 0 } } }); // content colour
  s.blend = 'multiply'; s.manga = 'shade';
  s.transform.x = prop((a[0] + b[0]) / 2); s.transform.y = prop((a[1] + b[1]) / 2);
  s.matte = { layer: part.id, mode: 'alpha', hide: false };
  loopKeys(s.transform.opacity, [0, -25 * S(), 0]);
  const t = newTrack('visual');
  f.tracks.splice(f.ti, 0, t);
  t.clips.push(s);
  setParent(s, part.id);
}

// ---------- fill behind the parts ----------
// Paints over the panel where the parts are (grown a little), so a part that moves doesn't uncover its own copy.
// Push-pull fill: average the known pixels down a pyramid, then fill each hole from the level above.
function pushPull(px, hole, W, H) {
  const levels = [];
  let w = W; let h = H;
  // every level holds plain colours c and how much of each pixel is known, a (0..1)
  let c = new Float32Array(W * H * 3); let a = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) { a[i] = hole[i] ? 0 : 1; c[i * 3] = px[i * 4]; c[i * 3 + 1] = px[i * 4 + 1]; c[i * 3 + 2] = px[i * 4 + 2]; }
  levels.push({ w, h, c, a });
  while (w > 1 || h > 1) {
    const w2 = Math.ceil(w / 2); const h2 = Math.ceil(h / 2);
    const c2 = new Float32Array(w2 * h2 * 3); const a2 = new Float32Array(w2 * h2);
    for (let y = 0; y < h2; y++) for (let x = 0; x < w2; x++) {
      let sa = 0; let sr = 0; let sg = 0; let sb = 0; let n = 0;
      for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) {
        const X = x * 2 + i; const Y = y * 2 + j; if (X >= w || Y >= h) continue;
        const q = Y * w + X; n++; sa += a[q]; sr += c[q * 3] * a[q]; sg += c[q * 3 + 1] * a[q]; sb += c[q * 3 + 2] * a[q];
      }
      const o = y * w2 + x; a2[o] = sa / n;
      if (sa > 0) { c2[o * 3] = sr / sa; c2[o * 3 + 1] = sg / sa; c2[o * 3 + 2] = sb / sa; }
    }
    w = w2; h = h2; c = c2; a = a2;
    levels.push({ w, h, c, a });
  }
  // pull: from the top down, mix each level's colour with the (already filled) level above by how sure it is
  for (let l = levels.length - 2; l >= 0; l--) {
    const L = levels[l]; const U = levels[l + 1];
    for (let y = 0; y < L.h; y++) for (let x = 0; x < L.w; x++) {
      const o = y * L.w + x; const k = Math.min(1, L.a[o]);
      if (k >= 1) continue;
      const fx = Math.min(U.w - 1, Math.max(0, (x + 0.5) / 2 - 0.5)); const fy = Math.min(U.h - 1, Math.max(0, (y + 0.5) / 2 - 0.5));
      const x0 = Math.floor(fx); const y0 = Math.floor(fy); const x1 = Math.min(U.w - 1, x0 + 1); const y1 = Math.min(U.h - 1, y0 + 1);
      const tx = fx - x0; const ty = fy - y0;
      for (let ch = 0; ch < 3; ch++) {
        const s = (U.c[(y0 * U.w + x0) * 3 + ch] * (1 - tx) + U.c[(y0 * U.w + x1) * 3 + ch] * tx) * (1 - ty)
          + (U.c[(y1 * U.w + x0) * 3 + ch] * (1 - tx) + U.c[(y1 * U.w + x1) * 3 + ch] * tx) * ty;
        L.c[o * 3 + ch] = L.c[o * 3 + ch] * k + s * (1 - k);
      }
      L.a[o] = 1;
    }
  }
  const out = levels[0].c;
  for (let i = 0; i < W * H; i++) if (hole[i]) { px[i * 4] = out[i * 3]; px[i * 4 + 1] = out[i * 3 + 1]; px[i * 4 + 2] = out[i * 3 + 2]; px[i * 4 + 3] = 255; }
}
function grow(m, W, H, r) {
  if (r < 1) return m;
  const t = new Uint8Array(W * H); const o = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) { let last = -1e9; for (let x = 0; x < W; x++) { if (m[y * W + x]) last = x; t[y * W + x] = x - last <= r ? 1 : 0; } last = 1e9; for (let x = W - 1; x >= 0; x--) { if (m[y * W + x]) last = x; if (last - x <= r) t[y * W + x] = 1; } }
  for (let x = 0; x < W; x++) { let last = -1e9; for (let y = 0; y < H; y++) { if (t[y * W + x]) last = y; o[y * W + x] = y - last <= r ? 1 : 0; } last = 1e9; for (let y = H - 1; y >= 0; y--) { if (t[y * W + x]) last = y; if (last - y <= r) o[y * W + x] = 1; } }
  return o;
}
export async function fillBehind() {
  const b = baseClip();
  const parts = mangaClips('part').map((c) => mediaById(c.mediaId)).filter((m) => m && m.type === 'image');
  if (!b || !parts.length) { toast('Cut out a part first: the panel is filled where the parts are.', 'warn'); return; }
  const src = mediaById(b.mangaSrc || b.mediaId);
  toast('Filling behind the parts…', 'info');
  const img = await loadImage(src.path);
  const W = img.naturalWidth; const H = img.naturalHeight;
  const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  const g = cv.getContext('2d', { willReadFrequently: true });
  const hole = new Uint8Array(W * H);
  for (const m of parts) {
    g.clearRect(0, 0, W, H); g.drawImage(await loadImage(m.path), 0, 0, W, H);
    const d = g.getImageData(0, 0, W, H).data;
    for (let i = 0; i < W * H; i++) if (d[i * 4 + 3] > 24) hole[i] = 1;
  }
  g.clearRect(0, 0, W, H); g.drawImage(img, 0, 0);
  const data = g.getImageData(0, 0, W, H);
  pushPull(data.data, grow(hole, W, H, Math.max(2, Math.round(Math.max(W, H) / 600))), W, H);
  g.putImageData(data, 0, 0);
  const blob = await new Promise((r) => cv.toBlob(r, 'image/png'));
  const file = await window.api.bgSave(src.name, new Uint8Array(await blob.arrayBuffer()), 'filled');
  const { importPaths } = await import('./media.js');
  const [m] = await importPaths([file]);
  if (!m) return;
  if (!b.mangaSrc) b.mangaSrc = b.mediaId;
  b.mediaId = m.id;
  commit();
  toast('Panel filled behind the parts. Undo brings the original back.', 'ok');
}

// ---------- looping motions ----------
const STRENGTH = { subtle: 0.5, normal: 1, strong: 1.8 };
const ui = { strength: 'normal' };
const S = () => STRENGTH[ui.strength] || 1;
// Keys spread evenly over the loop; values are added to the property's value at 0, and the last equals the first.
function loopKeys(p, offs, e = 'sineInOut') {
  const L = loopLen(); const v0 = Number(evalProp(p, 0)) || 0;
  p.k = []; delete p.cyc;
  offs.forEach((d, i) => setKey(p, (L * i) / (offs.length - 1), v0 + d, e));
  p.cyc = L;
}
// Effect params with a phase that runs 0 → n over the loop (n whole turns, so the end meets the start).
function phaseLoop(p, turns) { p.k = []; delete p.cyc; setKey(p, 0, 0, 'linear'); setKey(p, loopLen(), turns, 'linear'); p.cyc = loopLen(); }
const turnsFor = () => Math.max(1, Math.round(loopLen() / 2));
function addFx(c, type, values, tag, am = false) {
  c.effects = (c.effects || []).filter((fx) => fx.manga !== tag);
  const fx = newEffect(type, values, { am });
  fx.manga = tag;
  c.effects.push(fx);
  return fx;
}

export const MOTIONS = [
  { id: 'sway', name: 'Sway', ic: 'replay', run: (c) => loopKeys(c.transform.rotation, [0, 2 * S(), 0, -2 * S(), 0]), pivot: 'Set the pivot where the part attaches' },
  { id: 'breathe', name: 'Breathe', ic: 'wave', run: (c) => { loopKeys(c.transform.scaleY, [0, 1.6 * S(), 0]); loopKeys(c.transform.scaleX, [0, 0.5 * S(), 0]); }, pivot: 'Pivot at the bottom' },
  { id: 'float', name: 'Float', ic: 'up', run: (c) => loopKeys(c.transform.y, [0, -6 * S(), 0]) },
  { id: 'blink', name: 'Blink', ic: 'eyeoff', run: (c) => {
    if (c.pivot !== 'bottom') setPivot(c, 'bottom');
    const L = loopLen(); const p = c.transform.scaleY; const v0 = Number(evalProp(p, 0)) || 100;
    const t1 = Math.max(0.2, L * 0.62); p.k = []; delete p.cyc;
    setKey(p, 0, v0, 'hold'); setKey(p, t1, v0, 'easeIn'); setKey(p, t1 + 0.07, v0 * 0.08, 'easeOut'); setKey(p, Math.min(L - 0.02, t1 + 0.19), v0, 'hold'); setKey(p, L, v0, 'hold');
    p.cyc = L;
  } },
  { id: 'hair', name: 'Hair flow', ic: 'wave', run: (c) => {
    // waves run down the hair and grow from the roots (the pivot): damping anchored there keeps the roots still
    if (!c.pivot || c.pivot === 'center') setPivot(c, 'top');
    const root = pivotUV(c);
    const fx = addFx(c, 'wave_warp', { a1d: 90, m1: 1.5, m2: 2 * S(), a2d: 90, damping: 100, dampingOrigin: 1 - root[1] }, 'hair', true);
    phaseLoop(fx.params.phase, turnsFor());
    loopKeys(c.transform.rotation, [0, 1.2 * S(), 0, -1.2 * S(), 0]);
  }, pivot: 'Pivot at the roots' },
  { id: 'face', name: 'Face nudge', ic: 'pin', run: (c) => {
    // one Pin Warp pin in the middle of the part, drifting a few pixels: the face shifts without moving its edges
    const fx = addFx(c, 'pin_warp', { pins: 1, pin1: centerOffset(c) }, 'face');
    loopKeys(fx.params.mx1, [0, 4 * S(), 0, -3 * S(), 0]); loopKeys(fx.params.my1, [0, -3 * S(), 0]);
  } },
  { id: 'eyes', name: 'Eye color', ic: 'eye', run: (c) => addEyeColor(c) },
  { id: 'cloth', name: 'Cloth ripple', ic: 'wave', run: (c) => { const fx = addFx(c, 'wave_warp', { a1d: 30, m1: 2.6, m2: 1.1 * S(), a2d: 90 }, 'cloth', true); phaseLoop(fx.params.phase, turnsFor()); } },
  { id: 'bend', name: 'Bend', ic: 'graph', run: (c) => {
    const origin = { top: 2, bottom: 3, left: 0, right: 1 }[c.pivot] ?? 3;
    const fx = addFx(c, 'bend', { origin }, 'bend'); loopKeys(fx.params.angle, [0, -8 * S(), 0, 5 * S(), 0]);
  }, pivot: 'Bends from the pivot side' },
  { id: 'glow', name: 'Glow pulse', ic: 'sparkle', run: (c) => { const fx = addFx(c, 'glow', { radius: 24, intensity: 1.2, threshold: 35 }, 'glow'); loopKeys(fx.params.intensity, [0, 1.4 * S(), 0]); } },
  { id: 'shade', name: 'Shade', ic: 'moon', run: (c) => addShade(c) },
];
export function applyMotion(id, c = selectedClip()) {
  const mo = MOTIONS.find((x) => x.id === id);
  if (!mo || !c || c.kind === 'audio') { toast('Select a part first.', 'warn'); return; }
  mo.run(c);
  (c.mangaMotions = c.mangaMotions || []).includes(id) || c.mangaMotions.push(id);
  commit();
}
// Takes away every motion this tab added: transform keys (the value at 0 stays) and the tagged effects.
export function clearMotion(c = selectedClip()) {
  if (!c) return;
  // only the keys this tab made (they repeat with the loop); keys you set yourself stay
  for (const p of Object.values(c.transform)) if (hasKeys(p) && p.cyc) { p.v = p.k[0].v; p.k = []; delete p.cyc; }
  c.effects = (c.effects || []).filter((fx) => !fx.manga);
  delete c.mangaMotions;
  commit();
}

// A dark multiply layer that shows only over the part, breathing a little.
function addShade(part) {
  const f = findClip(part.id);
  if (!f) return;
  const s = makeClip('solid', { name: `${part.name} shade`, start: part.start, duration: part.duration, extra: { color: '#1c2140' } }); // content colour
  s.blend = 'multiply'; s.manga = 'shade';
  s.matte = { layer: part.id, mode: 'alpha', hide: false };
  s.transform.opacity = prop(40);
  loopKeys(s.transform.opacity, [0, 12 * S(), 0]);
  const t = newTrack('visual');
  f.tracks.splice(f.ti, 0, t);
  t.clips.push(s);
}

// A null over everything that drifts and pushes in slowly; the panel and the parts without a parent ride on it.
export function cameraDrift() {
  if (!scope()) return;
  let cam = mangaClips('camera')[0];
  if (!cam) {
    cam = makeClip('null', { name: 'Camera', start: 0, duration: spanLen() });
    cam.manga = 'camera';
    const t = newTrack('visual');
    scope().tracks.unshift(t);
    t.clips.push(cam);
    for (const c of [baseClip(), ...mangaClips('part')]) if (c && !c.parent) setParent(c, cam.id);
  }
  // scale stays above 100 so the panel always covers the frame while it drifts
  const tr = cam.transform; const s = S();
  for (const k of ['scale', 'x', 'y']) { tr[k].k = []; tr[k].v = k === 'scale' ? 100 : 0; }
  loopKeys(tr.scale, [4, 4 + 3 * s, 4]);
  loopKeys(tr.x, [0, 10 * s, 0, -10 * s, 0]);
  loopKeys(tr.y, [0, -5 * s, 0]);
  commit();
}

// Every clip made here lasts the loop; keys stretch with it.
export function setLoop(sec) {
  const s = scope(); const old = loopLen();
  if (!s || !(sec > 0) || Math.abs(sec - old) < 1e-6) return;
  if (s.group) s.group.manga.loop = sec; else state.project.loop = sec;
  for (const c of mangaClips()) {
    scaleKeys(c, sec / old);
    forEachProp(c, (p) => { if (p.cyc) p.cyc = sec; });
    // in a manga project every clip is one loop long; in a panel group they fill the group, which stays where it is
    if (!s.group) { c.duration = sec; c.start = 0; }
  }
  commit();
}

// Turn the selected picture into a manga panel: it goes into a group of its own (the panel's scope).
export function makePanel() {
  const c = selectedClip();
  if (!c || c.kind !== 'image') { toast('Select a picture layer first.', 'warn'); return; }
  const g = groupClips([c.id]);
  if (!g) { toast('Select a picture on the timeline you are editing.', 'warn'); return; }
  g.name = `${c.name} (manga panel)`; g.manga = { loop: 4 };
  // effects and in / out animations belong to the whole panel, or parts cut out later would come loose from the picture
  g.effects = c.effects; c.effects = [];
  for (const k of ['animIn', 'animOut']) if (c[k]) { g[k] = c[k]; c[k] = { type: 'none', dur: 0.5 }; }
  c.manga = 'base';
  select(g.id); commit();
  emit('mangaui');
}

// ---------- the Animate tab ----------
export function renderManga(root) {
  const sec = (t) => root.appendChild(el('div', { class: 'lib-section-title' }, t));
  if (!scope()) { // a normal project, outside any manga panel
    const c = selectedClip();
    sec('Manga panel');
    root.appendChild(el('div', { class: 'hint' }, 'Bring a still manga or comic panel to life: cut it into parts, fill behind them and give each a small looping motion. Pick a picture layer on the timeline and make it a panel. It becomes a group of its own, so each panel in your edit has its own parts, camera and loop. Stretch the panel on the timeline and it keeps moving.'));
    root.appendChild(el('button', { class: 'btn block accent', disabled: !(c && c.kind === 'image'), title: c && c.kind === 'image' ? '' : 'Select a picture layer first', onclick: makePanel }, icon('sparkle', 15), c && c.kind === 'image' ? `Make "${c.name}" a manga panel` : 'Make a manga panel'));
    root.appendChild(el('div', { class: 'hint' }, 'Already made one in a manga project? Elements › Another project brings it in as a panel.'));
    return;
  }
  const g = scope().group;
  if (g && state.sel === g.id) { // the panel group itself is selected
    sec(g.name);
    root.appendChild(el('div', { class: 'hint' }, 'This is a manga panel. Double-click it on the timeline to open it and pick a part, or use the buttons below on the whole panel.'));
  }
  sec('Panel');
  root.appendChild(el('button', { class: 'btn block accent', title: 'Cut a part out of the panel. Each part you make becomes its own layer, lined up over the panel.', onclick: cutPart }, icon('mask', 15), 'Cut out a part'));
  root.appendChild(el('div', { class: 'field-row wrap' },
    el('button', { class: 'btn', title: 'Paint over the panel where the parts are, so moving parts don\'t show a copy of themselves underneath', onclick: fillBehind }, icon('sparkle', 15), 'Fill behind parts'),
    el('button', { class: 'btn', title: 'Slow drift and push-in over the whole panel', onclick: cameraDrift }, icon('camera', 15), 'Camera drift')));
  const loops = el('div', { class: 'seg' });
  [2, 3, 4, 6, 8].forEach((s) => loops.append(el('button', { class: Math.abs(loopLen() - s) < 1e-6 ? 'active' : '', onclick: () => setLoop(s) }, `${s}s`)));
  root.appendChild(el('div', { class: 'manga-row' }, el('span', { class: 'muted small' }, 'Loop'), loops));

  const parts = mangaClips('part');
  sec(`Parts${parts.length ? ` · ${parts.length}` : ''}`);
  if (!parts.length) root.appendChild(el('div', { class: 'empty small' }, 'No parts yet.'));
  const list = el('div', { class: 'manga-parts' });
  parts.forEach((c) => {
    const m = mediaById(c.mediaId);
    list.append(el('button', { class: `manga-part ${state.sel === c.id ? 'active' : ''}`, onclick: () => select(c.id) },
      el('span', { class: 'mp-thumb', style: m && m.thumb ? { backgroundImage: `url(${m.thumb})` } : {} }),
      el('span', { class: 'mp-name' }, c.name),
      (c.mangaMotions || []).length ? el('span', { class: 'mp-tag mono' }, c.mangaMotions.length) : null));
  });
  root.appendChild(list);

  const c = selectedClip();
  sec(c ? `Animate · ${c.name}` : 'Animate');
  if (!c || c.kind === 'audio') { root.appendChild(el('div', { class: 'empty small' }, 'Select a part to animate it.')); return; }
  const piv = el('div', { class: 'seg' });
  PIVOTS.forEach(([v, l]) => piv.append(el('button', { class: c.pivot === v ? 'active' : '', onclick: () => { setPivot(c, v); commit(); } }, l)));
  root.appendChild(el('div', { class: 'manga-row' }, el('span', { class: 'muted small' }, 'Pivot'), piv));
  const cand = parentCandidates(c);
  const par = el('select', { class: 'manga-parent' }, el('option', { value: '' }, 'None'), ...cand.map((x) => el('option', { value: x.id }, x.name)));
  par.value = c.parent || '';
  par.onchange = () => { setParent(c, par.value || null); commit(); };
  root.appendChild(el('div', { class: 'manga-row' }, el('span', { class: 'muted small' }, 'Linked to'), par));
  const str = el('div', { class: 'seg' });
  Object.keys(STRENGTH).forEach((k) => str.append(el('button', { class: ui.strength === k ? 'active' : '', onclick: () => { ui.strength = k; emit('mangaui'); } }, k[0].toUpperCase() + k.slice(1))));
  root.appendChild(el('div', { class: 'manga-row' }, el('span', { class: 'muted small' }, 'Strength'), str));
  const grid = el('div', { class: 'manga-motions' });
  MOTIONS.forEach((mo) => {
    const on = (c.mangaMotions || []).includes(mo.id);
    grid.append(el('button', { class: `manga-motion ${on ? 'on' : ''}`, title: mo.pivot || mo.name, onclick: () => applyMotion(mo.id, c) }, icon(mo.ic, 16), el('span', {}, mo.name)));
  });
  root.appendChild(grid);
  root.appendChild(el('button', { class: 'btn block', disabled: !(c.mangaMotions || []).length && !(c.effects || []).some((fx) => fx.manga), onclick: () => clearMotion(c) }, icon('x', 14), 'Remove motion'));
}
