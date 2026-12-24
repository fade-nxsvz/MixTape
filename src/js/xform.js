// Layer transforms as 2D affine matrices, parenting (null / parent layers), groups, and per-layer effect hooks.
// Matrix m = [a, b, c, d, e, f] maps (x, y) to (a*x + c*y + e, b*x + d*y + f) in project pixels (center origin, y down).
import { evalProp } from './keyframes.js';
import { animState } from './presets.js';
import { EFFECT_MAP, evalParams } from './effects.js';
import { clamp } from './util.js';
import { I, mul, inv, apply, Tm, Rm, Sm } from './mat.js';
import { restMatrix } from './links.js';

export { I, mul, inv, apply, applyLin, Tm, Rm, Sm } from './mat.js';

// Natural layer sizes measured by the renderer (shared so the UI can compute the same matrices).
export const layerSizes = new Map();

export const isIdentity = (m) => !m || (Math.abs(m[0] - 1) < 1e-9 && Math.abs(m[1]) < 1e-9 && Math.abs(m[2]) < 1e-9 && Math.abs(m[3] - 1) < 1e-9 && Math.abs(m[4]) < 1e-9 && Math.abs(m[5]) < 1e-9);

export const enabledFx = (clip) => (clip.effects || []).filter((fx) => fx.enabled !== false && EFFECT_MAP[fx.type]);

// Time used to evaluate a clip's keyframes (Time Quantization steps it).
export function propTime(clip, lt) {
  const q = enabledFx(clip).find((fx) => EFFECT_MAP[fx.type].special === 'timequant');
  if (!q) return lt;
  const fps = Math.max(0.5, Number(evalParams(EFFECT_MAP.time_quantization, q, lt).fps) || 8);
  return Math.floor(lt * fps + 1e-6) / fps;
}

// Size of a layer's content box in project px (before scale). Nulls are a 100 px square; groups are the canvas.
export function natSize(clip, project, sizes) {
  if (clip.kind === 'null' || clip.kind === 'camera') return { w: 100, h: 100 };
  if (clip.kind === 'group' || clip.kind === 'adjustment' || clip.kind === 'solid' || clip.kind === 'scene3d') return { w: project.width, h: project.height };
  return (sizes && sizes.get(clip.id)) || null;
}

// Accumulated Move & Transform effects for a clip at local time lt.
export function effectMods(clip, lt, ctx) {
  let pre = I(); let post = I(); let opacity = 1;
  for (const fx of enabledFx(clip)) {
    const def = EFFECT_MAP[fx.type];
    if (!def.xform) continue;
    const P = evalParams(def, fx, lt);
    const r = def.xform(P, { ...ctx, lt, clip, fx, dur: clip.duration });
    if (!r) continue;
    if (r.pre) pre = mul(pre, r.pre);
    if (r.post) post = mul(post, r.post);
    if (r.opacity !== undefined) opacity *= r.opacity;
  }
  return { pre, post, opacity };
}

// Local matrix: T(position) · pre · R(rotation) · S(scale) · post · T(-anchor).
export function localMatrix(clip, lt, an, mods) {
  const ev = (p) => evalProp(p, lt);
  const tr = clip.transform;
  const sc = (ev(tr.scale) / 100) * an.scale * (clip.fit || 1);
  const sx = sc * (ev(tr.scaleX) / 100) * an.sx; const sy = sc * (ev(tr.scaleY) / 100) * (an.sy ?? 1);
  const rot = ((ev(tr.rotation) + an.rot) * Math.PI) / 180;
  let m = Tm(ev(tr.x) + an.dx, ev(tr.y) + an.dy);
  if (mods) m = mul(m, mods.pre);
  m = mul(m, mul(Rm(rot), Sm(sx, sy)));
  if (mods) m = mul(m, mods.post);
  return mul(m, Tm(-ev(tr.anchorX), -ev(tr.anchorY)));
}

// Full layer matrix (no parent) for a clip at its local time. ctx: { project, sizes, find, tctx }
export function layerMatrix(clip, lt, ctx, opts = {}) {
  const pt = propTime(clip, lt);
  const an = animState(clip, lt, ctx.project);
  const mods = opts.noFx ? null : effectMods(clip, pt, { ...ctx, size: natSize(clip, ctx.project, ctx.sizes) });
  return { m: localMatrix(clip, pt, an, mods), an, mods, pt };
}

// How far a layer has moved from its resting pose (position 0, scale 100, rotation 0, no Move & Transform effects).
// Identity while it sits at rest, so a null at rest leaves its children alone.
export function restOffset(clip, lt, ctx, opts = {}) {
  const r = layerMatrix(clip, lt, ctx, opts);
  return mul(r.m, inv(restMatrix(clip, r.pt)));
}

// Parent chain, Alight Motion style: world(child) = offset(grandparent ...) · offset(parent, now) · local(child).
// The parent's numbers act on the child directly; nothing about the moment of linking is remembered.
export function parentMatrix(clip, ctx, depth = 0) {
  if (!clip.parent || depth > 16 || !ctx.find) return I();  const par = ctx.find(clip.parent);
  if (!par || par === clip) return I();
  const lt = clamp(ctx.tctx - par.start, 0, par.duration);
  return mul(parentMatrix(par, ctx, depth + 1), restOffset(par, lt, ctx));
}
export function worldOf(clip, ctx, depth = 0, opts = {}) {
  const lt = clamp(ctx.tctx - clip.start, 0, clip.duration);
  return mul(parentMatrix(clip, ctx, depth), layerMatrix(clip, lt, ctx, opts).m);
}

// Map a content-box point (u, v in 0..1, v up) through a matrix.
export function boxPoint(m, size, u, v) { return apply(m, [(u - 0.5) * size.w, (0.5 - v) * size.h]); }

// Rotation / uniform scale of a matrix (for baking parent transforms when unparenting).
export { matRotation, matScale } from './links.js';
