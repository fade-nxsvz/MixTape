// Text effects (change a text layer before it is drawn) and Utility effects.
import { F, INT, PX, PCT, ANG, COL, PT, BOOL, SEL, SEED, STR, GBLUR, H, V, BLUR } from './core.js';
import { PARENTING_HELPER } from './motion.js';

const TX = 'Text';
const TIMING = () => SEL('timing', 'Timing', ['Over the whole clip', 'Use the Progress slider']);
const EASE = { 0: (u) => u, 1: (u) => 1 - Math.pow(1 - u, 3), 2: (u) => (u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2) };
const prog = (P, c) => Math.max(0, Math.min(1, P.timing > 0.5 ? P.progress / 100 : c.lt / Math.max(1e-3, c.dur * (P.span ?? 100) / 100)));
const h1 = (n) => { const x = Math.sin(n * 12.9898 + 78.233) * 43758.5453; return x - Math.floor(x); };
const CHARSETS = ['ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz', '0123456789', '!@#$%&*?+=<>/\\|~^', 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789',
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!@#$%&*?+=<>'];

function fmtNumber(v, dec, commas) {
  const s = Math.abs(v).toFixed(Math.max(0, Math.round(dec)));
  let [i, f] = s.split('.');
  if (commas) i = i.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return (v < 0 ? '-' : '') + i + (f ? `.${f}` : '');
}
function fmtTime(t, fps, fmt) {
  const neg = t < 0; t = Math.abs(t);
  const p = (n, w = 2) => String(Math.floor(n)).padStart(w, '0');
  const fr = Math.floor((t - Math.floor(t)) * fps + 1e-6);
  const s = Math.floor(t) % 60; const m = Math.floor(t / 60) % 60; const h = Math.floor(t / 3600);
  let out;
  switch (Math.round(fmt)) {
    case 1: out = `${p(h)}:${p(m)}:${p(s)}`; break;
    case 2: out = `${p(Math.floor(t / 60))}:${p(s)}`; break;
    case 3: out = `${p(Math.floor(t / 60))}:${p(s)}.${p((t - Math.floor(t)) * 1000, 3)}`; break;
    case 4: out = t.toFixed(2); break;
    case 5: out = String(Math.floor(t * fps + 1e-6)); break;
    default: out = `${p(h)}:${p(m)}:${p(s)}:${p(fr)}`;
  }
  return (neg ? '-' : '') + out;
}

export const TEXT_FX = [
  {
    id: 'count_up_down', name: 'Count Up/Down', cat: TX, only: 'text',
    params: [F('from', 'From', 0, -1e7, 1e7), F('to', 'To', 100, -1e7, 1e7), INT('decimals', 'Decimal places', 0, 0, 6), BOOL('commas', 'Thousands separators', true),
      STR('prefix', 'Prefix', ''), STR('suffix', 'Suffix', ''), TIMING(), PCT('progress', 'Progress', 100), PCT('span', 'Count during (% of clip)', 100, 1, 100), SEL('ease', 'Easing', ['Linear', 'Ease out', 'Ease in & out'], 1)],
    text: (P, t, c) => { const u = EASE[Math.round(P.ease)] ? EASE[Math.round(P.ease)](prog(P, c)) : prog(P, c); return { ...t, content: `${P.prefix || ''}${fmtNumber(P.from + (P.to - P.from) * u, P.decimals, P.commas)}${P.suffix || ''}` }; },
  },
  {
    id: 'text_progress', name: 'Text Progress', cat: TX, only: 'text',
    params: [TIMING(), PCT('progress', 'Progress', 100), PCT('span', 'Reveal during (% of clip)', 60, 1, 100), SEL('unit', 'Reveal by', ['Characters', 'Words', 'Lines']), BOOL('cursor', 'Show cursor', false)],
    text: (P, t, c) => {
      const s = String(t.content ?? ''); const u = prog(P, c); let n;
      if (Math.round(P.unit) === 0) n = Math.round(s.length * u);
      else {
        const re = Math.round(P.unit) === 1 ? /\S+\s*/g : /[^\n]*\n?/g;
        const parts = s.match(re) || []; const k = Math.round(parts.length * u);
        n = parts.slice(0, k).join('').length;
      }
      const blink = Math.floor(c.lt * 2) % 2 === 0;
      return { ...t, _chars: n, _cursor: P.cursor && (u < 1 || blink) };
    },
  },
  {
    id: 'text_randomizer', name: 'Text Randomizer', cat: TX, only: 'text',
    params: [TIMING(), PCT('progress', 'Progress', 100), PCT('span', 'Settle during (% of clip)', 70, 1, 100), SEL('set', 'Random characters', ['Letters', 'Numbers', 'Symbols', 'Letters & numbers', 'Everything'], 3),
      F('rate', 'Changes per second', 20, 1, 60), BOOL('keepSpaces', 'Keep spaces', true), SEED()],
    text: (P, t, c) => {
      const s = String(t.content ?? ''); const n = Math.round(s.length * prog(P, c)); const set = CHARSETS[Math.round(P.set)] || CHARSETS[3];
      const tick = Math.floor(c.lt * P.rate);
      let out = '';
      for (let i = 0; i < s.length; i++) {
        const ch = s[i];
        if (i < n || ch === '\n' || (P.keepSpaces && ch === ' ')) out += ch;
        else out += set[Math.floor(h1(i * 7.13 + tick * 1.31 + P.seed * 3.7) * set.length)];
      }
      return { ...t, content: out };
    },
  },
  {
    id: 'text_spacing', name: 'Text Spacing', cat: TX, only: 'text',
    params: [F('letter', 'Letter spacing', 20, -100, 500), F('line', 'Line spacing', 0, -1, 3, { step: 0.01 })],
    text: (P, t) => ({ ...t, letterSpacing: (t.letterSpacing || 0) + P.letter, lineHeight: Math.max(0.1, (t.lineHeight || 1.15) + P.line) }),
  },
  {
    id: 'text_transform', name: 'Text Transform', cat: TX, only: 'text',
    params: [PCT('start', 'Range start', 0), PCT('end', 'Range end', 50), PCT('soft', 'Range softness', 60), SEL('basis', 'Apply per', ['Character', 'Word']),
      PX('x', 'Offset X', 0, -2000, 2000), PX('y', 'Offset Y', 0, -2000, 2000), PCT('scale', 'Scale', 150, 0, 1000), ANG('rotation', 'Rotation', 0), PCT('opacity', 'Opacity', 100)],
    text: (P, t) => ({ ...t, perChar: { start: P.start, end: P.end, soft: P.soft, basis: Math.round(P.basis), x: P.x, y: P.y, scale: P.scale, rotation: P.rotation, opacity: P.opacity } }),
  },
  {
    id: 'timecode', name: 'Timecode', cat: TX, only: 'text',
    params: [SEL('source', 'Time of', ['Project', 'This layer']), SEL('format', 'Format', ['HH:MM:SS:FF', 'HH:MM:SS', 'MM:SS', 'MM:SS.mmm', 'Seconds', 'Frame number']),
      F('offset', 'Start offset (s)', 0, -36000, 36000), F('fps', 'Frame rate (0 = project)', 0, 0, 240), STR('prefix', 'Prefix', '')],
    text: (P, t, c) => ({ ...t, content: `${P.prefix || ''}${fmtTime((P.source > 0.5 ? c.lt : c.absT) + P.offset, P.fps > 0 ? P.fps : c.fps, P.format)}` }),
  },
];

const U = 'Utility';
const CH = ['Red', 'Green', 'Blue', 'Alpha', 'Luminance', 'Hue', 'Saturation', 'Value', 'Full (1)', 'Zero (0)'];
const CHFN = `float CHV(vec4 c, float k){ int i = int(k + .5); vec3 h = rgb2hsv(c.rgb);
  if (i == 0) return c.r; if (i == 1) return c.g; if (i == 2) return c.b; if (i == 3) return c.a; if (i == 4) return luma(c.rgb);
  if (i == 5) return h.x; if (i == 6) return h.y; if (i == 7) return h.z; if (i == 8) return 1.; return 0.; }`;

export const UTILITY_FX = [
  {
    id: 'channel_remap_hsv', name: 'Channel Remap (HSV)', cat: U,
    params: [SEL('h', 'Hue from', CH, 5), SEL('s', 'Saturation from', CH, 6), SEL('v', 'Value from', CH, 7), SEL('a', 'Alpha from', CH, 3)],
    frag: `${CHFN}
void main(){ vec4 c = unpre(T(v_uv)); vec3 h = vec3(CHV(c, p_h), CHV(c, p_s), CHV(c, p_v)); fragColor = pre(vec4(hsv2rgb(vec3(fract(h.x), clamp(h.yz, 0., 1.))), clamp(CHV(c, p_a), 0., 1.))); }`,
  },
  {
    id: 'channel_remap_rgb', name: 'Channel Remap (RGB)', cat: U,
    params: [SEL('r', 'Red from', CH, 0), SEL('g', 'Green from', CH, 1), SEL('b', 'Blue from', CH, 2), SEL('a', 'Alpha from', CH, 3)],
    frag: `${CHFN}
void main(){ vec4 c = unpre(T(v_uv)); fragColor = pre(clamp(vec4(CHV(c, p_r), CHV(c, p_g), CHV(c, p_b), CHV(c, p_a)), 0., 1.)); }`,
  },
  {
    id: 'copy_background', name: 'Copy Background', cat: U,
    params: [SEL('mode', 'Area', ['Inside the layer shape', 'Whole frame']), PCT('opacity', 'Opacity', 100), PCT('keep', 'Keep layer on top', 0)],
    frag: 'void main(){ vec4 c = T(v_uv); vec4 b = BG(v_uv) * (p_mode < .5 ? c.a : 1.) * p_opacity / 100.; fragColor = mix(b, over(c, b), p_keep / 100.); }',
  },
  {
    id: 'echo_keyframes', name: 'Echo Keyframes', cat: U, special: 'echo',
    params: [INT('count', 'Echoes', 4, 1, 30), F('delay', 'Delay (s)', 0.08, 0.005, 2, { step: 0.005 }), PCT('opacity', 'First echo opacity', 60), PCT('decay', 'Fade per echo', 70), SEL('order', 'Echoes', ['Behind the layer', 'In front of the layer'])],
  },
  {
    id: 'fill_behind', name: 'Fill Behind', cat: U,
    params: [SEL('mode', 'Fill with', ['Blurred copy of the layer', 'Solid color']), PX('blur', 'Blur', 50, 0, 400), PCT('zoom', 'Zoom', 100, 50, 400), PCT('dim', 'Darken', 20), COL('color', 'Color', '#111111')],
    passes: [
      { frag: `void main(){ vec2 lp = LPX(); float k = max(u_res.x / lp.x, u_res.y / lp.y) * p_zoom / 100.;
  vec2 s = .5 + (v_uv - .5) * u_res / (lp * k); fragColor = p_mode < .5 ? TB(L2U(clamp(s, 0., 1.))) : vec4(p_color.rgb, 1.); }` },
      ...[H, V].map((u) => ({ u, frag: GBLUR('p_blur', 'S', 'vec4 S(vec2 uv){ return T(clamp(uv, 0., 1.)); }') })),
      { frag: 'void main(){ vec4 o = texture(u_orig, v_uv); vec4 b = T(v_uv); b.rgb *= 1. - p_dim / 100.; b.a = 1.; b.rgb = clamp(b.rgb, 0., 1.); fragColor = o + b * (1. - o.a); }' },
    ],
  },
  {
    id: 'magnify_background', name: 'Magnify Background', cat: U,
    params: [PCT('zoom', 'Magnification', 200, 100, 2000), PT('center', 'Magnify point'), SEL('lens', 'Lens shape', ['Layer shape', 'Circle']), PX('radius', 'Circle radius', 200, 1, 4000),
      PX('border', 'Border', 4, 0, 100), COL('bcol', 'Border color', '#ffffff')],
    frag: `void main(){
  vec4 c = T(v_uv); float m; float ring = 0.;
  if (p_lens < .5) { m = c.a; float mn = c.a; if (p_border > 0.) { for (int i = 0; i < 16; i++) { float an = float(i) / 16. * TAU; mn = min(mn, TB(v_uv + vec2(cos(an), sin(an)) * p_border / u_res).a); } ring = m * (1. - mn); } }
  else { float d = length((v_uv - p_center) * u_res); m = 1. - smoothstep(p_radius - 1., p_radius + 1., d); ring = p_border > 0. ? (1. - smoothstep(p_border * .5 - 1., p_border * .5 + 1., abs(d - p_radius + p_border * .5))) : 0.; }
  vec4 b = BG(p_center + (v_uv - p_center) / max(p_zoom / 100., .01)); vec4 o = vec4(b.rgb, 1.) * m;
  fragColor = mix(o, vec4(p_bcol.rgb, 1.), ring);
}`,
  },
  PARENTING_HELPER,
  {
    id: 'time_quantization', name: 'Time Quantization', cat: U, special: 'timequant',
    params: [F('fps', 'Frame rate', 8, 0.5, 60, { step: 0.5 })],
  },
];
export { GBLUR, H, V };
