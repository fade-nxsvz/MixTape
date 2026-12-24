// Graph editor, modelled on Alight Motion's, with every animated property of the layer on one screen.
// Each property is a lane across the layer's time. Each stretch between two keyframes is drawn the way Alight
// Motion draws it: its own 0 to 1 curve (bottom = the first keyframe's value, top = the next one's). Click a stretch
// to select it (Shift+click for more), then pick a preset on the right and drag its handles in the lane.
// Any preset can be edited as points (curvepoints.js): double-click the curve to add one, drag points and handles.
// An edited curve remembers the preset it came from (key.from), which can be updated with it or put back.
// ‹ › step through the stretches of a lane, ⇄ reverses the curve, ⋯ or a right-click has the rest.
// Double-click beside the curve to edit that stretch large; Fit (or double-click the ruler) shows the whole layer again.
import { state, on, commit, selectedClip, findClip } from './state.js';
import { el, icon, clamp, toast, foldHints } from './util.js';
import { evalProp, forEachProp, hasKeys, EASINGS, BEZIER_OF, easeValue, CURVE_DEFAULTS, stutterCount } from './keyframes.js';
import { toPoints, splitAt, removePoint, movePoint, moveHandle, setPointKind, reversePoints, flipPoints, curveRange } from './curvepoints.js';
import { EFFECT_MAP, controlsOf } from './effects.js';
import { seek, pause, requestRender } from './player.js';
import { listPresets, saveCurvePreset, savePreset, deletePreset, askText } from './userpresets.js';
import { tok, tokA } from './theme.js';
const UIF = () => tok('--mono'); // the interface font, for text drawn on the canvas

const TRANSFORM_NAMES = { x: 'Position X', y: 'Position Y', scale: 'Scale', scaleX: 'Scale X', scaleY: 'Scale Y', rotation: 'Rotation', opacity: 'Opacity', anchorX: 'Anchor X', anchorY: 'Anchor Y' };
const MASK_NAMES = { x: 'Position X', y: 'Position Y', w: 'Width', h: 'Height', rotation: 'Rotation', feather: 'Feather', expand: 'Expand', opacity: 'Opacity' };
const CAMERA_NAMES = { x: 'Position X', y: 'Position Y', z: 'Position Z', tx: 'Point of interest X', ty: 'Point of interest Y', tz: 'Point of interest Z', rx: 'Tilt', ry: 'Pan', rz: 'Roll', zoom: 'Zoom (focal length)', fov: 'Field of view' };
const SCENE_NAMES = { px: 'Position X', py: 'Position Y', pz: 'Position Z', rx: 'Rotation X', ry: 'Rotation Y', rz: 'Rotation Z', sx: 'Scale X', sy: 'Scale Y', sz: 'Scale Z', rough: 'Roughness', metal: 'Metalness', opacity: 'Opacity', emissive: 'Glow', intensity: 'Brightness', x: 'Position X', y: 'Position Y', z: 'Position Z', fov: 'Field of view' };
const AUDIO_NAMES = { volume: 'Volume', pitch: 'Pitch', bass: 'Bass', mid: 'Mids', treble: 'Treble', lowCut: 'Low cut', highCut: 'High cut', reverb: 'Reverb', balance: 'Balance' };

// Curve types on the right, in Alight Motion's groups.
const BEZIER_PRESETS = [['linear', 'Linear'], ['easeIn', 'Ease in'], ['easeOut', 'Ease out'], ['easeInOut', 'Ease in & out'],
  ['sineInOut', 'Smooth'], ['expoIn', 'Expo in'], ['expoOut', 'Expo out'], ['expoInOut', 'Expo in & out'], ['backIn', 'Anticipate'], ['backOut', 'Overshoot']];
const SPECIAL = [['bounce', 'Bounce'], ['elastic', 'Elastic'], ['cyclic', 'Cyclic'], ['random', 'Random'], ['stutter', 'Stutter'], ['steps', 'Steps'], ['elasticSteps', 'Elastic steps'], ['hold', 'Hold']];
const REVERSE = { easeIn: 'easeOut', easeOut: 'easeIn', expoIn: 'expoOut', expoOut: 'expoIn', backIn: 'backOut', backOut: 'backIn' };

const LABEL_W = 150; const RULER_H = 20; const PAD_Y = 12;
// colours come from the interface theme (styles.css), read when drawing
const C = {
  get bg() { return tok('--panel'); }, get lane() { return tok('--raised'); }, get laneAlt() { return tok('--panel'); },
  get line() { return tok('--line'); }, get text() { return tok('--muted'); }, get curve() { return tok('--graph-curve'); },
  get sel() { return tok('--mask-col'); }, get selBg() { return tokA('--mask-col', 0.08); }, get handle() { return tok('--text'); },
  get param() { return tok('--mask-col'); }, get play() { return tok('--danger'); }, get key() { return tok('--graph-curve'); },
};

let panel = null; let cv = null; let wrap = null; let titleEl = null; let side = null; let typeEl = null; let menuEl = null;
let open = false;
let hover = false;
let lastIn = false; // the last click was in the graph editor, so Delete and the arrows are meant for its picked point
let sel = new Set(); // selected stretches: `${path}|${ch}|${i}` (key i to key i + 1)
let view = null; // { t0, t1 } in layer seconds; null = whole layer
let solo = null; // the lane shown alone and large: `${path}|${ch}`
let pt = -1; // the picked point of the selected stretch
// curve: each stretch as its own 0 to 1 shape (as in Alight Motion). values: what the property really does. speed: how fast it changes.
const MODES = [['curve', 'Curve', 'Each stretch as its own shape, from one keyframe to the next'], ['values', 'Values', 'The real numbers over time: a fall is drawn as a fall'], ['speed', 'Speed', 'How fast the value changes, per second (to look at; shape it in the other two)']];
let mode = MODES.some(([m]) => m === localStorage.getItem('mixtape.graphMode')) ? localStorage.getItem('mixtape.graphMode') : 'curve';
let held = null; // value ranges of the lanes, kept still while something is dragged
let overshoot = localStorage.getItem('mixtape.graphOvershoot') !== '0';
let barTicket = 0;

export function isGraphOpen() { return open; }
export function toggleGraph(force) {
  open = force === undefined ? !open : !!force;
  if (!panel) build();
  panel.classList.toggle('hidden', !open);
  const b = document.getElementById('tl-graph-btn');
  if (b) b.classList.toggle('on', open);
  if (open) { view = null; solo = null; pickDefault(); refresh(); }
}
// Open with one property's stretch under the playhead selected (from the inspector's curve button).
export function openGraphFor(clip, p) {
  if (!panel) build();
  const L = lanes(clip).find((x) => x.p === p);
  sel.clear();
  if (L) { const i = stretchAtPlayhead(clip, L); if (i >= 0) sel.add(sid(L, i)); }
  open = false; toggleGraph(true);
}

// ---------- lanes and stretches ----------
function lanes(clip) {
  const out = [];
  if (!clip) return out;
  forEachProp(clip, (p, path) => {
    if (!hasKeys(p)) return;
    const v = p.k[0].v;
    const [kind, a, b] = path.split('.');
    let name = path;
    if (kind === 'transform') name = TRANSFORM_NAMES[a] || a;
    else if (kind === 'fx') {
      const fx = (clip.effects || []).find((f) => f.id === a);
      const def = fx && EFFECT_MAP[fx.type];
      const pd = def && controlsOf(def, fx).find((q) => q.k === b);
      name = `${def ? def.name : 'Effect'} · ${pd ? pd.n : b}`;
    } else if (kind === 'mask') {
      const i = (clip.masks || []).findIndex((m) => m.id === a);
      name = `Mask ${i + 1} · ${MASK_NAMES[b] || b}`;
    } else if (kind === 'camera') name = `Camera · ${CAMERA_NAMES[a] || a}`;
    else if (kind === 'audio' || kind === 'afx') name = `Audio · ${AUDIO_NAMES[a] || a}`;
    else if (kind === 'time') name = 'Time remap (video time)';
    else if (kind === 'scene') {
      const ob = ((clip.scene || {}).objects || []).find((o) => o.id === a); const k = path.split('.').pop();
      name = `${ob ? ob.name || 'Object' : 'Scene camera'} · ${SCENE_NAMES[k] || TRANSFORM_NAMES[k] || CAMERA_NAMES[k] || k}`;
    }
    if (typeof v === 'number') out.push({ p, path, ch: -1, name });
    else if (Array.isArray(v) && v.length === 2 && typeof v[0] === 'number') out.push({ p, path, ch: 0, name: `${name} (X)` }, { p, path, ch: 1, name: `${name} (Y)` });
  });
  return out;
}
const lid = (L) => `${L.path}|${L.ch}`;
const sid = (L, i) => `${lid(L)}|${i}`;
// The lanes on screen: all of them, or the one being edited large
function shown(c) {
  const all = lanes(c); if (!solo) return all;
  const one = all.filter((L) => lid(L) === solo);
  if (!one.length) { solo = null; view = null; return all; }
  return one;
}
// The selected stretches as { L, i, a: first key, b: next key }.
function selected() {
  const out = [];
  for (const L of lanes(selectedClip())) for (let i = 0; i < L.p.k.length - 1; i++) if (sel.has(sid(L, i))) out.push({ L, i, a: L.p.k[i], b: L.p.k[i + 1] });
  return out;
}
const localTime = (c) => { const f = findClip(c.id); return state.time - (f ? f.offset : 0) - c.start; };
function stretchAtPlayhead(c, L) {
  const K = L.p.k; if (K.length < 2) return -1;
  const lt = localTime(c);
  let i = K.findIndex((k, j) => j < K.length - 1 && lt >= k.t && lt < K[j + 1].t);
  if (i < 0) i = lt >= K[K.length - 1].t ? K.length - 2 : 0;
  return i;
}
// Nothing picked yet: the stretch under the playhead in the first lane that has one.
function pickDefault() {
  const c = selectedClip();
  const all = lanes(c);
  const valid = new Set(); all.forEach((L) => L.p.k.forEach((_, i) => { if (i < L.p.k.length - 1) valid.add(sid(L, i)); }));
  sel = new Set([...sel].filter((s) => valid.has(s)));
  if (sel.size) return;
  const L = all.find((x) => x.p.k.length > 1);
  if (L) sel.add(sid(L, stretchAtPlayhead(c, L)));
}

