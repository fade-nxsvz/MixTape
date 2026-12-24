// Alight Motion controls for Distortion & Warp. See am.js for how ADAPT / AM_FX work. The shaders are MixTape's own.
//
// Distances such as Radius are shares of the layer's short side, measured from the layer's centre, so a circle stays
// round on any layer shape. "Screen space" switches that to the screen's short side.
import { PT, BOOL, SEL, INT } from './core.js';
import { AM_FX, N, P100, A } from './am.js';

const D = 'Distortion & Warp';
const fx = (id, replaces, name, params, frag, extra = {}) => AM_FX.push({ id, replaces, name, cat: D, params, frag, ...extra });

// FWD: screen uv -> centred coordinates in short-side units (layer or screen); BACK samples the layer there.
export const SPACE = (ss) => `bool SS(){ return ${ss ? 'p_screenSpace > .5' : 'false'}; }
vec2 FWD(vec2 uv){ if (SS()) return (uv - u_lc) * u_res / min(u_res.x, u_res.y); vec2 lp = LPX(); return (U2L(uv) - .5) * lp / min(lp.x, lp.y); }
vec2 BWD(vec2 n){ if (SS()) return u_lc + n * min(u_res.x, u_res.y) / u_res; vec2 lp = LPX(); return L2U(.5 + n * min(lp.x, lp.y) / lp); }
vec4 BACK(vec2 n){ if (SS()) return TB(BWD(n)); vec2 lp = LPX(); return LT(.5 + n * min(lp.x, lp.y) / lp); }
vec2 OFS(vec2 pt){ return FWD(pt) - FWD(u_la); }`;
const L = SPACE(false);
const SSC = BOOL('screenSpace', 'Screen space');
// pick a channel: 0 luminance, 1 red, 2 green, 3 blue
const CHAN = ['Luminance', 'Red', 'Green', 'Blue'];
const CHF = 'float CH(vec4 u, float m){ return m < .5 ? luma(u.rgb) : m < 1.5 ? u.r : m < 2.5 ? u.g : u.b; }';
const EDG = ['Repeat edge pixels', 'Mirror', 'Transparent', 'Tile'];
const BGE = 'vec4 BGE(vec2 uv, float m){ if (m < .5) return BG(clamp(uv, 0., 1.)); if (m < 1.5) return BG(1. - abs(1. - mod(uv, 2.))); if (m < 2.5) return BG(uv); return BG(fract(uv)); }';

fx('am_circular_ripple', 'ripple', 'Circular Ripple',
  [PT('center', 'Center'), N('frequency', 'Frequency', 20, 0, 100, 0.1), N('strength', 'Strength', 0.025, -1, 1, 0.001), N('phase', 'Phase', 0, -1000, 1000),
    N('radius', 'Radius', 0.3, 0, 0.8, 0.001), N('feather', 'Feather', 0.1, 0.001, 1, 0.001)],
  `${L}
void main(){ vec2 c = FWD(p_center); vec2 n = FWD(v_uv) - c; float d = length(n);
  float fs = p_radius * .5 * p_feather; float ir = max(0., p_radius - fs); float damp = 1. - smoothstep(ir, max(ir + 1e-5, p_radius + fs), d);
  vec2 off = d > 1e-5 ? n / d * sin((d * p_frequency + p_phase) * TAU) * p_strength * .5 * damp : vec2(0.);
  fragColor = BACK(c + n + off); }`);

fx('am_swirl', 'swirl', 'Swirl', [PT('center', 'Center'), N('strength', 'Strength', 0.1, -0.5, 0.5, 0.001), N('radius', 'Radius', 0.3, 0, 0.8, 0.001)],
  `${L}
void main(){ vec2 c = FWD(p_center); vec2 n = FWD(v_uv) - c; float t = clamp(1. - length(n) / max(p_radius, 1e-4), 0., 1.);
  fragColor = BACK(c + rot2(n, p_strength * 4. * PI * t * t)); }`);

// Pinch / Bulge: positive bulges (magnifies the middle), negative pinches
const PB = `vec2 PBW(vec2 n, float R, float s){ float d = length(n); if (d >= R || d < 1e-6) return n; float p = d / R;
  float k = s > 0. ? mix(1., smoothstep(0., 1., p), s * .75) : mix(1., pow(p, s * .75), 1. - p);
  return n * k; }`;
