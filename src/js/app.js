// Boot: wires the panels together, menus, keyboard shortcuts, drag & drop, autosave thumbnails, self-test.
import { state, on, emit, commit, undo, redo, saveProject, saveProjectClosing, projectDuration, selectedClip, ctxTracks, walkClips } from './state.js';
import { lutsReady } from './luts.js';
import { el, icon, toast, debounce } from './util.js';
import { initPlayer, toggle, seek, stepFrames, pause, layoutCanvas, requestRender } from './player.js';
import { initPreview } from './preview.js';
import { initLibrary, showTab, libraryTabs } from './library.js';
import { initTimeline, splitDelete, splitSelected, deleteSelected, duplicateSelected, jumpKey, jumpBeat, toggleAllKeys, setZoom, fitZoom, zoomToFit, zoomToSelection } from './timeline.js';
import { initInspector } from './inspector.js';
import { markBeat } from './beatedit.js';
import { importDialog, importPaths, queueScrubCopies } from './media.js';
import { openExportDialog } from './exporter.js';
import { initHome, showHome, createProject, openPath } from './home.js';
import { initPacks, importPack, exportProjectPack, isPackPath } from './packs.js';
import { initUpdates, checkForUpdates } from './updates.js';
import { runSelfTest } from './selftest.js';
import { copySelection, pasteClips, openPasteAttributes } from './clipboard.js';
import { groupSelection, ungroupSelection } from './clipmenu.js';
import { exitGroup, setMark } from './state.js';
import { initTheme, cycleTheme, themePref, themeLabel } from './theme.js';
import { initLayout, setDrawerOpen, drawerOpen } from './layout.js';
import { initSearch, openSearch } from './search.js';
import { initFonts, addFontFiles, isFontPath } from './fonts.js';
import { initSessionLog, hookAppEvents, sessionLogOn, setSessionLog, openSessionLogs } from './sessionlog.js';
import { actionFor, keyLabel } from './shortcuts.js';
import { openSettings } from './settings.js';
import { initCollab } from './collab.js';
import { initModels } from './models.js';

function openEditor() {
  document.getElementById('home').classList.add('hidden');
  document.getElementById('editor').classList.remove('hidden');
  document.getElementById('project-name').value = state.project.name;
  setTimeout(() => { layoutCanvas(); requestRender(); fitZoom(); }, 30);
  queueScrubCopies(state.project.media);
}

async function goHome() {
  if (state.draft) { toast('Save or cancel the transition first.', 'warn'); return; }
  pause();
  await updateThumb();
  await saveProject();
  state.project = null;
  showHome();
}

// Save, from the keyboard and the menu. While a transition or look is being made, that is what it saves.
async function saveNow() {
  if (state.draft) { await (await import('./transui.js')).saveDraft({ stay: true }); return; }
  await updateThumb();
  try { await saveProject(); toast('Saved', 'ok'); } catch (e) { emit('savefailed', e); toast(`MixTape couldn't save this project: ${e.message || e}`, 'error', 12000, { label: 'Try again', run: saveNow }); }
}
async function updateThumb() {
  if (!state.project) return;
  try {
    const cv = document.getElementById('canvas');
    if (!cv.width) return;
    const t = document.createElement('canvas');
    t.width = 320; t.height = Math.round((320 * cv.height) / cv.width);
    const g = t.getContext('2d', { willReadFrequently: true }); g.drawImage(cv, 0, 0, t.width, t.height);
    // the playhead often stands on an empty spot at the end: a black picture doesn't replace a good one
    if (state.project.thumb) { const d = g.getImageData(0, 0, t.width, t.height).data; let hi = 0; for (let i = 0; i < d.length; i += 64) hi = Math.max(hi, d[i], d[i + 1], d[i + 2]); if (hi < 12) return; }
    state.project.thumb = t.toDataURL('image/jpeg', 0.7);
  } catch { /* ignore */ }
}

