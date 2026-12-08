// Alight Motion controls for Color & Light. See am.js for how ADAPT / AM_FX work. The shaders are MixTape's own.
import { F, COL, PT, BOOL, SEL, H, V, COLOR, GBLUR } from './core.js';
import { ADAPT, AM_FX, N, P100, A, SEC, YUV, WHEEL, BLEND3, BLENDF } from './am.js';

const C = 'Color & Light';
const fx = (id, replaces, name, params, frag, extra = {}) => AM_FX.push({ id, replaces, name, cat: C, params, frag, ...extra });

fx('am_brightness_contrast', 'brightness_contrast', 'Brightness / Contrast',
  [P100('brightness', 'Brightness', 0, -100, 100), P100('contrast', 'Contrast', 0, -100, 300)],
  COLOR('float y = luma(col); col += (y - .5) * p_contrast / 100. + p_brightness / 100.;'));

fx('am_color_temperature', 'temperature', 'Color Temperature',
  [N('temperature', 'Temperature (×1000 K)', 6.5, 1, 40, 0.1), P100('strength', 'Strength', 100)],
  // white point of a black body at k kelvin (a common curve fit)
  COLOR('col = mix(col, col * KELVIN(p_temperature * 1000.), p_strength / 100.);', `vec3 KELVIN(float k){ float t = clamp(k, 1000., 40000.) / 100.;
  float r = t <= 66. ? 1. : 1.29293618 * pow(t - 60., -.1332047592);
  float g = t <= 66. ? .39008157 * log(t) - .63184144 : 1.12989086 * pow(t - 60., -.0755148492);
  float b = t >= 66. ? 1. : t <= 19. ? 0. : .54320678 * log(t - 10.) - 1.19625408;
  return clamp(vec3(r, g, b), 0., 1.); }`));

// Lift / Gamma / Gain / Offset: each pushes shadows / midtones / highlights / everything towards a hue and lighter or darker
fx('am_color_tune', 'color_grade', 'Color Tune',
  [...WHEEL('lift', 'Lift'), ...WHEEL('gamma', 'Gamma'), ...WHEEL('gain', 'Gain'), ...WHEEL('offset', 'Offset')],
  COLOR(`float y = luma(col); vec4 w = vec4((1. - y) * (1. - y), 4. * y * (1. - y), y * y, 1.);
  vec2 ch = TINT(p_lift_h) * p_lift_a / 100. * w.x + TINT(p_gamma_h) * p_gamma_a / 100. * w.y + TINT(p_gain_h) * p_gain_a / 100. * w.z + TINT(p_offset_h) * p_offset_a / 100.;
  float dy = p_lift_b * w.x + p_gamma_b * w.y + p_gain_b * w.z + p_offset_b;
  vec3 v = toYUV(col); col = fromYUV(vec3(v.x + dy, v.yz + ch));`, YUV));

fx('am_exposure', 'exposure', 'Exposure / Gamma',
  [N('exposure', 'Exposure', 0, -2, 2), N('gamma', 'Gamma', 1, 0.01, 9.99), N('offset', 'Offset', 0, -0.9, 0.9)],
  COLOR('col = pow(max(col * exp2(p_exposure), 0.), vec3(1. / max(p_gamma, .01))) + p_offset;'));

fx('am_invert', 'invert', 'Invert', [BOOL('invertRed', 'Red', true), BOOL('invertGreen', 'Green', true), BOOL('invertBlue', 'Blue', true)],
  COLOR('if (p_invertRed > .5) col.r = 1. - col.r; if (p_invertGreen > .5) col.g = 1. - col.g; if (p_invertBlue > .5) col.b = 1. - col.b;'));

fx('am_posterize', 'posterize', 'Posterize', [N('steps', 'Steps', 10, 2, 255, 1), N('offset', 'Offset', 0, -1, 1, 0.001)],
  COLOR('float n = max(p_steps - 1., 1.); col = floor(col * n + .5 + p_offset) / n;'));

