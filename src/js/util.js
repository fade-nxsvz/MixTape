// Small shared helpers.
export const uid = (p = 'id') => `${p}_${Math.random().toString(36).slice(2, 10)}`;
export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
export const lerp = (a, b, t) => a + (b - a) * t;

export function mediaUrl(p) {
  return 'media://local/' + encodeURIComponent(String(p).replace(/\\/g, '/'));
}

export function fmtTimecode(t, fps = 30) {
  t = Math.max(0, t);
  const f = Math.floor((t - Math.floor(t)) * fps + 1e-6);
  const s = Math.floor(t) % 60;
  const m = Math.floor(t / 60) % 60;
  const h = Math.floor(t / 3600);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(h)}:${p(m)}:${p(s)}:${p(f)}`;
}
export function fmtShort(t) {
  t = Math.max(0, t);
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${m}:${s < 10 ? '0' : ''}${s.toFixed(1)}`;
}

export function hexToRgba(hex, a = 1) { // content colour
  let h = String(hex || '#000000').replace('#', ''); // content colour
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  const n = parseInt(h.slice(0, 6), 16) || 0;
  const alpha = h.length >= 8 ? parseInt(h.slice(6, 8), 16) / 255 : a;
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255, alpha];
}
export function rgbaToHex(c) {
  const to = (x) => Math.round(clamp(x, 0, 1) * 255).toString(16).padStart(2, '0');
  return `#${to(c[0])}${to(c[1])}${to(c[2])}`;
}
export function rgbaCss(c) {
  return `rgba(${Math.round(c[0] * 255)},${Math.round(c[1] * 255)},${Math.round(c[2] * 255)},${c[3] ?? 1})`; // content colour
}

// Panels don't show explanation text: each plain .hint becomes the tooltip of the nearest heading (an effect's
// name, a section title, else `fallbackHost`) and is removed. Warnings (.hint.warn) and status lines (.hint.keep) stay.
export function foldHints(root, fallbackHost) {
  root.querySelectorAll('.hint:not(.warn):not(.keep)').forEach((h) => {
    const txt = h.textContent.trim();
    const card = h.closest('.fx-card'); const sect = h.closest('.sect');
    const host = (card && card.querySelector('.fx-name')) || (sect && sect.querySelector(':scope > .sect-title')) || fallbackHost;
    if (host && txt && !(host.title || '').includes(txt)) host.title = host.title ? `${host.title}\n\n${txt}` : txt;
    h.remove();
  });
}

export function el(tag, attrs = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(e.style, v);
    else if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'html') e.innerHTML = v;
    else if (k in e && typeof v !== 'string') e[k] = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    e.appendChild(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return e;
}

export function debounce(fn, ms) {
  let t = null;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

export const deepClone = (o) => JSON.parse(JSON.stringify(o));

export function basename(p) { return String(p).split(/[\\/]/).pop(); }
export function extOf(p) { const b = basename(p); const i = b.lastIndexOf('.'); return i >= 0 ? b.slice(i + 1).toLowerCase() : ''; }

export const VIDEO_EXT = ['mp4', 'mov', 'm4v', 'webm', 'mkv', 'avi', 'wmv', 'flv', 'mpg', 'mpeg', 'ts', 'mts', 'm2ts', '3gp'];
export const AUDIO_EXT = ['mp3', 'wav', 'ogg', 'oga', 'm4a', 'aac', 'flac', 'opus', 'wma', 'aiff', 'aif'];
export const IMAGE_EXT = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'avif', 'svg'];
export function kindOfPath(p) {
  const e = extOf(p);
  if (VIDEO_EXT.includes(e)) return 'video';
  if (AUDIO_EXT.includes(e)) return 'audio';
  if (IMAGE_EXT.includes(e)) return 'image';
  return null;
}

