// Project model, selection, events, undo history and autosave.
import { uid, debounce, deepClone } from './util.js';
import { prop, shiftKeys, forEachProp } from './keyframes.js';
import { upgradeParentLinks } from './links.js';
import { syncLive, relink } from './live.js';
import { followCut } from './transplan.js';

export const state = {
  project: null,
  filePath: null,
  time: 0,
  playing: false,
  sel: null, // selected clip id
  multi: [], // extra selected clip ids (Ctrl/Shift+click)
  ctx: [], // group ids: the group being edited (empty = main timeline)
  zoom: 90, // timeline px per second
  snap: true,
  quality: 'auto',
  exporting: false,
  draft: null, // set while the transition mini-editor has a scratch project loaded (transui.js)
};

// ---------- events ----------
const listeners = {};
export function on(evt, fn) { (listeners[evt] = listeners[evt] || []).push(fn); }
export function off(evt, fn) { const l = listeners[evt]; const i = l ? l.indexOf(fn) : -1; if (i >= 0) l.splice(i, 1); }
export function emit(evt, data) { (listeners[evt] || []).forEach((fn) => { try { fn(data); } catch (e) { console.error(e); } }); }

// ---------- model factories ----------
export const ASPECTS = {
  '16:9': [16, 9], '9:16': [9, 16], '1:1': [1, 1], '4:5': [4, 5], '4:3': [4, 3], '3:4': [3, 4], '21:9': [21, 9], '2:1': [2, 1],
};
export function dimsForAspect(aspect, short = 1080) {
  const [a, b] = ASPECTS[aspect] || ASPECTS['16:9'];
  const even = (n) => Math.round(n / 2) * 2;
  return a >= b ? [even((short * a) / b), short] : [short, even((short * b) / a)];
}

// bg: a colour or 'transparent'; new projects take the default chosen on the home screen (or in Details).
export function newProject({ name = 'Untitled', aspect = '16:9', fps = 30, bg = (globalThis.localStorage && localStorage.getItem('mixtape.defaultBg')) || '#000000' } = {}) {
  const [width, height] = dimsForAspect(aspect);
  return {
    version: 1, name, aspect, width, height, fps, bg,
    media: [],
    tracks: [{ id: uid('trk'), type: 'visual', clips: [], hidden: false, locked: false, muted: false, main: true }],
    created: Date.now(),
  };
}

export function makeTransform() {
  return {
    x: prop(0), y: prop(0), scale: prop(100), scaleX: prop(100), scaleY: prop(100),
    rotation: prop(0), opacity: prop(100), anchorX: prop(0), anchorY: prop(0),
  };
}

export function makeClip(kind, opts = {}) {
  return {
    id: uid('clip'), kind, name: opts.name || kind, mediaId: opts.mediaId || null,
    start: opts.start || 0, duration: opts.duration || 5, in: opts.in || 0, speed: 1,
    volume: 1, fadeIn: 0, fadeOut: 0, muted: false,
    fit: opts.fit || 1, flipX: false, flipY: false, crop: { l: 0, t: 0, r: 0, b: 0 }, blend: 'normal',
    transform: makeTransform(), effects: [],
    animIn: { type: 'none', dur: 0.5 }, animOut: { type: 'none', dur: 0.5 },
    ...(opts.extra || {}),
  };
}