fx('am_vibrance', 'vibrance', 'Saturation / Vibrance', [P100('saturation', 'Saturation', 0, -100, 100), N('vibrance', 'Vibrance', 1, 1, 2)],
  // vibrance lifts dull colours more than ones that are already strong
  COLOR('vec3 v = toYUV(col); float s = clamp(length(v.yz) * 2., 0., 1.); v.yz *= (1. + p_saturation / 100.) * mix(p_vibrance, 1., s); col = fromYUV(v);', YUV));

fx('am_hue_shift', 'hue_shift', 'Hue Shift', [A('hue', 'Hue shift', 0)],
  COLOR('vec3 v = toYUV(col); v.yz = rot2(v.yz, radians(p_hue)); col = fromYUV(v);', YUV));

fx('am_colorize', 'colorize', 'Colorize', WHEEL('tint', 'Tint', false, 50),
  COLOR('vec3 v = toYUV(col); v.yz = mix(v.yz, TINT(p_tint_h), p_tint_a / 100.); col = fromYUV(v);', YUV));

fx('am_highlights_shadows', 'highlights_shadows', 'Highlights and Shadows', [N('highlights', 'Highlights', 1, 0, 2), N('shadows', 'Shadows', 1, 0, 2)],
  // 1 leaves the image alone; Shadows above 1 lifts the darks, Highlights below 1 pulls the brights down
  COLOR('float y = luma(col); col += (p_shadows - 1.) * .5 * (1. - y) * (1. - y) + (p_highlights - 1.) * .5 * y * y;'));

// Hot Color: brightness mapped onto a heat ramp that starts at the chosen hue
fx('am_hot_color', 'hot_color', 'Hot Color', [SEC('Tint'), A('tint_h', 'Hue', 0, 0, 360), P100('tint_a', 'Saturation', 100), N('tint_b', 'Gamma', 0, -1, 1)],
  COLOR('float t = pow(clamp(luma(col), 0., 1.), max(p_tint_b + 1., .05)); col = hsv2rgb(vec3(p_tint_h / 360. + t / 6., p_tint_a / 100. * (1. - smoothstep(.6, 1., t)), min(1., t * 1.8)));'));

const MIXFRAG = (body, pre = '') => `${pre}
void main(){ vec4 o = T(v_uv); vec4 u = unpre(o); ${body} }`;

fx('am_solid_color', 'color_fill', 'Solid Color', [COL('color', 'Color', '#2D1EF6'), P100('alpha', 'Opacity', 100), SEL('blendMode', 'Blend mode', BLEND3)],
  MIXFRAG('fragColor = mix(o, vec4(BL(u.rgb, p_color.rgb, p_blendMode), 1.) * o.a, p_alpha / 100. * p_color.a);', BLENDF));

fx('am_threshold', 'threshold', 'Threshold',
  [N('threshold', 'Threshold', 0.4, 0, 1), N('feather', 'Feather', 0, 0, 1), BOOL('invert', 'Invert'), SEL('blendMode', 'Blend mode', BLEND3)],
  MIXFRAG(`float f = p_feather / 4. + .002; float v = smoothstep(p_threshold - f, p_threshold + f, luma(u.rgb));
  if (p_invert > .5) v = 1. - v; fragColor = vec4(BL(u.rgb, vec3(v), p_blendMode), 1.) * o.a;`, BLENDF));

fx('am_gradient_map', 'gradient_map', 'Gradient Map', [COL('color1', 'Color 1', '#EE5533'), COL('color2', 'Color 2', '#FFEE88')],
  MIXFRAG('vec4 g = mix(p_color1, p_color2, clamp(luma(u.rgb), 0., 1.)); fragColor = vec4(g.rgb * g.a, g.a) * o.a;'));

