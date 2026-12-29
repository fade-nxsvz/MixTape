// Saved layer presets: build a layer (or several) once, save it, then drag it onto any project with every setting intact.
import { state, emit, select, commit, selection, findClip, localNow, makeClip, walkClips } from './state.js';
import { relink } from './live.js';
import { packClips, unpackClips } from './clipboard.js';
import { renderer } from './player.js';
import { el, icon, toast, uid, mediaUrl } from './util.js';
import { evalProp, srcTime } from './keyframes.js';
import * as SRC from './sources.js';

let cache = null;
export async function listPresets(force = false) {
  if (!cache || force) cache = await window.api.listPresets();
  return cache;
}

// Thumbnails are made one way per kind of preset; bump this to remake the saved ones the next time they are listed.
export const THUMB_VERSION = 2;
const topKinds = (pack) => pack.rows.flatMap((r) => r.clips.map((c) => c.kind));
const isAudioPack = (pack) => { const k = topKinds(pack); return k.length > 0 && k.every((x) => x === 'audio'); };
// layers that only change what is under them (and draw nothing themselves): shown over a sample picture
const isGradePack = (pack) => { const k = topKinds(pack).filter((x) => x !== 'audio'); return k.includes('adjustment') && k.every((x) => ['adjustment', 'null', 'camera'].includes(x)); };

// Small picture of the preset. Audio: its waveform. Adjustment layers: their effects on a sample photo.
// Everything else: its layers alone (pictures and video frames loaded first), half a second in or at the middle.
async function thumbFor(pack, dims = state.project) {
  return isAudioPack(pack) ? waveThumb(pack) : layerThumb(pack, dims);
}

// ---------- audio: the waveform of every clip, laid out along the preset's time ----------
const peakCache = new Map(); // file -> Float32Array (100 per second), or null when it can't be read
async function filePeaks(file) {
  if (peakCache.has(file)) return peakCache.get(file);
  let out = null;
  try {
    const res = await fetch(mediaUrl(file));
    if (!res.ok || Number(res.headers.get('content-length') || 0) > 200 * 1024 * 1024) { if (res.body) res.body.cancel().catch(() => {}); } // too big: stop the download
    else {
      const audio = await new OfflineAudioContext(1, 1, 44100).decodeAudioData(await res.arrayBuffer());
      const per = 100; const n = Math.ceil(audio.duration * per); const step = audio.sampleRate / per;
      const ch = []; for (let c = 0; c < Math.min(2, audio.numberOfChannels); c++) ch.push(audio.getChannelData(c));
      out = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        let mx = 0; const a = Math.floor(i * step); const b = Math.min(ch[0].length, Math.floor((i + 1) * step));
        for (const d of ch) for (let j = a; j < b; j += 2) { const v = Math.abs(d[j]); if (v > mx) mx = v; }
        out[i] = mx;
      }
    }
  } catch (e) { console.warn('preset waveform', e); }
  peakCache.set(file, out);
  return out;
}
async function waveThumb(pack) {
  const w = 240; const h = 136;
  const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
  const g = cv.getContext('2d');
  g.fillStyle = '#16171b'; g.fillRect(0, 0, w, h); // content colour
  const dur = Math.max(0.05, pack.duration);
  const laneH = h / pack.rows.length;
  for (const [ri, r] of pack.rows.entries()) {
    const mid = laneH * (ri + 0.5); const amp = laneH * 0.44;
    g.fillStyle = 'rgba(255,255,255,.08)'; g.fillRect(0, Math.round(mid), w, 1); // content colour
    for (const c of r.clips) {
      const m = (pack.media || []).find((x) => x.id === c.mediaId);
      const peaks = m ? await filePeaks(m.proxy || m.path) : null;
      const x0 = (c.start / dur) * w; const x1 = ((c.start + c.duration) / dur) * w;
      g.fillStyle = '#22C3A6'; // content colour (the accent)
      if (!peaks || !peaks.length) { g.globalAlpha = 0.35; g.fillRect(x0, mid - amp * 0.25, Math.max(1, x1 - x0), amp * 0.5); g.globalAlpha = 1; continue; }
      const sp = c.speed || 1; const vol = typeof c.volume === 'object' ? (c.volume.v ?? 1) : (c.volume ?? 1);
      // scale to the loudest part of what the clip plays, so quiet sounds still read
      let top = 0;
      for (let i = Math.max(0, Math.floor(c.in * 100)); i < Math.min(peaks.length, Math.ceil((c.in + c.duration * sp) * 100)); i++) if (peaks[i] > top) top = peaks[i];
      const norm = top > 0 ? 1 / top : 0;
      for (let x = Math.floor(x0); x < Math.ceil(x1); x++) {
        const la = ((x - x0) / w) * dur; const lb = ((x + 1 - x0) / w) * dur; // clip time this column covers
        let mx = 0;
        for (let i = Math.floor((c.in + la * sp) * 100); i <= Math.floor((c.in + lb * sp) * 100) && i < peaks.length; i++) if (i >= 0 && peaks[i] > mx) mx = peaks[i];
        const lt = (la + lb) / 2;
        let f = 1; if (c.fadeIn > 0) f = Math.min(f, lt / c.fadeIn); if (c.fadeOut > 0) f = Math.min(f, (c.duration - lt) / c.fadeOut);
        const y = Math.max(0.6, mx * norm * Math.max(0, Math.min(1, f)) * Math.max(0.15, Math.min(1, vol)) * amp);
        g.fillRect(x, mid - y, 1, y * 2);
      }
    }
  }
  return cv.toDataURL('image/png');
}

