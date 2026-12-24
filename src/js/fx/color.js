// Color & Light category (new effects; the rest come from legacy.js).
import { F, INT, PX, PCT, ANG, COL, PT, BOOL, SEL, COLOR, GEN, GEN_PARAMS, GBLUR, H, V, BLUR, BLUR_FROM } from './core.js';
import { curvesLut, cubeLut } from '../luts.js';

const C = 'Color & Light';
const BLENDS = ['Normal', 'Multiply', 'Screen', 'Overlay', 'Soft light', 'Add', 'Color'];
const BLENDFN = `vec3 BL(vec3 a, vec3 b, float mode){ int m = int(mode + .5);
  if (m == 1) return a * b; if (m == 2) return 1. - (1. - a) * (1. - b);
  if (m == 3) return mix(2. * a * b, 1. - 2. * (1. - a) * (1. - b), step(.5, a));
  if (m == 4) return mix(2. * a * b + a * a * (1. - 2. * b), sqrt(a) * (2. * b - 1.) + 2. * a * (1. - b), step(.5, b));
  if (m == 5) return a + b;
  if (m == 6) { vec3 h = rgb2hsv(b); vec3 l = rgb2hsv(a); return hsv2rgb(vec3(h.x, h.y, l.z)); }
  return b; }`;