fx('am_gradient_overlay', 'gradient_overlay', 'Gradient Overlay',
  [COL('color1', 'Color 1', '#EE5533'), COL('color2', 'Color 2', '#FFEE88'), A('angle', 'Angle', 0), PT('offset', 'Offset'), N('scale', 'Scale', 1, 0.1, 10),
    P100('alpha', 'Opacity', 75), SEL('gradType', 'Type', ['Linear', 'Radial', 'Sweep']), SEL('blendMode', 'Blend mode', BLEND3)],
  // laid out in the layer's own box, so it turns and scales with the layer
  MIXFRAG(`vec2 lp = LPX(); vec2 q = (U2L(v_uv) - U2L(p_offset)) * lp / max(lp.x, lp.y); float a = radians(p_angle); float t;
  if (p_gradType < .5) t = dot(q, vec2(cos(a), sin(a))) / max(p_scale, .01) + .5;
  else if (p_gradType < 1.5) t = length(q) * 2. / max(p_scale, .01);
  else t = fract((atan(q.y, q.x) - a) / TAU);
  vec4 g = mix(p_color1, p_color2, clamp(t, 0., 1.));
  fragColor = mix(o, vec4(BL(u.rgb, g.rgb, p_blendMode), 1.) * o.a, p_alpha / 100. * g.a);`, BLENDF));

fx('am_four_color_gradient', 'four_color_gradient', 'Four-color Gradient',
  [SEC('Color 1'), COL('color1', 'Color', '#FF0000'), PT('position1', 'Position', [0, -540]), SEC('Color 2'), COL('color2', 'Color', '#00FF00'), PT('position2', 'Position', [960, -540]),
    SEC('Color 3'), COL('color3', 'Color', '#0000FF'), PT('position3', 'Position', [960, 0]), SEC('Color 4'), COL('color4', 'Color', '#FF00FF'), PT('position4', 'Position', [0, 0]),
    SEC('Mix'), N('blend', 'Blend', 1, 0.25, 2), P100('alpha', 'Opacity', 75), SEL('blendMode', 'Blend mode', BLEND3)],
  // each colour pulls by inverse square distance; Blend above 1 spreads them into each other
  MIXFRAG(`vec2 p = v_uv * u_res; vec4 d2 = vec4(dot(p - p_position1 * u_res, p - p_position1 * u_res), dot(p - p_position2 * u_res, p - p_position2 * u_res),
    dot(p - p_position3 * u_res, p - p_position3 * u_res), dot(p - p_position4 * u_res, p - p_position4 * u_res));
  vec4 w = 1. / max(d2, vec4(1.)); w /= dot(w, vec4(1.)); w = pow(w, vec4(1. / max(p_blend, .05))); w /= dot(w, vec4(1.));
  vec3 g = p_color1.rgb * w.x + p_color2.rgb * w.y + p_color3.rgb * w.z + p_color4.rgb * w.w;
  fragColor = mix(o, vec4(BL(u.rgb, g, p_blendMode), 1.) * o.a, p_alpha / 100.);`, BLENDF));

fx('am_replace_color', 'replace_color', 'Replace Color',
  [COL('oldcolor', 'Color to replace', '#FF0000'), COL('newcolor', 'New color', '#0000FF'), N('threshold', 'Threshold', 0.25, 0, 4), N('feather', 'Feather', 0.25, 0, 2),
    P100('alpha', 'Opacity', 100), BOOL('lockLuminance', 'Lock luminance')],
  // the new colour keeps the old pixel's shading (its difference from the colour being replaced)
  MIXFRAG(`vec3 s = toYUV(u.rgb); float d = distance(s, toYUV(p_oldcolor.rgb)); float f = max(p_feather, .0005);
  float k = 1. - smoothstep(max(p_threshold - f, 0.), min(p_threshold + f, 4.), d);
  vec3 nc = clamp(u.rgb - p_oldcolor.rgb + p_newcolor.rgb, 0., 1.); if (p_lockLuminance > .5) nc = fromYUV(vec3(s.x, toYUV(nc).yz));
  fragColor = mix(o, vec4(clamp(mix(u.rgb, nc, k), 0., 1.), 1.) * o.a, p_newcolor.a * p_alpha / 100.);`, YUV));

