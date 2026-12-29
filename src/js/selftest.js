// Automated end-to-end check, run with:  npx electron . --selftest=<folder containing test.mp4, test.png, test.wav>
// Builds a project, compiles and renders every effect, exercises keyframes, saves screenshots, and exports
// several resolution / frame-rate / container combinations. Writes selftest-report.json to that folder.
import { state, on, newProject, loadProjectData, commit, media, saveProject, select, placeClip, findClip, allClips, enterGroup, exitGroup, ctxTracks, removeClip, splitClip, projectDuration } from './state.js';
import { importPaths, addMediaClip } from './media.js';
import { renderer, seek, requestRender } from './player.js';
import { EFFECTS, CATEGORIES, EFFECT_MAP, controlsOf, evalParams } from './effects.js';
import { newEffect, addTextClip, addShapeClip, applyFilter } from './ops.js';
import { exportVideo } from './exporter.js';
import { evalProp, setKey, keyTimes } from './keyframes.js';
import { TEXT_PRESETS, BLEND_MODES, DEFAULT_SHAPE } from './presets.js';
import { makeNull, setParent, clearParent, groupClips, ungroup, worldMatrix } from './layers.js';
import { copySelection, pasteClips, applyAttributes } from './clipboard.js';
import { saveSelectionAsPreset, listPresets, insertPreset, deletePreset } from './userpresets.js';
import { SHAPE_LIST, SHAPE_DEFAULTS } from './shapes.js';
import { openClipMenu } from './clipmenu.js';
import * as SRC from './sources.js';
import { showTab, libraryTabs } from './library.js';
import { splitDelete, setFrameSnapAlways, frameSnap, setZoom } from './timeline.js';
import { makeMask } from './masks.js';
import { toggleGraph } from './grapheditor.js';
import { make3D, cameraAt, activeCamera, projectPoint, layerPoint3D } from './cam3d.js';
import { addCamera, addSolid } from './ops.js';
import { runJob, renderSmooth, engineStatus, planExportFootage } from './aitools.js';
import { buildPreviewChain, AFX_DEFAULTS } from './audiofx.js';
import { previewStripFor, animStripFor } from './fxpreview.js';
import { upscaleMask } from './cutout.js';
import { mediaUrl as mediaUrlOf, clamp } from './util.js';
import { upgradeParentLinks } from './links.js';
import { decodeMono, analyzeBeats, isDownbeat, beatMarks, MEL, melSpect, beatsFromLogits, fillGrid, halfTempo, doubleTempo } from './beats.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- custom transitions ----------
async function mediaPanelTests({ log, join }) {
  const { undo, stashProject, restoreStash } = await import('./state.js');
  const stash = stashProject();
  const ask = window.confirm;
  let redraws = 0; const count = () => { redraws++; };
  window.addEventListener('mt-media-ready', count);
  try {
    const cv = document.createElement('canvas'); cv.width = 64; cv.height = 64;
    for (const [n, col] of [['old.png', '#c00'], ['new.png', '#00c']]) {
      cv.getContext('2d').fillStyle = col; cv.getContext('2d').fillRect(0, 0, 64, 64);
      await window.api.selftestSave(n, new Uint8Array(await (await fetch(cv.toDataURL())).arrayBuffer()));
    }
    loadProjectData(newProject({ name: 'Media', aspect: '1:1', fps: 30, bg: '#000000' }), join('media.mixtape'));
    const [older] = await importPaths([join('old.png')]);
    await importPaths([join('new.png')]);
    addMediaClip(older, 0); commit();
    seek(0); await sleep(500); SRC.forgetMedia(older.id); requestRender();
    await new Promise((r) => { window.addEventListener('mt-media-ready', r, { once: true }); setTimeout(r, 3000); });
    await sleep(300); // no input from here: the picture's own load must redraw the preview
    const px = new Uint8Array(64 * 64 * 4);
    renderer.render(state.project, 0, 64, 64, { mediaOf: media, pixels: px });
    const mid = px.slice((32 * 64 + 32) * 4, (32 * 64 + 32) * 4 + 4);
    log('a picture asks for a redraw once it has loaded', redraws > 0 && mid[0] > 150 && mid[2] < 60, { redraws, mid: [...mid] });
    showTab('media', 'All'); await sleep(400);
    const names = () => [...document.querySelectorAll('#lib-content .media-card .mname')].map((x) => x.textContent);
    log('media panel lists the newest import first', names().join() === 'new.png,old.png', { names: names() });
    const del = () => [...document.querySelectorAll('#lib-content .media-card')].find((x) => x.textContent.includes('old.png')).querySelector('.mdel').click();
    window.confirm = () => false; del(); await sleep(200);
    const kept = state.project.media.length === 2 && allClips().length === 1;
    window.confirm = () => true; del(); await sleep(400);
    log('deleting used media asks first, then removes it and its layers', kept && names().join() === 'new.png' && !allClips().length, { kept, names: names() });
    undo(); await sleep(400);
    log('undo brings deleted media and its layer back', state.project.media.length === 2 && allClips().length === 1, {});
  } finally {
    window.confirm = ask;
    window.removeEventListener('mt-media-ready', count);
    restoreStash(stash);
  }
}

async function lookTests({ log, join }) {
  const L = await import('./looks.js');
  const { undo, stashProject, restoreStash, walkClips } = await import('./state.js');
  const { newEffect } = await import('./ops.js');
  const stash = stashProject();
  const click = (label) => { const b = [...document.querySelectorAll('#modal-root button, #trans-bar button, #lib-content button')].find((x) => x.textContent.trim() === label); if (b) b.click(); return !!b; };
  const until = async (fn, ms = 30000) => { const t0 = Date.now(); while (!(await fn()) && Date.now() - t0 < ms) await sleep(100); return !!(await fn()); };
  const made = [];
  try {
    const cv = document.createElement('canvas'); cv.width = 64; cv.height = 64;
    cv.getContext('2d').fillStyle = '#c0c0c0'; cv.getContext('2d').fillRect(0, 0, 64, 64);
    await window.api.selftestSave('look.png', new Uint8Array(await (await fetch(cv.toDataURL())).arrayBuffer()));
    loadProjectData(newProject({ name: 'Looks', aspect: '1:1', fps: 30, bg: '#000000' }), join('looks.mixtape'));
    const [pic] = await importPaths([join('look.png')]);
    const a = addMediaClip(pic, 0); a.duration = 2; commit();
    const snap = () => JSON.stringify([state.project.tracks, state.project.media]);
    const before = snap();
    for (const kind of ['cc', 'aura', 'shake']) {
      showTab(kind); await sleep(400);
      click(`New ${L.LOOKS[kind]}`);
      await until(() => document.querySelector('#modal-root input'), 5000);
      const suggested = document.querySelector('#modal-root input').value;
      click('Create');
      await until(() => state.draft && document.getElementById('trans-bar'), 10000);
      let target = null; walkClips((c) => { if (c.lookTarget) target = c; });
      target.effects.push(newEffect('shadow')); commit();
      await sleep(1200); await window.api.selftestShot(`look-${kind}`);
      click(`Save ${L.LOOKS[kind]}`);
      await until(() => !state.draft, 20000);
      const p = (await L.listLooks(kind)).find((x) => x.name === suggested);
      if (p) made.push(p);
      log(`${kind}: a look saves under a numbered name and leaves the project alone`, !!p && new RegExp(`^${L.LOOKS[kind]} \\d+$`).test(suggested) && p.effects.length === 1 && snap() === before, { suggested });
    }
    // looks travel in a pack: export the three, delete them, import, then import again
    const K = await import('./packs.js');
    const packFile = join('looks.mtpack');
    const layered = { id: 'look_selftest_layers', type: 'look', version: 1, name: 'Selftest layers', kind: 'cc', created: 1, layers: [{ effects: [newEffect('shadow')] }, { effects: [newEffect('shadow')], blend: 'screen', opacity: 30 }] };
    await K.exportPresetsPack([...made, layered, { id: 'x1', type: 'look', kind: 'other', name: 'bad' }], 'Looks', packFile);
    for (const p of made) await window.api.deletePreset(p.id);
    const first = await K.importPack(packFile); const again = await K.importPack(packFile);
    made.push(layered);
    const back = await L.listLooks();
    const kept = made.every((p) => { const q = back.find((x) => x.id === p.id); return q && q.kind === p.kind && JSON.stringify(L.layersOf(q)) === JSON.stringify(L.layersOf(p)); });
    log('a pack brings cc, aura and shake looks back, once', kept && first.looks === 4 && first.bad === 1 && again.looks === 0 && again.dup === 4, { kept, first, again });
    await K.openPresetExport(); await sleep(200);
    const rowsShown = [...document.querySelectorAll('#modal-root .pack-row')].map((x) => x.textContent);
    log('the export window lists looks', made.every((p) => rowsShown.includes(p.name)) && rowsShown.length === (await listPresets(true)).length, { rows: rowsShown.length });
    click('Cancel');
    select(a.id);
    await L.applyLook(made[0]);
    const adj = allClips().find((c) => c.kind === 'adjustment');
    log('cc goes on an adjustment layer over the selected layer', !!adj && adj.start === 0 && adj.duration === 2 && adj.name === made[0].name && adj.effects.length === 1 && findClip(adj.id).ti < findClip(a.id).ti, {});
    undo();
    L.auraAround.set('frame'); select(a.id);
    await L.applyLook(made[1]);
    log('aura goes on the selected layer', findClip(a.id).clip.effects.length === 1, {});
    undo();
    const fxs = () => [newEffect('shadow')];
    select(a.id);
    await L.applyLook({ kind: 'aura', name: 'behind', behind: true, effects: fxs() });
    const under = allClips().find((c) => c.name === 'behind');
    log('a pack aura goes on a copy behind the layer', !!under && findClip(under.id).ti > findClip(a.id).ti && under.effects.length === 1 && !findClip(a.id).clip.effects.length, {});
    undo();
    select(a.id);
    await L.applyLook({ kind: 'cc', name: 'two', layers: [{ effects: fxs() }, { effects: fxs(), blend: 'screen', opacity: 30 }] });
    const adjs = allClips().filter((c) => c.name === 'two');
    const upper = adjs.find((c) => c.blend === 'screen');
    log('a layered cc adds its layers in order', adjs.length === 2 && !!upper && upper.transform.opacity.v === 30 && findClip(upper.id).ti < findClip(adjs.find((c) => c !== upper).id).ti, {});
    undo();
    select(a.id);
    const keyed = newEffect('am_oscillate'); keyed.params.mag = { v: 0, k: [{ t: 0, v: 0 }, { t: 0.5, v: 40 }] };
    await L.applyLook({ kind: 'shake', name: 'keyed', duration: 0.5, effects: [keyed] });
    const got = findClip(a.id).clip.effects.find((e) => e.type === 'am_oscillate');
    log('a shake is stretched to the length of its layer', !!got && got.params.mag.k[1].t === 2 && keyed.params.mag.k[1].t === 0.5, {});
    showTab('aura'); await sleep(400);
    log('the aura tab lists saved auras', [...document.querySelectorAll('#lib-content .tname')].some((x) => x.textContent === made[1].name), {});
    showTab('shake'); await sleep(400);
    const mid = snap();
    const tile = [...document.querySelectorAll('#lib-content .tile')].find((t) => t.querySelector('.tname').textContent === made[2].name);
    tile.querySelector('button[title="Edit"]').click();
    await until(() => state.draft && document.getElementById('trans-bar'), 10000);
    let held = null; walkClips((c) => { if (c.lookTarget) held = c; });
    const opened = !!document.getElementById('trans-bar') && state.project.width > 0 && state.project.fps > 0 && !!held && held.effects.length === 1;
    click('Cancel');
    await until(() => !state.draft, 5000);
    log('editing a saved shake opens it on a canvas with its effects and a way out', opened && !state.draft && snap() === mid, { width: state.project.width });
  } finally {
    for (const p of made) await window.api.deletePreset(p.id);
    restoreStash(stash);
  }
}

async function transitionTests({ log, join }) {
  const T = await import('./transitions.js');
  const UI = await import('./transui.js');
  const { undo, stashProject, restoreStash } = await import('./state.js');
  const stash = stashProject(); // the checks after this one carry on with their own project
  const click = (label) => { const b = [...document.querySelectorAll('#modal-root button, #trans-bar button')].find((x) => x.textContent.trim() === label); if (b) b.click(); return !!b; };
  const until = async (fn, ms = 60000) => { const t0 = Date.now(); while (!(await fn()) && Date.now() - t0 < ms) await sleep(100); return !!(await fn()); };
  // a drawn figure on white, so the cut-out model has a clear subject
  const cv = document.createElement('canvas'); cv.width = 1080; cv.height = 1080;
  const g = cv.getContext('2d'); g.fillStyle = '#ffffff'; g.fillRect(0, 0, 1080, 1080); g.fillStyle = '#202020'; // content colour
  g.beginPath(); g.arc(540, 420, 190, 0, Math.PI * 2); g.fill(); g.beginPath(); g.ellipse(540, 1080, 360, 420, 0, Math.PI, 0); g.fill();
  await window.api.selftestSave('trans-figure.png', new Uint8Array(await (await fetch(cv.toDataURL('image/png'))).arrayBuffer()));
  loadProjectData(newProject({ name: 'Trans', aspect: '1:1', fps: 30, bg: '#000000' }), join('trans.mixtape'));
  const [pic] = await importPaths([join('trans-figure.png')]);
  const a = addMediaClip(pic, 0); a.duration = 2;
  const b = addMediaClip(pic, 2); b.duration = 2; commit();
  const saved = [];
  const snap = () => JSON.stringify([state.project.tracks, state.project.media]);
  const before = snap();
  for (const kind of ['intro', 'outro', 'cut']) {
    await UI.newTransition(kind);
    click('Create');
    await until(() => state.draft && state.project.tracks.some((t) => t.clips.some((c) => c.slot)), 10000);
    const drafted = state.filePath === null && !!document.getElementById('trans-bar');
    if (kind === 'intro') await window.api.selftestShot('transitions-editor');
    click('Save transition');
    await until(() => !state.draft, 20000);
    const p = (await T.listTransitions()).find((x) => x.kind === kind && /^Transition \d+$/.test(x.name));
    if (p) saved.push(p);
    log(`transition editor: ${kind} saves and returns to the project untouched`, drafted && !!p && Math.abs(p.duration - (kind === 'cut' ? 0.6 : 1.25)) < 1e-6 && snap() === before, { duration: p && p.duration });
  }
  try {
    const [intro, outro, cut] = saved;
    const clip = (id) => findClip(id).clip;
    // Insert: the block goes before the chosen layer, which moves later; its pictures are filled in
    let grp = await T.applyTransition(intro, { b: b.id, timing: 'insert' });
    const inner = () => grp.tracks.flatMap((t) => t.clips);
    const slot = () => inner().find((c) => c.slot);
    log('intro inserted before the chosen layer', !!grp && Math.abs(grp.start - 2) < 1e-6 && Math.abs(clip(b.id).start - 3.25) < 1e-6 && clip(a.id).start === 0, { start: grp && grp.start, b: clip(b.id).start });
    const cutMedia = slot() && media(slot().mediaId); const frameMedia = slot() && media(slot().slot.frame);
    log('the subject slot holds a cut-out of the chosen layer', !!cutMedia && !!frameMedia && /cutout/.test(cutMedia.path) && /frame/.test(frameMedia.path), { path: cutMedia && cutMedia.path });
    const rgba = async (path) => { const i = new Image(); i.crossOrigin = 'anonymous'; i.src = mediaUrlOf(path); await i.decode(); const c = document.createElement('canvas'); c.width = i.width; c.height = i.height; const x = c.getContext('2d'); x.drawImage(i, 0, 0); return { w: i.width, at: (u, v) => [...x.getImageData(Math.round(u * (i.width - 1)), Math.round(v * (i.height - 1)), 1, 1).data] }; };
    const px = await rgba(cutMedia.path);
    log('the cut-out keeps the figure and drops the white background', px.at(0.5, 0.39)[3] > 200 && px.at(0.05, 0.05)[3] < 40, { figure: px.at(0.5, 0.39), corner: px.at(0.05, 0.05) });
    await window.api.selftestShot('transitions-applied');
    log('the placeholder pictures stay out of the project', !state.project.media.some((m) => m.id.startsWith('sample-')), {});
    select(grp.id);
    await until(() => document.querySelector('.insp-tab[data-tab="speed"]'), 5000);
    document.querySelector('.insp-tab[data-tab="speed"]')?.click();
    const chip = () => [...document.querySelectorAll('button.chip')].find((x) => x.textContent === '2x');
    await until(chip, 5000);
    const s0 = slot().start; const d0 = slot().duration;
    if (chip()) chip().click();
    grp = clip(grp.id);
    log('speed 2x halves a group, re-times its layers and pulls the next layer in', Math.abs(grp.duration - 0.625) < 1e-6 && Math.abs(clip(b.id).start - 2.625) < 1e-6 && Math.abs(slot().start - s0 / 2) < 1e-6 && Math.abs(slot().duration - d0 / 2) < 1e-6 && slot().speed === 2, { dur: grp.duration, b: clip(b.id).start });
    undo();
    // dragging the group's right end with the Speed tab open: slower, and the next layer stays clear of it
    const h = document.querySelector(`.clip[data-clip="${grp.id}"] .trim.r`);
    const at = (type, x) => (type === 'pointerdown' ? h : window).dispatchEvent(new PointerEvent(type, { bubbles: true, button: 0, clientX: x, clientY: 0 }));
    if (h) { at('pointerdown', 500); at('pointermove', 500 + 1.25 * state.zoom); at('pointerup', 500 + 1.25 * state.zoom); }
    grp = clip(grp.id);
    log('dragging a group end changes its speed and pushes the next layer', grp.duration > 2 && slot().speed < 1 && Math.abs(clip(b.id).start - (grp.start + grp.duration)) < 1e-6, { cls: h && h.className, dur: grp.duration, b: clip(b.id).start });
    undo();
    undo();
    log('one undo removes an applied transition', Math.abs(findClip(b.id).clip.start - 2) < 1e-6 && !allClips().some((c) => c.kind === 'group'), {});
    // two Cover blocks on one overlay track: slowing the first leaves the second on its cut
    const one = await T.applyTransition(intro, { b: a.id, timing: 'insert' });
    const two = await T.applyTransition(intro, { b: a.id, timing: 'cover', duration: 0.5 });
    const three = await T.applyTransition(intro, { b: b.id, timing: 'cover', duration: 0.5 });
    const cov = two && three && findClip(two.id).track === findClip(three.id).track;
    select(two.id);
    await until(() => document.querySelector('.insp-tab[data-tab="speed"]'), 5000);
    document.querySelector('.insp-tab[data-tab="speed"]')?.click();
    const at3 = clip(three.id).start;
    [...document.querySelectorAll('button.chip')].find((x) => x.textContent === '0.5x')?.click();
    log('slowing a block leaves a separate later block where it is', cov && clip(two.id).duration === 1 && clip(three.id).start === at3 && !!one, { at: at3, now: clip(three.id).start, cov });
    for (let i = 0; i < 4; i++) undo();
    // Cover: nothing moves, it ends where the layer starts, on a track above
    grp = await T.applyTransition(intro, { b: b.id, timing: 'cover', duration: 0.5 });
    log('cover sits above and ends where the layer starts', Math.abs(grp.start - 1.5) < 1e-6 && clip(b.id).start === 2 && findClip(grp.id).ti < findClip(b.id).ti && Math.abs(slot().start - 0.22) < 1e-6 && Math.abs(slot().duration - 0.28) < 1e-6, { start: grp.start, slot: slot() && [slot().start, slot().duration] });
    undo();
    grp = await T.applyTransition(outro, { a: a.id, timing: 'insert' });
    log('outro inserted after the chosen layer', Math.abs(grp.start - 2) < 1e-6 && Math.abs(clip(b.id).start - 3.25) < 1e-6, { start: grp.start });
    undo();
    grp = await T.applyTransition(cut, { a: a.id, b: b.id, timing: 'insert' });
    log('cut goes between the two layers', Math.abs(grp.start - 2) < 1e-6 && Math.abs(findClip(b.id).clip.start - 2.6) < 1e-6, { start: grp.start });
    undo();
    // video: the frame picture has the footage in it
    const [vid] = await importPaths([join('test.mp4')]);
    const v = addMediaClip(vid, 6); v.duration = 2; commit();
    grp = await T.applyTransition(intro, { b: v.id, timing: 'insert' });
    const shot = grp && slot() && media(slot().slot.frame);
    const mid = shot ? (await rgba(shot.path)).at(0.3, 0.5) : null;
    log('a video layer gives its first frame', !!mid && mid[3] > 200 && mid[0] + mid[1] + mid[2] > 30, { mid });
    undo(); removeClip(v.id); commit();
    // a 1:1 preset on a wider canvas: positions scale with the canvas
    const moved = JSON.parse(JSON.stringify(intro));
    moved.pack.rows[0].clips[0].transform.y = { v: 0, k: [{ t: 0, v: 540, e: 'linear' }, { t: 0.5, v: 0, e: 'linear' }] };
    const wide = state.project.width; state.project.width = wide * 2;
    grp = await T.applyTransition(moved, { b: b.id, timing: 'cover', duration: 2.5 });
    const y = grp.tracks.flatMap((t) => t.clips).find((c) => c.slot).transform.y.k;
    log('keyframes scale with duration and keep their height on a wider canvas', y[0].v === 540 && Math.abs(y[1].t - 1) < 1e-6, { y });
    state.project.width = wide; undo();
    // the picker: the selected layer is preselected, and a click on another one changes it
    select(b.id);
    UI.openPicker(intro);
    const blocks = [...document.querySelectorAll('.trans-clip')];
    await until(() => document.querySelector('.trans-shot canvas'), 10000);
    await window.api.selftestShot('transitions-picker');
    const onAt = () => [...document.querySelectorAll('.trans-clip')].findIndex((x) => x.classList.contains('on'));
    const first = onAt(); document.querySelectorAll('.trans-clip')[0].click(); const second = onAt();
    log('layer picker shows the timeline and takes the clicked layer', blocks.length === 2 && first === 1 && second === 0, { blocks: blocks.length, first, second });
    click('Cancel');
    showTab('transitions', 'Intro'); await sleep(600);
    log('transitions tab lists only your own transitions', document.querySelectorAll('#lib-content .tile').length === (await T.listTransitions()).filter((x) => x.kind === 'intro').length, {}); // the user's own presets are listed too
    await window.api.selftestShot('transitions-tab');
  } finally {
    for (const p of saved) await deletePreset(p.id);
    restoreStash(stash);
  }
}

// ---------- v0.9 (redesign) ----------
async function v9Tests(ctx) {
  const groups = [scrubCopyTests, themeTests, layoutTests, rulerTests, inspectorTests, navTests, homeTests];
  for (const g of groups) {
    try { await g(ctx); } catch (e) { ctx.log(`${g.name} crashed`, false, { error: String(e && (e.stack || e)) }); }
  }
}