// ---------- curves: what a stretch's shape is, copy / paste / presets ----------
// A curve is { e: type, b: [x1, y1, x2, y2] for bezier, pts for points, p: settings for bounce / elastic / stutter / steps,
// from: the preset it was edited from }.
const curveOf = (key) => {
  const c = { e: key.e || 'linear' };
  if (key.e === 'bezier' && key.b) c.b = key.b.slice();
  if (key.e === 'points' && key.pts) { c.pts = key.pts.map((q) => ({ ...q })); }
  if (key.p && CURVE_DEFAULTS[key.e]) c.p = { ...key.p };
  if (key.from) c.from = key.from;
  return c;
};
function setCurve(key, c) {
  key.e = c.e;
  if (c.e === 'bezier' && c.b) key.b = c.b.slice(); else delete key.b;
  if (c.e === 'points' && c.pts) key.pts = c.pts.map((q) => ({ ...q })); else delete key.pts;
  if (c.from && c.from !== c.e) key.from = c.from; else delete key.from;
  if (c.p) key.p = { ...c.p }; else if (CURVE_DEFAULTS[c.e]) key.p = { ...CURVE_DEFAULTS[c.e] }; else delete key.p;
}
export function copiedCurve() { try { return JSON.parse(localStorage.getItem('mixtape.curveClip') || 'null'); } catch { return null; } }
// The preset a stretch shows: its own type, or the one it was edited from
const originOf = (a) => a.from || a.e || 'linear';
const ORIGINAL = Object.fromEntries([...BEZIER_PRESETS, ...SPECIAL]);
// Built-in presets the user changed: { id: curve }
const changed = () => { try { return JSON.parse(localStorage.getItem('mixtape.curveBuiltins') || '{}'); } catch { return {}; } };
let saved = []; // the user's own curves, read by drawSide
const presetName = (id) => ORIGINAL[id] || (saved.find((p) => p.id === id) || {}).name;
const presetCurve = (id) => { const p = saved.find((x) => x.id === id); const c = p ? p.curve : changed()[id] || { e: id }; return { ...c, from: id }; };
const shapeOf = (c) => JSON.stringify([c.e || 'linear', c.e === 'bezier' ? c.b : 0, c.e === 'points' ? c.pts : 0, CURVE_DEFAULTS[c.e] ? paramsOf(c) : 0]);
const isEdited = (a) => { const id = originOf(a); return !!presetName(id) && shapeOf(a) !== shapeOf(presetCurve(id)); };
async function updatePreset(id) {
  const s = selected()[0]; if (!s) return;
  const c = curveOf(s.a); delete c.from; const p = saved.find((x) => x.id === id);
  if (p) await savePreset({ ...p, curve: c });
  else localStorage.setItem('mixtape.curveBuiltins', JSON.stringify({ ...changed(), [id]: c }));
  setCurve(s.a, { ...c, from: id }); commit(); drawSide();
  toast(`"${presetName(id)}" now uses this curve. Stretches that already have it stay as they are.`, 'ok');
}
function resetPreset(id) {
  const all = changed(); delete all[id]; localStorage.setItem('mixtape.curveBuiltins', JSON.stringify(all)); drawSide();
  toast(`"${ORIGINAL[id]}" is back to its original shape.`);
}
const typeName = (e) => (e === 'points' ? 'Points' : e === 'bezier' || !e || BEZIER_PRESETS.some(([k]) => k === e) ? 'Cubic bezier' : (EASINGS[e] || EASINGS.linear).label);
function curveLabel(c) {
  if (!c) return '';
  if (c.e === 'bezier' && c.b) return c.b.map((x) => x.toFixed(2)).join(' ');
  if (c.e === 'points' && c.pts) return `${c.pts.length} points`;
  const bz = BEZIER_OF[c.e];
  return bz ? bz.map((x) => x.toFixed(2)).join(' ') : (EASINGS[c.e] || EASINGS.linear).label;
}
// Apply a curve to the selected stretches. Returns how many it changed.
export function applyCurveToSelection(c) {
  if (!open || !c) return 0;
  const S = selected();
  S.forEach((s) => setCurve(s.a, c));
  if (S.length) commit();
  return S.length;
}
function copyCurve() {
  const s = selected()[0];
  if (!s) { toast('Select a stretch between two keyframes first.', 'warn'); return; }
  const c = curveOf(s.a);
  localStorage.setItem('mixtape.curveClip', JSON.stringify(c));
  toast(`Copied '${curveLabel(c)}'`);
  drawSide();
}
function pasteCurve(all) {
  const c = copiedCurve();
  if (!c) { toast('Copy a curve first.', 'warn'); return; }
  if (all) { // every stretch of the lanes that have a selected stretch
    const ls = new Set(selected().map((s) => `${s.L.path}|${s.L.ch}`));
    let n = 0;
    for (const L of lanes(selectedClip())) if (ls.has(`${L.path}|${L.ch}`)) for (let i = 0; i < L.p.k.length - 1; i++) { setCurve(L.p.k[i], c); n++; }
    if (n) commit(); else toast('Select a stretch in the property to paste onto.', 'warn');
    return;
  }
  if (!applyCurveToSelection(c)) toast('Select a stretch between two keyframes to paste onto.', 'warn');
}
async function saveCurve() {
  const s = selected()[0];
  if (!s) { toast('Select a stretch between two keyframes first.', 'warn'); return; }
  const c = curveOf(s.a);
  delete c.from;
  const name = await askText('Save curve as preset', c.e === 'bezier' || c.e === 'points' ? 'My curve' : (EASINGS[c.e] || EASINGS.linear).label);
  if (name) await saveCurvePreset(name, c);
}
// ⇄: play the curve backwards in shape (ease in becomes ease out, a custom curve is mirrored).
function reverseCurves() {
  const S = selected(); if (!S.length) return;
  for (const { a, b } of S) {
    if (a.e === 'bezier' && a.b) { const [x1, y1, x2, y2] = a.b; a.b = [1 - x2, 1 - y2, 1 - x1, 1 - y1].map((v) => +v.toFixed(4)); }
    else if (REVERSE[a.e]) { a.e = REVERSE[a.e]; delete a.from; }
    else if (!SYMMETRIC.has(a.e || 'linear')) asPoints(a, b.t - a.t).pts = reversePoints(a.pts);
  }
  pt = -1; commit();
}
const SYMMETRIC = new Set(['linear', 'easeInOut', 'sineInOut', 'expoInOut']);
function flipCurves() {
  const S = selected(); if (!S.length) return;
  S.forEach(({ a, b }) => { asPoints(a, b.t - a.t).pts = flipPoints(a.pts); });
  commit();
}
// Turns a stretch into points of the same shape; it still remembers its preset.
function asPoints(a, span) {
  if (a.e === 'points' && a.pts) return a;
  const pts = toPoints(a, span); a.from = originOf(a); a.e = 'points'; a.pts = pts; delete a.b; delete a.p;
  return a;
}
const one = () => { const S = selected(); return S.length === 1 ? S[0] : null; };
// Adds a point at u, or halfway along the widest gap
function addPoint(u) {
  const s = one(); if (!s) return;
  const { pts } = asPoints(s.a, s.b.t - s.a.t);
  if (u === undefined) { let w = -1; pts.forEach((q, i) => { const d = i ? q.x - pts[i - 1].x : -1; if (d > w) { w = d; u = q.x - d / 2; } }); }
  pt = splitAt(pts, u); commit();
}
function deletePoint() {
  const s = one(); if (!s || !s.a.pts || pt < 0) return;
  if (removePoint(s.a.pts, pt)) { pt = -1; commit(); } else toast('The first and last points belong to the keyframes. Delete the keyframe instead.', 'warn');
}
function pointKind(kind) { const s = one(); if (s && s.a.pts && s.a.pts[pt]) { setPointKind(s.a.pts, pt, kind); commit(); } }

