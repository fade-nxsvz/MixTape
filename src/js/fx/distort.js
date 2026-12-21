// Distortion & Warp category (new effects; Wave Warp, Swirl, Kaleidoscope, Mirror, Polar, Turbulent Displace, Tiles and
// Pinch/Bulge come from legacy.js).
import { F, INT, PX, PCT, ANG, COL, PT, BOOL, SEL, SEED, EDGES } from './core.js';

const D = 'Distortion & Warp';
const HEX = `vec4 HEXC(vec2 p){ vec2 s = vec2(1., 1.7320508); vec4 hc = floor(vec4(p, p - vec2(.5, 1.)) / s.xyxy) + .5;
  vec4 h = vec4(p - hc.xy * s, p - (hc.zw + .5) * s); return dot(h.xy, h.xy) < dot(h.zw, h.zw) ? vec4(h.xy, hc.xy) : vec4(h.zw, hc.zw + .5); }`;
const BENDF = `vec2 BENDF(vec2 P, float th, vec2 lp){
  if (abs(th) < 1e-4) return P;
  float f = th < 0. ? -1. : 1.; P.y *= f; th = abs(th);
  float R = lp.x / th; vec2 v = P - vec2(0., -R); float an = atan(v.x, v.y);
  return vec2(an * R, (length(v) - R) * f);
}`;
const DIRVEC = `vec3 ROTV(vec3 d){
  float y = radians(p_yaw); float pt = radians(p_pitch); float r = radians(p_roll);
  d.xy = rot2(d.xy, r); d.yz = rot2(d.yz, pt); d.xz = rot2(d.xz, y); return d; }`;

