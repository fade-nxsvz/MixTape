// Alight Motion's controls for MixTape's effects.
//
// Control names, defaults, ranges and options follow Alight Motion's own effect list, so values can be copied across.
// Nothing here is Alight Motion code: the shaders are MixTape's own, written from what each AM control does.
//
// Two kinds of entry:
//   ADAPT[id] = { ui, to }   the effect keeps its shader; ui is the AM control list and to(P) turns those values into
//                            the shader's own values (see controlsOf / evalParams in effects.js).
//   AM_FX = [def, ...]       effects that work differently in AM get a new definition with AM's behaviour. Each names
//                            the effect it `replaces`; that one is hidden from the library but still renders in old projects.
//
// Units: percent controls show 0-100 %, plain numbers keep AM's scale (usually a share of the screen or layer),
// angles are degrees, and points stay in canvas pixels from the layer's anchor so the on-canvas handles keep working.
import { F, INT, PCT, ANG, COL, PT, BOOL, SEL, H, V, COLOR, GBLUR } from './core.js';

let PRJ = { width: 1920, height: 1080 };
// The renderer tells us the project size, since many AM amounts are a share of the screen.
export function amProject(p) { if (p && p.width && p.height) PRJ = p; }
const PW = () => PRJ.width;
const PH = () => PRJ.height;
const DIAG = () => Math.hypot(PRJ.width, PRJ.height);

// AM-style controls
const N = (k, n, d, min, max, step = 0.01) => F(k, n, d, min, max, { step });
const P100 = (k, n, d, min = 0, max = 100) => PCT(k, n, d, min, max, { step: 0.1 });
const A = (k, n, d, min = 0, max = 3600) => ANG(k, n, d, min, max);
const SEC = (n) => ({ t: 'sec', n });
const RGBA_MODE = ['Minimum', 'Maximum', 'Average', 'Off'];

const ADAPT = {};
const AM_FX = [];
export { ADAPT, AM_FX, N, P100, A, SEC, PW, PH, DIAG };
// The other categories live in am-*.js and add to ADAPT / AM_FX when effects.js imports them.

// Shared GLSL: luma / chroma split (chroma roughly within ±0.5) and the chroma of a hue, for hue wheels.
export const YUV = `vec3 toYUV(vec3 c){ float y = luma(c); return vec3(y, (c.b - y) * .5389, (c.r - y) * .635); }
vec3 fromYUV(vec3 v){ float r = v.x + v.z / .635; float b = v.x + v.y / .5389; return vec3(r, (v.x - .2126 * r - .0722 * b) / .7152, b); }
vec2 TINT(float h){ return toYUV(hsv2rgb(vec3(h / 360., 1., .5))).yz; }`;
// AM's hue wheel: a hue, how much of it, and (on some) a brightness shift. Shown as a labelled group of three controls.
export const WHEEL = (k, n, bias = true, amt = 0) => [SEC(n), A(`${k}_h`, 'Hue', 0, 0, 360), P100(`${k}_a`, 'Amount', amt), ...(bias ? [N(`${k}_b`, 'Brightness', 0, -1, 1)] : [])];
export const BLEND3 = ['Normal', 'Multiply', 'Screen'];
// straight colour u blended with straight colour c by mode m (0 normal, 1 multiply, 2 screen)
export const BLENDF = 'vec3 BL(vec3 u, vec3 c, float m){ return m < .5 ? c : m < 1.5 ? u * c : 1. - (1. - u) * (1. - c); }';

// ---------- shared GLSL ----------
// Streaks: walk n samples along a path and keep, per channel, the minimum, maximum or average (or leave it).
const STREAK = `
float PK(float mn, float mx, float av, float o, float m){ return m < .5 ? mn : m < 1.5 ? mx : m < 2.5 ? av : o; }
vec4 SPICK(vec4 mn, vec4 mx, vec4 av, vec4 o){
  vec4 r = vec4(PK(mn.r, mx.r, av.r, o.r, p_rmode), PK(mn.g, mx.g, av.g, o.g, p_gmode), PK(mn.b, mx.b, av.b, o.b, p_bmode), PK(mn.a, mx.a, av.a, o.a, p_amode));
  return vec4(r.rgb * r.a, r.a);
}`;
const STREAK_CTRL = [SEL('rmode', 'R', RGBA_MODE, 1), SEL('gmode', 'G', RGBA_MODE, 1), SEL('bmode', 'B', RGBA_MODE, 1), SEL('amode', 'A', RGBA_MODE, 1)];
// distance from a point to the layer centre in the layer's own 0..1 box (AM measures "adaptive" blurs this way)
const LDIST = 'float LDIST(vec2 uv, vec2 c){ return length(U2L(uv) - U2L(c)); }';