// ---------- graphics: render the layers once their pictures and video frames are loaded ----------
async function layerThumb(pack, dims) {
  const borrowed = []; // clip ids whose video elements this render made
  try {
    const P = dims && dims.width ? dims : { width: 1920, height: 1080 };
    const w = 240; const h = Math.max(2, Math.round((w * P.height) / P.width / 2) * 2);
    const t0 = Math.min(0.5, pack.duration / 2);
    // a copy with fresh clip ids, so the render never borrows (and seeks) the project's own video elements
    const rows = JSON.parse(JSON.stringify(pack.rows));
    const idMap = new Map();
    const tr0 = rows.map((r) => ({ clips: r.clips }));
    walkClips((c) => { const n = uid('pthumb'); idMap.set(c.id, n); c.id = n; }, tr0);
    tr0.forEach((t) => t.clips.forEach((c) => relink(c, idMap)));
    walkClips((c) => { if (c.srcOf && !tr0.some((t) => t.clips.some((x) => x.id === c.srcOf))) delete c.srcOf; }, tr0); // never the project's own video
    // center the layers in the picture: shift every top-level layer by the average position, drop links to layers outside
    const top = rows.flatMap((r) => r.clips).filter((c) => c.transform);
    const ids = new Set(top.map((c) => c.id));
    const roots = top.filter((c) => !c.parent || !ids.has(c.parent));
    const grade = isGradePack(pack);
    if (!grade) {
      const mx = roots.reduce((a, c) => a + evalProp(c.transform.x, t0 - c.start), 0) / Math.max(1, roots.length);
      const my = roots.reduce((a, c) => a + evalProp(c.transform.y, t0 - c.start), 0) / Math.max(1, roots.length);
      for (const c of roots) {
        if (c.parent) { delete c.parent; delete c.parentBase; }
        for (const [k, d] of [['x', mx], ['y', my]]) { c.transform[k].v -= d; (c.transform[k].k || []).forEach((q) => { q.v -= d; }); }
      }
    }
    const tracks = rows.map((r) => ({ id: uid('trk'), type: r.type, clips: r.clips, hidden: false }));
    const pool = [...(pack.media || []), ...((state.project && state.project.media) || [])];
    if (grade) {
      const photo = await (await import('./fxpreview.js')).samplePhoto();
      pool.push(photo);
      const pc = makeClip('image', { mediaId: photo.id, start: 0, duration: pack.duration + 1, fit: Math.max(P.width / photo.width, P.height / photo.height) });
      pc.id = uid('pthumb');
      tracks.push({ id: uid('trk'), type: 'visual', clips: [pc], hidden: false });
    }
    const mediaOf = (id) => pool.find((m) => m.id === id);
    // wait for what is on screen at t0: pictures, and video frames seeked to the right time
    const waits = [];
    walkClips((c) => {
      const m = c.mediaId && mediaOf(c.mediaId);
      if (!m || t0 < c.start || t0 >= c.start + c.duration) return;
      if (c.kind === 'video') {
        const v = SRC.mediaElFor(c, m); borrowed.push(SRC.elKey(c));
        v.muted = true; if (!v.paused) v.pause();
        const S = SRC.sourceOf(c, m);
        const target = Math.max(0, Math.min(srcTime(c, t0 - c.start) - S.offset + 0.0005, Math.max(0, S.dur - 0.002)));
        waits.push(SRC.whenReady(v).then(() => SRC.seekExact(v, target)));
      } else if (c.kind === 'image') waits.push(SRC.imageReady(m));
    }, tracks);
    await Promise.all(waits);
    const tmp = { width: P.width, height: P.height, fps: P.fps || 30, ...(state.project || {}), tracks, bg: '#1d1d22' }; // content colour
    tmp.width = P.width; tmp.height = P.height;
    const buf = new Uint8Array(w * h * 4);
    renderer.render(tmp, t0, w, h, { mediaOf, pixels: buf });
    const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
    const g = cv.getContext('2d'); const img = g.createImageData(w, h);
    for (let y = 0; y < h; y++) img.data.set(buf.subarray((h - 1 - y) * w * 4, (h - y) * w * 4), y * w * 4); // GL rows are bottom-up
    g.putImageData(img, 0, 0);
    return cv.toDataURL('image/jpeg', 0.8);
  } catch (e) { console.warn('preset thumbnail failed', e); return null; } finally { borrowed.forEach((id) => SRC.releaseEl(id)); }
}

