// Packs (.mtpack): a whole project, or a set of presets, saved as one small file to give to someone else.
// Media files are left out. Each media entry keeps its file name, size, length and thumbnail, but not where
// the file was (so a pack never carries your folder names). On import, MixTape looks for files of the same
// name next to the pack and in your usual media folders. Whatever it can't find becomes a placeholder that
// shows on the canvas as "Missing", and can be located later from Media (the same happens when a project's
// files are moved).
//
// The file is JSON:
//   { format: 'mixtape-pack', version: 1, app, created, kind: 'project' | 'presets', name,
//     project?: <a .mixtape project, media paths emptied>, presets?: [<preset>, …] }
import { state, on, emit, commit, saveProject } from './state.js';
import { el, icon, toast, uid } from './util.js';
import { listPresets } from './userpresets.js';
import { LOOKS, layersOf } from './looks.js';
import * as SRC from './sources.js';

export const PACK_EXT = 'mtpack';
const FORMAT = 'mixtape-pack';
const VERSION = 1;
const isPack = (p) => String(p || '').toLowerCase().endsWith(`.${PACK_EXT}`);
export { isPack as isPackPath };
const base = (p) => String(p || '').split(/[\\/]/).pop();
const dirOf = (p) => String(p || '').replace(/[\\/][^\\/]*$/, '');
const clone = (o) => JSON.parse(JSON.stringify(o));
const lutOf = (v) => (v && v.type === 'lut_file' && v.params && v.params.file && v.params.file.v ? v.params.file : null);
// A copy that names its LUT files without the folders they are in.
const shareClone = (o) => JSON.parse(JSON.stringify(o), (k, v) => { const f = lutOf(v); if (f) f.v = base(f.v); return v; });
// And back: point them at files of the same name on this PC. One that isn't found keeps its name, and the layer asks for it.
async function relinkLuts(o, dirs) {
  const list = []; const walk = (v) => { if (!v || typeof v !== 'object') return; const f = lutOf(v); if (f) list.push(f); Object.values(v).forEach(walk); }; walk(o);
  if (!list.length) return;
  const found = await window.api.findMedia(list.map((f) => ({ path: '', name: base(f.v) })), dirs);
  list.forEach((f, i) => { if (found[i]) f.v = found[i]; });
}

// ---------- export ----------
// A media entry as it goes into a pack: what it is, not where it was.
function shareMedia(m) {
  const { proxy, scrub, scrubState, scrubShort, missing, source, ...rest } = m;
  return { ...rest, path: '', name: m.name || base(m.path) };
}
// Generated files (smooth slow motion) live on this PC only: the copy remakes them when needed.
function shareClips(tracks) {
  const walk = (list) => list.forEach((t) => t.clips.forEach((c) => {
    if (c.smooth && c.smooth.file) { delete c.smooth.file; delete c.smooth.from; delete c.smooth.to; }
    if (c.tracks) walk(c.tracks);
  }));
  walk(tracks || []);
  return tracks;
}
function sharePreset(p) {
  const q = shareClone(p);
  if (q.pack) { q.pack.media = (q.pack.media || []).map(shareMedia); q.pack.rows.forEach((r) => shareClips([{ clips: r.clips }])); }
  return q;
}
async function writePack(name, body, to) {
  const file = to || await window.api.packSaveDialog(name);
  if (!file) return null;
  const info = await window.api.info().catch(() => ({}));
  const pack = { format: FORMAT, version: VERSION, app: info.version || '', created: new Date().toISOString(), name, ...body };
  await window.api.packWrite(file, JSON.stringify(pack));
  return file;
}

// `to`: write there without asking (the self-test uses it).
export async function exportProjectPack(to) {
  if (!state.project) return;
  const P = shareClone(state.project);
  P.media = P.media.map(shareMedia);
  shareClips(P.tracks);
  const file = await writePack(P.name || 'Project', { kind: 'project', project: P }, to);
  if (!file) return;
  if (to) return file;
  const n = P.media.length;
  toast(`Exported "${P.name}" as a pack${n ? ` (without its ${n} media file${n > 1 ? 's' : ''}: send those along, or the other person gets placeholders)` : ''}.`, 'ok', 7000);
  window.api.reveal(file);
}

export async function exportPresetsPack(presets, name, to) {
  if (!presets.length) return;
  const file = await writePack(name || (presets.length === 1 ? presets[0].name : 'Presets'), { kind: 'presets', presets: presets.map(sharePreset) }, to);
  if (!file) return;
  if (to) return file;
  toast(`Exported ${presets.length} preset${presets.length > 1 ? 's' : ''}.`, 'ok');
  window.api.reveal(file);
}

