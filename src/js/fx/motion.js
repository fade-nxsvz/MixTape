// Move & Transform (move the layer itself), Repeat (copies of the layer) and Opacity effects.
import { Tm, Rm, Sm, mul, I } from '../mat.js';
import { evalProp } from '../keyframes.js';
import { F, INT, PX, PCT, ANG, HZ, SEL, BOOL, SEED, LAYER, REPEAT, ORDER, ALPHA, GBLUR, H, V } from './core.js';

const rad = (d) => (d * Math.PI) / 180;
const h1 = (n) => { const x = Math.sin(n * 12.9898 + 78.233) * 43758.5453; return x - Math.floor(x); };
const n1 = (x) => { const i = Math.floor(x); const f = x - i; const u = f * f * (3 - 2 * f); return (h1(i) * (1 - u) + h1(i + 1) * u) * 2 - 1; };
const WAVES = ['Sine', 'Triangle', 'Square', 'Sawtooth'];
function wave(x, type) {
  switch (Math.round(type)) {
    case 1: return (Math.asin(Math.sin(x)) * 2) / Math.PI;
    case 2: return Math.sin(x) >= 0 ? 1 : -1;
    case 3: { const f = x / (Math.PI * 2); return (f - Math.floor(f)) * 2 - 1; }
    default: return Math.sin(x);
  }
}
const PATHS = ['Circle', 'Ellipse', 'Figure 8', 'Wave', 'Square', 'Spiral', 'Line'];
function pathPos(type, u, w, h) {
  const a = u * Math.PI * 2;
  switch (Math.round(type)) {
    case 0: return [Math.cos(a) * w / 2, Math.sin(a) * w / 2];
    case 1: return [Math.cos(a) * w / 2, Math.sin(a) * h / 2];
    case 2: return [Math.sin(a) * w / 2, Math.sin(a * 2) * h / 4];
    case 3: return [(u - 0.5) * w, Math.sin(a * 2) * h / 2];
    case 4: { const s = ((u % 1) + 1) % 1 * 4; const k = Math.floor(s); const f = s - k;
      const pts = [[-1, -1], [1, -1], [1, 1], [-1, 1], [-1, -1]];
      return [((pts[k][0] + (pts[k + 1][0] - pts[k][0]) * f) * w) / 2, ((pts[k][1] + (pts[k + 1][1] - pts[k][1]) * f) * h) / 2]; }
    case 5: return [Math.cos(a * 3) * (w / 2) * u, Math.sin(a * 3) * (h / 2) * u];
    default: return [(u - 0.5) * w, 0];
  }
}