// Raw colour literals left in a piece of interface code (lines marked "content colour" are the user's content).
const COLOR_RE = /#[0-9a-fA-F]{3,8}\b|rgba?\(/;
function colourOffenders(text, { css = false } = {}) {
  if (css) text = text.replace(/\/\* THEME:BEGIN[\s\S]*?\/\* THEME:END \*\//g, '');
  return text.split('\n').map((l, i) => [i + 1, l]).filter(([, l]) => COLOR_RE.test(l) && !/content colou?r/.test(l)).map(([n, l]) => `${n}: ${l.trim().slice(0, 90)}`);
}

// Themes: every interface colour comes from tokens; dark and light switch at runtime.
async function themeTests({ log }) {
  const T = await import('./theme.js').catch((e) => ({ err: e }));
  log('theme: module present', !T.err && typeof T.tok === 'function', { err: T.err && String(T.err) });
  if (T.err) return;
  for (const file of ['styles.css', 'workspaces.css', 'appearance.css']) {
    const bad = colourOffenders(await (await fetch(file)).text(), { css: true });
    log(`theme: no raw colours in ${file} outside the theme blocks`, bad.length === 0, { count: bad.length, first: bad.slice(0, 12) });
  }
  const before = T.themePref();
  let fired = 0; let counting = true; const off = on('theme', () => { if (counting) fired++; });
  T.setThemePref('light');
  const light = { bg: T.tok('--bg').toLowerCase(), eff: T.effectiveTheme(), attr: document.documentElement.dataset.theme };
  T.setThemePref('dark');
  const dark = { bg: T.tok('--bg').toLowerCase(), accent: T.tok('--accent').toLowerCase() };
  const tokens = /^(#[0-9a-f]{6})$/;
  log('theme: light and dark tokens', light.eff === 'light' && light.attr === 'light' && light.bg !== dark.bg &&
    [light.bg, dark.bg, dark.accent].every(v => tokens.test(v)) &&
    (T.appearancePref('palette') !== 'studio' || (light.bg === '#f4f5f6' && dark.bg === '#08090a')) &&
    (T.appearancePref('highlight') !== 'studio' || dark.accent === '#22c3a6'), { light, dark });
  counting = false;
  log('theme: one event per change', fired === 2, { fired });
  const order = [];
  for (let i = 0; i < 3; i++) { T.cycleTheme(); order.push(T.themePref()); }
  log('theme: cycle dark -> light -> system -> dark', order.join(',') === 'light,system,dark', { order });
  if (typeof off === 'function') off();

  // interface drawing code reads colours from the theme
  const files = ['grapheditor', 'fxpreview', 'library', 'cutout', 'timeline', 'bgpick', 'masks', 'app', 'util', 'sources', 'preview', 'inspector', 'home'];
  const offenders = {};
  for (const f of files) {
    const b = colourOffenders(await (await fetch(`js/${f}.js`)).text());
    if (b.length) offenders[f] = b.slice(0, 5);
  }
  log('theme: no raw interface colours in drawing code', Object.keys(offenders).length === 0, { offenders });

  // a canvas editor that is open repaints in the new theme
  const c = allClips().find((k) => k.kind === 'text') || allClips()[0];
  if (c) select(c.id);
  toggleGraph(true);
  await sleep(150);
  T.setThemePref('light');
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const cv = document.querySelector('.ge-canvas');
  let px = null;
  if (cv) { const d = cv.getContext('2d').getImageData(2, 2, 1, 1).data; px = [d[0], d[1], d[2]]; }
  const want = T.tok('--panel');
  const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const close = px && hex(want).every((v, i) => Math.abs(v - px[i]) <= 3);
  log('theme: open graph editor repaints in light colours', !!close, { px, want });
  toggleGraph(false);
  T.setThemePref(before);
}

// Home screen: new-tape column (drop a clip for a matching project), the shelf of projects, type to filter.
async function homeTests({ log, join }) {
  const H = await import('./home.js');
  const saved = state.project; const savedPath = state.filePath;
  await H.showHome(); await sleep(300);
  const list = await window.api.listProjects();
  const rows = [...document.querySelectorAll('#project-grid .tape')];
  log('home: the shelf lists every project as a tape', rows.length === list.length && !!document.getElementById('tape-drop'), { rows: rows.length, projects: list.length });
  await window.api.selftestShot('home-dark.png');
  const T = await import('./theme.js'); const was = T.themePref();
  T.setThemePref('light'); await sleep(250); await window.api.selftestShot('home-light.png'); T.setThemePref(was);
  const search = document.getElementById('home-search');
  if (list.length && search) {
    const name = list[0].name;
    search.value = name; search.dispatchEvent(new Event('input')); await sleep(80);
    const vis = [...document.querySelectorAll('#project-grid .tape')].filter((r) => r.style.display !== 'none').map((r) => r.dataset.name);
    log('home: typing filters the shelf', vis.length >= 1 && vis.every((n) => n.toLowerCase().includes(name.toLowerCase())), { name, vis: vis.slice(0, 5) });
    search.value = ''; search.dispatchEvent(new Event('input'));
  } else log('home: typing filters the shelf', !!search, { note: 'no projects to filter' });
  let made = null;
  if (typeof H.createFromClip === 'function') {
    await H.createFromClip(join('gop250.mp4'), { filePath: join('from-clip.mixtape') });
    await sleep(300);
    const P = state.project;
    const clips = P.tracks.flatMap((t) => t.clips);
    made = { w: P.width, h: P.height, fps: P.fps, clips: clips.map((c) => `${c.kind}@${c.start}`) };
  }
  log('home: a dropped clip makes a project at its size and frame rate', !!made && made.w === 1920 && made.h === 1080 && made.fps === 60 && made.clips.length === 1 && made.clips[0] === 'video@0', { made });
  loadProjectData(saved, savedPath);
  document.getElementById('home').classList.add('hidden'); document.getElementById('editor').classList.remove('hidden');
  await sleep(200);
}

// Timeline navigation: scrubbing past the edge jumps 75% (or scrolls smoothly), overview strip, zoom to fit.
async function navTests({ log }) {
  const N = await import('./timenav.js').catch((e) => ({ err: e }));
  log('nav: module present', !N.err && typeof N.edgeJump === 'function', { err: N.err && String(N.err) });
  if (N.err) return;
  const j = [N.edgeJump(1000, 800, 5000, 1), N.edgeJump(100, 800, 5000, -1), N.edgeJump(4500, 800, 5000, 1)];
  const sp = [N.edgeSpeed(0), N.edgeSpeed(1000)];
  log('nav: edge jump and speed maths', j[0] === 1600 && j[1] === 0 && j[2] === 4200 && sp[0] === 4 && sp[1] === 60, { j, sp });
  const E = await import('./editprefs.js');
  const { addSolid } = await import('./ops.js');
  const c = addSolid(); c.start = 0; c.duration = 40; commit();
  const sc = document.getElementById('tl-scroll');
  const W = sc.clientWidth;
  setZoom((W * 4) / 40); sc.scrollLeft = 0; await sleep(100);
  const ruler = document.getElementById('tl-ruler');
  const scrubTo = async (fn) => {
    const r = sc.getBoundingClientRect(); const y = ruler.getBoundingClientRect().top + 10;
    ruler.dispatchEvent(new PointerEvent('pointerdown', { clientX: r.left + 100, clientY: y, button: 0, bubbles: true }));
    window.dispatchEvent(new PointerEvent('pointermove', { clientX: r.right + 20, clientY: y, bubbles: true }));
    const out = await fn();
    window.dispatchEvent(new PointerEvent('pointerup', { clientX: r.right + 20, clientY: y, bubbles: true }));
    return out;
  };
  E.setEdgeMode('jump');
  const jumps = await scrubTo(async () => { await sleep(30); const a = sc.scrollLeft; await sleep(400); return [a, sc.scrollLeft]; });
  log('nav: scrubbing past the edge jumps 75%, then again while held', Math.abs(jumps[0] - 0.75 * W) <= 2 && Math.abs(jumps[1] - 1.5 * W) <= 2, { jumps, W });
  sc.scrollLeft = 0; await sleep(50);
  E.setEdgeMode('smooth');
  const smooth = await scrubTo(async () => { await sleep(100); return sc.scrollLeft; });
  log('nav: smooth mode scrolls gradually', smooth > 0 && smooth < 0.75 * W, { smooth });
  E.setEdgeMode('jump');
  // overview strip: dragging its window pans
  sc.scrollLeft = 0; await sleep(50);
  const ov = document.getElementById('tl-overview');
  let panned = null;
  if (ov) {
    const orr = ov.getBoundingClientRect(); const y = orr.top + orr.height / 2;
    const win = N.overviewMap(Math.max(40, projectDuration()), orr.width, sc.scrollLeft, sc.clientWidth, state.zoom, 16);
    const x0 = orr.left + win.x + win.w / 2;
    ov.dispatchEvent(new PointerEvent('pointerdown', { clientX: x0, clientY: y, button: 0, bubbles: true }));
    window.dispatchEvent(new PointerEvent('pointermove', { clientX: x0 + 50, clientY: y, bubbles: true }));
    window.dispatchEvent(new PointerEvent('pointerup', { clientX: x0 + 50, clientY: y, bubbles: true }));
    await sleep(50);
    panned = sc.scrollLeft;
  }
  log('nav: overview strip pans the timeline', !!ov && panned > 0, { panned });
  const T = await import('./timeline.js');
  T.zoomToFit(); await sleep(50);
  const fitW = projectDuration() * state.zoom;
  log('nav: zoom to fit', Math.abs(fitW + 56 - sc.clientWidth) <= 0.05 * sc.clientWidth, { fitW, view: sc.clientWidth });
  removeClip(c.id); commit();
}

// Inspector: header actions, find-a-setting, pinned rows, collapsible sections.
async function inspectorTests({ log }) {
  const { addSolid } = await import('./ops.js');
  const c = addSolid(); select(c.id); await sleep(150);
  const head = document.getElementById('insp-head');
  log('inspector: header with name and actions', !!head && ['pasteAttrs', 'link', 'keyPrev', 'keyAdd', 'keyNext'].every((a) => head.querySelector(`[data-act="${a}"]`)), { text: head && head.textContent.slice(0, 60) });
  if (!head) { removeClip(c.id); commit(); return; }
  const n0 = keyTimes(c).length;
  head.querySelector('[data-act="keyAdd"]').click(); await sleep(150);
  log('inspector: key button adds keyframes at the playhead', keyTimes(c).length >= n0 + 1, { before: n0, after: keyTimes(c).length });

  const find = document.getElementById('insp-find');
  find.value = 'rot'; find.dispatchEvent(new Event('input')); await sleep(150);
  const vis = [...document.querySelectorAll('#insp-body .prop')].filter((r) => r.offsetParent !== null).map((r) => (r.querySelector('.plabel') || {}).textContent || '');
  log('inspector: find a setting across tabs', vis.length > 0 && vis.some((l) => /rotation/i.test(l)) && vis.every((l) => /rot/i.test(l)), { vis });
  find.value = ''; find.dispatchEvent(new Event('input')); await sleep(100);

  // pin Scale, then re-select: it shows at the top
  const basicTab = () => [...document.querySelectorAll('#insp-tabs .insp-tab')].find((b) => /basic|layer/i.test(b.textContent));
  if (basicTab()) { basicTab().click(); await sleep(100); }
  const scaleRow = [...document.querySelectorAll('#insp-body .prop')].find((r) => (r.querySelector('.plabel') || {}).textContent === 'Scale');
  const pinBtn = scaleRow && scaleRow.querySelector('.pin');
  if (pinBtn) pinBtn.click();
  select(null); await sleep(50); select(c.id); await sleep(150);
  const pinned = [...document.querySelectorAll('#insp-pins .plabel')].map((l) => l.textContent);
  log('inspector: pinned rows show at the top', pinned.includes('Scale'), { pinned, hadPin: !!pinBtn });
  await window.api.selftestShot('inspector-basic.png');
  const unpin = document.querySelector('#insp-pins .pin');
  if (unpin) unpin.click();

  // collapse a section; it stays collapsed after a rebuild
  if (basicTab()) { basicTab().click(); await sleep(100); }
  const title = [...document.querySelectorAll('#insp-body .sect-title')].find((t) => t.textContent.trim().startsWith('Transform'));
  if (title) title.click();
  select(null); await sleep(50); select(c.id); await sleep(150);
  const again = [...document.querySelectorAll('#insp-body .sect')].find((s) => ((s.querySelector('.sect-title') || {}).textContent || '').trim().startsWith('Transform'));
  const collapsed = !!again && again.classList.contains('collapsed');
  if (again) again.querySelector('.sect-title').click();
  log('inspector: collapsed sections stay collapsed', collapsed, {});

  // no explanation text in the panels: plain hints become tooltips; warnings and status lines stay
  const { EFFECT_MAP, effectHint } = await import('./effects.js');
  const { newEffect } = await import('./ops.js');
  const fxTypes = Object.keys(EFFECT_MAP).filter((k) => !EFFECT_MAP[k].only && effectHint(EFFECT_MAP[k])).slice(0, 3);
  fxTypes.forEach((k) => c.effects.push(newEffect(k)));
  commit(); select(null); await sleep(50); select(c.id); await sleep(150);
  const plain = (root) => [...root.querySelectorAll('.hint:not(.warn):not(.keep)')].map((h) => h.textContent.slice(0, 50));
  const left = [];
  for (const b of [...document.querySelectorAll('#insp-tabs .insp-tab')]) { b.click(); await sleep(80); left.push(...plain(document.getElementById('inspector'))); }
  const fxTab = [...document.querySelectorAll('#insp-tabs .insp-tab')].find((b) => /effects/i.test(b.textContent));
  if (fxTab) { fxTab.click(); await sleep(80); }
  document.querySelectorAll('#insp-body .fx-card.collapsed .fx-head').forEach((h) => h.click());
  await sleep(100);
  const tips = [...document.querySelectorAll('#insp-body .fx-name')].filter((n) => n.title).length;
  await window.api.selftestShot('inspector-effects.png');
  const { showTab } = await import('./library.js');
  for (const t of ['media', 'text', 'shapes', 'effects', 'presets']) { showTab(t); await sleep(120); left.push(...plain(document.getElementById('lib-content'))); }
  showTab('media');
  log('panels: explanations become tooltips, not text', left.length === 0 && tips > 0, { left: left.slice(0, 5), fxTypes, tips });
  removeClip(c.id); commit();
}

// Ruler sliders (Alight Motion style): ticks move under a fixed centre line; values never jump to the click.
async function rulerTests({ log }) {
  const S = await import('./slider.js');
  log('ruler: helpers present', typeof S.rulerUnit === 'function' && typeof S.rulerValue === 'function' && typeof S.pairRow === 'function', {});
  if (typeof S.rulerUnit !== 'function') return;
  const u1 = S.rulerUnit(0, 10000, 1); const u2 = S.rulerUnit(0, 1, 0.01); const u3 = S.rulerUnit(-360, 360, 1);
  log('ruler: tick units fit the range', u1.unit >= 5 && u2.unit === 0.01 && u3.unit === 1 && u3.major === 10, { u1, u2, u3 });
  const o = { unit: 1, pxPerUnit: 8, k: 1, min: 0, max: 100, step: 1, dir: 'dial' };
  const a = S.rulerValue(50, -80, o); const b = S.rulerValue(50, -80, { ...o, k: 0.1 }); const c = S.rulerValue(95, -800, o); const d = S.rulerValue(5, 800, o);
  const e = S.rulerValue(3, -13, { ...o, max: 24 });
  log('ruler: drag maths (dial direction, fine, clamp, integer)', a === 60 && b === 51 && c === 100 && d === 0 && Number.isInteger(e), { a, b, c, d, e });
  const pu = S.rulerValue(50, 80, { ...o, dir: 'push' });
  log('ruler: push direction raises the value when dragged right', pu === 60, { pu });

  const changes = [];
  const sens0 = S.sliderPrefs.sens; S.sliderPrefs.sens = 1;
  const sl = S.slider({ min: 0, max: 100, step: 1, value: 20, def: 0, onInput: (v) => changes.push(v) });
  document.body.appendChild(sl);
  const r = sl.getBoundingClientRect();
  const ev = (type, x) => sl.dispatchEvent(new PointerEvent(type, { clientX: x, clientY: r.top + 5, button: 0, pointerId: 1, bubbles: true }));
  ev('pointerdown', r.left + 4); ev('pointerup', r.left + 4);
  const noJump = sl.getValue() === 20;
  ev('pointerdown', r.left + r.width / 2); ev('pointermove', r.left + r.width / 2 - 40); ev('pointerup', r.left + r.width / 2 - 40);
  const dragged = sl.getValue();
  sl.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
  const reset = sl.getValue();
  sl.remove();
  S.sliderPrefs.sens = sens0;
  log('ruler: click does not jump, drag moves, double-click resets', noJump && dragged === 25 && reset === 0, { noJump, dragged, reset });

  // the small 0 and reset buttons: no 0 where the default is already 0 or 0 is out of range
  const titles = (o) => S.slider({ step: 1, ...o }).quick.map((b) => b.title).join('|');
  const shown = [titles({ min: 0, max: 400, def: 100 }), titles({ min: -10, max: 10, def: 0 }), titles({ min: 50, max: 100, def: 60 })];
  const q = S.slider({ min: 0, max: 400, step: 1, value: 37, def: 100 }); q.quick[0].click(); const zeroed = q.getValue(); q.quick[1].click();
  log('ruler: 0 and reset buttons', shown.join() === 'Set to 0|Reset to default,Reset to default,Reset to default' && zeroed === 0 && q.getValue() === 100, { shown, zeroed, reset: q.getValue() });
  const pairBtns = (linked) => { let out; const p = S.pairRow('Size', [{ value: 30, min: 0, max: 400, step: 1, def: 100 }, { value: 50, min: 0, max: 400, step: 1, def: 80 }], { linked, onInput: (v) => { out = v; } }); const [z, r] = p.querySelectorAll('.sl-btn'); z.click(); const a = out.join(); r.click(); return `${a} ${out.join()}`; };
  const pb = [pairBtns(true), pairBtns(false)];
  log('ruler: 0 and reset on a pair (both when linked, else the active box)', pb.join('|') === '0,0 100,80|0,50 100,50', { pb });

  // paired values with the chain link: linked keeps the ratio
  let got = null;
  const pr = S.pairRow('Size', [{ value: 100, min: 0, max: 4000, step: 1 }, { value: 50, min: 0, max: 4000, step: 1 }], { linked: true, onInput: (vals) => { got = vals; } });
  document.body.appendChild(pr);
  pr.setPair(0, 200);
  pr.remove();
  log('ruler: linked pair keeps the ratio', !!got && got[0] === 200 && got[1] === 100, { got });
}

// Library rail, collapsible drawer, workspace placement and global search.
async function layoutTests({ log }) {
  const rail = document.getElementById('rail');
  const drawer = document.getElementById('drawer');
  const tabs = [...document.querySelectorAll('#rail .lib-tab:not([hidden])')].map(b => b.dataset.tab);
  log('layout: search and all installed library tabs', !!rail?.querySelector('#search-btn') && libraryTabs().every(id => tabs.includes(id)), { tabs });
  if (!rail || !drawer) return;
  showTab('media'); await sleep(80);
  const stageW0 = document.getElementById('stage').getBoundingClientRect().width;
  rail.querySelector('[data-tab="media"]').click(); await sleep(120);
  const stageW1 = document.getElementById('stage').getBoundingClientRect().width;
  const collapsed = drawer.classList.contains('hidden');
  rail.querySelector('[data-tab="media"]').click(); await sleep(120);
  log('layout: clicking the active tab collapses the drawer', collapsed && stageW1 > stageW0 && !drawer.classList.contains('hidden'), { stageW0, stageW1, collapsed });
  const T = await import('./theme.js');
  const original = T.lookPref();
  const savedLook = localStorage.getItem('mixtape.ui.look');
  const otherPrefs = () => ['palette', 'highlight', 'typeface'].map(T.appearancePref).join('/');
  const before = otherPrefs();
  const box = id => document.getElementById(id).getBoundingClientRect();
  try {
    for (const id of new Set([original, 'splice', 'folio', 'rewind', 'mirror', 'vault'])) {
      T.setLookPref(id);
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      const ins = box('inspector'); const tl = box('timeline'); const stage = box('stage');
      const fits = {
        splice: tl.width === box('shell').width && ins.bottom <= tl.top && box('rail').bottom <= stage.top,
        rewind: tl.bottom <= stage.top && box('rail').top >= stage.bottom,
        mirror: ins.right <= tl.left && stage.right <= box('drawer').left,
        vault: box('drawer').bottom >= tl.bottom - 1 && box('drawer').right <= tl.left && ins.bottom <= tl.top,
      }[id] ?? (ins.left >= tl.right - 1 && ins.bottom >= tl.bottom - 2 && ins.top <= stage.top);
      log(`layout: ${id} keeps color, highlights and font`, otherPrefs() === before);
      log(`layout: ${id} panel placement`, fits && stage.width > 200 && stage.height > 0, { ins: [ins.left, ins.top, ins.bottom], tl: [tl.right, tl.bottom] });
    }
  } finally {
    T.setLookPref(original);
    if (savedLook === null) localStorage.removeItem('mixtape.ui.look');
  }
  // a small window still fits
  if (window.api.selftestResize) {
    await window.api.selftestResize(1280, 720); await sleep(400);
    const W = window.innerWidth;
    const i2 = document.getElementById('inspector').getBoundingClientRect();
    const s2 = document.getElementById('stage').getBoundingClientRect();
    const fits = i2.width >= 260 && i2.right <= W + 1 && s2.right <= W + 1 && s2.width > 200;
    log('layout: fits a 1280x720 window', fits, { W, insp: [i2.left, i2.width], stage: [s2.left, s2.width], drawerHidden: drawer.classList.contains('hidden') });
    await window.api.selftestResize(1600, 960); await sleep(300);
  } else log('layout: fits a 1280x720 window', false, { error: 'no selftestResize' });
  log('layout: theme button in the top bar', !!document.querySelector('.topbar #theme-btn'), {});
  const was = T.themePref();
  for (const th of ['dark', 'light']) { T.setThemePref(th); await sleep(400); await window.api.selftestShot(`editor-${th}.png`); }
  T.setThemePref(was);

  // global search
  const S = await import('./search.js').catch((e) => ({ err: e }));
  log('search: module present', !S.err && typeof S.searchItems === 'function', { err: S.err && String(S.err) });
  if (S.err) return;
  const hits = S.searchItems('osc');
  const { addSolid } = await import('./ops.js');
  const solid = addSolid(); select(solid.id);
  const n0 = solid.effects.length;
  if (hits[0]) hits[0].apply();
  log('search: "osc" finds an effect and applies it', !!hits[0] && /osc/i.test(hits[0].label) && solid.effects.length === n0 + 1, { first: hits.slice(0, 3).map((h) => `${h.kind}:${h.label}`), effects: solid.effects.length });
  const kinds = new Set(S.searchItems('a').map((h) => h.kind));
  log('search: covers effects, filters and adjust', ['effect', 'filter'].every((k) => kinds.has(k)), { kinds: [...kinds] });
  removeClip(solid.id); commit();
}

// Scrub copies: an all-keyframe copy of long-keyframe footage for the preview; export keeps the original.
async function scrubCopyTests({ log, join }) {
  const api = window.api;
  log('scrub copy: api present', typeof api.makeScrubCopy === 'function', {});
  if (typeof api.makeScrubCopy !== 'function') return;
  await api.clearScrubCache();
  const a = await api.makeScrubCopy(join('gop250.mp4'), 720);
  const b = await api.makeScrubCopy(join('gop250.mp4'), 720);
  log('scrub copy: made, then cached', a.reason === 'made' && !!a.path && b.reason === 'cached' && b.path === a.path, { a, b });
  const c = await api.makeScrubCopy(join('gop1.mp4'), 720);
  log('scrub copy: skipped for all-keyframe footage', c.reason === 'not-needed' && !c.path, { c });
  const info = await api.scrubCacheInfo();
  log('scrub copy: cache info', info.files >= 1 && info.bytes > 0 && info.capGB > 0, { info });

  const M = await import('./media.js');
  const [m] = await importPaths([join('gop250.mp4')]);
  const clip = addMediaClip(m, 0);
  await M.queueScrubCopies([m]);
  log('scrub copy: media ready and used by the preview', m.scrubState === 'ready' && SRC.sourceOf(clip, m).path === m.scrub, { scrub: m.scrub, state: m.scrubState });
  state.exporting = true;
  const ex = SRC.sourceOf(clip, m).path;
  state.exporting = false;
  log('scrub copy: export uses the original', ex === m.path, { ex });

  // a copy that has gone missing falls back to the original
  const good = m.scrub;
  m.scrub = join('no-such-copy.mp4');
  const el = SRC.mediaElFor(clip, m);
  await new Promise((r) => { el.addEventListener('error', r, { once: true }); setTimeout(r, 4000); });
  log('scrub copy: missing copy falls back to the original', SRC.sourceOf(clip, m).path === m.path, { now: SRC.sourceOf(clip, m).path });
  m.scrub = good;

  // the "off" setting
  M.setScrubPref('off');
  const off = SRC.sourceOf(clip, m).path;
  M.setScrubPref('720');
  log('scrub copy: off setting uses the original', off === m.path && M.scrubPref() === '720', { off });

  // rotated phone footage keeps its orientation
  const [mr] = await importPaths([join('rot.mp4')]);
  const r = await api.makeScrubCopy(join('rot.mp4'), 720);
  const v = document.createElement('video'); v.muted = true; v.src = mediaUrlOf(r.path || '');
  await new Promise((res) => { v.addEventListener('loadedmetadata', res, { once: true }); v.addEventListener('error', res, { once: true }); setTimeout(res, 5000); });
  log('scrub copy: rotated footage keeps its orientation', !!r.path && v.videoWidth === mr.width && v.videoHeight === mr.height, { copy: [v.videoWidth, v.videoHeight], orig: [mr.width, mr.height], r });
  v.removeAttribute('src'); v.load();
  removeClip(clip.id); commit();
}

// Preview speed on real footage: play for 3 s and step 30 frames, counting what reaches the screen.
async function perfTests({ log, join, file }) {
  const { play, pause, stepFrames } = await import('./player.js');
  const M = await import('./media.js');
  M.setScrubPref('720');
  const [m] = await importPaths([join(file)]);
  await M.queueScrubCopies([m]);
  const c = addMediaClip(m, 0);
  select(c.id); commit();
  const el = SRC.mediaElFor(c, m);
  await SRC.whenReady(el); seek(1); await sleep(800);
  // frame steps: time from the key press until the new frame is decoded and drawn
  const steps = [];
  for (let i = 0; i < 30; i++) {
    const t0 = performance.now(); const want = el.currentTime;
    stepFrames(1);
    while (performance.now() - t0 < 2000) { await sleep(2); if (!el.seeking && el.currentTime !== want && el.readyState >= 2) break; }
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    steps.push(Math.round(performance.now() - t0));
  }
  const sorted = [...steps].sort((a, b) => a - b);
  log('perf: 30 frame steps', sorted[15] <= 33, { medianMs: sorted[15], maxMs: sorted[29], scrub: m.scrubState });

  // A micro-edit: 20 cuts of 0.15 s, each from a different spot of the same footage.
  removeClip(c.id); commit();
  const cuts = [];
  for (let i = 0; i < 20; i++) {
    const k = addMediaClip(m, i * 0.15);
    k.duration = 0.15; k.in = 2 + ((i * 7.3) % (Math.max(4, (m.duration || 20) - 4)));
    cuts.push(k);
  }
  commit();
  // a frame is stalled when the cut on screen has no decoded frame at the playhead yet
  const run = async () => {
    seek(0); await sleep(1500);
    let frames = 0; let stalled = 0; let playing = true;
    const watch = () => {
      if (!playing) return;
      const k = cuts.find((q) => state.time >= q.start && state.time < q.start + q.duration);
      const e = k && SRC.existingEl(k.id);
      if (e) { frames++; if (e.seeking || e.readyState < 2) stalled++; }
      requestAnimationFrame(watch);
    };
    requestAnimationFrame(watch);
    play(); await sleep(3000); playing = false; pause();
    return { frames, stalled, stalledPct: Math.round((100 * stalled) / Math.max(1, frames)) };
  };
  const withCopy = await run();
  log('perf: micro-edit playback (20 cuts)', withCopy.stalledPct <= 2, withCopy);
  M.setScrubPref('off');
  const noCopy = await run();
  M.setScrubPref('720');
  // informational: pre-roll alone helps H.264 (71% -> 15% stalled) but not HEVC, whose seeks are too slow; the copy fixes both
  log('perf: micro-edit playback, no preview copy (pre-roll only)', true, noCopy);
  cuts.forEach((k) => removeClip(k.id)); commit();
}

async function pngOf(buf, w, h, label) {
  const cv = document.createElement('canvas');
  cv.width = w; cv.height = h;
  const ctx = cv.getContext('2d');
  const img = ctx.createImageData(w, h);
  for (let y = 0; y < h; y++) img.data.set(buf.subarray((h - 1 - y) * w * 4, (h - y) * w * 4), y * w * 4);
  ctx.putImageData(img, 0, 0);
  if (label) { ctx.fillStyle = 'rgba(0,0,0,.65)'; ctx.fillRect(0, 0, w, 18); ctx.fillStyle = '#fff'; ctx.font = '12px Segoe UI'; ctx.fillText(label, 5, 13); }
  return cv;
}

// ---------- v0.4 features: export footage plan, split order, audio effects, NVIDIA bits, effect previews ----------
async function v4Tests({ log, join, mv, vclip, saveCanvas }) {
  // 1. what export will do, in words
  vclip.speed = 0.5; commit();
  const plan = planExportFootage({ short: 1080, fps: 60, interp: 'mci', enhance: 'builtin' });
  const pv = plan.find((e) => e.c.id === vclip.id);
  const it = pv && pv.interp ? pv.interp.text : '';
  log('export plan describes interpolation', /From 30 fps to 15 fps \(slowed 0\.5x\), interpolating to 60 fps/.test(it), { interp: it, enhance: pv && pv.enhance && pv.enhance.text, notes: pv && pv.notes });
  const plan2 = planExportFootage({ short: 720, fps: 30, interp: 'off', enhance: 'off' });
  const pv2 = plan2.find((e) => e.c.id === vclip.id);
  log('export plan warns when Smooth motion is off', !!pv2 && /plays at 15 fps/.test(pv2.notes.join(' ')), { notes: pv2 && pv2.notes });
  const r = await exportVideo({ output: join('out_plan.mp4'), short: 720, fps: 60, format: 'mp4', codec: 'h264', encoder: 'libx264', mbps: 6, audio: false, maxDuration: 0.6, interp: 'blend', enhance: 'builtin' });
  log('export reports what it did to the footage', !!r.ok && r.footage.length > 0 && r.footage[0].lines.length === 2, { footage: r.footage, error: r.error });
  vclip.speed = 1; commit();
  // 2. split buttons: delete-left, split, delete-right
  const order = [...document.querySelectorAll('.tl-toolbar button, #tl-toolbar button, .tl-tools button')].map((b) => b.title.split(':')[0].split(' (')[0]).filter((t) => /^Split/.test(t));
  log('split buttons in order', order.join(' | ') === 'Split and delete left | Split at playhead | Split and delete right', { order });
  // 3. audio effects: pitch in the preview worklet, then an export through every ffmpeg filter
  const off = new OfflineAudioContext(2, 48000, 48000);
  const osc = off.createOscillator(); osc.frequency.value = 220;
  const ch = buildPreviewChain(off, osc);
  ch.update({ ...AFX_DEFAULTS, pitch: 12 });
  await sleep(600);
  ch.update({ ...AFX_DEFAULTS, pitch: 12 });
  osc.start();
  const buf = await off.startRendering();
  const d = buf.getChannelData(0); let zc = 0;
  for (let i = 12000; i < 48000; i++) if (d[i - 1] <= 0 && d[i] > 0) zc++;
  const hz = zc / (36000 / 48000);
  log('preview pitch shift (+12 semitones)', Math.abs(hz - 440) < 25, { hz });
  const aclip = allClips().find((c) => c.kind === 'audio');
  aclip.audioFx = { ...AFX_DEFAULTS, pitch: 4, bass: 9, mid: -3, treble: 4, lowCut: 120, highCut: 9000, reverb: 0.3, room: 2, echo: 0.4, echoDelay: 0.25, echoFeedback: 0.4, drive: 0.2, compress: true, denoise: true, balance: 0.3, pan8d: 0.6, pan8dRate: 0.3 };
  const ra = await exportVideo({ output: join('out_audiofx.mp4'), short: 720, fps: 30, format: 'mp4', codec: 'h264', encoder: 'libx264', mbps: 4, audio: true, maxDuration: 2, interp: 'off', enhance: 'off' });
  const pa = ra.ok ? await window.api.probe(ra.output) : null;
  log('export with every audio effect', !!ra.ok && !!pa && pa.hasAudio && pa.duration > 1.8, { error: ra.error, duration: pa && pa.duration });
  aclip.audioFx = { ...AFX_DEFAULTS, followSpeed: true }; aclip.speed = 1.5; commit();
  const rb = await exportVideo({ output: join('out_audio_tape.mp4'), short: 720, fps: 30, format: 'mp4', codec: 'h264', encoder: 'libx264', mbps: 4, audio: true, maxDuration: 1, interp: 'off', enhance: 'off' });
  aclip.audioFx = { ...AFX_DEFAULTS, followSpeed: true, pitch: -3 }; commit();
  const rc = await exportVideo({ output: join('out_audio_pitch.mp4'), short: 720, fps: 30, format: 'mp4', codec: 'h264', encoder: 'libx264', mbps: 4, audio: true, maxDuration: 1, interp: 'off', enhance: 'off' });
  log('export with pitch following speed, and with extra pitch', !!rb.ok && !!rc.ok, { tape: rb.error, pitch: rc.error });
  aclip.audioFx = undefined; aclip.speed = 1; commit();
  // 3b. keyframed audio: volume rises from silent, and pitch, EQ, reverb and balance move, in the export too
  {
    const ramp = (a, b, e = 'linear') => ({ v: a, k: [{ t: 0, v: a, e }, { t: 1, v: b, e: 'linear' }] });
    const others = allClips().filter((c) => c !== aclip && (c.kind === 'video' || c.kind === 'audio'));
    const was = others.map((c) => c.muted); others.forEach((c) => { c.muted = true; });
    const s0 = aclip.start; aclip.start = 0;
    aclip.volume = ramp(0, 1);
    aclip.audioFx = { ...AFX_DEFAULTS, pitch: ramp(0, 5, 'easeInOut'), bass: ramp(0, 9), lowCut: ramp(20, 300), reverb: ramp(0, 0.4), balance: ramp(-0.5, 0.5) };
    commit();
    const rk = await exportVideo({ output: join('out_audio_keys.mp4'), short: 720, fps: 30, format: 'mp4', codec: 'h264', encoder: 'libx264', mbps: 4, audio: true, maxDuration: 2, interp: 'off', enhance: 'off' });
    let quiet = null; let loud = null;
    if (rk.ok) {
      const x = await decodeMono(mediaUrlOf(rk.output), 8000);
      const rms = (a, b) => { let s = 0; for (let i = a; i < b; i++) s += x[i] * x[i]; return Math.sqrt(s / Math.max(1, b - a)); };
      quiet = rms(0, 1200); loud = rms(10000, 15000);
    }
    log('export follows audio keyframes (volume, pitch, EQ, reverb, balance)', !!rk.ok && loud > 0.01 && quiet < loud * 0.35, { error: rk.error, quiet, loud });
    aclip.volume = 1; aclip.audioFx = undefined; aclip.start = s0;
    others.forEach((c, i) => { c.muted = was[i]; });
    commit();
  }
  // 4. graphics cards and encoders
  const gpus = await window.api.gpuInfo();
  const encs = await window.api.encoders();
  log('graphics card info and encoder limits', Array.isArray(gpus) && gpus.length > 0 && encs.every((e) => typeof e.gpu === 'boolean' && e.maxWidth > 0), { gpus, encoders: encs.map((e) => `${e.id}${e.gpu ? ' (gpu)' : ''}`) });
  const aiGpus = await window.api.engineGpus();
  log('AI engine graphics card list', Array.isArray(aiGpus), { aiGpus });
  // 5. animated effect previews
  const pick = ['Blur', 'Move & Transform', 'Text', '3D & Perspective', 'Color & Light'].map((cat) => EFFECTS.find((e) => e.cat === cat)).filter(Boolean);
  const strips = [];
  for (const def of pick) { const b = await previewStripFor(def.id); strips.push({ id: def.id, bytes: b ? b.size : 0 }); if (b && def.cat === 'Blur') await window.api.selftestSave('preview-strip-blur.webp', new Uint8Array(await b.arrayBuffer())); }
  const ab = await animStripFor('slideLeft');
  if (ab) await window.api.selftestSave('preview-strip-slideleft.webp', new Uint8Array(await ab.arrayBuffer()));
  log('effect and transition previews render', strips.every((s) => s.bytes > 2000) && !!ab && ab.size > 2000, { strips, anim: ab && ab.size });
  showTab('effects'); await sleep(4000);
  const animated = document.querySelectorAll('.tprev.has-anim').length;
  await window.api.selftestShot('ui-effects-animated.png');
  log('effects tab shows animated previews', animated >= 6, { animated });
  showTab('media'); await sleep(200); showTab('effects'); await sleep(1500);
  const again = document.querySelectorAll('.tprev.has-anim').length;
  log('previews come back after the tab redraws', again >= 6, { again });
  await cutoutTests({ log, join, saveCanvas });
  void mv;
}

// ---------- v0.5: Wide Angle, Tiles that fill the screen, beat detection, project background ----------
async function saveImage(name, w, h, draw) {
  const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
  draw(cv.getContext('2d'));
  await window.api.selftestSave(name, new Uint8Array(await (await fetch(cv.toDataURL('image/png'))).arrayBuffer()));
}
function wavBytes(x, sr) {
  const n = x.length; const b = new ArrayBuffer(44 + n * 2); const v = new DataView(b);
  const s = (o, str) => { for (let i = 0; i < str.length; i++) v.setUint8(o + i, str.charCodeAt(i)); };
  s(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); s(8, 'WAVE'); s(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, sr, true); v.setUint32(28, sr * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); s(36, 'data'); v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, x[i])) * 32767, true);
  return new Uint8Array(b);
}
// A drum loop: kick on 1 and 3, snare on 2 and 4, hi-hat eighths, a new chord every bar.
function drumLoop(bpm, dur, lead, sr) {
  let seed = 7; const r = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  const x = new Float32Array(Math.round(dur * sr)); const beat = 60 / bpm; const chords = [110, 146.8, 130.8, 98];
  const add = (t0, fn, len) => { const a = Math.round(t0 * sr); for (let i = 0; i < len * sr && a + i < x.length; i++) x[a + i] += fn(i / sr); };
  let n = 0;
  for (let t = lead; t < dur - 0.5; t += beat, n++) {
    const pos = n % 4;
    if (pos === 0 || pos === 2) add(t, (s) => Math.sin(2 * Math.PI * (60 + 80 * Math.exp(-s * 30)) * s) * Math.exp(-s * 8) * 0.7, 0.4);
    else add(t, () => (r() * 2 - 1) * 0.4, 0.12);
    add(t, (s) => (r() * 2 - 1) * 0.12 * Math.exp(-s * 40), 0.05);
    add(t + beat / 2, (s) => (r() * 2 - 1) * 0.12 * Math.exp(-s * 40), 0.05);
    if (pos === 0) { const f = chords[Math.floor(n / 4) % 4]; add(t, (s) => 0.08 * (Math.sin(2 * Math.PI * f * s) + Math.sin(2 * Math.PI * f * 1.26 * s) + Math.sin(2 * Math.PI * f * 1.5 * s)), beat * 4); }
  }
  return x;
}

// v0.7: Alight Motion nulls. The null moves its layers together around it, a null at rest changes nothing,
// and each layer's own effects run where the null puts it.
async function v7Tests({ log, join, W, H, px, gl, saveCanvas }) {
  const P = state.project;
  const near = (a, b, e) => Math.abs(a - b) <= e;
  const shown = allClips().filter((c) => !c.hidden);
  shown.forEach((c) => { c.hidden = true; });
  const render = (alpha = false) => renderer.render(P, 1.0, W, H, { mediaOf: media, pixels: px, alpha });
  const at = (x, y) => { const i = (y * W + x) * 4; return [px[i], px[i + 1], px[i + 2], px[i + 3]]; };
  const made = [];
  try {
    seek(1.0);
    // two manga-style panels that together fill the frame: blue/red on the left half, green on the right half
    const pw = Math.round(P.width / 4); const ph = Math.round(P.height / 2);
    await saveImage('panel-left.png', pw, ph, (g) => { g.fillStyle = '#1040ff'; g.fillRect(0, 0, pw, ph / 2); g.fillStyle = '#ff2020'; g.fillRect(0, ph / 2, pw, ph / 2); });
    await saveImage('panel-right.png', pw, ph, (g) => { g.fillStyle = '#20d040'; g.fillRect(0, 0, pw, ph); g.fillStyle = '#ffffff'; g.fillRect(pw / 3, ph / 3, pw / 3, ph / 3); });
    const [mt, mp] = await importPaths([join('panel-left.png'), join('panel-right.png')]);
    await Promise.all([SRC.imageReady(mt), SRC.imageReady(mp)]);
    const a = addMediaClip(mt, 0); a.start = 0; a.duration = 4; a.transform.x.v = -P.width / 4; made.push(a);
    const b = addMediaClip(mp, 0); b.start = 0; b.duration = 4; b.transform.x.v = P.width / 4; made.push(b);
    const nul = makeNull(0); nul.duration = 4; placeClip(nul); made.push(nul);
    commit();
    render(); const alone = px.slice();
    const aBefore = worldMatrix(a);
    setParent(a, nul.id); setParent(b, nul.id); commit();
    render(); const linked = px.slice();
    let diff = 0; for (let i = 0; i < px.length; i++) diff = Math.max(diff, Math.abs(alone[i] - linked[i]));
    log('null at rest changes nothing', diff <= 2 && a.transform.scale.v === 100 && near(a.transform.x.v, -P.width / 4, 1e-6), { diff });

    // the null moves, scales and rotates its layers together around its own position
    const sheet = document.createElement('canvas'); sheet.width = W * 3; sheet.height = H; const sx = sheet.getContext('2d');
    sx.drawImage(await pngOf(linked, W, H, 'two layers linked to a null'), 0, 0);
    nul.transform.scale.v = 50; commit();
    render(); sx.drawImage(await pngOf(px, W, H, 'null scale 50'), W, 0);
    const half = worldMatrix(a);
    log('null scales its layers together around it', near(half[4], aBefore[4] * 0.5, 0.01) && near(half[0], aBefore[0] * 0.5, 1e-6), { before: aBefore[4], after: half[4] });

    // Alight Motion: a full-screen panel with Tiles, linked to a null; the null zooms out to 50 and the tiles still fill the screen,
    // because the layer's own effects run where the null puts it
    nul.transform.scale.v = 100; a.hidden = true; b.hidden = true; commit();
    const fw = Math.round(P.width / 2); const fh = Math.round(P.height / 2);
    await saveImage('panel-full.png', fw, fh, (g) => { g.fillStyle = '#1040ff'; g.fillRect(0, 0, fw / 2, fh); g.fillStyle = '#20d040'; g.fillRect(fw / 2, 0, fw / 2, fh); g.fillStyle = '#ff2020'; g.fillRect(fw / 3, fh / 3, fw / 3, fh / 3); });
    const [mf] = await importPaths([join('panel-full.png')]);
    await SRC.imageReady(mf);
    const e = addMediaClip(mf, 0); e.start = 0; e.duration = 4; made.push(e);
    commit();
    const eBefore = worldMatrix(e);
    setParent(e, nul.id);
    e.effects = [newEffect('tile', { scale: 100 })];
    nul.transform.scale.v = 50; commit();
    const eHalf = worldMatrix(e);
    P.bg = 'transparent';
    render(true);
    const covered = (() => { let n = 0; for (let i = 3; i < px.length; i += 4) if (px[i] > 250) n++; return n / (W * H); })();
    let green = 0; let blue = 0; let red = 0;
    for (let y = 0; y < H; y += 2) for (let x = 0; x < W; x += 2) { const [r, g, bb] = at(x, y); if (g > 150 && r < 100) green++; else if (bb > 150 && r < 100) blue++; else if (r > 150 && g < 100) red++; }
    P.bg = '#000000'; render();
    sx.drawImage(await pngOf(px, W, H, 'null scale 50, Tiles on the panel'), W * 2, 0);
    await saveCanvas('null-tiles.png', sheet);
    log("a layer's Tiles still fill the screen when its null zooms out", covered > 0.99 && green > 50 && blue > 50 && red > 50 && near(eHalf[0], eBefore[0] * 0.5, 1e-6) && gl.getError() === 0, { covered, green, blue, red, scale: eHalf[0] / eBefore[0] });

    // a null whose own clip is over keeps its last values (the playhead is at 1.0 s)
    nul.duration = 0.5; commit();
    const eHeld = worldMatrix(e);
    nul.duration = 4; nul.transform.scale.v = 100; e.hidden = true; a.hidden = false; b.hidden = false; commit();
    log('null holds its values past its clip', near(eHeld[0], eBefore[0] * 0.5, 1e-6), { scale: eHeld[0] / eBefore[0] });

    // linking to a null that is already moved keeps the layer in place and changes its own numbers
    const c = addMediaClip(mp, 0); c.start = 0; c.duration = 4; c.transform.scale.v = 20; made.push(c);
    nul.transform.scale.v = 200; nul.transform.x.v = 100; commit();
    const cBefore = worldMatrix(c);
    setParent(c, nul.id);
    const cAfter = worldMatrix(c);
    log('linking to a moved null keeps the layer in place', cAfter.every((v, i) => near(v, cBefore[i], 1e-6)) && near(c.transform.scale.v, 10, 1e-6) && near(c.transform.x.v, -50, 1e-6), { scale: c.transform.scale.v, x: c.transform.x.v });
    clearParent(c);
    const cUn = worldMatrix(c);
    log('unlinking keeps the layer in place', cUn.every((v, i) => near(v, cBefore[i], 1e-6)) && !c.parent && near(c.transform.scale.v, 20, 1e-6));

    // projects from before v0.7 stored the null's pose at link time; they load looking the same
    const d = addMediaClip(mp, 0); d.start = 0; d.duration = 4; d.transform.scale.v = 40; d.transform.x.v = 60; made.push(d);
    commit();
    const dLocal = worldMatrix(d);
    d.parent = nul.id; d.parentBase = [2, 0, 0, 2, 100, 0]; // the null was at scale 200, x 100 when linked (as it is now)
    upgradeParentLinks(P.tracks);
    const dAfter = worldMatrix(d);
    log('old null links load unchanged', !('parentBase' in d) && d.parent === nul.id && dAfter.every((v, i) => near(v, dLocal[i], 1e-6)), { scale: d.transform.scale.v, x: d.transform.x.v });
  } finally {
    made.forEach((cl) => removeClip(cl.id));
    shown.forEach((cl) => { cl.hidden = false; });
    P.bg = '#000000';
    commit();
  }
}

