// Live slots of an applied transition: a group that shows a copy of a layer of the timeline instead of a picture of it.
// The copy stands at the same moment as its original, so both show the same frame (and share one video element:
// srcOf). hold: [first, last] moment of the original, in the slot's time: outside it the picture stands still.
// Every commit makes the copies again, so a later trim, move or grade of the original shows in the transition too.
import { deepClone } from './util.js';

const NONE = () => ({ type: 'none', dur: 0.5 });

// A copy of layer `o` whose ids all start with `tag`, so making it again gives the same ids.
function copyAs(o, tag) {
  const c = deepClone(o); const ids = new Map();
  const name = (x) => { ids.set(x.id, `${tag}:${x.id}`); (x.effects || []).forEach((fx) => { ids.set(fx.id, `${tag}:${fx.id}`); }); (x.tracks || []).forEach((t) => t.clips.forEach(name)); };
  name(c);
  const fix = (x) => {
    if (x.kind === 'video') x.srcOf = x.srcOf || x.id;
    if (x.kind === 'video' || x.kind === 'group') x.muted = true; // the original makes the sound
    x.id = ids.get(x.id);
    if (ids.has(x.parent)) x.parent = ids.get(x.parent);
    if (x.matte && ids.has(x.matte.layer)) x.matte.layer = ids.get(x.matte.layer);
    for (const fx of x.effects || []) {
      fx.id = ids.get(fx.id);
      for (const v of Object.values(fx.params || {})) if (v && ids.has(v.v)) v.v = ids.get(v.v);
    }
    if (x.tracks) x.tracks = x.tracks.filter((t) => t.type === 'visual').map((t) => { t.id = `${tag}:${t.id}`; t.clips.forEach(fix); return t; });
  };
  fix(c);
  return c;
}

// Fill slot `s` with a copy of `o` (and the layers it is linked to, which only move it). shift: from the time of
// the original's timeline to the slot's own.
function fillSlot(s, o, list, shift, fps) {
  const chain = [o];
  for (let p = o.parent; p;) { const par = list.find((c) => c.id === p); if (!par || chain.includes(par)) break; chain.push(par); p = par.parent; }
  s.tracks = chain.map((x, i) => {
    const c = copyAs(x, s.id);
    if (c.parent) c.parent = `${s.id}:${x.parent}`;
    c.start = x.start + shift;
    if (i) c.hidden = true;
    else { delete c.matte; c.hidden = false; c.animIn = NONE(); c.animOut = NONE(); c.fadeIn = 0; c.fadeOut = 0; }
    return { id: `${s.id}:t${i}`, type: 'visual', clips: [c], hidden: false, locked: true, muted: false };
  });
  const at = o.start + shift;
  s.hold = [at, at + Math.max(0, o.duration - 1 / fps)];
}

const ownVideo = (tracks) => { for (const t of tracks || []) for (const c of t.clips) { delete c.srcOf; ownVideo(c.tracks); } };

// levels: the timelines around this one, nearest first: { list, off } with off the start of each in project time
export function syncLive(tracks, fps, off = 0, levels = []) {
  const list = tracks.flatMap((t) => t.clips);
  const all = [{ list, off }, ...levels];
  for (const c of list) {
    if (c.live) {
      const lv = all.find((l) => l.list.some((x) => x.id === c.live.of));
      const o = lv && lv.list.find((x) => x.id === c.live.of);
      const inside = (x) => (x.tracks || []).some((t) => t.clips.some((y) => y === c || inside(y)));
      if (o && !inside(o)) fillSlot(c, o, lv.list, lv.off - (off + c.start), fps);
      else ownVideo(c.tracks); // the original is gone: the copy stays, with a video element of its own
    } else {
      delete c.srcOf; // taken out of its slot (ungrouped): a layer like any other
      if (c.kind === 'group') syncLive(c.tracks || [], fps, off + c.start, all);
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
