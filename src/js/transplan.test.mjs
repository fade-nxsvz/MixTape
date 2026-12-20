// node src/js/transplan.test.mjs
import assert from 'node:assert/strict';
import { planTiming } from './transplan.js';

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
console.log('transplan ok');