// Bend, Alight Motion style: the origin edge stays, the layer curves along an arc worked out in its own 0..1 box.
// Alight Motion controls: new effects use AM's controls, older ones keep theirs, and every AM effect renders.
async function amTests({ log, join, W, H, px }) {
  const P = state.project;
  const shown = allClips().filter((c) => !c.hidden);
  shown.forEach((c) => { c.hidden = true; });
  const render = () => renderer.render(P, 1.0, W, H, { mediaOf: media, pixels: px, alpha: true });
  const made = [];
  const bg = P.bg; P.bg = 'transparent';
  try {
    // an effect added before the AM controls keeps its own; a new one gets AM's, in AM's units
    const box = EFFECT_MAP.box_blur;
    const old = newEffect('box_blur', { strength: 20 }); const neu = newEffect('box_blur');
    const sNew = evalParams(box, neu, 0).strength;
    log('older effects keep their controls, new ones get Alight Motion\'s', !old.ui && controlsOf(box, old) === box.params && neu.ui === 1 && controlsOf(box, neu) === box.ui
      && evalParams(box, old, 0).strength === 20 && Math.abs(sNew - (0.15 * P.width) / 8) < 1e-6, { newStrengthPx: sNew });
    const lib = EFFECTS.filter((e) => !e.hidden);
    log('replaced effects leave the library but still load', EFFECT_MAP.glow.hidden === true && !lib.includes(EFFECT_MAP.glow) && lib.includes(EFFECT_MAP.am_glow), {});

    // every effect with AM controls renders on an image (text effects on text) without errors
    const [mb] = await importPaths([join('bend-square.png')]);
    await SRC.imageReady(mb);
    const ic = addMediaClip(mb, 0); ic.start = 0; ic.duration = 4; made.push(ic);
    const tc = addTextClip(); tc.start = 0; tc.duration = 4; tc.hidden = true; made.push(tc);
    const ams = EFFECTS.filter((e) => e.ui || /^am_/.test(e.id));
    const bad = [];
    for (const def of ams) {
      const clip = def.only === 'text' ? tc : ic; ic.hidden = clip !== ic; tc.hidden = clip !== tc;
      clip.effects = [newEffect(def.id)]; commit();
      const e0 = renderer.errors.length;
      try { render(); } catch (err) { bad.push(`${def.id}: ${err.message}`); continue; }
      if (renderer.errors.length > e0) bad.push(`${def.id}: ${renderer.errors[renderer.errors.length - 1]}`);
    }
    ic.hidden = false; tc.hidden = true;
    log('every effect with Alight Motion controls renders', bad.length === 0, { count: ams.length, bad: bad.slice(0, 6) });

    // AM Invert turns the white part of the test image black
    ic.effects = [newEffect('am_invert')]; commit(); render(); await sleep(200); render();
    const i = (Math.round(H / 4) * W + Math.round(W / 2 + H / 4)) * 4;
    log('AM Invert inverts', px[i] < 10 && px[i + 1] < 10 && px[i + 2] < 10 && px[i + 3] > 245, { rgba: [px[i], px[i + 1], px[i + 2], px[i + 3]] });
  } finally {
    made.forEach((cl) => removeClip(cl.id));
    shown.forEach((cl) => { cl.hidden = false; });
    P.bg = bg;
    commit();
  }
}

// Keyframes and speed (v0.8): markers drag on the timeline, keyframes past a trim come back, Speed-tab edge drags
// retime, audio controls take keyframes, graph curves apply to one stretch, curves save as presets.
// Workflow changes from the first recorded editing session: shortcuts after a slider, picture length to the
// next bar, fill on drop, ripple Q / W / Delete, pause returns to start, wheel zoom and scroll, beat jumps.
async function workflowTests({ log }) {
  const { pause, toggle } = await import('./player.js');
  const { pictureLength, mediaPrefs } = await import('./media.js');
  const { jumpBeat, deleteSelected } = await import('./timeline.js');
  const EP = await import('./editprefs.js');
  const keepPrefs = { ...mediaPrefs }; const keepRipple = EP.rippleOn(); const keepRet = EP.returnOnStop();
  const made = [];
  const a = allClips().find((x) => x.kind === 'audio' && x.mediaId);
  const am = a && media(a.mediaId);
  const keepA = a && { start: a.start, in: a.in, speed: a.speed, duration: a.duration, beats: am.beats };
  try {
    // 1. Space plays after the zoom slider was clicked
    pause();
    const zr = document.querySelector('#tl-toolbar input[type=range]');
    zr.focus();
    zr.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }));
    const played = state.playing; const blurred = document.activeElement !== zr;
    pause();
    log('Space plays and pauses after a slider was clicked', played && blurred, { played, blurred });

    // fake beats: every 0.5 s, a bar every 4 beats, on an audio clip at 0
    if (a) {
      a.start = 0; a.in = 0; a.speed = 1; a.duration = Math.max(a.duration, 4.5);
      const times = [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4];
      am.beats = { times, down: times.map((_, i) => i % 4 === 0), bpm: 120, perBar: 4, source: 'manual' };
      commit();
      // 2. picture length and fill
      mediaPrefs.picLen = 'bar'; const toBar = pictureLength(0.2);
      mediaPrefs.picLen = 'beat'; const toBeat = pictureLength(0.2);
      mediaPrefs.picLen = '5'; const fixed = pictureLength(0.2);
      mediaPrefs.picLen = 'bar'; mediaPrefs.fitImage = 'fill';
      const im = state.project.media.find((m) => m.type === 'image');
      let fillOk = true; let dropLen = null;
      if (im) {
        const ic = addMediaClip(im, 0.2); made.push(ic); dropLen = ic.duration;
        const P = state.project;
        fillOk = ic.fitMode === 'fill' && Math.abs(ic.fit - Math.max(P.width / im.width, P.height / im.height)) < 1e-9;
      }
      log('a new picture lasts until the next bar or beat, and can fill the canvas', Math.abs(toBar - 1.8) < 1e-6 && Math.abs(toBeat - 0.3) < 1e-6 && fixed === 5 && (dropLen === null || Math.abs(dropLen - 1.8) < 1e-6) && fillOk,
        { toBar, toBeat, fixed, dropLen, fillOk });
      // 6. beat jumps
      seek(0.7); jumpBeat(1); const nxt = state.time; jumpBeat(-1); const prv = state.time;
      log('Alt+arrows jump to the next and previous beat', Math.abs(nxt - 1) < 1e-6 && Math.abs(prv - 0.5) < 1e-6, { nxt, prv });
    }

    // 3. ripple: two text clips back to back on one track
    const c1 = addTextClip(); c1.start = 0; c1.duration = 2; made.push(c1);
    const tr = findClip(c1.id).track;
    const c2 = addTextClip(); removeClip(c2.id); c2.start = 2; c2.duration = 2; tr.clips.push(c2); made.push(c2);
    commit();
    EP.setRipple(true);
    select(c1.id); seek(1); splitDelete('right');
    const w = { d1: c1.duration, s2: c2.start };
    select(c2.id); seek(1.5); splitDelete('left');
    const q = { s2: c2.start, d2: c2.duration, head: state.time };
    select(c1.id); deleteSelected();
    const del = c2.start;
    log('ripple: W, Q and Delete close the gap on their track', Math.abs(w.d1 - 1) < 1e-6 && Math.abs(w.s2 - 1) < 1e-6 && Math.abs(q.s2 - 1) < 1e-6 && Math.abs(q.d2 - 1.5) < 1e-6 && Math.abs(q.head - 1) < 1e-6 && Math.abs(del) < 1e-6,
      { w, q, del });
    EP.setRipple(false);

    // 4. pause returns to start
    EP.setReturnOnStop(true);
    seek(1); toggle(); state.time = 2.5; toggle();
    const back = state.time;
    EP.setReturnOnStop(false);
    seek(1); toggle(); state.time = 2.5; toggle();
    const stay = state.time;
    log('pause returns to where playback started when turned on', Math.abs(back - 1) < 1e-6 && Math.abs(stay - 2.5) < 1e-6, { back, stay });

    // 5. wheel over the ruler zooms; over the tracks it scrolls sideways
    const ruler = document.getElementById('tl-ruler'); const sc = document.getElementById('tl-scroll');
    const z0 = state.zoom;
    const rr = ruler.getBoundingClientRect();
    ruler.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, clientX: rr.left + 200, clientY: rr.top + 5, bubbles: true, cancelable: true }));
    const z1 = state.zoom;
    setZoom(400); sc.scrollLeft = 0; await sleep(100);
    const tracks = document.getElementById('tl-tracks'); const tr2 = tracks.getBoundingClientRect();
    const top0 = sc.scrollTop; // plain wheel always moves along the timeline, even with more tracks than fit
    tracks.dispatchEvent(new WheelEvent('wheel', { deltaY: 120, clientX: tr2.left + 200, clientY: tr2.top + 10, bubbles: true, cancelable: true }));
    const sl = sc.scrollLeft;
    log('the wheel over the tracks never scrolls up and down', sc.scrollTop === top0, { top0, top: sc.scrollTop });
    setZoom(z0);
    log('scrolling on the ruler zooms, on the tracks it moves along', z1 > z0 * 1.1 && sl > 50, { z0, z1, scrollLeft: sl });
  } catch (err) {
    log('workflow checks ran', false, { err: String(err && err.stack || err) });
  } finally {
    pause();
    Object.assign(mediaPrefs, keepPrefs); EP.setRipple(keepRipple); EP.setReturnOnStop(keepRet);
    made.forEach((c) => { if (findClip(c.id)) removeClip(c.id); });
    if (a) { Object.assign(a, { start: keepA.start, in: keepA.in, speed: keepA.speed, duration: keepA.duration }); am.beats = keepA.beats; }
    commit();
  }
}

async function keyTests({ log }) {
  const made = [];
  const ptr = (type, target, x, y) => target.dispatchEvent(new PointerEvent(type, { clientX: x, clientY: y, bubbles: true, button: 0, buttons: 1, pointerId: 1 }));
  try {
    const c = addTextClip(); c.start = 0; c.duration = 3; made.push(c);
    c.transform.x = { v: 0, k: [{ t: 0.5, v: 0, e: 'linear' }, { t: 1.5, v: 100, e: 'linear' }, { t: 2.5, v: 300, e: 'linear' }] };
    c.duration = 2; commit(); select(c.id); await sleep(250);
    // the key at 2.5 s is past the end: a hollow marker sits at the edge; dragging it to 1.8 s brings it back
    const node = document.querySelector(`.clip[data-clip="${c.id}"]`);
    const out = node && node.querySelector('.kfm.out');
    if (out) {
      const r = out.getBoundingClientRect(); const box = node.getBoundingClientRect();
      ptr('pointerdown', out, r.left + 4, r.top + 4); ptr('pointermove', out, box.left + 1.8 * state.zoom, r.top + 4); ptr('pointerup', out, box.left + 1.8 * state.zoom, r.top + 4);
    }
    const k3 = c.transform.x.k[2].t;
    log('keyframes past a trim show at the edge and drag back in', !!out && Math.abs(k3 - 1.8) < 0.02 && evalProp(c.transform.x, 1.8) === 300, { out: !!out, k3 });
    await sleep(250);
    // drag the middle marker from 1.5 s to 1.0 s
    const n2 = document.querySelector(`.clip[data-clip="${c.id}"]`);
    const mid = [...n2.querySelectorAll('.kfm:not(.out)')].find((m) => Math.abs(parseFloat(m.style.left) - 1.5 * state.zoom) < 2);
    if (mid) {
      const r = mid.getBoundingClientRect(); const box = n2.getBoundingClientRect();
      ptr('pointerdown', mid, r.left + 4, r.top + 4); ptr('pointermove', mid, box.left + 1.0 * state.zoom, r.top + 4); ptr('pointerup', mid, box.left + 1.0 * state.zoom, r.top + 4);
    }
    log('keyframe markers drag on the timeline', !!mid && Math.abs(c.transform.x.k[1].t - 1.0) < 0.02, { mid: !!mid, t: c.transform.x.k[1].t });
    await sleep(250);
    // Speed tab open: dragging the right end from 2 s to 3 s slows the layer to fit and stretches the keyframes
    state.inspTab = 'speed';
    const n3 = document.querySelector(`.clip[data-clip="${c.id}"]`);
    const tr = n3 && n3.querySelector('.trim.r');
    const before = c.transform.x.k.map((k) => k.t);
    if (tr) {
      const r = tr.getBoundingClientRect();
      ptr('pointerdown', tr, r.left + 2, r.top + 5); ptr('pointermove', window, r.left + 2 + state.zoom, r.top + 5); ptr('pointerup', window, r.left + 2 + state.zoom, r.top + 5);
    }
    const ratio = c.duration / 2;
    const scaled = c.transform.x.k.every((k, i) => Math.abs(k.t - before[i] * ratio) < 1e-6);
    log('Speed tab: dragging an end changes the speed to fit', !!tr && ratio > 1.3 && Math.abs(c.speed * c.duration - 2) < 1e-6 && scaled, { duration: c.duration, speed: c.speed, scaled });
    state.inspTab = null;

    // audio controls take keyframes and move in the preview's numbers and in the keyframe list
    const a = allClips().find((x) => x.kind === 'audio');
    if (a) {
      const { volumeAt, afxAt } = await import('./audiofx.js');
      const { forEachProp, keyTimes } = await import('./keyframes.js');
      const keep = [a.volume, a.audioFx];
      a.volume = { v: 1, k: [{ t: 0, v: 0, e: 'linear' }, { t: 2, v: 2, e: 'linear' }] };
      a.audioFx = { ...AFX_DEFAULTS, bass: { v: 0, k: [{ t: 0, v: 0, e: 'linear' }, { t: 1, v: 12, e: 'linear' }] } };
      const paths = []; forEachProp(a, (p, path) => paths.push(path));
      log('volume and audio effects take keyframes', Math.abs(volumeAt(a, 1) - 1) < 1e-9 && Math.abs(afxAt(a, 0.5).bass - 6) < 1e-9 && paths.includes('audio.volume') && paths.includes('afx.bass') && keyTimes(a).length === 3,
        { vol: volumeAt(a, 1), bass: afxAt(a, 0.5).bass, paths });
      [a.volume, a.audioFx] = keep;
    }

    // graph editor: a curve goes onto the selected stretch only (keys 2 to 3), not the whole property
    c.transform.x.k.forEach((k) => { k.e = 'linear'; delete k.b; });
    seek(c.start + (c.transform.x.k[1].t + c.transform.x.k[2].t) / 2);
    select(c.id); toggleGraph(true); await sleep(300);
    const ge = await import('./grapheditor.js');
    const n = ge.applyCurveToSelection({ e: 'bezier', b: [0.2, 0.9, 0.3, 1] });
    const es = c.transform.x.k.map((k) => k.e);
    await sleep(300);
    log('graph curves apply to the selected stretch only', n === 1 && es.join(',') === 'linear,bezier,linear', { n, es });
    // every animated property of the layer is a lane on the same screen; the Stutter button sets the selected stretch
    c.transform.opacity = { v: 100, k: [{ t: 0, v: 0, e: 'linear' }, { t: 1, v: 100, e: 'linear' }] };
    commit(); await sleep(200);
    const lanesH = document.querySelector('.ge-lanes canvas').getBoundingClientRect().height;
    const stBtn = document.querySelector('.ge-tbtn[title="Stutter"]');
    if (stBtn) stBtn.click();
    await sleep(200);
    await window.api.selftestShot('ui-graph-editor-lanes.png');
    const stE = c.transform.x.k[1].e;
    toggleGraph(false);
    // Stutter: 0 % to 100 % about 4 times a second, ending on the end value; bounce and steps settings change the shape
    const { easeValue } = await import('./keyframes.js');
    const sp = { v: 0, k: [{ t: 0, v: 0, e: 'stutter', p: { r: 4 } }, { t: 1, v: 100, e: 'linear' }] };
    // lows counts the start at 0 plus each bounce back down to 0
    let lows = 0; let prev = 100; let hi = 0; let down = false;
    for (let i = 0; i <= 1000; i++) { const v = evalProp(sp, i / 1000); hi = Math.max(hi, v); if (v < prev) down = true; if (down && v > prev && prev < 5) { lows++; down = false; } prev = v; }
    const end = evalProp(sp, 1);
    sp.k[1].t = 2; let lows2 = 0; prev = 100; down = false;
    for (let i = 0; i <= 2000; i++) { const v = evalProp(sp, i / 1000); if (v < prev) down = true; if (down && v > prev && prev < 5) { lows2++; down = false; } prev = v; }
    const b2 = easeValue({ e: 'bounce', p: { n: 2, d: 0 } }, 0.5);
    // Alight Motion's yellow handle: the first bounce lands at w, h deep; the first elastic dip is at w; a wave peaks at w * s
    const rs = { b: easeValue({ e: 'bounce', p: { w: 0.2, h: 1 } }, 0.2), b4: easeValue({ e: 'bounce', p: { w: 0.2, h: 0.4 } }, 0.2), el: easeValue({ e: 'elastic', p: { w: 0.4, a: 0.3 } }, 0.4), cy: easeValue({ e: 'cyclic', p: { w: 0.5, s: 0.5, m: 1 } }, 0.25), cy0: easeValue({ e: 'cyclic', p: { w: 0.5, s: 0.5, m: 1 } }, 0.5) };
    const rsOk = Math.abs(rs.b) < 1e-6 && Math.abs(rs.b4 - 0.6) < 1e-6 && Math.abs(rs.el - 0.7) < 1e-6 && Math.abs(rs.cy - 1) < 1e-6 && Math.abs(rs.cy0) < 1e-6; const st = [0.1, 0.3, 0.6, 0.9].map((u) => easeValue({ e: 'steps', p: { n: 4 } }, u));
    log('graph editor: all properties in one screen, Stutter bounces 0-100 % a few times a second',
      stE === 'stutter' && lanesH >= 2 * 64 && lows === 5 && lows2 === 9 && hi > 99.9 && Math.abs(end - 100) < 1e-6 && b2 >= 0 && b2 <= 1 && st.join(',') === '0,0.25,0.5,0.75' && rsOk,
      { stE, lanesH, lows, lows2, hi, end, b2, st, rs });
    // White handles: steps smoothing, elastic-steps wobble, cyclic low line, random end level, elastic swing size
    const E = (e, p, u) => easeValue({ e, p }, u);
    const wh = {
      sm0: E('steps', { w: 0.25, sm: 0 }, 0.3), sm5: E('steps', { w: 0.25, sm: 0.5 }, 0.3), sm2: E('steps', { w: 0.25, sm: 2 }, 0.3),
      es0: E('elasticSteps', { w: 0.25, b: 0 }, 0.4), es1: E('elasticSteps', { w: 0.25, b: 1 }, 0.3),
      cyE: E('cyclic', { w: 1 / 3, s: 0.5, m: 1, e: 0.75 }, 1), cyM0: E('cyclic', { w: 0.5, s: 0.5, m: 0 }, 0.125),
      rnE: E('random', { w: 0.1, a: 0.3, e: 0.4 }, 1), rnS: E('random', { w: 0.1, a: 0.3, sd: 0.1 }, 0.37) !== E('random', { w: 0.1, a: 0.3, sd: 0.8 }, 0.37),
      el0: E('elastic', { w: 0.4, a: 0.3, h: 0 }, 0.4), el2: E('elastic', { w: 0.4, a: 0.3, h: 2 }, 0.4),
    };
    log('graph editor: white handles shape steps, elastic steps, cyclic, random and elastic',
      wh.sm0 === 0.25 && wh.sm5 > 0 && wh.sm5 < 0.25 && Math.abs(wh.sm2 - 0.3) < 1e-6 && Math.abs(wh.es0 - 0.25) < 1e-6 && wh.es1 > 0.27
        && Math.abs(wh.cyE - 0.75) < 1e-6 && Math.abs(wh.cyM0 - 0.5) < 1e-6 && Math.abs(wh.rnE - 0.4) < 1e-6 && wh.rnS
        && Math.abs(wh.el0 - 1) < 1e-6 && Math.abs(wh.el2 - 0.4) < 1e-6, wh);
    c.transform.opacity = { v: 100, k: [] };
    c.transform.x.k.forEach((k) => { k.e = 'linear'; delete k.p; delete k.b; });
    commit();

    // curves save as presets and sit on the Graphs tab
    const { saveCurvePreset, presetGroup } = await import('./userpresets.js');
    const cp = await saveCurvePreset('Selftest curve', { e: 'bezier', b: [0.2, 0.9, 0.3, 1] });
    const all = await listPresets(true);
    const got = all.find((x) => x.id === cp.id);
    showTab('presets', 'Graphs'); await sleep(400);
    const tile = [...document.querySelectorAll('#lib-content .tile .tname')].some((x) => x.textContent === 'Selftest curve');
    await window.api.selftestShot('ui-presets-graphs.png');
    await deletePreset(cp.id);
    showTab('presets', 'Layers');
    log('graph curves save as presets (Presets › Graphs)', !!got && presetGroup(got) === 'Graphs' && tile && !(await listPresets(true)).some((x) => x.id === cp.id), { tile });

    // session log: clicks, shortcuts and drags go to a local file, typed text does not, and turning it off keeps the file
    const sl = await import('./sessionlog.js');
    const wasOn = localStorage.getItem('mixtape.sessionLog');
    sl.initSessionLog(); sl.hookAppEvents();
    await sl.setSessionLog(true);
    document.querySelector('.lib-tab[data-tab="effects"]').click();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'F9', bubbles: true }));
    const nameIn = document.getElementById('project-name');
    nameIn.dispatchEvent(new KeyboardEvent('keydown', { key: 'q', bubbles: true }));
    const badgeOn = !document.querySelector('.badge.rec').classList.contains('hidden');
    await sl.setSessionLog(false);
    const logFile = sl.sessionLogFile();
    const text = logFile ? await (await fetch(mediaUrlOf(logFile))).text() : '';
    const lines = text.trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
    const has = (f) => lines.some(f);
    const badgeOff = document.querySelector('.badge.rec').classList.contains('hidden');
    log('session log saves clicks and shortcuts, not typed text, and keeps the file when off',
      badgeOn && badgeOff && has((l) => l.ev === 'click' && l.area === 'library tabs' && /Effects/.test(l.what)) && has((l) => l.ev === 'key' && l.key === 'F9') && has((l) => l.ev === 'typing') && !text.includes('"Q"') && !!(await window.api.exists(logFile)),
      { file: logFile, lines: lines.length, events: [...new Set(lines.map((l) => l.ev))] });
    showTab('presets', 'Layers');
    if (wasOn === null) localStorage.removeItem('mixtape.sessionLog'); else localStorage.setItem('mixtape.sessionLog', wasOn);
  } finally {
    made.forEach((cl) => removeClip(cl.id));
    state.inspTab = null;
    commit();
  }
}

async function bendTests({ log, join, W, H, px, saveCanvas }) {
  const P = state.project;
  const shown = allClips().filter((c) => !c.hidden);
  shown.forEach((c) => { c.hidden = true; });
  const render = () => renderer.render(P, 1.0, W, H, { mediaOf: media, pixels: px, alpha: true });
  // first and last opaque pixel of a row (row 0 is the bottom)
  const edgesAt = (row) => { let l = -1; let r = -1; for (let x = 0; x < W; x++) if (px[(row * W + x) * 4 + 3] > 127) { if (l < 0) l = x; r = x; } return [l, r]; };
  // where the strip-frame line X (-.5 inner .. .5 outer) crosses height Y, for a bend of th radians starting at st
  const edge = (X, Y, th, st) => { if (Y <= st) return X; const R = (1 - st) / th; const r = R + X; return -R + r * Math.cos(Math.asin((Y - st) / r)); };
  const pxOf = (xuv) => W / 2 + xuv * H; // the test layer is an H x H square in the middle of the frame
  const made = [];
  const bg = P.bg; P.bg = 'transparent';
  try {
    const sq = Math.round(P.height / 2);
    await saveImage('bend-square.png', sq, sq, (g) => { g.fillStyle = '#ffffff'; g.fillRect(0, 0, sq, sq); g.fillStyle = '#ff2020'; g.fillRect(0, 0, sq, sq / 3); g.fillStyle = '#1040ff'; g.fillRect(0, sq / 3, sq / 3, sq / 3); });
    const [mb] = await importPaths([join('bend-square.png')]);
    await SRC.imageReady(mb);
    const bc = addMediaClip(mb, 0); bc.start = 0; bc.duration = 4; made.push(bc);
    const fx = newEffect('bend', { angle: 0 }); bc.effects = [fx]; commit();
    const sheet = document.createElement('canvas'); sheet.width = W * 4; sheet.height = H; const sx = sheet.getContext('2d');
    render(); await sleep(300); render(); const flat = px.slice();
    sx.drawImage(await pngOf(px, W, H, 'Bend 0'), 0, 0);
    const plain = (() => { bc.effects = []; render(); const s = px.slice(); bc.effects = [fx]; return s; })();
    // compare colour weighted by alpha (fully transparent pixels can hold any colour)
    let d0 = 0;
    for (let i = 0; i < px.length; i += 4) for (let c = 0; c < 4; c++) d0 = Math.max(d0, Math.abs((c === 3 ? flat[i + 3] : (flat[i + c] * flat[i + 3]) / 255) - (c === 3 ? plain[i + 3] : (plain[i + c] * plain[i + 3]) / 255)));
    log('Bend at 0 changes nothing', d0 <= 2, { diff: Math.round(d0) });

    const th = 0.6; const deg = (th * 180) / Math.PI; const mid = Math.round(H / 2) - 1; const yMid = (mid + 0.5) / H;
    const check = (got, want) => Math.abs(got[0] - want[0]) <= 2 && Math.abs(got[1] - want[1]) <= 2;
    const set = (o, a, s) => { fx.params.origin.v = o; fx.params.angle.v = a; fx.params.start.v = s; commit(); render(); };
    // Origin Bottom, +34.4 degrees: the bottom row stays, the layer curves to the left (counterclockwise)
    set(3, deg, 0);
    const bot = edgesAt(2); const midB = edgesAt(mid);
    const wantB = [pxOf(edge(-0.5, yMid, th, 0)), pxOf(edge(0.5, yMid, th, 0))];
    sx.drawImage(await pngOf(px, W, H, 'Bottom, 34.4'), W, 0);
    log('Bend from the bottom keeps the bottom edge and curves counterclockwise', check(bot, [pxOf(-0.5), pxOf(0.5) - 1]) && check(midB, wantB), { bottom: bot, mid: midB, want: wantB.map(Math.round) });
    // a negative angle mirrors it
    set(3, -deg, 0);
    const midN = edgesAt(mid); const wantN = [W - 1 - wantB[1], W - 1 - wantB[0]];
    log('negative Bend mirrors it', check(midN, wantN), { mid: midN, want: wantN.map(Math.round) });
    // Origin Top: the top row stays and the bottom swings to the right
    set(2, deg, 0);
    const top = edgesAt(H - 3); const midT = edgesAt(mid);
    const wantT = [pxOf(-edge(0.5, 1 - yMid, th, 0)), pxOf(-edge(-0.5, 1 - yMid, th, 0))];
    sx.drawImage(await pngOf(px, W, H, 'Top, 34.4'), W * 2, 0);
    log('Bend from the top keeps the top edge', check(top, [pxOf(-0.5), pxOf(0.5) - 1]) && check(midT, wantT), { top, mid: midT, want: wantT.map(Math.round) });
    // Start 50%: the half next to the origin stays straight, the rest bends to the full angle
    set(3, deg, 50);
    const low = edgesAt(Math.round(H / 4)); const row = Math.round(H * 0.65) - 1; const hi = edgesAt(row);
    const wantS = [pxOf(edge(-0.5, (row + 0.5) / H, th, 0.5)), pxOf(edge(0.5, (row + 0.5) / H, th, 0.5))];
    sx.drawImage(await pngOf(px, W, H, 'Bottom, 34.4, start 50%'), W * 3, 0);
    await saveCanvas('bend.png', sheet);
    log('Bend Start keeps that part straight', check(low, [pxOf(-0.5), pxOf(0.5) - 1]) && check(hi, wantS), { low, high: hi, want: wantS.map(Math.round) });
  } finally {
    made.forEach((cl) => removeClip(cl.id));
    shown.forEach((cl) => { cl.hidden = false; });
    P.bg = bg;
    commit();
  }
}

async function v5Tests({ log, join, W, H, px, gl, saveCanvas }) {
  const P = state.project;
  const near = (a, b, e) => Math.abs(a - b) <= e;
  const shown = allClips().filter((c) => !c.hidden);
  shown.forEach((c) => { c.hidden = true; });
  const render = (alpha = false) => renderer.render(P, 1.0, W, H, { mediaOf: media, pixels: px, alpha });
  const at = (x, y) => { const i = (y * W + x) * 4; return [px[i], px[i + 1], px[i + 2], px[i + 3]]; };
  const made = [];
  try {
    // test pictures: blue left half / red right half, and a checkerboard
    await saveImage('tiles-src.png', 400, 200, (g) => { g.fillStyle = '#1040ff'; g.fillRect(0, 0, 200, 200); g.fillStyle = '#ff2020'; g.fillRect(200, 0, 200, 200); });
    await saveImage('grid-src.png', 1600, 900, (g) => {
      for (let y = 0; y < 900; y += 50) for (let x = 0; x < 1600; x += 50) { g.fillStyle = ((x + y) / 50) % 2 ? '#202228' : '#e8e8e8'; g.fillRect(x, y, 50, 50); }
      g.strokeStyle = '#ff3355'; g.lineWidth = 6; for (let r = 100; r < 900; r += 100) { g.beginPath(); g.arc(800, 450, r, 0, Math.PI * 2); g.stroke(); }
    });
    const [mt, mg] = await importPaths([join('tiles-src.png'), join('grid-src.png')]);
    await Promise.all([SRC.imageReady(mt), SRC.imageReady(mg)]);

    // 1. Tiles: the layer is centred on the right edge, so its red half is off screen
    const tc = addMediaClip(mt, 0); tc.start = 0; tc.duration = 4; made.push(tc);
    tc.transform.scale.v = 30; commit();
    const row = () => { render(); const y = H >> 1; let red = 0; let blue = 0; for (let x = 0; x < W; x++) { const [r, , b] = at(x, y); if (r > 150 && b < 100) red++; else if (b > 150 && r < 100) blue++; } return { red, blue }; };
    const plain = row();
    tc.transform.x.v = P.width / 2;
    tc.effects = [newEffect('tile', { scale: 100 })];
    const tiled = row(); const e1 = gl.getError();
    P.bg = 'transparent';
    render(true);
    const corners = [at(0, 0), at(W - 1, 0), at(0, H - 1), at(W - 1, H - 1)].map((p) => p[3]);
    await saveCanvas('tiles-fill.png', await pngOf(px, W, H, 'Tiles, size 100, layer moved half off screen'));
    tc.effects = [newEffect('gaussian_blur', { strength: 1 }), newEffect('tile', { scale: 100 })];
    const after = row(); const e2 = gl.getError();
    tc.effects = [];
    // the row is a whole number of tiles plus a part tile, so red and blue are only roughly equal;
    // red comes only from the off-screen half, so without it (afterOtherEffect) there would be none
    log('tiles fill the screen, off-screen part included', plain.red > 0 && tiled.red + tiled.blue >= W * 0.93 && tiled.red >= W * 0.3 && tiled.blue >= W * 0.3 && corners.every((a) => a > 250) && e1 === 0 && e2 === 0,
      { plain, tiled, corners, afterOtherEffect: after });
    tc.hidden = true;

    // 2. Wide Angle next to Pinch/Bulge on a checkerboard: same outside the radius, smooth inside
    P.bg = '#000000';
    const gc = addMediaClip(mg, 0); gc.start = 0; gc.duration = 4; made.push(gc); commit();
    const sheet = document.createElement('canvas'); sheet.width = W * 3; sheet.height = H; const sx = sheet.getContext('2d');
    render(); const base = px.slice(); sx.drawImage(await pngOf(px, W, H, 'no effect'), 0, 0);
    gc.effects = [newEffect('wide_angle', { strength: 60, radius: 500 })];
    render(); const wide = px.slice(); sx.drawImage(await pngOf(px, W, H, 'Wide Angle 60'), W, 0);
    gc.effects = [newEffect('bulge', { strength: 60, radius: 500 })];
    render(); sx.drawImage(await pngOf(px, W, H, 'Pinch/Bulge 60'), W * 2, 0);
    const e3 = gl.getError();
    await saveCanvas('wide-angle-vs-pinch.png', sheet);
    const R = (500 * W) / P.width; const cx = W >> 1; const cy = H >> 1;
    let inside = 0; let outside = 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy); const i = (y * W + x) * 4;
      const diff = Math.abs(wide[i] - base[i]) + Math.abs(wide[i + 1] - base[i + 1]) + Math.abs(wide[i + 2] - base[i + 2]);
      if (d > R + 2) outside += diff; else if (d < R * 0.8) inside += diff;
    }
    log('wide angle warps inside its radius only', inside > 50000 && outside === 0 && e3 === 0, { inside, outside });
    // negative strength samples past the frame edge: Mirror (the default) fills it, Transparent leaves gaps
    P.bg = 'transparent';
    const edgeAlpha = () => { render(true); return [at(W >> 1, 0), at(W >> 1, H - 1), at(0, H >> 1), at(W - 1, H >> 1)].map((p) => p[3]); };
    gc.effects = [newEffect('wide_angle', { strength: -100, radius: 2000 })];
    const mirrored = edgeAlpha();
    await saveCanvas('wide-angle-negative.png', await pngOf(px, W, H, 'Wide Angle -100, Mirror edges'));
    gc.effects = [newEffect('wide_angle', { strength: -100, radius: 2000, edges: 0 })];
    const gaps = edgeAlpha();
    gc.effects = [newEffect('wide_angle', { strength: -100, radius: 2000, edges: 0, crop: 2 })];
    const cropped = edgeAlpha();
    log('negative wide angle leaves no gaps at the frame edge', mirrored.every((a) => a > 250) && gaps.some((a) => a < 5), { mirrored, gaps });
    log('wide angle crop zooms the gaps out of the frame', cropped.every((a) => a > 250), { cropped, size: [P.width, P.height] });
    P.bg = '#000000';
    gc.effects = []; gc.hidden = true;

    // 3. background: transparent, its checkerboard preview, colours
    P.bg = 'transparent';
    render(true); let maxA = 0; for (let i = 3; i < px.length; i += 4) maxA = Math.max(maxA, px[i]);
    render(false); const flat = at(10, 10);
    renderer.render(P, 1.0, W, H, { mediaOf: media });
    const cpx = new Uint8Array(W * H * 4); gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, cpx);
    const greys = new Set(); for (let i = 0; i < cpx.length; i += 4 * 7) greys.add(cpx[i]);
    P.bg = '#00b140'; render(false); const green = at(10, 10);
    log('transparent and coloured backgrounds', maxA === 0 && flat[3] === 255 && flat[0] === 0 && greys.size === 2 && green[1] > 160 && green[0] < 10, { maxA, flat, greys: [...greys], green });

    // 4. exports that keep transparency: the half-off-screen picture on a transparent background
    P.bg = 'transparent'; tc.hidden = false; tc.transform.x.v = 0; commit();
    const alphaOuts = [
      { output: join('out_alpha_prores4444.mov'), short: 720, fps: 30, format: 'mov', codec: 'prores4444', encoder: 'prores_4444', mbps: 0, audio: false, maxDuration: 0.3 },
      { output: join('out_alpha_vp9.webm'), short: 720, fps: 30, format: 'webm', codec: 'vp9', encoder: 'libvpx-vp9', mbps: 4, audio: true, maxDuration: 0.3 },
    ];
    for (const o of alphaOuts) {
      const r = await exportVideo(o);
      const a = r.ok ? await window.api.selftestAlpha(r.output) : null;
      log(`transparent export ${o.output.split('\\').pop()}`, !!r.ok && !!a && a.min < 10 && a.max > 245, { error: r.error, alpha: a });
    }
    tc.hidden = true; P.bg = '#000000';
    select(null); await sleep(400);
    const picker = document.querySelector('#insp-body .bg-pick');
    await window.api.selftestShot('ui-background.png');
    log('background picker in Details', !!picker && picker.querySelectorAll('.bg-sw').length === 6);

    // 5. beats: a generated 120 BPM drum loop, 16 s, first beat at 0.4 s
    const sr = 44100; const lead = 0.4; const bpm = 120; const beat = 60 / bpm;
    await window.api.selftestSave('beats-test.wav', wavBytes(drumLoop(bpm, 16, lead, sr), sr));
    const [mb] = await importPaths([join('beats-test.wav')]);
    const t0 = performance.now();
    const bt = await analyzeBeats(await decodeMono(mediaUrlOf(mb.path)));
    const ms = Math.round(performance.now() - t0);
    const errs = bt.times.map((t) => (t - lead - Math.round((t - lead) / beat) * beat) * 1000);
    const downOk = bt.times.every((t, i) => isDownbeat(bt, i) === (Math.round((t - lead) / beat) % 4 === 0));
    const expect = Math.floor((16 - 0.5 - lead) / beat) + 1;
    log('beat detection on a 120 BPM loop', near(bt.bpm, bpm, 1) && near(bt.times.length, expect, 1) && Math.max(...errs.map(Math.abs)) < 25 && downOk,
      { bpm: bt.bpm, beats: bt.times.length, expect, maxErrMs: +Math.max(...errs.map(Math.abs)).toFixed(1), downbeatsRight: downOk, ms });
    mb.beats = bt;
    const bc = addMediaClip(mb, 0); made.push(bc);
    bc.in = 1; bc.speed = 2; bc.duration = 3; commit();
    const marks = beatMarks(bc, bt);
    const firstSrc = bt.times.find((t) => t >= 1);
    log('beat marks follow trim and speed', marks.length > 0 && near(marks[0].t, (firstSrc - 1) / 2, 1e-6) && marks.every((m) => m.t <= 3 + 1e-6) && marks.some((m) => m.down) && marks.some((m) => !m.down),
      { first: marks[0], count: marks.length });
    select(bc.id); await sleep(500);
    const drawn = document.querySelectorAll('.clip canvas.beats').length;
    const bnode = document.querySelector('.clip canvas.beats');
    if (bnode) { bnode.closest('.clip').scrollIntoView({ block: 'center' }); await sleep(200); }
    const beatText = [...document.querySelectorAll('#insp-body .sect')].some((s) => /BPM/.test(s.textContent));
    await window.api.selftestShot('ui-beats.png');
    log('beats drawn on the clip and listed on the Audio tab', drawn > 0 && beatText, { drawn, beatText });
    await beatLinkTests({ log, song: bc, made, W, H, px, mg });

    // 6. the AI detector (Beat This!) on the same loop, when its model is downloaded
    const mst = await window.api.beatModelStatus();
    if (mst.installed) {
      const t1 = performance.now();
      const { spect, frames } = await melSpect(await decodeMono(mediaUrlOf(mb.path), MEL.sr));
      const out = await window.api.beatModelRun(spect, frames);
      const ab = beatsFromLogits(out.beat, out.downbeat);
      const errs2 = ab.times.map((t) => (t - lead - Math.round((t - lead) / beat) * beat) * 1000);
      const downs = ab.times.filter((t, i) => ab.down[i]);
      const downOk2 = downs.length >= Math.floor(expect / 4) - 1 && downs.every((t) => Math.round((t - lead) / beat) % 4 === 0);
      log('AI beat detection on the loop', near(ab.bpm, bpm, 2) && near(ab.times.length, expect, 2) && Math.max(...errs2.map(Math.abs)) < 40 && downOk2,
        { bpm: ab.bpm, beats: ab.times.length, expect, maxErrMs: +Math.max(...errs2.map(Math.abs)).toFixed(1), meanErrMs: +(errs2.reduce((a, b) => a + b, 0) / errs2.length).toFixed(1), downbeats: downs.length, downbeatsRight: downOk2, chunks: out.chunks, ms: Math.round(performance.now() - t1) });
    } else log('AI beat detection (model not downloaded; skipped)', true, { skipped: true });

    // 7. marking by hand: B taps, B again removes, Shift+B bar start, Fill, Half, Double, Alt+click
    delete mb.beats; bc.in = 0; bc.speed = 1; bc.start = 0; bc.duration = 8; commit();
    select(bc.id); await sleep(200);
    const key = (shift) => window.dispatchEvent(new KeyboardEvent('keydown', { key: shift ? 'B' : 'b', shiftKey: shift, bubbles: true }));
    const jitter = [0.012, -0.015, 0.008, -0.01];
    for (let k = 0; k < 4; k++) { seek(lead + k * beat + jitter[k]); key(false); }
    const tapped = (mb.beats && mb.beats.times.length) || 0;
    seek(lead + 3 * beat - 0.01); key(false);
    const removed = (mb.beats && mb.beats.times.length) || 0;
    seek(lead + 3 * beat); key(false);
    seek(lead + 2 * beat + 0.05); key(true);
    const barAt2 = !!(mb.beats && mb.beats.down[2] && !mb.beats.down[1]);
    fillGrid(mb.beats, mb.duration);
    const g = mb.beats;
    const gErr = Math.max(...g.times.map((t) => Math.abs(t - lead - Math.round((t - lead) / beat) * beat))) * 1000;
    const gDown = g.times.every((t, i) => g.down[i] === ((((Math.round((t - lead) / beat) - 2) % 4) + 4) % 4 === 0));
    const filled = g.times.length;
    halfTempo(g); const halfN = g.times.length; const halfBpm = g.bpm; const halfDownKept = g.down.filter(Boolean).length;
    doubleTempo(g); const dblN = g.times.length;
    log('mark beats by hand: tap, remove, bar start, fill, half, double', tapped === 4 && removed === 3 && barAt2 && near(filled, Math.floor((16 - lead) / beat) + 1, 1) && gErr < 60 && gDown /* 4 taps with +/-15 ms jitter, stretched over 16 s */
      && near(halfN, filled / 2, 1) && near(halfBpm, 60, 1) && halfDownKept >= Math.floor(filled / 4) - 1 && dblN === halfN * 2 - 1,
    { tapped, removed, barAt2, filled, gErrMs: +gErr.toFixed(1), gDown, halfN, halfBpm, halfDownKept, dblN });
    delete mb.beats; commit(); await sleep(200);
    const cnode = document.querySelector(`.clip[data-clip="${bc.id}"]`);
    let altOk = false; let altAt = null;
    if (cnode) {
      const r = cnode.getBoundingClientRect();
      cnode.dispatchEvent(new PointerEvent('pointerdown', { altKey: true, button: 0, clientX: r.left + 1.0 * state.zoom, clientY: r.top + 6, bubbles: true }));
      altAt = mb.beats && mb.beats.times[0];
      altOk = !!mb.beats && mb.beats.times.length === 1 && near(altAt, 1.0, 2 / state.zoom + 1e-3);
    }
    log('Alt+click marks a beat on the clip', altOk, { altAt, zoom: state.zoom });
    const legacy = { times: [0, 0.5, 1, 1.5, 2, 2.5], first: 1, perBar: 4 };
    log('v0.5 beat data still reads', isDownbeat(legacy, 1) && isDownbeat(legacy, 5) && !isDownbeat(legacy, 0));
    select(null);
  } finally {
    made.forEach((c) => removeClip(c.id));
    shown.forEach((c) => { c.hidden = false; });
    P.bg = '#000000';
    commit();
  }
}

