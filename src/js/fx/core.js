// Shared pieces for effect definitions: parameter helpers, the GLSL prelude and pass templates.
//
// An effect is { id, name, cat, params, frag | passes, ... } and may also carry:
//   xform(P, ctx)  -> { pre, post, opacity }   moves the layer itself (Move & Transform effects)
//   text(P, t, ctx) -> text                     changes a text layer before it is drawn
//   shape(P, sh, ctx) -> shape                  changes a shape layer before it is drawn (then frag is skipped)
//   special: 'motion' | 'echo' | 'timequant'    handled by the renderer
// Point params are offsets from the layer's anchor in canvas pixels (x right, y down) unless abs:true.
import { hexToRgba } from '../util.js';
import { PRELUDE as BASE, GBLUR, H, V, COLOR, GEN, GEN_PARAMS } from './legacy.js';

export { GBLUR, H, V, COLOR, GEN, GEN_PARAMS };

export const F = (k, n, d, min, max, o = {}) => ({ k, n, t: 'f', d, min, max, step: o.step ?? (max - min > 20 ? 1 : 0.01), ...o });
export const INT = (k, n, d, min, max, o = {}) => F(k, n, d, min, max, { step: 1, ...o });
export const PX = (k, n, d, min, max, o = {}) => F(k, n, d, min, max, { px: true, unit: 'px', ...o });
export const PCT = (k, n, d, min = 0, max = 100, o = {}) => F(k, n, d, min, max, { unit: '%', ...o });
export const ANG = (k, n, d, min = -360, max = 360) => ({ k, n, t: 'f', d, min, max, step: 1, unit: '°' });
export const HZ = (k, n, d, min = 0, max = 20) => F(k, n, d, min, max, { unit: 'Hz', step: 0.05 });
export const COL = (k, n, hex) => ({ k, n, t: 'c', d: hexToRgba(hex) });
export const PT = (k, n, d = [0, 0]) => ({ k, n, t: 'p', d });
export const BOOL = (k, n, d = false) => ({ k, n, t: 'b', d });
export const SEL = (k, n, opts, d = 0) => ({ k, n, t: 's', opts, d });
export const STR = (k, n, d = '') => ({ k, n, t: 'str', d });
export const LAYER = (k, n) => ({ k, n, t: 'l', d: '' });
// distOut / distIn below search 768 places for every pixel, which is slow at large radii. For an effect that uses one of
// them on its own pixel, this makes a map first instead: every pixel learns its nearest seed (a pixel of the shape, or
// for distIn one outside it) in 12 light passes (jump flooding), and the effect reads one value. Seeds are packed as two
// bytes per axis, so the map also works in 8-bit targets.
const SEEDS = `vec2 GETS(vec4 c){ vec4 b = floor(c * 255. + .5); return vec2(b.x * 256. + b.y, b.z * 256. + b.w); }
vec4 PUTS(vec2 s){ return vec4(floor(s.x / 256.), mod(s.x, 256.), floor(s.y / 256.), mod(s.y, 256.)) / 255.; }
const vec2 NONE = vec2(65535.);
`;
export function withDistMap(frag) {
  const inside = frag.includes('distIn(');
  const seed = `${SEEDS}void main(){ float a = texelFetch(u_tex, ivec2(gl_FragCoord.xy), 0).a; fragColor = PUTS(a ${inside ? '<=' : '>'} .5 ? floor(gl_FragCoord.xy) : NONE); }`;
  const step = `${SEEDS}void main(){ ivec2 p = ivec2(gl_FragCoord.xy); ivec2 top = ivec2(u_res) - 1; vec2 best = NONE; float bd = 1e12; int st = int(u_dir.x);
  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) { ivec2 q = p + ivec2(i, j) * st; if (any(lessThan(q, ivec2(0))) || any(greaterThan(q, top))) continue;
    vec2 s = GETS(texelFetch(u_tex, q, 0)); if (s.x > 60000.) continue; vec2 d = s - vec2(p); float l = dot(d, d); if (l < bd) { bd = l; best = s; } }
  fragColor = PUTS(best); }`;
  // the seed pixel's own coverage places the edge inside it, which keeps the distance smooth along curves
  const read = `${SEEDS}float DMAP(float R){ vec2 p = floor(gl_FragCoord.xy); float me = texelFetch(u_tex, ivec2(p), 0).a; if (me ${inside ? '<=' : '>'} .5) return 0.;
  vec2 s = GETS(texelFetch(u_aux, ivec2(p), 0)); float d = R;
  if (s.x < 60000.) { float a = texelFetch(u_tex, ivec2(s), 0).a; d = max(.01, length(s - p) - ${inside ? '(.5 - a)' : '(a - .5)'}); }
  ${inside ? 'vec2 q = p + .5; vec2 e = min(q, u_res - q); d = min(d, min(e.x, e.y));' : ''}
  return min(d, R); }
`;
  const steps = [1024, 512, 256, 128, 64, 32, 16, 8, 4, 2, 1, 1];
  return [{ frag: seed }, ...steps.map((n) => ({ frag: step, u: { u_dir: [n, 0] }, drop: true })), { in: -1, aux: [steps.length], frag: read + frag.replace(/dist(Out|In)\(v_uv, /g, 'DMAP(') }];
}

export const EDGES = (d = 0) => SEL('edges', 'Edges', ['Transparent', 'Repeat edge pixels', 'Mirror', 'Tile'], d);
export const SEED = () => INT('seed', 'Seed', 0, 0, 100);

export const BLUR = (r, src = 'TB') => [{ u: H, frag: GBLUR(r, src) }, { u: V, frag: GBLUR(r, src) }];
export const BLUR_FROM = (i, r, src = 'TB') => [{ in: i, u: H, frag: GBLUR(r, src) }, { u: V, frag: GBLUR(r, src) }];

export const PRELUDE = `${BASE}
uniform sampler2D u_bg;
uniform sampler2D u_flat;
uniform float u_hasflat;
uniform vec2 u_lc;
uniform vec2 u_lx;
uniform vec2 u_ly;
uniform vec2 u_la;
uniform float u_dur;
uniform float u_fps;
vec4 BG(vec2 uv){ return (uv.x < 0. || uv.y < 0. || uv.x > 1. || uv.y > 1.) ? vec4(0.) : texture(u_bg, uv); }
vec2 L2U(vec2 s){ return u_lc + (s.x - .5) * u_lx + (s.y - .5) * u_ly; }
vec2 U2L(vec2 uv){
  vec2 d = uv - u_lc; float det = u_lx.x * u_ly.y - u_lx.y * u_ly.x;
  if (abs(det) < 1e-12) return vec2(-9.);
  return vec2(d.x * u_ly.y - d.y * u_ly.x, u_lx.x * d.y - u_lx.y * d.x) / det + .5;
}
bool INB(vec2 s){ return s.x >= 0. && s.y >= 0. && s.x <= 1. && s.y <= 1.; }
vec4 LT(vec2 s){ return INB(s) ? TB(L2U(s)) : vec4(0.); }
vec2 LPX(){ return max(vec2(length(u_lx * u_res), length(u_ly * u_res)), vec2(1.)); }
vec2 toPx(vec2 uv){ return (uv - u_la) * u_res; }
vec2 fromPx(vec2 p){ return u_la + p / u_res; }
vec2 hash2(vec2 p){ return vec2(hash(p), hash(p + 17.31)); }
vec4 over(vec4 top, vec4 bot){ return top + bot * (1. - top.a); }
float wave(float x, float type){
  int t = int(type + .5);
  if (t == 1) return asin(sin(x)) * 2. / PI;
  if (t == 2) return sin(x) >= 0. ? 1. : -1.;
  if (t == 3) return fract(x / TAU) * 2. - 1.;
  return sin(x);
}
vec3 voro(vec2 x){
  vec2 n = floor(x); vec2 f = fract(x); float d1 = 8.; float d2 = 8.; float id = 0.;
  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
    vec2 g = vec2(float(i), float(j)); vec2 r = g + hash2(n + g) - f; float d = dot(r, r);
    if (d < d1) { d2 = d1; d1 = d; id = hash(n + g + 3.7); } else if (d < d2) d2 = d;
  }
  return vec3(sqrt(d1), sqrt(d2), id);
}
float ridged(vec2 p, float oct){
  float s = 0.; float a = .5; float norm = 0.;
  for (int i = 0; i < 8; i++) { if (float(i) >= oct) break; float n = 1. - abs(vnoise(p) * 2. - 1.); s += a * n * n; norm += a; p = p * 2.03 + 11.7; a *= .5; }
  return s / max(norm, 1e-4);
}
float turb(vec2 p, float oct){
  float s = 0.; float a = .5; float norm = 0.;
  for (int i = 0; i < 8; i++) { if (float(i) >= oct) break; s += a * abs(vnoise(p) * 2. - 1.); norm += a; p = p * 2.03 + 5.3; a *= .5; }
  return s / max(norm, 1e-4);
}
// Approximate distance in render px from this pixel to the layer's shape (alpha > .5), searched up to R px.
float distOut(vec2 uv, float R){
  if (TB(uv).a > .5) return 0.;
  float prev = 0.;
  for (int i = 1; i <= 32; i++) {
    float r = R * float(i) / 32.;
    for (int k = 0; k < 24; k++) {
      float an = (float(k) + .5 * float(i - (i / 2) * 2)) / 24. * TAU; vec2 d = vec2(cos(an), sin(an));
      if (TB(uv + d * r / u_res).a > .5) {
        float lo = prev; float hi = r;
        for (int b = 0; b < 5; b++) { float m = (lo + hi) * .5; if (TB(uv + d * m / u_res).a > .5) hi = m; else lo = m; }
        return hi;
      }
    }
    prev = r;
  }
  return R;
}
float distIn(vec2 uv, float R){
  if (TB(uv).a <= .5) return 0.;
  float prev = 0.;
  for (int i = 1; i <= 32; i++) {
    float r = R * float(i) / 32.;
    for (int k = 0; k < 24; k++) {
      float an = (float(k) + .5 * float(i - (i / 2) * 2)) / 24. * TAU; vec2 d = vec2(cos(an), sin(an));
      if (TB(uv + d * r / u_res).a <= .5) {
        float lo = prev; float hi = r;
        for (int b = 0; b < 5; b++) { float m = (lo + hi) * .5; if (TB(uv + d * m / u_res).a <= .5) hi = m; else lo = m; }
        return hi;
      }
    }
    prev = r;
  }
  return R;
}
`;

// Copies of the layer, each placed with its own offset / rotation / scale / opacity around the layer anchor.
// `body` sets: off (px, y up), rot (radians, counter-clockwise), sc, op for copy i (fi = float(i)).
export const REPEAT = (count, body, pre = '', init = '') => `${pre}
void main(){
  vec2 P = toPx(v_uv); vec4 acc = vec4(0.); int N = int(${count});
  ${init}
  for (int i = 0; i < 128; i++) {
    if (i >= N) break;
    float fi = float(i); vec2 off = vec2(0.); float rot = 0.; float sc = 1.; float op = 1.;
    ${body}
    vec2 q = rot2(P - off, -rot) / (abs(sc) < 1e-4 ? 1e-4 : sc);
    vec4 c = TB(fromPx(q)) * clamp(op, 0., 1.);
    acc = p_order > .5 ? over(acc, c) : over(c, acc);
  }
  fragColor = acc;
}`;
export const ORDER = () => SEL('order', 'Stacking', ['Last copy on top', 'First copy on top']);

// Multiply the layer by a factor `a` computed in body (straight alpha factor).
export const ALPHA = (body, pre = '') => `${pre}
void main(){ vec4 c = T(v_uv); float a = 1.; ${body} fragColor = c * clamp(a, 0., 1.); }`;
