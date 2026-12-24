// Copy and paste keyframes: copy every key of the main selected layer (times kept relative to its first key), then
// paste them at the playhead onto each selected layer. Properties are matched by name: transform values, effects
// (by type and order; a missing effect is added), masks (by order), volume and time remapping.
import { state, findClip, selection, commit, selectedClip } from './state.js';
import { evalProp, forEachProp, setKey } from './keyframes.js';
import { newEffect } from './ops.js';
import { EFFECT_MAP } from './effects.js';
import { toast, clamp, deepClone } from './util.js';

let buf = null;
export const hasKeyClipboard = () => !!buf;

// A clip-independent name for a property path: fx.<id>.x becomes fx.<type>#<n>.x, mask.<id>.x becomes mask#<n>.x.
function portable(clip, path) {
  const [head, id, ...rest] = path.split('.');
  if (head === 'fx') {
    const fx = clip.effects.find((f) => f.id === id); if (!fx) return null;
    const n = clip.effects.filter((f) => f.type === fx.type).indexOf(fx);
    return { kind: 'fx', type: fx.type, n, ui: fx.ui, name: rest.join('.') };
  }
  if (head === 'mask') { const n = (clip.masks || []).findIndex((m) => m.id === id); return n < 0 ? null : { kind: 'mask', n, name: rest.join('.') }; }
  return { kind: 'plain', path };
}
function resolve(clip, ref) {
  if (ref.kind === 'plain') { let found = null; forEachProp(clip, (p, path) => { if (path === ref.path) found = p; }); return found; }
  if (ref.kind === 'mask') { const m = (clip.masks || [])[ref.n]; return m && m[ref.name] && typeof m[ref.name] === 'object' ? m[ref.name] : null; }
  let list = clip.effects.filter((f) => f.type === ref.type);
  while (list.length <= ref.n && EFFECT_MAP[ref.type]) { const f = newEffect(ref.type, {}, { am: !!ref.ui }); clip.effects.push(f); list = clip.effects.filter((x) => x.type === ref.type); }
  const fx = list[ref.n];
  return fx && fx.params[ref.name] ? fx.params[ref.name] : null;
}

export function copyKeys() {
  const c = selectedClip();
  if (!c) { toast('Select a layer with keyframes first', 'warn'); return false; }
  const props = []; let t0 = Infinity; let t1 = -Infinity;
  forEachProp(c, (p, path) => {
    if (!p.k || !p.k.length) return;
    const ref = portable(c, path); if (!ref) return;
    props.push({ ref, k: deepClone(p.k), cyc: p.cyc });
    for (const key of p.k) { t0 = Math.min(t0, key.t); t1 = Math.max(t1, key.t); }
  });
  if (!props.length) { toast(`${c.name || 'This layer'} has no keyframes to copy`, 'warn'); return false; }
  buf = { props: props.map((x) => ({ ...x, k: x.k.map((key) => ({ ...key, t: key.t - t0 })) })), span: t1 - t0 };
  const n = props.reduce((s, x) => s + x.k.length, 0);
  toast(`Copied ${n} keyframe${n === 1 ? '' : 's'} on ${props.length} propert${props.length === 1 ? 'y' : 'ies'}. Paste them at the playhead with Ctrl+Alt+V.`, 'ok');
  return true;
}

// Pasted keys replace the keys already inside the pasted stretch of each property.
// here: the movement starts from what the layer has now instead of the copied values. Sizes multiply, the rest adds.
export function pasteKeys(here = false) {
  if (!buf) { toast('Copy keyframes first (Ctrl+Alt+C)', 'warn'); return false; }
  const targets = selection().map((id) => findClip(id)).filter(Boolean);
  if (!targets.length) { toast('Select the layers to paste the keyframes onto', 'warn'); return false; }
  let done = 0; let off = false;
  for (const f of targets) {
    const c = f.clip;
    const raw = state.time - f.offset - c.start; const at = clamp(raw, 0, c.duration); if (raw < -1e-6 || raw > c.duration - 1e-6) off = true;
    let any = false;
    for (const x of buf.props) {
      const p = resolve(c, x.ref); if (!p) continue;
      const now = evalProp(p, at); const v0 = x.k[0].v; const scales = x.ref.path && /^transform\.scale/.test(x.ref.path);
      const from = (v) => (!here || typeof v !== 'number' || typeof now !== 'number' ? v : scales ? (v0 ? (v / v0) * now : v) : v - v0 + now);
      p.k = (p.k || []).filter((key) => key.t < at - 1e-6 || key.t > at + buf.span + 1e-6);
      for (const key of x.k) { setKey(p, at + key.t, from(key.v), key.e); const i = p.k.findIndex((q) => Math.abs(q.t - (at + key.t)) < 1e-6); if (i >= 0) { for (const extra of ['b', 'p', 'pts', 'from']) if (key[extra] !== undefined) p.k[i][extra] = deepClone(key[extra]); } }
      any = true;
    }
    if (any) done++;
  }
  if (!done) { toast('None of the copied properties exist on the selected layers', 'warn'); return false; }
  commit();
  if (off) toast('The playhead was outside the layer, so the keyframes start at its nearest end. Undo, move the playhead onto the layer and paste again if that is not what you wanted.', 'warn', 7000);
  else toast(`Pasted keyframes onto ${done} layer${done === 1 ? '' : 's'}`, 'ok');
  return true;
}
