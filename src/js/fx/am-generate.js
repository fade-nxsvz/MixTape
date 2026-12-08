// Alight Motion controls for Generate (AM's "Procedural" group). See am.js for how ADAPT / AM_FX work. The shaders are MixTape's own.
//
// Patterns are laid out in the layer's own box in short-side units (or the screen's, with Screen space) and drawn
// inside the layer's box; Punch out cuts the pattern out of the layer instead of painting it.
import { PT, BOOL, SEL, INT, COL } from './core.js';
import { AM_FX, N, P100, A, BLEND3, BLENDF } from './am.js';
import { SPACE } from './am-distort.js';

const G = 'Generate';
const fx = (id, replaces, name, params, frag, extra = {}) => AM_FX.push({ id, replaces, name, cat: G, params, frag, ...extra });
const SSC = BOOL('screenSpace', 'Screen space');
const PUNCH = BOOL('punchout', 'Punch out');
const PAT = 'vec4 PAT(vec4 o, float p){ if (!INB(U2L(v_uv))) return o; return p_punchout > .5 ? o * (1. - p) : over(pre(p_color) * p, o); }';
const STR2 = [N('stretchX', 'Stretch X', 1, 0.01, 10), N('stretchY', 'Stretch Y', 1, 0.01, 10)];
const STV = 'vec2(max(p_stretchX, .01), max(p_stretchY, .01))';

fx('am_checker', 'checkerboard', 'Checker',
  [PT('position', 'Offset'), N('amount', 'Count', 10, 0.5, 200, 0.1), ...STR2, COL('color', 'Color', '#2D1EF6'), PUNCH, A('angle', 'Angle', 0), SSC],
  `${SPACE(true)}
${PAT}
void main(){ vec2 st = rot2(FWD(v_uv) - OFS(p_position), -radians(p_angle)) * p_amount / ${STV};
  fragColor = PAT(T(v_uv), mod(floor(st.x) + floor(st.y), 2.)); }`);
fx('am_grid', 'grid', 'Grid',
  [PT('position', 'Offset'), N('spacing', 'Spacing', 0.1, 0.01, 2, 0.001), N('width', 'Width', 0.005, 0, 2, 0.001), COL('color', 'Color', '#2D1EF6'), PUNCH, N('smoothing', 'Smoothing', 0.05, 0, 1), SSC],
  `${SPACE(true)}
${PAT}
void main(){ vec2 st = FWD(v_uv) - OFS(p_position); float sp = max(p_spacing, .001); vec2 f = abs(fract(st / sp + .5) - .5) * sp;
  float px = 1. / min((SS() ? u_res : LPX()).x, (SS() ? u_res : LPX()).y); float w = max(p_width * .5, px * .5); float s = max(p_width * p_smoothing, px * .5);
  fragColor = PAT(T(v_uv), 1. - smoothstep(w - s, w + s, min(f.x, f.y))); }`);
fx('am_stripes', 'stripes', 'Stripes',
  [N('amount', 'Count', 10, 0.5, 200, 0.1), N('width', 'Width', 0.5, 0, 1), A('angle', 'Angle', 45), N('phase', 'Phase', 0, 0, 1000), COL('color', 'Color', '#2D1EF6'), PUNCH,
    N('smoothing', 'Smoothing', 0.01, 0, 0.5, 0.001), SSC],
  `${SPACE(true)}
${PAT}
void main(){ float f = fract(rot2(FWD(v_uv), -radians(p_angle)).x * p_amount + p_phase); float s = max(p_smoothing, 1e-4);
  fragColor = PAT(T(v_uv), (1. - smoothstep(p_width - s, p_width, f)) * smoothstep(0., s, f)); }`);

// Noise / Block Noise: random grain multiplied into the layer, new every frame unless frozen
const GRAIN = (cell) => `void main(){ vec4 o = T(v_uv); vec2 lp = LPX();
  vec2 st = floor((U2L(v_uv) - U2L(p_position)) * lp ${cell}); float t = p_freeze > .5 ? 1. : floor(u_time * u_fps + .5);
  vec3 c = vec3(hash(st + t * vec2(13.13, 7.71)), hash(st + 31.7 + t * vec2(5.3, 11.9)), hash(st - 17.9 + t * vec2(9.1, 3.7)));
  if (p_mono > .5) c = c.rrr; if (p_extremes > .5) c = step(.5, c);
  fragColor = vec4(o.rgb * (c * p_strength * p_overshoot + 1. - p_strength), o.a); }`;
