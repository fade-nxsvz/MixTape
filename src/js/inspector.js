// Right panel: properties of the selected clip (keyframeable), effect stack, project details.
import { state, on, commit, selectedClip, media, ASPECTS, dimsForAspect, makeClip, placeClip, select, findClip, walkClips } from './state.js';
import { el, icon, clamp, hexToRgba, rgbaToHex, fmtShort } from './util.js';
import { evalProp, setEase, setValue, toggleKey, keyIndexAt, hasKeys, EASINGS, prop, keyTimes, scaleKeys, ensureProp, setKey, forEachProp, remapped, srcTime, srcRange, retimeContents, followShift } from './keyframes.js';
import { EFFECT_MAP, effectHint, controlsOf, applyEffectPreset } from './effects.js';
import { setParent, parentCandidates, xctxFor } from './layers.js';
import { enterGroup, isGenerated } from './state.js';
import { ungroupSelection, parentSelectionToNewNull, groupSelection } from './clipmenu.js';
import { copySelection, openPasteAttributes, hasAttrSource } from './clipboard.js';
import { promptSavePreset } from './userpresets.js';
import { selection, removeClip } from './state.js';
import { requestRender, layoutCanvas } from './player.js';
import { FONTS, BLEND_MODES, BLEND_LABELS, ANIMS, DEFAULT_TEXT, DEFAULT_SHAPE } from './presets.js';
import { SHAPE_LIST, SHAPE_INFO, SHAPE_DEFAULTS } from './shapes.js';
import { showTab } from './library.js';
import { newEffect } from './ops.js';
import { fitFor, mediaPrefs, saveMediaPrefs, scrubPref, setScrubPref, clearScrubCopies } from './media.js';
import { APPEARANCE, appearancePref, setAppearance } from './theme.js';
import { customFonts, pickFontFiles } from './fonts.js';
import { rippleOn, setRipple, returnOnStop, setReturnOnStop, edgeMode, setEdgeMode } from './editprefs.js';
import { makeMask, makePathMask, MASK_MODES, MATTE_MODES, MASK_SHAPES } from './masks.js';
import { make3D, defaultZoom, activeCamera } from './cam3d.js';
import { makePlace } from './scene3dhook.js';
import { ctxTracks, localNow } from './state.js';
import { offCut } from './transplan.js';
import { layerSizes } from './xform.js';
import { enginePicker, smoothState, renderSmooth, toolPrefs, saveToolPrefs } from './aitools.js';
import { toast, mediaUrl, foldHints } from './util.js';
import { SPEED_RAMPS, applySpeedRamp } from './speedramps.js';
import { decodeMono, analyzeBeats, beatMarks, MEL, melSpect, beatsFromLogits, chooseBeats, emptyBeats, setPerBar, shiftBars, halfTempo, doubleTempo, fillGrid } from './beats.js';
import { markBeat } from './beatedit.js';
import { openBeatLink } from './beatlink.js';
import { curvesControl, lutControl } from './lutui.js';
import { FPS_LIST } from './exporter.js';
import { bgPicker, defaultBg, setDefaultBg, isTransparentBg, bgName } from './bgpick.js';
import { slider, sliderPrefs, SLIDER_SENS, valueBox, pairRow } from './slider.js';
import { AFX_DEFAULTS, AFX_PARAMS, AFX_PRESETS, AFX_KEYED, afxActive } from './audiofx.js';
import { sessionLogOn, setSessionLog, openSessionLogs } from './sessionlog.js';
import { keysFor, openShortcuts } from './shortcuts.js';
import { jumpKey, toggleAllKeys, duplicateSelected } from './timeline.js';

let tabsEl; let bodyEl;
let tab = null;
let updaters = [];
let openFx = new Set();
const fxTab = new Map(); // effect id -> 'settings' | 'anim' (effects with animation presets)
let fonts = FONTS.slice();

export function openInspTab(id) { tab = id; clearFind(); build(); }
export function initInspector() {
  tabsEl = document.getElementById('insp-tabs');
  bodyEl = document.getElementById('insp-body');
  on('select', () => { build(); });
  // A press on a control must reach it: leaving a value box saves the value, and rebuilding the panel then would swap
  // the control away before its click. So a rebuild waits for the release, and for a box that is being typed in.
  const insp = document.getElementById('inspector'); let held = false; let late = false;
  const typing = () => { const a = document.activeElement; return insp.contains(a) && a.matches('textarea, input[type=text], input[type=number]'); };
  const flush = () => { if (held || !late) return; if (typing()) { refresh(); return; } late = false; build(true); };
  const release = () => { if (held) setTimeout(() => { held = false; flush(); }); };
  insp.addEventListener('pointerdown', () => { held = true; }, true);
  insp.addEventListener('focusout', () => setTimeout(flush));
  insp.addEventListener('change', (e) => { if (e.target.tagName === 'SELECT') release(); }); // its list swallows the pointer release
  for (const type of ['pointerup', 'pointercancel', 'dragend', 'blur']) window.addEventListener(type, (e) => { if (type !== 'blur' || e.target === window) release(); }, true);
  window.addEventListener('keydown', release, true);
  on('project', () => { if (held) late = true; else { late = false; build(true); } });
  on('load', () => build());
  on('prefs', () => { if (state.project) build(true); }); // Settings closed: show its changes in Details
  on('theme', () => { if (state.project && !selectedClip()) build(true); }); // the Theme and UI look boxes in Details
  // During playback, a layer without keyframes or time remapping shows the same values on every frame: skip the work.
  on('time', () => {
    if (state.playing) { const c = selectedClip(); if (c && !keyTimes(c).length && !remapped(c)) return; }
    refresh();
  });
  on('playstate', refresh);
  on('fxadded', ({ fx }) => { tab = 'effects'; openFx.add(fx.id); clearFind(); build(); });
  const find = document.getElementById('insp-find');
  find.addEventListener('input', () => { findQ = find.value.trim(); build(); });
  find.addEventListener('keydown', (e) => { if (e.key === 'Escape') { clearFind(); build(); find.blur(); } e.stopPropagation(); });
  loadSystemFonts();
  on('fonts', () => { if (selectedClip() && selectedClip().kind === 'text') build(true); });
}

async function loadSystemFonts() {
  try {
    if (!window.queryLocalFonts) return;
    const list = await window.queryLocalFonts();
    const fams = [...new Set(list.map((f) => f.family))];
    fonts = [...new Set([...FONTS, ...fams])].sort((a, b) => a.localeCompare(b));
  } catch { /* permission denied or unsupported */ }
}

function refresh() { updaters.forEach((u) => { try { u(); } catch (e) { console.warn(e); } }); }

function tabsFor(c) {
  if (!c) return [['details', 'Details']];
  const k = c.kind;
  if (k === 'audio') return [['audio', 'Audio'], ['speed', 'Speed']];
  if (k === 'null') return [['basic', 'Null'], ['effects', 'Effects'], ...(keyTimes(c).length || (c.speed || 1) !== 1 ? [['speed', 'Speed']] : [])];
  if (k === 'camera') return [['camera', 'Camera']];
  const t = [];
  if (k === 'text') t.push(['text', 'Text']);
  if (k === 'shape') t.push(['shape', 'Shape']);
  t.push(['basic', k === 'adjustment' ? 'Layer' : k === 'group' ? 'Group' : 'Basic'], ['effects', 'Effects'], ['mask', 'Mask'], ['animation', 'Animation']);
  if (k === 'video') t.push(['speed', 'Speed'], ['audio', 'Audio']);
  else if (k === 'group' || keyTimes(c).length || (c.speed || 1) !== 1) t.push(['speed', 'Speed']); // speeds up or slows down its keyframes
  return t;
}

const RENDER = () => ({ basic: renderBasic, effects: renderEffects, mask: renderMask, camera: renderCamera, animation: renderAnimation, speed: renderSpeed, audio: renderAudio, text: renderText, shape: renderShape });
const TAB_ICON = { basic: 'box', effects: 'effects', mask: 'mask', animation: 'transitions', speed: 'wave', audio: 'audio', text: 'text', shape: 'shapes', camera: 'media', details: 'layers' };
let findQ = '';
let lastKind; // kind of the layer shown last
let renderTab = null; // the tab whose rows are being built (pins and collapsed sections are keyed by it)

function build(keepScroll) {
  if (!state.project) return;
  const scroll = bodyEl.scrollTop;
  const c = selectedClip();
  renderHead(c);
  if (selection().length > 1) {
    state.inspTab = null;
    tabsEl.innerHTML = '';
    tabsEl.appendChild(el('button', { class: 'insp-tab active' }, `${selection().length} layers selected`));
    bodyEl.innerHTML = ''; updaters = [];
    renderMulti();
    if (keepScroll) bodyEl.scrollTop = scroll;
    return;
  }
  const tabs = tabsFor(c);
  // Details > Editor: a different kind of layer can open on its first tab (Basic) instead of the last one used
  const kind = c ? c.kind : null;
  if (kind !== lastKind && lastKind !== undefined && localStorage.getItem('mixtape.inspTab') === 'basic') tab = tabs[0][0];
  lastKind = kind;
  if (!tabs.some(([id]) => id === tab)) tab = tabs[0][0];
  state.inspTab = c ? tab : null; // the timeline reads this: edge drags retime while the Speed tab is open
  const off = tab !== 'mask';
  if (state.maskEditOff !== off) { state.maskEditOff = off; requestRender(); }
  tabsEl.innerHTML = '';
  tabs.forEach(([id, label]) => tabsEl.appendChild(el('button', { class: `insp-tab ${tab === id && !findQ ? 'active' : ''}`, title: label, 'data-tab': id, onclick: () => { tab = id; clearFind(); build(); } }, icon(TAB_ICON[id] || 'box', 13), label)));
  bodyEl.innerHTML = '';
  updaters = [];
  if (!c) { renderTab = 'details'; renderDetails(); }
  else if (findQ) renderFind(c, tabs);
  else {
    renderPins(c, tabs);
    renderTab = tab;
    RENDER()[tab](c);
    decorate(bodyEl, tab, c);
  }
  if (keepScroll) bodyEl.scrollTop = scroll;
}

// Render one tab's rows into a detached holder (for pins and the finder).
function renderInto(holder, c, id) {
  const real = bodyEl;
  bodyEl = holder; renderTab = id;
  try { RENDER()[id](c); } catch (e) { console.warn(e); } finally { bodyEl = real; }
  decorate(holder, id, c);
  return holder;
}

// ---------- header: name, kind, quick actions ----------
const KIND_NAME = { video: 'Video', image: 'Picture', audio: 'Audio', text: 'Text', shape: 'Shape', solid: 'Solid', adjustment: 'Adjustment', null: 'Null', group: 'Group', camera: 'Camera' };
function renderHead(c) {
  const head = document.getElementById('insp-head');
  head.innerHTML = '';
  if (!c || selection().length > 1) { head.appendChild(el('span', { class: 'ih-name muted' }, selection().length > 1 ? `${selection().length} layers` : 'Project')); return; }
  const name = el('input', { type: 'text', class: 'ih-name', value: c.name || KIND_NAME[c.kind] || c.kind, spellcheck: 'false', title: 'Layer name (Enter to rename)' });
  name.addEventListener('keydown', (e) => { if (e.key === 'Enter') name.blur(); if (e.key === 'Escape') { name.value = c.name || ''; name.blur(); } e.stopPropagation(); });
  name.addEventListener('change', () => { c.name = name.value.trim() || c.name; commit(); });
  const act = (id, ic, title, fn) => el('button', { class: 'icon-btn', 'data-act': id, title, onclick: fn }, icon(ic, 14));
  const linkBtn = act('link', c.parent ? 'unlink' : 'link', c.parent ? 'Unlink from its parent (stays where it is)' : 'Link to a parent layer or null…', (e) => {
    if (c.parent) { setParent(c, null); commit(); return; }
    openParentMenu(e.currentTarget, c);
  });
  if (c.parent) linkBtn.classList.add('on');
  head.append(name, el('span', { class: 'ih-kind' }, KIND_NAME[c.kind] || c.kind),
    act('pasteAttrs', 'copy', `Paste attributes… (${keysFor('pasteAttrs')[0] || ''})`, () => openPasteAttributes()),
    linkBtn,
    el('span', { class: 'ih-sep' }),
    act('keyPrev', 'chevl', `Previous keyframe (${keysFor('keyBack')[0] || ''})`, () => jumpKey(-1)),
    act('keyAdd', 'diamond', `Keyframe all properties at the playhead (${keysFor('keyAll')[0] || ''})`, () => toggleAllKeys()),
    act('keyNext', 'chevr', `Next keyframe (${keysFor('keyNext')[0] || ''})`, () => jumpKey(1)));
}
function openParentMenu(btn, c) {
  document.querySelectorAll('.ctx-menu.parent-pick').forEach((m) => m.remove());
  const cands = parentCandidates(c).sort((a, b) => (b.kind === 'null') - (a.kind === 'null'));
  const r = btn.getBoundingClientRect();
  const menu = el('div', { class: 'ctx-menu parent-pick', style: { left: `${Math.max(8, r.right - 230)}px`, top: `${r.bottom + 4}px` } },
    el('button', { class: 'cm-item', onclick: () => { menu.remove(); parentSelectionToNewNull(); } }, icon('plus', 13), el('span', {}, 'New null as parent')),
    cands.length ? el('div', { class: 'cm-sep' }) : null,
    ...cands.map((o) => el('button', { class: 'cm-item', onclick: () => { menu.remove(); if (setParent(c, o.id)) commit(); } }, icon(o.kind === 'null' ? 'nul' : 'layers', 13), el('span', {}, o.name || o.kind))));
  document.body.appendChild(menu);
  setTimeout(() => window.addEventListener('pointerdown', function off(e) { if (!menu.contains(e.target)) { menu.remove(); window.removeEventListener('pointerdown', off, true); } }, true), 0);
}

