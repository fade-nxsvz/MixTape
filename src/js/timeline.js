// Timeline: tracks, clips (move / trim / snap / cross-track), ruler, playhead, keyframe markers, waveforms.
import { state, on, emit, commit, select, findClip, media, fits, addTrack, projectDuration, splitClip, duplicateClips, handOver, removeClip, undo, redo, selectedClip, trackTypeFor, ctxTracks, ctxOffset, ctxGroups, ctxGroup, enterGroup, exitGroup, selection, slideGroupContents } from './state.js';
import { openClipMenu } from './clipmenu.js';
import { toggleGraph } from './grapheditor.js';
import { el, icon, clamp, debounce, toast } from './util.js';
import { keyTimes, keyIndexAt, toggleKey, forEachProp, shiftKeys, keySnapshot, scaleKeys, remapped, retimeContents, followShift } from './keyframes.js';
import { volumeAt } from './audiofx.js';
import { seek, pause, requestRender } from './player.js';
import { getPeaks, loadPeaks, addMediaClip, importPaths } from './media.js';
import { beatMarks } from './beats.js';
import { beatTarget, markBeat } from './beatedit.js';
import { offCut } from './transplan.js';
import { rippleOn, setRipple, onEditPrefs, edgeMode } from './editprefs.js';
import { tok, tokA } from './theme.js';
import { edgeJump, edgeSpeed, EDGE_REPEAT_MS, EDGE_JUMP, overviewMap } from './timenav.js';

let scrubbing = false; // a scrub drag handles its own scrolling

const PAD = 16; // px before t = 0
const KIND_ICON = { video: 'film', image: 'image', audio: 'audio', text: 'text', shape: 'shapes', solid: 'shapes', adjustment: 'layers', null: 'nul', group: 'group', camera: 'camera' };
let scrollEl; let innerEl; let tracksEl; let headsEl; let rulerCv; let playheadEl; let snapEl; let zoomSlider;
const tx = (t) => PAD + t * state.zoom;

// ---------- frame snap ----------
// The playhead (and dragged clip edges) land on whole frames once the timeline is zoomed in far
// enough to see single frames, or always when "Frame snap" is ticked.
const FRAME_PX = 6; // zoom where one frame is this many pixels wide
let frameSnapAlways = localStorage.getItem('mixtape.frameSnap') === '1';
export function frameSnapActive() { return !!state.project && (frameSnapAlways || state.zoom / state.project.fps >= FRAME_PX); }
export function frameSnap(t) {
  if (!frameSnapActive()) return t;
  const fps = state.project.fps;
  return Math.round(t * fps) / fps;
}
export function setFrameSnapAlways(v) { frameSnapAlways = !!v; localStorage.setItem('mixtape.frameSnap', v ? '1' : '0'); const cb = document.getElementById('tl-framesnap'); if (cb) cb.checked = frameSnapAlways; drawRuler(); }
function frameSnapToggle() {
  const cb = el('input', { type: 'checkbox', id: 'tl-framesnap', checked: frameSnapAlways });
  cb.addEventListener('change', () => setFrameSnapAlways(cb.checked));
  return el('label', { class: 'tl-check', title: `Snap the playhead to whole frames. Without this it snaps by itself once you zoom in until a frame is ${FRAME_PX}px wide.` }, cb, 'Frame snap');
}

// ---------- track height ----------
// One factor scales every track's height (CSS --trk). The slider is logarithmic and sticks to 100 % when
// dragged close to it, the way frame snap catches whole frames.
export const TRACK_H = { min: 0.5, max: 3, snap: 0.08 };
let trackScale = clamp(Number(localStorage.getItem('mixtape.trackH')) || 1, TRACK_H.min, TRACK_H.max);
let trackSlider;
export const trackHeightScale = () => trackScale;
export const snapTrackScale = (s) => (Math.abs(s - 1) <= TRACK_H.snap ? 1 : s);
const thToSlider = (s) => (Math.log(s / TRACK_H.min) / Math.log(TRACK_H.max / TRACK_H.min)) * 1000;
const sliderToTh = (x) => TRACK_H.min * Math.pow(TRACK_H.max / TRACK_H.min, x / 1000);
export function setTrackScale(s) {
  trackScale = clamp(snapTrackScale(s), TRACK_H.min, TRACK_H.max);
  localStorage.setItem('mixtape.trackH', String(trackScale));
  document.documentElement.style.setProperty('--trk', String(trackScale));
  if (trackSlider) { trackSlider.value = thToSlider(trackScale); trackSlider.title = `Track height ${Math.round(trackScale * 100)} % (double-click: 100 %)`; }
}

// ---------- box select (right-drag) ----------
// Right-drag over the timeline draws a box and selects every layer it touches. Ctrl/Shift adds to the selection.
// A right-click without dragging still opens the layer menu.
let boxJustEnded = false;
function boxSelect() {
  const box = el('div', { class: 'tl-box hidden' });
  innerEl.appendChild(box);
  innerEl.addEventListener('pointerdown', (e) => {
    if (e.button !== 2) return;
    const r0 = innerEl.getBoundingClientRect();
    const x0 = e.clientX - r0.left; const y0 = e.clientY - r0.top;
    const keep = e.ctrlKey || e.shiftKey;
    let active = false;
    const mv = (ev) => {
      const r = innerEl.getBoundingClientRect();
      const x1 = ev.clientX - r.left; const y1 = ev.clientY - r.top;
      if (!active && Math.hypot(x1 - x0, y1 - y0) < 5) return;
      active = true;
      Object.assign(box.style, { left: `${Math.min(x0, x1)}px`, top: `${Math.min(y0, y1)}px`, width: `${Math.abs(x1 - x0)}px`, height: `${Math.abs(y1 - y0)}px` });
      box.classList.remove('hidden');
      const br = box.getBoundingClientRect();
      tracksEl.querySelectorAll('.clip').forEach((n) => {
        const cr = n.getBoundingClientRect();
        n.classList.toggle('boxhit', cr.right > br.left && cr.left < br.right && cr.bottom > br.top && cr.top < br.bottom);
      });
    };
    const up = () => {
      window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up);
      box.classList.add('hidden');
      if (!active) return;
      boxJustEnded = true; setTimeout(() => { boxJustEnded = false; }, 50);
      const hits = [...tracksEl.querySelectorAll('.clip.boxhit')].map((n) => n.dataset.clip);
      tracksEl.querySelectorAll('.clip.boxhit').forEach((n) => n.classList.remove('boxhit'));
      if (!keep) select(null);
      const have = new Set(selection());
      for (const id of hits) if (!have.has(id)) { if (state.sel) state.multi.push(state.sel); state.sel = id; }
      emit('select', state.sel);
    };
    window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up);
  });
  // swallow the context menu that follows a box drag
  innerEl.addEventListener('contextmenu', (e) => { if (boxJustEnded) { e.preventDefault(); e.stopPropagation(); } }, true);
  innerEl.addEventListener('contextmenu', (e) => { if (!e.target.closest('.clip')) e.preventDefault(); });
}

