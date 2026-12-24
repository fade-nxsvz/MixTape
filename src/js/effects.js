// Effect library: every category in one list. Definitions live in ./fx/*.js; see fx/core.js for the format.
import { evalProp, prop, setKey } from './keyframes.js';
import { hexToRgba } from './util.js';
import { PRELUDE } from './fx/core.js';
import { LEGACY, GBLUR, H, V } from './fx/legacy.js';
import { BLUR_FX } from './fx/blur.js';
import { COLOR_FX, FOUR_COLOR, COLOR_BALANCE } from './fx/color.js';
import { DISTORT_FX } from './fx/distort.js';
import { STYLIZE_FX } from './fx/stylize.js';
import { GENERATE_FX } from './fx/generate.js';
import { THREED_FX } from './fx/threed.js';
import { MOVE_FX, REPEAT_FX, OPACITY_FX } from './fx/motion.js';
import { KEYING_FX } from './fx/keying.js';
import { TEXT_FX, UTILITY_FX } from './fx/textutil.js';
import { SHATTER } from './fx/shatter.js';
import { PIN_WARP } from './fx/pinwarp.js';
import { ADAPT, AM_FX, amProject } from './fx/am.js';
import './fx/am-color.js';
import './fx/am-distort.js';
import './fx/am-stylize.js';
import './fx/am-generate.js';
import './fx/am-move.js';
import './fx/am-matte.js';
import './fx/am-text.js';

export { amProject };

export const CATEGORIES = ['Blur', 'Color & Light', 'Distortion & Warp', 'Stylize', 'Generate', '3D & Perspective', 'Move & Transform', 'Repeat',
  'Keying & Matte', 'Opacity', 'Text', 'Utility', 'Extras'];

const L = Object.fromEntries(LEGACY.map((e) => [e.id, e]));
// Reuse a legacy definition under a new category / name, optionally with new default values.
function take(id, cat, name, defaults) {
  const d = L[id];
  if (!d) throw new Error(`Unknown legacy effect ${id}`);
  const params = defaults ? d.params.map((p) => (p.k in defaults ? { ...p, d: p.t === 'c' ? hexToRgba(defaults[p.k]) : defaults[p.k] } : p)) : d.params;
  return { ...d, cat, name: name || d.name, params };
}

const LEGACY_BLUR = [take('box_blur', 'Blur', 'Box Blur'), take('directional_blur', 'Blur'), take('gaussian_blur', 'Blur'), take('lens_blur', 'Blur', 'Lens Blur'),
  take('sharpen', 'Blur'), take('spin_blur', 'Blur', 'Spin Blur'), take('zoom_blur', 'Blur')];
const LEGACY_COLOR = [take('brightness_contrast', 'Color & Light', 'Brightness / Contrast'), take('temperature', 'Color & Light', 'Color Temperature'),
  take('color_grade', 'Color & Light', 'Color Tune'), take('exposure', 'Color & Light', 'Exposure / Gamma'), take('invert', 'Color & Light'),
  take('long_shadow', 'Color & Light'), take('posterize', 'Color & Light'), take('rgb_split', 'Color & Light', 'RGB Split'),
  take('vibrance', 'Color & Light', 'Saturation / Vibrance'), take('color_fill', 'Color & Light', 'Solid Color'), take('threshold', 'Color & Light')];
// Tiles repeat the layer's own box (not the canvas) in every direction, so the copies cover the whole screen wherever
// the layer sits. With `flat`, the renderer also hands over the whole layer drawn to fill a target (u_flat), so parts
// of the layer that are off screen still tile; otherwise (after other effects or masks) it samples the on-screen layer.
const TILES = {
  ...take('tile', 'Distortion & Warp', 'Tiles'),
  flat: true,
  frag: `void main(){
  vec2 lp = LPX();
  vec2 s = (U2L(v_uv) - .5) / max(p_scale / 100., .01) + .5 - vec2(p_ox, -p_oy) / lp;
  s = p_mirror > .5 ? 1. - abs(1. - mod(s, 2.)) : fract(s);
  if (u_hasflat > .5) { vec2 h = .5 / vec2(textureSize(u_flat, 0)); fragColor = texture(u_flat, clamp(s, h, 1. - h)); }
  else fragColor = LT(clamp(s, .5 / lp, 1. - .5 / lp));
}`,
};
const LEGACY_DISTORT = [take('kaleidoscope', 'Distortion & Warp'), take('mirror', 'Distortion & Warp'), take('bulge', 'Distortion & Warp', 'Pinch/Bulge'),
  take('polar', 'Distortion & Warp', 'Polar Coordinates'), take('swirl', 'Distortion & Warp'), TILES,
  take('turbulent_displace', 'Distortion & Warp'), take('wave_warp', 'Distortion & Warp'), take('ripple', 'Distortion & Warp', 'Circular Ripple')];
