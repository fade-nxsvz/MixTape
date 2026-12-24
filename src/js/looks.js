// Saved looks: colour corrections, auras and shakes, each a stack of effects built in the mini-editor (transui.js).
// { effects } or, for a look made of several layers, { layers: [{ effects, blend, opacity }] } bottom first.
// behind: an aura whose effects go on a copy behind the layer. duration: what keyframes are timed against.
import { state, ctxTracks, commit, select, selection, findClip, media, makeClip, addTrack, localNow, fits } from './state.js';
import { toast, uid, deepClone, mediaUrl } from './util.js';
import { listPresets } from './userpresets.js';
import { pictureMedia } from './transitions.js';
import { scaleKeys } from './keyframes.js';
import { autoCutout } from './cutout.js';
import { starters } from './starters.js';
import { seeThrough } from './media.js';

export const LOOKS = { cc: 'CC', aura: 'Aura', shake: 'Shake' };
export const listLooks = async (kind) => [...(await listPresets()).filter((p) => p.type === 'look' && (!kind || p.kind === kind)), ...starters('look', kind)];
// "CC 1", "Aura 2": the first number no saved name has taken
export function nextName(word, names) {
  let n = 1; while (names.includes(`${word} ${n}`)) n++;
  return `${word} ${n}`;
}

const around = () => (localStorage.getItem('mixtape.auraAround') === 'subject' ? 'subject' : 'frame');
export const auraAround = { get: around, set: (v) => localStorage.setItem('mixtape.auraAround', v) };

export const layersOf = (preset) => preset.layers || [{ effects: preset.effects }];
// Fresh copies of a look's effects, keyframes stretched to the length of the layer that gets them
function copyEffects(preset, duration, effects = layersOf(preset)[0].effects) {
  const box = { effects: deepClone(effects).map((e) => ({ ...e, id: uid('fx') })) };
  if (preset.duration && duration) scaleKeys(box, duration / preset.duration);
  return box.effects;
}
// The layer under an aura is this much bigger than the one it sits behind, so the glow shows round its edge
export const AURA_GROW = 1.08;
export function grow(c, k = AURA_GROW) {
  const p = c.transform.scale; p.v *= k; (p.k || []).forEach((q) => { q.v *= k; });
  return c;
}
const copyClip = (c, name, extra) => ({ ...deepClone(c), id: uid('clip'), name, animIn: { type: 'none', dur: 0.5 }, animOut: { type: 'none', dur: 0.5 }, ...extra });
// The layer just under `over`: the next track down when it has room, else a new one there
function below(clip, over) {
  const tracks = ctxTracks();
  const at = tracks.findIndex((t) => t.clips.includes(over));
  let track = tracks[at + 1];
  if (!track || track.type !== 'visual' || track.locked || !fits(track, clip.start, clip.duration)) track = addTrack('visual', at + 1);
  track.clips.push(clip);
  track.clips.sort((a, b) => a.start - b.start);
}
// A new block over the clip on the first free track above it (or above everything for an adjustment layer)
function above(clip, over) {
  const tracks = ctxTracks();
  const at = over ? tracks.findIndex((t) => t.clips.includes(over)) : tracks.length;
  const free = tracks.slice(0, Math.max(0, at)).reverse().find((t) => t.type === 'visual' && !t.locked && fits(t, clip.start, clip.duration));
  const track = (over && free) || addTrack('visual', over ? at : 0);
  track.clips.push(clip);
  track.clips.sort((a, b) => a.start - b.start);
}

// CC goes on adjustment layers (over the selected layers, or 5 s from the playhead); auras and shakes on the selected layers.
export async function applyLook(preset) {
  if (state.draft) { toast('Save or cancel what you are making first.', 'warn'); return false; }
  const picked = selection().map((id) => findClip(id).clip).filter((c) => !['audio', 'null', 'camera'].includes(c.kind));
  if (preset.kind === 'cc') {
    const start = picked.length ? Math.min(...picked.map((c) => c.start)) : localNow();
    const end = picked.length ? Math.max(...picked.map((c) => c.start + c.duration)) : start + 5;
    for (const layer of layersOf(preset)) {
      const adj = makeClip('adjustment', { name: preset.name, start, duration: end - start });
      adj.effects = copyEffects(preset, adj.duration, layer.effects);
      if (layer.blend) adj.blend = layer.blend;
      if (layer.opacity !== undefined) adj.transform.opacity.v = layer.opacity;
      above(adj);
      select(adj.id);
    }
  } else {
    if (!picked.length) { toast(`Select the layer to give the ${LOOKS[preset.kind].toLowerCase()} to.`, 'warn'); return false; }
    if (preset.kind === 'shake' || (around() === 'frame' && !preset.behind)) {
      // a ready-made shake hides its gaps with Tiles; a saved one stays as it was made
      const bare = await Promise.all(picked.map((c) => preset.starter && preset.kind === 'shake' && seeThrough(c)));
      picked.forEach((c, i) => c.effects.push(...copyEffects(preset, c.duration).filter((e) => !bare[i] || e.type !== 'am_tile')));
    }
    else if (around() === 'frame') picked.forEach((c) => below(grow(copyClip(c, preset.name, { effects: [...deepClone(c.effects), ...copyEffects(preset, c.duration)] })), c));
    else {
      const pictures = picked.filter((c) => c.kind === 'image' && media(c.mediaId));
      if (!pictures.length) { toast('"Subject" works on pictures only. Set Around to Whole frame for videos and other layers.', 'warn', 7000); return false; }
      for (const c of pictures) {
        const cv = await pictureCanvas(c);
        const cut = await autoCutout(cv.path);
        if (!cut) { toast('No cut-out was made, so the aura was not added.', 'warn'); return false; }
        const pic = await pictureMedia(cv.canvas, c.name || 'picture', 'cutout', cut);
        state.project.media.push(pic);
        const top = copyClip(c, preset.name, { mediaId: pic.id, effects: copyEffects(preset, c.duration) });
        if (preset.behind) grow(top);
        above(top, c);
        if (preset.behind) above(copyClip(c, `${c.name || 'picture'} cut-out`, { mediaId: pic.id }), top);
        select(top.id);
      }
    }
  }
  commit();
  toast(`${preset.name} added.`, 'ok');
  return true;
}
// The picture itself as a canvas (for the cut-out's size) and its path
async function pictureCanvas(c) {
  const m = media(c.mediaId);
  const img = new Image(); img.crossOrigin = 'anonymous'; img.src = mediaUrl(m.path); await img.decode();
  const canvas = document.createElement('canvas'); canvas.width = img.naturalWidth; canvas.height = img.naturalHeight;
  canvas.getContext('2d').drawImage(img, 0, 0);
  return { canvas, path: m.path };
}
