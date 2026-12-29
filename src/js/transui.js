// The Transitions tab, the layer picker shown when one is applied, and the mini-editor that builds them.
import { state, on, emit, commit, resetHistory, newTrack, makeClip, walkClips, ctxTracks, media, placeClip, select, saveProject, loadProjectData, stashProject, restoreStash } from './state.js';
import { el, icon, toast, uid, deepClone } from './util.js';
import { savePreset, deletePreset, askText } from './userpresets.js';
import { listTransitions, applyTransition, clipFrame, renderTracks, pictureMedia } from './transitions.js';
import { inSession } from './collab.js';
import { pause, seek } from './player.js';
import { starterThumb } from './starters.js';
import { LOOKS, listLooks, nextName, applyLook, auraAround, layersOf, grow } from './looks.js';

export const KINDS = { intro: 'Intro', outro: 'Outro', cut: 'Cut' };
const KIND_HELP = {
  intro: 'Uses the first frame of the layer you choose, before it plays.',
  outro: 'Uses the last frame of the layer you choose, after it plays.',
  cut: 'Uses the last frame of one layer and the first frame of the next.',
};
const BACKDROP = '#3a4050'; // content colour
const DARK = '#15151c'; // content colour
// a cut covers unless the user chose otherwise, so the clips after it stay on the beat
export const liveClips = () => localStorage.getItem('mixtape.transLive') !== 'off';
const liveSeg = () => seg([[true, 'Live', 'The layers keep playing inside the transition, and later changes to them show in it.'], [false, 'Stills', 'Lighter to play: one picture of each layer, taken now.']], liveClips, (v) => localStorage.setItem('mixtape.transLive', v ? 'on' : 'off'));
const timing = (kind) => { const t = localStorage.getItem('mixtape.transTiming'); return t === 'cover' || t === 'insert' ? t : kind === 'cut' ? 'cover' : 'insert'; };

export function modal(title, body, foot) {
  const close = () => { back.remove(); window.removeEventListener('keydown', onKey, true); };
  const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } };
  const back = el('div', { class: 'modal-back' }, el('div', { class: 'modal trans-modal' },
    el('div', { class: 'modal-head' }, title, el('button', { class: 'icon-btn', title: 'Close', onclick: () => close() }, icon('x', 16))),
    el('div', { class: 'modal-body' }, ...body), el('div', { class: 'modal-foot' }, ...foot(() => close()))));
  window.addEventListener('keydown', onKey, true);
  document.getElementById('modal-root').appendChild(back);
  return close;
}
export const seg = (items, get, set) => {
  const box = el('div', { class: 'seg' });
  const draw = () => { box.innerHTML = ''; items.forEach(([v, label, tip]) => box.appendChild(el('button', { class: get() === v ? 'active' : '', title: tip || '', onclick: () => { set(v); draw(); } }, label))); };
  draw(); box.redraw = draw;
  return box;
};
const timingSeg = (kind) => seg([['insert', 'Insert', 'The transition takes its own time: later layers on that track move later.'], ['cover', 'Cover', 'Nothing moves: it plays on a track above. A Cut changes from A to B exactly on the cut (with still pictures it ends there). An Intro ends where the layer starts, an Outro where it ends.']],
  () => timing(kind), (v) => localStorage.setItem('mixtape.transTiming', v));

// ---------- the tab ----------
const bg = (url) => ({ backgroundImage: `url(${url})`, backgroundSize: 'cover', backgroundPosition: 'center' });
let drawing = Promise.resolve(); // one starter picture at a time
function thumbOf(p) {
  const d = el('div', { class: 'tprev', style: p.thumb ? bg(p.thumb) : {} });
  if (p.starter) {
    drawing = drawing.then(async () => {
      if (!d.isConnected || state.exporting) return;
      const P = state.project; const w = 240; const h = Math.max(2, Math.round((w * P.height) / P.width / 2) * 2);
      Object.assign(d.style, bg(await starterThumb(p, (from, type) => sampleMedia(from, type, 960, Math.round((960 * P.height) / P.width)), (tracks, t, mediaOf) => renderTracks(tracks, t, w, h, { bg: '#000000', mediaOf }))));
    }).catch((e) => console.warn('starter picture', p.name, e));
  }
  return d;
}
const starterActs = (edit) => el('div', { class: 'trans-acts' }, el('span', { class: 'muted small' }, 'Starter'),
  el('button', { class: 'icon-btn', title: 'Edit: saves a copy as your own', onclick: (e) => { e.stopPropagation(); edit(); } }, icon('gear', 13)));