// ---------- lookups ----------
export function media(id) { return state.project && state.project.media.find((m) => m.id === id); }
// Search clips anywhere, including inside groups. Result: { clip, track, ti, ci, tracks, owner (group or null), offset (absolute start of the container) }.
export function findClip(id, tracks = state.project && state.project.tracks, owner = null, offset = 0) {
  if (!tracks || !id) return null;
  for (let ti = 0; ti < tracks.length; ti++) {
    const track = tracks[ti];
    const ci = track.clips.findIndex((c) => c.id === id);
    if (ci >= 0) return { clip: track.clips[ci], track, ti, ci, tracks, owner, offset };
  }
  for (const track of tracks) for (const c of track.clips) {
    if (c.kind !== 'group' || !c.tracks) continue;
    const f = findClip(id, c.tracks, c, offset + c.start);
    if (f) return f;
  }
  return null;
}
export function selectedClip() { const f = findClip(state.sel); return f ? f.clip : null; }
// Every clip in the project, including clips inside groups.
export function walkClips(fn, tracks = state.project && state.project.tracks, owner = null) {
  if (!tracks) return;
  for (const tr of tracks) for (const c of tr.clips) { fn(c, tr, owner); if (c.kind === 'group' && c.tracks) walkClips(fn, c.tracks, c); }
}
// Every clip with its absolute start and the project-time window its container shows (a group cuts off what lies outside it).
// at(t): the clip's local time at project time t. held: [first, last] project time outside which a live slot stands still.
export function walkTimed(fn, tracks = state.project && state.project.tracks, off = 0, win = [-Infinity, Infinity], hidden = false, muted = false, held = [-Infinity, Infinity]) {
  if (!tracks) return;
  const [lo, hi] = held; const into = (t, a, b) => Math.min(b, Math.max(a, t));
  for (const tr of tracks) for (const c of tr.clips) {
    const h = hidden || (tr.type === 'visual' && tr.hidden) || !!c.hidden;
    const m = muted || !!tr.muted;
    const start = off + c.start; const [r0, r1] = c.run || [0, 0]; const first = start - r0; const end = start + c.duration + r1; // run: live.js
    const never = first > hi || end <= lo;
    const from = Math.max(win[0], first <= lo && !never ? -Infinity : first); const to = never ? from : Math.min(win[1], end > hi ? Infinity : end);
    fn(c, { track: tr, start, from, to, hidden: h, muted: m, held, at: (t) => into(t, lo, hi) - start });
    if (c.kind === 'group' && c.tracks) walkTimed(fn, c.tracks, start, [from, to], h, m || !!c.muted, c.hold ? [into(lo, start + c.hold[0], start + c.hold[1]), into(hi, start + c.hold[0], start + c.hold[1])] : held);
  }
}
export function allClips() { const out = []; walkClips((c) => out.push(c)); return out; }
export function projectDuration() {
  return state.project ? state.project.tracks.reduce((m, t) => t.clips.reduce((n, c) => Math.max(n, c.start + c.duration), m), 0) : 0;
}
// The part to export, marked on the ruler (I and O): project.marks = { in, out }, either may be missing.
export function markedSpan() {
  const { in: a = 0, out: b = projectDuration() } = (state.project && state.project.marks) || {};
  return state.project && state.project.marks && Math.min(b, projectDuration()) > a ? [a, Math.min(b, projectDuration())] : null;
}
// Mark the playhead as the start or the end. The same mark on the same spot goes away again.
export function setMark(side) {
  const P = state.project; const t = state.time; const m = { ...P.marks }; const near = 0.5 / (P.fps || 30);
  if (side in m && Math.abs(m[side] - t) < near) delete m[side];
  else { m[side] = t; if ('in' in m && 'out' in m && m.out - m.in < near) delete m[side === 'in' ? 'out' : 'in']; }
  if (Object.keys(m).length) P.marks = m; else delete P.marks;
  commit();
}
export const isVisualKind = (k) => k !== 'audio';
export const trackTypeFor = (clip) => (isVisualKind(clip.kind) ? 'visual' : 'audio');

