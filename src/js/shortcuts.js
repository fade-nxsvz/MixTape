// Customizable keyboard shortcuts for the editor. Each action has default key combos; the user's changes are kept
// in localStorage. A combo is written like "Ctrl+Shift+Z": modifiers in the order Ctrl, Alt, Shift, then the key.
import { el, icon, toast, foldHints } from './util.js';

export const ACTIONS = [
  { id: 'play', label: 'Play / pause', keys: ['Space'], group: 'Playback' },
  { id: 'frameBack', label: 'Back one frame', keys: ['Left'], group: 'Playback' },
  { id: 'frameNext', label: 'Forward one frame', keys: ['Right'], group: 'Playback' },
  { id: 'secBack', label: 'Back one second', keys: ['Shift+Left'], group: 'Playback' },
  { id: 'secNext', label: 'Forward one second', keys: ['Shift+Right'], group: 'Playback' },
  { id: 'beatBack', label: 'Previous beat', keys: ['Alt+Left'], group: 'Playback' },
  { id: 'beatNext', label: 'Next beat', keys: ['Alt+Right'], group: 'Playback' },
  { id: 'toStart', label: 'Go to start', keys: ['Home'], group: 'Playback' },
  { id: 'toEnd', label: 'Go to end', keys: ['End'], group: 'Playback' },
  { id: 'keyBack', label: 'Previous keyframe', keys: ['['], group: 'Playback' },
  { id: 'keyNext', label: 'Next keyframe', keys: [']'], group: 'Playback' },
  { id: 'split', label: 'Split at playhead', keys: ['S'], group: 'Editing' },
  { id: 'splitLeft', label: 'Split and delete left', keys: ['Q'], group: 'Editing' },
  { id: 'splitRight', label: 'Split and delete right', keys: ['W'], group: 'Editing' },
  { id: 'selectAll', label: 'Select all layers', keys: ['Ctrl+A'], group: 'Editing' },
  { id: 'delete', label: 'Delete', keys: ['Delete', 'Backspace'], group: 'Editing' },
  { id: 'duplicate', label: 'Duplicate', keys: ['Ctrl+D'], group: 'Editing' },
  { id: 'copy', label: 'Copy', keys: ['Ctrl+C'], group: 'Editing' },
  { id: 'paste', label: 'Paste', keys: ['Ctrl+V'], group: 'Editing' },
  { id: 'pasteAttrs', label: 'Paste attributes', keys: ['Ctrl+Shift+V'], group: 'Editing' },
  { id: 'copyKeys', label: 'Copy keyframes', keys: ['Ctrl+Alt+C'], group: 'Editing' },
  { id: 'pasteKeys', label: 'Paste keyframes at the playhead', keys: ['Ctrl+Alt+V'], group: 'Editing' },
  { id: 'pasteKeysHere', label: 'Paste keyframes from where the layer is', keys: ['Ctrl+Alt+Shift+V'], group: 'Editing' },
  { id: 'group', label: 'Group', keys: ['Ctrl+G'], group: 'Editing' },
  { id: 'ungroup', label: 'Ungroup', keys: ['Ctrl+Shift+G'], group: 'Editing' },
  { id: 'undo', label: 'Undo', keys: ['Ctrl+Z'], group: 'Editing' },
  { id: 'redo', label: 'Redo', keys: ['Ctrl+Y', 'Ctrl+Shift+Z'], group: 'Editing' },
  { id: 'keyAll', label: 'Keyframe all properties', keys: ['K'], group: 'Editing' },
  { id: 'beat', label: 'Mark a beat', keys: ['B'], group: 'Editing' },
  { id: 'bar', label: 'Mark a bar start', keys: ['Shift+B'], group: 'Editing' },
  { id: 'markIn', label: 'Mark the start of the part to export', keys: ['I'], group: 'Editing' },
  { id: 'markOut', label: 'Mark the end of the part to export', keys: ['O'], group: 'Editing' },
  { id: 'deselect', label: 'Deselect / leave group', keys: ['Escape'], group: 'Editing' },
  { id: 'graph', label: 'Show or hide graph editor', keys: ['G'], group: 'View' },
  { id: 'snap', label: 'Snapping on or off', keys: ['N'], group: 'View' },
  { id: 'zoomIn', label: 'Zoom timeline in', keys: ['Ctrl+='], group: 'View' },
  { id: 'zoomOut', label: 'Zoom timeline out', keys: ['Ctrl+-'], group: 'View' },
  { id: 'zoomFit', label: 'Zoom timeline to fit the project', keys: ['\\'], group: 'View' },
  { id: 'zoomSel', label: 'Zoom timeline to the selected layers', keys: ['Shift+\\'], group: 'View' },
  { id: 'search', label: 'Search effects, filters, presets…', keys: ['/'], group: 'View' },
  { id: 'toggleDrawer', label: 'Show or hide the library drawer', keys: ['Ctrl+B'], group: 'View' },
  { id: 'cycleTheme', label: 'Switch theme (dark, light, system)', keys: [], group: 'View' },
  ...['Media', 'Audio', 'Text', 'Shapes', 'Elements', 'Effects', 'Transitions', 'Filters', 'Adjust', 'Presets'].map((n, i) => ({ id: `railTab${i + 1}`, label: `Library: ${n}`, keys: [`Alt+${(i + 1) % 10}`], group: 'View' })),
  { id: 'settings', label: 'Settings', keys: ['Ctrl+,'], group: 'File' },
  { id: 'save', label: 'Save', keys: ['Ctrl+S'], group: 'File' },
  { id: 'saveAs', label: 'Save as', keys: ['Ctrl+Shift+S'], group: 'File' },
  { id: 'export', label: 'Export', keys: ['Ctrl+E'], group: 'File' },
  { id: 'import', label: 'Import media', keys: ['Ctrl+I'], group: 'File' },
];
const BY_ID = Object.fromEntries(ACTIONS.map((a) => [a.id, a]));
const STORE = 'mixtape.shortcuts';