function buildMenu() {
  const menu = document.getElementById('menu');
  const btn = document.getElementById('menu-btn');
  // kbd is a shortcut action id; its label is read each time the menu opens, so changed shortcuts show
  const kbds = [];
  const item = (label, kbd, fn) => {
    const k = kbd ? el('kbd', {}) : null;
    if (k) kbds.push(() => { k.textContent = keyLabel(kbd); });
    return el('button', { onclick: () => { menu.classList.add('hidden'); fn(); } }, el('span', {}, label), k);
  };
  btn.addEventListener('click', () => kbds.forEach((f) => f()));
  // Session log on / off: the label says what clicking it does
  const logLabel = el('span', {});
  const logItem = el('button', { onclick: () => { menu.classList.add('hidden'); setSessionLog(!sessionLogOn()); } }, logLabel);
  const drawLog = () => { logLabel.textContent = sessionLogOn() ? 'Turn session log off' : 'Turn session log on…'; };
  btn.addEventListener('click', drawLog); drawLog();
  menu.append(
    item('New project', '', () => { const a = state.project && state.project.aspect; return goHome().then(() => createProject(a && a !== 'custom' ? a : '16:9')); }),
    item('Back to home', '', goHome),
    el('div', { class: 'sep' }),
    item('Import media…', 'import', () => importDialog()),
    item('Import 3D model…', '', async () => { const ps = await window.api.openMedia('model'); if (ps && ps.length) { const M = await import('./models.js'); for (const p of ps) await M.importModelLayer(p); } }),
    item('Add a project as a layer…', '', async () => (await import('./projectlayer.js')).openProjectPicker()),
    item('Save', 'save', saveNow),
    item('Save as…', 'saveAs', saveAs),
    item('Export…', 'export', openExportDialog),
    el('div', { class: 'sep' }),
    item('Export project as pack…', '', () => exportProjectPack()),
    item('Import pack…', '', () => importPack(null, { openProject: openPath })),
    el('div', { class: 'sep' }),
    item('Undo', 'undo', undo), item('Redo', 'redo', redo),
    item('Settings…', 'settings', () => openSettings()),
    item('Keyboard shortcuts…', '', () => openSettings('keys')),
    el('div', { class: 'sep' }),
    item('Interpolate a video…', '', async () => (await import('./aitools.js')).openToolDialog('interpolate', { doneLabel: 'Add to media', onDone: (r) => importPaths([r.output]) })),
    item('Enhance a video…', '', async () => (await import('./aitools.js')).openToolDialog('enhance', { doneLabel: 'Add to media', onDone: (r) => importPaths([r.output]) })),
    item('Remove a picture\'s background…', '', async () => {
      const p = await window.api.bgPickImage();
      if (!p) return;
      (await import('./cutout.js')).openCutout({ path: p, name: p.split(/[\\/]/).pop(), saveLabel: 'Save and add to media', onSaved: (f) => importPaths([f]) });
    }),
    item('Open generated files folder', '', () => window.api.openGenerated()),
    el('div', { class: 'sep' }),
    logItem,
    item('Open session logs folder', '', openSessionLogs),
    el('div', { class: 'sep' }),
    item('Locate ffmpeg…', '', async () => { const r = await window.api.setFfmpeg(); updateBadge(); toast(r.ffmpeg ? `Using ${r.ffmpeg}` : 'ffmpeg still not found', r.ffmpeg ? 'ok' : 'error'); }),
    item('Check for updates…', '', checkForUpdates),
  );
  btn.onclick = (e) => { e.stopPropagation(); menu.classList.toggle('hidden'); };
  document.addEventListener('click', () => menu.classList.add('hidden'));
}

async function saveAs() {
  if (state.draft) { toast('Save or cancel the transition first.', 'warn'); return; }
  const p = await window.api.saveAsDialog(state.project.name);
  if (!p) return;
  state.filePath = p;
  state.project.name = p.split(/[\\/]/).pop().replace(/\.mixtape$/, '');
  document.getElementById('project-name').value = state.project.name;
  await saveProject();
  toast(`Saved to ${p}`, 'ok');
}

async function updateBadge() {
  const info = await window.api.info();
  const b = document.getElementById('ffmpeg-badge');
  if (info.ffmpeg) { b.textContent = 'ffmpeg ready'; b.className = 'badge'; b.onclick = null; }
  else { b.textContent = 'ffmpeg missing'; b.className = 'badge bad'; b.title = 'Click to locate ffmpeg.exe'; b.onclick = async () => { await window.api.setFfmpeg(); updateBadge(); }; }
}

