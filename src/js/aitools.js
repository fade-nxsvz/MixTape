// Frame interpolation ("smooth motion") and enhancement, on the screen side:
// engine pickers with download buttons, the job runner, smooth slow-mo for clips,
// footage preparation for exports, and the stand-alone tool dialogs.
import { state, media, walkTimed, commit } from './state.js';
import { el, icon, toast, uid, fmtShort, clamp } from './util.js';
import { smoothCovers } from './sources.js';
import { srcRange, slowestRate } from './keyframes.js';

export const INTERP_ENGINES = [['mci', 'Built-in motion (ffmpeg)'], ['blend', 'Frame blending (fast)'], ['rife', 'RIFE AI (GPU)']];
export const ENHANCE_ENGINES = [['builtin', 'Clean & sharpen (ffmpeg)'], ['realesrgan', 'Real-ESRGAN AI (GPU)']];
const AI = { rife: 'rife', realesrgan: 'realesrgan' };
const prefs = JSON.parse(localStorage.getItem('mixtape.tools') || '{}');
export const toolPrefs = prefs;
export const saveToolPrefs = () => localStorage.setItem('mixtape.tools', JSON.stringify(prefs));

let statusCache = null;
export async function engineStatus(force = false) {
  if (!statusCache || force) statusCache = await window.api.engineStatus();
  return statusCache;
}

// ---------- jobs ----------
const listeners = new Map();
let wired = false;
function wire() {
  if (wired) return; wired = true;
  window.api.onToolProgress((id, p) => { const f = listeners.get(id); if (f) f(p); });
}
// Run one interpolate / enhance job. Returns { promise, cancel }.
export function runJob(spec, onProgress = () => {}) {
  wire();
  const id = uid('job');
  listeners.set(id, onProgress);
  const promise = window.api.runTool(id, spec).finally(() => listeners.delete(id));
  return { id, promise, cancel: () => window.api.cancelTool(id) };
}
// Reuse a finished result with the same settings if it is still on disk.
export async function runOrReuse(spec, onProgress) {
  const plan = await window.api.plannedTool(spec);
  if (plan && plan.exists && !spec.output) {
    const info = await window.api.probe(plan.output);
    if (info && info.hasVideo) return { output: plan.output, from: Math.max(0, spec.from || 0), to: spec.to ?? plan.info.duration, fps: info.fps, width: info.width, height: info.height, duration: info.duration, reused: true };
  }
  const j = runJob(spec, onProgress);
  currentJob = j;
  try { return await j.promise; } finally { if (currentJob === j) currentJob = null; }
}
let currentJob = null;
export function cancelCurrentJob() { if (currentJob) currentJob.cancel(); }