// Pick which presets go in the pack.
export async function openPresetExport(preselect = []) {
  const all = await listPresets(true);
  if (!all.length) { toast('No presets yet. Save some layers as a preset first.', 'warn'); return; }
  const picked = new Set(preselect.length ? preselect : all.map((p) => p.id));
  const groups = [['Layers', all.filter((p) => p.pack && p.type !== 'transition' && !(p.kinds || []).every((k) => k === 'audio'))], ['Audio', all.filter((p) => p.pack && (p.kinds || []).length && p.kinds.every((k) => k === 'audio'))], ['Graphs', all.filter((p) => p.type === 'graph')],
    ['Transitions', all.filter((p) => p.type === 'transition')], ...Object.entries(LOOKS).map(([k, label]) => [label, all.filter((p) => p.type === 'look' && p.kind === k)])];
  const count = el('span', {});
  const go = el('button', { class: 'btn primary' });
  const sync = () => { count.textContent = `${picked.size} of ${all.length} selected`; go.textContent = `Export ${picked.size}`; go.disabled = !picked.size; };
  const body = el('div', { class: 'modal-body pack-list' });
  for (const [label, list] of groups) {
    if (!list.length) continue;
    body.appendChild(el('div', { class: 'pack-group' }, label));
    for (const p of list) {
      const cb = el('input', { type: 'checkbox', checked: picked.has(p.id), onchange: () => { if (cb.checked) picked.add(p.id); else picked.delete(p.id); sync(); } });
      body.appendChild(el('label', { class: 'pack-row' }, cb,
        p.thumb ? el('span', { class: 'pack-thumb', style: { backgroundImage: `url(${p.thumb})` } }) : el('span', { class: 'pack-thumb' }, icon('bookmark', 14)),
        el('span', {}, p.name)));
    }
  }
  const all1 = (v) => { body.querySelectorAll('input[type=checkbox]').forEach((c) => { c.checked = v; }); picked.clear(); if (v) all.forEach((p) => picked.add(p.id)); sync(); };
  const close = () => back.remove();
  go.onclick = async () => { close(); await exportPresetsPack(all.filter((p) => picked.has(p.id))); };
  const modal = el('div', { class: 'modal' },
    el('div', { class: 'modal-head' }, 'Export presets', el('button', { class: 'icon-btn', onclick: close }, icon('x', 16))),
    el('div', { class: 'hint pack-hint' }, 'Saves the chosen presets in one .mtpack file. Pictures, video and sound they use are not included: send those files along, or the other person gets placeholders to fill in.'),
    body,
    el('div', { class: 'modal-foot' }, el('span', { class: 'muted small', style: { marginRight: 'auto' } }, count),
      el('button', { class: 'btn ghost', onclick: () => all1(true) }, 'All'), el('button', { class: 'btn ghost', onclick: () => all1(false) }, 'None'),
      el('button', { class: 'btn', onclick: close }, 'Cancel'), go));
  const back = el('div', { class: 'modal-back' }, modal);
  back.addEventListener('mousedown', (e) => { if (e.target === back) close(); });
  document.getElementById('modal-root').appendChild(back);
  sync();
}

// ---------- import ----------
let userDirs = null;
async function searchDirs(packFile) {
  if (!userDirs) { const info = await window.api.info().catch(() => ({})); userDirs = info.mediaDirs || []; }
  return [dirOf(packFile), ...userDirs];
}
// Point each media entry at a file on this PC (same name), or mark it missing.
async function relink(list, dirs) {
  if (!list.length) return 0;
  const found = await window.api.findMedia(list.map((m) => ({ path: m.path, name: m.name || base(m.path) })), dirs);
  let lost = 0;
  list.forEach((m, i) => {
    if (found[i]) { m.path = found[i]; delete m.missing; } else { m.missing = true; lost++; }
  });
  return lost;
}

function readPack(json) {
  let p;
  try { p = JSON.parse(json); } catch { throw new Error('This file is not a MixTape pack.'); }
  if (!p || p.format !== FORMAT) throw new Error('This file is not a MixTape pack.');
  if (p.version > VERSION) throw new Error('This pack was made by a newer MixTape. Update MixTape to open it.');
  if (p.kind === 'project' && (!p.project || !Array.isArray(p.project.tracks))) throw new Error('This pack has no project in it.');
  if (p.kind === 'presets' && !Array.isArray(p.presets)) throw new Error('This pack has no presets in it.');
  if (!['project', 'presets'].includes(p.kind)) throw new Error('This pack holds something this MixTape does not know.');
  return p;
}

const isLook = (p) => p.type === 'look' && !!LOOKS[p.kind] && [].concat(layersOf(p)).every((l) => l && Array.isArray(l.effects) && l.effects.every((e) => e && typeof e.type === 'string'));
// Two presets with the same content: everything but their id, thumbnail and when they were imported
const contentOf = (p) => { const { id, thumb, thumbV, imported, ...rest } = sharePreset(p); return JSON.stringify(rest); };

