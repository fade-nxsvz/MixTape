// 3D & Perspective: the layer is wrapped onto a ray-marched 3D object (or a page curl / tunnel), lit with one light.
import { F, INT, PX, PCT, ANG, COL, BOOL, SEL } from './core.js';

const D3 = '3D & Perspective';
const COMMON = (rx, ry, rz = 0) => [ANG('rx', 'Rotation X', rx), ANG('ry', 'Rotation Y', ry), ANG('rz', 'Rotation Z', rz), PCT('size', 'Size', 100, 1, 400),
  PCT('persp', 'Perspective', 40), ANG('light', 'Light angle', 135), PCT('ambient', 'Ambient light', 45), PCT('spec', 'Shine', 25), INT('tile', 'Texture repeat', 1, 1, 8),
  COL('base', 'Color where layer is transparent', '#9a9aa6'), PCT('fillT', 'Fill transparent areas', 100)];

const LIB = `
float dot2(vec2 v){ return dot(v, v); }
float sdBox(vec3 p, vec3 b){ vec3 q = abs(p) - b; return length(max(q, 0.)) + min(max(q.x, max(q.y, q.z)), 0.); }
float sdHeart2(vec2 p){ p.x = abs(p.x); if (p.y + p.x > 1.) return sqrt(dot2(p - vec2(.25, .75))) - sqrt(2.) / 4.;
  return sqrt(min(dot2(p - vec2(0., 1.)), dot2(p - .5 * max(p.x + p.y, 0.)))) * sign(p.x - p.y); }
float sdStar2(vec2 p, float r, float n, float m){ float an = PI / n; float en = PI / m; vec2 acs = vec2(cos(an), sin(an)); vec2 ecs = vec2(cos(en), sin(en));
  float bn = mod(atan(p.x, p.y), 2. * an) - an; p = length(p) * vec2(cos(bn), abs(sin(bn))); p -= r * acs; p += ecs * clamp(-dot(p, ecs), 0., r * acs.y / ecs.y); return length(p) * sign(p.x); }
float extrude(float d2, float z, float h){ vec2 w = vec2(d2, abs(z) - h); return min(max(w.x, w.y), 0.) + length(max(w, 0.)); }
float sdPyr(vec3 p, float h){ float m2 = h * h + .25; p.xz = abs(p.xz); p.xz = (p.z > p.x) ? p.zx : p.xz; p.xz -= .5;
  vec3 q = vec3(p.z, h * p.y - .5 * p.x, h * p.x + .5 * p.y); float s = max(-q.x, 0.); float t = clamp((q.y - .5 * p.z) / (m2 + .25), 0., 1.);
  float a = m2 * (q.x + s) * (q.x + s) + q.y * q.y; float b = m2 * (q.x + .5 * t) * (q.x + .5 * t) + (q.y - m2 * t) * (q.y - m2 * t);
  float d2 = min(q.y, -q.x * m2 - q.y * .5) > 0. ? 0. : min(a, b); return sqrt((d2 + q.z * q.z) / m2) * sign(max(q.z, -p.y)); }
float sdHex(vec3 p, vec2 h){ vec3 k = vec3(-.8660254, .5, .57735); p = abs(p); p.xy -= 2. * min(dot(k.xy, p.xy), 0.) * k.xy;
  vec2 d = vec2(length(p.xy - vec2(clamp(p.x, -k.z * h.x, k.z * h.x), h.x)) * sign(p.y - h.x), p.z - h.y); return min(max(d.x, d.y), 0.) + length(max(d, 0.)); }
float sdFrame(vec3 p, vec3 b, float e){ p = abs(p) - b; vec3 q = abs(p + e) - e;
  return min(min(length(max(vec3(p.x, q.y, q.z), 0.)) + min(max(p.x, max(q.y, q.z)), 0.), length(max(vec3(q.x, p.y, q.z), 0.)) + min(max(q.x, max(p.y, q.z)), 0.)), length(max(vec3(q.x, q.y, p.z), 0.)) + min(max(q.x, max(q.y, p.z)), 0.)); }
mat3 RX(float a){ float c = cos(a); float s = sin(a); return mat3(1., 0., 0., 0., c, s, 0., -s, c); }
mat3 RY(float a){ float c = cos(a); float s = sin(a); return mat3(c, 0., -s, 0., 1., 0., s, 0., c); }
mat3 RZ(float a){ float c = cos(a); float s = sin(a); return mat3(c, s, 0., -s, c, 0., 0., 0., 1.); }
vec2 BOXMAP(vec3 p, vec3 n, vec3 e){ vec3 a = abs(n); vec3 q = p / e;
  if (a.z >= a.x && a.z >= a.y) return vec2(q.x * sign(n.z), q.y) * .5 + .5;
  if (a.x >= a.y) return vec2(-q.z * sign(n.x), q.y) * .5 + .5;
  return vec2(q.x, -q.z * sign(n.y)) * .5 + .5; }
vec2 SPHMAP(vec3 p){ vec3 d = normalize(p); return vec2(atan(d.x, d.z) / TAU + .5, asin(clamp(d.y, -1., 1.)) / PI + .5); }
vec2 CYLMAP(vec3 p, vec3 n, float h, float r){ if (abs(n.y) > .9) return p.xz / r * .5 + .5; return vec2(atan(p.x, p.z) / TAU + .5, p.y / h * .5 + .5); }
`;

