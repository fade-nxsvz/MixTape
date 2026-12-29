// Live slots of an applied transition: a group that shows a copy of a layer of the timeline instead of a picture of it.
// The copy stands at the same moment as its original, so both show the same frame (and share one video element:
// srcOf). hold: [first, last] moment of the original, in the slot's time: outside it the picture stands still.
// Every commit makes the copies again, so a later trim, move or grade of the original shows in the transition too.
import { deepClone } from './util.js';
import { remapped, srcRange } from './keyframes.js';

const NONE = () => ({ type: 'none', dur: 0.5 });

// Every id that names another layer: parent, layer mask, the layer an effect follows, and the clips of a transition.
// map: old id -> new id. Links to layers that are not in it stay.
export function relink(c, map) {
  const to = (o, k) => { if (o && map.has(o[k])) o[k] = map.get(o[k]); };
  to(c, 'parent'); to(c.matte, 'layer'); to(c.live, 'of'); to(c.trans, 'a'); to(c.trans, 'b'); to(c, 'srcOf');
  for (const fx of c.effects || []) for (const v of Object.values(fx.params || {})) if (v && typeof v.v === 'string') to(v, 'v');
  for (const t of c.tracks || []) t.clips.forEach((x) => relink(x, map));
}

// Layer `o` and the ones it needs to look right: its parents, its mask, the layer an effect follows, and theirs.
export function linked(o, list) {
  const out = [o];
  for (const x of out) { // grows while it runs
    const ids = [x.parent, x.matte && x.matte.layer, ...(x.effects || []).flatMap((fx) => Object.values(fx.params || {}).map((v) => v && v.v))];
    for (const id of ids) { const y = typeof id === 'string' && id && list.find((c) => c.id === id); if (y && !out.includes(y)) out.push(y); }
  }
  return out;
}
// Of copies made of `linked` layers only the first is seen. A mask is not marked hidden: an export would not load its frames.
export function showFirst(copies) {
  const masks = new Set(copies.map((c) => c.matte && c.matte.layer));
  copies.forEach((c, i) => { c.hidden = i > 0 && !masks.has(c.id); if (c.matte) c.matte.hide = true; });
}

// Copies of layers whose ids all start with `tag`, so making them again gives the same ids.
function copyAs(layers, tag) {
  const ids = new Map(); const copies = layers.map((o) => deepClone(o));
  const name = (x) => {
    const id = `${tag}:${x.id}`; ids.set(x.id, id);
    if (x.kind === 'video') x.srcOf = x.srcOf || x.id;
    if (x.kind === 'video' || x.kind === 'group') x.muted = true; // the original makes the sound
    x.id = id;
    (x.effects || []).forEach((fx) => { fx.id = `${tag}:${fx.id}`; });
    if (x.tracks) x.tracks = x.tracks.filter((t) => t.type === 'visual').map((t) => { t.id = `${tag}:${t.id}`; t.clips.forEach(name); return t; });
  };
  copies.forEach(name);
  const src = []; const keep = (x) => { if (x.srcOf) { src.push([x, x.srcOf]); delete x.srcOf; } (x.tracks || []).forEach((t) => t.clips.forEach(keep)); };
  copies.forEach(keep); // a copy plays the video of its original, not of another copy
  copies.forEach((c) => relink(c, ids));
  src.forEach(([x, id]) => { x.srcOf = id; });
  return copies;
}

// How long clip `o` could play on past its trim, [before its start, after its end], in timeline seconds.
// shortcut: remapped and masked clips stand still, extend their curve and their mask if someone misses it
function spare(o, m) {
  if (o.kind !== 'video' || !m || remapped(o) || o.matte) return [0, 0];
  const [a, b] = srcRange(o); const s = o.smooth && o.smooth.on && o.smooth.file ? o.smooth : null; // stay inside its Smooth slow-mo version
  const lo = s ? s.from : 0; const hi = s ? Math.min(s.to, m.duration || 0) : m.duration || 0; const sp = o.speed || 1;
  return [Math.max(0, a - lo) / sp, Math.max(0, hi - b - 0.05) / sp];
}

// Fill slot `s` with a copy of `o` (and the layers it is linked to). shift: from the time of the original's timeline to
// the slot's own. live.run: the clip plays on into the footage beyond its trim (run on the copy) before it stands still.
function fillSlot(s, o, list, shift, fps, mediaOf) {
  const copies = copyAs(linked(o, list), s.id);
  copies.forEach((c) => { c.start += shift; });
  showFirst(copies);
  // one mask may serve both clips, and stand still for one of them only: each copy of it plays a video of its own
  ownVideo([{ clips: copies.slice(1).filter((c) => !c.hidden) }]);
  Object.assign(copies[0], { animIn: NONE(), animOut: NONE(), fadeIn: 0, fadeOut: 0 });
  const at = o.start + shift; const end = at + o.duration; let run = [0, 0];
  if (s.live.run) { const [a, b] = spare(o, mediaOf(o.mediaId)); run = [Math.min(a, Math.max(0, at)), Math.min(b, Math.max(0, s.duration - end))]; }
  if (run[0] || run[1]) copies[0].run = run;
  s.tracks = copies.map((c, i) => ({ id: `${s.id}:t${i}`, type: 'visual', clips: [c], hidden: false, locked: true, muted: false }));
  s.hold = [at - run[0], Math.max(at, end + run[1] - 1 / fps)];
}

const ownVideo = (tracks) => { for (const t of tracks || []) for (const c of t.clips) { delete c.srcOf; ownVideo(c.tracks); } };

// levels: the timelines around this one, nearest first: { list, off } with off the start of each in project time
export function syncLive(tracks, fps, mediaOf, off = 0, levels = []) {
  const list = tracks.flatMap((t) => t.clips);
  const all = [{ list, off }, ...levels];
  for (const c of list) {
    if (c.live) {
      const lv = all.find((l) => l.list.some((x) => x.id === c.live.of));
      const o = lv && lv.list.find((x) => x.id === c.live.of);
      const inside = (x) => (x.tracks || []).some((t) => t.clips.some((y) => y === c || inside(y)));
      if (o && !inside(o)) fillSlot(c, o, lv.list, lv.off - (off + c.start), fps, mediaOf);
      else ownVideo(c.tracks); // the original is gone: the copy stays, with a video element of its own
    } else {
      delete c.srcOf; delete c.run; // taken out of its slot (ungrouped): a layer like any other
      if (c.kind === 'group') syncLive(c.tracks || [], fps, mediaOf, off + c.start, all);
    }
  }
}

// The layers that a transition among `clips` is showing live at time t: they are not drawn a second time underneath.
export function shownLive(clips, t) {
  const out = new Set();
  for (const g of clips) if (g.trans && !g.hidden && t >= g.start - 1e-9 && t < g.start + g.duration - 1e-9) for (const tr of g.tracks || []) for (const s of tr.clips) {
    if (s.live && !s.hidden && !tr.hidden && t - g.start >= s.start - 1e-9 && t - g.start < s.start + s.duration - 1e-9) out.add(s.live.of);
  }
  return out;
}