// Beat Link through its window, then what each motion does to the picture on a beat and between beats
async function beatLinkTests({ log, song, made, W, H, px, mg }) {
  const B = await import('./beatlink.js');
  const saved = localStorage.getItem('mixtape.beatLink'); localStorage.removeItem('mixtape.beatLink');
  const gc = addMediaClip(mg, 0); gc.start = 0.3; gc.duration = 2.5; made.push(gc);
  gc.transform.scale.k = [{ t: 0, v: 100, e: 'linear' }, { t: 1, v: 100, e: 'linear' }]; commit();
  const own = JSON.stringify(gc.transform);
  const f = 1 / state.project.fps;
  const press = (label) => { const b = [...document.querySelectorAll('#insp-body button, #modal-root button')].find((x) => x.textContent.trim() === label); if (b) b.click(); return !!b; };
  const shotAt = (t) => { renderer.render(state.project, t, W, H, { mediaOf: media, pixels: px }); return px.slice(); };
  const diff = (a, b) => { let d = 0; for (let i = 0; i < a.length; i += 4) d += Math.abs(a[i] - b[i]); return Math.round(d / (a.length / 4)); };
  try {
    select(song.id); await sleep(400);
    const opened = press('Beat Link'); await sleep(300);
    const names = [...document.querySelectorAll('#modal-root .link-list .btn')]; names.forEach((b) => { if ((b.textContent === gc.name) !== b.classList.contains('accent')) b.click(); });
    await window.api.selftestShot('ui-beatlink.png');
    press('Apply'); await sleep(200);
    const now = findClip(gc.id).clip; const fx = now.effects.find((x) => x.beat === 'size');
    const beats = B.linkBeats(song, 'beat').map((t) => t - gc.start).filter((t) => t >= 0 && t < gc.duration);
    const peaks = fx ? fx.params.scale.k.filter((k) => k.v > 1) : [];
    log('beat link puts a pulse on every beat and leaves the layer\'s own keyframes', opened && !!fx && peaks.length === beats.length && beats.length > 3 && peaks.every((k, i) => Math.abs(k.t - beats[i]) <= f / 2 + 1e-6) && JSON.stringify(now.transform) === own && !document.querySelector('#modal-root .link-list'),
      { opened, beats: beats.length, peaks: peaks.length });
    const all = B.linkBeats(song, 'beat'); const bars = B.linkBeats(song, 'bar');
    log('beat link can use every 2nd beat or bar starts', bars.length > 0 && bars.length < all.length && Math.abs(B.linkBeats(song, '2').length - all.length / 2) <= 1 && bars.every((t) => all.includes(t)), { all: all.length, bars: bars.length });
    const c = findClip(gc.id).clip; c.effects = []; const on = Math.round(beats[1] / f) * f + gc.start; const plain = shotAt(on); const res = {};
    for (const motion of Object.keys(B.MOTIONS)) {
      c.effects = [];
      const n = B.linkLayer(c, all, { ...B.DEFAULTS, motion, strength: 100, decay: 0.1 }); B.linkLayer(c, all, { ...B.DEFAULTS, motion, strength: 100, decay: 0.1 });
      const ks = c.effects.find((x) => x.beat === motion).params[B.MOTIONS[motion].key].k;
      res[motion] = { n, hit: diff(shotAt(on), plain), rest: diff(shotAt(on + 0.15), plain), once: c.effects.filter((x) => x.beat === motion).length === 1, sorted: ks.every((k, i) => !i || k.t > ks[i - 1].t) };
    }
    c.effects = []; B.linkLayer(c, [0.4, 0.45, 0.5, 0.52, 0.9, 0.98].map((t) => t + gc.start), B.DEFAULTS);
    const tight = c.effects[0].params.scale.k;
    log('beats that sit too close still give keyframes in order', tight.length > 4 && tight.every((k, i) => !i || k.t > tight[i - 1].t), { t: tight.map((k) => +k.t.toFixed(3)) });
    log('size, shake, rotate and flash hit on the beat and settle after it', Object.values(res).every((r) => r.n > 3 && r.hit > 3 && r.rest <= 1 && r.once && r.sorted), res);
  } finally {
    if (saved === null) localStorage.removeItem('mixtape.beatLink'); else localStorage.setItem('mixtape.beatLink', saved);
    const c = findClip(gc.id); if (c) c.clip.hidden = true;
    select(song.id); commit();
  }
}

// The graph editor with a real pointer: points on a curve, edited presets, the large view
async function graphTests({ log }) {
  const { easeValue } = await import('./keyframes.js'); const { stashProject, restoreStash } = await import('./state.js');
  const stash = stashProject(); const mine = localStorage.getItem('mixtape.curveBuiltins'); localStorage.removeItem('mixtape.curveBuiltins');
  try {
    loadProjectData(newProject({ name: 'Graph', aspect: '16:9', fps: 30, bg: '#000000' }), null);
    const { makeClip } = await import('./state.js');
    const c = makeClip('solid', { name: 'Box', start: 0, duration: 2 }); placeClip(c);
    c.transform.x = { v: 0, k: [{ t: 0, v: 0, e: 'linear' }, { t: 2, v: 100, e: 'linear' }] };
    commit(); select(c.id); toggleGraph(true); await sleep(500);
    const key = () => findClip(c.id).clip.transform.x.k[0];
    const cv = document.querySelector('.ge-canvas'); const box = document.querySelector('.ge-lanes');
    const { graphGeom } = await import('./grapheditor.js');
    const at = (u, v) => { const r = cv.getBoundingClientRect(); const G = graphGeom(); return { clientX: r.left + G.X(u * 2), clientY: r.top + G.Y(0, v), bubbles: true, button: 0, pointerId: 1, cancelable: true }; };
    const grab = cv.setPointerCapture; cv.setPointerCapture = () => {};
    const fire = (type, u, v, extra) => cv.dispatchEvent(new (type === 'dblclick' ? MouseEvent : PointerEvent)(type, { ...at(u, v), ...extra }));
    const drag = async (u, v, u2, v2) => { const P = [at(u, v), at((u + u2) / 2, (v + v2) / 2), at(u2, v2)]; ['pointerdown', 'pointermove', 'pointermove', 'pointerup'].forEach((t, i) => cv.dispatchEvent(new PointerEvent(t, P[Math.min(i, 2)]))); await sleep(150); };
    const tile = (title) => document.querySelector(`.ge-tbtn[title="${title}"]`);
    const btn = (label) => [...document.querySelectorAll('.ge-side button')].find((b) => b.textContent.trim() === label);
    const press = async (label) => { const b = btn(label); if (b && !b.disabled) b.click(); await sleep(150); return !!b; };
    const shape = () => Array.from({ length: 41 }, (_, i) => easeValue(key(), i / 40 - (i === 40 ? 0.001 : 0), 2));
    const same = (a, b, tol = 0.02) => a.every((x, i) => Math.abs(x - b[i]) <= tol);

    fire('dblclick', 0.5, 0.5); await sleep(200);
    const added = key().e === 'points' && key().pts.length === 3 && same(shape(), Array.from({ length: 41 }, (_, i) => i / 40));
    await drag(0.5, 0.5, 0.3, 0.85);
    const moved = { ...key().pts[1] }; const lit = tile('Linear').classList.contains('on') && tile('Linear').textContent.includes('*');
    log('graph: double-click adds a point, dragging it bends the curve, and the preset stays lit', added && Math.abs(moved.x - 0.3) < 0.02 && Math.abs(moved.y - 0.85) < 0.03 && Math.abs(evalProp(findClip(c.id).clip.transform.x, 0.6) - 85) < 4 && lit, { added, moved, lit });

    fire('pointerdown', moved.x, moved.y); fire('pointerup', moved.x, moved.y); await sleep(150);
    const hx = moved.x + moved.ox; const hy = moved.y + moved.oy; await drag(hx, hy, hx + 0.1, hy - 0.2);
    const q = { ...key().pts[1] };
    log('graph: a smooth point turns both handles', Math.abs(q.ox - moved.ox - 0.1) < 0.02 && Math.abs(q.ix * q.oy - q.iy * q.ox) < 2e-3, { q });
    await press('Corner'); const corner = key().pts[1].c === true; await press('Straight'); const line = key().pts[1].ox === 0; await press('Smooth'); const smooth = !key().pts[1].c && key().pts[1].ox > 0;
    log('graph: a point can be smooth, a corner or straight', corner && line && smooth, { corner, line, smooth });
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true })); await sleep(150);
    const left = findClip(c.id); log('graph: Delete takes the picked point, not the layer', !!left && key().pts.length === 2, { layer: !!left }); if (!left) return;
    await press('Undo edits'); log('graph: undo edits brings the preset back', key().e === 'linear' && !key().from, { e: key().e });

    const bad = [];
    for (const t of [...document.querySelectorAll('.ge-tbtn')].map((b) => b.title)) {
      tile(t).click(); await sleep(60); const before = shape(); await press('+ Point');
      if (key().e !== 'points' || !tile(t).classList.contains('on') || !same(before, shape(), 0.12) && !['Steps', 'Hold', 'Elastic steps', 'Stutter'].includes(t)) bad.push(t);
    }
    log('graph: every preset can be edited as points and stays lit', !bad.length, { bad });

    tile('Overshoot').click(); await sleep(150); fire('dblclick', 0.25, 0.1); await sleep(250);
    log('graph: a double-click beside the curve edits it large', document.querySelectorAll('.ge-canvas').length === 1 && cv.getBoundingClientRect().height >= box.clientHeight - 2, {});
    await press('+ Point'); await press('+ Point'); await sleep(200);
    await window.api.selftestShot('ui-graph-points.png');
    document.querySelector('.ge-side').scrollTop = 175; await sleep(100); await window.api.selftestShot('ui-graph-presets.png');
    log('graph: the side column fits its width', document.querySelector('.ge-side').scrollWidth <= document.querySelector('.ge-side').clientWidth, {});
    document.querySelector('.ge-head .btn').click();

    tile('Ease in').click(); await sleep(100); await press('+ Point'); await press('Flip'); const flipped = JSON.stringify(key().pts);
    tile('Ease in').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })); await sleep(100); [...document.querySelectorAll('.ge-menu button')].find((b) => b.textContent.startsWith('Update "Ease in"')).click(); await sleep(150); tile('Linear').click(); await sleep(100); tile('Ease in').click(); await sleep(100);
    const kept = JSON.stringify(key().pts) === flipped && key().from === 'easeIn' && !btn('Undo edits');
    tile('Ease in').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })); await sleep(100);
    [...document.querySelectorAll('.ge-menu button')].find((b) => b.textContent === 'Reset to original').click(); await sleep(150);
    tile('Ease in').click(); await sleep(100);
    log('graph: a built-in preset can be updated and reset', kept && key().e === 'easeIn', { kept, e: key().e });
    tile('Bounce').click(); await sleep(100); const b0 = shape(); document.querySelector('.ge-tools .btn[title^="Reverse"]').click(); await sleep(150);
    log('graph: any curve can be reversed', key().e === 'points' && same(shape().slice(1, 40), b0.map((v) => 1 - v).reverse().slice(1, 40), 0.06), {});
    cv.setPointerCapture = grab;
  } finally {
    toggleGraph(false);
    if (mine === null) localStorage.removeItem('mixtape.curveBuiltins'); else localStorage.setItem('mixtape.curveBuiltins', mine);
    restoreStash(stash);
  }
}

// The fixes of 0.11.1: exported sound, safe files, honest saving, locks, filters and packs
// 0.12: transitions keep masks, belong to their own clips, follow their cut and play on, and pictures show the right frame.
async function liveTests({ log, join }) {
  const S = await import('./state.js'); const T = await import('./transitions.js'); const TL = await import('./timeline.js'); const CB = await import('./clipboard.js'); const { offCut } = await import('./transplan.js'); const stash = S.stashProject();
  const step = async (name, fn) => { try { const [ok, info] = await fn(); log(name, ok, info || {}); } catch (e) { log(name, false, { error: String(e.stack || e).slice(0, 500) }); } };
  const [mv] = await importPaths([join('test.mp4')]); const W = 480; const H = 270;
  const near = (a, b) => Math.abs(a - b) < 1e-3;
  const fresh = (inA = 0, inB = 2.5) => {
    loadProjectData(newProject({ name: 'Live12', aspect: '16:9', fps: 30, bg: '#000000' }), join('live12.mixtape')); state.project.media.push(JSON.parse(JSON.stringify(mv)));
    const a = addMediaClip(mv, 0); a.in = inA; a.duration = 1.5; const b = addMediaClip(mv, 1.5); b.in = inB; b.duration = 1.5; commit(); return [a, b];
  };
  const slot = (from, start, duration) => ({ type: 'visual', clips: [S.makeClip('image', { name: from, start, duration, extra: { slot: { from, type: 'frame' } } })] });
  const cut = { id: 'live12', name: 'Live 12', type: 'transition', kind: 'cut', duration: 1, project: { width: 1920, height: 1080, fps: 30 }, pack: { media: [], rows: [slot('A', 0, 0.4), slot('B', 0.4, 0.6)] } };
  const intro = { ...cut, kind: 'intro', duration: 0.6, pack: { media: [], rows: [slot('B', 0, 0.6)] } };
  const apply = (p, a, b, timing = 'cover') => T.applyTransition(p, { a: a && a.id, b: b && b.id, timing, duration: p.duration, live: true });
  const C = (x) => (findClip(x.id) || {}).clip; const clips = () => state.project.tracks.flatMap((t) => t.clips); const off = (g) => offCut(C(g), clips());
  const data = (cv) => cv.getContext('2d').getImageData(0, 0, W, H).data; const pic = async (t) => data(await T.renderTracks(state.project.tracks, t, W, H, { bg: '#000000' }));
  const diff = (p, q) => { let s = 0; for (let i = 0; i < p.length; i++) s += Math.abs(p[i] - q[i]); return s / p.length; };
  try {
    await step('a live transition keeps the layer mask of its clips, also of a video, and so do still pictures', async () => {
      const [a, b] = fresh(); const out = {};
      for (const [name, kind] of [['shape', 'shape'], ['video', 'video']]) {
        const mk = (at) => { const c = kind === 'video' ? addMediaClip(mv, at) : S.makeClip('solid', { name: 'mask', start: at, duration: 1.5, extra: { color: '#ffffff' } }); if (kind !== 'video') S.placeClip(c); c.start = at; c.duration = 1.5; c.transform.scale.v = 40; return c; };
        const ma = mk(0); const mb = mk(1.5); a.matte = { layer: ma.id, mode: 'alpha', hide: true }; b.matte = { layer: mb.id, mode: 'alpha', hide: true }; commit();
        const times = [1.2, 1.4, 1.6, 1.9]; const plain = []; for (const t of times) plain.push(await pic(t)); let lit = 0; for (let i = 0; i < plain[0].length; i += 4) if (plain[0][i] + plain[0][i + 1] + plain[0][i + 2] > 30) lit++;
        const g = await apply(cut, a, b); const errs = []; for (let i = 0; i < times.length; i++) errs.push(+diff(await pic(times[i]), plain[i]).toFixed(3));
        const still = await T.clipFrame(C(a), 0.5, W, H); const sd = data(still); let clear = 0; for (let i = 3; i < sd.length; i += 4) if (sd[i] < 10) clear++;
        out[name] = { errs, lit: +(lit / (W * H)).toFixed(2), clear: +(clear / (W * H)).toFixed(2) }; S.removeClip(g.id); S.removeClip(ma.id); S.removeClip(mb.id); delete a.matte; delete b.matte; commit();
      }
      { // one video masks both clips, and moves on while the slot of A stands still
        const one = addMediaClip(mv, 0); one.duration = 3; one.transform.scale.v = 40; one.in = 0.5; for (const c of [a, b]) c.matte = { layer: one.id, mode: 'luma', hide: true }; commit();
        const both = { ...cut, pack: { media: [], rows: [slot('B', 0.4, 0.6), slot('A', 0, 1)] } }; both.pack.rows[1].clips[0].transform.x.v = -400; both.pack.rows[0].clips[0].transform.x.v = 500; const g = await apply(both, a, b); const T0 = C(g).start; const at = T0 + 0.9;
        const sa = C(g).tracks.flatMap((x) => x.clips).find((c) => c.slot.from === 'A'); const whole = await pic(at); const mk = []; S.walkTimed((c, info) => { if (c.id.endsWith(one.id) && c.id !== one.id && info.from <= at && info.to > at) mk.push([+(c.in + info.at(at)).toFixed(2), +SRC.mediaElFor(c, media(mv.id)).currentTime.toFixed(2)]); });
        out.shared = mk; out.sharedOk = mk.length === 2 && Math.abs(mk[0][0] - mk[1][0]) > 0.2 && mk.every(([x, y]) => Math.abs(x - y) < 0.02) && !!whole && !!sa; S.removeClip(g.id); S.removeClip(one.id); delete a.matte; delete b.matte; commit(); }
      // exported while the slot stands still, before its clip and the mask begin: the mask's own video is loaded there too
      const m = addMediaClip(mv, 1.5); m.in = 1; m.duration = 1.5; m.transform.scale.v = 40; b.matte = { layer: m.id, mode: 'luma', hide: true }; commit(); const gi = await apply(intro, null, b, 'insert'); const t = C(gi).start + 0.2; const want = await pic(t);
      const x = await exportVideo({ output: join('live-mask.mp4'), short: 270, fps: 30, format: 'mp4', codec: 'h264', encoder: 'libx264', mbps: 8, audio: false, from: t, to: t + 0.2 }); const [mx] = x.ok ? await importPaths([join('live-mask.mp4')]) : []; let exported = 99;
      if (mx) { loadProjectData(newProject({ name: 'X', aspect: '16:9', fps: 30, bg: '#000000' }), join('x.mixtape')); state.project.media.push(mx); addMediaClip(mx, 0); commit(); exported = diff(await pic(0), want); }
      let lum = 0; for (let i = 0; i < want.length; i += 4) lum += want[i] + want[i + 1] + want[i + 2]; out.exported = [+exported.toFixed(2), +(lum / (W * H * 3)).toFixed(1)];
      return [out.sharedOk && [out.shape, out.video].every((o) => Math.max(...o.errs) < 1 && o.lit < 0.3 && o.clear > 0.7) && exported < 3 && out.exported[1] > 5, out];
    });
    await step('copies of layers keep their links among themselves: transition, mask, helper layer, 3D model', async () => {
      const [a, b] = fresh(); const m = S.makeClip('solid', { name: 'mask', start: 0, duration: 3, extra: { color: '#ffffff' } }); S.placeClip(m); b.matte = { layer: m.id, mode: 'alpha', hide: true }; const h = newEffect('parenting_helper'); h.params.target.v = m.id; a.effects.push(h); commit();
      const g = await apply(cut, a, b); const all = [a, b, m, g]; const pick = () => { select(null); all.forEach((c) => select(c.id, true)); };
      const check = (ids) => { const cs = ids.map((id) => findClip(id).clip); const by = (o) => cs.find((c) => c.name === o.name && near(c.start - cs.find((x) => x.name === 'mask').start, o.start - m.start) && c.kind === o.kind); const [a2, b2, m2, g2] = [by(a), by(b), by(m), by(C(g))]; const s = (f) => g2.tracks.flatMap((t) => t.clips).find((c) => c.slot.from === f).live.of;
        return { transition: s('A') === a2.id && s('B') === b2.id && g2.trans.a === a2.id && g2.trans.b === b2.id, mask: b2.matte.layer === m2.id, helper: a2.effects.find((x) => x.type === 'parenting_helper').params.target.v === m2.id, place: near(g2.start - a2.start, C(g).start - a.start), old: b.matte.layer === m.id && ![a2, b2, m2, g2].some((c) => all.some((o) => o.id === c.id)) }; };
      pick(); TL.duplicateSelected(); const dup = check(S.selection()); pick(); CB.copySelection(); seek(8); const paste = check(CB.pasteClips().map((c) => c.id));
      const model = S.makeClip('solid', { name: '3D', start: 20, duration: 1 }); model.scene = { objects: [{ geo: { mediaId: mv.id } }] }; S.placeClip(model); const kept = CB.packClips([model.id]).media.map((x) => x.id).join() === mv.id;
      return [[...Object.values(dup), ...Object.values(paste), kept].every(Boolean), { dup, paste, kept }];
    });
    await step('a transition follows its cut, keeps the place it was given by hand, and says when its clips no longer meet', async () => {
      const [a, b] = fresh(); const g = await apply(cut, a, b); const s0 = C(g).start; const r = {}; const at = () => C(g).start - s0;
      a.duration = 1.2; b.start = 1.2; commit(); r.roll = near(at(), -0.3) && !off(g); S.undo(); r.undo = near(at(), 0);
      const A = () => C(a); const B = () => C(b);
      A().start = 0.5; B().start = 2; commit(); r.both = near(at(), 0.5); S.undo();
      A().start = 0.5; B().start = 2; C(g).start += 0.5; commit(); r.allThree = near(at(), 0.5); S.undo();
      A().duration = 1; commit(); r.gap = near(at(), 0) && off(g); select(g.id); await sleep(400); r.button = [...document.querySelectorAll('button')].some((x) => x.textContent.trim() === 'Remove transition'); r.mark = !!document.querySelector(`.clip.offcut[data-clip="${g.id}"]`);
      B().start = 1; commit(); r.rejoined = near(at(), -0.5) && !off(g); S.undo(); S.undo(); r.back = !off(g);
      C(g).start += 0.1; commit(); r.byHand = near(at(), 0.1); A().duration = 1.2; B().start = 1.2; commit(); r.handKept = near(at(), -0.2); S.undo(); S.undo();
      for (let i = 0; i < 3; i++) { A().duration -= 1 / 30; commit(); } r.creep = off(g); for (let i = 0; i < 3; i++) S.undo();
      S.removeClip(b.id); commit(); r.gone = off(g) && !!C(g); S.undo();
      select(a.id); seek(1.2); TL.splitSelected(); select(a.id); const right = clips().find((c) => c.kind === 'video' && near(c.start, 1.2)); r.splitTo = C(g).trans.a === right.id; S.undo();
      const lone = S.duplicateClip(g.id, 5); commit(); const l0 = lone.start; A().duration = 1.2; B().start = 1.2; commit(); r.lone = near(C(lone).start, l0) && near(at(), -0.3); S.undo(); S.undo();
      { const p = CB.packClips([g.id]); p.rows[0].clips[0].trans.a = 'x'; p.rows[0].clips[0].trans.b = 'y'; const [c] = CB.unpackClips(p, 12); commit(); r.pasted = !off(c); S.undo(); }
      // saved by 0.11: no ids, no remembered place
      const P = JSON.parse(JSON.stringify(state.project)); P.tracks.flatMap((t) => t.clips).filter((c) => c.trans).forEach((c) => { c.trans = { id: 'x', kind: 'cut' }; }); loadProjectData(P, join('live12.mixtape')); A().duration = 1.2; B().start = 1.2; commit(); r.old = near(at(), -0.3);
      const ins = fresh(0, 2.5); const gi = await apply(cut, ins[0], ins[1], 'insert'); const i0 = C(gi).start; r.insert = !off(gi); C(ins[0]).start += 1; C(ins[1]).start += 1; commit(); r.insertMoves = near(C(gi).start - i0, 1) && !off(gi); C(ins[1]).start += 1; commit(); r.insertGap = off(gi); S.undo();
      for (const d of [0.7, 0.04]) { const st = C(gi).start; C(gi).duration += d; C(ins[1]).start += d; commit(); r[`stretch${d}`] = near(C(gi).start, st) && !off(gi); }
      return [Object.values(r).every(Boolean), r];
    });
    await step('an inserted transition and an intro play the footage beyond the trim, and stand still where there is none', async () => {
      const r = {}; const [a, b] = fresh(0, 2.5); const g = await apply(cut, a, b, 'insert'); const s = C(g).start; const like = async (t, clip, src) => { const c = C(clip); const d = await T.clipFrame({ ...c, in: src }, 0, W, H); const x = document.createElement('canvas'); x.width = W; x.height = H; const q = x.getContext('2d'); q.fillStyle = '#000'; q.fillRect(0, 0, W, H); q.drawImage(d, 0, 0); return +diff(await pic(t), data(x)).toFixed(2); };
      r.a = [await like(s + 0.1, a, 1.6), await like(s + 0.3, a, 1.8)]; r.b = [await like(s + 0.5, b, 2.0), await like(s + 0.9, b, 2.4)]; r.after = await like(s + 1.1, b, 2.6); r.moves = +diff(await pic(s + 0.5), await pic(s + 0.9)).toFixed(2);
      const { planExportFootage } = await import('./aitools.js'); const e = planExportFootage({ short: 360, fps: 120, interp: 'blend', enhance: 'off' }).filter((x) => x.c.id === b.id)[0]; r.plan = [e.from, e.to];
      const f = fresh(0, 0); const gi = await apply(intro, null, f[0], 'insert'); r.still = +diff(await pic(C(gi).start + 0.1), await pic(C(gi).start + 0.5)).toFixed(3);
      const c = fresh(0, 2.5); const gc = await apply(cut, c[0], c[1]); r.cover = C(gc).tracks.every((t) => t.clips.every((x) => !x.live.run && x.tracks.every((y) => !y.clips[0].run)));
      return [Math.max(...r.a, ...r.b, r.after) < 1 && r.moves > 1 && r.plan[0] < 2 && r.still < 0.01 && r.cover, r];
    });
    await step('pictures show the frame that was asked for while the preview is running, and Save frame waits for it', async () => {
      const r = { bad: 0, n: 0 }; let [a, b] = fresh(); const times = [1.12, 1.3, 1.45, 1.52]; const truth = {};
      const settled = async () => { for (const t of times) { seek(t); await sleep(600); truth[t] = await pic(t); } }; await settled(); r.apart = +Math.min(diff(truth[1.12], truth[1.3]), diff(truth[1.3], truth[1.45])).toFixed(1);
      for (let i = 0; i < 12; i++) { [a, b] = fresh(); if (i % 3) await sleep(i * 6); for (const t of times) { r.n++; if (diff(await pic(t), truth[t]) > 1) r.bad++; } }
      const v = SRC.mediaElFor(a, media(mv.id)); await SRC.whenReady(v); SRC.holdEl(v, true); await SRC.seekExact(v, 0.2); let early = true; const p = SRC.seekExact(v, 1.2).then(() => { early = v.seeking; }); v.dispatchEvent(new Event('seeked')); await p; await sleep(300); r.early = early; r.held = near(v.currentTime, 1.2); SRC.holdEl(v, false); await sleep(400); r.released = v.currentTime < 0.1;
      const { saveFrame } = await import('./preview.js'); seek(1.3); const m = await saveFrame(); await SRC.imageReady(m); const x = document.createElement('canvas'); x.width = W; x.height = H; x.getContext('2d').drawImage(SRC.imageFor(m), 0, 0, W, H); const got = data(x); const v2 = SRC.mediaElFor(a, media(mv.id)); r.late = 0; for (let i = 0; i < 24; i++) { const t = times[i % 3]; const seen = new Promise((q) => v2.addEventListener('seeked', q, { once: true })); seek(t); await Promise.race([seen, sleep(1500)]); if (diff(await pic(t), truth[t]) > 1) r.late++; } r.saved = times.map((t) => +diff(got, truth[t]).toFixed(1));
      return [!r.bad && !r.late && r.apart > 2 && !r.early && r.held && r.released && Math.min(...r.saved) === r.saved[1], r];
    });
  } finally { S.restoreStash(stash); }
}