// ---------- engine picker ----------
// A select of engines; AI engines that are not installed show Download / Locate buttons.
export function enginePicker(kind, value, onChange) {
  const list = kind === 'interpolate' ? INTERP_ENGINES : ENHANCE_ENGINES;
  const sel = el('select', {}, ...list.map(([v, l]) => el('option', { value: v }, l)));
  sel.value = value;
  const status = el('div', { class: 'engine-status muted small' });
  const wrap = el('div', { class: 'engine-pick' }, sel, status);
  let drawSeq = 0;
  const draw = async () => {
    const my = ++drawSeq; // only the latest call writes, so overlapping redraws don't double up
    status.innerHTML = '';
    const v = sel.value;
    if (v === 'off') return;
    if (!AI[v]) { status.textContent = kind === 'interpolate' ? (v === 'blend' ? 'Mixes neighbouring frames. Fast, softer motion.' : 'Motion-compensated, runs on the CPU. Good for most footage.') : 'Denoise, upscale (Lanczos) and contrast-adaptive sharpening.'; return; }
    const st = (await engineStatus())[v];
    if (st.installed) {
      const gp = await gpuPicker();
      if (my !== drawSeq) return;
      status.innerHTML = '';
      status.append(icon('check', 13), ` Installed${st.models.length ? ` · ${st.models.length} models` : ''}. Runs on your graphics card (Vulkan: NVIDIA, AMD or Intel).`);
      if (gp) status.append(gp);
      return;
    }
    if (my !== drawSeq) return;
    const bar = el('div');
    const prog = el('div', { class: 'progress hidden', style: { marginTop: '6px' } }, bar);
    const msg = el('span', {}, `Not installed. Download ${st.sizeMB} MB from GitHub (${v === 'rife' ? 'nihui/rife-ncnn-vulkan' : 'xinntao/Real-ESRGAN'}), or locate an existing copy.`);
    const dl = el('button', { class: 'btn small accent' }, 'Download');
    const loc = el('button', { class: 'btn small' }, 'Locate…');
    dl.onclick = async () => {
      dl.disabled = true; loc.disabled = true; prog.classList.remove('hidden');
      const off = window.api.onEngineProgress((name, p) => { if (name !== v) return; bar.style.width = `${(p.pct * 100).toFixed(1)}%`; msg.textContent = p.phase === 'Downloading' ? `Downloading ${(p.got / 1048576).toFixed(0)} / ${(p.total / 1048576).toFixed(0)} MB…` : `${p.phase}…`; });
      try { await window.api.installEngine(v); toast(`${st.label} installed`, 'ok'); await engineStatus(true); }
      catch (e) { toast(`Download failed: ${e.message || e}`, 'error', 7000); }
      finally { off(); draw(); }
    };
    loc.onclick = async () => { await window.api.locateEngine(v); await engineStatus(true); draw(); };
    status.append(msg, el('div', { class: 'field-row', style: { marginTop: '6px', marginBottom: 0 } }, dl, loc), prog);
  };
  sel.addEventListener('change', () => { onChange(sel.value); draw(); });
  draw();
  wrap.select = sel;
  return wrap;
}
// Which graphics card the AI engines use, shown only when there is more than one (laptops with an
// NVIDIA or AMD card next to the built-in graphics, for example). Auto lets the engine pick the discrete card.
let gpuList = null;
async function gpuPicker() {
  if (!gpuList) gpuList = await window.api.engineGpus().catch(() => []);
  if (gpuList.length < 2) return null;
  const cur = (await engineStatus()).gpu ?? 'auto';
  const s = el('select', {}, el('option', { value: 'auto' }, 'Auto (fastest card)'), ...gpuList.map((g) => el('option', { value: String(g.id) }, `${g.id}: ${g.name}`)));
  s.value = String(cur);
  s.addEventListener('change', async () => { await window.api.setEngineGpu(s.value === 'auto' ? 'auto' : Number(s.value)); await engineStatus(true); });
  return el('div', { class: 'gpu-pick' }, el('span', {}, 'Graphics card'), s);
}

export async function engineReady(engine) {
  if (!AI[engine]) return true;
  const st = (await engineStatus())[engine];
  return !!(st && st.installed);
}

// ---------- smooth slow-mo on a clip ----------
// Frames per second of source time needed so the clip shows a new frame every project frame.
export function smoothTarget(clip, m, outFps = state.project.fps) {
  const src = m.fps || 30;
  return Math.round(clamp(Math.max(outFps / slowestRate(clip), src * 2), src, src * 16) * 1000) / 1000;
}
export function smoothState(clip) {
  const m = media(clip.mediaId);
  const s = clip.smooth;
  if (!m) return { ok: false, text: 'Missing media' };
  if (!s || !s.on) return { ok: false, text: 'Off' };
  if (!s.file) return { ok: false, text: 'Not rendered yet' };
  if (!smoothCovers(s, clip)) return { ok: false, text: 'The clip was trimmed past the rendered part: render again.' };
  const need = smoothTarget(clip, m);
  const sp = slowestRate(clip); const src = m.fps || 30;
  const base = `From ${fpsTxt(src)} to ${fpsTxt(src * sp)} (${sp < 1 ? 'slowed' : 'speed'} ${speedTxt(sp)}), interpolated to ${fpsTxt(Math.min(s.fps * sp, state.project.fps))} on screen with ${ENGINE_NAME[s.engine] || s.engine}`;
  if (s.fps < need * 0.97) return { ok: true, text: `${base}. This speed needs ${Math.round(need)} source fps for ${fpsTxt(state.project.fps)}: render again for full smoothness.` };
  return { ok: true, text: `${base}.` };
}
export async function renderSmooth(clip, engine, onProgress) {
  const m = media(clip.mediaId);
  if (!m || clip.kind !== 'video') throw new Error('Smooth slow-mo works on video clips');
  if (!(await engineReady(engine))) throw new Error('That engine is not installed yet');
  const [r0, r1] = srcRange(clip);
  const a = Math.max(0, r0 - 0.3); const b = Math.min(m.duration, r1 + 0.3);
  const fps = smoothTarget(clip, m);
  const r = await runOrReuse({ kind: 'interpolate', input: m.path, from: a, to: b, engine, fps, audio: true }, onProgress);
  clip.smooth = { on: true, engine, file: r.output, from: a, to: b, fps };
  commit();
  return r;
}