export function initTimeline() {
  scrollEl = document.getElementById('tl-scroll');
  innerEl = document.getElementById('tl-inner');
  tracksEl = document.getElementById('tl-tracks');
  headsEl = document.getElementById('tl-heads');
  rulerCv = document.getElementById('tl-ruler');
  playheadEl = document.getElementById('tl-playhead');
  snapEl = document.getElementById('tl-snapline');
  buildToolbar();
  initOverview();
  on('project', () => { render(); renderCrumbs(); });
  on('load', () => setTimeout(fitZoom, 0));
  on('select', () => {
    tracksEl.querySelectorAll('.clip').forEach((n) => { n.classList.toggle('sel', n.dataset.clip === state.sel); n.classList.toggle('multi', state.multi.includes(n.dataset.clip)); });
    renderHeads();
  });
  on('ctx', () => { render(); renderCrumbs(); });
  on('theme', () => { render(); drawRuler(); drawOverview(); });
  // a click anywhere else, another layer or a moved playhead lets go of the clicked keyframe
  window.addEventListener('pointerdown', (e) => { if (pickedKey && !(e.target.closest && e.target.closest('.kfm, #tl-toolbar'))) unpickKey(); }, true);
  const checkKey = () => { if (!pickedKey) return; const f = findClip(pickedKey.id); if (!f || state.sel !== pickedKey.id || Math.abs(f.offset + f.clip.start + pickedKey.t - state.time) > 0.5 / state.project.fps) unpickKey(); };
  on('select', checkKey); on('time', checkKey);
  let lastT = -1;
  on('time', () => { updatePlayhead(); if (!scrubbing && state.time !== lastT) followPlayhead(); lastT = state.time; });
  scrollEl.addEventListener('scroll', () => { headsEl.scrollTop = scrollEl.scrollTop; drawRuler(); drawOverview(); });
  new ResizeObserver(() => { render(); }).observe(scrollEl);
  // Wheel: over the ruler (or with Ctrl) it zooms around the pointer. Over the tracks it always moves along
  // the timeline; the scrollbar on the right (or Shift+wheel) moves up and down through the tracks.
  scrollEl.addEventListener('wheel', (e) => {
    const dy = e.deltaY || e.deltaX;
    if (e.ctrlKey || e.target.closest('.tl-ruler')) {
      e.preventDefault();
      const r = scrollEl.getBoundingClientRect();
      const mx = e.clientX - r.left;
      const tAt = (mx + scrollEl.scrollLeft - PAD) / state.zoom;
      setZoom(state.zoom * (dy < 0 ? 1.15 : 1 / 1.15));
      scrollEl.scrollLeft = tx(tAt) - mx;
      return;
    }
    if (e.deltaX && !e.deltaY) return; // a sideways trackpad swipe already scrolls sideways
    e.preventDefault();
    if (e.shiftKey) scrollEl.scrollTop += e.deltaY;
    else scrollEl.scrollLeft += e.deltaY;
  }, { passive: false });

  // Scrub on the ruler or empty space. Past the visible edge the view jumps 75% that way (again every 350 ms
  // while held there), or scrolls along smoothly, as set in Details > Editor.
  const scrub = (e) => {
    if (e.button !== 0) return;
    if (e.target.closest('.clip')) return;
    pause();
    scrubbing = true;
    const beatPts = beatSnapPoints(null);
    let lastX = e.clientX; let timer = null; let raf = 0; let lastT = performance.now();
    const at = (clientX) => {
      const v = scrollEl.getBoundingClientRect(); const ir = innerEl.getBoundingClientRect();
      const x = clamp(clientX, v.left, v.right - 1); // the playhead stays in view
      const t = Math.max(0, (x - ir.left - PAD) / state.zoom);
      const s = beatPts.length ? snapEdge([t], beatPts) : { at: null };
      seek(s.at !== null ? s.at : frameSnap(t));
    };
    const dirAt = (x) => { const v = scrollEl.getBoundingClientRect(); return x >= v.right ? 1 : x < v.left ? -1 : 0; };
    const jump = (dir) => { scrollEl.scrollLeft = edgeJump(scrollEl.scrollLeft, scrollEl.clientWidth, scrollEl.scrollWidth, dir); at(lastX); };
    const stopEdge = () => { clearInterval(timer); timer = null; cancelAnimationFrame(raf); raf = 0; };
    const smoothTick = (now) => {
      const dir = dirAt(lastX);
      if (!dir) { raf = 0; return; }
      const v = scrollEl.getBoundingClientRect();
      const over = dir > 0 ? lastX - v.right : v.left - lastX;
      scrollEl.scrollLeft += dir * edgeSpeed(over) * Math.min(4, (now - lastT) / (1000 / 60));
      lastT = now; at(lastX);
      raf = requestAnimationFrame(smoothTick);
    };
    const edge = () => {
      const dir = dirAt(lastX);
      if (!dir) { stopEdge(); return; }
      if (edgeMode() === 'smooth') { if (!raf) { lastT = performance.now(); raf = requestAnimationFrame(smoothTick); } return; }
      if (timer) return;
      jump(dir);
      timer = setInterval(() => { const d = dirAt(lastX); if (d) jump(d); else stopEdge(); }, EDGE_REPEAT_MS);
    };
    at(lastX);
    if (!e.target.closest('.tl-ruler')) select(null);
    const mv = (ev) => { lastX = ev.clientX; at(lastX); edge(); };
    const up = () => { stopEdge(); scrubbing = false; window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', mv);
    window.addEventListener('pointerup', up);
  };
  innerEl.addEventListener('pointerdown', scrub);
  boxSelect();

  // drop from library / OS
  // (the whole timeline takes a drop, also the empty space under the tracks)
  innerEl.addEventListener('dragover', (e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; markDrop(e.clientY); });
  innerEl.addEventListener('dragleave', () => clearDropMarks());
  innerEl.addEventListener('drop', async (e) => {
    e.preventDefault();
    e.stopPropagation();
    clearDropMarks();
    const r = innerEl.getBoundingClientRect();
    // a start near an edge, a beat or the playhead snaps to it, as when a clip is moved
    const raw = (e.clientX - r.left - PAD) / state.zoom; const near = snapEdge([raw], snapPoints(null));
    const t = Math.max(0, (near.at !== null ? near.at : frameSnap(raw)) - ctxOffset());
    const row = rowAt(e.clientY);
    const transId = e.dataTransfer.getData('application/x-mixtape-transition');
    if (transId) { const { dropTransition } = await import('./transui.js'); dropTransition(transId, t, row && row.track); return; }
    const presetId = e.dataTransfer.getData('application/x-mixtape-preset');
    if (presetId) { const { insertPresetById } = await import('./userpresets.js'); insertPresetById(presetId, t, row && row.track ? row.track.id : undefined); return; }
    const id = e.dataTransfer.getData('application/x-mixtape-media');
    const p = e.dataTransfer.getData('application/x-mixtape-path');
    let list = [];
    if (id) list = [media(id)].filter(Boolean);
    else if (p) list = await importPaths([p]);
    else if (e.dataTransfer.files.length) list = await importPaths([...e.dataTransfer.files].map((f) => window.api.pathForFile(f)).filter(Boolean));
    let at = t;
    for (const m of list) {
      const c = addMediaClip(m, at, row && row.track ? row.track.id : undefined, false);
      at = c.start + c.duration;
    }
    if (list.length) commit(); // all of them are one step for Undo
  });
}

function buildToolbar() {
  const tb = document.getElementById('tl-toolbar');
  const b = (ic, title, fn, id) => el('button', { class: 'icon-btn', title, onclick: fn, id }, icon(ic, 17));
  zoomSlider = el('input', { type: 'range', min: 0, max: 1000, value: 500, title: 'Zoom' });
  zoomSlider.addEventListener('input', () => setZoom(sliderToZoom(Number(zoomSlider.value)), true));
  trackSlider = el('input', { type: 'range', min: 0, max: 1000, class: 'tl-trackh', id: 'tl-trackh' });
  trackSlider.addEventListener('input', () => setTrackScale(sliderToTh(Number(trackSlider.value))));
  trackSlider.addEventListener('dblclick', () => setTrackScale(1));
  const snapBtn = b('magnet', 'Snapping (N)', () => { state.snap = !state.snap; snapBtn.classList.toggle('on', state.snap); });
  snapBtn.classList.toggle('on', state.snap);
  const rippleBtn = b('ripple', 'Ripple: Q, W and Delete close the gap they leave, pulling later clips on the same track back', () => setRipple(!rippleOn()), 'tl-ripple');
  const drawRipple = () => rippleBtn.classList.toggle('on', rippleOn());
  drawRipple(); onEditPrefs(drawRipple);
  tb.append(
    b('undo', 'Undo (Ctrl+Z)', undo), b('redo', 'Redo (Ctrl+Y)', redo), el('span', { class: 'sep' }),
    b('splitl', 'Split and delete left: removes the part before the playhead (Q)', () => splitDelete('left')),
    b('split', 'Split at playhead (S)', splitSelected),
    b('splitr', 'Split and delete right: removes the part after the playhead (W)', () => splitDelete('right')),
    b('trash', 'Delete (Del)', deleteSelected), b('copy', 'Duplicate (Ctrl+D)', duplicateSelected),
    el('span', { class: 'sep' }),
    b('graph', 'Graph editor: shape the motion between keyframes (G)', () => toggleGraph(), 'tl-graph-btn'),
    b('prev', 'Previous keyframe ( [ )', () => jumpKey(-1)), b('diamond', 'Keyframes: add or remove on every animated property of the selected clip at the playhead (K)', toggleAllKeys), b('next', 'Next keyframe ( ] )', () => jumpKey(1)),
    el('div', { class: 'tl-crumbs', id: 'tl-crumbs' }),
    rippleBtn, snapBtn, frameSnapToggle(), el('span', { class: 'sep' }),
    b('zoomout', 'Zoom out (Ctrl+-)', () => setZoom(state.zoom / 1.4)), zoomSlider, b('zoomin', 'Zoom in (Ctrl+=)', () => setZoom(state.zoom * 1.4)),
    b('full', 'Fit timeline', fitZoom),
    el('span', { class: 'sep' }),
    b('trackh', 'Track height: click for 100 %', () => setTrackScale(1)), trackSlider,
  );
  setTrackScale(trackScale);
}

const ZMIN = 4; const ZMAX = 1200;
const sliderToZoom = (v) => ZMIN * Math.pow(ZMAX / ZMIN, v / 1000);
const zoomToSlider = (z) => (Math.log(z / ZMIN) / Math.log(ZMAX / ZMIN)) * 1000;
export function setZoom(z, fromSlider) {
  state.zoom = clamp(z, ZMIN, ZMAX);
  if (!fromSlider && zoomSlider) zoomSlider.value = zoomToSlider(state.zoom);
  render();
}
export function fitZoom() {
  const d = Math.max(5, projectDuration());
  setZoom((scrollEl.clientWidth - PAD - 40) / d);
  scrollEl.scrollLeft = 0;
}
export function zoomToFit() {
  const d = Math.max(0.5, projectDuration());
  setZoom((scrollEl.clientWidth - PAD - 40) / d);
  scrollEl.scrollLeft = 0;
}
// Zoom so the selected layers fill the view.
export function zoomToSelection() {
  const fs = selection().map((id) => findClip(id)).filter(Boolean);
  if (!fs.length) { zoomToFit(); return; }
  const O = ctxOffset();
  const a = Math.min(...fs.map((f) => f.clip.start)) + O; const b = Math.max(...fs.map((f) => f.clip.start + f.clip.duration)) + O;
  setZoom((scrollEl.clientWidth - 80) / Math.max(1 / (state.project.fps || 30), b - a));
  scrollEl.scrollLeft = Math.max(0, tx(a) - 40);
}

// ---------- overview strip ----------
// The whole project in a thin strip, with the visible part as a window: drag it to pan, drag its ends to zoom,
// click elsewhere to centre the view there.
let ovCv = null;
function drawOverview() {
  if (!ovCv || !state.project) return;
  const w = ovCv.clientWidth; const h = ovCv.clientHeight;
  if (!w) return;
  const dpr = window.devicePixelRatio || 1;
  if (ovCv.width !== Math.round(w * dpr)) { ovCv.width = Math.round(w * dpr); ovCv.height = Math.round(h * dpr); }
  const g = ovCv.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.fillStyle = tok('--raised'); g.fillRect(0, 0, w, h);
  const win = overviewMap(projectDuration(), w, scrollEl.scrollLeft, scrollEl.clientWidth, state.zoom, PAD);
  const tracks = ctxTracks().filter((t) => t.clips.length);
  const lane = (h - 2) / Math.max(1, tracks.length);
  const KCOL = { video: '--clip-video', image: '--clip-image', audio: '--clip-audio', text: '--clip-text', shape: '--clip-shape', solid: '--clip-shape', adjustment: '--clip-adjust', null: '--clip-null', group: '--clip-group' };
  tracks.forEach((tr, i) => tr.clips.forEach((c) => {
    g.fillStyle = tok(KCOL[c.kind] || '--clip-video');
    g.fillRect((c.start / win.total) * w, 1 + i * lane, Math.max(1, (c.duration / win.total) * w), Math.max(1, lane - 1));
  }));
  g.fillStyle = tokA('--playhead', 0.8); g.fillRect(Math.round((state.time / win.total) * w), 0, 1, h);
  g.fillStyle = tokA('--accent', 0.16); g.fillRect(win.x, 0, win.w, h);
  g.strokeStyle = tok('--accent'); g.lineWidth = 1; g.strokeRect(win.x + 0.5, 0.5, win.w - 1, h - 1);
}
function initOverview() {
  ovCv = document.getElementById('tl-overview');
  if (!ovCv) return;
  ovCv.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const r = ovCv.getBoundingClientRect();
    const win = overviewMap(projectDuration(), r.width, scrollEl.scrollLeft, scrollEl.clientWidth, state.zoom, PAD);
    const x = e.clientX - r.left;
    const secPx = win.total / r.width; // seconds per strip pixel
    const edgeHit = (ex) => Math.abs(x - ex) <= 5;
    const mode = edgeHit(win.x) ? 'l' : edgeHit(win.x + win.w) ? 'r' : x > win.x && x < win.x + win.w ? 'pan' : 'jump';
    if (mode === 'jump') { scrollEl.scrollLeft = Math.max(0, tx(x * secPx) - scrollEl.clientWidth / 2); return; }
    const sl0 = scrollEl.scrollLeft; const t0 = (sl0 - PAD) / state.zoom; const t1 = t0 + scrollEl.clientWidth / state.zoom; const x0 = e.clientX;
    try { ovCv.setPointerCapture(e.pointerId); } catch { /* synthetic */ }
    const mv = (ev) => {
      const dt = (ev.clientX - x0) * secPx;
      if (mode === 'pan') { scrollEl.scrollLeft = Math.max(0, sl0 + dt * state.zoom); return; }
      const a = mode === 'l' ? Math.min(t1 - 0.05, t0 + dt) : t0; const b = mode === 'r' ? Math.max(t0 + 0.05, t1 + dt) : t1;
      setZoom(scrollEl.clientWidth / Math.max(0.05, b - a));
      scrollEl.scrollLeft = Math.max(0, tx(a));
    };
    const up = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up);
  });
  new ResizeObserver(drawOverview).observe(ovCv);
  on('time', () => { if (!state.playing) drawOverview(); });
}

