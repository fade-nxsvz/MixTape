// Updates (updater.js does the work): a quiet check a few seconds after start, a note in the corner
// when a newer MixTape is out, and a dialog to read what's new, download it and restart into it.
import { state, saveProject } from './state.js';
import { el, icon, toast } from './util.js';

const mb = (n) => `${Math.round(n / 1048576)} MB`;
// GitHub release notes are Markdown; show them as plain text
const plain = (md) => md.replace(/\r/g, '').replace(/^#{1,6}\s*/gm, '').replace(/^\s*[-*]\s+/gm, '• ')
  .replace(/\*\*(.+?)\*\*/g, '$1').replace(/`([^`]+)`/g, '$1').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/\n{3,}/g, '\n\n').trim();
let note = null;

export function initUpdates() {
  setTimeout(async () => {
    const r = await window.api.updateCheck({ auto: true });
    if (r.status === 'available') showNote(r);
  }, 8000);
}

// "Check for updates…" in the menu
export async function checkForUpdates() {
  toast('Checking for updates…');
  const r = await window.api.updateCheck();
  if (r.status === 'available') openUpdate(r);
  else if (r.status === 'none') toast(`MixTape ${r.current} is the latest version`, 'ok');
  else toast(r.error || "Couldn't check for updates", 'error');
}

function showNote(r) {
  note?.remove();
  note = el('div', { class: 'update-note' },
    icon('download', 15),
    el('span', {}, `MixTape ${r.version} is out`),
    el('button', { class: 'btn primary small', onclick: () => { note.remove(); note = null; openUpdate(r); } }, "See what's new"),
    el('button', { class: 'icon-btn', title: 'Not now', onclick: () => { note.remove(); note = null; } }, icon('x', 14)));
  document.body.appendChild(note);
}

async function openUpdate(r) {
  const prefs = await window.api.updatePrefs();
  const bar = el('div');
  const progress = el('div', { class: 'progress hidden' }, bar);
  const status = el('span', { class: 'muted small', style: { marginRight: 'auto' } },
    r.canInstall ? `You have ${r.current}. Download: ${mb(r.size)}` : `You have ${r.current}.`);
  const skip = el('button', { class: 'btn ghost', onclick: async () => { await window.api.updatePrefs({ skip: r.version }); close(); toast(`Won't remind you about ${r.version}`); } }, 'Skip this version');
  const later = el('button', { class: 'btn', onclick: () => close() }, 'Later');
  const go = el('button', { class: 'btn primary' });
  let off = null; let busy = false;

  const setGo = (label, fn) => { go.textContent = label; go.onclick = fn; go.disabled = false; };
  const download = async () => {
    busy = true; go.disabled = true; skip.disabled = true;
    later.textContent = 'Cancel'; later.onclick = () => window.api.updateCancel();
    progress.classList.remove('hidden'); bar.style.width = '0%';
    status.textContent = 'Downloading…';
    off = window.api.onUpdateProgress(({ got, total }) => {
      bar.style.width = `${Math.min(100, (got / total) * 100).toFixed(1)}%`;
      status.textContent = `Downloading… ${mb(got)} of ${mb(total)}`;
    });
    const d = await window.api.updateDownload();
    off?.(); off = null; busy = false;
    later.textContent = 'Later'; later.onclick = () => close(); skip.disabled = false;
    if (!d.ok) {
      progress.classList.add('hidden');
      status.textContent = d.cancelled ? 'Download cancelled.' : `Update failed: ${d.error}`;
      setGo('Try again', download);
      return;
    }
    bar.style.width = '100%';
    status.textContent = 'Ready. MixTape saves your project, closes, and opens again updated.';
    setGo('Restart and update', install);
  };
  const install = async () => {
    go.disabled = true; status.textContent = 'Saving and closing…';
    try { if (state.project) await saveProject(); } catch { /* the installer still runs; autosave has the rest */ }
    const res = await window.api.updateInstall();
    if (!res.ok) { status.textContent = res.error; go.disabled = false; }
  };
  if (r.canInstall) setGo('Download and install', download);
  else setGo('Open download page', () => { window.api.updatePage(); close(); });

  const auto = el('input', { type: 'checkbox', checked: prefs.check, onchange: () => window.api.updatePrefs({ check: auto.checked }) });
  const modal = el('div', { class: 'modal update-modal' },
    el('div', { class: 'modal-head' }, `MixTape ${r.version} is available`, el('button', { class: 'icon-btn', onclick: () => close() }, icon('x', 16))),
    el('div', { class: 'modal-body' },
      el('div', { class: 'update-notes' }, plain(r.notes) || 'No release notes.'),
      r.canInstall ? null : el('div', { class: 'hint' }, prefs.installed
        ? "This release can't be installed from inside MixTape. Get it from the download page."
        : 'This copy of MixTape is portable (or run from source), so it can\'t update itself. Download the new version from the release page.'),
      progress,
      el('label', { class: 'update-auto' }, auto, 'Check for updates when MixTape starts')),
    el('div', { class: 'modal-foot' }, status, skip, later, go));
  const back = el('div', { class: 'modal-back' }, modal);
  const close = () => { if (busy) return; off?.(); back.remove(); };
  back.addEventListener('mousedown', (e) => { if (e.target === back) close(); });
  document.getElementById('modal-root').appendChild(back);
}