fx('am_pinch_bulge', 'bulge', 'Pinch/Bulge', [PT('center', 'Center'), N('strength', 'Strength', -0.9, -1, 1), N('radius', 'Radius', 0.3, 0, 2.5)],
  `${L}
${PB}
void main(){ vec2 c = FWD(p_center); fragColor = BACK(c + PBW(FWD(v_uv) - c, p_radius, p_strength)); }`);
fx('am_inner_pinch_bulge', 'inner_pinch_bulge', 'Inner Pinch/Bulge',
  [PT('center', 'Center'), N('strength', 'Strength', 0.5, -1, 1), N('radius', 'Radius', 0.3, 0, 2.5), N('feather', 'Feather', 0.1, 0, 1), BOOL('gaussian', 'Gaussian')],
  // stays inside the layer: the warp fades out towards the layer's edges
  `${L}
${PB}
void main(){ vec2 c = FWD(p_center); vec2 n = FWD(v_uv) - c; vec2 s = U2L(v_uv); float f = max(p_feather, 1e-4);
  float damp = smoothstep(0., f, s.x) * smoothstep(0., f, s.y) * smoothstep(1., 1. - f, s.x) * smoothstep(1., 1. - f, s.y);
  vec2 w = PBW(n, p_radius, p_strength); if (p_gaussian > .5) w = mix(n, w, exp(-4. * dot(n, n) / max(p_radius * p_radius, 1e-4)));
  fragColor = BACK(c + mix(n, w, damp)); }`);

fx('am_squeeze', 'squeeze', 'Squeeze', [N('strength', 'Strength', 0, -2, 2)],
  // pulls the sides in around the middle row (or pushes them out when negative)
  `${L}
void main(){ vec2 n = FWD(v_uv); vec2 lp = LPX(); float hy = .5 * lp.y / min(lp.x, lp.y); float t = 1. - clamp(abs(n.y) / max(hy, 1e-4), 0., 1.);
  fragColor = BACK(vec2(n.x * (1. + p_strength * .5 * t * t), n.y)); }`);

fx('am_stretch_segment', 'stretch_segment', 'Stretch Segment',
  [A('angle', 'Angle', 0), N('stretch', 'Stretch', 10, 0, 900, 0.1), N('offset', 'Offset', 0, -2000, 2000, 0.1), N('smoothing', 'Smoothing', 0, 0, 1)],
  // one line of the layer is drawn out into a band Stretch wide; the rest is pushed aside
  `${L}
void main(){ vec2 n = FWD(v_uv); float a = radians(p_angle); vec2 v = vec2(cos(a), sin(a)); float d = dot(n, v) + p_offset / 1000.;
  float w = p_stretch / 500.; float x = abs(d) - w; float k = max(p_smoothing * w, 1e-5);
  float o = p_smoothing > 0. ? (x > k ? x : x < -k ? 0. : (x + k) * (x + k) / (4. * k)) : max(x, 0.);
  fragColor = BACK(n - v * (d - sign(d) * o)); }`);

fx('am_kaleidoscope', 'kaleidoscope', 'Kaleidoscope', [INT('rcount', 'Reflections', 6, 1, 24), PT('center', 'Center'), A('offsetAngle', 'Angle', 0), BOOL('mirror', 'Mirror', true)],
  `void main(){ vec2 a = ASP(); vec2 p = (v_uv - p_center) * a; float seg = TAU / max(p_rcount, 1.); float off = radians(p_offsetAngle);
  float ang = mod(atan(p.y, p.x) - off, TAU); float k = mod(ang, seg);
  if (p_mirror > .5 && mod(floor(ang / seg), 2.) > .5) k = seg - k;
  fragColor = TB(p_center + vec2(cos(k + off), sin(k + off)) * length(p) / a); }`);