// A list opened with the mouse gives the keyboard back once it is closed (Up, Down and Enter still work it).
let mouseSelect = null;
const LIST_KEYS = ['arrowup', 'arrowdown', 'enter', 'escape', 'tab'];
function keyboard() {
  on('load', async () => { const bad = await lutsReady(walkClips); if (bad.length) toast(`${bad[0]} Choose the file again on the layer's Effects tab.`, 'warn', 9000); });
  // pressing on the preview or the timeline ends typing in a field somewhere else. After the release: leaving a field
  // saves it and redraws the timeline, which would swap away the keyframe under the pointer.
  window.addEventListener('pointerdown', (e) => {
    const on = (q) => e.target.closest && e.target.closest(q); mouseSelect = on('select');
    const a = document.activeElement;
    if (a && a.matches('input, textarea, select') && on('#preview, #timeline') && !on('input, textarea, select')) window.addEventListener('pointerup', () => setTimeout(() => { if (document.activeElement === a) a.blur(); }), { once: true, capture: true });
  }, true);
  window.addEventListener('keydown', (e) => {
    if (!state.project || document.getElementById('editor').classList.contains('hidden')) return;
    const t = e.target;
    const tag = (t.tagName || '').toLowerCase();
    const type = String(t.type || '').toLowerCase();
    const k = e.key.toLowerCase();
    // Only typing fields keep the keyboard. A slider, checkbox or button that was just clicked doesn't, so
    // Space, Q, W and the rest still work after touching the zoom slider or a volume slider.
    const typing = tag === 'textarea' || tag === 'select' || t.isContentEditable
      || (tag === 'input' && !['range', 'checkbox', 'radio', 'button', 'submit', 'color', 'file'].includes(type));
    if (tag === 'select' && t === mouseSelect && !t.matches(':open') && !LIST_KEYS.includes(k)) t.blur();
    else if (typing) { if (e.key === 'Escape') t.blur(); return; }
    if (document.querySelector('.modal-back')) return;
    if (['control', 'shift', 'alt', 'meta', 'tab'].includes(k)) return;
    const control = tag === 'input' || tag === 'button';
    if (control && type === 'range' && !e.altKey && /^(arrow|page|home$|end$)/.test(k)) return; // arrows still nudge the slider
    if (control && k === 'enter') return; // Enter still presses a focused button
    if (control) t.blur(); // so Space doesn't also press the button or tick the box
    // Shortcuts are looked up from the (customizable) table in shortcuts.js
    const act = actionFor(e);
    if (!act || !ACTION_RUN[act]) return;
    e.preventDefault();
    ACTION_RUN[act]();
  });
}

const ACTION_RUN = {
  play: () => toggle(),
  frameBack: () => stepFrames(-1),
  frameNext: () => stepFrames(1),
  secBack: () => { pause(); seek(Math.max(0, state.time - 1)); },
  secNext: () => { pause(); seek(state.time + 1); },
  beatBack: () => jumpBeat(-1),
  beatNext: () => jumpBeat(1),
  toStart: () => { pause(); seek(0); },
  toEnd: () => { pause(); seek(projectDuration()); },
  keyBack: () => jumpKey(-1),
  keyNext: () => jumpKey(1),
  split: () => splitSelected(),
  splitLeft: () => splitDelete('left'),
  splitRight: () => splitDelete('right'),
  selectAll: () => { const ids = ctxTracks().filter((t) => !t.locked).flatMap((t) => t.clips.map((c) => c.id)); if (ids.length) { state.multi = ids.slice(0, -1); state.sel = ids[ids.length - 1]; emit('select', state.sel); } },
  delete: () => deleteSelected(),
  duplicate: () => duplicateSelected(),
  copy: () => { if (copySelection()) toast('Copied'); },
  paste: () => pasteClips(),
  pasteAttrs: () => openPasteAttributes(),
  copyKeys: () => import('./keyclip.js').then((m) => m.copyKeys()),
  pasteKeys: () => import('./keyclip.js').then((m) => m.pasteKeys()),
  pasteKeysHere: () => import('./keyclip.js').then((m) => m.pasteKeys(true)),
  group: () => groupSelection(),
  ungroup: () => ungroupSelection(),
  undo: () => undo(),
  redo: () => redo(),
  keyAll: () => toggleAllKeys(),
  beat: () => markBeat({ bar: false }),
  bar: () => markBeat({ bar: true }),
  markIn: () => setMark('in'),
  markOut: () => setMark('out'),
  deselect: () => { const { select } = window.__mt; if (state.sel || !state.ctx.length) select(null); else exitGroup(state.ctx.length - 1); },
  graph: () => import('./grapheditor.js').then((m) => m.toggleGraph()),
  snap: () => { state.snap = !state.snap; toast(`Snapping ${state.snap ? 'on' : 'off'}`); },
  zoomIn: () => setZoom(state.zoom * 1.4),
  zoomOut: () => setZoom(state.zoom / 1.4),
  save: () => saveNow(),
  saveAs: () => saveAs(),
  export: () => openExportDialog(),
  import: () => importDialog(),
  zoomFit: () => zoomToFit(),
  zoomSel: () => zoomToSelection(),
  search: () => openSearch(),
  toggleDrawer: () => setDrawerOpen(!drawerOpen()),
  cycleTheme: () => document.getElementById('theme-btn').click(),
  settings: () => openSettings(),
};
libraryTabs().forEach((id, i) => { ACTION_RUN[`railTab${i + 1}`] = () => showTab(id); });