// Smooth auto-scroll while dragging a clip or keyframe near the edge. feed(ev) with each move; onScroll(ev)
// re-runs the move after the view scrolled so the dragged thing stays under the pointer.
function dragAutoScroll(onScroll) {
  let last = null; let on = true; let prevT = performance.now();
  const tick = (now) => {
    if (!on) return;
    if (last) {
      const v = scrollEl.getBoundingClientRect();
      const over = last.clientX > v.right - 12 ? last.clientX - (v.right - 12) : last.clientX < v.left + 12 ? last.clientX - (v.left + 12) : 0;
      if (over) {
        const before = scrollEl.scrollLeft;
        scrollEl.scrollLeft += Math.sign(over) * edgeSpeed(Math.abs(over)) * Math.min(4, (now - prevT) / (1000 / 60));
        if (scrollEl.scrollLeft !== before) onScroll(last);
      }
    }
    prevT = now;
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  return { feed: (ev) => { last = ev; }, stop: () => { on = false; } };
}

// ---------- editing commands ----------
// The selected layers that may be changed. When all of them are locked it says so, and nothing else is changed instead.
function freeSelection() {
  const all = selection().map((id) => findClip(id)).filter(Boolean); const free = all.filter((f) => !f.track.locked);
  if (all.length && !free.length) toast(all.length > 1 ? 'Those layers are locked.' : 'That layer is locked.', 'warn');
  return free;
}
// Layers to cut: the selection, or everything under the playhead when nothing is selected.
function cutTargets() {
  if (selection().length) return freeSelection().map((f) => f.clip);
  const O = ctxOffset(); const out = [];
  for (const tr of ctxTracks()) for (const x of tr.clips) if (state.time - O > x.start && state.time - O < x.start + x.duration && !tr.locked) out.push(x);
  return out;
}
// Ripple: pull every clip on the track that starts at or after `from` back by `by` seconds, closing a gap.
// Only that track moves; clips on other tracks stay where they are.
function pullBack(track, from, by, skip) {
  if (!track || !(by > 1e-6)) return;
  for (const x of track.clips) if (x !== skip && x.start >= from - 1e-6) x.start = Math.max(0, x.start - by);
}
// Cut at the playhead and throw away one side. 'left' keeps what comes after the playhead.
// With ripple on, the gap closes: Q keeps the clip where it started, and later clips on its track move back.
export function splitDelete(side) {
  let any = false;
  const fr = 1 / state.project.fps;
  const ripple = rippleOn();
  let head = Infinity; // with ripple, Q leaves the playhead at the clip's new start
  for (const c of cutTargets()) {
    const local = state.time - offsetOf(c) - c.start;
    if (local < fr - 1e-6 || local > c.duration - fr + 1e-6) {
      // right after a split the playhead stands on the cut: W takes the piece after it, Q the piece before it
      const tr = findClip(c.id).track; const edge = Math.abs(local - c.duration) < fr; const twin = tr.clips.find((x) => x !== c && x.kind === c.kind && x.mediaId === c.mediaId && x.name === c.name && Math.abs(x.start - c.start - c.duration) < 1e-3);
      const gone = edge && twin && (side === 'right' ? twin : c); if (!gone) continue;
      const end = gone.start + gone.duration; handOver(gone.id, gone === c ? twin.id : c.id, gone === c ? 'B' : 'A'); removeClip(gone.id); if (ripple) { pullBack(tr, end, gone.duration); if (gone === c) head = Math.min(head, offsetOf(twin) + twin.start); }
      if (gone === c) select(twin.id);
      any = true; continue;
    }
    const track = ripple ? findClip(c.id)?.track : null;
    const end0 = c.start + c.duration;
    if (side === 'left') {
      const dur = c.duration;
      c.in = (c.in || 0) + local * (c.speed || 1);
      c.start += local; c.duration = dur - local;
      c.animIn = { type: 'none', dur: c.animIn.dur }; c.fadeIn = 0;
      forEachProp(c, (p) => shiftKeys(p, -local));
      if (c.kind === 'group') slideGroupContents(c, local);
      if (track) { c.start -= local; pullBack(track, end0, local, c); head = Math.min(head, offsetOf(c) + c.start); }
    } else {
      const cut = c.duration - local;
      c.duration = local;
      c.animOut = { type: 'none', dur: c.animOut.dur }; c.fadeOut = 0;
      if (track) pullBack(track, end0, cut, c);
    }
    any = true;
  }
  if (any) {
    commit();
    if (isFinite(head)) seek(head);
  }
}
export function splitSelected() {
  const targets = freeSelection().map((f) => f.clip);
  if (!state.sel) { // split everything under the playhead
    const O = ctxOffset();
    for (const tr of ctxTracks()) for (const x of tr.clips) if (state.time - O > x.start && state.time - O < x.start + x.duration && !tr.locked) targets.push(x);
  }
  let any = false;
  for (const x of targets) if (splitClip(x.id, state.time - offsetOf(x))) any = true;
  if (any) commit();
}
export function deleteSelected() {
  if (pickedKey) { // a keyframe clicked on the timeline goes before its layer
    const { id, t } = pickedKey; const f = findClip(id); pickedKey = null;
    if (f && !f.track.locked) { forEachProp(f.clip, (p) => { if (keyIndexAt(p, t) >= 0) toggleKey(p, t); }); commit(); }
    return;
  }
  const found = freeSelection();
  if (!found.length) return;
  const ripple = rippleOn();
  // latest first, so each pull-back leaves the earlier clips' positions alone
  found.sort((a, b) => b.clip.start - a.clip.start).forEach((f) => {
    const { clip, track } = f;
    removeClip(clip.id);
    if (ripple) pullBack(track, clip.start + clip.duration, clip.duration);
  });
  select(null); commit();
}

// Playhead to the previous / next beat of the songs in the timeline (Alt+← / →). With no beats marked,
// it goes to the previous / next clip start or end instead.
export function jumpBeat(dir) {
  const O = ctxOffset(); const eps = 1e-3;
  let pts = beatSnapPoints(null);
  if (!pts.length) for (const tr of ctxTracks()) for (const c of tr.clips) pts.push(O + c.start, O + c.start + c.duration);
  pts = [...new Set(pts.map((p) => Math.round(frameSnap(p) * 1e4) / 1e4))].sort((a, b) => a - b);
  const now = frameSnap(state.time);
  const t = dir > 0 ? pts.find((x) => x > now + eps) : pts.reverse().find((x) => x < now - eps);
  if (t !== undefined) { pause(); seek(t); }
}
export function duplicateSelected() {
  // several layers are copied as one block after the last of them, and links between them go to the copies
  const from = freeSelection().map((f) => f.clip); if (!from.length) return;
  const by = Math.max(...from.map((c) => c.start + c.duration)) - Math.min(...from.map((c) => c.start));
  const made = duplicateClips(from.map((c) => c.id), by);
  select(null); made.forEach((c) => select(c.id, true)); commit();
}
export function jumpKey(dir) {
  const c = selectedClip();
  if (!c) return;
  const times = keyTimes(c).map((t) => t + c.start + offsetOf(c));
  const eps = 1e-3;
  const t = dir > 0 ? times.find((x) => x > state.time + eps) : times.reverse().find((x) => x < state.time - eps);
  if (t !== undefined) { pause(); seek(t); }
}
export async function toggleAllKeys() {
  const c = selectedClip();
  if (!c) return;
  const { toggleKey, hasKeys, keyIndexAt } = await import('./keyframes.js');
  const lt = clamp(state.time - offsetOf(c) - c.start, 0, c.duration);
  const animated = [];
  forEachProp(c, (p) => { if (hasKeys(p)) animated.push(p); });
  if (!animated.length) { ['x', 'y', 'scale', 'rotation', 'opacity'].forEach((k) => animated.push(c.transform[k])); }
  const anyAt = animated.some((p) => keyIndexAt(p, lt) >= 0);
  animated.forEach((p) => { const has = keyIndexAt(p, lt) >= 0; if (anyAt === has) toggleKey(p, lt); });
  commit();
}

const offsetOf = (c) => { const f = findClip(c.id); return f ? f.offset : 0; };

// ---------- rendering ----------
const rerender = debounce(() => render(), 60);

// Breadcrumb shown while editing inside a group.
function renderCrumbs() {
  const box = document.getElementById('tl-crumbs');
  if (!box) return;
  box.innerHTML = '';
  const groups = ctxGroups();
  if (!groups.length) return;
  box.appendChild(el('button', { class: 'crumb', title: 'Back to the main timeline (Esc)', onclick: () => exitGroup(0) }, icon('prev', 13), 'Main'));
  groups.forEach((g, i) => {
    box.appendChild(el('span', { class: 'crumb-sep' }, '›'));
    const last = i === groups.length - 1;
    box.appendChild(el('button', { class: `crumb ${last ? 'cur' : ''}`, onclick: () => { if (!last) exitGroup(i + 1); } }, icon('group', 13), g.name || 'Group'));
  });
}

function render() {
  if (!state.project) return;
  const O = ctxOffset(); const g = ctxGroup();
  const tracks = ctxTracks();
  const dur = Math.max(projectDuration(), g ? O + g.duration : 0);
  const width = Math.max(scrollEl.clientWidth, tx(dur + 30));
  innerEl.style.width = `${width}px`;
  requestAnimationFrame(drawOverview);
  tracksEl.innerHTML = '';
  tracksEl.appendChild(el('div', { class: 'tl-newtrack', 'data-newtrack': 'visual' }));
  const hasClips = tracks.some((t) => t.clips.length);
  if (g) { // shade the time outside the group being edited
    tracksEl.appendChild(el('div', { class: 'tl-outside', style: { left: '0px', width: `${tx(O)}px` } }));
    tracksEl.appendChild(el('div', { class: 'tl-outside', style: { left: `${tx(O + g.duration)}px`, right: '0px' } }));
  }
  tracks.forEach((tr) => {
    const row = el('div', { class: `tl-track ${tr.type} ${tr.main ? 'main' : ''}`, 'data-track': tr.id });
    tr.clips.forEach((c) => row.appendChild(clipEl(c, tr)));
    if (!hasClips && tr.main) row.appendChild(el('div', { class: 'tl-empty', style: g ? { left: `${tx(O) + 8}px` } : {} }, icon('film', 16), g ? 'Empty group: drag media, text or shapes here' : 'Drag media here, or click + on a media thumbnail to start'));
    tracksEl.appendChild(row);
  });
  tracksEl.appendChild(el('div', { class: 'tl-newtrack', 'data-newtrack': 'audio', style: { height: '40px' } }));
  renderHeads();
  drawRuler();
  updatePlayhead();
}

function renderHeads() {
  if (!state.project) return;
  headsEl.innerHTML = '';
  ctxTracks().forEach((tr) => headsEl.appendChild(headEl(tr)));
  headsEl.appendChild(el('div', { style: { height: '120px', flex: 'none' } })); // more than the space under the tracks, so both columns scroll as far
  headsEl.scrollTop = scrollEl.scrollTop;
}

function headEl(tr) {
  const h = el('div', { class: `tl-head ${tr.type}` });
  // select the layers on this track; adds to the selection, so several tracks can be picked
  const ids = tr.clips.map((c) => c.id);
  const sel = new Set(selection());
  const all = ids.length && ids.every((id) => sel.has(id));
  const pick = el('button', { class: `icon-btn selbtn ${all ? 'on' : ''}`, title: ids.length ? 'Select the layers on this track (adds to the selection; click again to deselect)' : 'Empty track', disabled: !ids.length }, icon(all ? 'check' : 'square', 15));
  pick.onclick = () => {
    if (all) { state.multi = state.multi.filter((x) => !ids.includes(x)); if (ids.includes(state.sel)) state.sel = state.multi.pop() || null; }
    else for (const id of ids) if (!sel.has(id)) { if (state.sel) state.multi.push(state.sel); state.sel = id; }
    emit('select', state.sel);
  };
  h.appendChild(pick);
  const tog = (key, onIc, offIc, title) => {
    const btn = el('button', { class: `icon-btn ${tr[key] ? 'on' : ''}`, title }, icon(tr[key] ? offIc : onIc, 15));
    btn.onclick = () => { tr[key] = !tr[key]; commit(); requestRender(); };
    return btn;
  };
  if (tr.type === 'visual') h.append(tog('hidden', 'eye', 'eyeoff', 'Hide track'), tog('locked', 'unlock', 'lock', 'Lock track'), tog('muted', 'vol', 'mute', 'Mute track audio'));
  else h.append(tog('locked', 'unlock', 'lock', 'Lock track'), tog('muted', 'vol', 'mute', 'Mute track'));
  return h;
}

function clipEl(c, tr) {
  const m = c.mediaId ? media(c.mediaId) : null;
  const w = Math.max(3, c.duration * state.zoom);
  const node = el('div', { class: `clip kind-${c.kind} ${state.sel === c.id ? 'sel' : ''} ${state.multi.includes(c.id) ? 'multi' : ''}`, 'data-clip': c.id, style: { left: `${tx(ctxOffset() + c.start)}px`, width: `${w}px` } });
  if (m && m.thumb && c.kind !== 'audio') node.appendChild(el('div', { class: 'cstrip', style: { backgroundImage: `url(${m.thumb})` } }));
  if (c.kind === 'text') node.style.backgroundImage = 'linear-gradient(180deg, var(--stripe), transparent)';
  if (c.kind === 'solid') node.style.backgroundColor = c.color;
  if (m && (c.kind === 'audio' || (c.kind === 'video' && m.hasAudio))) {
    const peaks = getPeaks(m.id);
    if (peaks) node.appendChild(waveCanvas(c, peaks, w, c.kind === 'audio' ? 30 : 16));
    else loadPeaks(m.id, rerender);
    if (m.beats && m.beats.times && m.beats.times.length) node.appendChild(beatCanvas(c, m.beats, w, c.kind === 'audio' ? 37 : 49));
  }
  const label = el('div', { class: 'clabel' }, icon(KIND_ICON[c.kind] || 'film', 12), el('span', {}, c.kind === 'text' ? (c.text.content || 'Text').replace(/\n/g, ' ') : c.name));
  if (c.kind === 'group') label.appendChild(el('span', { class: 'fxcount' }, `${(c.tracks || []).reduce((n, t) => n + t.clips.length, 0)} layers`));
  if (c.parent) label.appendChild(icon('link', 12));
  if (c.trans && offCut(c, ctxTracks().flatMap((t) => t.clips))) { node.classList.add('offcut'); node.title = 'The clips of this transition no longer meet here.'; }
  if (c.threeD) label.appendChild(el('span', { class: 'fxcount' }, '3D'));
  if ((c.masks || []).length || c.matte) label.appendChild(icon('mask', 12));
  if (c.effects.length) label.appendChild(el('span', { class: 'fxcount' }, `fx ${c.effects.length}`));
  if (c.muted) label.appendChild(icon('mute', 12));
  node.appendChild(label);
  if (remapped(c)) node.appendChild(el('span', { class: 'speedtag', title: 'Time remapped (Speed tab)' }, `${c.smooth && c.smooth.on ? '≈ ' : ''}⏱ remap`));
  else if (c.speed !== 1 || (c.smooth && c.smooth.on)) node.appendChild(el('span', { class: 'speedtag' }, `${c.smooth && c.smooth.on ? '≈ ' : ''}${+c.speed.toFixed(2)}x`));
  if (c.animIn && c.animIn.type !== 'none') node.appendChild(el('div', { class: 'anim', style: { left: 0, width: `${Math.min(w, c.animIn.dur * state.zoom)}px` } }));
  if (c.animOut && c.animOut.type !== 'none') node.appendChild(el('div', { class: 'anim', style: { right: 0, width: `${Math.min(w, c.animOut.dur * state.zoom)}px` } }));
  const tl = el('div', { class: 'trim l' }); const tr2 = el('div', { class: 'trim r' });
  node.append(tl, tr2);
  keyMarkers(c, node);
  node.addEventListener('pointerdown', (e) => {
    // Alt+click on an audio clip marks (or removes) a beat there; Alt+Shift+click makes it a bar start
    if (e.altKey && e.button === 0 && beatTarget(c)) {
      e.preventDefault(); e.stopPropagation();
      const r = node.getBoundingClientRect();
      markBeat({ c, t: ctxOffset() + c.start + (e.clientX - r.left) / state.zoom, bar: e.shiftKey });
      return;
    }
    onClipDown(e, c, 'move');
  });
  tl.addEventListener('pointerdown', (e) => onClipDown(e, c, 'l'));
  tr2.addEventListener('pointerdown', (e) => onClipDown(e, c, 'r'));
  node.addEventListener('dblclick', () => {
    if (c.kind === 'group') { enterGroup(c.id); return; }
    if (c.kind === 'scene3d') { import('./scene3d-editor.js').then((m) => m.openSceneEditor(c.id)); return; }
    const a = ctxOffset() + c.start; seek(Math.max(a, Math.min(state.time, a + c.duration)));
  });
  node.addEventListener('contextmenu', (e) => { e.preventDefault(); e.stopPropagation(); if (state.sel !== c.id && !state.multi.includes(c.id)) select(c.id); openClipMenu(e.clientX, e.clientY, c); });
  return node;
}

// Keyframe markers. Drag one to move every keyframe at that time (it snaps to frames; hold Alt for free timing),
// click it to jump there. Keyframes that a trim left outside the layer sit at its edge as a hollow marker:
// drag that back in to bring them (the nearest first, spacing kept) inside again.
function keyMarkers(c, node) {
  const times = keyTimes(c);
  const eps = 1e-3;
  const inside = times.filter((t) => t >= -eps && t <= c.duration + eps);
  const before = times.filter((t) => t < -eps); const after = times.filter((t) => t > c.duration + eps);
  for (const t of inside) node.appendChild(keyMarker(c, node, [t], t));
  if (after.length) node.appendChild(keyMarker(c, node, after, Math.min(...after), 'after'));
  if (before.length) node.appendChild(keyMarker(c, node, before, Math.max(...before), 'before'));
}
let pickedKey = null; // { id, t }: the keyframe clicked last, which Delete removes
function unpickKey() { pickedKey = null; tracksEl.querySelectorAll('.kfm.picked').forEach((n) => n.classList.remove('picked')); }
function keyMarker(c, node, group, anchor, side) {
  const posOf = (t) => (side === 'after' ? Math.max(0, c.duration * state.zoom - 9) : side === 'before' ? 9 : t * state.zoom);
  const n = el('div', { class: `kfm ${side ? 'out' : ''} ${!side && pickedKey && pickedKey.id === c.id && Math.abs(pickedKey.t - anchor) < 1e-3 ? 'picked' : ''}`, style: { left: `${posOf(anchor)}px` },
    title: side ? `${group.length} keyframe${group.length > 1 ? 's' : ''} ${side === 'after' ? 'past the end' : 'before the start'} of this layer. Drag in to use ${group.length > 1 ? 'them' : 'it'} again.` : 'Keyframe: drag to move it (Alt: off the frame grid), click to jump to it, then Delete removes it' });
  n.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.stopPropagation(); e.preventDefault();
    const f = findClip(c.id);
    if (state.sel !== c.id) select(c.id);
    if (!f || f.track.locked) return;
    pause();
    const fr = 1 / state.project.fps;
    const all = keyTimes(c);
    const inGroup = (t) => group.some((g) => Math.abs(g - t) < 1e-3);
    const others = all.filter((t) => !inGroup(t));
    const lo = Math.max(-Infinity, ...others.filter((t) => t < group[0])) + fr - Math.min(...group);
    const hi = Math.min(Infinity, ...others.filter((t) => t > group[0])) - fr - Math.max(...group);
    const snap = keySnapshot(c);
    const x0 = e.clientX; let moved = false; let shift = 0;
    try { n.setPointerCapture(e.pointerId); } catch { /* synthetic events (self-test) have no live pointer */ }
    const auto = dragAutoScroll((ev) => mv(ev));
    const mv = (ev) => {
      auto.feed(ev);
      if (!moved && Math.abs(ev.clientX - x0) < 3) return;
      moved = true;
      let t = (ev.clientX - node.getBoundingClientRect().left) / state.zoom;
      if (!ev.altKey) t = Math.round(t * state.project.fps) / state.project.fps;
      shift = clamp(t - anchor, lo, hi);
      for (const [p, ts] of snap) p.k.forEach((k, i) => { if (inGroup(ts[i])) k.t = ts[i] + shift; });
      const at = anchor + shift;
      n.style.left = `${at < 0 || at > c.duration ? posOf(at) : at * state.zoom}px`;
      n.classList.toggle('out', at < -1e-3 || at > c.duration + 1e-3);
      requestRender(); emit('time', state.time);
    };
    const up = () => {
      auto.stop();
      n.removeEventListener('pointermove', mv); n.removeEventListener('pointerup', up);
      if (moved) { if (Math.abs(shift) > 1e-9) commit(); return; }
      if (side) return;
      seek(Math.max(0, offsetOf(c) + c.start + anchor));
      unpickKey(); pickedKey = { id: c.id, t: anchor }; n.classList.add('picked');
    };
    n.addEventListener('pointermove', mv); n.addEventListener('pointerup', up);
  });
  return n;
}

