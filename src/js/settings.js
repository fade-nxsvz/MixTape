// Settings: every app-wide setting on one page, opened from the gear on the home screen, the editor's top bar or
// menu, or Ctrl+comma. Project settings (canvas, frame rate) stay in the editor's Details tab.
import { el, icon, toast } from './util.js';
import { state, emit, ASPECTS, saveProject } from './state.js';
import { APPEARANCE, appearancePref, setAppearance, glowPref, setGlow, themePref, setThemePref, SIZES, sizePref, setSizePref } from './theme.js';
import { rippleOn, setRipple, returnOnStop, setReturnOnStop, anchorAlt, setAnchorAlt, centerSnap, setCenterSnap, edgeMode, setEdgeMode } from './editprefs.js';
import { sliderPrefs, SLIDER_SENS } from './slider.js';
import { railNames } from './layout.js';
import { mediaPrefs, saveMediaPrefs, scrubPref, setScrubPref } from './media.js';
import { bgPicker, defaultBg, setDefaultBg, isTransparentBg } from './bgpick.js';
import { shortcutsEditor } from './shortcuts.js';
import { importPack, openPresetExport } from './packs.js';
import { sessionLogOn, setSessionLog, openSessionLogs } from './sessionlog.js';
import { checkForUpdates } from './updates.js';

let open = null; // the page while it is showing

// ---------- small builders ----------
const row = (label, hint, ...controls) => el('div', { class: 'set-row' },
  el('div', { class: 'set-label' }, el('div', {}, label), hint ? el('div', { class: 'muted small' }, hint) : null),
  el('div', { class: 'set-ctl' }, ...controls));
function select(options, value, onChange) {
  const s = el('select', {}, ...options.map(([v, label]) => el('option', { value: String(v) }, label)));
  s.value = String(value);
  s.onchange = () => onChange(s.value);
  return s;
}
function toggle(value, onChange) {
  const c = el('input', { type: 'checkbox' });
  c.checked = !!value;
  c.onchange = () => onChange(c.checked);
  return c;
}
const btn = (label, run, cls = '') => el('button', { class: `btn ${cls}`, onclick: run }, label);
const section = (id, title, ...kids) => el('section', { class: 'set-sect', id: `set-${id}`, 'data-id': id }, el('h2', {}, title), ...kids);

// A yes / no question shown over the page.
function ask(title, body, okLabel) {
  return new Promise((resolve) => {
    const done = (v) => { window.removeEventListener('keydown', onKey, true); back.remove(); resolve(v); };
    const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(false); } };
    const modal = el('div', { class: 'modal small' },
      el('div', { class: 'modal-head' }, title, el('button', { class: 'icon-btn', onclick: () => done(false) }, icon('x', 16))),
      el('div', { class: 'modal-body' }, ...body),
      el('div', { class: 'modal-foot' }, btn('Cancel', () => done(false)), btn(okLabel, () => done(true), 'primary')));
    const back = el('div', { class: 'modal-back' }, modal);
    back.addEventListener('pointerdown', (e) => { if (e.target === back) done(false); });
    window.addEventListener('keydown', onKey, true);
    document.getElementById('modal-root').appendChild(back);
  });
}

const layoutNotes = {
  rewind: 'Timeline above the picture', mirror: 'Inspector on the left', vault: 'Full-height media bin',
  splice: 'Full-width timeline', folio: 'Labelled side rail', studio: 'Icon rail and tape list',
  compact: 'Smaller rows and controls', cassette: 'New tapes on the right', ink: 'Open rows and fine lines',
  soft: 'Rounded picture cards', cobalt: 'Wide rail and quiet controls', capcut: 'Separated panel cards',
  aftereffects: 'Narrow seams and layer bars', resolve: 'Compact panels and picture cards',
};

