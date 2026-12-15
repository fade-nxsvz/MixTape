// Left panel: material tabs (Media, Audio, Text, Shapes, Effects, Transitions, Filters, Adjustment).
import { state, on, allClips, selectedClip, localNow } from './state.js';
import { el, icon, fmtShort, toast, mediaUrl, basename, foldHints } from './util.js';
import { customFonts, pickFontFiles } from './fonts.js';
import { renderManga } from './manga.js';
import { EFFECTS, CATEGORIES } from './effects.js';
import { FILTERS, ANIMS, TEXT_PRESETS } from './presets.js';
import { CUT_TRANSITIONS, cutPair, addCutTransition } from './cuttrans.js';
import { SHAPE_LIST, SHAPE_DEFAULTS, shapeD } from './shapes.js';
import { openPresetExport, importPack, locateMedia } from './packs.js';
import { listPresets, insertPreset, deletePreset, promptSavePreset, presetGroup, saveCurvePreset, askText, refreshThumb } from './userpresets.js';
import { importDialog, importPaths, addMediaClip } from './media.js';
import { applyEffect, applyFilter, applyAnim, addTextClip, addShapeClip, addSolid, addAdjustment, addNull, addEmptyGroup, addCamera } from './ops.js';
import { groupSelection, parentSelectionToNewNull } from './clipmenu.js';
import { ensureSfx } from './sfx.js';
import { effectPreview, animPreview } from './fxpreview.js';
import { layoutState, setDrawerOpen, drawerOpen, rememberTab } from './layout.js';

const TABS = [
  ['media', 'Media', 'media'], ['audio', 'Audio', 'audio'], ['text', 'Text', 'text'], ['shapes', 'Shapes', 'shapes'], ['elements', 'Elements', 'box'],
  ['effects', 'Effects', 'effects'], ['transitions', 'Transitions', 'transitions'], ['filters', 'Filters', 'filters'], ['adjust', 'Adjust', 'adjust'], ['presets', 'Presets', 'bookmark'],
  ['manga', 'Animate', 'manga'],
];
// tabs added by plugins (plugins.js): id -> render(root)
const PLUGIN_RENDER = {};
// tabs shown only for one kind of project
const KIND_TABS = {}; // tabs that only show in one kind of project (none now: the manga tools work in any project)
const OPEN_FOR_KIND = { manga: 'manga' }; // the tab a kind of project opens on
const ui = { tab: 'media', sub: {}, search: '', filterIntensity: 100, animWhich: 'in', animDur: 0.5 };
let tabsEl; let subEl; let contentEl;

const CAT_COLORS = {
  Blur: ['#3a7bd5', '#00d2ff'], 'Color & Light': ['#f7971e', '#ffd200'], 'Distortion & Warp': ['#8e2de2', '#4a00e0'], // content colour
  Stylize: ['#ee0979', '#ff6a00'], Generate: ['#fc466b', '#3f5efb'], '3D & Perspective': ['#0f2027', '#2c5364'], 'Move & Transform': ['#11998e', '#38ef7d'], // content colour
  Repeat: ['#c94b4b', '#4b134f'], 'Keying & Matte': ['#00b09b', '#96c93d'], Opacity: ['#606c88', '#3f4c6b'], Text: ['#e65c00', '#f9d423'], // content colour
  Utility: ['#485563', '#29323c'], Extras: ['#834d9b', '#d04ed6'], // content colour
};

let titleEl; let filterEl;
export function initLibrary() {
  tabsEl = document.getElementById('lib-tabs');
  subEl = document.getElementById('lib-subnav');
  contentEl = document.getElementById('lib-content');
  titleEl = document.getElementById('drawer-title');
  // the rail: one icon per tab. Clicking the open tab again folds the drawer away (the preview grows).
  TABS.forEach(([id, label, ic], i) => addTabButton(id, label, ic, i));
  loadPlugins();
  // a filter box for whatever the drawer shows
  filterEl = el('input', { type: 'search', class: 'drawer-filter', placeholder: 'Filter…', spellcheck: 'false' });
  filterEl.addEventListener('input', applyFilterBox);
  filterEl.addEventListener('keydown', (e) => { if (e.key === 'Escape') { filterEl.value = ''; applyFilterBox(); filterEl.blur(); } });
  titleEl.parentElement.appendChild(filterEl);
  on('project', () => { if (ui.tab === 'media' || ui.tab === 'audio') renderContent(); });
  on('media', () => { if (ui.tab === 'media') renderContent(); });
  on('fonts', () => { if (ui.tab === 'text') renderContent(); });
  on('load', () => {
    const kind = (state.project && state.project.kind) || '';
    tabsEl.querySelectorAll('.lib-tab').forEach((b) => { const k = KIND_TABS[b.dataset.tab]; if (k) b.hidden = k !== kind; });
    if (OPEN_FOR_KIND[kind]) { showTab(OPEN_FOR_KIND[kind]); return; }
    if (KIND_TABS[ui.tab]) { showTab('media', undefined, { keepClosed: true }); return; }
    renderContent();
  });
  on('project', () => { if (ui.tab === 'manga') renderContent(); });
  on('mangaui', () => { if (ui.tab === 'manga') renderContent(); });
  on('select', () => { if (ui.tab === 'transitions' || ui.tab === 'filters' || ui.tab === 'elements' || ui.tab === 'manga') renderContent(); });
  on('presets', () => { if (ui.tab === 'presets') renderContent(); });
  showTab(layoutState.railTab && TABS.some((t) => t[0] === layoutState.railTab) ? layoutState.railTab : 'media', undefined, { keepClosed: true });
}

