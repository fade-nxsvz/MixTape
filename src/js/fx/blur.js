// Blur category (new effects; Gaussian, Box, Directional, Spin, Zoom, Lens and Sharpen come from legacy.js).
import { F, INT, PX, PCT, ANG, COL, PT, BOOL, SEL, SEED, GBLUR, H, V, BLUR } from './core.js';

const B = 'Blur';
export const BLUR_FX = [
  {
    id: 'chromatic_zoom_blur', name: 'Chromatic Zoom Blur', cat: B,
    params: [PCT('strength', 'Strength', 15, 0, 100), PCT('chroma', 'Color separation', 50, 0, 200), PT('center', 'Center')],
    frag: `void main(){
  float s = p_strength / 100.; vec2 c = p_center; vec3 acc = vec3(0.); float aa = 0.;
  for (int i = 0; i < 48; i++) { float t = float(i) / 47.;
    float k = s * t; float d = s * p_chroma / 100. * .25;
    vec4 r = TB(c + (v_uv - c) * (1. - k - d)); vec4 g = TB(c + (v_uv - c) * (1. - k)); vec4 b = TB(c + (v_uv - c) * (1. - k + d));
    acc += vec3(r.r, g.g, b.b); aa += max(g.a, max(r.a, b.a)); }
  fragColor = vec4(acc / 48., aa / 48.);
}`,
  },
  {
    id: 'inner_blur', name: 'Inner Blur', cat: B,
    params: [PX('strength', 'Strength', 20, 0, 300)],
    passes: [
      ...BLUR('p_strength'),
      { frag: 'void main(){ vec4 b = T(v_uv); vec4 o = texture(u_orig, v_uv); fragColor = vec4(b.a > 1e-4 ? b.rgb / b.a * o.a : o.rgb, o.a); }' },
    ],
  },
  {
    id: 'linear_streaks', name: 'Linear Streaks', cat: B,
    params: [PX('length', 'Length', 200, 0, 2000), ANG('angle', 'Angle', 0), PCT('threshold', 'Threshold', 60), F('intensity', 'Intensity', 1.5, 0, 10), COL('color', 'Tint', '#ffffff')],
    frag: `float K(vec4 c){ vec3 u = c.a > 0. ? c.rgb / c.a : vec3(0.); return smoothstep(p_threshold / 100. - .1, p_threshold / 100. + .05, max(u.r, max(u.g, u.b))); }
void main(){
  vec4 o = T(v_uv); vec2 d = vec2(cos(radians(p_angle)), -sin(radians(p_angle))) / u_res; vec4 acc = vec4(0.); float ws = 0.;
  for (int i = -40; i <= 40; i++) { float x = float(i) / 40.; float w = pow(1. - abs(x), 2.); vec4 c = TB(v_uv + d * x * p_length); acc += c * K(c) * w; ws += w; }
  vec4 g = acc / ws * p_intensity * 3.; g.rgb *= p_color.rgb;
  fragColor = vec4(o.rgb + g.rgb, min(1., o.a + g.a));
}`,
  },
  {
    id: 'mask_blur', name: 'Mask Blur', cat: B,
    params: [PX('strength', 'Strength', 30, 0, 300), SEL('shape', 'Mask shape', ['Rectangle', 'Ellipse']), PT('center', 'Mask center'), PX('w', 'Mask width', 500, 0, 8000), PX('h', 'Mask height', 300, 0, 8000),
      PX('feather', 'Feather', 40, 0, 2000), BOOL('invert', 'Blur outside the mask', false)],
    passes: [
      ...BLUR('p_strength'),
      { frag: `void main(){
  vec4 o = texture(u_orig, v_uv); vec4 b = T(v_uv); vec2 p = (v_uv - p_center) * u_res; vec2 hs = vec2(p_w, p_h) * .5; float f = max(p_feather, 1.);
  float m;
  if (p_shape < .5) { vec2 q = abs(p) - hs; m = 1. - smoothstep(-f * .5, f * .5, max(q.x, q.y)); }
  else { float d = length(p / max(hs, vec2(1.))) - 1.; m = 1. - smoothstep(-f * .5 / max(hs.x, 1.), f * .5 / max(hs.x, 1.), d); }
  if (p_invert > .5) m = 1. - m;
  fragColor = mix(o, b, m);
}` },
    ],
  },
  {
    id: 'mosaic', name: 'Mosaic', cat: B,
    params: [PX('w', 'Block width', 24, 1, 1000), PX('h', 'Block height', 24, 1, 1000), BOOL('average', 'Average colors', true)],
    frag: `void main(){
  vec2 s = max(vec2(p_w, p_h), vec2(1.)); vec2 P = toPx(v_uv); vec2 c0 = floor(P / s) * s;
  if (p_average < .5) { fragColor = TB(fromPx(c0 + s * .5)); return; }
  vec4 acc = vec4(0.);
  for (int j = 0; j < 4; j++) for (int i = 0; i < 4; i++) acc += TB(fromPx(c0 + s * (vec2(float(i), float(j)) + .5) / 4.));
  fragColor = acc / 16.;
}`,
  },
  {
    id: 'motion_blur', name: 'Motion Blur', cat: B, special: 'motion',
    params: [ANG('shutter', 'Shutter angle', 180, 0, 720), INT('samples', 'Samples', 12, 2, 48)],
  },
  {
    id: 'spin_streaks', name: 'Spin Streaks', cat: B,
    params: [ANG('angle', 'Streak angle', 40, 0, 360), PCT('threshold', 'Threshold', 40), F('intensity', 'Intensity', 1.5, 0, 10), PT('center', 'Center'), BOOL('only', 'Streaks only', false)],
    frag: `void main(){
  vec4 o = T(v_uv); vec2 a = ASP(); vec2 p = (v_uv - p_center) * a; vec4 acc = vec4(0.); float ws = 0.;
  for (int i = 0; i < 64; i++) { float t = float(i) / 63.; float w = 1. - t; vec4 c = TB(rot2(p, -radians(p_angle) * t) / a + p_center);
    vec3 u = c.a > 0. ? c.rgb / c.a : vec3(0.); float k = smoothstep(p_threshold / 100. - .1, p_threshold / 100. + .05, max(u.r, max(u.g, u.b)));
    acc += c * k * w; ws += w; }
  vec4 g = acc / ws * p_intensity * 2.;
  fragColor = p_only > .5 ? g : vec4(o.rgb + g.rgb, min(1., o.a + g.a));
}`,
  },
  {
    id: 'streak_strips', name: 'Streak Strips', cat: B,
    params: [PX('strip', 'Strip height', 12, 1, 400), PX('length', 'Max length', 300, 0, 4000), ANG('angle', 'Angle', 0), PCT('random', 'Randomness', 80), F('speed', 'Change speed', 0, 0, 30), SEED()],
    frag: `void main(){
  vec2 P = rot2(toPx(v_uv), radians(p_angle)); float row = floor(P.y / max(p_strip, 1.)); float tt = floor(u_time * p_speed);
  float L = p_length * mix(1., hash(vec2(row, tt + p_seed)), p_random / 100.); vec2 d = rot2(vec2(1., 0.), -radians(p_angle)) / u_res;
  vec4 acc = vec4(0.);
  for (int i = 0; i < 48; i++) { float x = float(i) / 47.; acc += TB(v_uv - d * x * L); }
  fragColor = acc / 48.;
}`,
  },
  {
    id: 'unsharp_mask', name: 'Unsharp Mask', cat: B,
    params: [PCT('amount', 'Amount', 100, 0, 500), PX('radius', 'Radius', 4, 0.5, 100, { step: 0.5 }), PCT('threshold', 'Threshold', 0, 0, 50)],
    passes: [
      ...BLUR('p_radius'),
      { frag: `void main(){ vec4 o = texture(u_orig, v_uv); vec4 b = T(v_uv); vec3 d = o.rgb - b.rgb;
  vec3 m = step(vec3(p_threshold / 100. * o.a), abs(d)); fragColor = vec4(clamp(o.rgb + d * m * p_amount / 100., 0., o.a), o.a); }` },
    ],
  },
  {
    id: 'warp_blur', name: 'Warp Blur', cat: B,
    params: [PX('strength', 'Strength', 30, 0, 500), PX('scale', 'Warp size', 250, 5, 4000), F('evolution', 'Evolution speed', 0.3, 0, 10, { step: 0.05 }), SEED()],
    frag: `void main(){
  vec2 q = toPx(v_uv) / max(p_scale, 1.) + p_seed * 9.7; float t = u_time * p_evolution;
  float an = fbm(q + vec2(t, -t * .5), 3.) * TAU * 2.; float s = fbm(q * 1.7 + 4.1 + t * .3, 2.);
  vec2 d = vec2(cos(an), sin(an)) * p_strength * s / u_res; vec4 acc = vec4(0.);
  for (int i = -24; i <= 24; i++) acc += TB(v_uv + d * float(i) / 24.);
  fragColor = acc / 49.;
}`,
  },
  {
    id: 'zoom_streaks', name: 'Zoom Streaks', cat: B,
    params: [PCT('length', 'Length', 30, 0, 100), PCT('threshold', 'Threshold', 50), F('intensity', 'Intensity', 1.5, 0, 10), PT('center', 'Center'), COL('color', 'Tint', '#ffffff'), BOOL('only', 'Streaks only', false)],
    frag: `void main(){
  vec4 o = T(v_uv); vec4 acc = vec4(0.); float ws = 0.;
  for (int i = 0; i < 64; i++) { float t = float(i) / 63.; float w = 1. - t; vec4 c = TB(p_center + (v_uv - p_center) * (1. - p_length / 100. * t));
    vec3 u = c.a > 0. ? c.rgb / c.a : vec3(0.); acc += c * smoothstep(p_threshold / 100. - .1, p_threshold / 100. + .05, max(u.r, max(u.g, u.b))) * w; ws += w; }
  vec4 g = acc / ws * p_intensity * 2.; g.rgb *= p_color.rgb;
  fragColor = p_only > .5 ? g : vec4(o.rgb + g.rgb, min(1., o.a + g.a));
}`,
  },
];
