// Transitions the user builds: saved as presets (type 'transition'), applied to clips as one group.
// Slot layers ({ slot: { from: 'A' | 'B', type: 'subject' | 'frame' } }) get pictures of the chosen clips.
import { state, findClip, ctxTracks, commit, select, media, makeClip, newTrack, addTrack, walkClips, walkTimed, reIdClip, fits } from './state.js';
import { renderer, requestRender, pause } from './player.js';
import { scaleKeys, srcTime } from './keyframes.js';
import { deepClone, toast, uid } from './util.js';
import { listPresets } from './userpresets.js';
import { autoCutout } from './cutout.js';
import { planTiming } from './transplan.js';
import * as SRC from './sources.js';

export const listTransitions = async () => (await listPresets()).filter((p) => p.type === 'transition');

// ---------- pictures of a timeline ----------
// Render `tracks` at time t to a canvas w x h, on transparency unless bg is given.
export async function renderTracks(tracks, t, w, h, { bg = 'transparent', mediaOf = media } = {}) {
  const P = state.project;
  // Load what is on screen at t. A preview copy can become ready while this waits, and the renderer then takes a
  // new, unloaded element: go round again until every video is still the element that was seeked.
  for (let pass = 0; pass < 3; pass++) {
    const waits = []; const videos = [];
    walkTimed((c, { from, to }) => {
      const m = c.mediaId && mediaOf(c.mediaId);
      if (!m || t < from || t >= to) return;
      if (c.kind === 'video') {
        const v = SRC.mediaElFor(c, m); v.muted = true; if (!v.paused) v.pause();
        videos.push([c, m, v]);
        const S = SRC.sourceOf(c, m);
        const at = Math.max(0, Math.min(srcTime(c, t - c.start) - S.offset + 0.0005, Math.max(0, S.dur - 0.002)));
        waits.push(SRC.whenReady(v).then(() => SRC.seekExact(v, at)));
      } else if (c.kind === 'image') waits.push(SRC.imageReady(m));
    }, tracks);
    await Promise.all(waits);
    if (videos.every(([c, m, v]) => SRC.mediaElFor(c, m) === v)) break;
  }
  const buf = new Uint8Array(w * h * 4);
  renderer.render({ ...P, tracks, bg }, t, w, h, { mediaOf, pixels: buf, alpha: true });
  requestRender(); // put the preview back
  const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
  const g = cv.getContext('2d'); const img = g.createImageData(w, h);
  for (let y = 0; y < h; y++) img.data.set(buf.subarray((h - 1 - y) * w * 4, (h - y) * w * 4), y * w * 4); // GL rows are bottom-up
  g.putImageData(img, 0, 0);
  return cv;
}

// One clip of the timeline being edited, alone (with the layers it is linked to), as it looks at its local time lt.
// Its own In/Out animations are left out, so a fade-in does not give an empty first frame.
export async function clipFrame(clip, lt, w = state.project.width, h = state.project.height) {
  const all = ctxTracks().flatMap((t) => t.clips);
  const bare = { ...deepClone(clip), animIn: { type: 'none', dur: 0.5 }, animOut: { type: 'none', dur: 0.5 }, fadeIn: 0, hidden: false };
  delete bare.matte;
  const chain = [bare];
  for (let p = clip.parent; p;) { const par = all.find((c) => c.id === p); if (!par) break; chain.push({ ...deepClone(par), hidden: false }); p = par.parent; }
  // fresh ids, so the render never borrows (and seeks) the preview's own video element
  const fresh = new Map(chain.map((c) => [c.id, uid('tfclip')]));
  chain.forEach((c) => { c.id = fresh.get(c.id); if (c.parent) c.parent = fresh.get(c.parent); });
  const tracks = chain.map((c, i) => ({ id: `tf${i}`, type: 'visual', clips: [c], hidden: false }));
  try { return await renderTracks(tracks, clip.start + lt, w, h); } finally { fresh.forEach((id) => SRC.releaseEl(id)); }
}

const pngBytes = async (cv) => new Uint8Array(await (await new Promise((r) => cv.toBlob(r, 'image/png'))).arrayBuffer());

// Save a canvas as a picture and make its media entry. The caller adds it to the project, so applying stays one undo step.
export async function pictureMedia(cv, name, tag, bytes) {
  const path = await window.api.bgSave(name, bytes || await pngBytes(cv), tag);
  const thumb = document.createElement('canvas'); thumb.width = 160; thumb.height = Math.max(2, Math.round((160 * cv.height) / cv.width));
  thumb.getContext('2d').drawImage(cv, 0, 0, thumb.width, thumb.height);
  return { id: uid('med'), gen: true, path, name: path.split(/[\\/]/).pop(), type: 'image', duration: 0, width: cv.width, height: cv.height, hasAudio: false, fps: 0, proxy: null, thumb: thumb.toDataURL('image/png') };
}