// A small picture of a curve (library tiles, the type buttons).
export function curveThumb(c, w = 120, h = 80, colors = {}) {
  const cvs = document.createElement('canvas'); cvs.width = w; cvs.height = h;
  const g = cvs.getContext('2d');
  g.fillStyle = colors.bg || C.lane; g.fillRect(0, 0, w, h);
  const key = { e: c.e, b: c.b, p: c.p, pts: c.pts };
  let lo = 0; let hi = 1;
  for (let i = 0; i <= 60; i++) { const v = easeValue(key, i / 60); lo = Math.min(lo, v); hi = Math.max(hi, v); }
  const px = Math.max(3, w * 0.08); const py = Math.max(3, h * 0.12);
  const X = (u) => px + u * (w - 2 * px); const Y = (v) => h - py - ((v - lo) / (hi - lo || 1)) * (h - 2 * py);
  if (!colors.bare) { g.strokeStyle = C.line; g.lineWidth = 1; g.beginPath(); g.moveTo(X(0), Y(0)); g.lineTo(X(1), Y(0)); g.moveTo(X(0), Y(1)); g.lineTo(X(1), Y(1)); g.stroke(); }
  g.strokeStyle = colors.line || C.curve; g.lineWidth = colors.width || 2; g.beginPath();
  const n = Math.max(80, w);
  for (let i = 0; i <= n; i++) { const u = i / n; const y = Y(c.e === 'hold' ? (u < 1 ? 0 : 1) : easeValue(key, u)); if (i) g.lineTo(X(u), y); else g.moveTo(X(u), y); }
  g.stroke();
  return cvs;
}

// ---------- panel ----------
function build() {
  const host = document.getElementById('timeline');
  titleEl = el('span', { class: 'ge-title' });
  cv = el('canvas', { class: 'ge-canvas' });
  wrap = el('div', { class: 'ge-lanes' }, cv);
  typeEl = el('div', { class: 'ge-type' });
  side = el('div', { class: 'ge-side' });
  menuEl = el('div', { class: 'ge-menu hidden' });
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !menuEl.classList.contains('hidden')) { e.preventDefault(); e.stopImmediatePropagation(); menuEl.classList.add('hidden'); } }, true); // only the menu closes
  const modeEl = el('div', { class: 'seg ge-mode' }); const drawMode = () => { modeEl.innerHTML = ''; for (const [id, label, title] of MODES) modeEl.append(el('button', { class: id === mode ? 'active' : '', title, onclick: () => { mode = id; localStorage.setItem('mixtape.graphMode', id); drawMode(); draw(); } }, label)); };
  drawMode();
  panel = el('div', { class: 'graph-panel hidden' },
    el('div', { class: 'ge-head' }, icon('graph', 16), titleEl,
      el('span', { class: 'muted small ge-hint' }, 'Double-click the curve to add a point, a point to delete it, beside the curve to edit it large · right-click for more'),
      modeEl,
      el('button', { class: 'btn small', onclick: () => { view = null; solo = null; draw(); }, title: 'Show the whole layer' }, 'Fit'),
      el('button', { class: 'icon-btn', title: 'Close graph editor (G)', onclick: () => toggleGraph(false) }, icon('x', 16))),
    el('div', { class: 'ge-body' }, el('div', { class: 'ge-main' }, wrap, typeEl), side), menuEl);
  host.appendChild(panel);
  panel.addEventListener('pointerenter', () => { hover = true; });
  panel.addEventListener('pointerleave', () => { hover = false; });
  new ResizeObserver(() => draw()).observe(wrap);
  cv.addEventListener('pointerdown', onDown);
  cv.addEventListener('dblclick', onDbl);
  cv.addEventListener('contextmenu', onContext);
  cv.addEventListener('wheel', (e) => {
    if (!e.ctrlKey && !e.shiftKey) return; // plain scrolling moves through the lanes
    e.preventDefault();
    const c = selectedClip(); if (!c) return;
    const G = geom(c); const r = cv.getBoundingClientRect();
    const t = G.tAt(e.clientX - r.left); const v = view || { t0: G.t0, t1: G.t1 };
    if (e.ctrlKey) { const k = e.deltaY < 0 ? 0.8 : 1.25; view = { t0: t + (v.t0 - t) * k, t1: t + (v.t1 - t) * k }; }
    else { const d = (v.t1 - v.t0) * 0.1 * Math.sign(e.deltaY || e.deltaX); view = { t0: v.t0 + d, t1: v.t1 + d }; }
    draw();
  }, { passive: false });
  document.addEventListener('pointerdown', (e) => { lastIn = panel.contains(e.target); }, true);
  document.addEventListener('pointerdown', (e) => { if (!menuEl.contains(e.target) && !e.target.closest('.ge-more')) menuEl.classList.add('hidden'); });
  window.addEventListener('keydown', (e) => {
    if (!open || !(hover || lastIn)) return;
    const tag = (e.target.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
    // Ctrl+C / Ctrl+V copy and paste curves while the pointer is over the graph editor
    if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === 'c' || e.key === 'v') && sel.size && hover) {
      e.stopImmediatePropagation(); e.preventDefault();
      if (e.key === 'c') copyCurve(); else pasteCurve(e.shiftKey);
      return;
    }
    // a picked point: Delete removes it (not the layer), the arrows nudge it 1 % (Shift: 5 %)
    const s = pt >= 0 ? one() : null; if (!s || !s.a.pts || !s.a.pts[pt] || e.ctrlKey || e.metaKey || e.altKey) return;
    const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[e.key];
    if (!step && e.key !== 'Delete' && e.key !== 'Backspace') return;
    e.stopImmediatePropagation(); e.preventDefault();
    if (!step) { deletePoint(); return; }
    const k = e.shiftKey ? 0.05 : 0.01; const q = s.a.pts[pt];
    movePoint(s.a.pts, pt, q.x + step[0] * k, q.y + step[1] * k); commit();
  }, true);
  on('project', () => { if (open) refresh(); });
  // a new layer starts fresh, even while the editor is closed
  on('select', () => { sel.clear(); view = null; solo = null; pt = -1; if (open) { pickDefault(); refresh(); } });
  on('time', () => { if (open) draw(); });
  on('theme', () => { if (open) refresh(); });
  on('presets', () => { if (open) drawSide(); });
}

function refresh() {
  const c = selectedClip();
  titleEl.textContent = c ? `Graphs · ${c.name || c.kind}` : 'Graph editor';
  pickDefault();
  const s = one(); if (!s || !s.a.pts || pt >= s.a.pts.length) pt = -1;
  drawSide();
  draw();
}

