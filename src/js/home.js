// Home screen: a "new tape" column (drop a clip, blank aspect presets, tools) and the shelf of saved projects.
// Typing anywhere filters the shelf, Up/Down pick a tape, Enter opens it, Ctrl+N starts a blank project.
import { newProject, loadProjectData, state, commit, saveProject, ASPECTS, on } from './state.js';
import { el, icon, fmtShort, toast } from './util.js';
import { bgPicker, defaultBg, setDefaultBg, isTransparentBg } from './bgpick.js';
import { cycleTheme, themePref, themeLabel } from './theme.js';
import { addFontFiles, isFontPath } from './fonts.js';
import { importPack, isPackPath } from './packs.js';
import { openSettings } from './settings.js';

let onOpen = () => {};
const homeEl = () => document.getElementById('home');
const visible = () => !homeEl().classList.contains('hidden');

const BLANKS = [['16:9', 'YouTube'], ['9:16', 'TikTok · Reels'], ['1:1', 'Square'], ['4:5', 'Portrait'], ['4:3', 'Classic'], ['21:9', 'Cinema']];
const lastAspect = () => localStorage.getItem('mixtape.lastAspect') || '9:16';

export function initHome(openEditor) {
  onOpen = openEditor;
  document.querySelector('.home-search-wrap').prepend(icon('search', 16));
  document.getElementById('tape-drop').prepend(icon('plus', 16));
  const open = document.getElementById('home-open');
  open.append(icon('folder', 14), el('span', {}, 'Open…'));
  open.onclick = openDialog;
  const imp = el('button', { class: 'btn ghost', title: 'Open a project, or add presets, from a .mtpack file someone sent you' }, icon('download', 14), el('span', {}, 'Import pack…'));
  imp.onclick = () => importPack(null, { openProject: openPath });
  open.after(imp);

  const sb = document.getElementById('settings-btn-home');
  sb.append(icon('gear', 15));
  sb.onclick = () => openSettings();

  const tb = document.getElementById('theme-btn-home');
  const paint = () => { tb.innerHTML = ''; tb.append(icon(themePref() === 'light' ? 'sun' : themePref() === 'system' ? 'contrast' : 'moon', 15)); tb.title = `Theme: ${themeLabel()} (click to change)`; };
  tb.onclick = cycleTheme;
  on('theme', paint);
  paint();

  const row = document.getElementById('aspect-row');
  BLANKS.forEach(([a, label]) => {
    const [w, h] = a.split(':').map(Number);
    const k = 18 / Math.max(w, h);
    row.appendChild(el('button', { class: 'aspect-card', title: `New ${a} project`, onclick: () => createProject(a) },
      el('span', { class: 'shape', style: { width: `${w * k}px`, height: `${h * k}px` } }),
      el('span', { class: 'ac-text' }, el('span', { class: 'ac-ratio mono' }, a), el('span', { class: 'muted small' }, label))));
  });
  // background for new projects (remembered; each project can change its own in Details)
  // (rebuilt when Settings closes, since it can change the same thing)
  let bgRow = null;
  const drawBg = () => {
    const hint = el('span', { class: 'muted small' });
    const sayBg = (v) => { hint.textContent = isTransparentBg(v) ? 'Shows as a checkerboard. Export as MOV (ProRes 4444) or WebM (VP9) to keep the transparency.' : ''; };
    sayBg(defaultBg());
    const next = el('div', { class: 'home-bg' }, el('span', { class: 'home-bg-label' }, 'Background'), bgPicker(defaultBg(), (v) => { setDefaultBg(v); sayBg(v); }), hint);
    if (bgRow) bgRow.replaceWith(next); else row.after(next);
    bgRow = next;
  };
  drawBg();
  on('prefs', () => { drawBg(); document.getElementById('nt-hint').textContent = `Ctrl+N → ${lastAspect()}`; });

  const tools = document.getElementById('tool-row');
  const tool = (ic, title, text, run) => el('button', { class: 'tool-card', title: text, onclick: run },
    el('span', { class: 'tool-ic' }, icon(ic, 16)), el('span', {}, el('div', { class: 'tool-title' }, title), el('div', { class: 'muted small' }, text)));
  const aiTool = (kind) => async () => { const { openToolDialog } = await import('./aitools.js'); openToolDialog(kind); };
  tools.append(
    tool('wave', 'Interpolate', 'Raise the frame rate or smooth slow motion', aiTool('interpolate')),
    tool('adjust', 'Enhance', 'Denoise, sharpen or upscale up to 4×', aiTool('enhance')),
    tool('mask', 'Remove background', 'Cut the subject out of a picture', async () => {
      const p = await window.api.bgPickImage();
      if (!p) return;
      const { openCutout } = await import('./cutout.js');
      openCutout({ path: p, name: p.split(/[\\/]/).pop(), saveLabel: 'Save PNG', onSaved: (f) => window.api.reveal(f), onPart: (f) => window.api.reveal(f) });
    }),
    tool('manga', 'Animate a manga panel', 'Move layers, loop motion and pan the camera', async () => {
      const p = await window.api.bgPickImage();
      if (!p) return;
      const { newMangaProject } = await import('./manga.js');
      if (await newMangaProject(p)) onOpen();
    }),
    tool('orbit', '3D scene', 'Animate models, text and lights', async () => {
      const { newScene3d } = await import('./scene3d.js');
      const id = await newScene3d();
      if (!id) return;
      onOpen();
      (await import('./scene3d-editor.js')).openSceneEditor(id);
    }));

  firstAsk();
  initDrop();
  initKeys();
}