async function removeWithUndo(p) {
  await deletePreset(p.id);
  toast(`Deleted "${p.name}".`, 'info', 8000, { label: 'Undo', run: () => savePreset(p) });
}
export async function renderTransitions(root, sub) {
  const kind = String(sub).toLowerCase();
  root.appendChild(el('button', { class: 'btn block accent', onclick: () => newTransition(kind) }, icon('plus', 16), 'New transition'));
  root.appendChild(el('div', { class: 'field-row' }, el('label', {}, 'Timing'), timingSeg(kind)));
  root.appendChild(el('div', { class: 'field-row' }, el('label', {}, 'Footage'), liveSeg()));
  root.appendChild(el('div', { class: 'hint' }, 'Live clips play up to their own end, and stand still past it. With Insert, and in an Intro, they use the footage beyond their trim first, if there is any. Cut-out subjects are always still pictures.'));
  root.appendChild(el('div', { class: 'hint' }, `${KINDS[kind]}: ${KIND_HELP[kind]}${kind === 'cut' ? ' You can also drag one onto a cut on the timeline.' : ''} Movements for one layer (slide, zoom, spin…) are on its Animation tab.`));
  const holder = el('div', {});
  root.appendChild(holder);
  const list = (await listTransitions()).filter((p) => p.kind === kind);
  if (!holder.isConnected) return;
  if (!list.length) { holder.appendChild(el('div', { class: 'empty small' }, `No ${KINDS[kind].toLowerCase()} transitions yet. Make one with New transition.`)); return; }
  const grid = el('div', { class: 'tile-grid presets' });
  for (const p of list) {
    const act = (name, title, fn) => el('button', { class: 'icon-btn', title, onclick: (e) => { e.stopPropagation(); fn(); } }, icon(name, 13));
    const tile = el('div', { class: 'tile', draggable: 'true', title: `${p.name}: choose a layer and apply${p.kind === 'cut' ? ', or drag it onto a cut' : ''}`, onclick: () => openPicker(p) }, thumbOf(p), el('div', { class: 'tname' }, p.name));
    tile.addEventListener('dragstart', (e) => { e.dataTransfer.setData('application/x-mixtape-transition', p.id); e.dataTransfer.effectAllowed = 'copy'; });
    grid.appendChild(tile);
    if (p.starter) { tile.appendChild(starterActs(() => editTransition(p))); continue; }
    tile.appendChild(el('div', { class: 'trans-acts' },
        act('gear', 'Edit', () => editTransition(p)),
        act('copy', 'Duplicate', async () => { await savePreset({ ...deepClone(p), id: uid('trn'), name: `${p.name} copy`, created: Date.now() }); }),
        act('text', 'Rename', async () => { const name = await askText('Rename transition', p.name, 'Rename'); if (name) await savePreset({ ...p, name }); }),
        act('trash', 'Delete', () => removeWithUndo(p))));
  }
  holder.appendChild(grid);
}

