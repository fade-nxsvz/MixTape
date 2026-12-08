// Marking beats by hand, on the selected audio clip (or video with sound):
//   B            add a beat at the playhead, or remove the one there. While playing, each press adds one (tap along).
//   Shift+B      the beat nearest the playhead starts a bar (the other bar marks follow every 3 or 4 beats)
//   Alt+click    on a clip: the same as B at that spot (Alt+Shift+click: bar start)
import { state, commit, media, findClip, selectedClip } from './state.js';
import { toast } from './util.js';
import { emptyBeats, toggleBeat, nearestBeat, setBarStart, srcTime } from './beats.js';

export function beatTarget(c = selectedClip()) {
  if (!c || !c.mediaId) return null;
  const m = media(c.mediaId);
  if (!m || !(c.kind === 'audio' || (c.kind === 'video' && m.hasAudio))) return null;
  return { c, m };
}
const offsetOf = (c) => { const f = findClip(c.id); return f ? f.offset : 0; };
// timeline time -> time in the clip's source file, or null outside the clip
export function srcAt(c, t) {
  const lt = t - offsetOf(c) - c.start;
  return lt < -1e-6 || lt > c.duration + 1e-6 ? null : srcTime(c, lt);
}

// Returns 'added', 'removed', 'bar' or null (nothing to mark on).
export function markBeat({ c, t = state.time, bar = false } = {}) {
  const tg = beatTarget(c || undefined);
  if (!tg) { toast('Select an audio clip (or a video with sound) to mark beats on', 'warn'); return null; }
  const s = srcAt(tg.c, t);
  if (s === null) { toast('Put the playhead over the selected clip to mark a beat', 'warn'); return null; }
  const bt = tg.m.beats || (tg.m.beats = emptyBeats());
  let what;
  if (bar) {
    if (nearestBeat(bt, s).i < 0) toggleBeat(bt, s, 0);
    setBarStart(bt, nearestBeat(bt, s).i);
    what = 'bar';
  } else {
    // "the same spot": within about a frame and a half of the timeline
    const tol = Math.max(0.04, (1.5 / (state.project.fps || 30)) * (tg.c.speed || 1));
    what = toggleBeat(bt, s, tol, state.playing);
  }
  if (!bt.times.length) delete tg.m.beats;
  commit();
  return what;
}