function addTabButton(id, label, ic, i) {
  tabsEl.appendChild(el('button', { class: 'lib-tab rail-btn', 'data-tab': id, title: i < 10 ? `${label} (Alt+${(i + 1) % 10})` : label, onclick: () => {
    if (ui.tab === id && drawerOpen()) setDrawerOpen(false);
    else showTab(id);
  } }, icon(ic, 18), el('span', { class: 'rail-label' }, label)));
}

// Installed plugins: load each one's stylesheet and tab module, and give its tab a button on the rail.
async function loadPlugins() {
  let list = [];
  try { list = (await window.api.listPlugins()) || []; } catch { return; }
  for (const p of list) {
    if (p.error) { toast(`Plugin "${p.name}" failed to start: ${p.error}`, 'error', 8000); continue; }
    if (p.style) { const link = document.createElement('link'); link.rel = 'stylesheet'; link.href = p.style; document.head.appendChild(link); }
    if (!p.renderer || !p.tab || TABS.some((t) => t[0] === p.id)) continue;
    try {
      const mod = await import(p.renderer);
      if (typeof mod.render !== 'function') throw new Error('its tab module has no render(root)');
      PLUGIN_RENDER[p.id] = mod.render;
      TABS.push([p.id, p.tab.label, p.tab.icon]);
      addTabButton(p.id, p.tab.label, p.tab.icon, TABS.length - 1);
    } catch (e) { toast(`Plugin "${p.name}" could not load: ${e.message || e}`, 'error', 8000); }
  }
}

// Hide the drawer's items whose text doesn't match the filter box.
function applyFilterBox() {
  const q = (filterEl && filterEl.value.trim().toLowerCase()) || '';
  contentEl.querySelectorAll('.tile, .media-card, .audio-row').forEach((n) => { n.style.display = !q || n.textContent.toLowerCase().includes(q) || (n.title || '').toLowerCase().includes(q) ? '' : 'none'; });
}

