// Beat This! (Foscarin, Schlüter & Widmer, ISMIR 2024; MIT licence): a small transformer that marks beats and
// downbeats. The renderer computes the log-mel spectrogram (src/js/beats.js); this runs the network over it in
// overlapping chunks, the same way the reference code does, and returns per-frame logits at 50 frames per second.
// Model file: the "small0" weights as ONNX (an unofficial conversion with a dynamic time axis).
const path = require('path');
const fs = require('fs');
const fsp = fs.promises;

const MODEL = { id: 'beat-this-small', label: 'Beat This! small (AI)', sizeMB: 10.5, url: 'https://huggingface.co/ashudesai/songbird-models/resolve/main/small0-v2.onnx' };
const CHUNK = 1500; // frames (30 s), as trained
const BORDER = 6; // frames cut from each side of a chunk before the chunks are joined

module.exports = function initBeatModel({ ipcMain, app, getWin }) {
  const dir = () => path.join(app.getPath('userData'), 'engines', 'beats');
  const file = () => path.join(dir(), `${MODEL.id}.onnx`);
  const send = (...a) => { const w = getWin(); if (w && !w.isDestroyed()) w.webContents.send(...a); };
  let ort = null; let ortError = '';
  const runtime = () => {
    if (ort || ortError) return ort;
    try { ort = require('onnxruntime-node'); } catch (e) { ortError = String(e.message || e); }
    return ort;
  };

  ipcMain.handle('beats:status', async () => {
    runtime();
    return { runtime: !!ort, runtimeError: ortError, id: MODEL.id, label: MODEL.label, sizeMB: MODEL.sizeMB, installed: fs.existsSync(file()) };
  });

  let installing = false;
  ipcMain.handle('beats:install', async () => {
    if (installing) throw new Error('The download is already running');
    installing = true;
    const part = file() + '.part';
    try {
      await fsp.mkdir(dir(), { recursive: true });
      const res = await fetch(MODEL.url, { redirect: 'follow' });
      if (!res.ok || !res.body) throw new Error(`Download failed (HTTP ${res.status})`);
      const total = Number(res.headers.get('content-length')) || MODEL.sizeMB * 1048576;
      const out = fs.createWriteStream(part);
      let got = 0; let lastSent = 0;
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        got += value.length;
        if (!out.write(Buffer.from(value))) await new Promise((r) => out.once('drain', r));
        if (got - lastSent > 262144) { lastSent = got; send('engines:progress', 'beats-model', { phase: 'Downloading', pct: got / total, got, total }); }
      }
      await new Promise((r, j) => out.end((er) => (er ? j(er) : r())));
      if (got < 4e6) throw new Error('The download was too small');
      await fsp.rename(part, file());
      session = null;
      return true;
    } finally { installing = false; fsp.unlink(part).catch(() => {}); }
  });

  let session = null;
  async function getSession() {
    if (session) return session;
    if (!runtime()) throw new Error(`The AI runtime did not load: ${ortError}`);
    if (!fs.existsSync(file())) throw new Error('Download the beat model first');
    // CPU: the model is small, and its input length changes from chunk to chunk
    session = await ort.InferenceSession.create(file(), { executionProviders: ['cpu'], graphOptimizationLevel: 'all' });
    return session;
  }

  // spect: Float32Array of frames x 128 (log-mel). Returns { beat, downbeat } logits per frame.
  ipcMain.handle('beats:run', async (e, { spect, frames }) => {
    const t0 = Date.now();
    const s = await getSession();
    const X = spect instanceof Float32Array ? spect : new Float32Array(spect.buffer || spect);
    return { ...(await infer(ort, s, X, frames)), ms: Date.now() - t0 };
  });
};

async function infer(ort, s, X, frames) {
    const M = 128;
    const inName = s.inputNames[0];
    const outB = s.outputNames.find((n) => /^beat/i.test(n)) || s.outputNames[0];
    const outD = s.outputNames.find((n) => /down/i.test(n)) || s.outputNames[1];
    // split_piece: chunks start every CHUNK - 2*BORDER frames from -BORDER; the last one is pulled back to end at the piece end
    const step = CHUNK - 2 * BORDER;
    const starts = [];
    for (let st = -BORDER; st < frames - BORDER; st += step) starts.push(st);
    if (frames > step && starts.length) starts[starts.length - 1] = frames - (CHUNK - BORDER);
    const beat = new Float32Array(frames).fill(-1000); const down = new Float32Array(frames).fill(-1000);
    const preds = [];
    for (const st of starts) {
      const a = Math.max(st, 0); const b = Math.min(st + CHUNK, frames);
      const padL = Math.max(0, -st); const padR = Math.max(0, Math.min(BORDER, st + CHUNK - frames));
      const len = padL + (b - a) + padR;
      const data = new Float32Array(len * M);
      data.set(X.subarray(a * M, b * M), padL * M);
      const out = await s.run({ [inName]: new ort.Tensor('float32', data, [1, len, M]) });
      preds.push({ st, beat: out[outB].data, down: out[outD].data, len });
    }
    // aggregate_prediction, keep_first: later chunks are written first, so the earlier chunk wins where they overlap
    for (let k = preds.length - 1; k >= 0; k--) {
      const p = preds[k];
      for (let i = BORDER; i < p.len - BORDER; i++) {
        const f = p.st + i;
        if (f >= 0 && f < frames) { beat[f] = p.beat[i]; down[f] = p.down[i]; }
      }
    }
    return { beat, downbeat: down, chunks: starts.length };
}
module.exports.MODEL = MODEL;
module.exports.infer = infer;
