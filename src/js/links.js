// Parent links, Alight Motion style: a parent moves its children by how far it has moved from its resting pose
// (position 0, scale 100, rotation 0). A null left at rest does nothing; its numbers act on the children directly.
// No imports from state.js, so state.js can upgrade old projects on load.
import { evalProp, setKey } from './keyframes.js';
import { I, mul, inv, apply, Tm, Sm } from './mat.js';

export const matRotation = (m) => Math.atan2(m[1], m[0]);
export const matScale = (m) => Math.hypot(m[0], m[1]);
const isIdent = (m) => !m || (Math.abs(m[0] - 1) < 1e-9 && Math.abs(m[1]) < 1e-9 && Math.abs(m[2]) < 1e-9 && Math.abs(m[3] - 1) < 1e-9 && Math.abs(m[4]) < 1e-9 && Math.abs(m[5]) < 1e-9);

// The matrix a layer has at rest: its fit-to-canvas size and its anchor point, nothing else.
export function restMatrix(clip, pt = 0) {
  const tr = clip.transform; const f = clip.fit || 1;
  return mul(Sm(f, f), Tm(-(evalProp(tr.anchorX, pt) || 0), -(evalProp(tr.anchorY, pt) || 0)));
}

// Fold a (similarity) matrix into a clip's own transform, keyframes included, so the layer stays put on screen.
export function bakeMatrix(clip, M) {
  if (isIdent(M)) return;
  const tr = clip.transform;
  const rot = (matRotation(M) * 180) / Math.PI; const k = matScale(M);
  const kx = tr.x.k || []; const ky = tr.y.k || [];
  const at = (t) => apply(M, [evalProp(tr.x, t), evalProp(tr.y, t)]);
  if (!kx.length && !ky.length) { const [x, y] = at(0); tr.x.v = x; tr.y.v = y; }
  else if (Math.abs(M[1]) < 1e-9 && Math.abs(M[2]) < 1e-9) {
    // no rotation: each axis maps on its own, so the keyframes keep their timing
    kx.forEach((q) => { q.v = M[0] * q.v + M[4]; }); ky.forEach((q) => { q.v = M[3] * q.v + M[5]; });
    tr.x.v = M[0] * tr.x.v + M[4]; tr.y.v = M[3] * tr.y.v + M[5];
  } else {
    // rotation mixes x and y: key both at every time either one had a key
    const times = [...new Set([...kx, ...ky].map((q) => q.t))].sort((a, b) => a - b);
    const vals = times.map((t) => at(t));
    tr.x.k = tr.x.k || []; tr.y.k = tr.y.k || [];
    times.forEach((t, i) => { setKey(tr.x, t, vals[i][0]); setKey(tr.y, t, vals[i][1]); });
    const [x0, y0] = vals[0]; tr.x.v = x0; tr.y.v = y0;
  }
  tr.rotation.v += rot; (tr.rotation.k || []).forEach((q) => { q.v += rot; });
  tr.scale.v *= k; (tr.scale.k || []).forEach((q) => { q.v *= k; });
}

// Projects saved before v0.7 stored the parent's pose at link time (parentBase) and measured from there.
// Re-express each link from the parent's rest pose, changing the child's own numbers so nothing moves.
export function upgradeParentLinks(tracks) {
  const index = new Map();
  for (const t of tracks || []) for (const c of t.clips || []) index.set(c.id, c);
  for (const t of tracks || []) for (const c of t.clips || []) {
    if (c.tracks) upgradeParentLinks(c.tracks);
    if (!('parentBase' in c)) continue;
    const par = c.parent ? index.get(c.parent) : null;
    if (par && c.parentBase) bakeMatrix(c, mul(restMatrix(par), inv(c.parentBase)));
    else if (!par) delete c.parent;
    delete c.parentBase;
  }
}

export { I };
