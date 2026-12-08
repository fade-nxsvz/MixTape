// Effect library. Every effect is one or more GLSL fragment passes plus a parameter list.
// Parameters become uniforms named p_<key>. Pixel params (px:true) are given in project pixels and scaled
// to the render resolution, so a 20px blur looks the same in a 720p preview and a 4K export.
import { hexToRgba } from '../util.js';


// ---------- parameter helpers ----------
const F = (k, n, d, min, max, o = {}) => ({ k, n, t: 'f', d, min, max, step: o.step ?? (max - min > 20 ? 1 : 0.01), ...o });
const PX = (k, n, d, min, max, o = {}) => F(k, n, d, min, max, { px: true, unit: 'px', ...o });
const PCT = (k, n, d, min = 0, max = 100, o = {}) => F(k, n, d, min, max, { unit: '%', ...o });
const ANG = (k, n, d, min = -360, max = 360) => ({ k, n, t: 'f', d, min, max, step: 1, unit: '°' });
const COL = (k, n, hex) => ({ k, n, t: 'c', d: hexToRgba(hex) });
const PT = (k, n, d = [0, 0]) => ({ k, n, t: 'p', d });
const BOOL = (k, n, d = false) => ({ k, n, t: 'b', d });
const SEL = (k, n, opts, d = 0) => ({ k, n, t: 's', opts, d });
const EDGES = (d = 0) => SEL('edges', 'Edges', ['Transparent', 'Repeat edge pixels', 'Mirror', 'Tile'], d);
const SEED = () => F('seed', 'Seed', 0, 0, 100, { step: 1 });

// ---------- GLSL ----------
export const PRELUDE = `#version 300 es
precision highp float;
uniform sampler2D u_tex;
uniform sampler2D u_orig;
uniform sampler2D u_aux;
uniform sampler2D u_aux2;
uniform vec2 u_res;
uniform float u_time;
uniform float u_pxs;
uniform vec2 u_dir;
uniform float u_rmul;
in vec2 v_uv;
out vec4 fragColor;
#define PI 3.14159265359
#define TAU 6.28318530718
vec4 T(vec2 uv){ return texture(u_tex, uv); }
vec4 TB(vec2 uv){ return (uv.x < 0. || uv.y < 0. || uv.x > 1. || uv.y > 1.) ? vec4(0.) : texture(u_tex, uv); }
vec4 OB(vec2 uv){ return (uv.x < 0. || uv.y < 0. || uv.x > 1. || uv.y > 1.) ? vec4(0.) : texture(u_orig, uv); }
vec4 EDGE(vec2 uv, float m){
  if (m < .5) return TB(uv);
  if (m < 1.5) return T(clamp(uv, 0., 1.));
  if (m < 2.5) return T(1. - abs(1. - mod(uv, 2.)));
  return T(fract(uv));
}
vec4 unpre(vec4 c){ return c.a > 1e-5 ? vec4(c.rgb / c.a, c.a) : vec4(0.); }
vec4 pre(vec4 c){ return vec4(c.rgb * c.a, c.a); }
float luma(vec3 c){ return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
vec3 rgb2hsv(vec3 c){
  vec4 K = vec4(0., -1./3., 2./3., -1.);
  vec4 p = mix(vec4(c.bg, K.wz), vec4(c.gb, K.xy), step(c.b, c.g));
  vec4 q = mix(vec4(p.xyw, c.r), vec4(c.r, p.yzx), step(p.x, c.r));
  float d = q.x - min(q.w, q.y); float e = 1e-10;
  return vec3(abs(q.z + (q.w - q.y) / (6. * d + e)), d / (q.x + e), q.x);
}
vec3 hsv2rgb(vec3 c){
  vec4 K = vec4(1., 2./3., 1./3., 3.);
  vec3 p = abs(fract(c.xxx + K.xyz) * 6. - K.www);
  return c.z * mix(K.xxx, clamp(p - K.xxx, 0., 1.), c.y);
}
float hash(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float hash1(float n){ return fract(sin(n * 12.9898 + 4.1414) * 43758.5453); }
float vnoise(vec2 p){
  vec2 i = floor(p); vec2 f = fract(p); vec2 u = f * f * (3. - 2. * f);
  return mix(mix(hash(i), hash(i + vec2(1., 0.)), u.x), mix(hash(i + vec2(0., 1.)), hash(i + vec2(1., 1.)), u.x), u.y);
}
float fbm(vec2 p, float oct){
  float s = 0.; float a = .5; float norm = 0.;
  for (int i = 0; i < 8; i++) { if (float(i) >= oct) break; s += a * vnoise(p); norm += a; p = p * 2.03 + 17.1; a *= .5; }
  return s / max(norm, 1e-4);
}
float noise1(float x){ float i = floor(x); float f = fract(x); float u = f * f * (3. - 2. * f); return mix(hash1(i), hash1(i + 1.), u) * 2. - 1.; }
vec2 rot2(vec2 p, float a){ float c = cos(a); float s = sin(a); return vec2(c * p.x - s * p.y, s * p.x + c * p.y); }
vec2 ASP(){ return vec2(u_res.x / u_res.y, 1.); }
`;

// Separable gaussian pass. `r` is a GLSL expression for the radius in render pixels.
export const GBLUR = (r, src = 'TB', pre = '') => `${pre}
void main(){
  float r = (${r}) * u_rmul;
  if (r < 0.5) { fragColor = ${src}(v_uv); return; }
  float sigma = max(r / 2.6, 0.5);
  int n = int(min(ceil(r), 48.));
  float st = r / float(n);
  vec4 acc = vec4(0.); float ws = 0.;
  for (int i = -48; i <= 48; i++) {
    if (i < -n || i > n) continue;
    float x = float(i) * st;
    float w = exp(-x * x / (2. * sigma * sigma));
    acc += ${src}(v_uv + u_dir * x / u_res) * w; ws += w;
  }
  fragColor = acc / ws;
}`;
export const H = { u_dir: [1, 0] };
export const V = { u_dir: [0, 1] };

// Color effects work on straight (un-premultiplied) color in `col`.
export const COLOR = (body, pre = '') => `${pre}
void main(){
  vec4 c = unpre(T(v_uv));
  if (c.a <= 0.) { fragColor = vec4(0.); return; }
  vec3 col = c.rgb;
  ${body}
  fragColor = pre(vec4(clamp(col, 0., 1.), c.a));
}`;

// Generators: paint `g` (straight color) over the layer, optionally limited to the layer's alpha.
export const GEN = (body) => `
void main(){
  vec4 c = unpre(T(v_uv));
  vec4 g = vec4(0.);
  { ${body} }
  float k = p_opacity / 100. * g.a;
  vec3 col = mix(c.rgb, g.rgb, c.a > 0. ? k : 1.);
  float outA = p_mask > .5 ? c.a : clamp(c.a + k * (1. - c.a), 0., 1.);
  fragColor = pre(vec4(col, outA));
}`;
export const GEN_PARAMS = () => [PCT('opacity', 'Opacity', 100), BOOL('mask', 'Only inside layer', true)];

