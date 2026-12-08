// Generate category (Checker, Grid, Stripes and Lens Flare come from legacy.js).
import { F, INT, PX, PCT, ANG, COL, PT, BOOL, SEL, SEED, GEN, GEN_PARAMS } from './core.js';

const G = 'Generate';
const EVO = (d = 0.3) => F('evolution', 'Evolution speed', d, 0, 10, { step: 0.05 });

export const GENERATE_FX = [
  {
    id: 'block_noise', name: 'Block Noise', cat: G,
    params: [PX('size', 'Block size', 60, 2, 1000), PCT('color', 'Colorfulness', 100), F('speed', 'Changes per second', 4, 0, 60), PCT('pastel', 'Pastel', 40), SEED(), ...GEN_PARAMS()],
    frag: GEN(`vec2 b = floor(toPx(v_uv) / max(p_size, 1.)); float tt = floor(u_time * p_speed) + p_seed * 7.;
  vec3 r = vec3(hash(b + tt), hash(b + tt + 3.1), hash(b + tt + 7.7)); vec3 c = mix(vec3(r.x), r, p_color / 100.); g = vec4(mix(c, c * .5 + .5, p_pastel / 100.), 1.);`),
  },
  {
    id: 'clouds', name: 'Clouds', cat: G,
    params: [PX('scale', 'Scale', 400, 10, 5000), INT('complexity', 'Detail', 6, 1, 8), PCT('density', 'Coverage', 55), PCT('soft', 'Softness', 30, 1, 100), COL('c1', 'Cloud color', '#ffffff'), COL('c2', 'Sky color', '#6aa8ff'),
      BOOL('sky', 'Draw sky', false), EVO(0.15), F('drift', 'Drift speed', 20, -500, 500), SEED(), ...GEN_PARAMS()],
    frag: GEN(`vec2 p = (toPx(v_uv) + vec2(u_time * p_drift * u_pxs, 0.)) / max(p_scale, 1.) + p_seed * 9.1; float t = u_time * p_evolution;
  float n = fbm(p + vec2(t * .3, -t * .2), p_complexity); float d = 1. - p_density / 100.; float k = smoothstep(d - p_soft / 200., d + p_soft / 200., n);
  g = p_sky > .5 ? vec4(mix(p_c2.rgb, p_c1.rgb, k), 1.) : vec4(p_c1.rgb, k);`),
  },
  {
    id: 'contour_strips', name: 'Contour Strips', cat: G,
    params: [PX('scale', 'Scale', 400, 10, 5000), INT('bands', 'Bands', 12, 2, 60), PCT('width', 'Line width', 35, 1, 100), COL('c1', 'Line color', '#2aa7ff'), COL('c2', 'Background', '#0c2a66'),
      INT('complexity', 'Complexity', 3, 1, 8), EVO(0.2), SEED(), ...GEN_PARAMS()],
    frag: GEN(`vec2 p = toPx(v_uv) / max(p_scale, 1.) + p_seed * 3.7; float n = fbm(p + u_time * p_evolution * .2, p_complexity) * p_bands;
  float f = abs(fract(n) - .5) * 2.; float w = fwidth(n) * 1.5; float k = 1. - smoothstep(p_width / 100. - w, p_width / 100. + w, f);
  g = vec4(mix(p_c2.rgb, p_c1.rgb, k), 1.);`),
  },
  {
    id: 'dots', name: 'Dots', cat: G,
    params: [PX('spacing', 'Spacing', 60, 4, 1000), PCT('size', 'Dot size', 45, 1, 100), PCT('random', 'Random size', 40), COL('c1', 'Dot color', '#d9e6ff'), COL('c2', 'Background', '#2f7cff'),
      BOOL('stagger', 'Staggered rows', true), BOOL('bg', 'Draw background', true), SEED(), ...GEN_PARAMS()],
    frag: GEN(`float S = max(p_spacing, 1.); vec2 P = toPx(v_uv) / S; float row = floor(P.y); if (p_stagger > .5) P.x += mod(row, 2.) * .5;
  vec2 id = floor(P); vec2 q = fract(P) - .5; float r = p_size / 200. * mix(1., hash(id + p_seed), p_random / 100.); float aa = 1.2 / S;
  float k = 1. - smoothstep(r - aa, r + aa, length(q)); g = p_bg > .5 ? vec4(mix(p_c2.rgb, p_c1.rgb, k), 1.) : vec4(p_c1.rgb, k);`),
  },
  {
    id: 'energy_beam', name: 'Energy Beam', cat: G,
    params: [PT('a', 'Start', [-500, 0]), PT('b', 'End', [500, 0]), COL('color', 'Color', '#7a5cff'), COL('core', 'Core color', '#ffffff'), PX('width', 'Width', 6, 0.5, 200, { step: 0.5 }),
      PX('glow', 'Glow', 40, 0, 600), PX('wobble', 'Wobble', 6, 0, 300), F('speed', 'Speed', 2, 0, 30, { step: 0.1 }), SEED()],
    frag: `void main(){
  vec4 c = T(v_uv); vec2 P = v_uv * u_res; vec2 A = p_a * u_res; vec2 B = p_b * u_res; vec2 ab = B - A; float L = max(length(ab), 1.);
  float t = clamp(dot(P - A, ab) / (L * L), 0., 1.); vec2 n = vec2(-ab.y, ab.x) / L;
  float w = (noise1(t * L / 60. + u_time * p_speed * 3. + p_seed) * .7 + noise1(t * L / 17. - u_time * p_speed * 5.) * .3) * p_wobble * sin(t * PI);
  float d = abs(dot(P - A - ab * t, n) - w) + length(P - A - ab * t - n * dot(P - A - ab * t, n)) ;
  float core = 1. - smoothstep(p_width * .5 - .8, p_width * .5 + .8, d); float glow = exp(-d / max(p_glow * .35, .5)) * step(.001, p_glow);
  vec3 col = p_core.rgb * core + p_color.rgb * glow * 1.4; float a = clamp(max(core, glow), 0., 1.);
  fragColor = vec4(c.rgb * (1. - a) + col * a, a + c.a * (1. - a));
}`,
  },
  {
    id: 'fractal_ridges', name: 'Fractal Ridges', cat: G,
    params: [PX('scale', 'Scale', 300, 5, 5000), INT('complexity', 'Complexity', 5, 1, 8), F('contrast', 'Contrast', 1.4, 0.2, 5), COL('c1', 'Ridge color', '#ffffff'), COL('c2', 'Background', '#000000'), EVO(0.2), SEED(), ...GEN_PARAMS()],
    frag: GEN(`vec2 p = toPx(v_uv) / max(p_scale, 1.) + p_seed * 4.3; float n = ridged(p + u_time * p_evolution * .3, p_complexity);
  n = clamp(pow(n, p_contrast), 0., 1.); g = vec4(mix(p_c2.rgb, p_c1.rgb, n), 1.);`),
  },
  {
    id: 'grunge', name: 'Grunge', cat: G,
    params: [PCT('amount', 'Amount', 60), PX('scale', 'Scale', 250, 5, 4000), COL('color', 'Dirt color', '#2a1f14'), PCT('spots', 'Spots', 40), PCT('scratches', 'Scratches', 30), SEED()],
    frag: `void main(){
  vec4 c = unpre(T(v_uv)); if (c.a <= 0.) { fragColor = vec4(0.); return; } vec2 p = toPx(v_uv) / max(p_scale, 1.) + p_seed * 6.1;
  float n = fbm(p, 6.); float sp = smoothstep(.62, .75, fbm(p * 3.1 + 2., 4.)) * p_spots / 100.;
  vec2 q = rot2(p * vec2(1., 18.), .3); float sc = smoothstep(.8, .95, vnoise(q * 2.)) * smoothstep(.4, .7, vnoise(p * .7)) * p_scratches / 100.;
  float k = clamp((smoothstep(.35, .8, n) * .7 + sp + sc) * p_amount / 100., 0., 1.);
  fragColor = pre(vec4(mix(c.rgb, c.rgb * p_color.rgb * 1.3 + p_color.rgb * .2, k), c.a));
}`,
  },
  {
    id: 'hexagon_array', name: 'Hexagon Array', cat: G,
    params: [PX('size', 'Hexagon size', 80, 4, 2000), PCT('gap', 'Gap', 12, 0, 90), COL('c1', 'Hexagon color', '#3b6cff'), COL('c2', 'Gap color', '#a9c3ff'), PCT('random', 'Random shade', 0), SEED(), ...GEN_PARAMS()],
    frag: GEN(`vec2 s = vec2(1., 1.7320508); vec2 p = toPx(v_uv) / max(p_size, 1.); vec4 hc = floor(vec4(p, p - vec2(.5, 1.)) / s.xyxy) + .5;
  vec4 h = vec4(p - hc.xy * s, p - (hc.zw + .5) * s); vec4 r = dot(h.xy, h.xy) < dot(h.zw, h.zw) ? vec4(h.xy, hc.xy) : vec4(h.zw, hc.zw + .5);
  vec2 ah = abs(r.xy); float d = max(dot(ah, vec2(.5, .8660254)), ah.x); float lim = .5 * (1. - p_gap / 100.); float aa = 1.5 / max(p_size, 1.);
  float k = 1. - smoothstep(lim - aa, lim + aa, d); vec3 hcol = p_c1.rgb * mix(1., .6 + .8 * hash(r.zw + p_seed), p_random / 100.);
  g = vec4(mix(p_c2.rgb, hcol, k), 1.);`),
  },
  {
    id: 'iridescence', name: 'Iridescence', cat: G,
    params: [PX('scale', 'Scale', 600, 10, 5000), F('speed', 'Speed', 0.3, 0, 5, { step: 0.05 }), PCT('saturation', 'Saturation', 45), PCT('brightness', 'Brightness', 95), F('bands', 'Bands', 1.5, 0.2, 8), SEED(), ...GEN_PARAMS()],
    frag: GEN(`vec2 p = toPx(v_uv) / max(p_scale, 1.) + p_seed; float t = u_time * p_speed; float n = fbm(p + vec2(t * .4, t * .2), 4.) * p_bands + length(p) * .2 + t * .1;
  vec3 c = .5 + .5 * cos(TAU * (n + vec3(0., .33, .67))); g = vec4(mix(vec3(1.), c, p_saturation / 100.) * p_brightness / 100., 1.);`),
  },
  {
    id: 'lightning', name: 'Lightning', cat: G,
    params: [PT('a', 'Start', [-400, -400]), PT('b', 'End', [400, 400]), COL('color', 'Color', '#8fd3ff'), PX('width', 'Width', 3, 0.5, 60, { step: 0.5 }), PX('glow', 'Glow', 30, 0, 400),
      PCT('jag', 'Jaggedness', 50), INT('branches', 'Branches', 3, 0, 6), F('rate', 'Strikes per second', 8, 0, 60), SEED()],
    frag: `float BOLT(vec2 P, vec2 A, vec2 B, float seed, float jag){
  vec2 ab = B - A; float L = max(length(ab), 1.); vec2 n = vec2(-ab.y, ab.x) / L; float t = clamp(dot(P - A, ab) / (L * L), 0., 1.);
  float off = (fbm(vec2(t * 6., seed), 5.) - .5) * 2. * L * .18 * jag * sin(t * PI);
  vec2 Q = A + ab * t + n * off; return length(P - Q);
}
void main(){
  vec4 c = T(v_uv); vec2 P = v_uv * u_res; vec2 A = p_a * u_res; vec2 B = p_b * u_res; float sd = floor(u_time * p_rate) + p_seed * 13.;
  float d = BOLT(P, A, B, sd, p_jag / 100.);
  for (int i = 0; i < 6; i++) { if (float(i) >= p_branches) break; float fi = float(i);
    float t0 = .2 + hash1(sd + fi * 3.1) * .6; vec2 ab = B - A; vec2 S0 = A + ab * t0 + vec2(-ab.y, ab.x) / max(length(ab), 1.) * (fbm(vec2(t0 * 6., sd), 5.) - .5) * 2. * length(ab) * .18 * p_jag / 100. * sin(t0 * PI);
    vec2 E0 = S0 + rot2(ab, (hash1(sd + fi * 7.3) - .5) * 1.6) * (.15 + hash1(sd + fi) * .25);
    d = min(d, BOLT(P, S0, E0, sd + fi * 11., p_jag / 100.) + 1.2); }
  float core = 1. - smoothstep(p_width * .5 - .7, p_width * .5 + .7, d); float glow = exp(-d / max(p_glow * .3, .5)) * step(.001, p_glow);
  vec3 col = mix(p_color.rgb, vec3(1.), core * .8) * (core + glow * 1.3); float a = clamp(max(core, glow), 0., 1.);
  fragColor = vec4(c.rgb * (1. - a) + col * a, a + c.a * (1. - a));
}`,
  },
  {
    id: 'noise_generate', name: 'Noise', cat: G,
    params: [PX('grain', 'Grain size', 2, 1, 50, { step: 0.5 }), BOOL('color', 'Color noise', false), BOOL('animated', 'Animated', true), F('contrast', 'Contrast', 1, 0.1, 4), SEED(), ...GEN_PARAMS()],
    frag: GEN(`vec2 q = floor(toPx(v_uv) / max(p_grain, 1.)); float tt = p_animated > .5 ? floor(u_time * 30.) : 0.; float n = hash(q + tt * 1.37 + p_seed);
  vec3 c = p_color > .5 ? vec3(n, hash(q + tt * 2.1 + 3.3), hash(q + tt * 3.7 + 9.9)) : vec3(n); g = vec4(clamp((c - .5) * p_contrast + .5, 0., 1.), 1.);`),
  },
  {
    id: 'omino_diffusion', name: 'Omino Diffusion+', cat: G,
    params: [PX('amount', 'Diffusion', 60, 0, 800), PX('scale', 'Flow size', 200, 5, 3000), INT('steps', 'Steps', 10, 2, 24), PCT('chroma', 'Color split', 30, 0, 200), EVO(0.3), PCT('mixo', 'Keep original', 30), SEED()],
    frag: `vec2 FLOW(vec2 P, float t){ float a = fbm(P / max(p_scale, 1.) + vec2(t, -t * .7) + p_seed, 4.) * TAU * 2.; return vec2(cos(a), sin(a)); }
void main(){
  vec2 P = toPx(v_uv); float t = u_time * p_evolution; vec4 acc = vec4(0.); vec2 q = P; float stp = p_amount / p_steps;
  for (int i = 0; i < 24; i++) { if (float(i) >= p_steps) break; q += FLOW(q, t) * stp; vec2 uv = fromPx(q); float ch = p_chroma / 100. * float(i) / p_steps * .004;
    vec4 cr = TB(uv + ch); vec4 cg = TB(uv); vec4 cb = TB(uv - ch); acc += vec4(cr.r, cg.g, cb.b, max(cg.a, max(cr.a, cb.a))); }
  acc /= p_steps; fragColor = mix(acc, T(v_uv), p_mixo / 100.);
}`,
  },
  {
    id: 'radial_rays', name: 'Radial Rays', cat: G,
    params: [INT('count', 'Rays', 16, 2, 128), COL('c1', 'Color 1', '#ffffff'), COL('c2', 'Color 2', '#2f7cff'), PT('center', 'Center'), F('speed', 'Rotation (° / s)', 10, -720, 720), PCT('width', 'Ray width', 50, 1, 99), PCT('soft', 'Softness', 2), ...GEN_PARAMS()],
    frag: GEN(`vec2 a = ASP(); vec2 p = (v_uv - p_center) * a; float an = atan(p.y, p.x) / TAU + u_time * p_speed / 360.; float f = fract(an * p_count);
  float w = p_width / 100.; float s = max(p_soft / 100., fwidth(an * p_count)); float k = smoothstep(w - s, w + s, f) * (1. - smoothstep(1. - s, 1., f)) + (1. - smoothstep(0., s, f)) * 0.;
  g = vec4(mix(p_c1.rgb, p_c2.rgb, k), 1.);`),
  },
  {
    id: 'ribbon', name: 'Ribbon', cat: G,
    params: [COL('c1', 'Color 1', '#7b5cff'), COL('c2', 'Color 2', '#2ad1ff'), INT('count', 'Strands', 3, 1, 8), PX('width', 'Width', 18, 1, 400), PX('amp', 'Wave height', 160, 0, 2000),
      F('waves', 'Waves', 1.5, 0.1, 10), F('speed', 'Speed', 0.6, -10, 10, { step: 0.05 }), PX('glow', 'Glow', 30, 0, 400), ANG('angle', 'Angle', -10)],
    frag: `void main(){
  vec4 c = T(v_uv); vec2 P = rot2(toPx(v_uv), radians(p_angle)); float W = max(u_res.x, u_res.y); vec3 col = vec3(0.); float a = 0.;
  for (int i = 0; i < 8; i++) { if (float(i) >= p_count) break; float fi = float(i);
    float y = sin(P.x / W * TAU * p_waves + u_time * p_speed * TAU + fi * .9) * p_amp * (1. - fi * .12) + fi * p_width * .8;
    float d = abs(P.y - y); float core = 1. - smoothstep(p_width * .5 - 1., p_width * .5 + 1., d); float gl = exp(-d / max(p_glow * .4, .5)) * step(.001, p_glow) * .6;
    vec3 rc = mix(p_c1.rgb, p_c2.rgb, fi / max(p_count - 1., 1.) * .8 + .1 * sin(P.x / W * 6. + u_time));
    float k = max(core, gl); col = col * (1. - k) + rc * k * (core + gl * .8); a = max(a, k); }
  fragColor = vec4(c.rgb * (1. - a) + col, clamp(a + c.a * (1. - a), 0., 1.));
}`,
  },
  {
    id: 'simple_starfield', name: 'Simple Starfield', cat: G,
    params: [PX('spacing', 'Star spacing', 40, 4, 400), PCT('density', 'Density', 30), PX('size', 'Star size', 2, 0.5, 20, { step: 0.5 }), F('twinkle', 'Twinkle speed', 1, 0, 10), COL('color', 'Color', '#ffffff'), BOOL('bg', 'Black background', true), SEED(), ...GEN_PARAMS()],
    frag: GEN(`vec2 P = toPx(v_uv) / max(p_spacing, 1.); vec2 id = floor(P); vec2 q = fract(P) - .5; float r = hash(id + p_seed);
  float on = step(1. - p_density / 100., r); vec2 o = (hash2(id + 3.1 + p_seed) - .5) * .6; float d = length(q - o) * p_spacing;
  float tw = .6 + .4 * sin(u_time * p_twinkle * (2. + r * 3.) + r * 40.); float k = on * (1. - smoothstep(0., p_size * (.5 + r), d)) * tw;
  g = p_bg > .5 ? vec4(p_color.rgb * k, 1.) : vec4(p_color.rgb, k);`),
  },
  {
    id: 'star_glow', name: 'Star', cat: G,
    params: [PT('center', 'Center'), PX('size', 'Size', 250, 2, 4000), INT('rays', 'Rays', 4, 2, 16), F('sharp', 'Sharpness', 8, 1, 60), COL('color', 'Color', '#9fe8ff'), F('intensity', 'Intensity', 1.5, 0, 10), F('spin', 'Spin (° / s)', 0, -720, 720)],
    frag: `void main(){
  vec4 c = T(v_uv); vec2 p = (v_uv - p_center) * u_res / max(p_size, 1.); float r = length(p); float an = atan(p.y, p.x) + radians(u_time * p_spin);
  float rays = pow(abs(cos(an * p_rays * .5)), p_sharp) * exp(-r * 2.5) + pow(abs(cos(an * p_rays * .5 + PI / p_rays)), p_sharp * 2.) * exp(-r * 5.) * .4;
  float core = exp(-r * 18.) * 2. + exp(-r * 6.) * .4; vec3 f = (p_color.rgb * (rays + core * .6) + vec3(core * .4)) * p_intensity;
  fragColor = vec4(c.rgb + f, max(c.a, clamp(luma(f), 0., 1.)));
}`,
  },
  {
    id: 'starfield', name: 'Starfield', cat: G,
    params: [F('speed', 'Speed', 1, -10, 10, { step: 0.05 }), PCT('density', 'Density', 50), PX('size', 'Star size', 2, 0.5, 20, { step: 0.5 }), PT('center', 'Center'), COL('color', 'Color', '#ffffff'), BOOL('streaks', 'Warp streaks', false), BOOL('bg', 'Black background', true), SEED(), ...GEN_PARAMS()],
    frag: GEN(`vec2 a = ASP(); vec2 p = (v_uv - p_center) * a; float acc = 0.;
  for (int l = 0; l < 6; l++) { float fl = float(l); float z = fract(fl / 6. + u_time * p_speed * .1); float sc = mix(18., .6, z); float fade = smoothstep(0., .3, z) * smoothstep(1., .85, z);
    vec2 q = p * sc + fl * 7.3 + p_seed; vec2 id = floor(q); vec2 f = fract(q) - .5; float r = hash(id + fl);
    if (r > 1. - p_density / 100.) { vec2 o = (hash2(id + 9.1) - .5) * .7; vec2 d = f - o; float s = p_size * u_pxs / u_res.y * sc * 4.;
      if (p_streaks > .5) { vec2 dir = normalize(p + 1e-4); float along = dot(d, dir); float perp = length(d - dir * along); acc += fade * (1. - smoothstep(0., s, perp)) * (1. - smoothstep(0., .25 * z + s, abs(along + .1 * z))); }
      else acc += fade * (1. - smoothstep(0., s * (.6 + z), length(d))); } }
  acc = clamp(acc, 0., 1.); g = p_bg > .5 ? vec4(p_color.rgb * acc, 1.) : vec4(p_color.rgb, acc);`),
  },
  {
    id: 'turbulence', name: 'Turbulence', cat: G,
    params: [PX('scale', 'Scale', 300, 5, 5000), INT('complexity', 'Complexity', 6, 1, 8), F('contrast', 'Contrast', 1.2, 0.1, 5), F('brightness', 'Brightness', 0, -1, 1), COL('c1', 'Light color', '#ffffff'), COL('c2', 'Dark color', '#000000'), EVO(0.3), SEED(), ...GEN_PARAMS()],
    frag: GEN(`vec2 p = toPx(v_uv) / max(p_scale, 1.) + p_seed * 2.9; float t = u_time * p_evolution; float n = turb(p + vec2(t * .5, -t * .3), p_complexity);
  n = clamp((n - .35) * p_contrast * 2. + .5 + p_brightness, 0., 1.); g = vec4(mix(p_c2.rgb, p_c1.rgb, n), 1.);`),
  },
  {
    id: 'voronoi_cells', name: 'Voronoi Cells', cat: G,
    params: [PX('size', 'Cell size', 120, 4, 3000), SEL('mode', 'Style', ['Gray cells', 'Colorful cells', 'Distance', 'Edges']), PX('edge', 'Edge width', 0, 0, 100), COL('ecol', 'Edge color', '#000000'), EVO(0.2), SEED(), ...GEN_PARAMS()],
    frag: GEN(`vec2 p = toPx(v_uv) / max(p_size, 1.) + p_seed * 3.3 + vec2(sin(u_time * p_evolution), cos(u_time * p_evolution * .7)) * .3;
  vec3 v = voro(p); int m = int(p_mode + .5); vec3 c;
  if (m == 0) c = vec3(v.z); else if (m == 1) c = hsv2rgb(vec3(v.z, .6, .95)); else if (m == 2) c = vec3(clamp(v.x, 0., 1.)); else c = vec3(1. - smoothstep(0., .1, v.y - v.x));
  float e = p_edge > 0. ? 1. - smoothstep(0., p_edge / max(p_size, 1.), v.y - v.x) : 0.; g = vec4(mix(c, p_ecol.rgb, e), 1.);`),
  },
];