// Shadow (Alight Motion's Border & Shadow > Shadow): a soft copy of the layer's silhouette all the way round it,
// Size wide, moved by Position (canvas pixels, X right, Y down), drawn under the layer.
const SHADOW = {
  id: 'shadow', name: 'Shadow', cat: 'Stylize',
  params: [L.drop_shadow.params[0], { k: 'size', n: 'Size', t: 'f', d: 4, min: 0, max: 500, step: 1, px: true, unit: 'px' },
    { k: 'alpha', n: 'Alpha', t: 'f', d: 100, min: 0, max: 100, step: 1, unit: '%' }, { k: 'pos', n: 'Position', t: 'p', d: [3, 3], abs: true }],
  passes: [
    { frag: 'void main(){ fragColor = vec4(p_color.rgb, 1.) * OB(v_uv - (p_pos - .5)).a; }' },
    { u: H, frag: GBLUR('p_size') },
    { u: V, frag: GBLUR('p_size') },
    { frag: 'void main(){ vec4 o = texture(u_orig, v_uv); vec4 s = T(v_uv) * p_alpha / 100.; fragColor = o + s * (1. - o.a); }' },
  ],
};
const LEGACY_STYLE = [SHADOW, take('edge_detect', 'Stylize', 'Find Edges'), take('glow', 'Stylize'), take('halftone', 'Stylize', 'Halftone Dots'),
  take('inner_glow', 'Stylize', 'Inner Glow', { color: '#ffffff', opacity: 80, size: 25, distance: 0 })];
const LEGACY_GEN = [take('checkerboard', 'Generate', 'Checker'), take('grid', 'Generate'), take('stripes', 'Generate'), take('lens_flare', 'Generate')];
const LEGACY_KEY = [take('chroma_key', 'Keying & Matte'), take('luma_key', 'Keying & Matte'), take('unmultiply', 'Keying & Matte'), take('remove_white', 'Keying & Matte')];
const X = 'Extras';
const EXTRAS = [take('hue_saturation', X), take('levels', X), take('tint', X), take('black_white', X), take('sepia', X), take('vignette', X, 'Darken Vignette'),
  take('light_leaks', X), take('flash', X), take('chromatic_aberration', X), take('fisheye', X), { ...take('offset', X, 'Offset (Scroll)'), id: 'offset_scroll' },
  take('shake', X, 'Camera Shake'), take('perspective', X), take('skew', X), take('flip', X), take('stretch', X), take('outline', X), take('drop_shadow', X),
  take('emboss', X), take('cartoon', X), take('scanlines', X), take('letterbox', X), take('glitch', X), take('digital_glitch', X), take('vhs', X),
  take('noise', X, 'Film Grain'), take('old_film', X), take('crt', X), take('linear_gradient', X), take('radial_gradient', X), take('fractal_noise', X),
  take('solid_overlay', X), take('tilt_shift', X)];

const byName = (a, b) => a.name.localeCompare(b.name);
export const EFFECTS = [
  ...[...LEGACY_BLUR, ...BLUR_FX].sort(byName),
  ...[...LEGACY_COLOR, ...COLOR_FX, FOUR_COLOR, COLOR_BALANCE].sort(byName),
  ...[...LEGACY_DISTORT, ...DISTORT_FX, SHATTER, PIN_WARP].sort(byName),
  ...[...LEGACY_STYLE, ...STYLIZE_FX].sort(byName),
  ...[...LEGACY_GEN, ...GENERATE_FX].sort(byName),
  ...THREED_FX.slice().sort(byName),
  ...MOVE_FX.slice().sort(byName),
  ...REPEAT_FX.slice().sort(byName),
  ...[...LEGACY_KEY, ...KEYING_FX].sort(byName),
  ...[take('blink', 'Opacity'), ...OPACITY_FX].sort(byName),
  ...TEXT_FX.slice().sort(byName),
  ...UTILITY_FX.slice().sort(byName),
  ...EXTRAS.sort(byName),
];
// Alight Motion versions: an effect that works differently in AM is replaced in the library by its AM version (the old
// one stays, hidden, so old projects still render it); the others get AM's controls on top of their own shader.
for (const d of AM_FX) {
  const i = EFFECTS.findIndex((e) => e.id === d.replaces);
  if (i < 0) throw new Error(`AM effect ${d.id} replaces unknown ${d.replaces}`);
  EFFECTS[i].hidden = true;
  EFFECTS.splice(i + 1, 0, d);
}
for (const e of EFFECTS) if (ADAPT[e.id]) Object.assign(e, ADAPT[e.id]);
// Points are relative to the layer's anchor unless marked abs.
for (const e of EFFECTS) for (const p of [...e.params, ...(e.ui || [])]) if (p.t === 'p' && p.rel === undefined) p.rel = !p.abs;