// The right-hand column: curve types, their settings, reverse / step / copy / paste.
async function drawSide() {
  const ticket = ++barTicket;
  saved = (await listPresets()).filter((p) => p.type === 'graph');
  if (ticket !== barTicket) return;
  const scroll = side.scrollTop;
  side.innerHTML = '';
  const S = selected();
  const a = S[0] && S[0].a;
  const e0 = a ? (a.e || 'linear') : null;
  const same = S.length > 0 && S.every((s) => (s.a.e || 'linear') === e0);
  const from = S.length && S.every((s) => originOf(s.a) === originOf(a)) ? originOf(a) : null;
  const edited = !!from && isEdited(a);
  typeEl.textContent = !selectedClip() ? '' : !S.length ? 'Click the curve of a stretch to select it' : `${typeName(same ? e0 : null).toUpperCase()}${same && e0 === 'points' && S.length === 1 ? ` · ${a.pts.length}` : ''}${edited ? ` · ${presetName(from)} (edited)` : ''}${S.length > 1 ? ` · ${S.length} stretches` : ''}${same && e0 === 'stutter' && S.length === 1 ? ` · ${stutterCount(a, S[0].b.t - a.t)} bounces` : ''}`;
  // A preset. The one the stretch uses stays lit while it is edited, and its picture shows the edit.
  const tb = (id, label) => {
    const isOn = from === id; const curve = presetCurve(id);
    return el('button', { class: `ge-tbtn ${isOn ? 'on' : ''}`, title: label, disabled: !S.length, onclick: () => { pt = -1; S.forEach((s) => setCurve(s.a, curve)); commit(); }, oncontextmenu: (ev) => { ev.preventDefault(); openMenu(ev, presetItems(id)); } },
      curveThumb(isOn ? curveOf(a) : curve, 34, 24, { bg: 'transparent', line: isOn ? C.curve : tok('--text-2'), width: 1.6, bare: true }), el('span', {}, `${label}${isOn && edited ? ' *' : ''}`));
  };
  const curveGroup = el('div', { class: 'ge-group' }, el('div', { class: 'ge-gtitle' }, 'Curve'),
    el('div', { class: 'ge-grid' }, ...BEZIER_PRESETS.map(([e, l]) => tb(e, l)), ...(same && e0 === 'bezier' && !presetName(from) ? [el('span', { class: 'ge-tbtn on static' }, curveThumb(curveOf(a), 34, 24, { bg: 'transparent', line: C.curve, width: 1.6, bare: true }), el('span', {}, 'Custom'))] : [])));
  const specialGroup = el('div', { class: 'ge-group' }, el('div', { class: 'ge-gtitle' }, 'Bounce and steps'),
    el('div', { class: 'ge-grid' }, ...SPECIAL.map(([e, l]) => tb(e, l))));
  side.append(pointGroup(S));
  if (edited) side.append(el('div', { class: 'ge-group' }, el('div', { class: 'ge-gtitle' }, `${presetName(from)} (edited)`), el('div', { class: 'ge-tools' },
    ORIGINAL[from] ? null : el('button', { class: 'btn small', title: `Make this curve the new "${presetName(from)}"`, onclick: () => updatePreset(from) }, 'Update preset'),
    el('button', { class: 'btn small', title: 'Put the preset\'s own curve back on the selected stretches', onclick: () => { pt = -1; const c = presetCurve(from); S.forEach((s) => setCurve(s.a, c)); commit(); } }, 'Undo edits'))));
  if (same && handlesOf(a)) side.append(handleGroup(S));
  side.append(curveGroup, specialGroup);
  if (saved.length) side.append(el('div', { class: 'ge-group' }, el('div', { class: 'ge-gtitle' }, 'My curves'), el('div', { class: 'ge-grid' }, ...saved.map((p) => tb(p.id, p.name)))));
  // settings of the selected type
  if (S.length && same && CURVE_DEFAULTS[e0]) {
    // pct: shown as % of the stretch (stored 0..1)
    const num = (label, key, min, max, step, title, pct) => {
      const v = paramsOf(a)[key];
      const inp = el('input', { type: 'number', min, max, step, value: pct ? +(v * 100).toFixed(1) : +(+v).toFixed(3), title });
      inp.addEventListener('change', () => { let nv = clamp(Number(inp.value) || 0, min, max); if (pct) nv /= 100; S.forEach((s) => { s.a.p = { ...paramsOf(s.a), [key]: nv }; }); commit(); });
      return el('label', { class: 'ge-num' }, el('span', {}, label), inp);
    };
    const rows = {
      bounce: [num('Size %', 'w', 1, 100, 1, 'Where the first bounce lands, as a share of the stretch (smaller = more, quicker bounces)', true), num('Bounce height', 'h', 0, 1, 0.05, 'How far back it bounces (1 = all the way, every time)')],
      elastic: [num('Size %', 'w', 1, 100, 1, 'Where the first dip is (smaller = quicker wobbles)', true), num('Wobble', 'a', 0.01, 1, 0.05, 'How far below the end value the first dip goes'), num('Swing', 'h', 0, 3, 0.1, 'Size of every swing after the first rise (the yellow line along the top)')],
      cyclic: [num('Size %', 'w', 1, 100, 1, 'Length of one wave', true), num('Peak at %', 's', 1, 99, 1, 'Where in each wave the peak is (50 = even, low = falls slowly)', true), num('Round', 'm', 0, 1, 0.1, '1 = round waves, 0 = pointed (the white handle at the top left)'), num('Low line end', 'e', 0, 1, 0.05, 'Where the bottom of the waves ends up (the white handle at the right)')],
      random: [num('Size %', 'w', 1, 100, 1, 'Width of one wiggle', true), num('Amount', 'a', 0, 2, 0.05, 'How far it wanders from the line'), num('Start amount', 'a0', 0, 1, 0.05, 'How much it wiggles at the start compared with later (the handle on the left edge)'), num('End level', 'e', -0.5, 1.5, 0.05, 'Where it ends up (the white handle at the right)'), num('Pattern', 'sd', 0, 1, 0.01, 'Pick a different random pattern (the handle along the top)')],
      stutter: [num('Per second', 'r', 0.5, 30, 0.5, 'Bounces from 0 % to 100 % each second')],
      steps: [num('Size %', 'w', 1, 100, 1, 'Width (and height) of one step', true), num('Smooth', 'sm', 0, 2, 0.05, '0 = hard jumps, 1 = each jump eases across a whole step, 2 = a straight line (the white handle)')],
      elasticSteps: [num('Size %', 'w', 1, 100, 1, 'Width (and height) of one step', true), num('Wobble', 'b', 0, 1, 0.05, '0 = smooth jumps, 1 = a strong wobble (the white handle at the right)')],
    }[e0];
    const grp = el('div', { class: 'ge-group' }, el('div', { class: 'ge-gtitle' }, 'Settings'), el('div', { class: 'ge-nums' }, ...rows),
      el('div', { class: 'hint' }, 'Or drag the handles on the curve: yellow resizes the pattern, white shapes it.'));
    foldHints(grp, grp.querySelector('.ge-gtitle'));
    side.append(grp);
  }
  // stepping, reverse, copy / paste
  const L = S[0] && S[0].L; const i = S[0] ? S[0].i : 0; const n = L ? L.p.k.length - 1 : 0;
  const go = (d) => { sel = new Set([sid(L, clamp(i + d, 0, n - 1))]); focusOn(L, clamp(i + d, 0, n - 1)); refresh(); };
  const more = el('button', { class: 'btn small ge-more', title: 'Copy, paste and overshoot', onclick: (ev) => openMenu(ev, curveItems()) }, '⋯');
  side.append(el('div', { class: 'ge-tools' },
    el('button', { class: 'btn small', disabled: !L || i <= 0, title: 'Previous stretch of this property', onclick: () => go(-1) }, '‹'),
    el('button', { class: 'btn small', disabled: !S.length, title: 'Reverse the curve (ease in ↔ ease out)', onclick: reverseCurves }, '⇄'),
    el('button', { class: 'btn small', disabled: !L || i >= n - 1, title: 'Next stretch of this property', onclick: () => go(1) }, '›'),
    more));
  side.append(el('div', { class: 'ge-tools' },
    el('button', { class: 'btn small', disabled: !S.length, title: 'Save the selected curve as a preset (Library › Presets › Graphs)', onclick: saveCurve }, icon('bookmark', 13), 'Save as new')));
  side.scrollTop = scroll;
}

// The exact handles of a bezier, as other apps and cubic-bezier sites write them: x1, y1, x2, y2
function handleGroup(S) {
  const b = bezierOf(S[0].a);
  const put = (vals) => { S.forEach((s) => setCurve(s.a, { e: 'bezier', b: vals.map((v, i) => (i % 2 ? clamp(v, -2, 3) : clamp(v, 0, 1))), from: originOf(s.a) })); commit(); };
  const field = (i) => {
    const n = el('input', { type: 'number', step: 0.01, value: +b[i].toFixed(4), title: ['First handle: time (0 to 1)', 'First handle: value (0 to 1, past it overshoots)', 'Second handle: time (0 to 1)', 'Second handle: value (0 to 1, past it overshoots)'][i] });
    n.addEventListener('change', () => { const v = Number(n.value); if (n.value.trim() && Number.isFinite(v)) put(b.map((x, j) => (j === i ? v : x))); else n.value = +b[i].toFixed(4); });
    n.addEventListener('paste', (e) => { // all four at once
      const all = (e.clipboardData.getData('text').match(/-?\d*\.?\d+/g) || []).map(Number); if (all.length !== 4) return;
      e.preventDefault(); put(all);
    });
    return n;
  };
  return el('div', { class: 'ge-group' }, el('div', { class: 'ge-gtitle', title: 'You can paste all four at once, for example 0.77, 0, 0.61, 1' }, 'Handles (x1, y1, x2, y2)'), el('div', { class: 'ge-handles' }, ...[0, 1, 2, 3].map(field)));
}

