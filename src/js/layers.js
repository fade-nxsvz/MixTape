// Layer structure: parenting (any layer or a null as parent), groups (nested timelines) and the null / group factories.
import { state, findClip, ctxTracks, ctxOffset, walkClips, makeClip, newTrack, placeClip, trimGroupContents, isVisualKind } from './state.js';
import { worldOf, parentMatrix, layerSizes, enabledFx, mul, inv, Tm } from './xform.js';
import { EFFECT_MAP } from './effects.js';
import { bakeMatrix } from './links.js';
import { evalProp } from './keyframes.js';
import { deepClone } from './util.js';

// Drawing context of the tracks that hold a clip, at the playhead.
export function xctxFor(clip) {
  const f = findClip(clip.id);
  const tracks = f ? f.tracks : state.project.tracks;
  const index = new Map();
  for (const tr of tracks) for (const c of tr.clips) index.set(c.id, c);
  return { project: state.project, sizes: layerSizes, find: (id) => index.get(id), tctx: state.time - (f ? f.offset : 0), tracks, offset: f ? f.offset : 0 };
}
export function worldMatrix(clip) { return worldOf(clip, xctxFor(clip)); }
export function parentOf(clip) { return clip.parent ? xctxFor(clip).find(clip.parent) || null : null; }

// True when `anc` is clip's parent, grandparent, ...
export function isAncestor(anc, clip, ctx = xctxFor(clip)) {
  let c = clip; let n = 0;
  while (c && c.parent && n++ < 32) { if (c.parent === anc.id) return true; c = ctx.find(c.parent); }
  return false;
}
// Layers in the same timeline that this clip may be parented to (no loops).
export function parentCandidates(clip) {
  const ctx = xctxFor(clip);
  return ctx.tracks.flatMap((t) => t.clips).filter((c) => c.id !== clip.id && isVisualKind(c.kind) && !isAncestor(clip, c, ctx));
}

// Link to a parent without moving the child. The parent acts by how far it is from its resting pose, so linking
// to a null at rest changes nothing; linking to one that is already moved adjusts the child's own numbers.
export function setParent(clip, parentId) {
  if (!parentId) { clearParent(clip); return true; }
  const ctx = xctxFor(clip);
  const par = ctx.find(parentId);
  if (!par || par === clip || isAncestor(clip, par, ctx)) return false;
  const before = parentMatrix(clip, ctx); // current parent effect (identity when unlinked)
  clip.parent = parentId; delete clip.parentBase;
  bakeMatrix(clip, mul(inv(parentMatrix(clip, ctx)), before));
  return true;
}

export { bakeMatrix };

// Unlink, keeping the layer where it is on screen right now.
export function clearParent(clip) {
  if (!clip.parent) return;
  const M = parentMatrix(clip, xctxFor(clip));
  delete clip.parent; delete clip.parentBase;
  bakeMatrix(clip, M);
}

// ---------- factories ----------
export function makeNull(start) {
  return makeClip('null', { name: 'Null', start: start ?? Math.max(0, state.time - ctxOffset()), duration: 5 });
}
export function makeGroup(start, duration = 5, tracks) {
  let n = 1; walkClips((c) => { if (c.kind === 'group') n++; });
  return makeClip('group', { name: `Group ${n}`, start: start ?? Math.max(0, state.time - ctxOffset()), duration, extra: { tracks: tracks || [newTrack('visual', true)] } });
}

// A stand-in for a parent on the other side of a group's edge: a null with the same movement. made: parent id -> copy
function motionCopy(par, find, made) {
  if (made.has(par.id)) return made.get(par.id);
  const n = makeClip('null', { name: `${par.name || 'Parent'} (motion)`, start: par.start, duration: par.duration });
  n.transform = deepClone(par.transform); n.transform.opacity = { v: 100, k: [] };
  n.fit = par.fit; n.animIn = deepClone(par.animIn); n.animOut = deepClone(par.animOut);
  n.effects = deepClone(enabledFx(par).filter((fx) => EFFECT_MAP[fx.type].xform));
  made.set(par.id, n);
  const up = par.parent && find(par.parent); if (up) n.parent = motionCopy(up, find, made).id;
  return n;
}
const moves = (c, find, n = 0) => !!c && n < 32 && (Object.entries(c.transform).some(([k, p]) => k !== 'opacity' && p.k && p.k.length) || enabledFx(c).some((fx) => EFFECT_MAP[fx.type].xform)
  || [c.animIn, c.animOut].some((a) => a && a.type !== 'none') || moves(c.parent && find(c.parent), find, n + 1));

