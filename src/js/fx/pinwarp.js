// Pin Warp: bends a picture by its pins, the way manga animation moves hair, cloth and bodies without drawing frames.
// Each pin has a rest point (where it sits on the picture) and a Move (how far that spot is pulled; keyframe it).
// Pins that don't move hold the picture still around them, so pin the roots of a hair strand and pull the tip.
// The pull spreads by inverse-distance weighting: Stiffness keeps it closer to each pin.
// Drag the pins on the preview (Alt+drag to move a pin's rest point instead).
import { F, INT, PX, PT, SEL, EDGES } from './core.js';

export const PIN_MAX = 6;
export const PIN_REST = [[0, -150], [0, 150], [-150, 0], [150, 0], [-150, -150], [150, 150]];
const REST = PIN_REST;

const params = [
  INT('pins', 'Pins', 3, 1, PIN_MAX),
  F('stiff', 'Stiffness', 2, 1, 4, { step: 0.1 }),
  EDGES(0),
];
for (let i = 1; i <= PIN_MAX; i++) {
  params.push({ t: 'sec', n: `Pin ${i}` }, PT(`pin${i}`, 'Rest point', REST[i - 1]), PX(`mx${i}`, 'Move X', 0, -2000, 2000), PX(`my${i}`, 'Move Y', 0, -2000, 2000));
}

// GLSL can't index uniforms in a loop, so the pins are unrolled
const pinTerm = (i) => `
  if (${i}. <= p_pins) {
    vec2 o = vec2(p_mx${i}, -p_my${i});
    vec2 tgt = toPx(p_pin${i}) + o;
    vec2 d = X - tgt;
    float w = 1. / pow(dot(d, d) + 4., p_stiff * .5);
    acc += w * o; wsum += w;
  }`;

export const PIN_WARP = {
  id: 'pin_warp', name: 'Pin Warp', cat: 'Distortion & Warp',
  hint: 'Bend the picture by its pins: drag a pin on the preview to pull that spot; pins you leave still hold the picture around them. Alt+drag moves where a pin sits. Keyframe Move X / Y to animate hair, cloth and bodies.',
  params,
  frag: `
vec4 EDGE(vec2 s){
  int e = int(p_edges + .5);
  if (e == 1) s = clamp(s, 0., 1.);
  else if (e == 2) s = 1. - abs(mod(s, 2.) - 1.);
  else if (e == 3) s = fract(s);
  return LT(s);
}
void main(){
  vec2 X = toPx(v_uv);
  vec2 acc = vec2(0.); float wsum = 0.;
  ${Array.from({ length: PIN_MAX }, (_, i) => pinTerm(i + 1)).join('')}
  vec2 D = wsum > 0. ? acc / wsum : vec2(0.);
  fragColor = EDGE(U2L(fromPx(X - D)));
}`,
};
