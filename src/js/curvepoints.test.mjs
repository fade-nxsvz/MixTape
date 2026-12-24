// node --test src/js/curvepoints.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { easeValue, evalProp, EASINGS, pointsValue, CURVE_DEFAULTS } from './keyframes.js';
import { toPoints, splitAt, removePoint, movePoint, moveHandle, setPointKind, reversePoints, flipPoints } from './curvepoints.js';

const V = (pts, u) => pointsValue(pts, u);
// skips a hair around jumps, where being 0.0001 early or late is a whole step
const worst = (f, g) => { let w = 0; let at = 0; for (let i = 0; i < 997; i++) { const u = i / 997; const d = Math.min(...[-4e-4, 0, 4e-4].map((o) => Math.abs(f(Math.min(0.9999, Math.max(0, u + o))) - g(u)))); if (d > w) { w = d; at = u; } } return [w, at]; };

const all = Object.keys(EASINGS).filter((e) => !['bezier', 'points'].includes(e));
const curves = [...all.map((e) => ({ e })), ...Object.entries(CURVE_DEFAULTS).map(([e, p]) => ({ e, p })),
  { e: 'bounce', p: { w: 0.1, h: 0.8 } }, { e: 'elastic', p: { w: 0.15, a: 0.6, h: 2 } }, { e: 'cyclic', p: { w: 0.21, s: 0.2, m: 0, e: 0.5 } },
  { e: 'steps', p: { w: 0.13, sm: 0.4 } }, { e: 'steps', p: { w: 0.2, sm: 1.5 } }, { e: 'elasticSteps', p: { w: 0.3, b: 0.4 } }, { e: 'random', p: { w: 0.2, a: 1, a0: 1, e: 0.4, sd: 0.9 } }, { e: 'bezier', b: [0.2, 1.4, 0.3, -0.5] }];
for (const c of curves) test(`${c.e} ${JSON.stringify(c.p || c.b || '')} keeps its shape as points`, () => {
  const pts = toPoints(c, 1); const [w, at] = worst((u) => V(pts, u), (u) => easeValue(c, u, 1));
  assert.ok(w < (c.e === 'random' ? 0.05 : 0.02), `off by ${w.toFixed(3)} at ${at.toFixed(3)} with ${pts.length} points`);
  assert.ok(pts.length <= 90, `${pts.length} points`);
  assert.ok(pts.every((q, i) => !i || q.x >= pts[i - 1].x) && pts[0].x === 0 && pts[pts.length - 1].x === 1);
});
test('adding a point leaves the shape alone, and it can be moved and removed', () => {
  const pts = toPoints({ e: 'bezier', b: [0.7, 0, 0.1, 1.3] }); const before = pts.map((q) => ({ ...q }));
  const i = splitAt(pts, 0.4); assert.equal(i, 1); assert.equal(pts.length, 3);
  assert.ok(worst((u) => V(pts, u), (u) => V(before, u))[0] < 2e-3);
  movePoint(pts, 1, 0.5, 1.4); assert.ok(Math.abs(V(pts, 0.5) - 1.4) < 1e-6);
  movePoint(pts, 1, 9, 0.5); assert.equal(pts[1].x, 1); movePoint(pts, 0, 0.5, 0.2); assert.equal(pts[0].x, 0);
  assert.equal(removePoint(pts, 0), false); assert.equal(removePoint(pts, 1), true); assert.equal(pts.length, 2);
});
test('a smooth point turns both handles, a corner only one', () => {
  const pts = toPoints({ e: 'linear' }); splitAt(pts, 0.5); const q = pts[1];
  moveHandle(q, 'o', 0.1, 0.1); assert.ok(Math.abs(q.ix * q.oy - q.iy * q.ox) < 1e-4 && q.ix < 0);
  const ix = q.ix; moveHandle(q, 'o', 0.1, -0.2, true); assert.equal(q.ix, ix); assert.equal(q.c, true);
  setPointKind(pts, 1, 'line'); assert.ok(Math.abs(V(pts, 0.25) - 0.25) < 0.02 && q.ox === 0);
  setPointKind(pts, 1, 'smooth'); assert.ok(!q.c && q.ox > 0 && q.ix < 0);
});
test('reverse and flip mirror the curve, and twice gives it back', () => {
  const pts = toPoints({ e: 'bounce', p: { w: 0.3, h: 0.5 } });
  assert.ok(worst((u) => V(reversePoints(pts), u), (u) => 1 - V(pts, 1 - u))[0] < 5e-3);
  assert.ok(worst((u) => V(flipPoints(pts), u), (u) => 1 - V(pts, u))[0] < 5e-3);
  assert.deepEqual(reversePoints(reversePoints(pts)).map((q) => [q.x, q.y]), pts.map((q) => [q.x, q.y]));
});
test('a keyframed value follows its points', () => {
  const pts = toPoints({ e: 'linear' }); splitAt(pts, 0.5); movePoint(pts, 1, 0.5, 2);
  const p = { v: 0, k: [{ t: 1, v: 10, e: 'points', pts }, { t: 3, v: 20, e: 'linear' }] };
  assert.ok(Math.abs(evalProp(p, 2) - 30) < 1e-6); assert.equal(evalProp(p, 1), 10); assert.equal(evalProp(p, 3), 20);
});
