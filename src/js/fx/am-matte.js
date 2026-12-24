// Alight Motion controls for Opacity, Keying & Matte and Repeat. See am.js for how ADAPT / AM_FX work. The shaders are MixTape's own.
import { PT, BOOL, SEL, INT, COL, ALPHA, withDistMap } from './core.js';
import { ADAPT, AM_FX, N, P100, A, PW, YUV } from './am.js';

const O = 'Opacity';
const K = 'Keying & Matte';
const fx = (cat) => (id, replaces, name, params, frag, extra = {}) => AM_FX.push({ id, replaces, name, cat, params, ...(frag && /dist(Out|In)\(/.test(frag) ? { passes: withDistMap(frag) } : { frag }), ...extra });
const op = fx(O);
const key = fx(K);
const SC = 'length(u_res) / 1448.15';

// ---------- Opacity ----------
op('am_blink', 'blink', 'Blink', [N('freq', 'Frequency (Hz)', 2, 0.1, 16)], ALPHA('a = fract(u_time * p_freq) > .5 ? 0. : 1.;'));
op('am_flicker', 'flicker', 'Flicker',
  [N('freq', 'Frequency', 7, 0.05, 10), N('mag', 'Strength', 0.75, 0, 1), N('seed', 'Seed', 0, 0, 10), SEL('basis', 'Based on', ['Time', 'Position'])],
  // three layers of noise, each dimming the layer a little
  ALPHA(`float t = p_freq * u_time / 4.; vec3 d;
  if (p_basis < .5) d = vec3(vnoise(vec2(t, p_seed * 3.1)), vnoise(vec2(p_seed * 5.3, t * 2.)), vnoise(vec2(t * 4. + 234.3, t * 4. + 547.9 + p_seed))) * 2. - 1.;
  else { vec2 q = (u_la - .5) * u_res * p_freq / 500.; d = vec3(vnoise(q + p_seed), vnoise(q * 2. + p_seed + 74.7), vnoise(q * 4. + p_seed + 36.7)) * 2. - 1.; }
  float m = p_mag / 2.; a = (1. - m + m * d.x / 2.) * (1. - m + m * d.y) * (1. - m + m * d.z);`));
op('am_pulse_opacity', 'pulse_opacity', 'Pulse Opacity',
  [N('freq', 'Frequency (Hz)', 2, 0.1, 16), N('strength', 'Strength', 1, 0, 1), N('phase', 'Start phase', 0, 0, 2), SEL('type', 'Wave', ['Sine', 'Triangle'])],
  // one full pulse every two units of frequency x time, as in AM
  ALPHA(`float x = p_freq * u_time + p_phase; float m = p_type < .5 ? sin(x * PI) : 1. - 4. * abs(fract(x / 2.) - .5);
  a = 1. - p_strength + (m + 1.) / 2. * p_strength;`));
op('am_dissolve', 'dissolve', 'Dissolve', [N('amount', 'Strength', 0.75, 0, 1), N('seed', 'Seed', 0, 0, 5)],
  ALPHA('vec2 lp = LPX(); a = step(p_amount, hash(floor(U2L(v_uv) * lp) + p_seed * 31.97));'));
op('am_block_dissolve', 'block_dissolve', 'Block Dissolve',
  [N('amount', 'Strength', 0.75, 0, 1), N('size', 'Size', 10, 1, 500, 1), N('stretchX', 'Stretch X', 1, 0.01, 10), N('stretchY', 'Stretch Y', 1, 0.01, 10), N('seed', 'Seed', 0, 0, 5),
    N('fade', 'Fade', 0, 0, 0.5), PT('offset', 'Offset')],
  // Size blocks across the layer's short side
  ALPHA(`vec2 lp = LPX(); float ts = min(lp.x, lp.y) / max(p_size, 1.); vec2 st = (U2L(v_uv) - U2L(p_offset)) * lp / (ts * vec2(max(p_stretchX, .01), max(p_stretchY, .01)));
  float f = max(p_fade, 1e-5); a = smoothstep(p_amount - f, p_amount + f, hash(floor(st) + p_seed * 31.97));`));
ADAPT.fade_in_out = { ui: [N('in', 'Fade in (s)', 0.5, 0, 10), N('out', 'Fade out (s)', 0.5, 0, 10)], to: (P) => ({ fin: P.in, fout: P.out }) };
ADAPT.feather = { ui: [N('strength', 'Strength', 0.15, 0, 2), INT('iterations', 'Iterations', 3, 1, 5)], to: (P) => ({ radius: (P.strength * PW()) / 8 }) };

// ---------- Keying & Matte ----------
key('am_chroma_key', 'chroma_key', 'Chroma Key',
  [COL('keyColor', 'Key color', '#00FF00'), N('threshold', 'Threshold', 0.1, 0, 1), N('feather', 'Feather', 0.05, 0.01, 0.75), BOOL('defringe', 'Defringe'), BOOL('invert', 'Invert')],
  // keys on colour (hue and saturation) rather than brightness
  `${YUV}
void main(){ vec4 o = T(v_uv); vec4 u = unpre(o); float d = distance(toYUV(u.rgb).yz, toYUV(p_keyColor.rgb).yz) * 2.;
  float k = smoothstep(p_threshold - p_feather / 2., p_threshold + p_feather / 2., d); if (p_invert > .5) k = 1. - k;
  vec3 c = u.rgb; if (p_defringe > .5) c = clamp(c - p_keyColor.rgb * (1. - k), 0., 1.);
  fragColor = vec4(c, 1.) * o.a * k; }`);
key('am_luma_key', 'luma_key', 'Luma Key',
  [N('low', 'Low', 0, 0, 1), N('high', 'High', 1, 0, 1), N('feather', 'Feather', 0.05, 0, 1), BOOL('invert', 'Invert'), BOOL('weighted', 'Weighted', true)],
  // keeps the brightness range Low..High
  `void main(){ vec4 o = T(v_uv); vec3 c = unpre(o).rgb; float l = p_weighted > .5 ? luma(c) : (c.r + c.g + c.b) / 3.; float f = max(p_feather, 1e-5);
  float k = smoothstep(p_low - f, p_low, l + 1e-4) * (1. - smoothstep(p_high, p_high + f, l - 1e-4)); if (p_invert > .5) k = 1. - k;
  fragColor = o * k; }`);
key('am_matte_choker', 'matte_choker', 'Matte Choker', [N('choke', 'Choke', 5, 0, 200, 0.1), N('feather', 'Feather', 0, 0, 1), BOOL('invert', 'Invert')],
  // shrinks the layer's edge inwards by Choke
  `void main(){ vec4 o = T(v_uv); float C = p_choke * ${SC}; if (C < .5 || o.a <= 0.) { fragColor = p_invert > .5 ? vec4(0.) : o; return; }
  float k = smoothstep((1. - 1.5 / C) * (1. - p_feather), 1., distIn(v_uv, C + 1.) / C);
  fragColor = o * (p_invert > .5 ? 1. - k : k); }`);
key('am_radial_wipe', 'radial_wipe', 'Radial Wipe',
  [A('progress', 'Progress', 45, 0, 360), A('offset', 'Start angle', 0, -3600, 3600), PT('centerPoint', 'Center'), N('feather', 'Feather', 0, 0, 100),
    SEL('direction', 'Direction', ['Clockwise', 'Counter-clockwise', 'Both ways']), INT('repeatCount', 'Count', 1, 1, 16)],
  // wipes away Progress degrees, starting at the top (plus Start angle)
  ALPHA(`vec2 v = (v_uv - p_centerPoint) * u_res; float ang = degrees(atan(v.x, v.y)) - p_offset; ang = mod(mod(ang, 360.) * p_repeatCount, 360.);
  float f = max(p_feather, .01); int dr = int(p_direction + .5);
  if (dr == 1) ang = 360. - ang; else if (dr == 2) ang = 180. - abs(ang - 180.);
  float pr = dr == 2 ? p_progress / 2. : p_progress;
  a = smoothstep(pr - f * .5, pr + f * .5, ang * (360. + f) / 360.);`));
key('am_solid_matte', 'solid_matte', 'Solid Matte', [COL('color', 'Color', '#2D1EF6'), P100('alpha', 'Opacity', 100), BOOL('punchout', 'Punch out'), BOOL('screenSpace', 'Screen space')],
  // a solid colour behind the layer (filling its box, or the whole screen)
  `void main(){ vec4 o = T(v_uv); float r = p_screenSpace > .5 || INB(U2L(v_uv)) ? 1. : 0.; vec4 b = pre(p_color) * p_alpha / 100. * r;
  fragColor = p_punchout > .5 ? b * (1. - o.a) : over(o, b); }`);
key('am_vignette', 'matte_vignette', 'Vignette',
  [N('scale', 'Size', 0.95, 0.001, 2), N('roundness', 'Roundness', 1.5, 0, 9.9), N('feather', 'Feather', 0.5, 0.001, 1), N('strength', 'Strength', 0.8, 0, 1), N('tint', 'Tint', 0.2, 0, 1),
    COL('color', 'Color', '#000000'), BOOL('punchout', 'Punch out')],
  `void main(){ vec4 o = T(v_uv); vec2 st = (U2L(v_uv) - .5) * 2. / (p_scale + p_feather / 4.); float n = p_roundness + 1.;
  float d = pow(pow(abs(st.x), n) + pow(abs(st.y), n), 1. / n); float p = smoothstep(1. - p_feather, 1., d) * p_strength;
  vec3 dark = mix(vec3(0.), p_color.rgb * p_color.a, p_tint);
  fragColor = p_punchout > .5 ? o * (1. - p) : mix(o, vec4(dark, 1.) * o.a, p); }`);
key('am_wipe', 'wipe', 'Wipe', [N('start', 'Start', 0, -0.5, 1.5), N('end', 'End', 1, -0.5, 1.5), A('angle', 'Angle', 0), N('feather', 'Feather', 0, 0, 100)],
  // keeps the part of the layer between Start and End, measured across it along Angle
  ALPHA(`float r = radians(p_angle); vec2 d = vec2(cos(r), -sin(r)); vec2 s = U2L(v_uv) - .5; float span = abs(d.x) + abs(d.y);
  float x = dot(s, d) / span + .5; float f = max(p_feather / 100., 1e-4);
  a = smoothstep(p_start - f, p_start, x) * (1. - smoothstep(p_end, p_end + f, x));`));

// ---------- Repeat ----------
ADAPT.repeat = {
  ui: [INT('count', 'Count', 10, 0, 64), PT('offset', 'Offset', [80, 0]), A('angle', 'Angle', 0, -1800, 1800), N('scale', 'Scale', 1, 0, 10), N('alpha', 'Opacity', 1, 0, 1)],
  to: (P) => ({ count: Math.max(1, P.count), x: P.offset[0], y: P.offset[1], rotation: -P.angle, scale: P.scale * 100, opacity: P.alpha * 100 }),
};
ADAPT.radial_repeat = {
  ui: [INT('count', 'Count', 8, 0, 64), N('radius', 'Radius', 300, 0, 2000, 1), A('angle', 'Angle', 0, -36000, 36000), N('sweep', 'Sweep', 360, 0, 360), N('scale', 'Scale', 1, 0, 10)],
  to: (P) => ({ count: Math.max(1, P.count), radius: P.radius, start: P.angle - 90, sweep: P.sweep, rotate: true, scale: P.scale * 100 }),
};