// ---------- effect definitions ----------
export const LEGACY = [
  // ===== Blur =====
  {
    id: 'gaussian_blur', name: 'Gaussian Blur', cat: 'Blur',
    params: [PX('strength', 'Strength', 20, 0, 300), SEL('dir', 'Blur direction', ['Both', 'Horizontal', 'Vertical']), BOOL('edge', 'Repeat edge pixels', false)],
    passes: [0, 1].map((i) => ({
      u: i ? V : H,
      frag: GBLUR('((u_dir.x > .5 && p_dir > 1.5) || (u_dir.y > .5 && p_dir > .5 && p_dir < 1.5)) ? 0. : p_strength', 'S',
        'vec4 S(vec2 uv){ return p_edge > .5 ? T(clamp(uv, 0., 1.)) : TB(uv); }'),
    })),
  },
  {
    id: 'box_blur', name: 'Box Blur', cat: 'Blur',
    params: [PX('strength', 'Strength', 15, 0, 300), BOOL('edge', 'Repeat edge pixels', false)],
    passes: [H, V].map((u) => ({
      u,
      frag: `vec4 S(vec2 uv){ return p_edge > .5 ? T(clamp(uv, 0., 1.)) : TB(uv); }
void main(){
  float r = p_strength; if (r < .5) { fragColor = T(v_uv); return; }
  int n = int(min(ceil(r), 48.)); float st = r / float(n); vec4 acc = vec4(0.);
  for (int i = -48; i <= 48; i++) { if (i < -n || i > n) continue; acc += S(v_uv + u_dir * float(i) * st / u_res); }
  fragColor = acc / float(2 * n + 1);
}`,
    })),
  },
  {
    id: 'directional_blur', name: 'Directional Blur', cat: 'Blur',
    params: [PX('strength', 'Strength', 30, 0, 400), ANG('angle', 'Angle', 0)],
    frag: `void main(){
  float r = p_strength; if (r < .5) { fragColor = T(v_uv); return; }
  vec2 d = vec2(cos(radians(p_angle)), -sin(radians(p_angle)));
  int n = int(min(ceil(r), 64.)); float st = r / float(n); vec4 acc = vec4(0.); float ws = 0.;
  for (int i = -64; i <= 64; i++) { if (i < -n || i > n) continue; float x = float(i) * st; float w = 1. - abs(float(i)) / float(n + 1);
    acc += TB(v_uv + d * x / u_res) * w; ws += w; }
  fragColor = acc / ws;
}`,
  },
  {
    id: 'spin_blur', name: 'Radial Blur (Spin)', cat: 'Blur',
    params: [ANG('angle', 'Angle', 15, 0, 180), PT('center', 'Center')],
    frag: `void main(){
  vec2 a = ASP(); vec2 p = (v_uv - p_center) * a; float ang = radians(p_angle);
  vec4 acc = vec4(0.);
  for (int i = 0; i < 64; i++) { float t = (float(i) / 63. - .5) * ang; acc += TB(rot2(p, t) / a + p_center); }
  fragColor = acc / 64.;
}`,
  },
  {
    id: 'zoom_blur', name: 'Zoom Blur', cat: 'Blur',
    params: [PCT('strength', 'Strength', 20), PT('center', 'Center')],
    frag: `void main(){
  float s = p_strength / 100.; vec4 acc = vec4(0.);
  for (int i = 0; i < 64; i++) { float t = float(i) / 63.; acc += TB(p_center + (v_uv - p_center) * (1. - s * t)); }
  fragColor = acc / 64.;
}`,
  },
  {
    id: 'lens_blur', name: 'Lens Blur (Bokeh)', cat: 'Blur',
    params: [PX('radius', 'Radius', 15, 0, 150), F('bright', 'Highlight boost', 2, 0, 10)],
    frag: `void main(){
  float r = p_radius; if (r < .5) { fragColor = T(v_uv); return; }
  vec4 acc = vec4(0.); float ws = 0.;
  for (int i = 0; i < 112; i++) { float fi = float(i) + .5; float rr = sqrt(fi / 112.) * r; float th = fi * 2.39996323;
    vec4 c = TB(v_uv + vec2(cos(th), sin(th)) * rr / u_res); float w = 1. + p_bright * pow(luma(c.rgb), 4.) * 4.; acc += c * w; ws += w; }
  fragColor = acc / ws;
}`,
  },
  {
    id: 'tilt_shift', name: 'Tilt-Shift', cat: 'Blur',
    params: [PX('blur', 'Blur', 25, 0, 150), PCT('pos', 'Focus position', 0, -50, 50), PCT('size', 'Focus size', 25), PCT('feather', 'Feather', 25), ANG('angle', 'Angle', 0, -90, 90)],
    frag: `void main(){
  vec2 a = ASP(); vec2 p = (v_uv - .5) * a; float an = radians(p_angle);
  vec2 n = vec2(-sin(an), cos(an)); float d = abs(dot(p, n) + p_pos / 100.);
  float m = smoothstep(p_size / 200., p_size / 200. + max(p_feather / 100., 1e-3), d);
  float r = p_blur * m; if (r < .5) { fragColor = T(v_uv); return; }
  vec4 acc = vec4(0.);
  for (int i = 0; i < 64; i++) { float fi = float(i) + .5; float rr = sqrt(fi / 64.) * r; float th = fi * 2.39996323; acc += T(clamp(v_uv + vec2(cos(th), sin(th)) * rr / u_res, 0., 1.)); }
  fragColor = acc / 64.;
}`,
  },
  {
    id: 'sharpen', name: 'Sharpen', cat: 'Blur',
    params: [PCT('amount', 'Amount', 80, 0, 500), PX('radius', 'Radius', 1.5, 0.5, 20, { step: 0.1 })],
    frag: `void main(){
  vec2 o = p_radius / u_res; vec4 c = T(v_uv);
  vec4 b = (T(v_uv + vec2(o.x, 0.)) + T(v_uv - vec2(o.x, 0.)) + T(v_uv + vec2(0., o.y)) + T(v_uv - vec2(0., o.y))) * .25;
  fragColor = vec4(clamp(c.rgb + (c.rgb - b.rgb) * p_amount / 100., 0., c.a), c.a);
}`,
  },

  // ===== Color & Light =====
  {
    id: 'brightness_contrast', name: 'Brightness & Contrast', cat: 'Color & Light',
    params: [F('brightness', 'Brightness', 0, -100, 100), F('contrast', 'Contrast', 0, -100, 100)],
    frag: COLOR(`col += p_brightness / 100.;
  float k = p_contrast >= 0. ? 1. + p_contrast / 100. * 3. : 1. + p_contrast / 100.;
  col = (col - .5) * k + .5;`),
  },
  {
    id: 'exposure', name: 'Exposure', cat: 'Color & Light',
    params: [F('exposure', 'Exposure', 0, -5, 5, { unit: 'EV' }), F('offset', 'Offset', 0, -1, 1), F('gamma', 'Gamma', 1, 0.1, 5)],
    frag: COLOR('col = pow(max(col * exp2(p_exposure) + p_offset, 0.), vec3(1. / max(p_gamma, .01)));'),
  },
  {
    id: 'hue_saturation', name: 'Hue / Saturation', cat: 'Color & Light',
    params: [ANG('hue', 'Hue', 0, -180, 180), F('saturation', 'Saturation', 0, -100, 100), F('lightness', 'Lightness', 0, -100, 100), BOOL('colorize', 'Colorize', false)],
    frag: COLOR(`vec3 h = rgb2hsv(col);
  if (p_colorize > .5) { h.x = fract(p_hue / 360. + 1.); h.y = clamp(.5 + p_saturation / 200., 0., 1.); }
  else { h.x = fract(h.x + p_hue / 360.); }
  col = hsv2rgb(h);
  if (p_colorize < .5) { float l = luma(col); col = mix(vec3(l), col, 1. + p_saturation / 100.); }
  col = p_lightness > 0. ? mix(col, vec3(1.), p_lightness / 100.) : col * (1. + p_lightness / 100.);`),
  },
  {
    id: 'vibrance', name: 'Vibrance', cat: 'Color & Light',
    params: [F('vibrance', 'Vibrance', 30, -100, 100), F('saturation', 'Saturation', 0, -100, 100)],
    frag: COLOR(`float mx = max(col.r, max(col.g, col.b)); float mn = min(col.r, min(col.g, col.b));
  float l = luma(col); col = mix(vec3(l), col, 1. + p_vibrance / 100. * (1. - (mx - mn)));
  col = mix(vec3(luma(col)), col, 1. + p_saturation / 100.);`),
  },
  {
    id: 'temperature', name: 'Temperature & Tint', cat: 'Color & Light',
    params: [F('temperature', 'Temperature', 20, -100, 100), F('tint', 'Tint', 0, -100, 100)],
    frag: COLOR(`float t = p_temperature / 100.; float g = p_tint / 100.;
  col += vec3(.12 * t + .04 * g, -.1 * g, -.12 * t + .04 * g);`),
  },
  {
    id: 'levels', name: 'Levels', cat: 'Color & Light',
    params: [F('inBlack', 'Input black', 0, 0, 255), F('inWhite', 'Input white', 255, 0, 255), F('gamma', 'Gamma', 1, 0.1, 5), F('outBlack', 'Output black', 0, 0, 255), F('outWhite', 'Output white', 255, 0, 255)],
    frag: COLOR(`col = clamp((col - p_inBlack / 255.) / max((p_inWhite - p_inBlack) / 255., 1e-4), 0., 1.);
  col = pow(col, vec3(1. / max(p_gamma, .01)));
  col = mix(vec3(p_outBlack / 255.), vec3(p_outWhite / 255.), col);`),
  },
  {
    id: 'color_balance', name: 'Color Balance', cat: 'Color & Light',
    params: [COL('shadows', 'Shadows', '#808080'), COL('midtones', 'Midtones', '#808080'), COL('highlights', 'Highlights', '#808080'), BOOL('preserve', 'Preserve luminosity', true)],
    frag: COLOR(`float l = luma(col); float ws = 1. - smoothstep(0., .5, l); float wh = smoothstep(.5, 1., l); float wm = 1. - ws - wh;
  col += (p_shadows.rgb - .5) * ws * .6 + (p_midtones.rgb - .5) * wm * .6 + (p_highlights.rgb - .5) * wh * .6;
  if (p_preserve > .5) col *= l / max(luma(col), 1e-4);`),
  },
  {
    id: 'color_grade', name: 'Color Grade', cat: 'Color & Light',
    params: [PCT('intensity', 'Intensity', 100), F('exposure', 'Exposure', 0, -3, 3), F('contrast', 'Contrast', 0, -100, 100), F('saturation', 'Saturation', 0, -100, 100),
      F('temperature', 'Temperature', 0, -100, 100), F('tint', 'Tint', 0, -100, 100), F('highlights', 'Highlights', 0, -100, 100), F('shadows', 'Shadows', 0, -100, 100),
      PCT('fade', 'Fade', 0), COL('shadowTint', 'Shadow tint', '#808080'), COL('highlightTint', 'Highlight tint', '#808080'), PCT('split', 'Split-tone amount', 0), PCT('vignette', 'Vignette', 0)],
    frag: COLOR(`vec3 o = col;
  col *= exp2(p_exposure);
  col += vec3(.12 * p_temperature / 100., -.1 * p_tint / 100., -.12 * p_temperature / 100.);
  col = (col - .5) * (1. + p_contrast / 100.) + .5;
  float l = luma(col);
  col += p_highlights / 100. * .3 * smoothstep(.45, 1., l) + p_shadows / 100. * .3 * (1. - smoothstep(0., .55, l));
  l = luma(clamp(col, 0., 1.));
  col += ((p_shadowTint.rgb - .5) * (1. - l) + (p_highlightTint.rgb - .5) * l) * p_split / 100.;
  l = luma(col); col = mix(vec3(l), col, 1. + p_saturation / 100.);
  col = p_fade / 400. + col * (1. - p_fade / 400.);
  col *= 1. - p_vignette / 100. * smoothstep(.3, .85, length(v_uv - .5) * 1.25);
  col = mix(o, col, p_intensity / 100.);`),
  },
  {
    id: 'tint', name: 'Tint', cat: 'Color & Light',
    params: [COL('black', 'Map black to', '#1a0a3d'), COL('white', 'Map white to', '#ffd9a0'), PCT('amount', 'Amount', 100)],
    frag: COLOR('col = mix(col, mix(p_black.rgb, p_white.rgb, luma(col)), p_amount / 100.);'),
  },
  {
    id: 'black_white', name: 'Black & White', cat: 'Color & Light',
    params: [PCT('amount', 'Amount', 100), F('contrast', 'Contrast', 0, -100, 100), F('red', 'Reds', 30, -100, 200), F('green', 'Greens', 59, -100, 200), F('blue', 'Blues', 11, -100, 200)],
    frag: COLOR(`float l = dot(col, vec3(p_red, p_green, p_blue) / max(p_red + p_green + p_blue, 1.));
  l = (l - .5) * (1. + p_contrast / 100.) + .5; col = mix(col, vec3(l), p_amount / 100.);`),
  },
  {
    id: 'sepia', name: 'Sepia', cat: 'Color & Light',
    params: [PCT('amount', 'Amount', 100)],
    frag: COLOR(`vec3 s = vec3(dot(col, vec3(.393, .769, .189)), dot(col, vec3(.349, .686, .168)), dot(col, vec3(.272, .534, .131)));
  col = mix(col, s, p_amount / 100.);`),
  },
  {
    id: 'invert', name: 'Invert', cat: 'Color & Light',
    params: [SEL('channel', 'Channel', ['RGB', 'Red', 'Green', 'Blue', 'Luminance', 'Alpha']), PCT('amount', 'Amount', 100)],
    frag: `void main(){
  vec4 c = unpre(T(v_uv)); float k = p_amount / 100.; int ch = int(p_channel + .5);
  if (ch == 5) { fragColor = pre(vec4(c.rgb, mix(c.a, 1. - c.a, k))); return; }
  if (c.a <= 0.) { fragColor = vec4(0.); return; }
  vec3 col = c.rgb;
  if (ch == 0) col = mix(col, 1. - col, k);
  else if (ch == 1) col.r = mix(col.r, 1. - col.r, k);
  else if (ch == 2) col.g = mix(col.g, 1. - col.g, k);
  else if (ch == 3) col.b = mix(col.b, 1. - col.b, k);
  else { vec3 h = rgb2hsv(col); h.z = mix(h.z, 1. - h.z, k); col = hsv2rgb(h); }
  fragColor = pre(vec4(col, c.a));
}`,
  },
  {
    id: 'threshold', name: 'Threshold', cat: 'Color & Light',
    params: [F('level', 'Level', 128, 0, 255), PCT('soft', 'Smoothness', 2), COL('dark', 'Dark color', '#000000'), COL('light', 'Light color', '#ffffff')],
    frag: COLOR('float l = luma(col); float t = p_level / 255.; float s = max(p_soft / 200., 1e-3); col = mix(p_dark.rgb, p_light.rgb, smoothstep(t - s, t + s, l));'),
  },
  {
    id: 'posterize', name: 'Posterize', cat: 'Color & Light',
    params: [F('levels', 'Levels', 5, 2, 64, { step: 1 })],
    frag: COLOR('float n = max(floor(p_levels), 2.) - 1.; col = floor(col * n + .5) / n;'),
  },
  {
    id: 'color_fill', name: 'Fill Color', cat: 'Color & Light',
    params: [COL('color', 'Color', '#ff2d55'), PCT('amount', 'Amount', 100)],
    frag: COLOR('col = mix(col, p_color.rgb, p_amount / 100.);'),
  },
  {
    id: 'vignette', name: 'Vignette', cat: 'Color & Light',
    params: [PCT('amount', 'Amount', 60), PCT('size', 'Size', 60, 0, 200), PCT('feather', 'Feather', 50, 1, 200), PCT('roundness', 'Roundness', 50), COL('color', 'Color', '#000000')],
    frag: COLOR(`vec2 p = (v_uv - .5) * 2.; p.x *= mix(1., u_res.x / u_res.y, p_roundness / 100.);
  float d = length(p) / mix(1.4142, length(vec2(u_res.x / u_res.y, 1.)), p_roundness / 100.) * 1.4142;
  float v = smoothstep(p_size / 100., p_size / 100. + p_feather / 100., d);
  col = mix(col, p_color.rgb, v * p_amount / 100.);`),
  },
  {
    id: 'glow', name: 'Glow', cat: 'Color & Light',
    params: [PX('radius', 'Radius', 30, 0, 300), F('intensity', 'Intensity', 1.5, 0, 10), PCT('threshold', 'Threshold', 40), COL('color', 'Glow color', '#ffffff')],
    passes: [
      { frag: `void main(){ vec4 c = texture(u_orig, v_uv); vec3 u = c.a > 0. ? c.rgb / c.a : vec3(0.);
  float l = max(u.r, max(u.g, u.b)); float th = p_threshold / 100.; float k = smoothstep(th - .15, th + .05, l);
  fragColor = vec4(c.rgb * p_color.rgb, c.a) * k; }` },
      { u: H, frag: GBLUR('p_radius') },
      { u: V, frag: GBLUR('p_radius') },
      { frag: 'void main(){ vec4 o = texture(u_orig, v_uv); vec4 g = T(v_uv) * p_intensity; fragColor = vec4(o.rgb + g.rgb, min(1., o.a + g.a)); }' },
    ],
  },
  {
    id: 'deep_glow', name: 'Deep Glow', cat: 'Color & Light',
    params: [PX('radius', 'Radius', 80, 0, 400), F('exposure', 'Exposure', 1, 0, 10), PCT('threshold', 'Threshold', 20), COL('color', 'Glow color', '#ffffff'), F('falloff', 'Falloff', 1, 0.2, 3)],
    passes: [
      { frag: `void main(){ vec4 c = texture(u_orig, v_uv); vec3 u = c.a > 0. ? c.rgb / c.a : vec3(0.);
  float l = max(u.r, max(u.g, u.b)); float th = p_threshold / 100.; float k = smoothstep(th - .15, th + .05, l);
  fragColor = vec4(c.rgb * p_color.rgb, c.a) * k; }` },
      { in: 0, u: { ...H, u_rmul: 0.15 }, frag: GBLUR('p_radius') },
      { u: { ...V, u_rmul: 0.15 }, frag: GBLUR('p_radius') },
      { in: 0, u: { ...H, u_rmul: 0.5 }, frag: GBLUR('p_radius') },
      { u: { ...V, u_rmul: 0.5 }, frag: GBLUR('p_radius') },
      { in: 0, u: { ...H, u_rmul: 1.6 }, frag: GBLUR('p_radius') },
      { u: { ...V, u_rmul: 1.6 }, frag: GBLUR('p_radius') },
      { in: 6, aux: [2, 4], frag: `void main(){
  vec4 o = texture(u_orig, v_uv); float f = p_falloff;
  vec4 g = (texture(u_aux, v_uv) * .6 + texture(u_aux2, v_uv) * .5 * pow(.8, f) + T(v_uv) * .45 * pow(.6, f)) * p_exposure;
  fragColor = vec4(o.rgb + g.rgb, min(1., o.a + g.a)); }` },
    ],
  },
  {
    id: 'light_leaks', name: 'Light Leaks', cat: 'Color & Light',
    params: [PCT('intensity', 'Intensity', 70), F('speed', 'Speed', 1, 0, 10), COL('color1', 'Color 1', '#ff6a00'), COL('color2', 'Color 2', '#ff2d95'), PCT('scale', 'Scale', 100, 10, 400), SEED()],
    frag: COLOR(`vec2 p = v_uv * ASP() * (1.5 / max(p_scale / 100., .05)); float t = u_time * p_speed * .15 + p_seed * 7.13;
  float n1 = fbm(p + vec2(t, t * .7), 4.); float n2 = fbm(p * 1.3 + vec2(-t * .6, t * .4) + 5., 4.);
  vec3 leak = p_color1.rgb * smoothstep(.45, .8, n1) + p_color2.rgb * smoothstep(.5, .85, n2);
  leak *= mix(.45, 1., smoothstep(.15, .8, length(v_uv - .5) * 1.4));
  col = 1. - (1. - col) * (1. - clamp(leak * p_intensity / 100. * 1.5, 0., 1.));`),
  },
  {
    id: 'lens_flare', name: 'Lens Flare', cat: 'Color & Light',
    params: [PT('center', 'Flare center', [-300, -200]), PCT('brightness', 'Brightness', 100, 0, 300), COL('color', 'Color', '#ffd8a8'), PCT('scale', 'Scale', 100, 10, 400), BOOL('ghosts', 'Ghosts', true)],
    frag: `void main(){
  vec2 a = ASP(); vec2 uv = (v_uv - .5) * a; vec2 pos = (p_center - .5) * a; float s = p_scale / 100.;
  vec2 d = uv - pos; float r = length(d) / s;
  float glow = exp(-r * 7.) * 1.1 + .012 / (r + .012);
  float streak = exp(-abs(d.y / s) * 140.) * exp(-abs(d.x / s) * 2.2) * .9;
  float ring = exp(-pow((r - .32) * 28., 2.)) * .12;
  vec3 f = p_color.rgb * (glow + streak + ring);
  if (p_ghosts > .5) for (int i = 1; i <= 6; i++) { float fi = float(i); vec2 gp = -pos * (fi * .42 - .55); float gr = length(uv - gp) / s;
    f += hsv2rgb(vec3(fract(fi * .17 + .05), .55, 1.)) * exp(-gr * gr * (60. + fi * 40.)) * .3; }
  f *= p_brightness / 100.;
  vec4 c = T(v_uv); fragColor = vec4(c.rgb + f, max(c.a, clamp(luma(f), 0., 1.)));
}`,
  },
  {
    id: 'flash', name: 'Flash / Strobe', cat: 'Color & Light',
    params: [F('frequency', 'Frequency', 2, 0.1, 30, { unit: 'Hz', step: 0.1 }), PCT('intensity', 'Intensity', 80), F('decay', 'Decay', 8, 1, 60), COL('color', 'Color', '#ffffff')],
    frag: COLOR('float ph = fract(u_time * p_frequency); float k = exp(-ph * p_decay) * p_intensity / 100.; col = mix(col, p_color.rgb, k);'),
  },
  {
    id: 'rgb_split', name: 'RGB Split', cat: 'Color & Light',
    params: [PX('amount', 'Amount', 10, 0, 200), ANG('angle', 'Angle', 0)],
    frag: `void main(){
  vec2 o = vec2(cos(radians(p_angle)), -sin(radians(p_angle))) * p_amount / u_res;
  vec4 r = TB(v_uv + o); vec4 g = T(v_uv); vec4 b = TB(v_uv - o);
  fragColor = vec4(r.r, g.g, b.b, max(g.a, max(r.a, b.a)));
}`,
  },
  {
    id: 'chromatic_aberration', name: 'Chromatic Aberration', cat: 'Color & Light',
    params: [F('strength', 'Strength', 20, 0, 200), PT('center', 'Center')],
    frag: `void main(){
  vec2 d = v_uv - p_center; float s = p_strength / 1000.;
  vec4 r = TB(v_uv + d * s); vec4 g = T(v_uv); vec4 b = TB(v_uv - d * s);
  fragColor = vec4(r.r, g.g, b.b, max(g.a, max(r.a, b.a)));
}`,
  },

  // ===== Distort & Warp =====
  {
    id: 'wave_warp', name: 'Wave Warp', cat: 'Distort & Warp',
    params: [SEL('type', 'Wave type', ['Sine', 'Square', 'Triangle', 'Sawtooth', 'Noise']), PX('height', 'Wave height', 20, 0, 400), PX('width', 'Wave width', 120, 2, 2000),
      ANG('direction', 'Direction', 90), F('speed', 'Wave speed', 1, -20, 20, { step: 0.1 }), ANG('phase', 'Phase', 0), EDGES(0)],
    frag: `float W(float x){ int t = int(p_type + .5);
  if (t == 0) return sin(x); if (t == 1) return sign(sin(x)); if (t == 2) return asin(sin(x)) * 2. / PI;
  if (t == 3) return fract(x / TAU) * 2. - 1.; return noise1(x / TAU * 2.); }
void main(){
  float a = radians(p_direction); vec2 dir = vec2(cos(a), -sin(a)); vec2 px = v_uv * u_res;
  float ph = dot(px, dir) / max(p_width, 1.) * TAU - u_time * p_speed * TAU + radians(p_phase);
  vec2 disp = vec2(-dir.y, dir.x) * W(ph) * p_height; fragColor = EDGE(v_uv + disp / u_res, p_edges);
}`,
  },
  {
    id: 'swirl', name: 'Swirl', cat: 'Distort & Warp',
    params: [ANG('angle', 'Angle', 180, -1440, 1440), PX('radius', 'Radius', 400, 1, 3000), PT('center', 'Center')],
    frag: `void main(){
  vec2 c = p_center * u_res; vec2 p = v_uv * u_res - c; float r = length(p); float R = max(p_radius, 1.);
  if (r < R) { float k = 1. - r / R; p = rot2(p, radians(p_angle) * k * k); }
  fragColor = TB((p + c) / u_res);
}`,
  },
  {
    id: 'bulge', name: 'Bulge / Pinch', cat: 'Distort & Warp',
    params: [F('strength', 'Strength', 50, -100, 100), PX('radius', 'Radius', 400, 1, 3000), PT('center', 'Center')],
    frag: `void main(){
  vec2 c = p_center * u_res; vec2 p = v_uv * u_res - c; float r = length(p); float R = max(p_radius, 1.);
  if (r < R && r > 0.) { float k = max(r / R, 1e-3); float s = p_strength / 100.; float f = min(pow(k, s), 1. / k); p *= mix(1., f, 1.); }
  fragColor = TB((p + c) / u_res);
}`,
  },
  {
    id: 'fisheye', name: 'Fisheye / Lens Distortion', cat: 'Distort & Warp',
    params: [F('strength', 'Strength', 40, -100, 100), PCT('zoom', 'Zoom', 100, 20, 300), EDGES(0)],
    frag: `void main(){
  vec2 a = ASP(); vec2 p = (v_uv - .5) * a; float r2 = dot(p, p) / dot(a * .5, a * .5);
  vec2 q = p * (1. + p_strength / 100. * r2 * .6) / (p_zoom / 100.); fragColor = EDGE(q / a + .5, p_edges);
}`,
  },
  {
    id: 'ripple', name: 'Ripple', cat: 'Distort & Warp',
    params: [PX('amplitude', 'Amplitude', 15, 0, 200), PX('wavelength', 'Wavelength', 80, 2, 1000), F('speed', 'Speed', 2, -20, 20, { step: 0.1 }), PT('center', 'Center'), PX('radius', 'Fade radius', 0, 0, 4000)],
    frag: `void main(){
  vec2 p = (v_uv - p_center) * u_res; float r = length(p);
  float w = sin(r / max(p_wavelength, 1.) * TAU - u_time * p_speed * TAU);
  float att = p_radius > 0. ? max(0., 1. - r / p_radius) : 1.; vec2 n = r > 0. ? p / r : vec2(0.);
  fragColor = TB(v_uv + n * w * p_amplitude * att / u_res);
}`,
  },
  {
    id: 'turbulent_displace', name: 'Turbulent Displace', cat: 'Distort & Warp',
    params: [PX('amount', 'Amount', 30, 0, 500), PX('size', 'Size', 150, 5, 2000), F('complexity', 'Complexity', 3, 1, 8, { step: 1 }), F('evolution', 'Evolution speed', 0.5, 0, 10, { step: 0.05 }), SEED(), EDGES(1)],
    frag: `void main(){
  vec2 p = v_uv * u_res / max(p_size, 1.) + p_seed * 13.7; float t = u_time * p_evolution;
  vec2 d = vec2(fbm(p + vec2(t, 0.), p_complexity), fbm(p + vec2(5.2, 1.3) + vec2(0., t), p_complexity)) - .5;
  fragColor = EDGE(v_uv + d * 2. * p_amount / u_res, p_edges);
}`,
  },
  {
    id: 'polar', name: 'Polar Coordinates', cat: 'Distort & Warp',
    params: [SEL('mode', 'Conversion', ['Rect to Polar', 'Polar to Rect']), PCT('amount', 'Interpolation', 100)],
    frag: `void main(){
  vec2 c = v_uv - .5; vec2 q;
  if (p_mode < .5) { float th = atan(c.x, c.y); q = vec2(th / TAU + .5, 1. - length(c) * 2.); }
  else { float th = (v_uv.x - .5) * TAU; float r = (1. - v_uv.y) * .5; q = .5 + r * vec2(sin(th), cos(th)); }
  fragColor = TB(mix(v_uv, q, p_amount / 100.));
}`,
  },
  {
    id: 'kaleidoscope', name: 'Kaleidoscope', cat: 'Distort & Warp',
    params: [F('segments', 'Segments', 6, 2, 32, { step: 1 }), ANG('rotation', 'Rotation', 0), PT('center', 'Center'), PCT('zoom', 'Zoom', 100, 10, 400)],
    frag: `void main(){
  vec2 a = ASP(); vec2 p = (v_uv - p_center) * a; float r = length(p) / (p_zoom / 100.);
  float th = atan(p.y, p.x) - radians(p_rotation); float seg = TAU / max(floor(p_segments), 1.);
  th = mod(th, seg); th = min(th, seg - th);
  vec2 q = rot2(vec2(cos(th), sin(th)) * r, radians(p_rotation)); fragColor = EDGE(q / a + p_center, 2.);
}`,
  },
  {
    id: 'mirror', name: 'Mirror', cat: 'Distort & Warp',
    params: [ANG('angle', 'Reflection angle', 0), PT('center', 'Reflection center')],
    frag: `void main(){
  vec2 a = ASP(); vec2 p = (v_uv - p_center) * a; vec2 n = vec2(cos(radians(p_angle)), -sin(radians(p_angle)));
  float d = dot(p, n); if (d < 0.) p -= 2. * d * n; fragColor = TB(p / a + p_center);
}`,
  },
  {
    id: 'pixelate', name: 'Mosaic / Pixelate', cat: 'Distort & Warp',
    params: [PX('size', 'Cell size', 20, 1, 400), SEL('shape', 'Cell shape', ['Square', 'Circle dots'])],
    frag: `void main(){
  vec2 s = vec2(max(p_size, 1.)); vec2 px = v_uv * u_res; vec2 c = (floor(px / s) + .5) * s; vec4 col = T(c / u_res);
  if (p_shape > .5) col *= 1. - smoothstep(.42, .5, length(px - c) / s.x);
  fragColor = col;
}`,
  },
  {
    id: 'offset', name: 'Offset (Scroll)', cat: 'Distort & Warp',
    params: [PX('x', 'Shift X', 0, -4000, 4000), PX('y', 'Shift Y', 0, -4000, 4000)],
    frag: 'void main(){ fragColor = T(fract(v_uv - vec2(p_x, -p_y) / u_res)); }',
  },
  {
    id: 'tile', name: 'Motion Tile', cat: 'Distort & Warp',
    params: [PCT('scale', 'Tile size', 50, 5, 100), PX('ox', 'Offset X', 0, -4000, 4000), PX('oy', 'Offset Y', 0, -4000, 4000), BOOL('mirror', 'Mirror edges', false)],
    frag: `void main(){
  vec2 p = (v_uv - .5) / (p_scale / 100.) + .5 - vec2(p_ox, -p_oy) / u_res;
  p = p_mirror > .5 ? 1. - abs(1. - mod(p, 2.)) : fract(p); fragColor = T(p);
}`,
  },
  {
    id: 'shake', name: 'Shake', cat: 'Distort & Warp',
    params: [F('frequency', 'Frequency', 8, 0.1, 60, { unit: 'Hz', step: 0.1 }), PX('magnitude', 'Position magnitude', 25, 0, 500), ANG('rotation', 'Rotation magnitude', 3, 0, 90),
      PCT('zoom', 'Zoom magnitude', 0, 0, 100), PCT('xy', 'Horizontal / vertical', 50), SEED(), EDGES(2)],
    frag: `void main(){
  float t = u_time * p_frequency + p_seed * 31.7;
  float hx = clamp(p_xy / 50., 0., 1.); float vy = clamp((100. - p_xy) / 50., 0., 1.);
  vec2 off = vec2(noise1(t) * hx, noise1(t + 57.3) * vy) * p_magnitude;
  float r = radians(noise1(t + 113.1) * p_rotation); float z = 1. + (noise1(t + 211.7) * .5 + .5) * p_zoom / 100.;
  vec2 p = v_uv * u_res - u_res * .5 - vec2(off.x, -off.y); p = rot2(p, -r) / z;
  fragColor = EDGE((p + u_res * .5) / u_res, p_edges);
}`,
  },
  {
    id: 'swing', name: 'Swing', cat: 'Distort & Warp',
    params: [ANG('angle', 'Angle', 12, 0, 180), F('frequency', 'Frequency', 1, 0, 20, { unit: 'Hz', step: 0.05 }), ANG('phase', 'Phase', 0), PT('pivot', 'Pivot', [0, -400]), EDGES(0)],
    frag: `void main(){
  float ang = radians(p_angle * sin(u_time * p_frequency * TAU + radians(p_phase)));
  vec2 c = p_pivot * u_res; vec2 p = rot2(v_uv * u_res - c, ang); fragColor = EDGE((p + c) / u_res, p_edges);
}`,
  },
  {
    id: 'perspective', name: '3D Rotate (Perspective)', cat: 'Distort & Warp',
    params: [ANG('rx', 'X rotation (tilt)', 20, -180, 180), ANG('ry', 'Y rotation (turn)', 0, -180, 180), ANG('rz', 'Z rotation', 0, -180, 180), ANG('fov', 'Field of view', 50, 5, 150), EDGES(0)],
    frag: `vec3 rx(vec3 v, float a){ float c = cos(a); float s = sin(a); return vec3(v.x, c * v.y - s * v.z, s * v.y + c * v.z); }
vec3 ry(vec3 v, float a){ float c = cos(a); float s = sin(a); return vec3(c * v.x + s * v.z, v.y, -s * v.x + c * v.z); }
vec3 rz(vec3 v, float a){ float c = cos(a); float s = sin(a); return vec3(c * v.x - s * v.y, s * v.x + c * v.y, v.z); }
vec3 R(vec3 v){ return rz(ry(rx(v, radians(p_rx)), radians(p_ry)), radians(-p_rz)); }
void main(){
  float D = (u_res.y * .5) / tan(radians(p_fov) * .5);
  vec3 e1 = R(vec3(1., 0., 0.)); vec3 e2 = R(vec3(0., 1., 0.)); vec3 n = R(vec3(0., 0., 1.));
  vec3 ray = vec3(v_uv * u_res - u_res * .5, D); vec3 C = vec3(0., 0., D);
  float den = dot(ray, n); if (abs(den) < 1e-6) { fragColor = vec4(0.); return; }
  float lam = dot(C, n) / den; if (lam <= 0.) { fragColor = vec4(0.); return; }
  vec3 X = ray * lam - C; vec2 st = vec2(dot(X, e1), dot(X, e2));
  fragColor = EDGE(st / u_res + .5, p_edges);
}`,
  },
  {
    id: 'skew', name: 'Skew', cat: 'Distort & Warp',
    params: [ANG('x', 'Skew X', 15, -80, 80), ANG('y', 'Skew Y', 0, -80, 80), PT('center', 'Center'), EDGES(0)],
    frag: `void main(){
  vec2 c = p_center * u_res; vec2 p = v_uv * u_res - c;
  p.x += p.y * tan(radians(p_x)); p.y -= p.x * tan(radians(p_y)); fragColor = EDGE((p + c) / u_res, p_edges);
}`,
  },
  {
    id: 'flip', name: 'Flip', cat: 'Distort & Warp',
    params: [BOOL('h', 'Flip horizontal', true), BOOL('v', 'Flip vertical', false)],
    frag: 'void main(){ vec2 uv = v_uv; if (p_h > .5) uv.x = 1. - uv.x; if (p_v > .5) uv.y = 1. - uv.y; fragColor = T(uv); }',
  },
  {
    id: 'stretch', name: 'Stretch', cat: 'Distort & Warp',
    params: [PCT('x', 'Stretch X', 100, 10, 500), PCT('y', 'Stretch Y', 100, 10, 500), PT('center', 'Center'), EDGES(0)],
    frag: 'void main(){ vec2 c = p_center; fragColor = EDGE(c + (v_uv - c) / vec2(p_x / 100., p_y / 100.), p_edges); }',
  },

  // ===== Stylize =====
  {
    id: 'outline', name: 'Stroke / Outline', cat: 'Stylize',
    params: [PX('width', 'Width', 6, 0, 120), COL('color', 'Color', '#ffffff'), PCT('opacity', 'Opacity', 100), BOOL('only', 'Stroke only', false)],
    frag: `void main(){
  vec4 c = T(v_uv); float w = p_width; float m = c.a;
  if (w > 0.) for (int i = 0; i < 48; i++) { float an = float(i) / 48. * TAU; vec2 d = vec2(cos(an), sin(an)) * w / u_res;
    m = max(m, max(TB(v_uv + d).a, max(TB(v_uv + d * .66).a, TB(v_uv + d * .33).a))); }
  vec4 s = vec4(p_color.rgb, 1.) * m * p_opacity / 100.;
  fragColor = p_only > .5 ? s * (1. - c.a) : c + s * (1. - c.a);
}`,
  },
  {
    id: 'drop_shadow', name: 'Drop Shadow', cat: 'Stylize',
    params: [COL('color', 'Color', '#000000'), PCT('opacity', 'Opacity', 60), ANG('angle', 'Angle', 45), PX('distance', 'Distance', 15, 0, 500), PX('softness', 'Softness', 15, 0, 200), BOOL('only', 'Shadow only', false)],
    passes: [
      { frag: `void main(){ vec2 o = vec2(cos(radians(p_angle)), -sin(radians(p_angle))) * p_distance / u_res;
  fragColor = vec4(p_color.rgb, 1.) * OB(v_uv - o).a * p_opacity / 100.; }` },
      { u: H, frag: GBLUR('p_softness') },
      { u: V, frag: GBLUR('p_softness') },
      { frag: 'void main(){ vec4 o = texture(u_orig, v_uv); vec4 s = T(v_uv); fragColor = p_only > .5 ? s * (1. - o.a) : o + s * (1. - o.a); }' },
    ],
  },
  {
    id: 'long_shadow', name: 'Long Shadow', cat: 'Stylize',
    params: [ANG('angle', 'Angle', 45), PX('length', 'Length', 200, 0, 2000), COL('color', 'Color', '#000000'), PCT('opacity', 'Opacity', 60), BOOL('fade', 'Fade out', true)],
    frag: `void main(){
  vec4 c = T(v_uv); vec2 d = vec2(cos(radians(p_angle)), -sin(radians(p_angle))) / u_res; float L = max(p_length, 1.);
  int n = int(min(L, 160.)); float st = L / float(max(n, 1)); float m = 0.;
  for (int i = 1; i <= 160; i++) { if (i > n) break; float x = float(i) * st; float s = TB(v_uv - d * x).a; if (p_fade > .5) s *= 1. - x / L; m = max(m, s); }
  vec4 sh = vec4(p_color.rgb, 1.) * m * p_opacity / 100.; fragColor = c + sh * (1. - c.a);
}`,
  },
  {
    id: 'inner_glow', name: 'Inner Shadow / Glow', cat: 'Stylize',
    params: [COL('color', 'Color', '#000000'), PCT('opacity', 'Opacity', 70), PX('size', 'Size', 20, 0, 300), ANG('angle', 'Angle', 45), PX('distance', 'Distance', 0, 0, 300)],
    passes: [
      { frag: `void main(){ vec2 o = vec2(cos(radians(p_angle)), -sin(radians(p_angle))) * p_distance / u_res; fragColor = vec4(1. - OB(v_uv - o).a); }` },
      { u: H, frag: GBLUR('p_size', 'T') },
      { u: V, frag: GBLUR('p_size', 'T') },
      { frag: 'void main(){ vec4 o = texture(u_orig, v_uv); float m = T(v_uv).a * o.a * p_opacity / 100.; fragColor = vec4(mix(o.rgb, p_color.rgb * o.a, m), o.a); }' },
    ],
  },
  {
    id: 'halftone', name: 'Halftone', cat: 'Stylize',
    params: [PX('size', 'Dot size', 10, 2, 200), ANG('angle', 'Angle', 45), SEL('mode', 'Style', ['Black dots on white', 'Color dots on black', 'Color dots on white'])],
    frag: `void main(){
  float s = max(p_size, 2.); vec2 px = v_uv * u_res; float an = radians(p_angle);
  vec2 q = rot2(px, an); vec2 cell = (floor(q / s) + .5) * s; vec2 ctr = rot2(cell, -an);
  vec4 c = unpre(T(clamp(ctr / u_res, 0., 1.))); float l = luma(c.rgb); float d = length(q - cell) / s; float aa = 1.5 / s;
  vec3 col; int m = int(p_mode + .5);
  if (m == 0) { float r = sqrt(1. - l) * .7071; col = vec3(smoothstep(r - aa, r + aa, d)); }
  else { float r = sqrt(max(l, .02)) * .7071; float k = 1. - smoothstep(r - aa, r + aa, d); col = m == 1 ? c.rgb * k : mix(vec3(1.), c.rgb, k); }
  fragColor = pre(vec4(col, T(v_uv).a));
}`,
  },
  {
    id: 'edge_detect', name: 'Edge Detect', cat: 'Stylize',
    params: [F('strength', 'Strength', 100, 0, 500), SEL('mode', 'Output', ['White edges on black', 'Colored edges', 'Edges over image', 'Black edges on white'])],
    frag: `float L(vec2 o){ return luma(T(v_uv + o / u_res).rgb); }
void main(){
  float gx = -L(vec2(-1., 1.)) - 2. * L(vec2(-1., 0.)) - L(vec2(-1., -1.)) + L(vec2(1., 1.)) + 2. * L(vec2(1., 0.)) + L(vec2(1., -1.));
  float gy = -L(vec2(-1., -1.)) - 2. * L(vec2(0., -1.)) - L(vec2(1., -1.)) + L(vec2(-1., 1.)) + 2. * L(vec2(0., 1.)) + L(vec2(1., 1.));
  float e = clamp(length(vec2(gx, gy)) * p_strength / 100., 0., 1.); vec4 c = unpre(T(v_uv)); int m = int(p_mode + .5); vec3 col;
  if (m == 0) col = vec3(e); else if (m == 1) col = c.rgb * e * 2.; else if (m == 2) col = mix(c.rgb, vec3(1.), e); else col = vec3(1. - e);
  fragColor = pre(vec4(clamp(col, 0., 1.), c.a));
}`,
  },
  {
    id: 'emboss', name: 'Emboss', cat: 'Stylize',
    params: [F('strength', 'Strength', 100, 0, 500), ANG('angle', 'Light angle', 135), PCT('blend', 'Blend with original', 0)],
    frag: COLOR(`vec2 d = vec2(cos(radians(p_angle)), -sin(radians(p_angle))) / u_res;
  float e = luma(unpre(T(v_uv + d)).rgb) - luma(unpre(T(v_uv - d)).rgb);
  vec3 emb = vec3(.5 + e * p_strength / 100. * 2.); col = mix(emb, col * emb * 2., p_blend / 100.);`),
  },
  {
    id: 'cartoon', name: 'Cartoon', cat: 'Stylize',
    params: [F('levels', 'Color levels', 6, 2, 20, { step: 1 }), PX('edge', 'Edge width', 1.5, 0.5, 10, { step: 0.1 }), F('threshold', 'Edge threshold', 0.2, 0.01, 1), F('saturation', 'Saturation', 20, -100, 100)],
    frag: COLOR(`vec2 o = p_edge / u_res;
  float gx = luma(T(v_uv + vec2(o.x, 0.)).rgb) - luma(T(v_uv - vec2(o.x, 0.)).rgb);
  float gy = luma(T(v_uv + vec2(0., o.y)).rgb) - luma(T(v_uv - vec2(0., o.y)).rgb);
  float e = smoothstep(p_threshold, p_threshold + .1, length(vec2(gx, gy)) * 2.);
  float n = floor(p_levels) - 1.; col = floor(col * n + .5) / n;
  col = mix(vec3(luma(col)), col, 1. + p_saturation / 100.); col *= 1. - e;`),
  },
  {
    id: 'scanlines', name: 'Scanlines', cat: 'Stylize',
    params: [PX('spacing', 'Spacing', 6, 1, 100), PCT('thickness', 'Thickness', 50), PCT('opacity', 'Opacity', 40), F('speed', 'Scroll speed', 0, -500, 500), ANG('angle', 'Angle', 0, -90, 90)],
    frag: COLOR(`vec2 p = rot2(v_uv * u_res, radians(p_angle)); float y = p.y + u_time * p_speed * u_pxs;
  float f = fract(y / max(p_spacing, 1.)); float line = 1. - smoothstep(p_thickness / 100. - .08, p_thickness / 100. + .08, f);
  col *= 1. - line * p_opacity / 100.;`),
  },
  {
    id: 'blink', name: 'Blink', cat: 'Stylize',
    params: [F('frequency', 'Frequency', 4, 0.1, 30, { unit: 'Hz', step: 0.1 }), PCT('duty', 'Visible time', 50, 1, 99), PCT('min', 'Hidden opacity', 0)],
    frag: 'void main(){ float on = step(fract(u_time * p_frequency), p_duty / 100.); fragColor = T(v_uv) * mix(p_min / 100., 1., on); }',
  },
  {
    id: 'letterbox', name: 'Letterbox (Cinematic Bars)', cat: 'Stylize',
    params: [SEL('ratio', 'Aspect ratio', ['2.39:1', '2:1', '1.85:1', '16:9', '4:3', '1:1', '9:16']), PCT('size', 'Animate (0 = open, 100 = full)', 100), COL('color', 'Bar color', '#000000')],
    frag: `void main(){
  float rs[7] = float[7](2.39, 2., 1.85, 1.7778, 1.3333, 1., .5625); float target = rs[int(clamp(p_ratio, 0., 6.) + .5)];
  float cur = u_res.x / u_res.y; float k = p_size / 100.; vec4 c = T(v_uv); bool inside = true;
  if (target > cur) { float h = cur / target; float bar = (1. - h) * .5 * k; inside = v_uv.y > bar && v_uv.y < 1. - bar; }
  else { float w = target / cur; float bar = (1. - w) * .5 * k; inside = v_uv.x > bar && v_uv.x < 1. - bar; }
  fragColor = inside ? c : vec4(p_color.rgb, 1.);
}`,
  },

  // ===== Glitch & Retro =====
  {
    id: 'glitch', name: 'Glitch', cat: 'Glitch & Retro',
    params: [PCT('strength', 'Strength', 50), PX('block', 'Block size', 40, 4, 400), F('frequency', 'Frequency', 10, 0.5, 60, { unit: 'Hz', step: 0.5 }), PX('shift', 'Color shift', 12, 0, 200), SEED()],
    frag: `void main(){
  float S = p_strength / 100.; float t = floor(u_time * p_frequency) + p_seed * 17.;
  vec2 px = v_uv * u_res; float bs = max(p_block, 2.); vec2 blk = floor(vec2(px.x / (bs * 4.), px.y / bs));
  float on = step(1. - S * .5, hash(blk + t));
  float sh = (hash(blk * 1.7 + t + 3.) - .5) * 2. * on * bs * 3. * S;
  float row = floor(px.y / (bs * .5)); sh += step(1. - S * .25, hash(vec2(row, t))) * (hash(vec2(row, t + 9.)) - .5) * u_res.x * .1;
  vec2 uv = v_uv + vec2(sh / u_res.x, 0.); vec2 cs = vec2(p_shift * (on + .3) / u_res.x, 0.);
  vec4 cr = TB(uv + cs); vec4 cg = TB(uv); vec4 cb = TB(uv - cs);
  vec4 o = vec4(cr.r, cg.g, cb.b, max(cg.a, max(cr.a, cb.a)));
  if (hash(blk + t + 7.) > 1. - S * .08) o.rgb = o.a - o.rgb;
  fragColor = o;
}`,
  },
  {
    id: 'digital_glitch', name: 'Digital Glitch (Slices)', cat: 'Glitch & Retro',
    params: [PCT('amount', 'Amount', 40), F('slices', 'Slices', 12, 1, 60, { step: 1 }), PX('offset', 'Max offset', 80, 0, 1000), F('speed', 'Speed', 12, 0, 60), SEED()],
    frag: `void main(){
  float t = floor(u_time * p_speed) + p_seed * 9.1; float sl = floor(v_uv.y * p_slices);
  float r = hash(vec2(sl, t)); float on = step(1. - p_amount / 100., r);
  float off = (hash(vec2(sl + 3.1, t)) - .5) * 2. * p_offset * on;
  vec2 uv = vec2(v_uv.x + off / u_res.x, v_uv.y); vec4 c = TB(uv);
  if (on > .5 && hash(vec2(sl, t + 2.)) > .7) c = vec4(c.g, c.b, c.r, c.a);
  fragColor = c;
}`,
  },
  {
    id: 'vhs', name: 'VHS / Analog', cat: 'Glitch & Retro',
    params: [PX('jitter', 'Line jitter', 4, 0, 50), PX('bleed', 'Color bleed', 6, 0, 60), PCT('noise', 'Noise', 15), PCT('scanlines', 'Scanlines', 30), PX('wobble', 'Wobble', 3, 0, 50), PCT('tracking', 'Tracking band', 30)],
    frag: `void main(){
  float y = v_uv.y * u_res.y; float t = u_time;
  float jit = (hash(vec2(floor(y / 2.), floor(t * 30.))) - .5) * p_jitter;
  float band = fract(t * .23); float inBand = smoothstep(.04, 0., abs(v_uv.y - (1. - band))) * p_tracking / 100.;
  float wob = sin(v_uv.y * 12. + t * 3.) * p_wobble + inBand * 40. * u_pxs;
  vec2 uv = v_uv + vec2((jit + wob) / u_res.x, 0.);
  vec4 c = T(uv); vec4 r = T(uv + vec2(p_bleed / u_res.x, 0.)); vec4 b = T(uv - vec2(p_bleed / u_res.x, 0.));
  vec3 col = vec3(r.r, c.g, b.b);
  col += (hash(v_uv * u_res + fract(t * 7.) * 100.) - .5) * (p_noise / 100. + inBand) * c.a;
  col *= 1. - p_scanlines / 100. * .5 * (1. + sin(y * PI * .5));
  fragColor = vec4(clamp(col, 0., 1.), c.a);
}`,
  },
  {
    id: 'noise', name: 'Noise / Film Grain', cat: 'Glitch & Retro',
    params: [PCT('amount', 'Amount', 20), PX('size', 'Grain size', 1.5, 1, 20, { step: 0.1 }), BOOL('mono', 'Monochrome', true), BOOL('animated', 'Animated', true)],
    frag: COLOR(`vec2 g = floor(v_uv * u_res / max(p_size, 1.)); float tt = p_animated > .5 ? floor(u_time * 24.) : 0.;
  float n = hash(g + tt * 13.1) - .5;
  vec3 nn = p_mono > .5 ? vec3(n) : vec3(n, hash(g + tt * 7. + 3.1) - .5, hash(g + tt * 3. + 9.7) - .5);
  col += nn * p_amount / 100.;`),
  },
  {
    id: 'old_film', name: 'Old Film', cat: 'Glitch & Retro',
    params: [PCT('grain', 'Grain', 30), PCT('scratches', 'Scratches', 50), PCT('flicker', 'Flicker', 40), PCT('sepia', 'Sepia', 70), PCT('vignette', 'Vignette', 50)],
    frag: COLOR(`float fr = floor(u_time * 24.);
  vec3 s = vec3(dot(col, vec3(.393, .769, .189)), dot(col, vec3(.349, .686, .168)), dot(col, vec3(.272, .534, .131)));
  col = mix(col, s, p_sepia / 100.);
  col *= 1. + (hash1(fr) - .5) * p_flicker / 100. * .5;
  col += (hash(v_uv * u_res + fr * 17.) - .5) * p_grain / 100. * .5;
  for (int i = 0; i < 3; i++) { float fi = float(i); float sx = hash1(fr + fi * 7.3); float on = step(.55, hash1(fr * 1.7 + fi));
    float line = 1. - smoothstep(0., 1.5 / u_res.x * u_pxs * 2., abs(v_uv.x - sx)); col = mix(col, vec3(.85, .8, .7), line * on * p_scratches / 100.); }
  col *= 1. - p_vignette / 100. * smoothstep(.3, .9, length(v_uv - .5) * 1.3);`),
  },
  {
    id: 'crt', name: 'CRT Screen', cat: 'Glitch & Retro',
    params: [PCT('curvature', 'Curvature', 30), PCT('scanlines', 'Scanlines', 40), PCT('mask', 'RGB mask', 30), PCT('vignette', 'Vignette', 40), PX('line', 'Line size', 3, 1, 20)],
    frag: `void main(){
  vec2 c = v_uv * 2. - 1.; c += c * dot(c, c) * p_curvature / 100. * .12; vec2 uv = c * .5 + .5;
  if (uv.x < 0. || uv.y < 0. || uv.x > 1. || uv.y > 1.) { fragColor = vec4(0., 0., 0., 1.); return; }
  vec4 t = unpre(T(uv)); vec3 col = t.rgb; float y = uv.y * u_res.y;
  col *= 1. - p_scanlines / 100. * .6 * (.5 + .5 * sin(y / max(p_line, 1.) * PI));
  float m = mod(floor(v_uv.x * u_res.x / max(p_line * .5, 1.)), 3.);
  vec3 mk = m < 1. ? vec3(1., .7, .7) : m < 2. ? vec3(.7, 1., .7) : vec3(.7, .7, 1.); col *= mix(vec3(1.), mk, p_mask / 100.);
  col *= 1. - p_vignette / 100. * smoothstep(.4, 1.4, length(c));
  fragColor = pre(vec4(clamp(col * 1.1, 0., 1.), t.a));
}`,
  },

  // ===== Keying =====
  {
    id: 'chroma_key', name: 'Chroma Key', cat: 'Keying',
    params: [COL('key', 'Key color', '#00d639'), PCT('tolerance', 'Tolerance', 30), PCT('softness', 'Edge softness', 10), PCT('spill', 'Spill suppression', 50), BOOL('matte', 'Show matte', false)],
    frag: `vec2 CbCr(vec3 c){ return vec2(dot(c, vec3(-.1687, -.3313, .5)), dot(c, vec3(.5, -.4187, -.0813))); }
void main(){
  vec4 c = unpre(T(v_uv)); vec3 col = c.rgb;
  float d = distance(CbCr(col), CbCr(p_key.rgb)); float tol = p_tolerance / 100. * .5; float soft = max(p_softness / 100. * .5, 1e-4);
  float m = smoothstep(tol, tol + soft, d);
  if (p_spill > 0.) { vec3 kd = p_key.rgb - vec3(luma(p_key.rgb)); float kl = length(kd); if (kl > 1e-4) { kd /= kl;
    float sp = max(0., dot(col - vec3(luma(col)), kd)); col -= kd * sp * p_spill / 100.; } }
  if (p_matte > .5) { fragColor = vec4(vec3(m * c.a), 1.); return; }
  fragColor = pre(vec4(clamp(col, 0., 1.), c.a * m));
}`,
  },
  {
    id: 'luma_key', name: 'Luma Key', cat: 'Keying',
    params: [PCT('threshold', 'Threshold', 20), PCT('softness', 'Softness', 10), BOOL('invert', 'Key out bright areas', false)],
    frag: `void main(){
  vec4 c = unpre(T(v_uv)); float l = luma(c.rgb); float th = p_threshold / 100.;
  float m = smoothstep(th, th + max(p_softness / 100., 1e-3), l); if (p_invert > .5) m = 1. - m;
  fragColor = pre(vec4(c.rgb, c.a * m));
}`,
  },
  {
    id: 'unmultiply', name: 'Remove Black (Unmultiply)', cat: 'Keying',
    params: [PCT('amount', 'Amount', 100)],
    frag: `void main(){ vec4 c = T(v_uv); vec3 u = c.a > 0. ? c.rgb / c.a : vec3(0.); float m = max(u.r, max(u.g, u.b));
  fragColor = vec4(c.rgb, c.a * mix(1., m, p_amount / 100.)); }`,
  },
  {
    id: 'remove_white', name: 'Remove White', cat: 'Keying',
    params: [PCT('amount', 'Amount', 100)],
    frag: `void main(){ vec4 c = unpre(T(v_uv)); float m = 1. - min(c.r, min(c.g, c.b)); float a = c.a * mix(1., m, p_amount / 100.);
  vec3 col = a > 0. ? clamp((c.rgb - (1. - m)) / max(m, 1e-3), 0., 1.) : vec3(0.); fragColor = pre(vec4(mix(c.rgb, col, p_amount / 100.), a)); }`,
  },

  // ===== Generate =====
  {
    id: 'linear_gradient', name: 'Linear Gradient', cat: 'Generate',
    params: [PT('start', 'Start point', [0, -400]), PT('end', 'End point', [0, 400]), COL('c1', 'Start color', '#ff3cac'), COL('c2', 'End color', '#2b86c5'), ...GEN_PARAMS()],
    frag: GEN(`vec2 a = ASP(); vec2 s = p_start * a; vec2 e = p_end * a; vec2 p = v_uv * a;
  float t = clamp(dot(p - s, e - s) / max(dot(e - s, e - s), 1e-6), 0., 1.); g = mix(p_c1, p_c2, t);`),
  },
  {
    id: 'radial_gradient', name: 'Radial Gradient', cat: 'Generate',
    params: [PT('center', 'Center'), PX('radius', 'Radius', 600, 1, 5000), COL('c1', 'Inner color', '#ffe259'), COL('c2', 'Outer color', '#ff4e50'), ...GEN_PARAMS()],
    frag: GEN('float t = clamp(length((v_uv - p_center) * u_res) / max(p_radius, 1.), 0., 1.); g = mix(p_c1, p_c2, t);'),
  },
  {
    id: 'four_color_gradient', name: '4-Color Gradient', cat: 'Generate',
    params: [COL('c1', 'Top left', '#ff0080'), COL('c2', 'Top right', '#7928ca'), COL('c3', 'Bottom left', '#ff8a00'), COL('c4', 'Bottom right', '#00c6ff'), F('speed', 'Swirl speed', 0, 0, 5, { step: 0.05 }), ...GEN_PARAMS()],
    frag: GEN(`vec2 uv = v_uv; float t = u_time * p_speed; uv += vec2(sin(uv.y * 3. + t), cos(uv.x * 3. + t)) * .08 * step(.001, p_speed);
  g = mix(mix(p_c3, p_c4, clamp(uv.x, 0., 1.)), mix(p_c1, p_c2, clamp(uv.x, 0., 1.)), clamp(uv.y, 0., 1.));`),
  },
  {
    id: 'checkerboard', name: 'Checkerboard', cat: 'Generate',
    params: [PX('size', 'Square size', 80, 2, 1000), COL('c1', 'Color A', '#ffffff'), COL('c2', 'Color B', '#111111'), ...GEN_PARAMS()],
    frag: GEN('vec2 q = floor(v_uv * u_res / max(p_size, 1.)); g = mod(q.x + q.y, 2.) < 1. ? p_c1 : p_c2;'),
  },
  {
    id: 'stripes', name: 'Stripes', cat: 'Generate',
    params: [PX('width', 'Stripe width', 40, 1, 1000), ANG('angle', 'Angle', 45), COL('c1', 'Color A', '#ffde59'), COL('c2', 'Color B', '#111111'), F('speed', 'Scroll speed', 0, -1000, 1000), ...GEN_PARAMS()],
    frag: GEN('float x = rot2(v_uv * u_res, radians(p_angle)).x + u_time * p_speed * u_pxs; float s = smoothstep(.48, .52, fract(x / max(p_width * 2., 1.))); g = mix(p_c1, p_c2, s);'),
  },
  {
    id: 'fractal_noise', name: 'Fractal Noise', cat: 'Generate',
    params: [PX('scale', 'Scale', 200, 5, 3000), F('complexity', 'Complexity', 5, 1, 8, { step: 1 }), F('evolution', 'Evolution speed', 0.3, 0, 10, { step: 0.05 }),
      F('contrast', 'Contrast', 100, 0, 400), F('brightness', 'Brightness', 0, -100, 100), BOOL('invert', 'Invert', false), SEED(), ...GEN_PARAMS()],
    frag: GEN(`vec2 p = v_uv * u_res / max(p_scale, 1.) + p_seed * 11.3; float t = u_time * p_evolution;
  float n = fbm(p + vec2(t * .7, t * .3), p_complexity); n = (n - .5) * p_contrast / 100. + .5 + p_brightness / 100.;
  if (p_invert > .5) n = 1. - n; g = vec4(vec3(clamp(n, 0., 1.)), 1.);`),
  },
  {
    id: 'grid', name: 'Grid', cat: 'Generate',
    params: [PX('spacing', 'Spacing', 100, 4, 2000), PX('line', 'Line width', 2, 0.5, 50, { step: 0.5 }), COL('color', 'Line color', '#ffffff'), PT('offset', 'Origin')],
    frag: `void main(){
  vec4 c = T(v_uv); vec2 p = (v_uv - p_offset) * u_res; vec2 f = abs(fract(p / max(p_spacing, 1.) + .5) - .5) * max(p_spacing, 1.);
  float l = 1. - smoothstep(p_line * .5 - .5, p_line * .5 + .5, min(f.x, f.y)); fragColor = c * (1. - l) + vec4(p_color.rgb, 1.) * l;
}`,
  },
  {
    id: 'solid_overlay', name: 'Color Overlay', cat: 'Generate',
    params: [COL('color', 'Color', '#0050ff'), SEL('mode', 'Blend', ['Normal', 'Multiply', 'Screen', 'Overlay', 'Soft light', 'Add']), PCT('opacity', 'Opacity', 50)],
    frag: COLOR(`vec3 b = p_color.rgb; vec3 r; int m = int(p_mode + .5);
  if (m == 0) r = b; else if (m == 1) r = col * b; else if (m == 2) r = 1. - (1. - col) * (1. - b);
  else if (m == 3) r = mix(2. * col * b, 1. - 2. * (1. - col) * (1. - b), step(.5, col));
  else if (m == 4) r = mix(2. * col * b + col * col * (1. - 2. * b), sqrt(col) * (2. * b - 1.) + 2. * col * (1. - b), step(.5, b));
  else r = col + b;
  col = mix(col, r, p_opacity / 100.);`),
  },
];

