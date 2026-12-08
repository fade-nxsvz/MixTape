// Saved layer presets: build a layer (or several) once, save it, then drag it onto any project with every setting intact.
import { state, emit, select, commit, selection, localNow } from './state.js';
import { packClips, unpackClips } from './clipboard.js';
import { renderer } from './player.js';
import { el, icon, toast, uid } from './util.js';
import { evalProp } from './keyframes.js';

let cache = null;
export async function listPresets(force = false) {
  if (!cache || force) cache = await window.api.listPresets();
  return cache;
}

// Small picture of the preset: its layers alone, rendered half a second in (or at the middle of short presets).
function thumbFor(pack) {
  try {
    const P = state.project;
    const w = 240; const h = Math.max(2, Math.round((w * P.height) / P.width / 2) * 2);
    // center the layers in the picture: shift every top-level layer by the average position, drop links to layers outside
    const rows = JSON.parse(JSON.stringify(pack.rows));
    const top = rows.flatMap((r) => r.clips).filter((c) => c.transform);
    const t0 = Math.min(0.5, pack.duration / 2);
    const ids = new Set(top.map((c) => c.id));
    const roots = top.filter((c) => !c.parent || !ids.has(c.parent));
    const mx = roots.reduce((a, c) => a + evalProp(c.transform.x, t0 - c.start), 0) / Math.max(1, roots.length);
    const my = roots.reduce((a, c) => a + evalProp(c.transform.y, t0 - c.start), 0) / Math.max(1, roots.length);
    for (const c of roots) {
      if (c.parent) { delete c.parent; delete c.parentBase; }
      for (const [k, d] of [['x', mx], ['y', my]]) { c.transform[k].v -= d; (c.transform[k].k || []).forEach((q) => { q.v -= d; }); }
    }
    const tracks = rows.map((r) => ({ id: uid('trk'), type: r.type, clips: r.clips, hidden: false }));
    const tmp = { ...P, tracks, bg: '#1d1d22' };
    const buf = new Uint8Array(w * h * 4);
    renderer.render(tmp, Math.min(0.5, pack.duration / 2), w, h, { mediaOf: (id) => P.media.find((m) => m.id === id), pixels: buf });
    const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
    const g = cv.getContext('2d'); const img = g.createImageData(w, h);
    for (let y = 0; y < h; y++) img.data.set(buf.subarray((h - 1 - y) * w * 4, (h - y) * w * 4), y * w * 4); // GL rows are bottom-up
    g.putImageData(img, 0, 0);
    return cv.toDataURL('image/jpeg', 0.8);
  } catch (e) { console.warn('preset thumbnail failed', e); return null; }
}

export async function saveSelectionAsPreset(name) {
  const ids = selection();
  if (!ids.length) { toast('Select one or more layers first.', 'warn'); return null; }
  const pack = packClips(ids);
  if (!pack) return null;
  const first = pack.rows[0].clips[0];
  const preset = {
    id: uid('pre'), name: name || first.name || 'Preset', created: Date.now(), version: 1,
    kinds: [...new Set(pack.rows.flatMap((r) => r.clips.map((c) => c.kind)))], count: pack.rows.reduce((n, r) => n + r.clips.length, 0),
    project: { width: state.project.width, height: state.project.height, fps: state.project.fps },
    pack, thumb: thumbFor(pack),
  };
  await window.api.savePreset(preset);
  cache = null;
  emit('presets');
  toast(`Saved preset "${preset.name}".`);
  return preset;
}

// A saved graph curve: the shape of the motion between two keyframes ({ e, b }, see grapheditor.js).
export async function saveCurvePreset(name, curve) {
  const preset = { id: uid('crv'), type: 'graph', name: name || 'Curve', created: Date.now(), version: 1, curve: JSON.parse(JSON.stringify(curve)) };
  await window.api.savePreset(preset);
  cache = null;
  emit('presets');
  toast(`Saved curve "${preset.name}".`);
  return preset;
}
// Which Library › Presets tab a preset belongs in.
export function presetGroup(p) {
  if (p.type === 'graph') return 'Graphs';
  if (p.pack && (p.kinds || []).length && p.kinds.every((k) => k === 'audio')) return 'Audio';
  return 'Layers';
}

export function insertPreset(preset, start = localNow(), trackId) {
  if (!preset || !preset.pack) return [];
  const added = unpackClips(preset.pack, start, trackId);
  if (added.length) { select(added[added.length - 1].id); added.slice(0, -1).forEach((c) => state.multi.push(c.id)); commit(); }
  return added;
}
export async function insertPresetById(id, start, trackId) {
  const p = (await listPresets()).find((x) => x.id === id);
  return insertPreset(p, start, trackId);
}
export async function deletePreset(id) {
  await window.api.deletePreset(id);
  cache = null;
  emit('presets');
}

// Ask for a line of text (Electron has no window.prompt).
export function askText(title, value = '', okLabel = 'Save') {
  return new Promise((resolve) => {
    const input = el('input', { type: 'text', value, class: 'text-in' });
    const close = (v) => { back.remove(); resolve(v); };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') close(input.value.trim()); if (e.key === 'Escape') close(null); e.stopPropagation(); });
    const modal = el('div', { class: 'modal small' },
      el('div', { class: 'modal-head' }, title, el('button', { class: 'icon-btn', onclick: () => close(null) }, icon('x', 16))),
      el('div', { class: 'modal-body' }, input),
      el('div', { class: 'modal-foot' }, el('button', { class: 'btn', onclick: () => close(null) }, 'Cancel'), el('button', { class: 'btn primary', onclick: () => close(input.value.trim()) }, okLabel)));
    const back = el('div', { class: 'modal-back' }, modal);
    document.getElementById('modal-root').appendChild(back);
    setTimeout(() => { input.focus(); input.select(); }, 0);
  });
}

export async function promptSavePreset() {
  const ids = selection();
  if (!ids.length) { toast('Select one or more layers first.', 'warn'); return; }
  const f = state.project.tracks && ids.length === 1 ? (await import('./state.js')).findClip(ids[0]) : null;
  const name = await askText('Save as preset', (f && f.clip.name) || 'My preset');
  if (name) await saveSelectionAsPreset(name);
}