// ======================= Blur =======================
const B = 'Blur';
ADAPT.box_blur = { ui: [N('strength', 'Strength', 0.15, 0, 1)], to: (P) => ({ strength: (P.strength * PW()) / 8, edge: false }) };
ADAPT.directional_blur = { ui: [N('strength', 'Strength', 0.15, 0, 1), A('angle', 'Angle', 0)], to: (P) => ({ strength: (P.strength * PH()) / 2, angle: P.angle }) };
ADAPT.gaussian_blur = { ui: [N('strength', 'Strength', 0.15, 0, 2)], to: (P) => ({ strength: P.strength * 0.095 * DIAG(), dir: 0, edge: false }) };
ADAPT.inner_blur = {
  ui: [N('strength', 'Strength', 0.15, 0, 1), INT('iterations', 'Iterations', 2, 1, 6)],
  to: (P) => ({ strength: ((P.strength * PW()) / 8) * Math.sqrt(Math.max(1, P.iterations)) }),
};
ADAPT.sharpen = {
  ui: [N('strength', 'Strength', 1, 0, 20, 0.1), N('radius', 'Radius', 1, 1, 10, 0.1)],
  to: (P) => ({ amount: P.strength * 400, radius: P.radius }),
};
ADAPT.spin_blur = { ui: [PT('center', 'Center'), N('angle', 'Angle', 5, 0, 60, 0.1)], to: (P) => ({ center: P.center, angle: P.angle }) };
ADAPT.motion_blur = {
  ui: [N('tune', 'Tune', 1, 0, 4), BOOL('usePos', 'Position', true), BOOL('useScale', 'Scale', true), BOOL('useAngle', 'Angle', true)],
  to: (P) => ({ shutter: 180 * P.tune, samples: 16, usePos: P.usePos, useScale: P.useScale, useAngle: P.useAngle }),
};

// radial blurs towards / away from a centre: Zoom Blur, Chromatic Zoom Blur and Lens Blur
const RADIAL = (body) => `${LDIST}
void main(){
  vec2 v = (v_uv - p_center) * u_res; float d = LDIST(v_uv, p_center);
  float len = p_strength * .5 * length(u_res) * ${body};
  vec2 dir = length(v) > 1e-3 ? normalize(v) : vec2(0.);
  int n = int(clamp(len, 2., 96.));
  vec4 acc = vec4(0.); vec3 wsum = vec3(0.); float asum = 0.;
  for (int i = 0; i < 96; i++) { if (i >= n) break; float t = float(i) / float(n - 1);
    vec4 c = TB(v_uv - dir * len * (t - .5) / u_res); vec3 w = WCOL(t); acc += vec4(c.rgb * w, c.a); wsum += w; asum += 1.; }
  fragColor = vec4(acc.rgb / max(wsum, vec3(1e-4)), acc.a / max(asum, 1.));
}`;
const WHITE = 'vec3 WCOL(float t){ return vec3(1.); }';
AM_FX.push({
  id: 'am_zoom_blur', replaces: 'zoom_blur', name: 'Zoom Blur', cat: B,
  params: [PT('center', 'Center'), N('strength', 'Strength', 0.15, 0, 1), BOOL('adaptive', 'Adaptive', true)],
  frag: `${WHITE}\n${RADIAL('(p_adaptive > .5 ? d : smoothstep(0., 5. / length(u_res), d))')}`,
});
AM_FX.push({
  id: 'am_chromatic_zoom_blur', replaces: 'chromatic_zoom_blur', name: 'Chromatic Zoom Blur', cat: B,
  params: [PT('center', 'Center'), N('strength', 'Strength', 0.15, 0, 2), BOOL('adaptive', 'Adaptive', true)],
  // red at the inner end of each streak, green in the middle, blue at the outer end
  frag: `vec3 WCOL(float t){ return vec3(smoothstep(.65, 0., t), 1. - abs(t * 2. - 1.), smoothstep(.35, 1., t)) + .02; }
${RADIAL('(p_adaptive > .5 ? d : smoothstep(0., 5. / length(u_res), d))')}`,
});
AM_FX.push({
  id: 'am_lens_blur', replaces: 'lens_blur', name: 'Lens Blur', cat: B,
  params: [PT('center', 'Center'), N('strength', 'Strength', 0.15, 0, 1), N('radius', 'Radius', 0.15, 0, 1)],
  // sharp inside Radius (a share of the layer), blurring outwards towards the edges
  frag: `${WHITE}\n${RADIAL('smoothstep(p_radius, 1., d)')}`,
});