// ---------- export: prepare footage ----------
// For every visible video clip: enhance it (if asked), then interpolate it when its frame rate
// at its speed is below the export frame rate. Returns Map clipId -> { file, from, to }.
const ENGINE_NAME = { mci: 'built-in motion', blend: 'frame blending', rife: 'RIFE AI', builtin: 'built-in clean & sharpen', realesrgan: 'Real-ESRGAN AI' };
const fpsTxt = (f) => `${Math.round(f * 100) / 100} fps`;
const speedTxt = (s) => `${Math.round(s * 1000) / 1000}x`;
const even2 = (n) => Math.max(2, Math.round(n / 2) * 2);

// What export will do to each visible video clip, without doing it. One entry per clip:
// { c, m, from, to, interp: { fps, text } | null, enhance: { scale, w, h, text } | null, notes: [text], smooth: bool }
export function planExportFootage(o) {
  const P = state.project;
  const plan = [];
  const exportScale = o.short / Math.min(P.width, P.height);
  const own = new Set(); walkTimed((c) => { if (!c.srcOf) own.add(c.id); });
  const run = new Map(); walkTimed((c) => { if (c.srcOf && c.run) { const r = run.get(c.srcOf) || [0, 0]; run.set(c.srcOf, [Math.max(r[0], c.run[0]), Math.max(r[1], c.run[1])]); } }); // footage past the trim that a transition plays
  walkTimed((c, info) => {
    if (own.has(c.srcOf)) return; // a transition's live copy uses its original's version
    if (c.kind !== 'video' || info.hidden || info.to <= info.from) return;
    const m = media(c.mediaId);
    if (!m) return;
    const speed = slowestRate(c, 3 / (P.fps || 30)); // slowest stretch of 3 frames, not the instant a key stops on
    const src = m.fps || 30;
    const [u0, u1] = run.get(c.id) || [0, 0]; const sr = srcRange(c); const r0 = sr[0] - u0 * (c.speed || 1); const r1 = sr[1] + u1 * (c.speed || 1);
    const e = { c, m, from: Math.max(0, r0 - 0.2), to: Math.min(m.duration, r1 + 0.2), interp: null, enhance: null, notes: [], smooth: false };
    // enhancement
    if (o.enhance && o.enhance !== 'off') {
      const sc = Math.max(...[c.transform.scale, c.transform.scaleX, c.transform.scaleY].map((p) => Math.max(Math.abs(p.v), ...(p.k || []).map((k) => Math.abs(k.v)))).map((v) => v / 100));
      const ratio = (c.fit || 1) * Math.sqrt(sc) * exportScale;
      let k = ratio > 1.05 ? Math.min(4, Math.ceil(ratio)) : 1;
      if (o.enhance === 'realesrgan') k = Math.max(2, k);
      const w = even2(m.width * k); const h = even2(m.height * k);
      const shown = `${even2(m.width * ratio)}×${even2(m.height * ratio)}`;
      e.enhance = { scale: k, w, h, text: k > 1
        ? `From ${m.width}×${m.height} to ${w}×${h} (upscaled ${k}x, ${ENGINE_NAME[o.enhance]}); it fills about ${shown} of the export`
        : `${m.width}×${m.height} kept, cleaned and sharpened (${ENGINE_NAME[o.enhance]}); it already covers the ${shown} it fills` };
    }
    // interpolation
    const need = o.fps / speed; // source frames per second needed for one new frame per export frame
    const shows = src * speed; // frames per second the clip shows on screen
    const slowTxt = Math.abs(speed - 1) > 1e-3 ? `From ${fpsTxt(src)} to ${fpsTxt(shows)} (${speed < 1 ? 'slowed' : 'sped up'} ${speedTxt(speed)})` : `From ${fpsTxt(src)}`;
    const smoothOk = c.smooth && c.smooth.on && smoothCovers(c.smooth, c) && c.smooth.fps >= need * 0.97;
    if (src >= need * 0.97) e.notes.push(`${slowTxt}: already ${fpsTxt(shows)} or more on screen, so no frames are added for ${fpsTxt(o.fps)}`);
    else if (o.interp && o.interp !== 'off' && !(smoothOk && !e.enhance)) {
      const fps = Math.round(clamp(need, src, src * 16) * 1000) / 1000;
      const reach = Math.round(fps * speed * 100) / 100;
      e.interp = { fps, text: Math.abs(speed - 1) > 1e-3
        ? `${slowTxt}, interpolating to ${fpsTxt(reach)} (${ENGINE_NAME[o.interp]})`
        : `From ${fpsTxt(src)} to ${fpsTxt(reach)} (interpolation, ${ENGINE_NAME[o.interp]})` };
      if (reach < o.fps * 0.97) e.notes.push(`Capped at 16x the source frame rate, so it reaches ${fpsTxt(reach)}, not ${fpsTxt(o.fps)}`);
    } else if (smoothOk) { e.smooth = true; e.notes.push(`${slowTxt}: uses its Smooth slow-mo version (${fpsTxt(c.smooth.fps * speed)} on screen)`); }
    else e.notes.push(`${slowTxt}: plays at ${fpsTxt(shows)} in a ${fpsTxt(o.fps)} export. Turn on Smooth motion to fill in frames.`);
    plan.push(e);
  });
  return plan;
}