function waveCanvas(c, peaks, w, hpx) {
  const cw = Math.min(Math.ceil(w), 6000);
  const cv = el('canvas', { class: 'wave', width: cw, height: hpx * 2 });
  const g = cv.getContext('2d');
  g.fillStyle = tokA('--on-clip', 0.55);
  const H = hpx * 2;
  for (let x = 0; x < cw; x++) {
    const t = c.in + ((x / cw) * c.duration) * c.speed;
    const i = Math.floor(t * 100);
    const t2 = c.in + (((x + 1) / cw) * c.duration) * c.speed;
    const j = Math.max(i + 1, Math.floor(t2 * 100));
    let mx = 0;
    for (let k = i; k < j && k < peaks.length; k++) if (peaks[k] > mx) mx = peaks[k];
    const v = Math.min(1, mx * volumeAt(c, (x / cw) * c.duration)) * H;
    g.fillRect(x, H - v, 1, v);
  }
  return cv;
}

// Beat marks: a short tick for each beat, a full-height line with a diamond for the first beat of each bar.
// Ticks are left out when beats are closer than 4 px; bar starts are always drawn.
function beatCanvas(c, bt, w, h) {
  const cw = Math.min(Math.ceil(w), 6000); const sx = cw / w;
  const cv = el('canvas', { class: 'beats', width: cw, height: h });
  const g = cv.getContext('2d');
  const gap = ((60 / (bt.bpm || 120)) / (c.speed || 1)) * state.zoom;
  for (const b of beatMarks(c, bt)) {
    const x = Math.round(b.t * state.zoom * sx);
    if (b.down) {
      g.fillStyle = tok('--scrim-soft'); g.fillRect(x - 2, 0, 4, h);
      g.fillStyle = tok('--beat'); g.fillRect(x - 1, 0, 2, h);
      g.beginPath(); g.moveTo(x, 0); g.lineTo(x + 5, 5); g.lineTo(x, 10); g.lineTo(x - 5, 5); g.closePath(); g.fill();
    } else if (gap >= 4) {
      const y0 = Math.round(h * 0.5);
      g.fillStyle = tok('--scrim-soft'); g.fillRect(x - 2, y0, 4, h);
      g.fillStyle = tok('--beat'); g.fillRect(x - 1, y0, 2, h);
    }
  }
  return cv;
}