// Streaks: smear along a line / a circle / out from a centre, per channel min / max / average
AM_FX.push({
  id: 'am_linear_streaks', replaces: 'linear_streaks', name: 'Linear Streaks', cat: B,
  params: [N('strength', 'Strength', 0.15, 0, 1), A('angle', 'Angle', 0), P100('alpha', 'Opacity', 100), N('bias', 'Bias', 0, -1, 1), ...STREAK_CTRL],
  frag: `${STREAK}
void main(){
  vec4 o = T(v_uv); vec4 u = unpre(o);
  vec2 vel = vec2(cos(radians(p_angle)), -sin(radians(p_angle))) * p_strength * u_res.y;
  int n = int(clamp(length(vel), 2., 100.));
  vec4 mn = u; vec4 mx = u; vec4 sm = vec4(0.);
  for (int i = 0; i < 100; i++) { if (i >= n) break; vec4 c = unpre(TB(v_uv - vel * (float(i) / float(n - 1) - (.5 + p_bias * .5)) / u_res));
    mn = min(mn, c); mx = max(mx, c); sm += c; }
  fragColor = mix(o, SPICK(mn, mx, sm / float(n), u), p_alpha / 100.);
}`,
});
AM_FX.push({
  id: 'am_spin_streaks', replaces: 'spin_streaks', name: 'Spin Streaks', cat: B,
  params: [PT('center', 'Center'), N('sweep', 'Sweep', 5, 0, 60, 0.1), P100('alpha', 'Opacity', 100), N('bias', 'Bias', 0, -1, 1), ...STREAK_CTRL],
  frag: `${STREAK}
void main(){
  vec4 o = T(v_uv); vec4 u = unpre(o); vec2 a = ASP(); vec2 p = (v_uv - p_center) * a; float sw = radians(p_sweep);
  int n = int(clamp(length(p * u_res.y) * sw, 2., 100.));
  vec4 mn = u; vec4 mx = u; vec4 sm = vec4(0.);
  for (int i = 0; i < 100; i++) { if (i >= n) break; vec4 c = unpre(TB(rot2(p, sw * (float(i) / float(n - 1) - (.5 + p_bias * .5))) / a + p_center));
    mn = min(mn, c); mx = max(mx, c); sm += c; }
  fragColor = mix(o, SPICK(mn, mx, sm / float(n), u), p_alpha / 100.);
}`,
});
AM_FX.push({
  id: 'am_zoom_streaks', replaces: 'zoom_streaks', name: 'Zoom Streaks', cat: B,
  params: [PT('center', 'Center'), N('strength', 'Strength', 0.15, 0, 1), P100('alpha', 'Opacity', 100), N('bias', 'Bias', 0, -1, 1), BOOL('adaptive', 'Adaptive', true), ...STREAK_CTRL],
  frag: `${STREAK}
${LDIST}
void main(){
  vec4 o = T(v_uv); vec4 u = unpre(o); vec2 v = (v_uv - p_center) * u_res; float d = LDIST(v_uv, p_center);
  float len = p_strength * .5 * length(u_res) * (p_adaptive > .5 ? d : 1.);
  vec2 dir = length(v) > 1e-3 ? normalize(v) : vec2(0.);
  int n = int(clamp(len, 2., 100.));
  vec4 mn = u; vec4 mx = u; vec4 sm = vec4(0.);
  for (int i = 0; i < 100; i++) { if (i >= n) break; vec4 c = unpre(TB(v_uv - dir * len * (float(i) / float(n - 1) - (.5 + p_bias * .5)) / u_res));
    mn = min(mn, c); mx = max(mx, c); sm += c; }
  fragColor = mix(o, SPICK(mn, mx, sm / float(n), u), p_alpha / 100.);
}`,
});

