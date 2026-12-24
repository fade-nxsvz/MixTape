// Alight Motion controls for Move & Transform. See am.js for how ADAPT / AM_FX work. The code is MixTape's own.
//
// Oscillate adds its Frequency up over time, so keyframing it only changes how fast it swings. The others still count
// frequency x the layer's local time.
import { Tm, Rm, Sm } from '../mat.js';
import { evalProp, integralProp } from '../keyframes.js';
import { PT, BOOL, SEL } from './core.js';
import { AM_FX, N, P100, A } from './am.js';

const M = 'Move & Transform';
const fx = (id, replaces, name, params, more) => AM_FX.push({ id, replaces, name, cat: M, params, ...more });
const rad = (d) => (d * Math.PI) / 180;
// smooth random in -1..1 (value noise on a hashed lattice)
const hash = (n) => { const x = Math.sin(n * 91.3458 + 47.853) * 23421.631; return x - Math.floor(x); };
const noise = (x, s = 0) => { const i = Math.floor(x); const f = x - i; const u = f * f * (3 - 2 * f); return (hash(i + s * 7.31) * (1 - u) + hash(i + 1 + s * 7.31) * u) * 2 - 1; };
const tri = (x) => { const f = x - Math.floor(x); return 1 - 4 * Math.abs(f - 0.5); }; // period 1, -1..1
const WAVE = ['Sine', 'Triangle'];
// "towards the viewer" without a 3D camera: a depth offset shown as a size change
const depth = (z) => 1000 / Math.max(100, 1000 - z);

fx('am_shake', 'auto_shake', 'Shake',
  [N('mag', 'Magnitude', 50, 0, 2000, 1), N('freq', 'Frequency (Hz)', 2, 0, 16), N('evolution', 'Evolution', 0, 0, 2000), N('seed', 'Seed', 0, 0, 5), A('angle', 'Angle', 45),
    P100('slack', 'Slack', 25), N('zshake', 'Shake Z', 0, 0, 2000, 1)],
  { xform: (P, c) => {
    // shakes along Angle; Slack is how much it also shakes across it
    const e = P.evolution + P.freq * c.lt; const a = rad(P.angle);
    const dx = noise(e, P.seed * 3.1) * P.mag; const dy = noise(e + 74.3, P.seed * 5.7) * P.mag * P.slack / 100;
    const pre = Tm(dx * Math.cos(a) - dy * Math.sin(a), dx * Math.sin(a) + dy * Math.cos(a));
    return P.zshake ? { pre, post: Sm(depth(noise(e + 141.9, P.seed * 9.2) * P.zshake)) } : { pre };
  } });
fx('am_jitter', 'random_jitter', 'Jitter',
  [A('angle', 'Angle', 45, 0, 180), N('freq', 'Frequency (Hz)', 30, 1, 60), N('mag', 'Magnitude', 25, 1, 2000, 1), N('seed', 'Seed', 0, 0, 10), P100('slack', 'Slack', 0), N('zjitter', 'Jitter Z', 0, 0, 2000, 1)],
  { xform: (P, c) => {
    // jumps to a new random spot Frequency times a second
    const k = Math.floor(c.lt * Math.max(P.freq, 0.01)); const a = rad(P.angle); const r = (o) => hash(k * 1.731 + o + P.seed * 13.7) * 2 - 1;
    const m = r(0) * P.mag; const m2 = r(5.3) * P.mag * P.slack / 100;
    const pre = Tm(Math.sin(a) * m + Math.cos(a) * m2, Math.cos(a) * m - Math.sin(a) * m2);
    return P.zjitter ? { pre, post: Sm(depth(r(9.1) * P.zjitter)) } : { pre };
  } });
fx('am_oscillate', 'oscillate', 'Oscillate',
  [SEL('direction', 'Direction', ['Angle', 'Depth', 'Orbit']), A('angle', 'Angle', 45, -3600, 3600), N('freq', 'Frequency (Hz)', 2, 0, 16), N('mag', 'Magnitude', 25, 0, 4000, 1),
    SEL('type', 'Wave', WAVE), N('phase', 'Phase', 0, 0, 1000)],
  { xform: (P, c) => {
    // Phase 1 is half a swing, and both waves start at the centre
    const x = (c.fx && c.fx.params.freq ? integralProp(c.fx.params.freq, c.lt) : P.freq * c.lt) + P.phase / 2;
    const w = (o) => P.mag * (P.type > 0.5 ? tri(x + o + 0.25) : Math.sin((x + o) * 2 * Math.PI));
    const a = rad(P.angle); const m = w(0); const d = Math.round(P.direction);
    if (d === 1) return { post: Sm(depth(m)) };
    if (d !== 2) return { pre: Tm(Math.cos(a) * m, Math.sin(a) * m) };
    const m2 = w(0.25); // Orbit: a circle that starts along Angle
    return { pre: Tm(Math.cos(a) * m2 - Math.sin(a) * m, Math.sin(a) * m2 + Math.cos(a) * m) };
  } });
