// Media library: import, probing, proxies for codecs the preview can't decode, thumbnails, waveforms.
import { state, commit, emit, makeClip, placeClip, select, findClip, media as mediaById, localNow, ctxTracks } from './state.js';
import { uid, basename, kindOfPath, mediaUrl, toast } from './util.js';
import { beatMarks } from './beats.js';
import * as SRC from './sources.js';

function loadVideo(src) {
  return new Promise((resolve) => {
    const v = document.createElement('video');
    v.crossOrigin = 'anonymous';
    v.preload = 'auto';
    v.muted = true;
    let done = false;
    const fin = (ok) => { if (done) return; done = true; clearTimeout(timer); resolve(ok ? v : null); };
    const timer = setTimeout(() => fin(v.readyState >= 1 && v.videoWidth > 0), 15000);
    v.addEventListener('loadeddata', () => fin(v.videoWidth > 0), { once: true });
    v.addEventListener('error', () => fin(false), { once: true });
    v.src = src;
  });
}
function seek(v, t) {
  return new Promise((r) => {
    const timer = setTimeout(r, 4000);
    v.addEventListener('seeked', () => { clearTimeout(timer); r(); }, { once: true });
    v.currentTime = t;
  });
}
function thumbFrom(source, sw, sh, maxW = 200) {
  const scale = Math.min(1, maxW / sw);
  const cv = document.createElement('canvas');
  cv.width = Math.max(1, Math.round(sw * scale));
  cv.height = Math.max(1, Math.round(sh * scale));
  cv.getContext('2d').drawImage(source, 0, 0, cv.width, cv.height);
  return cv.toDataURL('image/jpeg', 0.72);
}

async function analyzeVideo(m) {
  let v = await loadVideo(mediaUrl(m.path));
  if (!v) {
    toast(`Converting ${m.name} for preview (codec not supported by the preview engine)…`, 'info', 6000);
    m.proxy = await window.api.makeProxy(m.path);
    v = await loadVideo(mediaUrl(m.proxy));
    if (!v) throw new Error('Could not decode video');
  }
  m.width = m.width || v.videoWidth;
  m.height = m.height || v.videoHeight;
  // the browser reports display dimensions (rotation applied); prefer those
  if (v.videoWidth && v.videoHeight) { m.width = v.videoWidth; m.height = v.videoHeight; }
  if (!m.duration || !isFinite(m.duration)) m.duration = isFinite(v.duration) ? v.duration : 5;
  await seek(v, Math.min(m.duration * 0.1, 1));
  m.thumb = thumbFrom(v, v.videoWidth, v.videoHeight);
  v.removeAttribute('src'); v.load();
}
async function analyzeImage(m) {
  const img = new Image();
  img.crossOrigin = 'anonymous';
  await new Promise((res, rej) => { img.onload = res; img.onerror = () => rej(new Error('Could not load image')); img.src = mediaUrl(m.path); });
  m.width = img.naturalWidth || 1000;
  m.height = img.naturalHeight || 1000;
  m.thumb = thumbFrom(img, m.width, m.height);
}
// Text, shapes and pictures with clear edges (cut-outs): mirrored Tiles would show copies of these at their sides.
export async function seeThrough(c) {
  if (c.kind === 'text' || c.kind === 'shape') return true;
  const m = c.kind === 'image' && mediaById(c.mediaId); if (!m || m.missing) return false;
  const img = new Image(); img.crossOrigin = 'anonymous'; img.src = mediaUrl(m.path);
  try { await img.decode(); } catch { return false; }
  const n = 64; const cv = document.createElement('canvas'); cv.width = n; cv.height = n;
  const g = cv.getContext('2d'); g.drawImage(img, 0, 0, n, n); const d = g.getImageData(0, 0, n, n).data;
  let edge = 0; let clear = 0;
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (!x || !y || x === n - 1 || y === n - 1) { edge++; if (d[(y * n + x) * 4 + 3] < 128) clear++; }
  return clear > edge * 0.2;
}
async function analyzeAudio(m) {
  if (m.duration) return;
  const a = document.createElement('audio');
  a.crossOrigin = 'anonymous';
  await new Promise((res) => { a.onloadedmetadata = res; a.onerror = res; a.src = mediaUrl(m.path); setTimeout(res, 8000); });
  m.duration = isFinite(a.duration) ? a.duration : 0;
  if (!m.duration) throw new Error('Could not read audio');
}