let toastTimer = null;
// action: { label, run }: a button in the message, for example Undo
export function toast(msg, kind = 'info', ms = 3200, action = null) {
  const t = document.getElementById('toast');
  if (!t) return;
  t.textContent = msg;
  if (action) { const b = document.createElement('button'); b.className = 'btn small'; b.textContent = action.label; b.onclick = () => { t.className = 'toast'; action.run(); }; t.append(' ', b); }
  t.className = `toast show ${kind}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.className = 'toast'; }, ms);
}

// A yes / no question shown over the page.
export function askYesNo(title, body, okLabel) {
  return new Promise((resolve) => {
    const done = (v) => { window.removeEventListener('keydown', onKey, true); back.remove(); resolve(v); };
    const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(false); } };
    const modal = el('div', { class: 'modal small' },
      el('div', { class: 'modal-head' }, title, el('button', { class: 'icon-btn', onclick: () => done(false) }, icon('x', 16))),
      el('div', { class: 'modal-body' }, ...body),
      el('div', { class: 'modal-foot' }, el('button', { class: 'btn', onclick: () => done(false) }, 'Cancel'), el('button', { class: 'btn primary', onclick: () => done(true) }, okLabel)));
    const back = el('div', { class: 'modal-back' }, modal);
    back.addEventListener('pointerdown', (e) => { if (e.target === back) done(false); });
    window.addEventListener('keydown', onKey, true);
    document.getElementById('modal-root').appendChild(back);
  });
}

// Inline SVG icons (simple strokes, 24x24 viewBox).
const ICONS = {
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  moon: '<path d="M20 14.5A8 8 0 019.5 4a8 8 0 1010.5 10.5z"/>',
  contrast: '<circle cx="12" cy="12" r="8"/><path d="M12 4a8 8 0 010 16z" fill="currentColor"/>',
  pin: '<path d="M12 3l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.4 6.8 19.1l1-5.8L3.5 9.2l5.9-.9z"/>',
  unlink: '<path d="M9 7H7a5 5 0 000 10h2M15 7h2a5 5 0 014 8M8 12h3M3 3l18 18"/>',
  chevl: '<path d="M14 6l-6 6 6 6"/>',
  chevr: '<path d="M10 6l6 6-6 6"/>',
  chevd: '<path d="M6 10l6 6 6-6"/>',
  tape: '<rect x="2.5" y="5" width="19" height="14" rx="2"/><circle cx="8" cy="11" r="2"/><circle cx="16" cy="11" r="2"/><path d="M6 19l2-4h8l2 4"/>',
  fit: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
  media: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M10 9l5 3-5 3z" fill="currentColor"/>',
  audio: '<path d="M9 18V6l10-2v12"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="16.5" cy="16" r="2.5"/>',
  text: '<path d="M5 6h14M12 6v13M9 19h6"/>',
  shapes: '<circle cx="8" cy="8" r="4"/><rect x="12" y="12" width="8" height="8" rx="1"/>',
  effects: '<path d="M12 3l2 5 5 1-4 3.5 1.5 5.5L12 15l-4.5 3L9 12.5 5 9l5-1z"/>',
  transitions: '<path d="M4 6l7 6-7 6zM13 6l7 6-7 6z"/>',
  filters: '<circle cx="9" cy="10" r="5"/><circle cx="15" cy="10" r="5"/><circle cx="12" cy="15" r="5"/>',
  cc: '<circle cx="12" cy="12" r="8"/><path d="M12 4a8 8 0 0 1 0 16z" fill="currentColor"/>',
  aura: '<circle cx="12" cy="12" r="4"/><circle cx="12" cy="12" r="9" stroke-dasharray="2 3"/>',
  shake: '<rect x="7" y="7" width="10" height="10" rx="1"/><path d="M3 8v8M21 8v8"/>',
  adjust: '<path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/>',
  play: '<path d="M7 5l12 7-12 7z" fill="currentColor"/>',
  pause: '<rect x="6" y="5" width="4" height="14" fill="currentColor"/><rect x="14" y="5" width="4" height="14" fill="currentColor"/>',
  undo: '<path d="M9 14L4 9l5-5"/><path d="M4 9h10a6 6 0 010 12h-3"/>',
  redo: '<path d="M15 14l5-5-5-5"/><path d="M20 9H10a6 6 0 000 12h3"/>',
  split: '<path d="M12 3v18"/><path d="M6 8l-3 4 3 4M18 8l3 4-3 4"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5a1 1 0 00-1-1H5a1 1 0 00-1 1v10a1 1 0 001 1h3"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  eye: '<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  eyeoff: '<path d="M3 3l18 18M10.6 6.1A10 10 0 0112 6c6 0 10 6 10 6a17 17 0 01-3 3.6M6.5 7.5A17 17 0 002 12s4 6 10 6a9 9 0 004-1"/>',
  lock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 018 0v4"/>',
  unlock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 017.5-2"/>',
  vol: '<path d="M4 9h4l5-4v14l-5-4H4z"/><path d="M16 9a4 4 0 010 6"/>',
  mute: '<path d="M4 9h4l5-4v14l-5-4H4z"/><path d="M17 9l4 6M21 9l-4 6"/>',
  export: '<path d="M12 15V3M7 8l5-5 5 5"/><path d="M4 14v5a2 2 0 002 2h12a2 2 0 002-2v-5"/>',
  download: '<path d="M12 3v12M7 10l5 5 5-5"/><path d="M4 14v5a2 2 0 002 2h12a2 2 0 002-2v-5"/>',
  zoomin: '<circle cx="11" cy="11" r="7"/><path d="M21 21l-5-5M8 11h6M11 8v6"/>',
  zoomout: '<circle cx="11" cy="11" r="7"/><path d="M21 21l-5-5M8 11h6"/>',
  trackh: '<path d="M4 10h16M4 14h16"/><path d="M12 2v5M9.5 4.5L12 2l2.5 2.5M12 22v-5M9.5 19.5L12 22l2.5-2.5"/>',
  magnet: '<path d="M6 3v8a6 6 0 0012 0V3h-4v8a2 2 0 01-4 0V3z"/>',
  ripple: '<rect x="2" y="8" width="6" height="8" rx="1"/><rect x="16" y="8" width="6" height="8" rx="1"/><path d="M14 12H10M12 10l-2 2 2 2"/>',
  replay: '<path d="M3 12a9 9 0 109-9"/><path d="M3 4v5h5"/>',
  diamond: '<path d="M12 3l9 9-9 9-9-9z"/>',
  prev: '<path d="M15 6l-6 6 6 6"/>',
  next: '<path d="M9 6l6 6-6 6"/>',
  up: '<path d="M6 15l6-6 6 6"/>',
  down: '<path d="M6 9l6 6 6-6"/>',
  download: '<path d="M12 3v12M7 10l5 5 5-5"/><path d="M4 14v5a2 2 0 002 2h12a2 2 0 002-2v-5"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  home: '<path d="M3 11l9-7 9 7v9a1 1 0 01-1 1h-5v-6H9v6H4a1 1 0 01-1-1z"/>',
  folder: '<path d="M3 6a1 1 0 011-1h5l2 2h9a1 1 0 011 1v10a1 1 0 01-1 1H4a1 1 0 01-1-1z"/>',
  full: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
  gear: '<path d="M10.3 3h3.4l.5 2.4 1.7 1 2.3-.8 1.7 2.9-1.8 1.6v2l1.8 1.6-1.7 2.9-2.3-.8-1.7 1-.5 2.4h-3.4l-.5-2.4-1.7-1-2.3.8-1.7-2.9 1.8-1.6v-2L3.9 8.5l1.7-2.9 2.3.8 1.7-1z"/><circle cx="12" cy="12" r="2.8"/>',
  layers: '<path d="M12 3l9 5-9 5-9-5z"/><path d="M3 13l9 5 9-5"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="M21 21l-5-5"/>',
  film: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 4v16M17 4v16M3 9h4M3 15h4M17 9h4M17 15h4"/>',
  image: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="M21 17l-6-6-9 9"/>',
  record: '<circle cx="12" cy="12" r="7"/>',
  nul: '<rect x="5" y="5" width="14" height="14" rx="1" stroke-dasharray="3 2"/><path d="M12 8v8M8 12h8"/>',
  group: '<rect x="3" y="3" width="18" height="18" rx="2" stroke-dasharray="3 2"/><rect x="7" y="7" width="6" height="6" rx="1"/><rect x="11" y="11" width="6" height="6" rx="1"/>',
  users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0113 0"/><circle cx="17" cy="9" r="2.6"/><path d="M16 14.2a5 5 0 016 4.8"/>',
  link: '<path d="M10 14a4 4 0 005.7 0l3-3a4 4 0 00-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 00-5.7 0l-3 3a4 4 0 005.7 5.7l1-1"/>',
  star: '<path d="M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z"/>',
  bookmark: '<path d="M6 3h12v18l-6-4.5L6 21z"/>',
  paste: '<rect x="6" y="4" width="12" height="17" rx="2"/><path d="M9 4V3h6v1M9 10h6M9 14h6"/>',
  box: '<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/><path d="M4 7.5l8 4.5 8-4.5M12 12v9"/>',
  splitl: '<path d="M14 3v18"/><path d="M3 8h7v8H3" stroke-dasharray="2 2"/><path d="M18 9l3 3-3 3"/><path d="M5 10l3 4M8 10l-3 4"/>',
  splitr: '<path d="M10 3v18"/><path d="M21 8h-7v8h7" stroke-dasharray="2 2"/><path d="M6 9l-3 3 3 3"/><path d="M16 10l3 4M19 10l-3 4"/>',
  check: '<rect x="4" y="4" width="16" height="16" rx="3"/><path d="M8 12l3 3 5-6"/>',
  square: '<rect x="4" y="4" width="16" height="16" rx="3"/>',
  sparkle: '<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z"/>',
  wave: '<path d="M3 12c2-6 4-6 6 0s4 6 6 0 4-6 6 0"/>',
  // for plugin tabs: stems (bars split into layers), captions (speech bubble with lines), compress (arrows in)
  stems: '<path d="M4 6h16M4 10h11M4 14h14M4 18h8"/>',
  captions: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M7 11h4M13 11h4M7 15h7"/>',
  compress: '<path d="M4 9h5V4M20 9h-5V4M4 15h5v5M20 15h-5v5"/>',
  mask: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="12" cy="12" r="5" fill="currentColor" fill-opacity=".35"/>',
  graph: '<path d="M3 20h18M4 17c4 0 4-10 8-10s4 6 8 6"/><circle cx="4" cy="17" r="1.6"/><circle cx="20" cy="13" r="1.6"/>',
  snapshot: '<path d="M4 8h3.5l2-3h5l2 3H20v11H4z"/><circle cx="12" cy="13" r="3.5"/>',
  camera: '<rect x="3" y="7" width="13" height="11" rx="2"/><path d="M16 11l5-3v9l-5-3"/>',
  manga: '<rect x="3" y="3" width="18" height="18" rx="1.5"/><path d="M3 11h9l3-8M12 11v10"/><path d="M15.5 14.5a2.5 2 0 104 0 2.5 2 0 10-4 0"/>',
  orbit: '<circle cx="12" cy="12" r="3"/><ellipse cx="12" cy="12" rx="10" ry="4"/><ellipse cx="12" cy="12" rx="4" ry="10" transform="rotate(45 12 12)"/>',
};
export function icon(name, size = 18) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('width', size);
  s.setAttribute('height', size);
  s.setAttribute('fill', 'none');
  s.setAttribute('stroke', 'currentColor');
  s.setAttribute('stroke-width', '1.8');
  s.setAttribute('stroke-linecap', 'round');
  s.setAttribute('stroke-linejoin', 'round');
  s.innerHTML = ICONS[name] || ICONS.plus;
  s.classList.add('icon');
  return s;
}