// The very first start asks one question and sets the layout and slider direction to match. Never shown to someone who
// already has projects or has changed either setting.
async function firstAsk() {
  if (localStorage.getItem('mixtape.firstAsk') || ['mixtape.look', 'mixtape.ui.look', 'mixtape.sliderDir', 'mixtape.railNames'].some((k) => localStorage.getItem(k) !== null)) return;
  if ((await window.api.listProjects()).length) return;
  const { setLookPref } = await import('./theme.js'); const { railNames } = await import('./layout.js'); const { sliderPrefs } = await import('./slider.js'); const { setAnchorAlt } = await import('./editprefs.js');
  const pick = (look, dir) => () => { if (look) setLookPref(look); sliderPrefs.dir = dir; setAnchorAlt(dir === 'push'); railNames.set(true); localStorage.setItem('mixtape.firstAsk', '1'); card.remove(); };
  const card = el('div', { class: 'first-ask' }, el('b', {}, 'Which editor do you know?'), el('div', { class: 'chips' },
    ...[['Alight Motion', null, 'dial'], ['CapCut', 'capcut', 'push'], ['After Effects', 'aftereffects', 'push'], ['None yet', null, 'push']].map(([n, l, d]) => el('button', { class: 'chip', onclick: pick(l, d) }, n))),
  el('div', { class: 'muted small' }, 'Sets the layout, how sliders move and what dragging the middle of a layer does. You can change them in Settings.'));
  document.getElementById('tape-drop').before(card);
}

// ---------- drop a clip ----------
function initDrop() {
  const zone = document.getElementById('tape-drop');
  const home = homeEl();
  const isFiles = (e) => e.dataTransfer && [...e.dataTransfer.types].includes('Files');
  let depth = 0;
  home.addEventListener('dragenter', (e) => { if (!isFiles(e)) return; depth++; zone.classList.add('over'); });
  home.addEventListener('dragleave', (e) => { if (!isFiles(e)) return; depth = Math.max(0, depth - 1); if (!depth) zone.classList.remove('over'); });
  home.addEventListener('drop', (e) => {
    if (!isFiles(e)) return;
    e.preventDefault(); e.stopPropagation();
    depth = 0; zone.classList.remove('over');
    const all = [...e.dataTransfer.files].map((f) => window.api.pathForFile(f)).filter(Boolean);
    const fontFiles = all.filter(isFontPath);
    if (fontFiles.length) addFontFiles(fontFiles);
    const pk = all.find(isPackPath);
    if (pk) { importPack(pk, { openProject: openPath }); return; }
    const files = all.filter((x) => !isFontPath(x));
    if (files.length) createFromClip(files);
  });
  const pick = async () => { const p = await window.api.pickVideo(); if (p) createFromClip(p); };
  zone.onclick = pick;
  zone.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } };
}