export async function importPaths(paths, { addToTimeline = false } = {}) {
  const added = [];
  for (const p of paths) {
    const existing = state.project.media.find((m) => m.path === p);
    if (existing) { added.push(existing); continue; }
    let type = kindOfPath(p);
    if (!type) { toast(`Unsupported file: ${basename(p)}`, 'warn'); continue; }
    const m = { id: uid('med'), path: p, name: basename(p), type, duration: 0, width: 0, height: 0, hasAudio: type === 'audio', fps: 0, proxy: null, thumb: null };
    try {
      const info = await window.api.probe(p);
      if (info) {
        m.duration = info.duration || 0; m.width = info.width; m.height = info.height; m.hasAudio = info.hasAudio; m.fps = info.fps;
        if (type === 'video' && !info.hasVideo && info.hasAudio) { type = 'audio'; m.type = 'audio'; }
      }
      if (type === 'video') await analyzeVideo(m);
      else if (type === 'image') await analyzeImage(m);
      else await analyzeAudio(m);
      if (!info && type === 'video') m.hasAudio = true; // unknown without ffprobe; assume yes
      state.project.media.push(m);
      added.push(m);
    } catch (e) {
      console.error(e);
      toast(`Couldn't import ${m.name}: ${e.message || e}`, 'error', 6000);
    }
  }
  if (added.length) {
    commit();
    queueScrubCopies(added);
    toast(`Imported ${added.length} item${added.length > 1 ? 's' : ''}`, 'ok');
    if (addToTimeline) { let t = localNow(); for (const m of added) { const c = addMediaClip(m, t, undefined, false); t = c.start + c.duration; } if (added.length) commit(); }
  }
  return added;
}

// ---------- scrub copies ----------
// Preview copies with a keyframe on every frame, made in the background for footage whose keyframes are far apart
// (otherwise each seek decodes from the last keyframe: frame steps and short cuts stall). Export uses the original.
//   m.scrub: path of the copy · m.scrubState: 'pending' | 'ready' | 'none' (not needed or failed) · m.scrubShort: its size
export const scrubPref = () => localStorage.getItem('mixtape.scrubCopy') || '720';
export function setScrubPref(v) {
  localStorage.setItem('mixtape.scrubCopy', String(v));
  if (state.project && v !== 'off') queueScrubCopies(state.project.media);
  emit('media');
}
let scrubQ = Promise.resolve();
// What is queued lives here, not in the project: a project saved mid-copy has scrubState 'pending' in its file,
// and trusting that would leave the copy unmade (stuck on OPTIMISING) forever.
const queued = new Set();
const lostCount = new Map(); // copy path → times the preview couldn't open it this session
export function queueScrubCopies(list) {
  const pref = scrubPref();
  if (pref === 'off' || !window.api.makeScrubCopy) return scrubQ;
  const short = Number(pref);
  const todo = (list || []).filter((m) => m.type === 'video' && !queued.has(`${m.id}|${short}`)
    && !(m.scrubShort === short && m.scrubState === 'none'));
  todo.forEach((m) => { queued.add(`${m.id}|${short}`); if (m.scrubState !== 'ready' || m.scrubShort !== short) m.scrubState = 'pending'; });
  if (todo.length) emit('media');
  scrubQ = scrubQ.then(async () => {
    for (const m of todo) {
      queued.delete(`${m.id}|${short}`);
      if (scrubPref() === 'off') { if (m.scrubState === 'pending') m.scrubState = null; continue; }
      let r;
      try { r = await window.api.makeScrubCopy(m.path, short); } catch (e) { r = { path: null, reason: 'failed' }; }
      if (r.path) SRC.clearMissing(r.path);
      m.scrub = r.path || null;
      m.scrubShort = short;
      m.scrubState = r.path ? 'ready' : 'none';
      emit('media');
      requestPreview();
    }
  });
  return scrubQ;
}
// a copy that went missing (cache cleared or evicted): the preview falls back to the original, and it is made again
// A copy that keeps failing (twice in a session) is given up on: the original plays, and nothing loops.
SRC.setScrubLost((path) => {
  if (!state.project) return;
  const n = (lostCount.get(path) || 0) + 1;
  lostCount.set(path, n);
  const lost = state.project.media.filter((m) => m.scrub === path);
  lost.forEach((m) => { m.scrub = null; m.scrubState = n >= 2 ? 'none' : null; if (n >= 2) m.scrubShort = null; }); // retried next time the project opens
  if (lost.length) { if (n < 2) queueScrubCopies(lost); else emit('media'); }
});
// Preferences → Clear: the preview lets go of the copies first (Windows won't delete a file a video element holds
// open), then the cache folder is emptied. Copies for this project are not remade until it is opened again.
export async function clearScrubCopies() {
  const list = state.project ? state.project.media.filter((m) => m.scrub || m.scrubState) : [];
  list.forEach((m) => { m.scrub = null; m.scrubState = null; m.scrubShort = null; });
  if (list.length) { emit('media'); requestPreview(); await new Promise((r) => setTimeout(r, 250)); }
  await window.api.clearScrubCache();
  return window.api.scrubCacheInfo();
}
function requestPreview() { emit('time', state.time); }

export async function importDialog(kind) {
  const paths = await window.api.openMedia(kind);
  if (paths && paths.length) return importPaths(paths);
  return [];
}

// mode 'fit': the whole picture shows inside the canvas. 'fill': it covers the canvas (edges may be cut off).
export function fitFor(m, mode = 'fit') {
  const P = state.project;
  if (!m.width || !m.height) return 1;
  const sx = P.width / m.width; const sy = P.height / m.height;
  return mode === 'fill' ? Math.max(sx, sy) : Math.min(sx, sy);
}

