// Transitions between two clips: the selected clip and the next one on its track (or the one before it).
// Built from the In/Out animations: the later clip moves to the track above, starts earlier so the two overlap,
// and gets the "in" half while the earlier clip gets the "out" half. One undo step; everything stays editable.
import { state, findClip, ctxTracks, commit, select, media, addTrack } from './state.js';
import { toast } from './util.js';
import { forEachProp } from './keyframes.js';

export const CUT_TRANSITIONS = [
  { id: 'dissolve', name: 'Dissolve', out: 'none', in: 'fade' },
  { id: 'pushLeft', name: 'Push left', out: 'slideLeft', in: 'slideLeft' },
  { id: 'pushRight', name: 'Push right', out: 'slideRight', in: 'slideRight' },
  { id: 'pushUp', name: 'Push up', out: 'slideUp', in: 'slideUp' },
  { id: 'zoom', name: 'Zoom through', out: 'zoomPunchHard', in: 'zoomIn' },
  { id: 'whip', name: 'Whip', out: 'whipLeft', in: 'whipLeft' },
  { id: 'flash', name: 'Flash', out: 'flash', in: 'flash' },
  { id: 'blur', name: 'Blur', out: 'blur', in: 'blur' },
  { id: 'spin', name: 'Spin', out: 'spin', in: 'spin' },
  { id: 'glitch', name: 'Glitch', out: 'glitch', in: 'glitch' },
];

const EPS = 0.06; // clips this close count as touching
// The pair at the cut nearest the selected clip: [earlier, later, track].
export function cutPair(id = state.sel) {
  const f = findClip(id); if (!f) return null;
  const clips = f.track.clips.slice().sort((a, b) => a.start - b.start);
  const c = f.clip; const i = clips.indexOf(c);
  const next = clips[i + 1]; const prev = clips[i - 1];
  if (next && Math.abs(next.start - (c.start + c.duration)) < EPS) return [c, next, f.track];
  if (prev && Math.abs(c.start - (prev.start + prev.duration)) < EPS) return [prev, c, f.track];
  return null;
}

export function addCutTransition(tid, dur = 0.5) {
  const T = CUT_TRANSITIONS.find((x) => x.id === tid);
  const pair = cutPair();
  if (!T) return false;
  if (!pair) { toast('Select a clip that touches another clip on the same track (end to start)', 'warn'); return false; }
  const [A, B, track] = pair;
  const tracks = ctxTracks();
  const d = Math.min(dur, A.duration * 0.9, B.duration * 0.9);
  // The two need d seconds of overlap. B starts d earlier if it has earlier frames (pictures, text and shapes always
  // do); otherwise A runs d longer if it has frames after its out-point; otherwise B starts d earlier from its start.
  const remapped = (c) => !!(c.remap && c.remap.k && c.remap.k.length);
  const headRoom = (c) => c.kind !== 'video' || (!remapped(c) && (c.in || 0) / (c.speed || 1) >= d - 1e-6);
  const tailRoom = (c) => {
    if (c.kind !== 'video') return true;
    const m = media(c.mediaId); if (!m || remapped(c)) return false;
    return (c.in || 0) + (c.duration + d) * (c.speed || 1) <= (m.duration || 0) + 1e-6;
  };
  let note = '';
  if (headRoom(B) || !tailRoom(A)) {
    if (headRoom(B)) {
      if (B.kind === 'video') B.in -= d * (B.speed || 1);
      B.start -= d; B.duration += d;
      forEachProp(B, (p) => { if (p.k && p.k.length) p.k.forEach((k) => { k.t += d; }); });
    } else {
      // neither clip has spare frames: the later clip moves d earlier as a whole
      B.start -= d;
      note = ` Neither clip had spare frames, so ${B.name || 'the next clip'} now starts ${d.toFixed(2)} s sooner.`;
    }
  } else A.duration += d;
  // the track above A's track, if it has room; otherwise a new one
  const ti = tracks.indexOf(track);
  let up = ti > 0 ? tracks[ti - 1] : null;
  const free = (t) => t && t.type === track.type && !t.locked && t.clips.every((c) => c === B || c.start + c.duration <= B.start + 1e-6 || c.start >= B.start + B.duration - 1e-6);
  if (!free(up)) up = addTrack(track.type, ti, tracks);
  track.clips.splice(track.clips.indexOf(B), 1);
  up.clips.push(B); up.clips.sort((a, b) => a.start - b.start);
  B.animIn = { type: T.in, dur: d };
  A.animOut = { type: T.out, dur: d };
  B.cutTrans = { type: T.id, dur: d, from: A.id };
  select(B.id); commit();
  toast(`${T.name} added between ${A.name || 'the clips'} and ${B.name || 'the next clip'}.${note}`, note ? 'warn' : 'ok', note ? 7000 : 3000);
  return true;
}
