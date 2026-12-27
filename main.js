// MixTape main process: window, local-file protocols, dialogs, project files, ffmpeg export.
const { app, BrowserWindow, ipcMain, dialog, protocol, shell, session, nativeImage, net } = require('electron');
const path = require('path');
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');
const { Readable } = require('stream');

const SRC = path.join(__dirname, 'src');

// Printing must never crash the app: when whatever started MixTape has closed its end of the output pipe
// (a terminal closed, a script that returned early), a write throws EPIPE.
for (const s of [process.stdout, process.stderr]) if (s && s.on) s.on('error', () => {});
function safeLog(...a) { try { console.log(...a); } catch { /* output pipe closed */ } }
const SELFTEST = process.argv.find((a) => a.startsWith('--selftest='));

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
  { scheme: 'media', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true, bypassCSP: true } },
]);

const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.gif': 'image/gif', '.bmp': 'image/bmp', '.ico': 'image/x-icon', '.avif': 'image/avif',
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.mkv': 'video/x-matroska',
  '.avi': 'video/x-msvideo', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.oga': 'audio/ogg',
  '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.flac': 'audio/flac', '.opus': 'audio/ogg', '.woff2': 'font/woff2', '.ttf': 'font/ttf',
};
const mimeOf = (f) => MIME[path.extname(f).toLowerCase()] || 'application/octet-stream';

// ---------- ffmpeg discovery ----------
let FFMPEG = null;
let FFPROBE = null;
function settingsFile() { return path.join(app.getPath('userData'), 'settings.json'); }
function readSettings() { try { return JSON.parse(fs.readFileSync(settingsFile(), 'utf8')); } catch { return {}; } }
function writeSettings(s) { fs.mkdirSync(path.dirname(settingsFile()), { recursive: true }); fs.writeFileSync(settingsFile(), JSON.stringify(s, null, 2)); }
function works(bin) {
  try { return spawnSync(bin, ['-version'], { windowsHide: true, timeout: 8000 }).status === 0; } catch { return false; }
}
function findFfmpeg() {
  const s = readSettings();
  const candidates = [];
  if (s.ffmpegPath) candidates.push(s.ffmpegPath);
  // the portable build carries its own copy in resources\ffmpeg
  if (process.resourcesPath) candidates.push(path.join(process.resourcesPath, 'ffmpeg', 'ffmpeg.exe'));
  // running from source: vendor\ffmpeg (see the README)
  candidates.push(path.join(__dirname, 'vendor', 'ffmpeg', 'ffmpeg.exe'));
  candidates.push('ffmpeg', 'C:\\ffmpeg\\bin\\ffmpeg.exe', 'C:\\Program Files\\ffmpeg\\bin\\ffmpeg.exe');
  for (const c of candidates) {
    if (works(c)) {
      FFMPEG = c;
      const probe = c === 'ffmpeg' ? 'ffprobe' : path.join(path.dirname(c), 'ffprobe' + path.extname(c));
      FFPROBE = works(probe) ? probe : null;
      return;
    }
  }
}

function run(bin, args, { timeout = 0 } = {}) {
  return new Promise((resolve) => {
    const p = spawn(bin, args, { windowsHide: true });
    let out = ''; let err = '';
    let timer = null;
    if (timeout) timer = setTimeout(() => p.kill('SIGKILL'), timeout);
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; if (err.length > 20000) err = err.slice(-20000); });
    p.on('error', (e) => { clearTimeout(timer); resolve({ code: -1, out, err: String(e) }); });
    p.on('close', (code) => { clearTimeout(timer); resolve({ code, out, err }); });
  });
}

// ---------- window ----------
let win = null;
function createWindow() {
  win = new BrowserWindow({
    width: 1600, height: 960, minWidth: 1100, minHeight: 700,
    backgroundColor: readSettings().theme === 'light' ? '#F4F5F6' : '#08090A', title: 'MixTape', autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false },
  });
  // --install-engines (with --selftest): download RIFE and Real-ESRGAN first if missing, then test them.
  const q = SELFTEST ? '?selftest=' + encodeURIComponent(SELFTEST.split('=').slice(1).join('=')) + (process.argv.includes('--install-engines') ? '&engines=install' : '') + (process.argv.find((a) => a.startsWith('--only=')) ? `&only=${process.argv.find((a) => a.startsWith('--only=')).slice(7)}` : '') : '';
  win.loadURL('app://local/index.html' + q);
  win.on('page-title-updated', (e) => e.preventDefault());
  // Blank-window diagnostics: log what happened to %APPDATA%\MixTape\crash.log, and recover by reloading.
  const crashLog = (msg) => { try { fs.appendFileSync(path.join(app.getPath('userData'), 'crash.log'), `[${new Date().toISOString()}] ${msg}\n`); } catch {} };
  let lastReload = 0;
  const recover = (why) => { crashLog(why); if (Date.now() - lastReload > 5000 && win && !win.isDestroyed()) { lastReload = Date.now(); win.webContents.reload(); } };
  win.webContents.on('render-process-gone', (e, d) => recover(`renderer gone: ${d.reason} (exit ${d.exitCode})`));
  win.webContents.on('unresponsive', () => crashLog('window unresponsive'));
  win.webContents.on('responsive', () => crashLog('window responsive again'));
  win.webContents.on('did-fail-load', (e, code, desc, url) => crashLog(`load failed: ${code} ${desc} ${url}`));
  win.webContents.on('console-message', (e) => { if (e.level === 'error' || e.level === 3) crashLog(`renderer error: ${e.message} ${e.sourceId}:${e.lineNumber}`); });
  app.on('child-process-gone', (e, d) => crashLog(`child process gone: ${d.type} ${d.reason} (exit ${d.exitCode})`));
  if (SELFTEST) {
    win.webContents.on('console-message', (e) => safeLog('[renderer]', e.message, `${e.sourceId}:${e.lineNumber}`));
    win.webContents.on('render-process-gone', (e, d) => safeLog('[renderer gone]', JSON.stringify(d)));
  }
}

// Laptops with two graphics cards (NVIDIA Optimus, AMD switchable): render on the fast one.
app.commandLine.appendSwitch('force_high_performance_gpu');
ipcMain.handle('app:gpuInfo', async () => {
  try {
    const g = await app.getGPUInfo('basic');
    const devs = (g.gpuDevice || []).map((d) => ({ active: !!d.active, vendor: d.vendorId, name: d.description || d.driverVendor || '', driver: d.driverVersion || '' }));
    const vendorName = (v) => ({ 0x10de: 'NVIDIA', 0x1002: 'AMD', 0x8086: 'Intel' }[v] || 'GPU');
    return devs.map((d) => ({ ...d, vendorName: vendorName(d.vendor) }));
  } catch { return []; }
});

