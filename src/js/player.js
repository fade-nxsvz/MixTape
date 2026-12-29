// Preview playback: master clock, media element sync (with gain up to 200%), render loop.
import { state, emit, on, media, projectDuration, allClips, walkTimed } from './state.js';
import { clamp } from './util.js';
import { returnOnStop } from './editprefs.js';
import { Renderer } from './renderer.js';
import * as SRC from './sources.js';
import { buildPreviewChain, afxAt, volumeAt } from './audiofx.js';
import { srcTime, srcRate, remapped } from './keyframes.js';

export let renderer = null;
let canvas = null;
let stage = null;
let needs = true;
let last = performance.now();
let audioCtx = null;

export function requestRender() { needs = true; }
// How far ahead (seconds) a cut's video is parked on its first frame before it starts.
export const PREROLL = { playing: 1.5, paused: 0.5 };

export function initPlayer(cv, stageEl) {
  canvas = cv;
  stage = stageEl;
  renderer = new Renderer(canvas);
  new ResizeObserver(() => { layoutCanvas(); requestRender(); }).observe(stage);
  on('project', () => { gc(); requestRender(); });
  window.addEventListener('mt-media-ready', requestRender);
  on('time', requestRender);
  on('select', requestRender);
  requestAnimationFrame(loop);
}

function gc() {
  const ids = new Set(allClips().flatMap((c) => (c.srcOf ? [c.id, c.srcOf] : [c.id])));
  SRC.gcEls(ids);
  if (renderer) renderer.dropClipTextures(ids);
}

export function previewDims() {
  const P = state.project;
  const r = stage.getBoundingClientRect();
  const fit = Math.min((r.width - 16) / P.width, (r.height - 16) / P.height);
  const cssW = Math.max(16, Math.floor(P.width * fit));
  const cssH = Math.max(16, Math.floor(P.height * fit));
  const dpr = window.devicePixelRatio || 1;
  let rw;
  switch (state.quality) {
    case 'full': rw = P.width; break;
    case 'half': rw = P.width / 2; break;
    case 'quarter': rw = P.width / 4; break;
    default: rw = Math.min(P.width, cssW * dpr);
  }
  rw = Math.max(64, Math.round(rw / 2) * 2);
  const rh = Math.max(64, Math.round((rw * P.height) / P.width / 2) * 2);
  return { cssW, cssH, rw, rh };
}

export function layoutCanvas() {
  if (!state.project || !stage) return;
  const d = previewDims();
  canvas.style.width = `${d.cssW}px`;
  canvas.style.height = `${d.cssH}px`;
  emit('layout', d);
}

function gainFor(el) {
  if (el._gain) return el._gain;
  try {
    audioCtx = audioCtx || new AudioContext({ latencyHint: 'interactive' });
    const src = audioCtx.createMediaElementSource(el);
    el._chain = buildPreviewChain(audioCtx, src);
    el._gain = el._chain.gain;
    el.volume = 1;
  } catch (e) { el._gain = { gain: { value: 1 }, fake: true }; }
  return el._gain;
}