// Mask Blur: blurs what is behind the layer, more where the chosen channel of the layer is bright
const MASKCH = `float MASK(vec4 c){ vec4 u = unpre(c); int ch = int(p_channel + .5);
  return ch == 0 ? luma(u.rgb) : ch == 1 ? u.r : ch == 2 ? u.g : ch == 3 ? u.b : c.a; }`;
AM_FX.push({
  id: 'am_mask_blur', replaces: 'mask_blur', name: 'Mask Blur', cat: B,
  params: [N('strength', 'Strength', 0.35, 0, 1), SEL('channel', 'Channel', ['Luminance', 'Red', 'Green', 'Blue', 'Alpha'])],
  passes: [
    { u: H, frag: `${MASKCH}
void main(){ float r = p_strength / 8. * u_res.x * MASK(T(v_uv)); int n = int(clamp(r, 0., 48.));
  vec4 acc = BG(v_uv); float w = 1.;
  for (int i = 1; i <= 48; i++) { if (i > n) break; float x = float(i) * r / float(max(n, 1)); acc += BG(v_uv + vec2(x, 0.) / u_res) + BG(v_uv - vec2(x, 0.) / u_res); w += 2.; }
  fragColor = acc / w; }` },
    { u: V, frag: `${MASKCH}
void main(){ vec4 o = texture(u_orig, v_uv); float r = p_strength / 8. * u_res.x * MASK(o); int n = int(clamp(r, 0., 48.));
  vec4 acc = T(v_uv); float w = 1.;
  for (int i = 1; i <= 48; i++) { if (i > n) break; float y = float(i) * r / float(max(n, 1)); acc += T(v_uv + vec2(0., y) / u_res) + T(v_uv - vec2(0., y) / u_res); w += 2.; }
  fragColor = acc / w * o.a; }` },
  ],
});

// Mosaic in the layer's own pixels (it turns and scales with the layer, as in AM)
AM_FX.push({
  id: 'am_mosaic', replaces: 'mosaic', name: 'Mosaic', cat: B,
  params: [N('size', 'Size', 10, 1, 500, 1), PT('offset', 'Offset')],
  frag: `void main(){
  vec2 lp = LPX(); vec2 o = (U2L(p_offset) - .5) * lp; vec2 s = U2L(v_uv) * lp - o;
  vec2 c0 = floor(s / max(p_size, 1.)) * max(p_size, 1.); vec4 acc = vec4(0.);
  for (int j = 0; j < 4; j++) for (int i = 0; i < 4; i++) acc += LT((c0 + (vec2(float(i), float(j)) + .5) / 4. * max(p_size, 1.) + o) / lp);
  fragColor = acc / 16.;
}`,
});

// Streak Strips: cuts the layer into strips and stretches the first line of each across the strip
AM_FX.push({
  id: 'am_streak_strips', replaces: 'streak_strips', name: 'Streak Strips', cat: B,
  params: [N('amount', 'Count', 10, 0.5, 500, 0.1), A('angle', 'Angle', 45), N('phase', 'Phase', 0, 0, 1000, 0.1), BOOL('mask', 'Mask to layer', false), P100('alpha', 'Opacity', 100)],
  frag: `void main(){
  vec2 s = U2L(v_uv); float a = radians(p_angle);
  vec2 q = rot2(s - .5, a) + .5; float ph = p_phase / 10.;
  q.y = floor((q.y + ph) * max(p_amount, .01)) / max(p_amount, .01) - ph;
  vec4 base = T(v_uv); vec4 c = mix(base, LT(rot2(q - .5, -a) + .5), p_alpha / 100.);
  fragColor = p_mask > .5 ? base * (1. - c.a * base.a) + c * base.a : c;
}`,
});