// ---------- find a setting ----------
function clearFind() { findQ = ''; const f = document.getElementById('insp-find'); if (f) f.value = ''; }
function renderFind(c, tabs) {
  renderTab = null;
  const q = findQ.toLowerCase();
  let any = false;
  for (const [id, label] of tabs) {
    const holder = renderInto(el('div', { class: 'find-group' }), c, id);
    const rows = [...holder.querySelectorAll('.prop')].filter((r) => ((r.querySelector('.plabel') || {}).textContent || '').toLowerCase().includes(q));
    if (!rows.length) continue;
    any = true;
    bodyEl.appendChild(el('div', { class: 'find-tab' }, icon(TAB_ICON[id] || 'box', 12), label));
    rows.forEach((r) => { const ease = r.nextElementSibling && r.nextElementSibling.classList.contains('ease-row') ? r.nextElementSibling : null; bodyEl.appendChild(r); if (ease) bodyEl.appendChild(ease); });
  }
  if (!any) bodyEl.appendChild(el('div', { class: 'empty small' }, `No setting called "${findQ}" on this layer.`));
}

// ---------- pinned rows ----------
const loadJSON = (k) => { try { return JSON.parse(localStorage.getItem(k) || '{}') || {}; } catch { return {}; } };
const pinsFor = (c) => loadJSON('mixtape.pins')[c.kind] || [];
function setPins(c, list) { const all = loadJSON('mixtape.pins'); all[c.kind] = list; localStorage.setItem('mixtape.pins', JSON.stringify(all)); }
const rowKey = (tabId, row) => {
  const s = row.closest('.sect');
  const st = s ? (s.querySelector('.sect-title') || {}).textContent || '' : '';
  const fx = row.closest('.fx-card');
  const fxn = fx ? ((fx.querySelector('.fx-name') || {}).textContent || '') : '';
  return `${tabId}/${fxn || st.trim()}/${(row.querySelector('.plabel') || {}).textContent || ''}`;
};
function renderPins(c, tabs) {
  const pins = pinsFor(c);
  if (!pins.length) return;
  const box = el('div', { class: 'sect pins', id: 'insp-pins' }, el('div', { class: 'sect-title' }, 'Pinned'));
  const byTab = new Map();
  for (const k of pins) { const t = k.split('/')[0]; if (tabs.some(([id]) => id === t)) byTab.set(t, [...(byTab.get(t) || []), k]); }
  for (const [t, keys] of byTab) {
    const holder = renderInto(el('div'), c, t);
    for (const row of holder.querySelectorAll('.prop')) {
      if (!keys.includes(row.dataset.key)) continue;
      const ease = row.nextElementSibling && row.nextElementSibling.classList.contains('ease-row') ? row.nextElementSibling : null;
      box.appendChild(row); if (ease) box.appendChild(ease);
    }
  }
  if (box.children.length > 1) bodyEl.appendChild(box);
}

// After a tab is built: pin stars on rows, collapsible section titles.
function decorate(root, tabId, c) {
  foldHints(root);
  root.querySelectorAll('.plabel:not([title])').forEach((l) => { l.title = l.textContent; }); // full name when cut off
  const pins = c ? pinsFor(c) : [];
  root.querySelectorAll('.prop').forEach((row) => {
    if (!row.querySelector('.plabel') || row.querySelector(':scope > .pin')) return;
    const key = rowKey(tabId, row);
    row.dataset.key = key;
    const on = pins.includes(key);
    row.appendChild(el('button', { class: `pin ${on ? 'on' : ''}`, title: on ? 'Unpin' : 'Pin to the top of the inspector', onclick: (e) => {
      e.stopPropagation();
      const list = pinsFor(c);
      setPins(c, list.includes(key) ? list.filter((k) => k !== key) : [...list, key]);
      build(true);
    } }, icon('pin', 11)));
  });
  const secs = loadJSON('mixtape.secs');
  root.querySelectorAll('.sect').forEach((s) => {
    const t = s.querySelector(':scope > .sect-title');
    if (!t || s.classList.contains('pins') || t.dataset.fold) return;
    t.dataset.fold = '1';
    const key = `${tabId}/${(t.childNodes[0] && t.childNodes[0].textContent) || t.textContent}`.trim();
    if (secs[key]) s.classList.add('collapsed');
    t.classList.add('foldable');
    t.addEventListener('click', (e) => {
      if (e.target.closest('button, input, select, label, a')) return;
      const all = loadJSON('mixtape.secs');
      const now = !s.classList.contains('collapsed');
      s.classList.toggle('collapsed', now);
      if (now) all[key] = true; else delete all[key];
      localStorage.setItem('mixtape.secs', JSON.stringify(all));
    });
  });
}

// ---------- controls ----------
const localTime = (c) => { const f = findClip(c.id); return clamp(state.time - (f ? f.offset : 0) - c.start, 0, c.duration); };
const focused = (n) => document.activeElement === n;

// the accent value box: drag sideways to scrub, click to type
function numInput(value, step, onInput, onChange, min, max) {
  return valueBox({ value, step: step ?? 0.01, min: min ?? -Infinity, max: max ?? Infinity, onInput, onChange });
}

const lastBox = {}; // the box last touched per pair, so rebuilding the panel after an edit keeps it
// Two keyframeable values on one row (X/Y, W/H) with a chain link and one ruler (Alight Motion style).
function pairPropRow(label, pa, pb, spec, clip, linkKey, linkedDefault = false) {
  const lt = () => localTime(clip);
  let links = {}; try { links = JSON.parse(localStorage.getItem('mixtape.links') || '{}'); } catch { /* fresh */ }
  const kf = el('button', { class: 'kf', title: 'Add / remove keyframes (both values) at playhead' }, icon('diamond', 13));
  let prev = [evalProp(pa, lt()), evalProp(pb, lt())];
  const [da, db] = Array.isArray(spec.def) ? spec.def : [spec.def, spec.def]; // one default for both, or [a, b]
  const row = pairRow(label, [{ value: prev[0], ...spec, def: da }, { value: prev[1], ...spec, def: db }], {
    linked: links[linkKey] ?? linkedDefault,
    active: lastBox[linkKey], onActive: (i) => { lastBox[linkKey] = i; },
    onLink: (v) => { links[linkKey] = v; localStorage.setItem('mixtape.links', JSON.stringify(links)); },
    onInput: ([a, b]) => { if (a !== prev[0]) setValue(pa, lt(), a); if (b !== prev[1]) setValue(pb, lt(), b); prev = [a, b]; requestRender(); },
    onChange: () => commit(),
    kf,
  });
  kf.onclick = () => {
    const t = lt(); const has = [pa, pb].filter((p) => keyIndexAt(p, t) >= 0);
    if (has.length) has.forEach((p) => toggleKey(p, t)); else { toggleKey(pa, t); toggleKey(pb, t); }
    commit();
  };
  const ease = el('select', {}, ...Object.entries(EASINGS).map(([k, e]) => el('option', { value: k }, e.label)));
  const easeRow = el('div', { class: 'ease-row hidden' }, el('span', { class: 'plabel muted small' }, '↳ easing to next'), ease, el('span'));
  ease.addEventListener('change', () => { for (const p of [pa, pb]) { const i = keyIndexAt(p, lt()); if (i >= 0) setEase(p.k[i], ease.value); } commit(); });
  const upd = () => {
    const t = lt();
    prev = [evalProp(pa, t), evalProp(pb, t)];
    if (!row.isBusy()) row.setValues(prev);
    const ia = keyIndexAt(pa, t); const ib = keyIndexAt(pb, t);
    kf.classList.toggle('on', ia >= 0 || ib >= 0);
    kf.classList.toggle('has', hasKeys(pa) || hasKeys(pb));
    const i = ia >= 0 ? ia : ib; const p = ia >= 0 ? pa : pb;
    // keep the row's space while the property has keys, so the rows below don't jump as the playhead moves
    easeRow.classList.toggle('hidden', !((pa.k || []).length > 1 || (pb.k || []).length > 1));
    easeRow.classList.toggle('ghost', !(i >= 0 && i < p.k.length - 1));
    if (i >= 0 && !focused(ease)) ease.value = p.k[i].e || 'linear';
  };
  updaters.push(upd);
  upd();
  return [row, easeRow];
}

// A keyframeable property row. spec: { t, min, max, step, unit, opts }
function propRow(label, p, spec, clip) {
  const lt = () => localTime(clip);
  const row = el('div', { class: 'prop' });
  const labelEl = el('span', { class: 'plabel', title: label }, label);
  let set; // updates the visible control
  let ctl;
  const change = (v) => { setValue(p, lt(), v); requestRender(); };
  const done = () => commit();
  const t = spec.t || 'f';
  if (t === 'f') {
    let n;
    const mul = spec.mul || 1; // shown value = stored value × mul (volume is stored as 1 = 100%)
    const r = slider({ min: spec.min, max: spec.max, step: spec.step ?? 0.01, def: spec.def ?? spec.d, onInput: (v) => { n.value = +v.toFixed(3); change(v / mul); }, onChange: done });
    // typed values keep to the range where going past it breaks the layer (effect settings, opacity); transform
    // values such as rotation and position may still be typed past their ruler
    const lim = spec.clamp ? [spec.min, spec.max] : [];
    n = numInput(0, spec.step, (v) => { change(v / mul); r.setValue(v); }, done, ...lim);
    set = (v) => { v = Number(v) * mul; if (!focused(n)) n.value = +v.toFixed(3); if (!r.dragging) r.setValue(v); };
    ctl = el('div', { class: 'ctl' }, r, ...r.quick);
    row.append(labelEl, ctl, n);
  } else if (t === 'c') {
    const ci = el('input', { type: 'color' });
    ci.addEventListener('input', () => change(hexToRgba(ci.value)));
    ci.addEventListener('change', done);
    set = (v) => { if (!focused(ci)) ci.value = rgbaToHex(v); };
    row.classList.add('wide');
    row.append(labelEl, el('div', { class: 'ctl' }, ci));
  } else if (t === 'p') {
    const xs = numInput(0, 1, (v) => change([v, evalProp(p, lt())[1]]), done);
    const ys = numInput(0, 1, (v) => change([evalProp(p, lt())[0], v]), done);
    set = (v) => { if (!focused(xs)) xs.value = Math.round(v[0]); if (!focused(ys)) ys.value = Math.round(v[1]); };
    row.classList.add('wide');
    row.append(labelEl, el('div', { class: 'ctl pt' }, xs, ys));
  } else if (t === 'b') {
    const cb = el('input', { type: 'checkbox' });
    cb.addEventListener('change', () => { change(cb.checked); done(); });
    set = (v) => { cb.checked = !!v; };
    row.classList.add('wide');
    row.append(labelEl, el('div', { class: 'ctl' }, cb));
  } else if (t === 'str') {
    const ti = el('input', { type: 'text' });
    ti.addEventListener('input', () => change(ti.value));
    ti.addEventListener('change', done);
    ti.addEventListener('keydown', (e) => e.stopPropagation());
    set = (v) => { if (!focused(ti)) ti.value = v ?? ''; };
    row.classList.add('wide');
    row.append(labelEl, el('div', { class: 'ctl' }, ti));
  } else if (t === 'l') {
    const opts = [['', '— None —'], ...xctxFor(clip).tracks.flatMap((x) => x.clips).filter((o) => o.id !== clip.id && o.kind !== 'audio').map((o) => [o.id, o.name || o.kind])];
    const s = el('select', {}, ...opts.map(([v, l]) => el('option', { value: v }, l)));
    s.addEventListener('change', () => { p.v = s.value; p.k = []; requestRender(); done(); });
    set = (v) => { if (!focused(s)) s.value = v || ''; };
    row.classList.add('wide');
    row.append(labelEl, el('div', { class: 'ctl' }, s));
  } else if (t === 's') {
    const s = el('select', {}, ...spec.opts.map((o, i) => el('option', { value: i }, o)));
    s.addEventListener('change', () => { change(Number(s.value)); done(); });
    set = (v) => { if (!focused(s)) s.value = Number(v) || 0; };
    row.classList.add('wide');
    row.append(labelEl, el('div', { class: 'ctl' }, s));
  }
  const kf = el('button', { class: 'kf', title: 'Add / remove keyframe at playhead' }, icon('diamond', 13));
  kf.onclick = () => { toggleKey(p, lt()); commit(); };
  if (t === 'l') kf.style.visibility = 'hidden';
  row.appendChild(kf);
  const ease = el('select', {}, ...Object.entries(EASINGS).map(([k, e]) => el('option', { value: k }, e.label)));
  const graphBtn = el('button', { class: 'btn ghost small', title: 'Shape this curve in the graph editor', onclick: async () => (await import('./grapheditor.js')).openGraphFor(clip, p) }, icon('graph', 13));
  const easeRow = el('div', { class: 'ease-row hidden' }, el('span', { class: 'plabel muted small' }, '↳ easing to next'), ease, graphBtn);
  ease.addEventListener('change', () => { const i = keyIndexAt(p, lt()); if (i >= 0) { setEase(p.k[i], ease.value); commit(); } });
  const upd = () => {
    set(evalProp(p, lt()));
    const i = keyIndexAt(p, lt());
    kf.classList.toggle('on', i >= 0);
    kf.classList.toggle('has', hasKeys(p));
    easeRow.classList.toggle('hidden', !(p.k && p.k.length > 1));
    easeRow.classList.toggle('ghost', !(i >= 0 && i < p.k.length - 1));
    if (i >= 0 && !focused(ease)) ease.value = p.k[i].e || 'linear';
  };
  updaters.push(upd);
  upd();
  return [row, easeRow];
}