// Remake the thumbnail of a preset saved before this kind of thumbnail existed, and save it back. Returns the new thumb.
const remaking = new Map();
export function refreshThumb(p) {
  if (!p.pack || (p.thumbV || 0) >= THUMB_VERSION) return Promise.resolve(p.thumb);
  if (remaking.has(p.id)) return remaking.get(p.id);
  const job = (async () => {
    const thumb = await thumbFor(p.pack, p.project);
    if (thumb) { p.thumb = thumb; p.thumbV = THUMB_VERSION; await window.api.savePreset(p); }
    return p.thumb;
  })().finally(() => remaking.delete(p.id));
  remaking.set(p.id, job);
  return job;
}

export async function saveSelectionAsPreset(name) {
  const ids = selection();
  if (!ids.length) { toast('Select one or more layers first.', 'warn'); return null; }
  const pack = packClips(ids);
  if (!pack) return null;
  const first = pack.rows[0].clips[0];
  const preset = {
    id: uid('pre'), name: name || first.name || 'Preset', created: Date.now(), version: 1,
    kinds: [...new Set(pack.rows.flatMap((r) => r.clips.map((c) => c.kind)))], count: pack.rows.reduce((n, r) => n + r.clips.length, 0),
    project: { width: state.project.width, height: state.project.height, fps: state.project.fps },
    pack, thumb: await thumbFor(pack), thumbV: THUMB_VERSION,
  };
  await window.api.savePreset(preset);
  cache = null;
  emit('presets');
  toast(`Saved preset "${preset.name}".`);
  return preset;
}

