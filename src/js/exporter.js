// Export: dialog (720p..4K, 24..120 fps, MP4 / MOV / MKV) and the frame-accurate render → ffmpeg pipeline.
import { state, media, projectDuration, walkTimed, walkClips, selection, findClip, saveProject, markedSpan } from './state.js';
import { lutsReady } from './luts.js';
import { el, icon, clamp, fmtTimecode, toast, askYesNo } from './util.js';
import { renderer, pause, requestRender } from './player.js';
import * as SRC from './sources.js';
import { S3D, loadS3D } from './scene3dhook.js';
import { exportFx, exportVolume, volumeAt, volumeMax } from './audiofx.js';
import { bgName } from './bgpick.js';
import { srcTime, remapped } from './keyframes.js';
import { enginePicker, engineReady, prepareExportFootage, planExportFootage, planLines, cancelCurrentJob } from './aitools.js';

export const RESOLUTIONS = [[720, '720p'], [1080, '1080p'], [1440, '2K (1440p)'], [2160, '4K (2160p)']];
export const FPS_LIST = [24000 / 1001, 24, 25, 30000 / 1001, 30, 48, 50, 60000 / 1001, 60, 90, 120];
const fpsName = (f) => `${+f.toFixed(3)}`;
export const FORMATS = [['mp4', 'MP4'], ['mov', 'MOV'], ['mkv', 'MKV'], ['webm', 'WebM']];
export const CODECS = [['h264', 'H.264'], ['hevc', 'H.265 / HEVC'], ['prores', 'ProRes 422 HQ'], ['prores4444', 'ProRes 4444 (alpha)'], ['vp9', 'VP9 (alpha)']];
// Which codecs each container takes, and which codecs keep transparency.
const FORMAT_CODECS = { mp4: ['h264', 'hevc'], mov: ['h264', 'hevc', 'prores', 'prores4444'], mkv: ['h264', 'hevc', 'prores', 'prores4444', 'vp9'], webm: ['vp9'] };
export const ALPHA_CODECS = new Set(['prores4444', 'vp9']);
export const codecFits = (format, codec) => (FORMAT_CODECS[format] || []).includes(codec);
const QUALITY = [['low', 'Lower', 0.5], ['rec', 'Recommended', 1], ['high', 'Higher', 1.8]];

const even = (n) => Math.max(2, Math.round(n / 2) * 2);
export function exportDims(short) {
  const P = state.project;
  return P.width >= P.height ? [even((short * P.width) / P.height), short] : [short, even((short * P.height) / P.width)];
}
export function recommendedMbps(w, h, fps, codec) {
  if (codec === 'prores') return Math.round((w * h * fps * 4.4) / 1e6 / 8 * 8); // informational (ProRes ignores it)
  const base = (w * h * 30 * 0.17 * Math.pow(fps / 30, 0.6)) / 1e6;
  return Math.max(1, Math.round(base * (codec === 'hevc' ? 0.6 : 1)));
}

let encoderList = null;
async function encoders() { if (!encoderList) encoderList = await window.api.encoders(); return encoderList; }

// ---------- audio mix description for ffmpeg ----------
// from, to: the exported part of the timeline
function audioSegments(from = 0, to = Infinity) {
  const segs = [];
  walkTimed((c, whole) => {
    const info = { ...whole, from: Math.max(whole.from, from), to: Math.min(whole.to, to) };
    if (info.muted || info.hidden || c.muted || remapped(c) || volumeMax(c) <= 0 || info.to <= info.from) return; // remapped clips are silent
    const m = media(c.mediaId);
    if (!m || m.missing) return; // a placeholder is silent
    if (c.kind === 'audio' || (c.kind === 'video' && m.hasAudio)) {
      const cut = info.from - info.start; // part hidden by a group's start
      const a = cut; const b = info.to - info.start; // the exported part, in clip time
      segs.push({ path: m.path, start: info.from - from, in: c.in + cut * c.speed, dur: info.to - info.from, speed: c.speed, volume: volumeAt(c, a), volAuto: exportVolume(c, a, b),
        cut, clipDur: c.duration, fadeIn: cut < (c.fadeIn || 0) ? c.fadeIn : 0, fadeOut: b > c.duration - (c.fadeOut || 0) + 1e-6 ? c.fadeOut : 0, fx: exportFx(c, a, b) });
    }
  });
  return segs;
}