function sample(axis, id) {
  const attrs = { 'aria-hidden': 'true' };
  if (axis === 'look') return el('span', { ...attrs, class: 'workspace-map', 'data-map': id },
    ...['tools', 'media', 'monitor', 'details', 'tracks'].map(part => el('span', { class: 'map-' + part })));
  if (axis === 'palette') return el('span', { ...attrs, class: 'surface', 'data-palette': id },
    el('span', {}, 'Tape'), el('span', {}, '01'), el('span', {}, '02'));
  if (axis === 'highlight') return el('span', { ...attrs, class: 'cue', 'data-highlight': id },
    icon('play', 16), el('span', {}, '00:08'), el('span', { class: 'cue-line' }));
  return el('span', { ...attrs, class: 'type-sample', 'data-typeface': id }, 'MixTape 01');
}

function appearance() {
  const gallery = el('div', { class: 'choices', id: 'appearance-choices' });
  const more = btn('', () => expand(more.getAttribute('aria-expanded') !== 'true'));
  more.setAttribute('aria-controls', gallery.id);
  function expand(all) {
    const cards = [...gallery.children];
    const selected = gallery.querySelector('[aria-pressed="true"]');
    const compact = cards.slice(0, 3);
    if (selected && !compact.includes(selected)) compact[2] = selected;
    for (const card of cards) card.classList.toggle('hidden', !all && !compact.includes(card));
    gallery.classList.toggle('compact', !all);
    more.setAttribute('aria-expanded', String(all));
    more.textContent = all ? 'Show less' : `See all (${cards.length})`;
  }
  const mode = select([['dark', 'Dark'], ['light', 'Light'], ['system', 'Same as Windows']], themePref(), setThemePref);
  mode.setAttribute('aria-label', 'Color mode');
  const colorRow = row('Color mode', 'Switch with the sun or moon button', mode);
  const glow = toggle(glowPref(), setGlow);
  glow.setAttribute('aria-label', 'Selection glow');
  const glowRow = row('Selection glow', 'Outline selected tools and buttons with the highlight color', glow);
  const tabs = Object.entries(APPEARANCE).map(([axis, { label }]) =>
    el('button', { class: 'appearance-tab', 'data-axis': axis, onclick: () => show(axis) },
      label, el('span', { class: 'axis-value' })));
  function sync(axis) {
    for (const b of tabs) {
      const key = b.dataset.axis;
      b.setAttribute('aria-pressed', String(key === axis));
      b.lastChild.textContent = APPEARANCE[key].items[appearancePref(key)];
    }
    for (const b of gallery.children) b.setAttribute('aria-pressed', String(b.dataset.choice === appearancePref(axis)));
  }
  function show(axis) {
    colorRow.classList.toggle('hidden', axis !== 'palette');
    glowRow.classList.toggle('hidden', axis !== 'highlight');
    gallery.dataset.axis = axis;
    gallery.setAttribute('aria-label', APPEARANCE[axis].label);
    gallery.replaceChildren(...Object.entries(APPEARANCE[axis].items).map(([id, name]) =>
      el('button', { class: 'choice', 'data-choice': id, onclick: () => { setAppearance(axis, id); sync(axis); } },
        sample(axis, id), el('span', { class: 'choice-label' }, name, icon('check', 16)),
        axis === 'look' ? el('span', { class: 'choice-note' }, layoutNotes[id]) : null)));
    sync(axis);
    expand(false);
  }
  show('look');
  return section('look', el('span', { class: 'appearance-heading' }, 'Appearance', more),
    el('div', { class: 'appearance-tabs' }, tabs), colorRow, glowRow, gallery,
    row('Names under icons', 'Shows what each library tab is called.', toggle(railNames.get(), railNames.set)),
    row('Slider direction', 'Which way raises a value when you drag a ruler.', select([['push', 'Right raises'], ['dial', 'Left raises (Alight Motion)']], sliderPrefs.dir, (v) => { sliderPrefs.dir = v; })),
    row('Interface size', 'Scales text, panels and icons together',
      select(SIZES.map(([f, label]) => [f, label]), sizePref(), v => setSizePref(Number(v)))));
}