// sdf: GLSL body returning distance for p (object units, about 1 = half the layer's short side).
// map: GLSL body returning texture coords (vec2) for hit point p with object normal n. bound: bounding sphere radius.
const SDF3D = (sdf, map, bound = '2.') => `${LIB}
vec2 ASPL(){ vec2 lp = LPX(); return lp / max(lp.x, lp.y); }
float SDF(vec3 p){ ${sdf} }
vec3 NRM(vec3 p){ vec2 e = vec2(1.5e-3, 0.); return normalize(vec3(SDF(p + e.xyy) - SDF(p - e.xyy), SDF(p + e.yxy) - SDF(p - e.yxy), SDF(p + e.yyx) - SDF(p - e.yyx))); }
vec2 MAPUV(vec3 p, vec3 n){ ${map} }
void main(){
  vec2 lp = LPX(); float R = max(max(lp.x, lp.y) * .5 * p_size / 100., 1.);
  vec2 o = (v_uv - u_lc) * u_res / R; float cam = mix(30., 2.6, p_persp / 100.);
  vec3 ro = vec3(0., 0., cam); vec3 rd = normalize(vec3(o * (cam - 0.) / cam, 0.) - ro + vec3(0., 0., 0.));
  rd = normalize(vec3(o, 0.) - ro);
  mat3 M = RZ(radians(-p_rz)) * RY(radians(p_ry)) * RX(radians(-p_rx)); mat3 Mi = transpose(M);
  vec3 ro2 = Mi * ro; vec3 rd2 = Mi * rd; float BR = ${bound};
  float b = dot(ro2, rd2); float cc = dot(ro2, ro2) - BR * BR; float h = b * b - cc;
  if (h < 0.) { fragColor = vec4(0.); return; }
  float t = max(-b - sqrt(h), 0.); float tmax = -b + sqrt(h); bool hit = false;
  for (int i = 0; i < 160; i++) { float d = SDF(ro2 + rd2 * t); if (d < 6e-4 * t) { hit = true; break; } t += d * .9; if (t > tmax) break; }
  if (!hit) { fragColor = vec4(0.); return; }
  vec3 p = ro2 + rd2 * t; vec3 n = NRM(p); vec2 st = fract(MAPUV(p, n) * p_tile);
  vec4 tex = unpre(LT(clamp(st, .001, .999)));
  vec3 alb = mix(p_base.rgb, tex.rgb, tex.a); float a = mix(tex.a, 1., p_fillT / 100.); if (a <= .002) { fragColor = vec4(0.); return; }
  vec3 nw = M * n; vec3 L = normalize(vec3(cos(radians(p_light)), sin(radians(p_light)), 1.1));
  float dif = max(dot(nw, L), 0.); float sp = pow(max(dot(reflect(-L, nw), -rd), 0.), 28.) * p_spec / 100.;
  vec3 col = alb * (p_ambient / 100. + (1. - p_ambient / 100.) * dif * 1.15) + sp;
  fragColor = pre(vec4(clamp(col, 0., 1.), a));
}`;

