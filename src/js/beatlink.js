// Beat Link: the marked beats of a song drive layers. Each beat becomes ordinary keyframes on an effect of its own
// (marked fx.beat), so a layer's own keyframes stay as they are, and linking again replaces the last link.
import { state, commit, absStart, walkClips, media } from './state.js';
import { el, toast, uid } from './util.js';
import { newEffect } from './ops.js';
import { beatMarks } from './beats.js';
import { modal, seg } from './transui.js';
import { seeThrough } from './media.js';

// s: strength 0..1, n: number of the beat (Rotate tilts left and right in turn)
export const MOTIONS = {
  size: { label: 'Size', type: 'am_scale_assist', set: { axis: 2 }, key: 'scale', rest: 1, peak: (s) => 1 + 0.4 * s },
  shake: { label: 'Shake', type: 'am_shake', set: { freq: 14, slack: 100, mag: 0 }, key: 'mag', rest: 0, peak: (s) => state.project.width * 0.08 * s, edges: true },
  rotate: { label: 'Rotate', type: 'spin', set: { start: 0, speed: 0 }, key: 'start', rest: 0, peak: (s, n) => (n % 2 ? -12 : 12) * s, edges: true },
  flash: { label: 'Flash', type: 'am_exposure', set: {}, key: 'offset', rest: 0, peak: (s) => 0.9 * s },
};
export const DEFAULTS = { motion: 'size', every: 'beat', strength: 50, decay: 0.4, edges: true };

// Project times of the song's beats: every one, every 2nd (counted from a bar start) or bar starts only
export function linkBeats(song, every) {
  const marks = beatMarks(song, media(song.mediaId).beats); const t0 = absStart(song);
  const bar = (marks.find((m) => m.down) || marks[0] || { i: 0 }).i;
  return marks.filter((m) => (every === 'bar' ? m.down : every === '2' ? (m.i - bar) % 2 === 0 : true)).map((m) => t0 + m.t);
}

// Layers that play at the same time as the song, top one first
export function linkTargets(song) {
  const a = absStart(song); const b = a + song.duration; const out = [];
  walkClips((c, track) => {
    const s = absStart(c);
    if (!track.locked && !['audio', 'null', 'camera'].includes(c.kind) && s < b && s + c.duration > a) out.push(c);
  });
  return out;
}

// Puts the link on one layer; returns how many beats land on it.
export function linkLayer(clip, beats, o) {
  const M = MOTIONS[o.motion]; const f = 1 / (state.project.fps || 30); const start = absStart(clip);
  // the peak sits on a whole frame, or it would fall between two frames and look weaker on some beats
  const at = [];
  for (const b of beats) {
    const t = Math.round((b - start) / f) * f;
    if (t >= 0 && t < clip.duration - f / 2 && !(at.length && t - at[at.length - 1] < 5 * f)) at.push(t); // a pulse needs 5 frames
  }
  if (!at.length) return 0;
  const fx = newEffect(M.type, M.set, { am: M.type.startsWith('am_') }); fx.beat = o.motion;
  const k = [];
  at.forEach((t, n) => {
    if (t >= 2 * f) k.push({ t: t - 2 * f, v: M.rest, e: 'linear' }); // two frames up
    k.push({ t, v: M.peak(o.strength / 100, n), e: 'easeOut' });
    k.push({ t: Math.min(t + o.decay, (at[n + 1] ?? Infinity) - 3 * f), v: M.rest, e: 'linear' });
  });
  fx.params[M.key].k = k;
  clip.effects = clip.effects.filter((x) => x.beat !== o.motion);
  // Tiles goes first: after another effect it repeats only what is on screen
  if (M.edges && o.edges && !clip.effects.some((x) => x.type === 'am_tile' || x.type === 'tile')) { const tile = newEffect('am_tile', { mirror: true }, { am: true }); tile.beat = 'edges'; clip.effects.unshift(tile); }
  clip.effects.push(fx);
  return at.length;
}