// Static (non-keyframed) controls bound to an object field.
// What reset goes back to, by field name (a shape type's own default wins).
const FIELD_DEF = { ...DEFAULT_SHAPE, ...DEFAULT_TEXT, ...AFX_DEFAULTS, l: 0, t: 0, r: 0, b: 0, dur: 0.5, speed: 1, fadeIn: 0, fadeOut: 0 };
function fieldNum(label, obj, key, min, max, step, onCh, hard = false) { // hard: typing can't pass the ends either
  const row = el('div', { class: 'prop' });
  let n;
  const r = slider({ min, max, step, value: obj[key], def: SHAPE_DEFAULTS[obj.type]?.[key] ?? FIELD_DEF[key], onInput: (v) => { obj[key] = v; n.value = +Number(v).toFixed(3); onCh && onCh(); requestRender(); }, onChange: () => commit() });
  n = numInput(obj[key], step, (v) => { obj[key] = v; r.setValue(v); onCh && onCh(); requestRender(); }, () => commit(), hard ? min : undefined, hard ? max : undefined);
  row.append(el('span', { class: 'plabel' }, label), el('div', { class: 'ctl' }, r, ...r.quick), n, el('span'));
  return row;
}
function fieldColor(label, obj, key) {
  const ci = el('input', { type: 'color', value: obj[key] });
  ci.addEventListener('input', () => { obj[key] = ci.value; requestRender(); });
  ci.addEventListener('change', () => commit());
  return el('div', { class: 'prop wide' }, el('span', { class: 'plabel' }, label), el('div', { class: 'ctl' }, ci), el('span'));
}
function fieldBool(label, obj, key, onCh) {
  const cb = el('input', { type: 'checkbox', checked: !!obj[key] });
  cb.addEventListener('change', () => { obj[key] = cb.checked; onCh && onCh(); commit(); });
  return el('div', { class: 'prop wide' }, el('span', { class: 'plabel' }, label), el('div', { class: 'ctl' }, cb), el('span'));
}
function fieldSelect(label, obj, key, options, onCh, { projectEdit = true } = {}) {
  const s = el('select', { 'aria-label': label }, ...options.map(([v, l]) => el('option', { value: v, selected: String(obj[key]) === String(v) }, l)));
  s.addEventListener('change', () => {
    obj[key] = typeof obj[key] === 'number' ? Number(s.value) : s.value;
    onCh?.();
    if (projectEdit) commit();
  });
  return el('div', { class: 'prop wide' }, el('span', { class: 'plabel', title: label }, label), el('div', { class: 'ctl' }, s), el('span'));
}
const sect = (title, ...kids) => el('div', { class: 'sect' }, el('div', { class: 'sect-title' }, ...(Array.isArray(title) ? title : [title])), ...kids);

// ---------- several layers selected ----------
// Only the actions that make sense for many layers at once.
function renderMulti() {
  const ids = selection();
  const clips = ids.map((id) => findClip(id)).filter(Boolean).map((f) => f.clip);
  const act = (ic, label, fn, opts = {}) => el('button', { class: `btn multi-act ${opts.accent ? 'accent' : ''}`, disabled: !!opts.disabled, title: opts.title || '', onclick: fn }, icon(ic, 15), label);
  const cands = parentCandidates(clips[0] || {}).filter((o) => !ids.includes(o.id));
  const parentSel = el('select', {}, el('option', { value: '' }, 'Parent all to…'), el('option', { value: '__none' }, '— Unlink all —'), ...cands.map((o) => el('option', { value: o.id }, `${o.name || o.kind}`)));
  parentSel.addEventListener('change', () => {
    const v = parentSel.value;
    if (!v) return;
    let any = false;
    for (const c of clips) if (setParent(c, v === '__none' ? null : v)) any = true;
    if (any) commit(); else build();
  });
  bodyEl.append(
    sect('Selected layers', el('div', { class: 'multi-list' }, ...clips.map((c) => el('div', { class: `multi-item ${c.id === state.sel ? 'primary' : ''}` },
      el('span', { class: 'multi-name', title: 'Show this layer only', onclick: () => select(c.id) }, c.kind === 'text' ? (c.text.content || 'Text').split('\n')[0] : c.name || c.kind),
      el('span', { class: 'muted small' }, c.kind),
      el('button', { class: 'icon-btn', title: 'Remove from the selection', onclick: () => select(c.id, true) }, icon('x', 13)))))),
    ...(clips.some((c) => c.mediaId && c.kind !== 'audio') ? [sect('Change all', el('div', { class: 'multi-grid' },
      ...[['fit', 'Fit canvas'], ['fill', 'Fill canvas']].map(([mode, label]) => act('full', label, () => { for (const c of clips) { const m = c.kind !== 'audio' && media(c.mediaId); if (!m) continue; c.fitMode = mode; c.fit = fitFor(m, mode); c.transform.scale.v = 100; c.transform.scale.k = []; } commit(); }))),
    ...[['Scale (%)', 'scale', 1, 1000], ['Rotation', 'rotation', -360, 360], ['Opacity', 'opacity', 0, 100]].map(([label, key, min, max]) => {
      const vals = clips.filter((c) => c.kind !== 'audio').map((c) => evalProp(c.transform[key], localTime(c))); const mixed = vals.some((v) => Math.abs(v - vals[0]) > 1e-6);
      return el('div', { class: 'prop wide' }, el('span', { class: 'plabel' }, label), el('div', { class: 'ctl' }, numInput(vals[0] ?? 100, 1, (v) => { for (const c of clips) if (c.kind !== 'audio') setValue(c.transform[key], localTime(c), v); requestRender(); }, () => commit(), min, max)), el('span', { class: 'muted small' }, mixed ? 'mixed' : ''));
    }))] : []),
    sect('Actions', el('div', { class: 'multi-grid' },
      act('copy', 'Copy', () => { if (copySelection()) toast('Copied'); }),
      act('paste', 'Paste attributes…', () => openPasteAttributes(), { disabled: !hasAttrSource(), title: 'Copy a layer first (Ctrl+C), then paste its settings onto all of these' }),
      act('group', 'Group', groupSelection, { accent: true }),
      act('nul', 'Parent to new null', parentSelectionToNewNull, { accent: true }),
      act('bookmark', 'Save as preset…', () => promptSavePreset()),
      act('copy', 'Duplicate', duplicateSelected),
      act('trash', 'Delete', () => { ids.forEach((id) => removeClip(id)); select(null); commit(); }),
      act('x', 'Clear selection', () => select(null))),
      el('div', { class: 'prop wide', style: { marginTop: '8px' } }, el('span', { class: 'plabel' }, 'Parent'), el('div', { class: 'ctl' }, parentSel), el('span'))),
    el('div', { class: 'hint' }, 'Tick layers with the boxes next to the tracks, Ctrl/Shift+click them, or right-drag a box over them on the timeline. Click a name to edit that layer alone.'),
  );
}

// ---------- tabs ----------
function parentSection(c) {
  const cands = parentCandidates(c);
  const s = el('select', {}, el('option', { value: '' }, '— None —'), ...cands.map((o) => el('option', { value: o.id, selected: o.id === c.parent }, `${o.kind === 'null' ? '⊕ ' : ''}${o.name || o.kind}`)));
  s.addEventListener('change', () => { if (setParent(c, s.value || null)) commit(); else build(); });
  return sect('Parent',
    el('div', { class: 'prop wide' }, el('span', { class: 'plabel' }, 'Parent layer'), el('div', { class: 'ctl' }, s), el('span')),
    el('div', { class: 'field-row' }, el('button', { class: 'btn small', onclick: parentSelectionToNewNull }, icon('nul', 14), 'Parent to new null')),
    el('div', { class: 'hint' }, 'A linked layer follows its parent\'s position, scale and rotation (and Move & Transform effects), all layers moving together around the parent. The layer\'s own effects, like Tiles, then work where it ends up, so Tiles still fill the screen when the null zooms out. Linking or unlinking keeps the layer where it is.'));
}

// Shadow switch (Alight Motion's Border & Shadow > Shadow). It is a Shadow effect kept last in the list, so it
// surrounds the layer after its other effects; it also shows (and can be reordered) in the Effects tab.
function shadowSection(c) {
  const fx = c.effects.find((f) => f.type === 'shadow');
  const on = !!fx && fx.enabled !== false;
  const sw = el('input', { type: 'checkbox', checked: on, title: 'Shadow on or off' });
  sw.addEventListener('change', () => {
    if (sw.checked) {
      if (fx) fx.enabled = true;
      else c.effects.push(newEffect('shadow'));
    } else if (fx) fx.enabled = false;
    commit();
  });
  const kids = [];
  if (on) {
    for (const pd of EFFECT_MAP.shadow.params) {
      if (!fx.params[pd.k]) fx.params[pd.k] = prop(Array.isArray(pd.d) ? pd.d.slice() : pd.d);
      kids.push(...propRow(pd.n + (pd.unit ? ` (${pd.unit})` : ''), fx.params[pd.k], { ...pd, clamp: !pd.soft }, c));
    }
  }
  return sect([el('label', { class: 'check', style: { flex: 1 } }, sw, 'Shadow')], ...kids);
}