export function showTab(id, sub, { keepClosed = false } = {}) {
  ui.tab = id;
  if (sub) ui.sub[id] = sub;
  tabsEl.querySelectorAll('.lib-tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === id));
  const t = TABS.find((x) => x[0] === id);
  if (titleEl && t) titleEl.textContent = t[1];
  rememberTab(id);
  if (!keepClosed && !drawerOpen()) setDrawerOpen(true);
  renderSubnav();
  renderContent();
}
export const libraryTabs = () => TABS.map((t) => t[0]);

const SUBS = {
  media: ['All', 'Videos', 'Photos', 'Audio'],
  audio: ['Imported', 'Sound effects'],
  text: ['Presets'],
  shapes: ['All', 'Basic', 'Polygons & stars', 'Symbols', 'Arrows', 'Lines'],
  elements: ['Objects'],
  presets: ['Layers', 'Audio', 'Graphs'],
  effects: ['All', ...CATEGORIES],
  transitions: ['In', 'Out'],
  filters: ['All'],
  adjust: ['Adjust'],
};

function renderSubnav() {
  subEl.innerHTML = '';
  const list = SUBS[ui.tab] || [];
  if (!ui.sub[ui.tab]) ui.sub[ui.tab] = list[0];
  list.forEach((s) => {
    subEl.appendChild(el('button', { class: ui.sub[ui.tab] === s ? 'active' : '', onclick: () => { ui.sub[ui.tab] = s; if (ui.tab === 'transitions') ui.animWhich = s.toLowerCase(); renderSubnav(); renderContent(); } }, s));
  });
}

function renderContent() {
  contentEl.innerHTML = '';
  if (!state.project) return;
  const fn = { media: renderMedia, audio: renderAudio, text: renderText, shapes: renderShapes, elements: renderElements, effects: renderEffects, transitions: renderTransitions, filters: renderFilters, adjust: renderAdjust, presets: renderPresets, manga: renderManga }[ui.tab] || PLUGIN_RENDER[ui.tab];
  if (titleEl) titleEl.title = '';
  contentEl.dataset.tab = ui.tab; // a plugin tab can check this to redraw itself only while it is showing
  const done = () => { foldHints(contentEl, titleEl); applyFilterBox(); };
  if (fn) { const r = fn(contentEl); if (r && r.then) r.then(done); else done(); }
}

// ---------- Media ----------
function renderMedia(root) {
  const dz = el('div', { class: 'dropzone', onclick: () => importDialog() },
    el('div', { class: 'dz-title' }, el('span', { class: 'plus' }, '+'), 'Import'),
    el('div', { class: 'muted small' }, 'Click or drag videos, photos and audio files here'));
  root.appendChild(dz);
  const sub = ui.sub.media;
  const used = new Map();
  allClips().forEach((c) => { if (c.mediaId) used.set(c.mediaId, (used.get(c.mediaId) || 0) + 1); });
  const items = state.project.media.filter((m) => m.type !== 'model').filter((m) => sub === 'All' || (sub === 'Videos' && m.type === 'video') || (sub === 'Photos' && m.type === 'image') || (sub === 'Audio' && m.type === 'audio'));
  if (!items.length) { root.appendChild(el('div', { class: 'empty small' }, 'No media yet. Import files to get started.')); return; }
  const grid = el('div', { class: 'media-grid' });
  items.forEach((m) => {
    const th = el('div', { class: 'mthumb', style: m.thumb ? { backgroundImage: `url(${m.thumb})` } : {} });
    if (!m.thumb) th.appendChild(icon(m.type === 'audio' ? 'audio' : 'image', 26));
    if (m.type !== 'image' && !m.missing) th.appendChild(el('span', { class: 'mdur' }, fmtShort(m.duration)));
    if (m.missing) {
      // shared pack or moved file: the layers using it show a placeholder until it is found again
      th.classList.add('missing');
      th.appendChild(el('span', { class: 'mmissing', title: 'This file is not on this PC (or was moved). Its layers show a placeholder.' }, 'MISSING'));
      th.appendChild(el('button', { class: 'mlocate', title: `Find ${m.name} on this PC`, onclick: (e) => { e.stopPropagation(); locateMedia(m); } }, icon('folder', 13), 'Locate…'));
    } else if (m.scrubState === 'pending') th.appendChild(el('span', { class: 'mopt', title: 'Making a preview copy so scrubbing and frame steps are smooth. Export still uses the original.' }, 'OPTIMISING'));
    else if (used.get(m.id)) th.appendChild(el('span', { class: 'mused' }, 'Added'));
    th.appendChild(el('button', { class: 'madd', title: 'Add to timeline at playhead', onclick: (e) => { e.stopPropagation(); addMediaClip(m); } }, icon('plus', 14)));
    if (m.type === 'video' && !m.missing) {
      // interpolate / enhance this file into a new media item
      const tool = (kind) => async (e) => {
        e.stopPropagation();
        const { openToolDialog } = await import('./aitools.js');
        openToolDialog(kind, { input: m.path, doneLabel: 'Add to media', onDone: (r) => importPaths([r.output]) });
      };
      th.appendChild(el('div', { class: 'mtools' },
        el('button', { title: 'Interpolate: make a smoother, higher frame rate (or slow-motion) copy', onclick: tool('interpolate') }, icon('wave', 13)),
        el('button', { title: 'Enhance: make a cleaner, upscaled copy', onclick: tool('enhance') }, icon('sparkle', 13))));
    }
    if (m.type === 'image' && !m.missing) {
      th.appendChild(el('div', { class: 'mtools' },
        el('button', { title: 'Remove background: cut out the subject (or the background) with AI and brushes', onclick: async (e) => {
          e.stopPropagation();
          const { openCutout } = await import('./cutout.js');
          openCutout({ path: m.path, name: m.name, saveLabel: 'Save and add to media', onSaved: (f) => importPaths([f]) });
        } }, icon('mask', 13))));
    }
    const card = el('div', { class: 'media-card', draggable: 'true', title: m.missing ? `${m.name} (missing)` : m.path, ondblclick: () => addMediaClip(m) }, th, el('div', { class: 'mname' }, m.name));
    card.addEventListener('dragstart', (e) => { e.dataTransfer.setData('application/x-mixtape-media', m.id); e.dataTransfer.effectAllowed = 'copy'; });
    grid.appendChild(card);
  });
  root.appendChild(grid);
}

// ---------- Audio ----------
let previewAudio = null;
function previewSound(path, btn) {
  if (previewAudio && previewAudio._path === path && !previewAudio.paused) { previewAudio.pause(); return; }
  if (previewAudio) previewAudio.pause();
  previewAudio = new Audio(mediaUrl(path));
  previewAudio._path = path;
  previewAudio.play().catch(() => {});
}
function audioRow(name, dur, path, onAdd, mediaId) {
  const row = el('div', { class: 'audio-row', draggable: 'true' },
    el('button', { class: 'icon-btn', title: 'Preview', onclick: (e) => { e.stopPropagation(); previewSound(path); } }, icon('play', 14)),
    el('span', { class: 'aname' }, name), el('span', { class: 'adur' }, dur ? fmtShort(dur) : ''),
    el('button', { class: 'icon-btn', title: 'Add at playhead', onclick: (e) => { e.stopPropagation(); onAdd(); } }, icon('plus', 16)));
  row.addEventListener('dragstart', (e) => {
    if (mediaId) e.dataTransfer.setData('application/x-mixtape-media', mediaId);
    else e.dataTransfer.setData('application/x-mixtape-path', path);
  });
  return row;
}
async function renderAudio(root) {
  if (ui.sub.audio === 'Imported') {
    root.appendChild(el('button', { class: 'btn block', onclick: () => importDialog('audio') }, icon('plus', 16), 'Import audio'));
    root.appendChild(el('div', { class: 'hint' }, 'Music, voice-overs and sound effects from your computer. Video files with sound can also be added as audio-only.'));
    const items = state.project.media.filter((m) => m.type === 'audio');
    if (!items.length) root.appendChild(el('div', { class: 'empty small' }, 'No audio imported yet.'));
    items.forEach((m) => root.appendChild(audioRow(m.name, m.duration, m.path, () => addMediaClip(m), m.id)));
    const vids = state.project.media.filter((m) => m.type === 'video' && m.hasAudio);
    if (vids.length) {
      root.appendChild(el('div', { class: 'lib-section-title' }, 'Extract audio from video'));
      vids.forEach((m) => root.appendChild(audioRow(m.name, m.duration, m.path, () => addAudioFromVideo(m))));
    }
  } else {
    root.appendChild(el('div', { class: 'hint' }, 'Built-in sound effects, synthesized by MixTape (free to use).'));
    const holder = el('div', {}, el('div', { class: 'muted small' }, 'Preparing sound effects…'));
    root.appendChild(holder);
    const list = await ensureSfx();
    if (ui.tab !== 'audio') return;
    holder.innerHTML = '';
    list.forEach((p) => holder.appendChild(audioRow(basename(p).replace(/\.wav$/i, ''), 0, p, async () => {
      const [m] = await importPaths([p]);
      if (m) addMediaClip(m);
    })));
  }
}
async function addAudioFromVideo(m) {
  const { makeClip, placeClip, select, commit } = await import('./state.js');
  const clip = makeClip('audio', { name: `${m.name} (audio)`, mediaId: m.id, start: localNow(), duration: m.duration });
  placeClip(clip); select(clip.id); commit();
}

// ---------- Text ----------
function renderText(root) {
  root.appendChild(el('div', { class: 'hint' }, 'Click a style to add a text layer at the playhead. Edit the words and style in the panel on the right.'));
  // custom fonts: drop .ttf / .otf / .woff files anywhere on MixTape, or add them here
  const mine = customFonts();
  root.appendChild(el('div', { class: 'field-row font-row' },
    el('button', { class: 'btn small', title: 'Add .ttf, .otf or .woff font files. Dropping them on MixTape works too.', onclick: () => pickFontFiles() }, icon('plus', 13), 'Add font…'),
    el('button', { class: 'btn ghost small', title: 'Open the folder your fonts are kept in', onclick: () => window.api.openFontsFolder() }, icon('folder', 13)),
    el('span', { class: 'muted small', title: mine.join('\n') }, mine.length ? `${mine.length} of yours` : '')));
  const grid = el('div', { class: 'tile-grid' });
  TEXT_PRESETS.forEach((p) => {
    const s = p.style;
    const sample = el('span', {
      style: {
        fontFamily: `"${s.font || 'Segoe UI'}"`, fontWeight: s.bold === false ? 400 : 800, fontSize: '17px', color: s.color || '#fff', // content colour
        WebkitTextStroke: s.strokeWidth ? `1.5px ${s.strokeColor}` : '', textShadow: p.name === 'Neon' ? '0 0 8px #00e5ff, 0 0 16px #00e5ff' : s.shadow ? '2px 2px 4px #000' : '', // content colour
        background: s.bg ? 'rgba(0,0,0,.65)' : '', padding: s.bg ? '2px 6px' : '', borderRadius: '4px', // content colour
      },
    }, p.name === 'Default' ? 'Text' : (s.content || p.name).slice(0, 9));
    grid.appendChild(el('div', { class: 'tile', onclick: () => addTextClip(p) }, el('div', { class: 'tprev' }, sample), el('div', { class: 'tname' }, p.name)));
  });
  root.appendChild(grid);
}

// ---------- Shapes ----------
const SHAPE_GROUPS = {
  Basic: ['rect', 'roundrect', 'squircle', 'capsule', 'ellipse', 'semicircle', 'quarter', 'pie', 'ring', 'arc', 'crescent', 'frame'],
  'Polygons & stars': ['triangle', 'roundtri', 'righttri', 'diamond', 'parallelogram', 'trapezoid', 'pentagon', 'hexagon', 'octagon', 'polygon', 'star', 'star4', 'star6', 'burst', 'badge', 'gear', 'flower', 'blob'],
  Symbols: ['heart', 'teardrop', 'leaf', 'cloud', 'bolt', 'cross', 'xmark', 'check', 'play', 'bubble', 'bubbleRect', 'shield', 'tag', 'bookmark', 'ribbon', 'house', 'pin'],
  Arrows: ['arrow', 'arrowLeft', 'arrowUp', 'arrowDown', 'arrowDouble', 'chevron', 'chevronDouble'],
  Lines: ['line', 'wave', 'zigzag', 'spiral'],
};
function shapeIcon(type, size = 40) {
  const sh = { type, w: 100, h: 100, radius: 18, points: 5, inner: 0.45, ...(SHAPE_DEFAULTS[type] || {}) };
  if (['line', 'wave', 'zigzag', 'arrow', 'arrowLeft', 'arrowDouble', 'capsule'].includes(type)) sh.h = 50;
  if (type === 'line') sh.h = 30;
  if (['arrowUp', 'arrowDown'].includes(type)) sh.w = 50;
  return `<svg width="${size}" height="${size}" viewBox="-6 -6 112 112"><g transform="translate(${(100 - sh.w) / 2} ${(100 - sh.h) / 2})"><path d="${shapeD(sh)}" fill="currentColor" fill-rule="evenodd"/></g></svg>`;
}
function renderShapes(root) {
  root.appendChild(el('div', { class: 'hint' }, 'Click to add at the playhead. Change size, fill, stroke, points and corner radius in the Shape tab on the right. Outline effects (Drawing Progress, Stroke Taper, Stroke Color) follow every shape.'));
  const sub = ui.sub.shapes;
  const groups = sub === 'All' ? Object.entries(SHAPE_GROUPS) : [[sub, SHAPE_GROUPS[sub] || []]];
  for (const [g, types] of groups) {
    if (sub === 'All') root.appendChild(el('div', { class: 'lib-section-title' }, g));
    const grid = el('div', { class: 'tile-grid shapes' });
    types.forEach((type) => {
      const s = SHAPE_LIST.find((x) => x.type === type);
      if (!s) return;
      const prev = el('div', { class: 'tprev', style: { color: '#ff3b5c' }, html: shapeIcon(type) }); // content colour
      grid.appendChild(el('div', { class: 'tile', title: s.name, onclick: () => addShapeClip(type) }, prev, el('div', { class: 'tname' }, s.name)));
    });
    root.appendChild(grid);
  }
}

// ---------- Elements (null, group, solid, adjustment) ----------
function renderElements(root) {
  const sel = selectedClip();
  const tile = (preview, name, fn, title) => el('div', { class: 'tile', title: title || name, onclick: fn }, preview, el('div', { class: 'tname' }, name));
  const grid = el('div', { class: 'tile-grid' },
    tile(el('div', { class: 'tprev el-null' }, icon('nul', 30)), 'Null', () => addNull(), 'An invisible layer to parent other layers to'),
    tile(el('div', { class: 'tprev el-group' }, icon('group', 30)), 'Empty group', () => addEmptyGroup(), 'A group to fill with layers (double-click it on the timeline to open it)'),
    tile(el('div', { class: 'tprev', style: { background: '#1e88e5' } }), 'Solid color', () => addSolid()), // content colour
    tile(el('div', { class: 'tprev', style: { background: 'repeating-linear-gradient(45deg,#3a3a1a,#3a3a1a 6px,#55552a 6px,#55552a 12px)' } }, icon('layers', 26)), 'Adjustment layer', () => addAdjustment(), 'Applies its effects to every layer below it'), // content colour
    tile(el('div', { class: 'tprev el-null' }, icon('camera', 30)), '3D camera', () => addCamera(), 'A camera that looks at your 3D layers: move, pan, tilt, zoom and keyframe it'),
    tile(el('div', { class: 'tprev el-null' }, icon('orbit', 30)), '3D scene', async () => {
      const { makeScene } = await import('./scene3d.js');
      const { makeClip, placeClip, commit, select } = await import('./state.js');
      const c = makeClip('scene3d', { name: '3D scene', start: localNow(), duration: 5, extra: { scene: makeScene() } });
      placeClip(c); select(c.id); commit();
      (await import('./scene3d-editor.js')).openSceneEditor(c.id);
    }, 'Shapes, 3D text, models and lights in a layer of their own'),
    tile(el('div', { class: 'tprev el-null' }, icon('box', 30)), '3D model', async () => {
      const ps = await window.api.openMedia('model');
      if (ps && ps.length) { const M = await import('./models.js'); for (const p of ps) await M.importModelLayer(p); }
    }, 'A model file (GLB, glTF, OBJ, FBX, STL or Blender .blend) as a 3D layer that moves with the timeline\'s 3D camera. You can also drop model files on the window.'),
    tile(el('div', { class: 'tprev el-group' }, icon('layers', 30)), 'Another project', async () => (await import('./projectlayer.js')).openProjectPicker(), 'Bring in another project (a manga panel, a 3D scene, any edit) as a layer at the playhead'));
  root.appendChild(grid);
  root.appendChild(el('div', { class: 'lib-section-title' }, 'With the selected layers'));
  root.appendChild(el('div', { class: 'field-row wrap' },
    el('button', { class: 'btn', disabled: !sel, onclick: parentSelectionToNewNull }, icon('nul', 15), 'Parent to new null'),
    el('button', { class: 'btn', disabled: !sel, onclick: groupSelection }, icon('group', 15), 'Group (Ctrl+G)')));
  root.appendChild(el('div', { class: 'hint' }, 'Null: link layers to it (Parent on the Basic tab, or right-click a layer → Parent to). Moving, scaling, rotating or animating the null moves them all together around it, and each layer\'s own effects (like Tiles) then work where it ends up. A null at position 0, scale 100 and rotation 0 changes nothing. Group: layers inside a group play as one layer you can move, animate and add effects to; double-click a group to edit what is inside, Esc to come back out.'));
}

// ---------- Presets: saved layers (graphics and audio) and saved graph curves ----------
async function renderPresets(root) {
  const sub = ui.sub.presets;
  if (sub === 'Graphs') return renderCurvePresets(root);
  root.appendChild(el('button', { class: 'btn block accent', onclick: () => promptSavePreset() }, icon('bookmark', 16), 'Save selected layers as preset'));
  root.appendChild(packButtons());
  root.appendChild(el('div', { class: 'hint' }, sub === 'Audio'
    ? 'Audio layers saved as presets land here: volume and its keyframes, fades, beats and every audio effect. Click one to add it at the playhead, or drag it onto the timeline.'
    : 'A preset keeps everything about a layer: effects, keyframes, animations, text and shape style, parents and groups. Click one to add it at the playhead, or drag it onto the timeline. Presets made only of audio layers are on the Audio tab.'));
  const holder = el('div', {}, el('div', { class: 'muted small' }, 'Loading…'));
  root.appendChild(holder);
  const list = (await listPresets()).filter((p) => presetGroup(p) === sub);
  if (ui.tab !== 'presets' || ui.sub.presets !== sub) return;
  holder.innerHTML = '';
  if (!list.length) { holder.appendChild(el('div', { class: 'empty small' }, sub === 'Audio' ? 'No audio presets yet. Select an audio layer, then Save as preset (also in the right-click menu).' : 'No presets yet. Select a layer you like, then Save as preset (also in the right-click menu).')); return; }
  const grid = el('div', { class: 'tile-grid presets' });
  for (const p of list) {
    const prev = el('div', { class: 'tprev', style: p.thumb ? { backgroundImage: `url(${p.thumb})`, backgroundSize: 'cover', backgroundPosition: 'center' } : {} });
    const ph = p.thumb ? null : prev.appendChild(icon('bookmark', 24));
    // presets saved before waveforms / sample-photo grades get their new picture now (saved back to the file)
    refreshThumb(p).then((t) => { if (t && t !== prev.dataset.thumb) { prev.dataset.thumb = t; Object.assign(prev.style, { backgroundImage: `url(${t})`, backgroundSize: 'cover', backgroundPosition: 'center' }); if (ph) ph.remove(); } }).catch(() => {});
    if (p.count > 1) prev.appendChild(el('span', { class: 'mdur' }, `${p.count} layers`));
    const del = el('button', { class: 'madd', title: 'Delete preset (moves the file to the Recycle Bin)', onclick: async (e) => {
      e.stopPropagation();
      if (window.confirm(`Delete the preset "${p.name}"? The file goes to the Recycle Bin.`)) await deletePreset(p.id);
    } }, icon('trash', 13));
    prev.appendChild(del);
    const tile = el('div', { class: 'tile', draggable: 'true', title: p.name, onclick: () => insertPreset(p) }, prev, el('div', { class: 'tname' }, p.name));
    tile.addEventListener('dragstart', (e) => { e.dataTransfer.setData('application/x-mixtape-preset', p.id); e.dataTransfer.effectAllowed = 'copy'; });
    grid.appendChild(tile);
  }
  root.appendChild(grid);
}

// Share presets: export some to a .mtpack file, or add the ones from a pack someone sent.
function packButtons() {
  return el('div', { class: 'pack-btns' },
    el('button', { class: 'btn ghost', title: 'Save presets to one .mtpack file to send to someone', onclick: () => openPresetExport() }, icon('export', 14), 'Export…'),
    el('button', { class: 'btn ghost', title: 'Add the presets (or open the project) in a .mtpack file', onclick: () => importPack(null, { openProject: async (p) => (await import('./home.js')).openPath(p) }) }, icon('download', 14), 'Import pack…'));
}

// Saved curves: click one to give the stretches selected in the graph editor that shape.
async function renderCurvePresets(root) {
  const ge = await import('./grapheditor.js');
  const clip = ge.copiedCurve();
  root.appendChild(el('button', { class: 'btn block accent', disabled: !clip, title: clip ? 'Save the curve you copied in the graph editor' : 'Copy a curve in the graph editor first', onclick: async () => {
    const name = await askText('Save curve as preset', 'My curve');
    if (name) await saveCurvePreset(name, clip);
  } }, icon('bookmark', 16), 'Save copied curve as preset'));
  root.appendChild(packButtons());
  root.appendChild(el('div', { class: 'hint' }, 'A curve is the shape of the motion between two keyframes. Save one from the graph editor (Save, or Copy then the button above). To use one, open the graph editor, select the stretch between two keyframes, then click a curve here.'));
  const holder = el('div', {}, el('div', { class: 'muted small' }, 'Loading…'));
  root.appendChild(holder);
  const list = (await listPresets()).filter((p) => p.type === 'graph');
  if (ui.tab !== 'presets' || ui.sub.presets !== 'Graphs') return;
  holder.innerHTML = '';
  if (!list.length) { holder.appendChild(el('div', { class: 'empty small' }, 'No saved curves yet.')); return; }
  const grid = el('div', { class: 'tile-grid presets' });
  for (const p of list) {
    const prev = el('div', { class: 'tprev curve' }, ge.curveThumb(p.curve, 160, 100));
    prev.appendChild(el('button', { class: 'madd', title: 'Delete curve (moves the file to the Recycle Bin)', onclick: async (e) => {
      e.stopPropagation();
      if (window.confirm(`Delete the curve "${p.name}"? The file goes to the Recycle Bin.`)) await deletePreset(p.id);
    } }, icon('trash', 13)));
    grid.appendChild(el('div', { class: 'tile', title: p.name, onclick: () => {
      const n = ge.applyCurveToSelection(p.curve);
      if (n) toast(`"${p.name}" applied to ${n} stretch${n > 1 ? 'es' : ''}`);
      else toast('Open the graph editor and select the stretch between two keyframes first.', 'warn');
    } }, prev, el('div', { class: 'tname' }, p.name)));
  }
  root.appendChild(grid);
}

// ---------- Effects ----------
function initials(name) { return name.replace(/[^A-Za-z0-9 /]/g, '').split(/[ /]+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase(); }
function renderEffects(root) {
  const search = el('input', { type: 'text', class: 'search', placeholder: 'Search effects…', value: ui.search });
  search.addEventListener('input', () => { ui.search = search.value; drawGrid(); });
  root.appendChild(search);
  const sc = selectedClip();
  root.appendChild(el('div', { class: 'hint' }, sc && sc.kind !== 'audio' ? `Click to add to "${sc.name}".` : 'Select a clip, then click an effect. With nothing selected, an adjustment layer is created.'));
  const gridHolder = el('div');
  root.appendChild(gridHolder);
  function drawGrid() {
    gridHolder.innerHTML = '';
    const q = ui.search.trim().toLowerCase();
    const cats = ui.sub.effects === 'All' ? CATEGORIES : [ui.sub.effects];
    cats.forEach((cat) => {
      const list = EFFECTS.filter((e) => e.cat === cat && !e.hidden && (!q || e.name.toLowerCase().includes(q)));
      if (!list.length) return;
      gridHolder.appendChild(el('div', { class: 'lib-section-title' }, `${cat} · ${list.length}`));
      const grid = el('div', { class: 'tile-grid' });
      const [c1, c2] = CAT_COLORS[cat] || ['#444', '#666']; // content colour
      list.forEach((e) => {
        const prev = effectPreview(el('div', { class: 'tprev', style: { background: `linear-gradient(135deg, ${c1}, ${c2})` } }, el('span', { class: 'fx-glyph' }, initials(e.name))), e.id);
        grid.appendChild(el('div', { class: 'tile', title: e.name, onclick: () => applyEffect(e.id) }, prev, el('div', { class: 'tname' }, e.name)));
      });
      gridHolder.appendChild(grid);
    });
    if (!gridHolder.children.length) gridHolder.appendChild(el('div', { class: 'empty small' }, 'No effects match.'));
  }
  drawGrid();
}

// ---------- Transitions (in/out animations) ----------
function renderTransitions(root) {
  const which = ui.animWhich;
  const sc = selectedClip();
  root.appendChild(el('div', { class: 'hint' }, `${which === 'in' ? 'Intro' : 'Outro'} animation for the selected clip. Overlap two clips on different tracks with Fade for a cross-dissolve.`));
  const dur = el('input', { type: 'range', min: 0.1, max: 3, step: 0.05, value: ui.animDur });
  const durLabel = el('span', { class: 'muted small' }, `${ui.animDur.toFixed(2)}s`);
  dur.addEventListener('input', () => { ui.animDur = Number(dur.value); durLabel.textContent = `${ui.animDur.toFixed(2)}s`; });
  dur.addEventListener('change', () => { const c = selectedClip(); if (c) { const a = which === 'in' ? c.animIn : c.animOut; if (a.type !== 'none') applyAnim(which, a.type, ui.animDur); } });
  root.appendChild(el('div', { class: 'field-row' }, el('label', {}, 'Duration'), dur, durLabel));
  const current = sc ? (which === 'in' ? sc.animIn : sc.animOut).type : null;
  const grid = el('div', { class: 'tile-grid' });
  Object.entries(ANIMS).forEach(([id, label]) => {
    const prev = animPreview(el('div', { class: 'tprev', style: { background: 'linear-gradient(135deg,#243b55,#141e30)' } }, el('span', { class: 'fx-glyph', style: { fontSize: '15px' } }, id === 'none' ? '∅' : label.split(' ')[0])), id); // content colour
    grid.appendChild(el('div', { class: `tile ${current === id ? 'selected' : ''}`, onclick: () => applyAnim(which, id, ui.animDur) }, prev, el('div', { class: 'tname' }, label)));
  });
  root.appendChild(grid);
  if (!sc) root.appendChild(el('div', { class: 'hint keep', style: { marginTop: '10px' } }, 'Select a clip on the timeline to apply.'));
  // between two clips: the selected clip and the one touching it on the same track
  const pair = sc ? cutPair() : null;
  root.appendChild(el('div', { class: 'sub-title', style: { marginTop: '14px' } }, 'Between clips'));
  root.appendChild(el('div', { class: 'hint' }, pair ? `Blends ${pair[0].name || 'this clip'} into ${pair[1].name || 'the next'} over the Duration above. The later clip moves to the track above so the two overlap.` : 'Select a clip that touches the next one on its track (end to start) to blend one into the other.'));
  const cg = el('div', { class: 'tile-grid' });
  for (const T of CUT_TRANSITIONS) {
    const prev = animPreview(el('div', { class: 'tprev', style: { background: 'linear-gradient(135deg,#243b55,#141e30)' } }, el('span', { class: 'fx-glyph', style: { fontSize: '15px' } }, T.name.split(' ')[0])), T.in); // content colour
    cg.appendChild(el('div', { class: `tile ${pair ? '' : 'disabled'}`, title: pair ? `${T.name} between the two clips` : 'Select a clip at a cut first', onclick: () => { if (addCutTransition(T.id, ui.animDur)) renderContent(); } }, prev, el('div', { class: 'tname' }, T.name)));
  }
  root.appendChild(cg);
}

// ---------- Filters ----------
function renderFilters(root) {
  const sc = selectedClip();
  const cur = sc && sc.effects.find((f) => f.filter);
  const inten = el('input', { type: 'range', min: 0, max: 100, step: 1, value: ui.filterIntensity });
  const lab = el('span', { class: 'muted small' }, `${ui.filterIntensity}%`);
  inten.addEventListener('input', () => { ui.filterIntensity = Number(inten.value); lab.textContent = `${ui.filterIntensity}%`; });
  inten.addEventListener('change', () => { if (cur) applyFilter(cur.filter, ui.filterIntensity); });
  root.appendChild(el('div', { class: 'field-row' }, el('label', {}, 'Intensity'), inten, lab));
  root.appendChild(el('div', { class: 'hint' }, 'A filter adds a Color Grade effect you can fine-tune in the Effects tab on the right.'));
  const grid = el('div', { class: 'tile-grid' });
  FILTERS.forEach((f) => {
    grid.appendChild(el('div', { class: `tile ${cur && cur.filter === f.name ? 'selected' : ''}`, onclick: () => applyFilter(f.name, ui.filterIntensity) },
      el('div', { class: 'tprev', style: { background: f.css } }), el('div', { class: 'tname' }, f.name)));
  });
  root.appendChild(grid);
}

// ---------- Adjustment ----------
function renderAdjust(root) {
  root.appendChild(el('button', { class: 'btn block', onclick: () => addAdjustment() }, icon('layers', 16), 'Add adjustment layer'));
  root.appendChild(el('div', { class: 'hint' }, 'Quick color adjustments. They go on the selected clip, or on a new adjustment layer when nothing is selected.'));
  const quick = ['color_grade', 'brightness_contrast', 'exposure', 'hue_saturation', 'vibrance', 'temperature', 'levels', 'color_balance', 'vignette', 'sharpen', 'black_white', 'tint'];
  const grid = el('div', { class: 'tile-grid' });
  quick.forEach((id) => {
    const e = EFFECTS.find((x) => x.id === id);
    grid.appendChild(el('div', { class: 'tile', onclick: () => applyEffect(id) },
      effectPreview(el('div', { class: 'tprev', style: { background: 'linear-gradient(135deg,#f7971e,#ffd200)' } }, el('span', { class: 'fx-glyph' }, initials(e.name))), id), el('div', { class: 'tname' }, e.name))); // content colour
  });
  root.appendChild(grid);
}

export function libraryRefresh() { renderContent(); }
export { toast };