fx('am_mirror', 'mirror', 'Mirror', [SEL('type', 'Direction', ['Horizontal', 'Vertical']), SEL('blendMode', 'Blend mode', ['Normal', 'Over', 'Under', 'Multiply', 'Screen']),
  P100('alpha', 'Opacity', 100), P100('offset', 'Offset', 0, -200, 200)],
  // one half of the layer reflected onto the other, across its middle (moved by Offset)
  `void main(){ vec4 o = T(v_uv); vec2 s = U2L(v_uv); float ax = .5 + p_offset / 200.;
  vec2 r = s; if (p_type < .5) r.x = s.x > ax ? 2. * ax - s.x : s.x; else r.y = s.y < 1. - ax ? 2. * (1. - ax) - s.y : s.y;
  vec4 m = LT(r); int b = int(p_blendMode + .5); vec4 res;
  if (b == 0) res = m; else if (b == 1) res = over(m, o); else if (b == 2) res = over(o, m);
  else if (b == 3) res = vec4(m.rgb * o.rgb + m.rgb * (1. - o.a) + o.rgb * (1. - m.a), max(m.a, o.a));
  else res = vec4(m.rgb + o.rgb - m.rgb * o.rgb, max(m.a, o.a));
  fragColor = mix(o, res, p_alpha / 100.); }`);

fx('am_pixelate', 'pixelate', 'Pixelate',
  [N('size', 'Size', 20, 1, 500, 1), N('stretchX', 'Stretch X', 1, 0.01, 10), N('stretchY', 'Stretch Y', 1, 0.01, 10), PT('offset', 'Offset'), A('angle', 'Angle', 0),
    P100('vignette', 'Vignette', 0), SSC, P100('threshold', 'Threshold', 0), P100('saturation', 'Saturation', 0)],
  // cells in the layer's own pixels (or the screen's); Vignette darkens each cell's corners, Threshold drops faint cells,
  // Saturation fills in their transparency
  `void main(){
  bool ss = p_screenSpace > .5; vec2 lp = ss ? u_res : LPX(); vec2 org = ss ? p_offset * u_res : U2L(p_offset) * lp;
  vec2 q = rot2((ss ? v_uv * u_res : U2L(v_uv) * lp) - org, -radians(p_angle)); vec2 cs = max(p_size * vec2(p_stretchX, p_stretchY), vec2(1.));
  vec2 cell = (floor(q / cs) + .5) * cs; vec2 inC = (q - cell) / cs;
  vec2 sp = rot2(cell, radians(p_angle)) + org; vec4 c = ss ? TB(sp / u_res) : LT(sp / lp);
  float dc = length(inC) * 1.4142; c = mix(c, vec4(min(c.rgb * c.rgb * c.rgb, vec3(.9)), c.a * c.a * c.a), step(1.5, p_size) * p_vignette / 100. * dc);
  c *= step(p_threshold / 100., c.a);
  if (c.a > 0. && p_saturation > 0.) c *= max(c.a, p_saturation / 100.) / c.a;
  fragColor = c; }`);

fx('am_polar', 'polar', 'Polar Coordinates',
  [A('angle', 'Angle', 0), N('crop', 'Crop', 2, 0, 999), N('feather', 'Feather', 0, 0, 999), N('scale', 'Scale', 1, 0.01, 8), N('radius', 'Radius', 0, -10, 100),
    N('width', 'Width', 1, 0, 10), BOOL('stretch', 'Match ratio'), BOOL('mirror', 'Mirror'), N('repeat', 'Repeat', 1, 1, 16), PT('position', 'Position')],
  // wraps the layer around a point: across the layer becomes around the circle, down the layer becomes outwards
  `void main(){
  vec2 lp = LPX(); vec2 pos = (U2L(v_uv) - U2L(p_position)) / max(p_scale, .01); if (p_stretch < .5) pos *= lp / min(lp.x, lp.y);
  float r = (length(pos) * 2. - p_radius) / max(p_width, 1e-7);
  float a = fract((atan(pos.x, pos.y) + radians(p_angle)) / TAU + .5); a = fract(a * p_repeat); if (p_mirror > .5) a = 1. - abs(1. - 2. * a);
  float edge = 1. - p_crop / lp.y; float fe = p_feather / lp.y;
  float k = 1. - smoothstep(edge - fe, edge + 1e-4, r);
  fragColor = r < 0. ? vec4(0.) : LT(vec2(a, 1. - r)) * k; }`);

