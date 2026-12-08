// Glass Shatter: the layer breaks like a pane of glass. Shards are Voronoi cells over the layer's own box (so the
// pattern sticks to the layer), smaller near the impact point. Phase 0 is the still pane; as Phase rises a break
// travels out from the impact, cracks run ahead of it, and each shard bursts out, tumbles in 3D and falls along
// Angle until it has left the screen at Phase 100.
//
// Each pixel asks every broken shard "would you cover me?": it undoes that shard's motion to find where the pixel
// came from on the pane, and checks that point lies in that shard's cell. Unbroken shards are looked up directly.
import { F, INT, PX, PCT, ANG, COL, PT } from './core.js';

const SEC = (n) => ({ t: 'sec', n });

const FRAG = `
vec2 g_lp; float g_cs; vec2 g_I; float g_R; float g_k; float g_jag; vec2 g_so; float g_spread; float g_ph;
vec2 warpF(vec2 q){ vec2 d = q - g_I; float r = length(d); if (r < 1e-3) return g_I; return g_I + d / r * g_R * pow(r / g_R, g_k); }
vec2 warpB(vec2 w){ vec2 d = w - g_I; float r = length(d); if (r < 1e-3) return g_I; return g_I + d / r * g_R * pow(r / g_R, 1. / g_k); }
// how much the warp stretches distances around q (so edge widths stay in pixels)
float warpM(vec2 q){ float r = max(length(q - g_I), 1.) / g_R; return pow(r, g_k - 1.) * (1. + g_k) * .5; }
vec2 seedW(vec2 g){ return (g + .5 + (hash2(g + g_so) - .5) * .9) * g_cs; }
vec2 jagOff(vec2 q){
  if (g_jag <= 0.) return vec2(0.);
  vec2 a = q / (g_cs * .22); vec2 b = q / (g_cs * .06);
  vec2 n = vec2(vnoise(a), vnoise(a + 31.7)) - .5 + (vec2(vnoise(b + 7.1), vnoise(b + 53.3)) - .5) * .45;
  return n * g_jag * g_cs * .35;
}
// Cell of a layer-px point: xy = shard id, z = distance to the shard's edge in px (rounded corners included).
vec3 cellOf(vec2 q){
  vec2 w = warpF(q + jagOff(q)); vec2 g0 = floor(w / g_cs); vec2 best = g0; float bd = 1e20;
  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
    vec2 g = g0 + vec2(float(i), float(j)); vec2 dd = seedW(g) - w; float d = dot(dd, dd);
    if (d < bd) { bd = d; best = g; }
  }
  float m = warpM(q); vec2 a = seedW(best); float e = 1e20; float acc = 0.; float k = max(p_round * m, 1e-3);
  for (int j = -2; j <= 2; j++) for (int i = -2; i <= 2; i++) {
    if (i == 0 && j == 0) continue;
    vec2 b = seedW(best + vec2(float(i), float(j))); vec2 n = b - a; float L = length(n);
    if (L < 1e-4) continue;
    float d = dot((a + b) * .5 - w, n / L);
    e = min(e, d); acc += exp(-max(d, 0.) / k);
  }
  if (p_round > 0. && acc > 0.) e = min(e, -k * log(acc));
  return vec3(best, e / m);
}
// Phase at which shard g lets go: the break travels out from the impact over Spread.
float breakT(vec2 g){
  vec2 c = warpB(seedW(g));
  return min(g_spread * (length(c - g_I) / g_R + .12 * hash(g + g_so + 5.3)), .97);
}
vec4 SRC(vec2 s){
  if (u_hasflat > .5) { if (!INB(s)) return vec4(0.); vec2 h = .5 / vec2(textureSize(u_flat, 0)); return texture(u_flat, clamp(s, h, 1. - h)); }
  return LT(s);
}
void main(){
  g_lp = LPX();
  float across = clamp(floor(p_across + .5), 2., 24.);
  g_cs = g_lp.x / across;
  g_I = U2L(p_center) * g_lp;
  g_R = 1.;
  g_R = max(g_R, length(g_I));
  g_R = max(g_R, length(g_I - vec2(g_lp.x, 0.)));
  g_R = max(g_R, length(g_I - vec2(0., g_lp.y)));
  g_R = max(g_R, length(g_I - g_lp));
  g_k = 1. - .55 * clamp(p_focus / 100., 0., 1.);
  g_jag = 1. - clamp(p_smooth / 100., 0., 1.);
  g_so = vec2(p_seed * 7.123 + .37, p_seed * 3.917 + 1.3);
  g_ph = clamp(p_phase / 100., 0., 1.);
  g_spread = clamp(p_spread / 100., 0., .9);
  vec2 P = toPx(v_uv);
  vec2 Ic = toPx(L2U(g_I / g_lp));
  float diagC = length(u_res);
  vec2 gdir = rot2(vec2(0., -1.), radians(p_angle));

  // the pane where it has not broken yet (with cracks running ahead of the break)
  vec4 base = vec4(0.);
  vec2 s0 = U2L(v_uv);
  if (!INB(s0)) base = g_ph > 0. ? vec4(0.) : TB(v_uv); // the layer's anti-aliased rim
  else {
    vec2 q = s0 * g_lp; vec3 c = cellOf(q);
    if (g_ph <= breakT(c.xy)) {
      base = TB(v_uv); // unbroken glass is the layer exactly as drawn
      float front = g_spread > 0. ? g_ph / g_spread : (g_ph > 0. ? 9. : 0.);
      float dn = length(q - g_I) / g_R;
      float show = max(clamp(p_cracks / 100., 0., 1.), g_ph > 0. ? clamp((front * 1.2 + .08 - dn) * 10., 0., 1.) : 0.);
      float w = max(1., p_crackw);
      float line = 1. - smoothstep(w * .5, w * .5 + 1., c.z);
      base.rgb = mix(base.rgb, p_crackcol.rgb * base.a, line * show * p_crackcol.a);
    }
  }

  // shards in flight: the one furthest into its fall is in front
  vec2 lo = vec2(1e9); vec2 hi = vec2(-1e9);
  for (int j = 0; j <= 2; j++) for (int i = 0; i <= 2; i++) {
    vec2 w = warpF(g_lp * vec2(float(i), float(j)) * .5); lo = min(lo, w); hi = max(hi, w);
  }
  vec2 g0 = floor(lo / g_cs) - 1.; vec2 g1 = floor(hi / g_cs) + 1.;
  vec4 top = vec4(0.); float topKey = -1.;
  if (g_ph > 0.) for (int j = 0; j < 72; j++) {
    float gy = g0.y + float(j); if (gy > g1.y) break;
    for (int i = 0; i < 72; i++) {
      float gx = g0.x + float(i); if (gx > g1.x) break;
      vec2 g = vec2(gx, gy);
      float tb = breakT(g); if (g_ph <= tb) continue;
      float u = clamp((g_ph - tb) / (1. - tb), 0., 1.);
      vec2 cL = warpB(seedW(g));
      vec2 C = toPx(L2U(cL / g_lp));
      vec4 h = vec4(hash(g + g_so + 11.1), hash(g + g_so + 23.7), hash(g + g_so + 41.3), hash(g + g_so + 59.9));
      vec2 ov = C - Ic; float lov = length(ov);
      ov = lov > 1e-3 ? ov / lov : rot2(vec2(1., 0.), h.x * TAU);
      float near = 1. - clamp(length(cL - g_I) / g_R, 0., 1.);
      float eo = 1. - (1. - u) * (1. - u);
      vec2 D = ov * (p_burst / 100.) * g_cs * (1. + 2.5 * near * near) * eo * (.6 + .8 * h.y);
      D += gdir * (diagC * 1.3 + g_cs * 4.) * u * u * (p_gravity / 100.) * (.85 + .3 * h.z);
      float rot = (h.w - .5) * 2. * PI * 1.2 * (p_spin / 100.) * u;
      float th = (p_tilt / 100.) * PI * .9 * (.4 + .6 * h.x) * u;
      float phi = h.y * TAU + u * h.z * 2.;
      float ct = cos(th);
      if (abs(ct) < .04) continue;
      vec2 v = P - C - D;
      float rad = 1.9 * g_cs / warpM(cL) + g_jag * g_cs * .6 + 2.;
      if (dot(v, v) > rad * rad) continue;
      // undo the shard's turn and tumble to find where this pixel was on the pane
      vec2 r1 = rot2(rot2(v, -rot), -phi); r1.x /= ct; r1 = rot2(r1, phi);
      vec2 s = U2L(fromPx(C + r1));
      if (!INB(s)) continue;
      vec3 c = cellOf(s * g_lp);
      if (length(c.xy - g) > .5) continue;
      float gap = p_gap * min(u * 5., 1.);
      float a = clamp((c.z - gap * .5) / max(p_feather, .75) + .5, 0., 1.);
      float key = u + h.z * .01;
      if (a <= 0. || key <= topKey) continue;
      vec4 col = SRC(s) * a;
      float sh = p_shine / 100. * pow(abs(sin(th)) * (.5 + .5 * cos(phi - .8 + rot)), 2.);
      col.rgb = min(col.rgb * (1. - .2 * sin(th) * sin(th) * p_shine / 100.) + sh * col.a, vec3(col.a));
      top = col; topKey = key;
    }
  }
  fragColor = over(top, base);
}`;