// Points of the selected stretch: add, delete, shape, exact place
function pointGroup(S) {
  const s = S.length === 1 ? S[0] : null; const pts = s && s.a.e === 'points' ? s.a.pts : null; const q = pts && pts[pt];
  const btn = (label, title, onclick, off, on) => el('button', { class: `btn small ${on ? 'on' : ''}`, title, disabled: off, onclick }, label);
  const grp = el('div', { class: 'ge-group ge-points' }, el('div', { class: 'ge-gtitle' }, 'Points'));
  grp.append(el('div', { class: 'ge-tools' },
    btn('+ Point', 'Add a point in the widest gap (or double-click the curve where you want one)', () => addPoint(), !s),
    btn('Delete', 'Delete the picked point (Delete key)', deletePoint, !q || pt === 0 || pt === pts.length - 1),
    btn('Flip', 'Turn the curve upside down', flipCurves, !S.length)));
  if (!pts) { grp.append(el('div', { class: 'hint' }, s ? 'Double-click the curve to add a point. Its shape stays the same until you drag.' : 'Select one stretch to add points.')); return grp; }
  if (!q) { grp.append(el('div', { class: 'hint keep' }, 'Click a point to pick it, or drag it.')); return grp; }
  const line = q.c && !q.ix && !q.iy && !q.ox && !q.oy;
  grp.append(el('div', { class: 'ge-tools' },
    btn('Smooth', 'One line through the point: both handles turn together', () => pointKind('smooth'), false, !q.c),
    btn('Corner', 'Each handle moves on its own (or Alt+drag a handle)', () => pointKind('corner'), false, q.c && !line),
    btn('Straight', 'No handles: a sharp point', () => pointKind('line'), false, line)));
  const num = (label, get, set, title, off) => {
    const i = el('input', { type: 'number', step: 1, value: +(get() * 100).toFixed(1), title, disabled: off });
    i.addEventListener('change', () => { set((Number(i.value) || 0) / 100); commit(); });
    return el('label', { class: 'ge-num' }, el('span', {}, label), i);
  };
  grp.append(el('div', { class: 'ge-nums' },
    num('Time %', () => q.x, (v) => movePoint(pts, pt, v, q.y), 'How far along the stretch', pt === 0 || pt === pts.length - 1),
    num('Value %', () => q.y, (v) => movePoint(pts, pt, q.x, clamp(v, -2, 3)), '0 = the first keyframe\'s value, 100 = the next one\'s. Above or below overshoots.')));
  return grp;
}

const item = (label, fn, disabled) => el('button', { disabled: !!disabled, onclick: () => { menuEl.classList.add('hidden'); fn(); } }, label);
function curveItems() {
  const clip = copiedCurve(); const has = selected().length > 0;
  return [
    item('Copy curve', copyCurve, !has),
    item('Paste curve', () => pasteCurve(false), !has || !clip),
    item('Paste curve to all keyframes', () => pasteCurve(true), !has || !clip),
    item('Reverse', reverseCurves, !has), item('Flip upside down', flipCurves, !has),
    item('Save as new preset…', saveCurve, !has),
    item(`${overshoot ? '✓ ' : ''}Allow overshoot`, () => { overshoot = !overshoot; localStorage.setItem('mixtape.graphOvershoot', overshoot ? '1' : '0'); toast(overshoot ? 'Points and handles can go past the start and end values' : 'Points and handles stay between the start and end values'); })];
}
function presetItems(id) {
  const p = saved.find((x) => x.id === id); const has = selected().length > 0;
  return [item(`Update "${presetName(id)}" with the selected curve`, () => updatePreset(id), !has),
    ...(p ? [item('Rename…', async () => { const name = await askText('Rename curve', p.name, 'Rename'); if (name) await savePreset({ ...p, name }); }), item('Delete', () => deletePreset(id))]
      : [item('Reset to original', () => resetPreset(id), !changed()[id])])];
}
function openMenu(ev, items) {
  menuEl.innerHTML = ''; menuEl.append(...items); menuEl.classList.remove('hidden');
  const pr = panel.getBoundingClientRect(); const m = menuEl.getBoundingClientRect();
  Object.assign(menuEl.style, { left: `${clamp(ev.clientX - pr.left, 4, Math.max(4, pr.width - m.width - 4))}px`, top: `${clamp(ev.clientY - pr.top, 4, Math.max(4, pr.height - m.height - 4))}px` });
}