function syncMedia(t, playing) {
  const P = state.project;
  let loading = false;
  // Copies in live transition slots share their original's element. What is on screen leads it, the original first.
  const list = []; const taken = new Set();
  walkTimed((c, info) => { if (c.kind === 'video' || c.kind === 'audio') list.push([c, info, (t >= info.from && t < info.to ? 0 : 2) + (c.srcOf ? 1 : 0)]); });
  list.sort((x, y) => x[2] - y[2]);
  list.forEach(([c, info]) => {
    {
      if (taken.has(SRC.elKey(c))) return;
      const m = media(c.mediaId);
      if (!m || m.missing) return; // a missing file is drawn as a placeholder and stays silent
      const el = SRC.mediaElFor(c, m); if (el._held > 0) return;
      const S = SRC.sourceOf(c, m);
      const active = t >= info.from && t < info.to;
      if (!active) {
        if (!el.paused) el.pause();
        // Pre-roll: park a cut that is about to start on its first frame (or, when paused, a cut that just ended
        // on its last frame), so the seek and decode are done before it is on screen.
        const win = playing ? PREROLL.playing : PREROLL.paused;
        const ahead = info.from - t;
        const behind = t - info.to;
        let at = null;
        if (ahead > 0 && ahead < win) at = info.at(info.from);
        else if (!playing && behind >= 0 && behind < win) at = Math.max(0, info.at(info.to - 1 / P.fps));
        if (at !== null && !el.seeking) {
          const first = clamp(srcTime(c, at) - S.offset, 0, Math.max(0, S.dur - 0.001));
          if (Math.abs(el.currentTime - first) > 0.5 / P.fps) el.currentTime = first;
        }
        return;
      }
      taken.add(SRC.elKey(c));
      if (el.readyState < 2) loading = true;
      const lt = info.at(t); const still = t < info.held[0] || t > info.held[1];
      const target = clamp(srcTime(c, lt) - S.offset, 0, Math.max(0, S.dur - 0.001));
      const remap = remapped(c);
      const rate = remap ? srcRate(c, lt) : c.speed;
      // a remapped clip is silent (its sound would speed up, stop and reverse with the picture)
      const audible = !remap && !c.muted && !info.muted && !info.hidden && (c.kind === 'audio' || m.hasAudio !== false);
      let vol = audible ? volumeAt(c, lt) : 0;
      if (c.fadeIn > 0) vol *= Math.min(1, lt / c.fadeIn);
      if (c.fadeOut > 0) vol *= Math.min(1, (c.duration - lt) / c.fadeOut);
      if (playing && !state.exporting) {
        const g = gainFor(el);
        if (g.fake) el.volume = clamp(vol, 0, 1); else g.gain.value = vol;
        el.muted = vol <= 0;
        const fx = afxAt(c, lt);
        if (el._chain) el._chain.update(fx);
        if (el.preservesPitch !== !fx.followSpeed) el.preservesPitch = !fx.followSpeed;
        if (still || (remap && (rate < 0.0625 || rate > 16))) {
          // frozen, reversed or very fast: show the right frame by seeking instead of playing
          if (!el.paused) el.pause();
          if (!el.seeking && Math.abs(el.currentTime - target) > (still ? 1.5 : 0.5) / P.fps) { el.currentTime = target; el.addEventListener('seeked', requestRender, { once: true }); }
        } else {
          if (Math.abs(el.playbackRate - rate) > (remap ? 0.02 : 1e-3)) el.playbackRate = clamp(rate, 0.0625, 16);
          if (el.paused) {
            // a pre-rolled cut is already on (about) the right frame: start it without another seek
            if (el.seeking || Math.abs(el.currentTime - target) > 2 / P.fps) el.currentTime = target;
            el.play().catch(() => {});
          }
          else if (Math.abs(el.currentTime - target) > (remap ? 0.08 : 0.25)) el.currentTime = target;
        }
      } else {
        if (!el.paused) el.pause();
        // paused: exactly this frame. A slowed clip moves less than a frame per step, so small differences count,
        // but each is asked for only once (a video may not land on it exactly)
        // (0.5 ms in, as in an export: exactly on the edge of a frame, a video may show the one before)
        const at = Math.min(target + 0.0005, Math.max(0, S.dur - 0.001)); const off = Math.abs(el.currentTime - at);
        if (!el.seeking && (off > 0.5 / P.fps || (off > 1e-3 && el._sought !== at))) {
          el._sought = at; el.addEventListener('seeked', requestRender, { once: true });
          SRC.seekTo(el, at, requestRender); // drawn again when the new frame is really there
        }
      }
    }
  });
  return loading;
}

let wasLoading = false;
function loop(now) {
  const dt = Math.min(0.25, (now - last) / 1000);
  last = now;
  if (state.project && !state.exporting) {
    if (state.playing) {
      state.time += dt;
      const end = projectDuration();
      if (state.time >= end) { state.time = end; pause(); }
      emit('time', state.time);
      needs = true;
    }
    const loading = syncMedia(state.time, state.playing);
    // render once more on the frame a video finishes loading, so the first frame shows without a scrub
    const settle = wasLoading && !loading;
    wasLoading = loading;
    if (needs || loading || settle) {
      needs = false;
      try {
        const d = previewDims();
        renderer.render(state.project, state.time, d.rw, d.rh, { mediaOf: media });
        emit('rendered');
      } catch (e) { console.error(e); }
    }
  }
  requestAnimationFrame(loop);
}

export function play() {
  if (!state.project) return;
  if (state.time >= projectDuration() - 1e-3) state.time = 0;
  if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume();
  state.playing = true;
  last = performance.now();
  emit('playstate', true);
}
export function pause() {
  state.playing = false;
  SRC.eachEl((id, el) => { if (!el.paused) el.pause(); });
  emit('playstate', false);
  requestRender();
}
// Space / the play button. With "Pause returns to start" on, pausing puts the playhead back where playback began.
let playFrom = null;
export function toggle() {
  if (state.playing) {
    pause();
    if (returnOnStop() && playFrom !== null) seek(playFrom);
    playFrom = null;
  } else { play(); playFrom = state.time; }
}
export function seek(t) {
  state.time = Math.max(0, t);
  emit('time', state.time);
  requestRender();
}
export function stepFrames(n) {
  pause();
  const f = 1 / state.project.fps;
  seek(Math.round(state.time / f) * f + n * f);
}
