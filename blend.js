// Blender files (.blend) as 3D models. Nothing outside Blender can read a .blend reliably, so MixTape runs the
// user's own Blender in the background to export the scene as glTF (.glb), which three.js loads.
//
// - Blender is found from the saved setting (blenderPath), then PATH, then Program Files\Blender Foundation\*.
//   If none, the renderer asks the user to locate blender.exe, or to export a .glb from Blender themselves.
// - Scripts saved inside the .blend never run (--disable-autoexec): a .blend from someone else is just data.
//   --factory-startup also skips the user's own startup file and add-ons, so every run is the same.
// - The .glb goes to Documents\MixTape\Models\<name> <hash>.glb, where the hash covers the .blend's path, size and
//   modified time, the Blender used and this script's version: a changed .blend is converted again, an unchanged one
//   never is. The project then uses that .glb like any model (so a collaborator gets the .glb, never runs the .blend,
//   and doesn't need Blender), and remembers the .blend to convert again when it changes.
// - One conversion at a time, run in an empty folder, with a time limit (the whole process tree is stopped) and a
//   size limit on what it may write. The result must be a real glTF binary.
// - What glTF can't carry (procedural materials, particles and hair, simulations, world lighting) is lost: say so.
// - Lights are left out: Blender's light strengths come out far too bright in three.js, and the 3D scene layer has its
//   own lights. Cameras are kept (a scene layer can look through the file's camera).
const path = require('path');
const fs = require('fs');
const fsp = fs.promises;
const crypto = require('crypto');
const { spawn } = require('child_process');

const TIMEOUT = 3 * 60 * 1000;
const SCRIPT_VERSION = 3;
const MAX_OUT = 2 * 1024 ** 3; // a .glb bigger than this is refused
const OK = 'MIXTAPE_GLB_OK';

// Export the open scene to the path after "--". Options are filtered by what this Blender's exporter has, so a
// renamed or missing option (they change between 3.6, 4.x and 5.x) is skipped instead of stopping the export.
const SCRIPT = `
import bpy, sys
out = sys.argv[sys.argv.index('--') + 1]
want = dict(filepath=out, export_format='GLB', use_selection=False, use_visible=False, use_renderable=False,
            use_active_collection=False, export_apply=True, export_animations=True, export_animation_mode='ACTIONS',
            export_skins=True, export_morph=True, export_cameras=True, export_lights=False, export_yup=True,
            export_texcoords=True, export_normals=True, export_materials='EXPORT', export_image_format='AUTO',
            export_gn_mesh=True, export_extras=False)
have = {p.identifier for p in bpy.ops.export_scene.gltf.get_rna_type().properties}
try:
    bpy.ops.file.pack_all()
except Exception:
    pass
res = bpy.ops.export_scene.gltf(**{k: v for k, v in want.items() if k in have})
print('${OK}' if 'FINISHED' in res else 'MIXTAPE_GLB_FAIL')
`;