fx('am_spot_color', 'spot_color', 'Spot Color',
  [COL('color', 'Color', '#FF0000'), N('threshold', 'Threshold', 0.35, 0, 2), N('feather', 'Feather', 0.25, 0, 2), P100('saturation', 'Saturation', 0), N('choke', 'Choke', 5, 0.5, 20, 0.1)],
  // keeps colours near the chosen one and drains the rest; Choke weighs hue differences over brightness ones
  COLOR(`vec3 v = toYUV(col); vec3 sc = toYUV(p_color.rgb);
  float d = distance(vec3(v.x, v.yz * p_choke), vec3(sc.x, sc.yz * p_choke));
  float keep = 1. - smoothstep(max(p_threshold - p_feather, 0.), p_threshold + p_feather + 1e-4, d);
  col = mix(fromYUV(vec3(v.x, v.yz * p_saturation / 200.)), col, keep);`, YUV));

fx('am_spectral_map', 'spectral_map', 'Spectral Map',
  [N('phase', 'Phase', 0, -99, 99), N('repeat', 'Repeat', 1, 0.1, 10), P100('alpha', 'Opacity', 100), N('squeeze', 'Squeeze', 0, 0, 1), P100('saturation', 'Saturation', 0, -100, 100),
    COL('redColor', 'Color 1', '#FF0000'), COL('greenColor', 'Color 2', '#00FF00'), COL('blueColor', 'Color 3', '#0000FF'), BOOL('reverse', 'Reverse'), BOOL('scaleBrightness', 'Scale brightness')],
  MIXFRAG(`float l = clamp(luma(u.rgb), 0., 1.); if (p_reverse > .5) l = 1. - l; float x = l * p_repeat + p_phase; float f = mix(.333, .1, p_squeeze);
  vec3 r = p_redColor.rgb * BUMP(x, f) + p_greenColor.rgb * BUMP(x - 1. / 3., f) + p_blueColor.rgb * BUMP(x - 2. / 3., f);
  vec3 v = toYUV(r); v.yz *= 1. + p_saturation / 100.; r = clamp(fromYUV(v), 0., 1.); if (p_scaleBrightness > .5) r *= l;
  fragColor = mix(o, vec4(r, 1.) * o.a, p_alpha / 100.);`, `${YUV}
float BUMP(float x, float f){ float d = abs(fract(x + .5) - .5); return d < f ? .5 + .5 * cos(PI * d / f) : 0.; }`));

// Palette Map: every pixel snaps to the nearest colour of a fixed palette (classic PC palettes or your own colours)
const PALETTES = ['CGA green / red / yellow', 'CGA cyan / magenta / white', 'CGA blue / cyan / magenta / white', 'EGA classic', 'EGA vibrant', '3-bit RGB', '2-bit gray',
  'Custom 3 colors', 'Custom 4 colors', 'Custom 6 colors', 'Custom 8 colors'];