app.whenReady().then(() => {
  findFfmpeg();
  session.defaultSession.setPermissionCheckHandler((wc, perm) => perm === 'local-fonts' || perm === 'clipboard-sanitized-write');
  session.defaultSession.setPermissionRequestHandler((wc, perm, cb) => cb(perm === 'local-fonts' || perm === 'clipboard-sanitized-write'));

  protocol.handle('app', async (req) => {
    const u = new URL(req.url);
    let p = decodeURIComponent(u.pathname);
    if (p === '/' || p === '') p = '/index.html';
    // /vendor/three/… serves the three.js package (3D projects); nothing else under node_modules is reachable
    // /plugins/<id>/… serves an installed plugin's own files (plugins.js)
    if (p.startsWith('/plugins/')) {
      const pf = pluginFiles.resolve(p);
      if (!pf) return new Response('Not found', { status: 404 });
      try { return new Response(await fsp.readFile(pf), { headers: { 'content-type': mimeOf(pf), 'cache-control': 'no-store' } }); }
      catch { return new Response('Not found', { status: 404 }); }
    }
    const THREE_DIR = path.join(__dirname, 'node_modules', 'three');
    const vendor = p.startsWith('/vendor/three/');
    const root = vendor ? THREE_DIR : SRC;
    const file = path.normalize(path.join(root, vendor ? p.slice('/vendor/three/'.length) : p));
    if (!file.startsWith(root)) return new Response('Forbidden', { status: 403 });
    try {
      const data = await fsp.readFile(file);
      return new Response(data, { headers: { 'content-type': mimeOf(file), 'cache-control': 'no-store' } });
    } catch { return new Response('Not found', { status: 404 }); }
  });

  // media://local/<encoded absolute path>, with HTTP range support so video seeking works.
  protocol.handle('media', async (req) => {
    const u = new URL(req.url);
    const file = path.normalize(decodeURIComponent(u.pathname.slice(1)));
    let st;
    try { st = await fsp.stat(file); } catch { return new Response('Not found', { status: 404 }); }
    const size = st.size;
    const headers = { 'content-type': mimeOf(file), 'accept-ranges': 'bytes', 'access-control-allow-origin': '*' };
    const range = req.headers.get('range');
    if (range) {
      const m = /bytes=(\d*)-(\d*)/.exec(range);
      let start = 0; let end = size - 1;
      if (m) {
        if (m[1] === '' && m[2] !== '') { start = Math.max(0, size - parseInt(m[2], 10)); }
        else { if (m[1] !== '') start = parseInt(m[1], 10); if (m[2] !== '') end = Math.min(parseInt(m[2], 10), size - 1); }
      }
      if (start > end || start >= size) return new Response(null, { status: 416, headers: { ...headers, 'content-range': `bytes */${size}` } });
      const stream = fs.createReadStream(file, { start, end });
      return new Response(Readable.toWeb(stream), { status: 206, headers: { ...headers, 'content-range': `bytes ${start}-${end}/${size}`, 'content-length': String(end - start + 1) } });
    }
    return new Response(Readable.toWeb(fs.createReadStream(file)), { status: 200, headers: { ...headers, 'content-length': String(size) } });
  });

  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });

// ---------- helpers ----------
const MEDIA_EXT = {
  video: ['mp4', 'mov', 'm4v', 'webm', 'mkv', 'avi', 'wmv', 'flv', 'mpg', 'mpeg', 'ts', 'mts', 'm2ts', '3gp'],
  audio: ['mp3', 'wav', 'ogg', 'oga', 'm4a', 'aac', 'flac', 'opus', 'wma', 'aiff', 'aif'],
  image: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'avif', 'svg'],
};
function projectsDir() { return path.join(app.getPath('documents'), 'MixTape', 'Projects'); }
function sfxDir() { return path.join(app.getPath('userData'), 'sfx'); }
function proxyDir() { return path.join(app.getPath('userData'), 'proxies'); }

// ---------- IPC: general ----------
ipcMain.handle('app:info', () => ({
  ffmpeg: FFMPEG, ffprobe: FFPROBE, userData: app.getPath('userData'), projectsDir: projectsDir(),
  version: app.getVersion(), platform: process.platform,
  // where a shared pack's media is looked for by name (packs.js), after the pack's own folder
  mediaDirs: ['videos', 'pictures', 'music', 'downloads', 'desktop'].map((k) => { try { return app.getPath(k); } catch { return null; } }).filter(Boolean)
    .concat(path.join(app.getPath('documents'), 'MixTape')),
}));
ipcMain.handle('app:setFfmpeg', async () => {
  const r = await dialog.showOpenDialog(win, { title: 'Locate ffmpeg executable', properties: ['openFile'], filters: [{ name: 'ffmpeg', extensions: process.platform === 'win32' ? ['exe'] : ['*'] }] });
  if (r.canceled || !r.filePaths[0]) return { ffmpeg: FFMPEG };
  const s = readSettings(); s.ffmpegPath = r.filePaths[0]; writeSettings(s); findFfmpeg();
  return { ffmpeg: FFMPEG, ffprobe: FFPROBE };
});
ipcMain.handle('shell:reveal', (e, p) => { if (p) shell.showItemInFolder(p); });

// ---------- IPC: media ----------
ipcMain.handle('media:open', async (e, kind) => {
  const all = [...MEDIA_EXT.video, ...MEDIA_EXT.audio, ...MEDIA_EXT.image];
  const filters = kind === 'model' ? [{ name: '3D models', extensions: ['glb', 'gltf', 'obj', 'fbx', 'stl', 'blend'] }, { name: 'All files', extensions: ['*'] }]
    : kind === 'image' ? [{ name: 'Images', extensions: MEDIA_EXT.image }, { name: 'All files', extensions: ['*'] }]
    : kind === 'audio'
    ?[{ name: 'Audio', extensions: MEDIA_EXT.audio }, { name: 'All files', extensions: ['*'] }]
    : [{ name: 'Media', extensions: all }, { name: 'Video', extensions: MEDIA_EXT.video }, { name: 'Audio', extensions: MEDIA_EXT.audio }, { name: 'Images', extensions: MEDIA_EXT.image }, { name: 'All files', extensions: ['*'] }];
  const r = await dialog.showOpenDialog(win, { title: 'Import media', properties: ['openFile', 'multiSelections'], filters });
  return r.canceled ? [] : r.filePaths;
});

ipcMain.handle('media:probe', async (e, file) => probeFile(file));
async function probeFile(file) {
  if (!FFPROBE) return null;
  const r = await run(FFPROBE, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file], { timeout: 20000 });
  if (r.code !== 0) return null;
  try {
    const j = JSON.parse(r.out);
    const v = (j.streams || []).find((s) => s.codec_type === 'video' && !(s.disposition && s.disposition.attached_pic));
    const a = (j.streams || []).find((s) => s.codec_type === 'audio');
    const fr = v && (v.avg_frame_rate || v.r_frame_rate || '0/1').split('/');
    let rot = 0;
    if (v) {
      const sd = (v.side_data_list || []).find((d) => d.rotation !== undefined);
      if (sd) rot = Number(sd.rotation) || 0; else if (v.tags && v.tags.rotate) rot = Number(v.tags.rotate) || 0;
    }
    return {
      duration: Number(j.format && j.format.duration) || (v && Number(v.duration)) || (a && Number(a.duration)) || 0,
      hasVideo: !!v, hasAudio: !!a,
      width: v ? v.width : 0, height: v ? v.height : 0, rotation: rot,
      fps: fr ? (Number(fr[0]) / (Number(fr[1]) || 1)) || 0 : 0, fpsStr: v ? (v.avg_frame_rate && v.avg_frame_rate !== '0/0' ? v.avg_frame_rate : v.r_frame_rate) : null,
      colorSpace: v ? v.color_space : null, colorPrimaries: v ? v.color_primaries : null, colorTransfer: v ? v.color_transfer : null,
      vcodec: v ? v.codec_name : null, acodec: a ? a.codec_name : null,
      format: j.format && j.format.format_name,
    };
  } catch { return null; }
}

// Transcode a file the preview engine can't decode (ProRes, odd codecs) to an H.264 proxy.
const proxyJobs = new Map();
ipcMain.handle('media:proxy', async (e, file) => {
  if (!FFMPEG) throw new Error('ffmpeg not found');
  const st = await fsp.stat(file);
  const key = crypto.createHash('sha1').update(file + '|' + st.size + '|' + st.mtimeMs).digest('hex').slice(0, 16);
  await fsp.mkdir(proxyDir(), { recursive: true });
  const out = path.join(proxyDir(), key + '.mp4');
  try { await fsp.access(out); return out; } catch { /* build it */ }
  if (proxyJobs.has(out)) return proxyJobs.get(out);
  const job = (async () => {
    const tmp = out + '.part.mp4';
    const r = await run(FFMPEG, ['-y', '-hide_banner', '-loglevel', 'error', '-i', file, '-map', '0:v:0?', '-map', '0:a:0?', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '17', '-pix_fmt', 'yuv420p', '-g', '15', '-c:a', 'aac', '-b:a', '256k', '-movflags', '+faststart', tmp]);
    if (r.code !== 0) throw new Error('Proxy failed: ' + r.err.slice(-500));
    await fsp.rename(tmp, out);
    return out;
  })();
  proxyJobs.set(out, job);
  try { return await job; } finally { proxyJobs.delete(out); }
});