function drawRuler() {
  const w = scrollEl.clientWidth; const h = 28;
  const dpr = window.devicePixelRatio || 1;
  rulerCv.style.width = `${w}px`;
  rulerCv.style.left = '0px';
  rulerCv.style.position = 'sticky';
  if (rulerCv.width !== Math.round(w * dpr)) { rulerCv.width = Math.round(w * dpr); rulerCv.height = h * dpr; }
  const g = rulerCv.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);
  g.fillStyle = tok('--panel'); g.fillRect(0, 0, w, h);
  const z = state.zoom; const sl = scrollEl.scrollLeft;
  const fps = state.project ? state.project.fps : 30;
  const steps = [1 / fps, 2 / fps, 5 / fps, 10 / fps, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600];
  const major = steps.find((s) => s * z >= 70) || 600;
  const minor = major / 5;
  const t0 = Math.max(0, Math.floor((sl - PAD) / z / minor) * minor);
  const t1 = (sl + w - PAD) / z;
  const marks = state.project && state.project.marks;
  if (marks) { // the part to export
    const x0 = clamp('in' in marks ? tx(marks.in) - sl : -9, -9, w + 9); const x1 = clamp('out' in marks ? tx(marks.out) - sl : w + 9, -9, w + 9);
    g.fillStyle = tok('--accent'); g.globalAlpha = 0.22; g.fillRect(x0, 0, x1 - x0, h); g.globalAlpha = 1;
    g.fillRect(x0, 0, 2, h); g.fillRect(x0, 0, 7, 3); g.fillRect(x1 - 2, 0, 2, h); g.fillRect(x1 - 7, 0, 7, 3);
  }
  g.strokeStyle = tok('--ruler-tick-major'); g.fillStyle = tok('--muted'); g.font = `10px ${tok('--mono')}`; g.lineWidth = 1;
  g.beginPath();
  for (let t = t0; t <= t1 + minor; t += minor) {
    const x = Math.round(PAD + t * z - sl) + 0.5;
    const isMajor = Math.abs(t / major - Math.round(t / major)) < 1e-6;
    g.moveTo(x, isMajor ? 12 : 20); g.lineTo(x, h);
    if (isMajor) {
      const s = Math.round(t * 1000) / 1000;
      const mm = Math.floor(s / 60); const ss = Math.floor(s % 60); const ff = Math.round((s - Math.floor(s)) * fps);
      g.fillText(major < 1 ? `${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}:${String(ff).padStart(2, '0')}f` : `${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`, x + 3, 10);
    }
  }
  g.stroke();
}