const GRAIN_CTRL = [N('strength', 'Strength', 0.25, 0, 1), BOOL('mono', 'Monochrome'), BOOL('freeze', 'Freeze'), BOOL('extremes', 'Extremes'), PT('position', 'Offset'), N('overshoot', 'Overshoot', 2, 0.5, 2)];
fx('am_noise', 'noise_generate', 'Noise', GRAIN_CTRL, GRAIN(''));
fx('am_block_noise', 'block_noise', 'Block Noise', [N('size', 'Size', 20, 1, 999, 1), ...STR2, ...GRAIN_CTRL, N('seed', 'Seed', 0, 0, 5)],
  GRAIN(`/ max(p_size * ${STV}, vec2(1.)) + p_seed * 41.3`));

// Fractal noise fills: Clouds (smooth), Turbulence (billowy), Fractal Ridges (sharp crests)
const FRACT = `float FRN(vec2 p, int oct, vec2 par, float ev, float g, int kind){ float v = 0.; float a = .5; float nrm = 0.;
  for (int i = 0; i < 9; i++) { if (i >= oct) break; float n = vnoise(p + par * float(i) + vec2(ev * .37, -ev * .23));
    n = kind == 0 ? n : kind == 1 ? abs(n * 2. - 1.) : (1. - abs(n * 2. - 1.)) * (1. - abs(n * 2. - 1.));
    v += a * n; nrm += a; p = p * 2.03 + 17.1; a *= g; }
  return v / max(nrm, 1e-4); }`;
const NOISE_CTRL = (ev, intensity) => [PT('parr', 'Parallax'), PT('offs', 'Offset'), ...(ev ? [N('evolution', 'Evolution', 0, -50, 50, 0.1)] : []), N('scale', 'Scale', 1, 0.01, 50), ...STR2,
  intensity, N('seed', 'Seed', 0, 0, 5), COL('color1', 'Color 1', '#000000'), COL('color2', 'Color 2', '#FFFFFF')];
const FILLN = (kind, ev, gain, tail) => `${SPACE(false)}
${FRACT}
${BLENDF}
void main(){ vec4 o = T(v_uv); vec2 st = (FWD(v_uv) + OFS(p_offs)) * 3. / (max(p_scale, .01) * ${STV}) + p_seed * 7.31;
  float v = FRN(st, int(p_octaves), OFS(p_parr) * 2., ${ev ? 'p_evolution' : '0.'}, ${gain}, ${kind});
  ${tail} }`;
fx('am_clouds', 'clouds', 'Clouds', [...NOISE_CTRL(false, N('intensity', 'Intensity', 0.5, 0.25, 0.75)), INT('octaves', 'Octaves', 6, 1, 9)],
  FILLN(0, false, 'p_intensity', 'fragColor = pre(mix(p_color1, p_color2, clamp(v, 0., 1.))) * o.a;'));
fx('am_fractal_ridges', 'fractal_ridges', 'Fractal Ridges', [...NOISE_CTRL(true, N('intensity', 'Intensity', 1, 0.1, 1.5)), INT('octaves', 'Octaves', 6, 1, 9)],
  FILLN(2, true, 'p_intensity * .5', 'fragColor = pre(mix(p_color1, p_color2, clamp(v, 0., 1.))) * o.a;'));
fx('am_turbulence', 'turbulence', 'Turbulence',
  [...NOISE_CTRL(true, N('intensity', 'Intensity', 1, 0.1, 1.5)), P100('alpha', 'Opacity', 100), SEL('blendMode', 'Blend mode', BLEND3), N('bias', 'Bias', 0, -1, 1), INT('octaves', 'Octaves', 6, 1, 9)],
  FILLN(1, true, 'p_intensity * .5', `vec4 rc = mix(p_color1, p_color2, clamp(v + p_bias, 0., 1.));
  fragColor = mix(o, vec4(BL(unpre(o).rgb, rc.rgb, p_blendMode), 1.) * o.a, p_alpha / 100. * rc.a);`));