export const DISTORT_FX = [
  {
    id: 'reorient_360', name: '360° Reorient Sphere', cat: D,
    params: [ANG('yaw', 'Yaw', 0, -180, 180), ANG('pitch', 'Pitch', 0, -90, 90), ANG('roll', 'Roll', 0, -180, 180)],
    frag: `${DIRVEC}
void main(){
  vec2 s = U2L(v_uv); if (!INB(s)) { fragColor = vec4(0.); return; }
  float lon = (s.x - .5) * TAU; float lat = (s.y - .5) * PI;
  vec3 d = ROTV(vec3(cos(lat) * sin(lon), sin(lat), cos(lat) * cos(lon)));
  fragColor = LT(vec2(atan(d.x, d.z) / TAU + .5, asin(clamp(d.y, -1., 1.)) / PI + .5));
}`,
  },
  {
    id: 'viewer_360', name: '360° Viewer', cat: D,
    params: [ANG('yaw', 'Look left / right', 0, -180, 180), ANG('pitch', 'Look up / down', 0, -90, 90), ANG('roll', 'Roll', 0, -180, 180), ANG('fov', 'Field of view', 90, 10, 170)],
    frag: `${DIRVEC}
void main(){
  vec2 s = U2L(v_uv); if (!INB(s)) { fragColor = vec4(0.); return; }
  vec2 lp = LPX(); vec2 P = (s - .5) * lp; float f = lp.x * .5 / tan(radians(p_fov) * .5);
  vec3 d = ROTV(normalize(vec3(P, f)));
  fragColor = LT(vec2(atan(d.x, d.z) / TAU + .5, asin(clamp(d.y, -1., 1.)) / PI + .5));
}`,
  },
  {
    // Alight Motion's Bend: the Origin edge stays put and the layer curves along an arc so its far edge turns by Angle
    // (positive = counterclockwise). Start keeps that much of the layer, from the origin, straight. The arc is worked
    // out in the layer's own 0..1 box, so a tall thin layer bends harder than a square one, as in AM.
    id: 'bend', name: 'Bend', cat: D,
    params: [SEL('origin', 'Origin', ['Left', 'Right', 'Top', 'Bottom'], 3), ANG('angle', 'Angle', 0, -180, 180), PCT('start', 'Start', 0, 0, 100)],
    frag: `
// layer box (s, y up) <-> strip frame: the origin edge on Y = 0, the layer running up to Y = 1, X across in -.5..5
vec2 BTO(vec2 s, int o){ return o == 0 ? vec2(.5 - s.y, s.x) : o == 1 ? vec2(s.y - .5, 1. - s.x) : o == 2 ? vec2(.5 - s.x, 1. - s.y) : vec2(s.x - .5, s.y); }
vec2 BFROM(vec2 q, int o){ return o == 0 ? vec2(q.y, .5 - q.x) : o == 1 ? vec2(1. - q.y, q.x + .5) : o == 2 ? vec2(.5 - q.x, 1. - q.y) : vec2(q.x + .5, q.y); }
bool INS(vec2 q, float y0, float y1){ return abs(q.x) <= .5 && q.y >= y0 && q.y <= y1; }
void main(){
  int o = int(p_origin + .5);
  vec2 Q = BTO(U2L(v_uv), o);
  float st = clamp(p_start / 100., 0., .99); float th = radians(p_angle);
  if (abs(th) < 1e-5) { fragColor = INS(Q, 0., 1.) ? LT(BFROM(Q, o)) : vec4(0.); return; }
  vec4 c = INS(Q, 0., st) ? LT(BFROM(Q, o)) : vec4(0.);
  float f = th < 0. ? -1. : 1.; th = abs(th);
  float len = 1. - st; float R = len / th;
  vec2 v = vec2(Q.x * f + R, Q.y - st); // from the arc's centre, which sits R to the inner side of the bend start
  float phi = atan(v.y, v.x); if (phi < 0. && th > PI) phi += TAU;
  vec2 q = vec2((length(v) - R) * f, st + phi * R);
  if (phi >= 0. && INS(q, st, 1.)) c = LT(BFROM(q, o));
  fragColor = c;
}`,
  },
  {
    id: 'curl', name: 'Curl', cat: D,
    params: [PCT('amount', 'Curl', 100, -100, 100), ANG('rotation', 'Rotation', 0)],
    frag: `${BENDF}
void main(){
  vec2 lp = LPX(); vec2 P = rot2((U2L(v_uv) - .5) * lp, radians(p_rotation));
  vec2 q = BENDF(P, p_amount / 100. * TAU * .999, lp);
  fragColor = LT(q / lp + .5);
}`,
  },
  {
    id: 'displacement_map', name: 'Displacement Map', cat: D,
    params: [SEL('source', 'Map', ['Background brightness', 'Layer brightness', 'Background red / green', 'Layer red / green']), PX('x', 'Horizontal amount', 40, -1000, 1000), PX('y', 'Vertical amount', 40, -1000, 1000), EDGES(0)],
    frag: `void main(){
  int s = int(p_source + .5); vec4 m = (s == 0 || s == 2) ? BG(v_uv) : unpre(T(v_uv)); vec2 d;
  if (s < 2) { float l = luma(m.rgb) - .5; d = vec2(l, l); } else d = m.rg - .5;
  fragColor = EDGE(v_uv + vec2(d.x * p_x, -d.y * p_y) * 2. / u_res, p_edges);
}`,
  },
  {
    id: 'fractal_warp', name: 'Fractal Warp', cat: D,
    params: [PX('amount', 'Amount', 60, 0, 1000), PX('scale', 'Scale', 300, 5, 4000), INT('complexity', 'Complexity', 4, 1, 8), F('evolution', 'Evolution speed', 0.2, 0, 10, { step: 0.05 }), SEED(), EDGES(1)],
    frag: `void main(){
  vec2 p = toPx(v_uv) / max(p_scale, 1.) + p_seed * 7.3; float t = u_time * p_evolution;
  vec2 q = vec2(fbm(p + vec2(0., t), p_complexity), fbm(p + vec2(5.2, 1.3 - t), p_complexity));
  vec2 r = vec2(fbm(p + 4. * q + vec2(1.7, 9.2) + t * .3, p_complexity), fbm(p + 4. * q + vec2(8.3, 2.8), p_complexity));
  fragColor = EDGE(v_uv + (r - .5) * 2. * p_amount / u_res, p_edges);
}`,
  },
  {
    id: 'glass', name: 'Glass', cat: D,
    params: [PX('amount', 'Refraction', 25, 0, 400), PX('scale', 'Bump size', 120, 5, 3000), INT('complexity', 'Roughness', 3, 1, 6), PCT('highlight', 'Highlight', 40),
      ANG('light', 'Light angle', 135), F('evolution', 'Evolution speed', 0, 0, 10, { step: 0.05 }), SEED()],
    frag: `float Hg(vec2 p){ return fbm(p + p_seed * 3.1 + u_time * p_evolution * .2, p_complexity); }
void main(){
  vec2 p = toPx(v_uv) / max(p_scale, 1.); float e = .02;
  vec2 g = vec2(Hg(p + vec2(e, 0.)) - Hg(p - vec2(e, 0.)), Hg(p + vec2(0., e)) - Hg(p - vec2(0., e))) / (2. * e);
  vec4 c = TB(v_uv + g * p_amount * .15 / u_res); vec3 n = normalize(vec3(-g * .35, 1.));
  vec3 L = normalize(vec3(cos(radians(p_light)), sin(radians(p_light)), .8)); float sp = pow(max(dot(reflect(-L, n), vec3(0., 0., 1.)), 0.), 30.) * p_highlight / 100.;
  fragColor = vec4(c.rgb + sp * c.a, c.a);
}`,
  },
  {
    id: 'hex_tile_rotate', name: 'Hexagon Tile Rotate', cat: D,
    params: [PX('size', 'Tile size', 120, 4, 2000), ANG('angle', 'Rotation', 60), PCT('random', 'Random', 0), SEED()],
    frag: `${HEX}
void main(){ float S = max(p_size, 1.); vec4 h = HEXC(toPx(v_uv) / S); vec2 c = toPx(v_uv) / S - h.xy;
  float a = radians(p_angle) * mix(1., hash(h.zw + p_seed) * 2. - 1., p_random / 100.);
  fragColor = TB(fromPx((c + rot2(h.xy, -a)) * S)); }`,
  },
  {
    id: 'hex_tile_shift', name: 'Hexagon Tile Shift', cat: D,
    params: [PX('size', 'Tile size', 120, 4, 2000), PX('shift', 'Shift', 40, -1000, 1000), ANG('angle', 'Shift direction', 0), PCT('random', 'Random', 100), SEED()],
    frag: `${HEX}
void main(){ float S = max(p_size, 1.); vec4 h = HEXC(toPx(v_uv) / S);
  float r = mix(1., hash(h.zw + p_seed) * 2. - 1., p_random / 100.); float a = radians(p_angle) + (p_random > 0. ? hash(h.zw + 7.7 + p_seed) * TAU * p_random / 100. : 0.);
  fragColor = TB(v_uv - vec2(cos(a), -sin(a)) * p_shift * r / u_res); }`,
  },
  {
    id: 'hex_tiling', name: 'Hexagon Tiling', cat: D,
    params: [PX('size', 'Tile size', 200, 10, 3000), PCT('zoom', 'Image size in tile', 100, 10, 400), PCT('random', 'Random rotation', 0), BOOL('gaps', 'Show gaps', false), SEED()],
    frag: `${HEX}
void main(){ float S = max(p_size, 1.); vec4 h = HEXC(toPx(v_uv) / S); float a = (hash(h.zw + p_seed) - .5) * TAU * p_random / 100.;
  vec2 lp = LPX(); vec2 q = rot2(h.xy, a) * S / (p_zoom / 100.) / min(lp.x, lp.y) * 1.15;
  vec4 c = LT(q + .5); if (p_gaps > .5) { vec2 ah = abs(h.xy); float d = max(dot(ah, vec2(.5, .8660254)), ah.x); c *= smoothstep(.5, .47, d); }
  fragColor = c; }`,
  },
  {
    id: 'inner_pinch_bulge', name: 'Inner Pinch/Bulge', cat: D,
    params: [F('strength', 'Strength', 50, -100, 100), PCT('size', 'Size', 100, 1, 200)],
    frag: `void main(){
  vec2 lp = LPX(); vec2 P = (U2L(v_uv) - .5) * lp; float R = min(lp.x, lp.y) * .5 * p_size / 100.; float r = length(P);
  if (r < R && r > 0.) { float k = r / R; float s = p_strength / 100.; P *= s >= 0. ? mix(1., k, s) : mix(1., 1. / max(sqrt(k), .2), -s) ; }
  fragColor = LT(P / lp + .5);
}`,
  },
  {
    id: 'omino_glass', name: 'Omino Glass', cat: D,
    params: [PT('center', 'Center'), PX('radius', 'Radius', 260, 1, 4000), PCT('refraction', 'Refraction', 60, -200, 200), PCT('chroma', 'Color fringe', 40, 0, 200), PCT('rim', 'Rim light', 50), COL('tint', 'Tint', '#ffffff')],
    frag: `void main(){
  vec2 P = (v_uv - p_center) * u_res; float R = max(p_radius, 1.); float r = length(P) / R; vec4 c = T(v_uv);
  if (r >= 1.) { fragColor = c; return; }
  float z = sqrt(1. - r * r); float k = p_refraction / 100. * (1. - z); float ch = p_chroma / 100. * .08 * r;
  vec4 cr = TB(p_center + P * (1. - k - ch) / u_res); vec4 cg = TB(p_center + P * (1. - k) / u_res); vec4 cb = TB(p_center + P * (1. - k + ch) / u_res);
  vec3 col = vec3(cr.r, cg.g, cb.b) * p_tint.rgb; float rim = pow(r, 6.) * p_rim / 100.; float sp = smoothstep(.25, 0., length(P / R - vec2(-.35, .35))) * p_rim / 100.;
  float a = max(cg.a, max(cr.a, cb.a)); float edge = smoothstep(1., .985, r);
  fragColor = mix(c, vec4(col + (rim + sp) * vec3(1.), max(a, rim)), edge);
}`,
  },
  {
    id: 'pixelate', name: 'Pixelate', cat: D,
    params: [PX('size', 'Cell size', 24, 1, 1000), SEL('shape', 'Cell shape', ['Square', 'Circle', 'Hexagon', 'Diamond']), PCT('gap', 'Gap', 0, 0, 90)],
    frag: `${HEX}
void main(){
  float S = max(p_size, 1.); vec2 P = toPx(v_uv); int sh = int(p_shape + .5); vec2 ctr; float d;
  if (sh == 2) { vec4 h = HEXC(P / S); ctr = (P / S - h.xy) * S; vec2 ah = abs(h.xy); d = max(dot(ah, vec2(.5, .8660254)), ah.x) * 2.; }
  else { ctr = (floor(P / S) + .5) * S; vec2 q = (P - ctr) / S; d = sh == 1 ? length(q) * 2. : sh == 3 ? (abs(q.x) + abs(q.y)) * 2. : max(abs(q.x), abs(q.y)) * 2.; }
  float lim = 1. - p_gap / 100.; float aa = 1.5 / S; float m = (sh == 0 && p_gap <= 0.) ? 1. : 1. - smoothstep(lim - aa, lim + aa, d);
  fragColor = TB(fromPx(ctr)) * m;
}`,
  },
  {
    id: 'polar_displacement', name: 'Polar Displacement Map', cat: D,
    params: [SEL('source', 'Map', ['Background brightness', 'Layer brightness']), PX('radial', 'Radial amount', 60, -1000, 1000), ANG('angular', 'Angular amount', 20, -360, 360), PT('center', 'Center')],
    frag: `void main(){
  float m = luma((p_source < .5 ? BG(v_uv) : unpre(T(v_uv))).rgb) - .5;
  vec2 P = (v_uv - p_center) * u_res; float r = length(P) + m * 2. * p_radial; float a = atan(P.y, P.x) + m * 2. * radians(p_angular);
  fragColor = TB(p_center + vec2(cos(a), sin(a)) * max(r, 0.) / u_res);
}`,
  },
  {
    id: 'squeeze', name: 'Squeeze', cat: D,
    params: [PCT('amount', 'Squeeze', 50, -100, 90), SEL('axis', 'Direction', ['Horizontal', 'Vertical'])],
    frag: `void main(){
  vec2 s = U2L(v_uv) - .5; float k = p_amount / 100.;
  if (p_axis < .5) s.x /= max(1. - k * (1. - 4. * s.y * s.y), .05); else s.y /= max(1. - k * (1. - 4. * s.x * s.x), .05);
  fragColor = LT(s + .5);
}`,
  },
  {
    id: 'stretch_segment', name: 'Stretch Segment', cat: D,
    params: [PX('position', 'Position', 0, -4000, 4000), PX('length', 'Stretch length', 200, 0, 4000), ANG('angle', 'Angle', 0), BOOL('both', 'Stretch both ways', false)],
    frag: `void main(){
  vec2 P = toPx(v_uv); vec2 d = vec2(cos(radians(p_angle)), -sin(radians(p_angle))); float x = dot(P, d) - p_position; float L = p_length; float xs = x;
  if (p_both > .5) { float h = L * .5; xs = x > h ? x - h : x < -h ? x + h : 0.; }
  else if (x > 0.) xs = x < L ? 0. : x - L;
  fragColor = TB(fromPx(P - d * (x - xs)));
}`,
  },
  {
    id: 'tile_rotate', name: 'Tile Rotate', cat: D,
    params: [PX('size', 'Tile size', 160, 4, 2000), ANG('angle', 'Rotation', 90), PCT('random', 'Random', 0), SEED()],
    frag: `void main(){ float S = max(p_size, 1.); vec2 P = toPx(v_uv) / S; vec2 id = floor(P); vec2 c = id + .5;
  float a = radians(p_angle) * mix(1., floor(hash(id + p_seed) * 4.) - 1.5, p_random / 100.);
  fragColor = TB(fromPx((c + rot2(P - c, -a)) * S)); }`,
  },
  {
    id: 'tile_shift', name: 'Tile Shift', cat: D,
    params: [PX('size', 'Tile size', 120, 4, 2000), PX('shift', 'Shift', 60, -2000, 2000), SEL('mode', 'Shift', ['Rows', 'Columns']), PCT('random', 'Random', 50), F('speed', 'Change speed', 0, 0, 30), SEED()],
    frag: `void main(){ float S = max(p_size, 1.); vec2 P = toPx(v_uv); float tt = floor(u_time * p_speed);
  float id = p_mode < .5 ? floor(P.y / S) : floor(P.x / S); float r = mix(mod(id, 2.) * 2. - 1., hash(vec2(id, tt + p_seed)) * 2. - 1., p_random / 100.);
  vec2 off = p_mode < .5 ? vec2(p_shift * r, 0.) : vec2(0., p_shift * r);
  fragColor = TB(fromPx(P - off)); }`,
  },
  {
    // Like Pinch/Bulge, but the warp eases in from the edge of the radius and is flat at the centre (a lens, not a point).
    // Each pixel samples from r * (1 - a (1 - k^2)^2): zoom (1 - a) at the centre, none at the edge, no kink at either.
    id: 'wide_angle', name: 'Wide Angle', cat: D,
    // negative strength samples past the frame: Edges fills that instead of leaving gaps
    params: [F('strength', 'Strength', 50, -100, 100), PX('radius', 'Radius', 700, 1, 4000), PT('center', 'Center'), EDGES(2), F('crop', 'Crop', 1, 1, 5, { step: 0.01 })],
    // Crop zooms in around the frame centre, like Tiles' Crop, to push the filled edge out of view
    frag: `void main(){
  vec2 c = p_center * u_res; vec2 p = v_uv * u_res - c; float r = length(p); float R = max(p_radius, 1.);
  if (r < R) { float k = r / R; float w = 1. - k * k; p *= 1. - clamp(p_strength / 100., -1., 1.) * .85 * w * w; }
  fragColor = EDGE(.5 + ((p + c) / u_res - .5) / max(p_crop, 1.), p_edges);
}`,
  },
];