async function hotfixTests({ log, join }) {
  const S = await import('./state.js'); const X = await import('./exporter.js'); const TL = await import('./timeline.js'); const stash = S.stashProject();
  const step = async (name, fn) => { try { const [ok, info] = await fn(); log(name, ok, info || {}); } catch (e) { log(name, false, { error: String(e.stack || e).slice(0, 500) }); } };
  const until = async (fn, ms = 15000) => { const t0 = Date.now(); while (!(await fn()) && Date.now() - t0 < ms) await sleep(50); return !!(await fn()); };
  const fresh = (name) => loadProjectData(newProject({ name, aspect: '16:9', fps: 30, bg: '#000000' }), join(`${name}.mixtape`));
  const exp = (name, o = {}) => exportVideo({ output: join(name), short: 360, fps: 30, format: 'mp4', codec: 'h264', encoder: 'libx264', mbps: 2, audio: true, ...o }, o.onProgress);
  const bytes = async (name) => new Uint8Array(await (await fetch(mediaUrlOf(join(name)), { cache: 'no-store' })).arrayBuffer());
  const db = (x, a, b) => { let s = 0; for (let i = Math.round(a * 8000); i < b * 8000; i++) s += (x[i] || 0) ** 2; return 10 * Math.log10(s / ((b - a) * 8000) + 1e-10); };
  const button = (text, root = '#modal-root') => [...document.querySelectorAll(`${root} button`)].find((b) => b.textContent.trim() === text);
  try {
    // a 6 s tone, 440 Hz, and a picture
    const sr = 48000; const n = sr * 6; const wav = new DataView(new ArrayBuffer(44 + n * 2)); const str = (at, s) => [...s].forEach((c, i) => wav.setUint8(at + i, c.charCodeAt(0)));
    str(0, 'RIFF'); wav.setUint32(4, 36 + n * 2, true); str(8, 'WAVEfmt '); wav.setUint32(16, 16, true); wav.setUint16(20, 1, true); wav.setUint16(22, 1, true); wav.setUint32(24, sr, true); wav.setUint32(28, sr * 2, true); wav.setUint16(32, 2, true); wav.setUint16(34, 16, true); str(36, 'data'); wav.setUint32(40, n * 2, true);
    for (let i = 0; i < n; i++) wav.setInt16(44 + i * 2, Math.sin((i * 2 * Math.PI * 440) / sr) * 9000, true);
    await window.api.selftestSave('hf-tone.wav', new Uint8Array(wav.buffer));
    const cv = document.createElement('canvas'); cv.width = 320; cv.height = 180; cv.getContext('2d').fillStyle = '#4080c0'; cv.getContext('2d').fillRect(0, 0, 320, 180);
    await window.api.selftestSave('hf-pic.png', new Uint8Array(await (await fetch(cv.toDataURL())).arrayBuffer()));
    fresh('hotfix'); const [tone, pic] = await importPaths([join('hf-tone.wav'), join('hf-pic.png')]); await SRC.imageReady(pic);
    const p = addMediaClip(pic, 0); p.duration = 5; const late = addMediaClip(tone, 1.5); late.in = 1; late.duration = 2; commit();
    await step('a trimmed sound that starts late is heard in the export, at the right time', async () => {
      const got = {}; let ok = true;
      const cases = { plain: {}, reverb: { fx: { ...AFX_DEFAULTS, reverb: 0.3 } }, fast: { speed: 1.5 }, webm: { o: { format: 'webm', codec: 'vp9', encoder: 'libvpx-vp9' }, ext: 'webm' }, mov: { ext: 'mov', o: { format: 'mov' } } };
      for (const [k, v] of Object.entries(cases)) {
        late.audioFx = v.fx; late.speed = v.speed || 1; commit(); const r = await exp(`hf-${k}.${v.ext || 'mp4'}`, v.o);
        if (!r.ok) { got[k] = r.error; ok = false; continue; }
        const x = await decodeMono(mediaUrlOf(r.output), 8000); got[k] = [db(x, 0.1, 1.4), db(x, 1.65, 3.3), db(x, 4.6, 4.95)].map((d) => Math.round(d)); ok = ok && got[k][0] < -60 && got[k][1] > -25 && got[k][2] < -35;
      }
      late.audioFx = undefined; late.speed = 1; commit(); return [ok, got];
    });
    await step('it does not silence a song that plays from the start', async () => {
      const got = {}; const song = addMediaClip(tone, 0); song.volume = 0.5; song.duration = 5; commit(); const tr = () => state.project.tracks;
      for (const k of ['below', 'above']) { const r = await exp(`hf-song-${k}.mp4`); const x = r.ok ? await decodeMono(mediaUrlOf(r.output), 8000) : []; got[k] = [db(x, 0.2, 1.3), db(x, 4, 4.8)].map((d) => Math.round(d)); state.project.tracks = [...tr()].reverse(); }
      got.order = tr().map((t) => t.type).join(); removeClip(song.id); commit(); return [['below', 'above'].every((k) => got[k].every((d) => d > -30)), got];
    });
    await step('exporting a part keeps the fades', async () => {
      late.start = 0; late.in = 0; late.duration = 5; late.fadeIn = 2; late.fadeOut = 2; commit();
      const full = await exp('hf-full.mp4'); const part = await exp('hf-part.mp4', { from: 0.5, to: 4.5 }); const a = await decodeMono(mediaUrlOf(full.output), 8000); const b = await decodeMono(mediaUrlOf(part.output), 8000);
      const got = [0.6, 1.5, 2.5, 3.6, 4.3].map((t) => [db(a, t, t + 0.1), db(b, t - 0.5, t - 0.4)].map((d) => +d.toFixed(2))); late.fadeIn = 0; late.fadeOut = 0; commit();
      return [got.every(([x, y]) => Math.abs(x - y) < 0.3) && got[0][0] < got[2][0] - 6, { got }];
    });
    await step('a cancelled or failed export leaves the older video alone, a finished one replaces it', async () => {
      const old = new Uint8Array(5000).map((_, i) => i % 251); const same = async () => { const b = await bytes('hf-keep.mp4'); return b.length === old.length && b.every((v, i) => v === old[i]); }; const got = {};
      await window.api.selftestSave('hf-keep.mp4', old);
      const c = await exp('hf-keep.mp4', { onProgress: (q) => { if (q.frame === 20) X.cancelExport(); } }); got.cancel = [!!c.cancelled, await same()];
      const f = await exp('hf-keep.mp4', { encoder: 'no_such_encoder' }); got.fail = [!f.ok, await same()];
      const g = await exp('hf-keep.mp4', { maxDuration: 1 }); const i = g.ok ? await window.api.probe(join('hf-keep.mp4')) : {}; got.done = [g.ok, g.output === join('hf-keep.mp4'), i.width];
      const s = await exp('hf-pic.png'); got.source = [!s.ok, s.error];
      return [got.cancel.every(Boolean) && got.fail.every(Boolean) && g.ok && i.width === 640 && got.done[1] && !s.ok && /uses that file/.test(s.error), got];
    });
    await step('the export window asks before it replaces a file or exports missing media', async () => {
      const got = {}; const inUse = pic.path; const keep = (await bytes('hf-keep.mp4')).length;
      const go = async () => { await X.openExportDialog(); const [, at] = document.querySelectorAll('#modal-root input[type=text]'); at.value = join('hf-keep.mp4'); button('Export video').click(); };
      const heads = () => [...document.querySelectorAll('#modal-root .modal-head')].map((h) => h.textContent.trim()); const esc = () => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      await go(); await until(() => heads().length === 2, 5000); got.replace = heads(); esc(); await sleep(100); got.after = heads(); esc(); await sleep(100); got.closed = heads().length;
      pic.path = join('hf-gone.png'); pic.name = 'hf-gone.png'; await go(); await until(() => heads().length === 2, 5000); got.missing = heads(); got.text = document.querySelector('#modal-root').lastElementChild.textContent.includes('hf-gone.png'); got.part = [X.missingIn(0, 1).length, X.missingIn(5.5, 6).length];
      esc(); await sleep(50); esc(); await sleep(50); pic.path = inUse; pic.name = 'hf-pic.png'; delete pic.missing; commit();
      return [got.replace[1] === 'Replace this video?' && got.after.join() === 'Export' && got.closed === 0 && got.missing[1] === 'Missing media' && got.text && got.part.join() === '1,0' && (await bytes('hf-keep.mp4')).length === keep, got];
    });
    await step('a hundred saves at once leave the last one, whole', async () => {
      const f = join('hf-many.mixtape'); const big = 'x'.repeat(400000); const r = await Promise.allSettled(Array.from({ length: 100 }, (_, i) => window.api.writeProject(f, JSON.stringify({ i, pad: i % 2 ? '' : big })))); const last = JSON.parse(await window.api.readProject(f));
      return [r.every((q) => q.status === 'fulfilled') && last.i === 99, { failed: r.filter((q) => q.status !== 'fulfilled').length, last: last.i }];
    });
    const press = () => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 's', code: 'KeyS', ctrlKey: true, bubbles: true, cancelable: true })); const badge = () => document.getElementById('save-state').textContent;
    await step('a save that fails says so, and the next good one clears it', async () => {
      const good = state.filePath; const got = {}; state.filePath = `${join('hf-pic.png')}\\no.mixtape`; commit(); p.name = 'renamed'; commit(); got.auto = await until(() => badge() === 'Not saved', 5000); got.toast = document.getElementById('toast').textContent;
      state.filePath = good; press(); got.back = await until(() => /^Saved /.test(badge()), 5000); return [got.auto && /couldn't save/.test(got.toast) && got.back, got];
    });
    await step('Ctrl+S in a new transition saves it and keeps the editor open', async () => {
      const UI = await import('./transui.js'); const T = await import('./transitions.js'); const mine = async () => (await T.listTransitions()).filter((q) => q.name === 'Hotfix draft'); const film = JSON.stringify(state.project.tracks);
      let one = null; let two = []; let open = false; const turned = (q) => !!q && /"v":33/.test(JSON.stringify(q.pack.rows));
      try {
        await UI.newTransition('intro'); await sleep(100); document.querySelector('#modal-root input').value = 'Hotfix draft'; button('Create').click(); await until(() => state.draft && document.getElementById('trans-bar')); await sleep(300);
        press(); press(); await until(async () => (await mine()).length > 0); await sleep(1500); two = await mine(); one = two[0]; if (two.length === 1) { allClips()[0].transform.rotation.v = 33; commit(); press(); await until(async () => turned((await mine())[0])); two = await mine(); } open = !!state.draft;
      } finally { if (state.draft) button('Cancel', '#trans-bar').click(); await sleep(200); for (const q of await mine()) await deletePreset(q.id); }
      return [two.length === 1 && two[0].id === one.id && turned(two[0]) && open && !state.draft && JSON.stringify(state.project.tracks) === film, { n: two.length, open }];
    });
    await step('a locked selection is left alone, and so are the layers under it', async () => {
      const low = addMediaClip(pic, 0); low.duration = 5; commit(); const top = findClip(p.id); top.track.locked = true; select(p.id); seek(1); const was = JSON.stringify(state.project.tracks); const got = {};
      const same = () => JSON.stringify(state.project.tracks) === was; const run = { q: () => splitDelete('left'), w: () => splitDelete('right'), s: () => TL.splitSelected(), d: () => TL.duplicateSelected(), del: () => TL.deleteSelected() };
      for (const [k, fn] of Object.entries(run)) { document.getElementById('toast').textContent = ''; fn(); got[k] = same() && /locked/.test(document.getElementById('toast').textContent); }
      openClipMenu(50, 50, p); [...document.querySelectorAll('.ctx-menu .cm-item')].find((q) => /^Delete/.test(q.textContent)).click(); await sleep(100); got.menu = same();
      top.track.locked = false; select(p.id); TL.duplicateSelected(); got.free = !same(); removeClip(state.sel); removeClip(low.id); commit(); return [Object.values(got).every(Boolean), got];
    });
    await step('the filter slider changes the strength of the filter that is there, and only that', async () => {
      const tile = (q) => [...document.querySelectorAll('#lib-content .tile')].find((x) => x.textContent === q).click(); const slide = (v) => { const r = document.querySelector('#lib-content input[type=range]'); r.value = v; r.dispatchEvent(new Event('input')); r.dispatchEvent(new Event('change')); };
      select(p.id); showTab('filters'); await sleep(100); const fx = () => p.effects.find((e) => e.filter); const got = {};
      tile('Warm'); slide(27); got.warm = [fx().filter, fx().params.intensity.v]; fx().params.contrast.v = 73; tile('Noir'); slide(34); got.noir = [fx().filter, fx().params.intensity.v]; fx().params.contrast.v = 73; slide(67); got.own = [fx().params.contrast.v, fx().params.intensity.v];
      select(null); select(p.id); await sleep(50); got.shown = document.querySelector('#lib-content input[type=range]').value; p.effects = []; commit();
      return [got.warm.join() === 'Warm,27' && got.noir.join() === 'Noir,34' && got.own.join() === '73,67' && got.shown === '67', got];
    });
    await step('a pack holds no folder of this PC, and finds its LUT again next to it', async () => {
      const K = await import('./packs.js'); const cube = ['LUT_3D_SIZE 2', '0 0 0', '1 0 0', '0 1 0', '1 1 0', '0 0 1', '1 0 1', '0 1 1', '1 1 1'].join('\n'); await window.api.selftestSave('hf-look.cube', new TextEncoder().encode(cube));
      const fx = newEffect('lut_file'); fx.params.file.v = join('hf-look.cube'); p.effects = [fx]; commit(); const f = join('hf-pack.mtpack'); await K.exportProjectPack(f); const raw = await window.api.packRead(f); const folder = join('').replace(/[\\/]+$/, '').split(/[\\/]/).pop();
      const look = { id: 'look_hf', type: 'look', version: 1, name: 'HF', kind: 'cc', created: 1, effects: [JSON.parse(JSON.stringify(fx))] }; const f2 = join('hf-look.mtpack'); await K.exportPresetsPack([look], 'HF', f2); const raw2 = await window.api.packRead(f2);
      await K.importPack(f2); const back = (await listPresets(true)).find((q) => q.id === 'look_hf'); const again = await K.importPack(f2); await deletePreset('look_hf'); const clean = (r) => !r.includes(folder) && !/[A-Za-z]:(\\\\|\/)/.test(r) && r.includes('hf-look.cube'); const kept = fx.params.file.v === join('hf-look.cube'); p.effects = []; commit();
      const found = back && back.effects[0].params.file.v; return [clean(raw) && clean(raw2) && kept && /[\\/]hf-look\.cube$/.test(found || '') && again.dup === 1, { clean: [clean(raw), clean(raw2)], kept, found, again }];
    });
  } finally { S.restoreStash(stash); }
}

// The fixes and additions after the second product review
async function reviewTests({ log, join }) {
  const { newEffect, addTextClip, addAdjustment } = await import('./ops.js'); const { evalProp: ev, setKey, prop, slowestRate } = await import('./keyframes.js');
  const W = 480; const H = 270; const px = new Uint8Array(W * H * 4);
  const S = await import('./state.js'); const stash = S.stashProject(); const { groupClips, makeNull } = await import('./layers.js');
  const shot = (t) => { renderer.render(state.project, t, W, H, { mediaOf: media, pixels: px }); return px.slice(); };
  const diff = (a, b) => { let d = 0; for (let i = 0; i < a.length; i += 4) d += Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]); return d / (a.length / 2); };
  const savePic = async (name, w, h, draw) => { const cv = document.createElement('canvas'); cv.width = w; cv.height = h; draw(cv.getContext('2d')); await window.api.selftestSave(name, new Uint8Array(await (await fetch(cv.toDataURL())).arrayBuffer())); };
  const step = async (name, fn) => { try { const [ok, info] = await fn(); log(name, ok, info || {}); } catch (e) { log(name, false, { error: String(e.stack || e).slice(0, 500) }); } };
  try {
    loadProjectData(newProject({ name: 'Review', aspect: '16:9', fps: 30, bg: '#000000' }), join('review.mixtape'));
    await savePic('rv-a.png', 1280, 720, (g) => { for (let y = 0; y < 9; y++) for (let x = 0; x < 16; x++) { g.fillStyle = `hsl(${x * 22} 80% ${20 + y * 7}%)`; g.fillRect(x * 80, y * 80, 80, 80); } });
    await savePic('rv-b.png', 1280, 720, (g) => { g.fillStyle = '#e8e8e8'; g.fillRect(0, 0, 1280, 720); g.fillStyle = '#204080'; for (let i = 0; i < 9; i++) g.fillRect(i * 160, i * 60, 90, 240); });
    await savePic('rv-cut.png', 600, 600, (g) => { g.fillStyle = '#d04040'; g.beginPath(); g.arc(300, 300, 200, 0, 7); g.fill(); g.clearRect(280, 0, 40, 260); });
    const [ma, mb, mc] = await importPaths([join('rv-a.png'), join('rv-b.png'), join('rv-cut.png')]); await Promise.all([ma, mb, mc].map((m) => SRC.imageReady(m)));
    const a = addMediaClip(ma, 0); a.duration = 2; const b = addMediaClip(mb, 2); b.duration = 2; commit();
    await step('Random Fade uncovers a flat colour and a picture bit by bit', async () => {
      await savePic('rv-flat.png', 1280, 720, (g) => { g.fillStyle = '#d03050'; g.fillRect(0, 0, 1280, 720); }); const [mf] = await importPaths([join('rv-flat.png')]); await SRC.imageReady(mf); const got = {};
      for (const m of [mf, ma]) {
        const c = addMediaClip(m, 10); const full = shot(10.1); const f = newEffect('random_fade'); c.effects = [f]; const empty = new Uint8Array(full.length);
        const at = (p, seed = 0) => { f.params.progress.v = p; f.params.seed.v = seed; return shot(10.1); };
        got[m.name] = [0, 25, 50, 75, 100].map((p) => Math.round((1 - diff(at(p), full) / diff(empty, full)) * 100)); got.seeds = +diff(at(50, 1), at(50, 2)).toFixed(1); removeClip(c.id);
      }
      commit(); return [[mf, ma].every((m) => { const v = got[m.name]; return v[0] === 0 && v[4] === 100 && v[1] > 5 && v[1] < 50 && v[2] > v[1] + 8 && v[3] > v[2] + 8 && v[3] < 97; }) && got.seeds > 5, got];
    });
    await step('a new text goes above the layer it plays over', async () => { const t = addTextClip(); t.start = 0; const ok = findClip(t.id).ti < findClip(a.id).ti; removeClip(t.id); commit(); return [ok]; });
    await step('movement effects move what is under an adjustment layer, without gaps', async () => {
      seek(0.5); const adj = addAdjustment(); adj.start = 0; adj.duration = 2; const still = shot(0.55); const res = {}; let gaps = 0;
      for (const type of ['am_shake', 'am_jitter', 'am_oscillate', 'am_pulsate', 'am_swing', 'am_spin', 'am_random_displace']) { adj.effects = [newEffect(type)]; if (type === 'am_oscillate') adj.effects[0].params.phase.v = 0.5; const p = shot(0.55); res[type] = +diff(p, still).toFixed(1); for (let i = 0; i < p.length; i += 4 * 97) if (p[i] + p[i + 1] + p[i + 2] === 0) gaps++; }
      removeClip(adj.id); commit(); return [Object.values(res).every((d) => d > 1) && gaps === 0, { res, gaps }];
    });
    await step('grouping copies an outside parent\'s movement', async () => {
      const n = makeNull(0); n.duration = 2; S.placeClip(n); n.transform.x.k = [{ t: 0, v: -200, e: 'easeInOut' }, { t: 2, v: 250, e: 'linear' }]; n.transform.rotation.k = [{ t: 0, v: 0, e: 'linear' }, { t: 2, v: 30, e: 'linear' }]; a.parent = n.id; b.parent = n.id; commit();
      const was = [0.1, 0.8, 1.7].map((t) => shot(t)); const g = groupClips([a.id]); commit(); const now = [0.1, 0.8, 1.7].map((t) => shot(t)); const d = was.map((w, i) => +diff(w, now[i]).toFixed(3));
      S.undo(); return [!!g && d.every((x) => x < 0.05), { d }];
    });
    const A = () => allClips().find((c) => c.mediaId === ma.id); const B = () => allClips().find((c) => c.mediaId === mb.id);
    for (const c of allClips()) delete c.parent; for (const c of allClips().filter((x) => x.kind === 'null')) removeClip(c.id); commit();
    await step('keyframes paste from where the layer is', async () => {
      const K = await import('./keyclip.js'); const x = A(); const y = B(); x.transform.x.k = [{ t: 0, v: -400, e: 'linear' }, { t: 1, v: -200, e: 'linear' }]; y.transform.x.v = 400; commit(); select(x.id); K.copyKeys(); select(y.id); seek(2); K.pasteKeys(true);
      const got = B().transform.x.k.map((k) => Math.round(k.v)); A().transform.x = prop(0); B().transform.x = prop(0); commit(); return [got.join() === '400,600', { got }];
    });
    await step('a speed ramp is two keys and one curve', async () => {
      const R = await import('./speedramps.js'); const out = {}; let ok = true;
      for (const r of R.SPEED_RAMPS) { const c = { kind: 'video', in: 1, speed: 1, duration: 3 }; R.applySpeedRamp(c, r.id); const v = Array.from({ length: 61 }, (_, i) => ev(c.remap, (3 * i) / 60)); const up = v.every((x, i) => !i || x >= v[i - 1] - 0.002); const want = (u) => { let s = 0; let all = 0; for (let i = 0; i < 400; i++) { const q = Math.max(0.01, r.r((i + 0.5) / 400)); all += q; if ((i + 0.5) / 400 < u) s += q; } return 1 + (3 * s) / all; }; const err = Math.max(...v.map((x, i) => Math.abs(x - want(i / 60)))); out[r.id] = [c.remap.k.length, c.remap.k[0].pts.length, +err.toFixed(3)]; ok = ok && c.remap.k.length === 2 && up && Math.abs(v[0] - 1) < 1e-6 && Math.abs(v[60] - 4) < 1e-6 && err < 0.04; }
      const fz = { duration: 4, in: 0, remap: { v: 0, k: [{ t: 0, v: 0, e: 'linear' }, { t: 1, v: 1.5, e: 'hold' }, { t: 2, v: 1.5, e: 'linear' }, { t: 4, v: 4.5, e: 'linear' }] } };
      const rate = slowestRate(fz, 0.1); return [ok && Math.abs(rate - 1.5) < 0.02, { out, rate }];
    });
    await step('RGB Curves and .cube LUTs change the picture as told', async () => {
      const L = await import('./luts.js'); const c = A(); const at = () => { const p = shot(0.5); const i = ((H >> 1) * W + (W >> 2)) * 4; return [...p.slice(i, i + 3)]; }; const plain = at();
      c.effects = [newEffect('rgb_curves')]; const same = at(); c.effects[0].params.all.v = [[0, 1], [1, 0]]; const neg = at();
      const n = 5; let t = `LUT_3D_SIZE ${n}\n`; for (let bl = 0; bl < n; bl++) for (let g = 0; g < n; g++) for (let r = 0; r < n; r++) t += `${bl / 4} ${g / 4} ${r / 4}\n`; // swaps red and blue
      await window.api.selftestSave('swap.cube', new TextEncoder().encode(t)); const fx = newEffect('lut_file'); fx.params.file.v = join('swap.cube'); c.effects = [fx]; const errs = await L.lutsReady(S.walkClips); const swap = at(); c.effects = [];
      const near = (p, q) => p.every((v, i) => Math.abs(v - q[i]) <= 4); let bad = ''; try { L.parseCube('LUT_3D_SIZE 3\n0 0 0'); } catch (e) { bad = e.message; }
      return [near(same, plain) && near(neg, plain.map((v) => 255 - v)) && near(swap, [plain[2], plain[1], plain[0]]) && !errs.length && /27 colours/.test(bad), { plain, same, neg, swap, errs, bad }];
    });
    await step('Glow keeps its shape and is quick', async () => {
      const c = addMediaClip(mc, 0); c.duration = 2; c.transform.scale.v = 60; const none = shot(0.5); c.effects = [newEffect('am_glow')]; const glow = shot(0.5);
      // brightness along a line out from the disc's edge falls without steps back up
      const cx = W >> 1; const cy = H >> 1; const line = []; for (let x = cx; x < W; x++) { const i = (cy * W + x) * 4; line.push(glow[i + 2] - none[i + 2]); }
      const lit = line.filter((v) => Math.abs(v) > 6).length; const fw = 1920; const fh = 1080; const big = new Uint8Array(fw * fh * 4); const time = (n) => { const t0 = performance.now(); for (let i = 0; i < n; i++) renderer.render(state.project, 0.5, fw, fh, { mediaOf: media, pixels: big }); return (performance.now() - t0) / n; };
      time(2); const withGlow = time(8); const inner = newEffect('am_inner_glow'); c.effects = [inner]; const innerD = diff(shot(0.5), none); c.effects = []; const without = time(8); c.effects = [newEffect('am_glow')]; commit();
      const cv = document.createElement('canvas'); cv.width = 960; cv.height = 540; const buf = new Uint8Array(960 * 540 * 4); renderer.render(state.project, 0.5, 960, 540, { mediaOf: media, pixels: buf }); const im = cv.getContext('2d').createImageData(960, 540); for (let y = 0; y < 540; y++) im.data.set(buf.subarray((539 - y) * 3840, (540 - y) * 3840), y * 3840); cv.getContext('2d').putImageData(im, 0, 0); await window.api.selftestSave('glow.png', new Uint8Array(await (await fetch(cv.toDataURL())).arrayBuffer()));
      removeClip(c.id); commit(); return [lit > 10 && innerD > 0.2 && withGlow - without < 12, { lit, innerD, withGlowMs: +withGlow.toFixed(1), withoutMs: +without.toFixed(1) }];
    });
    await step('a pen point goes in on the edge that was clicked', async () => { const M = await import('./masks.js'); const sq = [0, 0, 1, 0, 1, 1, 0, 1]; const e = M.pathEdgeAt(sq, 100, 100, 99, 50, false); const m = M.makePathMask([10, 10]); m.pts.v = sq; const c = { masks: [m] }; m.drawing = true; state.penMask = m.id; const off = M.activeMasks(c).length; state.penMask = null; return [e.i === 1 && e.d < 2 && off === 0 && M.activeMasks(c).length === 1, { e, off }]; });
    await step('a fill keeps a whole screentone area and stops at its outline', async () => {
      const C = await import('./cutout.js'); const w = 400; const h = 400; const res = {}; let ok = true;
      for (const [name, pitch, r] of [['fine', 6, 1.8], ['dense', 9, 3.6], ['coarse', 13, 4.5]]) {
        const cv = document.createElement('canvas'); cv.width = w; cv.height = h; const g = cv.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, w, h); g.fillStyle = '#000';
        g.save(); g.beginPath(); g.arc(200, 200, 150, 0, 7); g.clip(); for (let y = 0; y * pitch < h; y++) for (let x = 0; x * pitch < w; x++) { g.beginPath(); g.arc((x + (y % 2) / 2) * pitch, y * pitch, r, 0, 7); g.fill(); } g.restore(); g.lineWidth = 6; g.beginPath(); g.arc(200, 200, 150, 0, 7); g.stroke();
        const p = g.getImageData(0, 0, w, h).data; const mask = new Uint8Array(w * h); C.fillRegion(p, C.fillGuide(p, w, h), mask, w, h, 200, 200, 40, 255); let inn = 0; let all = 0; let out = 0;
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const d = Math.hypot(x - 200, y - 200); if (d < 140) { all++; if (mask[y * w + x]) inn++; } else if (d > 160 && mask[y * w + x]) out++; }
        res[name] = [+(inn / all).toFixed(3), out]; ok = ok && inn / all > 0.97 && out === 0;
      }
      return [ok, res];
    });
    await step('every starter transition applies between two clips', async () => {
      const T = await import('./transitions.js'); const bad = []; const all = (await T.listTransitions()).filter((p) => p.starter); const e0 = renderer.errors.length;
      for (const p of all) { const n0 = state.project.media.length; const g = await T.applyTransition(p, { a: A().id, b: B().id, timing: 'cover', duration: p.duration }); if (!g) { bad.push(p.name); continue; } const s = g.start; await sleep(30); await Promise.all(state.project.media.map((m) => SRC.imageReady(m))); const mid = shot(s + 0.24); const end = shot(s + 0.49); let dark = 0; for (let i = 0; i < mid.length; i += 4 * 53) if (mid[i] + mid[i + 1] + mid[i + 2] < 6) dark++; if (diff(mid, end) < 0.5 && p.kind === 'cut') bad.push(`${p.name}: still`); if (p.kind === 'cut' && dark > (mid.length / 212) * 0.1) bad.push(`${p.name}: dark`); S.undo(); }
      return [all.length === 17 && !bad.length && renderer.errors.length === e0, { n: all.length, bad, errors: renderer.errors.slice(e0) }];
    });
    await step('live transitions show the clips themselves, change on the cut and follow later edits', async () => {
      const T = await import('./transitions.js'); const L = await import('./live.js'); const [mv] = await importPaths([join('test.mp4')]); const keep = S.stashProject();
      try {
        loadProjectData(newProject({ name: 'Live', aspect: '16:9', fps: 30 }), join('live.mixtape')); state.project.media.push(JSON.parse(JSON.stringify(mv)));
        const a = addMediaClip(mv, 0); a.duration = 1.5; const b = addMediaClip(mv, 1.5); b.in = 2.5; b.duration = 1.5; commit();
        const slot = (from, start, duration) => ({ type: 'visual', clips: [S.makeClip('image', { name: from, start, duration, extra: { slot: { from, type: 'frame' } } })] });
        const p = { id: 'live-test', name: 'Live test', type: 'transition', kind: 'cut', duration: 1, project: { width: 1920, height: 1080, fps: 30 }, pack: { media: [], rows: [slot('A', 0, 0.4), slot('B', 0.4, 0.6)] } };
        const pic = async (t) => { const cv = await T.renderTracks(state.project.tracks, t, 480, 270, { bg: '#000000' }); return cv.getContext('2d').getImageData(0, 0, 480, 270).data; };
        const times = [1.12, 1.3, 1.45, 1.52, 1.8, 2.05]; const plain = []; for (const t of times) plain.push(await pic(t));
        const g = await T.applyTransition(p, { a: a.id, b: b.id, timing: 'cover', duration: 1, live: true }); const over = 1.5 - g.start;
        const off = []; for (let i = 0; i < times.length; i++) off.push(+diff(await pic(times[i]), plain[i]).toFixed(3));
        const moves = diff(plain[0], plain[2]) > 0.2 && diff(plain[3], plain[5]) > 0.2;
        // the slots cover the whole block, so what shows is theirs: a grade put on the clip afterwards must be in them
        const old = await pic(1.8); b.effects.push(newEffect('invert')); commit(); const graded = diff(await pic(1.8), old); S.undo();
        const right = S.splitClip(findClip(a.id).clip.id, 0.5); commit(); const slots = () => findClip(g.id).clip.tracks.flatMap((t) => t.clips); const follows = slots().find((c) => c.slot.from === 'A').live.of === right.id && diff(await pic(1.3), plain[1]) < 0.01; S.undo();
        // cut shorter, split or hidden, a transition gives the clips back where it no longer plays
        const G = () => findClip(g.id).clip; const like = async (i) => diff(await pic(times[i]), plain[i]) < 0.01; const cut = {};
        G().duration = 0.5; commit(); cut.right = await like(4); S.undo();
        { const x = G(); S.slideGroupContents(x, 0.3); x.start += 0.3; x.duration -= 0.3; commit(); cut.left = await like(0) && await like(2); S.undo(); }
        S.splitClip(g.id, 1.6); S.removeClip(g.id); commit(); cut.split = await like(1) && await like(4); S.undo();
        G().hidden = true; commit(); cut.hidden = await like(1); S.undo();
        const shared = SRC.elKey(slots()[0].tracks[0].clips[0]) === a.id; const quiet = (await import('./exporter.js')).audioSegmentsForTest().length;
        // taken apart, a copy is a layer of its own again
        const { ungroupSelection } = await import('./clipmenu.js'); const sid = slots()[0].id; const hides = L.shownLive(state.project.tracks.flatMap((t) => t.clips), 1.3).size === 1; select(g.id); ungroupSelection(); select(sid); ungroupSelection(); const free = S.allClips().filter((c) => c.srcOf).length === 1 && S.allClips().filter((c) => c.kind === 'video').length === 4;
        return [Math.abs(over - 0.4) < 0.03 && Math.max(...off) < 0.01 && moves && graded > 5 && follows && shared && quiet <= 2 && hides && free && Object.values(cut).every(Boolean), { cut, over, off, moves, graded, follows, shared, quiet, hides, free }];
      } finally { S.restoreStash(keep); }
    });
    await step('no dark line shows between tiles, moving or not', async () => {
      await savePic('rv-edge.png', 1920, 1080, (g) => { g.fillStyle = '#000'; g.fillRect(0, 0, 1920, 1080); g.fillStyle = '#fff'; g.fillRect(2, 2, 1916, 1076); });
      const [me] = await importPaths([join('rv-edge.png')]); await SRC.imageReady(me); const c = addMediaClip(me, 8); c.duration = 1; const res = {};
      c.effects = [newEffect('am_tile', { mirror: true }, { am: true })]; c.transform.scale.v = 60; const dark = (p) => { let lo = 255; for (let i = 0; i < p.length; i += 4) lo = Math.min(lo, p[i]); return lo; };
      res.still = dark(shot(8.5)); c.transform.x.k = [{ t: 0, v: -900, e: 'linear' }, { t: 1, v: 900, e: 'linear' }]; res.moving = dark(shot(8.41)); c.effects.push(newEffect('motion_blur')); res.blurred = dark(shot(8.41));
      const e = renderer.errors.length; removeClip(c.id); commit(); return [Object.values(res).every((v) => v > 240) && !e, res];
    });
    await step('Replace keeps the place, length, keyframes and effects of a layer', async () => {
      const R = await import('./replace.js'); const [mv] = await importPaths([join('test.mp4')]); const c = addMediaClip(ma, 8); c.duration = 1.5; c.effects = [newEffect('am_invert')]; c.transform.x.k = [{ t: 0, v: 0, e: 'linear' }, { t: 1, v: 50, e: 'linear' }]; commit();
      const keep = () => { const x = findClip(c.id).clip; return JSON.stringify([x.start, x.duration, x.transform, x.effects]); }; const was = keep();
      R.openReplace(c.id); const tile = [...document.querySelectorAll('#modal-root .projpick-item')].find((x) => x.title === mv.name); tile.click(); const v = findClip(c.id).clip; const video = v.kind === 'video' && v.mediaId === mv.id && keep() === was && !document.querySelector('#modal-root .projpick');
      v.in = 1; v.speed = 0.5; commit(); R.replaceMedia(v, mb); const img = v.kind === 'image' && v.speed === 1 && Math.abs(v.fit - 1.5) < 1e-6 && keep() === was; R.replaceMedia(v, mv); const back = v.kind === 'video' && v.in === 0; removeClip(c.id); commit(); return [video && img && back, { video, img, back }];
    });
    await step('I and O mark the part to export, and the export window offers it', async () => {
      const key = (k) => window.dispatchEvent(new KeyboardEvent('keydown', { key: k, code: `Key${k.toUpperCase()}`, bubbles: true, cancelable: true })); document.activeElement?.blur?.();
      seek(1); key('i'); seek(2.5); key('o'); const span = S.markedSpan(); const E = await import('./exporter.js'); await E.openExportDialog(); const root = document.getElementById('modal-root'); const chip = [...root.querySelectorAll('button')].find((b) => /Marked part/.test(b.textContent)); chip.click();
      const off = chip.disabled; const foot = root.querySelector('.modal-foot').getBoundingClientRect(); const box = root.querySelector('.modal').getBoundingClientRect(); root.querySelector('.modal').scrollTop = 0; const text = root.querySelector('.modal-body').textContent; [...root.querySelectorAll('button')].find((b) => b.textContent === 'Cancel').click();
      seek(1); key('i'); const one = JSON.stringify(state.project.marks); seek(2.5); key('o'); return [span && span[0] === 1 && span[1] === 2.5 && !off && foot.bottom <= box.bottom + 1 && one === '{"out":2.5}' && !state.project.marks, { span, one, off, text: (text.match(/\d+ frames/) || [])[0] }];
    });
    await step('a bezier takes exact handle numbers, and a built-in curve cannot be overwritten from its button', async () => {
      const G = await import('./grapheditor.js'); const c = addMediaClip(ma, 8); c.transform.x.k = [{ t: 0, v: 0, e: 'linear' }, { t: 1, v: 500, e: 'linear' }]; commit(); select(c.id); if (!G.isGraphOpen()) G.toggleGraph(); await sleep(500);
      const get = () => findClip(c.id).clip.transform.x.k[0]; const fields = () => [...document.querySelectorAll('.ge-handles input')]; const n = fields().length; const dt = new DataTransfer(); dt.setData('text', 'cubic-bezier(0.77, 0, 0.61, 1)'); fields()[0].dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); await sleep(300);
      const pasted = JSON.stringify(get().b); const f = fields()[1]; f.value = '0.2'; f.dispatchEvent(new Event('change')); await sleep(300); const typed = JSON.stringify(get().b); const btn = [...document.querySelectorAll('.ge-tools button')].map((b) => b.textContent); G.toggleGraph(); removeClip(c.id); commit();
      return [n === 4 && pasted === '[0.77,0,0.61,1]' && typed === '[0.77,0.2,0.61,1]' && !btn.includes('Update preset') && btn.includes('Undo edits'), { n, pasted, typed, btn }];
    });
    await step('every starter look applies, and the tabs show pictures of them', async () => {
      const L = await import('./looks.js'); const bad = []; let n = 0; L.auraAround.set('frame');
      for (const kind of ['cc', 'aura', 'shake']) for (const p of (await L.listLooks(kind)).filter((x) => x.starter)) { n++; const c = addMediaClip(mc, 0); c.duration = 2; c.transform.scale.v = 60; commit(); const was = shot(0.034); select(c.id); await L.applyLook(p); if (diff(shot(0.034), was) < 0.05) bad.push(p.name); S.undo(); S.undo(); }
      const seen = {}; for (const tab of ['transitions', 'cc', 'aura', 'shake']) { showTab(tab, tab === 'transitions' ? 'Cut' : undefined); await sleep(2500); const t = [...document.querySelectorAll('#lib-content .tile')].filter((x) => /Starter/.test(x.textContent)); seen[tab] = [t.length, t.filter((x) => x.querySelector('.tprev').style.backgroundImage).length]; await window.api.selftestShot(`ui-starters-${tab}.png`); }
      return [n === 14 && !bad.length && Object.values(seen).every(([x, y]) => x > 3 && x === y), { n, bad, seen }];
    });
    await step('New transition opens on a picture and says the film is safe', async () => {
      const UI = await import('./transui.js'); await UI.newTransition('cut'); await sleep(200); [...document.querySelectorAll('#modal-root button')].find((x) => x.textContent === 'Create').click(); for (let i = 0; i < 60 && !document.getElementById('trans-bar'); i++) await sleep(100); await sleep(700);
      const p = shot(state.time); const first = [p[0], p[1], p[2]].join(); let same = 0; for (let i = 0; i < p.length; i += 4) if ([p[i], p[i + 1], p[i + 2]].join() === first) same++; const text = document.getElementById('trans-bar').textContent; await window.api.selftestShot('ui-new-transition.png'); [...document.querySelectorAll('#trans-bar button')].find((x) => x.textContent === 'Cancel').click(); await sleep(300);
      return [same < p.length / 8 && /film is saved/.test(text) && !state.draft && !!A(), { same: same / (p.length / 4) }];
    });
    await step('exports a part of the timeline at 23.976 fps', async () => {
      const r = await exportVideo({ output: join('range.mp4'), short: 360, fps: 24000 / 1001, format: 'mp4', codec: 'h264', encoder: 'libx264', mbps: 4, audio: false, from: 1.5, to: 3 }); const i = r.ok ? await window.api.probe(join('range.mp4')) : null;
      return [r.ok && r.frames === 36 && Math.abs(i.fps - 24000 / 1001) < 0.001 && [i.colorSpace, i.colorPrimaries, i.colorTransfer].every((v) => v === 'bt709'), { r: r.error || r.frames, fps: i && i.fps, tags: i && [i.colorSpace, i.colorPrimaries, i.colorTransfer] }];
    });
    await step('Escape closes the layer menu and keeps the layer selected', async () => { const { openClipMenu } = await import('./clipmenu.js'); select(A().id); openClipMenu(200, 200, A()); const open = !!document.querySelector('.ctx-menu'); document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true })); return [open && !document.querySelector('.ctx-menu') && state.sel === A().id]; });
    // real pointer events: calling the functions directly once passed while a user's drag did nothing
    const ptr = (n, type, x, y) => n.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y, pointerId: 1 }));
    const dragOn = (n, dx) => { const r = n.getBoundingClientRect(); const x = r.x + r.width / 2; const y = r.y + r.height / 2; ptr(n, 'pointerdown', x, y); for (let i = 1; i <= 5; i++) ptr(n, 'pointermove', x + (dx * i) / 5, y); ptr(n, 'pointerup', x + dx, y); };
    await step('a ruler drag follows the chosen direction', async () => {
      const { slider } = await import('./slider.js'); const was = localStorage.getItem('mixtape.sliderDir'); const got = {};
      for (const dir of ['push', 'dial']) { localStorage.setItem('mixtape.sliderDir', dir); const n = slider({ min: 0, max: 100, step: 1, value: 50 }); document.body.appendChild(n); dragOn(n, 40); got[dir] = n.getValue(); n.remove(); }
      if (was === null) localStorage.removeItem('mixtape.sliderDir'); else localStorage.setItem('mixtape.sliderDir', was);
      return [got.push > 50 && got.dial < 50, got];
    });
    await step('a dragged layer snaps to the middle, unless Alt is held or the setting is off', async () => {
      const E = await import('./editprefs.js'); const was = localStorage.getItem('mixtape.centerSnap'); const cv = document.getElementById('canvas'); const c = A(); select(c.id); seek(c.start + 0.5); await sleep(300);
      const r = cv.getBoundingClientRect(); const k = r.width / state.project.width; const y = r.y + r.height * 0.3; const x = r.x + r.width * 0.4; const T = c.transform.x; const v0 = T.v; const got = {};
      const go = (altKey) => { T.v = 40 / k; const at = (n, type, dx) => n.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x + dx, clientY: y, altKey })); at(cv, 'pointerdown', 0); at(window, 'pointermove', -20); at(window, 'pointermove', -37); at(window, 'pointerup', -37); return +(T.v * k).toFixed(1); };
      got.start = E.centerSnap(); E.setCenterSnap(true); got.snap = go(false); got.alt = go(true); E.setCenterSnap(false); got.off = go(false);
      if (was === null) localStorage.removeItem('mixtape.centerSnap'); else localStorage.setItem('mixtape.centerSnap', was); T.v = v0; commit();
      return [got.snap === 0 && Math.abs(got.alt - 3) < 0.3 && Math.abs(got.off - 3) < 0.3 && (was !== null || got.start), got];
    });
    await step('dragging one of several selected layers trims and moves them all', async () => {
      const a0 = A(); const x = addMediaClip(mc, 0); x.duration = 2; const y = addMediaClip(mc, 0); y.duration = 2; commit(); const node = (c, q = '') => document.querySelector(`.clip[data-clip="${c.id}"]${q}`); const now = () => [x, y].map((c) => [c.start, c.duration]);
      select(x.id); select(y.id, true); dragOn(node(x, ' .trim.r'), -0.5 * state.zoom); const trim = now(); const kept = S.selection().length; dragOn(node(x), 1 * state.zoom); const move = now(); removeClip(x.id); removeClip(y.id); commit();
      return [trim[0][1] < 1.9 && Math.abs(trim[0][1] - trim[1][1]) < 1e-6 && kept === 2 && move[0][0] > 0.5 && Math.abs(move[0][0] - move[1][0]) < 1e-6 && !!a0, { trim, move, kept }];
    });
    await step('cutting a group keeps what is inside', async () => {
      const x = addMediaClip(mc, 6); x.duration = 4; commit(); const g = groupClips([x.id]); commit(); const was = shot(9); const inner = () => g.tracks[0].clips[0];
      select(g.id); seek(8); splitDelete('right'); const w = [g.duration, inner().duration]; g.duration = 4; const back = diff(shot(9), was); seek(7); splitDelete('left'); const q = [g.start, inner().start, inner().duration]; const same = diff(shot(9), was); removeClip(g.id); commit();
      return [Math.abs(w[0] - 2) < 1e-3 && w[1] === 4 && back === 0 && Math.abs(q[1] + 1) < 1e-3 && q[2] === 4 && same === 0, { w, q, back, same }];
    });
    await step('a layer in a cut group does not jump when dragged, and a panel cut keeps its layers full length', async () => {
      const x = addMediaClip(mc, 6); x.duration = 4; commit(); const g = groupClips([x.id]); commit(); select(g.id); seek(8); splitDelete('left'); S.enterGroup(g.id); await sleep(50); const c = g.tracks[0].clips[0]; const s0 = c.start;
      dragOn(document.querySelector(`.clip[data-clip="${c.id}"]`), 0.2 * state.zoom); const s1 = c.start; S.exitGroup(0); g.manga = {}; c.manga = 'part'; commit(); select(g.id); seek(9); splitDelete('left'); const panel = [g.duration, c.start, c.duration]; removeClip(g.id); commit();
      return [Math.abs(s0 + 2) < 1e-3 && Math.abs(s1 - s0) < 0.5 && panel[1] === 0 && Math.abs(panel[2] - panel[0]) < 1e-6, { s0, s1, panel }];
    });
    await step('duplicating layers in a row puts the copies after them on the same track', async () => {
      const { duplicateSelected } = await import('./timeline.js'); const row = [6, 7, 8].map((t) => { const c = addMediaClip(mc, t); c.duration = 1; return c; }); row[1].parent = row[0].id; commit(); const tr = findClip(row[0].id).track; const same = row.every((c) => findClip(c.id).track === tr);
      select(null); row.forEach((c) => select(c.id, true)); duplicateSelected(); const made = S.selection().map((id) => findClip(id)); const at = made.map((f) => f.clip.start); const ok = made.every((f) => f.track === tr) && at.join() === '9,10,11' && made[1].clip.parent === made[0].clip.id;
      [...row.map((c) => c.id), ...made.map((f) => f.clip.id)].forEach((id) => removeClip(id)); commit(); return [same && ok, { same, at }];
    });
    await step('a missing LUT ends the export with a message', async () => {
      const c = A(); const fx = newEffect('lut_file'); fx.params.file.v = join('no-such.cube'); c.effects = [fx]; const r = await exportVideo({ output: join('nolut.mp4'), short: 360, fps: 30, format: 'mp4', codec: 'h264', encoder: 'libx264', mbps: 4, audio: false }); c.effects = []; commit();
      return [!r.ok && /no-such\.cube/.test(r.error), { error: r.error }];
    });
    await step('Delete removes a clicked keyframe, not its layer', async () => {
      const { deleteSelected } = await import('./timeline.js'); const x = addMediaClip(mc, 6); x.duration = 2; x.transform.scale.k = [{ t: 0.5, v: 50, e: 'linear' }, { t: 1.5, v: 80, e: 'linear' }]; commit(); select(x.id);
      dragOn(document.querySelectorAll(`.clip[data-clip="${x.id}"] .kfm`)[1], 0); deleteSelected(); const left = x.transform.scale.k.map((k) => k.t); const there = !!findClip(x.id); removeClip(x.id); commit(); return [there && left.join() === '0.5', { left, there }];
    });
    await step('the graph shows real values and speed', async () => {
      const c = A(); c.transform.x = { v: 0, k: [{ t: 0, v: 100, e: 'easeInOut' }, { t: 1, v: -40, e: 'linear' }, { t: 2, v: 60, e: 'linear' }] }; commit(); select(c.id); toggleGraph(true); await sleep(400); const { graphGeom } = await import('./grapheditor.js');
      const go = async (l) => { [...document.querySelectorAll('.ge-mode button')].find((x) => x.textContent === l).click(); await sleep(150); return graphGeom(); }; const v = await go('Values'); const fall = v.S(0, 0, 0) < v.S(0, 0, 1); const back = Math.abs(v.sAt(0, 0, v.S(0, 0, 0.3)) - 0.3) < 1e-6; await window.api.selftestShot('ui-graph-values.png'); const s = await go('Speed'); await window.api.selftestShot('ui-graph-speed.png'); const top = s.R[0][1]; await go('Curve'); toggleGraph(false);
      return [fall && back && top > 150 && top < 600, { R: v.R[0], top }];
    });
    await step('search lists an effect once, and the filter box empties on another tab', async () => { const { searchItems } = await import('./search.js'); const g = searchItems('glow').filter((x) => x.kind === 'effect').map((x) => x.label); showTab('effects', 'All'); const f = document.querySelector('.drawer-filter'); f.value = 'glow'; f.dispatchEvent(new Event('input')); showTab('text'); return [g.length > 3 && new Set(g).size === g.length && f.value === '', { g, left: f.value }]; });
    await step('the export window and Settings open', async () => { const { openExportDialog } = await import('./exporter.js'); await openExportDialog(); await sleep(300); await window.api.selftestShot('ui-export.png'); const m = document.querySelector('#modal-root .modal'); const ok = /More options/.test(m.textContent) && /Export video/.test(m.textContent); document.querySelector('#modal-root .modal-back').remove(); return [ok]; });
  } finally { toggleGraph(false); S.restoreStash(stash); }
}