export const COLOR_FX = [
  {
    id: 'rgb_curves', name: 'RGB Curves', cat: C, lut: curvesLut,
    params: ['all', 'red', 'green', 'blue'].map((k) => ({ k, n: k, t: 'cv', d: [[0, 0], [1, 1]] })),
    frag: `uniform sampler2D u_lut; float Q(float v){ return clamp(v, 0., 1.) * 255. / 256. + .5 / 256.; }
void main(){ vec4 c = unpre(T(v_uv)); fragColor = pre(vec4(texture(u_lut, vec2(Q(c.r), .5)).r, texture(u_lut, vec2(Q(c.g), .5)).g, texture(u_lut, vec2(Q(c.b), .5)).b, c.a)); }`,
  },
  {
    id: 'lut_file', name: 'LUT (.cube)', cat: C, lut: cubeLut,
    params: [{ k: 'file', n: 'File', t: 'file', d: '' }, PCT('strength', 'Strength', 100)],
    // the cube lies in the texture as n slices side by side; blue falls between two of them
    frag: `uniform sampler2D u_lut; vec3 SL(vec3 c, float n, float b){ return texture(u_lut, vec2((b * n + .5 + c.r * (n - 1.)) / (n * n), (.5 + c.g * (n - 1.)) / n)).rgb; }
void main(){ vec4 c = unpre(T(v_uv)); float n = float(textureSize(u_lut, 0).y); if (n < 2.) { fragColor = T(v_uv); return; }
  vec3 q = clamp(c.rgb, 0., 1.); float b = q.b * (n - 1.); float b0 = min(floor(b), n - 2.); vec3 r = mix(SL(q, n, b0), SL(q, n, b0 + 1.), b - b0);
  fragColor = pre(vec4(mix(c.rgb, r, p_strength / 100.), c.a)); }`,
  },
  {
    id: 'bump_map', name: 'Bump Map', cat: C,
    params: [SEL('source', 'Height from', ['Layer brightness', 'Layer alpha', 'Background brightness']), F('height', 'Height', 4, 0, 40), ANG('angle', 'Light angle', 135),
      ANG('elevation', 'Light elevation', 40, 0, 90), PCT('ambient', 'Ambient', 40), PCT('spec', 'Shine', 30), PX('size', 'Bump size', 1.5, 0.5, 20, { step: 0.1 })],
    frag: `float Hh(vec2 uv){ int s = int(p_source + .5); if (s == 2) return luma(BG(uv).rgb); vec4 c = TB(uv); return s == 1 ? c.a : luma(unpre(c).rgb) * c.a; }
void main(){
  vec4 c = unpre(T(v_uv)); if (c.a <= 0.) { fragColor = vec4(0.); return; }
  vec2 o = p_size / u_res; float dx = Hh(v_uv + vec2(o.x, 0.)) - Hh(v_uv - vec2(o.x, 0.)); float dy = Hh(v_uv + vec2(0., o.y)) - Hh(v_uv - vec2(0., o.y));
  vec3 n = normalize(vec3(-dx * p_height, -dy * p_height, 1.)); float az = radians(p_angle); float el = radians(p_elevation);
  vec3 L = normalize(vec3(cos(az) * cos(el), sin(az) * cos(el), sin(el)));
  float d = max(dot(n, L), 0.); float sp = pow(max(dot(reflect(-L, n), vec3(0., 0., 1.)), 0.), 24.) * p_spec / 100.;
  vec3 col = c.rgb * (p_ambient / 100. + (1. - p_ambient / 100.) * d / max(sin(el), .2)) + sp;
  fragColor = pre(vec4(clamp(col, 0., 1.), c.a));
}`,
  },
  {
    id: 'colorize', name: 'Colorize', cat: C,
    params: [COL('color', 'Color', '#ff6a3d'), PCT('amount', 'Amount', 100), BOOL('keepLum', 'Keep brightness', true)],
    frag: COLOR('vec3 t = p_color.rgb; if (p_keepLum > .5) { vec3 h = rgb2hsv(t); vec3 o = rgb2hsv(col); t = hsv2rgb(vec3(h.x, h.y, luma(col) * 1.2)); t *= luma(col) / max(luma(t), 1e-3); } else t *= luma(col) * 1.6; col = mix(col, clamp(t, 0., 1.), p_amount / 100.);'),
  },
  {
    id: 'dark_glow', name: 'Dark Glow', cat: C,
    params: [PX('radius', 'Radius', 40, 0, 400), PCT('threshold', 'Threshold', 40), F('intensity', 'Intensity', 1, 0, 5), COL('color', 'Shadow color', '#000000')],
    passes: [
      { frag: 'void main(){ vec4 c = texture(u_orig, v_uv); vec3 u = c.a > 0. ? c.rgb / c.a : vec3(0.); float k = 1. - smoothstep(p_threshold / 100. - .05, p_threshold / 100. + .15, luma(u)); fragColor = vec4(k * c.a); }' },
      ...BLUR('p_radius', 'TB'),
      { frag: 'void main(){ vec4 o = texture(u_orig, v_uv); float g = clamp(T(v_uv).a * p_intensity, 0., 1.); vec3 u = o.a > 0. ? o.rgb / o.a : vec3(0.); fragColor = pre(vec4(mix(u, p_color.rgb, g), o.a)); }' },
    ],
  },
  {
    id: 'gradient_map', name: 'Gradient Map', cat: C,
    params: [COL('c1', 'Shadows', '#1b0f4d'), COL('c2', 'Midtones', '#e0457b'), COL('c3', 'Highlights', '#ffe28a'), PCT('mid', 'Midpoint', 50, 5, 95), BOOL('useMid', 'Use midtone color', true), PCT('amount', 'Amount', 100)],
    frag: COLOR(`float l = luma(col); float m = p_mid / 100.; vec3 g = p_useMid > .5 ? (l < m ? mix(p_c1.rgb, p_c2.rgb, l / m) : mix(p_c2.rgb, p_c3.rgb, (l - m) / (1. - m))) : mix(p_c1.rgb, p_c3.rgb, l);
  col = mix(col, g, p_amount / 100.);`),
  },
  {
    id: 'gradient_overlay', name: 'Gradient Overlay', cat: C,
    params: [SEL('type', 'Type', ['Linear', 'Radial']), PT('start', 'Start', [0, -400]), PT('end', 'End', [0, 400]), COL('c1', 'Start color', '#ff3cac'), COL('c2', 'End color', '#2b86c5'),
      SEL('mode', 'Blend', BLENDS, 3), PCT('opacity', 'Opacity', 70)],
    frag: COLOR(`vec2 a = ASP(); vec2 s = p_start * a; vec2 e = p_end * a; vec2 p = v_uv * a; float t;
  if (p_type < .5) t = clamp(dot(p - s, e - s) / max(dot(e - s, e - s), 1e-6), 0., 1.); else t = clamp(length(p - s) / max(length(e - s), 1e-4), 0., 1.);
  vec4 g = mix(p_c1, p_c2, t); col = mix(col, clamp(BL(col, g.rgb, p_mode), 0., 1.), g.a * p_opacity / 100.);`, BLENDFN),
  },
  {
    id: 'highlights_shadows', name: 'Highlights and Shadows', cat: C,
    params: [F('highlights', 'Highlights', 0, -100, 100), F('shadows', 'Shadows', 30, -100, 100), F('midtones', 'Midtones', 0, -100, 100), PCT('range', 'Tonal width', 50, 10, 100)],
    frag: COLOR(`float l = luma(col); float w = p_range / 100.;
  float ws = 1. - smoothstep(0., w, l); float wh = smoothstep(1. - w, 1., l); float wm = 1. - abs(l - .5) * 2.;
  float k = p_shadows / 100. * .5 * ws + p_highlights / 100. * .5 * wh + p_midtones / 100. * .3 * wm;
  col = k >= 0. ? col + (1. - col) * k * (1. - l * .3) : col * (1. + k);`),
  },
  {
    id: 'hot_color', name: 'Hot Color', cat: C,
    params: [PCT('amount', 'Amount', 100), F('offset', 'Shift', 0, -1, 1), F('contrast', 'Contrast', 1, 0.2, 4), SEL('palette', 'Palette', ['Thermal', 'Fire', 'Ice'])],
    frag: COLOR(`float l = clamp((luma(col) - .5) * p_contrast + .5 + p_offset, 0., 1.); int pl = int(p_palette + .5); vec3 g;
  if (pl == 1) g = clamp(vec3(l * 3., l * 3. - 1., l * 3. - 2.), 0., 1.);
  else if (pl == 2) g = clamp(vec3(l * 3. - 2., l * 2. - .4, l * 1.5 + .2), 0., 1.);
  else { vec3 a = vec3(0., 0., .1); vec3 b = vec3(.3, 0., .7); vec3 c2 = vec3(.95, .1, .3); vec3 d = vec3(1., .75, 0.); vec3 e = vec3(1.);
    g = l < .25 ? mix(a, b, l / .25) : l < .5 ? mix(b, c2, (l - .25) / .25) : l < .75 ? mix(c2, d, (l - .5) / .25) : mix(d, e, (l - .75) / .25); }
  col = mix(col, g, p_amount / 100.);`),
  },
  {
    id: 'hue_shift', name: 'Hue Shift', cat: C,
    params: [ANG('hue', 'Hue shift', 90, -360, 360), F('speed', 'Cycle speed (° / s)', 0, -720, 720), PCT('amount', 'Amount', 100)],
    frag: COLOR('vec3 h = rgb2hsv(col); h.x = fract(h.x + (p_hue + p_speed * u_time) / 360. + 10.); col = mix(col, hsv2rgb(h), p_amount / 100.);'),
  },
  {
    id: 'light_glow', name: 'Light Glow', cat: C,
    params: [PX('radius', 'Radius', 60, 0, 500), F('intensity', 'Intensity', 1, 0, 6), PCT('threshold', 'Threshold', 55), COL('color', 'Light color', '#ffe2b0'), PCT('soft', 'Softness', 50)],
    passes: [
      { frag: `void main(){ vec4 c = texture(u_orig, v_uv); vec3 u = c.a > 0. ? c.rgb / c.a : vec3(0.); float th = p_threshold / 100.;
  float k = smoothstep(th - p_soft / 200., th + .02, luma(u)); fragColor = vec4(c.rgb * p_color.rgb, c.a) * k; }` },
      ...BLUR('p_radius'),
      { frag: 'void main(){ vec4 o = texture(u_orig, v_uv); vec4 g = clamp(T(v_uv) * p_intensity * 1.5, 0., 1.); fragColor = vec4(1. - (1. - o.rgb) * (1. - g.rgb), max(o.a, g.a)); }' },
    ],
  },
  {
    id: 'palette_map', name: 'Palette Map', cat: C,
    params: [SEL('mode', 'Match by', ['Brightness bands', 'Nearest color']), INT('count', 'Colors used', 5, 2, 5), COL('c1', 'Color 1', '#1d1a39'), COL('c2', 'Color 2', '#4a2f6b'),
      COL('c3', 'Color 3', '#b84a79'), COL('c4', 'Color 4', '#f28c5a'), COL('c5', 'Color 5', '#fbe6a2'), PCT('amount', 'Amount', 100)],
    frag: COLOR(`vec3 P[5]; P[0] = p_c1.rgb; P[1] = p_c2.rgb; P[2] = p_c3.rgb; P[3] = p_c4.rgb; P[4] = p_c5.rgb; int n = int(clamp(p_count, 2., 5.) + .5); vec3 r = P[0];
  if (p_mode < .5) { int i = int(min(floor(luma(col) * float(n)), float(n - 1))); for (int k = 0; k < 5; k++) if (k == i) r = P[k]; }
  else { float best = 9.; for (int k = 0; k < 5; k++) { if (k >= n) break; float d = distance(col, P[k]); if (d < best) { best = d; r = P[k]; } } }
  col = mix(col, r, p_amount / 100.);`),
  },
  {
    id: 'radial_shadow', name: 'Radial Shadow', cat: C,
    params: [PT('light', 'Light position', [-300, -300]), PCT('length', 'Length', 40, 0, 300), COL('color', 'Shadow color', '#000000'), PCT('opacity', 'Opacity', 60), BOOL('fade', 'Fade out', true), BOOL('only', 'Shadow only', false)],
    frag: `void main(){
  vec4 c = T(v_uv); vec2 L = p_light; float m = 0.; float len = p_length / 100.;
  for (int i = 1; i <= 64; i++) { float t = float(i) / 64. * len; vec2 q = v_uv + (L - v_uv) * t / (1. + t); float s = TB(q).a; if (p_fade > .5) s *= 1. - float(i) / 64.; m = max(m, s); }
  vec4 sh = vec4(p_color.rgb, 1.) * m * p_opacity / 100.;
  fragColor = p_only > .5 ? sh * (1. - c.a) : c + sh * (1. - c.a);
}`,
  },
  {
    id: 'rays', name: 'Rays', cat: C,
    params: [PT('center', 'Ray source', [0, -300]), PCT('length', 'Length', 50, 0, 100), F('intensity', 'Intensity', 1.2, 0, 6), PCT('threshold', 'Threshold', 50), COL('color', 'Color', '#fff2cc'), BOOL('only', 'Rays only', false)],
    frag: `void main(){
  vec4 o = T(v_uv); vec4 acc = vec4(0.); float decay = 1.; float ws = 0.;
  for (int i = 0; i < 80; i++) { float t = float(i) / 79. * p_length / 100.; vec4 c = TB(v_uv + (p_center - v_uv) * t);
    vec3 u = c.a > 0. ? c.rgb / c.a : vec3(0.); acc += c * smoothstep(p_threshold / 100. - .1, p_threshold / 100. + .05, luma(u)) * decay; ws += decay; decay *= .975; }
  vec4 g = acc / ws * p_intensity * 2.5; g.rgb *= p_color.rgb;
  fragColor = p_only > .5 ? g : vec4(o.rgb + g.rgb, min(1., o.a + g.a));
}`,
  },
  {
    id: 'replace_color', name: 'Replace Color', cat: C,
    params: [COL('from', 'Replace', '#ff0000'), COL('to', 'With', '#00a2ff'), PCT('tolerance', 'Tolerance', 25), PCT('soft', 'Softness', 15), BOOL('keepShade', 'Keep shading', true)],
    frag: COLOR(`vec3 hc = rgb2hsv(col); vec3 hf = rgb2hsv(p_from.rgb); float dh = abs(hc.x - hf.x); dh = min(dh, 1. - dh);
  float d = length(vec3(dh * 2., (hc.y - hf.y) * .5, (hc.z - hf.z) * .3)); float tol = p_tolerance / 100.; float m = 1. - smoothstep(tol, tol + max(p_soft / 100., 1e-3), d);
  vec3 ht = rgb2hsv(p_to.rgb); vec3 r = p_keepShade > .5 ? hsv2rgb(vec3(ht.x, ht.y * mix(1., hc.y / max(hf.y, 1e-3), .5), clamp(ht.z * hc.z / max(hf.z, 1e-3), 0., 1.))) : p_to.rgb;
  col = mix(col, r, m);`),
  },
  {
    id: 'soft_glow', name: 'Soft Glow', cat: C,
    params: [PX('radius', 'Radius', 25, 0, 300), PCT('strength', 'Strength', 60, 0, 200), PCT('brightness', 'Brightness', 10, -50, 100), PCT('saturation', 'Saturation', 0, -100, 100)],
    passes: [
      ...BLUR('p_radius'),
      { frag: `void main(){ vec4 o = texture(u_orig, v_uv); vec4 b = T(v_uv); vec3 u = o.a > 0. ? o.rgb / o.a : vec3(0.); vec3 g = b.a > 0. ? b.rgb / b.a : vec3(0.);
  g = mix(vec3(luma(g)), g, 1. + p_saturation / 100.) * (1. + p_brightness / 100.); vec3 sc = 1. - (1. - u) * (1. - g);
  fragColor = pre(vec4(clamp(mix(u, sc, p_strength / 100.), 0., 1.), o.a)); }` },
    ],
  },
  {
    id: 'spectral_map', name: 'Spectral Map', cat: C,
    params: [F('cycles', 'Cycles', 1, 0.1, 10, { step: 0.1 }), ANG('offset', 'Hue offset', 0), F('speed', 'Cycle speed', 0, -5, 5, { step: 0.05 }), PCT('saturation', 'Saturation', 100), PCT('amount', 'Amount', 100)],
    frag: COLOR('float l = luma(col); vec3 s = hsv2rgb(vec3(fract(l * p_cycles + p_offset / 360. + u_time * p_speed), p_saturation / 100., .4 + .6 * l)); col = mix(col, s, p_amount / 100.);'),
  },
  {
    id: 'spot_color', name: 'Spot Color', cat: C,
    params: [COL('color', 'Keep color', '#ff2020'), PCT('tolerance', 'Tolerance', 15), PCT('soft', 'Softness', 10), PCT('desat', 'Desaturate others', 100), BOOL('invert', 'Invert', false)],
    frag: COLOR(`vec3 hc = rgb2hsv(col); vec3 hk = rgb2hsv(p_color.rgb); float dh = abs(hc.x - hk.x); dh = min(dh, 1. - dh);
  float m = 1. - smoothstep(p_tolerance / 200., p_tolerance / 200. + max(p_soft / 200., 1e-3), dh); m *= smoothstep(.05, .2, hc.y);
  if (p_invert > .5) m = 1. - m; col = mix(mix(col, vec3(luma(col)), p_desat / 100.), col, m);`),
  },
];