// ---------- geometry ----------
function laneHeight(n) { return solo ? Math.max(64, wrap.clientHeight - RULER_H) : clamp(Math.floor((wrap.clientHeight - RULER_H) / Math.max(1, n)), 64, 150); }
const num = (L, k) => (L.ch < 0 ? k.v : k.v[L.ch]);
const toValue = (L, i, v) => { const a = num(L, L.p.k[i]); return a + (num(L, L.p.k[i + 1]) - a) * v; };
const valueAt = (L, t) => { const v = evalProp(L.p, t); return L.ch < 0 ? v : v[L.ch]; };
const SPEED_H = 1 / 480;
const speedAt = (L, t) => Math.abs(valueAt(L, t + SPEED_H) - valueAt(L, t - SPEED_H)) / (2 * SPEED_H);
// The values a lane shows: 0 to 1, stretched to fit overshoot and the handles in use
function rangeOf(L) {
  if (held && held[lid(L)]) return held[lid(L)];
  if (mode !== 'curve') {
    let lo = mode === 'speed' ? 0 : Infinity; let hi = mode === 'speed' ? 1e-6 : -Infinity; const K = L.p.k; const see = (v) => { lo = Math.min(lo, v); hi = Math.max(hi, v); };
    for (let i = 0; i < K.length - 1; i++) {
      if (mode === 'speed') { // a jump has no end of speed: the tallest 2 % don't set the scale
        const s = []; for (let n = 0.5; n < 40; n++) s.push(speedAt(L, K[i].t + ((K[i + 1].t - K[i].t) * n) / 40)); s.sort((a, b) => a - b); see(s[38]); continue;
      }
      curveRange(K[i], K[i + 1].t - K[i].t).forEach((v) => see(toValue(L, i, v))); see(num(L, K[i])); see(num(L, K[i + 1]));
      if (sel.size !== 1 || !sel.has(sid(L, i))) continue;
      const bz = handlesOf(K[i]); if (bz) { see(toValue(L, i, bz[1])); see(toValue(L, i, bz[3])); }
      const q = K[i].e === 'points' && K[i].pts && K[i].pts[pt]; if (q) { see(toValue(L, i, q.y + q.iy)); see(toValue(L, i, q.y + q.oy)); }
    }
    if (!Number.isFinite(lo)) see(num(L, K[0]));
    const room = Math.max((hi - lo) * (solo ? 0.18 : 0.06), hi === lo ? 1 : 0); return [mode === 'speed' ? 0 : lo - room, hi + room];
  }
  let lo = 0; let hi = 1; const see = (v) => { lo = Math.min(lo, v); hi = Math.max(hi, v); };
  for (let i = 0; i < L.p.k.length - 1; i++) {
    const a = L.p.k[i]; curveRange(a, L.p.k[i + 1].t - a.t).forEach(see);
    if (sel.size !== 1 || !sel.has(sid(L, i))) continue;
    const bz = handlesOf(a); if (bz) { see(bz[1]); see(bz[3]); }
    const q = a.e === 'points' && a.pts && a.pts[pt]; if (q) { see(q.y + q.iy); see(q.y + q.oy); }
  }
  const room = solo ? 0.2 : 0.04; // room to drag past the lines
  return [lo - (solo || lo < 0 ? room : 0), hi + (solo || hi > 1 ? room : 0)];
}
function geom(c, list = shown(c)) {
  const W = wrap.clientWidth;
  const lastKey = Math.max(0, ...list.map((L) => L.p.k[L.p.k.length - 1].t));
  const firstKey = Math.min(0, ...list.map((L) => L.p.k[0].t));
  const t0 = view ? view.t0 : firstKey - 0.02 * Math.max(c.duration, lastKey);
  const t1 = view ? view.t1 : Math.max(c.duration, lastKey) * 1.02;
  const LH = laneHeight(list.length);
  const x0 = LABEL_W; const x1 = W - 12;
  const R = list.map(rangeOf); const inner = LH - 2 * PAD_Y;
  const G = {
    R, W,
    // a stretch's own 0..1 value on screen and back; the same as Y and vAt unless the lane shows real values
    S: (j, i, v) => (mode === 'values' ? G.Y(j, toValue(list[j], i, v)) : G.Y(j, v)),
    sAt: (j, i, y) => { const v = G.vAt(j, y); if (mode !== 'values') return v; const a = toValue(list[j], i, 0); const d = toValue(list[j], i, 1) - a; return Math.abs(d) < 1e-9 ? 0 : (v - a) / d; }, LH, t0, t1, x0, x1, H: RULER_H + LH * list.length,
    X: (t) => x0 + ((t - t0) / (t1 - t0 || 1)) * (x1 - x0),
    tAt: (x) => t0 + ((x - x0) / (x1 - x0)) * (t1 - t0),
    laneTop: (j) => RULER_H + j * LH,
    // inside lane j: value 0 on the lower dashed line, 1 on the upper one
    Y: (j, v) => RULER_H + j * LH + LH - PAD_Y - ((v - R[j][0]) / (R[j][1] - R[j][0])) * inner,
    vAt: (j, y) => R[j][0] + ((RULER_H + j * LH + LH - PAD_Y - y) / inner) * (R[j][1] - R[j][0]),
  };
  return G;
}
function focusOn(L, i, large = !!solo) {
  if (large) solo = lid(L);
  const a = L.p.k[i]; const b = L.p.k[i + 1]; if (!a || !b) return;
  const pad = (b.t - a.t) * 0.15;
  view = { t0: a.t - pad, t1: b.t + pad };
}
// The two handles of a stretch that is one bezier (or a preset that is close to one)
const handlesOf = (a) => (['points', 'hold'].includes(a.e) ? null : a.e === 'bezier' || !a.e || ORIGINAL[a.e] && BEZIER_OF[a.e] ? bezierOf(a) : null);
const bezierOf = (a) => (a.e === 'bezier' && a.b ? a.b : BEZIER_OF[a.e] || (!a.e ? BEZIER_OF.linear : null));
// A key's settings with the defaults filled in (steps saved with a count become a width).
function paramsOf(a) {
  const p = { ...(CURVE_DEFAULTS[a.e] || {}), ...(a.p || {}) };
  if (a.e === 'steps' && a.p && a.p.n && !a.p.w) p.w = 1 / a.p.n;
  for (const k of Object.keys(p)) if (!(k in (CURVE_DEFAULTS[a.e] || {}))) delete p[k];
  return p;
}
// The settings handles of a bounce / elastic / cyclic / random / stutter / steps stretch, in the stretch's 0..1 units.
// As in Alight Motion, the yellow handle sits on the curve and resizes the pattern; a few types have a second one.
// Each handle: {id, u, v} plus optional stem (a line straight down/up to v=stem), from ([u, v] a line starts at),
// hline (a line across the whole stretch at the handle's height) and white (a shape handle rather than a resizer).
const SHAPE_V = 1.1; // height of handles that sit just above the top line
function paramHandles(a, span) {
  const p = paramsOf(a);
  switch (a.e) {
    case 'bounce': return [{ id: 'main', u: p.w, v: 1 - p.h }];
    case 'elastic': return [{ id: 'main', u: p.w, v: 1 - p.a * p.h, stem: 1 }, { id: 'swing', u: 0, v: 1 + 0.1 * p.h, hline: true }];
    case 'cyclic': {
      const pu = p.w * p.s;
      return [{ id: 'shape', u: pu * (1 - p.m), v: SHAPE_V, from: [pu, 1], white: true }, { id: 'peak', u: pu, v: 1 }, { id: 'main', u: p.w, v: 0 },
        { id: 'end', u: 1, v: p.e, from: [0, 0], white: true }];
    }
    case 'random': return [{ id: 'start', u: 0, v: p.a0, stem: 0 }, { id: 'seed', u: 0.05 + 0.9 * p.sd, v: 1 },
      { id: 'main', u: p.w, v: clamp(0.5 + p.a / 2, 0, 1.2), stem: 0 }, { id: 'end', u: 1, v: p.e, white: true }];
    case 'stutter': { const n = stutterCount(a, span); return [{ id: 'main', u: 2 / (1 + 2 * n), v: 1 }]; }
    case 'steps': return [{ id: 'main', u: p.w, v: 0 }, { id: 'smooth', u: Math.min(1, p.w * (1 + p.sm)), v: 1, from: [p.w, 0], white: true }];
    case 'elasticSteps': return [{ id: 'main', u: p.w, v: 0 }, { id: 'end', u: 1, v: p.b, from: [Math.min(1, 2 * p.w), p.w], white: true }];
    default: return [];
  }
}
function setParamFromHandle(a, span, id, u, v) {
  const p = paramsOf(a);
  const w = +clamp(u, 0.01, 1).toFixed(4);
  const r3 = (x) => +x.toFixed(3);
  switch (a.e) {
    case 'bounce': p.w = w; p.h = r3(clamp(1 - v, 0, 1)); break;
    case 'elastic':
      if (id === 'swing') p.h = r3(clamp((v - 1) / 0.1, 0, 3));
      else { p.w = w; p.a = r3(clamp((1 - v) / Math.max(p.h, 0.05), 0.01, 1)); }
      break;
    case 'cyclic': {
      const pu = p.w * p.s;
      if (id === 'peak') p.s = r3(clamp(u / p.w, 0.01, 0.99));
      else if (id === 'shape') p.m = r3(clamp(1 - u / Math.max(pu, 1e-3), 0, 1));
      else if (id === 'end') p.e = r3(clamp(v, 0, 1));
      else p.w = w;
      break;
    }
    case 'random':
      if (id === 'start') p.a0 = r3(clamp(v, 0, 1));
      else if (id === 'seed') p.sd = r3(clamp((u - 0.05) / 0.9, 0, 1));
      else if (id === 'end') p.e = r3(clamp(v, -0.5, 1.5));
      else { p.w = w; p.a = r3(clamp((v - 0.5) * 2, 0, 2)); }
      break;
    case 'stutter': { const n = clamp(Math.round((2 / w - 1) / 2), 1, 400); p.r = +clamp(n / Math.max(span, 1e-3), 0.5, 30).toFixed(2); break; }
    case 'steps':
      if (id === 'smooth') p.sm = r3(clamp((u - p.w) / p.w, 0, 2));
      else p.w = w;
      break;
    case 'elasticSteps':
      if (id === 'end') p.b = r3(clamp(v, 0, 1));
      else p.w = w;
      break;
    default: break;
  }
  a.p = p;
}