export const EFFECT_MAP = Object.fromEntries(EFFECTS.map((e) => [e.id, e]));

// Pass list normalisation: single-frag effects become one pass; hook-only effects have none.
export function passesOf(def) {
  if (def.passes) return def.passes;
  return def.frag ? [{ frag: def.frag }] : [];
}

// Fragment source with uniform declarations for the effect's params.
export function fragSource(def, pass) {
  const decl = def.params.map((p) => {
    if (['str', 'l', 'sec', 'cv', 'file'].includes(p.t)) return '';
    if (p.t === 'c') return `uniform vec4 p_${p.k};`;
    if (p.t === 'p') return `uniform vec2 p_${p.k};`;
    return `uniform float p_${p.k};`;
  }).join('\n');
  return `${PRELUDE}\n${decl}\n${pass.frag}`;
}

// Alight Motion controls. An effect may list def.ui: the controls the user sees, with AM's names, defaults, ranges and
// options. def.params stay the values its shader and JS hooks were written with, and def.to(P) turns the first into the
// second. An effect instance made with the AM controls carries fx.ui; older instances (no mark) keep their old controls.
export const controlsOf = (def, fx) => (def.ui && (!fx || fx.ui) ? def.ui : def.params);

// Parameter values of an effect at local time lt, in the names its shader and hooks use.
export function evalParams(def, fx, lt) {
  if (def.ui && fx && fx.ui) return { ...evalList(def.params, null, lt), ...def.to(evalList(def.ui, fx, lt), lt, fx) };
  return evalList(def.params, fx, lt);
}
function evalList(list, fx, lt) {
  const P = {};
  for (const pd of list) {
    if (!pd.k) continue;
    const st = fx && fx.params ? fx.params[pd.k] : undefined;
    let v = st === undefined ? pd.d : evalProp(st, lt);
    if (pd.t === 'f' || pd.t === 's') v = Number(v ?? pd.d) || 0;
    else if (pd.t === 'b') v = !!v;
    else if (pd.t === 'c' || pd.t === 'p' || pd.t === 'cv') v = Array.isArray(v) ? v : pd.d;
    else v = v == null ? '' : String(v);
    P[pd.k] = v;
  }
  return P;
}

// Animation preset of an effect (def.presets): `set` puts values in (their keyframes cleared), `keys` lays keyframes
// from local time t0 ([seconds, value] pairs), squeezed to fit when the layer ends sooner.
export function applyEffectPreset(def, fx, preset, t0 = 0, dur = Infinity) {
  const fresh = (k, v) => { if (!fx.params[k]) { const pd = def.params.find((x) => x.k === k); fx.params[k] = prop(pd ? (Array.isArray(pd.d) ? pd.d.slice() : pd.d) : v); } return fx.params[k]; };
  for (const [k, v] of Object.entries(preset.set || {})) { const p = fresh(k, v); p.v = v; p.k = []; }
  const lists = Object.values(preset.keys || {});
  const last = Math.max(0, ...lists.flatMap((l) => l.map((x) => x[0])));
  const room = Math.max(0, dur - t0);
  const f = last > room && last > 0 ? room / last : 1;
  for (const [k, list] of Object.entries(preset.keys || {})) {
    const p = fresh(k, list[0][1]);
    p.k = []; p.v = list[0][1];
    for (const [t, v] of list) setKey(p, t0 + t * f, v, 'linear');
  }
}

export function effectHint(def) {
  if (def.hint) return def.hint;
  if (def.only === 'text') return 'Works on text layers.';
  if (def.only === 'shape') return 'Works on shape layers.';
  if (def.shape) return 'On shape layers it follows the outline; on other layers it uses a simpler version.';
  if (def.special === 'motion') return 'Blurs movement from keyframes and Move & Transform effects.';
  if (def.special === 'echo') return 'Repeats the layer\'s keyframed movement as trailing copies.';
  if (def.special === 'timequant') return 'Steps keyframed animation at a lower frame rate.';
  if (def.xform) return 'Moves the whole layer. On a null, it moves every child layer too.';
  return '';
}