// Import a pack: a project opens as a new project; presets, transitions and looks go to their own tabs.
// openProject(path) opens a saved project (home.js passes its own, so this module needn't import it).
export async function importPack(file, { openProject } = {}) {
  file = file || await window.api.packOpenDialog();
  if (!file) return null;
  let pack;
  try { pack = readPack(await window.api.packRead(file)); } catch (e) { toast(`Couldn't import: ${e.message || e}`, 'error', 6000); return null; }
  const dirs = await searchDirs(file);
  if (pack.kind === 'project') {
    const P = pack.project;
    P.media = P.media || [];
    const lost = await relink(P.media, dirs);
    await relinkLuts(P.tracks, dirs);
    P.name = P.name || pack.name || 'Imported';
    const path = await window.api.newProjectPath(P.name);
    P.name = base(path).replace(/\.mixtape$/, '');
    await window.api.writeProject(path, JSON.stringify(P));
    if (state.project && state.filePath) await saveProject(); // the open project is kept before the new one replaces it
    if (openProject) await openProject(path);
    toast(lost ? `Opened "${P.name}". ${lost} media file${lost > 1 ? 's are' : ' is'} missing: find ${lost > 1 ? 'them' : 'it'} in Media (marked Missing) and click Locate.` : `Opened "${P.name}" with all its media.`, lost ? 'warn' : 'ok', lost ? 9000 : 4000);
    return { kind: 'project', path, lost };
  }
  const mine = await listPresets(true);
  const have = new Set(mine.map((p) => p.id)); const same = new Set(mine.map(contentOf));
  let lost = 0; let n = 0; let looks = 0; let dup = 0; let bad = 0;
  for (const raw of pack.presets) {
    const rows = raw && raw.pack && raw.pack.rows;
    if (!raw || (raw.pack ? !(Array.isArray(rows) && rows.every((r) => r && Array.isArray(r.clips))) : raw.type !== 'graph' && !isLook(raw))) { bad++; continue; }
    if (same.has(contentOf(raw))) { dup++; continue; }
    same.add(contentOf(raw));
    const p = clone(raw);
    if (!p.id || have.has(p.id)) p.id = uid(p.type === 'graph' ? 'crv' : 'pre');
    if (p.pack) lost += await relink(p.pack.media || [], dirs);
    await relinkLuts(p, dirs);
    p.imported = Date.now();
    await window.api.savePreset(p);
    have.add(p.id); if (p.type === 'look') looks++; else n++;
  }
  await listPresets(true);
  emit('presets');
  const many = (k, word) => `${k} ${word}${k === 1 ? '' : 's'}`;
  const added = [n && many(n, 'preset'), looks && many(looks, 'look')].filter(Boolean).join(' and ');
  toast([added ? `Added ${added}.` : 'Nothing new was added.',
    dup && `${dup} ${dup === 1 ? 'was' : 'were'} already here.`,
    bad && `${bad} could not be read by this MixTape.`,
    lost && `${many(lost, 'media file')} they use ${lost > 1 ? 'were' : 'was'} not found; they show as placeholders until you locate them in Media.`].filter(Boolean).join(' '),
  lost || bad ? 'warn' : 'ok', lost || bad ? 8000 : 4000);
  return { kind: 'presets', count: n + looks, looks, dup, bad, lost };
}

// ---------- missing media ----------
// Check the open project's files. Run on open, and after presets with media are added.
export async function checkMissing() {
  const P = state.project;
  if (!P || !P.media.length) return 0;
  const list = P.media.filter((m) => m.path || m.missing);
  const found = await window.api.findMedia(list.map((m) => ({ path: m.path, name: m.name })), []);
  if (state.project !== P) return 0;
  let changed = false; let lost = 0;
  list.forEach((m, i) => {
    const gone = !found[i];
    if (gone) lost++;
    if (!!m.missing !== gone) { changed = true; if (gone) m.missing = true; else delete m.missing; }
  });
  if (changed) emit('project');
  return lost;
}

// Locate one missing file; any other missing files of the same names in that folder are found with it.
export async function locateMedia(m) {
  const f = await window.api.locateMedia(m.name, m.type);
  if (!f) return;
  const fix = async (x, file) => {
    x.path = file; x.name = base(file); delete x.missing;
    SRC.forgetMedia(x.id);
    try {
      const info = await window.api.probe(file);
      if (info) { x.duration = info.duration || x.duration; x.width = info.width || x.width; x.height = info.height || x.height; x.fps = info.fps || x.fps; x.hasAudio = info.hasAudio; }
    } catch { /* keep what the pack said */ }
  };
  await fix(m, f);
  const others = state.project.media.filter((x) => x.missing);
  let more = 0;
  if (others.length) {
    const found = await window.api.findMedia(others.map((x) => ({ path: '', name: x.name })), [dirOf(f)]);
    for (const [i, x] of others.entries()) if (found[i]) { await fix(x, found[i]); more++; }
  }
  commit();
  emit('project');
  const left = state.project.media.filter((x) => x.missing).length;
  toast(`Found ${m.name}${more ? ` and ${more} more in the same folder` : ''}.${left ? ` ${left} still missing.` : ''}`, 'ok');
}

export function initPacks() {
  on('load', () => { checkMissing(); });
}