// Pulsate and Swing: one full swing every two units of frequency x time, as in AM
const half = (P, c) => { const x = P.freq * c.lt + P.phase; return P.type > 0.5 ? tri(x / 2) : Math.sin(x * Math.PI); };
fx('am_pulsate', 'pulse_size', 'Pulsate',
  [N('freq', 'Frequency (Hz)', 2, 0, 16), N('minsize', 'Min size', 0.9, 0, 1), N('maxsize', 'Max size', 1.1, 1, 2), N('phase', 'Start phase', 0, 0, 2), SEL('type', 'Wave', WAVE)],
  { xform: (P, c) => ({ post: Sm(P.minsize + (P.maxsize - P.minsize) * (half(P, c) + 1) / 2) }) });
fx('am_swing', 'swing', 'Swing',
  [N('freq', 'Frequency (Hz)', 2, 0.1, 16), A('a1', 'Angle 1', -30, -180, 180), A('a2', 'Angle 2', 30, -180, 180), N('phase', 'Start phase', 0, 0, 2), SEL('type', 'Wave', WAVE)],
  { xform: (P, c) => ({ pre: Rm(rad(P.a1 + (P.a2 - P.a1) * (half(P, c) + 1) / 2)) }) });
fx('am_spin', 'spin', 'Spin', [N('rpm', 'Speed (rpm)', 60, -3600, 3600, 0.1)],
  { xform: (P, c) => ({ pre: Rm(rad(P.rpm * 6 * c.lt)) }) });
fx('am_random_displace', 'random_displacement', 'Random Displacement',
  [N('mag', 'Magnitude', 50, 0, 2000, 1), N('evolution', 'Evolution', 0, 0, 2000), N('seed', 'Seed', 0, 0, 5), N('scatter', 'Scatter', 0.5, 0, 2)],
  { xform: (P, c) => {
    // a fixed random offset that depends on where the layer is; animate Evolution to move it
    const tr = c.clip && c.clip.transform; const px = tr ? Number(evalProp(tr.x, c.lt)) || 0 : 0; const py = tr ? Number(evalProp(tr.y, c.lt)) || 0 : 0;
    const k = px * P.scatter / 50 + py * P.scatter / 500 + P.evolution;
    return { pre: Tm(noise(k, P.seed * 4.7) * P.mag, noise(k + 74.6, P.seed * 8.3) * P.mag) };
  } });
fx('am_scale_assist', 'scale_assist', 'Scale Assist',
  [SEL('axis', 'Axis', ['X', 'Y', 'X, Y', 'X, -Y'], 3), N('scale', 'Scale', 1, 0, 1000), N('damp', 'Damping', 1, 0, 1000)],
  { xform: (P) => {
    const a = Math.round(P.axis); const s = P.scale;
    const sx = a === 1 ? 1 : s; const sy = a === 0 ? 1 : a === 1 ? s : a === 2 ? s * P.damp : 1 - (s - 1) * P.damp;
    return { post: Sm(sx, sy) };
  } });

// Raster versions: these move the layer's pixels inside its own box rather than the layer itself
fx('am_stretch', 'stretch_axis', 'Stretch', [N('scale', 'Scale', 1, 0.01, 50), A('angle', 'Angle', 0), BOOL('contentOnly', 'Mask to layer')],
  { frag: `void main(){ vec2 lp = LPX(); float a = radians(p_angle); vec2 q = rot2((U2L(v_uv) - .5) * lp, -a); q.x /= max(p_scale, .01);
  vec4 c = LT(rot2(q, a) / lp + .5); fragColor = p_contentOnly > .5 ? c * T(v_uv).a : c; }` });
fx('am_raster_transform', 'raster_transform', 'Transform',
  [N('scale', 'Scale', 1, 0.01, 50), A('angle', 'Angle', 0), PT('offset', 'Offset'), BOOL('maskToLayer', 'Mask to layer'), P100('alpha', 'Opacity', 100), P100('fill', 'Fill', 0),
    SEL('sample', 'Sampling', ['Nearest', 'Linear'], 1)],
  { frag: `void main(){ vec4 base = T(v_uv); vec2 lp = LPX();
  vec2 st = rot2((U2L(v_uv) - U2L(p_offset)) * lp, -radians(p_angle)) / max(p_scale, .01); vec2 s = st / lp + .5;
  vec4 c = p_sample < .5 ? LT((floor(s * lp) + .5) / lp) : LT(s); if (p_maskToLayer > .5) c *= base.a;
  fragColor = over(c * p_alpha / 100., base * p_fill / 100.); }` });
fx('am_offset', 'offset', 'Offset', [PT('offset', 'Offset'), N('feather', 'Feather', 0, 0, 1), BOOL('mask', 'Mask to layer')],
  // scrolls the layer's picture inside its box, wrapping round at the edges
  { frag: `void main(){ vec4 base = T(v_uv); vec2 o = U2L(p_offset) - U2L(u_la); vec2 s = fract(U2L(v_uv) - o);
  vec2 fd = (.5 - abs(fract(o) - .5)) * 2. * p_feather; vec2 k = p_feather < 1e-4 ? vec2(1.) : smoothstep(vec2(0.), max(fd, vec2(1e-4)), min(s, 1. - s));
  vec4 c = LT(s) * k.x * k.y; fragColor = p_mask > .5 ? c * base.a : c; }` });