function updatePlayhead() { playheadEl.style.left = `${tx(state.time)}px`; }
// Keep the playhead in view while playing or stepping: jump mode pages so it lands a quarter in from the side
// it entered; smooth mode follows close behind.
function followPlayhead() {
  const x = tx(state.time);
  const vw = scrollEl.clientWidth; const sl = scrollEl.scrollLeft;
  if (x >= sl && x <= sl + vw - 4) return;
  if (edgeMode() === 'jump') {
    const max = Math.max(0, scrollEl.scrollWidth - vw);
    scrollEl.scrollLeft = clamp(x > sl ? x - (1 - EDGE_JUMP) * vw : x - EDGE_JUMP * vw, 0, max);
    return;
  }
  followSmooth(x);
}
function followSmooth(x) {
  if (x > scrollEl.scrollLeft + scrollEl.clientWidth - 40) scrollEl.scrollLeft = x - 80;
  else if (x < scrollEl.scrollLeft) scrollEl.scrollLeft = Math.max(0, x - 80);
}

// ---------- drag helpers ----------
function rows() { return [...tracksEl.children].filter((n) => n.dataset.track || n.dataset.newtrack); }
function rowAt(clientY) {
  const list = rows();
  for (const n of list) {
    const r = n.getBoundingClientRect();
    if (clientY >= r.top && clientY < r.bottom) {
      if (n.dataset.newtrack) return { newType: n.dataset.newtrack, node: n };
      return { track: ctxTracks().find((t) => t.id === n.dataset.track), node: n };
    }
  }
  const first = list[0]; const last = list[list.length - 1];
  if (first && clientY < first.getBoundingClientRect().top) return { newType: 'visual', node: first };
  if (last) return { newType: 'audio', node: last };
  return null;
}
function clearDropMarks() { tracksEl.querySelectorAll('.drop-target').forEach((n) => n.classList.remove('drop-target')); }
function markDrop(y) { clearDropMarks(); const r = rowAt(y); if (r && r.node) r.node.classList.add('drop-target'); }