// ---------- drawing ----------
function draw() {
  if (!open || !cv) return;
  const c = selectedClip();
  const list = shown(c);
  const dpr = window.devicePixelRatio || 1;
  const W = wrap.clientWidth;
  const G = c && list.length ? geom(c, list) : null;
  const H = G ? Math.max(G.H, wrap.clientHeight) : wrap.clientHeight;
  if (!W || !H) return;
  cv.style.height = `${H}px`;
  if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
  const g = cv.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.fillStyle = C.bg; g.fillRect(0, 0, W, H);
  g.font = `11.5px ${UIF()}`;
  if (!c) { g.fillStyle = C.text; g.fillText('Select a layer.', 16, 30); return; }
  if (!list.length) { g.fillStyle = C.text; g.fillText('This layer has no keyframes yet. Add some with ◆ in the inspector, then shape the motion between them here.', 16, 30); return; }
  // ruler
  const stepOf = (range, px) => { const raw = range / Math.max(1, px / 70); const p = Math.pow(10, Math.floor(Math.log10(raw))); return [1, 2, 5, 10].map((m) => m * p).find((s) => s >= raw) || raw; };
  const ts = stepOf(G.t1 - G.t0, G.x1 - G.x0);
  g.fillStyle = C.bg; g.fillRect(0, 0, W, RULER_H);
  for (let t = Math.ceil(G.t0 / ts) * ts; t <= G.t1; t += ts) {
    const x = Math.round(G.X(t)) + 0.5;
    g.strokeStyle = C.line; g.beginPath(); g.moveTo(x, RULER_H - 5); g.lineTo(x, H); g.stroke();
    g.fillStyle = C.text; g.fillText(`${+t.toFixed(2)}s`, x + 3, 13);
  }
  const lt = localTime(c);
  list.forEach((L, j) => {
    const top = G.laneTop(j);
    g.fillStyle = j % 2 ? C.laneAlt : C.lane; g.fillRect(0, top, W, G.LH);
    g.strokeStyle = C.line; g.beginPath(); g.moveTo(0, top + 0.5); g.lineTo(W, top + 0.5); g.stroke();
    // 0 and 1 lines, or a few round values with their numbers
    if (mode !== 'curve') {
      const [lo, hi] = G.R[j]; const st = stepOf(hi - lo, (G.LH - 2 * PAD_Y) * 2.4);
      g.font = `10px ${UIF()}`; g.fillStyle = C.text; g.strokeStyle = C.line;
      for (let v = Math.ceil(lo / st) * st; v <= hi; v += st) { const y = Math.round(G.Y(j, v)) + 0.5; g.globalAlpha = 0.6; g.beginPath(); g.moveTo(G.x0, y); g.lineTo(G.x1, y); g.stroke(); g.globalAlpha = 1; g.textAlign = 'right'; g.fillText(`${+v.toFixed(3)}${mode === 'speed' ? '/s' : ''}`, G.x1 - 2, y - 3); g.textAlign = 'left'; }
    }
    g.setLineDash([3, 4]); g.strokeStyle = C.line;
    for (const v of mode === 'curve' ? [0, 1] : []) { const y = Math.round(G.Y(j, v)) + 0.5; g.beginPath(); g.moveTo(G.x0, y); g.lineTo(G.x1, y); g.stroke(); }
    g.setLineDash([]);
    if (solo && mode === 'curve') { // a grid of quarters, with the values
      g.font = `10.5px ${UIF()}`; g.textAlign = 'right';
      for (const v of [0, 0.25, 0.5, 0.75, 1]) {
        const y = Math.round(G.Y(j, v)) + 0.5;
        if (v % 1) { g.globalAlpha = 0.45; g.strokeStyle = C.line; g.beginPath(); g.moveTo(G.x0, y); g.lineTo(G.x1, y); g.stroke(); g.globalAlpha = 1; }
        g.fillStyle = C.text; g.fillText(`${v * 100}%`, G.x0 - 8, y + 3.5);
      }
      g.textAlign = 'left';
    }
    // label
    g.fillStyle = tok('--text-2'); g.font = `12px ${UIF()}`;
    const name = L.name.length > 22 ? `${L.name.slice(0, 21)}…` : L.name;
    g.fillText(name, 10, top + 18);
    g.fillStyle = C.text; g.font = `10.5px ${UIF()}`;
    g.fillText(`${L.p.k.length} keyframes`, 10, top + 33);
    g.font = `11.5px ${UIF()}`;
    g.save(); g.beginPath(); g.rect(G.x0, top + 1, G.x1 - G.x0, G.LH - 1); g.clip();
    const K = L.p.k;
    for (let i = 0; i < K.length - 1; i++) {
      const a = K[i]; const b = K[i + 1]; const span = b.t - a.t;
      const xa = G.X(a.t); const xb = G.X(b.t);
      if (xb < G.x0 || xa > G.x1) continue;
      const isSel = sel.has(sid(L, i));
      if (isSel) { g.fillStyle = C.selBg; g.fillRect(xa, top + 1, xb - xa, G.LH - 1); }
      g.strokeStyle = isSel ? C.sel : C.curve; g.lineWidth = isSel ? 2.5 : 2; g.beginPath();
      const steps = Math.max(24, Math.ceil(xb - xa));
      for (let s = 0; s <= steps; s++) {
        const u = s / steps; const v = a.e === 'hold' ? (u < 1 ? 0 : 1) : easeValue(a, u, span);
        const x = xa + u * (xb - xa); const y = mode === 'speed' ? G.Y(j, speedAt(L, a.t + clamp(u, 0.002, 0.998) * span)) : G.S(j, i, v);
        if (s) g.lineTo(x, y); else g.moveTo(x, y);
      }
      g.stroke(); g.lineWidth = 1;
      if (isSel && sel.size === 1 && mode !== 'speed') drawHandles(g, G, j, i, a, xa, xb, span);
    }
    // keyframes along the bottom of the lane
    for (const k of K) {
      const x = G.X(k.t); const y = top + G.LH - 6;
      g.strokeStyle = tokA('--graph-curve', 0.25); g.setLineDash([2, 3]); g.beginPath(); g.moveTo(x, top + 4); g.lineTo(x, y); g.stroke(); g.setLineDash([]);
      g.save(); g.translate(x, y); g.rotate(Math.PI / 4); g.fillStyle = C.key; g.strokeStyle = C.bg; g.lineWidth = 1.2; g.fillRect(-4, -4, 8, 8); g.strokeRect(-4, -4, 8, 8); g.restore();
    }
    g.restore();
  });
  // clip end, playhead
  g.strokeStyle = C.text; g.beginPath(); g.moveTo(G.X(c.duration), RULER_H); g.lineTo(G.X(c.duration), H); g.stroke();
  const px = G.X(lt);
  if (px >= G.x0 && px <= G.x1) { g.strokeStyle = C.play; g.beginPath(); g.moveTo(px, 0); g.lineTo(px, H); g.stroke(); }
  g.fillStyle = C.bg; g.fillRect(0, 0, G.x0 - 4, RULER_H);
}
// A handle can be grabbed when there is a stretch on its side and it isn't folded into its point
const handleShown = (pts, i, s) => (s === 'i' ? i > 0 : i < pts.length - 1) && Math.hypot(pts[i][`${s}x`], pts[i][`${s}y`]) > 1e-3;
function drawHandles(g, G, j, i, a, xa, xb, span) {
  const P = (u, v) => [xa + u * (xb - xa), G.S(j, i, v)];
  if (a.e === 'points' && a.pts) {
    const q = a.pts[pt];
    if (q) for (const s of ['i', 'o']) {
      if (!handleShown(a.pts, pt, s)) continue;
      const [x0, y0] = P(q.x, q.y); const [x1, y1] = P(q.x + q[`${s}x`], q.y + q[`${s}y`]);
      g.strokeStyle = C.handle; g.lineWidth = 1.5; g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke();
      g.fillStyle = C.handle; g.beginPath(); g.arc(x1, y1, 5, 0, Math.PI * 2); g.fill();
    }
    // round = smooth, square = corner
    a.pts.forEach((r, i) => {
      const [x, y] = P(r.x, r.y); const z = i === pt ? 6 : 4.5;
      g.fillStyle = i === pt ? C.handle : C.param; g.strokeStyle = C.bg; g.lineWidth = 1.5; g.beginPath();
      if (r.c) g.rect(x - z, y - z, 2 * z, 2 * z); else g.arc(x, y, z, 0, Math.PI * 2);
      g.fill(); g.stroke();
    });
    g.lineWidth = 1;
    return;
  }
  const bz = handlesOf(a);
  if (bz) {
    // Alight Motion's look: a white line from each end to its handle
    for (const [u0, v0, u1, v1] of [[0, 0, bz[0], bz[1]], [1, 1, bz[2], bz[3]]]) {
      const [x0, y0] = P(u0, v0); const [x1, y1] = P(u1, v1);
      g.strokeStyle = C.handle; g.lineWidth = 1.5; g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke();
      g.fillStyle = C.handle; g.beginPath(); g.arc(x1, y1, 6, 0, Math.PI * 2); g.fill();
    }
    return;
  }
  const hs = paramHandles(a, span);
  // lines first, so every handle sits on top of them
  g.lineWidth = 1.5;
  for (const h of hs) {
    const [x, y] = P(h.u, h.v); const col = h.white ? C.handle : C.param;
    g.strokeStyle = col; g.beginPath();
    if (h.stem !== undefined) { const [, y2] = P(h.u, h.stem); g.moveTo(x, y); g.lineTo(x, y2); }
    if (h.from) { const [x0, y0] = P(h.from[0], h.from[1]); g.moveTo(x0, y0); g.lineTo(x, y); }
    if (h.hline) { g.moveTo(xa, y); g.lineTo(xb, y); }
    g.stroke();
  }
  for (const h of hs) {
    const [x, y] = P(h.u, h.v);
    g.fillStyle = h.white ? C.handle : C.param; g.beginPath(); g.arc(x, y, h.white ? 6 : 6.5, 0, Math.PI * 2); g.fill();
  }
  g.lineWidth = 1;
}