// the window's own background follows the interface theme (no flash of the wrong colour at start)
// Settings → Plugins: restart so newly installed plugins load (the page saves the project first).
ipcMain.handle('app:relaunch', () => { app.relaunch(); setTimeout(() => app.quit(), 100); return true; });
ipcMain.handle('app:theme', (e, theme) => {
  const t = theme === 'light' ? 'light' : 'dark';
  const s = readSettings();
  if (s.theme !== t) { s.theme = t; writeSettings(s); }
  if (win && !win.isDestroyed()) win.setBackgroundColor(t === 'light' ? '#F4F5F6' : '#08090A');
  return t;
});

// ---------- scrub copies ----------
// Footage with keyframes far apart (phones, OBS, downloads: often every 2-8 s) makes every preview seek decode
// hundreds of frames, so frame steps and short cuts stall. The preview uses an all-keyframe copy instead;
// export always reads the original.
// The self-test gets its own cache: it clears it, and it must never touch the copies an open MixTape is playing.
function scrubDir() { return path.join(app.getPath('userData'), SELFTEST ? 'scrub-cache-selftest' : 'scrub-cache'); }
// Readable right now? A file deleted while a video still has it open stays visible ("delete pending") but can't
// be opened, so existence alone isn't enough.
async function readable(file) { try { const h = await fsp.open(file, 'r'); await h.close(); return true; } catch { return false; } }
const scrubJobs = new Map();
function scrubCapGB() { const v = Number(readSettings().scrubCapGB); return v > 0 ? v : 5; }
// Largest gap between keyframes in the first 20 s (Infinity when there are fewer than two).
async function keyframeGap(file) {
  if (!FFPROBE) return Infinity;
  const r = await run(FFPROBE, ['-v', 'error', '-select_streams', 'v:0', '-skip_frame', 'nokey', '-show_entries', 'frame=pts_time', '-of', 'csv=p=0', '-read_intervals', '%+20', file], { timeout: 60000 });
  const ts = r.out.split(/\r?\n/).map((l) => parseFloat(l)).filter((x) => isFinite(x)).sort((a, b) => a - b);
  if (ts.length < 2) return Infinity;
  let gap = 0;
  for (let i = 1; i < ts.length; i++) gap = Math.max(gap, ts[i] - ts[i - 1]);
  return gap;
}
async function scrubFiles() {
  let names = [];
  try { names = await fsp.readdir(scrubDir()); } catch { return []; }
  const out = [];
  for (const n of names) {
    if (!n.endsWith('.mp4') || n.includes('.part')) continue;
    try { const st = await fsp.stat(path.join(scrubDir(), n)); out.push({ file: path.join(scrubDir(), n), size: st.size, mtime: st.mtimeMs }); } catch { /* gone */ }
  }
  return out;
}
async function evictScrub(keep) {
  const files = (await scrubFiles()).sort((a, b) => a.mtime - b.mtime);
  let total = files.reduce((s, f) => s + f.size, 0);
  const cap = scrubCapGB() * 1024 ** 3;
  for (const f of files) {
    if (total <= cap) break;
    if (f.file === keep) continue;
    try { await fsp.unlink(f.file); total -= f.size; } catch { /* in use */ }
  }
}
ipcMain.handle('media:scrubcopy', async (e, file, short = 720) => {
  if (!FFMPEG) return { path: null, reason: 'failed' };
  let st;
  try { st = await fsp.stat(file); } catch { return { path: null, reason: 'failed' }; }
  short = Math.max(144, Math.round(Number(short) || 720));
  const key = crypto.createHash('sha1').update(`${file}|${st.size}|${st.mtimeMs}|${short}`).digest('hex').slice(0, 16);
  await fsp.mkdir(scrubDir(), { recursive: true });
  const out = path.join(scrubDir(), key + '.mp4');
  if (await readable(out)) { const now = new Date(); await fsp.utimes(out, now, now).catch(() => {}); return { path: out, reason: 'cached' }; }
  if (scrubJobs.has(out)) return scrubJobs.get(out);
  const job = (async () => {
    if ((await keyframeGap(file)) <= 0.25) return { path: null, reason: 'not-needed' };
    const tmp = out.replace(/\.mp4$/, '.part.mp4');
    // cap the short side (works for portrait and landscape; ffmpeg applies the rotation first)
    const vf = `scale='if(gte(iw,ih),-2,min(${short},iw))':'if(gte(iw,ih),min(${short},ih),-2)'`;
    const base = ['-y', '-hide_banner', '-loglevel', 'error', '-i', file, '-map', '0:v:0', '-map', '0:a:0?', '-vf', vf,
      '-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'fastdecode', '-crf', '26', '-g', '1', '-pix_fmt', 'yuv420p'];
    let r = await run(FFMPEG, [...base, '-c:a', 'copy', '-movflags', '+faststart', tmp]);
    if (r.code !== 0) r = await run(FFMPEG, [...base, '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', tmp]);
    if (r.code !== 0) { await fsp.unlink(tmp).catch(() => {}); return { path: null, reason: 'failed', error: r.err.slice(-400) }; }
    try { await fsp.rename(tmp, out); } catch (err) { await fsp.unlink(tmp).catch(() => {}); return { path: null, reason: 'failed', error: String(err.message || err) }; }
    await evictScrub(out);
    return { path: out, reason: 'made' };
  })();
  scrubJobs.set(out, job);
  try { return await job; } finally { scrubJobs.delete(out); }
});
ipcMain.handle('media:scrubinfo', async () => {
  const files = await scrubFiles();
  return { bytes: files.reduce((s, f) => s + f.size, 0), files: files.length, capGB: scrubCapGB() };
});
ipcMain.handle('media:scrubclear', async () => {
  for (const f of await scrubFiles()) await fsp.unlink(f.file).catch(() => {});
  return true;
});
ipcMain.handle('media:scrubcap', async (e, gb) => {
  const s = readSettings(); s.scrubCapGB = Math.max(1, Number(gb) || 5); writeSettings(s);
  await evictScrub(null);
  return s.scrubCapGB;
});

// ---------- custom fonts ----------
// Font files the user adds are copied to userData/fonts; the renderer registers each one as a web font under its
// full name (e.g. "Anton Regular"), so text layers and exports can use it.
const FONT_EXT = ['ttf', 'otf', 'woff', 'woff2'];
function fontsDir() { return path.join(app.getPath('userData'), 'fonts'); }
// Full name (name ID 4, else family ID 1) from a TrueType / OpenType file's name table; null for anything else.
function fontName(buf) {
  try {
    const tag = buf.toString('latin1', 0, 4);
    if (!['\0\x01\0\0', 'OTTO', 'true'].includes(tag)) return null;
    const n = buf.readUInt16BE(4);
    let off = -1;
    for (let i = 0; i < n; i++) { const r = 12 + i * 16; if (buf.toString('latin1', r, r + 4) === 'name') off = buf.readUInt32BE(r + 8); }
    if (off < 0) return null;
    const count = buf.readUInt16BE(off + 2); const strs = off + buf.readUInt16BE(off + 4);
    const found = {};
    for (let i = 0; i < count; i++) {
      const r = off + 6 + i * 12;
      const plat = buf.readUInt16BE(r); const id = buf.readUInt16BE(r + 6); const len = buf.readUInt16BE(r + 8); const at = strs + buf.readUInt16BE(r + 10);
      if (id !== 1 && id !== 4) continue;
      let s;
      if (plat === 3 || plat === 0) { const b = Buffer.from(buf.subarray(at, at + (len & ~1))); b.swap16(); s = b.toString('utf16le'); } else s = buf.toString('latin1', at, at + len);
      if (s && !found[id]) found[id] = s.replace(/\0/g, '').trim();
    }
    return found[4] || found[1] || null;
  } catch { return null; }
}
async function listFonts() {
  let names = [];
  try { names = await fsp.readdir(fontsDir()); } catch { return []; }
  const out = [];
  for (const f of names) {
    if (!FONT_EXT.includes(path.extname(f).slice(1).toLowerCase())) continue;
    const file = path.join(fontsDir(), f);
    let name = null;
    try { name = fontName(await fsp.readFile(file)); } catch { /* unreadable */ }
    out.push({ file, name: name || path.basename(f, path.extname(f)).replace(/[-_]+/g, ' ') });
  }
  return out;
}
async function addFonts(files) {
  await fsp.mkdir(fontsDir(), { recursive: true });
  const added = [];
  for (const src of files || []) {
    if (!FONT_EXT.includes(path.extname(src).slice(1).toLowerCase())) continue;
    const dest = path.join(fontsDir(), path.basename(src));
    try { if (path.resolve(src) !== path.resolve(dest)) await fsp.copyFile(src, dest); added.push(dest); } catch { /* skip */ }
  }
  const all = await listFonts();
  return { added: all.filter((f) => added.includes(f.file)), all };
}
ipcMain.handle('fonts:list', () => listFonts());
ipcMain.handle('fonts:add', (e, files) => addFonts(files));
ipcMain.handle('fonts:pick', async () => {
  const r = await dialog.showOpenDialog(win, { title: 'Add fonts', properties: ['openFile', 'multiSelections'], filters: [{ name: 'Fonts', extensions: FONT_EXT }] });
  return r.canceled ? { added: [], all: await listFonts() } : addFonts(r.filePaths);
});
ipcMain.handle('fonts:folder', async () => { await fsp.mkdir(fontsDir(), { recursive: true }); shell.openPath(fontsDir()); });

// ---------- IPC: projects ----------
ipcMain.handle('project:newPath', async (e, name) => {
  await fsp.mkdir(projectsDir(), { recursive: true });
  const base = (name || 'Untitled').replace(/[\\/:*?"<>|]/g, '').trim() || 'Untitled';
  let n = 0; let p;
  do { p = path.join(projectsDir(), (n ? `${base} ${n}` : base) + '.mixtape'); n++; } while (fs.existsSync(p));
  return p;
});
let writeNo = 0;
const closingWrites = new Map(); // file -> the number of its last save made while closing
const writing = new Map(); // file -> its last save: saves of one file run one after another, in order
ipcMain.handle('project:write', (e, file, json) => {
  const n = ++writeNo;
  const job = (writing.get(file) || Promise.resolve()).catch(() => {}).then(async () => {
    await fsp.mkdir(path.dirname(file), { recursive: true });
    const tmp = file + '.tmp';
    await fsp.writeFile(tmp, json, 'utf8');
    if ((closingWrites.get(file) || 0) > n) { await fsp.rm(tmp, { force: true }); return true; } // a newer save went first
    await fsp.rename(tmp, file);
    return true;
  });
  writing.set(file, job);
  const done = () => { if (writing.get(file) === job) writing.delete(file); };
  job.then(done, done);
  return job;
});
// The save made while the window closes: the page waits for it, because an ordinary one is cut off when the app quits.
// Answers false when it failed: the window then stays open, and the question below can still close it.
let askingClose = false;
ipcMain.on('project:writeClosing', (e, file, json) => {
  try {
    const tmp = file + '.closing.tmp';
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(tmp, json, 'utf8');
    fs.renameSync(tmp, file);
    closingWrites.set(file, ++writeNo);
    e.returnValue = true;
  } catch (err) {
    e.returnValue = !!SELFTEST;
    if (SELFTEST || askingClose) return;
    askingClose = true;
    dialog.showMessageBox(win, {
      type: 'warning', title: 'MixTape', message: "MixTape couldn't save your last changes.", detail: String(err.message || err),
      buttons: ['Keep MixTape open', 'Close anyway'], defaultId: 0, cancelId: 0, noLink: true,
    }).then((r) => { if (r.response === 1 && win && !win.isDestroyed()) win.destroy(); }).finally(() => { askingClose = false; });
  }
});
ipcMain.handle('project:read', async (e, file) => fsp.readFile(file, 'utf8'));
ipcMain.handle('project:openDialog', async () => {
  const r = await dialog.showOpenDialog(win, { title: 'Open project', properties: ['openFile'], filters: [{ name: 'MixTape project', extensions: ['mixtape'] }] });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle('project:saveAsDialog', async (e, name) => {
  const r = await dialog.showSaveDialog(win, { title: 'Save project as', defaultPath: path.join(projectsDir(), (name || 'Untitled') + '.mixtape'), filters: [{ name: 'MixTape project', extensions: ['mixtape'] }] });
  return r.canceled ? null : r.filePath;
});
ipcMain.handle('project:list', async () => {
  try {
    const dir = projectsDir();
    const files = (await fsp.readdir(dir)).filter((f) => f.endsWith('.mixtape'));
    const out = [];
    for (const f of files) {
      const p = path.join(dir, f);
      try {
        const st = await fsp.stat(p);
        const j = JSON.parse(await fsp.readFile(p, 'utf8'));
        out.push({ path: p, name: j.name || f, mtime: st.mtimeMs, thumb: j.thumb || null, duration: j.durationCache || 0, width: j.width, height: j.height, fps: j.fps });
      } catch { /* skip broken */ }
    }
    return out.sort((a, b) => b.mtime - a.mtime);
  } catch { return []; }
});
ipcMain.handle('lut:pick', async () => {
  const r = await dialog.showOpenDialog(win, { title: 'Choose a LUT', properties: ['openFile'], filters: [{ name: 'LUT (.cube)', extensions: ['cube'] }] });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle('project:trash', async (e, file) => { if (file && file.endsWith('.mixtape')) await shell.trashItem(file); return true; });

// ---------- IPC: collaboration (collab.js) ----------
// Media files a friend sends during a shared session are written to Documents\MixTape\Shared media. The name
// comes from the other computer, so only its file name part is kept, cleaned, and it must be a media type.
function sharedMediaDir() { return path.join(app.getPath('documents'), 'MixTape', 'Shared media'); }
const ALL_MEDIA_EXT = new Set([...MEDIA_EXT.video, ...MEDIA_EXT.audio, ...MEDIA_EXT.image, 'glb', 'obj', 'fbx', 'stl']); // models too (a .blend arrives as its converted .glb)
function cleanSharedName(name) {
  let n = path.basename(String(name || '')).replace(/[\\/:*?"<>|\x00-\x1f]/g, '').replace(/^[.\s]+|[.\s]+$/g, '').slice(-120);
  const ext = path.extname(n).slice(1).toLowerCase();
  if (!n || !ALL_MEDIA_EXT.has(ext)) return null;
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(n)) n = `_${n}`;
  return n;
}
const incoming = new Map(); // token → { stream, part, file, size, written }
ipcMain.handle('collab:fileFind', async (e, name, size) => {
  const n = cleanSharedName(name);
  if (!n) return null;
  const file = path.join(sharedMediaDir(), n);
  try { const st = await fsp.stat(file); return st.size === Number(size) ? file : null; } catch { return null; }
});
ipcMain.handle('collab:fileOpen', async (e, name, size) => {
  const n = cleanSharedName(name);
  size = Number(size);
  if (!n) throw new Error('Not a media file name');
  if (!Number.isFinite(size) || size <= 0 || size > 64 * 1024 ** 3) throw new Error('Bad file size');
  const dir = sharedMediaDir();
  await fsp.mkdir(dir, { recursive: true });
  const ext = path.extname(n); const stem = n.slice(0, -ext.length);
  let file; let i = 0;
  do { file = path.join(dir, i ? `${stem} (${i})${ext}` : n); i++; } while (fs.existsSync(file) || fs.existsSync(file + '.part'));
  const part = file + '.part';
  const stream = fs.createWriteStream(part);
  const token = crypto.randomUUID();
  incoming.set(token, { stream, part, file, size, written: 0 });
  return token;
});
ipcMain.handle('collab:fileWrite', async (e, token, data) => {
  const f = incoming.get(token);
  if (!f) throw new Error('No such transfer');
  const buf = Buffer.from(data);
  if (f.written + buf.length > f.size) throw new Error('More data than the file size');
  f.written += buf.length;
  if (!f.stream.write(buf)) await new Promise((r) => f.stream.once('drain', r));
  return f.written;
});
ipcMain.handle('collab:fileDone', async (e, token) => {
  const f = incoming.get(token);
  if (!f) throw new Error('No such transfer');
  incoming.delete(token);
  await new Promise((r) => f.stream.end(r));
  if (f.written !== f.size) { await fsp.unlink(f.part).catch(() => {}); throw new Error('The file arrived incomplete'); }
  await fsp.rename(f.part, f.file);
  return f.file;
});
ipcMain.handle('collab:fileAbort', async (e, token) => {
  const f = incoming.get(token);
  if (!f) return false;
  incoming.delete(token);
  await new Promise((r) => f.stream.end(r));
  await fsp.unlink(f.part).catch(() => {});
  return true;
});
ipcMain.handle('collab:sharedFolder', async () => { await fsp.mkdir(sharedMediaDir(), { recursive: true }); return shell.openPath(sharedMediaDir()); });

// ---------- IPC: built-in SFX ----------
ipcMain.handle('sfx:list', async () => {
  try { return (await fsp.readdir(sfxDir())).filter((f) => f.endsWith('.wav')).map((f) => path.join(sfxDir(), f)); } catch { return []; }
});
ipcMain.handle('sfx:save', async (e, name, data) => {
  await fsp.mkdir(sfxDir(), { recursive: true });
  const p = path.join(sfxDir(), name.replace(/[\\/:*?"<>|]/g, '') + '.wav');
  await fsp.writeFile(p, Buffer.from(data));
  return p;
});

// ---------- IPC: saved layer presets (userData/presets/<id>.json) ----------
function presetDir() { return path.join(app.getPath('userData'), 'presets'); }
const presetFile = (id) => {
  if (!/^[a-z0-9_-]{1,64}$/i.test(String(id))) throw new Error('Bad preset id');
  return path.join(presetDir(), `${id}.json`);
};
ipcMain.handle('presets:list', async () => {
  try {
    const out = [];
    for (const f of (await fsp.readdir(presetDir())).filter((x) => x.endsWith('.json'))) {
      try { out.push(JSON.parse(await fsp.readFile(path.join(presetDir(), f), 'utf8'))); } catch { /* skip broken */ }
    }
    return out.sort((a, b) => (b.created || 0) - (a.created || 0));
  } catch { return []; }
});
ipcMain.handle('presets:save', async (e, preset) => {
  await fsp.mkdir(presetDir(), { recursive: true });
  await fsp.writeFile(presetFile(preset.id), JSON.stringify(preset));
  return true;
});
// The placeholder pictures of the transition mini-editor (userData/transitions), overwritten each time.
ipcMain.handle('transitions:sample', async (e, name, data) => {
  const dir = path.join(app.getPath('userData'), 'transitions');
  await fsp.mkdir(dir, { recursive: true });
  const file = path.join(dir, `${String(name).replace(/[^a-z0-9-]/gi, '')}.png`);
  await fsp.writeFile(file, Buffer.from(data));
  return file;
});
ipcMain.handle('presets:delete', async (e, id) => { try { await shell.trashItem(presetFile(id)); } catch { /* already gone */ } return true; });

// ---------- IPC: session log (opt-in; Documents\MixTape\Session logs\session-<date>_<time>.jsonl) ----------
// One JSON line per action. Written only to this computer; turning the log off keeps the files.
// (the self-test writes its log into its own folder, not among your real session logs)
const sessionLogDir = () => (SELFTEST ? path.join(SELFTEST.split('=').slice(1).join('='), 'Session logs') : path.join(app.getPath('documents'), 'MixTape', 'Session logs'));
ipcMain.handle('sessionlog:start', async () => {
  await fsp.mkdir(sessionLogDir(), { recursive: true });
  const d = new Date(); const p2 = (n) => String(n).padStart(2, '0');
  const stem = `session-${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}_${p2(d.getHours())}-${p2(d.getMinutes())}-${p2(d.getSeconds())}`;
  return path.join(sessionLogDir(), `${stem}.jsonl`);
});
ipcMain.handle('sessionlog:append', async (e, file, lines) => {
  if (path.dirname(String(file)) !== sessionLogDir() || !/\.jsonl$/.test(file)) throw new Error('Bad log file');
  await fsp.appendFile(file, lines.map((l) => `${l}\n`).join(''), 'utf8');
  return true;
});
ipcMain.handle('sessionlog:folder', async () => { await fsp.mkdir(sessionLogDir(), { recursive: true }); return shell.openPath(sessionLogDir()); });

// ---------- IPC: effect preview cache (userData/fxpreviews) ----------
const previewDir = () => path.join(app.getPath('userData'), 'fxpreviews');
ipcMain.handle('previews:read', async (e, name) => {
  try { return new Uint8Array(await fsp.readFile(path.join(previewDir(), path.basename(name)))); } catch { return null; }
});
// Cache files from older preview versions are dropped (they are regenerated on demand).
ipcMain.handle('previews:prune', async (e, keepSuffix) => {
  try { for (const f of await fsp.readdir(previewDir())) if (!f.endsWith(`${keepSuffix}.webp`)) await fsp.unlink(path.join(previewDir(), f)).catch(() => {}); } catch { /* no cache yet */ }
  return true;
});
ipcMain.handle('previews:write', async (e, name, data) => {
  await fsp.mkdir(previewDir(), { recursive: true });
  await fsp.writeFile(path.join(previewDir(), path.basename(name)), Buffer.from(data));
  return true;
});

// ---------- IPC: export ----------
const ENCODERS = [
  { id: 'libx264', codec: 'h264', label: 'H.264 (CPU, x264)' },
  { id: 'h264_amf', codec: 'h264', label: 'H.264 (AMD GPU)' },
  { id: 'h264_nvenc', codec: 'h264', label: 'H.264 (NVIDIA GPU)' },
  { id: 'h264_qsv', codec: 'h264', label: 'H.264 (Intel GPU)' },
  { id: 'libx265', codec: 'hevc', label: 'H.265/HEVC (CPU, x265)' },
  { id: 'hevc_amf', codec: 'hevc', label: 'H.265/HEVC (AMD GPU)' },
  { id: 'hevc_nvenc', codec: 'hevc', label: 'H.265/HEVC (NVIDIA GPU)' },
  { id: 'hevc_qsv', codec: 'hevc', label: 'H.265/HEVC (Intel GPU)' },
  { id: 'prores_ks', codec: 'prores', label: 'Apple ProRes 422 HQ' },
  { id: 'prores_4444', codec: 'prores4444', label: 'Apple ProRes 4444 (keeps transparency)' },
  { id: 'libvpx-vp9', codec: 'vp9', label: 'VP9 (CPU, libvpx, keeps transparency)' },
];
// Pixel format given to each codec; the ones with "a" carry an alpha channel.
const PIXFMT = { prores: 'yuv422p10le', prores4444: 'yuva444p10le', vp9: 'yuva420p' };
const pixFmt = (codec) => PIXFMT[codec] || 'yuv420p';
let encoderCache = null;
ipcMain.handle('export:encoders', async () => {
  if (!FFMPEG) return [];
  if (encoderCache) return encoderCache;
  const results = await Promise.all(ENCODERS.map(async (enc) => {
    const r = await run(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=black:s=1280x720:r=30:d=0.2', '-frames:v', '2', ...encoderArgs(enc.id, 8000), '-pix_fmt', pixFmt(enc.codec), '-f', 'null', '-'], { timeout: 15000 });
    // Hardware encoders have a size limit (H.264: 4096 wide on most cards); report it so the dialog can fall back.
    return r.code === 0 ? { ...enc, gpu: !enc.id.startsWith('lib') && !enc.id.startsWith('prores'), maxWidth: enc.codec === 'h264' && !enc.id.startsWith('lib') ? 4096 : 8192 } : null;
  }));
  encoderCache = results.filter(Boolean);
  return encoderCache;
});
ipcMain.handle('export:pickPath', async (e, name, ext) => {
  const r = await dialog.showSaveDialog(win, {
    title: 'Export video', defaultPath: path.join(app.getPath('videos'), `${name}.${ext}`),
    filters: [{ name: ext.toUpperCase(), extensions: [ext] }],
  });
  return r.canceled ? null : r.filePath;
});
ipcMain.handle('export:defaultPath', async (e, name, ext) => {
  const dir = app.getPath('videos');
  let n = 0; let p;
  do { p = path.join(dir, (n ? `${name} (${n})` : name) + '.' + ext); n++; } while (fs.existsSync(p));
  return p;
});

function atempoChain(speed) {
  const parts = [];
  let s = speed;
  while (s > 2.0) { parts.push('atempo=2.0'); s /= 2.0; }
  while (s < 0.5) { parts.push('atempo=0.5'); s /= 0.5; }
  if (Math.abs(s - 1) > 1e-4) parts.push(`atempo=${s.toFixed(6)}`);
  return parts;
}

// ---------- audio effects for export (same chain as src/js/audiofx.js in the preview) ----------
let ffFilters = null;
async function ensureFilters() {
  if (ffFilters || !FFMPEG) return ffFilters || new Set();
  const r = await run(FFMPEG, ['-hide_banner', '-filters'], { timeout: 15000 });
  ffFilters = new Set((r.out || '').split('\n').map((l) => (l.trim().split(/\s+/)[1] || '')).filter(Boolean));
  return ffFilters;
}
function mulberry32(a) {
  return () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
function reverbIR(size, sr) {
  const len = Math.max(1, Math.round(size * sr));
  return [0x1234567, 0x7654321].map((seed) => {
    const rnd = mulberry32(seed);
    const d = new Float32Array(len);
    let e = 0;
    for (let i = 0; i < len; i++) { const v = (rnd() * 2 - 1) * Math.exp((-6.9 * i) / len); d[i] = v; e += v * v; }
    const k = 1 / Math.sqrt(e);
    for (let i = 0; i < len; i++) d[i] *= k;
    return d;
  });
}
function reverbFile(size) {
  const f = path.join(os.tmpdir(), `mixtape-ir-${size.toFixed(2)}.wav`);
  if (fs.existsSync(f)) return f;
  const [l, r] = reverbIR(size, 48000);
  const n = l.length; const data = Buffer.alloc(n * 8);
  for (let i = 0; i < n; i++) { data.writeFloatLE(l[i], i * 8); data.writeFloatLE(r[i], i * 8 + 4); }
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8); h.write('fmt ', 12); h.writeUInt32LE(16, 16);
  h.writeUInt16LE(3, 20); h.writeUInt16LE(2, 22); h.writeUInt32LE(48000, 24); h.writeUInt32LE(48000 * 8, 28); h.writeUInt16LE(8, 32); h.writeUInt16LE(32, 34);
  h.write('data', 36); h.writeUInt32LE(data.length, 40);
  fs.writeFileSync(f, Buffer.concat([h, data]));
  return f;
}
// ---------- keyframed audio (automation) ----------
// pts: [[t, value], ...] straight pieces, t in seconds from the start of the exported part (see tracePoints in
// keyframes.js). As an ffmpeg expression of t: one term per piece, so long lists don't nest deeply.
function autoExpr(pts, n) {
  if (!pts || !pts.length) return '0';
  if (pts.length === 1) return n(pts[0][1]);
  const last = pts[pts.length - 1];
  const terms = [`lt(t,${n(pts[0][0])})*${n(pts[0][1])}`];
  for (let i = 0; i < pts.length - 1; i++) {
    const [t0, v0] = pts[i]; const [t1, v1] = pts[i + 1];
    if (t1 - t0 < 1e-6) continue;
    terms.push(`gte(t,${n(t0)})*lt(t,${n(t1)})*(${n(v0)}+${n(v1 - v0)}*(t-${n(t0)})/${n(t1 - t0)})`);
  }
  terms.push(`gte(t,${n(last[0])})*${n(last[1])}`);
  return terms.join('+');
}
function autoAt(pts, t) {
  if (t <= pts[0][0]) return pts[0][1];
  for (let i = 0; i < pts.length - 1; i++) {
    const [t0, v0] = pts[i]; const [t1, v1] = pts[i + 1];
    if (t <= t1) return t1 - t0 < 1e-9 ? v1 : v0 + ((v1 - v0) * (t - t0)) / (t1 - t0);
  }
  return pts[pts.length - 1][1];
}
// Timed commands for a filter option that has no expression: the value 25 times a second while it changes.
// map turns the control's value into the option's value; timeScale turns clip seconds into the filter's own clock.
function autoCmds(pts, target, opt, map = (v) => v, timeScale = 1) {
  const out = []; let prev = null;
  const t1 = pts[pts.length - 1][0];
  const times = [];
  for (let t = 0; t < t1; t += 0.04) times.push(t);
  for (const [t] of pts) times.push(t);
  times.push(t1);
  times.sort((a, b) => a - b);
  for (const t of times) {
    const v = map(autoAt(pts, t));
    if (prev !== null && Math.abs(v - prev) < 1e-4) continue;
    prev = v;
    out.push(`${(t * timeScale).toFixed(4)} ${target} ${opt} ${v.toFixed(5)}`);
  }
  return out;
}
const sendCmds = (cmds) => (cmds.length ? [`asendcmd=c='${cmds.join(';')}'`] : []);

// Speed and pitch. Pitch follows speed like a record when fx.followSpeed is on; fx.pitch adds semitones.
// Keyframed pitch needs the rubberband filter (it takes new pitch values while it runs); without it the start value is kept.
function speedPitchChain(speed, fx, filters, id = 0) {
  const pf = (p) => Math.pow(2, (p || 0) / 12) * (fx && fx.followSpeed ? speed : 1);
  const f = fx ? pf(fx.pitch) : 1;
  const keyed = !!(fx && fx.auto && fx.auto.pitch) && filters.has('rubberband') && speed >= 0.01 && speed <= 100;
  if (keyed) {
    const name = `rubberband@p${id}`;
    return [...sendCmds(autoCmds(fx.auto.pitch, name, 'pitch', pf, speed)), `${name}=tempo=${speed.toFixed(6)}:pitch=${f.toFixed(6)}:pitchq=quality`];
  }
  if (Math.abs(f - 1) < 1e-4) return atempoChain(speed);
  const onlyTape = fx.followSpeed && Math.abs(fx.pitch || 0) < 1e-4;
  if (!onlyTape && filters.has('rubberband') && speed >= 0.01 && speed <= 100) return [`rubberband=tempo=${speed.toFixed(6)}:pitch=${f.toFixed(6)}:pitchq=quality`];
  return ['aresample=48000', `asetrate=${Math.round(48000 * f)}`, 'aresample=48000', ...atempoChain(speed / f)];
}
// Effects after the format step. Keyframed EQ controls always get their filter, named so timed commands can reach it.
function audioFxChain(fx, n, id = 0) {
  const c = []; const cmds = []; const A = fx.auto || {};
  const named = (kind, key, opt) => { if (!A[key]) return kind; const name = `${kind}@${key}${id}`; cmds.push(...autoCmds(A[key], name, opt)); return name; };
  if (fx.lowCut > 20.5 || A.lowCut) c.push(`${named('highpass', 'lowCut', 'f')}=f=${n(fx.lowCut)}:p=2:t=q:w=0.7071`);
  if (fx.highCut < 19999 || A.highCut) c.push(`${named('lowpass', 'highCut', 'f')}=f=${n(fx.highCut)}:p=2:t=q:w=0.7071`);
  if (fx.bass || A.bass) c.push(`${named('lowshelf', 'bass', 'g')}=f=100:g=${n(fx.bass)}:t=q:w=0.7071`);
  if (fx.mid || A.mid) c.push(`${named('equalizer', 'mid', 'g')}=f=1000:t=q:w=1:g=${n(fx.mid)}`);
  if (fx.treble || A.treble) c.push(`${named('highshelf', 'treble', 'g')}=f=3000:g=${n(fx.treble)}:t=q:w=0.7071`);
  c.unshift(...sendCmds(cmds));
  if (fx.drive > 0) { const K = 1 + 30 * fx.drive; const t = Math.tanh(K); c.push(`aeval=exprs=tanh(${n(K)}*val(0))/${n(t)}|tanh(${n(K)}*val(1))/${n(t)}:c=same`); }
  if (fx.compress) c.push('acompressor=threshold=0.0631:ratio=4:attack=5:release=200:knee=2:makeup=2');
  if (fx.denoise) c.push('afftdn=nr=12:nf=-45');
  return c;
}
function audioFxTail(fx, n) {
  const c = [];
  if (fx.echo > 0) {
    const delays = []; const decays = [];
    for (let k = 1; k <= 12; k++) { const g = fx.echo * Math.pow(fx.echoFeedback, k - 1); if (k > 1 && g < 0.01) break; delays.push(Math.round(fx.echoDelay * 1000 * k)); decays.push(n(Math.min(1, g))); if (fx.echoFeedback <= 0) break; }
    c.push(`aecho=in_gain=1:out_gain=1:delays=${delays.join('|')}:decays=${decays.join('|')}`);
  }
  const bl = Math.min(1, 1 - fx.balance); const br = Math.min(1, 1 + fx.balance);
  if (fx.auto && fx.auto.balance) { const B = autoExpr(fx.auto.balance, n); c.push(`aeval=exprs='val(0)*min(1,1-(${B}))|val(1)*min(1,1+(${B}))':c=same`); }
  else if (Math.abs(fx.balance) > 1e-3) c.push(`pan=stereo|c0=${n(bl)}*c0|c1=${n(br)}*c1`);
  if (fx.pan8d > 0) c.push(`apulsator=mode=sine:hz=${n(fx.pan8dRate)}:amount=${n(fx.pan8d)}:offset_l=0:offset_r=0.5`);
  return c;
}

// Per-encoder settings (also used by the encoder check, so a card that rejects them is not offered).
function encoderArgs(enc, kbps, preset) {
  const a = ['-c:v', enc];
  const rate = ['-b:v', `${kbps}k`, '-maxrate', `${Math.round(kbps * 1.5)}k`, '-bufsize', `${kbps * 2}k`];
  if (enc === 'libx264') a.push('-preset', preset || 'medium', '-profile:v', 'high', ...rate);
  else if (enc === 'libx265') a.push('-preset', preset || 'medium', ...rate, '-tag:v', 'hvc1', '-x265-params', 'log-level=error');
  else if (enc.endsWith('_amf')) a.push('-quality', 'quality', '-rc', 'vbr_peak', '-b:v', `${kbps}k`, '-maxrate', `${Math.round(kbps * 1.5)}k`);
  else if (enc.endsWith('_nvenc')) a.push('-preset', 'p5', '-tune', 'hq', '-rc', 'vbr', ...rate, '-spatial-aq', '1', ...(enc === 'h264_nvenc' ? ['-profile:v', 'high'] : []));
  else if (enc.endsWith('_qsv')) a.push('-b:v', `${kbps}k`, '-maxrate', `${Math.round(kbps * 1.5)}k`);
  else if (enc === 'prores_ks') a.push('-profile:v', '3', '-vendor', 'apl0');
  else if (enc === 'prores_4444') { a[1] = 'prores_ks'; a.push('-profile:v', '4', '-vendor', 'apl0', '-alpha_bits', '16'); }
  else if (enc === 'libvpx-vp9') a.push('-b:v', `${kbps}k`, '-deadline', 'good', '-cpu-used', '4', '-row-mt', '1', '-tile-columns', '2');
  return a;
}

function buildExportArgs(o, filterFile) {
  const n = (x) => Number(x).toFixed(6);
  const args = ['-y', '-hide_banner', '-loglevel', 'error', '-nostats'];
  args.push('-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${o.width}x${o.height}`, '-framerate', String(o.fps), '-i', 'pipe:0');
  const segs = o.audio || [];
  segs.forEach((s) => args.push('-i', s.path));
  let nextInput = segs.length + 1;
  const vfmt = pixFmt(o.codec);
  // RGB to YUV with the HD (BT.709) matrix; tagged below, or players guess and shift the colours.
  // setparams: newer ffmpeg takes the tags from the frames and drops the -color_primaries and -color_trc flags.
  const filters = [`[0:v]vflip,scale=out_color_matrix=bt709:out_range=tv,format=${vfmt},setparams=colorspace=bt709:color_primaries=bt709:color_trc=bt709:range=tv[vout]`];
  const ff = ffFilters || new Set();
  if (segs.length) {
    const labels = [];
    segs.forEach((s, i) => {
      const srcLen = s.dur * s.speed;
      const fx = s.fx || null;
      const chain = [`atrim=start=${n(s.in)}:end=${n(s.in + srcLen)}`, 'asetpts=PTS-STARTPTS', ...speedPitchChain(s.speed, fx, ff, i),
        'aformat=sample_rates=48000:channel_layouts=stereo', ...(fx ? audioFxChain(fx, n, i) : [])];
      const tail = [];
      tail.push(...(fx ? audioFxTail(fx, n) : []), s.volAuto ? `volume=volume='${autoExpr(s.volAuto, n)}':eval=frame` : `volume=${n(s.volume)}`);
      // the fades run on the clip's own time, so a part that begins or ends inside a fade keeps its level
      if (s.fadeIn > 0 || s.fadeOut > 0) {
        if (s.cut > 0) tail.push(`asetpts=PTS+${n(s.cut)}/TB`);
        if (s.fadeIn > 0) tail.push(`afade=t=in:st=0:d=${n(s.fadeIn)}`);
        if (s.fadeOut > 0) tail.push(`afade=t=out:st=${n(Math.max(0, s.clipDur - s.fadeOut))}:d=${n(s.fadeOut)}`);
        if (s.cut > 0) tail.push(`asetpts=PTS-${n(s.cut)}/TB`);
      }
      tail.push(`atrim=end=${n(s.dur)}`);
      const ms = Math.max(0, Math.round(s.start * 1000));
      // adelay after a trim leaves broken time stamps, and one such sound silenced the whole export: count them anew
      if (ms > 0) tail.push(`adelay=delays=${ms}:all=1`, 'asetpts=N/SR/TB');
      const revAuto = fx && fx.auto && fx.auto.reverb;
      if (fx && (fx.reverb > 0 || revAuto)) {
        const ir = nextInput++;
        args.push('-i', reverbFile(fx.room));
        filters.push(`[${i + 1}:a]${chain.join(',')},asplit=2[d${i}][w${i}]`);
        if (revAuto) { // the wet and dry levels follow the keyframes
          const R = autoExpr(revAuto, n);
          filters.push(`[w${i}][${ir}:a]afir=irnorm=-1:irgain=1,volume=volume='${R}':eval=frame[r${i}]`);
          filters.push(`[d${i}]volume=volume='1-(${R})':eval=frame[dv${i}]`);
          filters.push(`[dv${i}][r${i}]amix=inputs=2:weights='1 1':normalize=0:duration=first,${tail.join(',')}[a${i}]`);
        } else {
          filters.push(`[w${i}][${ir}:a]afir=irnorm=-1:irgain=1[r${i}]`);
          filters.push(`[d${i}][r${i}]amix=inputs=2:weights='${n(1 - fx.reverb)} ${n(fx.reverb)}':normalize=0:duration=first,${tail.join(',')}[a${i}]`);
        }
      } else filters.push(`[${i + 1}:a]${[...chain, ...tail].join(',')}[a${i}]`);
      labels.push(`[a${i}]`);
    });
    // silence up to the end of the video. Without a length apad never ends, and ffmpeg then sometimes hung for good
    filters.push(`${labels.join('')}amix=inputs=${segs.length}:duration=longest:normalize=0:dropout_transition=0,apad=whole_dur=${n(o.duration)}[aout]`);
  }
  const graph = filters.join(';');
  if (graph.length > 6000) { fs.writeFileSync(filterFile, graph); args.push('-/filter_complex', filterFile); }
  else args.push('-filter_complex', graph);
  args.push('-map', '[vout]');
  if (segs.length) args.push('-map', '[aout]');

  const kbps = Math.round(o.bitrateMbps * 1000);
  args.push(...encoderArgs(o.encoder, kbps, o.preset));
  if (o.codec === 'hevc' && !o.encoder.startsWith('libx265')) args.push('-tag:v', 'hvc1');
  args.push('-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv');
  args.push('-r', String(o.fps), '-g', String(Math.max(1, Math.round(o.fps * 2))));
  if (segs.length) {
    if (o.format === 'webm') args.push('-c:a', 'libopus', '-b:a', '256k', '-ar', '48000');
    else args.push('-c:a', o.format === 'mov' && o.codec.startsWith('prores') ? 'pcm_s16le' : 'aac', '-b:a', '320k', '-ar', '48000');
  }
  // VP9 keeps its alpha in a side channel that only some players read; tag it so they do
  if (o.codec === 'vp9') args.push('-metadata:s:v:0', 'alpha_mode=1');
  args.push('-t', String(o.duration));
  if (o.format === 'mp4' || o.format === 'mov') args.push('-movflags', '+faststart');
  args.push(o.output);
  return args;
}

const jobs = new Map();
let jobSeq = 0;
ipcMain.handle('export:start', async (e, o) => {
  if (!FFMPEG) throw new Error('ffmpeg was not found. Use Settings > Locate ffmpeg.');
  await fsp.mkdir(path.dirname(o.output), { recursive: true });
  const id = ++jobSeq;
  const filterFile = path.join(os.tmpdir(), `mixtape-filter-${process.pid}-${id}.txt`);
  await ensureFilters();
  // written beside the target and moved over it at the end, so a cancelled or failed export leaves an older video alone
  const ext = path.extname(o.output);
  const part = `${o.output.slice(0, o.output.length - ext.length)}.exporting-${process.pid}-${id}${ext}`;
  const args = buildExportArgs({ ...o, output: part }, filterFile);
  const proc = spawn(FFMPEG, args, { windowsHide: true });
  const job = { proc, err: '', dead: false, exit: null, output: o.output, part, filterFile, args };
  job.exit = new Promise((resolve) => {
    proc.on('error', (er) => { job.dead = true; job.err += String(er); resolve(-1); });
    proc.on('close', (code) => { job.dead = true; resolve(code); });
  });
  proc.stderr.on('data', (d) => { job.err += d; if (job.err.length > 20000) job.err = job.err.slice(-20000); });
  proc.stdin.on('error', (er) => { job.err += '\n' + String(er); });
  jobs.set(id, job);
  return id;
});
ipcMain.handle('export:frame', (e, id, data) => new Promise((resolve, reject) => {
  const job = jobs.get(id);
  if (!job || job.dead) { reject(new Error('Encoder stopped: ' + (job ? job.err.slice(-800) : 'no job'))); return; }
  const buf = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  const ok = job.proc.stdin.write(buf);
  if (ok) resolve(true);
  else {
    const onDrain = () => { job.proc.removeListener('close', onClose); resolve(true); };
    const onClose = () => { job.proc.stdin.removeListener('drain', onDrain); reject(new Error('Encoder stopped: ' + job.err.slice(-800))); };
    job.proc.stdin.once('drain', onDrain);
    job.proc.once('close', onClose);
  }
}));
ipcMain.handle('export:finish', async (e, id) => {
  const job = jobs.get(id);
  if (!job) return { ok: false, error: 'no job' };
  job.proc.stdin.end();
  const code = await job.exit;
  jobs.delete(id);
  fsp.unlink(job.filterFile).catch(() => {});
  let size = 0;
  try { size = (await fsp.stat(job.part)).size; } catch { /* none */ }
  if (code !== 0 || !size) {
    fsp.unlink(job.part).catch(() => {});
    return { ok: false, code, size, error: job.err.slice(-1500) || 'The encoder wrote no video.', output: job.output };
  }
  try { await fsp.rename(job.part, job.output); } catch (err) {
    return { ok: false, code, size, error: `The video is finished, but it could not replace ${job.output} (${err.code || err.message}). Another program may have that file open.\nYour new video is here: ${job.part}`, output: job.part };
  }
  return { ok: true, code, size, error: '', output: job.output };
});
ipcMain.handle('export:cancel', async (e, id) => {
  const job = jobs.get(id);
  if (!job) return true;
  try { job.proc.stdin.destroy(); } catch { /* ignore */ }
  job.proc.kill('SIGKILL');
  await job.exit;
  jobs.delete(id);
  await fsp.unlink(job.part).catch(() => {});
  fsp.unlink(job.filterFile).catch(() => {});
  return true;
});

// ---------- frame interpolation and enhancement (tools.js) ----------
require('./tools.js')({ ipcMain, app, dialog, shell, getWin: () => win, getFfmpeg: () => FFMPEG, readSettings, writeSettings, probeFile });
// ---------- background removal (bgremove.js) ----------
require('./bgremove.js')({ ipcMain, app, dialog, nativeImage, getWin: () => win });
require('./beatmodel.js')({ ipcMain, app, getWin: () => win });
require('./packs.js')({ ipcMain, app, dialog, getWin: () => win });
require('./blend.js')({ ipcMain, app, dialog, getWin: () => win, readSettings, writeSettings });
require('./updater.js')({ ipcMain, app, shell, net, getWin: () => win, readSettings, writeSettings, selftest: !!SELFTEST });
// ---------- plugins (plugins.js): optional add-ons from %APPDATA%\MixTape\plugins ----------
const pluginFiles = require('./plugins.js')({ ipcMain, app, dialog, shell, nativeImage, getWin: () => win, getFfmpeg: () => FFMPEG, getFfprobe: () => FFPROBE, readSettings, writeSettings, probeFile });

// ---------- self test (used for automated verification) ----------
const selftestDir = () => SELFTEST.split('=').slice(1).join('=');
ipcMain.handle('selftest:resize', async (e, w, h) => {
  if (!SELFTEST) return false;
  win.setMinimumSize(800, 600);
  win.setContentSize(Math.round(w), Math.round(h));
  return true;
});
ipcMain.handle('selftest:shot', async (e, name) => {
  if (!SELFTEST) return false;
  const img = await win.webContents.capturePage();
  await fsp.writeFile(path.join(selftestDir(), path.basename(name)), img.toPNG());
  return true;
});
ipcMain.handle('selftest:save', async (e, name, data) => {
  if (!SELFTEST) return false;
  await fsp.writeFile(path.join(selftestDir(), path.basename(name)), Buffer.from(data));
  return true;
});
// Decode the first frame of an exported file and report its alpha range (did transparency survive?).
ipcMain.handle('selftest:alpha', async (e, file) => {
  if (!SELFTEST || !FFMPEG || !FFPROBE) return null;
  const pr = await run(FFPROBE, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=codec_name,pix_fmt:stream_tags', '-of', 'json', file]);
  let probe = null; try { probe = JSON.parse(pr.out).streams[0]; } catch { /* ignore */ }
  // ffmpeg's own VP9 decoder drops the alpha channel; libvpx keeps it
  const vp9 = probe && probe.codec_name === 'vp9';
  const raw = path.join(os.tmpdir(), `mixtape-alpha-${process.pid}.raw`);
  const r = await run(FFMPEG, ['-y', '-v', 'error', ...(vp9 ? ['-c:v', 'libvpx-vp9'] : []), '-i', file, '-frames:v', '1', '-vf', 'scale=64:36', '-f', 'rawvideo', '-pix_fmt', 'rgba', raw], { timeout: 30000 });
  if (r.code !== 0) return { probe, error: r.err };
  const b = await fsp.readFile(raw);
  await fsp.rm(raw, { force: true });
  let min = 255; let max = 0;
  for (let i = 3; i < b.length; i += 4) { min = Math.min(min, b[i]); max = Math.max(max, b[i]); }
  return { probe, min, max };
});
// One second of pure green written with a given matrix, with or without saying so in the file.
ipcMain.handle('selftest:colour', async (e, file, w, h, matrix, tag) => {
  if (!SELFTEST) return false;
  const r = await run(FFMPEG, ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', `color=c=0x00FF00:s=${w}x${h}:r=30:d=1,format=rgb24`,
    '-vf', `scale=out_color_matrix=${matrix}:out_range=tv,format=yuv420p,setparams=colorspace=${tag || 'unknown'}`, '-c:v', 'libx264', '-crf', '10', file]);
  return r.code === 0;
});
ipcMain.handle('selftest:report', async (e, report) => {
  if (!SELFTEST) return false;
  const dir = selftestDir();
  await fsp.writeFile(path.join(dir, 'selftest-report.json'), JSON.stringify(report, null, 2));
  setTimeout(() => app.quit(), 300);
  return true;
});