// Tiles: the layer repeated (as bricks when Offset is set), with the old Tiles' trick of tiling off-screen parts too
fx('am_tile', 'tile', 'Tiles',
  [N('scale', 'Crop', 1, 0.005, 20), N('phase', 'Offset', 0, -100, 100), BOOL('mirror', 'Mirror'), BOOL('vertoffs', 'Offset columns'), A('angle', 'Angle', 0, -1800, 1800)],
  `void main(){
  vec2 lp = LPX(); vec2 q = rot2((U2L(v_uv) - .5) * lp, -radians(p_angle)) / lp / max(p_scale, .005) + .5;
  if (p_vertoffs > .5) q.y += step(1., mod(floor(q.x), 2.)) * p_phase; else q.x += step(1., mod(floor(q.y), 2.)) * p_phase;
  vec2 s = p_mirror > .5 ? 1. - abs(1. - mod(q, 2.)) : fract(q);
  vec2 e = vec2(.0016, .0028); // about 3 px of a 1080p picture: footage often has a dark line at its very edge, which would show between tiles
  if (u_hasflat > .5) { vec2 h = max(1.5 / vec2(textureSize(u_flat, 0)), e); fragColor = texture(u_flat, clamp(s, h, 1. - h)); }
  else { vec2 h = max(1.5 / lp, e); fragColor = LT(clamp(s, h, 1. - h)); } }`, { flat: true });

// Tile Rotate / Tile Shift / Hexagon versions: a grid of cells, each turned or moved by its own amount
const GRID = [PT('position', 'Offset'), N('amount', 'Count', 10, 0.5, 200, 0.1), N('stretchX', 'Stretch X', 1, 0.01, 10), N('stretchY', 'Stretch Y', 1, 0.01, 10), A('angle', 'Angle', 0)];
const CELLS = (hex, body) => `${SPACE(true)}
vec2 HEXC(vec2 p){ vec2 r = vec2(1., 1.7320508); vec2 h = r * .5; vec2 a = mod(p, r) - h; vec2 b = mod(p - h, r) - h; return dot(a, a) < dot(b, b) ? p - a : p - b; }
void main(){
  float ga = radians(p_angle); vec2 st = vec2(max(p_stretchX, .01), max(p_stretchY, .01)); float cnt = max(p_amount, .01);
  vec2 g = rot2(FWD(v_uv) - OFS(p_position), -ga) * cnt / st;
  vec2 gc = ${hex ? 'HEXC(g)' : 'floor(g) + .5'}; vec2 id = floor(gc * 4. + .5); vec2 loc = g - gc;
  ${body}
  fragColor = BACK(rot2((gc + loc) * st / cnt, ga) + OFS(p_position)); }`;
const SEEDC = N('seed', 'Seed', 0, 0, 5);
fx('am_tile_rotate', 'tile_rotate', 'Tile Rotate', [A('rotation', 'Rotation', 45), ...GRID, N('strength', 'Random', 0, 0, 10), SEEDC, BOOL('screenSpace', 'Screen space')],
  CELLS(false, 'float ra = radians(p_rotation) + (hash(id + 3.9377 * p_seed) - .5) * 2. * TAU * p_strength; loc = rot2(loc, -ra);'));
fx('am_tile_shift', 'tile_shift', 'Tile Shift', [N('strength', 'Strength', 0.1, 0, 1), ...GRID, SEEDC, BOOL('screenSpace', 'Screen space')],
  CELLS(false, 'loc += (hash2(id + 3.9377 * p_seed) - .5) * 2. * p_strength * cnt;'));
const HGRID = [PT('position', 'Offset'), N('amount', 'Size', 10, 0.5, 200, 0.1), N('stretchX', 'Stretch X', 1, 0.01, 10), N('stretchY', 'Stretch Y', 1, 0.01, 10), A('angle', 'Angle', 0)];
fx('am_hex_rotate', 'hex_tile_rotate', 'Hexagon Tile Rotate',
  [A('rotation', 'Rotation', 45), A('swirl', 'Swirl', 0, -3600, 3600), ...HGRID, SSC, A('rotationrange', 'Random rotation', 0), SEEDC, BOOL('maskToLayer', 'Mask to layer')],
  CELLS(true, `float ra = radians(p_rotation + p_swirl * length(gc) / cnt + (hash(id + 3.9377 * p_seed) - .5) * p_rotationrange); loc = rot2(loc, -ra);
  if (p_maskToLayer > .5 && T(v_uv).a <= 0.) { fragColor = vec4(0.); return; }`));