// ---------- pointer ----------
function hitTest(c, mx, my) {
  const list = shown(c); if (!list.length) return null;
  const G = geom(c, list);
  if (my < RULER_H) return { type: 'ruler', G };
  const j = Math.floor((my - RULER_H) / G.LH);
  const L = list[j]; if (!L) return null;
  const K = L.p.k;
  if (mx < G.x0) return { type: 'label', L, j, G };
  // handles of the selected stretch
  if (sel.size === 1 && mode !== 'speed') {
    for (let i = 0; i < K.length - 1; i++) {
      if (!sel.has(sid(L, i))) continue;
      const a = K[i]; const b = K[i + 1]; const xa = G.X(a.t); const xb = G.X(b.t); const span = b.t - a.t;
      const P = (u, v) => [xa + u * (xb - xa), G.S(j, i, v)];
      const near = ([x, y]) => Math.hypot(x - mx, y - my) <= 9;
      if (a.e === 'points' && a.pts) {
        const q = a.pts[pt];
        if (q) for (const s of ['i', 'o']) if (handleShown(a.pts, pt, s) && near(P(q.x + q[`${s}x`], q.y + q[`${s}y`]))) return { type: 'ph', side: s, L, j, i, G };
        let n = -1; let best = 10; a.pts.forEach((r, m) => { const [x, y] = P(r.x, r.y); const d = Math.hypot(x - mx, y - my); if (d < best) { best = d; n = m; } });
        if (n >= 0) return { type: 'pt', n, L, j, i, G };
        continue;
      }
      const bz = handlesOf(a);
      if (bz) {
        if (near(P(bz[0], bz[1]))) return { type: 'h1', L, j, i, G };
        if (near(P(bz[2], bz[3]))) return { type: 'h2', L, j, i, G };
      } else { const h = paramHandles(a, span).find((q) => near(P(q.u, q.v))); if (h) return { type: 'param', hid: h.id, L, j, i, G }; }
    }
  }
  // keyframe diamonds along the bottom
  const top = G.laneTop(j);
  if (my > top + G.LH - 14) for (let i = K.length - 1; i >= 0; i--) if (Math.abs(G.X(K[i].t) - mx) <= 6) return { type: 'key', L, j, i, G };
  // a stretch
  const t = G.tAt(mx);
  const i = K.findIndex((k, n) => n < K.length - 1 && t >= k.t && t <= K[n + 1].t);
  if (i >= 0) return { type: 'seg', L, j, i, G };
  return { type: 'empty', L, j, G };
}

function onDown(e) {
  if (e.button !== 0) return;
  const c = selectedClip(); if (!c) return;
  const r = cv.getBoundingClientRect();
  const mx = e.clientX - r.left; const my = e.clientY - r.top;
  const hit = hitTest(c, mx, my);
  if (!hit) return;
  const fps = state.project.fps;
  if (hit.type === 'seg') {
    const id = sid(hit.L, hit.i);
    pt = -1;
    if (e.shiftKey || e.ctrlKey) { if (sel.has(id)) sel.delete(id); else sel.add(id); } else sel = new Set([id]);
    drawSide(); draw();
    return;
  }
  if (hit.type === 'ruler' || hit.type === 'empty' || hit.type === 'label') {
    if (hit.type === 'label') return;
    pause();
    const f = findClip(c.id);
    const go = (x) => seek(Math.max(0, (f ? f.offset : 0) + c.start + clamp(hit.G.tAt(x), 0, c.duration)));
    go(mx);
    const mv = (ev) => go(ev.clientX - r.left);
    const up = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up);
    return;
  }
  cv.setPointerCapture(e.pointerId);
  const { L, j, G } = hit; const K = L.p.k;
  let moved = false;
  if (hit.type === 'pt') { pt = hit.n; draw(); }
  held = Object.fromEntries(shown(c).map((x, n) => [lid(x), G.R[n]]));
  const mv = (ev) => {
    const x = ev.clientX - r.left; const y = ev.clientY - r.top;
    if (!moved && Math.hypot(x - mx, y - my) < 3) return;
    moved = true;
    if (hit.type === 'key') { // drag a keyframe in time (it snaps to frames; hold Alt for free timing)
      const i = hit.i; let t = G.tAt(x);
      if (!ev.altKey) t = Math.round(t * fps) / fps;
      const lo = i > 0 ? K[i - 1].t + 1 / fps : -Infinity; const hi = i < K.length - 1 ? K[i + 1].t - 1 / fps : Infinity;
      K[i].t = clamp(t, lo, hi);
    } else {
      const a = K[hit.i]; const b = K[hit.i + 1]; if (!a || !b) return;
      const u = (x - G.X(a.t)) / ((G.X(b.t) - G.X(a.t)) || 1); const v = G.sAt(j, hit.i, y);
      const w = overshoot ? clamp(v, -2, 3) : clamp(v, 0, 1);
      if (hit.type === 'pt') {
        // the start and end values pull a little (Alt: free); Shift keeps the point's height or time
        const pull = 6 / Math.max(1, Math.abs(G.S(j, hit.i, 1) - G.S(j, hit.i, 0))); const at = ev.altKey ? w : [0, 1].find((z) => Math.abs(z - w) < pull) ?? w;
        const q0 = hit.q0 || (hit.q0 = { ...a.pts[hit.n] }); const flat = Math.abs(x - mx) > Math.abs(y - my);
        movePoint(a.pts, hit.n, ev.shiftKey && !flat ? q0.x : u, ev.shiftKey && flat ? q0.y : at);
      } else if (hit.type === 'ph') {
        const q = a.pts[pt]; moveHandle(q, hit.side, u - q.x, w - q.y, ev.altKey);
      } else if (hit.type === 'param') setParamFromHandle(a, b.t - a.t, hit.hid, u, v);
      else {
        if (a.e !== 'bezier' || !a.b) { a.from = originOf(a); a.b = (bezierOf(a) || BEZIER_OF.linear).slice(); a.e = 'bezier'; delete a.p; }
        const uu = clamp(u, 0, 1);
        if (hit.type === 'h1') { a.b[0] = +uu.toFixed(4); a.b[1] = +w.toFixed(4); } else { a.b[2] = +uu.toFixed(4); a.b[3] = +w.toFixed(4); }
      }
    }
    requestRender(); draw();
  };
  const up = () => {
    cv.removeEventListener('pointermove', mv); cv.removeEventListener('pointerup', up);
    held = null;
    if (moved) commit(); else { drawSide(); draw(); }
  };
  cv.addEventListener('pointermove', mv); cv.addEventListener('pointerup', up);
}

// Where things are drawn, for the self-test
export const graphGeom = () => geom(selectedClip());

// Double-click the curve: add a point. A point: delete it. Beside the curve: edit the stretch large. The ruler: show the whole layer.
function onDbl(e) {
  const c = selectedClip(); if (!c) return;
  const r = cv.getBoundingClientRect();
  const hit = hitTest(c, e.clientX - r.left, e.clientY - r.top);
  if (!hit) return;
  if (hit.type === 'ruler') { view = null; solo = null; draw(); return; }
  if (hit.type === 'pt') { pt = hit.n; deletePoint(); return; }
  if (hit.type !== 'seg') return;
  sel = new Set([sid(hit.L, hit.i)]);
  const u = onCurve(hit, e.clientX - r.left, e.clientY - r.top);
  if (u !== null) { addPoint(u); return; }
  focusOn(hit.L, hit.i, true); drawSide(); draw();
}
// How far along the stretch the pointer is when it is on the drawn curve, else null
function onCurve({ L, j, i, G }, mx, my) {
  if (mode === 'speed') return null;
  const a = L.p.k[i]; const b = L.p.k[i + 1]; const w = G.X(b.t) - G.X(a.t);
  let best = null; let d = 10;
  for (let dx = -10; dx <= 10; dx++) {
    const u = (mx + dx - G.X(a.t)) / w; if (u <= 0 || u >= 1) continue;
    const e = Math.hypot(dx, G.S(j, i, a.e === 'hold' ? 0 : easeValue(a, u, b.t - a.t)) - my); if (e < d) { d = e; best = u; }
  }
  return best;
}
function onContext(e) {
  e.preventDefault();
  const c = selectedClip(); if (!c) return;
  const r = cv.getBoundingClientRect(); const mx = e.clientX - r.left;
  const hit = hitTest(c, mx, e.clientY - r.top); if (!hit || !hit.L || hit.i === undefined) return;
  const id = sid(hit.L, hit.i); if (hit.i >= hit.L.p.k.length - 1) return;
  if (!sel.has(id)) { sel = new Set([id]); pt = -1; }
  if (hit.type === 'pt') pt = hit.n;
  drawSide(); draw();
  const a = hit.L.p.k[hit.i]; const b = hit.L.p.k[hit.i + 1]; const on = pt >= 0 && a.e === 'points';
  openMenu(e, [
    item('Add a point here', () => addPoint((hit.G.tAt(mx) - a.t) / (b.t - a.t)), sel.size !== 1),
    ...(on ? [item('Delete point', deletePoint, pt === 0 || pt === a.pts.length - 1), item('Smooth', () => pointKind('smooth')), item('Corner', () => pointKind('corner')), item('Straight', () => pointKind('line'))] : []),
    ...curveItems()]);
}

export const EASING_LABELS = EASINGS;