// ---------- group editing context ----------
export function ctxGroups() {
  const out = []; let tracks = state.project ? state.project.tracks : [];
  for (const id of state.ctx) {
    const g = tracks.flatMap((t) => t.clips).find((c) => c.id === id && c.kind === 'group');
    if (!g) break;
    out.push(g); tracks = g.tracks;
  }
  return out;
}
export function ctxGroup() { const g = ctxGroups(); return g.length ? g[g.length - 1] : null; }
export function ctxTracks() { const g = ctxGroup(); return g ? g.tracks : state.project.tracks; }
// Absolute (project) time of the current context's time 0.
export function ctxOffset() { return ctxGroups().reduce((a, g) => a + g.start, 0); }
// Playhead in the time of the timeline being edited.
export function localNow() { return Math.max(0, state.time - ctxOffset()); }
export function absStart(clip) { const f = findClip(clip.id); return (f ? f.offset : 0) + clip.start; }
export function enterGroup(id) {
  const f = findClip(id);
  if (!f || f.clip.kind !== 'group') return;
  // path from the root to this group
  const path = []; let cur = f;
  while (cur) { path.unshift(cur.clip.id); cur = cur.owner ? findClip(cur.owner.id) : null; }
  state.ctx = path; state.sel = null; state.multi = [];
  emit('ctx'); emit('project'); emit('select', null);
}
export function exitGroup(level = 0) {
  state.ctx = state.ctx.slice(0, level); state.sel = null; state.multi = [];
  emit('ctx'); emit('project'); emit('select', null);
}
function validateCtx() { const n = ctxGroups().length; if (n !== state.ctx.length) { state.ctx = state.ctx.slice(0, n); emit('ctx'); } }

export function select(id, additive = false) {
  if (additive && id) {
    if (state.sel === id) { state.sel = state.multi.pop() || null; }
    else if (state.multi.includes(id)) state.multi = state.multi.filter((x) => x !== id);
    else { if (state.sel) state.multi.push(state.sel); state.sel = id; }
  } else { state.sel = id; state.multi = []; }
  emit('select', state.sel);
}
// All selected ids (primary last).
export function selection() { return [...state.multi.filter((x) => x !== state.sel), ...(state.sel ? [state.sel] : [])].filter((id) => findClip(id)); }

// ---------- tracks ----------
export function newTrack(type, main = false) { return { id: uid('trk'), type, clips: [], hidden: false, locked: false, muted: false, ...(main ? { main: true } : {}) }; }
export function addTrack(type, index, tracks = ctxTracks()) {
  const t = newTrack(type);
  if (index === undefined) {
    if (type === 'visual') {
      const firstVisual = tracks.findIndex((x) => x.type === 'visual');
      tracks.splice(Math.max(0, firstVisual), 0, t);
    } else tracks.push(t);
  } else tracks.splice(index, 0, t);
  return t;
}

export function fits(track, start, dur, ignoreId) {
  return !track.clips.some((c) => c.id !== ignoreId && start < c.start + c.duration - 1e-6 && start + dur > c.start + 1e-6);
}

export function placeClip(clip, preferredTrackId, tracks = ctxTracks()) {
  const type = trackTypeFor(clip);
  let track = preferredTrackId && tracks.find((t) => t.id === preferredTrackId && t.type === type && fits(t, clip.start, clip.duration));
  if (!track && ['text', 'shape', 'adjustment'].includes(clip.kind)) {
    // these are for what is on screen: just above the highest layer they play with, or they would be hidden or do nothing
    const top = tracks.findIndex((t) => t.type === 'visual' && !fits(t, clip.start, clip.duration));
    if (top >= 0) {
      track = tracks.slice(0, top).reverse().find((t) => t.type === 'visual' && !t.locked);
      if (!track) track = addTrack('visual', undefined, tracks);
    }
  }
  if (!track) {
    // main track first, then overlays upward
    const candidates = tracks.filter((t) => t.type === type && !t.locked);
    const ordered = type === 'visual' ? candidates.slice().reverse() : candidates;
    track = ordered.find((t) => fits(t, clip.start, clip.duration));
  }
  if (!track) track = addTrack(type, undefined, tracks);
  track.clips.push(clip);
  track.clips.sort((a, b) => a.start - b.start);
  return track;
}

export function removeClip(id) {
  const f = findClip(id);
  if (!f) return;
  f.track.clips.splice(f.ci, 1);
  // children of a removed layer keep their place on screen
  walkClips((c) => { if (c.parent === id) { delete c.parent; delete c.parentBase; } if (c.matte && c.matte.layer === id) delete c.matte; });
  if (state.sel === id) state.sel = null;
  state.multi = state.multi.filter((x) => x !== id);
}