// ---------- group / ungroup ----------
// Put clips (all in the timeline being edited) into a new group. Returns the group or null.
export function groupClips(ids) {
  const tracks = ctxTracks();
  const picks = [];
  tracks.forEach((t, ti) => t.clips.forEach((c) => { if (ids.includes(c.id) && isVisualKind(c.kind) && !t.locked) picks.push({ c, t, ti }); }));
  if (!picks.length) return null;
  // Details > Editor can ask grouping to bring an outside parent along (when all its children are going in)
  // instead of baking its motion into the layers
  if (localStorage.getItem('mixtape.groupParents') === 'bring') {
    for (let added = true; added;) {
      added = false; const ids2 = new Set(picks.map((p) => p.c.id));
      tracks.forEach((t, ti) => t.clips.forEach((par) => {
        if (ids2.has(par.id) || t.locked) return;
        const kids = []; for (const tt of tracks) for (const c of tt.clips) if (c.parent === par.id) kids.push(c);
        if (kids.length && kids.every((c) => ids2.has(c.id))) { picks.push({ c: par, t, ti }); added = true; }
      }));
    }
  }
  const set = new Set(picks.map((p) => p.c.id));
  // A link that would cross the group's edge: a parent that moves is copied to the child's side, one that stands still is
  // folded into the child. Either way nothing changes on screen.
  const here = tracks.flatMap((t) => t.clips); const find = (id) => here.find((c) => c.id === id);
  const inside = new Map(); const outside = new Map();
  for (const c of here) {
    if (!c.parent || set.has(c.id) === set.has(c.parent)) continue;
    const par = find(c.parent); if (!par) continue;
    if (moves(par, find)) c.parent = motionCopy(par, find, set.has(c.id) ? inside : outside).id; else clearParent(c);
  }
  for (const n of outside.values()) { const nt = newTrack('visual'); nt.clips.push(n); tracks.unshift(nt); }
  // copied parents count for the start, so their own time still begins where it did
  const start = Math.min(...picks.map((p) => p.c.start), ...[...inside.values()].map((c) => c.start));
  const end = Math.max(...picks.map((p) => p.c.start + p.c.duration));
  const byTrack = new Map();
  for (const p of picks) { if (!byTrack.has(p.t)) byTrack.set(p.t, []); byTrack.get(p.t).push(p.c); }
  const inner = [];
  for (const t of tracks) {
    if (!byTrack.has(t)) continue;
    const nt = newTrack('visual', !inner.length);
    for (const c of byTrack.get(t)) { t.clips.splice(t.clips.indexOf(c), 1); c.start -= start; nt.clips.push(c); }
    inner.push(nt);
  }
  for (const n of inside.values()) { n.start -= start; const nt = newTrack('visual'); nt.clips.push(n); inner.unshift(nt); }
  const g = makeGroup(start, end - start, inner);
  const top = picks.reduce((a, p) => (p.ti < a.ti ? p : a), picks[0]).t;
  placeClip(g, top.id, tracks);
  return g;
}

// Move a group's clips back out. A transformed group leaves a null behind so the layers stay where they were.
export function ungroup(id) {
  const f = findClip(id);
  if (!f || f.clip.kind !== 'group') return null;
  const g = f.clip;
  const copy = g; // the group is removed, so its layers move out as they are
  trimGroupContents(copy, 0, g.duration);
  const tr = g.transform;
  const moved = ['x', 'y', 'rotation', 'anchorX', 'anchorY'].some((k) => (tr[k].k || []).length || Math.abs(tr[k].v) > 1e-9)
    || ['scale', 'scaleX', 'scaleY'].some((k) => (tr[k].k || []).length || Math.abs(tr[k].v - 100) > 1e-9);
  let nul = null;
  // a moved group leaves a null behind that carries its motion, so nothing jumps
  if (moved || g.parent) {
    nul = makeClip('null', { name: `${g.name || 'Group'} null`, start: g.start, duration: g.duration });
    nul.transform = deepClone(g.transform);
    nul.transform.opacity = { v: 100, k: [] };
    if (g.parent) nul.parent = g.parent;
  }
  // the group's picture is placed by its anchor; the null pivots on its position, so shift the layers by the anchor
  const ax = evalProp(tr.anchorX, 0) || 0; const ay = evalProp(tr.anchorY, 0) || 0;
  for (const t of f.tracks) for (const c of t.clips) if (c.parent === g.id) { if (nul) c.parent = nul.id; else { delete c.parent; delete c.parentBase; } }
  const idx = f.tracks.indexOf(f.track);
  f.track.clips.splice(f.ci, 1);
  const out = [];
  copy.tracks.filter((t) => t.clips.length).forEach((t, i) => {
    const nt = newTrack(t.type);
    for (const c of t.clips) {
      c.start += g.start;
      if (nul && !c.parent) { c.parent = nul.id; if (ax || ay) bakeMatrix(c, Tm(-ax, -ay)); }
      nt.clips.push(c); out.push(c);
    }
    f.tracks.splice(idx + i, 0, nt);
  });
  if (nul) { const nt = newTrack('visual'); nt.clips.push(nul); f.tracks.splice(idx, 0, nt); out.push(nul); }
  return out;
}