export const SHATTER = {
  id: 'glass_shatter', name: 'Glass Shatter', cat: 'Distortion & Warp',
  flat: true,
  hint: 'Phase 0 is the still pane, 100 has every shard off screen. Pick an animation preset below, or keyframe Phase yourself.',
  params: [
    SEC('Shards'),
    INT('across', 'Pieces across', 8, 2, 24),
    INT('seed', 'Seed', 0, 0, 999),
    PCT('focus', 'Smaller near impact', 55),
    PT('center', 'Impact point'),
    SEC('Edges'),
    PCT('smooth', 'Edge smoothness', 85),
    PX('round', 'Rounded corners', 0, 0, 60),
    PX('feather', 'Edge feather', 1, 0, 20),
    PX('gap', 'Gap between shards', 2, 0, 40),
    PCT('cracks', 'Crack lines', 0),
    PX('crackw', 'Crack width', 1.5, 0.5, 8, { step: 0.1 }),
    COL('crackcol', 'Crack color', '#ffffff'),
    PCT('shine', 'Glass shine', 35),
    SEC('Animation'),
    F('phase', 'Phase', 0, 0, 100, { unit: '%', step: 0.1 }),
    ANG('angle', 'Angle', 0, -180, 180),
    PCT('spread', 'Break spread', 35, 0, 90),
    PCT('burst', 'Burst', 35, 0, 300),
    PCT('gravity', 'Gravity', 100, 0, 300),
    PCT('spin', 'Spin', 45, 0, 200),
    PCT('tilt', '3D tumble', 60, 0, 100),
  ],
  frag: FRAG,
  // Animation presets: `set` gives values (keys cleared), `keys` keyframes from the playhead (t in seconds).
  presets: [
    { n: 'Shatter & fall', hint: 'Breaks from the impact point and the shards drop off the bottom.',
      set: { spread: 35, burst: 35, gravity: 100, spin: 45, tilt: 60, angle: 0, cracks: 0 }, keys: { phase: [[0, 0], [2, 100]] } },
    { n: 'Crack, then fall', hint: 'Cracks spread over the pane, it holds for a moment, then it gives way.',
      set: { spread: 30, burst: 20, gravity: 100, spin: 35, tilt: 55, angle: 0 }, keys: { cracks: [[0, 0], [0.35, 100]], phase: [[0, 0], [0.8, 0], [2.8, 100]] } },
    { n: 'Explode', hint: 'A hard hit: shards fly outward fast and spin before they fall.',
      set: { spread: 12, burst: 220, gravity: 60, spin: 110, tilt: 85, angle: 0, cracks: 0 }, keys: { phase: [[0, 0], [1.6, 100]] } },
    { n: 'Slow motion', hint: 'The same break, stretched out with gentle tumbling.',
      set: { spread: 45, burst: 25, gravity: 100, spin: 25, tilt: 45, angle: 0, cracks: 0 }, keys: { phase: [[0, 0], [5, 100]] } },
    { n: 'Collapse', hint: 'No burst: the pane crumbles from the impact and slides straight down.',
      set: { spread: 60, burst: 0, gravity: 100, spin: 15, tilt: 30, angle: 0, cracks: 0 }, keys: { phase: [[0, 0], [2.4, 100]] } },
    { n: 'Reassemble', hint: 'Plays the fall backwards: the shards fly up and fit back together.',
      set: { spread: 35, burst: 35, gravity: 100, spin: 45, tilt: 60, angle: 0, cracks: 0 }, keys: { phase: [[0, 100], [2, 0]] } },
    { n: 'Still cracked pane', hint: 'No movement: the layer sits there with cracks in it.',
      set: { cracks: 100, phase: 0 } },
  ],
};