function dragDrop() {
  const ov = document.getElementById('drop-overlay');
  let depth = 0;
  const isFiles = (e) => e.dataTransfer && [...e.dataTransfer.types].includes('Files');
  window.addEventListener('dragenter', (e) => { if (!isFiles(e) || !state.project) return; depth++; ov.classList.remove('hidden'); });
  window.addEventListener('dragleave', (e) => { if (!isFiles(e)) return; depth = Math.max(0, depth - 1); if (!depth) ov.classList.add('hidden'); });
  window.addEventListener('dragover', (e) => { e.preventDefault(); });
  // the timeline handles its own drops and stops them, so hide the overlay on the way down (capture phase)
  const hideOv = () => { depth = 0; ov.classList.add('hidden'); };
  window.addEventListener('drop', hideOv, true);
  window.addEventListener('dragend', hideOv);
  window.addEventListener('blur', hideOv);
  window.addEventListener('drop', async (e) => {
    e.preventDefault();
    depth = 0; ov.classList.add('hidden');
    if (!state.project) return;
    // a tile from the Media panel dropped on the preview goes in at the playhead
    const mid = e.dataTransfer.getData('application/x-mixtape-media');
    if (mid && e.target.closest('#preview')) { const m = state.project.media.find((x) => x.id === mid); if (m) (await import('./media.js')).addMediaClip(m); return; }
    if (!isFiles(e)) return;
    const all = [...e.dataTransfer.files].map((f) => window.api.pathForFile(f)).filter(Boolean);
    const packs = all.filter(isPackPath);
    const { isModelPath, importModelLayer } = await import('./models.js');
    const models = all.filter(isModelPath);
    const fontFiles = all.filter(isFontPath); const paths = all.filter((p) => !isFontPath(p) && !isPackPath(p) && !isModelPath(p));
    for (const mp of models) await importModelLayer(mp);
    if (fontFiles.length) await addFontFiles(fontFiles);
    for (const pk of packs) await importPack(pk, { openProject: openPath });
    if (paths.length) { showTab('media'); await importPaths(paths); }
  });
}

function topbar() {
  document.getElementById('top-undo').append(icon('undo', 15));
  document.getElementById('top-undo').onclick = () => undo();
  document.getElementById('top-redo').append(icon('redo', 15));
  document.getElementById('top-redo').onclick = () => redo();
  const tb = document.getElementById('theme-btn');
  const paint = () => { tb.innerHTML = ''; tb.append(icon(themePref() === 'light' ? 'sun' : themePref() === 'system' ? 'contrast' : 'moon', 15)); tb.title = `Theme: ${themeLabel()} (click to change)`; };
  tb.onclick = () => { cycleTheme(); toast(`Theme: ${themeLabel()}`); };
  on('theme', paint);
  paint();
  const sb = document.getElementById('settings-btn');
  sb.append(icon('gear', 15));
  sb.onclick = () => openSettings();
  on('prefs', updateBadge);
}

async function boot() {
  const { select } = await import('./state.js');
  window.__mt = { state, select, commit, emit };
  initTheme();
  document.getElementById('export-btn').append(icon('export', 15), 'Export');
  document.getElementById('export-btn').onclick = openExportDialog;
  buildMenu();
  initLibrary();
  initPacks();
  initTimeline();
  initInspector();
  initPlayer(document.getElementById('canvas'), document.getElementById('stage'));
  initPreview();
  initHome(openEditor);
  keyboard();
  dragDrop();
  topbar();
  initLayout();
  initSearch();
  initCollab(openEditor);
  initModels();
  updateBadge();
  if (!new URLSearchParams(location.search).get('selftest')) { initSessionLog(); hookAppEvents(); initUpdates(); }
  const name = document.getElementById('project-name');
  name.addEventListener('change', () => { if (state.project) { state.project.name = name.value.trim() || 'Untitled'; commit(); } });
  name.addEventListener('keydown', (e) => { if (e.key === 'Enter') name.blur(); });
  const saveState = document.getElementById('save-state');
  let unsaved = false; // the last save failed
  on('savefailed', (e) => {
    saveState.textContent = 'Not saved';
    if (!unsaved) toast(`MixTape couldn't save this project: ${e.message || e}`, 'error', 12000, { label: 'Try again', run: saveNow });
    unsaved = true;
  });
  on('saved', () => { unsaved = false; saveState.textContent = `Saved ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`; });
  on('project', () => { saveState.textContent = unsaved ? 'Not saved' : state.draft ? 'Not saved yet' : 'Saving…'; });
  on('rendered', debounce(updateThumb, 4000));
  window.addEventListener('beforeunload', (e) => { if (!saveProjectClosing()) e.preventDefault(); });

  await initFonts();
  const params = new URLSearchParams(location.search);
  if (params.get('selftest')) { await runSelfTest(params.get('selftest'), openEditor, { installEngines: params.get('engines') === 'install', only: params.get('only') }); return; }
  showHome();
}

boot().catch((e) => { console.error(e.stack || e); document.body.appendChild(el('pre', { style: { color: 'var(--danger)', padding: '20px' } }, String(e.stack || e))); });