// An applied transition: its backdrop colour and its cut-outs, without opening the group.
function transitionRows(g) {
  if (offCut(g, ctxTracks().flatMap((t) => t.clips))) bodyEl.append(el('div', { class: 'hint warn' }, 'The clips of this transition no longer meet here. Put them back together and it goes to their cut, or remove it.'),
    el('div', { class: 'field-row' }, el('button', { class: 'btn', onclick: () => { removeClip(g.id); select(null); commit(); } }, icon('trash', 15), 'Remove transition')));
  const inside = []; walkClips((x) => inside.push(x), g.tracks);
  const back = inside.filter((x) => x.kind === 'solid' && x.backdrop);
  if (back.length) {
    const proxy = { color: back[0].color };
    const row = fieldColor('Backdrop', proxy, 'color');
    const input = row.querySelector('input');
    input.addEventListener('input', () => { back.forEach((x) => { x.color = input.value; }); requestRender(); });
    input.addEventListener('change', () => commit());
    bodyEl.appendChild(row);
  }
  for (const x of inside.filter((i) => i.slot && i.slot.type === 'subject' && media(i.slot.frame))) {
    bodyEl.appendChild(el('div', { class: 'field-row' }, el('button', { class: 'btn', title: 'Open this cut-out in the brush editor', onclick: async () => {
      const frame = media(x.slot.frame);
      const { openCutout } = await import('./cutout.js');
      const { importPaths } = await import('./media.js');
      openCutout({ path: frame.path, name: frame.name, saveLabel: 'Save and use here', onSaved: async (f) => {
        const [nm] = await importPaths([f]);
        if (!nm) return;
        x.mediaId = nm.id;
        commit(); build(true);
      } });
    } }, icon('mask', 15), `Fix cut-out ${x.slot.from}`)));
  }
}

function renderBasic(c) {
  const T = c.transform;
  if (c.kind === 'null') bodyEl.appendChild(el('div', { class: 'hint' }, 'A null is an invisible layer. Link layers to it, then move, scale, rotate or animate the null to move them all together around the null. At position 0, scale 100 and rotation 0 it changes nothing, so its numbers always say exactly what it does.'));
  if (c.kind === 'group') bodyEl.appendChild(el('div', { class: 'field-row' }, el('button', { class: 'btn accent', onclick: () => enterGroup(c.id) }, icon('group', 15), 'Open group'), el('button', { class: 'btn', onclick: ungroupSelection }, 'Ungroup')));
  if (c.kind === 'group' && c.trans) transitionRows(c);
  if (c.kind === 'scene3d') { bodyEl.appendChild(el('div', { class: 'field-row' }, el('button', { class: 'btn accent', onclick: async () => (await import('./scene3d-editor.js')).openSceneEditor(c.id) }, icon('orbit', 15), 'Open 3D editor'))); bodyEl.appendChild(sceneCameraSection(c)); }
  if (c.kind === 'image' && media(c.mediaId)) {
    bodyEl.appendChild(el('div', { class: 'field-row' }, el('button', { class: 'btn', title: 'Cut out the subject (or the background) with AI and brushes. The cut-out picture replaces this one on the timeline.', onclick: async () => {
      const m = media(c.mediaId);
      const { openCutout } = await import('./cutout.js');
      const { importPaths } = await import('./media.js');
      openCutout({ path: m.path, name: m.name, saveLabel: 'Save and use here', onSaved: async (f) => {
        const [nm] = await importPaths([f]);
        if (!nm) return;
        c.mediaId = nm.id; c.fit = fitFor(nm); c.name = nm.name;
        commit(); build(true);
      } });
    } }, icon('mask', 15), 'Remove background…')));
  }
  if (c.kind !== 'adjustment') bodyEl.appendChild(parentSection(c));
  if (c.kind !== 'adjustment') {
    bodyEl.appendChild(sect(['Transform', el('button', { class: 'btn ghost small', onclick: () => { Object.values(T).forEach((p) => { p.k = []; }); T.x.v = 0; T.y.v = 0; T.scale.v = 100; T.scaleX.v = 100; T.scaleY.v = 100; T.rotation.v = 0; T.anchorX.v = 0; T.anchorY.v = 0; commit(); } }, 'Reset')],
      ...pairPropRow('Position', T.x, T.y, { min: -2000, max: 2000, step: 1, def: 0 }, c, 'position'),
      ...propRow('Scale', T.scale, { min: 0, max: 400, step: 0.1, def: 100 }, c),
      ...pairPropRow('Scale X/Y', T.scaleX, T.scaleY, { min: -400, max: 400, step: 0.1, def: 100 }, c, 'scaleXY', true),
      ...propRow('Rotation', T.rotation, { min: -360, max: 360, step: 0.1, def: 0 }, c),
      ...pairPropRow('Anchor', T.anchorX, T.anchorY, { min: -1000, max: 1000, step: 1, def: 0 }, c, 'anchor')));
    if (c.kind !== 'null' && c.kind !== 'scene3d') bodyEl.appendChild(threeDSection(c));
    if (c.kind === 'video' || c.kind === 'image') {
      const m = media(c.mediaId);
      bodyEl.appendChild(el('div', { class: 'field-row' },
        el('button', { class: 'btn', onclick: () => { c.fitMode = 'fit'; c.fit = fitFor(m, 'fit'); T.scale.v = 100; T.scale.k = []; commit(); } }, 'Fit canvas'),
        el('button', { class: 'btn', onclick: () => { c.fitMode = 'fill'; c.fit = fitFor(m, 'fill'); T.scale.v = 100; T.scale.k = []; commit(); } }, 'Fill canvas')));
    }
  }
  if (c.kind === 'null') return;
  const layer = [...propRow('Opacity', T.opacity, { min: 0, max: 100, step: 1, clamp: true, def: 100 }, c),
    fieldSelect('Blend mode', c, 'blend', BLEND_MODES.map((b) => [b, BLEND_LABELS[b]]))];
  if (c.kind === 'solid') layer.push(fieldColor('Color', c, 'color'));
  bodyEl.appendChild(sect('Layer', ...layer));
  if (c.kind !== 'adjustment') bodyEl.appendChild(shadowSection(c));
  if (c.kind !== 'adjustment') {
    bodyEl.appendChild(sect('Flip', fieldBool('Horizontal', c, 'flipX'), fieldBool('Vertical', c, 'flipY')));
    bodyEl.appendChild(sect('Crop', ...[['Left', 'l'], ['Top', 't'], ['Right', 'r'], ['Bottom', 'b']].map(([n, k]) => fieldNum(n, c.crop, k, 0, 100, 0.1, null, true))));
  }
  bodyEl.appendChild(el('div', { class: 'hint' }, 'Click ◆ to set a keyframe at the playhead. Once a property has keyframes, changing it adds a keyframe automatically.'));
}

function renderEffects(c) {
  bodyEl.appendChild(el('div', { class: 'field-row' },
    el('button', { class: 'btn accent', onclick: () => showTab('effects') }, icon('plus', 15), 'Add effect'),
    el('span', { class: 'muted small', title: 'Applied top to bottom' }, `${c.effects.length} effect${c.effects.length === 1 ? '' : 's'}`)));
  if (!c.effects.length) bodyEl.appendChild(el('div', { class: 'empty small' }, 'No effects'));
  c.effects.forEach((fx, i) => {
    const def = EFFECT_MAP[fx.type];
    if (!def) return;
    const collapsed = !openFx.has(fx.id);
    const card = el('div', { class: `fx-card ${collapsed ? 'collapsed' : ''}` });
    const en = el('input', { type: 'checkbox', checked: fx.enabled !== false, title: 'Enable' });
    en.addEventListener('click', (e) => e.stopPropagation());
    en.addEventListener('change', () => { fx.enabled = en.checked; commit(); });
    const btn = (ic, title, fn) => el('button', { class: 'icon-btn', title, onclick: (e) => { e.stopPropagation(); fn(); } }, icon(ic, 14));
    // an effect made before it had Alight Motion controls keeps its old ones until reset
    const old = def.ui && !fx.ui;
    const reset = () => {
      if (def.ui) { fx.ui = 1; fx.params = {}; }
      controlsOf(def, fx).forEach((pd) => { if (pd.k) fx.params[pd.k] = prop(Array.isArray(pd.d) ? pd.d.slice() : pd.d); });
      commit();
    };
    const head = el('div', { class: 'fx-head', onclick: () => { if (openFx.has(fx.id)) openFx.delete(fx.id); else openFx.add(fx.id); card.classList.toggle('collapsed'); } },
      icon(collapsed ? 'next' : 'down', 14), en, el('span', { class: 'fx-name' }, (fx.filter || fx.filterExtra) ? `${def.name} · ${fx.filter || fx.filterExtra}` : def.name),
      btn('up', 'Move up', () => { if (i > 0) { c.effects.splice(i - 1, 0, c.effects.splice(i, 1)[0]); commit(); } }),
      btn('down', 'Move down', () => { if (i < c.effects.length - 1) { c.effects.splice(i + 1, 0, c.effects.splice(i, 1)[0]); commit(); } }),
      btn('copy', 'Duplicate', () => { const d = JSON.parse(JSON.stringify(fx)); d.id = newEffect(fx.type).id; c.effects.splice(i + 1, 0, d); commit(); }),
      btn('replay', old ? 'Reset to Alight Motion controls' : 'Reset to defaults', reset),
      btn('trash', 'Remove', () => { c.effects.splice(i, 1); commit(); }));
    const body = el('div', { class: 'fx-body' });
    const hint = effectHint(def);
    if (def.only && def.only !== c.kind) body.appendChild(el('div', { class: 'hint warn' }, `This effect only works on ${def.only} layers.`));
    else if (def.special === 'motion' && c.kind === 'adjustment') body.appendChild(el('div', { class: 'hint warn' }, 'Motion Blur follows the movement of its own layer, so it does nothing here. Put it on the layer that moves.'));
    else if (hint) body.appendChild(el('div', { class: 'hint' }, hint));
    let list = controlsOf(def, fx);
    // effects with animation presets get two tabs: their look, and Animation (presets plus the controls under it)
    if (def.presets) {
      const ai = list.findIndex((pd) => pd.t === 'sec' && pd.n === 'Animation');
      const tab = fxTab.get(fx.id) || 'settings';
      const bar = el('div', { class: 'fx-tabs' }, ...[['settings', 'Settings'], ['anim', 'Animation']].map(([k, n]) =>
        el('button', { class: `fx-tab ${tab === k ? 'on' : ''}`, onclick: () => { fxTab.set(fx.id, k); commit(); } }, n)));
      body.appendChild(bar);
      if (tab === 'anim') {
        list = ai >= 0 ? list.slice(ai + 1) : [];
        const grid = el('div', { class: 'fx-presets' });
        for (const pr of def.presets) {
          grid.appendChild(el('button', { class: 'btn small', title: pr.hint || '', onclick: () => {
            applyEffectPreset(def, fx, pr, localTime(c), c.duration); commit();
            toast(pr.keys ? `${pr.n}: keyframes start at the playhead.` : `${pr.n} applied.`);
          } }, pr.n));
        }
        body.append(el('div', { class: 'fx-section muted small' }, 'Presets'), grid,
          el('div', { class: 'hint' }, 'A preset sets the controls below and keyframes Phase from the playhead. Hover a preset to see what it does.'),
          el('div', { class: 'fx-section muted small' }, 'Controls'));
      } else if (ai >= 0) list = list.slice(0, ai);
    }
    list.forEach((pd) => {
      if (pd.t === 'sec') { body.appendChild(el('div', { class: 'fx-section muted small' }, pd.n)); return; }
      if (!fx.params[pd.k]) fx.params[pd.k] = prop(Array.isArray(pd.d) ? pd.d.slice() : pd.d);
      if (pd.t === 'cv') { if (pd.k === 'all') body.append(curvesControl(fx)); return; }
      if (pd.t === 'file') { body.append(lutControl(fx.params[pd.k])); return; }
      body.append(...propRow(pd.n + (pd.unit && pd.t === 'f' ? ` (${pd.unit})` : ''), fx.params[pd.k], { ...pd, clamp: !pd.soft }, c));
    });
    if (old) body.appendChild(el('div', { class: 'field-row' }, el('span', { class: 'hint warn' }, 'Old controls'), el('button', { class: 'btn small', onclick: reset }, 'Update')));
    card.append(head, body);
    bodyEl.appendChild(card);
  });
  if (c.effects.some((fx) => EFFECT_MAP[fx.type] && controlsOf(EFFECT_MAP[fx.type], fx).some((p) => p.t === 'p'))) {
    bodyEl.appendChild(el('div', { class: 'hint' }, 'Points are in canvas pixels measured from the layer\'s anchor point (X right, Y down).'));
  }
}