fx('am_palette_map', 'palette_map', 'Palette Map',
  [SEL('palette', 'Palette', PALETTES, 1), P100('alpha', 'Opacity', 100), COL('color1', 'Color 1', '#000000'), COL('color2', 'Color 2', '#5555FF'), COL('color3', 'Color 3', '#55FF55'),
    COL('color4', 'Color 4', '#55FFFF'), COL('color5', 'Color 5', '#FF5555'), COL('color6', 'Color 6', '#FF55FF'), COL('color7', 'Color 7', '#FFFF55'), COL('color8', 'Color 8', '#FFFFFF'),
    BOOL('shades', 'Include shades')],
  MIXFRAG(`int pl = int(p_palette + .5); int n = PN(pl); vec3 best = vec3(0.); float bd = 1e9;
  for (int i = 0; i < 64; i++) { if (i >= n) break; vec3 c = PC(pl, i); vec3 e = (c - u.rgb) * vec3(.3, .59, .11); float d = dot(e, e); if (d < bd) { bd = d; best = c; } }
  fragColor = mix(o, vec4(best, 1.) * o.a, p_alpha / 100.);`, `vec3 CUS(int i){ int k = i % 8;
  vec3 c = k == 0 ? p_color1.rgb : k == 1 ? p_color2.rgb : k == 2 ? p_color3.rgb : k == 3 ? p_color4.rgb : k == 4 ? p_color5.rgb : k == 5 ? p_color6.rgb : k == 6 ? p_color7.rgb : p_color8.rgb;
  return c; }
int PN(int pl){ int base = pl == 2 ? 4 : pl < 3 ? 4 : pl == 3 ? 16 : pl == 4 ? 64 : pl == 5 ? 8 : pl == 6 ? 4 : pl == 7 ? 3 : pl == 8 ? 4 : pl == 9 ? 6 : 8;
  return pl >= 7 && p_shades > .5 ? base * 2 : base; }
vec3 PC(int pl, int i){
  if (pl == 0) return i == 0 ? vec3(0.) : i == 1 ? vec3(1. / 3., 1., 1. / 3.) : i == 2 ? vec3(1., 1. / 3., 1. / 3.) : vec3(1., 1., 1. / 3.);
  if (pl == 1) return i == 0 ? vec3(0.) : i == 1 ? vec3(1. / 3., 1., 1.) : i == 2 ? vec3(1., 1. / 3., 1.) : vec3(1.);
  if (pl == 2) return i == 0 ? vec3(0., 0., 2. / 3.) : i == 1 ? vec3(1. / 3., 1., 1.) : i == 2 ? vec3(1., 1. / 3., 1.) : vec3(1.);
  if (pl == 3) { vec3 c = vec3(float((i >> 2) & 1), float((i >> 1) & 1), float(i & 1)) * (2. / 3.) + (i >= 8 ? 1. / 3. : 0.); return i == 6 ? vec3(2. / 3., 1. / 3., 0.) : min(c, 1.); }
  if (pl == 4) return vec3(float(i % 4), float((i / 4) % 4), float(i / 16)) / 3.;
  if (pl == 5) return vec3(float((i >> 2) & 1), float((i >> 1) & 1), float(i & 1));
  if (pl == 6) return vec3(float(i) / 3.);
  int b = pl == 7 ? 3 : pl == 8 ? 4 : pl == 9 ? 6 : 8;
  return i < b ? CUS(i) : CUS(i - b) * .667; }`));

// Long Shadow / Radial Shadow: the layer's silhouette smeared away from a direction or a light
const SHADOW = (vel, fade, pre = '') => `${pre}
void main(){
  vec4 base = T(v_uv); vec2 vel = ${vel};
  int n = int(clamp(SAMPLES, 2., 400.)); float mx = 0.; float acc = 0.; float first = 1.; float so = p_solidity / 100.;
  for (int i = 1; i < 400; i++) { if (i >= n) break; float t = float(i) / float(n - 1);
    float a = TB(v_uv - vel * t).a; mx = max(mx, a); if (a > .5) first = min(first, t);
    float k = a * so * .25; acc = k + acc * (1. - k); }
  float dist = clamp(${fade}, 0., 1.);
  vec4 sh = pre(p_color) * p_alpha / 100. * (1. - dist * p_fade / 100.) * mix(acc, mx, so);
  fragColor = mix(sh, base, base.a * p_fill / 100.);
}`;
const SHADOW_CTRL = [COL('color', 'Color', '#000000'), P100('alpha', 'Opacity', 10), P100('solidity', 'Solidity', 100), P100('fill', 'Fill', 100), P100('fade', 'Fade', 0)];
fx('am_long_shadow', 'long_shadow', 'Long Shadow',
  [N('size', 'Size', 0.15, 0, 1, 0.001), A('angle', 'Angle', 45), ...SHADOW_CTRL, SEL('fadeType', 'Fade type', ['Exact', 'Angle', 'X axis', 'Y axis'])],
  // Size is a share of the screen's short side
  SHADOW('vec2(cos(radians(p_angle)), -sin(radians(p_angle))) * p_size * min(u_res.x, u_res.y) / u_res',
    'p_fadeType < .5 ? first : p_fadeType < 1.5 ? dot(PA(), vel * u_res) / max(dot(vel * u_res, vel * u_res), 1e-4) : p_fadeType < 2.5 ? abs(PA().x) / max(abs(vel.x * u_res.x), 1e-4) : abs(PA().y) / max(abs(vel.y * u_res.y), 1e-4)',
    '#define SAMPLES length(vel * u_res)\nvec2 PA(){ return (v_uv - u_lc) * u_res; }'));