// Runs the plan. Returns { map: Map clipId -> { file, from, to }, done: [ { name, lines: [text] } ] }.
export async function prepareExportFootage(o, onStatus, plan = planExportFootage(o)) {
  const map = new Map();
  const done = [];
  const work = plan.filter((e) => e.interp || e.enhance);
  for (let i = 0; i < work.length; i++) {
    const e = work[i];
    const { c, m, from, to } = e;
    const tag = `Clip ${i + 1} of ${work.length} (${c.name})`;
    const lines = [];
    let input = m.path;
    let enhanced = null;
    if (e.enhance) {
      onStatus(`${tag}: ${e.enhance.text}`, 0);
      enhanced = await runOrReuse({ kind: 'enhance', input, from, to, engine: o.enhance, scale: e.enhance.scale, strength: o.strength ?? 0.5, audio: false },
        (p) => onStatus(`${tag}: ${p.phase} · ${e.enhance.text}`, p.pct));
      input = enhanced.output;
      lines.push(`${e.enhance.text}${enhanced.width ? ` · result ${enhanced.width}×${enhanced.height}` : ''}`);
    }
    if (e.interp) {
      onStatus(`${tag}: ${e.interp.text}`, 0);
      const spec = enhanced ? { kind: 'interpolate', input, engine: o.interp, fps: e.interp.fps, audio: false } : { kind: 'interpolate', input, from, to, engine: o.interp, fps: e.interp.fps, audio: false };
      const r = await runOrReuse(spec, (p) => onStatus(`${tag}: ${p.phase} · ${e.interp.text}`, p.pct));
      map.set(c.id, { file: r.output, from, to });
      lines.push(`${e.interp.text}${r.fps ? ` · result ${fpsTxt(r.fps)} source` : ''}`);
    } else map.set(c.id, { file: enhanced.output, from, to });
    done.push({ name: c.name, lines });
  }
  return { map, done };
}

// The plan as a list of lines for the export dialog.
export function planLines(plan) {
  return plan.map((e) => ({ name: e.c.name, lines: [...(e.enhance ? [e.enhance.text] : []), ...(e.interp ? [e.interp.text] : []), ...e.notes], active: !!(e.interp || e.enhance) }));
}