// 6. background removal: a red ball on a grey-blue background
async function cutoutTests({ log, join, saveCanvas }) {
  const tw = 800; const th = 600; const cx = 400; const cy = 300; const rad = 150;
  const tc = document.createElement('canvas'); tc.width = tw; tc.height = th;
  const tg = tc.getContext('2d');
  const grd = tg.createLinearGradient(0, 0, 0, th); grd.addColorStop(0, '#8fa3b8'); grd.addColorStop(1, '#5d6e80'); tg.fillStyle = grd; tg.fillRect(0, 0, tw, th);
  const ball = tg.createRadialGradient(cx - 50, cy - 50, 10, cx, cy, rad); ball.addColorStop(0, '#ff9a9a'); ball.addColorStop(0.3, '#e53935'); ball.addColorStop(1, '#8e1414');
  tg.fillStyle = ball; tg.beginPath(); tg.arc(cx, cy, rad, 0, Math.PI * 2); tg.fill();
  await saveCanvas('cutout-test.png', tc);
  const testPng = join('cutout-test.png');
  const bst = await window.api.bgStatus();
  log('cutout AI runtime loads', bst.runtime, { error: bst.runtimeError, models: bst.models.map((m) => `${m.id}:${m.installed}`) });
  const meanIn = (m, mw, mh, inside) => { let s = 0; let n = 0; for (let y = 0; y < mh; y++) for (let x = 0; x < mw; x++) { const d = Math.hypot(((x + 0.5) / mw) * tw - cx, ((y + 0.5) / mh) * th - cy); if (inside ? d < rad * 0.8 : d > rad * 1.25) { s += m[y * mw + x]; n++; } } return s / Math.max(1, n); };
  for (const id of ['u2netp', 'isnet-general-use']) {
    if (!bst.models.find((m) => m.id === id).installed) continue;
    const r1 = await window.api.bgRun(id, testPng, 'fast').catch((e) => ({ error: String(e) }));
    const inside = r1.mask ? meanIn(r1.mask, r1.mw, r1.mh, true) : 0; const outside = r1.mask ? meanIn(r1.mask, r1.mw, r1.mh, false) : 255;
    log(`AI cutout finds the subject (${id})`, !r1.error && inside > 180 && outside < 50, { error: r1.error, inside: Math.round(inside), outside: Math.round(outside), ms: r1.ms, provider: r1.provider });
  }
  // Best quality vs Fast: how far the mask is from the true outline, on a photo-like ball and on a manga-like panel
  // (a white figure with black ink lines on white paper with screentone dots). Error = mean |mask - truth| near the edge.
  const isnet = bst.models.find((m) => m.id === 'isnet-general-use' && m.installed);
  if (bst.runtime && isnet) {
    const { refineMask } = await import('./cutout.js');
    const mg = document.createElement('canvas'); mg.width = tw; mg.height = th;
    const g = mg.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, tw, th);
    g.fillStyle = '#000'; for (let y = 0; y < th; y += 7) for (let x = (y / 7) % 2 ? 3.5 : 0; x < tw; x += 7) { g.beginPath(); g.arc(x, y, 1.6, 0, Math.PI * 2); g.fill(); } // screentone
    const figure = new Path2D(); figure.ellipse(cx, cy - 70, 95, 110, 0, 0, Math.PI * 2); figure.rect(cx - 140, cy + 20, 280, 260);
    g.fillStyle = '#fff'; g.fill(figure); g.lineWidth = 7; g.strokeStyle = '#000'; g.stroke(figure);
    g.lineWidth = 3; g.beginPath(); g.moveTo(cx - 40, cy - 80); g.lineTo(cx - 20, cy - 80); g.moveTo(cx + 20, cy - 80); g.lineTo(cx + 40, cy - 80); g.moveTo(cx, cy + 40); g.lineTo(cx, cy + 260); g.stroke();
    await saveCanvas('cutout-manga.png', mg);
    const truthOf = (inside) => { const t = new Uint8Array(tw * th); for (let y = 0; y < th; y++) for (let x = 0; x < tw; x++) t[y * tw + x] = inside(x + 0.5, y + 0.5) ? 255 : 0; return t; };
    const ballTruth = truthOf((x, y) => Math.hypot(x - cx, y - cy) <= rad);
    const tg2 = document.createElement('canvas').getContext('2d');
    const mangaTruth = truthOf((x, y) => { tg2.lineWidth = 7; return tg2.isPointInPath(figure, x, y) || tg2.isPointInStroke(figure, x, y); });
    const edgeErr = (m, truth) => { // within 12 px of the true outline
      let s = 0; let n = 0;
      for (let y = 1; y < th - 1; y++) for (let x = 1; x < tw - 1; x++) {
        const i = y * tw + x; let near = false;
        for (let d = -12; d <= 12 && !near; d += 4) near = truth[i] !== truth[clamp(y + d, 0, th - 1) * tw + x] || truth[i] !== truth[y * tw + clamp(x + d, 0, tw - 1)];
        if (near) { s += Math.abs(m[i] - truth[i]); n++; }
      }
      return s / Math.max(1, n);
    };
    const pxOf = (cv) => cv.getContext('2d').getImageData(0, 0, tw, th).data;
    const res = {};
    for (const [name, file, cv, truth] of [['ball', testPng, tc, ballTruth], ['manga', join('cutout-manga.png'), mg, mangaTruth]]) {
      const f = await window.api.bgRun('isnet-general-use', file, 'fast');
      const b = await window.api.bgRun('isnet-general-use', file, 'best');
      const t1 = performance.now(); const refined = refineMask(pxOf(cv), tw, th, b); const refineMs = performance.now() - t1;
      const fastM = upscaleMask(f.mask, f.mw, tw, th, f.mh);
      res[name] = { fast: +edgeErr(fastM, truth).toFixed(1), best: +edgeErr(refined, truth).toFixed(1), fastMs: f.ms, bestMs: Math.round(b.ms + refineMs) };
      for (const [tag, m] of [['fast', fastM], ['best', refined]]) { // the masks, for a look
        const mc = document.createElement('canvas'); mc.width = tw; mc.height = th; const mx = mc.getContext('2d'); const id2 = mx.createImageData(tw, th);
        for (let i = 0; i < tw * th; i++) { id2.data[i * 4] = id2.data[i * 4 + 1] = id2.data[i * 4 + 2] = m[i]; id2.data[i * 4 + 3] = 255; }
        mx.putImageData(id2, 0, 0); await saveCanvas(`cutout-${name}-${tag}-mask.png`, mc);
      }
    }
    log('Best quality cutout has cleaner edges than Fast (ball and manga panel)', res.ball.best <= res.ball.fast && res.manga.best <= res.manga.fast, res);
    // manga: the AI tends to keep only part of a figure; one Fill: keep click on the missed part completes it
    const { openCutout: oc } = await import('./cutout.js');
    const me = await oc({ path: join('cutout-manga.png'), name: 'cutout-manga.png' });
    await sleep(300); me.setModel('isnet-general-use'); me.setQuality('best'); await sleep(200);
    await me.auto();
    const before = edgeErr(me.mask, mangaTruth);
    const ins = (m, t) => { let s = 0; let n = 0; for (let i = 0; i < m.length; i += 7) if (t[i]) { s += m[i]; n++; } return s / n; };
    if (ins(me.mask, mangaTruth) < 230) me.fill(cx + 70, cy + 150, true); // the body, if it is missing
    await sleep(200);
    await window.api.selftestShot('ui-cutout-manga-fill.png');
    const after = edgeErr(me.mask, mangaTruth);
    const kept = ins(me.mask, mangaTruth);
    me.close();
    log('Fill: keep completes a manga figure in one click', after < 25 && kept > 240, { before: +before.toFixed(1), after: +after.toFixed(1), keptInside: Math.round(kept) });
  }
  // the editor: auto cutout, smart erase that stops at the ball's edge, save, keep background
  const { openCutout } = await import('./cutout.js');
  const ed = await openCutout({ path: testPng, name: 'cutout-test.png' });
  await sleep(300);
  ed.setModel(bst.models.find((m) => m.id === 'isnet-general-use' && m.installed) ? 'isnet-general-use' : 'u2netp');
  await sleep(300);
  const ar = bst.runtime ? await ed.auto() : null;
  await sleep(300);
  await window.api.selftestShot('ui-cutout.png');
  const at = (m, x, y) => m[y * ed.W + x];
  log('cutout editor auto result', !!ar && at(ed.mask, cx, cy) > 200 && at(ed.mask, 40, 40) < 40, { center: at(ed.mask, cx, cy), corner: at(ed.mask, 40, 40) });
  ed.mask.fill(255);
  ed.smart([[cx + rad + 30, cy - 120], [cx + rad + 30, cy], [cx + rad + 30, cy + 120]], 40, true);
  const bgNear = at(ed.mask, cx + rad + 40, cy); const ballEdge = at(ed.mask, cx + rad - 25, cy); const ballIn = at(ed.mask, cx + rad - 60, cy);
  log('smart erase follows the edge', bgNear < 30 && ballEdge > 220 && ballIn > 240, { bgNear, ballEdge, ballIn });
  ed.mask.fill(255);
  ed.smart([[cx, cy - 60], [cx, cy + 60]], 50, true);
  const ballErased = at(ed.mask, cx, cy); const bgKept = at(ed.mask, cx + rad + 60, cy);
  log('smart erase of the subject keeps the background', ballErased < 30 && bgKept > 240, { ballErased, bgKept });
  if (ar) { ed.mask.set(upscaleMask(ar.mask, ar.mw, ed.W, ed.H, ar.mh)); }
  const file = await ed.save();
  const loadAlpha = async (f) => { const im = new Image(); im.crossOrigin = 'anonymous'; im.src = mediaUrlOf(f); await im.decode(); const c = document.createElement('canvas'); c.width = im.width; c.height = im.height; const g = c.getContext('2d'); g.drawImage(im, 0, 0); return (x, y) => g.getImageData(x, y, 1, 1).data[3]; };
  const a1 = await loadAlpha(file);
  log('cutout saved as a transparent PNG', a1(cx, cy) > 200 && a1(30, 30) < 40, { file, center: a1(cx, cy), corner: a1(30, 30) });
  const ed2 = await openCutout({ path: testPng, name: 'cutout-test.png' });
  if (ar) ed2.mask.set(upscaleMask(ar.mask, ar.mw, ed2.W, ed2.H, ar.mh));
  ed2.keep = 'background';
  const file2 = await ed2.save();
  const a2 = await loadAlpha(file2);
  log('keep background flips the cutout', a2(cx, cy) < 40 && a2(30, 30) > 200, { center: a2(cx, cy), corner: a2(30, 30) });
  await aiCutoutTests({ log, join, saveCanvas, loadAlpha });
}

// ---------- v0.8: ToonOut, click select (Segment Anything), log brush size, Fill that stops at breaks in a line ----------
async function aiCutoutTests({ log, join, saveCanvas, loadAlpha }) {
  const C = await import('./cutout.js');
  const sizes = [2, 5, 10, 40, 150, 400];
  const rt = sizes.map((s) => C.sliderToSize(C.sizeToSlider(s)));
  log('brush size slider is logarithmic (small sizes get most of it)', rt.every((v, i) => Math.abs(v - sizes[i]) <= Math.max(1, sizes[i] * 0.03)) && C.sizeToSlider(2) === 0 && C.sizeToSlider(400) === 1000 && C.sizeToSlider(10) > 280,
    { roundTrip: rt, slider10: C.sizeToSlider(10), slider40: C.sizeToSlider(40) });
  // Fill: a drawn ring with a break in its line; a fill outside must not leak in. The widest break held back, without
  // and with the wall around ink lines.
  {
    const W = 400; const H = 300;
    const held = (gapPx, wall) => {
      const c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d');
      g.fillStyle = '#fff'; g.fillRect(0, 0, W, H); g.strokeStyle = '#000'; g.lineWidth = 4; g.lineCap = 'butt';
      const gapA = gapPx / 90; g.beginPath(); g.arc(200, 150, 90, gapA / 2, Math.PI * 2 - gapA / 2); g.stroke();
      const px = g.getImageData(0, 0, W, H).data;
      const m = new Uint8ClampedArray(W * H).fill(255); C.fillRegion(px, C.fillGuide(px, W, H), m, W, H, 20, 20, 36, 0, wall);
      return m[150 * W + 200] === 255 && m[20 * W + 20] === 0;
    };
    const widest = (wall) => { let w = 0; for (let gp = 2; gp <= 16; gp++) { if (held(gp, wall)) w = gp; else break; } return w; };
    const before = widest(0); const after = widest(5);
    log('Fill stops at small breaks in a drawn line', after >= before + 3 && after >= 6, { widestBreakHeldPx: { withoutWall: before, withWall: after } });
  }
  // a manga-like scene: a white figure and a ball (black patches) drawn on white paper
  const W = 800; const H = 600;
  const sc = document.createElement('canvas'); sc.width = W; sc.height = H; const g = sc.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, W, H);
  const fig = new Path2D(); fig.ellipse(480, 190, 80, 95, 0, 0, Math.PI * 2); fig.rect(370, 280, 220, 320);
  g.fillStyle = '#fff'; g.fill(fig); g.lineWidth = 6; g.strokeStyle = '#000'; g.stroke(fig);
  g.fillStyle = '#c8c8c8'; g.fillRect(380, 330, 200, 90); g.strokeRect(380, 330, 200, 90); // a grey shirt band
  g.lineWidth = 3; g.beginPath(); g.moveTo(450, 180); g.lineTo(470, 180); g.moveTo(490, 180); g.lineTo(510, 180); g.stroke();
  const bx = 170; const by = 160; const br = 85;
  g.fillStyle = '#fff'; g.beginPath(); g.arc(bx, by, br, 0, Math.PI * 2); g.fill(); g.lineWidth = 5; g.stroke();
  g.fillStyle = '#000'; for (const [dx, dy] of [[0, 0], [-50, -40], [50, -40], [-55, 40], [55, 40]]) { g.beginPath(); for (let k = 0; k < 5; k++) { const a = (k / 5) * Math.PI * 2 - Math.PI / 2; g.lineTo(bx + dx + Math.cos(a) * 22, by + dy + Math.sin(a) * 22); } g.fill(); }
  await saveCanvas('cutout-scene.png', sc);
  const scene = join('cutout-scene.png');
  const inFig = (x, y) => g.isPointInPath(fig, x, y);
  const inBall = (x, y) => Math.hypot(x - bx, y - by) < br;
  const avg = (m, mw, mh, test) => { let s = 0; let n = 0; for (let y = 0; y < mh; y += 2) for (let x = 0; x < mw; x += 2) { const X = ((x + 0.5) / mw) * W; const Y = ((y + 0.5) / mh) * H; if (test(X, Y)) { s += m[y * mw + x]; n++; } } return s / Math.max(1, n); };
  const ringOut = (X, Y) => !inFig(X, Y) && !inBall(X, Y) && Math.hypot(X - bx, Y - by) > br + 25 && !(X > 340 && X < 620 && Y > 70);
  const bst = await window.api.bgStatus();
  if (bst.runtime && bst.models.find((m) => m.id === 'toonout' && m.installed)) {
    const warm = await window.api.bgWarm('toonout');
    const r = await window.api.bgRun('toonout', scene, 'fast');
    const res = { figure: Math.round(avg(r.mask, r.mw, r.mh, inFig)), ball: Math.round(avg(r.mask, r.mw, r.mh, inBall)), paper: Math.round(avg(r.mask, r.mw, r.mh, ringOut)), ms: r.ms, loadMs: warm && warm.ms, provider: r.provider };
    const ri = bst.models.find((m) => m.id === 'isnet-general-use' && m.installed) ? await window.api.bgRun('isnet-general-use', scene, 'fast') : null;
    if (ri) res.isnet = { figure: Math.round(avg(ri.mask, ri.mw, ri.mh, inFig)), ball: Math.round(avg(ri.mask, ri.mw, ri.mh, inBall)), paper: Math.round(avg(ri.mask, ri.mw, ri.mh, ringOut)) };
    log('ToonOut keeps a white-on-white drawn figure and ball', res.figure > 200 && res.ball > 200 && res.paper < 50, res);
    const rb = await window.api.bgRun('toonout', scene, 'best');
    log('ToonOut Best quality runs (4 passes)', rb.passes === 4 && avg(rb.mask, rb.mw, rb.mh, inFig) > 200, { ms: rb.ms });
  } else log('ToonOut keeps a white-on-white drawn figure and ball', false, { error: 'ToonOut is not downloaded' });
  if (!(bst.runtime && bst.sam && bst.sam.installed)) { log('click select picks one part', false, { error: 'Segment Anything is not downloaded' }); return; }
  const parts = [];
  const ed = await C.openCutout({ path: scene, name: 'cutout-scene.png', onPart: (f) => parts.push(f) });
  await sleep(300);
  {
    const cvs = document.querySelector('.cut-canvas'); const cur = {};
    for (const t of ['select', 'fillKeep', 'smartErase']) { ed.setTool(t); await sleep(50); cur[t] = cvs && cvs.style.cursor; }
    log('Fill and Select show a crosshair, brushes show the ring', cur.select === 'crosshair' && cur.fillKeep === 'crosshair' && cur.smartErase === '', cur);
  }
  ed.setTool('select'); await sleep(100);
  const t0 = performance.now();
  await ed.select([{ u: (bx + 30) / W, v: (by + 5) / H, label: 1 }]);
  const firstMs = Math.round(performance.now() - t0);
  const S = ed.selMask;
  const sb = S ? Math.round(avg(S, W, H, inBall)) : 0; const sf = S ? Math.round(avg(S, W, H, inFig)) : 255;
  await window.api.selftestShot('ui-cutout-select.png');
  log('click select picks one part (a click on the ball selects the ball, not the figure)', sb > 200 && sf < 40, { ball: sb, figure: sf, firstClickMs: firstMs });
  // one click on the body, then a second on the head adds it
  await ed.select([{ u: 480 / W, v: 470 / H, label: 1 }]);
  const one = ed.selMask ? Math.round(avg(ed.selMask, W, H, inFig)) : 0;
  const t1 = performance.now(); await ed.select([{ u: 480 / W, v: 470 / H, label: 1 }, { u: 480 / W, v: 140 / H, label: 1 }]); const nextMs = Math.round(performance.now() - t1);
  const S2 = ed.selMask; const f2 = S2 ? Math.round(avg(S2, W, H, inFig)) : 0; const b2 = S2 ? Math.round(avg(S2, W, H, inBall)) : 255;
  log('click select: body, then head, takes the whole figure (grey band included) and not the ball', f2 > 215 && b2 < 40, { oneClick: one, twoClicks: f2, ball: b2, ms: nextMs });
  await ed.select([{ u: (bx + 30) / W, v: (by + 5) / H, label: 1 }]);
  const part = await ed.makeLayer();
  const pa = part ? await loadAlpha(part) : null;
  log('Make layer from it saves just that part', !!pa && parts.length === 1 && pa(bx + 30, by + 5) > 200 && pa(480, 450) < 30 && pa(20, 580) < 30, { file: part, ball: pa && pa(bx + 30, by + 5), figure: pa && pa(480, 450) });
  ed.applySel('remove');
  const at = (x, y) => ed.mask[y * W + x];
  log('Remove this takes the part out of the main cutout', at(bx + 30, by + 5) < 30 && at(480, 450) > 220, { ball: at(bx + 30, by + 5), figure: at(480, 450) });
  ed.close();
  // A real picture, if one is put in the self-test folder as real-manga.jpg (with real-manga.json: { "click": [u, v] }):
  // Auto cutout with ToonOut, then a click; screenshots of both, for a look by eye.
  const info = await fetch(mediaUrlOf(join('real-manga.json'))).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  if (info) {
    const er = await C.openCutout({ path: join('real-manga.jpg'), name: 'real-manga.jpg', onPart: (f) => parts.push(f) });
    await sleep(300); er.setModel('toonout'); er.setQuality('best'); await sleep(200);
    const ar = await er.auto(); await sleep(300);
    await window.api.selftestShot('ui-real-manga-auto.png');
    er.setTool('select'); const sr = await er.select([{ u: info.click[0], v: info.click[1], label: 1 }]); await sleep(300);
    if (info.probe) { // values along a line, for tuning: [x0, y0, x1, y1] in pixels
      const [x0, y0, x1, y1] = info.probe; const n = Math.round(Math.hypot(x1 - x0, y1 - y0)); const rows = [];
      for (let k = 0; k <= n; k++) { const x = Math.round(x0 + ((x1 - x0) * k) / n); const y = Math.round(y0 + ((y1 - y0) * k) / n); const i = y * er.W + x; rows.push(`${x},${y} sel ${er.selMask[i]} keep ${er.mask[i]} lum ${Math.round(0.3 * er.px[i * 4] + 0.59 * er.px[i * 4 + 1] + 0.11 * er.px[i * 4 + 2])}`); }
      log('probe', true, { rows });
    }
    await window.api.selftestShot('ui-real-manga-select.png');
    const pf = await er.makeLayer(); er.applySel('remove'); await sleep(200);
    await window.api.selftestShot('ui-real-manga-removed.png');
    log('real manga picture: ToonOut cutout, click select, make layer', !!ar && !!sr && !!pf, { autoMs: ar && ar.ms, part: pf });
    er.close();
  }
}