// ---------- the CC, Aura and Shakes tabs ----------
export async function renderLooks(root, kind) {
  root.appendChild(el('button', { class: 'btn block accent', onclick: () => newLook(kind) }, icon('plus', 16), `New ${LOOKS[kind]}`));
  if (kind === 'aura') root.appendChild(el('div', { class: 'field-row' }, el('label', {}, 'Around'), seg([['frame', 'Whole frame'], ['subject', 'Subject', 'Pictures only: cuts the subject out and glows around it']], auraAround.get, auraAround.set)));
  const hint = { cc: 'Click one: it goes on an adjustment layer over the selected layers, or 5 s from the playhead.', aura: 'Select a layer, then click an aura. On a picture that fills the screen, use Subject or the glow is out of view.', shake: 'Select layers, then click a shake: each gets it, stretched to its own length.' };
  root.appendChild(el('div', { class: 'hint' }, hint[kind]));
  const holder = el('div', {});
  root.appendChild(holder);
  const list = await listLooks(kind);
  if (!holder.isConnected) return;
  if (!list.length) { holder.appendChild(el('div', { class: 'empty small' }, `No ${LOOKS[kind]} saved yet. Make one with New ${LOOKS[kind]}.`)); return; }
  const grid = el('div', { class: 'tile-grid presets' });
  for (const p of list) {
    const act = (name, title, fn) => el('button', { class: 'icon-btn', title, onclick: (e) => { e.stopPropagation(); fn(); } }, icon(name, 13));
    const tile = el('div', { class: 'tile', title: `${p.name}: apply`, onclick: () => applyLook(p).catch((e) => toast(`Could not add it: ${e.message || e}`, 'error', 8000)) }, thumbOf(p), el('div', { class: 'tname' }, p.name));
    grid.appendChild(tile);
    if (p.starter) { tile.appendChild(starterActs(() => openDraft({ kind, name: p.name, preset: p }))); continue; }
    tile.appendChild(el('div', { class: 'trans-acts' },
        act('gear', 'Edit', () => openDraft({ kind, name: p.name, preset: p })),
        act('copy', 'Duplicate (to build a stronger one from it)', async () => { const names = (await listLooks(kind)).map((x) => x.name); await savePreset({ ...deepClone(p), id: uid('look'), name: nextName(LOOKS[kind], names), created: Date.now() }); }),
        act('text', 'Rename', async () => { const name = await askText(`Rename ${LOOKS[kind]}`, p.name, 'Rename'); if (name) await savePreset({ ...p, name }); }),
        act('trash', 'Delete', () => removeWithUndo(p))));
  }
  holder.appendChild(grid);
}
async function newLook(kind) {
  if (state.draft) return;
  const suggested = nextName(LOOKS[kind], (await listLooks(kind)).map((x) => x.name));
  const name = await askText(`New ${LOOKS[kind]}`, suggested, 'Create');
  if (name) await openDraft({ kind, name });
}
// The scratch timeline for a look: a sample picture, with the effects to save on an adjustment layer (CC) or on the subject (Aura)
async function lookTracks(info) {
  const length = (info.preset && info.preset.duration) || (info.kind === 'shake' ? 0.6 : 3);
  const sample = async (type) => { const c = await slotClip('B', type, 0, length); delete c.slot; return c; };
  const targets = [];
  for (const layer of info.preset ? layersOf(info.preset) : [{ effects: [] }]) {
    const c = info.kind === 'cc' ? makeClip('adjustment', { name: info.name, start: 0, duration: length }) : await sample(info.kind === 'aura' ? 'subject' : 'frame');
    if (info.kind === 'aura') { c.name = 'Sample subject'; c.fit = 0.75; }
    c.lookTarget = true;
    c.effects = deepClone(layer.effects);
    if (layer.blend) c.blend = layer.blend;
    if (layer.opacity !== undefined) c.transform.opacity.v = layer.opacity;
    targets.unshift(c); // the first layer is the bottom one
  }
  const under = info.kind === 'cc' ? await sample('frame') : makeClip('solid', { name: 'Backdrop', start: 0, duration: length, extra: { color: DARK } });
  const clean = info.preset && info.preset.behind ? await sample('subject') : null;
  if (clean) { clean.name = 'Subject on top'; clean.fit = 0.75; targets.forEach((c) => grow(c)); }
  const stack = [...(clean ? [clean] : []), ...targets, under];
  return { target: targets[targets.length - 1], tracks: stack.map((c, i) => ({ ...newTrack('visual', i === stack.length - 1), clips: [c] })) };
}

