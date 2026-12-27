// Editing operations shared by the library, inspector and timeline.
import { state, commit, makeClip, placeClip, select, selectedClip, emit, localNow, projectDuration, selection, findClip } from './state.js';
import { makeCameraProps } from './cam3d.js';
import { EFFECT_MAP } from './effects.js';
import { prop, setValue } from './keyframes.js';
import { uid, hexToRgba, toast } from './util.js';
import { DEFAULT_TEXT, DEFAULT_SHAPE, FILTERS } from './presets.js';
import { SHAPE_DEFAULTS, SHAPE_INFO } from './shapes.js';
import { makeNull, makeGroup } from './layers.js';

// A new effect gets the Alight Motion controls when it has them. Built-in callers that still pass the effect's own
// shader value names (filters, presets) get the older controls, which keep working.
// A plain new effect gets Alight Motion's controls where it has them. Values passed in (built-in presets, filters) were
// written for the effect's own controls, so those keep them unless the caller says the values are AM's ({ am: true }).
export function newEffect(type, overrides = {}, { am = false } = {}) {
  const def = EFFECT_MAP[type];
  const ui = !!def.ui && (am || Object.keys(overrides).length === 0);
  const params = {};
  for (const p of ui ? def.ui : def.params) {
    if (!p.k) continue;
    let v = overrides[p.k] ?? p.d;
    if (p.t === 'c' && typeof v === 'string') v = hexToRgba(v);
    params[p.k] = prop(Array.isArray(v) ? v.map((x) => (Array.isArray(x) ? x.slice() : x)) : v);
  }
  const fx = { id: uid('fx'), type, enabled: true, params };
  if (ui) fx.ui = 1;
  return fx;
}

function targetClip(label) {
  let clip = selectedClip();
  if (!clip || clip.kind === 'audio') {
    clip = makeClip('adjustment', { name: label || 'Adjustment', start: localNow(), duration: 3 });
    placeClip(clip);
    select(clip.id);
    toast('No visual clip selected, so an adjustment layer was added at the playhead', 'info');
  }
  return clip;
}

// The other selected layers (besides the main one) that a library tile should change too, in one undo step.
function alsoSelected(ok = () => true) {
  const main = selectedClip();
  return selection().map((id) => findClip(id)).filter(Boolean).map((f) => f.clip)
    .filter((c) => c !== main && c.kind !== 'audio' && ok(c));
}
const plural = (n) => `${n} layer${n === 1 ? '' : 's'}`;

export function applyEffect(type, overrides) {
  const def = EFFECT_MAP[type];
  if (!def) return null;
  const sel = selectedClip();
  if (def.only && (!sel || sel.kind !== def.only)) { toast(`${def.name} works on ${def.only} layers. Select one first.`, 'warn'); return null; }
  if (sel && sel.kind === 'null' && !def.xform) { toast('A null is invisible: only Move & Transform effects do anything on it (and they move its linked layers). Put other effects on the layers themselves.', 'warn'); return null; }
  const more = alsoSelected((c) => (!def.only || c.kind === def.only) && (c.kind !== 'null' || def.xform));
  const clip = targetClip(def.name);
  const fx = newEffect(type, overrides);
  clip.effects.push(fx);
  for (const c of more) c.effects.push(newEffect(type, overrides));
  commit();
  if (more.length) toast(`Added ${def.name} to ${plural(more.length + 1)}`, 'ok');
  emit('fxadded', { clip, fx });
  return fx;
}