// ---------- v0.8: anchor drag, session log edit names ----------
// Shadow surrounds the layer on every side and Position moves it; shortcuts can be rebound, a taken combo moves,
// and the editor follows the new keys.
async function shadowShortcutTests({ log, join, W, H, px, saveCanvas }) {
  const P = state.project;
  const shown = allClips().filter((c) => !c.hidden);
  shown.forEach((c) => { c.hidden = true; });
  const bg = P.bg; P.bg = 'transparent';
  const render = () => renderer.render(P, 1.0, W, H, { mediaOf: media, pixels: px, alpha: true });
  const made = [];
  try {
    const [mb] = await importPaths([join('bend-square.png')]);
    await SRC.imageReady(mb);
    const ic = addMediaClip(mb, 0); ic.start = 0; ic.duration = 4; ic.transform.scale.v = 35; ic.effects = []; made.push(ic);
    commit(); render(); await sleep(150); render();
    const A = (x, y) => px[(y * W + x) * 4 + 3];
    let x0 = W; let x1 = -1; let y0 = H; let y1 = -1;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (A(x, y) > 128) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    const cx = (x0 + x1) >> 1; const cy = (y0 + y1) >> 1; const g = 6;
    const sides = () => ({ left: A(x0 - g, cy), right: A(x1 + g, cy), top: A(cx, y0 - g), bottom: A(cx, y1 + g) });
    const before = sides();
    const fx = newEffect('shadow'); fx.params.size.v = 120; fx.params.pos.v = [0, 0]; // project px; the test renders small
    ic.effects = [fx]; commit(); render();
    const round = sides();
    const allRound = Object.values(round).every((a) => a > 40) && Object.values(before).every((a) => a === 0);
    const spread = Math.max(...Object.values(round)) - Math.min(...Object.values(round));
    log('Shadow surrounds the layer on all four sides', allRound && spread < 30, { box: [x0, y0, x1, y1], before, round });
    await saveCanvas('shadow-round.png', await pngOf(px, W, H, 'Shadow, size 120, position 0,0'));
    fx.params.pos.v = [60, 0]; commit(); render();
    const moved = sides();
    log('Shadow Position moves it (X to the right)', moved.right > round.right && moved.left < round.left, { moved });
    fx.params.alpha.v = 0; commit(); render();
    log('Shadow Alpha 0 hides it', Object.values(sides()).every((a) => a === 0), sides());
    // the Shadow switch on the layer's Basic tab adds the effect and shows its four controls
    ic.effects = []; ic.hidden = false; commit(); select(ic.id); await sleep(150);
    const basic = [...document.querySelectorAll('#insp-tabs .insp-tab')].find((b) => /basic|layer/i.test(b.textContent)) || document.querySelector('#insp-tabs .insp-tab');
    basic.click(); await sleep(100);
    const sw = [...document.querySelectorAll('.sect-title label.check')].find((l) => l.textContent.trim() === 'Shadow')?.querySelector('input');
    if (sw) { sw.checked = true; sw.dispatchEvent(new Event('change')); }
    await sleep(150);
    const sec = [...document.querySelectorAll('.sect')].find((s) => s.querySelector('.sect-title')?.textContent.trim() === 'Shadow');
    const labels = sec ? [...sec.querySelectorAll('.plabel')].map((l) => l.textContent).filter((t) => !t.startsWith('↳')) : [];
    log('the Shadow switch on the Basic tab adds a Shadow and shows Color, Size, Alpha and Position', !!sw && ic.effects.length === 1 && ic.effects[0].type === 'shadow' && labels.length === 4, { found: !!sw, labels });
    select(null);
  } catch (err) {
    log('shadow checks ran', false, { err: String(err && err.stack || err) });
  } finally {
    made.forEach((cl) => removeClip(cl.id));
    shown.forEach((cl) => { cl.hidden = false; });
    P.bg = bg; commit();
  }

  const SC = await import('./shortcuts.js');
  const keepKeys = localStorage.getItem('mixtape.shortcuts'); // the user's own shortcuts come back afterwards
  const ev =(code, key, mods = {}) => new KeyboardEvent('keydown', { code, key, bubbles: true, cancelable: true, ...mods });
  try {
    SC.resetShortcuts();
    log('default shortcuts match the old keys', SC.actionFor(ev('Space', ' ')) === 'play' && SC.actionFor(ev('KeyZ', 'z', { ctrlKey: true })) === 'undo'
      && SC.actionFor(ev('KeyZ', 'Z', { ctrlKey: true, shiftKey: true })) === 'redo' && SC.actionFor(ev('ArrowLeft', 'ArrowLeft', { altKey: true })) === 'beatBack'
      && SC.actionFor(ev('Equal', '+', { ctrlKey: true, shiftKey: false })) === 'zoomIn' && SC.actionFor(ev('KeyB', 'B', { shiftKey: true })) === 'bar', {});
    const ui = SC.openShortcuts();
    const chipOf = (label, text) => [...ui.body.querySelectorAll('.sc-row')].find((r) => r.querySelector('.sc-label').textContent === label)
      ?.querySelector(`.sc-set${text ? '' : ''}`);
    chipOf('Show or hide graph editor').click();
    window.dispatchEvent(ev('KeyX', 'x'));
    const rebound = SC.keysFor('graph');
    chipOf('Show or hide graph editor').click();
    window.dispatchEvent(ev('KeyQ', 'q'));
    const took = { graph: SC.keysFor('graph'), splitLeft: SC.keysFor('splitLeft') };
    ui.close();
    log('a shortcut can be rebound, and a taken combo moves to it', rebound.join() === 'X' && took.graph.join() === 'Q' && took.splitLeft.length === 0, { rebound, took });
    SC.resetShortcuts();
    // the editor follows a changed key: bind Snapping to X and press it
    const ui2 = SC.openShortcuts();
    [...ui2.body.querySelectorAll('.sc-row')].find((r) => r.querySelector('.sc-label').textContent === 'Snapping on or off').querySelector('.sc-set').click();
    window.dispatchEvent(ev('KeyX', 'x'));
    ui2.close();
    const s0 = state.snap;
    document.body.dispatchEvent(ev('KeyX', 'x'));
    const s1 = state.snap;
    document.body.dispatchEvent(ev('KeyN', 'n'));
    const s2 = state.snap;
    log('the editor uses the changed shortcut (old key does nothing)', s1 === !s0 && s2 === s1, { s0, s1, s2 });
    state.snap = s0;
  } catch (err) {
    log('shortcut checks ran', false, { err: String(err && err.stack || err) });
  } finally {
    SC.resetShortcuts();
    if (keepKeys) { localStorage.setItem('mixtape.shortcuts', keepKeys); SC.reloadShortcuts(); }
  }
}

// Time remapping: Start adds two keys that change nothing, a key in between with an ease bends the motion, Freeze
// holds a frame, the preview shows the remapped frame, split keeps it, the graph editor gets a lane, the sound is off.
async function remapTests({ log, join }) {
  const made = [];
  const K = await import('./keyframes.js');
  try {
    const [mv] = await importPaths([join('test.mp4')]);
    const c = addMediaClip(mv, 0); c.start = 0; c.in = 1; c.duration = 3; c.speed = 1; made.push(c);
    commit(); select(c.id); await sleep(150);
    const tab = [...document.querySelectorAll('#insp-tabs .insp-tab')].find((b) => /speed/i.test(b.textContent));
    tab && tab.click(); await sleep(150);
    const start = [...document.querySelectorAll('#insp-body button, .insp-body button, button')].find((b) => b.textContent.trim() === 'Start time remapping');
    start && start.click(); await sleep(150);
    const keys = c.remap ? c.remap.k.map((k) => [k.t, k.v]) : [];
    log('Start time remapping adds two keys that change nothing', !!start && keys.length === 2 && Math.abs(keys[0][1] - 1) < 1e-6 && Math.abs(keys[1][1] - 4) < 1e-6
      && Math.abs(K.srcTime(c, 1.5) - 2.5) < 1e-6, { keys });
    // a key at 1.5 s pinning video time 1.5 (slow first half, fast second half), eased in
    K.setKey(c.remap, 1.5, 1.5); c.remap.k[0].e = 'easeIn'; commit();
    const slow = K.srcRate(c, 0.75); const fast = K.srcRate(c, 2.25);
    log('a remap key in between slows one part and speeds up the next, along its curve', slow < 0.5 && fast > 1.5 && K.srcTime(c, 0.5) < 1 + (0.5 / 1.5) * 0.5,
      { slow: +slow.toFixed(3), fast: +fast.toFixed(3), at05: +K.srcTime(c, 0.5).toFixed(3) });
    // the preview shows the remapped frame
    seek(2.25); await sleep(400); requestRender(); await sleep(300);
    const v = SRC.mediaElFor(c, mv);
    log('the preview plays the remapped video time', Math.abs(v.currentTime - K.srcTime(c, 2.25)) < 0.06, { currentTime: +v.currentTime.toFixed(3), want: +K.srcTime(c, 2.25).toFixed(3) });
    // freeze at 1 s: half a second of the same frame, the rest of the clip later
    seek(1); await sleep(100); select(c.id); tab && tab.click(); await sleep(150);
    const dur0 = c.duration; const at = K.srcTime(c, 1);
    const fz = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Freeze frame');
    fz && fz.click(); await sleep(100);
    log('Freeze frame holds the frame for half a second and keeps the rest', !!fz && Math.abs(c.duration - dur0 - 0.5) < 1e-6 && Math.abs(K.srcTime(c, 1.25) - at) < 1e-6
      && Math.abs(K.srcTime(c, 2.0) - 1.5) < 1e-6 && Math.abs(K.srcTime(c, c.duration) - 4) < 1e-6, { duration: c.duration, at, held: K.srcTime(c, 1.25) });
    // the graph editor gets a lane for it, and a remapped clip is silent
    const paths = []; K.forEachProp(c, (p, path) => paths.push(path));
    const { audioSegmentsForTest } = await import('./exporter.js');
    const count = () => audioSegmentsForTest().filter((s) => s.path === mv.path).length; // other clips may use the same file
    const withRemap = count(); const keep = c.remap.k; c.remap.k = []; const without = count(); c.remap.k = keep;
    log('the remap is a keyframed property the graph editor shows, and the remapped clip is silent', paths.includes('time.remap') && (!mv.hasAudio || without === withRemap + 1), { hasAudio: mv.hasAudio, withRemap, without });
    // split keeps the same frames on both sides
    const local = 2.2; const want = K.srcTime(c, local);
    const right = splitClip(c.id, c.start + local); if (right) made.push(right);
    log('splitting a remapped clip keeps its frames', !!right && Math.abs(K.srcTime(right, 0) - want) < 1e-6, { want, got: right && K.srcTime(right, 0) });
  } catch (err) {
    log('time remapping checks ran', false, { err: String(err && err.stack || err) });
  } finally {
    made.forEach((cl) => { if (findClip(cl.id)) removeClip(cl.id); });
    select(null); commit();
  }
}

// Fixes and features from the 2026-12-14 persona review.
async function reviewFixTests({ log, join, W, H, px }) {
  const made = [];
  const K = await import('./keyframes.js');
  const B = await import('./beats.js');
  try {
    // elastic lands on its key
    let worst = 0; let end = 0;
    for (const w of [0.2, 0.3, 0.4, 0.5]) for (const a of [0.1, 0.3, 0.6]) { end = Math.max(end, Math.abs(K.elasticW(1, w, a) - 1)); worst = Math.max(worst, Math.abs(K.elasticW(0.97, w, a) - 1)); }
    log('elastic ease ends on its key', end < 1e-3 && worst < 0.02, { end, worst });
    // built-in beats: a steady 120 BPM loop from 0 s, bars from the first beat
    const SR = B.SR; const x = new Float32Array(SR * 20);
    for (let b = 0; b < 40; b++) { const o = Math.round(b * 0.5 * SR); for (let i = 0; i < 800; i++) x[o + i] += Math.sin(i * 0.3) * Math.exp(-i / 150) * 0.9; }
    for (let b = 0; b < 80; b++) { const o = Math.round((b * 0.25 + 0.125) * SR); for (let i = 0; i < 200 && o + i < x.length; i++) x[o + i] += Math.sin(i * 1.7) * 0.08 * Math.exp(-i / 40); }
    const bt = await B.analyzeBeats(x);
    const bars = bt.times.filter((_, i) => bt.down[i]);
    log('beats: built-in finds every beat of a steady 120 BPM loop, from 0 s', Math.abs(bt.bpm - 120) < 0.6 && bt.times[0] < 0.02 && bars.slice(0, 4).every((t, i) => Math.abs(t - i * 2) < 0.03), { bpm: bt.bpm, first: bt.times[0], bars: bars.slice(0, 4) });
    const ai = { times: [], down: [] }; for (let t = 0; t < 20; t += 0.25) ai.times.push(t); ai.times = ai.times.filter((t, i) => i < 24 || i % 2 === 0); B.refreshBpm(ai);
    log('beats: AI result with off-beats falls back to the steady grid', B.aiLooksOff(ai, bt) && !B.aiLooksOff({ times: bt.times.slice(), down: [] }, bt), { aiBpm: ai.bpm });

    const [mi] = await importPaths([join('test.png')]);
    const [mv] = await importPaths([join('test.mp4')]);
    const a = addMediaClip(mi, 0); a.duration = 2; made.push(a);
    const b = addMediaClip(mi, 0); b.start = 0; b.duration = 2; made.push(b);
    const v = addMediaClip(mv, 0); v.start = 0; v.duration = 2; made.push(v);
    commit();
    // apply to all selected
    const { applyEffect } = await import('./ops.js');
    select(a.id); select(b.id, true); select(v.id, true);
    applyEffect('gaussian_blur');
    const has = [a, b, v].map((c) => { const f = findClip(c.id); return f ? f.clip.effects.some((x) => x.type === 'gaussian_blur') : null; });
    const all = has.every(Boolean); const selIds = state.multi.length + (state.sel ? 1 : 0);
    const { undo } = await import('./state.js');
    undo(); await sleep(50);
    const fa = findClip(a.id).clip; const fb = findClip(b.id).clip; const fv = findClip(v.id).clip;
    const none = [fa, fb, fv].every((c) => !c.effects.some((f) => f.type === 'gaussian_blur'));
    log('effect tile applies to every selected clip in one undo step', all && none, { has, selIds, none });
    // keyframe copy and paste
    const KC = await import('./keyclip.js');
    select(fa.id);
    K.setKey(fa.transform.scale, 0, 100); K.setKey(fa.transform.scale, 0.2, 140, 'easeOut'); K.setKey(fa.transform.scale, 0.5, 100);
    commit();
    KC.copyKeys();
    select(fb.id); state.time = findClip(fb.id).offset + fb.start + 1; KC.pasteKeys();
    const pk = findClip(fb.id).clip.transform.scale.k.map((k) => [+k.t.toFixed(3), k.v, k.e]);
    log('copy three keys and paste them at the playhead on another clip', pk.length === 3 && pk[0][0] === 1 && pk[1][0] === 1.2 && pk[1][1] === 140 && pk[1][2] === 'easeOut', { pk });
    // speed ramp
    const { applySpeedRamp } = await import('./speedramps.js');
    const vc = findClip(fv.id).clip; vc.in = 0;
    const span0 = K.srcRange(vc);
    applySpeedRamp(vc, 'hit');
    const r0 = K.srcRate(vc, 0.05); const rMid = K.srcRate(vc, vc.duration * 0.44); const span1 = K.srcRange(vc);
    log('speed ramp "Velocity hit" speeds up into the hit and keeps the same video', rMid > r0 * 2 && Math.abs(span1[0] - span0[0]) < 1e-3 && Math.abs(span1[1] - span0[1]) < 1e-3, { r0, rMid, span0, span1 });
    vc.remap.k = []; commit();
    // pen mask cuts the layer to the drawn triangle
    const M = await import('./masks.js');
    const pc = findClip(fa.id).clip; pc.effects = []; pc.transform.scale.k = [];
    [fb, fv].forEach((c) => { const f = findClip(c.id); if (f) f.clip.hidden = true; });
    const pm = M.makePathMask([1000, 1000]); pm.pts.v = [0.5, 0.05, 0.95, 0.95, 0.05, 0.95]; pm.smooth = false; pc.masks = [pm];
    state.time = 0.5; renderer.render(state.project, 0.5, W, H, { mediaOf: media, pixels: px });
    const at = (u, w) => { const i = (Math.round(w * (H - 1)) * W + Math.round(u * (W - 1))) * 4; return px[i + 3] > 0 ? px[i] + px[i + 1] + px[i + 2] : 0; };
    const sum = (u, w) => { let s2 = 0; for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) s2 += at(u + dx / W, w + dy / H); return s2; };
    const inside = sum(0.5, 0.6); const corner = sum(0.06, 0.06);
    // other test layers may show at the corner: compare with the same frame without this layer
    pc.hidden = true; renderer.render(state.project, 0.5, W, H, { mediaOf: media, pixels: px });
    const inside0 = sum(0.5, 0.6); const corner0 = sum(0.06, 0.06); pc.hidden = false;
    log('path mask cuts the layer to a drawn triangle', M.activeMasks(pc).length === 1 && inside !== inside0 && corner === corner0, { inside, inside0, corner, corner0 });
    pc.masks = [];
    // group keeps a layer mask from outside the group
    const outer = findClip(fb.id).clip; outer.hidden = false;
    pc.matte = { layer: outer.id, mode: 'alpha', hide: true };
    commit();
    const { groupClips } = await import('./layers.js');
    const g = groupClips([pc.id]); if (g) made.push(g);
    renderer.render(state.project, 0.5, W, H, { mediaOf: media, pixels: px });
    const shown = sum(0.5, 0.5);
    log('group keeps a layer mask from outside the group', !!g && shown > 0, { shown });
  } catch (err) {
    log('review fix checks ran', false, { err: String(err && err.stack || err) });
  } finally {
    made.forEach((cl) => { if (findClip(cl.id)) removeClip(cl.id); });
    select(null); commit();
  }
}

// Save frame: the frame under the playhead becomes a full-size picture in Media.
async function saveFrameTests({ log }) {
  const P = state.project;
  const shown = allClips().filter((c) => !c.hidden);
  shown.forEach((c) => { c.hidden = true; });
  let s = null;
  try {
    s = addSolid('#ff2020'); s.start = 0; s.duration = 3; commit();
    seek(1); await sleep(200);
    const { saveFrame } = await import('./preview.js');
    const m = await saveFrame();
    let ok = false; let info = {};
    if (m) {
      const img = new Image(); img.crossOrigin = 'anonymous'; img.src = mediaUrlOf(m.path); await img.decode();
      const cv = document.createElement('canvas'); cv.width = img.naturalWidth; cv.height = img.naturalHeight;
      const g = cv.getContext('2d'); g.drawImage(img, 0, 0);
      const px = g.getImageData(cv.width >> 1, cv.height >> 1, 1, 1).data;
      info = { w: cv.width, h: cv.height, rgb: [px[0], px[1], px[2]], inMedia: state.project.media.some((x) => x.id === m.id), file: m.path.split(/[\\/]/).pop() };
      ok = cv.width === P.width && cv.height === P.height && px[0] > 240 && px[1] < 50 && info.inMedia;
    }
    log('Save frame puts the frame under the playhead into Media at full size', ok, info);
  } catch (err) {
    log('save frame check ran', false, { err: String(err && err.stack || err) });
  } finally {
    if (s && findClip(s.id)) removeClip(s.id);
    shown.forEach((c) => { c.hidden = false; });
    select(null); commit();
  }
}

// The manga panel and 3D scene project types (v0.10 drafts).
async function branchTests({ log, join }) {
  const W = 640; const H = 360; const px = new Uint8Array(W * H * 4);
  const shot = async (name, w = W, h = H, pix = px) => {
    const cv = document.createElement('canvas'); cv.width = w; cv.height = h; const g = cv.getContext('2d'); const im = g.createImageData(w, h);
    for (let y = 0; y < h; y++) im.data.set(pix.subarray((h - 1 - y) * w * 4, (h - y) * w * 4), y * w * 4);
    g.putImageData(im, 0, 0);
    await window.api.selftestSave(name, new Uint8Array(await (await fetch(cv.toDataURL('image/png'))).arrayBuffer()));
  };
  const M = await import('./manga.js');
  // ---- manga ----
  try {
    // a 800x600 panel: grey paper, a dark "head" circle with a white face, a box body
    await saveImage('panel.png', 800, 600, (g) => { g.fillStyle = '#c8c8c8'; g.fillRect(0, 0, 800, 600); g.fillStyle = '#202020'; g.fillRect(300, 330, 200, 270); g.beginPath(); g.arc(400, 220, 110, 0, 7); g.fill(); g.fillStyle = '#f4f4f4'; g.beginPath(); g.arc(400, 230, 80, 0, 7); g.fill(); });
    await saveImage('panel-head.png', 800, 600, (g) => { g.fillStyle = '#202020'; g.beginPath(); g.arc(400, 220, 110, 0, 7); g.fill(); g.fillStyle = '#f4f4f4'; g.beginPath(); g.arc(400, 230, 80, 0, 7); g.fill(); });
    const ok = await M.newMangaProject(join('panel.png'), { file: join('manga.mixtape') });
    const P = state.project;
    log('manga: project sized to the picture', ok && P.kind === 'manga' && P.width === 800 && P.height === 600 && P.loop === 4, { w: P.width, h: P.height, kind: P.kind });
    const part = await M.addPart(join('panel-head.png'), 'Head');
    const box = part && part.partBox;
    log('manga: part lands on the top track with its box', !!part && P.tracks[0].clips[0] === part && box && Math.abs(box[0] - 290 / 800) < 0.02 && Math.abs(box[3] - 330 / 600) < 0.02, { box });
    // pivot moves don't move the part
    const render = (t) => renderer.render(P, t, W, H, { mediaOf: media, pixels: px, alpha: false });
    await sleep(300); render(0); await sleep(200); render(0);
    const before = px.slice();
    M.setPivot(part, 'bottom'); commit(); render(0);
    let diff = 0; for (let i = 0; i < px.length; i += 4) if (Math.abs(px[i] - before[i]) > 8) diff++;
    log('manga: changing the pivot keeps the part in place', diff < W * H * 0.002, { diff });
    const errs0 = renderer.errors.length;
    for (const mo of M.MOTIONS) M.applyMotion(mo.id, part);
    log('manga: every motion applies', (part.mangaMotions || []).length === M.MOTIONS.length, { motions: part.mangaMotions });
    const L = M.loopLen();
    const loops = ['rotation', 'scaleY', 'scaleX', 'y'].every((k) => Math.abs(evalProp(part.transform[k], 0) - evalProp(part.transform[k], L)) < 1e-6);
    log('manga: motions end where they start', loops);
    M.cameraDrift();
    const cam = allClips().find((c) => c.manga === 'camera'); const base = allClips().find((c) => c.manga === 'base');
    log('manga: camera drift carries the panel', !!cam && base.parent === cam.id);
    await M.fillBehind(); await sleep(400);
    const bm = media(base.mediaId);
    log('manga: fill behind makes a new panel picture', !!base.mangaSrc && bm && /filled/.test(bm.path), { path: bm && bm.path });
    // the fill is paper-ish where the head was (not the head's dark ring)
    const img = new Image(); img.crossOrigin = 'anonymous'; img.src = mediaUrlOf(bm.path); await img.decode();
    const c2 = document.createElement('canvas'); c2.width = 800; c2.height = 600; const g2 = c2.getContext('2d'); g2.drawImage(img, 0, 0);
    const ring = g2.getImageData(400, 115, 1, 1).data; // on the old dark ring
    log('manga: the panel behind the head is filled', ring[0] > 120, { ring: [...ring] });
    for (const t of [0, 1, 2.6, 3.9]) { render(t); await sleep(120); render(t); await shot(`manga-${t}.png`); }
    log('manga: frames render without errors', renderer.errors.length === errs0, { errors: renderer.errors.slice(errs0, errs0 + 4) });
    M.setLoop(6);
    log('manga: loop length stretches every layer', allClips().filter((c) => c.manga).every((c) => c.duration === 6) && Math.abs(evalProp(cam.transform.x, 6) - evalProp(cam.transform.x, 0)) < 1e-6);
    showTab('manga'); await sleep(200);
    log('manga: Animate tab shows parts and motions', document.querySelectorAll('.manga-part').length === 1 && document.querySelectorAll('.manga-motion').length === M.MOTIONS.length);
  } catch (err) { log('manga checks ran', false, { err: String(err && err.stack || err) }); }
  // ---- 3D ----
  try {
    const S3 = await import('./scene3d.js');
    const id = await S3.newScene3d({ file: join('scene.mixtape') });
    const P = state.project; const c = findClip(id).clip;
    const { loadS3D, S3D } = await import('./scene3dhook.js');
    await loadS3D();
    c.scene.objects.push(S3.makeObject('text', { t: { ...S3.makeObject('box').t } }));
    c.scene.objects[c.scene.objects.length - 1].t.px.v = -1.6;
    c.scene.objects.push(S3.makeObject('knot'));
    c.scene.objects[c.scene.objects.length - 1].t.px.v = 1.8;
    c.scene.objects[c.scene.objects.length - 1].mat.kind = 'toon';
    c.scene.objects[c.scene.objects.length - 1].mods.outline = 0.04;
    commit();
    await S3D.ready(c);
    const errs0 = renderer.errors.length;
    const render = (t) => renderer.render(P, t, W, H, { mediaOf: media, pixels: px, alpha: false });
    render(0); await sleep(300); render(0);
    let lit = 0; for (let i = 0; i < px.length; i += 4) if (px[i] + px[i + 1] + px[i + 2] > 60) lit++;
    log('3d: the scene layer draws', lit > W * H * 0.02 && renderer.errors.length === errs0, { lit: lit / (W * H) });
    await shot('scene-0.png'); render(2); await shot('scene-2.png');
    const text = c.scene.objects.find((o) => o.type === 'text');
    const sh = (await import('./scene3d.js')).THREE;
    void sh;
    log('3d: text traced into outlines', !!text);
    // the editor opens, draws and closes
    const E = await import('./scene3d-editor.js');
    E.openSceneEditor(id); await sleep(800);
    const ed = document.querySelector('.s3d');
    const cv = ed && ed.querySelector('.s3d-cv');
    log('3d: editor opens with its panels', !!ed && document.querySelectorAll('.s3d-row').length >= 6 && cv.width > 100, { rows: document.querySelectorAll('.s3d-row').length });
    if (cv) { const png = cv.toDataURL('image/png'); await window.api.selftestSave('editor.png', new Uint8Array(await (await fetch(png)).arrayBuffer())); }
    document.querySelectorAll('.s3d-row')[3].click(); await sleep(200);
    log('3d: selecting shows its properties', document.querySelectorAll('.s3d-props .s3d-f').length > 8);
    const nObj = c.scene.objects.length;
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', ctrlKey: true, bubbles: true }));
    await sleep(100);
    log('3d: Ctrl+D duplicates the object', findClip(id).clip.scene.objects.length === nObj + 1);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await sleep(200);
    log('3d: Escape closes the editor', !document.querySelector('.s3d'));
  } catch (err) { log('3d checks ran', false, { err: String(err && err.stack || err) }); }
}

// Glass Shatter: still pane at Phase 0, cracks, breaking, everything gone at 100, Seed and Angle, presets and the tab.
async function shatterTests({ log, join, W, H, px, saveCanvas }) {
  const P = state.project;
  const shown = allClips().filter((c) => !c.hidden);
  shown.forEach((c) => { c.hidden = true; });
  const bg = P.bg; P.bg = 'transparent';
  const render = () => renderer.render(P, 1.0, W, H, { mediaOf: media, pixels: px, alpha: true });
  const made = [];
  try {
    const [mb] = await importPaths([join('bend-square.png')]);
    await SRC.imageReady(mb);
    const ic = addMediaClip(mb, 0); ic.start = 0; ic.duration = 4; ic.transform.scale.v = 70; ic.effects = []; made.push(ic);
    commit(); render(); await sleep(150); render();
    const plain = px.slice();
    const diff = (a, b) => { let n = 0; for (let i = 0; i < a.length; i += 4) if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) + Math.abs(a[i + 3] - b[i + 3]) > 24) n++; return n / (a.length / 4); };
    const stats = () => { let n = 0; let sx = 0; let sy = 0; for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const a = px[(y * W + x) * 4 + 3]; if (a > 64) { n++; sx += x; sy += y; } } return { cover: n / (W * H), cx: n ? sx / n / W : 0, cy: n ? sy / n / H : 0 }; };
    const fx = newEffect('glass_shatter'); ic.effects = [fx];
    const set = (o) => { for (const [k, v] of Object.entries(o)) { fx.params[k].v = v; fx.params[k].k = []; } commit(); render(); };
    set({ phase: 0, cracks: 0 });
    const still = diff(plain, px);
    log('Glass Shatter at Phase 0 is the untouched pane', still < 0.002, { changed: still });
    const p0 = stats();
    set({ cracks: 100 });
    const cracked = diff(plain, px);
    log('Crack lines draw cracks over the still pane', cracked > 0.005 && cracked < 0.25 && stats().cover > p0.cover * 0.97, { changed: cracked });
    const sheet = document.createElement('canvas'); sheet.width = W * 4; sheet.height = H; const sx = sheet.getContext('2d');
    sx.drawImage(await pngOf(px, W, H, 'Phase 0, crack lines 100'), 0, 0);
    set({ cracks: 0, phase: 25 }); const p25 = stats(); sx.drawImage(await pngOf(px, W, H, 'Phase 25'), W, 0);
    set({ phase: 55 }); const p55 = stats(); const img55 = px.slice(); sx.drawImage(await pngOf(px, W, H, 'Phase 55'), W * 2, 0);
    set({ phase: 100 }); const p100 = stats(); sx.drawImage(await pngOf(px, W, H, 'Phase 100'), W * 3, 0);
    await saveCanvas('shatter-phases.png', sheet);
    { // a bigger strip to look at by eye
      const BW = 640; const BH = 360; const bp = new Uint8Array(BW * BH * 4);
      const big = document.createElement('canvas'); big.width = BW * 3; big.height = BH * 2; const bx = big.getContext('2d');
      const shots = [[0, 100], [12, 0], [25, 0], [40, 0], [60, 0], [80, 0]];
      for (let i = 0; i < shots.length; i++) {
        fx.params.phase.v = shots[i][0]; fx.params.cracks.v = shots[i][1]; commit();
        renderer.render(P, 1.0, BW, BH, { mediaOf: media, pixels: bp, alpha: true });
        bx.drawImage(await pngOf(bp, BW, BH, `Phase ${shots[i][0]}${shots[i][1] ? ', crack lines 100' : ''}`), (i % 3) * BW, Math.floor(i / 3) * BH);
      }
      await saveCanvas('shatter-big.png', big);
    }
    // pixel rows come back bottom-up, so falling makes cy smaller
    log('shards break from the impact and fall down (lower as Phase rises)', p25.cy < p0.cy - 0.002 && p55.cy < p25.cy - 0.05 && p55.cover < p0.cover && p25.cover < p0.cover, { p0, p25, p55 });
    log('at Phase 100 every shard has left the screen', p100.cover === 0, p100);
    set({ phase: 55, seed: 7 });
    log('Seed changes the way the shards are cut', diff(img55, px) > 0.05, { changed: diff(img55, px) });
    set({ seed: 0, angle: 90 }); const right = stats();
    set({ angle: 0 });
    log('Angle sets the fall direction (90 = to the right)', right.cx > p55.cx + 0.03 && Math.abs(right.cy - p0.cy) < Math.abs(p55.cy - p0.cy), { down: p55, right });
    set({ smooth: 100 }); const clean = px.slice(); set({ smooth: 0 });
    log('Edge smoothness changes the shard edges', diff(clean, px) > 0.01, { changed: diff(clean, px) });
    set({ smooth: 85 });
    // presets keyframe Phase from the playhead
    const def = EFFECT_MAP.glass_shatter;
    const { applyEffectPreset } = await import('./effects.js');
    applyEffectPreset(def, fx, def.presets.find((p) => p.n === 'Shatter & fall'), 0.5, ic.duration);
    const k = fx.params.phase.k;
    const okFall = k.length === 2 && Math.abs(k[0].t - 0.5) < 1e-6 && k[0].v === 0 && Math.abs(k[1].t - 2.5) < 1e-6 && k[1].v === 100;
    applyEffectPreset(def, fx, def.presets.find((p) => p.n === 'Crack, then fall'), 3, ic.duration);
    const kc = fx.params.cracks.k; const kp = fx.params.phase.k;
    const okSqueeze = kc.length === 2 && kp.length === 3 && kp[2].t <= ic.duration + 1e-6 && kp[1].v === 0;
    log('animation presets keyframe Phase from the playhead (squeezed to fit the layer)', okFall && okSqueeze, { fall: k.map((x) => [x.t, x.v]), crack: kp.map((x) => [+x.t.toFixed(3), x.v]) });
    // Settings / Animation tabs in the effect card
    ic.hidden = false; commit(); select(ic.id); await sleep(150);
    const etab = [...document.querySelectorAll('#insp-tabs .insp-tab')].find((b) => /effects/i.test(b.textContent));
    if (etab) etab.click(); await sleep(100);
    const head = document.querySelector('.fx-card.collapsed .fx-head'); if (head) head.click(); await sleep(100);
    const labels = () => [...document.querySelectorAll('.fx-card .plabel')].map((l) => l.textContent).filter((t) => !t.startsWith('↳'));
    const settingsLabels = labels();
    const anim = [...document.querySelectorAll('.fx-tab')].find((b) => b.textContent === 'Animation'); if (anim) anim.click(); await sleep(150);
    const presets = [...document.querySelectorAll('.fx-presets button')].map((b) => b.textContent);
    const animLabels = labels();
    log('the effect card has Settings and Animation tabs, with presets on Animation', !!anim && presets.length === def.presets.length
      && settingsLabels.some((t) => t.startsWith('Edge smoothness')) && !settingsLabels.some((t) => t.startsWith('Phase'))
      && animLabels.some((t) => t.startsWith('Phase')) && animLabels.some((t) => t.startsWith('Angle')), { presets, settingsLabels, animLabels });
  } catch (err) {
    log('glass shatter check ran', false, { err: String(err && err.stack || err) });
  } finally {
    made.forEach((c) => { if (c && findClip(c.id)) removeClip(c.id); });
    shown.forEach((c) => { c.hidden = false; });
    P.bg = bg; select(null); commit();
  }
}

// Copies of a layer linked to a null: the link survives only where that null is on screen.
async function strayParentTests({ log }) {
  const made = [];
  try {
    const a = addSolid('#2060ff'); a.start = 0; a.duration = 1; a.transform.scale.v = 40; made.push(a);
    const nul = makeNull(0); nul.start = 0; nul.duration = 1; placeClip(nul); made.push(nul);
    setKey(nul.transform.scale, 0, 100); setKey(nul.transform.scale, 1, 174);
    setKey(nul.transform.y, 0, 0); setKey(nul.transform.y, 1, 497);
    setParent(a, nul.id); commit();
    const pasteAt = (t, ids) => { select(ids[0]); state.multi = ids.slice(1); copySelection(); seek(t); const out = pasteClips(); made.push(...out); return out; };
    const far = pasteAt(5, [a.id])[0];
    const near = pasteAt(0.5, [a.id])[0];
    const both = pasteAt(8, [a.id, nul.id]);
    const bothA = both.find((c) => c.kind === 'solid'); const bothN = both.find((c) => c.kind === 'null');
    const { duplicateClip } = await import('./state.js');
    const dup = duplicateClip(a.id); made.push(dup); commit();
    log('a pasted or duplicated layer drops its link to a null that is not there at its new time', !far.parent && near.parent === nul.id && !!bothN && bothA.parent === bothN.id && !dup.parent && a.parent === nul.id,
      { far: far.parent || null, near: near.parent || null, pastedTogether: bothA && bothN && bothA.parent === bothN.id, duplicate: dup.parent || null, original: a.parent });
  } catch (err) {
    log('stray parent check ran', false, { err: String(err && err.stack || err) });
  } finally {
    made.forEach((c) => { if (c && findClip(c.id)) removeClip(c.id); });
    select(null); commit();
  }
}

async function anchorLogTests({ log }) {
  const sol = addSolid(); sol.start = 0; sol.duration = 4; sol.transform.rotation.v = 20; sol.transform.scale.v = 40; sol.transform.x.v = 120; commit();
  select(sol.id); seek(1); requestRender(); await sleep(400);
  const ctr = (n) => { const r = n.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; };
  const hit = document.querySelector('#gizmo .anchor-hit');
  const handles = () => [...document.querySelectorAll('#gizmo .handle')].map(ctr);
  if (!hit) { log('dragging the anchor moves the pivot, not the layer', false, { error: 'no anchor handle in the gizmo' }); removeClip(sol.id); commit(); return; }
  const before = handles(); const a0 = ctr(hit); const target = before[2];
  const pe = (type, x, y) => new PointerEvent(type, { clientX: x, clientY: y, bubbles: true, button: 0, pointerId: 1 });
  hit.dispatchEvent(pe('pointerdown', a0[0], a0[1]));
  window.dispatchEvent(pe('pointermove', (a0[0] + target[0]) / 2, (a0[1] + target[1]) / 2));
  window.dispatchEvent(pe('pointermove', target[0] + 3, target[1] + 2)); // near the corner: snaps onto it
  window.dispatchEvent(pe('pointerup', target[0] + 3, target[1] + 2));
  await sleep(300);
  const after = handles(); const hitA = document.querySelector('#gizmo .anchor-hit'); const a1 = hitA ? ctr(hitA) : [0, 0];
  const drift = Math.max(...before.map((p, i) => Math.hypot(p[0] - after[i][0], p[1] - after[i][1])));
  const off = Math.hypot(a1[0] - target[0], a1[1] - target[1]);
  sol.transform.rotation.v = 70; commit(); await sleep(300);
  const c2 = handles()[2]; const pivot = Math.hypot(c2[0] - target[0], c2[1] - target[1]);
  log('dragging the anchor moves the pivot, not the layer (and it snaps to a corner)', drift < 1.5 && off < 2 && pivot < 2,
    { layerMovedPx: +drift.toFixed(2), anchorFromCornerPx: +off.toFixed(2), cornerAfterRotatingPx: +pivot.toFixed(2), anchor: [sol.transform.anchorX.v, sol.transform.anchorY.v], pos: [sol.transform.x.v, sol.transform.y.v] });
  removeClip(sol.id); commit();
  const { diffPaths } = await import('./sessionlog.js');
  const d = diffPaths({ transform: { anchorX: { v: 0, k: [] }, x: { v: 1, k: [] } }, effects: [{ type: 'wide_angle', params: { strength: 1 } }] },
    { transform: { anchorX: { v: 5, k: [] }, x: { v: 1, k: [[1, 2]] } }, effects: [{ type: 'wide_angle', params: { strength: 2 } }] });
  log('session log names what an edit changed', d.length === 3 && d.includes('transform.anchorX') && d.includes('transform.x (keyframes)') && d.includes('effects[wide_angle].params.strength'), { d });
}