// ---------- 3D ----------
// A 3D scene layer's camera: its own, the timeline's 3D camera (so it moves with 3D layers and one camera move
// drives both), or a camera saved in an imported model file.
function sceneCameraSection(c) {
  const S = c.scene;
  S.camMode = S.camMode || 'own';
  const kids = [fieldSelect('Camera', S, 'camMode', [['own', "The scene's own"], ['timeline', "The timeline's 3D camera"], ['file', 'From the model file']], () => {
    if (S.camMode === 'timeline' && !S.place) S.place = makePlace(state.project);
    build(true);
  })];
  if (S.camMode === 'timeline') {
    const P = S.place || (S.place = makePlace(state.project));
    const P0 = makePlace(state.project);
    kids.push(...propRow('Place X (px)', P.x, { min: -5000, max: 5000, step: 1, def: 0 }, c), ...propRow('Place Y (px)', P.y, { min: -5000, max: 5000, step: 1, def: P0.y.v }, c), ...propRow('Place Z (px)', P.z, { min: -5000, max: 5000, step: 1, def: 0 }, c),
      ...propRow('Scale (px per unit)', P.scale, { min: 1, max: 5000, step: 1, def: P0.scale.v }, c),
      el('div', { class: 'hint' }, `Seen through ${activeCamera(ctxTracks(), localNow()) ? 'the 3D camera layer' : 'the default view (add a 3D camera from Elements to move it)'}. Place moves the whole scene in the same space as 3D layers. The scene still draws at its own place in the layer stack: 3D layers can't pass inside it.`));
  } else if (S.camMode === 'file') kids.push(el('div', { class: 'hint' }, 'Uses the first camera saved in a model in this scene (for example the camera from a Blender file), with its animation. If no model has one, the scene\'s own camera is used.'));
  return sect('3D camera', ...kids);
}

function threeDSection(c) {
  const cb = el('input', { type: 'checkbox', checked: !!c.threeD });
  cb.addEventListener('change', () => { if (cb.checked) make3D(c); else c.threeD = false; commit(); });
  const T = c.transform;
  return sect(['3D', el('span', { class: 'muted small' }, 'seen through the camera')],
    el('div', { class: 'prop wide' }, el('span', { class: 'plabel' }, '3D layer'), el('div', { class: 'ctl' }, cb), el('span')),
    ...(c.threeD ? [
      ...propRow('Position Z', T.z, { min: -5000, max: 5000, step: 1, def: 0 }, c),
      ...propRow('X rotation', T.rotX, { min: -360, max: 360, step: 0.1, def: 0 }, c),
      ...propRow('Y rotation', T.rotY, { min: -360, max: 360, step: 0.1, def: 0 }, c),
      el('div', { class: 'hint' }, 'Positive Z moves the layer away. X and Y rotation tilt and swing it around its anchor point. Add a 3D camera from the Elements tab to move through the scene.')] : []));
}

function renderCamera(c) {
  const C = c.camera;
  const P = state.project;
  const poi = el('input', { type: 'checkbox', checked: !!C.poi });
  poi.addEventListener('change', () => { C.poi = poi.checked; commit(); });
  const tracks = xctxFor(c).tracks;
  const layers = tracks.flatMap((t) => (t.type === 'visual' ? t.clips : [])).filter((o) => !['camera', 'null', 'adjustment', 'audio'].includes(o.kind));
  const flat = layers.filter((o) => !o.threeD).length;
  const z = defaultZoom(P);
  bodyEl.append(
    sect(['Camera', el('button', { class: 'btn ghost small', onclick: () => { for (const k of ['x', 'y', 'rx', 'ry', 'rz', 'tx', 'ty', 'tz']) { C[k].v = 0; C[k].k = []; } C.z.v = -z; C.z.k = []; C.zoom.v = z; C.zoom.k = []; commit(); } }, 'Reset')],
      ...propRow('Position X', C.x, { min: -5000, max: 5000, step: 1, def: 0 }, c),
      ...propRow('Position Y', C.y, { min: -5000, max: 5000, step: 1, def: 0 }, c),
      ...propRow('Position Z', C.z, { min: -10000, max: 5000, step: 1, def: -z }, c),
      ...propRow('Zoom', C.zoom, { min: 50, max: 10000, step: 1, def: z }, c),
      ...propRow('Roll', C.rz, { min: -360, max: 360, step: 0.1, def: 0 }, c)),
    sect('Aim',
      el('div', { class: 'prop wide' }, el('span', { class: 'plabel' }, 'Point of interest'), el('div', { class: 'ctl' }, poi), el('span')),
      ...(C.poi ? [
        ...propRow('Look at X', C.tx, { min: -5000, max: 5000, step: 1, def: 0 }, c),
        ...propRow('Look at Y', C.ty, { min: -5000, max: 5000, step: 1, def: 0 }, c),
        ...propRow('Look at Z', C.tz, { min: -5000, max: 5000, step: 1, def: 0 }, c),
        el('div', { class: 'hint' }, 'The camera always faces this point. Animate the camera position around it to orbit.')] : [
        ...propRow('Tilt', C.rx, { min: -180, max: 180, step: 0.1, def: 0 }, c),
        ...propRow('Pan', C.ry, { min: -180, max: 180, step: 0.1, def: 0 }, c)])),
    sect('Layers',
      el('div', { class: 'hint keep' }, flat ?`The camera only affects 3D layers. ${flat} layer${flat === 1 ? ' is' : 's are'} still 2D on this timeline.` : 'Every layer on this timeline is 3D.'),
      el('div', { class: 'field-row' }, el('button', { class: 'btn', disabled: !flat, onclick: () => { layers.forEach((o) => make3D(o)); commit(); } }, icon('camera', 14), 'Make all layers 3D'))),
    el('div', { class: 'hint' }, `Zoom is the focal length in pixels: ${z} matches a 50 mm lens, so a layer at Z 0 looks the same as in 2D. Lower zoom means a wider lens and stronger perspective.`),
  );
}

// ---------- masks ----------
let openMasks = new Set();
function renderMask(c) {
  // layer mask (track matte)
  const tracks = xctxFor(c).tracks;
  const cands = tracks.flatMap((t) => t.type === 'visual' ? t.clips : []).filter((o) => o.id !== c.id && o.kind !== 'null' && o.kind !== 'adjustment' && !(o.matte && o.matte.layer === c.id));
  const mt = c.matte || { layer: '', mode: 'alpha', hide: true };
  const lsel = el('select', {}, el('option', { value: '' }, '— None —'), ...cands.map((o) => el('option', { value: o.id, selected: o.id === mt.layer }, o.kind === 'text' ? (o.text.content || 'Text').split('\n')[0] : o.name || o.kind)));
  lsel.addEventListener('change', () => { if (lsel.value) c.matte = { ...mt, layer: lsel.value }; else delete c.matte; commit(); });
  const msel = el('select', {}, ...MATTE_MODES.map(([v, l]) => el('option', { value: v, selected: v === mt.mode }, l)));
  msel.addEventListener('change', () => { if (c.matte) { c.matte.mode = msel.value; commit(); } });
  const hide = el('input', { type: 'checkbox', checked: mt.hide !== false });
  hide.addEventListener('change', () => { if (c.matte) { c.matte.hide = hide.checked; commit(); } });
  bodyEl.appendChild(sect(['Layer mask', el('span', { class: 'muted small' }, 'another layer cuts this one')],
    el('div', { class: 'prop wide' }, el('span', { class: 'plabel' }, 'Mask layer'), el('div', { class: 'ctl' }, lsel), el('span')),
    ...(c.matte ? [el('div', { class: 'prop wide' }, el('span', { class: 'plabel' }, 'Use'), el('div', { class: 'ctl' }, msel), el('span')),
      el('div', { class: 'prop wide' }, el('span', { class: 'plabel' }, 'Hide mask layer'), el('div', { class: 'ctl' }, hide), el('span'))] : []),
    el('div', { class: 'hint' }, 'Pick any layer on this timeline (text, a shape, a video…). Its shape, or its brightness, decides where this layer shows. Untick Hide to keep seeing the mask layer too.')));

  // shape masks
  const sz = layerSizes.get(c.id) || { w: state.project.width, h: state.project.height };
  const add = (type) => { const m = makeMask(type, [Math.round(sz.w * 0.6), Math.round(sz.h * 0.6)]); (c.masks = c.masks || []).push(m); openMasks.add(m.id); state.maskEdit = m.id; commit(); };
  const nameOf = (t) => (t === 'path' ? 'Pen' : (SHAPE_INFO[t] || {}).name || t);
  bodyEl.appendChild(el('div', { class: 'sect-title' }, 'Shape masks', el('span', { class: 'muted small' }, `${(c.masks || []).length} · top to bottom`)));
  const addPen = () => {
    const m = makePathMask([Math.round(sz.w), Math.round(sz.h)]); m.drawing = true;
    (c.masks = c.masks || []).push(m); openMasks.add(m.id); state.maskEdit = m.id; state.penMask = m.id;
    commit();
    toast('Click on the preview to place points. Click the first point (or double-click) to finish.', 'info', 6000);
  };
  bodyEl.appendChild(el('div', { class: 'chips', style: { marginBottom: '10px' } },
    el('button', { class: 'chip', title: 'Draw your own shape point by point on the preview (for cutting out characters)', onclick: addPen }, icon('plus', 12), 'Pen'),
    ...MASK_SHAPES.map((t) => el('button', { class: 'chip', onclick: () => add(t) }, icon('plus', 12), nameOf(t)))));
  if (!(c.masks || []).length) bodyEl.appendChild(el('div', { class: 'empty small' }, 'No shape masks. Add one above, then drag its centre or corner on the preview.'));
  (c.masks || []).forEach((m, i) => {
    const collapsed = !openMasks.has(m.id);
    const card = el('div', { class: `fx-card ${collapsed ? 'collapsed' : ''} ${state.maskEdit === m.id ? 'editing' : ''}` });
    const en = el('input', { type: 'checkbox', checked: m.on !== false, title: 'Enable' });
    en.addEventListener('click', (e) => e.stopPropagation());
    en.addEventListener('change', () => { m.on = en.checked; commit(); });
    const btn = (ic, title, fn) => el('button', { class: 'icon-btn', title, onclick: (e) => { e.stopPropagation(); fn(); } }, icon(ic, 14));
    const head = el('div', { class: 'fx-head', onclick: () => { if (openMasks.has(m.id)) openMasks.delete(m.id); else { openMasks.add(m.id); state.maskEdit = m.id; } build(true); requestRender(); } },
      icon(collapsed ? 'next' : 'down', 14), en, el('span', { class: 'fx-name' }, `Mask ${i + 1} · ${nameOf(m.type)}${m.invert ? ' · inverted' : ''}`),
      btn('up', 'Move up', () => { if (i > 0) { c.masks.splice(i - 1, 0, c.masks.splice(i, 1)[0]); commit(); } }),
      btn('down', 'Move down', () => { if (i < c.masks.length - 1) { c.masks.splice(i + 1, 0, c.masks.splice(i, 1)[0]); commit(); } }),
      btn('trash', 'Remove', () => { c.masks.splice(i, 1); commit(); }));
    const body = el('div', { class: 'fx-body' },
      ...(m.type === 'path' ? penRows(c, m) : [fieldSelect('Shape', m, 'type', MASK_SHAPES.map((t) => [t, nameOf(t)]))]),
      fieldSelect('Mode', m, 'mode', MASK_MODES),
      fieldBool('Invert', m, 'invert'),
      ...pairPropRow('Position', m.x, m.y, { min: -2000, max: 2000, step: 1, def: 0 }, c, 'maskPos'),
      ...pairPropRow('Size', m.w, m.h, { min: 1, max: 4000, step: 1, def: [sz.w, sz.h].map((v) => Math.round(v * (m.type === 'path' ? 1 : 0.6))) }, c, 'maskSize'),
      ...propRow('Rotation', m.rotation, { min: -360, max: 360, step: 0.1, def: 0 }, c),
      ...propRow('Feather', m.feather, { min: 0, max: 400, step: 0.5, def: 0 }, c),
      ...propRow('Expand', m.expand, { min: -500, max: 500, step: 1, def: 0 }, c),
      ...propRow('Opacity', m.opacity, { min: 0, max: 100, step: 1, clamp: true, def: 100 }, c));
    if (m.type === 'roundrect') body.appendChild(fieldNum('Corner radius', m, 'radius', 0, 1000, 1));
    if (m.type === 'star' || m.type === 'polygon') body.appendChild(fieldNum('Points', m, 'points', 3, 48, 1));
    if (m.type === 'star') body.appendChild(fieldNum('Inner radius', m, 'inner', 0.05, 0.95, 0.01));
    card.append(head, body);
    bodyEl.appendChild(card);
  });
  bodyEl.appendChild(el('div', { class: 'hint' }, 'Masks move with the layer. Add keeps what is inside, Subtract cuts it out, Intersect keeps only the overlap with the masks above. Feather softens the edge. Every value can be keyframed.'));
}

