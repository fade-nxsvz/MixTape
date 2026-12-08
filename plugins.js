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

const ID_RE = /^[a-z0-9][a-z0-9-]{0,40}$/;

module.exports = function initPlugins(ctx) {
  const { ipcMain, app } = ctx;
  const roots = [path.join(app.getPath('userData'), 'plugins')];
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

  // What the page needs to load each plugin's tab.
  ipcMain.handle('plugins:list', () => [...plugins.values()].map((p) => ({
    id: p.id, name: p.name, error: p.error,
    renderer: p.manifest.renderer ? `/plugins/${p.id}/${p.manifest.renderer}` : null,
    style: p.manifest.style ? `/plugins/${p.id}/${p.manifest.style}` : null,
    tab: p.manifest.tab ? { label: p.manifest.tab.label || p.name, icon: p.manifest.tab.icon || 'star' } : null,
  })));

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
