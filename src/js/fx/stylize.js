// Stylize category: edges, glows, halftones, strokes (Glow, Find Edges, Halftone Dots and Inner Glow come from legacy.js).
import { F, INT, PX, PCT, ANG, COL, BOOL, SEL, SEED, GBLUR, H, V, BLUR } from './core.js';
import { hexToRgba } from '../util.js';

const S = 'Stylize';
const toHex = (c) => `#${c.slice(0, 3).map((x) => Math.round(Math.max(0, Math.min(1, x)) * 255).toString(16).padStart(2, '0')).join('')}`;

export const STYLIZE_FX = [
  {
    id: 'cmyk_halftone', name: 'CMYK Halftone Dots', cat: S,
    params: [PX('size', 'Dot size', 10, 2, 200), ANG('angle', 'Screen angle', 0), PCT('amount', 'Amount', 100), BOOL('paper', 'White paper behind', true)],
    frag: `vec4 CMYK(vec3 c){ float k = 1. - max(c.r, max(c.g, c.b)); float d = max(1. - k, 1e-4); return vec4((1. - c.r - k) / d, (1. - c.g - k) / d, (1. - c.b - k) / d, k); }
float DOTM(vec2 P, float ang, int ch){
  float s = max(p_size, 2.); vec2 q = rot2(P, ang); vec2 cell = (floor(q / s) + .5) * s; vec2 ctr = rot2(cell, -ang);
  vec4 c = unpre(TB(clamp(ctr / u_res, 0., 1.))); vec4 k = CMYK(c.rgb) * c.a; float v = ch == 0 ? k.x : ch == 1 ? k.y : ch == 2 ? k.z : k.w;
  float r = sqrt(clamp(v, 0., 1.)) * .70710678; float d = length(q - cell) / s; float aa = 1. / s;
  return 1. - smoothstep(r - aa, r + aa, d);
}
void main(){
  vec2 P = v_uv * u_res; float b = radians(p_angle); vec4 o = T(v_uv);
  float mc = DOTM(P, b + radians(15.), 0); float mm = DOTM(P, b + radians(75.), 1); float my = DOTM(P, b, 2); float mk = DOTM(P, b + radians(45.), 3);
  vec3 col = vec3(1.) * vec3(1. - mc, 1. - mm, 1. - my) * (1. - mk);
  float a = p_paper > .5 ? o.a : max(max(mc, mm), max(my, mk)) * o.a;
  vec3 u = o.a > 0. ? o.rgb / o.a : vec3(0.);
  fragColor = pre(vec4(mix(u, col, p_amount / 100.), a));
}`,
  },
  {
    id: 'contour_gradient', name: 'Contour Gradient', cat: S,
    params: [PX('width', 'Width', 60, 1, 400), COL('c1', 'Inner color', '#ffd54a'), COL('c2', 'Outer color', '#ff3d00'), BOOL('fade', 'Fade out', true), SEL('side', 'Side', ['Outside', 'Inside']), PCT('opacity', 'Opacity', 100)],
    frag: `void main(){
  vec4 c = T(v_uv); float W = max(p_width, 1.);
  if (p_side < .5) { float d = distOut(v_uv, W); if (c.a > .5) { fragColor = c; return; }
    float t = d / W; vec4 g = vec4(mix(p_c1.rgb, p_c2.rgb, t), 1.) * (t < 1. ? (p_fade > .5 ? 1. - t : 1.) : 0.) * p_opacity / 100.;
    fragColor = c + g * (1. - c.a); return; }
  float d = distIn(v_uv, W); float t = clamp(d / W, 0., 1.); vec3 u = c.a > 0. ? c.rgb / c.a : vec3(0.);
  float k = (p_fade > .5 ? 1. - t : step(t, .999)) * p_opacity / 100.; fragColor = pre(vec4(mix(u, mix(p_c1.rgb, p_c2.rgb, t), k), c.a));
}`,
  },
  {
    id: 'contour_lines', name: 'Contour Lines', cat: S,
    params: [INT('count', 'Lines', 3, 1, 12), PX('spacing', 'Spacing', 18, 1, 300), PX('width', 'Line width', 4, 0.5, 100, { step: 0.5 }), COL('color', 'Color', '#6a5cff'),
      BOOL('fade', 'Fade outer lines', false), SEL('side', 'Side', ['Outside', 'Inside'])],
    frag: `void main(){
  vec4 c = T(v_uv); float R = p_count * p_spacing + p_width; float d = p_side < .5 ? distOut(v_uv, R) : distIn(v_uv, R); float m = 0.;
  for (int k = 1; k <= 12; k++) { if (float(k) > p_count) break; float L = float(k) * p_spacing;
    float w = 1. - smoothstep(p_width * .5 - .75, p_width * .5 + .75, abs(d - L)); if (p_fade > .5) w *= 1. - (float(k) - 1.) / p_count; m = max(m, w); }
  vec4 s = vec4(p_color.rgb, 1.) * m;
  fragColor = p_side < .5 ? c + s * (1. - c.a) : vec4(mix(c.rgb, p_color.rgb * c.a, m), c.a);
}`,
  },
  {
    id: 'drawing_progress', name: 'Drawing Progress', cat: S,
    params: [PCT('start', 'Start', 0), PCT('end', 'End', 50), PCT('offset', 'Offset', 0, -100, 100), SEL('fill', 'Fill', ['Hide fill', 'Show fill', 'Fade in at the end']), PX('width', 'Line width (shapes without stroke)', 8, 0.5, 200, { step: 0.5 })],
    shape: (P, sh) => ({ ...sh, trim: { start: P.start, end: P.end, offset: P.offset }, trimFill: P.fill, trimWidth: P.width }),
    frag: `void main(){
  vec2 P = toPx(v_uv); float a = fract(atan(P.x, P.y) / TAU + .5 + p_offset / 100.); float s0 = min(p_start, p_end) / 100.; float s1 = max(p_start, p_end) / 100.;
  float w = 1.5 / max(length(P), 1.); fragColor = T(v_uv) * smoothstep(s0 - w, s0, a) * (1. - smoothstep(s1, s1 + w, a));
}`,
  },
  {
    id: 'edge_glow', name: 'Edge Glow', cat: S,
    params: [PX('radius', 'Glow radius', 20, 0, 300), F('intensity', 'Intensity', 2, 0, 10), PCT('threshold', 'Edge threshold', 15), COL('color', 'Glow color', '#38d9ff'), BOOL('only', 'Edges only', false)],
    passes: [
      { frag: `float L(vec2 o){ vec4 c = texture(u_orig, v_uv + o / u_res); return luma(c.rgb) + c.a * .5; }
void main(){ float gx = L(vec2(1., 0.)) - L(vec2(-1., 0.)); float gy = L(vec2(0., 1.)) - L(vec2(0., -1.));
  float e = smoothstep(p_threshold / 100., p_threshold / 100. + .15, length(vec2(gx, gy))); fragColor = vec4(p_color.rgb, 1.) * e; }` },
      ...BLUR('p_radius'),
      { aux: [0], frag: `void main(){ vec4 o = texture(u_orig, v_uv); vec4 g = T(v_uv) * p_intensity + texture(u_aux, v_uv);
  vec4 base = p_only > .5 ? vec4(0.) : o; fragColor = vec4(base.rgb + g.rgb, min(1., max(base.a, g.a))); }` },
    ],
  },
  {
    id: 'electric_edges', name: 'Electric Edges', cat: S,
    params: [COL('color', 'Color', '#9ff4ff'), PX('width', 'Edge width', 6, 1, 100), F('intensity', 'Intensity', 2, 0, 10), PX('scale', 'Crackle size', 30, 2, 500),
      F('speed', 'Speed', 3, 0, 30, { step: 0.1 }), PX('jitter', 'Jitter', 6, 0, 200), SEED()],
    frag: `void main(){
  vec4 c = T(v_uv); vec2 P = toPx(v_uv); float t = floor(u_time * p_speed * 4.) * .37 + u_time * p_speed * .2 + p_seed;
  vec2 n = vec2(fbm(P / p_scale + vec2(t, 0.), 3.), fbm(P / p_scale + vec2(3.7, -t), 3.)) - .5; vec2 uv = v_uv + n * 2. * p_jitter / u_res;
  float m = 0.; for (int k = 0; k < 8; k++) { float a = float(k) / 8. * TAU; m += TB(uv + vec2(cos(a), sin(a)) * p_width / u_res).a; } m = m / 8.;
  float line = exp(-pow((m - .5) * 5., 2.)) * step(.02, m) * step(m, .98) + exp(-pow((m - .5) * 2.2, 2.)) * .25;
  vec3 g = p_color.rgb * line * p_intensity; fragColor = vec4(c.rgb + g, min(1., max(c.a, clamp(luma(g), 0., 1.))));
}`,
  },
  {
    id: 'glow_scan', name: 'Glow Scan', cat: S,
    params: [PCT('position', 'Position', 50, -20, 120), F('speed', 'Auto speed (scans / s)', 0, 0, 10, { step: 0.05 }), ANG('angle', 'Angle', 30), PCT('width', 'Width', 12, 1, 100),
      COL('color', 'Color', '#ffffff'), F('intensity', 'Intensity', 1.2, 0, 10)],
    frag: `void main(){
  vec4 c = T(v_uv); vec2 s = U2L(v_uv) - .5; vec2 d = vec2(cos(radians(p_angle)), -sin(radians(p_angle))); float x = dot(s, d) / (abs(d.x) + abs(d.y)) * 2.;
  float pos = p_speed > 0. ? fract(u_time * p_speed) * 1.4 - .2 : p_position / 100.; float m = exp(-pow((x * .5 + .5 - pos) / max(p_width / 100., .005), 2.));
  fragColor = vec4(c.rgb + p_color.rgb * m * p_intensity * c.a, c.a);
}`,
  },
  {
    id: 'halftone_lines', name: 'Halftone Lines', cat: S,
    params: [PX('spacing', 'Line spacing', 10, 2, 200), ANG('angle', 'Angle', 45), SEL('mode', 'Style', ['Dark lines on white', 'Color lines on black', 'Color lines on white']), PCT('soft', 'Softness', 20)],
    frag: `void main(){
  float s = max(p_spacing, 2.); vec2 P = v_uv * u_res; float an = radians(p_angle); vec2 q = rot2(P, an);
  float row = (floor(q.y / s) + .5) * s; vec4 c = unpre(TB(clamp(rot2(vec2(q.x, row), -an) / u_res, 0., 1.))); float l = luma(c.rgb);
  float d = abs(q.y - row) / s; float aa = max(1. / s, p_soft / 200.); int m = int(p_mode + .5); vec3 col;
  if (m == 0) { float w = (1. - l) * .5; col = vec3(smoothstep(w - aa, w + aa, d)); }
  else { float w = l * .5; float k = 1. - smoothstep(w - aa, w + aa, d); col = m == 1 ? c.rgb * k : mix(vec3(1.), c.rgb, k); }
  fragColor = pre(vec4(col, T(v_uv).a));
}`,
  },
  {
    id: 'roughen_edges', name: 'Roughen Edges', cat: S,
    params: [PX('border', 'Border', 12, 0, 300), PX('scale', 'Roughness size', 40, 2, 1000), INT('complexity', 'Complexity', 3, 1, 8), PCT('sharp', 'Edge sharpness', 70), F('evolution', 'Evolution speed', 0, 0, 10, { step: 0.05 }), SEED()],
    frag: `void main(){
  vec2 P = toPx(v_uv) / max(p_scale, 1.) + p_seed * 5.1; float t = u_time * p_evolution;
  vec2 n = vec2(fbm(P + t, p_complexity), fbm(P + 5.3 - t, p_complexity)) - .5; vec4 c = TB(v_uv + n * 2. * p_border / u_res);
  float sh = mix(.5, .02, p_sharp / 100.); float a = smoothstep(.5 - sh, .5 + sh, c.a); vec3 u = c.a > 0. ? c.rgb / c.a : vec3(0.);
  fragColor = pre(vec4(u, a));
}`,
  },
  {
    id: 'smooth_bevel', name: 'Smooth Bevel', cat: S,
    params: [PX('width', 'Bevel size', 20, 1, 300), ANG('light', 'Light angle', 135), F('depth', 'Depth', 3, 0, 20), PCT('highlight', 'Highlight', 70), PCT('shadow', 'Shadow', 60),
      COL('hcol', 'Highlight color', '#ffffff'), COL('scol', 'Shadow color', '#000000')],
    passes: [
      { frag: 'void main(){ fragColor = vec4(texture(u_orig, v_uv).a); }' },
      ...BLUR('p_width * .6', 'TB'),
      { frag: `void main(){
  vec4 o = texture(u_orig, v_uv); if (o.a <= 0.) { fragColor = o; return; }
  vec2 e = 1. / u_res; float gx = T(v_uv + vec2(e.x, 0.)).a - T(v_uv - vec2(e.x, 0.)).a; float gy = T(v_uv + vec2(0., e.y)).a - T(v_uv - vec2(0., e.y)).a;
  vec2 L = vec2(cos(radians(p_light)), sin(radians(p_light))); float sd = dot(vec2(gx, gy), L) * p_depth * p_width * .5;
  vec3 u = o.rgb / o.a; u = mix(u, p_hcol.rgb, clamp(sd, 0., 1.) * p_highlight / 100.); u = mix(u, p_scol.rgb, clamp(-sd, 0., 1.) * p_shadow / 100.);
  fragColor = pre(vec4(u, o.a)); }` },
    ],
  },
  {
    id: 'smooth_edges', name: 'Smooth Edges', cat: S,
    params: [PX('radius', 'Smoothness', 10, 0, 200), PCT('threshold', 'Threshold', 50, 1, 99)],
    passes: [
      ...BLUR('p_radius'),
      { frag: `void main(){ vec4 b = T(v_uv); if (p_radius < .5) { fragColor = texture(u_orig, v_uv); return; }
  float a = smoothstep(p_threshold / 100. - .06, p_threshold / 100. + .06, b.a); fragColor = pre(vec4(b.a > 1e-4 ? b.rgb / b.a : vec3(0.), a)); }` },
    ],
  },
  {
    id: 'stroke_color', name: 'Stroke Color', cat: S,
    params: [COL('c1', 'Color', '#ffffff'), COL('c2', 'Gradient end color', '#ffffff'), PX('width', 'Width (non-shape layers)', 6, 0, 200), SEL('side', 'Position (non-shape layers)', ['Outside', 'Inside']), PCT('opacity', 'Opacity', 100), BOOL('only', 'Stroke only', false)],
    shape: (P, sh) => ({ ...sh, strokeGrad: [toHex(P.c1), toHex(P.c2)], strokeOpacity: P.opacity / 100, fillOn: P.only ? false : sh.fillOn }),
    frag: `void main(){
  vec4 c = T(v_uv); float w = p_width; float mx = c.a; float mn = c.a;
  if (w > 0.) for (int i = 0; i < 32; i++) { float an = float(i) / 32. * TAU; vec2 d = vec2(cos(an), sin(an)) * w / u_res;
    float a1 = TB(v_uv + d).a; float a2 = TB(v_uv + d * .5).a; mx = max(mx, max(a1, a2)); mn = min(mn, min(a1, a2)); }
  float m = p_side < .5 ? mx * (1. - c.a) : (1. - mn) * c.a; vec2 s = U2L(v_uv);
  vec4 st = vec4(mix(p_c1.rgb, p_c2.rgb, clamp(s.x, 0., 1.)), 1.) * m * p_opacity / 100.;
  if (p_only > .5) { fragColor = st; return; }
  fragColor = p_side < .5 ? c + st * (1. - c.a) : vec4(mix(c.rgb, st.rgb / max(st.a, 1e-4) * c.a, st.a), c.a);
}`,
  },
  {
    id: 'stroke_taper', name: 'Stroke Taper', cat: S, only: 'shape',
    params: [PCT('startW', 'Start width', 0, 0, 100), PCT('endW', 'End width', 0, 0, 100), PCT('startLen', 'Start taper length', 35), PCT('endLen', 'End taper length', 35), PCT('offset', 'Offset', 0, -100, 100)],
    shape: (P, sh) => ({ ...sh, taper: { startW: P.startW, endW: P.endW, startLen: P.startLen, endLen: P.endLen, offset: P.offset } }),
  },
];
export { hexToRgba, GBLUR, H, V };