// Pen mask controls: draw more points, smooth or sharp corners, and keyframes for the whole path.
function penRows(c, m) {
  const lt = localTime(c);
  const n = Math.floor((evalProp(m.pts, lt) || []).length / 2);
  const drawing = state.penMask === m.id;
  const keyed = keyIndexAt(m.pts, lt) >= 0;
  const smooth = { v: m.smooth !== false };
  return [
    el('div', { class: 'field-row' },
      el('button', { class: `btn small ${drawing ? 'accent' : ''}`, title: drawing ? 'Stop adding points' : 'Click on the preview: on the outline to put a point there, elsewhere to add one at the end', onclick: () => { delete m.drawing; state.penMask = drawing ? null : m.id; state.maskEdit = m.id; commit(); } }, drawing ? 'Finish path' : 'Add points'),
      el('button', { class: `btn small ${keyed ? 'accent' : ''}`, title: 'Keyframe the path shape at the playhead (or remove the key here). Move points at other times to animate the cut-out.', onclick: () => { toggleKey(m.pts, lt); commit(); } }, icon('diamond', 13), keyed ? 'Path key here' : 'Key the path')),
    fieldBool('Smooth curve', smooth, 'v', () => { m.smooth = smooth.v; }),
    el('div', { class: 'hint' }, `${n} point${n === 1 ? '' : 's'}${n < 3 ? ' (place at least 3)' : ''}. Drag a point on the preview to move it, Alt+click to remove it, double-click the outline to add one there.${hasKeys(m.pts) ? ' Moving a point at another time adds a path key there.' : ''}`),
  ];
}

function renderAnimation(c) {
  const opts = Object.entries(ANIMS);
  const block = (which, a) => sect(which === 'in' ? 'In animation' : 'Out animation',
    fieldSelect('Type', a, 'type', opts),
    fieldNum('Duration (s)', a, 'dur', 0.05, Math.max(0.1, Math.min(5, c.duration)), 0.05));
  bodyEl.append(block('in', c.animIn), block('out', c.animOut));
  bodyEl.appendChild(el('div', { class: 'hint' }, 'For custom motion, use keyframes on the Basic tab and effect parameters. Easing per keyframe gives smooth "velocity" moves.'));
}

function renderSpeed(c) {
  const m = media(c.mediaId);
  const s = { speed: c.speed };
  const apply = () => {
    const ns = clamp(s.speed, 0.1, 10);
    const ratio = c.speed / ns;
    let nd = c.duration * ratio;
    if (m && m.duration && !remapped(c)) nd = Math.min(nd, (m.duration - c.in) / ns);
    c.keyScale = undefined;
    scaleKeys(c, ratio); // every keyframe (transform, effects, masks, camera, audio) keeps its place in the motion
    c.speed = ns;
    nd = Math.max(1 / state.project.fps, nd);
    if (c.kind === 'group') {
      retimeContents(c, ratio);
      const end = c.start + c.duration;
      const later = findClip(c.id).track.clips.filter((x) => x !== c && x.start >= end - 1e-6);
      const by = followShift(later.map((x) => x.start), end, c.start + nd);
      if (later.length) for (const x of later) x.start += by;
    }
    c.duration = nd;
  };
  const row = fieldNum('Speed (x)', s, 'speed', 0.1, 10, 0.05, apply);
  const isMedia = c.kind === 'video' || c.kind === 'audio';
  bodyEl.appendChild(sect('Speed', row,
    el('div', { class: 'chips' }, ...[0.25, 0.5, 1, 1.5, 2, 3, 5].map((v) => el('button', { class: `chip ${Math.abs(c.speed - v) < 1e-3 ? 'active' : ''}`, onclick: () => { s.speed = v; apply(); commit(); } }, `${v}x`))),
    el('div', { class: 'hint keep' }, `Duration ${fmtShort(c.duration)}`),
    el('div', { class: 'hint' }, 'While this tab is open, dragging an end of the layer on the timeline changes its speed to fit the new length instead of trimming it. Keyframes stretch with it.')));
  if (c.kind === 'video' && m) bodyEl.appendChild(remapSection(c, m));
  if (c.kind === 'video' && m) bodyEl.appendChild(rampSection(c));
  if (c.kind === 'audio' || (m && m.hasAudio)) {
    c.audioFx = { ...AFX_DEFAULTS, ...(c.audioFx || {}) };
    bodyEl.appendChild(sect('Audio pitch', fieldBool('Pitch follows speed', c.audioFx, 'followSpeed'),
      el('div', { class: 'hint' }, 'On: faster sounds higher, slower sounds lower. Off: the original pitch is kept. More pitch and audio effects are on the Audio tab.')));
  }
  if (c.kind === 'video' && m) bodyEl.appendChild(smoothSection(c, m));
}

// Speed ramp tiles: each writes time-remap keyframes in that shape (still editable afterwards).
function rampSection(c) {
  const grid = el('div', { class: 'ramp-grid' });
  for (const R of SPEED_RAMPS) {
    const pts = []; for (let i = 0; i <= 24; i++) { const u = i / 24; pts.push(`${(u * 60).toFixed(1)},${(22 - Math.min(20, R.r(u) * 7)).toFixed(1)}`); }
    const svg = `<svg viewBox="0 0 60 24" class="ramp-svg"><polyline points="${pts.join(' ')}" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>`;
    const b = el('button', { class: 'btn small ramp-tile', title: `${R.hint}. Replaces this clip's time remapping.`, onclick: () => { if (applySpeedRamp(c, R.id)) { commit(); toast(`${R.name} speed ramp added. Fine-tune it in the remap curve (G).`, 'ok'); } } });
    b.innerHTML = svg; b.append(el('span', {}, R.name));
    grid.appendChild(b);
  }
  return sect('Speed ramps', grid, el('div', { class: 'hint' }, 'The line shows the speed through the clip. The clip keeps its length and the same part of the video. Clip sound is off while remapped.'));
}
// Time remapping: keyframes that pin which moment of the video plays when. Between two keyframes the video runs
// along the curve you give that stretch in the graph editor, like any other keyframed value: ease in and out for a
// speed ramp, hold for a freeze, a lower value for reverse.
function remapSection(c, m) {
  const lt = () => localTime(c);
  const fps = state.project.fps || 30;
  if (!remapped(c)) {
    return sect('Time remapping',
      el('div', { class: 'hint' }, 'Pin moments of the video to moments on the timeline with keyframes, then shape the speed between them in the graph editor, like any other keyframe.'),
      el('div', { class: 'field-row' }, el('button', { class: 'btn accent', onclick: () => {
        const a = srcTime(c, 0); const b = srcTime(c, c.duration);
        c.remap = prop(a);
        setKey(c.remap, 0, a, 'linear'); setKey(c.remap, c.duration, b, 'linear');
        commit();
      } }, icon('graph', 15), 'Start time remapping')));
  }
  const freeze = () => {
    // insert a still: hold the current frame for half a second, pushing the rest of the clip later
    const t = lt(); const v = srcTime(c, t); const d = 0.5;
    const R = c.remap;
    const owner = R.k.filter((k) => k.t <= t + 1e-6).pop() || R.k[0]; // the stretch the playhead is in keeps its curve after the still
    const curve = JSON.parse(JSON.stringify({ e: owner.e || 'linear', b: owner.b, p: owner.p, pts: owner.pts, from: owner.from }));
    forEachProp(c, (p) => { if (hasKeys(p)) p.k.forEach((k) => { if (k.t > t + 1e-6) k.t += d; }); });
    setKey(R, t, v); setKey(R, t + d, v);
    const a = R.k[keyIndexAt(R, t)]; a.e = 'hold';
    const b = R.k[keyIndexAt(R, t + d)]; for (const key of [a, b]) for (const x of ['b', 'p', 'pts', 'from']) delete key[x];
    Object.assign(b, curve);
    c.duration += d;
    commit();
  };
  const [lo, hi] = srcRange(c);
  return sect(['Time remapping', el('span', { class: 'muted small' }, `${c.remap.k.length} keyframes`)],
    ...propRow('Video time (s)', c.remap, { min: 0, max: Math.max(0.1, m.duration || hi), step: 1 / fps }, c),
    el('div', { class: 'field-row' },
      el('button', { class: 'btn accent small', title: 'Open the graph editor on the stretch under the playhead', onclick: async () => (await import('./grapheditor.js')).openGraphFor(c, c.remap) }, icon('graph', 14), 'Edit curve'),
      el('button', { class: 'btn small', title: 'Hold the frame under the playhead for half a second', onclick: freeze }, 'Freeze frame'),
      el('button', { class: 'btn ghost small', title: 'Back to normal playback at the Speed above', onclick: () => {
        c.in = Math.max(0, srcTime(c, 0)); c.remap.k = []; commit();
      } }, 'Remove remapping')),
    el('div', { class: 'hint' }, `Move the playhead and change Video time (or click ◆) to pin that frame there. Between two keyframes the video moves along that stretch's curve in the graph editor (G): ease in or out for a speed ramp, Hold for a freeze, a lower value later for reverse. This clip uses ${fmtShort(lo)} to ${fmtShort(hi)} of the video.`),
    el('div', { class: 'hint warn' }, 'Clip sound is off while remapped.'));
}

// Smooth slow-mo: render in-between frames for this clip so slowed footage stays fluid.
function smoothSection(c, m) {
  const st = smoothState(c);
  const on = !!(c.smooth && c.smooth.on);
  const engine = (c.smooth && c.smooth.engine) || toolPrefs.slowEngine || 'mci';
  const cb = el('input', { type: 'checkbox', checked: on });
  const status = el('div', { class: `hint ${on && !st.ok ? 'warn' : ''}` }, on ? st.text : `Source is ${(m.fps || 0).toFixed(2)} fps. At ${+c.speed.toFixed(2)}x it shows ${((m.fps || 30) * c.speed).toFixed(1)} new frames per second; the project runs at ${state.project.fps}.`);
  const bar = el('div');
  const prog = el('div', { class: 'progress hidden' }, bar);
  let eng = engine;
  const picker = enginePicker('interpolate', engine, (v) => { eng = v; toolPrefs.slowEngine = v; saveToolPrefs(); });
  const go = async () => {
    renderBtn.disabled = true; prog.classList.remove('hidden');
    try {
      await renderSmooth(c, eng, (p) => { bar.style.width = `${((p.pct || 0) * 100).toFixed(1)}%`; status.textContent = `${p.phase} · ${Math.round((p.pct || 0) * 100)}%`; });
      toast('Smooth slow-mo ready', 'ok');
    } catch (e) {
      toast(`Smooth slow-mo failed: ${String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '').slice(0, 300)}`, 'error', 8000);
      build(true);
    }
  };
  const renderBtn = el('button', { class: 'btn accent small', onclick: go }, icon('wave', 14), c.smooth && c.smooth.file ? 'Render again' : 'Render');
  cb.addEventListener('change', () => {
    c.smooth = { ...(c.smooth || {}), on: cb.checked, engine: eng };
    commit();
    if (cb.checked && !smoothState(c).ok) go();
  });
  return sect(['Smooth slow-mo', el('span', { class: 'muted small' }, 'frame interpolation')],
    el('div', { class: 'prop wide' }, el('span', { class: 'plabel' }, 'Smooth slow-mo'), el('div', { class: 'ctl' }, cb), el('span')),
    el('div', { class: 'prop wide' }, el('span', { class: 'plabel' }, 'Engine'), picker, el('span')),
    el('div', { class: 'field-row' }, renderBtn), prog, status,
    el('div', { class: 'hint' }, 'Creates the missing in-between frames for the part of the clip you use, so slowed-down footage plays smoothly in the preview and the export.'));
}

function renderAudio(c) {
  const m = media(c.mediaId);
  bodyEl.appendChild(sect('Audio',
    ...propRow('Volume (%)', ensureProp(c, 'volume', 1), { min: 0, max: 200, step: 1, mul: 100, clamp: true, def: 100 }, c),
    fieldNum('Fade in (s)', c, 'fadeIn', 0, Math.min(10, c.duration), 0.05),
    fieldNum('Fade out (s)', c, 'fadeOut', 0, Math.min(10, c.duration), 0.05),
    fieldBool('Mute', c, 'muted')));
  if (m && (c.kind === 'audio' || m.hasAudio)) bodyEl.appendChild(beatSection(c, m));
  if (c.kind === 'audio' || (m && m.hasAudio)) audioFxSections(c);
  if (c.kind === 'video' && m && m.hasAudio) {
    bodyEl.appendChild(el('button', { class: 'btn', onclick: () => {
      const a = makeClip('audio', { name: `${c.name} (audio)`, mediaId: c.mediaId, start: c.start, duration: c.duration, in: c.in });
      a.speed = c.speed; a.volume = JSON.parse(JSON.stringify(c.volume)); a.fadeIn = c.fadeIn; a.fadeOut = c.fadeOut;
      if (c.audioFx) a.audioFx = JSON.parse(JSON.stringify(c.audioFx));
      c.muted = true;
      placeClip(a); select(a.id); commit();
    } }, icon('audio', 15), 'Extract audio to its own track'));
  }
  if (c.kind === 'video' && m && !m.hasAudio) bodyEl.appendChild(el('div', { class: 'hint keep' }, 'This video has no audio stream.'));
}