// The local time of the frame a slot shows. A leaves the screen where the block starts when it covers A.
function frameTime(from, kind, clip, plan) {
  const fr = 1 / (state.project.fps || 30);
  if (from === 'B' || (kind === 'intro')) return 0;
  const end = clip.duration - fr;
  return plan.shiftFrom === null ? Math.max(0, Math.min(end, plan.start - clip.start)) : end;
}

// ---------- apply ----------
// opts: { a, b (clip ids), timing: 'insert' | 'cover', duration }. intro uses b, outro uses a, cut uses both.
export async function applyTransition(preset, { a, b, timing = 'insert', duration = preset.duration }) {
  pause();
  const P = state.project;
  const clipA = a && findClip(a); const clipB = b && findClip(b);
  const anchor = preset.kind === 'outro' ? clipA : clipB;
  if (!anchor || (preset.kind === 'cut' && !clipA)) { toast('Choose the layer to take the frame from.', 'warn'); return null; }
  const tracks = ctxTracks();
  if (!tracks.includes(anchor.track)) { toast('That layer is not on the timeline you are editing.', 'warn'); return null; }
  if (anchor.track.locked) { toast('That track is locked.', 'warn'); return null; }
  const dur = Math.max(1 / (P.fps || 30), duration);
  const plan = planTiming({ kind: preset.kind, timing, dur, anchor: anchor.clip });

  // the pictures first: nothing on the timeline changes if one of them fails
  const rows = deepClone(preset.pack.rows);
  const slots = [];
  walkClips((c) => { if (c.slot) slots.push(c); }, rows);
  const made = new Map(); // 'A:subject' -> { pic, frame }
  const frames = new Map();
  for (const c of slots) {
    const { from, type } = c.slot;
    const key = `${from}:${type}`;
    if (made.has(key)) continue;
    const src = (from === 'A' ? clipA : clipB) || anchor;
    if (!frames.has(from)) {
      const cv = await clipFrame(src.clip, frameTime(from, preset.kind, src.clip, plan));
      frames.set(from, { cv, pic: await pictureMedia(cv, `${src.clip.name || 'clip'}`, 'frame') });
    }
    const f = frames.get(from);
    if (type === 'frame') made.set(key, { pic: f.pic, frame: f.pic });
    else {
      const cut = await autoCutout(f.pic.path);
      if (!cut) { toast('No cut-out was made, so the transition was not added.', 'warn'); return null; }
      made.set(key, { pic: await pictureMedia(f.cv, `${src.clip.name || 'clip'}`, 'cutout', cut), frame: f.pic });
    }
  }

  // media: the preset's own pictures (reused when already here) and the new ones
  const ids = new Map();
  // the slot placeholders stay with the preset: only pictures its other layers use come along
  const kept = new Set(); walkClips((c) => { if (c.mediaId && !c.slot) kept.add(c.mediaId); }, rows);
  for (const m of (preset.pack.media || []).filter((x) => kept.has(x.id))) {
    const same = P.media.find((x) => x.id === m.id || x.path === m.path);
    if (same) ids.set(m.id, same.id); else P.media.push(deepClone(m));
  }
  for (const { pic, frame } of made.values()) for (const m of [frame, pic]) if (!P.media.includes(m)) P.media.push(m);

  const ratio = dur / preset.duration;
  const sx = P.width / preset.project.width; const sy = P.height / preset.project.height;
  walkClips((c) => {
    c.start *= ratio; c.duration *= ratio; scaleKeys(c, ratio);
    for (const [k, s] of [['x', sx], ['y', sy], ['anchorX', sx], ['anchorY', sy]]) {
      const p = c.transform && c.transform[k]; if (!p) continue;
      p.v *= s; (p.k || []).forEach((q) => { q.v *= s; });
    }
    if (c.slot) {
      const got = made.get(`${c.slot.from}:${c.slot.type}`);
      c.mediaId = got.pic.id; c.slot.frame = got.frame.id; c.fit = 1;
    } else if (c.mediaId) { c.mediaId = ids.get(c.mediaId) || c.mediaId; c.fit *= Math.min(sx, sy); }
  }, rows);

  const inner = rows.map((r) => ({ ...newTrack(r.type), clips: r.clips }));
  const group = makeClip('group', { name: preset.name, start: plan.start, duration: dur, extra: { tracks: inner, trans: { id: preset.id, kind: preset.kind } } });
  reIdClip(group);

  if (plan.shiftFrom !== null) {
    for (const c of anchor.track.clips) if (c.start >= plan.shiftFrom - 1e-6) c.start += dur;
    anchor.track.clips.push(group);
    anchor.track.clips.sort((x, y) => x.start - y.start);
  } else {
    const ti = tracks.indexOf(anchor.track);
    let up = tracks.slice(0, ti).reverse().find((t) => t.type === 'visual' && !t.locked && fits(t, plan.start, dur));
    if (!up) up = addTrack('visual', ti, tracks);
    up.clips.push(group);
    up.clips.sort((x, y) => x.start - y.start);
  }
  select(group.id);
  commit();
  if (plan.fellBack) toast('Not enough time before that point to cover it, so the transition was inserted.', 'warn', 6000);
  else toast(`${preset.name} added.`, 'ok');
  return group;
}