const MOVE = 'Move & Transform';
export const MOVE_FX = [
  {
    id: 'auto_shake', name: 'Auto-Shake', cat: MOVE,
    params: [HZ('frequency', 'Frequency', 8, 0, 60), PX('magX', 'Magnitude X', 30, 0, 1000), PX('magY', 'Magnitude Y', 30, 0, 1000),
      ANG('rotation', 'Rotation', 0, 0, 180), PCT('scale', 'Scale', 0, 0, 100), SEED()],
    xform: (P, c) => {
      const t = c.lt * P.frequency + P.seed * 31.7;
      return { pre: mul(Tm(n1(t) * P.magX, n1(t + 57.3) * P.magY), mul(Rm(rad(n1(t + 113.1) * P.rotation)), Sm(1 + n1(t + 211.7) * P.scale / 100))) };
    },
  },
  {
    id: 'move_along_path', name: 'Move Along Path', cat: MOVE,
    params: [SEL('path', 'Path', PATHS), PX('w', 'Width', 500, 0, 5000), PX('h', 'Height', 300, 0, 5000), SEL('timing', 'Timing', ['Loop at speed', 'Use progress']),
      F('speed', 'Speed (loops / s)', 0.5, -10, 10, { step: 0.05 }), PCT('progress', 'Progress', 0, 0, 100), ANG('phase', 'Start offset', 0), BOOL('orient', 'Orient along path', false)],
    xform: (P, c) => {
      let u = (P.timing > 0.5 ? P.progress / 100 : c.lt * P.speed) + P.phase / 360;
      if (Math.round(P.path) === 3 || Math.round(P.path) === 6) u = Math.min(1, Math.max(0, P.timing > 0.5 ? u : u - Math.floor(u)));
      const [x, y] = pathPos(P.path, u, P.w, P.h);
      let m = Tm(x, y);
      if (P.orient) { const a = pathPos(P.path, u - 0.002, P.w, P.h); const b = pathPos(P.path, u + 0.002, P.w, P.h); m = mul(m, Rm(Math.atan2(b[1] - a[1], b[0] - a[0]))); }
      return { pre: m };
    },
  },
  {
    id: 'offset', name: 'Offset', cat: MOVE,
    params: [PX('x', 'Offset X', 100, -4000, 4000), PX('y', 'Offset Y', 0, -4000, 4000)],
    xform: (P) => ({ pre: Tm(P.x, P.y) }),
  },
  {
    id: 'oscillate', name: 'Oscillate', cat: MOVE,
    params: [ANG('direction', 'Direction', 0), PX('magnitude', 'Magnitude', 100, 0, 4000), HZ('frequency', 'Frequency', 1), ANG('phase', 'Phase', 0), SEL('wave', 'Wave', WAVES)],
    xform: (P, c) => {
      const d = wave(c.lt * P.frequency * Math.PI * 2 + rad(P.phase), P.wave) * P.magnitude;
      return { pre: Tm(Math.cos(rad(P.direction)) * d, Math.sin(rad(P.direction)) * d) };
    },
  },
  {
    id: 'pulse_size', name: 'Pulse Size', cat: MOVE,
    params: [PCT('amount', 'Amount', 20, -100, 300), HZ('frequency', 'Frequency', 1), ANG('phase', 'Phase', 0), SEL('wave', 'Wave', WAVES)],
    xform: (P, c) => ({ pre: Sm(Math.max(0, 1 + (P.amount / 100) * (wave(c.lt * P.frequency * Math.PI * 2 + rad(P.phase), P.wave) + 1) / 2)) }),
  },
  {
    id: 'random_displacement', name: 'Random Displacement', cat: MOVE,
    params: [PX('magnitude', 'Magnitude', 80, 0, 2000), F('speed', 'Speed', 0.6, 0, 20, { step: 0.05 }), ANG('rotation', 'Rotation', 0, 0, 180), PCT('scale', 'Scale', 0, 0, 100), SEED()],
    xform: (P, c) => {
      const t = c.lt * P.speed + P.seed * 13.3;
      const f = (o) => n1(t + o) * 0.7 + n1(t * 2.1 + o + 7) * 0.3;
      return { pre: mul(Tm(f(0) * P.magnitude, f(41) * P.magnitude), mul(Rm(rad(f(83) * P.rotation)), Sm(1 + f(131) * P.scale / 100))) };
    },
  },
  {
    id: 'random_jitter', name: 'Random Jitter', cat: MOVE,
    params: [F('rate', 'Jumps per second', 8, 0.1, 60, { step: 0.1 }), PX('magnitude', 'Magnitude', 30, 0, 2000), ANG('rotation', 'Rotation', 0, 0, 180), PCT('scale', 'Scale', 0, 0, 100), SEED()],
    xform: (P, c) => {
      const k = Math.floor(c.lt * P.rate) + P.seed * 101;
      const r = (o) => h1(k * 1.37 + o) * 2 - 1;
      return { pre: mul(Tm(r(1) * P.magnitude, r(2) * P.magnitude), mul(Rm(rad(r(3) * P.rotation)), Sm(1 + r(4) * P.scale / 100))) };
    },
  },
  {
    id: 'raster_transform', name: 'Raster Transform', cat: MOVE,
    params: [PX('x', 'Position X', 0, -4000, 4000), PX('y', 'Position Y', 0, -4000, 4000), PCT('scale', 'Scale', 100, 0, 1000), PCT('sx', 'Scale X', 100, -1000, 1000), PCT('sy', 'Scale Y', 100, -1000, 1000), ANG('rotation', 'Rotation', 0)],
    frag: `void main(){
  vec2 P = toPx(v_uv) - vec2(p_x, -p_y); vec2 s = p_scale / 100. * vec2(p_sx, p_sy) / 100.;
  P = rot2(P, radians(p_rotation)); P /= vec2(abs(s.x) < 1e-4 ? 1e-4 : s.x, abs(s.y) < 1e-4 ? 1e-4 : s.y);
  fragColor = TB(fromPx(P));
}`,
  },
  {
    id: 'scale_assist', name: 'Scale Assist', cat: MOVE,
    params: [PCT('scale', 'Scale', 100, 0, 1000), PCT('squash', 'Squash & stretch', 0, -90, 300), BOOL('keep', 'Keep area', true)],
    xform: (P) => { const k = P.squash / 100; const s = P.scale / 100; return { post: Sm(s * (1 + k), P.keep ? s / (1 + k) : s * Math.max(0, 1 - k)) }; },
  },
  {
    id: 'spin', name: 'Spin', cat: MOVE,
    params: [F('speed', 'Speed (° / s)', 90, -3600, 3600), ANG('start', 'Start angle', 0)],
    xform: (P, c) => ({ pre: Rm(rad(P.start + P.speed * c.lt)) }),
  },
  {
    id: 'stretch_axis', name: 'Stretch Axis', cat: MOVE,
    params: [PCT('amount', 'Stretch', 150, 0, 1000), ANG('angle', 'Axis angle', 0), BOOL('keep', 'Keep area', true)],
    xform: (P) => { const k = Math.max(0.001, P.amount / 100); const a = rad(P.angle); return { pre: mul(Rm(a), mul(Sm(k, P.keep ? 1 / k : 1), Rm(-a))) }; },
  },
  {
    id: 'swing', name: 'Swing', cat: MOVE,
    params: [ANG('angle', 'Angle', 15, 0, 180), HZ('frequency', 'Frequency', 1), ANG('phase', 'Phase', 0), F('decay', 'Decay', 0, 0, 10, { step: 0.05 }),
      SEL('pivot', 'Pivot', ['Anchor point', 'Top', 'Bottom', 'Left', 'Right'], 1), PX('px', 'Pivot offset X', 0, -4000, 4000), PX('py', 'Pivot offset Y', 0, -4000, 4000)],
    xform: (P, c) => {
      const th = rad(P.angle * Math.sin(c.lt * P.frequency * Math.PI * 2 + rad(P.phase)) * Math.exp(-P.decay * c.lt));
      const sz = c.size || { w: 0, h: 0 };
      const ax = Number(evalProp(c.clip.transform.anchorX, c.lt)) || 0; const ay = Number(evalProp(c.clip.transform.anchorY, c.lt)) || 0;
      const base = [[ax, ay], [0, -sz.h / 2], [0, sz.h / 2], [-sz.w / 2, 0], [sz.w / 2, 0]][Math.round(P.pivot)] || [ax, ay];
      const q = [base[0] - ax + P.px, base[1] - ay + P.py];
      return { post: mul(Tm(q[0], q[1]), mul(Rm(th), Tm(-q[0], -q[1]))) };
    },
  },
];

