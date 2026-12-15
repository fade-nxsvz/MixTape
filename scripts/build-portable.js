// Builds a portable Windows copy of MixTape that runs without Node.js or a separate ffmpeg:
//   dist\MixTape-<version>-portable\MixTape.exe   (+ a .zip of that folder)
// It is the Electron runtime from node_modules, renamed, with the app in resources\app,
// the runtime dependencies, and ffmpeg / ffprobe in resources\ffmpeg.
// Usage: npm run portable   (ffmpeg is taken from --ffmpeg=<folder>, else vendor\ffmpeg, else C:\ffmpeg\bin)
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const root = path.resolve(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const name = `MixTape-${pkg.version}-portable`;
const out = path.join(root, 'dist', name);
const arg = (k) => (process.argv.find((a) => a.startsWith(`--${k}=`)) || '').split('=').slice(1).join('=');
const ffDir = arg('ffmpeg') || [path.join(root, 'vendor', 'ffmpeg'), 'C:\\ffmpeg\\bin'].find((d) => fs.existsSync(path.join(d, 'ffmpeg.exe')));
if (!ffDir) throw new Error('ffmpeg.exe not found; pass --ffmpeg=<folder with ffmpeg.exe and ffprobe.exe>');

const log = (...a) => console.log('[portable]', ...a);
const cp = (from, to, filter) => fs.cpSync(from, to, { recursive: true, filter: filter || (() => true) });

log('cleaning', out);
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });

// 1. Electron runtime (English locale only)
const dist = path.join(root, 'node_modules', 'electron', 'dist');
if (!fs.existsSync(path.join(dist, 'electron.exe'))) {
  // Electron fetches its runtime on first use rather than at npm install (fresh clones, CI)
  log('downloading the Electron runtime');
  execFileSync(process.execPath, [path.join(root, 'node_modules', 'electron', 'install.js')], { stdio: 'inherit' });
}
cp(dist, out, (src) => {
  const rel = path.relative(dist, src);
  if (rel.startsWith('locales' + path.sep) && !/en-US\.pak$/.test(rel)) return false;
  if (rel === path.join('resources', 'default_app.asar')) return false;
  return true;
});
fs.renameSync(path.join(out, 'electron.exe'), path.join(out, 'MixTape.exe'));

// 2. the app
const app = path.join(out, 'resources', 'app');
fs.mkdirSync(app, { recursive: true });
for (const f of ['main.js', 'preload.js', 'plugins.js', 'tools.js', 'bgremove.js', 'beatmodel.js', 'packs.js', 'blend.js', 'updater.js', 'README.md', 'LICENSE', 'THIRD-PARTY-NOTICES.md']) cp(path.join(root, f), path.join(app, f));
cp(path.join(root, 'src'), path.join(app, 'src'));
const appPkg = { name: pkg.name, productName: pkg.productName, version: pkg.version, description: pkg.description, main: pkg.main, license: pkg.license, dependencies: pkg.dependencies };
fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify(appPkg, null, 2));

// 3. runtime dependencies (npm's production tree), with only the Windows x64 ONNX Runtime binaries
const prod = execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['ls', '--omit=dev', '--all', '--parseable'], { cwd: root, encoding: 'utf8', shell: process.platform === 'win32' })
  .split(/\r?\n/).map((s) => s.trim()).filter((s) => s && s !== root && s.includes('node_modules'));
for (const dir of prod) {
  const rel = path.relative(root, dir);
  cp(dir, path.join(app, rel), (src) => {
    const r = path.relative(dir, src).replace(/\\/g, '/');
    if (rel.endsWith('onnxruntime-node') && /^bin\/napi-v\d+\/(?!win32)[^/]+/.test(r)) return false;
    if (rel.endsWith('onnxruntime-node') && /^bin\/napi-v\d+\/win32\/(?!x64)/.test(r)) return false;
    return true;
  });
}

// 4. ffmpeg
const ffOut = path.join(out, 'resources', 'ffmpeg');
fs.mkdirSync(ffOut, { recursive: true });
for (const f of ['ffmpeg.exe', 'ffprobe.exe']) cp(path.join(ffDir, f), path.join(ffOut, f));
// ffmpeg's licence and read-me (with its source link) sit next to the exe in vendor\ffmpeg, or one folder up in a gyan.dev build
for (const f of ['LICENSE', 'README.txt']) { const p = [path.join(ffDir, f), path.join(ffDir, '..', f)].find((x) => fs.existsSync(x)); if (p) cp(p, path.join(ffOut, f)); }

// 5. a short read-me for whoever gets the zip
fs.writeFileSync(path.join(out, 'READ ME FIRST.txt'), [
  `MixTape ${pkg.version} (portable)`,
  '',
  'Unzip the whole folder anywhere (for example your Desktop), then double-click MixTape.exe.',
  'Nothing needs installing: ffmpeg is included in resources\\ffmpeg.',
  'Windows may warn that the app is from an unknown publisher (it is not signed): choose More info, then Run anyway.',
  '',
  'Projects save to Documents\\MixTape\\Projects. Generated videos and cut-outs go to Documents\\MixTape\\Generated.',
  'The optional AI engines (RIFE, Real-ESRGAN) and background removal models download from inside the app when you pick them.',
  'Details tab -> Editor shows which graphics card MixTape is using.',
  '',
  'MixTape is free software under the GNU GPL v3 (resources\\app\\LICENSE); its source code is at https://github.com/fade-nxsvz/MixTape',
  'ffmpeg is a separate program under its own licence (resources\\ffmpeg\\LICENSE), with its source link in resources\\ffmpeg\\README.txt.',
  'Other parts and their licences: resources\\app\\THIRD-PARTY-NOTICES.md.',
].join('\r\n'));

// 6. zip
const size = (d) => fs.readdirSync(d, { withFileTypes: true }).reduce((s, e) => s + (e.isDirectory() ? size(path.join(d, e.name)) : fs.statSync(path.join(d, e.name)).size), 0);
log('folder size', Math.round(size(out) / 1048576), 'MB');
const zip = path.join(root, 'dist', `${name}.zip`);
fs.rmSync(zip, { force: true });
if (!process.argv.includes('--no-zip')) {
  const tar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
  execFileSync(tar, ['-a', '-c', '-f', zip, '-C', path.join(root, 'dist'), name], { stdio: 'inherit' });
  log('zip', zip, Math.round(fs.statSync(zip).size / 1048576), 'MB');
}
log('done', path.join(out, 'MixTape.exe'));