fx('am_hex_shift', 'hex_tile_shift', 'Hexagon Tile Shift', [N('strength', 'Strength', 0.1, 0, 1), ...HGRID, SEEDC, SSC, BOOL('maskToLayer', 'Mask to layer')],
  CELLS(true, `loc += (hash2(id + 3.9377 * p_seed) - .5) * 2. * p_strength * cnt;
  if (p_maskToLayer > .5 && T(v_uv).a <= 0.) { fragColor = vec4(0.); return; }`));

// Turbulent Displace / Fractal Warp: a noise field pushes the layer around
const NOISE = `float TURB(vec2 p, int oct, vec2 par, float ev){ float v = 0.; float a = .5; float nrm = 0.;
  for (int i = 0; i < 9; i++) { if (i >= oct) break; v += a * abs(vnoise(p + par * float(i) + vec2(ev * .37, -ev * .23)) * 2. - 1.); nrm += a; p = p * 2.03 + 17.1; a *= .5; }
  return v / max(nrm, 1e-4); }`;
fx('am_turbulent_displace', 'turbulent_displace', 'Turbulent Displace',
  [PT('parr', 'Parallax'), PT('position', 'Offset'), N('intensity', 'Strength', 0.25, 0, 2.5), N('evolution', 'Evolution', 0, -50, 50, 0.1),
    SEL('direction', 'Direction', ['φ (angle)', 'R (length)', 'φR', 'X', 'Y', 'XY'], 2), N('scale', 'Scale', 1, 0.01, 50), N('stretchX', 'Stretch X', 1, 0.01, 10), N('stretchY', 'Stretch Y', 1, 0.01, 10),
    SEEDC, BOOL('singleAxis', 'Constrain sample', true), SSC, INT('octaves', 'Octaves', 6, 1, 9), N('offs', 'Bias', 0, -1, 1)],
  `${SPACE(true)}
${NOISE}
void main(){
  vec2 n = FWD(v_uv); vec2 sc = max(p_scale, .01) * vec2(max(p_stretchY, .01), max(p_stretchX, .01)); vec2 st = (n + OFS(p_position)) * 3. / sc; vec2 par = OFS(p_parr) * 2.;
  float a = (TURB(st, int(p_octaves), par, p_evolution + 7.39 * p_seed) + p_offs - .25) * p_intensity * 2.;
  float b = (TURB(st + 5.2, int(p_octaves), par, p_evolution + 3.94 * (p_seed + 6.34)) + p_offs - .25) * p_intensity * 2.;
  int m = int(p_direction + .5); vec2 d;
  if (m == 0) d = vec2(cos(a * TAU), sin(a * TAU)) * .1; else if (m == 1) d = (length(n) > 1e-4 ? normalize(n) : vec2(0.)) * a * .1;
  else if (m == 2) d = vec2(cos(a * TAU), sin(a * TAU)) * b * .1; else if (m == 3) d = vec2(a, 0.) * .1; else if (m == 4) d = vec2(0., a) * .1; else d = vec2(a, b) * .1;
  vec2 q = n + d;
  if (p_singleAxis > .5 && !SS()) { vec2 lp = LPX(); vec2 h = .5 * lp / min(lp.x, lp.y); q = clamp(q, -h, h); }
  fragColor = BACK(q); }`);
fx('am_fractal_warp', 'fractal_warp', 'Fractal Warp',
  [PT('offs', 'Position'), PT('parr', 'Parallax'), N('mag', 'Magnitude', 0.2, -5, 5), N('scale', 'Detail', 1, 0.1, 4), N('intensity', 'Lacunarity', 0.5, 0.25, 0.75), SSC, INT('octaves', 'Octaves', 6, 1, 9)],
  `${SPACE(true)}
float FB(vec2 p, int oct, vec2 par, float g){ float v = 0.; float a = .5; float nrm = 0.;
  for (int i = 0; i < 9; i++) { if (i >= oct) break; v += a * vnoise(p + par * float(i)); nrm += a; p = p * 2.03 + 17.1; a *= g; }
  return v / max(nrm, 1e-4); }
void main(){
  vec2 n = FWD(v_uv); vec2 st = (n + OFS(p_offs)) * 3. * p_scale; vec2 par = OFS(p_parr) * 5.;
  float dx = FB(st, int(p_octaves), par, p_intensity); float dy = FB(st + vec2(25.3, 12.9), int(p_octaves), par, p_intensity);
  fragColor = BACK(n + (vec2(dx, dy) - .5) * p_mag); }`);