let custom = {};
let lookup = null; // combo -> action id
export function reloadShortcuts() {
  try { custom = JSON.parse(localStorage.getItem(STORE) || '{}') || {}; } catch { custom = {}; }
  lookup = null;
}
reloadShortcuts();

export const keysFor = (id) => (custom[id] ? custom[id].slice() : BY_ID[id].keys.slice());
export const keyLabel = (id) => keysFor(id)[0] || '';
function save() { localStorage.setItem(STORE, JSON.stringify(custom)); lookup = null; }
function setKeys(id, keys) {
  const same = keys.length === BY_ID[id].keys.length && keys.every((k, i) => k === BY_ID[id].keys[i]);
  if (same) delete custom[id]; else custom[id] = keys;
}
export function resetShortcuts() { custom = {}; save(); }

// Physical keys are named by their US layout spot for letters, digits and the symbol keys, so Shift doesn't change them.
const CODES = { Equal: '=', Minus: '-', BracketLeft: '[', BracketRight: ']', Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/', Backslash: '\\', Backquote: '`',
  Space: 'Space', ArrowLeft: 'Left', ArrowRight: 'Right', ArrowUp: 'Up', ArrowDown: 'Down', NumpadAdd: '=', NumpadSubtract: '-' };
export function comboOf(e) {
  const c = e.code || '';
  let k = CODES[c] || (/^Key[A-Z]$/.test(c) ? c.slice(3) : /^Digit\d$/.test(c) ? c.slice(5) : '');
  if (!k) { k = e.key || ''; if (k === ' ') k = 'Space'; else if (k.length === 1) k = k.toUpperCase(); else k = k.replace(/^Arrow/, ''); }
  if (['Control', 'Shift', 'Alt', 'Meta', 'Tab', 'OS', ''].includes(k)) return null;
  return [(e.ctrlKey || e.metaKey) && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift', k].filter(Boolean).join('+');
}
export function actionFor(e) {
  if (!lookup) { lookup = new Map(); for (const a of ACTIONS) for (const k of keysFor(a.id)) if (!lookup.has(k)) lookup.set(k, a.id); }
  const c = comboOf(e);
  return c ? lookup.get(c) || null : null;
}

// ---------- the editor ----------
// The shortcut list, for the Settings page or its own window. While it waits for keys it takes the keyboard;
// destroy() lets go.
export function shortcutsEditor() {
  let listening = null; // { id, idx } while waiting for a key
  const body = el('div', { class: 'sc-body' });
  const draw = () => {
    body.innerHTML = '';
    let group = '';
    for (const a of ACTIONS) {
      if (a.group !== group) { group = a.group; body.appendChild(el('div', { class: 'sc-group muted small' }, group)); }
      const keys = keysFor(a.id);
      const chip = (k, idx) => {
        const wait = listening && listening.id === a.id && listening.idx === idx;
        return el('span', { class: `sc-key ${wait ? 'wait' : ''}` },
          el('button', { class: 'sc-set', title: 'Click, then press the new keys', onclick: () => { listening = { id: a.id, idx }; draw(); } }, wait ? 'Press keys…' : k),
          !wait ? el('button', { class: 'sc-x', title: 'Remove this shortcut', onclick: () => { const ks = keysFor(a.id); ks.splice(idx, 1); setKeys(a.id, ks); save(); draw(); } }, icon('x', 11)) : null);
      };
      const addWait = listening && listening.id === a.id && listening.idx === keys.length;
      const changed = !!custom[a.id];
      body.appendChild(el('div', { class: 'sc-row' },
        el('span', { class: 'sc-label' }, a.label),
        el('span', { class: 'sc-keys' }, ...keys.map(chip),
          addWait ? el('span', { class: 'sc-key wait' }, el('button', { class: 'sc-set' }, 'Press keys…'))
            : el('button', { class: 'sc-add', title: 'Add another shortcut', onclick: () => { listening = { id: a.id, idx: keys.length }; draw(); } }, icon('plus', 12))),
        el('button', { class: `icon-btn sc-reset ${changed ? '' : 'invisible'}`, title: 'Back to the default', onclick: () => { delete custom[a.id]; save(); draw(); } }, icon('undo', 13))));
    }
    // mouse gestures (fixed, listed for reference)
    for (const [k, v] of [['Right-drag', 'Box-select layers'], ['Ctrl/Shift+click', 'Select several layers'], ['Alt+click', 'Add / remove a beat on audio'],
      ['Wheel on ruler, Ctrl+wheel', 'Zoom timeline'], ['Wheel on tracks', 'Move along the timeline'], ['Shift+wheel', 'Move up and down the tracks']]) {
      body.appendChild(el('div', { class: 'sc-row' }, el('span', { class: 'sc-label' }, v), el('span', { class: 'sc-keys' }, el('span', { class: 'sc-key' }, el('span', { class: 'sc-set' }, k))), el('span', { class: 'icon-btn invisible' })));
    }
  };
  const onKey = (e) => {
    if (!listening) return;
    e.preventDefault(); e.stopImmediatePropagation(); // the key is ours: Escape here must not also close the window
    if (e.key === 'Escape' && !e.ctrlKey && !e.altKey && !e.shiftKey) { listening = null; draw(); return; } // Escape cancels
    const c = comboOf(e);
    if (!c) return; // a modifier on its own: keep waiting for the key
    const { id, idx } = listening;
    // one combo does one thing: take it off any other action first
    for (const o of ACTIONS) {
      if (o.id === id) continue;
      const ks = keysFor(o.id);
      if (ks.includes(c)) { setKeys(o.id, ks.filter((k) => k !== c)); toast(`${c} was removed from "${o.label}"`); }
    }
    const ks = keysFor(id).filter((k, i) => i === idx || k !== c);
    ks[idx] = c;
    setKeys(id, ks.filter(Boolean));
    save(); listening = null; draw();
  };
  window.addEventListener('keydown', onKey, true);
  draw();
  return {
    node: body,
    listening: () => !!listening,
    resetAll: () => { resetShortcuts(); listening = null; draw(); toast('Shortcuts reset to the defaults'); },
    destroy: () => window.removeEventListener('keydown', onKey, true),
  };
}

// ---------- its own window ----------
export function openShortcuts(onChange) {
  const ed = shortcutsEditor();
  const body = el('div', { class: 'modal-body' }, ed.node);
  const onEsc = (e) => { if (e.key === 'Escape' && !e.defaultPrevented && !ed.listening()) { e.preventDefault(); e.stopPropagation(); close(); } };
  const close = () => { ed.destroy(); window.removeEventListener('keydown', onEsc, true); back.remove(); if (onChange) onChange(); };
  window.addEventListener('keydown', onEsc, true);
  const modal = el('div', { class: 'modal sc-modal' },
    el('div', { class: 'modal-head', title: 'Click a shortcut and press the new keys (Escape cancels). + adds a second shortcut. A combo used elsewhere moves here.' }, 'Keyboard shortcuts', el('button', { class: 'icon-btn', onclick: close }, icon('x', 16))),
    body,
    el('div', { class: 'modal-foot' },
      el('button', { class: 'btn', onclick: ed.resetAll }, 'Reset all'),
      el('button', { class: 'btn primary', onclick: close }, 'Done')));
  const back = el('div', { class: 'modal-back' }, modal);
  back.addEventListener('pointerdown', (e) => { if (e.target === back) close(); });
  document.getElementById('modal-root').appendChild(back);
  return { close, body };
}