// Unsharp Mask: sharpens where the blurred and sharp brightness differ by more than Threshold
AM_FX.push({
  id: 'am_unsharp_mask', replaces: 'unsharp_mask', name: 'Unsharp Mask', cat: B,
  params: [N('strength', 'Strength', 0.02, 0, 2), N('amount', 'Amount', 0.5, 0, 2), N('threshold', 'Threshold', 0.5, -0.5, 1), BOOL('showMask', 'Show mask', false)],
  passes: [
    { u: H, frag: 'void main(){ float r = p_strength * .25 * length(u_res); fragColor = T(v_uv); if (r < .5) return; vec4 a = vec4(0.); float w = 0.; for (int i = -24; i <= 24; i++) { float x = float(i) / 24. * r; float k = exp(-4. * float(i * i) / 576.); a += TB(v_uv + vec2(x, 0.) / u_res) * k; w += k; } fragColor = a / w; }' },
    { u: V, frag: 'void main(){ float r = p_strength * .25 * length(u_res); fragColor = T(v_uv); if (r < .5) return; vec4 a = vec4(0.); float w = 0.; for (int i = -24; i <= 24; i++) { float y = float(i) / 24. * r; float k = exp(-4. * float(i * i) / 576.); a += TB(v_uv + vec2(0., y) / u_res) * k; w += k; } fragColor = a / w; }' },
    { frag: `void main(){
  vec4 o = texture(u_orig, v_uv); vec4 b = T(v_uv); float dl = abs(luma(b.rgb) - luma(o.rgb)) * 4.;
  float t = smoothstep(p_threshold * .75, (p_threshold + 1.01) * .5, dl);
  vec4 sh = vec4(clamp(o.rgb * (1. + p_amount) - b.rgb * p_amount, 0., o.a), o.a);
  fragColor = p_showMask > .5 ? vec4(t, 0., 0., 1.) * o.a : mix(o, sh, t);
}` },
  ],
});

// Warp Blur: a noise field decides, per pixel, which way and how far to blur
AM_FX.push({
  id: 'am_warp_blur', replaces: 'warp_blur', name: 'Warp Blur', cat: B,
  params: [PT('offset', 'Offset'), N('strength', 'Strength', 0.25, 0, 2.5), N('evolution', 'Evolution', 0, -50, 50, 0.1),
    SEL('mode', 'Direction', ['φ (angle)', 'R (length)', 'φR', 'X', 'Y', 'XY'], 2), N('scale', 'Scale', 1, 0.01, 50), N('stretchX', 'Stretch X', 1, 0.01, 10), N('stretchY', 'Stretch Y', 1, 0.01, 10),
    N('seed', 'Seed', 0, 0, 5), INT('octaves', 'Octaves', 6, 1, 9), N('bias', 'Bias', 0, -1, 1)],
  frag: `float NZ(vec2 q, float k){ return fbm(q + vec2(k * 7.31, -k * 3.17) + p_seed * 13.7 + vec2(p_evolution * .37, p_evolution * .21), p_octaves) * 2. - 1. + p_bias; }
void main(){
  vec2 q = (U2L(v_uv) - U2L(p_offset)) * 4. * max(p_scale, .01) / vec2(max(p_stretchX, .01), max(p_stretchY, .01));
  int m = int(p_mode + .5); float n1 = NZ(q, 0.); float n2 = NZ(q * 1.31 + 5.2, 1.);
  vec2 d = m == 0 ? vec2(cos(n1 * TAU), sin(n1 * TAU)) : m == 1 ? normalize(U2L(v_uv) - U2L(p_offset) + 1e-4) * n1 : m == 2 ? vec2(cos(n1 * TAU), sin(n1 * TAU)) * n2
    : m == 3 ? vec2(n1, 0.) : m == 4 ? vec2(0., n1) : vec2(n1, n2);
  vec2 off = d * p_strength * .1 * length(u_res); vec4 acc = vec4(0.);
  for (int i = -24; i <= 24; i++) acc += TB(v_uv + off * float(i) / 24. / u_res);
  fragColor = acc / 49.;
}`,
});