const BOXN = 'vec2 A = ASPL();';
export const THREED_FX = [
  { id: 'box', name: 'Box', cat: D3, params: [...COMMON(25, 35), PCT('depth', 'Depth', 40, 1, 400)],
    frag: SDF3D(`${BOXN} return sdBox(p, vec3(A, p_depth / 100. * min(A.x, A.y))) - .01;`, `${BOXN} return BOXMAP(p, n, vec3(A, p_depth / 100. * min(A.x, A.y)));`, '2.') },
  { id: 'cube', name: 'Cube', cat: D3, params: COMMON(25, 35),
    frag: SDF3D('return sdBox(p, vec3(.62)) - .01;', 'return BOXMAP(p, n, vec3(.62));') },
  { id: 'cylinder', name: 'Cylinder', cat: D3, params: [...COMMON(20, 0, 30), PCT('radius', 'Radius', 40, 5, 100)],
    frag: SDF3D('float r = p_radius / 100.; vec2 d = abs(vec2(length(p.xz), p.y)) - vec2(r, .95); return min(max(d.x, d.y), 0.) + length(max(d, 0.));', 'return CYLMAP(p, n, .95, p_radius / 100.);') },
  { id: 'ellipsoid', name: 'Ellipsoid', cat: D3, params: [...COMMON(15, 20, 20), PCT('rx2', 'Width', 95, 5, 100), PCT('ry2', 'Height', 60, 5, 100), PCT('rz2', 'Depth', 60, 5, 100)],
    frag: SDF3D('vec3 r = vec3(p_rx2, p_ry2, p_rz2) / 100.; float k0 = length(p / r); float k1 = length(p / (r * r)); return k0 * (k0 - 1.) / max(k1, 1e-4);', 'return SPHMAP(p / (vec3(p_rx2, p_ry2, p_rz2) / 100.));') },
  { id: 'heart3d', name: 'Heart', cat: D3, params: [...COMMON(0, 25), PCT('puff', 'Puffiness', 35, 5, 100)],
    frag: SDF3D('vec2 q = p.xy * 1.05 + vec2(0., .55); return extrude(sdHeart2(q) / 1.05 + p_puff / 400., p.z, .02) - p_puff / 400.;', 'return SPHMAP(p * vec3(1., 1., 2.));') },
  { id: 'hex_prism', name: 'Hexagonal Prism', cat: D3, params: [...COMMON(20, 30), PCT('depth', 'Depth', 40, 1, 200)],
    frag: SDF3D('return sdHex(p, vec2(.8, p_depth / 100.)) - .01;', 'return abs(n.z) > .7 ? p.xy * .58 + .5 : CYLMAP(p.xzy, n.xzy, p_depth / 100., .8);') },
  { id: 'hollow_box', name: 'Hollow Box', cat: D3, params: [...COMMON(25, 35), PCT('thick', 'Frame thickness', 12, 1, 50)],
    frag: SDF3D('return sdFrame(p, vec3(.6), p_thick / 100. * .6) - .005;', 'return BOXMAP(p, n, vec3(.6));') },
  { id: 'octahedron', name: 'Octahedron', cat: D3, params: COMMON(15, 30),
    frag: SDF3D('vec3 q = abs(p); return (q.x + q.y + q.z - 1.) * .57735027;', 'return SPHMAP(p);') },
  { id: 'pyramid', name: 'Pyramid', cat: D3, params: [...COMMON(15, 30), PCT('height', 'Height', 100, 10, 300)],
    frag: SDF3D('float h = p_height / 100.; return sdPyr((p + vec3(0., h * .55, 0.)) / 1.3, h / 1.3 * 1.) * 1.3;', 'return BOXMAP(p, n, vec3(.65, p_height / 100. * .65, .65));') },
  { id: 'ring3d', name: 'Ring', cat: D3, params: [...COMMON(60, 0, 20), PCT('radius', 'Radius', 70, 10, 100), PCT('thick', 'Thickness', 10, 1, 60), PCT('height', 'Height', 25, 1, 100)],
    frag: SDF3D('vec2 d = vec2(abs(length(p.xz) - p_radius / 100.) - p_thick / 200., abs(p.y) - p_height / 200.); return min(max(d.x, d.y), 0.) + length(max(d, 0.)) - .005;', 'return vec2(atan(p.x, p.z) / TAU + .5, p.y / (p_height / 100.) + .5);') },
  { id: 'spherize', name: 'Spherize', cat: D3, params: [...COMMON(0, 0), F('spin', 'Spin (° / s)', 0, -720, 720)],
    frag: SDF3D('return length(p) - .95;', 'vec3 q = p; q.xz = rot2(q.xz, radians(u_time * p_spin)); return SPHMAP(q);') },
  { id: 'star_polyhedron', name: 'Star Polyhedron', cat: D3, params: [...COMMON(10, 25), INT('points', 'Points', 5, 3, 12), PCT('inner', 'Inner radius', 45, 10, 95), PCT('depth', 'Depth', 50, 5, 200)],
    frag: SDF3D('float k = p_depth / 100.; float d2 = sdStar2(p.xy, .95, p_points, 2. + (1. - p_inner / 100.) * (p_points - 2.)); return (abs(p.z) + k * d2) / sqrt(1. + k * k);', 'return p.xy * .52 + .5;') },
  { id: 'star_prism', name: 'Star Prism', cat: D3, params: [...COMMON(15, 30), INT('points', 'Points', 5, 3, 12), PCT('inner', 'Inner radius', 45, 10, 95), PCT('depth', 'Depth', 25, 1, 200)],
    frag: SDF3D('return extrude(sdStar2(p.xy, .95, p_points, 2. + (1. - p_inner / 100.) * (p_points - 2.)), p.z, p_depth / 100.) - .01;', 'return abs(n.z) > .6 ? p.xy * .52 + .5 : vec2(atan(p.x, p.y) / TAU + .5, p.z / max(p_depth / 100., .01) * .5 + .5);') },
  { id: 'three_axis_cross', name: 'Three-axis Cross', cat: D3, params: [...COMMON(25, 35), PCT('thick', 'Arm thickness', 25, 5, 80)],
    frag: SDF3D('float t = p_thick / 100.; return min(min(sdBox(p, vec3(.95, t, t)), sdBox(p, vec3(t, .95, t))), sdBox(p, vec3(t, t, .95))) - .01;', 'return BOXMAP(p, n, vec3(.95));') },
  { id: 'torus', name: 'Torus', cat: D3, params: [...COMMON(60, 0, 15), PCT('radius', 'Ring radius', 65, 10, 100), PCT('tube', 'Tube radius', 28, 5, 80), F('spin', 'Spin (° / s)', 0, -720, 720)],
    frag: SDF3D('vec2 q = vec2(length(p.xz) - p_radius / 100., p.y); return length(q) - p_tube / 100.;', 'vec3 s = p; s.xz = rot2(s.xz, radians(u_time * p_spin)); return vec2(atan(s.x, s.z) / TAU + .5, atan(s.y, length(s.xz) - p_radius / 100.) / TAU + .5);') },
  {
    id: 'flip_layer', name: 'Flip Layer', cat: D3,
    params: [ANG('rx', 'Flip vertical', 0, -360, 360), ANG('ry', 'Flip horizontal', 45, -360, 360), PCT('persp', 'Perspective', 50), SEL('back', 'Back side', ['Mirrored image', 'Same image', 'Hidden', 'Solid color']), COL('backColor', 'Back color', '#3a3a44'), PCT('shade', 'Shading', 30)],
    frag: `${LIB}
void main(){
  vec2 lp = LPX(); float R = max(lp.x, lp.y) * .5; vec2 o = (v_uv - u_lc) * u_res / R; float cam = mix(40., 2.2, p_persp / 100.);
  vec3 ro = vec3(0., 0., cam); vec3 rd = normalize(vec3(o, 0.) - ro); mat3 M = RY(radians(p_ry)) * RX(radians(-p_rx)); vec3 n = M * vec3(0., 0., 1.);
  float den = dot(rd, n); if (abs(den) < 1e-6) { fragColor = vec4(0.); return; } float t = -dot(ro, n) / den; if (t <= 0.) { fragColor = vec4(0.); return; }
  vec3 X = transpose(M) * (ro + rd * t); vec2 s = X.xy * R / lp + .5; bool front = dot(-rd, n) > 0.; int bk = int(p_back + .5);
  // Seen from behind, the layer is already mirrored (like a picture on glass), which is what a real flip shows.
  // "Same image" turns it back the readable way, along the axis that turned it over.
  if (!front) { if (bk == 2) { fragColor = vec4(0.); return; } if (bk == 1) { if (cos(radians(p_rx)) < 0. && cos(radians(p_ry)) >= 0.) s.y = 1. - s.y; else s.x = 1. - s.x; } }
  if (!INB(s)) { fragColor = vec4(0.); return; }
  vec4 c = LT(s); if (!front && bk == 3) c = vec4(p_backColor.rgb, 1.) * LT(s).a;
  float sh = 1. - p_shade / 100. * (1. - abs(dot(rd, n))); fragColor = vec4(c.rgb * sh, c.a);
}`,
  },
  {
    id: 'page_curl', name: 'Page Curl', cat: D3,
    params: [PCT('progress', 'Curl', 35), ANG('angle', 'Direction', 135), PX('radius', 'Curl radius', 60, 1, 1000), SEL('back', 'Back side', ['Faded image', 'Solid color']), COL('backColor', 'Back color', '#f2f2f2'), PCT('shadow', 'Shadow', 50)],
    frag: `void main(){
  vec2 lp = LPX(); vec2 P = (U2L(v_uv) - .5) * lp; vec2 d = vec2(cos(radians(p_angle)), sin(radians(p_angle))); float ext = dot(abs(d), lp * .5); float r = max(p_radius, 1.);
  float fold = mix(ext, -ext - PI * r, p_progress / 100.); float x = dot(P, d) - fold; vec4 col = vec4(0.);
  float xb = x <= 0. ? PI * r - x : (x < r ? r * (PI - asin(clamp(x / r, -1., 1.))) : -1.);
  if (xb >= 0.) { vec2 sb = (P + d * (xb - x)) / lp + .5; if (INB(sb)) { vec4 c = LT(sb); vec3 bc = p_back < .5 ? mix(c.rgb, vec3(c.a), .65) : p_backColor.rgb * c.a;
    float shade = x > 0. ? .75 + .25 * sqrt(max(0., 1. - x * x / (r * r))) : 1.; fragColor = vec4(bc * shade, c.a); return; } }
  float xf = x <= 0. ? x : (x < r ? r * asin(clamp(x / r, -1., 1.)) : -1e9);
  if (xf > -1e8) { vec2 sf = (P + d * (xf - x)) / lp + .5; col = LT(sf); if (x > 0.) col.rgb *= .85 + .15 * cos(asin(clamp(x / r, -1., 1.))); }
  float sh = x < 0. ? exp(x / (r * .6)) * p_shadow / 100. * .6 : 0.; col.rgb *= 1. - sh;
  fragColor = col;
}`,
  },
  {
    id: 'raster_extrude', name: 'Raster Extrude', cat: D3,
    params: [ANG('rx', 'Rotation X', 20), ANG('ry', 'Rotation Y', 30), ANG('rz', 'Rotation Z', 0), PX('depth', 'Depth', 120, 1, 2000), PCT('persp', 'Perspective', 40),
      COL('side', 'Side color', '#7f7f8c'), PCT('sideTex', 'Use layer color on sides', 60), ANG('light', 'Light angle', 135), PCT('ambient', 'Ambient light', 45)],
    frag: `${LIB}
float OCC(vec3 p, vec2 lp, float hd){ if (abs(p.z) > hd) return 0.; vec2 s = p.xy / lp + .5; if (!INB(s)) return 0.; return LT(s).a; }
void main(){
  vec2 lp = LPX(); float hd = p_depth * .5; float D = mix(40., 2.6, p_persp / 100.) * max(lp.x, lp.y) * .5;
  vec2 o = (v_uv - u_lc) * u_res; vec3 ro = vec3(0., 0., D); vec3 rd = normalize(vec3(o, 0.) - ro);
  mat3 M = RZ(radians(-p_rz)) * RY(radians(p_ry)) * RX(radians(-p_rx)); mat3 Mi = transpose(M); vec3 r0 = Mi * ro; vec3 r1 = Mi * rd;
  vec3 bmin = vec3(-lp * .5, -hd); vec3 bmax = vec3(lp * .5, hd); vec3 inv = 1. / r1; vec3 t0 = (bmin - r0) * inv; vec3 t1 = (bmax - r0) * inv;
  vec3 tn = min(t0, t1); vec3 tf = max(t0, t1); float ta = max(max(tn.x, tn.y), tn.z); float tb = min(min(tf.x, tf.y), tf.z);
  if (tb < max(ta, 0.)) { fragColor = vec4(0.); return; }
  ta = max(ta, 0.); float stp = (tb - ta) / 160.; float t = ta; bool hit = false;
  for (int i = 0; i <= 160; i++) { if (OCC(r0 + r1 * t, lp, hd + .5) > .5) { hit = true; break; } t += stp; }
  if (!hit) { fragColor = vec4(0.); return; }
  float lo = t - stp; float hi = t; for (int k = 0; k < 6; k++) { float m = (lo + hi) * .5; if (OCC(r0 + r1 * m, lp, hd + .5) > .5) hi = m; else lo = m; }
  vec3 p = r0 + r1 * hi; vec2 s = p.xy / lp + .5; vec4 tex = unpre(LT(s)); vec3 n; vec3 alb;
  if (abs(abs(p.z) - hd) < max(stp * 2., 1.)) { n = vec3(0., 0., sign(p.z)); alb = tex.rgb; }
  else { vec2 e = 1.5 / lp; vec2 g = vec2(LT(s + vec2(e.x, 0.)).a - LT(s - vec2(e.x, 0.)).a, LT(s + vec2(0., e.y)).a - LT(s - vec2(0., e.y)).a);
    n = normalize(vec3(-g, 0.) + 1e-5); alb = mix(p_side.rgb, tex.rgb, p_sideTex / 100.) * .85; }
  vec3 L = normalize(vec3(cos(radians(p_light)), sin(radians(p_light)), 1.1)); float dif = max(dot(M * n, L), 0.);
  fragColor = pre(vec4(clamp(alb * (p_ambient / 100. + (1. - p_ambient / 100.) * dif * 1.15), 0., 1.), 1.));
}`,
  },
  {
    id: 'tunnel', name: 'Tunnel', cat: D3,
    params: [F('speed', 'Speed', 0.5, -10, 10, { step: 0.05 }), F('spin', 'Twist speed', 0, -5, 5, { step: 0.05 }), F('depth', 'Texture depth', 1, 0.1, 10), INT('tile', 'Texture repeat', 2, 1, 12), PCT('fog', 'Center fog', 60), COL('fogColor', 'Fog color', '#000000')],
    frag: `void main(){
  vec2 lp = LPX(); vec2 P = (U2L(v_uv) - .5) * lp / (min(lp.x, lp.y) * .5); float r = max(length(P), 1e-3); float a = atan(P.y, P.x);
  vec2 st = vec2(a / TAU * p_tile + u_time * p_spin, p_depth / r + u_time * p_speed); vec4 c = unpre(LT(fract(st)));
  float f = smoothstep(0., .6, r) ; vec3 col = mix(p_fogColor.rgb, c.rgb, mix(1., f, p_fog / 100.));
  fragColor = pre(vec4(col, max(c.a, p_fog / 100. * (1. - f))));
}`,
  },
];