// Beats: found once per media file (stored on the media, in source seconds) and drawn on every clip that uses it.
const beatJobs = new Map();
function beatSection(c, m) {
  const bt = m.beats;
  const busy = beatJobs.has(m.id);
  const bar = el('div');
  const prog = el('div', { class: `progress ${busy ? '' : 'hidden'}` }, bar);
  const marks = bt ? beatMarks(c, bt) : [];
  const status = el('div', { class: 'hint keep' }, busy ? 'Listening for beats…'
    : bt ? (bt.times.length ? `${bt.bpm} BPM. ${marks.length} beats in this clip, ${marks.filter((x) => x.down).length} of them start a bar (bars of ${bt.perBar}).` : 'No steady beat was found in this audio.')
      : 'Finds the beats of the song and marks them on the clip. The first beat of each bar (usually every 4th) gets a bigger mark.');
  // detector: the Beat This! model once downloaded, else the built-in analysis
  const st = beatModelInfo;
  if (!st) window.api.beatModelStatus().then((s) => { beatModelInfo = s; build(true); }).catch(() => {});
  const haveModel = !!(st && st.installed && st.runtime);
  let engine = localStorage.getItem('mixtape.beatEngine') || 'model';
  const engSel = el('select', {},
    el('option', { value: 'model' }, `Beat This! AI${st && !st.installed ? ` (download ${st.sizeMB} MB)` : ''}`),
    el('option', { value: 'builtin' }, 'Built-in (no download)'));
  engSel.value = engine;
  engSel.addEventListener('change', () => { engine = engSel.value; localStorage.setItem('mixtape.beatEngine', engine); build(true); });
  const needDownload = engine === 'model' && st && !st.installed;
  const dl = el('button', { class: 'btn small', onclick: async () => {
    dl.disabled = true; prog.classList.remove('hidden'); status.textContent = 'Downloading the beat model…';
    const off = window.api.onEngineProgress((name, p) => { if (name === 'beats-model') { bar.style.width = `${((p.pct || 0) * 100).toFixed(0)}%`; status.textContent = `Downloading the beat model… ${Math.round((p.pct || 0) * 100)}%`; } });
    try { await window.api.beatModelInstall(); beatModelInfo = null; toast('Beat model ready', 'ok'); }
    catch (e) { toast(`Download failed: ${String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')}`, 'error', 8000); }
    finally { off(); build(true); }
  } }, icon('download', 14), `Download (${st ? st.sizeMB : 10.5} MB)`);

  const go = async () => {
    if (beatJobs.has(m.id)) return;
    detect.disabled = true; prog.classList.remove('hidden'); status.textContent = 'Decoding the audio…';
    const useModel = engine === 'model' && haveModel;
    const job = (async () => {
      const url = mediaUrl(m.proxy || m.path);
      const pct = (p) => { bar.style.width = `${(p * 100).toFixed(0)}%`; };
      if (!useModel) {
        const x = await decodeMono(url);
        status.textContent = 'Listening for beats…';
        return analyzeBeats(x, pct);
      }
      const x = await decodeMono(url, MEL.sr);
      status.textContent = 'Listening for beats (AI)…';
      const { spect, frames } = await melSpect(x, (p) => pct(p * 0.6));
      const out = await window.api.beatModelRun(spect, frames);
      const ai = beatsFromLogits(out.beat, out.downbeat);
      if (localStorage.getItem('mixtape.beatCheck') === '0') { pct(1); return ai; }
      // cross-check with the steady built-in finder: if the AI grid has off-beats or half/double tempo, use the steady one
      status.textContent = 'Checking the AI against the steady beat…';
      const steady = await analyzeBeats(await decodeMono(url), (p) => pct(0.6 + p * 0.4));
      const best = chooseBeats(ai, steady);
      if (best === steady) steady.aiFallback = true;
      return best;
    })();
    beatJobs.set(m.id, job);
    try {
      const r = await job;
      m.beats = r; commit();
      if (r.aiFallback) { delete r.aiFallback; toast(`The AI's beat didn't fit the song, so the steady beat finder was used: ${r.times.length} beats at ${r.bpm} BPM. Untick "Check the AI" to keep the AI's beats.`, 'warn', 9000); }
      else toast(r.times.length ? `Found ${r.times.length} beats at ${r.bpm} BPM` : 'No steady beat found in this audio', r.times.length ? 'ok' : undefined);
    } catch (e) {
      toast(`Beat detection failed: ${String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '').slice(0, 300)}`, 'error', 8000);
    } finally { beatJobs.delete(m.id); build(true); }
  };
  const detect = el('button', { class: 'btn accent small', disabled: busy || needDownload || (engine === 'model' && !st), onclick: go }, icon('wave', 14), bt && bt.times.length ? 'Detect again' : 'Detect beats');
  const edit = (fn) => () => { const b = m.beats || (m.beats = emptyBeats()); fn(b); if (!b.times.length) delete m.beats; commit(); build(true); };
  const has = !!(bt && bt.times.length);
  const btn = (label, title, fn, dis = false) => el('button', { class: 'btn small', title, disabled: dis, onclick: fn }, label);
  const rows = [
    el('div', { class: 'prop wide' }, el('span', { class: 'plabel' }, 'Detector'), engSel, el('span')),
    ...(engine === 'model' ? [(() => {
      const cb = el('input', { type: 'checkbox', checked: localStorage.getItem('mixtape.beatCheck') !== '0' });
      cb.addEventListener('change', () => localStorage.setItem('mixtape.beatCheck', cb.checked ? '1' : '0'));
      return el('label', { class: 'check', title: 'Also run the built-in finder. If the AI marks off-beats or half or double the tempo, the steady built-in beats are used instead.' }, cb, 'Check the AI against the steady beat');
    })()] : []),
    el('div', { class: 'field-row' }, ...(needDownload ? [dl] : []), detect), prog, status];
  if (st && st.installed && !st.runtime) rows.push(el('div', { class: 'hint warn' }, `The AI runtime did not load (${st.runtimeError}). Use the built-in detector.`));
  rows.push(
    el('div', { class: 'sub-title' }, 'Mark by hand'),
    el('div', { class: 'field-row' },
      btn('Beat at playhead (B)', 'Add a beat at the playhead, or remove the one there. While playing, press B on each beat to tap along.', () => markBeat({ c })),
      btn('Bar start (Shift+B)', 'The beat nearest the playhead starts a bar', () => markBeat({ c, bar: true }), !has)),
    el('div', { class: 'hint' }, 'Tap B along while the song plays (8 or more taps keep a long song in step), then Fill to repeat that tempo over the whole song. Alt+click on the clip adds or removes a beat at that spot.'));
  if (has) {
    const per = el('div', { class: 'seg' }, ...[3, 4].map((v) => el('button', { class: (bt.perBar || 4) === v ? 'active' : '', onclick: edit((b) => setPerBar(b, v)) }, `${v} beats`)));
    rows.splice(rows.indexOf(status) + 1, 0, el('div', { class: 'field-row' }, el('button', { class: 'btn accent small', title: 'Make layers grow, shake, tilt or flash on the beats', disabled: !marks.length, onclick: () => openBeatLink(c) }, icon('wave', 14), 'Beat Link')));
    rows.push(
      el('div', { class: 'field-row' },
        btn('Half tempo', 'Keep every other beat: for when the in-between notes were marked too', edit(halfTempo), bt.times.length < 3),
        btn('Double tempo', 'Add a beat halfway between each pair', edit(doubleTempo)),
        btn('Fill', 'Repeat the tempo of the marked beats over the whole song (replaces the marks with a steady grid)', edit((b) => { if (!fillGrid(b, m.duration || 0)) toast('Mark at least two beats first', 'warn'); }), bt.times.length < 2)),
      el('div', { class: 'prop wide' }, el('span', { class: 'plabel' }, 'Bar length'), per, el('span')),
      el('div', { class: 'field-row' },
        btn('◂ Bar start', 'Move every bar mark one beat earlier', edit((b) => shiftBars(b, -1))),
        btn('Bar start ▸', 'Move every bar mark one beat later', edit((b) => shiftBars(b, 1))),
        btn('Clear', 'Remove all beat marks from this file', () => { delete m.beats; commit(); build(true); })),
      el('div', { class: 'hint' }, 'If the big marks sit on the wrong beat, move the bar start. With snapping on, layers and the playhead snap to the beats.'));
  }
  const src = has ? ({ model: 'AI', builtin: 'built-in', manual: 'by hand' }[bt.source] || 'built-in') + (bt.edited ? ', edited' : '') : '';
  return sect(['Beats', el('span', { class: 'muted small' }, has ? `${bt.bpm} BPM · ${src}` : 'auto')], ...rows);
}
let beatModelInfo = null;

// Which graphics card draws the preview and export (filled in when the answer arrives).
let gpuText = null;
function gpuLine() {
  const d = el('div', { class: 'hint keep gpu-line' }, gpuText || 'Graphics card: checking…');
  if (!gpuText) window.api.gpuInfo().then((list) => {
    const act = list.find((g) => g.active) || list[0];
    gpuText = act ? `Graphics card in use: ${act.vendorName}${act.name ? ` ${act.name}` : ''}${list.length > 1 ? ` (${list.length} cards found; MixTape asks Windows for the fastest)` : ''}.` : 'Graphics card: unknown.';
    d.textContent = gpuText;
  });
  return d;
}

// Audio effects: heard live while the preview plays, and built into the export with ffmpeg.
function audioFxSections(c) {
  c.audioFx = { ...AFX_DEFAULTS, ...(c.audioFx || {}) };
  const fx = c.audioFx;
  // Controls in AFX_KEYED take keyframes (◆); the others shape the effect and stay fixed over the clip.
  const num = (k) => {
    const [label, min, max, step, unit] = AFX_PARAMS[k];
    const name = unit && unit !== 'L / R' ? `${label} (${unit})` : label;
    return AFX_KEYED.includes(k) ? propRow(name, ensureProp(fx, k, AFX_DEFAULTS[k]), { min, max, step, def: AFX_DEFAULTS[k] }, c) : [fieldNum(name, fx, k, min, max, step)];
  };
  const presetChips = el('div', { class: 'chips' },
    ...AFX_PRESETS.map(([name, vals]) => el('button', { class: 'chip', title: Object.entries(vals).map(([k, v]) => `${(AFX_PARAMS[k] || [k])[0]} ${v}`).join(', '), onclick: () => { c.audioFx = { ...AFX_DEFAULTS, followSpeed: fx.followSpeed, ...vals }; commit(); build(true); } }, name)),
    el('button', { class: 'chip', title: 'Turn every audio effect off', onclick: () => { c.audioFx = { ...AFX_DEFAULTS, followSpeed: fx.followSpeed }; commit(); build(true); } }, 'Reset'));
  bodyEl.append(
    sect(['Voice and effects', el('span', { class: 'muted small' }, afxActive(c) ? 'on' : 'off')], presetChips,
      el('div', { class: 'hint' }, 'Presets set the controls below. Press play to hear changes as you make them.')),
    sect('Pitch and speed', ...num('pitch'),
      fieldBool('Pitch follows speed', fx, 'followSpeed'),
      el('div', { class: 'hint' }, `Speed is ${+(c.speed || 1).toFixed(3)}x (Speed tab). With "Pitch follows speed" on, faster sounds higher and slower sounds lower, like a record. Off keeps the original pitch.`)),
    sect('Equalizer', ...num('bass'), ...num('mid'), ...num('treble'), ...num('lowCut'), ...num('highCut')),
    sect('Space', ...num('reverb'), ...num('room'), ...num('echo'), ...num('echoDelay'), ...num('echoFeedback')),
    sect('Character', ...num('drive'), fieldBool('Compressor', fx, 'compress'), fieldBool('Noise reduction', fx, 'denoise'),
      el('div', { class: 'hint' }, 'The compressor evens out loud and quiet parts. Noise reduction is heard in the export only.')),
    sect('Stereo', ...num('balance'), ...num('pan8d'), ...num('pan8dRate'),
      el('div', { class: 'hint' }, '8D pan moves the sound around your head. Best with headphones.')),
    el('div', { class: 'hint' }, 'Controls with ◆ take keyframes: volume, pitch, the equalizer, reverb amount and balance. Their graphs open in the graph editor like any other.'));
}