function pruneList(tracks, root) {
  let out = tracks.filter((t) => t.clips.length || t.main);
  if (!out.some((t) => t.type === 'visual')) out.unshift(newTrack('visual', true));
  // keep visual tracks above audio tracks
  out.sort((a, b) => (a.type === b.type ? 0 : a.type === 'visual' ? -1 : 1));
  for (const t of out) for (const c of t.clips) if (c.kind === 'group') {
    c.tracks = pruneList(c.tracks || [], false);
    // a manga panel's layers always fill the panel (their motions repeat), however long the panel is made
    if (c.manga) for (const t2 of c.tracks) for (const x of t2.clips) if (x.manga) { x.start = 0; x.duration = c.duration; }
  }
  if (!root && !out.length) out = [newTrack('visual', true)];
  return out;
}
// Transitions go along when the cut they are on has moved (transplan.js), on another track if there is no room on theirs.
function followCuts(tracks) {
  const clips = tracks.flatMap((t) => t.clips); const moved = [];
  for (const t of tracks) for (const c of t.clips) {
    if (c.trans && !t.locked && followCut(c, clips)) moved.push(c);
    if (c.kind === 'group' && !c.live && c.tracks) followCuts(c.tracks);
  }
  for (const g of moved) {
    const ti = tracks.findIndex((t) => t.clips.includes(g)); let t = tracks[ti];
    if (!fits(t, g.start, g.duration, g.id)) {
      t.clips.splice(t.clips.indexOf(g), 1);
      t = tracks.slice(0, ti).reverse().find((x) => x.type === 'visual' && !x.locked && fits(x, g.start, g.duration)) || addTrack('visual', ti, tracks);
      t.clips.push(g);
    }
    t.clips.sort((x, y) => x.start - y.start);
  }
}
export function pruneTracks() {
  const p = state.project;
  followCuts(p.tracks);
  p.tracks = pruneList(p.tracks, true);
  syncLive(p.tracks, p.fps || 30, media);
  pruneGenerated(p);
}
// Pictures a transition or aura made for itself (frames, cut-outs) leave with the last layer that uses them.
export const isGenerated = (m) => !!m.gen;
function pruneGenerated(p) {
  if (!p.media.some(isGenerated)) return;
  const used = new Set();
  walkClips((c) => { if (c.mediaId) used.add(c.mediaId); if (c.slot && c.slot.frame) used.add(c.slot.frame); }, p.tracks);
  p.media = p.media.filter((m) => !isGenerated(m) || used.has(m.id));
}

// New ids for clips, their effects and (for groups) every clip inside; links between any of them follow the new ids.
export const reIdClip = (clip) => reIdClips([clip]);
export function reIdClips(clips) {
  const map = new Map();
  const visit = (c) => {
    const nid = uid('clip'); map.set(c.id, nid); c.id = nid;
    (c.effects || []).forEach((fx) => { fx.id = uid('fx'); });
    if (c.kind === 'group') for (const t of c.tracks || []) { t.id = uid('trk'); t.clips.forEach(visit); }
  };
  clips.forEach(visit);
  clips.forEach((c) => relink(c, map));
  return map;
}

// Keep the part of a group's contents between local times a and b, re-timed so a becomes 0.
export function trimGroupContents(g, a, b) {
  for (const t of g.tracks || []) {
    t.clips = t.clips.filter((c) => c.start < b - 1e-6 && c.start + c.duration > a + 1e-6);
    for (const c of t.clips) {
      if (c.start < a) {
        const cut = a - c.start;
        c.in = (c.in || 0) + cut * (c.speed || 1); c.duration -= cut; c.start = a;
        forEachProp(c, (p) => shiftKeys(p, -cut));
      }
      if (c.start + c.duration > b) c.duration = b - c.start;
      c.start -= a;
    }
  }
}