// ---------- stand-alone tools (home screen and media library) ----------
// kind: 'interpolate' | 'enhance'. opts.input preselects a file; opts.onDone(result) runs after success.
export async function openToolDialog(kind, opts = {}) {
  const isI = kind === 'interpolate';
  const o = {
    input: opts.input || null, info: null,
    engine: (isI ? prefs.iEngine : prefs.eEngine) || (isI ? 'mci' : 'builtin'),
    fps: prefs.iFps || 60, slowmo: false, slowFactor: 4, scale: prefs.eScale || 2, strength: prefs.eStrength ?? 0.5, audio: true, output: '',
  };
  const body = el('div', { class: 'modal-body' });
  const foot = el('div', { class: 'modal-foot' });
  const modal = el('div', { class: 'modal' }, el('div', { class: 'modal-head' }, el('span', { style: { display: 'flex', alignItems: 'center', gap: '8px' } }, icon(isI ? 'wave' : 'sparkle', 16), isI ? 'Interpolate a video' : 'Enhance a video'), el('button', { class: 'icon-btn', onclick: () => close() }, icon('x', 16))), body, foot);
  const back = el('div', { class: 'modal-back' }, modal);
  document.getElementById('modal-root').appendChild(back);
  let busy = false;
  const close = () => { if (!busy) back.remove(); };

  const fileLabel = el('div', { class: 'tool-file' });
  const outIn = el('input', { type: 'text' });
  outIn.addEventListener('keydown', (e) => e.stopPropagation());
  const summary = el('div', { class: 'summary' });
  const chip = (label, active, fn) => el('button', { class: `chip ${active ? 'active' : ''}`, onclick: () => { fn(); draw(); } }, label);
  const opts1 = el('div');

  const specOf = () => {
    const s = { kind, input: o.input, engine: o.engine, audio: o.audio };
    if (isI) { const src = (o.info && o.info.fps) || 30; Object.assign(s, o.slowmo ? { fps: src * o.slowFactor, slowmo: true } : { fps: o.fps }); }
    else Object.assign(s, { scale: o.scale, strength: o.strength });
    return s;
  };
  const suggest = async () => {
    if (!o.input) return;
    const plan = await window.api.plannedTool(specOf());
    if (plan) outIn.value = plan.output;
  };
  const pick = async () => {
    const p = await window.api.pickVideo();
    if (!p) return;
    o.input = p; o.info = await window.api.probe(p);
    if (!o.info || !o.info.hasVideo) { toast('That file has no video stream', 'error'); o.input = null; o.info = null; }
    draw(); suggest();
  };
  function draw() {
    const inf = o.info;
    fileLabel.innerHTML = '';
    fileLabel.append(
      el('div', { class: 'tool-name' }, o.input ? o.input.split(/[\\/]/).pop() : 'No video chosen'),
      el('div', { class: 'muted small' }, inf ? `${inf.width}×${inf.height} · ${(inf.fps || 0).toFixed(2)} fps · ${fmtShort(inf.duration)}${inf.hasAudio ? ' · audio' : ''}` : 'Pick a file to start.'),
    );
    opts1.innerHTML = '';
    if (isI) {
      opts1.append(el('div', { class: 'form-grid' },
        el('label', {}, 'Result'), el('div', { class: 'chips' }, chip('Higher frame rate', !o.slowmo, () => { o.slowmo = false; }), chip('Slow motion', o.slowmo, () => { o.slowmo = true; })),
        ...(o.slowmo
          ? [el('label', {}, 'Slow down'), el('div', { class: 'chips' }, ...[2, 4, 8, 16].map((f) => chip(`${f}×`, o.slowFactor === f, () => { o.slowFactor = f; })))]
          : [el('label', {}, 'Frame rate'), el('div', { class: 'chips' }, ...[48, 60, 90, 120, 144, 240].map((f) => chip(`${f}`, o.fps === f, () => { o.fps = f; })))]),
      ));
    } else {
      const scales = o.engine === 'realesrgan' ? [2, 3, 4] : [1, 2, 3, 4];
      if (!scales.includes(o.scale)) o.scale = 2;
      const st = el('input', { type: 'range', min: 0, max: 1, step: 0.05, value: o.strength });
      st.addEventListener('input', () => { o.strength = Number(st.value); });
      opts1.append(el('div', { class: 'form-grid' },
        el('label', {}, 'Upscale'), el('div', { class: 'chips' }, ...scales.map((s) => chip(s === 1 ? 'Same size' : `${s}×`, o.scale === s, () => { o.scale = s; }))),
        ...(o.engine === 'builtin' ? [el('label', {}, 'Strength'), st] : []),
      ));
    }
    if (inf) {
      const outW = isI ? inf.width : Math.round(inf.width * o.scale); const outH = isI ? inf.height : Math.round(inf.height * o.scale);
      summary.innerHTML = isI
        ? (o.slowmo ? `Output ${inf.width}×${inf.height} at ${(inf.fps || 30).toFixed(2)} fps, <b>${o.slowFactor}× slower</b> (${fmtShort(inf.duration * o.slowFactor)} long). Slow motion has no audio.` : `Output ${inf.width}×${inf.height} at <b>${o.fps} fps</b> (${(o.fps / (inf.fps || 30)).toFixed(1)}× the frames).`)
        : `Output <b>${outW}×${outH}</b> at ${(inf.fps || 30).toFixed(2)} fps.`;
      if (o.engine === 'rife' || o.engine === 'realesrgan') summary.innerHTML += '<br><span class="muted">AI engines write every frame to a temporary folder as PNG first. Long or 4K videos need a lot of free disk space.</span>';
    } else summary.textContent = '';
  }

  const picker = enginePicker(kind, o.engine, (v) => { o.engine = v; draw(); suggest(); });
  const audioCb = el('input', { type: 'checkbox', checked: o.audio });
  audioCb.addEventListener('change', () => { o.audio = audioCb.checked; suggest(); });
  body.append(
    el('div', { class: 'field-row' }, el('button', { class: 'btn', onclick: pick }, icon('folder', 15), 'Choose video…'), fileLabel),
    el('div', { class: 'form-grid', style: { marginBottom: '10px' } }, el('label', {}, 'Engine'), picker),
    opts1,
    el('div', { class: 'form-grid', style: { marginTop: '10px' } },
      el('label', {}, 'Audio'), el('label', { class: 'inline' }, audioCb, 'Keep the audio'),
      el('label', {}, 'Save to'), el('div', { class: 'path' }, outIn, el('button', { class: 'btn', onclick: async () => { const p = await window.api.pickOutput(outIn.value); if (p) outIn.value = p; } }, 'Browse…'))),
    summary,
  );
  const startBtn = el('button', { class: 'btn accent' }, icon(isI ? 'wave' : 'sparkle', 15), isI ? 'Interpolate' : 'Enhance');
  foot.append(el('button', { class: 'btn', onclick: () => close() }, 'Cancel'), startBtn);
  // any setting change refreshes the suggested output name
  opts1.addEventListener('click', () => setTimeout(suggest, 0));
  if (o.input) { o.info = await window.api.probe(o.input); suggest(); }
  draw();

  startBtn.onclick = async () => {
    if (!o.input) { toast('Choose a video first', 'warn'); return; }
    if (!(await engineReady(o.engine))) { toast('Download or locate that engine first, or pick a built-in one.', 'warn'); return; }
    Object.assign(prefs, isI ? { iEngine: o.engine, iFps: o.fps } : { eEngine: o.engine, eScale: o.scale, eStrength: o.strength });
    saveToolPrefs();
    const spec = { ...specOf(), output: outIn.value.trim() || undefined };
    busy = true;
    body.innerHTML = '';
    const bar = el('div');
    const stat = el('div', { class: 'muted small', style: { marginTop: '8px' } }, 'Starting…');
    body.append(el('div', { class: 'tool-name' }, o.input.split(/[\\/]/).pop()), el('div', { class: 'progress', style: { marginTop: '10px' } }, bar), stat);
    foot.innerHTML = '';
    const t0 = performance.now();
    const job = runJob(spec, (p) => {
      bar.style.width = `${(clamp(p.pct || 0, 0, 1) * 100).toFixed(1)}%`;
      const el2 = (performance.now() - t0) / 1000;
      stat.textContent = `${p.phase} · ${Math.round((p.pct || 0) * 100)}% · ${Math.round(el2)}s elapsed`;
    });
    const stop = el('button', { class: 'btn danger', onclick: () => { job.cancel(); stop.disabled = true; stat.textContent = 'Cancelling…'; } }, 'Cancel');
    foot.append(stop);
    try {
      const r = await job.promise;
      busy = false;
      bar.style.width = '100%';
      stat.innerHTML = `<b style="color:var(--ok)">Done.</b> ${r.width}×${r.height} · ${(r.fps || 0).toFixed(2)} fps · ${fmtShort(r.duration || 0)} · took ${Math.round((performance.now() - t0) / 1000)}s<br>${r.output}`;
      foot.innerHTML = '';
      foot.append(el('button', { class: 'btn', onclick: () => window.api.reveal(r.output) }, icon('folder', 15), 'Show in folder'));
      if (opts.onDone) foot.append(el('button', { class: 'btn accent', onclick: () => { back.remove(); opts.onDone(r); } }, opts.doneLabel || 'Done'));
      else foot.append(el('button', { class: 'btn accent', onclick: () => back.remove() }, 'Done'));
    } catch (e) {
      busy = false;
      const msg = String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
      stat.innerHTML = /Cancelled/.test(msg) ? 'Cancelled.' : `<b style="color:var(--danger)">Failed.</b><br><span style="white-space:pre-wrap;user-select:text">${msg.replace(/</g, '&lt;')}</span>`;
      foot.innerHTML = '';
      foot.append(el('button', { class: 'btn', onclick: () => back.remove() }, 'Close'));
    }
  };
  return back;
}