function renderText(c) {
  const t = c.text;
  const ta = el('textarea', { value: t.content, rows: 3, id: 'insp-text' });
  ta.value = t.content;
  ta.addEventListener('input', () => { t.content = ta.value; c.name = ta.value.split('\n')[0].slice(0, 24) || 'Text'; requestRender(); });
  ta.addEventListener('change', () => commit());
  ta.addEventListener('keydown', (e) => e.stopPropagation());
  // your own fonts first (added by dropping font files on MixTape), then the system's
  const mine = customFonts();
  const fontSel = fieldSelect('Font', t, 'font', [...mine.map((f) => [f, `★ ${f}`]), ...fonts.filter((f) => !mine.includes(f)).map((f) => [f, f])]);
  fontSel.querySelectorAll('option').forEach((o) => { o.style.fontFamily = `"${o.value}"`; });
  fontSel.lastChild.replaceWith(el('button', { class: 'icon-btn kf', title: 'Add font files (.ttf, .otf, .woff). You can also drop them anywhere on MixTape.', onclick: async () => { const n = await pickFontFiles(); if (n.length) { t.font = n[0]; commit(); } } }, icon('plus', 14)));
  const alignSeg = el('div', { class: 'seg' }, ...['left', 'center', 'right'].map((a) => el('button', { class: t.align === a ? 'active' : '', onclick: () => { t.align = a; commit(); } }, a[0].toUpperCase() + a.slice(1))));
  bodyEl.append(
    sect('Text', ta),
    sect('Style', fontSel, fieldNum('Size', t, 'size', 8, 600, 1), fieldColor('Color', t, 'color'),
      fieldBool('Bold', t, 'bold'), fieldBool('Italic', t, 'italic'),
      el('div', { class: 'prop wide' }, el('span', { class: 'plabel' }, 'Align'), alignSeg, el('span')),
      fieldNum('Letter spacing', t, 'letterSpacing', -20, 100, 0.5), fieldNum('Line height', t, 'lineHeight', 0.6, 3, 0.05)),
    sect('Stroke', fieldNum('Width', t, 'strokeWidth', 0, 40, 0.5), fieldColor('Color', t, 'strokeColor')),
    sect('Shadow', fieldBool('Enabled', t, 'shadow'), fieldColor('Color', t, 'shadowColor'), fieldNum('Blur', t, 'shadowBlur', 0, 80, 1), fieldNum('Offset X', t, 'shadowX', -100, 100, 1), fieldNum('Offset Y', t, 'shadowY', -100, 100, 1)),
    sect('Background', fieldBool('Enabled', t, 'bg'), fieldColor('Color', t, 'bgColor'), fieldNum('Opacity', t, 'bgOpacity', 0, 1, 0.01), fieldNum('Padding', t, 'bgPadding', 0, 120, 1), fieldNum('Corner radius', t, 'bgRadius', 0, 120, 1)),
  );
}

function renderShape(c) {
  const s = c.shape;
  const info = SHAPE_INFO[s.type] || {};
  const extra = [];
  if (info.radius) extra.push(fieldNum('Corner radius', s, 'radius', 0, 500, 1));
  if (info.points) extra.push(fieldNum(s.type === 'wave' || s.type === 'zigzag' ? 'Waves' : s.type === 'spiral' ? 'Turns' : 'Points', s, 'points', 1, 48, 1));
  if (info.inner) extra.push(fieldNum(info.inner, s, 'inner', 0.02, 0.98, 0.01));
  bodyEl.append(
    sect('Shape', fieldSelect('Type', s, 'type', SHAPE_LIST.map((x) => [x.type, x.name]), () => { Object.assign(s, SHAPE_DEFAULTS[s.type] || {}); c.name = (SHAPE_INFO[s.type] || {}).name || c.name; }),
      fieldNum('Width', s, 'w', 2, 4000, 1), fieldNum('Height', s, 'h', 2, 4000, 1), ...extra),
    sect('Fill', fieldBool('Fill', s, 'fillOn'), fieldColor('Color', s, 'fill')),
    sect('Stroke', fieldNum('Width', s, 'strokeWidth', 0, 100, 0.5), fieldColor('Color', s, 'stroke')),
  );
}

// Preferences rows for the all-keyframe preview copies: size (or off), cache cap, cache size + clear.
function previewCopyRows() {
  const pc = { v: scrubPref() };
  const cap = { v: 5 };
  const used = el('span', { class: 'muted small mono' }, '…');
  const say = (i) => { used.textContent = `${(i.bytes / 1073741824).toFixed(2)} GB in ${i.files} cop${i.files === 1 ? 'y' : 'ies'}`; };
  const capSel = fieldSelect('Cache limit', cap, 'v', [1, 2, 5, 10, 20, 50].map((g) => [g, `${g} GB`]), async () => { await window.api.setScrubCacheCap(Number(cap.v)); say(await window.api.scrubCacheInfo()); });
  window.api.scrubCacheInfo().then((i) => {
    cap.v = i.capGB; const s = capSel.querySelector('select'); if (s) s.value = String(i.capGB);
    say(i);
  }).catch(() => { used.textContent = ''; });
  const clear = el('button', { class: 'btn small', onclick: async () => { used.textContent = 'Clearing…'; say(await clearScrubCopies()); toast('Preview copies cleared', 'ok'); } }, 'Clear cache');
  return [
    fieldSelect('Make copies at', pc, 'v', [['720', '720p (fastest)'], ['1080', '1080p (sharper)'], ['off', 'Off (use the originals)']], () => setScrubPref(pc.v)),
    el('div', { class: 'hint' }, 'Smoother scrubbing for some videos. Export uses the originals.'),
    capSel,
    el('div', { class: 'field-row' }, used, clear),
  ];
}

function renderDetails() {
  const P = state.project;
  const fpsList = [...FPS_LIST];
  if (!fpsList.some((f) => Math.abs(f - P.fps) < 0.002)) fpsList.push(P.fps); else if (!fpsList.includes(P.fps)) fpsList[fpsList.findIndex((f) => Math.abs(f - P.fps) < 0.002)] = P.fps;
  if (!fpsList.includes(P.fps)) fpsList.push(P.fps); // a project made from a clip keeps the clip's rate (29.97 etc.)
  const fpsOpts = fpsList.sort((a, b) => a - b).map((f) => [f, `${+f.toFixed(3)} fps`]);
  const aspect = { a: P.aspect || '16:9' };
  const aspectOpts = Object.keys(ASPECTS).map((k) => [k, k]);
  if (aspect.a === 'custom') aspectOpts.push(['custom', `Clip size (${P.width}×${P.height})`]);
  const sens = { v: String(sliderPrefs.sens) };
  const rip = { v: rippleOn() }; const ret = { v: returnOnStop() };
  const changeAspect = () => {
    if (aspect.a === 'custom') return;
    const [w, h] = dimsForAspect(aspect.a);
    P.aspect = aspect.a; P.width = w; P.height = h;
    walkClips((c) => { if ((c.kind === 'video' || c.kind === 'image') && media(c.mediaId)) c.fit = fitFor(media(c.mediaId), c.fitMode); });
    layoutCanvas();
  };
  bodyEl.append(
    sect('Project details',
      el('div', { class: 'kv' },
        el('span', { class: 'k' }, 'Name'), el('span', { class: 'v' }, P.name),
        el('span', { class: 'k' }, 'Saved to'), state.filePath
          ? el('a', { class: 'v link', title: `${state.filePath}\n(click to show in its folder)`, onclick: () => window.api.reveal(state.filePath) }, state.filePath.split(/[\\/]/).pop())
          : el('span', { class: 'v' }, '—'),
        el('span', { class: 'k' }, 'Canvas'), el('span', { class: 'v' }, `${P.width} × ${P.height}`),
        el('span', { class: 'k' }, 'Media'), el('span', { class: 'v' }, ((n) => `${n} ${n === 1 ? 'item' : 'items'}`)(P.media.filter((m) => !isGenerated(m)).length)))),
    sect('Canvas',
      fieldSelect('Aspect ratio', aspect, 'a', aspectOpts, changeAspect),
      fieldSelect('Frame rate', P, 'fps', fpsOpts),
      el('div', { class: 'prop wide' }, el('span', { class: 'plabel' }, 'Background'),
        bgPicker(P.bg, (v, final) => { P.bg = v; requestRender(); if (final) commit(); }), el('span')),
      el('div', { class: 'field-row' },
        el('button', { class: 'btn small', disabled: P.bg === defaultBg(), title: 'New projects start with this background', onclick: (e) => { setDefaultBg(P.bg); e.currentTarget.disabled = true; toast(`New projects will use ${bgName(P.bg)}`, 'ok'); } }, 'Use for new projects')),
      isTransparentBg(P.bg) ? el('div', { class: 'hint warn' }, 'Export as MOV (ProRes 4444) or WebM (VP9) to keep transparency.') : null),
    sect('Appearance',
      ...Object.entries(APPEARANCE).map(([axis, { label, items }]) => {
        const choice = { value: appearancePref(axis) };
        return fieldSelect(label, choice, 'value', Object.entries(items), () => setAppearance(axis, choice.value), { projectEdit: false });
      }),
      el('div', { class: 'field-row' }, el('button', { class: 'btn small', title: 'Every app setting: appearance, shortcuts, plugins, updates (Ctrl+,)', onclick: () => import('./settings.js').then((m) => m.openSettings()) }, 'All settings…'))),
    sect('Preview copies', ...previewCopyRows()),
    sect('Editor',
      fieldSelect('Slider speed', sens, 'v', SLIDER_SENS, () => { sliderPrefs.sens = Number(sens.v); }),
      ((d) => fieldSelect('Ruler direction', d, 'v', [['dial', 'Drag left to raise (like a dial, Alight Motion)'], ['push', 'Drag right to raise (like the value boxes)']], () => { sliderPrefs.dir = d.v; }))({ v: sliderPrefs.dir }),
      ((g) => fieldSelect('Grouping a layer with an outside parent', g, 'v', [['bake', 'Copy its motion into the group'], ['bring', 'Move the parent into the group']], () => localStorage.setItem('mixtape.groupParents', g.v)))({ v: localStorage.getItem('mixtape.groupParents') || 'bake' }),
      ((t) => fieldSelect('Selecting another layer', t, 'v', [['last', 'Keep the inspector tab you used last'], ['basic', 'Open Basic for a different kind of layer']], () => localStorage.setItem('mixtape.inspTab', t.v)))({ v: localStorage.getItem('mixtape.inspTab') || 'last' }),      fieldSelect('Picture length', mediaPrefs, 'picLen', [['bar', 'Until the next bar start'], ['beat', 'Until the next beat'], ['5', '5 seconds']], saveMediaPrefs),
      fieldSelect('New pictures', mediaPrefs, 'fitImage', [['fit', 'Fit inside the canvas'], ['fill', 'Fill the canvas']], saveMediaPrefs),
      fieldSelect('New videos', mediaPrefs, 'fitVideo', [['fit', 'Fit inside the canvas'], ['fill', 'Fill the canvas']], saveMediaPrefs),      fieldBool('Ripple edits', rip, 'v', () => setRipple(rip.v)),      fieldBool('Pause returns to start', ret, 'v', () => setReturnOnStop(ret.v)),      ((em) => fieldSelect('Scrub past the edge', em, 'v', [['jump', 'Jump 75% of the view'], ['smooth', 'Scroll smoothly']], () => setEdgeMode(em.v)))({ v: edgeMode() }),      gpuLine()),
    sect('Session log', fieldBool('Record session log', { v: sessionLogOn() }, 'v', async () => { await setSessionLog(!sessionLogOn()); build(true); }),
      el('div', { class: 'hint' }, 'Logs clicks and shortcuts, never typing. Stays on this computer.'),
      el('div', { class: 'field-row' }, el('button', { class: 'btn small', onclick: () => openSessionLogs() }, 'Open session logs folder'))),
    sect('Keyboard shortcuts', el('div', { class: 'field-row' }, el('button', { class: 'btn small', onclick: () => openShortcuts(() => build(true)) }, 'Show and change shortcuts…'))),
  );
}