// Four-color Gradient with movable points (replaces the legacy corner version).
export const FOUR_COLOR = {
  id: 'four_color_gradient', name: 'Four-color Gradient', cat: C,
  params: [PT('p1', 'Point 1', [-500, -300]), COL('c1', 'Color 1', '#ff0080'), PT('p2', 'Point 2', [500, -300]), COL('c2', 'Color 2', '#7928ca'),
    PT('p3', 'Point 3', [-500, 300]), COL('c3', 'Color 3', '#ff8a00'), PT('p4', 'Point 4', [500, 300]), COL('c4', 'Color 4', '#00c6ff'), F('blend', 'Blend', 2, 0.5, 6), ...GEN_PARAMS()],
  frag: GEN(`vec2 a = ASP(); vec2 p = v_uv * a; float w1 = 1. / pow(max(distance(p, p_p1 * a), 1e-3), p_blend); float w2 = 1. / pow(max(distance(p, p_p2 * a), 1e-3), p_blend);
  float w3 = 1. / pow(max(distance(p, p_p3 * a), 1e-3), p_blend); float w4 = 1. / pow(max(distance(p, p_p4 * a), 1e-3), p_blend);
  g = (p_c1 * w1 + p_c2 * w2 + p_c3 * w3 + p_c4 * w4) / (w1 + w2 + w3 + w4);`),
};

export const COLOR_BALANCE = {
  id: 'color_balance', name: 'Color Balance', cat: C,
  params: [F('sr', 'Shadows red', 0, -100, 100), F('sg', 'Shadows green', 0, -100, 100), F('sb', 'Shadows blue', 0, -100, 100),
    F('mr', 'Midtones red', 0, -100, 100), F('mg', 'Midtones green', 0, -100, 100), F('mb', 'Midtones blue', 0, -100, 100),
    F('hr', 'Highlights red', 0, -100, 100), F('hg', 'Highlights green', 0, -100, 100), F('hb', 'Highlights blue', 0, -100, 100), BOOL('preserve', 'Preserve brightness', true)],
  frag: COLOR(`float l = luma(col); float ws = 1. - smoothstep(0., .5, l); float wh = smoothstep(.5, 1., l); float wm = 1. - ws - wh;
  col += (vec3(p_sr, p_sg, p_sb) * ws + vec3(p_mr, p_mg, p_mb) * wm + vec3(p_hr, p_hg, p_hb) * wh) / 100. * .4;
  if (p_preserve > .5) col *= l / max(luma(col), 1e-4);`),
};

export { BLUR_FROM, GBLUR, H, V };