function editing() {
  const hint = el('div', { class: 'muted small' });
  const sayBg = (v) => { hint.textContent = isTransparentBg(v) ? 'Shows as a checkerboard. Export as MOV (ProRes 4444) or WebM (VP9) to keep it.' : ''; };
  sayBg(defaultBg());
  return section('editing', 'Editing',
    row('Ripple edits', 'Q, W and Delete close the gap they leave on that track.', toggle(rippleOn(), setRipple)),
    row('Drag a layer by its middle', 'The cross there is the anchor, the point a layer turns around.',
      select([['anchor', 'Moves the anchor'], ['layer', 'Moves the layer (Alt: the anchor)']], anchorAlt() ? 'layer' : 'anchor', (v) => setAnchorAlt(v === 'layer'))),
    row('Snap to the middle', 'A layer you drag on the preview catches on the centre of the frame. Hold Alt to skip it.', toggle(centerSnap(), setCenterSnap)),
    row('Pause returns to start', 'Pausing puts the playhead back where playback began.', toggle(returnOnStop(), setReturnOnStop)),
    row('Scrub past the edge', 'What the timeline does when you drag the playhead off its edge.',
      select([['jump', 'Jump 75% of the view'], ['smooth', 'Scroll smoothly']], edgeMode(), setEdgeMode)),
    row('Slider speed', 'How fast values change when you drag a number.', select(SLIDER_SENS, String(sliderPrefs.sens), (v) => { sliderPrefs.sens = Number(v); })),
    row('Picture length', 'How long a picture lasts when you add it.',
      select([['bar', 'Until the next bar start'], ['beat', 'Until the next beat'], ['5', '5 seconds']], mediaPrefs.picLen, (v) => { mediaPrefs.picLen = v; saveMediaPrefs(); })),
    row('New pictures', '', select([['fit', 'Fit inside the canvas'], ['fill', 'Fill the canvas']], mediaPrefs.fitImage, (v) => { mediaPrefs.fitImage = v; saveMediaPrefs(); })),
    row('New videos', '', select([['fit', 'Fit inside the canvas'], ['fill', 'Fill the canvas']], mediaPrefs.fitVideo, (v) => { mediaPrefs.fitVideo = v; saveMediaPrefs(); })),
    row('Ctrl+N makes', 'The shape of a blank project from the keyboard. Clicking a shape on the home screen changes it too.',
      select(Object.keys(ASPECTS).map((a) => [a, a]), localStorage.getItem('mixtape.lastAspect') || '9:16', (v) => localStorage.setItem('mixtape.lastAspect', v))),
    row('New project background', 'Each project can change its own in Details.',
      el('div', { class: 'set-stack' }, bgPicker(defaultBg(), (v) => { setDefaultBg(v); sayBg(v); }), hint)));
}

function keys(page) {
  const ed = shortcutsEditor();
  page.cleanup.push(ed.destroy);
  page.shortcutsBusy = ed.listening;
  return section('keys', 'Keyboard shortcuts',
    el('div', { class: 'muted small set-note' }, 'Click a shortcut and press the new keys (Escape cancels). + adds a second one. A combo used by another action moves here.'),
    el('div', { class: 'set-keys' }, ed.node),
    el('div', { class: 'set-actions' }, btn('Reset all shortcuts', ed.resetAll)));
}

function packs() {
  const openProject = async (p) => { close(); (await import('./home.js')).openPath(p); };
  return section('packs', 'Presets and packs',
    el('div', { class: 'muted small set-note' }, 'A pack (.mtpack) holds presets or a whole project, so you can pass them to someone else. You can also drop a pack on the window.'),
    row('Import a pack', 'Adds its presets, or opens the project inside it.', btn('Import pack…', () => importPack(null, { openProject }), 'accent')),
    row('Share presets', 'Pick presets and save them as a pack.', btn('Export presets…', () => openPresetExport())));
}

