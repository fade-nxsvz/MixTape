// Background removal: runs a salient-object model with ONNX Runtime, plus Segment Anything for click-to-select.
// GPU through DirectML (any DirectX 12 card: NVIDIA, AMD, Intel), CPU as the fallback.
// The model gives a soft mask of the main subject; the renderer's cutout editor refines it.
const path = require('path');
const fs = require('fs');
const fsp = fs.promises;
const { execFile } = require('child_process');

const BASE = 'https://github.com/danielgatis/rembg/releases/download/v0.0.0/';
const IMN = { mean: [0.485, 0.456, 0.406], std: [0.229, 0.224, 0.225] };
// sigmoid: the model's output is already a 0..1 probability, so it is used as is (not stretched to its own min..max).
const MODELS = {
  toonout: { label: 'Drawn art and anime (ToonOut)', sizeMB: 470, size: 1024, ...IMN, sigmoid: true, url: 'https://huggingface.co/sprited/birefnet-toonout-onnx/resolve/main/birefnet-toonout-fp16.onnx', src: 'Hugging Face, sprited/birefnet-toonout-onnx (MIT)' },
  'isnet-general-use': { label: 'Photos (ISNet)', sizeMB: 170, size: 1024, mean: [0.5, 0.5, 0.5], std: [1, 1, 1] },
  u2net_human_seg: { label: 'People (U2-Net human)', sizeMB: 168, size: 320, ...IMN },
  silueta: { label: 'Balanced (Silueta)', sizeMB: 42, size: 320, ...IMN },
  u2netp: { label: 'Fast (U2-Net small)', sizeMB: 4.4, size: 320, ...IMN },
};
// Segment Anything 2.1 (Meta, Apache 2.0), small: an image encoder run once per picture, and a prompt decoder run per click.
const SAM = {
  label: 'Click to select (Segment Anything 2.1)', sizeMB: 136, size: 1024,
  url: 'https://huggingface.co/vietanhdev/segment-anything-2.1-onnx-models/resolve/main/sam2.1_hiera_small_20260221.zip',
  src: 'Hugging Face, vietanhdev/segment-anything-2.1-onnx-models (Apache 2.0)',
  encoder: 'sam2.1_hiera_small.encoder.onnx', decoder: 'sam2.1_hiera_small.decoder.onnx',
};