export function openBeatLink(song) {
  const layers = linkTargets(song);
  if (!layers.length) { toast('Put a video, picture or text over the song first.', 'warn'); return; }
  let o = { ...DEFAULTS };
  try { o = { ...o, ...JSON.parse(localStorage.getItem('mixtape.beatLink') || '{}') }; } catch { /* defaults */ }
  if (!MOTIONS[o.motion]) o.motion = DEFAULTS.motion;
  const now = layers.find((c) => state.time >= absStart(c) && state.time < absStart(c) + c.duration);
  const picked = new Set([(now || layers[0]).id]);
  const count = el('div', { class: 'hint keep' });
  const list = el('div', { class: 'link-list' });
  const edges = el('input', { type: 'checkbox', checked: o.edges, onchange: () => { o.edges = edges.checked; } });
  const edgeRow = el('label', { class: 'check', title: 'Adds mirrored Tiles, so no gap shows when the layer moves. Cut-outs, text and shapes never get them.' }, edges, 'Cover the edges with Tiles');
  const num = (key, min, max, step) => { const i = el('input', { type: 'number', class: 'text-in trans-dur', min, max, step, value: o[key], onchange: () => { o[key] = Math.max(min, Math.min(max, Number(i.value) || DEFAULTS[key])); i.value = o[key]; } }); return i; };
  const row = (label, control) => el('div', { class: 'field-row' }, el('label', {}, label), control);
  const go = el('button', { class: 'btn primary' }, 'Apply');
  const draw = () => {
    list.innerHTML = '';
    for (const c of layers) list.appendChild(el('button', { class: `btn small ${picked.has(c.id) ? 'accent' : ''}`, 'aria-pressed': String(picked.has(c.id)), title: c.name, onclick: () => { if (!picked.delete(c.id)) picked.add(c.id); draw(); } }, c.name || c.kind));
    edgeRow.style.display = MOTIONS[o.motion].edges ? '' : 'none';
    const n = linkBeats(song, o.every).length;
    count.textContent = `${n} beat${n === 1 ? '' : 's'} at ${media(song.mediaId).beats.bpm} BPM, ${picked.size} layer${picked.size === 1 ? '' : 's'} picked.`;
    go.disabled = !picked.size || !n;
  };
  const close = modal('Beat Link', [
    count,
    row('Layers', el('button', { class: 'btn small', onclick: () => { if (picked.size === layers.length) picked.clear(); else layers.forEach((c) => picked.add(c.id)); draw(); } }, 'All / none')), list,
    row('Animate', seg(Object.entries(MOTIONS).map(([id, m]) => [id, m.label]), () => o.motion, (v) => { o.motion = v; draw(); })),
    row('On', seg([['beat', 'Every beat'], ['2', 'Every 2nd'], ['bar', 'Bar starts']], () => o.every, (v) => { o.every = v; draw(); })),
    row('Strength (%)', num('strength', 1, 100, 1)), row('Fades over (s)', num('decay', 0.05, 2, 0.05)), edgeRow,
  ], (shut) => [el('button', { class: 'btn', onclick: shut }, 'Cancel'), go]);
  go.onclick = async () => {
    go.disabled = true;
    localStorage.setItem('mixtape.beatLink', JSON.stringify(o));
    const beats = linkBeats(song, o.every);
    const bare = await Promise.all(layers.map(seeThrough));
    const done = layers.filter((c, i) => picked.has(c.id) && linkLayer(c, beats, { ...o, edges: o.edges && !bare[i] })).length;
    if (!done) { go.disabled = false; toast('No beat falls on the picked layers.', 'warn'); return; }
    commit(); close();
    toast(`${MOTIONS[o.motion].label} follows the beat on ${done} layer${done === 1 ? '' : 's'}. The keyframes are in the layer's effects.`, 'ok');
  };
  draw();
}