// exclude: a clip id or a list of them (what is being dragged)
function snapPoints(exclude) {
  const skip = [].concat(exclude);
  const O = ctxOffset(); const g = ctxGroup();
  const pts = [O, state.time];
  if (g) pts.push(O + g.duration);
  for (const tr of ctxTracks()) for (const c of tr.clips) if (!skip.includes(c.id)) pts.push(O + c.start, O + c.start + c.duration);
  return pts.concat(beatSnapPoints(skip));
}
// Detected beats of the clips on screen, in timeline seconds.
function beatSnapPoints(exclude) {
  const skip = [].concat(exclude);
  const O = ctxOffset(); const pts = [];
  for (const tr of ctxTracks()) {
    if (tr.muted) continue;
    for (const c of tr.clips) {
      const m = !skip.includes(c.id) && c.mediaId ? media(c.mediaId) : null;
      if (m && m.beats) for (const b of beatMarks(c, m.beats)) pts.push(O + c.start + b.t);
    }
  }
  return pts;
}
function snapEdge(values, pts) {
  if (!state.snap) return { d: 0, at: null };
  const thr = 8 / state.zoom;
  let best = { d: 0, at: null, dist: thr };
  // with frame snap on, a beat or edge between two frames snaps to its nearest frame instead
  for (const v of values) for (const p0 of pts) { const p = frameSnap(p0); const dist = Math.abs(p - v); if (dist < best.dist) best = { d: p - v, at: p, dist }; }
  return best;
}
function showSnap(at) {
  if (at === null || at === undefined) { snapEl.classList.add('hidden'); return; }
  snapEl.classList.remove('hidden');
  snapEl.style.left = `${tx(at)}px`;
}