const even = (n) => Math.max(2, Math.round(n / 2) * 2);
// The ASPECTS key whose ratio matches w×h (within 1%), else 'custom'.
function aspectOf(w, h) {
  return Object.keys(ASPECTS).find((k) => { const [a, b] = ASPECTS[k]; return Math.abs(w * b - h * a) <= Math.max(w * b, h * a) * 0.01; }) || 'custom';
}

// New project at the clip's display size (rotation applied) and frame rate, with the clip placed at 0. Several files:
// the first video or picture decides, pictures and videos follow each other and sounds start at 0.
export async function createFromClip(files, { filePath } = {}) {
  const paths = [].concat(files); let path; let info;
  for (path of paths) { info = await window.api.probe(path).catch(() => null); if (info && info.width && info.height) break; }
  if (!info || !info.width || !info.height) { toast('Drop a video or a picture to start a tape from it.', 'warn'); return null; }
  let w = info.width; let h = info.height;
  if (Math.abs(Number(info.rotation) || 0) % 180 === 90) [w, h] = [h, w];
  w = even(w); h = even(h);
  const fps = info.fps > 0 && info.fps <= 240 ? Math.round(info.fps * 1000) / 1000 : 30;
  const base = path.split(/[\\/]/).pop().replace(/\.[^.]+$/, '') || 'Untitled';
  const p = newProject({ name: base, aspect: aspectOf(w, h), fps });
  p.width = w; p.height = h;
  const file = filePath || await window.api.newProjectPath(base);
  p.name = file.split(/[\\/]/).pop().replace(/\.mixtape$/, '');
  loadProjectData(p, file);
  const { importPaths, addMediaClip } = await import('./media.js');
  let at = 0;
  for (const m of await importPaths(paths)) {
    if (m.type === 'audio') { if (paths.length > 1) addMediaClip(m, 0, undefined, false); continue; }
    const c = addMediaClip(m, at, undefined, false); at = c.start + c.duration;
  }
  commit();
  await saveProject();
  onOpen();
  return state.project;
}

// ---------- blank projects ----------
function stamp() {
  const d = new Date();
  return `${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
}

export async function createProject(aspect) {
  localStorage.setItem('mixtape.lastAspect', aspect);
  const p = newProject({ name: `Project ${stamp()}`, aspect });
  const path = await window.api.newProjectPath(p.name);
  p.name = path.split(/[\\/]/).pop().replace(/\.mixtape$/, '');
  loadProjectData(p, path);
  await saveProject();
  onOpen();
}

export async function openPath(path) {
  try {
    const json = await window.api.readProject(path);
    loadProjectData(json, path);
    onOpen();
  } catch (e) {
    toast(`Couldn't open project: ${e.message || e}`, 'error');
  }
}

async function openDialog() {
  const p = await window.api.openProjectDialog();
  if (p) openPath(p);
}

// ---------- the shelf ----------
function ago(ms) {
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 86400 * 30) return `${Math.floor(s / 86400)}d ago`;
  return new Date(ms).toLocaleDateString();
}
const shapeOf = (w, h) => { if (!w || !h) return ''; const a = aspectOf(w, h); return a === 'custom' ? `${w}×${h}` : a; };

const rows = () => [...document.querySelectorAll('#project-grid .tape')];
const shown = () => rows().filter((r) => r.style.display !== 'none');
function select(r, scroll = true) {
  rows().forEach((x) => x.classList.toggle('sel', x === r));
  if (r && scroll) r.scrollIntoView({ block: 'nearest' });
}
function filter(q) {
  const s = q.trim().toLowerCase();
  let n = 0;
  rows().forEach((r) => { const ok = !s || r.dataset.name.toLowerCase().includes(s); r.style.display = ok ? '' : 'none'; n += ok; });
  const cur = document.querySelector('#project-grid .tape.sel');
  if (!cur || cur.style.display === 'none') select(s ? shown()[0] : null);
  const total = rows().length;
  document.querySelector('.shelf-miss').classList.toggle('hidden', !total || n > 0);
  document.getElementById('shelf-count').textContent = s ? `${n} of ${total}` : `${total} tape${total === 1 ? '' : 's'}`;
}

