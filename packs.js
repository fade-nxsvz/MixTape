// Packs (.mtpack): a project or a set of presets saved without its media, to hand to someone else.
// The file is plain JSON (see src/js/packs.js for what is in it). This side only does the file work:
// dialogs, reading and writing, and finding media files by name when a pack (or a moved project) is opened.
const path = require('path');
const fs = require('fs');
const fsp = fs.promises;

const EXT = 'mtpack';
const MAX_DIRS = 400; // folders looked through per search, so a pack opened from a huge folder can't stall

module.exports = function initPacks({ ipcMain, app, dialog, getWin }) {
  const packsDir = () => path.join(app.getPath('documents'), 'MixTape', 'Packs');
  const clean = (s) => String(s || 'Untitled').replace(/[\\/:*?"<>|]/g, '').trim() || 'Untitled';

  ipcMain.handle('pack:saveDialog', async (e, name) => {
    await fsp.mkdir(packsDir(), { recursive: true });
    const r = await dialog.showSaveDialog(getWin(), { title: 'Export pack', defaultPath: path.join(packsDir(), `${clean(name)}.${EXT}`), filters: [{ name: 'MixTape pack', extensions: [EXT] }] });
    return r.canceled ? null : r.filePath;
  });
  ipcMain.handle('pack:openDialog', async () => {
    const r = await dialog.showOpenDialog(getWin(), { title: 'Import pack', properties: ['openFile'], filters: [{ name: 'MixTape pack', extensions: [EXT] }] });
    return r.canceled ? null : r.filePaths[0];
  });
  ipcMain.handle('pack:write', async (e, file, json) => {
    if (!String(file).toLowerCase().endsWith(`.${EXT}`)) throw new Error('Packs end in .mtpack');
    await fsp.mkdir(path.dirname(file), { recursive: true });
    await fsp.writeFile(file, json, 'utf8');
    return true;
  });
  ipcMain.handle('pack:read', async (e, file) => {
    const st = await fsp.stat(file);
    if (st.size > 200 * 1024 * 1024) throw new Error('That file is too big to be a pack');
    return fsp.readFile(file, 'utf8');
  });

  // Where each media file is now. items: [{ path, name }]; dirs: folders to look through (with their subfolders)
  // for a file of the same name when the original path is gone. Returns one path or null per item.
  ipcMain.handle('media:find', async (e, items, dirs = []) => {
    const out = items.map((it) => (it.path && fs.existsSync(it.path) ? it.path : null));
    const want = new Map(); // lower-case file name -> item indexes still unfound
    items.forEach((it, i) => {
      if (out[i]) return;
      const n = String(it.name || path.basename(it.path || '')).toLowerCase();
      if (n) (want.get(n) || want.set(n, []).get(n)).push(i);
    });
    if (!want.size) return out;
    const queue = [...new Set(dirs.filter(Boolean).map((d) => path.resolve(d)))].map((d) => [d, 0]);
    let seen = 0;
    while (queue.length && want.size && seen < MAX_DIRS) {
      const [dir, depth] = queue.shift();
      seen++;
      let ents = [];
      try { ents = await fsp.readdir(dir, { withFileTypes: true }); } catch { continue; }
      for (const d of ents) {
        if (d.isDirectory()) { if (depth < 3 && !d.name.startsWith('.') && d.name !== 'node_modules') queue.push([path.join(dir, d.name), depth + 1]); continue; }
        const hit = want.get(d.name.toLowerCase());
        if (!hit) continue;
        for (const i of hit) out[i] = path.join(dir, d.name);
        want.delete(d.name.toLowerCase());
      }
    }
    return out;
  });

  // Pick the file for one missing media item.
  ipcMain.handle('media:locate', async (e, name, type) => {
    const ext = path.extname(String(name || '')).slice(1);
    const filters = [...(ext ? [{ name: `${name}`, extensions: [ext] }] : []), { name: 'All files', extensions: ['*'] }];
    const r = await dialog.showOpenDialog(getWin(), { title: `Locate ${name || type || 'media'}`, properties: ['openFile'], filters });
    return r.canceled ? null : r.filePaths[0];
  });
};