// ---------- Repeat ----------
const REP = 'Repeat';
export const REPEAT_FX = [
  {
    id: 'grid_repeat', name: 'Grid Repeat', cat: REP,
    params: [INT('cols', 'Columns', 3, 1, 20), INT('rows', 'Rows', 3, 1, 20), PX('sx', 'Spacing X', 300, 0, 4000), PX('sy', 'Spacing Y', 300, 0, 4000),
      PCT('stagger', 'Row offset', 0, -100, 100), PCT('scale', 'Copy scale', 100, 1, 400), ORDER()],
    frag: REPEAT('p_cols * p_rows', `float cx = mod(fi, p_cols); float ry = floor(fi / p_cols);
      off = vec2((cx - (p_cols - 1.) * .5 + mod(ry, 2.) * p_stagger / 100.) * p_sx, -(ry - (p_rows - 1.) * .5) * p_sy); sc = p_scale / 100.;`),
  },
  {
    id: 'linear_repeat', name: 'Linear Repeat', cat: REP,
    params: [INT('count', 'Copies', 5, 1, 64), PX('x', 'Offset X', 150, -4000, 4000), PX('y', 'Offset Y', 0, -4000, 4000), ANG('rotation', 'Rotation per copy', 0),
      PCT('scaleEnd', 'Scale of last copy', 100, 0, 400), PCT('opEnd', 'Opacity of last copy', 100), ORDER()],
    frag: REPEAT('p_count', `float t = N > 1 ? fi / float(N - 1) : 0.; off = vec2(p_x, -p_y) * fi; rot = -radians(p_rotation) * fi;
      sc = mix(1., p_scaleEnd / 100., t); op = mix(1., p_opEnd / 100., t);`),
  },
  {
    id: 'radial_repeat', name: 'Radial Repeat', cat: REP,
    params: [INT('count', 'Copies', 8, 1, 64), PX('radius', 'Radius', 300, 0, 4000), ANG('start', 'Start angle', -90), ANG('sweep', 'Sweep', 360, 0, 360),
      BOOL('rotate', 'Rotate copies', true), PCT('scale', 'Copy scale', 100, 1, 400), ORDER()],
    frag: REPEAT('p_count', `float n = p_sweep >= 359.9 ? float(N) : max(float(N - 1), 1.); float a = radians(p_start + p_sweep * fi / n);
      off = vec2(cos(a), -sin(a)) * p_radius; rot = p_rotate > .5 ? -(a - radians(p_start)) : 0.; sc = p_scale / 100.;`),
  },
  {
    id: 'repeat', name: 'Repeat', cat: REP,
    params: [INT('count', 'Copies', 6, 1, 64), PX('x', 'Position X', 80, -2000, 2000), PX('y', 'Position Y', 0, -2000, 2000), PCT('scale', 'Scale', 90, 1, 300),
      ANG('rotation', 'Rotation', 10), PCT('opacity', 'Opacity', 85), ORDER()],
    frag: REPEAT('p_count', `off = aoff; rot = arot; sc = asc; op = aop;
      aoff += rot2(vec2(p_x, -p_y), arot) * asc; arot -= radians(p_rotation); asc *= p_scale / 100.; aop *= p_opacity / 100.;`, '',
    'vec2 aoff = vec2(0.); float arot = 0.; float asc = 1.; float aop = 1.;'),
  },
  {
    id: 'repeat_along_path', name: 'Repeat Along Path', cat: REP,
    params: [SEL('path', 'Path', ['Circle', 'Arc', 'Wave', 'Spiral', 'Line']), INT('count', 'Copies', 12, 1, 64), PX('size', 'Path size', 600, 0, 5000),
      PCT('start', 'Start', 0), PCT('end', 'End', 100), BOOL('align', 'Align to path', true), PCT('scale', 'Copy scale', 60, 1, 400), ORDER()],
    frag: REPEAT('p_count', `float denom = (p_path < .5 && p_end - p_start >= 99.9) ? float(N) : max(float(N - 1), 1.);
      float u = mix(p_start, p_end, fi / denom) / 100.; vec2 a = PP(u); vec2 b = PP(u + .002);
      off = vec2(a.x, -a.y); rot = p_align > .5 ? -atan(b.y - a.y, b.x - a.x) : 0.; sc = p_scale / 100.;`,
    `vec2 PP(float u){ int t = int(p_path + .5); float S = p_size * .5; float a = u * TAU;
  if (t == 0) return vec2(cos(a), sin(a)) * S;
  if (t == 1) return vec2(cos(PI + u * PI), sin(PI + u * PI)) * S;
  if (t == 2) return vec2((u - .5) * 2. * S, sin(a * 2.) * S * .3);
  if (t == 3) return vec2(cos(a * 3.), sin(a * 3.)) * S * u;
  return vec2((u - .5) * 2. * S, 0.); }`),
  },
  {
    id: 'scatter_field', name: 'Scatter Field', cat: REP,
    params: [PX('spacing', 'Spacing', 220, 10, 3000), PCT('smin', 'Min scale', 40, 1, 400), PCT('smax', 'Max scale', 80, 1, 400), ANG('rotation', 'Random rotation', 180, 0, 180),
      PCT('jitter', 'Position randomness', 100), PCT('opmin', 'Min opacity', 100), SEED()],
    frag: `void main(){
  vec2 P = toPx(v_uv); float S = max(p_spacing, 1.); vec2 cell = floor(P / S); vec4 acc = vec4(0.);
  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
    vec2 g = cell + vec2(float(i), float(j)); vec2 r = hash2(g + p_seed * 7.13);
    vec2 ctr = (g + .5 + (r - .5) * p_jitter / 100.) * S;
    float sc = mix(p_smin, p_smax, hash(g + 3.31 + p_seed)) / 100.; float rt = (hash(g + 9.17 + p_seed) - .5) * 2. * radians(p_rotation);
    vec4 c = TB(fromPx(rot2(P - ctr, -rt) / max(sc, .01))) * mix(p_opmin / 100., 1., hash(g + 5.71 + p_seed));
    acc = over(c, acc);
  }
  fragColor = acc;
}`,
  },
  {
    id: 'scatter_repeat', name: 'Scatter Repeat', cat: REP,
    params: [INT('count', 'Copies', 20, 1, 128), PX('w', 'Area width', 1400, 0, 8000), PX('h', 'Area height', 800, 0, 8000), PCT('smin', 'Min scale', 30, 1, 400),
      PCT('smax', 'Max scale', 100, 1, 400), ANG('rotation', 'Random rotation', 180, 0, 180), SEED(), ORDER()],
    frag: REPEAT('p_count', `float k = fi + p_seed * 101.; off = (vec2(hash1(k * 1.7 + .3), hash1(k * 2.3 + 5.1)) - .5) * vec2(p_w, p_h);
      sc = mix(p_smin, p_smax, hash1(k * 3.1 + 2.)) / 100.; rot = (hash1(k * 4.7 + 9.) - .5) * 2. * radians(p_rotation);`),
  },
];

