// Run with node scripts/test-appearance.mjs. No Electron profile or projects required.
import assert from 'node:assert/strict';

const storage = new Map();
Object.defineProperty(globalThis, 'localStorage', { value: {
  getItem: key => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, value),
} });
globalThis.window = { matchMedia: () => ({ matches: false, addEventListener() {} }) };
const dataset = {};
globalThis.document = { documentElement: { dataset, toggleAttribute() {} } };

const legacy = ['studio', 'soft', 'cassette', 'compact', 'ink', 'neon', 'cobalt', 'ember',
  'sage', 'onyx', 'capcut', 'aftereffects', 'resolve', 'splice', 'folio'];
for (const old of [...legacy, 'invalid']) {
  storage.clear();
  storage.set('mixtape.look', old);
  const t = await import('../src/js/theme.js?legacy=' + old);
  t.initTheme();
  assert.equal(t.glowPref(), old === 'neon');
  assert.equal(dataset.look, ({ neon: 'studio', ember: 'cobalt', sage: 'cobalt', onyx: 'cobalt', invalid: 'studio' })[old] ?? old);
  for (const [axis, group] of Object.entries(t.APPEARANCE)) {
    assert.ok(Object.hasOwn(group.items, dataset[axis]), old + ' ' + axis);
    const before = { ...dataset };
    for (const choice of Object.keys(group.items)) {
      t.setAppearance(axis, choice);
      assert.deepEqual(dataset, { ...before, [axis]: choice });
    }
    t.setAppearance(axis, 'unknown');
    assert.equal(t.appearancePref(axis), Object.keys(group.items).at(-1));
  }
  assert.equal(storage.get('mixtape.look'), old);
  const saved = { ...dataset };
  const fresh = await import('../src/js/theme.js?reload=' + old);
  fresh.initTheme();
  assert.deepEqual(dataset, saved);
}
console.log('Appearance migration, independent choices and persistence passed');