function onClipDown(e, c, mode) {
  if (e.button !== 0) return;
  e.stopPropagation();
  if (e.ctrlKey || e.shiftKey) { select(c.id, true); return; }
  // With this layer's Speed tab open, dragging an end changes the speed to fit instead of trimming
  const retime = mode !== 'move' && state.inspTab === 'speed' && state.sel === c.id && c.kind !== 'camera';
  // one of several selected layers: they stay selected and the drag is for all of them; a click without a drag picks this one
  const ids = selection(); const many = ids.length > 1 && ids.includes(c.id);
  if (!many) select(c.id);
  else if (state.sel !== c.id) { state.multi = ids.filter((id) => id !== c.id); state.sel = c.id; emit('select', c.id); }
  const f = findClip(c.id);
  const O = ctxOffset();
  if (!f || f.track.locked) return;
  pause();
  const node = e.currentTarget.closest('.clip');
  const x0 = e.clientX; const y0 = e.clientY;
  const orig = { start: c.start, duration: c.duration, in: c.in, speed: c.speed || 1 };
  const span = orig.duration * orig.speed; // source seconds the layer plays; a retime keeps it
  const keys0 = retime ? keySnapshot(c) : null;
  // dragging a group's right end also moves what follows it on the track
  const after = retime && mode === 'r' && c.kind === 'group' ? f.track.clips.filter((x) => x !== c && x.start >= c.start + c.duration - 1e-6).map((x) => [x, x.start]) : [];
  const setDur = (nd) => {
    nd = clamp(nd, Math.max(1 / state.project.fps, span / 10), span / 0.1);
    if (c.kind === 'group') retimeContents(c, nd / c.duration);
    const by = after.length ? followShift(after.map(([, s0]) => s0), orig.start + orig.duration, orig.start + nd) : 0;
    for (const [x, s0] of after) {
      x.start = s0 + by;
      const n = scrollEl.querySelector(`.clip[data-clip="${x.id}"]`); if (n) n.style.left = `${tx(O + x.start)}px`;
    }
    c.duration = nd; c.speed = span / nd;
    scaleKeys(c, nd / orig.duration, keys0);
    let tag = node.querySelector('.speedtag');
    if (!tag) { tag = el('span', { class: 'speedtag' }); node.appendChild(tag); }
    tag.textContent = `${+c.speed.toFixed(2)}x`;
    return nd;
  };
  const m = c.mediaId ? media(c.mediaId) : null;
  const srcMax = m && (c.kind === 'video' || c.kind === 'audio') ? m.duration : Infinity;
  const minDur = 1 / state.project.fps;
  const mates = mode === 'move' && many ? ids.map((id) => findClip(id)).filter((o) => o.clip !== c && !o.track.locked && o.tracks === f.tracks)
    .map((o) => ({ c: o.clip, track: o.track, start: o.clip.start, node: tracksEl.querySelector(`.clip[data-clip="${o.clip.id}"]`) })) : [];
  // the earliest of them stops at 0; in a group whose start was cut a layer may begin before that, and stays there
  const lo = orig.start - Math.max(0, Math.min(orig.start, ...mates.map((m) => m.start)));
  const pts = snapPoints([c.id, ...mates.map((m) => m.c.id)]);
  const type = trackTypeFor(c);
  let moved = false;
  let dropRow = null;
  const sl0 = scrollEl.scrollLeft;
  const auto = dragAutoScroll((ev) => mv(ev));
  const mv = (ev) => {
    auto.feed(ev);
    if (!moved && Math.abs(ev.clientX - x0) < 3 && Math.abs(ev.clientY - y0) < 3) return;
    moved = true;
    node.classList.add('dragging');
    const dx = (ev.clientX - x0 + scrollEl.scrollLeft - sl0) / state.zoom;
    if (mode === 'move') {
      let ns = frameSnap(Math.max(lo, orig.start + dx) + O);
      const s = snapEdge([ns, ns + orig.duration], pts);
      ns = Math.max(lo, ns + s.d - O);
      showSnap(s.at);
      c.start = ns;
      for (const m of mates) { m.c.start = m.start + ns - orig.start; if (m.node) m.node.style.left = `${tx(O + m.c.start)}px`; }
      const r = mates.length ? null : rowAt(ev.clientY); // several layers move in time only, each on its own track
      clearDropMarks();
      dropRow = null;
      if (r && ((r.track && r.track.type === type && !r.track.locked) || r.newType === type)) { dropRow = r; if (r.node && r.track !== f.track) r.node.classList.add('drop-target'); }
      if (!mates.length) node.style.transform = `translateY(${ev.clientY - y0}px)`;
    } else if (retime) {
      const end = orig.start + orig.duration;
      if (mode === 'l') {
        let ns = frameSnap(orig.start + dx + O);
        const s = snapEdge([ns], pts); ns += s.d - O; showSnap(s.at);
        const nd = setDur(end - Math.max(Math.min(0, orig.start), ns));
        c.start = end - nd;
      } else {
        let ne = frameSnap(end + dx + O);
        const s = snapEdge([ne], pts); ne += s.d - O; showSnap(s.at);
        setDur(ne - orig.start);
      }
    } else if (mode === 'l') {
      let ns = frameSnap(orig.start + dx + O);
      const s = snapEdge([ns], pts); ns += s.d - O; showSnap(s.at);
      ns = Math.max(ns, Math.min(0, orig.start), remapped(c) ? -Infinity : orig.start - orig.in / c.speed); // remapped: before the first key the first frame holds
      ns = Math.min(ns, orig.start + orig.duration - minDur);
      c.in = orig.in + (ns - orig.start) * c.speed;
      c.duration = orig.duration - (ns - orig.start);
      if (c.kind === 'group' && !c.manga) slideGroupContents(c, ns - c.start); // what is inside stays where it is
      c.start = ns;
    } else {
      let ne = frameSnap(orig.start + orig.duration + dx + O);
      const s = snapEdge([ne], pts); ne += s.d - O; showSnap(s.at);
      c.duration = clamp(ne - c.start, minDur, remapped(c) ? Infinity : (srcMax - c.in) / c.speed);
    }
    node.style.left = `${tx(O + c.start)}px`;
    node.style.width = `${Math.max(3, c.duration * state.zoom)}px`;
    requestRender();
  };
  const up = () => {
    auto.stop();
    window.removeEventListener('pointermove', mv);
    window.removeEventListener('pointerup', up);
    showSnap(null);
    clearDropMarks();
    node.classList.remove('dragging');
    node.style.transform = '';
    if (!moved) { if (many) select(c.id); return; }
    // trimming one of several selected layers trims the same edge of the others by as much
    if (mode !== 'move' && !retime && selection().includes(c.id)) for (const id of selection()) {
      const o = findClip(id); if (!o || id === c.id || o.track.locked) continue; const x = o.clip; const xm = x.mediaId && x.kind !== 'image' ? media(x.mediaId) : null; const cuts = xm || x.kind === 'group';
      if (mode === 'r') { let d = c.duration - orig.duration; const max = xm && !remapped(x) ? (xm.duration - x.in) / (x.speed || 1) : Infinity; const next = Math.min(...o.track.clips.filter((y) => y.start >= x.start + x.duration - 1e-6).map((y) => y.start), Infinity); d = Math.min(d, max - x.duration, next - x.start - x.duration); x.duration = Math.max(minDur, x.duration + d); }
      else { let d = c.start - orig.start; const prev = Math.max(...o.track.clips.filter((y) => y !== x && y.start < x.start).map((y) => y.start + y.duration), Math.min(0, x.start)); d = Math.max(d, prev - x.start, cuts && !remapped(x) ? -(x.in || 0) / (x.speed || 1) : -Infinity); d = Math.min(d, x.duration - minDur); x.start += d; x.duration -= d; x.in = (x.in || 0) + (cuts ? d * (x.speed || 1) : 0); if (x.kind === 'group' && !x.manga) slideGroupContents(x, d); forEachProp(x, (p) => shiftKeys(p, -d)); }
    }
    if (mates.length) {
      const all = [{ c, track: f.track }, ...mates]; const over = new Map(); // track -> the new one above it for what no longer fits
      all.forEach((m) => m.track.clips.splice(m.track.clips.indexOf(m.c), 1));
      for (const m of all) {
        let dest = m.track;
        if (!fits(dest, m.c.start, m.c.duration)) { dest = over.get(m.track) || addTrack(m.track.type, f.tracks.indexOf(m.track), f.tracks); over.set(m.track, dest); }
        dest.clips.push(m.c); dest.clips.sort((a, b) => a.start - b.start);
      }
    } else if (mode === 'move') {
      const tracks = f.tracks;
      let dest = f.track;
      if (dropRow) {
        if (dropRow.track) dest = dropRow.track;
        else dest = addTrack(type, dropRow.newType === 'visual' ? tracks.findIndex((t) => t.type === 'visual') : undefined, tracks);
      }
      if (!fits(dest, c.start, c.duration, c.id)) {
        if (dest === f.track && !dropRow) { /* keep position but avoid overlap: new track above */ }
        dest = addTrack(type, Math.max(0, tracks.indexOf(dest)), tracks);
      }
      if (dest !== f.track) {
        f.track.clips.splice(f.track.clips.indexOf(c), 1);
        dest.clips.push(c);
      }
      dest.clips.sort((a, b) => a.start - b.start);
    } else if (mode === 'l' && !retime) {
      const d = c.start - orig.start;
      if (d) forEachProp(c, (p) => shiftKeys(p, -d));
    }
    commit();
  };
  window.addEventListener('pointermove', mv);
  window.addEventListener('pointerup', up);
}