// How new pictures and videos come in (Details → Editor). Kept for every project.
//   picLen: 'bar' (until the next bar start), 'beat' (until the next beat) or '5' (5 seconds). The beat
//   lengths apply only when a clip in the timeline has beats marked; otherwise pictures are 5 seconds.
//   fitImage / fitVideo: 'fit' or 'fill'.
export const mediaPrefs = Object.assign({ picLen: 'bar', fitImage: 'fit', fitVideo: 'fit' }, (() => { try { return JSON.parse(localStorage.getItem('mixtape.mediaPrefs') || '{}'); } catch { return {}; } })());
export function saveMediaPrefs() { localStorage.setItem('mixtape.mediaPrefs', JSON.stringify(mediaPrefs)); }

// Beats marked on clips in the timeline being edited, in that timeline's seconds, sorted.
export function beatTimesLocal() {
  const out = [];
  for (const tr of ctxTracks()) {
    if (tr.muted) continue;
    for (const c of tr.clips) {
      const m = c.mediaId ? mediaById(c.mediaId) : null;
      if (m && m.beats) for (const b of beatMarks(c, m.beats)) out.push({ t: c.start + b.t, down: b.down });
    }
  }
  return out.sort((a, b) => a.t - b.t);
}

// Length of a picture dropped at `start`: up to the next beat or bar start when beats are marked.
export function pictureLength(start) {
  if (mediaPrefs.picLen !== '5') {
    const minLen = 2 / (state.project.fps || 30);
    const next = beatTimesLocal().find((b) => b.t > start + minLen && (mediaPrefs.picLen === 'beat' || b.down));
    // end on a whole frame: beat times come from the audio and usually fall between frames
    if (next) { const fps = state.project.fps || 30; return Math.max(minLen, Math.round(next.t * fps) / fps - start); }
  }
  return 5;
}

// Takes an item out of the project, with the layers that show it. The file on disk is left alone.
export function removeMedia(id) {
  const strip = (tracks) => { for (const t of tracks) { t.clips = t.clips.filter((c) => c.mediaId !== id); for (const c of t.clips) if (c.tracks) strip(c.tracks); } };
  strip(state.project.tracks);
  state.project.media = state.project.media.filter((m) => m.id !== id);
  if (state.sel && !findClip(state.sel)) select(null);
  commit();
}

export function addMediaClip(m, start = localNow(), trackId, done = true) {
  const kind = m.type;
  start = Math.max(0, start);
  const duration = kind === 'image' ? pictureLength(start) : Math.max(0.1, m.duration || 5);
  const fitMode = kind === 'image' ? mediaPrefs.fitImage : kind === 'video' ? mediaPrefs.fitVideo : 'fit';
  const clip = makeClip(kind, { name: m.name, mediaId: m.id, start, duration, fit: kind === 'audio' ? 1 : fitFor(m, fitMode) });
  if (kind !== 'audio') clip.fitMode = fitMode;
  placeClip(clip, trackId);
  select(clip.id);
  if (done) commit();
  return clip;
}

// ---------- waveforms ----------
const peaks = new Map();
const pending = new Map();
let actx = null;
export function getPeaks(mediaId) { return peaks.get(mediaId) || null; }
export function loadPeaks(mediaId, onDone) {
  if (peaks.has(mediaId) || pending.has(mediaId)) return;
  const m = mediaById(mediaId);
  if (!m || m.missing) return;
  const job = (async () => {
    const res = await fetch(mediaUrl(m.proxy || m.path));
    const len = Number(res.headers.get('content-length') || 0);
    // Too big to decode in memory: stop the download and remember, so the next redraw doesn't start another.
    // (An unread, uncancelled response kept filling memory: about 110 MB per project open with a 1 GB video.)
    if (len > 400 * 1024 * 1024) { res.body && res.body.cancel().catch(() => {}); peaks.set(mediaId, null); return; }
    const buf = await res.arrayBuffer();
    actx = actx || new OfflineAudioContext(1, 1, 44100);
    const audio = await actx.decodeAudioData(buf);
    const per = 100; // peaks per second
    const n = Math.ceil(audio.duration * per);
    const out = new Float32Array(n);
    const ch = [];
    for (let c = 0; c < Math.min(2, audio.numberOfChannels); c++) ch.push(audio.getChannelData(c));
    const step = audio.sampleRate / per;
    for (let i = 0; i < n; i++) {
      let mx = 0;
      const a = Math.floor(i * step); const b = Math.min(ch[0].length, Math.floor((i + 1) * step));
      for (const d of ch) for (let j = a; j < b; j += 4) { const v = Math.abs(d[j]); if (v > mx) mx = v; }
      out[i] = mx;
    }
    peaks.set(mediaId, out);
    onDone && onDone();
  })().catch((e) => { console.warn('waveform', e); peaks.set(mediaId, null); }).finally(() => pending.delete(mediaId)); // no retry on every redraw
  pending.set(mediaId, job);
}
