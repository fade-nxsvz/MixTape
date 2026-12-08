// Custom fonts: files the user drops on MixTape (or adds from the Text tab) are kept in %APPDATA%\MixTape\fonts and
// registered here as web fonts under their full name, so text layers, previews and exports all use them.
import { emit } from './state.js';
import { mediaUrl, toast } from './util.js';

export const FONT_EXT = ['ttf', 'otf', 'woff', 'woff2'];
export const isFontPath = (p) => FONT_EXT.includes(String(p).split('.').pop().toLowerCase());
const loaded = new Map(); // name → file
export const customFonts = () => [...loaded.keys()].sort((a, b) => a.localeCompare(b));

async function register(list) {
  const fresh = [];
  for (const f of list) {
    if (loaded.has(f.name)) continue;
    try {
      const face = new FontFace(f.name, `url("${mediaUrl(f.file)}")`);
      await face.load();
      document.fonts.add(face);
      loaded.set(f.name, f.file);
      fresh.push(f.name);
    } catch (e) { console.warn('font', f.file, e); }
  }
  if (fresh.length) emit('fonts', fresh);
  return fresh;
}

// At start-up, before any project opens, so text layers draw with the right font from the first frame.
export async function initFonts() {
  if (!window.api.listFonts) return;
  try { await register(await window.api.listFonts()); } catch (e) { console.warn(e); }
}

async function report(r) {
  const fresh = await register(r.added || []);
  const names = (r.added || []).map((f) => f.name);
  if (names.length) toast(`Font${names.length > 1 ? 's' : ''} added: ${names.join(', ')}`, 'ok', 5000);
  else if (fresh.length === 0 && r.added) toast('No new fonts (already added, or not a font file)', 'warn');
  return names;
}
export async function addFontFiles(paths) { return report(await window.api.addFonts(paths.filter(isFontPath))); }
export async function pickFontFiles() { return report(await window.api.pickFonts()); }