export const audioSegmentsForTest = audioSegments;

// Names of the files that can't be found and would be seen or heard between two times.
export function missingIn(from = 0, to = Infinity) {
  const names = new Set();
  walkTimed((c, info) => {
    const m = media(c.mediaId);
    if (!m || !m.missing || info.hidden || Math.min(info.to, to) <= Math.max(info.from, from)) return;
    if (c.kind === 'audio' && (info.muted || c.muted)) return;
    names.add(m.name || 'Unnamed file');
  });
  return [...names];
}
const samePath = (a, b) => String(a || '').replace(/\//g, '\\').toLowerCase() === String(b || '').replace(/\//g, '\\').toLowerCase();

async function prepareFrame(t) {
  const waits = [];
  walkTimed((c, info) => {
    if (info.hidden || t < info.from || t >= info.to) return;
    if (c.kind === 'scene3d') { waits.push(loadS3D().then(() => S3D.ready(c))); return; }
    const m = media(c.mediaId);
    if (!m || m.missing) return;
    if (c.kind === 'video') {
      const v = SRC.mediaElFor(c, m);
      if (!v.paused) v.pause();
      v.muted = true;
      const S = SRC.sourceOf(c, m);
      const target = clamp(srcTime(c, info.at(t)) - S.offset + 0.0005, 0, Math.max(0, S.dur - 0.002));
      waits.push(SRC.whenReady(v).then(() => SRC.seekExact(v, target)));
    } else if (c.kind === 'image') waits.push(SRC.imageReady(m));
  });
  await Promise.all(waits);
}

let cancelFlag = false;
export function cancelExport() { cancelFlag = true; cancelCurrentJob(); }

// opts: { output, short, fps, format, codec, encoder, mbps, audio, maxDuration }
export async function exportVideo(opts, onProgress = () => {}, onPreview = null) {
  const P = state.project;
  const [w, h] = exportDims(opts.short);
  const fps = opts.fps;
  const from = Math.max(0, opts.from || 0); const dur = Math.min(Math.min(projectDuration(), opts.to || Infinity) - from, opts.maxDuration || Infinity);
  if (dur <= 0) return { ok: false, error: 'The timeline is empty.' };
  const frames = Math.max(1, Math.round(dur * fps));
  const noLut = await lutsReady(walkClips); if (noLut.length) return { ok: false, error: `${noLut.join('\n')}\nChoose the file again on the layer's Effects tab, or turn the effect off.` };
  if (P.media.some((m) => m.path && samePath(m.path, opts.output))) return { ok: false, error: 'This project uses that file. Choose another name for the export.' };
  cancelFlag = false;
  pause();
  state.exporting = true;
  let id = null;
  const t0 = performance.now();
  let footage = [];
  try {
    if ((opts.interp && opts.interp !== 'off') || (opts.enhance && opts.enhance !== 'off')) {
      const prep = await prepareExportFootage({ ...opts, fps }, (msg, pct) => onProgress({ prep: true, msg, pct }));
      if (cancelFlag) return { ok: false, cancelled: true };
      SRC.setSourceOverrides(prep.map);
      footage = prep.done;
    }
    id = await window.api.exportStart({
      output: opts.output, width: w, height: h, fps, format: opts.format, codec: opts.codec, encoder: opts.encoder,
      bitrateMbps: opts.mbps, duration: frames / fps, audio: opts.audio ? audioSegments(from, from + dur) : [],
    });
    const bufs = [new Uint8Array(w * h * 4), new Uint8Array(w * h * 4)];
    let pending = null;
    for (let i = 0; i < frames; i++) {
      if (cancelFlag) break;
      const t = from + i / fps;
      await prepareFrame(t);
      const buf = bufs[i % 2];
      renderer.render(P, t, w, h, { mediaOf: media, pixels: buf, alpha: ALPHA_CODECS.has(opts.codec) });
      if (pending) await pending;
      pending = window.api.exportFrame(id, buf);
      if (onPreview && (i % Math.max(1, Math.round(fps / 2)) === 0)) onPreview(buf, w, h);
      const el2 = (performance.now() - t0) / 1000;
      onProgress({ frame: i + 1, frames, elapsed: el2, eta: (el2 / (i + 1)) * (frames - i - 1) });
    }
    if (pending) await pending;
    if (cancelFlag) { await window.api.exportCancel(id); return { ok: false, cancelled: true }; }
    const res = await window.api.exportFinish(id);
    return { ...res, width: w, height: h, fps, frames, footage, seconds: (performance.now() - t0) / 1000 };
  } catch (e) {
    if (id !== null) { try { await window.api.exportCancel(id); } catch { /* ignore */ } }
    return { ok: false, error: String(e.message || e) };
  } finally {
    SRC.setSourceOverrides(null);
    state.exporting = false;
    renderer.ensureSize(0, 0);
    requestRender();
  }
}

// ---------- dialog ----------
const prefs = JSON.parse(localStorage.getItem('mixtape.export') || '{}');
const savePrefs = () => localStorage.setItem('mixtape.export', JSON.stringify(prefs));

export async function openExportDialog() {
  const P = state.project;
  if (projectDuration() <= 0) { toast('Add something to the timeline first', 'warn'); return; }
  const info = await window.api.info();
  if (!info.ffmpeg) {
    toast('ffmpeg was not found. Use Menu → Locate ffmpeg…', 'error', 6000);
    return;
  }
  const encs = await encoders();
  const o = {
    // size, format and quality are habits and follow you; the frame rate and the slow AI options belong to one project
    short: prefs.short || 1080, fps: (P.exp && P.exp.fps) || P.fps || 30, format: prefs.format || 'mp4', codec: prefs.codec || 'h264',
    quality: prefs.quality || 'rec', custom: prefs.custom || 20, audio: prefs.audio !== false, encoderPref: prefs.encoderPref || {},
    interp: (P.exp && P.exp.interp) || 'off', enhance: (P.exp && P.exp.enhance) || 'off', range: 'all',
  };
  const name = el('input', { type: 'text', value: P.name });
  const pathIn = el('input', { type: 'text', value: '' });
  let agreed = ''; // the path picked in the save window, which has asked about replacing it already
  const ext = () => o.format;
  const setDefaultPath = async () => { pathIn.value = await window.api.defaultExportPath(name.value || 'MixTape export', ext()); };
  await setDefaultPath();
  name.addEventListener('change', setDefaultPath);
  name.addEventListener('keydown', (e) => e.stopPropagation());
  pathIn.addEventListener('keydown', (e) => e.stopPropagation());

  const body = el('div', { class: 'modal-body' });
  const summary = el('div', { class: 'summary' });
  const encSel = el('select');
  const customIn = el('input', { type: 'number', min: 1, max: 800, step: 1, value: o.custom, style: { width: '80px' } });
  customIn.addEventListener('input', () => { o.custom = Number(customIn.value) || 20; update(); });

  const chipRow = (items, key, labelFn, disabledFn) => {
    const row = el('div', { class: 'chips' });
    const draw = () => {
      row.innerHTML = '';
      items.forEach((it) => {
        const v = Array.isArray(it) ? it[0] : it;
        const dis = disabledFn ? disabledFn(v) : false;
        row.appendChild(el('button', { class: `chip ${o[key] === v ? 'active' : ''}`, disabled: dis, onclick: () => { o[key] = v; fix(); update(); } }, labelFn(it)));
      });
    };
    row.draw = draw;
    return row;
  };
  const resRow = chipRow(RESOLUTIONS, 'short', (r) => r[1]);
  const fpsRow = chipRow([...new Set([...FPS_LIST.filter((f) => Math.abs(f - o.fps) > 0.002), o.fps])].sort((a, b) => a - b), 'fps', fpsName);
  const picked = selection().map((id) => findClip(id)).filter(Boolean).map((f) => [f.offset + f.clip.start, f.offset + f.clip.start + f.clip.duration]);
  const span = picked.length ? [Math.max(0, Math.min(...picked.map((x) => x[0]))), Math.max(...picked.map((x) => x[1]))] : null;
  const part = (v = o.range) => (v === 'sel' ? span : v === 'marks' ? markedSpan() : null);
  const rangeRow = chipRow([['all', 'Everything'], ['sel', 'Selected layers\' time'], ['marks', 'Marked part (I, O)']], 'range', (r) => r[1], (v) => v !== 'all' && !part(v));
  const fmtRow = chipRow(FORMATS, 'format', (f) => f[1]);
  const codecRow = chipRow(CODECS, 'codec', (c) => c[1], (v) => !codecFits(o.format, v) || !encs.some((e) => e.codec === v));
  const qRow = chipRow([...QUALITY.map((q) => q[0]), 'custom'], 'quality', (q) => (q === 'custom' ? 'Custom' : QUALITY.find((x) => x[0] === q)[1]));
  const audioCb = el('input', { type: 'checkbox', checked: o.audio });
  audioCb.addEventListener('change', () => { o.audio = audioCb.checked; });

  function fix() {
    if (!codecFits(o.format, o.codec) || !encs.some((e) => e.codec === o.codec)) {
      // keep transparency when switching format if the new one can hold it
      const ok = CODECS.map((c) => c[0]).filter((c) => codecFits(o.format, c) && encs.some((e) => e.codec === c));
      o.codec = (ALPHA_CODECS.has(o.codec) && ok.find((c) => ALPHA_CODECS.has(c))) || ok[0] || 'h264';
    }
    if (ext() !== pathIn.value.split('.').pop().toLowerCase()) pathIn.value = pathIn.value.replace(/\.[^.\\/]+$/, '') + '.' + ext();
  }
  function mbps() {
    const [w, h] = exportDims(o.short);
    if (o.quality === 'custom') return o.custom;
    return Math.max(1, Math.round(recommendedMbps(w, h, o.fps, o.codec) * QUALITY.find((q) => q[0] === o.quality)[2]));
  }
  function update() {
    [resRow, fpsRow, rangeRow, fmtRow, codecRow, qRow].forEach((r) => r.draw());
    const list = encs.filter((e) => e.codec === o.codec);
    const [w, h] = exportDims(o.short);
    const fits = (e) => Math.max(w, h) <= (e.maxWidth || 8192);
    encSel.innerHTML = '';
    list.forEach((e) => encSel.appendChild(el('option', { value: e.id, disabled: !fits(e) }, fits(e) ? e.label : `${e.label} (max ${e.maxWidth} px wide)`)));
    const pref = o.encoderPref[o.codec];
    const rank = (e) => ['nvenc', 'amf', 'qsv'].findIndex((k) => e.id.endsWith(k));
    const gpus = list.filter((e) => e.gpu && fits(e)).sort((a, b) => rank(a) - rank(b));
    if (pref && list.some((e) => e.id === pref && fits(e))) encSel.value = pref;
    else if (gpus[0] && o.short >= 1440) encSel.value = gpus[0].id;
    else { const cpu = list.find((e) => fits(e) && !e.gpu); if (cpu) encSel.value = cpu.id; }
    const tooWide = pref && list.some((e) => e.id === pref && !fits(e));
    customIn.style.display = o.quality === 'custom' ? '' : 'none';
    const d = part() ? part()[1] - part()[0] : projectDuration();
    const rate = o.codec.startsWith('prores') ? Math.round(recommendedMbps(w, h, o.fps, 'prores') * (o.codec === 'prores4444' ? 1.5 : 1)) : mbps();
    const clearBg = P.bg === 'transparent';
    const alphaNote = clearBg && !ALPHA_CODECS.has(o.codec)
      ? `<br><span class="warn-text">The background is transparent, but ${CODECS.find((c) => c[0] === o.codec)[1]} can't store transparency, so it will be black. Pick MOV + ProRes 4444 or WebM + VP9 to keep it.</span>`
      : clearBg ? '<br><span class="muted">Transparent background: kept in the file.</span>'
        : ALPHA_CODECS.has(o.codec) ? `<br><span class="muted">This codec can keep transparency, but the project background is ${bgName(P.bg).toLowerCase()} (Details tab), so the video is opaque.</span>` : '';
    summary.innerHTML = `Output <b>${w} × ${h}</b> at <b>${fpsName(o.fps)} fps</b> · ${o.format.toUpperCase()} · ${CODECS.find((c) => c[0] === o.codec)[1]}<br>`
      + `Bitrate ≈ ${rate} Mbps · Length ${fmtTimecode(d, o.fps)} (${Math.round(d * o.fps)} frames) · Estimated size ≈ ${Math.max(1, Math.round((rate * d) / 8))} MB`
      + (o.fps > P.fps ? `<br><span class="muted">Note: the project is ${P.fps} fps; motion and effects are rendered at ${o.fps} fps.</span>` : '')
      + alphaNote
      + (tooWide ? `<br><span class="muted">Your usual GPU encoder can't make H.264 wider than 4096 px, so this export uses ${encSel.selectedOptions[0] ? encSel.selectedOptions[0].textContent : 'another encoder'}. H.265 works on the GPU at this size.</span>` : '');
    drawFootage();
  }
  // What Smooth motion and Enhance will do, clip by clip
  const footage = el('div', { class: 'footage-plan' });
  function drawFootage() {
    footage.innerHTML = '';
    const plan = planLines(planExportFootage({ short: o.short, fps: o.fps, interp: o.interp, enhance: o.enhance }));
    if (!plan.length) return;
    const n = plan.filter((p) => p.active).length;
    footage.append(el('div', { class: 'fp-head' }, n ? `${n} of ${plan.length} video clip${plan.length > 1 ? 's' : ''} will be processed before export` : `Video clips: nothing to process at these settings`));
    plan.forEach((p) => footage.append(el('div', { class: `fp-clip ${p.active ? 'active' : ''}` },
      el('div', { class: 'fp-name' }, p.name), ...p.lines.map((l) => el('div', { class: 'fp-line' }, l)))));
  }
  encSel.addEventListener('change', () => { o.encoderPref[o.codec] = encSel.value; });
  const hasVideo = state.project.media.some((m) => m.type === 'video');
  const interpPick = enginePicker('interpolate', o.interp === 'off' ? 'mci' : o.interp, (v) => { o.interp = v; drawFootage(); });
  const enhPick = enginePicker('enhance', o.enhance === 'off' ? 'builtin' : o.enhance, (v) => { o.enhance = v; drawFootage(); });
  const offOpt = (pick, key) => { pick.select.prepend(el('option', { value: 'off' }, 'Off')); pick.select.value = o[key]; pick.select.dispatchEvent(new Event('change')); };
  offOpt(interpPick, 'interp'); offOpt(enhPick, 'enhance');

  // the technical choices sit behind one button, which stays as you left it
  const adv = (label, title) => el('label', { class: 'exp-adv', title }, label);
  const more = el('button', { class: 'btn ghost small' }); const grid = () => body.querySelector('.form-grid');
  const drawMore = () => { more.textContent = prefs.more ? 'Fewer options' : 'More options…'; grid().classList.toggle('exp-more', !!prefs.more); };
  more.onclick = () => { prefs.more = !prefs.more; savePrefs(); drawMore(); };
  body.append(el('div', { class: 'form-grid' },
    el('label', {}, 'Name'), name,
    el('label', {}, 'Export to'), el('div', { class: 'path' }, pathIn, el('button', { class: 'btn', onclick: async () => { const p = await window.api.pickExportPath(name.value || 'export', ext()); if (p) { pathIn.value = p; agreed = p; } } }, 'Browse…')),
    el('label', {}, 'Resolution'), resRow,
    el('label', {}, 'Frame rate'), fpsRow,
    el('label', {}, 'Export'), rangeRow,
    el('label', {}, 'Format'), fmtRow,
    more, el('span', {}),
    adv('Codec', 'How the picture is packed. H.264 plays everywhere.'), codecRow,
    adv('Encoder', 'What does the work: the processor (CPU) or the graphics card (faster).'), encSel,
    adv('Bitrate', 'More = better picture and a bigger file.'), el('div', { style: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' } }, qRow, customIn, el('span', { class: 'muted small' }, o.quality === 'custom' ? 'Mbps' : '')),
    el('label', {}, 'Audio'), el('label', { style: { display: 'flex', gap: '6px', alignItems: 'center', color: 'var(--text)' } }, audioCb, 'Include audio (AAC 320 kbps; Opus in WebM)'),
    el('label', { class: 'exp-adv', title: 'Adds in-between frames to video clips whose frame rate (at their speed) is below the export frame rate' }, 'Smooth motion'), interpPick,
    el('label', { class: 'exp-adv', title: 'Cleans and upscales video clips before they are composited' }, 'Enhance'), enhPick,
  ), ...(hasVideo ? [] : [el('div', { class: 'muted small', style: { marginTop: '8px' } }, 'Smooth motion and Enhance work on video clips; this project has none.')]), footage, summary);
  drawMore();
  if (o.interp !== 'off' || o.enhance !== 'off' || (o.encoderPref[o.codec] && !prefs.more && o.codec !== 'h264')) { prefs.more = true; drawMore(); }
  fix(); update();

  const exportBtn = el('button', { class: 'btn accent' }, icon('export', 15), 'Export video');
  const cancelBtn = el('button', { class: 'btn' }, 'Cancel');
  const foot = el('div', { class: 'modal-foot' }, cancelBtn, exportBtn);
  const modal = el('div', { class: 'modal' }, el('div', { class: 'modal-head' }, 'Export', el('button', { class: 'icon-btn', onclick: () => close() }, icon('x', 16))), body, foot);
  const back = el('div', { class: 'modal-back' }, modal);
  document.getElementById('modal-root').appendChild(back);
  const close = () => { if (!state.exporting) { back.remove(); window.removeEventListener('keydown', onEsc, true); } };
  const onEsc = (e) => { if (!back.isConnected) window.removeEventListener('keydown', onEsc, true); else if (e.key === 'Escape' && back === back.parentNode.lastElementChild) { e.preventDefault(); e.stopPropagation(); close(); } }; // a question on top closes first
  window.addEventListener('keydown', onEsc, true);
  cancelBtn.onclick = close;

  exportBtn.onclick = async () => {
    if (!(await engineReady(o.interp)) || !(await engineReady(o.enhance))) { toast('Download or locate the AI engine first, or pick a built-in one.', 'warn'); return; }
    P.exp = { fps: o.fps, interp: o.interp, enhance: o.enhance }; saveProject().catch(() => {});
    Object.assign(prefs, { short: o.short, format: o.format, codec: o.codec, quality: o.quality, custom: o.custom, audio: o.audio, encoderPref: o.encoderPref });
    savePrefs();
    const output = pathIn.value.trim();
    if (!output) { toast('Choose where to save the file', 'warn'); return; }
    await (await import('./packs.js')).checkMissing(); // a file may have gone since the project was opened
    const gone = missingIn(...(part() || []));
    if (gone.length && !(await askYesNo('Missing media', [el('p', {}, `MixTape can't find ${gone.length === 1 ? 'a file' : `${gone.length} files`} this video uses. Pictures and videos show as a "Missing media" card, and sounds are silent:`),
      el('p', {}, gone.slice(0, 8).join(', ') + (gone.length > 8 ? ` and ${gone.length - 8} more` : '')), el('p', { class: 'muted' }, 'To fix it, cancel, find the file in Media and click Locate.')], 'Export anyway'))) return;
    if (output !== agreed && (await window.api.findMedia([{ path: output, name: '' }], []))[0]
      && !(await askYesNo('Replace this video?', [el('p', {}, `${output} already exists. It is replaced when the export is finished.`)], 'Replace'))) return;
    // progress view
    body.innerHTML = '';
    const prevCv = el('canvas', { class: 'export-preview' });
    const bar = el('div');
    const stat = el('div', { class: 'muted small', style: { marginTop: '8px' } }, 'Starting encoder…');
    body.append(prevCv, el('div', { class: 'progress' }, bar), stat);
    foot.innerHTML = '';
    const stopBtn = el('button', { class: 'btn danger', onclick: () => { cancelExport(); stopBtn.disabled = true; stat.textContent = 'Cancelling…'; } }, 'Cancel export');
    foot.appendChild(stopBtn);
    const pctx = prevCv.getContext('2d');
    const onPreview = (buf, w, h) => {
      const sw = 480; const sh = Math.round((sw * h) / w);
      if (prevCv.width !== sw) { prevCv.width = sw; prevCv.height = sh; }
      // downsample (and flip, GL rows are bottom-up) on the CPU
      const img = pctx.createImageData(sw, sh);
      for (let y = 0; y < sh; y++) {
        const sy = h - 1 - Math.floor((y * h) / sh);
        for (let x = 0; x < sw; x++) {
          const sx = Math.floor((x * w) / sw);
          const si = (sy * w + sx) * 4; const di = (y * sw + x) * 4;
          img.data[di] = buf[si]; img.data[di + 1] = buf[si + 1]; img.data[di + 2] = buf[si + 2]; img.data[di + 3] = 255;
        }
      }
      pctx.putImageData(img, 0, 0);
    };
    const res = await exportVideo({ output, short: o.short, fps: o.fps, format: o.format, codec: o.codec, encoder: encSel.value, mbps: mbps(), audio: o.audio, interp: o.interp, enhance: o.enhance, ...(part() ? { from: part()[0], to: part()[1] } : {}) },
      (p) => {
        if (p.prep) { bar.style.width = `${((p.pct || 0) * 100).toFixed(1)}%`; stat.textContent = `Preparing footage (${Math.round((p.pct || 0) * 100)}%) · ${p.msg}`; return; }
        bar.style.width = `${((p.frame / p.frames) * 100).toFixed(1)}%`;
        stat.textContent = `Frame ${p.frame} / ${p.frames} · ${(p.frame / Math.max(p.elapsed, 0.01)).toFixed(1)} fps · ${Math.round(p.elapsed)}s elapsed · ~${Math.round(p.eta)}s left`;
      }, onPreview).catch((e) => ({ ok: false, error: String(e.message || e) })); // never leave the window waiting
    foot.innerHTML = '';
    if (res.ok) {
      bar.style.width = '100%';
      stat.innerHTML = `<b style="color:var(--ok)">Export complete.</b> ${res.width}×${res.height} @ ${res.fps} fps · ${(res.size / 1048576).toFixed(1)} MB · took ${Math.round(res.seconds)}s<br>${res.output}`;
      const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
      stat.innerHTML += res.footage && res.footage.length
        ? `<div class="footage-plan done"><div class="fp-head">Footage processed</div>${res.footage.map((f) => `<div class="fp-clip active"><div class="fp-name">${esc(f.name)}</div>${f.lines.map((l) => `<div class="fp-line">${esc(l)}</div>`).join('')}</div>`).join('')}</div>`
        : (o.interp !== 'off' || o.enhance !== 'off' ? '<div class="muted" style="margin-top:6px">No video clip needed Smooth motion or Enhance at these settings.</div>' : '');
      foot.append(el('button', { class: 'btn', onclick: () => window.api.reveal(res.output) }, icon('folder', 15), 'Show in folder'), el('button', { class: 'btn accent', onclick: () => back.remove() }, 'Done'));
    } else {
      stat.innerHTML = res.cancelled ? 'Export cancelled.' : `<b style="color:var(--danger)">Export failed.</b><br><span style="white-space:pre-wrap;user-select:text">${(res.error || '').replace(/</g, '&lt;')}</span>`;
      foot.append(el('button', { class: 'btn', onclick: () => back.remove() }, 'Close'));
    }
  };
}
