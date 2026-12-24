// Alight Motion controls for Stylize (AM's "Drawing" group). See am.js for how ADAPT / AM_FX work. The shaders are MixTape's own.
//
// AM sizes such as Radius, Width and Outset are pixels on a 1024 x 1024 picture; they grow with the frame's diagonal.
import { PT, BOOL, SEL, INT, COL, H, V, GBLUR, withDistMap } from './core.js';
import { ADAPT, AM_FX, N, P100, A, PW, PH, BLEND3, BLENDF } from './am.js';

const S = 'Stylize';
const fx = (id, replaces, name, params, frag, extra = {}) => AM_FX.push({ id, replaces, name, cat: S, params, ...(frag && /dist(Out|In)\(/.test(frag) ? { passes: withDistMap(frag) } : { frag }), ...extra });
const SC = 'length(u_res) / 1448.15';
// centred layer coordinates in short-side units, so cells stay square on any layer shape
const LN = 'vec2 LN(){ vec2 lp = LPX(); return (U2L(v_uv) - .5) * lp / min(lp.x, lp.y); }';

// Glow: an outer glow around the layer's shape, drawn behind it
fx('am_glow', 'glow', 'Glow',
  [N('radius', 'Radius', 100, 0, 400, 0.1), P100('alpha', 'Opacity', 75), N('hardness', 'Hardness', 0.5, 0, 1), COL('color', 'Color', '#FFFFAA'), SEL('blendMode', 'Blend mode', BLEND3, 2)],
  `${BLENDF}
void main(){ vec4 o = T(v_uv); float R = p_radius * ${SC}; if (R < .5) { fragColor = o; return; }
  float p = distOut(v_uv, R) / R; vec3 bg = unpre(BG(v_uv)).rgb;
  float k = (1. - smoothstep((1. - 1.5 / R) * p_hardness, 1., p)) * p_alpha / 100. * (p_blendMode < .5 ? p_color.a : 1.);
  fragColor = over(o, vec4(BL(bg, p_color.rgb, p_blendMode), 1.) * k); }`);
fx('am_inner_glow', 'inner_glow', 'Inner Glow',
  [N('radius', 'Radius', 50, 0, 400, 0.1), P100('alpha', 'Opacity', 75), N('hardness', 'Hardness', 0.2, 0, 1), COL('color', 'Color', '#FFFFAA'), SEL('blendMode', 'Blend mode', BLEND3, 2)],
  `${BLENDF}
void main(){ vec4 o = T(v_uv); float R = p_radius * ${SC}; if (o.a <= 0. || R < .5) { fragColor = o; return; }
  float p = 1. - smoothstep(p_hardness * R - .51, R + .51, distIn(v_uv, R + 1.));
  fragColor = mix(o, vec4(BL(unpre(o).rgb, p_color.rgb, p_blendMode), 1.) * o.a, p_alpha / 100. * p * p_color.a); }`);

// Halftones: Count cells across the layer's short side; darker areas get bigger dots / thicker lines
const HT = [N('amount', 'Count', 100, 0, 500, 1), N('strength', 'Strength', 0.5, 0, 1), A('angle', 'Angle', 45)];
fx('am_halftone_dots', 'halftone', 'Halftone Dots', [...HT, N('phase', 'Offset', 0.5, -1000, 1000), COL('color1', 'Ink color', '#113355'), COL('color2', 'Paper color', '#FFEEDD')],
  `${LN}
void main(){ vec4 o = T(v_uv); vec4 u = unpre(o); float l = clamp(luma(u.rgb) + 1. - o.a, 0., 1.);
  vec2 q = rot2(LN(), -radians(p_angle)) * p_amount; q.x += mod(floor(q.y), 2.) * p_phase;
  float rr = sqrt(1. - l) * (.25 + p_strength * .5); float p = smoothstep(rr - .06, rr + .06, length(fract(q) - .5));
  fragColor = mix(p_color1, p_color2, p) * o.a; }`);
fx('am_halftone_lines', 'halftone_lines', 'Halftone Lines', [...HT, N('phase', 'Offset', 0, -1000, 1000), COL('color1', 'Ink color', '#113355'), COL('color2', 'Paper color', '#FFEEDD')],
  `${LN}
void main(){ vec4 o = T(v_uv); vec4 u = unpre(o); float l = clamp(luma(u.rgb) + 1. - o.a, 0., 1.);
  float y = rot2(LN(), -radians(p_angle)).y * p_amount + p_phase;
  float rr = (1. - l) * (.25 + p_strength * .5); float p = smoothstep(rr - .06, rr + .06, abs(fract(y) - .5));
  fragColor = mix(p_color1, p_color2, p) * o.a; }`);
fx('am_cmyk_halftone', 'cmyk_halftone', 'CMYK Halftone Dots', [...HT, N('blackWeight', 'Black', 0, 0, 1), N('phase', 'Offset', 0.5, -1000, 1000)],
  // four ink screens at their own angles, printed on white
  `${LN}
float INK(float ang, float v){ vec2 q = rot2(LN(), -radians(ang)) * p_amount; q.x += mod(floor(q.y), 2.) * p_phase;
  float rr = sqrt(clamp(v, 0., 1.)) * p_strength * .75; return 1. - smoothstep(rr - .06, rr + .06, length(fract(q) - .5)); }
void main(){ vec4 o = T(v_uv); vec3 c = unpre(o).rgb; float k = min(1. - c.r, min(1. - c.g, 1. - c.b)) * p_blackWeight; float d = max(1. - k, 1e-4);
  float ic = INK(p_angle + 15., (1. - c.r - k) / d), im = INK(p_angle + 75., (1. - c.g - k) / d), iy = INK(p_angle, (1. - c.b - k) / d), ik = INK(p_angle + 45., k);
  fragColor = vec4(vec3(1. - ic, 1. - im, 1. - iy) * (1. - ik), 1.) * o.a; }`);

fx('am_find_edges', 'edge_detect', 'Find Edges', [N('smoothing', 'Smoothing', 1, 1, 10), N('threshold', 'Threshold', 0, 0, 1), BOOL('invert', 'Invert')],
  `float Lm(vec2 o){ vec4 c = TB(v_uv + o); return luma(unpre(c).rgb) * c.a; }
void main(){ vec4 o = T(v_uv); vec2 e = p_smoothing / u_res;
  float tl = Lm(vec2(-e.x, e.y)), t = Lm(vec2(0., e.y)), tr = Lm(e), l = Lm(vec2(-e.x, 0.)), r = Lm(vec2(e.x, 0.)), bl = Lm(-e), b = Lm(vec2(0., -e.y)), br = Lm(vec2(e.x, -e.y));
  float h = tr + 2. * r + br - tl - 2. * l - bl; float v = tl + 2. * t + tr - bl - 2. * b - br;
  float g = clamp(sqrt(h * h + v * v) - p_threshold, 0., 1.); if (p_invert > .5) g = 1. - g;
  fragColor = vec4(vec3(g), 1.) * o.a; }`);

// Contours: lines or a gradient band around the layer's shape, Outset away from it, Width wide
const CONT = (body) => `void main(){ vec4 o = T(v_uv); float sc = ${SC}; float O = p_offset * sc; float W = max(p_width * sc, .5);
  float d = distOut(v_uv, O + W + 1.); float t = (d - O) / W; float m = d > 0. ? smoothstep(-1. / W, 0., t) * smoothstep(1. + 1. / W, 1., t) : 0.;
  if (p_fade > .5) m *= 1. - clamp(t, 0., 1.);
  ${body}
  fragColor = o * p_fill / 100. + c * (1. - o.a); }`;
fx('am_contour_lines', 'contour_lines', 'Contour Lines',
  [COL('color', 'Color', '#2D1EF6'), N('offset', 'Outset', 10, 0, 150, 0.1), N('width', 'Width', 5, 0, 100, 0.1), P100('alpha', 'Opacity', 100), P100('fill', 'Fill', 100),
    INT('count', 'Count', 1, 1, 10), N('phase', 'Phase', 0, -999, 999), BOOL('fade', 'Fade')],
  CONT(`float x = (t + p_phase * sc / W) * (p_count * 2. - 1.); float f = fract(x); float aa = (p_count * 2. - 1.) / W;
  float on = mod(floor(x), 2.) < .5 ? smoothstep(0., aa, f) * smoothstep(0., aa, 1. - f) : 0.;
  vec4 c = pre(p_color) * p_alpha / 100. * m * on;`));
fx('am_contour_gradient', 'contour_gradient', 'Contour Gradient',
  [COL('color1', 'Color 1', '#FAE965'), COL('color2', 'Color 2', '#F16751'), N('width', 'Width', 25, 0, 100, 0.1), N('offset', 'Outset', 0, 0, 150, 0.1),
    P100('alpha', 'Opacity', 100), P100('fill', 'Fill', 100), BOOL('fade', 'Fade')],
  CONT('vec4 c = pre(mix(p_color1, p_color2, clamp(t, 0., 1.))) * p_alpha / 100. * m;'));

// Roughen Edges: the outline is pushed around by turbulent noise; colours inside stay where they are
fx('am_roughen_edges', 'roughen_edges', 'Roughen Edges',
  [N('strength', 'Strength', 0.2, 0, 2.5), N('evolution', 'Evolution', 0, -50, 50, 0.1), N('detail', 'Detail', 1, 0.01, 50), N('seed', 'Seed', 0, 0, 5), INT('octaves', 'Octaves', 6, 1, 9)],
  `${LN}
float TURB(vec2 p, int oct, float ev){ float v = 0.; float a = .5; float nrm = 0.;
  for (int i = 0; i < 9; i++) { if (i >= oct) break; v += a * abs(vnoise(p + vec2(ev * .37, -ev * .23)) * 2. - 1.); nrm += a; p = p * 2.03 + 17.1; a *= .5; }
  return v / max(nrm, 1e-4); }
void main(){ vec2 lp = LPX(); vec2 st = LN() * p_detail * 5.;
  vec2 off = (vec2(TURB(st, int(p_octaves), p_evolution + 7.39 * p_seed), TURB(st + 5.2, int(p_octaves), p_evolution + 3.94 * (p_seed + 6.34))) - .25) * p_strength * .2;
  vec4 s = LT(U2L(v_uv) + off * min(lp.x, lp.y) / lp); vec4 o = T(v_uv);
  vec3 col = o.a > .01 ? unpre(o).rgb : unpre(s).rgb; fragColor = vec4(col * s.a, s.a); }`);

// Edge Glow: the layer's edges, blurred and laid back on as light
const BLURR = (k) => `p_${k} * .095 * length(u_res)`;
fx('am_edge_glow', 'edge_glow', 'Edge Glow',
  [N('smoothing', 'Smoothing', 5, 1, 10), N('threshold', 'Threshold', 0.7, 0, 1), BOOL('invert', 'Invert'), N('blur', 'Blur', 0.1, 0, 2), N('spread', 'Spread', 1.5, 0, 3),
    COL('color', 'Color', '#0088FF'), N('blend', 'Blend', 0, 0, 2), N('gamma', 'Gamma', 1, 0.01, 9.99), N('brightness', 'Brightness', 0, -1, 1), COL('tintColor', 'Tint color', '#000000'), N('tint', 'Tint', 0, 0, 1)],
  undefined, { passes: [
    { frag: `float Lm(vec2 o){ vec4 c = TB(v_uv + o); return luma(unpre(c).rgb) * c.a; }
void main(){ vec4 o = T(v_uv); vec2 e = p_smoothing / u_res;
  float h = Lm(e) + 2. * Lm(vec2(e.x, 0.)) + Lm(vec2(e.x, -e.y)) - Lm(vec2(-e.x, e.y)) - 2. * Lm(vec2(-e.x, 0.)) - Lm(-e);
  float v = Lm(vec2(-e.x, e.y)) + 2. * Lm(vec2(0., e.y)) + Lm(e) - Lm(-e) - 2. * Lm(vec2(0., -e.y)) - Lm(vec2(e.x, -e.y));
  float g = smoothstep(1. - p_threshold, 1. - p_threshold + .2, sqrt(h * h + v * v)); if (p_invert > .5) g = 1. - g;
  fragColor = vec4(unpre(o).rgb, 1.) * g * o.a; }` },
    { u: H, frag: GBLUR(BLURR('blur')) }, { u: V, frag: GBLUR(BLURR('blur')) },
    { frag: `void main(){ vec4 base = texture(u_orig, v_uv); vec4 b = T(v_uv); vec4 u = unpre(base);
  vec3 g = pow(max(b.rgb, vec3(1e-5)), vec3(max(1e-4, 3. - p_spread))); float l = luma(g);
  g = mix(g, p_color.rgb * l, clamp(p_blend, 0., 1.)) + p_color.rgb * l * max(p_blend - 1., 0.);
  vec3 c = pow(max(u.rgb, 0.), vec3(1. / max(p_gamma, .01))) + p_brightness; c = mix(c, c * p_tintColor.rgb, p_tint);
  fragColor = vec4(clamp(c, 0., 1.) * base.a + g, max(base.a, clamp(b.a, 0., 1.))); }` }] });

// Glow Scan: lights up the parts of the layer whose brightness falls in a band; animate Threshold to sweep it
fx('am_glow_scan', 'glow_scan', 'Glow Scan',
  [N('threshold', 'Threshold', 0.5, 0, 1), N('radius', 'Radius', 0.1, 0, 1), N('feather', 'Feather', 2, 0, 4), N('smoothing', 'Smoothing', 0.05, 0, 2), COL('color', 'Color', '#0088FF'),
    N('blend', 'Blend', 0, 0, 1), P100('fill', 'Fill', 100), P100('alpha', 'Opacity', 100)],
  undefined, { passes: [{ u: H, frag: GBLUR(BLURR('smoothing')) }, { u: V, frag: GBLUR(BLURR('smoothing')) }, { frag: `void main(){
  vec4 base = texture(u_orig, v_uv); vec4 b = T(v_uv); float l = luma(unpre(b).rgb); float adj = p_threshold * (1. + p_radius) - p_radius;
  vec4 m = base * p_fill / 100.;
  if (b.a > 0. && l >= adj && l <= adj + p_radius) { float lp = (l - adj) / max(p_radius, 1e-4);
    vec4 g = pow(max(mix(b, p_color * l, p_blend * .99), vec4(1e-4)), vec4(p_feather * lp * lp)); m = mix(m, b + g * b.a, p_alpha / 100.); }
  fragColor = m; }` }] });

// these keep MixTape's shape hooks and shaders, with AM's controls
ADAPT.drawing_progress = { ui: [P100('start', 'Start', 0), P100('end', 'End', 100)], to: (P) => ({ start: P.start, end: P.end }) };
ADAPT.stroke_color = { ui: [COL('color', 'Color', '#2D1EF6')], to: (P) => ({ c1: P.color, c2: P.color }) };
ADAPT.smooth_edges = { ui: [N('strength', 'Strength', 0.02, 0, 2, 0.001), BOOL('maskToLayer', 'Mask to layer')], to: (P) => ({ radius: P.strength * 0.05 * Math.min(PW(), PH()) }) };