// ---------- the layer picker ----------
// A transition dropped on the timeline: goes to the cut (or the layer edge) nearest the pointer, else asks for the layer
export async function dropTransition(id, t, track) {
  const p = (await listTransitions()).find((x) => x.id === id); if (!p) return;
  if (state.draft) { toast('Save or cancel the transition you are making first.', 'warn'); return; }
  const clips = (track && !track.locked ? track.clips : []).filter(HAS_PICTURE); const reach = 40 / state.zoom + 0.05; let best = null;
  for (const c of clips) {
    const at = p.kind === 'outro' ? c.start + c.duration : c.start; const d = Math.abs(at - t);
    const a = p.kind === 'cut' ? clips.find((x) => Math.abs(x.start + x.duration - c.start) < 0.06 && x !== c) : null;
    if (d <= reach && (p.kind !== 'cut' || a) && (!best || d < best.d)) best = { d, a: p.kind === 'cut' ? a.id : p.kind === 'outro' ? c.id : undefined, b: p.kind === 'outro' ? undefined : c.id };
  }
  if (!best) { openPicker(p); return; }
  await applyTransition(p, { a: best.a, b: best.b, timing: timing(p.kind), duration: p.duration, live: liveClips() }).catch((e) => toast(`Could not add the transition: ${e.message || e}`, 'error', 8000));
}
const HAS_PICTURE = (c) => !['audio', 'adjustment', 'null', 'camera'].includes(c.kind);

// A small copy of the timeline: pick the layer (for a cut, both layers) the frames come from, then apply.
export function openPicker(preset) {
  if (state.draft) { toast('Save or cancel the transition you are making first.', 'warn'); return; }
  pause();
  const tracks = ctxTracks().filter((t) => t.type === 'visual');
  const clips = tracks.flatMap((t) => t.clips).filter(HAS_PICTURE);
  if (!clips.length) { toast('Add a video, picture, text or shape to the timeline first.', 'warn'); return; }
  const roles = preset.kind === 'cut' ? ['a', 'b'] : [preset.kind === 'outro' ? 'a' : 'b'];
  const pick = {};
  const sel = clips.find((c) => c.id === state.sel);
  if (sel) {
    // for a cut, the selected layer arrives when another one ends where it starts; otherwise it leaves
    const track = tracks.find((t) => t.clips.includes(sel));
    const prev = track.clips.find((c) => Math.abs(c.start + c.duration - sel.start) < 0.06 && HAS_PICTURE(c));
    const next = track.clips.find((c) => Math.abs(sel.start + sel.duration - c.start) < 0.06 && HAS_PICTURE(c));
    if (preset.kind === 'cut') Object.assign(pick, prev ? { a: prev.id, b: sel.id } : { a: sel.id, ...(next ? { b: next.id } : {}) });
    else pick[roles[0]] = sel.id;
  }
  let role = roles.find((r) => !pick[r]) || roles[roles.length - 1];
  let duration = preset.duration;
  const ROLE = { a: preset.kind === 'cut' ? 'A (leaves)' : 'Layer (last frame)', b: preset.kind === 'cut' ? 'B (arrives)' : 'Layer (first frame)' };
  const total = Math.max(...clips.map((c) => c.start + c.duration), 0.001);
  const map = el('div', { class: 'trans-map' });
  const shots = el('div', { class: 'trans-shots' });
  const applyBtn = el('button', { class: 'btn primary' }, 'Apply');
  const roleSeg = seg(roles.map((r) => [r, ROLE[r]]), () => role, (v) => { role = v; draw(); });
  let seq = 0;
  async function drawShots() {
    const n = ++seq; shots.innerHTML = '';
    const P = state.project; const w = 240; const h = Math.max(2, Math.round((w * P.height) / P.width));
    for (const r of roles) {
      const box = el('figure', { class: 'trans-shot' }, el('figcaption', { class: 'muted small' }, ROLE[r]));
      shots.appendChild(box);
      const c = clips.find((x) => x.id === pick[r]);
      if (!c) { box.prepend(el('div', { class: 'empty small' }, 'Click a layer above')); continue; }
      const cv = await clipFrame(c, r === 'b' ? 0 : c.duration - 1 / (P.fps || 30), w, h);
      if (n !== seq) return;
      box.prepend(cv);
    }
  }
  function draw() {
    map.innerHTML = '';
    for (const t of tracks) {
      const row = el('div', { class: 'trans-row' });
      for (const c of t.clips.filter(HAS_PICTURE)) {
        const tags = roles.filter((r) => pick[r] === c.id).map((r) => (preset.kind === 'cut' ? r.toUpperCase() : '✓'));
        row.appendChild(el('button', { class: `trans-clip ${tags.length ? 'on' : ''}`, title: c.name, style: { left: `${(c.start / total) * 100}%`, width: `${(c.duration / total) * 100}%` }, onclick: () => {
          pick[role] = c.id;
          role = roles.find((r) => !pick[r]) || role;
          roleSeg.redraw(); draw();
        } }, `${tags.length ? `${tags.join(' ')} · ` : ''}${c.name || c.kind}`));
      }
      map.appendChild(row);
    }
    applyBtn.disabled = roles.some((r) => !pick[r]);
    drawShots().catch((e) => console.warn('transition picker', e));
  }
  const durIn = el('input', { type: 'number', min: 0.1, max: 10, step: 0.05, value: +duration.toFixed(2), class: 'text-in trans-dur' });
  durIn.addEventListener('change', () => { duration = Math.max(0.1, Math.min(10, Number(durIn.value) || preset.duration)); durIn.value = +duration.toFixed(2); });
  const close = modal(`Apply "${preset.name}"`, [
    el('div', { class: 'hint keep' }, preset.kind === 'cut' ? 'Pick the layer that leaves (A) and the one that arrives (B).' : 'Pick the layer to take the frame from.'),
    roles.length > 1 ? roleSeg : null, map, shots,
    el('div', { class: 'field-row' }, el('label', {}, 'Timing'), timingSeg(preset.kind)),
    el('div', { class: 'field-row' }, el('label', {}, 'Footage'), liveSeg()),
    el('div', { class: 'field-row' }, el('label', {}, 'Duration (s)'), durIn),
  ].filter(Boolean), (shut) => [el('button', { class: 'btn', onclick: shut }, 'Cancel'), applyBtn]);
  applyBtn.onclick = async () => {
    applyBtn.disabled = true; applyBtn.textContent = 'Working…';
    try {
      const g = await applyTransition(preset, { a: pick.a, b: pick.b, timing: timing(preset.kind), duration, live: liveClips() });
      if (g) { close(); return; }
    } catch (e) { console.error(e); toast(`Could not add the transition: ${e.message || e}`, 'error', 8000); }
    applyBtn.disabled = false; applyBtn.textContent = 'Apply';
  };
  draw();
}