function initKeys() {
  const search = document.getElementById('home-search');
  search.addEventListener('input', () => filter(search.value));
  window.addEventListener('keydown', (e) => {
    if (!visible() || document.querySelector('.modal-back')) return;
    const t = e.target; const tag = (t.tagName || '').toLowerCase();
    const inOther = (tag === 'input' || tag === 'textarea' || tag === 'select' || t.isContentEditable) && t !== search;
    if (inOther) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'n') { e.preventDefault(); createProject(lastAspect()); return; }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'o') { e.preventDefault(); openDialog(); return; }
    if ((e.ctrlKey || e.metaKey) && e.code === 'Comma') { e.preventDefault(); openSettings(); return; }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const list = shown(); if (!list.length) return;
      const i = list.indexOf(document.querySelector('#project-grid .tape.sel'));
      select(list[i < 0 ? 0 : Math.max(0, Math.min(list.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))]);
      return;
    }
    if (e.key === 'Enter') {
      const r = document.querySelector('#project-grid .tape.sel') || (search.value && shown()[0]);
      if (r && (t === search || t === document.body || r.contains(t))) { e.preventDefault(); openPath(r.dataset.path); }
      return;
    }
    if (e.key === 'Escape' && t === search) { search.value = ''; filter(''); search.blur(); return; }
    // a plain printable key typed outside the box starts a search
    if (t !== search && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey && e.key !== ' ' && (tag === 'body' || tag === 'button')) {
      search.focus();
    }
  });
}

export async function showHome() {
  homeEl().classList.remove('hidden');
  document.getElementById('editor').classList.add('hidden');
  document.getElementById('nt-hint').textContent = `Ctrl+N → ${lastAspect()}`;
  const info = await window.api.info();
  const badge = document.getElementById('home-ffmpeg');
  badge.className = `badge ${info.ffmpeg ? 'ok' : 'bad'}`;
  badge.textContent = info.ffmpeg ? 'ffmpeg ready' : 'ffmpeg missing';
  badge.title = info.ffmpeg ? info.ffmpeg : 'ffmpeg was not found: export and preview copies need it';
  const grid = document.getElementById('project-grid');
  grid.innerHTML = '';
  const list = await window.api.listProjects();
  if (!list.length) {
    grid.appendChild(el('div', { class: 'shelf-empty' }, el('div', { class: 'se-reels' }, el('span'), el('span')),
      document.getElementById('blank-tape').content.cloneNode(true),
      el('div', {}, 'No tapes yet'), el('div', { class: 'muted small' }, 'Drop a clip anywhere or press ', el('kbd', {}, 'Ctrl+N'), ' for a blank tape')));
  }
  list.forEach((p, index) => {
    const btn = (ic, title, run) => { const b = el('button', { class: 'icon-btn', title }, icon(ic, 14)); b.onclick = (e) => { e.stopPropagation(); run(); }; return b; };
    const r = el('div', { class: 'tape', tabindex: '-1', 'data-name': p.name, 'data-path': p.path, onclick: () => { select(r); openPath(p.path); } },
      el('span', { class: 'tape-stripe', 'data-frame': String(index + 1).padStart(2, '0') }),
      el('span', { class: 'tape-thumb', style: p.thumb ? { backgroundImage: `url(${p.thumb})` } : {} }, p.thumb ? null : icon('tape', 16)),
      el('span', { class: 'tape-name', title: p.name }, p.name),
      el('span', { class: 'tape-meta mono' },
        el('span', { title: 'Duration' }, fmtShort(p.duration || 0)),
        el('span', { title: 'Aspect ratio' }, shapeOf(p.width, p.height)),
        p.fps ? el('span', { title: 'Frame rate' }, `${+Number(p.fps).toFixed(2)} fps`) : null,
        el('span', { title: 'Last edited' }, ago(p.mtime))),
      el('span', { class: 'tape-acts' },
        btn('play', 'Open', () => openPath(p.path)),
        btn('folder', 'Show in folder', () => window.api.reveal(p.path)),
        btn('trash', 'Move to Recycle Bin', async () => { if (confirm(`Move "${p.name}" to the Recycle Bin?`)) { await window.api.trashProject(p.path); showHome(); } })));
    // Hovering a partially visible thumbnail should not scroll the entire shelf.
    r.onmouseenter = () => select(r, false);
    grid.appendChild(r);
  });
  const search = document.getElementById('home-search');
  filter(search.value);
}

export function currentPath() { return state.filePath; }