export function applyFilter(name, intensity = 100) {
  const f = FILTERS.find((x) => x.name === name);
  if (!f) return;
  const more = alsoSelected((c) => c.kind !== 'null');
  const clip = targetClip(`Filter: ${name}`);
  const fx = filterOn(clip, f, name, intensity);
  for (const c of more) filterOn(c, f, name, intensity);
  commit();
  if (more.length) toast(`Applied ${name} to ${plural(more.length + 1)}`, 'ok');
  emit('fxadded', { clip, fx });
}
// The strength of the filter that is on the selected layers now; everything else about it stays as it is.
export function setFilterIntensity(intensity) {
  const main = selectedClip(); if (!main) return;
  let any = false;
  for (const c of [main, ...alsoSelected()]) {
    const fx = (c.effects || []).find((e) => e.filter); const f = fx && FILTERS.find((x) => x.name === fx.filter); if (!f) continue;
    const t = localNow() - c.start;
    setValue(fx.params.intensity, t, intensity);
    for (const [type, params, scaled = []] of f.fx || []) {
      const e = c.effects.find((x) => x.filterExtra === f.name && x.type === type);
      if (e) for (const key of scaled) if (e.params[key]) setValue(e.params[key], t, (params[key] * intensity) / 100);
    }
    any = true;
  }
  if (any) commit();
}
function filterOn(clip, f, name, intensity) {
  const existing = clip.effects.find((fx) => fx.filter);
  const fx = newEffect('color_grade', { ...f.p, intensity });
  fx.filter = name;
  // a filter's extra effects (glow, sharpen, grain…) go right after its Color Grade; the last filter's extras are replaced
  clip.effects = clip.effects.filter((e) => !e.filterExtra);
  const at = existing ? clip.effects.indexOf(existing) : 0;
  if (existing) clip.effects[at] = fx; else clip.effects.unshift(fx);
  const k = intensity / 100;
  // [type, params, keys scaled by Intensity, { pre: true } to sit before the Color Grade]
  const make = ([type, params, scaled = []]) => {
    const p = { ...params }; for (const key of scaled) p[key] = p[key] * k;
    const e = newEffect(type, p); e.filterExtra = name; return e;
  };
  const list = f.fx || [];
  clip.effects.splice(at + 1, 0, ...list.filter((x) => !(x[3] && x[3].pre)).map(make));
  clip.effects.splice(at, 0, ...list.filter((x) => x[3] && x[3].pre).map(make));
  return fx;
}

export function applyAnim(which, type, dur) {
  const clip = selectedClip();
  if (!clip || clip.kind === 'audio') { toast('Select a visual clip first', 'warn'); return; }
  const more = alsoSelected((c) => c.kind !== 'null' && c.kind !== 'camera');
  for (const c of [clip, ...more]) c[which === 'in' ? 'animIn' : 'animOut'] = { type, dur };
  commit();
  if (more.length) toast(`Set the ${which === 'in' ? 'In' : 'Out'} animation on ${plural(more.length + 1)}`, 'ok');
}

export function addTextClip(preset) {
  const text = { ...DEFAULT_TEXT, ...(preset ? preset.style : {}) };
  const clip = makeClip('text', { name: text.content.split('\n')[0].slice(0, 24) || 'Text', start: localNow(), duration: 3, extra: { text } });
  if (preset && preset.effects) for (const [type, o] of preset.effects) clip.effects.push(newEffect(type, o));
  placeClip(clip);
  select(clip.id);
  commit();
  return clip;
}

export function addShapeClip(type, extra = {}) {
  const shape = { ...DEFAULT_SHAPE, type, ...(SHAPE_DEFAULTS[type] || {}), ...extra };
  if (type === 'line') shape.w = 600;
  const info = SHAPE_INFO[type];
  const clip = makeClip('shape', { name: info ? info.name : type, start: localNow(), duration: 5, extra: { shape } });
  placeClip(clip);
  select(clip.id);
  commit();
  return clip;
}

export function addSolid(color = '#1e88e5') {
  const clip = makeClip('solid', { name: 'Solid', start: localNow(), duration: 5, extra: { color } });
  placeClip(clip);
  select(clip.id);
  commit();
  return clip;
}

export function addNull() {
  const clip = makeNull();
  placeClip(clip);
  select(clip.id);
  commit();
  return clip;
}
// A 3D camera that spans the timeline from the playhead; 3D layers are seen through it.
export function addCamera() {
  const start = localNow();
  const clip = makeClip('camera', { name: 'Camera', start, duration: Math.max(5, projectDuration() - start), extra: { camera: makeCameraProps(state.project) } });
  placeClip(clip);
  select(clip.id);
  commit();
  return clip;
}
export function addEmptyGroup() {
  const clip = makeGroup();
  placeClip(clip);
  select(clip.id);
  commit();
  return clip;
}

export function addAdjustment() {
  const clip = makeClip('adjustment', { name: 'Adjustment layer', start: localNow(), duration: 5 });
  placeClip(clip);
  select(clip.id);
  commit();
  return clip;
}
