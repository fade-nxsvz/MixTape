// Plugins: optional add-ons that live outside the app, each in its own folder with a plugin.json:
//   { "id": "example", "name": "Example", "main": "main.js", "renderer": "tab.js", "style": "style.css",
//     "tab": { "label": "Example", "icon": "star" } }
// "main" (optional) runs in the main process and gets the same helpers the built-in modules get. Its IPC channels
// must start with "plugin:" (the page can only reach those). "renderer" (optional) is an ES module served at
// app://local/plugins/<id>/…; with a "tab" it must export render(root) and gets a tab on the library rail.
// Plugins are looked for in %APPDATA%\MixTape\plugins and, when running from source, in ./plugins.
// A plugin runs with the same rights as MixTape itself: install only plugins you trust.
const path = require('path');
const fs = require('fs');
const os = require('os');
const { execFile } = require('child_process');

const ID_RE = /^[a-z0-9][a-z0-9-]{0,40}$/;

module.exports = function initPlugins(ctx) {
  const { ipcMain, app, dialog, shell } = ctx;
  const userRoot = path.join(app.getPath('userData'), 'plugins');
  const roots = [userRoot];
  if (!app.isPackaged) roots.push(path.join(__dirname, 'plugins'));

  const plugins = new Map(); // id -> { id, name, dir, manifest, error }
  for (const root of roots) {
    let names = [];
    try { names = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch { continue; }
    for (const name of names) {
      const dir = path.join(root, name);
      let manifest;
      try { manifest = JSON.parse(fs.readFileSync(path.join(dir, 'plugin.json'), 'utf8')); } catch { continue; }
      const id = String(manifest.id || name).toLowerCase();
      if (!ID_RE.test(id) || plugins.has(id)) continue; // the first folder with an id wins (%APPDATA% before ./plugins)
      const p = { id, name: manifest.name || id, dir, manifest, error: '' };
      plugins.set(id, p);
      if (manifest.main) {
        try { require(path.join(dir, manifest.main))(ctx); }
        catch (e) { p.error = String(e.message || e); console.error(`[plugin ${id}]`, e); }
      }
    }
  }

  // What the page needs to load each plugin's tab, and what the Settings page shows. Plugins installed or removed
  // since start-up are listed too: they take effect after a restart.
  const changed = new Map(); // id -> { id, name, dir, state: 'installed' | 'removed' }
  const inUserRoot = (dir) => path.resolve(dir).toLowerCase().startsWith(path.resolve(userRoot).toLowerCase() + path.sep);
  ipcMain.handle('plugins:list', () => {
    const out = [...plugins.values()].map((p) => ({
      id: p.id, name: p.name, error: p.error, dir: p.dir, removable: inUserRoot(p.dir),
      version: p.manifest.version || '', description: p.manifest.description || '',
      pending: changed.has(p.id) ? changed.get(p.id).state : '',
      renderer: p.manifest.renderer ? `/plugins/${p.id}/${p.manifest.renderer}` : null,
      style: p.manifest.style ? `/plugins/${p.id}/${p.manifest.style}` : null,
      tab: p.manifest.tab ? { label: p.manifest.tab.label || p.name, icon: p.manifest.tab.icon || 'star' } : null,
    }));
    for (const c of changed.values()) if (!plugins.has(c.id) && c.state === 'installed') out.push({ id: c.id, name: c.name, dir: c.dir, removable: true, pending: 'installed', error: '', renderer: null, style: null, tab: null });
    return out;
  });

  // ---------- installing from the Settings page ----------
  // Step 1 (plugins:pick): the user picks a folder or a .zip; a .zip is unpacked to a temp folder with Windows' own
  // tar. The folder with plugin.json is found (the picked one, or its only subfolder that has one) and kept here
  // under a token, so the page never hands the main process a path. Step 2 (plugins:install) copies it in.
  const staged = new Map(); // token -> { src, id, name }
  const readManifest = (dir) => { try { return JSON.parse(fs.readFileSync(path.join(dir, 'plugin.json'), 'utf8')); } catch { return null; } };
  function findPluginDir(dir) {
    if (readManifest(dir)) return dir;
    let subs = [];
    try { subs = fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => path.join(dir, d.name)); } catch { return null; }
    const hits = subs.filter((d) => readManifest(d));
    if (hits.length === 1) return hits[0];
    if (hits.length > 1) throw new Error('This holds more than one plugin. Install them one at a time: pick the folder of the one you want.');
    return null;
  }
  const unzip = (file, to) => new Promise((resolve, reject) => {
    const tar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
    execFile(tar, ['-xf', file, '-C', to], { windowsHide: true }, (e, out, err) => (e ? reject(new Error(String(err || e.message).trim() || 'Could not unpack the .zip')) : resolve()));
  });

  ipcMain.handle('plugins:pick', async (e, kind) => {
    const win = ctx.getWin();
    const r = kind === 'zip'
      ? await dialog.showOpenDialog(win, { title: 'Install a plugin from a .zip', filters: [{ name: 'Plugin', extensions: ['zip'] }], properties: ['openFile'] })
      : await dialog.showOpenDialog(win, { title: 'Pick the plugin\'s folder (the one with plugin.json in it)', properties: ['openDirectory'] });
    if (r.canceled || !r.filePaths[0]) return { canceled: true };
    try {
      let from = r.filePaths[0];
      if (kind === 'zip') { const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mixtape-plugin-')); await unzip(from, tmp); from = tmp; }
      const dir = findPluginDir(from);
      if (!dir) return { error: 'There is no plugin.json in there, so it isn\'t a MixTape plugin.' };
      if (inUserRoot(dir)) return { error: 'That plugin is already in the plugins folder.' };
      const m = readManifest(dir);
      const id = String(m.id || path.basename(dir)).toLowerCase();
      if (!ID_RE.test(id)) return { error: `"${id}" isn't a valid plugin id (use lowercase letters, digits and dashes).` };
      const token = Math.random().toString(36).slice(2);
      staged.set(token, { src: dir, id, name: m.name || id });
      const dest = path.join(userRoot, id);
      return { token, id, name: m.name || id, version: m.version || '', description: m.description || '', runsCode: !!m.main, exists: fs.existsSync(dest) };
    } catch (err) { return { error: String(err.message || err) }; }
  });

  ipcMain.handle('plugins:install', async (e, token) => {
    const s = staged.get(token);
    if (!s) return { error: 'Pick the plugin again.' };
    staged.delete(token);
    const dest = path.join(userRoot, s.id);
    try {
      fs.mkdirSync(userRoot, { recursive: true });
      if (fs.existsSync(dest)) await shell.trashItem(dest); // the old copy goes to the Recycle Bin
      fs.cpSync(s.src, dest, { recursive: true });
      changed.set(s.id, { id: s.id, name: s.name, dir: dest, state: 'installed' });
      return { ok: true, id: s.id, name: s.name };
    } catch (err) { return { error: String(err.message || err) }; }
  });

  ipcMain.handle('plugins:remove', async (e, id) => {
    const p = plugins.get(id) || changed.get(id);
    if (!p || !inUserRoot(p.dir)) return { error: 'Only plugins in the plugins folder can be removed here.' };
    try { await shell.trashItem(p.dir); } catch (err) { return { error: String(err.message || err) }; }
    changed.set(id, { id, name: p.name, dir: p.dir, state: 'removed' });
    return { ok: true };
  });

  ipcMain.handle('plugins:folder', () => { fs.mkdirSync(userRoot, { recursive: true }); return shell.openPath(userRoot); });

  // For the app:// protocol: the file behind /plugins/<id>/<rest>, or null when it is outside that plugin's folder.
  return {
    resolve(urlPath) {
      const m = /^\/plugins\/([^/]+)\/(.+)$/.exec(urlPath);
      const p = m && plugins.get(m[1]);
      if (!p) return null;
      const file = path.normalize(path.join(p.dir, m[2]));
      return file.startsWith(p.dir + path.sep) ? file : null;
    },
  };
};