fx('am_voronoi', 'voronoi_cells', 'Voronoi Cells',
  [N('scale', 'Scale', 1, 0.01, 100), N('phase', 'Phase', 0, -99, 99), N('lineWidth', 'Line width', 0, 0, 1, 0.001), COL('color', 'Color 1', '#FFFFFF'), COL('color2', 'Color 2', '#000000'),
    COL('lineColor', 'Line color', '#0000FF'), N('seed', 'Seed', 0, 0, 5)],
  `${SPACE(false)}
void main(){ vec4 o = T(v_uv); vec2 st = FWD(v_uv) / max(p_scale * .07, 1e-4); vec2 g = floor(st); float f1 = 9., f2 = 9.;
  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) { vec2 c = g + vec2(float(i), float(j)); vec2 r = hash2(c + p_seed * 7.13);
    vec2 pt = c + .5 + .4 * sin(p_phase * TAU + TAU * r); float d = length(st - pt); if (d < f1) { f2 = f1; f1 = d; } else if (d < f2) f2 = d; }
  vec4 res = mix(p_color, p_color2, clamp(f1, 0., 1.));
  float ln = p_lineWidth < 1e-5 ? 0. : 1. - smoothstep(p_lineWidth - .02, p_lineWidth + .001, f2 - f1);
  fragColor = pre(mix(res, p_lineColor, ln * p_lineColor.a)) * o.a; }`);

fx('am_star', 'star_glow', 'Star',
  [PT('position', 'Position'), N('radius', 'Radius', 0.3, 0, 2.5), N('brightness', 'Brightness', 3, 0, 5), N('shine', 'Shine', -0.1, -1, 1), COL('color', 'Color', '#2D1EF6'),
    INT('pointCount', 'Points', 5, 3, 32), P100('alpha', 'Opacity', 100), SEL('blendMode', 'Blend mode', BLEND3, 2)],
  // a glowing star: Shine sharpens (towards 1) or rounds off (towards -1) its points
  `${SPACE(false)}
${BLENDF}
void main(){ vec4 o = T(v_uv); vec2 st = FWD(v_uv) - FWD(p_position); float r = length(st); float a = atan(st.y, st.x) + PI * .5;
  float sp = pow(abs(cos(a * p_pointCount * .5)), mix(.5, 30., (p_shine + 1.) * .5));
  float p = clamp(1. - r / max(p_radius * (.3 + .7 * sp), 1e-4), 0., 1.); p *= p;
  vec3 ac = clamp(mix(p_color.rgb + .15, vec3(1.), .05) * p * p_brightness, 0., 1.) * p;
  fragColor = mix(o, vec4(BL(unpre(o).rgb, ac, p_blendMode), 1.) * o.a, p_alpha / 100. * (p_blendMode < .5 ? p : 1.)); }`);

fx('am_radial_rays', 'radial_rays', 'Radial Rays',
  [PT('position', 'Position'), INT('pointCount', 'Count', 5, 3, 32), N('rayWidth', 'Width', 0.5, 0, 1), A('angle', 'Angle', 0), COL('color', 'Color', '#2D1EF6'), P100('alpha', 'Opacity', 100),
    SEL('blendMode', 'Blend mode', BLEND3), N('innerRadius', 'Inner radius', 0, 0, 1), N('outerRadius', 'Outer radius', 1, 0, 1), N('feather', 'Angular feather', 1, 1, 500),
    N('radialFeather', 'Radial feather', 1, 1, 500), N('bendStrength', 'Bend', 0, 0, 10), N('bendFrequency', 'Bend frequency', 50, 0, 200), N('bendPhase', 'Bend phase', 0, 0, 2000)],
  `${SPACE(false)}
${BLENDF}
void main(){ vec4 o = T(v_uv); vec2 st = FWD(v_uv) - FWD(p_position); float r = length(st); vec2 lp = LPX(); float px = 1. / min(lp.x, lp.y);
  float th = (atan(st.x, st.y) + radians(p_angle)) / TAU + sin(r * p_bendFrequency + p_bendPhase) * p_bendStrength / 10. / TAU;
  float w = fract(th * p_pointCount); float h = max(p_feather * .5 * px / max(r, 1e-4) * p_pointCount / TAU, 1e-4);
  float ray = smoothstep(0., h, w) * (1. - smoothstep(p_rayWidth - h, p_rayWidth, w));
  float rf = max(p_radialFeather * .5 * px, 1e-5); float rad = smoothstep(p_innerRadius - rf, p_innerRadius + rf, r) * (1. - smoothstep(p_outerRadius - rf, p_outerRadius + rf, r));
  float p = ray * rad;
  fragColor = mix(o, vec4(BL(unpre(o).rgb, p_color.rgb * p, p_blendMode), 1.) * o.a, p_alpha / 100. * (p_blendMode < .5 ? p * p_color.a : 1.)); }`);