// ---------- Opacity ----------
const OPA = 'Opacity';
export const OPACITY_FX = [
  {
    id: 'block_dissolve', name: 'Block Dissolve', cat: OPA,
    params: [PCT('progress', 'Transition', 50), PX('block', 'Block size', 40, 1, 1000), PCT('feather', 'Softness', 5), SEED()],
    frag: ALPHA(`vec2 g = floor(toPx(v_uv) / max(p_block, 1.)); float r = hash(g + p_seed * 7.7); float f = max(p_feather / 100., 1e-3);
  a = smoothstep(r - f, r + f, 1. - p_progress / 100. * (1. + 2. * f) + f);`),
  },
  {
    id: 'dissolve', name: 'Dissolve', cat: OPA,
    params: [PCT('progress', 'Transition', 50), PX('grain', 'Grain size', 2, 1, 100, { step: 0.5 }), PCT('feather', 'Softness', 5), SEED()],
    frag: ALPHA(`vec2 g = floor(toPx(v_uv) / max(p_grain, 1.)); float r = hash(g + p_seed * 13.1); float f = max(p_feather / 100., 1e-3);
  a = smoothstep(r - f, r + f, 1. - p_progress / 100. * (1. + 2. * f) + f);`),
  },
  {
    id: 'fade_in_out', name: 'Fade In/Out', cat: OPA,
    params: [F('fin', 'Fade in (s)', 0.5, 0, 20, { step: 0.05 }), F('fout', 'Fade out (s)', 0.5, 0, 20, { step: 0.05 })],
    frag: ALPHA('a = min(p_fin > 0. ? clamp(u_time / p_fin, 0., 1.) : 1., p_fout > 0. ? clamp((u_dur - u_time) / p_fout, 0., 1.) : 1.);'),
  },
  {
    id: 'feather', name: 'Feather', cat: OPA,
    params: [PX('radius', 'Feather', 20, 0, 500)],
    passes: [
      { u: H, frag: GBLUR('p_radius', 'TB') },
      { u: V, frag: GBLUR('p_radius', 'TB') },
      { frag: 'void main(){ vec4 o = texture(u_orig, v_uv); float b = T(v_uv).a; fragColor = p_radius < .5 ? o : o * clamp((b - .5) * 2., 0., 1.); }' },
    ],
  },
  {
    id: 'flicker', name: 'Flicker', cat: OPA,
    params: [HZ('frequency', 'Frequency', 12, 0, 60), PCT('amount', 'Amount', 70), PCT('smooth', 'Smoothness', 30), SEED()],
    frag: ALPHA(`float x = u_time * p_frequency + p_seed * 17.3; float st = hash1(floor(x)); float sm = noise1(x) * .5 + .5;
  a = 1. - p_amount / 100. * mix(st, sm, p_smooth / 100.);`),
  },
  {
    id: 'pulse_opacity', name: 'Pulse Opacity', cat: OPA,
    params: [HZ('frequency', 'Frequency', 1), PCT('min', 'Minimum', 0), PCT('max', 'Maximum', 100), ANG('phase', 'Phase', 0), SEL('wave', 'Wave', WAVES)],
    frag: ALPHA('a = mix(p_min, p_max, wave(u_time * p_frequency * TAU + radians(p_phase), p_wave) * .5 + .5) / 100.;'),
  },
];

