// "Replace with…": put other footage in a layer and keep its place, length, keyframes, effects and masks.
import { state, media, commit, findClip } from './state.js';
import { el, icon, toast } from './util.js';
import { fitFor, importDialog } from './media.js';
import { srcRange } from './keyframes.js';
import { modal } from './transui.js';

export const canReplace = (c) => ['video', 'image', 'audio'].includes(c.kind);
const suits = (c, m) => (c.kind === 'audio') === (m.type === 'audio') && ['video', 'image', 'audio'].includes(m.type);

export function replaceMedia(c, m) {
  const old = media(c.mediaId);
  // another version of the same footage (same length) keeps the trim; anything else starts at its beginning
  const same = old && old.type === m.type && Math.abs((old.duration || 0) - (m.duration || 0)) < 0.1;
  c.kind = m.type; c.mediaId = m.id; c.name = m.name;
  if (c.kind !== 'audio') c.fit = fitFor(m, c.fitMode);
  delete c.smooth; // slow-mo frames made from the old footage
  if (c.kind === 'image') { c.in = 0; c.speed = 1; delete c.remap; }
  else if (!same) {
    const from = srcRange(c)[0];
    if (c.remap && c.remap.k && c.remap.k.length) { c.remap.v -= from; c.remap.k.forEach((k) => { k.v -= from; }); }
    c.in = 0;
  }
  commit();
  const short = c.kind !== 'image' && m.duration && srcRange(c)[1] > m.duration + 0.05;
  toast(short ? `"${m.name}" is shorter than the layer${c.kind === 'audio' ? '.' : ', so its last frame stands still at the end.'}` : `Now shows "${m.name}".`, short ? 'warn' : 'ok', short ? 6000 : undefined);
}

export function openReplace(id) {
  const f = findClip(id); if (!f) return;
  const use = (m) => { close(); const now = findClip(id); if (now) replaceMedia(now.clip, m); };
  const list = state.project.media.filter((m) => !m.gen && suits(f.clip, m) && m.id !== f.clip.mediaId).reverse();
  const grid = el('div', { class: 'projpick' }, ...list.map((m) => el('button', { class: 'projpick-item', title: m.name, onclick: () => use(m) },
    el('div', { class: 'projpick-thumb', style: m.thumb ? { backgroundImage: `url(${m.thumb})` } : {} }, m.thumb ? null : icon(m.type === 'audio' ? 'audio' : 'film', 20)), el('div', { class: 'projpick-name' }, m.name))));
  const close = modal(`Replace "${f.clip.name}"`, [el('div', { class: 'hint keep' }, 'The layer keeps its place, length, keyframes and effects.'), list.length ? grid : el('div', { class: 'empty small' }, 'Nothing else in this project fits. Choose a file.')],
    (shut) => [el('button', { class: 'btn', onclick: shut }, 'Cancel'), el('button', { class: 'btn primary', onclick: async () => {
      const m = (await importDialog(f.clip.kind === 'audio' ? 'audio' : undefined)).find((x) => suits(f.clip, x));
      if (m) use(m);
    } }, 'Choose a file…')]);
}
