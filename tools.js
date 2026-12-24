// Frame interpolation and video enhancement, run locally.
// Engines: ffmpeg's own filters (always there) and, when installed, the GPU AI tools
// rife-ncnn-vulkan (RIFE frame interpolation) and realesrgan-ncnn-vulkan (Real-ESRGAN upscaling).
// Both AI tools run on any Vulkan GPU (AMD, NVIDIA, Intel).
const path = require('path');
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const crypto = require('crypto');
const { spawn } = require('child_process');

const ENGINES = {
  rife: {
    label: 'RIFE (AI frame interpolation)', exe: 'rife-ncnn-vulkan.exe', sizeMB: 412,
    url: 'https://github.com/nihui/rife-ncnn-vulkan/releases/download/20221029/rife-ncnn-vulkan-20221029-windows.zip',
    setting: 'rifePath',
  },
  realesrgan: {
    label: 'Real-ESRGAN (AI upscaling)', exe: 'realesrgan-ncnn-vulkan.exe', sizeMB: 44,
    url: 'https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.5.0/realesrgan-ncnn-vulkan-20220424-windows.zip',
    setting: 'esrganPath',
  },
};

module.exports = function initTools({ ipcMain, app, dialog, shell, getWin, getFfmpeg, readSettings, writeSettings, probeFile }) {
  const enginesDir = () => path.join(app.getPath('userData'), 'engines');
  const generatedDir = () => path.join(app.getPath('documents'), 'MixTape', 'Generated');
  const send = (ch, ...a) => { const w = getWin(); if (w && !w.isDestroyed()) w.webContents.send(ch, ...a); };

  // ---------- engine discovery ----------
  async function findExe(dir, exe, depth = 3) {
    let list;
    try { list = await fsp.readdir(dir, { withFileTypes: true }); } catch { return null; }
    for (const d of list) if (d.isFile() && d.name.toLowerCase() === exe) return path.join(dir, d.name);
    if (depth <= 0) return null;
    for (const d of list) if (d.isDirectory()) { const f = await findExe(path.join(dir, d.name), exe, depth - 1); if (f) return f; }
    return null;
  }
  async function engineInfo(name) {
    const E = ENGINES[name];
    const s = readSettings();
    let exe = s[E.setting] && fs.existsSync(s[E.setting]) ? s[E.setting] : null;
    if (!exe) exe = await findExe(path.join(enginesDir(), name), E.exe);
    const info = { name, label: E.label, sizeMB: E.sizeMB, path: exe, installed: !!exe, models: [] };
    if (!exe) return info;
    const dir = path.dirname(exe);
    try {
      if (name === 'rife') {
        info.models = (await fsp.readdir(dir, { withFileTypes: true })).filter((d) => d.isDirectory() && d.name.startsWith('rife')).map((d) => d.name).sort();
      } else {
        const files = await fsp.readdir(path.join(dir, 'models'));
        info.models = [...new Set(files.filter((f) => f.endsWith('.param')).map((f) => f.replace(/\.param$/, '').replace(/-x[234]$/, '')))].sort();
      }
    } catch { /* no models folder */ }
    return info;
  }
  ipcMain.handle('engines:status', async () => ({
    ffmpeg: !!getFfmpeg(), rife: await engineInfo('rife'), realesrgan: await engineInfo('realesrgan'), generatedDir: generatedDir(),
    gpu: readSettings().aiGpu ?? 'auto',
  }));
  // Vulkan GPUs as the AI engines number them. The engine prints "[0 NVIDIA GeForce ...]" lines at start-up.
  let gpuCache = null;
  ipcMain.handle('engines:gpus', async () => {
    if (gpuCache) return gpuCache;
    const eng = (await engineInfo('realesrgan')).path || (await engineInfo('rife')).path;
    if (!eng) return [];
    const r = await runProc(eng, ['-i', path.join(os.tmpdir(), 'mixtape-no-such-input.png'), '-o', path.join(os.tmpdir(), 'mixtape-gpu-probe.png')], { cwd: path.dirname(eng) });
    const seen = new Map();
    for (const m of r.err.matchAll(/^\[(\d+) ([^\]]+)\]/gm)) if (!seen.has(m[1])) seen.set(m[1], m[2].trim());
    gpuCache = [...seen].map(([id, name]) => ({ id: Number(id), name }));
    return gpuCache;
  });
  ipcMain.handle('engines:setGpu', async (e, v) => { const s = readSettings(); s.aiGpu = v; writeSettings(s); return v; });
  const gpuArgs = () => { const g = readSettings().aiGpu; return g === undefined || g === 'auto' || g === null ? [] : ['-g', String(g)]; };
  ipcMain.handle('engines:locate', async (e, name) => {
    const E = ENGINES[name];
    if (!E) return null;
    const r = await dialog.showOpenDialog(getWin(), { title: `Locate ${E.exe}`, properties: ['openFile'], filters: [{ name: E.exe, extensions: ['exe'] }] });
    if (r.canceled || !r.filePaths[0]) return engineInfo(name);
    const s = readSettings(); s[E.setting] = r.filePaths[0]; writeSettings(s);
    return engineInfo(name);
  });

  // Download the engine's release zip from GitHub and unpack it into userData/engines/<name>.
  let installing = null;
  ipcMain.handle('engines:install', async (e, name) => {
    const E = ENGINES[name];
    if (!E) throw new Error('Unknown engine');
    if (installing) throw new Error('Another download is running');
    installing = name;
    const dest = path.join(enginesDir(), name);
    const zip = path.join(enginesDir(), `${name}.zip.part`);
    try {
      await fsp.mkdir(dest, { recursive: true });
      const res = await fetch(E.url, { redirect: 'follow' });
      if (!res.ok || !res.body) throw new Error(`Download failed (HTTP ${res.status})`);
      const total = Number(res.headers.get('content-length')) || E.sizeMB * 1048576;
      const out = fs.createWriteStream(zip);
      let got = 0; let lastSent = 0;
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        got += value.length;
        if (!out.write(Buffer.from(value))) await new Promise((r) => out.once('drain', r));
        if (got - lastSent > 1048576) { lastSent = got; send('engines:progress', name, { phase: 'Downloading', pct: got / total, got, total }); }
      }
      await new Promise((r, j) => out.end((er) => (er ? j(er) : r())));
      send('engines:progress', name, { phase: 'Unpacking', pct: 1 });
      const tar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
      const r = await runProc(fs.existsSync(tar) ? tar : 'tar', ['-xf', zip, '-C', dest]);
      if (r.code !== 0) throw new Error('Unpacking failed: ' + r.err.slice(-400));
      await fsp.unlink(zip).catch(() => {});
      const info = await engineInfo(name);
      if (!info.installed) throw new Error(`${E.exe} was not found in the download`);
      return info;
    } finally { installing = null; fsp.unlink(zip).catch(() => {}); }
  });

  // ---------- process helpers ----------
  const jobs = new Map(); // id -> { procs:Set, cancelled }
  function runProc(bin, args, { job, cwd, onLine } = {}) {
    return new Promise((resolve) => {
      const p = spawn(bin, args, { windowsHide: true, cwd });
      if (job) job.procs.add(p);
      let err = ''; let buf = '';
      p.stdout.on('data', (d) => {
        if (!onLine) return;
        buf += d; let i;
        while ((i = buf.indexOf('\n')) >= 0) { onLine(buf.slice(0, i).trim()); buf = buf.slice(i + 1); }
      });
      p.stderr.on('data', (d) => { err += d; if (err.length > 20000) err = err.slice(-20000); });
      p.on('error', (er) => { if (job) job.procs.delete(p); resolve({ code: -1, err: String(er) }); });
      p.on('close', (code) => { if (job) job.procs.delete(p); resolve({ code, err }); });
    });
  }
  // ffmpeg with -progress on stdout: reports seconds of output written.
  function ffmpegRun(args, job, onTime) {
    const full = ['-y', '-hide_banner', '-loglevel', 'error', '-nostats', '-progress', 'pipe:1', ...args];
    return runProc(getFfmpeg(), full, { job, onLine: (l) => { const m = /^out_time_us=(\d+)/.exec(l); if (m && onTime) onTime(Number(m[1]) / 1e6); } });
  }
  const check = (r, what, job) => {
    if (job.cancelled) throw new Error('Cancelled');
    if (r.code !== 0) throw new Error(`${what} failed: ${r.err.slice(-700)}`);
  };
  async function countFiles(dir) { try { return (await fsp.readdir(dir)).length; } catch { return 0; } }
  function pollCount(dir, total, job, report) {
    const t = setInterval(async () => { if (job.cancelled) return; report(Math.min(1, (await countFiles(dir)) / Math.max(1, total))); }, 700);
    return () => clearInterval(t);
  }
  const fpsNum = (s) => { const [a, b] = String(s).split('/').map(Number); return b ? a / b : a; };

  function encodeArgs(crf = 14) { return ['-c:v', 'libx264', '-preset', 'medium', '-crf', String(crf), '-pix_fmt', 'yuv420p', '-movflags', '+faststart']; }

  // ---------- jobs ----------
  // spec: { kind: 'interpolate' | 'enhance', input, output?, from?, to?, engine, audio?,
  //   interpolate: fps (target frames per second of source time), slowmo (play the new frames at the source rate), model
  //   enhance: scale (1-4), strength (0-1, built-in), model (AI) }
  async function runTool(id, spec) {
    if (!getFfmpeg()) throw new Error('ffmpeg was not found');
    const job = { procs: new Set(), cancelled: false };
    jobs.set(id, job);
    const report = (phase, pct, extra = {}) => send('tools:progress', id, { phase, pct, ...extra });
    const info = await probeFile(spec.input);
    if (!info || !info.hasVideo) throw new Error('The file has no video stream');
    const srcFps = info.fps || 30;
    const from = Math.max(0, Number(spec.from) || 0);
    const to = Math.min(info.duration || Infinity, spec.to != null ? Number(spec.to) : Infinity);
    const dur = Math.max(0.05, (isFinite(to) ? to : info.duration) - from);
    const cut = [...(from > 0 ? ['-ss', from.toFixed(4)] : []), '-t', dur.toFixed(4), '-i', spec.input]; // input options: read only [from, from + dur]
    const withAudio = spec.audio && info.hasAudio && !(spec.kind === 'interpolate' && spec.slowmo);
    const audioIn = withAudio ? [...(from > 0 ? ['-ss', from.toFixed(4)] : []), '-t', dur.toFixed(4), '-i', spec.input] : [];
    const out = spec.output || await defaultOutput(spec, info, from, dur);
    await fsp.mkdir(path.dirname(out), { recursive: true });
    const part = out + '.part' + path.extname(out);
    const tmp = path.join(os.tmpdir(), `mixtape-job-${process.pid}-${String(id).replace(/[^a-z0-9_-]/gi, '')}`);
    const result = { output: out, from, to: from + dur, srcFps };
    try {
      if (spec.kind === 'interpolate') {
        const F = Math.max(1, Number(spec.fps) || srcFps * 2);
        const outFps = spec.slowmo ? srcFps : F;
        const outDur = spec.slowmo ? dur * (F / srcFps) : dur;
        result.fps = outFps; result.sourceFps = F; result.duration = outDur;
        if (spec.engine === 'rife') {
          const eng = await engineInfo('rife');
          if (!eng.installed) throw new Error('RIFE is not installed');
          const model = pickRife(eng.models, spec.model);
          if (!model) throw new Error('No RIFE model folder was found next to rife-ncnn-vulkan.exe');
          const n = await extractFrames(cut, tmp, info, job, report, dur);
          const N = Math.max(n + 1, Math.round((n * F) / srcFps));
          await fsp.mkdir(path.join(tmp, 'out'), { recursive: true });
          const stop = pollCount(path.join(tmp, 'out'), N, job, (p) => report('Interpolating (RIFE)', p));
          const args = ['-i', path.join(tmp, 'in'), '-o', path.join(tmp, 'out'), '-m', path.join(path.dirname(eng.path), model), '-n', String(N), '-f', '%08d.png', ...gpuArgs()];
          if (spec.uhd || info.width * info.height > 2560 * 1440) args.push('-u');
          const r = await runProc(eng.path, args, { job, cwd: path.dirname(eng.path) });
          stop(); check(r, 'RIFE', job);
          await encodeFrames(path.join(tmp, 'out'), (N / n) * srcFps * (spec.slowmo ? srcFps / F : 1), audioIn, withAudio, info, '', part, job, report, outDur);
        } else {
          const mode = spec.engine === 'blend' ? 'mi_mode=blend' : 'mi_mode=mci:mc_mode=aobmc:me_mode=bidir:vsbmc=1';
          let vf = `minterpolate=fps=${F.toFixed(4)}:${mode}`;
          if (spec.slowmo) vf += `,setpts=PTS*${(F / srcFps).toFixed(6)}`;
          const r = await ffmpegRun([...cut, '-map', '0:v:0', ...(withAudio ? ['-map', '0:a:0?', '-c:a', 'aac', '-b:a', '256k'] : ['-an']), '-vf', vf, '-r', outFps.toFixed(4), ...encodeArgs(), part], job,
            (s) => report(spec.engine === 'blend' ? 'Blending frames' : 'Interpolating (motion)', s / outDur));
          check(r, 'Interpolation', job);
        }
      } else {
        const scale = Math.max(1, Math.min(4, Number(spec.scale) || 2));
        const W = Math.round((info.width * scale) / 2) * 2; const H = Math.round((info.height * scale) / 2) * 2;
        result.fps = srcFps; result.duration = dur; result.width = W; result.height = H;
        if (spec.engine === 'realesrgan') {
          const eng = await engineInfo('realesrgan');
          if (!eng.installed) throw new Error('Real-ESRGAN is not installed');
          const model = eng.models.includes(spec.model) ? spec.model : (eng.models.includes('realesr-animevideov3') ? 'realesr-animevideov3' : eng.models[0]);
          if (!model) throw new Error('No Real-ESRGAN models were found');
          const native = model === 'realesr-animevideov3' ? Math.max(2, Math.ceil(scale)) : 4;
          const n = await extractFrames(cut, tmp, info, job, report, dur);
          await fsp.mkdir(path.join(tmp, 'out'), { recursive: true });
          const stop = pollCount(path.join(tmp, 'out'), n, job, (p) => report('Enhancing (Real-ESRGAN)', p));
          const r = await runProc(eng.path, ['-i', path.join(tmp, 'in'), '-o', path.join(tmp, 'out'), '-n', model, '-s', String(native), '-f', 'png', ...gpuArgs()], { job, cwd: path.dirname(eng.path) });
          stop(); check(r, 'Real-ESRGAN', job);
          await encodeFrames(path.join(tmp, 'out'), info.fpsStr || srcFps, audioIn, withAudio, info, `${W}:${H}:flags=lanczos:`, part, job, report, dur);
        } else {
          const s = Math.max(0, Math.min(1, spec.strength ?? 0.5));
          const vf = `hqdn3d=${(1 + 3 * s).toFixed(2)}:${(1 + 2 * s).toFixed(2)}:${(3 + 6 * s).toFixed(2)}:${(3 + 6 * s).toFixed(2)},scale=${W}:${H}:flags=lanczos,cas=${(0.25 + 0.55 * s).toFixed(2)}`;
          const r = await ffmpegRun([...cut, '-map', '0:v:0', ...(withAudio ? ['-map', '0:a:0?', '-c:a', 'aac', '-b:a', '256k'] : ['-an']), '-vf', vf, ...encodeArgs(), part], job,
            (t) => report('Cleaning and sharpening', t / dur));
          check(r, 'Enhance', job);
        }
      }
      await fsp.rename(part, out);
      const o = await probeFile(out);
      if (o) Object.assign(result, { width: o.width, height: o.height, fps: o.fps || result.fps, duration: o.duration || result.duration });
      report('Done', 1);
      return result;
    } finally {
      jobs.delete(id);
      fsp.rm(tmp, { recursive: true, force: true }).catch(() => {});
      fsp.unlink(part).catch(() => {});
    }
  }
  function pickRife(models, want) {
    if (want && models.includes(want)) return want;
    const v4 = models.filter((m) => /^rife-v4/.test(m));
    return v4.includes('rife-v4.6') ? 'rife-v4.6' : v4[v4.length - 1] || null;
  }
  // Which matrix turns the video's colours into RGB: its own tag, or for a video without one what the preview
  // (Chromium) assumes: BT.709 from 720 lines up. ffmpeg would take BT.601 at every size.
  const known = (v) => (v && !['unknown', 'reserved'].includes(v) ? v : null);
  const readMatrix = (info) => (known(info.colorSpace) ? [] : ['-vf', `scale=in_color_matrix=${info.height >= 720 ? 'bt709' : 'bt601'}`]);
  async function extractFrames(cut, tmp, info, job, report, dur) {
    await fsp.mkdir(path.join(tmp, 'in'), { recursive: true });
    const r = await ffmpegRun([...cut, '-map', '0:v:0', '-an', '-fps_mode', 'passthrough', ...readMatrix(info), '-pix_fmt', 'rgb24', path.join(tmp, 'in', '%08d.png')], job, (t) => report('Reading frames', t / dur));
    check(r, 'Frame extraction', job);
    const n = await countFiles(path.join(tmp, 'in'));
    if (!n) throw new Error('No frames were read');
    return n;
  }
  // size: '' or the scale filter's "W:H:flags=…:". The file is BT.709 and says so, like an export; the primaries
  // and transfer stay the source's, because the frames were not converted between those.
  async function encodeFrames(dir, fps, audioIn, withAudio, info, size, part, job, report, dur) {
    const rate = typeof fps === 'number' ? fps.toFixed(6) : fps;
    const args = ['-framerate', rate, '-i', path.join(dir, '%08d.png'), ...audioIn, '-map', '0:v:0'];
    if (withAudio) args.push('-map', '1:a:0?', '-c:a', 'aac', '-b:a', '256k', '-shortest');
    const tags = [['color_primaries', info.colorPrimaries], ['color_trc', info.colorTransfer]].filter(([, v]) => known(v)).map(([k, v]) => `:${k}=${v}`).join('');
    args.push('-vf', `scale=${size}out_color_matrix=bt709:out_range=tv,format=yuv420p,setparams=colorspace=bt709:range=tv${tags}`, ...encodeArgs(), '-colorspace', 'bt709', '-color_range', 'tv', part);
    const r = await ffmpegRun(args, job, (t) => report('Encoding', t / dur));
    check(r, 'Encoding', job);
  }
  async function defaultOutput(spec, info, from, dur) {
    const base = path.basename(spec.input).replace(/\.[^.]+$/, '').replace(/[\\/:*?"<>|]/g, '').slice(0, 40);
    const key = crypto.createHash('sha1').update(JSON.stringify({ i: spec.input, s: info.duration, from, dur, k: spec.kind, e: spec.engine, f: spec.fps, sm: spec.slowmo, sc: spec.scale, st: spec.strength, m: spec.model, a: spec.audio, ...(['rife', 'realesrgan'].includes(spec.engine) ? { colors: 2 } : {}) })).digest('hex').slice(0, 10);
    return path.join(generatedDir(), `${base}-${spec.kind === 'interpolate' ? 'smooth' : 'enhanced'}-${key}.mp4`);
  }

  ipcMain.handle('tools:run', async (e, id, spec) => runTool(id, spec));
  ipcMain.handle('tools:cancel', async (e, id) => {
    const job = jobs.get(id);
    if (!job) return false;
    job.cancelled = true;
    for (const p of job.procs) { try { p.kill('SIGKILL'); } catch { /* gone */ } }
    return true;
  });
  // Where a job's result would go, and whether it is already there (so finished work is reused).
  ipcMain.handle('tools:planned', async (e, spec) => {
    const info = await probeFile(spec.input);
    if (!info) return null;
    const from = Math.max(0, Number(spec.from) || 0);
    const to = Math.min(info.duration || Infinity, spec.to != null ? Number(spec.to) : Infinity);
    const out = await defaultOutput(spec, info, from, (isFinite(to) ? to : info.duration) - from);
    return { output: out, exists: fs.existsSync(out), info };
  });
  ipcMain.handle('tools:pickVideo', async () => {
    const r = await dialog.showOpenDialog(getWin(), { title: 'Choose a video', properties: ['openFile'], filters: [{ name: 'Video', extensions: ['mp4', 'mov', 'm4v', 'webm', 'mkv', 'avi', 'wmv', 'flv', 'mpg', 'mpeg', 'ts', 'mts', 'm2ts', '3gp'] }, { name: 'All files', extensions: ['*'] }] });
    return r.canceled ? null : r.filePaths[0];
  });
  ipcMain.handle('tools:pickOutput', async (e, suggested) => {
    const r = await dialog.showSaveDialog(getWin(), { title: 'Save as', defaultPath: suggested, filters: [{ name: 'MP4', extensions: ['mp4'] }] });
    return r.canceled ? null : r.filePath;
  });
  ipcMain.handle('tools:openGenerated', async () => { await fsp.mkdir(generatedDir(), { recursive: true }); shell.openPath(generatedDir()); });
  ipcMain.handle('fs:exists', async (e, p) => !!p && fs.existsSync(p));
};
