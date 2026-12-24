// node --test src/js/oscillate.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { evalProp, integralProp, setKey, prop } from './keyframes.js';
import { AM_FX } from './fx/am.js';
import './fx/am-move.js';

const osc = AM_FX.find((d) => d.id === 'am_oscillate');
const at = (over, lt) => {
  const params = { direction: 0, angle: 0, freq: 2, mag: 100, type: 0, phase: 0, ...over };
  const P = Object.fromEntries(Object.entries(params).map(([k, v]) => [k, Number(evalProp(v, lt))]));
  const { pre } = osc.xform(P, { lt, fx: { params } });
  return [pre[4], pre[5]];
};
const near = (a, b, tol = 1e-6) => assert.ok(Math.abs(a - b) <= tol, `${a} vs ${b}`);

test('integralProp matches a fine sum for every easing, in and past the keys', () => {
  for (const e of ['linear', 'hold', 'easeInOut', 'expoOut', 'backOut']) {
    const p = prop(0); setKey(p, 0.2, 4, e); setKey(p, 0.9, 1, e); setKey(p, 1.4, 3, e);
    for (const t of [0.1, 0.5, 0.9, 1.2, 2]) {
      let s = 0; const n = 20000; for (let i = 0; i < n; i++) s += (evalProp(p, ((i + 0.5) * t) / n) * t) / n;
      near(integralProp(p, t), s, 2e-3);
    }
  }
});
test('a looping property adds up over its loops', () => {
  const p = prop(0); setKey(p, 0, 2, 'linear'); setKey(p, 1, 4, 'linear'); p.cyc = 1;
  near(integralProp(p, 2.5), 3 + 3 + 1.25);
});
test('a fixed frequency swings as before', () => near(at({}, 0.1)[0], 100 * Math.sin(0.1 * 2 * 2 * Math.PI)));
test('slowing down never runs the swing backwards', () => {
  const freq = prop(0); setKey(freq, 0, 2.3, 'linear'); setKey(freq, 0.54, 0.6, 'linear');
  near(at({ freq }, 0.54)[0], 100 * Math.sin(((2.3 + 0.6) / 2) * 0.54 * 2 * Math.PI));
  let last = -1; for (let t = 0; t <= 1; t += 0.01) { const n = integralProp(freq, t); assert.ok(n > last); last = n; }
});
test('phase 1 is half a swing, and the triangle starts at the centre', () => {
  near(at({ phase: 0.5 }, 0)[0], 100); near(at({ phase: 1 }, 0.1)[0], -at({}, 0.1)[0]);
  near(at({ type: 1 }, 0)[0], 0); near(at({ type: 1 }, 0.125)[0], 100);
});
test('orbit keeps its distance from the centre', () => {
  for (const t of [0, 0.07, 0.2, 0.33]) near(Math.hypot(...at({ direction: 2, angle: 30 }, t)), 100);
});