function plugins(page) {
  const list = el('div', { class: 'set-plugins' }, el('div', { class: 'muted small' }, 'Looking for plugins…'));
  const restart = el('div', { class: 'set-restart hidden' },
    el('span', {}, 'Restart MixTape to finish installing or removing plugins.'),
    btn('Restart now', async () => { if (state.project) await saveProject(); window.api.relaunch(); }, 'accent'));
  const draw = async () => {
    let items = [];
    try { items = (await window.api.listPlugins()) || []; } catch { /* none */ }
    list.innerHTML = '';
    restart.classList.toggle('hidden', !items.some((p) => p.pending));
    if (!items.length) { list.append(el('div', { class: 'muted small' }, 'No plugins installed.')); return; }
    for (const p of items) {
      const status = p.pending === 'installed' ? 'Installed: restart to load it'
        : p.pending === 'removed' ? 'Removed: restart to unload it'
          : p.error ? `Failed to start: ${p.error}` : 'Loaded';
      list.append(el('div', { class: `set-plugin ${p.error ? 'err' : ''} ${p.pending === 'removed' ? 'gone' : ''}` },
        el('div', { class: 'set-plugin-text' },
          el('div', {}, el('b', {}, p.name), el('span', { class: 'muted small mono' }, `  ${p.id}${p.version ? ` · ${p.version}` : ''}`)),
          p.description ? el('div', { class: 'muted small' }, p.description) : null,
          el('div', { class: 'small set-plugin-status' }, status)),
        el('div', { class: 'set-plugin-acts' },
          el('button', { class: 'icon-btn', title: 'Show its folder', onclick: () => window.api.reveal(p.dir) }, icon('folder', 14)),
          p.removable && p.pending !== 'removed' ? el('button', { class: 'icon-btn', title: 'Remove (moves it to the Recycle Bin)', onclick: () => remove(p) }, icon('trash', 14)) : null)));
    }
  };
  const remove = async (p) => {
    if (!await ask(`Remove "${p.name}"?`, [el('div', {}, 'Its folder goes to the Recycle Bin. It stays loaded until you restart MixTape.')], 'Remove')) return;
    const r = await window.api.pluginRemove(p.id);
    if (r && r.error) toast(r.error, 'error', 6000); else toast(`Removed ${p.name}`, 'ok');
    draw();
  };
  const install = async (kind) => {
    const r = await window.api.pluginPick(kind);
    if (!r || r.canceled) return;
    if (r.error) { toast(r.error, 'error', 7000); return; }
    const ok = await ask(`Install "${r.name}"?`, [
      r.description ? el('div', { class: 'set-ask-p' }, r.description) : null,
      el('div', { class: 'set-ask-p muted' }, `${r.id}${r.version ? ` · version ${r.version}` : ''}`),
      el('div', { class: 'hint warn' }, r.runsCode
        ? 'This plugin runs its own code with the same rights as MixTape: it can read and change your files. Only install plugins from people you trust.'
        : 'A plugin can run code in MixTape. Only install plugins from people you trust.'),
      r.exists ? el('div', { class: 'set-ask-p' }, 'A plugin with this id is already installed. Its folder goes to the Recycle Bin and this one replaces it.') : null,
    ], r.exists ? 'Replace' : 'Install');
    if (!ok) return;
    const done = await window.api.pluginInstall(r.token);
    if (done && done.error) { toast(done.error, 'error', 7000); return; }
    toast(`Installed ${done.name}. Restart MixTape to load it.`, 'ok', 5000);
    draw();
  };
  draw();
  return section('plugins', 'Plugins',
    el('div', { class: 'muted small set-note' }, 'Plugins add tabs and tools to MixTape. Install one from the .zip or the folder someone gave you. New plugins load the next time MixTape starts.'),
    el('div', { class: 'set-actions' },
      btn('Install from .zip…', () => install('zip'), 'accent'),
      btn('Install from folder…', () => install('folder')),
      btn('Open plugins folder', () => window.api.pluginFolder())),
    restart, list);
}