fx('am_wave_warp', 'wave_warp', 'Wave Warp',
  [N('phase', 'Phase', 0, 0, 500), A('a1d', 'Angle', 0, -1800, 1800), N('m1', 'Spacing', 20, 0, 500, 0.1), N('m2', 'Magnitude', 4, 0, 30, 0.1), A('a2d', 'Warp angle', 90, -180, 180),
    P100('damping', 'Magnitude damping', 0, -100, 100), P100('dampingSpace', 'Spacing damping', 0, -100, 100), N('dampingOrigin', 'Damping anchor', 0.5, 0, 1), SSC],
  // waves run along Angle; each point moves along Warp angle (measured from the waves' direction)
  `${SPACE(true)}
float DAMP(float x, float k){ return k < 0. ? 1. - clamp(x, 0., 1.) * -k : 1. - (1. - clamp(x, 0., 1.)) * k; }
void main(){
  vec2 n = FWD(v_uv); float a1 = radians(p_a1d); float a2 = radians(p_a1d + p_a2d); vec2 dir = vec2(cos(a1), sin(a1));
  vec2 lp = SS() ? u_res : LPX(); vec2 h = .5 * lp / min(lp.x, lp.y); float span = dot(abs(dir), h) * 2.;
  float raw = dot(n, dir) / max(span, 1e-4) + .5; float dd = abs(raw - p_dampingOrigin);
  float p = raw * p_m1 * DAMP(dd, p_dampingSpace / 100.) * TAU;
  vec2 off = vec2(cos(a2), sin(a2)) * p_m2 * DAMP(dd, p_damping / 100.) / 100. * sin(p + p_phase * TAU);
  fragColor = BACK(n + off); }`);

// Displacement maps: the layer's colours push the picture behind it around (seen through the layer)
fx('am_displacement_map', 'displacement_map', 'Displacement Map',
  [PT('offs', 'Offset'), SEL('typex', 'X from', CHAN, 1), SEL('typey', 'Y from', CHAN, 2), SEL('edges', 'Edges', EDG, 1), BOOL('fromctr', 'From center'), BOOL('invert', 'Invert')],
  `${CHF}
${BGE}
void main(){ vec4 o = T(v_uv); vec4 u = unpre(o); vec2 m = vec2(CH(u, p_typex), CH(u, p_typey));
  if (p_invert > .5) m = 1. - m; if (p_fromctr > .5) m = m * 2. - 1.;
  vec2 d = p_offs - u_la; fragColor = BGE(v_uv + d * m, p_edges) * o.a; }`);
fx('am_polar_displacement', 'polar_displacement', 'Polar Displacement Map',
  [A('offsAngle', 'Angle', 0, -3600, 3600), N('offsRadius', 'Inset / outset', 0, -1000, 1000), SEL('typex', 'φ from', CHAN, 1), SEL('typey', 'ρ from', CHAN, 2), SEL('edges', 'Edges', EDG, 1),
    PT('center', 'Center'), BOOL('fromctr', 'From center'), BOOL('invert', 'Invert')],
  `${CHF}
${BGE}
void main(){ vec4 o = T(v_uv); vec4 u = unpre(o); vec2 m = vec2(CH(u, p_typex), CH(u, p_typey));
  if (p_invert > .5) m = 1. - m; if (p_fromctr > .5) m = m * 2. - 1.;
  vec2 v = (v_uv - p_center) * u_res; float r = length(v) + p_offsRadius / 1000. * min(u_res.x, u_res.y) * m.y; float a = atan(v.y, v.x) + radians(p_offsAngle) * m.x;
  fragColor = BGE(p_center + vec2(cos(a), sin(a)) * max(r, 0.) / u_res, p_edges) * o.a; }`);
