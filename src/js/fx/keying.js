// Keying & Matte category (Chroma Key and Luma Key come from legacy.js).
import { F, PX, PCT, ANG, COL, PT, BOOL, SEL, SEED, GBLUR, H, V, BLUR, ALPHA } from './core.js';

const K = 'Keying & Matte';
const CBCR = 'vec2 CbCr(vec3 c){ return vec2(dot(c, vec3(-.1687, -.3313, .5)), dot(c, vec3(.5, -.4187, -.0813))); }';

export const KEYING_FX = [
  {
    id: 'advanced_chroma_key', name: 'Advanced Chroma Key', cat: K,
    params: [COL('key', 'Key color', '#00d639'), PCT('tolerance', 'Tolerance', 28), PCT('softness', 'Edge softness', 12), PCT('lumaW', 'Brightness weight', 20),
      PCT('spill', 'Spill suppression', 70), PCT('shrink', 'Matte gamma', 100, 25, 400), BOOL('matte', 'Show matte', false)],
    frag: `${CBCR}
void main(){
  vec4 c = unpre(T(v_uv)); vec3 col = c.rgb; vec2 a = CbCr(col); vec2 b = CbCr(p_key.rgb);
  float d = length(vec3(a - b, (luma(col) - luma(p_key.rgb)) * p_lumaW / 100.)); float tol = p_tolerance / 100. * .5; float soft = max(p_softness / 100. * .5, 1e-4);
  float m = pow(smoothstep(tol, tol + soft, d), p_shrink / 100.);
  vec3 kd = p_key.rgb - vec3(luma(p_key.rgb)); float kl = length(kd);
  if (kl > 1e-4 && p_spill > 0.) { kd /= kl; float sp = max(0., dot(col - vec3(luma(col)), kd)); col -= kd * sp * p_spill / 100. * (1. - m * .3); }
  if (p_matte > .5) { fragColor = vec4(vec3(m * c.a), 1.); return; }
  fragColor = pre(vec4(clamp(col, 0., 1.), c.a * m));
}`,
  },
  {
    id: 'key_spill_cleaner', name: 'Key Spill Cleaner', cat: K,
    params: [COL('key', 'Spill color', '#00d639'), PCT('amount', 'Amount', 80), PCT('range', 'Range', 50), SEL('replace', 'Replace with', ['Gray', 'Complementary', 'Skin tone'])],
    frag: `void main(){
  vec4 c = unpre(T(v_uv)); if (c.a <= 0.) { fragColor = vec4(0.); return; } vec3 col = c.rgb; vec3 kd = p_key.rgb - vec3(luma(p_key.rgb)); float kl = length(kd);
  if (kl > 1e-4) { kd /= kl; float sp = clamp(dot(col - vec3(luma(col)), kd) / max(p_range / 100. * .5, 1e-3), 0., 1.);
    vec3 rep = p_replace < .5 ? vec3(luma(col)) : p_replace < 1.5 ? col - kd * kl * .5 : mix(vec3(luma(col)), vec3(.9, .7, .6) * luma(col) * 1.3, .5);
    col = mix(col, rep, sp * p_amount / 100.); }
  fragColor = pre(vec4(clamp(col, 0., 1.), c.a));
}`,
  },
  {
    // Fades in patch by patch, like animating a luma key, but the order comes from noise, so flat colours work too.
    id: 'random_fade', name: 'Random Fade', cat: K, hint: 'Key Progress from 0 to 100 to fade the layer in, or 100 to 0 to fade it out.',
    params: [PCT('progress', 'Progress', 50), PCT('size', 'Patch size', 12, 2, 100), PCT('soft', 'Softness', 15), PCT('detail', 'Follow picture', 40), SEED()],
    passes: [
      ...BLUR('min(LPX().x, LPX().y) * .05'),
      // Follow picture: spots brighter than their surroundings come first. Only the difference counts, so a flat or an
      // evenly bright picture still fades at the same pace.
      { frag: `void main(){
  vec4 c = texture(u_orig, v_uv); vec2 lp = LPX(); vec2 q = (U2L(v_uv) - .5) * lp / (min(lp.x, lp.y) * p_size / 100.) + p_seed * vec2(37.7, 91.3) + 400.;
  q += (vec2(vnoise(q * .7 + 9.2), vnoise(q * .7 + 53.8)) - .5) * 1.6;
  float n = 1. / (1. + exp(-(fbm(q, 4.) - .494) * 14.)); // noise gathers around .5: spread it out so equal steps uncover equal areas
  n = clamp(n - (luma(unpre(c).rgb) - luma(unpre(T(v_uv)).rgb)) * p_detail / 100. * 1.5, 0., 1.);
  float f = max(p_soft / 100., .004); float t = p_progress / 100. * (1. + f);
  fragColor = c * smoothstep(n, n + f, t);
}` },
    ],
  },
  {
    id: 'luma_stamper', name: 'Luma Stamper', cat: K,
    params: [SEL('mode', 'Mode', ['Stamp background through brightness', 'Cut layer by background brightness']), PCT('threshold', 'Threshold', 50), PCT('soft', 'Softness', 20), BOOL('invert', 'Invert', false)],
    frag: `void main(){
  vec4 c = T(v_uv); vec4 bg = BG(v_uv); float th = p_threshold / 100.; float s = max(p_soft / 100., 1e-3);
  if (p_mode < .5) { float l = luma(unpre(c).rgb) * c.a; float m = smoothstep(th - s * .5, th + s * .5, l); if (p_invert > .5) m = (1. - m) * c.a; fragColor = bg * m; return; }
  float l = luma(unpre(bg).rgb); float m = smoothstep(th - s * .5, th + s * .5, l); if (p_invert > .5) m = 1. - m; fragColor = c * m;
}`,
  },
  {
    id: 'matte_choker', name: 'Matte Choker', cat: K,
    params: [PX('choke', 'Choke (+) / spread (−)', 4, -100, 100), PX('soft', 'Softness', 2, 0, 100, { step: 0.5 })],
    passes: [
      { frag: `void main(){
  vec4 c = texture(u_orig, v_uv); float r = abs(p_choke); float m = c.a;
  if (r >= .5) for (int i = 0; i < 24; i++) { float an = float(i) / 24. * TAU; for (int k = 1; k <= 3; k++) { float a2 = TB(v_uv + vec2(cos(an), sin(an)) * r * float(k) / 3. / u_res).a; m = p_choke > 0. ? min(m, a2) : max(m, a2); } }
  fragColor = vec4(m); }` },
      ...BLUR('p_soft', 'TB'),
      { frag: 'void main(){ vec4 o = texture(u_orig, v_uv); float a = T(v_uv).a; vec3 u = o.a > 0. ? o.rgb / o.a : vec3(0.); if (o.a <= 0.) { vec4 n = vec4(0.); for (int i = 0; i < 8; i++) { float an = float(i) / 8. * TAU; n += texture(u_orig, v_uv + vec2(cos(an), sin(an)) * 3. / u_res); } u = n.a > 0. ? n.rgb / n.a : vec3(0.); } fragColor = pre(vec4(u, a)); }' },
    ],
  },
  {
    id: 'matte_fringe', name: 'Matte Fringe', cat: K,
    params: [PX('width', 'Fringe width', 4, 0, 100), PCT('amount', 'Color fix', 100), PCT('erode', 'Edge fade', 30)],
    frag: `void main(){
  vec4 c = T(v_uv); if (c.a <= 0.) { fragColor = vec4(0.); return; } vec3 u = c.rgb / c.a; float w = max(p_width, .5);
  vec4 acc = vec4(0.); float mn = c.a;
  for (int i = 0; i < 16; i++) { float an = float(i) / 16. * TAU; vec4 s = TB(v_uv + vec2(cos(an), sin(an)) * w / u_res); acc += s * s.a; mn = min(mn, s.a); }
  vec3 inner = acc.a > 0. ? acc.rgb / acc.a : u; float edge = 1. - mn; u = mix(u, inner, edge * p_amount / 100.);
  float a = c.a * (1. - edge * p_erode / 100.); fragColor = pre(vec4(u, a));
}`,
  },
  {
    id: 'radial_wipe', name: 'Radial Wipe', cat: K,
    params: [PCT('progress', 'Transition', 50), ANG('start', 'Start angle', 0), PT('center', 'Center'), ANG('feather', 'Feather', 10, 0, 180), SEL('dir', 'Direction', ['Clockwise', 'Counter-clockwise', 'Both ways'])],
    frag: ALPHA(`vec2 p = (v_uv - p_center) * u_res; float an = atan(p.x, p.y) - radians(p_start); float f = fract(an / TAU + 1.); int dr = int(p_dir + .5);
  if (dr == 1) f = 1. - f; if (dr == 2) f = abs(f - .5) * 2.; f = dr == 2 ? 1. - f : f;
  float pr = p_progress / 100.; float fe = max(p_feather / 360., 1e-3); a = smoothstep(pr - fe * .5, pr + fe * .5, f) ; if (pr <= 0.) a = 1.;`),
  },
  {
    id: 'solid_matte', name: 'Solid Matte', cat: K,
    params: [COL('color', 'Matte color', '#ffffff'), PCT('opacity', 'Opacity', 100), SEL('mode', 'Fill', ['Behind layer', 'Replace layer color'])],
    frag: `void main(){
  vec4 c = T(v_uv); vec4 m = vec4(p_color.rgb, 1.) * p_opacity / 100.;
  if (p_mode < .5) { fragColor = c + m * (1. - c.a); return; } fragColor = vec4(p_color.rgb, 1.) * c.a * p_opacity / 100. + c * (1. - p_opacity / 100.);
}`,
  },
  {
    id: 'matte_vignette', name: 'Vignette', cat: K,
    params: [PCT('size', 'Size', 70, 0, 200), PCT('feather', 'Feather', 40, 1, 200), PCT('roundness', 'Roundness', 60), BOOL('layerBox', 'Fit to layer', true)],
    frag: ALPHA(`vec2 s = p_layerBox > .5 ? U2L(v_uv) : v_uv; vec2 q = (s - .5) * 2.; vec2 lp = p_layerBox > .5 ? LPX() : u_res; q.x *= mix(1., lp.x / lp.y, p_roundness / 100.);
  float n = 8. - p_roundness / 100. * 6.; vec2 aq = abs(q) / vec2(mix(1., lp.x / lp.y, p_roundness / 100.), 1.); float d = pow(pow(aq.x, n) + pow(aq.y, n), 1. / n);
  a = 1. - smoothstep(p_size / 100., p_size / 100. + p_feather / 100., d);`),
  },
  {
    id: 'wipe', name: 'Wipe', cat: K,
    params: [PCT('progress', 'Transition', 50), ANG('angle', 'Angle', 0), PCT('feather', 'Feather', 5), BOOL('layerBox', 'Relative to layer', true)],
    frag: ALPHA(`vec2 s = p_layerBox > .5 ? U2L(v_uv) - .5 : v_uv - .5; vec2 d = vec2(cos(radians(p_angle)), -sin(radians(p_angle))); float x = dot(s, d) / (abs(d.x) + abs(d.y)) + .5;
  float pr = p_progress / 100.; float f = max(p_feather / 100., 1e-3); a = smoothstep(pr * (1. + f) - f, pr * (1. + f), x);`),
  },
];