// A saved graph curve: the shape of the motion between two keyframes ({ e, b }, see grapheditor.js).
export async function saveCurvePreset(name, curve) {
  const preset = { id: uid('crv'), type: 'graph', name: name || 'Curve', created: Date.now(), version: 1, curve: JSON.parse(JSON.stringify(curve)) };
  await window.api.savePreset(preset);
  cache = null;
  emit('presets');
  toast(`Saved curve "${preset.name}".`);
  return preset;
}
// Which Library › Presets tab a preset belongs in.
export function presetGroup(p) {
  if (p.type === 'graph') return 'Graphs';
  if (p.type === 'look') return 'Looks'; // listed in the CC, Aura and Shakes tabs
  if (p.type === 'transition') return 'Transitions'; // listed in the Transitions tab, not under Presets
  if (p.pack && (p.kinds || []).length && p.kinds.every((k) => k === 'audio')) return 'Audio';
  return 'Layers';
}

export function insertPreset(preset, start = localNow(), trackId) {
  if (!preset || !preset.pack) return [];
  const added = unpackClips(preset.pack, start, trackId);
  if (added.length) { select(added[added.length - 1].id); added.slice(0, -1).forEach((c) => state.multi.push(c.id)); commit(); }
  return added;
}
// The look of a preset's top layer on the selected layers; where they are and what they show stays.
export async function applyPresetLook(p) {
  const src = p.pack && p.pack.rows.flatMap((r) => r.clips).find((c) => c.kind !== 'audio' && c.kind !== 'null');
  const to = selection().map((id) => findClip(id)).filter(Boolean).map((f) => f.clip).filter((c) => !['audio', 'camera', 'null'].includes(c.kind));
  if (!to.length) { toast('Select the layers that should get this look first. A click on the preset itself adds its layers instead.', 'warn', 6000); return; }
  if (!src) return;
  const { applyAttributes } = await import('./clipboard.js');
  for (const c of to) applyAttributes(src, c, { effects: true, opacity: true, anims: true, text: true, shape: true, keys: true }, 0);
  commit(); toast(`"${p.name}" is on ${to.length} layer${to.length === 1 ? '' : 's'}.`, 'ok');
}
export async function insertPresetById(id, start, trackId) {
  const p = (await listPresets()).find((x) => x.id === id);
  return insertPreset(p, start, trackId);
}
// Write a preset as it is (transitions use this) and refresh the lists.
export async function savePreset(preset) {
  await window.api.savePreset(preset);
  cache = null;
  emit('presets');
}
export async function deletePreset(id) {
  await window.api.deletePreset(id);
  cache = null;
  emit('presets');
}

// Ask for a line of text (Electron has no window.prompt).
export function askText(title, value = '', okLabel = 'Save') {
  return new Promise((resolve) => {
    const input = el('input', { type: 'text', value, class: 'text-in' });
    const close = (v) => { back.remove(); resolve(v); };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') close(input.value.trim()); if (e.key === 'Escape') close(null); e.stopPropagation(); });
    const modal = el('div', { class: 'modal small' },
      el('div', { class: 'modal-head' }, title, el('button', { class: 'icon-btn', onclick: () => close(null) }, icon('x', 16))),
      el('div', { class: 'modal-body' }, input),
      el('div', { class: 'modal-foot' }, el('button', { class: 'btn', onclick: () => close(null) }, 'Cancel'), el('button', { class: 'btn primary', onclick: () => close(input.value.trim()) }, okLabel)));
    const back = el('div', { class: 'modal-back' }, modal);
    document.getElementById('modal-root').appendChild(back);
    setTimeout(() => { input.focus(); input.select(); }, 0);
  });
}

export async function promptSavePreset() {
  const ids = selection();
  if (!ids.length) { toast('Select one or more layers first.', 'warn'); return; }
  const f = state.project.tracks && ids.length === 1 ? (await import('./state.js')).findClip(ids[0]) : null;
  const name = await askText('Save as preset', (f && f.clip.name) || 'My preset');
  if (name) await saveSelectionAsPreset(name);
}