module.exports = function initBgRemove({ ipcMain, app, dialog, nativeImage, getWin }) {
  const dir = () => path.join(app.getPath('userData'), 'engines', 'rembg');
  const file = (id) => path.join(dir(), `${id}.onnx`);
  const send = (...a) => { const w = getWin(); if (w && !w.isDestroyed()) w.webContents.send(...a); };
  let ort = null; let ortError = '';
  const runtime = () => {
    if (ort || ortError) return ort;
    try { ort = require('onnxruntime-node'); } catch (e) { ortError = String(e.message || e); }
    return ort;
  };

  const samDir = () => path.join(app.getPath('userData'), 'engines', 'sam');
  const samInstalled = () => fs.existsSync(path.join(samDir(), SAM.encoder)) && fs.existsSync(path.join(samDir(), SAM.decoder));
  ipcMain.handle('bg:status', async () => {
    runtime();
    return {
      runtime: !!ort, runtimeError: ortError, provider: lastProvider,
      models: Object.entries(MODELS).map(([id, m]) => ({ id, label: m.label, sizeMB: m.sizeMB, src: m.src || 'GitHub, danielgatis/rembg; a community model with no licence stated for its weights', installed: fs.existsSync(file(id)) })),
      sam: { label: SAM.label, sizeMB: SAM.sizeMB, src: SAM.src, installed: samInstalled() },
    };
  });

  async function download(url, dest, tag, sizeMB) {
    const part = dest + '.part';
    try {
      const res = await fetch(url, { redirect: 'follow' });
      if (!res.ok || !res.body) throw new Error(`Download failed (HTTP ${res.status})`);
      const total = Number(res.headers.get('content-length')) || sizeMB * 1048576;
      const out = fs.createWriteStream(part);
      let got = 0; let lastSent = 0;
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        got += value.length;
        if (!out.write(Buffer.from(value))) await new Promise((r) => out.once('drain', r));
        if (got - lastSent > 524288) { lastSent = got; send('engines:progress', tag, { phase: 'Downloading', pct: got / total, got, total }); }
      }
      await new Promise((r, j) => out.end((er) => (er ? j(er) : r())));
      if (got < 1e6) throw new Error('The download was too small');
      await fsp.rename(part, dest);
    } finally { fsp.unlink(part).catch(() => {}); }
  }

  let installing = null;
  ipcMain.handle('bg:install', async (e, id) => {
    const M = MODELS[id];
    if (!M) throw new Error('Unknown model');
    if (installing) throw new Error('Another download is running');
    installing = id;
    try {
      await fsp.mkdir(dir(), { recursive: true });
      await download(M.url || BASE + id + '.onnx', file(id), `bg-${id}`, M.sizeMB);
      return true;
    } finally { installing = null; }
  });
  ipcMain.handle('sam:install', async () => {
    if (installing) throw new Error('Another download is running');
    installing = 'sam';
    const zip = path.join(samDir(), 'sam.zip');
    try {
      await fsp.mkdir(samDir(), { recursive: true });
      await download(SAM.url, zip, 'bg-sam', SAM.sizeMB);
      send('engines:progress', 'bg-sam', { phase: 'Unpacking', pct: 1 });
      const tar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
      await new Promise((r, j) => execFile(tar, ['-xf', zip, '-C', samDir()], { windowsHide: true }, (er) => (er ? j(er) : r())));
      if (!samInstalled()) throw new Error('The download did not contain the model files');
      return true;
    } finally { installing = null; fsp.unlink(zip).catch(() => {}); }
  });

  // ---------- inference ----------
  const sessions = new Map();
  let lastProvider = '';
  // Sessions stay loaded once made (ToonOut takes several seconds to load, then a fraction of a second per picture).
  // The promise is cached, so a warm-up and a real run asked for at once share one load.
  function sessionAt(key, f, { cpuOnly = false } = {}) {
    if (sessions.has(key)) return sessions.get(key);
    const p = (async () => {
      if (!runtime()) throw new Error(`The AI runtime did not load: ${ortError}`);
      if (!fs.existsSync(f)) throw new Error('Download the model first');
      if (!cpuOnly) {
        try { return { s: await ort.InferenceSession.create(f, { executionProviders: ['dml'], graphOptimizationLevel: 'all' }), provider: 'GPU (DirectML)' }; } catch { /* CPU below */ }
      }
      return { s: await ort.InferenceSession.create(f, { executionProviders: ['cpu'], graphOptimizationLevel: 'all' }), provider: 'CPU' };
    })();
    sessions.set(key, p);
    p.catch(() => sessions.delete(key));
    return p;
  }
  const session = (id) => sessionAt(id, file(id));
  // Load a model in the background (the cutout editor asks when it opens), so Auto cutout doesn't wait for it.
  ipcMain.handle('bg:warm', async (e, id) => {
    const t0 = Date.now();
    if (id === 'sam') { if (!samInstalled()) return false; await sessionAt('sam-enc', path.join(samDir(), SAM.encoder)); await sessionAt('sam-dec', path.join(samDir(), SAM.decoder), { cpuOnly: true }); }
    else { if (!MODELS[id] || !fs.existsSync(file(id))) return false; await session(id); }
    return { ms: Date.now() - t0 };
  });

  // One model pass. The picture fills the model's square either squashed (whole frame) or letterboxed (shape kept,
  // padded with its average edge colour), optionally mirrored. Returns a sampler: probability (0..1) at picture
  // coordinates u, v in 0..1.
  async function pass(img, M, model, { letterbox = false, flip = false } = {}) {
    const { width, height } = img.getSize();
    const S = M.size;
    let lw = S; let lh = S; let ox = 0; let oy = 0;
    if (letterbox) {
      const k = S / Math.max(width, height);
      lw = Math.max(1, Math.round(width * k)); lh = Math.max(1, Math.round(height * k));
      ox = Math.floor((S - lw) / 2); oy = Math.floor((S - lh) / 2);
    }
    const bgra = img.resize({ width: lw, height: lh, quality: 'best' }).toBitmap(); // BGRA on Windows
    let mx = 1;
    for (let i = 0; i < lw * lh; i++) mx = Math.max(mx, bgra[i * 4], bgra[i * 4 + 1], bgra[i * 4 + 2]);
    // padding: the average colour along the picture's edge, so the border doesn't read as an object
    let er = 0; let eg = 0; let eb = 0; let en = 0;
    for (let y = 0; y < lh; y++) for (let x = 0; x < lw; x++) {
      if (x && y && x < lw - 1 && y < lh - 1) continue;
      const p = (y * lw + x) * 4; er += bgra[p + 2]; eg += bgra[p + 1]; eb += bgra[p]; en++;
    }
    const pad = [er / en / mx, eg / en / mx, eb / en / mx];
    const n = S * S;
    const data = new Float32Array(3 * n);
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
      const i = y * S + x;
      const sx = x - ox; const sy = y - oy;
      let rgb = pad;
      if (sx >= 0 && sy >= 0 && sx < lw && sy < lh) {
        const p = (sy * lw + (flip ? lw - 1 - sx : sx)) * 4;
        rgb = [bgra[p + 2] / mx, bgra[p + 1] / mx, bgra[p] / mx];
      }
      for (let c = 0; c < 3; c++) data[c * n + i] = (rgb[c] - M.mean[c]) / M.std[c];
    }
    const { s, provider } = await session(model);
    lastProvider = provider;
    const out = await s.run({ [s.inputNames[0]]: new ort.Tensor('float32', data, [1, 3, S, S]) });
    const pred = out[s.outputNames[0]].data;
    let lo = 0; let hi = 1;
    if (!M.sigmoid) { lo = Infinity; hi = -Infinity; for (let y = oy; y < oy + lh; y++) for (let x = ox; x < ox + lw; x++) { const v = pred[y * S + x]; if (v < lo) lo = v; if (v > hi) hi = v; } }
    const k = hi > lo ? 1 / (hi - lo) : 0;
    const at = (px, py) => pred[Math.min(S - 1, Math.max(0, py)) * S + Math.min(S - 1, Math.max(0, px))];
    return (u, v) => { // bilinear, in the pass's own frame
      if (flip) u = 1 - u;
      const fx = ox + u * lw - 0.5; const fy = oy + v * lh - 0.5;
      const x0 = Math.floor(fx); const y0 = Math.floor(fy); const ax = fx - x0; const ay = fy - y0;
      const val = (at(x0, y0) * (1 - ax) + at(x0 + 1, y0) * ax) * (1 - ay) + (at(x0, y0 + 1) * (1 - ax) + at(x0 + 1, y0 + 1) * ax) * ay;
      return (val - lo) * k;
    };
  }

  // input: a file path, or { data: Uint8Array (RGBA), width, height }.
  // quality 'best' (default): four passes (whole frame and shape-kept, each also mirrored) averaged, which steadies
  // the edges and catches parts one pass misses. 'fast': one pass. Returns the subject mask on a grid with the
  // picture's shape (mw x mh, the long side at the model's size).
  ipcMain.handle('bg:run', async (e, { model, input, quality = 'best' }) => {
    const M = MODELS[model];
    if (!M) throw new Error('Unknown model');
    const t0 = Date.now();
    const img = typeof input === 'string' ? nativeImage.createFromPath(input) : nativeImage.createFromBitmap(Buffer.from(input.data), { width: input.width, height: input.height });
    if (img.isEmpty()) throw new Error('Could not read the picture');
    const { width, height } = img.getSize();
    const S = M.size;
    const mw = width >= height ? S : Math.max(1, Math.round((S * width) / height));
    const mh = height >= width ? S : Math.max(1, Math.round((S * height) / width));
    const plans = quality === 'fast' ? [{}] : [{}, { flip: true }, { letterbox: true }, { letterbox: true, flip: true }];
    const samplers = [];
    for (const p of plans) samplers.push(await pass(img, M, model, p));
    const mask = new Uint8Array(mw * mh);
    for (let y = 0; y < mh; y++) for (let x = 0; x < mw; x++) {
      const u = (x + 0.5) / mw; const v = (y + 0.5) / mh;
      let s = 0; for (const f of samplers) s += f(u, v);
      mask[y * mw + x] = Math.round(Math.min(1, Math.max(0, s / samplers.length)) * 255);
    }
    return { mask, mw, mh, size: mw === mh ? mw : undefined, passes: plans.length, width, height, provider: lastProvider, ms: Date.now() - t0 };
  });

  // ---------- Segment Anything: click to select ----------
  // The picture is stretched to 1024 x 1024 (SAM 2.1's own preprocessing), so a point at picture coordinates u, v
  // (0..1) is at u*1024, v*1024, and the decoder's 256 x 256 mask covers the picture the same stretched way.
  // One encoding is kept (the picture being edited); clicks only run the small decoder.
  let samCache = null; // { key, eo }
  ipcMain.handle('sam:encode', async (e, { key, input }) => {
    if (samCache && samCache.key === key) return { ms: 0, cached: true, provider: samCache.provider };
    const t0 = Date.now();
    const img = typeof input === 'string' ? nativeImage.createFromPath(input) : nativeImage.createFromBitmap(Buffer.from(input.data), { width: input.width, height: input.height });
    if (img.isEmpty()) throw new Error('Could not read the picture');
    const S = SAM.size; const n = S * S;
    const bgra = img.resize({ width: S, height: S, quality: 'best' }).toBitmap();
    const data = new Float32Array(3 * n);
    for (let i = 0; i < n; i++) {
      data[i] = (bgra[i * 4 + 2] / 255 - IMN.mean[0]) / IMN.std[0];
      data[n + i] = (bgra[i * 4 + 1] / 255 - IMN.mean[1]) / IMN.std[1];
      data[2 * n + i] = (bgra[i * 4] / 255 - IMN.mean[2]) / IMN.std[2];
    }
    const { s, provider } = await sessionAt('sam-enc', path.join(samDir(), SAM.encoder));
    const eo = await s.run({ [s.inputNames[0]]: new ort.Tensor('float32', data, [1, 3, S, S]) });
    samCache = { key, eo, provider };
    return { ms: Date.now() - t0, provider };
  });
  // points: [{ u, v, label }] with label 1 = include, 0 = exclude; box: { u0, v0, u1, v1 } (optional).
  // Returns the best of SAM's candidate masks as logits on a 256 x 256 grid (> 0 = selected).
  ipcMain.handle('sam:decode', async (e, { key, points = [], box = null }) => {
    if (!samCache || samCache.key !== key) throw new Error('The picture is not encoded yet');
    const t0 = Date.now();
    const S = SAM.size;
    const pts = points.map((p) => [p.u * S, p.v * S, p.label ? 1 : 0]);
    if (box) pts.push([Math.min(box.u0, box.u1) * S, Math.min(box.v0, box.v1) * S, 2], [Math.max(box.u0, box.u1) * S, Math.max(box.v0, box.v1) * S, 3]);
    if (!pts.length) throw new Error('No points');
    if (!box) pts.push([0, 0, -1]); // padding point, as SAM expects without a box
    const { s } = await sessionAt('sam-dec', path.join(samDir(), SAM.decoder), { cpuOnly: true });
    const { eo } = samCache;
    const o = await s.run({
      image_embed: eo.image_embed, high_res_feats_0: eo.high_res_feats_0, high_res_feats_1: eo.high_res_feats_1,
      point_coords: new ort.Tensor('float32', Float32Array.from(pts.flatMap((p) => [p[0], p[1]])), [1, pts.length, 2]),
      point_labels: new ort.Tensor('float32', Float32Array.from(pts.map((p) => p[2])), [1, pts.length]),
      mask_input: new ort.Tensor('float32', new Float32Array(256 * 256), [1, 1, 256, 256]),
      has_mask_input: new ort.Tensor('float32', [0], [1]),
    });
    const [, k, mh, mw] = o.masks.dims; const iou = o.iou_predictions.data;
    let best = 0; for (let i = 1; i < k; i++) if (iou[i] > iou[best]) best = i;
    const logits = Float32Array.from(o.masks.data.subarray(best * mw * mh, (best + 1) * mw * mh));
    return { logits, mw, mh, iou: iou[best], ms: Date.now() - t0 };
  });

  ipcMain.handle('bg:pickImage', async () => {
    const r = await dialog.showOpenDialog(getWin(), { title: 'Choose a picture', properties: ['openFile'], filters: [{ name: 'Pictures', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp'] }] });
    return r.canceled ? null : r.filePaths[0];
  });
  // Saves the cutout PNG next to the other generated files and returns its path.
  // suffix: 'cutout' for the whole cutout, 'part' for a part saved with Make layer.
  ipcMain.handle('bg:save', async (e, base, data, suffix = 'cutout') => {
    const out = path.join(app.getPath('documents'), 'MixTape', 'Generated');
    await fsp.mkdir(out, { recursive: true });
    const stem = String(base || 'picture').replace(/\.[^.]+$/, '').replace(/[\\/:*?"<>|]/g, '_').slice(0, 60);
    const tag = String(suffix).replace(/[^a-z]/gi, '') || 'cutout';
    let n = 0; let p;
    do { p = path.join(out, `${stem}-${tag}${n ? `-${n}` : ''}.png`); n++; } while (fs.existsSync(p));
    await fsp.writeFile(p, Buffer.from(data));
    return p;
  });
};
module.exports.MODELS = MODELS;
