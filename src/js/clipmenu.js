// Right-click menu for layers on the timeline (and the layer actions it shares with keyboard shortcuts).
import { state, findClip, select, commit, selection, enterGroup, removeClip, placeClip } from './state.js';
import { copySelection, pasteClips, hasClipboard, hasAttrSource, openPasteAttributes } from './clipboard.js';
import { copyKeys, pasteKeys, hasKeyClipboard } from './keyclip.js';
import { promptSavePreset } from './userpresets.js';
import { groupClips, ungroup, setParent, parentCandidates, makeNull } from './layers.js';
import { el, icon, toast } from './util.js';

export function groupSelection() {
  const g = groupClips(selection());
  if (!g) { toast('Select layers on this timeline to group.', 'warn'); return; }
  select(g.id); commit();
}
export function ungroupSelection() {
  const c = findClip(state.sel);
  if (!c || c.clip.kind !== 'group') return;
  const out = ungroup(c.clip.id);
  if (out && out.length) { select(out[out.length - 1].id); out.slice(0, -1).forEach((x) => state.multi.push(x.id)); }
  commit();
}
// Add a null at the playhead and parent the selected layers to it.
export function parentSelectionToNewNull() {
  const ids = selection();
  const n = makeNull();
  const f = ids.length ? findClip(ids[0]) : null;
  if (f) {
    const cs = ids.map((id) => findClip(id)).filter((x) => x && x.tracks === f.tracks).map((x) => x.clip);
    n.start = Math.min(...cs.map((c) => c.start)); n.duration = Math.max(...cs.map((c) => c.start + c.duration)) - n.start;
    placeClip(n, undefined, f.tracks);
    for (const c of cs) setParent(c, n.id);
  } else placeClip(n);
  select(n.id); commit();
}

let menuEl = null;
function closeMenu() { if (menuEl) { menuEl.remove(); menuEl = null; } window.removeEventListener('pointerdown', onAway, true); window.removeEventListener('keydown', onEsc, true); }
// Escape closes only the menu; the layer stays selected
function onEsc(e) { if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); closeMenu(); } }
function onAway(e) { if (menuEl && !menuEl.contains(e.target)) closeMenu(); }

export function openClipMenu(x, y, clip) {
  closeMenu();
  const sel = selection();
  const multi = sel.length > 1;
  const item = (ic, label, fn, opts = {}) => {
    const b = el('button', { class: `cm-item ${opts.disabled ? 'disabled' : ''}` }, icon(ic, 14), el('span', {}, label), opts.key ? el('kbd', {}, opts.key) : '');
    if (!opts.disabled) b.onclick = () => { closeMenu(); fn(); };
    return b;
  };
  const sep = () => el('div', { class: 'cm-sep' });
  const items = [
    item('copy', multi ? `Copy ${sel.length} layers` : 'Copy', () => copySelection(), { key: 'Ctrl+C' }),
    item('paste', 'Paste layers', () => pasteClips(), { key: 'Ctrl+V', disabled: !hasClipboard() }),
    item('paste', 'Paste attributes…', () => openPasteAttributes(), { key: 'Ctrl+Shift+V', disabled: !hasAttrSource() }),
    item('diamond', 'Copy keyframes', () => copyKeys(), { key: 'Ctrl+Alt+C' }),
    item('diamond', multi ? `Paste keyframes on ${sel.length} layers` : 'Paste keyframes at playhead', () => pasteKeys(), { key: 'Ctrl+Alt+V', disabled: !hasKeyClipboard() }),
    item('diamond', 'Paste keyframes from here (keeps its place)', () => pasteKeys(true), { key: 'Ctrl+Alt+Shift+V', disabled: !hasKeyClipboard() }),
    sep(),
    item('bookmark', multi ? 'Save layers as preset…' : 'Save as preset…', () => promptSavePreset()),
    sep(),
    item('group', multi ? `Group ${sel.length} layers` : 'Group', groupSelection, { key: 'Ctrl+G' }),
  ];
  if (clip.kind === 'group') {
    items.push(item('group', 'Open group', () => enterGroup(clip.id)));
    items.push(item('group', 'Ungroup', ungroupSelection, { key: 'Ctrl+Shift+G' }));
  }
  items.push(item('nul', 'Parent to new null', parentSelectionToNewNull));
  if (!multi && clip.kind !== 'audio') {
    const sub = el('div', { class: 'cm-sub' });
    const cands = parentCandidates(clip);
    sub.appendChild(item('x', 'None', () => { setParent(clip, null); commit(); }, { disabled: !clip.parent }));
    for (const c of cands) sub.appendChild(item(c.kind === 'null' ? 'nul' : 'link', `${c.id === clip.parent ? '✓ ' : ''}${c.name || c.kind}`, () => { if (setParent(clip, c.id)) commit(); }));
    items.push(el('div', { class: 'cm-item has-sub' }, icon('link', 14), el('span', {}, 'Parent to'), icon('next', 12), sub));
  }
  items.push(sep(),
    item('copy', 'Duplicate', async () => (await import('./timeline.js')).duplicateSelected(), { key: 'Ctrl+D' }),
    item('split', 'Split at playhead', async () => (await import('./timeline.js')).splitSelected(), { key: 'S' }),
    item('splitl', 'Split and delete left', async () => (await import('./timeline.js')).splitDelete('left'), { key: 'Q' }),
    item('splitr', 'Split and delete right', async () => (await import('./timeline.js')).splitDelete('right'), { key: 'W' }),
    ...(!multi && ['video', 'image', 'audio'].includes(clip.kind) ? [item('film', 'Replace with…', async () => (await import('./replace.js')).openReplace(clip.id))] : []),
    item('trash', multi ? `Delete ${sel.length} layers` : 'Delete', () => { sel.forEach((id) => removeClip(id)); select(null); commit(); }, { key: 'Del' }));
  menuEl = el('div', { class: 'ctx-menu' }, ...items);
  document.body.appendChild(menuEl);
  const r = menuEl.getBoundingClientRect();
  menuEl.style.left = `${Math.min(x, window.innerWidth - r.width - 6)}px`;
  menuEl.style.top = `${Math.min(y, window.innerHeight - r.height - 6)}px`;
  window.addEventListener('keydown', onEsc, true);
  setTimeout(() => window.addEventListener('pointerdown', onAway, true), 0);
}
