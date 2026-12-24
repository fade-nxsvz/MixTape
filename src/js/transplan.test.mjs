// node src/js/transplan.test.mjs
import assert from 'node:assert/strict';
import { planTiming, takeOver } from './transplan.js';

const b = { start: 2, duration: 3 };
const run = (kind, timing, dur = 0.5, anchor = b) => planTiming({ kind, timing, dur, anchor });
for (const kind of ['intro', 'cut']) {
  assert.deepEqual(run(kind, 'insert'), { start: 2, shiftFrom: 2, fellBack: false });
  assert.deepEqual(run(kind, 'cover'), { start: 1.5, shiftFrom: null, fellBack: false });
}
assert.deepEqual(run('outro', 'insert'), { start: 5, shiftFrom: 5, fellBack: false });
assert.deepEqual(run('outro', 'cover'), { start: 4.5, shiftFrom: null, fellBack: false });
// no room before the clip: insert instead, and say so
assert.deepEqual(run('intro', 'cover', 0.5, { start: 0, duration: 3 }), { start: 0, shiftFrom: 0, fellBack: true });
// B takes over in the middle: that moment lands on the cut
assert.deepEqual(planTiming({ kind: 'cut', timing: 'cover', dur: 0.5, anchor: b, over: 0.2 }), { start: 1.8, shiftFrom: null, fellBack: false });
const at = (...ab) => ab.map(([a, bb], i) => ({ t: i + 0.5, a, b: bb }));
assert.equal(takeOver(at([1, 0], [1, 0], [0, 1], [0, 1]), 4), 2);
assert.equal(takeOver(at([1, 0], [0, 1], [1, 0], [0, 1]), 4), 3, 'the last time, when it flips back once');
assert.equal(takeOver(at([1, 0], [1, 0]), 2), 2, 'B never leads: it ends on the cut');
assert.equal(takeOver(at([0, 0], [0, 0.4], [0, 0.9], [0, 1]), 4, false), 2, 'no A layer: what B leaves open is A');
console.log('transplan ok');