module.exports = function initBlend({ ipcMain, app, dialog, getWin, readSettings, writeSettings }) {
  const cacheDir = () => path.join(app.getPath('documents'), 'MixTape', 'Models');
  const work = () => path.join(app.getPath('temp'), 'mixtape-blend');
  const isExe = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };

  function findBlender() {
    const s = readSettings();
    if (s.blenderPath && isExe(s.blenderPath)) return s.blenderPath;
    for (const dir of String(process.env.PATH || '').split(path.delimiter)) {
      const p = dir && path.join(dir.replace(/"/g, ''), 'blender.exe');
      if (p && isExe(p)) return p;
    }
    const roots = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs')].filter(Boolean);
    const found = [];
    for (const r of roots) {
      const base = path.join(r, 'Blender Foundation');
      let dirs = [];
      try { dirs = fs.readdirSync(base); } catch { continue; }
      for (const d of dirs) { const p = path.join(base, d, 'blender.exe'); if (isExe(p)) found.push(p); }
    }
    // Steam's copy
    const steam = path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Steam', 'steamapps', 'common', 'Blender', 'blender.exe');
    if (isExe(steam)) found.push(steam);
    // newest version first ("Blender 5.3" > "Blender 4.2")
    const ver = (p) => (/(\d+)\.(\d+)/.exec(path.basename(path.dirname(p))) || [0, 0, 0]).slice(1).map(Number);
    found.sort((a, b) => { const x = ver(a); const y = ver(b); return y[0] - x[0] || y[1] - x[1]; });
    return found[0] || null;
  }

  ipcMain.handle('blend:status', () => ({ blender: findBlender() }));
  ipcMain.handle('blend:locate', async () => {
    const r = await dialog.showOpenDialog(getWin(), { title: 'Locate Blender (blender.exe)', properties: ['openFile'], filters: [{ name: 'Blender', extensions: ['exe'] }] });
    if (r.canceled || !r.filePaths[0]) return { blender: findBlender() };
    const p = r.filePaths[0];
    if (path.basename(p).toLowerCase() !== 'blender.exe') throw new Error('Pick blender.exe from the Blender folder');
    writeSettings({ ...readSettings(), blenderPath: p });
    return { blender: p };
  });

  let queue = Promise.resolve();
  const pending = new Map(); // cache file → promise, so two layers using one .blend convert it once
  ipcMain.handle('blend:convert', async (e, file) => {
    file = String(file || '');
    if (path.extname(file).toLowerCase() !== '.blend') throw new Error('Not a .blend file');
    const st = await fsp.stat(file);
    const blender = findBlender();
    const key = crypto.createHash('sha1').update(`${path.resolve(file).toLowerCase()}|${st.size}|${st.mtimeMs}|${blender || ''}|${SCRIPT_VERSION}`).digest('hex').slice(0, 10);
    const stem = path.basename(file, path.extname(file)).replace(/[\\/:*?"<>|\x00-\x1f]/g, '').slice(0, 80) || 'model';
    const out = path.join(cacheDir(), `${stem} ${key}.glb`);
    try { if ((await fsp.stat(out)).size > 0) return { glb: out, cached: true }; } catch { /* not converted yet */ }
    if (pending.has(out)) return pending.get(out);
    if (!blender) return { needBlender: true };
    const job = queue.then(() => convert(blender, file, out));
    queue = job.catch(() => {});
    pending.set(out, job);
    try { return await job; } finally { pending.delete(out); }
  });

  async function convert(blender, file, out) {
    await fsp.mkdir(cacheDir(), { recursive: true });
    await fsp.mkdir(work(), { recursive: true });
    const tmp = path.join(work(), `${crypto.randomUUID()}.glb`);
    // flags before the file, so the file is opened with them; paths go after "--", never into the script text
    const args = ['--background', '--factory-startup', '--disable-autoexec', '-noaudio', file, '--python-exit-code', '1', '--python-expr', SCRIPT, '--', tmp];
    const r = await new Promise((resolve) => {
      const p = spawn(blender, args, { windowsHide: true, cwd: work(), shell: false });
      let log = '';
      const keep = (d) => { log = (log + d).slice(-20000); };
      const stop = (why) => { keep(`\n[MixTape] ${why}`); try { spawn('taskkill', ['/PID', String(p.pid), '/T', '/F'], { windowsHide: true }); } catch { p.kill('SIGKILL'); } };
      p.stdout.on('data', keep); p.stderr.on('data', keep);
      const timer = setTimeout(() => stop('Blender took too long and was stopped.'), TIMEOUT);
      const watch = setInterval(() => { fs.stat(tmp, (err, s) => { if (!err && s.size > MAX_OUT) stop('The export grew too big and was stopped.'); }); }, 2000);
      p.on('error', (err) => { clearTimeout(timer); clearInterval(watch); resolve({ code: -1, log: String(err) }); });
      p.on('close', (code) => { clearTimeout(timer); clearInterval(watch); resolve({ code, log }); });
    });
    let size = 0; let magic = '';
    try { size = (await fsp.stat(tmp)).size; const fh = await fsp.open(tmp, 'r'); const b = Buffer.alloc(4); await fh.read(b, 0, 4, 0); await fh.close(); magic = b.toString('latin1'); } catch { /* nothing written */ }
    if (!r.log.includes(OK) || !size || magic !== 'glTF') {
      await fsp.unlink(tmp).catch(() => {});
      const newer = /newer version of Blender|file was saved by a newer/i.test(r.log);
      const why = newer ? 'it was saved by a newer Blender than the one installed' : (r.log.match(/(Error|Exception|\[MixTape\])[^\n]*/g) || []).slice(-2).join(' · ') || `Blender stopped (code ${r.code})`;
      throw new Error(`Blender couldn't export this file: ${why.slice(0, 300)}`);
    }
    await fsp.copyFile(tmp, out);
    await fsp.unlink(tmp).catch(() => {});
    const newer = /newer version of Blender|file was saved by a newer/i.test(r.log);
    return { glb: out, cached: false, warn: newer ? 'This file was saved by a newer Blender than yours: some things may be missing.' : '' };
  }
};