// Parenting Helper (Utility): follow another layer's movement.
export const PARENTING_HELPER = {
  id: 'parenting_helper', name: 'Parenting Helper', cat: 'Utility',
  params: [LAYER('target', 'Follow layer'), PCT('pos', 'Position', 100, -200, 200), PCT('rot', 'Rotation', 100, -200, 200), PCT('scale', 'Scale', 100, -200, 200)],
  xform: (P, c) => {
    const tgt = P.target && c.find ? c.find(P.target) : null;
    if (!tgt || tgt === c.clip) return null;
    const tNow = Math.max(0, Math.min(tgt.duration, c.tctx - tgt.start));
    const tRef = Math.max(0, Math.min(tgt.duration, c.clip.start - tgt.start));
    const ev = (k, t) => Number(evalProp(tgt.transform[k], t)) || 0;
    const dx = (ev('x', tNow) - ev('x', tRef)) * P.pos / 100; const dy = (ev('y', tNow) - ev('y', tRef)) * P.pos / 100;
    const dr = (ev('rotation', tNow) - ev('rotation', tRef)) * P.rot / 100;
    const s0 = ev('scale', tRef) || 100; const ds = 1 + (ev('scale', tNow) / s0 - 1) * P.scale / 100;
    return { pre: mul(Tm(dx, dy), mul(Rm(rad(dr)), Sm(Math.max(0, ds)))) };
  },
};
export { I };