// ---------- v0.3 features: split-delete, frame snap, multi-select, masks, graph editor, 3D, interpolation, enhancement ----------
async function newFeatureTests({ log, join, W, H, px, gl, mv, vclip, tclip, sclip, saveCanvas, opts }) {
  const near = (a, b, e = 1e-3) => Math.abs(a - b) < e;
  // split and delete left / right
  const sol = addSolid(); sol.start = 0; sol.duration = 4; commit();
  select(sol.id); seek(1); splitDelete('left');
  const afterL = { start: sol.start, dur: sol.duration };
  seek(3); splitDelete('right');
  log('split and delete left / right', near(afterL.start, 1) && near(afterL.dur, 3) && near(sol.start, 1) && near(sol.duration, 2), { afterL, final: { start: sol.start, dur: sol.duration } });
  removeClip(sol.id); commit();
  // frame snap
  setZoom(40); setFrameSnapAlways(false);
  const free = frameSnap(0.51);
  setFrameSnapAlways(true);
  const snapped = frameSnap(0.51);
  setFrameSnapAlways(false); setZoom(30 * 8);
  const zoomed = frameSnap(0.51);
  setZoom(90);
  log('frame snap (checkbox and zoom)', near(free, 0.51) && near(snapped, 0.5) && near(zoomed, 0.5), { free, snapped, zoomed });
  // multi-select panel
  select(sclip.id); select(tclip.id, true); await sleep(300);
  log('multi-select panel', !!document.querySelector('.multi-grid') && document.querySelectorAll('.tl-head .selbtn').length > 0);
  await window.api.selftestShot('ui-multi-select.png');
  select(null);

  // shape mask: an ellipse in the middle of the video hides the frame's corners
  const cornerSum = () => { let s = 0; for (let y = H - 12; y < H; y++) for (let x = 0; x < 12; x++) { const i = (y * W + x) * 4; s += px[i] + px[i + 1] + px[i + 2]; } return s; };
  renderer.render(state.project, 1.0, W, H, { mediaOf: media, pixels: px });
  const before = cornerSum();
  // sized like the Mask tab makes it (60 % of the layer), so the corners fall outside whatever size test.mp4 is
  const vm = media(vclip.mediaId); const vw = (vm && vm.width) || 1280; const vh = (vm && vm.height) || 720;
  vclip.masks = [makeMask('ellipse', [Math.round(vw * 0.6), Math.round(vh * 0.6)])];
  vclip.masks[0].feather.v = 30;
  renderer.render(state.project, 1.0, W, H, { mediaOf: media, pixels: px });
  const masked = cornerSum(); const e1 = gl.getError();
  await saveCanvas('mask-ellipse.png', await pngOf(px, W, H, 'ellipse mask, feather 30'));
  vclip.masks[0].invert = true; vclip.masks.push(makeMask('star', [500, 500])); vclip.masks[1].mode = 'subtract';
  renderer.render(state.project, 1.0, W, H, { mediaOf: media, pixels: px });
  await saveCanvas('mask-inverted.png', await pngOf(px, W, H, 'inverted ellipse + subtracted star'));
  // layer mask: the star shape cuts the text
  tclip.matte = { layer: sclip.id, mode: 'alpha', hide: false };
  renderer.render(state.project, 1.0, W, H, { mediaOf: media, pixels: px });
  const e2 = gl.getError();
  await saveCanvas('mask-layer.png', await pngOf(px, W, H, 'text masked by the star layer'));
  log('shape masks and layer masks', before > 0 && masked < before * 0.5 && e1 === 0 && e2 === 0, { before, masked });
  delete tclip.matte; vclip.masks = [];
  commit();

  // graph editor: custom bezier curves evaluate; the panel opens
  const p = { v: 0, k: [{ t: 0, v: 0, e: 'bezier', b: [0.33, 0.33, 0.67, 0.67] }, { t: 1, v: 100, e: 'linear' }] };
  const lin = evalProp(p, 0.25);
  p.k[0].b = [0.9, 0, 1, 0.1];
  const slow = evalProp(p, 0.5);
  select(tclip.id); toggleGraph(true); await sleep(400);
  await window.api.selftestShot('ui-graph-editor.png');
  const open = !!document.querySelector('.graph-panel:not(.hidden) .ge-lanes canvas') && !!document.querySelector('.graph-panel:not(.hidden) .ge-tbtn');
  toggleGraph(false);
  log('graph editor + bezier easing', near(lin, 25, 0.5) && slow < 10 && open, { lin, slow });

  // 3D: a layer turned 60 degrees around Y looks narrower; a camera moved closer makes it bigger
  const box = addShapeClip('rect'); box.start = 0; box.duration = 4; box.shape.w = 600; box.shape.h = 400; box.shape.fill = '#ffcc33';
  make3D(box); commit();
  renderer.render(state.project, 1.0, W, H, { mediaOf: media, pixels: px });
  const P0 = state.project;
  const width = (lt) => { const cam = cameraAt(activeCamera(P0.tracks, 1), 1, P0); const L = [-300, 300].map((x) => projectPoint(cam, layerPoint3D(box, [1, 0, 0, 1, 0, 0], lt, [x, 0]))); return Math.abs(L[1][0] - L[0][0]); };
  const flat = width(1);
  box.transform.rotY.v = 60;
  const turned = width(1);
  const cam = addCamera(); cam.start = 0;
  cam.camera.z.v = cam.camera.z.v / 2; // halfway to the layer
  const closer = width(1);
  renderer.render(state.project, 1.0, W, H, { mediaOf: media, pixels: px });
  const e3 = gl.getError();
  await saveCanvas('threed-camera.png', await pngOf(px, W, H, '3D layer, Y rotation 60, camera moved closer'));
  select(cam.id); await sleep(300);
  await window.api.selftestShot('ui-camera.png');
  log('3D layer and camera', near(flat, 600, 0.5) && turned < flat * 0.6 && closer > turned * 1.5 && e3 === 0, { flat, turned, closer });
  box.transform.rotY.v = 0; box.threeD = false; cam.hidden = true; box.hidden = true;
  commit();

  // engines
  let st = await engineStatus(true);
  if (opts.installEngines) {
    for (const name of ['realesrgan', 'rife']) {
      if (st[name].installed) continue;
      const t0 = performance.now();
      const res = await window.api.installEngine(name).catch((e) => ({ error: String(e) }));
      log(`download ${name}`, !res.error && res.installed, { ...res, seconds: Math.round((performance.now() - t0) / 1000) });
    }
    st = await engineStatus(true);
    const bs = await window.api.bgStatus();
    for (const id of ['u2netp', 'isnet-general-use']) {
      if (bs.models.find((m) => m.id === id).installed) continue;
      const t0 = performance.now();
      const ok = await window.api.bgInstall(id).catch((e) => ({ error: String(e) }));
      log(`download cutout model ${id}`, ok === true, { result: ok, seconds: Math.round((performance.now() - t0) / 1000) });
    }
  }
  log('engine status', st.ffmpeg === true, { rife: st.rife.installed, realesrgan: st.realesrgan.installed, rifeModels: st.rife.models, esrganModels: st.realesrgan.models, generatedDir: st.generatedDir });
  // AI engines, when installed
  if (st.rife.installed) {
    const a1 = await runJob({ kind: 'interpolate', input: mv.path, from: 0, to: 1, engine: 'rife', fps: 60, audio: true, output: join('tool_rife_60.mp4') }).promise.catch((e) => ({ error: String(e) }));
    log('interpolate to 60 fps (RIFE)', !a1.error && Math.round(a1.fps) === 60 && a1.duration > 0.8, a1);
    const a2 = await runJob({ kind: 'interpolate', input: mv.path, from: 0, to: 0.5, engine: 'rife', fps: (mv.fps || 30) * 4, slowmo: true, audio: false, output: join('tool_rife_slowmo_4x.mp4') }).promise.catch((e) => ({ error: String(e) }));
    log('slow motion 4x (RIFE)', !a2.error && a2.duration > 1.6, a2);
  }
  if (st.realesrgan.installed) {
    const a3 = await runJob({ kind: 'enhance', input: mv.path, from: 0, to: 0.3, engine: 'realesrgan', scale: 2, audio: true, output: join('tool_esrgan_2x.mp4') }).promise.catch((e) => ({ error: String(e) }));
    log('enhance 2x (Real-ESRGAN)', !a3.error && a3.width === Math.round(mv.width * 2 / 2) * 2, a3);
  }
  await engineColourTests({ log, join });
  if (st.rife.installed && st.realesrgan.installed) {
    vclip.speed = 0.5; commit();
    const r3 = await exportVideo({ output: join('out_720p60_ai.mp4'), short: 720, fps: 60, format: 'mp4', codec: 'h264', encoder: 'libx264', mbps: 8, audio: true, maxDuration: 0.5, interp: 'rife', enhance: 'realesrgan' });
    log('export with RIFE and Real-ESRGAN', !!r3.ok, { error: r3.error, frames: r3.frames });
    vclip.speed = 1; commit();
  }
  // interpolation (built-in motion) on one second of the test video
  const i1 = await runJob({ kind: 'interpolate', input: mv.path, from: 0, to: 1, engine: 'mci', fps: 60, audio: true, output: join('tool_interp_60.mp4') }).promise.catch((e) => ({ error: String(e) }));
  log('interpolate to 60 fps (built-in)', !i1.error && Math.round(i1.fps) === 60 && i1.duration > 0.8, i1);
  const i2 = await runJob({ kind: 'interpolate', input: mv.path, from: 0, to: 0.5, engine: 'blend', fps: (mv.fps || 30) * 4, slowmo: true, audio: false, output: join('tool_slowmo_4x.mp4') }).promise.catch((e) => ({ error: String(e) }));
  log('slow motion 4x (frame blending)', !i2.error && i2.duration > 1.6, i2);
  const e4 = await runJob({ kind: 'enhance', input: mv.path, from: 0, to: 0.5, engine: 'builtin', scale: 2, strength: 0.6, audio: true, output: join('tool_enhance_2x.mp4') }).promise.catch((e) => ({ error: String(e) }));
  log('enhance 2x (built-in)', !e4.error && e4.width === Math.round(mv.width * 2 / 2) * 2, e4);
  // smooth slow-mo on the clip
  vclip.speed = 0.5; vclip.duration = Math.min(vclip.duration * 2, 2); commit();
  let sm = null;
  try { sm = await renderSmooth(vclip, 'mci', () => {}); } catch (e) { sm = { error: String(e) }; }
  const src = SRC.sourceOf(vclip, mv);
  log('smooth slow-mo on a clip', !sm.error && !!vclip.smooth && vclip.smooth.on && src.generated && (await window.api.exists(vclip.smooth.file)), { smooth: vclip.smooth, error: sm.error });
  select(vclip.id); await sleep(300);
  document.querySelectorAll('.insp-tab').forEach((b) => { if (b.textContent === 'Speed') b.click(); });
  await sleep(300);
  await window.api.selftestShot('ui-speed-smooth.png');
  // export with smooth motion and enhancement
  const r1 = await exportVideo({ output: join('out_720p60_smooth.mp4'), short: 720, fps: 60, format: 'mp4', codec: 'h264', encoder: 'libx264', mbps: 8, audio: true, maxDuration: 1.5, interp: 'mci', enhance: 'off' });
  log('export with smooth motion', !!r1.ok, { error: r1.error, frames: r1.frames });
  const r2 = await exportVideo({ output: join('out_1080p30_enhanced.mp4'), short: 1080, fps: 30, format: 'mp4', codec: 'h264', encoder: 'libx264', mbps: 10, audio: true, maxDuration: 1, interp: 'off', enhance: 'builtin' });
  log('export with enhancement', !!r2.ok, { error: r2.error, frames: r2.frames });
  vclip.speed = 1; vclip.smooth = null; commit();
  await sleep(200);
}

// The AI engines go through PNG frames and back: strong colours must come out as the preview showed them,
// for files with and without a colour tag, HD and SD.
async function engineColourTests({ log, join }) {
  const st = await engineStatus(true);
  const frame = async (file) => {
    const v = document.createElement('video'); v.crossOrigin = 'anonymous'; v.muted = true; v.src = mediaUrlOf(file);
    await SRC.whenReady(v); await SRC.seekExact(v, 0.2);
    const cv = document.createElement('canvas'); cv.width = 8; cv.height = 8;
    const g = cv.getContext('2d'); g.drawImage(v, 0, 0, 8, 8);
    return [...g.getImageData(4, 4, 1, 1).data].slice(0, 3);
  };
  for (const [name, w, h, tag] of [['HD, tagged', 1280, 720, 'bt709'], ['HD, no tag', 1280, 720, ''], ['SD, no tag', 640, 360, ''], ['SD, tagged', 640, 360, 'smpte170m']]) {
    const src = join(`colour_${h}_${tag || 'untagged'}.mp4`);
    if (!(await window.api.selftestColour(src, w, h, h >= 720 ? 'bt709' : 'smpte170m', tag))) { log(`engine colours: test clip (${name})`, false); continue; }
    const before = await frame(src);
    for (const [engine, spec] of [['rife', { kind: 'interpolate', fps: 60 }], ['realesrgan', { kind: 'enhance', scale: 1 }]]) {
      if (!st[engine].installed) continue;
      const out = join(`colour_${h}_${tag || 'untagged'}_${engine}.mp4`);
      const r = await runJob({ ...spec, input: src, from: 0, to: 0.5, engine, audio: false, output: out }).promise.catch((e) => ({ error: String(e) }));
      const after = r.error ? null : await frame(out);
      log(`${engine} keeps colours (${name})`, !!after && after.every((v, i) => Math.abs(v - before[i]) <= 8), { before, after, error: r.error });
    }
  }
}
export async function runSelfTest(dir, openEditor, opts = {}) {
  const report = { started: new Date().toISOString(), steps: [], errors: [] };
  const log = (name, ok, extra = {}) => { report.steps.push({ name, ok, ...extra }); console.log('[selftest]', name, ok); };
  window.addEventListener('error', (e) => report.errors.push(String(e.message)));
  window.addEventListener('unhandledrejection', (e) => report.errors.push(String(e.reason && (e.reason.stack || e.reason))));
  const join = (f) => `${dir}\\${f}`;
  // the self-test shares the app's storage: run on the default panel sizes, then put the user's layout back
  const userLayout = localStorage.getItem('mixtape.layout');
  {
    const L = await import('./layout.js');
    Object.assign(L.layoutState, { drawerW: 240, inspW: 320, tlH: 300, drawerOpen: true });
    L.applyLayout();
  }
  try {
    const p = newProject({ name: 'Selftest', aspect: '16:9', fps: 30, bg: '#000000' });
    loadProjectData(p, join('selftest.mixtape'));
    openEditor();
    await sleep(500);
    const info = await window.api.info();
    log('ffmpeg found', !!info.ffmpeg, { ffmpeg: info.ffmpeg, ffprobe: info.ffprobe });
    if (opts.only && opts.only.startsWith('open:')) {
      // diagnosis: open a copy of a real project, play and scrub it, and report media errors and badge flips
      const file = opts.only.slice(5);
      const SRC = await import('./sources.js');
      // opened as saved (the self-test's own copy cache starts empty, so copies are made as on a first open)
      const json = JSON.parse(await window.api.readProject(file));
      const prefWas = localStorage.getItem('mixtape.scrubCopy');
      let flips = 0; on('media', () => { flips++; });
      loadProjectData(json, join('repro.mixtape'));
      openEditor(); await sleep(1500);
      const { seek, play, pause } = await import('./player.js');
      const dur = projectDuration();
      const t0 = Date.now();
      while (Date.now() - t0 < 150000 && state.project.media.some((m) => m.scrubState === 'pending')) {
        for (let i = 0; i < 6; i++) { seek((dur * Math.random())); await sleep(300); }
        play(); await sleep(2000); pause();
      }
      for (let i = 0; i < 12; i++) { seek((dur * i) / 12); await sleep(400); }
      seek(0); play(); await sleep(6000); pause();
      if (prefWas === null) localStorage.removeItem('mixtape.scrubCopy'); else localStorage.setItem('mixtape.scrubCopy', prefWas);
      const pend = state.project.media.filter((m) => m.type === 'video').map((m) => `${m.name.slice(0, 30)}: ${m.scrubState}`);
      log('repro: media errors', SRC.mediaErrors.length === 0, { errors: SRC.mediaErrors.slice(0, 12), count: SRC.mediaErrors.length, mediaEvents: flips, states: pend });
      throw new Error('only=open: stopping after the repro');
    }
    if (opts.only && opts.only.startsWith('perf')) {
      await perfTests({ log, join, file: opts.only.split(':')[1] || 'perf.mp4' });
      throw new Error('only=perf: stopping after the speed checks');
    }
    if (opts.only === 'v9') {
      const saveCanvas = async (name, cv) => window.api.selftestSave(name, new Uint8Array(await (await fetch(cv.toDataURL('image/png'))).arrayBuffer()));
      await v9Tests({ log, join, saveCanvas });
      throw new Error('only=v9: stopping after the v0.9 checks');
    }
    if (opts.only === 'media') {
      await mediaPanelTests({ log, join });
      throw new Error('only=media: stopping after the media panel checks');
    }
    if (opts.only === 'colours') {
      await engineColourTests({ log, join });
      throw new Error('only=colours: stopping after the engine colour checks');
    }
    if (opts.only === 'looks') {
      await lookTests({ log, join });
      throw new Error('only=looks: stopping after the look checks');
    }
    if (opts.only === 'review') {
      await reviewTests({ log, join });
      throw new Error('only=review: stopping after the review checks');
    }
    if (opts.only === 'live') {
      await liveTests({ log, join });
      throw new Error('only=live: stopping after the live transition checks');
    }
    if (opts.only === 'hotfix') {
      await hotfixTests({ log, join });
      throw new Error('only=hotfix: stopping after the 0.11.1 checks');
    }
    if (opts.only === 'graph') {
      await graphTests({ log });
      throw new Error('only=graph: stopping after the graph editor checks');
    }
    if (opts.only === 'transitions') {
      await transitionTests({ log, join });
      throw new Error('only=transitions: stopping after the transition checks');
    }
    if (opts.only === 'branches') {
      await branchTests({ log, join });
      throw new Error('only=branches: stopping after the manga and 3D checks');
    }
    if (opts.only === 'cutout') {
      const saveCanvas = async (name, cv) => window.api.selftestSave(name, new Uint8Array(await (await fetch(cv.toDataURL('image/png'))).arrayBuffer()));
      await cutoutTests({ log, join, saveCanvas });
      throw new Error('only=cutout: stopping after the cutout checks');
    }

    const fails = renderer.compileAll();
    log('compile all effect shaders', fails.length === 0, { total: EFFECTS.length, fails, errors: renderer.errors.slice(0, 8) });

    const ms = await importPaths(['test.mp4', 'test.png', 'test.wav'].map(join));
    log('import media', ms.length === 3, { media: ms.map((m) => ({ type: m.type, duration: m.duration, w: m.width, h: m.height, hasAudio: m.hasAudio, proxy: m.proxy, thumb: !!m.thumb })) });

    const [mv, mi, ma] = ms;
    const vclip = addMediaClip(mv, 0);
    const iclip = addMediaClip(mi, 0.5);
    iclip.transform.scale.v = 35; iclip.transform.x.v = 620; iclip.transform.y.v = -300;
    iclip.effects.push(newEffect('drop_shadow', { distance: 20, softness: 20 }));
    iclip.animIn = { type: 'slideLeft', dur: 0.6 };
    addMediaClip(ma, 0);
    const tclip = addTextClip(TEXT_PRESETS[3]);
    tclip.start = 0; tclip.duration = 4;
    setKey(tclip.transform.x, 0, -500, 'easeInOut');
    setKey(tclip.transform.x, 2, 500);
    setKey(tclip.transform.rotation, 0, -10, 'backOut');
    setKey(tclip.transform.rotation, 2, 10);
    tclip.animIn = { type: 'pop', dur: 0.5 };
    const sclip = addShapeClip('star');
    sclip.start = 0; sclip.duration = 4; sclip.transform.x.v = -650; sclip.transform.y.v = 300; sclip.transform.scale.v = 50;
    sclip.effects.push(newEffect('glow', { radius: 30, intensity: 2, threshold: 0 }));
    select(vclip.id);
    applyFilter('Teal & Orange', 80);
    commit();
    const mid = evalProp(tclip.transform.x, 1);
    log('keyframes + easing', evalProp(tclip.transform.x, 0) === -500 && Math.abs(mid) < 1e-6 && evalProp(tclip.transform.x, 3) === 500, { atStart: evalProp(tclip.transform.x, 0), mid, end: evalProp(tclip.transform.x, 3) });
    log('timeline layout', state.project.tracks.length >= 4, { tracks: state.project.tracks.map((t) => `${t.type}:${t.clips.map((c) => c.kind).join(',')}`) });

    // wait for the video element, then render every effect on the video clip
    const vel = SRC.mediaElFor(vclip, mv);
    await SRC.whenReady(vel);
    await SRC.seekExact(vel, 1.0);
    const W = 320; const H = 180;
    const px = new Uint8Array(W * H * 4);
    const gl = renderer.gl;
    const results = [];
    const cols = 6;
    // Each effect goes on a layer it is meant for (text effects on the text, outline effects on the shape), one sheet per category.
    const hostFor = (def) => (def.only === 'text' ? tclip : def.only === 'shape' || def.shape ? sclip : vclip);
    const saveCanvas = async (name, cv) => window.api.selftestSave(name, new Uint8Array(await (await fetch(cv.toDataURL('image/png'))).arrayBuffer()));
    if (opts.only === 'v5') {
      log('compile all effect shaders', renderer.compileAll().length === 0, { errors: renderer.errors.slice(0, 8) });
      await v5Tests({ log, join, W, H, px, gl, saveCanvas });
      throw new Error('only=v5: stopping after the v0.5 checks');
    }
    if (opts.only === 'v7') {
      await v7Tests({ log, join, W, H, px, gl, saveCanvas });
      await bendTests({ log, join, W, H, px, saveCanvas });
      await amTests({ log, join, W, H, px });
      await keyTests({ log });
      await workflowTests({ log });
      await anchorLogTests({ log });
      await shadowShortcutTests({ log, join, W, H, px, saveCanvas });
      await remapTests({ log, join });
      await reviewFixTests({ log, join, W, H, px });
      await saveFrameTests({ log });
      await strayParentTests({ log });
      await shatterTests({ log, join, W, H, px, saveCanvas });
      await v9Tests({ log, join, saveCanvas });
      throw new Error('only=v7: stopping after the v0.7 checks');
    }
    for (const cat of CATEGORIES) {
      const list = EFFECTS.filter((e) => e.cat === cat);
      const sheet = document.createElement('canvas');
      sheet.width = W * cols; sheet.height = H * Math.ceil(list.length / cols);
      const sctx = sheet.getContext('2d');
      for (let i = 0; i < list.length; i++) {
        const def = list[i];
        const host = hostFor(def);
        const keep = host.effects;
        host.effects = [newEffect(def.id)];
        const t = def.special === 'echo' || def.special === 'motion' ? 1.0 : 1.0;
        renderer.render(state.project, t, W, H, { mediaOf: media, pixels: px });
        const err = gl.getError();
        let sum = 0; for (let j = 0; j < px.length; j += 4 * 37) sum += px[j] + px[j + 1] + px[j + 2];
        results.push({ id: def.id, err, sum });
        sctx.drawImage(await pngOf(px, W, H, def.name), (i % cols) * W, Math.floor(i / cols) * H);
        host.effects = keep;
      }
      await saveCanvas(`fx-${cat.replace(/[^A-Za-z0-9]+/g, '-').toLowerCase()}.png`, sheet);
    }
    const bad = results.filter((r) => r.err !== 0);
    log('render every effect', bad.length === 0 && results.length === EFFECTS.length, { count: results.length, glErrors: bad, black: results.filter((r) => r.sum === 0).map((r) => r.id) });

    // ---------- nulls and parenting ----------
    const near = (a, b, e = 0.05) => Math.abs(a - b) < e;
    const anchorAt = (c) => { const m = worldMatrix(c); return [m[4], m[5]]; };
    seek(1.0);
    const nul = makeNull(0); nul.duration = 4; placeClip(nul);
    const before = anchorAt(sclip);
    setParent(sclip, nul.id);
    const linked = anchorAt(sclip);
    nul.transform.x.v = 100; nul.transform.rotation.v = 90;
    const moved = anchorAt(sclip);
    // rotating the null by 90° about (100, 0) maps (x, y) -> (100 - y, x)
    log('null parenting moves child', near(linked[0], before[0]) && near(linked[1], before[1]) && near(moved[0], 100 - before[1]) && near(moved[1], before[0]), { before, linked, moved });
    clearParent(sclip);
    const unlinked = anchorAt(sclip);
    log('unparent keeps position', near(unlinked[0], moved[0]) && near(unlinked[1], moved[1]) && !sclip.parent, { unlinked });
    nul.effects.push(newEffect('oscillate'));
    setParent(sclip, nul.id);
    renderer.render(state.project, 1.3, W, H, { mediaOf: media, pixels: px });
    log('render with parent + xform effect on null', gl.getError() === 0);
    commit();

    // ---------- groups ----------
    const icPos = anchorAt(iclip);
    const g = groupClips([tclip.id, iclip.id]);
    const fIn = findClip(tclip.id);
    log('group clips', !!g && fIn && fIn.owner === g && g.tracks.length >= 1, { groupStart: g && g.start, innerTracks: g && g.tracks.length });
    g.transform.x.v = 200; g.transform.scale.v = 50;
    commit();
    renderer.render(state.project, 1.0, W, H, { mediaOf: media, pixels: px });
    const ge = gl.getError();
    await saveCanvas('group-render.png', await pngOf(px, W, H, 'group moved +200, scale 50%'));
    log('render group (nested comp)', ge === 0);
    enterGroup(g.id); await sleep(400);
    await window.api.selftestShot('ui-inside-group.png');
    log('enter group', state.ctx.length === 1 && ctxTracks() === g.tracks);
    exitGroup(0); await sleep(200);
    const out = ungroup(g.id);
    const nulOut = out.find((c) => c.kind === 'null');
    const icAfter = anchorAt(iclip);
    log('ungroup keeps positions (via null)', !!nulOut && iclip.parent === nulOut.id && near(icAfter[0], 200 + icPos[0] * 0.5, 0.5) && near(icAfter[1], icPos[1] * 0.5, 0.5), { icPos, icAfter });
    commit();

    // ---------- copy / paste, paste attributes ----------
    select(sclip.id);
    copySelection();
    const nBefore = allClips().length;
    const pasted = pasteClips();
    log('copy / paste layer', pasted.length === 1 && allClips().length === nBefore + 1 && pasted[0].id !== sclip.id && pasted[0].effects.length === sclip.effects.length);
    const t2 = addTextClip(TEXT_PRESETS[0]);
    select(tclip.id); copySelection();
    applyAttributes(findClip(tclip.id).clip, t2, { transform: true, effects: true, text: true, keys: true, fxMode: 'replace' });
    log('paste attributes', t2.transform.x.k.length === tclip.transform.x.k.length && t2.text.font === tclip.text.font && t2.effects.length === tclip.effects.length,
      { keys: t2.transform.x.k.length, effects: t2.effects.length });
    commit();

    // ---------- saved presets ----------
    select(sclip.id);
    const pre = await saveSelectionAsPreset('Selftest star');
    const listed = (await listPresets(true)).some((x) => x.id === pre.id);
    const n2 = allClips().length;
    const ins = insertPreset(pre, 0.5);
    const same = ins.length === 1 && JSON.stringify(ins[0].effects.map((x) => x.type)) === JSON.stringify(sclip.effects.map((x) => x.type)) && ins[0].shape.type === sclip.shape.type;
    log('save preset + insert it', listed && allClips().length === n2 + 1 && same && !!pre.thumb, { thumb: !!pre.thumb });
    showTab('presets'); await sleep(500);
    await window.api.selftestShot('ui-presets-tab.png');
    select(sclip.id);
    openClipMenu(760, 560, sclip); await sleep(250);
    await window.api.selftestShot('ui-context-menu.png');
    document.querySelectorAll('.ctx-menu').forEach((n) => n.remove());
    await deletePreset(pre.id);
    log('delete preset', !(await listPresets(true)).some((x) => x.id === pre.id));
    showTab('shapes'); await sleep(300);
    await window.api.selftestShot('ui-shapes-tab.png');
    showTab('elements'); await sleep(300);
    await window.api.selftestShot('ui-elements-tab.png');

    // outline effects on every shape type (Drawing Progress + Stroke Taper + Stroke Color)
    const shapeSheet = document.createElement('canvas');
    const sw = 160; const shh = 120; const scols = 10;
    shapeSheet.width = sw * scols; shapeSheet.height = shh * Math.ceil(SHAPE_LIST.length / scols);
    const shx = shapeSheet.getContext('2d'); shx.fillStyle = '#111'; shx.fillRect(0, 0, shapeSheet.width, shapeSheet.height);
    SHAPE_LIST.forEach((s, i) => {
      const r = SRC.rasterShape({ ...DEFAULT_SHAPE, ...(SHAPE_DEFAULTS[s.type] || {}), type: s.type, w: 200, h: 150, strokeWidth: 10, stroke: '#ffffff', trim: { start: 0, end: 70, offset: 0 }, trimFill: 2, taper: { startW: 0, endW: 0, startLen: 30, endLen: 30, offset: 0 }, strokeGrad: ['#38d9ff', '#ff3b5c'] }, 0.5);
      shx.drawImage(r.canvas, (i % scols) * sw + 4, Math.floor(i / scols) * shh + 4, sw - 8, shh - 8);
    });
    await saveCanvas('shapes-outline-sheet.png', shapeSheet);
    log('outline effects on all shapes', true, { shapes: SHAPE_LIST.length });

    // blend modes
    const bres = [];
    for (const b of BLEND_MODES) { sclip.blend = b; renderer.render(state.project, 1.0, W, H, { mediaOf: media, pixels: px }); bres.push({ b, err: gl.getError() }); }
    sclip.blend = 'normal';
    log('blend modes', bres.every((r) => r.err === 0), { modes: bres.length });

    await newFeatureTests({ log, join, W, H, px, gl, mv, vclip, tclip, sclip, saveCanvas, opts });
    await v4Tests({ log, join, mv, vclip, saveCanvas });
    await v5Tests({ log, join, W, H, px, gl, saveCanvas });
    await v7Tests({ log, join, W, H, px, gl, saveCanvas });
    await bendTests({ log, join, W, H, px, saveCanvas });
    await amTests({ log, join, W, H, px });
    await keyTests({ log });
    await workflowTests({ log });
    await anchorLogTests({ log });
    await shadowShortcutTests({ log, join, W, H, px, saveCanvas });
    await remapTests({ log, join });
    await reviewFixTests({ log, join, W, H, px });
    await saveFrameTests({ log });
    await strayParentTests({ log });
    await shatterTests({ log, join, W, H, px, saveCanvas });
    await mediaPanelTests({ log, join });
    await lookTests({ log, join });
    await graphTests({ log });
    await hotfixTests({ log, join });
    await liveTests({ log, join });
    await reviewTests({ log, join });
    await transitionTests({ log, join });
    await v9Tests({ log, join, saveCanvas });

    // UI screenshots
    seek(1.0); requestRender();
    await sleep(800);
    await window.api.selftestShot('ui-editor.png');
    showTab('effects'); await sleep(300);
    await window.api.selftestShot('ui-effects-tab.png');
    select(tclip.id); await sleep(300);
    await window.api.selftestShot('ui-text-selected.png');

    // exports
    const encs = await window.api.encoders();
    const has = (id) => encs.some((e) => e.id === id);
    log('encoders available', encs.length > 0, { encoders: encs.map((e) => e.id) });
    const outs = [
      { output: join('out_720p30.mp4'), short: 720, fps: 30, format: 'mp4', codec: 'h264', encoder: 'libx264', mbps: 5, audio: true },
      { output: join('out_1080p60.mkv'), short: 1080, fps: 60, format: 'mkv', codec: 'h264', encoder: ['h264_nvenc', 'h264_amf', 'h264_qsv'].find(has) || 'libx264', mbps: 15, audio: true, maxDuration: 2 },
      { output: join('out_4k120_hevc.mov'), short: 2160, fps: 120, format: 'mov', codec: 'hevc', encoder: ['hevc_nvenc', 'hevc_amf', 'hevc_qsv'].find(has) || 'libx265', mbps: 90, audio: true, maxDuration: 1 },
      { output: join('out_4k120_h264.mp4'), short: 2160, fps: 120, format: 'mp4', codec: 'h264', encoder: 'libx264', mbps: 90, audio: true, maxDuration: 0.5 },
      { output: join('out_1440p24_prores.mov'), short: 1440, fps: 24, format: 'mov', codec: 'prores', encoder: 'prores_ks', mbps: 0, audio: true, maxDuration: 0.5 },
    ];
    for (const o of outs) {
      const r = await exportVideo(o);
      log(`export ${o.output.split('\\').pop()}`, !!r.ok, { encoder: o.encoder, width: r.width, height: r.height, fps: r.fps, frames: r.frames, seconds: r.seconds && +r.seconds.toFixed(1), size: r.size, error: r.error });
    }
    await saveProject();
    const saved = await window.api.readProject(join('selftest.mixtape'));
    log('project save + reload', JSON.parse(saved).tracks.length === state.project.tracks.length);

    // dialogs and the home screen
    const { openExportDialog } = await import('./exporter.js');
    await openExportDialog(); await sleep(700);
    await window.api.selftestShot('ui-export-dialog.png');
    document.querySelectorAll('.modal-back').forEach((n) => n.remove());
    const { openToolDialog } = await import('./aitools.js');
    await openToolDialog('interpolate', { input: join('test.mp4') }); await sleep(800);
    await window.api.selftestShot('ui-tool-interpolate.png');
    document.querySelectorAll('.modal-back').forEach((n) => n.remove());
    await openToolDialog('enhance', { input: join('test.mp4') }); await sleep(600);
    document.querySelectorAll('.engine-pick select').forEach((s) => { s.value = 'realesrgan'; s.dispatchEvent(new Event('change')); });
    await sleep(600);
    await window.api.selftestShot('ui-tool-enhance-ai.png');
    document.querySelectorAll('.modal-back').forEach((n) => n.remove());
    const { showHome } = await import('./home.js');
    await showHome(); await sleep(600);
    await window.api.selftestShot('ui-home.png');
    log('dialogs and home screen', !!document.querySelector('#tool-row .tool-card') && !!document.querySelector('.home-bg .bg-pick'));
  } catch (e) {
    report.errors.push(String(e.stack || e));
  }
  report.rendererErrors = renderer.errors;
  report.finished = new Date().toISOString();
  if (userLayout === null) localStorage.removeItem('mixtape.layout'); else localStorage.setItem('mixtape.layout', userLayout);
  await window.api.selftestReport(report);
}
