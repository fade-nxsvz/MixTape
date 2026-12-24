// Global search (the rail's magnifier, or /): one box for effects, transitions, filters, presets and media.
// Enter applies the highlighted result to the selected layer (media and presets go in at the playhead).
import { applyLook } from './looks.js';
import { state } from './state.js';
import { el, icon } from './util.js';
import { EFFECTS } from './effects.js';
import { FILTERS } from './presets.js';
import { applyEffect, applyFilter } from './ops.js';
import { openPicker, KINDS } from './transui.js';
import { addMediaClip } from './media.js';
import { starters } from './starters.js';
import { listPresets, insertPreset } from './userpresets.js';

let presetCache = [];
const KIND_LABEL = { effect: 'Effect', transition: 'Transition', filter: 'Filter', preset: 'Preset', media: 'Media' };

function candidates() {
  const out = [];
  for (const e of EFFECTS) if (!e.hidden) out.push({ kind: 'effect', id: e.id, label: e.name, sub: e.cat || '', apply: () => applyEffect(e.id) });
  for (const p of [...presetCache.filter((x) => x.type === 'transition'), ...starters('transition')]) out.push({ kind: 'transition', id: p.id, label: p.name, sub: KINDS[p.kind] || '', apply: () => openPicker(p) });
  for (const f of FILTERS) out.push({ kind: 'filter', id: f.name, label: f.name, sub: 'Filter', apply: () => applyFilter(f.name, 100) });
  for (const p of [...presetCache.filter((x) => x.type === 'look'), ...starters('look')]) out.push({ kind: 'preset', id: p.id, label: p.name, sub: { cc: 'CC', aura: 'Aura', shake: 'Shake' }[p.kind], apply: () => applyLook(p) });
  for (const p of presetCache.filter((x) => x.type !== 'transition' && x.type !== 'look')) out.push({ kind: 'preset', id: p.id, label: p.name || 'Preset', sub: 'Preset', apply: () => insertPreset(p) });
  if (state.project) for (const m of state.project.media) out.push({ kind: 'media', id: m.id, label: m.name, sub: m.type, apply: () => addMediaClip(m) });
  return out;
}

// Ranked matches: whole-label prefix, then word prefix, then anywhere in the label, then in its category.
export function searchItems(q) {
  q = String(q || '').trim().toLowerCase();
  if (!q) return [];
  const scored = [];
  for (const c of candidates()) {
    const l = c.label.toLowerCase();
    let s = -1;
    if (l.startsWith(q)) s = 0;
    else if (l.split(/[\s\-&/()]+/).some((w) => w.startsWith(q))) s = 1;
    else if (l.includes(q)) s = 2;
    else if ((c.sub || '').toLowerCase().includes(q)) s = 3;
    if (s >= 0) scored.push([s, l.length, c]);
  }
  scored.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  return scored.map((x) => x[2]);
}

let pop = null;
export function closeSearch() { if (pop) { pop.remove(); pop = null; } }
export async function openSearch() {
  if (pop) { pop.querySelector('input').focus(); return; }
  listPresets().then((l) => { presetCache = l || []; if (pop) draw(); }).catch(() => {});
  const input = el('input', { type: 'search', class: 'gs-input', placeholder: 'Search effects, transitions, filters, presets, media…', spellcheck: 'false' });
  const list = el('div', { class: 'gs-list' });
  pop = el('div', { class: 'gs-pop' }, el('div', { class: 'gs-head' }, icon('search', 15), input), list);
  document.getElementById('upper').appendChild(pop);
  let hits = []; let cur = 0;
  const run = (h) => { closeSearch(); h.apply(); };
  function draw() {
    hits = searchItems(input.value).slice(0, 14);
    cur = Math.min(cur, Math.max(0, hits.length - 1));
    list.innerHTML = '';
    if (!input.value.trim()) { list.appendChild(el('div', { class: 'gs-empty muted small' }, 'Type a name. Enter applies the top result to the selected layer.')); return; }
    if (!hits.length) { list.appendChild(el('div', { class: 'gs-empty muted small' }, 'Nothing found.')); return; }
    hits.forEach((h, i) => list.appendChild(el('button', { class: `gs-item ${i === cur ? 'on' : ''}`, onmousedown: (e) => { e.preventDefault(); run(h); } },
      el('span', { class: `gs-kind k-${h.kind}` }, KIND_LABEL[h.kind]), el('span', { class: 'gs-label' }, h.label), el('span', { class: 'gs-sub muted' }, h.sub || ''))));
  }
  input.addEventListener('input', () => { cur = 0; draw(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); closeSearch(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); cur = Math.min(hits.length - 1, cur + 1); draw(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); cur = Math.max(0, cur - 1); draw(); }
    else if (e.key === 'Enter') { e.preventDefault(); if (hits[cur]) run(hits[cur]); }
  });
  input.addEventListener('blur', () => setTimeout(() => { if (pop && !pop.contains(document.activeElement)) closeSearch(); }, 120));
  draw();
  input.focus();
}

export function initSearch() {
  const b = document.getElementById('search-btn');
  b.append(icon('search', 18));
  b.onclick = () => (pop ? closeSearch() : openSearch());
}