fx('am_radial_shadow', 'radial_shadow', 'Radial Shadow',
  [PT('light', 'Light', [0, -200]), N('size', 'Size', 0.25, 0, 1, 0.001), ...SHADOW_CTRL, SEL('fadeType', 'Fade type', ['Exact', 'Solid']), N('quality', 'Quality', 150, 10, 800, 1)],
  SHADOW('VEL()', 'p_fadeType < .5 ? first : 0.',
    '#define SAMPLES p_quality\nvec2 VEL(){ vec2 d = (v_uv - p_light) * u_res; float l = length(d); return l > 1e-3 ? d / l * min(p_size * min(u_res.x, u_res.y), l) / u_res : vec2(0.); }'));

// Rays: bright parts of the layer streak out from a centre point
fx('am_rays', 'rays', 'Rays',
  [PT('center', 'Center'), N('length', 'Length', 0.15, 0, 4), N('intensity', 'Intensity', 1, 0, 5), N('threshold', 'Threshold', 0.6, 0, 1), COL('thresholdColor', 'Threshold color', '#000000'),
    COL('color', 'Color', '#2D1EF6'), N('blend', 'Blend', 0, 0, 1), N('quality', 'Quality', 150, 10, 800, 1)],
  `void main(){
  vec4 base = T(v_uv); vec2 v = v_uv - p_center; int n = int(clamp(p_quality, 10., 400.)); vec4 acc = vec4(0.);
  for (int i = 0; i < 400; i++) { if (i >= n) break; float t = float(i) / float(n);
    vec4 c = TB(p_center + v * max(1. - t * p_length * .5, 0.)); vec4 uc = unpre(c);
    if (c.a > 0. && luma(uc.rgb - p_thresholdColor.rgb) > p_threshold) acc += mix(c, vec4(p_color.rgb, 1.) * c.a, p_blend) * (1. - t); }
  fragColor = base + acc * p_intensity / float(n);
}`);

// RGB Split: the three channels pulled apart along an angle; the Center channel stays put
fx('am_rgb_split', 'rgb_split', 'RGB Split',
  [N('strength', 'Strength', 0.15, -8, 8), A('angle', 'Angle', 0), SEL('centerChannel', 'Center', ['R', 'G', 'B'], 1), SEL('mode', 'Mode', ['Light', 'Dark', 'Mask', 'Luma'])],
  `void main(){
  vec2 d = vec2(cos(radians(p_angle)), -sin(radians(p_angle))) * p_strength / 8. * min(u_res.x, u_res.y) / u_res;
  int c = int(p_centerChannel + .5);
  vec4 sr = TB(v_uv + d * float((4 - c) % 3 - 1)); vec4 sg = TB(v_uv + d * float((5 - c) % 3 - 1)); vec4 sb = TB(v_uv + d * float((6 - c) % 3 - 1));
  float a = max(sr.a, max(sg.a, sb.a)); int m = int(p_mode + .5);
  if (m == 0) fragColor = vec4(sr.r, sg.g, sb.b, a);
  else if (m == 1) fragColor = vec4(vec3(1. - sr.a + sr.r, 1. - sg.a + sg.g, 1. - sb.a + sb.b) * a, a);
  else if (m == 2) { float oa = T(v_uv).a; fragColor = vec4(min(vec3(sr.r, sg.g, sb.b), vec3(oa)), oa); }
  else fragColor = vec4(luma(sr.rgb), luma(sg.rgb), luma(sb.rgb), a);
}`);