// ---------- the mini-editor ----------
// A scratch project swapped in for the real one (which is saved first and keeps its undo history).
const samples = new Map(); // `${w}x${h}-${from}-${type}` -> media
async function sampleMedia(from, type, w, h) {
  const key = `${w}x${h}-${from}-${type}`;
  if (samples.has(key)) return samples.get(key);
  const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
  const g = cv.getContext('2d'); const s = Math.min(w, h);
  if (type === 'frame') { const sky = g.createLinearGradient(0, 0, w, h); sky.addColorStop(0, from === 'A' ? '#1b2a6b' : '#0f5e4f'); sky.addColorStop(1, from === 'A' ? '#c8507a' : '#d9a441'); g.fillStyle = sky; g.fillRect(0, 0, w, h); } // content colour
  g.fillStyle = '#f4f4f4'; g.strokeStyle = '#111111'; g.lineWidth = s * 0.012; // content colour
  g.beginPath(); g.arc(w / 2, h / 2 - s * 0.12, s * 0.17, 0, Math.PI * 2); g.fill(); g.stroke();
  g.beginPath(); g.ellipse(w / 2, h, s * 0.36, s * 0.42, 0, Math.PI, 0); g.fill(); g.stroke();
  g.fillStyle = '#111111'; g.font = `700 ${s * 0.16}px sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(from, w / 2, h / 2 - s * 0.12); // content colour
  const bytes = new Uint8Array(await (await new Promise((r) => cv.toBlob(r, 'image/png'))).arrayBuffer());
  const path = await window.api.transitionSample(key, bytes);
  const m = { id: `sample-${key}`, path, name: `Sample ${type === 'frame' ? 'frame' : 'subject'} ${from}`, type: 'image', duration: 0, width: w, height: h, hasAudio: false, fps: 0, proxy: null, thumb: cv.toDataURL('image/png') };
  samples.set(key, m);
  return m;
}
async function slotClip(from, type, start, duration) {
  const P = state.project;
  const m = await sampleMedia(from, type, P.width, P.height);
  if (!P.media.some((x) => x.id === m.id)) P.media.push(deepClone(m));
  return makeClip('image', { mediaId: m.id, name: `${type === 'frame' ? 'Full frame' : 'Subject'} ${from}`, start, duration, fit: 1, extra: { slot: { from, type } } });
}

async function openDraft(info) {
  if (state.draft) return;
  if (inSession()) { toast('Leave the shared session before making a transition.', 'warn'); return; }
  if (state.exporting) return;
  pause();
  await saveProject();
  const main = state.project;
  // looks keep no canvas size of their own: they use the open project's
  const size = (info.preset && info.preset.project) || { width: main.width, height: main.height, fps: main.fps };
  const stash = stashProject();
  state.draft = { ...info, stash, takeover: info.preset && info.preset.takeover };
  const project = { version: 1, name: info.name, aspect: main.aspect, ...size, bg: '#000000', media: [], tracks: [], created: Date.now() };
  if (info.preset && info.preset.pack) {
    project.media = deepClone(info.preset.pack.media || []);
    project.tracks = info.preset.pack.rows.map((r) => ({ ...newTrack(r.type), clips: deepClone(r.clips) }));
  }
  loadProjectData(project, null);
  try {
    if (info.preset && info.preset.starter) { // it carries no pictures of its own, and what you save is a new one
      const slots = []; walkClips((c) => { if (c.slot) slots.push(c); });
      for (const c of slots) { const m = await sampleMedia(c.slot.from, c.slot.type, state.project.width, state.project.height); if (!state.project.media.some((x) => x.id === m.id)) state.project.media.push(deepClone(m)); c.mediaId = m.id; }
      const { id, starter, created, ...own } = info.preset; const names = (LOOKS[info.kind] ? await listLooks(info.kind) : await listTransitions()).map((x) => x.name);
      Object.assign(state.draft, { preset: own, name: nextName(info.name, names) }); state.project.name = state.draft.name;
      resetHistory(); emit('project');
    }
    if (LOOKS[info.kind]) {
      const { target, tracks } = await lookTracks(info);
      state.project.tracks = tracks;
      commit();
      select(target.id);
    } else if (!info.preset) {
      const back = makeClip('solid', { name: 'Backdrop', start: 0, duration: 1.25, extra: { color: BACKDROP, backdrop: true } });
      if (info.kind === 'cut') { // a working cut to change: A leaves, B pushes in
        const a = await slotClip('A', 'frame', 0, 0.6); const b = await slotClip('B', 'frame', 0, 0.6); const w = state.project.width;
        const move = (from, to) => ({ v: from, k: [{ t: 0, v: from, e: 'easeInOut' }, { t: 0.6, v: to, e: 'linear' }] });
        a.transform.x = move(0, -w); b.transform.x = move(w, 0);
        state.project.tracks = [{ ...newTrack('visual'), clips: [b] }, { ...newTrack('visual', true), clips: [a] }];
      } else state.project.tracks = [{ ...newTrack('visual'), clips: [await slotClip(info.kind === 'outro' ? 'A' : 'B', 'subject', 0.55, 0.7)] }, { ...newTrack('visual', true), clips: [back] }];
      commit();
    }
  } catch (e) {
    // never leave the user in a half-built draft with no bar to get out
    closeDraft();
    toast(`Could not open it: ${e.message || e}`, 'error', 8000);
    return;
  }
  // open on a moment where there is something to see, not on an empty backdrop
  seek(LOOKS[info.kind] ? 0 : info.preset ? info.preset.duration / 2 : info.kind === 'cut' ? 0.3 : 0.6);
  drawBar();
}

export async function newTransition(kind = 'intro') {
  let k = KINDS[kind] ? kind : 'intro';
  const name = el('input', { type: 'text', class: 'text-in', value: 'Transition 1' });
  listTransitions().then((l) => { if (name.value === 'Transition 1') { name.value = nextName('Transition', l.map((p) => p.name)); name.select(); } });
  const help = el('div', { class: 'hint keep' }, KIND_HELP[k]);
  const kinds = seg(Object.entries(KINDS), () => k, (v) => { k = v; help.textContent = KIND_HELP[v]; });
  modal('New transition', [name, kinds, help], (close) => [el('button', { class: 'btn', onclick: close }, 'Cancel'),
    el('button', { class: 'btn primary', onclick: () => { close(); openDraft({ kind: k, name: name.value.trim() || 'Transition 1' }); } }, 'Create')]);
  setTimeout(() => { name.focus(); name.select(); }, 0);
}
export const editTransition = (preset) => openDraft({ kind: preset.kind, name: preset.name, preset });

function closeDraft() {
  const d = state.draft;
  if (!d) return;
  pause();
  state.draft = null;
  drawBar();
  restoreStash(d.stash);
}

// stay: keep the editor open (Ctrl+S); the next save then replaces this one. One at a time: a second quick Ctrl+S
// waits for the first, which gives the draft its id.
export function saveDraft({ stay = false } = {}) {
  const d = state.draft;
  d.saving = (d.saving || Promise.resolve()).then(async () => {
    if (state.draft !== d) return;
    try { await writeDraft(stay); } catch (e) { toast(`Could not save: ${e.message || e}`, 'error', 8000); }
  });
  return d.saving;
}
async function writeDraft(stay) {
  const d = state.draft; const P = state.project;
  const rows = P.tracks.filter((t) => t.clips.length).map((t, i) => ({ type: t.type, row: i, clips: deepClone(t.clips) }));
  const used = new Set(); let duration = 0; let slots = 0;
  walkClips((c) => { if (c.mediaId) used.add(c.mediaId); if (c.slot) slots++; }, rows);
  rows.forEach((r) => r.clips.forEach((c) => { duration = Math.max(duration, c.start + c.duration); }));
  if (LOOKS[d.kind]) { await saveLook(d, stay); return; }
  if (!rows.length) { toast('Add at least one layer first.', 'warn'); return; }
  if (!slots) toast('This transition has no Subject or Full frame layer, so it will look the same on every layer.', 'warn', 7000);
  const w = 240; const h = Math.max(2, Math.round((w * P.height) / P.width / 2) * 2);
  const thumb = (await renderTracks(P.tracks, duration * 0.75, w, h, { bg: '#000000', mediaOf: media })).toDataURL('image/jpeg', 0.8);
  const made = {
    id: (d.preset && d.preset.id) || uid('trn'), type: 'transition', version: 1, name: d.name, kind: d.kind, duration, created: (d.preset && d.preset.created) || Date.now(),
    project: { width: P.width, height: P.height, fps: P.fps }, thumb, ...(d.kind === 'cut' && Number.isFinite(d.takeover) ? { takeover: Math.min(duration, d.takeover) } : {}),
    pack: { rows, duration, media: deepClone(P.media.filter((m) => used.has(m.id))) },
  };
  await savePreset(made);
  if (stay) draftSaved(d, made); else closeDraft();
  toast(`Saved transition "${d.name}".`, 'ok');
}

function draftSaved(d, made) {
  if (state.draft !== d) return;
  d.preset = made;
  document.getElementById('save-state').textContent = 'Saved';
}
async function saveLook(d, stay) {
  const P = state.project; const targets = [];
  walkClips((c) => { if (c.lookTarget) targets.unshift(c); });
  const used = targets.filter((c) => c.effects.length);
  if (!used.length) { toast(targets.length ? 'Add at least one effect first.' : 'The layer that holds the effects was deleted. Cancel and start again.', 'warn', 6000); return; }
  const layers = used.map((c) => ({ effects: deepClone(c.effects), ...(c.blend && c.blend !== 'normal' ? { blend: c.blend } : {}), ...(c.transform.opacity.v !== 100 && d.kind === 'cc' ? { opacity: c.transform.opacity.v } : {}) }));
  const one = layers.length === 1 && Object.keys(layers[0]).length === 1;
  const h = Math.max(2, Math.round((240 * P.height) / P.width / 2) * 2);
  const thumb = (await renderTracks(P.tracks, used[0].duration / 4, 240, h, { bg: '#000000', mediaOf: media })).toDataURL('image/jpeg', 0.8);
  const keep = d.preset || {};
  const made = { id: keep.id || uid('look'), type: 'look', version: 1, name: d.name, kind: d.kind, created: keep.created || Date.now(), thumb, duration: used[0].duration,
    ...(keep.behind ? { behind: true } : {}), ...(one ? { effects: layers[0].effects } : { layers }) };
  await savePreset(made);
  if (stay) draftSaved(d, made); else closeDraft();
  toast(`Saved "${d.name}".`, 'ok');
}

function drawBar() {
  const old = document.getElementById('trans-bar');
  if (old) old.remove();
  const d = state.draft;
  if (!d) return;
  const foot = (label) => [el('button', { class: 'btn small', onclick: closeDraft }, 'Cancel'),
    el('button', { class: 'btn small primary', onclick: () => saveDraft() }, label)];
  if (LOOKS[d.kind]) {
    document.getElementById('timeline').prepend(el('div', { id: 'trans-bar' }, el('span', { class: 'trans-title' }, `${LOOKS[d.kind]}: ${d.name}`),
      el('span', { class: 'muted small' }, `Add effects to the ${{ cc: 'adjustment layer', aura: 'sample subject', shake: 'sample picture' }[d.kind]}, then save. Your film comes back afterwards.`), ...foot(`Save ${LOOKS[d.kind]}`)));
    return;
  }
  const froms = d.kind === 'cut' ? ['A', 'B'] : [d.kind === 'outro' ? 'A' : 'B'];
  const add = (from, type) => el('button', { class: 'btn small', title: type === 'subject' ? 'The frame with its background removed' : 'The whole frame', onclick: async () => {
    const c = await slotClip(from, type, 0, 0.7);
    c.start = Math.max(0, Math.min(state.time, 10));
    placeClip(c); select(c.id); commit();
  } }, `+ ${type === 'subject' ? 'Subject' : 'Full frame'}${d.kind === 'cut' ? ` ${from}` : ''}`);
  document.getElementById('timeline').prepend(el('div', { id: 'trans-bar' },
    el('span', { class: 'trans-title' }, `${KINDS[d.kind]} transition: ${d.name}`),
    el('span', { class: 'muted small' }, 'Your film is saved and comes back when you save or cancel.'),
    ...froms.flatMap((f) => [add(f, 'subject'), add(f, 'frame')]),
    el('button', { class: 'btn small', onclick: () => { const c = makeClip('solid', { name: 'Backdrop', start: 0, duration: 1.25, extra: { color: BACKDROP, backdrop: true } }); placeClip(c); select(c.id); commit(); } }, '+ Backdrop'),
    d.kind === 'cut' ? el('button', { class: 'btn small', title: 'The moment B takes over from A. It lands on the cut when the transition is used. Click to set it to the playhead; click again on the same spot to have it found automatically.',
      onclick: () => { d.takeover = Number.isFinite(d.takeover) && Math.abs(d.takeover - state.time) < 0.5 / state.project.fps ? undefined : state.time; drawBar(); } }, Number.isFinite(d.takeover) ? `Take-over: ${d.takeover.toFixed(2)} s` : 'Take-over: auto') : null,
    ...foot('Save transition')));
}

// Another project was opened over the draft (importing a pack): the draft is gone, so is its bar.
on('load', () => { if (state.draft && state.filePath) { state.draft = null; drawBar(); emit('ctx'); } });