// Cut a group's start at local time a: its contents slide left and stay whole, so making it longer shows them again.
export function slideGroupContents(g, a) {
  if (g.manga) { trimGroupContents(g, a, Infinity); return; } // a panel's layers always start with the panel (pruneList)
  for (const t of g.tracks || []) for (const c of t.clips) c.start -= a;
}

// ---------- editing ops ----------
export function splitClip(id, t) {
  const f = findClip(id);
  if (!f) return null;
  const c = f.clip;
  const local = t - c.start;
  const fr = 1 / state.project.fps;
  if (local < fr || local > c.duration - fr) return null;
  const right = deepClone(c);
  reIdClip(right);
  right.start = t;
  right.duration = c.duration - local;
  right.in = (c.in || 0) + local * (c.speed || 1);
  right.animIn = { type: 'none', dur: c.animIn.dur };
  right.fadeIn = 0;
  forEachProp(right, (p) => shiftKeys(p, -local));
  if (c.kind === 'group') slideGroupContents(right, local);
  c.duration = local;
  c.animOut = { type: 'none', dur: c.animOut.dur };
  c.fadeOut = 0;
  f.track.clips.splice(f.ci + 1, 0, right);
  handOver(c.id, right.id, 'A'); // the piece that now ends at the transition
  return right;
}

// Transitions that show layer `id` as side `from` show layer `to` instead.
export function handOver(id, to, from) {
  walkClips((x) => { if (x.live && x.live.of === id && x.slot && x.slot.from === from) x.live.of = to; const k = from.toLowerCase(); if (x.trans && x.trans[k] === id) x.trans[k] = to; });
}

// A copied layer keeps its parent link only while that parent is on screen at some point of the copy's time.
// Otherwise the copy (pasted far away, or duplicated past the parent's end) would sit frozen in the parent's
// last pose (e.g. a shake null's final zoom), far from where the layer itself says it is.
export function dropStrayParent(c, tracks) {
  if (!c.parent) return;
  const par = tracks.flatMap((t) => t.clips).find((x) => x.id === c.parent);
  const overlaps = par && par.start < c.start + c.duration - 1e-6 && c.start < par.start + par.duration - 1e-6;
  if (!overlaps) { delete c.parent; delete c.parentBase; }
}

// by: how much later the copy starts (default: right after the original)
export const duplicateClip = (id, by) => duplicateClips([id], by)[0] || null;
export function duplicateClips(list, by) {
  const from = list.map((id) => findClip(id)).filter(Boolean); const copies = from.map((f) => deepClone(f.clip));
  reIdClips(copies);
  copies.forEach((c, i) => { c.start = from[i].clip.start + (by ?? from[i].clip.duration); });
  copies.forEach((c, i) => { if (!copies.some((x) => x.id === c.parent)) dropStrayParent(c, from[i].tracks); });
  copies.forEach((c, i) => placeClip(c, from[i].track.id, from[i].tracks));
  return copies;
}

// ---------- history ----------
// Each step keeps the project before (b) and after (a) a change. Alone, undo puts back b. In a shared session
// (collab.js) the friend's edits land in between, so undo only reverses what that step changed (a → b).
const undoStack = [];
const redoStack = [];
let lastSnap = null;
const MAX_UNDO = 120;
let stepPatcher = null; // set by collab.js while a session is on: (fromSnap, toSnap) => applies the difference

export function resetHistory() {
  undoStack.length = 0; redoStack.length = 0;
  lastSnap = JSON.stringify(state.project);
}
export function setStepPatcher(fn) { stepPatcher = fn; }

// 1.2 s after the last change, and at least every 5 s while changes keep coming.
let saveBy = null;
const saveNow = () => { clearTimeout(saveBy); saveBy = null; saveProject().catch((e) => { console.error('autosave failed', e); emit('savefailed', e); }); };
const saveSoon = debounce(saveNow, 1200);
function autosave() { saveSoon(); if (!saveBy) saveBy = setTimeout(saveNow, 5000); }