// Glows: pick the dark / bright parts, blur them, lay them back over the layer
const DIFF = 'p_diffusion * .095 * length(u_res)';
const GLOW = (pick, final) => [{ frag: `void main(){ vec4 c = T(v_uv); vec4 u = unpre(c); fragColor = c.a > 0. && ${pick} ? mix(c, vec4(p_color.rgb, 1.) * c.a, p_blend) : vec4(0.); }` },
  { u: H, frag: GBLUR(DIFF) }, { u: V, frag: GBLUR(DIFF) }, { frag: `void main(){ vec4 base = texture(u_orig, v_uv); vec4 r = T(v_uv); ${final} }` }];
fx('am_dark_glow', 'dark_glow', 'Dark Glow',
  [N('diffusion', 'Diffusion', 0.25, 0, 2), N('threshold', 'Threshold', 0.3, 0, 1), COL('color', 'Color', '#FF5566'), N('blend', 'Blend', 0.25, 0, 1), P100('alpha', 'Opacity', 75)],
  undefined, { passes: GLOW('luma(u.rgb) < p_threshold', 'fragColor = over(vec4(r.rgb / max(r.a, 1e-4) * (base.rgb / max(base.a, 1e-4)), 1.) * min(base.a, r.a) * p_alpha / 100., base);') });
fx('am_light_glow', 'light_glow', 'Light Glow',
  [N('diffusion', 'Diffusion', 0.25, 0, 2), N('threshold', 'Threshold', 0.7, 0, 1), N('intensity', 'Intensity', 1, 0, 5), COL('color', 'Color', '#FF5566'), N('blend', 'Blend', 0.25, 0, 1),
    N('halo', 'Halo', 0, 0, 5), P100('alpha', 'Opacity', 75)],
  undefined, { passes: GLOW('luma(u.rgb) > p_threshold', `float h = (1. - smoothstep(0., .5, abs(r.a - .5))) * p_halo;
  vec3 g = r.rgb / max(r.a, 1e-4) * p_intensity + p_color.rgb * h;
  fragColor = over(vec4(g, 1.) * min(base.a, r.a) * p_alpha / 100., base);`) });
fx('am_soft_glow', 'soft_glow', 'Soft Glow',
  [N('diffusion', 'Diffusion', 0.1, 0, 2), N('brightness', 'Brightness', 1, 0, 2), N('contrast', 'Contrast', 0.2, 0, 1), N('highlights', 'Highlights', 0.5, 0, 1), COL('color', 'Color', '#FF5566'),
    N('blend', 'Blend', 0.25, 0, 1), P100('alpha', 'Opacity', 100), P100('outsideAlpha', 'Outer glow', 0)],
  undefined, { passes: [{ u: H, frag: GBLUR(DIFF) }, { u: V, frag: GBLUR(DIFF) }, { frag: `void main(){
  vec4 base = texture(u_orig, v_uv); vec4 b = T(v_uv); vec4 ub = unpre(b); vec4 u = unpre(base);
  float l = min(1., luma(ub.rgb) * p_brightness);
  vec3 g = mix(min(ub.rgb * p_brightness, 1.), p_color.rgb * l, p_blend); g *= mix(vec3(1.), g, p_contrast); g = mix(g, vec3(l), l * p_highlights);
  vec4 inside = vec4(mix(u.rgb, 1. - (1. - u.rgb) * (1. - g), p_alpha / 100.) * base.a, base.a);
  fragColor = inside + vec4(g, 1.) * b.a * p_outsideAlpha / 100. * (1. - base.a);
}` }] });

// Color Balance already works the AM way; it gets AM's labels and groups
const CB = (s, n) => [SEC(n), F(`${s}r`, 'Cyan – Red', 0, -100, 100), F(`${s}g`, 'Magenta – Green', 0, -100, 100), F(`${s}b`, 'Yellow – Blue', 0, -100, 100)];
ADAPT.color_balance = { ui: [...CB('s', 'Shadows'), ...CB('m', 'Midtones'), ...CB('h', 'Highlights'), BOOL('preserve', 'Preserve luminance', true)], to: (P) => P };