function system() {
  const ff = el('span', { class: 'muted small mono set-path' }, '…');
  const sayFf = async () => { const i = await window.api.info(); ff.textContent = i.ffmpeg || 'Not found: export and preview copies need it'; };
  sayFf();
  const upd = el('span', {});
  const ver = el('span', { class: 'muted small' });
  window.api.updatePrefs().then((p) => {
    upd.append(toggle(p.check, (v) => window.api.updatePrefs({ check: v })));
    ver.textContent = `MixTape ${p.version}`;
  }).catch(() => {});
  return section('system', 'Updates and files',
    row('Check for updates when MixTape starts', 'Looks at GitHub Releases, at most once per start.', upd),
    row('Check now', ver, btn('Check for updates…', () => checkForUpdates())),
    row('Preview copies', 'Smaller copies of videos for smoother scrubbing. Export always uses the originals.',
      select([['720', '720p (fastest)'], ['1080', '1080p (sharper)'], ['off', 'Off (use the originals)']], scrubPref(), setScrubPref)),
    row('ffmpeg', ff, btn('Locate ffmpeg…', async () => { const r = await window.api.setFfmpeg(); await sayFf(); toast(r.ffmpeg ? `Using ${r.ffmpeg}` : 'ffmpeg still not found', r.ffmpeg ? 'ok' : 'error'); emit('ffmpeg'); })),
    row('Generated files', 'Interpolated, enhanced and cut-out files go here.', btn('Open folder', () => window.api.openGenerated())),
    row('Session log', 'Records clicks and shortcuts (never typing) to help track down bugs. Stays on this computer.',
      toggle(sessionLogOn(), (v) => setSessionLog(v)), btn('Open logs folder', () => openSessionLogs())));
}

// ---------- the page ----------
const SECTIONS = [['look', 'Appearance', 'contrast'], ['editing', 'Editing', 'split'], ['keys', 'Keyboard shortcuts', 'tape'],
  ['packs', 'Presets and packs', 'bookmark'], ['plugins', 'Plugins', 'box'], ['system', 'Updates and files', 'download']];

export function openSettings(start) {
  if (open) { if (start) open.go(start); return open; }
  const page = { cleanup: [], shortcutsBusy: () => false };
  const main = el('div', { class: 'set-main' }, appearance(), editing(), keys(page), packs(), plugins(page), system());
  const navBtns = SECTIONS.map(([id, label, ic]) => el('button', { class: 'set-nav-btn', 'data-id': id, onclick: () => page.go(id) }, icon(ic, 15), el('span', {}, label)));
  page.go = (id) => { const s = main.querySelector(`#set-${id}`); if (s) main.scrollTo({ top: s.offsetTop - main.offsetTop - 8 }); };
  const mark = () => {
    const y = main.scrollTop + 40;
    let cur = SECTIONS[0][0];
    for (const s of main.querySelectorAll('.set-sect')) if (s.offsetTop - main.offsetTop <= y) cur = s.dataset.id;
    if (main.scrollTop + main.clientHeight >= main.scrollHeight - 4) cur = SECTIONS[SECTIONS.length - 1][0];
    navBtns.forEach((b) => b.classList.toggle('active', b.dataset.id === cur));
  };
  main.addEventListener('scroll', mark);
  const back = el('div', { class: 'modal-back settings-back' },
    el('div', { class: 'settings' },
      el('header', { class: 'set-top' },
        el('button', { class: 'btn ghost', title: 'Back (Escape)', onclick: () => close() }, icon('prev', 14), el('span', {}, 'Back')),
        el('div', { class: 'set-title' }, icon('gear', 16), 'Settings'),
        el('span', { class: 'set-top-pad' })),
      el('div', { class: 'set-body' }, el('nav', { class: 'set-nav' }, ...navBtns), main)));
  const onKey = (e) => {
    if (e.key !== 'Escape' || e.defaultPrevented || page.shortcutsBusy()) return;
    const root = document.getElementById('modal-root');
    if (root.lastElementChild !== back) return; // a question or another window is on top
    e.preventDefault(); e.stopPropagation(); close();
  };
  window.addEventListener('keydown', onKey, true);
  page.cleanup.push(() => window.removeEventListener('keydown', onKey, true));
  page.back = back;
  document.getElementById('modal-root').appendChild(back);
  open = page;
  mark();
  if (start) requestAnimationFrame(() => page.go(start));
  return page;
}

export function closeSettings() { close(); }
function close() {
  if (!open) return;
  open.cleanup.forEach((f) => f());
  open.back.remove();
  open = null;
  emit('prefs'); // the home screen and editor pick up changed settings
}
