// Updates: looks for a newer MixTape on GitHub Releases.
// An installed copy downloads the new installer, checks its SHA-256 against the one GitHub lists,
// then runs it silently: the installer waits for MixTape to close, installs over it and starts it again.
// The portable copy and dev runs can only open the release page.
const path = require('path');
const fs = require('fs');
const fsp = fs.promises;
const crypto = require('crypto');
const { spawn } = require('child_process');

const REPO = 'fade-nxsvz/MixTape';
const API = `https://api.github.com/repos/${REPO}/releases/latest`;

// "v1.2.3" / "1.2.3-beta" -> [1, 2, 3]; newer(a, b) is true when a is later than b
const parts = (v) => String(v || '').replace(/^v/i, '').split(/[.+-]/).slice(0, 3).map((n) => parseInt(n, 10) || 0);
function newer(a, b) {
  const x = parts(a); const y = parts(b);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}

module.exports = function initUpdater({ ipcMain, app, shell, net, getWin, readSettings, writeSettings, selftest, apiUrl }) {
  const url = apiUrl || process.env.MIXTAPE_UPDATE_URL || API; // the env override is for testing against a local server
  const installed = app.isPackaged && fs.existsSync(path.join(path.dirname(process.execPath), `Uninstall ${app.getName()}.exe`));
  const dlDir = path.join(app.getPath('temp'), 'MixTape-update');
  const send = (...a) => { const w = getWin(); if (w && !w.isDestroyed()) w.webContents.send(...a); };
  let release = null; // the newer release found by the last check
  let job = null;     // the running download: { abort, file }
  let ready = null;   // a verified installer on disk

  // leftovers from an update that already went in
  fsp.readdir(dlDir).then((names) => names.forEach((n) => {
    const v = (/MixTape-(\d+\.\d+\.\d+)/.exec(n) || [])[1];
    if (!v || !newer(v, app.getVersion())) fsp.rm(path.join(dlDir, n), { force: true }).catch(() => {});
  })).catch(() => {});

  async function check({ auto } = {}) {
    if (auto && (selftest || !app.isPackaged || readSettings().updateCheck === false)) return { status: 'off' };
    let r;
    try {
      const res = await net.fetch(url, { headers: { accept: 'application/vnd.github+json' } });
      if (res.status === 404) return { status: 'none', current: app.getVersion() };
      if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
      r = await res.json();
    } catch (e) {
      return { status: 'error', error: auto ? '' : `Couldn't reach GitHub (${e.message})` };
    }
    const version = String(r.tag_name || '').replace(/^v/i, '');
    if (!version || !newer(version, app.getVersion())) { release = null; return { status: 'none', current: app.getVersion() }; }
    const asset = (r.assets || []).find((a) => /-Setup\.exe$/i.test(a.name));
    const sha256 = asset && /^sha256:([0-9a-f]{64})$/i.test(asset.digest || '') ? asset.digest.slice(7).toLowerCase() : null;
    release = { version, notes: String(r.body || ''), page: r.html_url, asset: asset ? { name: asset.name, url: asset.browser_download_url, size: asset.size, sha256 } : null };
    const skipped = auto && readSettings().updateSkip === version;
    return {
      status: skipped ? 'skipped' : 'available', current: app.getVersion(), version, notes: release.notes, page: release.page,
      size: asset ? asset.size : 0, canInstall: installed && !!sha256, installed,
    };
  }

  async function sha256Of(file) {
    const h = crypto.createHash('sha256');
    for await (const chunk of fs.createReadStream(file)) h.update(chunk);
    return h.digest('hex');
  }

  async function download() {
    if (!installed) return { ok: false, error: 'Only the installed copy can update itself' };
    const a = release && release.asset;
    if (!a || !a.sha256) return { ok: false, error: 'This release has no installer to update from' };
    if (job) return { ok: false, error: 'Already downloading' };
    await fsp.mkdir(dlDir, { recursive: true });
    const file = path.join(dlDir, path.basename(a.name));
    // downloaded before (for example "Later" last time)
    if (fs.existsSync(file) && fs.statSync(file).size === a.size && await sha256Of(file) === a.sha256) { ready = file; return { ok: true }; }
    const ctl = new AbortController();
    job = { abort: () => ctl.abort(), file };
    const part = `${file}.part`;
    try {
      const res = await net.fetch(a.url, { signal: ctl.signal });
      if (!res.ok || !res.body) throw new Error(`download failed (${res.status})`);
      const total = Number(res.headers.get('content-length')) || a.size;
      const h = crypto.createHash('sha256');
      const out = fs.createWriteStream(part);
      let got = 0; let last = 0;
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        h.update(value); got += value.length;
        if (!out.write(value)) await new Promise((r) => out.once('drain', r));
        const now = Date.now();
        if (now - last > 200) { last = now; send('update:progress', { got, total }); }
      }
      await new Promise((r, j) => out.end((e) => (e ? j(e) : r())));
      send('update:progress', { got, total });
      if (h.digest('hex') !== a.sha256) throw new Error("the download didn't match GitHub's checksum, so it wasn't used");
      await fsp.rm(file, { force: true });
      await fsp.rename(part, file);
      ready = file;
      return { ok: true };
    } catch (e) {
      await fsp.rm(part, { force: true }).catch(() => {});
      return { ok: false, error: ctl.signal.aborted ? '' : e.message, cancelled: ctl.signal.aborted };
    } finally { job = null; }
  }

  ipcMain.handle('update:check', (e, opts) => check(opts || {}));
  ipcMain.handle('update:download', () => download());
  ipcMain.handle('update:cancel', () => { if (job) job.abort(); return true; });
  ipcMain.handle('update:install', () => {
    if (!ready || !fs.existsSync(ready)) return { ok: false, error: 'Download the update first' };
    // --updated: the installer waits for MixTape to close and keeps the install folder; --force-run: start it after
    const p = spawn(ready, ['--updated', '/S', '--force-run'], { detached: true, stdio: 'ignore', windowsHide: true });
    p.on('error', () => {});
    p.unref();
    setTimeout(() => app.quit(), 300);
    return { ok: true };
  });
  ipcMain.handle('update:page', () => shell.openExternal(release ? release.page : `https://github.com/${REPO}/releases/latest`));
  ipcMain.handle('update:prefs', (e, patch) => {
    const s = readSettings();
    if (patch && 'check' in patch) s.updateCheck = !!patch.check;
    if (patch && 'skip' in patch) s.updateSkip = patch.skip || undefined;
    if (patch) writeSettings(s);
    return { check: s.updateCheck !== false, skip: s.updateSkip || null, installed, packaged: app.isPackaged, version: app.getVersion() };
  });

  return { newer };
};
