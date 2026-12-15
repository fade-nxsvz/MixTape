// "Add a project as a layer": bring another saved project (a manga panel, a 3D scene project, any edit) into the
// open one at the playhead, like importing a composition in After Effects.
// - A project that is one visual layer (a 3D scene project, or one layer at this project's size) comes in as that
//   layer itself.
// - Anything else comes in as one group named after the project. If the other project is a different size, its
//   layers are linked to a null inside the group that scales them to fit, so nothing is cut off at the edges.
// - A manga project's group remembers its loop (group.manga), so the Manga tab can keep working on it; its motions
//   repeat for as long as the group lasts.
// - Media is merged (files already in this project are reused), clips get new ids, links between them are kept.
import { state, commit, select, localNow, makeClip, newTrack } from './state.js';
import { el, icon, toast, deepClone } from './util.js';
import { unpackClips } from './clipboard.js';
import { upgradeParentLinks } from './links.js';
import { prop } from './keyframes.js';

const base = (p) => String(p || '').split(/[\\/]/).pop();

export async function addProjectAsLayer(file) {
  if (!state.project) return null;
  if (file === state.filePath) { toast('That is the project you have open.', 'warn'); return null; }
  let src;
  try { src = JSON.parse(await window.api.readProject(file)); } catch { toast('Couldn\'t read that project.', 'error'); return null; }
  if (!src || !Array.isArray(src.tracks)) { toast('That file is not a MixTape project.', 'error'); return null; }
  upgradeParentLinks(src.tracks); // older projects measured links differently
  const tracks = src.tracks.map((t) => ({ ...t, clips: (t.clips || []).filter(Boolean) })).filter((t) => t.clips.length);
  const visual = tracks.filter((t) => t.type === 'visual').flatMap((t) => t.clips);
  const audio = tracks.filter((t) => t.type !== 'visual').flatMap((t) => t.clips);
  if (!visual.length && !audio.length) { toast('That project is empty.', 'warn'); return null; }
  const name = src.name || base(file).replace(/\.mixtape$/, '');
  const used = new Set();
  const walk = (list) => list.forEach((c) => { if (c.mediaId) used.add(c.mediaId); if (c.tracks) c.tracks.forEach((t) => walk(t.clips)); (c.scene && c.scene.objects || []).forEach((o) => { if (o.geo && o.geo.mediaId) used.add(o.geo.mediaId); }); });
  tracks.forEach((t) => walk(t.clips));
  const media = (src.media || []).filter((m) => used.has(m.id)).map(deepClone);
  const at = localNow();
  let pack;
  const sameSize = (src.width || 0) === state.project.width && (src.height || 0) === state.project.height;
  if (visual.length === 1 && !audio.length && src.kind !== 'manga' && (visual[0].kind === 'scene3d' || sameSize)) {
    const c = deepClone(visual[0]); c.start = 0;
    pack = { rows: [{ type: 'visual', row: 0, clips: [c] }], duration: c.duration, media };
  } else {
    const inner = deepClone(tracks);
    const t0 = Math.min(...inner.flatMap((t) => t.clips.map((c) => c.start)));
    const end = Math.max(...inner.flatMap((t) => t.clips.map((c) => c.start + c.duration)));
    inner.forEach((t) => t.clips.forEach((c) => { c.start -= t0; }));
    const W = state.project.width; const H = state.project.height;
    const sw = src.width || W; const sh = src.height || H;
    const k = Math.min(W / sw, H / sh);
    if (Math.abs(k - 1) > 1e-3) { // different size: scale everything around the centre with a null
      const nul = makeClip('null', { name: `Fit ${sw}×${sh}`, start: 0, duration: end - t0 });
      if (src.kind === 'manga') nul.manga = 'fit';
      nul.transform.scale = prop(Math.round(k * 10000) / 100);
      inner.forEach((t) => { if (t.type === 'visual') t.clips.forEach((c) => { if (!c.parent) c.parent = nul.id; }); });
      const top = inner.find((t) => t.type === 'visual');
      const nt = newTrack('visual'); nt.clips.push(nul);
      inner.splice(top ? inner.indexOf(top) : 0, 0, nt);
    }
    if (!inner.some((t) => t.type === 'visual')) inner.unshift(newTrack('visual', true));
    else inner.find((t) => t.type === 'visual').main = true;
    const g = makeClip('group', { name, start: 0, duration: end - t0, extra: { tracks: inner } });
    if (src.kind === 'manga') g.manga = { loop: src.loop || 4 };
    pack = { rows: [{ type: 'visual', row: 0, clips: [g] }], duration: g.duration, media };
  }
  const added = unpackClips(pack, at);
  if (!added.length) return null;
  const top = added[added.length - 1];
  if (src.kind === 'manga' && top.kind === 'group') top.name = `${name} (manga panel)`;
  select(top.id); commit();
  const { checkMissing } = await import('./packs.js');
  const lost = await checkMissing();
  toast(`Added "${name}" at the playhead${top.kind === 'group' ? ' as a group: double-click it to edit what is inside' : ''}.${lost ? ` ${lost} media file${lost > 1 ? 's are' : ' is'} missing: locate ${lost > 1 ? 'them' : 'it'} in Media.` : ''}`, lost ? 'warn' : 'ok', 6000);
  return top;
}

// Pick a project: your saved projects (newest first), or any .mixtape file.
export async function openProjectPicker() {
  if (!state.project) return;
  const list = (await window.api.listProjects().catch(() => [])).filter((p) => p.path !== state.filePath);
  const back = el('div', { class: 'modal-back' });
  const close = () => back.remove();
  const pick = async (file) => { close(); await addProjectAsLayer(file); };
  const grid = el('div', { class: 'projpick' });
  for (const p of list) {
    grid.append(el('button', { class: 'projpick-item', title: p.path, onclick: () => pick(p.path) },
      el('span', { class: 'projpick-thumb', style: p.thumb ? { backgroundImage: `url(${p.thumb})` } : {} }, p.thumb ? null : icon('film', 20)),
      el('span', { class: 'projpick-name' }, p.name),
      el('span', { class: 'muted small' }, `${p.width || '?'}×${p.height || '?'}${p.duration ? ` · ${p.duration.toFixed(1)} s` : ''}`)));
  }
  if (!list.length) grid.append(el('div', { class: 'empty small' }, 'No other saved projects yet.'));
  const browse = el('button', { class: 'btn', onclick: async () => { const f = await window.api.openProjectDialog(); if (f) pick(f); } }, 'Browse…');
  back.append(el('div', { class: 'modal projpick-modal' },
    el('div', { class: 'modal-head' }, 'Add a project as a layer', el('button', { class: 'icon-btn', onclick: close }, icon('x', 16))),
    el('div', { class: 'modal-body' }, el('p', { class: 'hint' }, 'The project comes in at the playhead: a 3D scene project as its 3D layer, anything else as one group (double-click it to edit inside). The other project itself isn\'t changed.'), grid),
    el('div', { class: 'modal-foot' }, browse, el('span', { style: { flex: '1' } }), el('button', { class: 'btn', onclick: close }, 'Cancel'))));
  back.addEventListener('mousedown', (e) => { if (e.target === back) close(); });
  document.getElementById('modal-root').appendChild(back);
}