// Call after any finished change. Live slider drags call emit('render') only and commit on release.
export function commit() {
  pruneTracks();
  const snap = JSON.stringify(state.project);
  if (snap === lastSnap) { emit('project'); return; }
  if (lastSnap) undoStack.push({ b: lastSnap, a: snap });
  if (undoStack.length > MAX_UNDO) undoStack.shift();
  redoStack.length = 0;
  lastSnap = snap;
  emit('project');
  emit('changed');
  autosave();
}

function settle() {
  if (state.sel && !findClip(state.sel)) state.sel = null;
  state.multi = state.multi.filter((x) => findClip(x));
  validateCtx();
}

function restore(snap) {
  const keepMedia = new Map(state.project.media.map((m) => [m.id, m]));
  state.project = JSON.parse(snap);
  // keep runtime-only media info (thumb strips, peaks) that may have been computed after the snapshot
  state.project.media.forEach((m) => { const k = keepMedia.get(m.id); if (k) Object.assign(m, { thumb: m.thumb || k.thumb }); });
  lastSnap = snap;
  settle();
  emit('project');
  emit('select', state.sel);
  emit('changed');
  autosave();
}
function step(from, to) {
  if (!stepPatcher) { restore(to); return; }
  stepPatcher(from, to);
  pruneTracks();
  lastSnap = JSON.stringify(state.project);
  settle();
  emit('project');
  emit('select', state.sel);
  emit('changed');
  autosave();
}
export function undo() { if (!undoStack.length) return; const s = undoStack.pop(); redoStack.push(s); step(s.a, s.b); }
export function redo() { if (!redoStack.length) return; const s = redoStack.pop(); undoStack.push(s); step(s.b, s.a); }

// A change that came from someone else (collab.js): fn changes state.project. It is saved and shown, but it is
// not a step of this person's undo, and it is not sent back.
export function applyExternal(fn) {
  if (!state.project) return;
  fn(state.project);
  pruneTracks();
  lastSnap = JSON.stringify(state.project);
  settle();
  emit('project');
  emit('select', state.sel);
  autosave();
}
// The project as of the last commit (collab.js diffs against it).
export function lastSnapshot() { return lastSnap; }

// Put the open project aside (with its undo history) while a scratch one is edited, then bring it back.
export function stashProject() {
  return { project: state.project, filePath: state.filePath, time: state.time, sel: state.sel, multi: state.multi, ctx: state.ctx, undo: [...undoStack], redo: [...redoStack], lastSnap };
}
export function restoreStash(s) {
  const { undo: u, redo: r, lastSnap: snap, ...rest } = s;
  Object.assign(state, rest);
  undoStack.splice(0, undoStack.length, ...u); redoStack.splice(0, redoStack.length, ...r);
  lastSnap = snap;
  emit('load');
  emit('project');
  emit('select', state.sel);
}

// ---------- save / load ----------
export async function saveProject() {
  if (!state.project || !state.filePath) return;
  state.project.durationCache = projectDuration();
  await window.api.writeProject(state.filePath, JSON.stringify(state.project));
  emit('saved');
}
// The last save, while the window closes. False: it failed and the user chose to keep MixTape open.
export function saveProjectClosing() {
  if (!state.project || !state.filePath) return true;
  state.project.durationCache = projectDuration();
  return window.api.writeProjectClosing(state.filePath, JSON.stringify(state.project));
}

export function loadProjectData(json, filePath) {
  const p = typeof json === 'string' ? JSON.parse(json) : json;
  p.media = p.media || [];
  p.tracks = p.tracks || [];
  upgradeParentLinks(p.tracks); // links saved before v0.7 measured from the parent's pose at link time
  state.project = p;
  state.filePath = filePath;
  state.time = 0;
  state.sel = null;
  state.multi = [];
  state.ctx = [];
  pruneTracks();
  resetHistory();
  emit('load');
  emit('project');
  emit('select', null);
}
