// Collaboration: two people edit one project at the same time, each on their own computer.
//
// Connection: a direct (peer-to-peer) WebRTC link, set up by swapping two codes by hand, so no MixTape server
// is involved. The host makes an invite code and sends it to the friend however they like (Discord, a text);
// the friend pastes it and gets a reply code to send back. A public STUN server (Google's or Cloudflare's) is
// asked for each computer's outside address so the two can find each other; nothing of the project goes to it.
// Both must run the same MixTape version: the codes carry it and are refused otherwise.
//
// Editing: each finished change (a commit in state.js) is turned into a patch (jsonpatch.js) that names only what
// changed, keyed by the ids of tracks, layers, effects and media, so edits to different layers don't overwrite
// each other. The host's copy is the reference: after changes it sends a short hash of its project, and if the
// guest's copy differs the guest takes the host's whole project. Undo only reverses your own steps.
// Where files are on disk (media paths, preview copies) stays out of patches: each computer has its own.
//
// Media: a media file the other person has and you don't is copied over the link into
// Documents\MixTape\Shared media (main.js writes it there; the name is cleaned first).
//
// Presence: each side sends what it has selected, the group it is inside, its Library and Inspector tabs and its
// playhead. The other's selection is outlined in their colour on the timeline and canvas, their playhead is a
// thin line in that colour, and their tabs get a dot.
import { state, on, emit, applyExternal, setStepPatcher, lastSnapshot, loadProjectData, saveProject, findClip, select, media as mediaById } from './state.js';
import { diff, apply, stableStringify, hashString } from './jsonpatch.js';
import { el, icon, toast, mediaUrl, basename } from './util.js';
import { drawerOpen } from './layout.js';
import * as SRC from './sources.js';

const ICE = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] }];
const INVITE = 'MTINVITE-';
const REPLY = 'MTREPLY-';
const PROTO = 1;
const PART = 60000; // characters per message part (data channel messages are kept well under 256 KB)
const CHUNK = 64 * 1024; // bytes per media file piece
const LOCAL_MEDIA = ['path', 'proxy', 'scrub', 'scrubState', 'scrubShort', 'missing', 'source'];
const NAME_KEY = 'mixtape.collabName';

let S = null; // the session, while there is one
let openEditor = () => {};
let appVersion = '';

const clone = (o) => JSON.parse(JSON.stringify(o));
export const inSession = () => !!(S && S.open);

// ---------- what is shared ----------
function shareable(p) {
  delete p.thumb; delete p.durationCache;
  p.media = (p.media || []).map((m) => { const o = { ...m }; LOCAL_MEDIA.forEach((k) => delete o[k]); return o; });
  const walk = (tracks) => (tracks || []).forEach((t) => t.clips.forEach((c) => {
    if (c.smooth) { delete c.smooth.file; delete c.smooth.from; delete c.smooth.to; }
    if (c.tracks) walk(c.tracks);
  }));
  walk(p.tracks);
  return p;
}
const sharedNow = () => shareable(JSON.parse(lastSnapshot()));
const hashOf = (p) => hashString(stableStringify(p));

// ---------- codes ----------
const b64u = (bytes) => { let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
const unb64u = (s) => { const b = atob(s.replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from(b, (c) => c.charCodeAt(0)); };
async function pipe(bytes, stream) { return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer()); }
async function makeCode(prefix, obj) { return prefix + b64u(await pipe(new TextEncoder().encode(JSON.stringify(obj)), new CompressionStream('deflate-raw'))); }
async function readCode(prefix, text) {
  const s = String(text || '').replace(/\s+/g, '');
  if (!s.startsWith(prefix)) {
    if (s.startsWith(prefix === INVITE ? REPLY : INVITE)) throw new Error(prefix === INVITE ? 'That is a reply code. Paste the invite code your friend sent you.' : 'That is an invite code. Paste the reply code your friend sent back.');
    throw new Error('That is not a MixTape code. Copy the whole code, it starts with ' + prefix);
  }
  let obj;
  try { obj = JSON.parse(new TextDecoder().decode(await pipe(unb64u(s.slice(prefix.length)), new DecompressionStream('deflate-raw')))); } catch { throw new Error('The code is damaged or cut off. Copy the whole code again.'); }
  if (!obj || obj.p !== PROTO || typeof obj.sdp !== 'string') throw new Error('This code is from a different kind of MixTape session.');
  if (obj.v !== appVersion) throw new Error(`Your friend has MixTape ${obj.v || '(unknown)'} and you have ${appVersion}. Both need the same version: update the older one (Menu › Check for updates).`);
  return obj;
}
function gathered(pc) {
  return new Promise((res) => {
    if (pc.iceGatheringState === 'complete') { res(); return; }
    const t = setTimeout(res, 6000);
    pc.addEventListener('icegatheringstatechange', () => { if (pc.iceGatheringState === 'complete') { clearTimeout(t); res(); } });
  });
}
const cleanName = (n) => String(n || '').replace(/[\x00-\x1f]/g, '').trim().slice(0, 32) || 'Friend';

// ---------- session ----------
function newSession(role, name) {
  const pc = new RTCPeerConnection({ iceServers: ICE });
  S = {
    role, pc, name, open: false, peer: null, pres: null, seq: 0, acked: 0, lastShared: null,
    inbox: [], parts: new Map(), out: Promise.resolve(), medOut: Promise.resolve(),
    wanted: new Set(), recv: null, recvQ: Promise.resolve(), xfer: { files: 0, done: 0, bytes: 0, got: 0, sending: 0 },
    timers: [], ended: false, onOpen: null,
  };
  pc.addEventListener('connectionstatechange', () => {
    if (!S || S.pc !== pc) return;
    if (pc.connectionState === 'failed') end(S.open ? 'The connection to your friend was lost.' : 'Couldn\'t connect. Some networks (school, work, some mobile data) block direct connections: try another network, or both join the same VPN (for example Tailscale) and try again.');
    else if (pc.connectionState === 'disconnected') setTimeout(() => { if (S && S.pc === pc && pc.connectionState === 'disconnected') end('The connection to your friend was lost.'); }, 8000);
  });
  return S;
}
function wire(ch) {
  ch.binaryType = 'arraybuffer';
  if (ch.label === 'media') { S.med = ch; ch.onmessage = (e) => onMedia(e.data); ch.bufferedAmountLowThreshold = 1 << 20; return; }
  S.ch = ch;
  const hello = () => sendNow({ t: 'hello', v: appVersion, name: S.name, role: S.role });
  if (ch.readyState === 'open') hello(); else ch.onopen = hello;
  ch.onmessage = (e) => onRaw(e.data);
  ch.onclose = () => { if (S && S.ch === ch) end(S.open ? `${S.peer ? S.peer.name : 'Your friend'} left the session. You keep your copy of the project.` : null); };
}

function send(obj) { if (!S || !S.ch) return Promise.resolve(); const s = S; s.out = s.out.then(() => sendNow(obj, s)).catch((e) => console.warn('collab send', e)); return s.out; }
async function sendNow(obj, s = S) {
  const ch = s && s.ch;
  if (!ch || ch.readyState !== 'open') return;
  const text = JSON.stringify(obj);
  const pieces = text.length <= PART ? [text] : Array.from({ length: Math.ceil(text.length / PART) }, (_, i) => text.slice(i * PART, (i + 1) * PART));
  const id = pieces.length > 1 ? Math.random().toString(36).slice(2) : null;
  for (let i = 0; i < pieces.length; i++) {
    if (ch.bufferedAmount > 4 << 20) await new Promise((r) => { ch.bufferedAmountLowThreshold = 1 << 20; ch.addEventListener('bufferedamountlow', r, { once: true }); });
    if (ch.readyState !== 'open') return;
    ch.send(id ? JSON.stringify({ t: 'part', id, i, n: pieces.length, d: pieces[i] }) : pieces[i]);
  }
}
function onRaw(data) {
  let m;
  try { m = JSON.parse(data); } catch { return; }
  if (m.t === 'part') {
    if (typeof m.id !== 'string' || !(m.n > 0) || m.n > 20000) return;
    const p = S.parts.get(m.id) || { n: m.n, got: 0, d: [] };
    if (p.d[m.i] === undefined) { p.d[m.i] = String(m.d); p.got++; }
    S.parts.set(m.id, p);
    if (p.got < p.n) return;
    S.parts.delete(m.id);
    try { m = JSON.parse(p.d.join('')); } catch { return; }
  }
  onMessage(m);
}

// Edits from the other side wait while this person is dragging something or typing, so a drag isn't cut in two.
let pointerDown = false; let lastKey = 0;
function busy() {
  if (pointerDown) return true;
  const a = document.activeElement;
  const typing = a && (a.tagName === 'TEXTAREA' || (a.tagName === 'INPUT' && !['range', 'checkbox', 'radio', 'button', 'color'].includes(a.type)) || a.isContentEditable) && !a.closest('.collab-modal');
  return typing && Date.now() - lastKey < 2500;
}
function flushInbox() {
  if (!S || busy()) return;
  while (S && S.inbox.length && !busy()) handleEdit(S.inbox.shift());
}

function onMessage(m) {
  if (!S || !m || typeof m.t !== 'string') return;
  switch (m.t) {
    case 'hello': {
      if (m.v !== appVersion) { sendNow({ t: 'bye', why: 'version' }); end(`Your friend has MixTape ${m.v} and you have ${appVersion}. Both need the same version.`); return; }
      S.peer = { name: cleanName(m.name) };
      if (S.role === 'host') {
        S.open = true;
        S.lastShared = sharedNow();
        send({ t: 'init', project: S.lastShared, name: S.name });
        started();
      }
      return;
    }
    case 'init': if (S.role === 'guest' && !S.open) joinProject(m.project); return;
    case 'pres': S.pres = m; paintPresence(); return;
    case 'bye': end(m.why === 'version' ? 'Your friend has a different MixTape version. Both need the same version.' : `${S.peer ? S.peer.name : 'Your friend'} ended the session. You keep your copy of the project.`); return;
    case 'patch': case 'sum': case 'full': if (S.open) { S.inbox.push(m); flushInbox(); } return;
    case 'resync': if (S.role === 'host' && S.open) send({ t: 'full', project: S.lastShared, ack: S.acked }); return;
    case 'want': offerFile(m.id); return;
    case 'nofile': S.wanted.delete(m.id); return;
    case 'offer': takeOffer(m); return;
    case 'go': sendFile(m.id); return;
    case 'skip': return;
    default:
  }
}

// ---------- edits ----------
// A change made here: send what changed since the last thing both sides agreed on.
function onLocalChange() {
  if (!inSession()) return;
  const now = sharedNow();
  const p = diff(S.lastShared, now);
  S.lastShared = now;
  if (!p) return;
  send({ t: 'patch', p, seq: ++S.seq });
  if (S.role === 'host') scheduleSum();
}
// Anything changed here but not yet committed goes first, so it isn't folded into the other side's edit and lost.
function commitPending() {
  if (state.project && JSON.stringify(state.project) !== lastSnapshot()) window.__mt.commit();
}
function handleEdit(m) {
  if (!state.project) return;
  if (m.t === 'patch') {
    commitPending();
    applyExternal((proj) => apply(proj, m.p));
    S.lastShared = sharedNow();
    if (S.role === 'host') { S.acked = Math.max(S.acked, Number(m.seq) || 0); scheduleSum(); }
    afterRemote();
  } else if (m.t === 'sum') {
    if (S.role !== 'guest' || m.ack !== S.seq) return; // our own edits are still on their way
    if (hashOf(S.lastShared) !== m.h) send({ t: 'resync' });
  } else if (m.t === 'full') {
    if (S.role !== 'guest' || m.ack !== S.seq) { if (S.role === 'guest') send({ t: 'resync' }); return; }
    commitPending();
    applyExternal((proj) => replaceShared(proj, m.project));
    S.lastShared = sharedNow();
    afterRemote();
  }
}
function replaceShared(proj, full) {
  const keep = new Map(proj.media.map((x) => [x.id, x]));
  for (const k of Object.keys(proj)) if (!(k in full) && k !== 'thumb' && k !== 'durationCache') delete proj[k];
  Object.assign(proj, clone(full));
  proj.media.forEach((x) => { const k = keep.get(x.id); if (k) LOCAL_MEDIA.forEach((f) => { if (k[f] !== undefined) x[f] = k[f]; }); });
}
function scheduleSum() {
  clearTimeout(S.sumTimer);
  const s = S;
  s.sumTimer = setTimeout(() => { if (S === s && s.open) send({ t: 'sum', h: hashOf(s.lastShared), ack: s.acked }); }, 700);
}
function afterRemote() { wantMissing(); paintPresence(); }

// ---------- joining ----------
async function joinProject(shared) {
  if (!shared || !Array.isArray(shared.tracks) || !Array.isArray(shared.media)) { end('Your friend sent a project this MixTape can\'t read.'); return; }
  const P = clone(shared);
  P.media.forEach((x) => { x.path = ''; x.missing = true; });
  P.name = String(P.name || 'Shared project');
  if (state.project && state.filePath) await saveProject();
  const file = await window.api.newProjectPath(`${P.name} (shared)`);
  loadProjectData(P, file);
  S.open = true;
  S.lastShared = sharedNow();
  await saveProject();
  openEditor();
  started();
  wantMissing();
}

// ---------- media files ----------
function wantMissing() {
  if (!inSession() || !state.project) return;
  for (const x of state.project.media) {
    if (x.path && !x.missing) continue;
    if (!x.path && !x.missing) applyExternal(() => { x.missing = true; });
    if (S.wanted.has(x.id)) continue;
    S.wanted.add(x.id);
    send({ t: 'want', id: x.id });
  }
}
async function offerFile(id) {
  const x = state.project && mediaById(id);
  if (!x || x.missing || !x.path) { send({ t: 'nofile', id }); return; }
  let size = 0;
  try {
    const r = await fetch(mediaUrl(x.path), { headers: { Range: 'bytes=0-0' } });
    const cr = r.headers.get('content-range');
    size = cr ? Number(cr.split('/')[1]) : Number(r.headers.get('content-length'));
    if (r.body) r.body.cancel().catch(() => {});
  } catch { /* not readable */ }
  if (!(size > 0)) { send({ t: 'nofile', id }); return; }
  send({ t: 'offer', id, name: x.name || basename(x.path), size });
}
async function takeOffer(m) {
  const x = state.project && mediaById(m.id);
  if (!x || (x.path && !x.missing)) { send({ t: 'skip', id: m.id }); return; }
  try {
    const have = await window.api.collabFileFind(m.name, m.size);
    if (have) { link(m.id, have); send({ t: 'skip', id: m.id }); return; }
    const token = await window.api.collabFileOpen(m.name, m.size);
    S.pending = S.pending || new Map();
    S.pending.set(m.id, { token, size: Number(m.size), name: m.name });
    S.xfer.files++; S.xfer.bytes += Number(m.size);
    send({ t: 'go', id: m.id });
    paintChip();
  } catch (e) { console.warn('collab file', e); S.wanted.delete(m.id); }
}
// Files go out one at a time on the "media" channel: a header, the bytes, then an end marker.
function sendFile(id) {
  const s = S;
  s.medOut = s.medOut.then(async () => {
    const x = state.project && mediaById(id);
    const ch = s.med;
    if (!x || !x.path || !ch || ch.readyState !== 'open') return;
    s.xfer.sending++; paintChip();
    try {
      ch.send(JSON.stringify({ id, start: true }));
      const res = await fetch(mediaUrl(x.path));
      const rd = res.body.getReader();
      for (;;) {
        const { done, value } = await rd.read();
        if (done) break;
        for (let o = 0; o < value.length; o += CHUNK) {
          if (S !== s || ch.readyState !== 'open') { rd.cancel().catch(() => {}); return; }
          if (ch.bufferedAmount > 8 << 20) await new Promise((r) => ch.addEventListener('bufferedamountlow', r, { once: true }));
          ch.send(value.subarray(o, Math.min(value.length, o + CHUNK)));
        }
      }
      ch.send(JSON.stringify({ id, end: true }));
    } finally { s.xfer.sending--; paintChip(); }
  }).catch((e) => console.warn('collab send file', e));
}
function onMedia(data) {
  if (!S) return;
  const s = S;
  if (typeof data === 'string') {
    let m; try { m = JSON.parse(data); } catch { return; }
    const p = s.pending && s.pending.get(m.id);
    if (!p) return;
    if (m.start) { s.recv = { id: m.id, p, buf: [], len: 0 }; return; }
    if (m.end && s.recv && s.recv.id === m.id) {
      const r = s.recv; s.recv = null;
      flushRecv(r);
      s.recvQ = s.recvQ.then(async () => {
        s.pending.delete(m.id);
        try { const file = await window.api.collabFileDone(p.token); if (S === s) { link(m.id, file); s.xfer.done++; } }
        catch (e) { toast(`Couldn't receive ${p.name}: ${e.message || e}`, 'error', 6000); }
        paintChip();
      });
    }
    return;
  }
  const r = s.recv;
  if (!r) return;
  r.buf.push(new Uint8Array(data)); r.len += data.byteLength; s.xfer.got += data.byteLength;
  if (r.len >= 1 << 20) flushRecv(r);
  paintChipSoon();
}
function flushRecv(r) {
  if (!r.len) return;
  const all = new Uint8Array(r.len); let o = 0;
  for (const b of r.buf) { all.set(b, o); o += b.length; }
  r.buf = []; r.len = 0;
  const s = S;
  s.recvQ = s.recvQ.then(() => window.api.collabFileWrite(r.p.token, all)).catch((e) => console.warn('collab write', e));
}
function link(id, file) {
  const x = mediaById(id);
  if (!x) return;
  applyExternal(() => { x.path = file; delete x.missing; });
  SRC.forgetMedia(id);
  emit('media');
  import('./media.js').then((M) => M.queueScrubCopies([x])).catch(() => {});
}

// ---------- presence ----------
let lastPres = '';
function myPresence() {
  const lib = document.querySelector('.lib-tab.active');
  return {
    t: 'pres', sel: state.sel, multi: state.multi.slice(0, 50), ctx: state.ctx, time: Math.round(state.time * 100) / 100, playing: !!state.playing,
    lib: lib ? lib.dataset.tab : null, drawer: drawerOpen(), insp: state.inspTab || null,
  };
}
function presenceTick() {
  if (!inSession()) return;
  if (!state.project) { endSession('You left the project, so the shared session ended. You keep your copy.'); return; }
  const p = myPresence();
  const k = JSON.stringify(p);
  if (k !== lastPres) { lastPres = k; send(p); }
  flushInbox();
  paintPresence();
}

const clipName = (id) => { const f = findClip(id); return f ? f.clip.name || f.clip.kind : null; };
const tabLabel = (sel, id) => { const b = id && document.querySelector(`${sel}[data-tab="${CSS.escape(id)}"]`); return b ? (b.title || b.textContent).replace(/\s*\((Alt|Ctrl)\+[^)]*\)\s*$/, '').trim() : id ? id[0].toUpperCase() + id.slice(1) : null; };
function fmtTime(t) { const m = Math.floor(t / 60); return `${m}:${(t - m * 60).toFixed(1).padStart(4, '0')}`; }

let peerBoxKey = '';
function paintPresence() {
  const P = inSession() ? S.pres : null;
  const ids = P ? [...(P.multi || []), ...(P.sel ? [P.sel] : [])].filter((x) => typeof x === 'string') : [];
  // timeline
  const tracks = document.getElementById('tl-tracks');
  if (tracks) {
    tracks.querySelectorAll('.clip.peer-sel').forEach((n) => { if (!ids.includes(n.dataset.clip)) { n.classList.remove('peer-sel'); n.querySelector('.peer-tag')?.remove(); } });
    for (const id of ids) {
      const n = tracks.querySelector(`.clip[data-clip="${CSS.escape(id)}"]`);
      if (!n) continue;
      n.classList.add('peer-sel');
      if (id === P.sel && !n.querySelector('.peer-tag')) n.appendChild(el('span', { class: 'peer-tag' }, S.peer.name));
    }
  }
  const inner = document.getElementById('tl-inner');
  let head = document.getElementById('tl-peerhead');
  if (P && inner && state.project) {
    if (!head) { head = el('div', { id: 'tl-peerhead', class: 'tl-peerhead' }, el('span', {})); inner.appendChild(head); }
    head.style.left = `${16 + (Number(P.time) || 0) * state.zoom}px`;
    head.firstChild.textContent = S.peer.name;
    head.title = `${S.peer.name}'s playhead (${fmtTime(Number(P.time) || 0)})`;
  } else if (head) head.remove();
  // tabs
  document.querySelectorAll('.peer-here').forEach((n) => n.classList.remove('peer-here'));
  if (P) {
    if (P.lib && P.drawer) document.querySelector(`.lib-tab[data-tab="${CSS.escape(P.lib)}"]`)?.classList.add('peer-here');
    if (P.insp && P.sel && P.sel === state.sel) document.querySelector(`.insp-tab[data-tab="${CSS.escape(P.insp)}"]`)?.classList.add('peer-here');
  }
  // canvas
  const key = ids.join('|');
  if (key !== peerBoxKey) { peerBoxKey = key; import('./preview.js').then((M) => M.setPeerSelection(ids)).catch(() => {}); }
  paintChip();
}

// ---------- top bar ----------
let paintTimer = null;
function paintChipSoon() { if (!paintTimer) paintTimer = setTimeout(() => { paintTimer = null; paintChip(); }, 250); }
let chipKey = '';
function paintChip() {
  const b = document.getElementById('collab-btn');
  if (!b) return;
  const key = inSession() ? JSON.stringify([S.peer.name, S.pres && S.pres.sel, S.pres && S.pres.ctx, S.xfer, S.pres && S.pres.sel && clipName(S.pres.sel)]) : '';
  if (key === chipKey && b.childNodes.length) return;
  chipKey = key;
  b.innerHTML = '';
  if (!inSession()) { b.className = 'btn ghost collab-btn'; b.append(icon('users', 15), 'Collaborate'); b.title = 'Edit this project together with a friend'; return; }
  b.className = 'btn ghost collab-btn live';
  const P = S.pres || {};
  const what = P.sel ? `on "${clipName(P.sel) || 'a layer'}"` : P.ctx && P.ctx.length ? 'inside a group' : 'nothing selected';
  const x = S.xfer;
  const busyFiles = x.files > x.done ? ` · receiving ${x.done + 1}/${x.files} (${Math.round((x.got / Math.max(1, x.bytes)) * 100)}%)` : x.sending ? ' · sending a file' : '';
  b.append(el('span', { class: 'peer-dot' }), el('span', { class: 'peer-name' }, S.peer.name), el('span', { class: 'muted small' }, ` ${what}${busyFiles}`));
  b.title = `${S.peer.name} is editing with you. Click for details.`;
}

// ---------- dialogs ----------
function modal(title, body, foot) {
  const back = el('div', { class: 'modal-back' });
  const close = () => back.remove();
  back.append(el('div', { class: 'modal collab-modal' },
    el('div', { class: 'modal-head' }, title, el('button', { class: 'icon-btn', onclick: close, title: 'Close' }, icon('x', 16))),
    body, foot || null));
  back.addEventListener('mousedown', (e) => { if (e.target === back) close(); });
  back.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } });
  document.getElementById('modal-root').appendChild(back);
  return { back, close };
}
function codeBox(code) {
  const ta = el('textarea', { class: 'collab-code', readOnly: true, spellcheck: false, rows: 4 });
  ta.value = code;
  const copy = el('button', { class: 'btn', onclick: async () => { await navigator.clipboard.writeText(code); copy.textContent = 'Copied'; setTimeout(() => { copy.textContent = 'Copy code'; }, 1500); } }, 'Copy code');
  ta.addEventListener('focus', () => ta.select());
  return el('div', { class: 'collab-codebox' }, ta, copy);
}
function nameField() {
  const inp = el('input', { type: 'text', class: 'collab-name', maxLength: 32, placeholder: 'Your name', value: localStorage.getItem(NAME_KEY) || '' });
  return { node: el('label', { class: 'collab-row' }, el('span', {}, 'Your name (your friend sees it)'), inp), get: () => { const n = cleanName(inp.value); localStorage.setItem(NAME_KEY, n); return n; } };
}
const say = (node, text, kind = '') => { node.textContent = text; node.className = `collab-status ${kind}`; };

// Opens what fits: details of the session, or the invite / join choice.
export function openCollab(mode) {
  if (state.draft) { toast('Save or cancel the transition first.', 'warn'); return; }
  if (inSession()) { openSessionPanel(); return; }
  if (S && !S.open) end(null);
  if (mode === 'join' || !state.project) { openJoin(); return; }
  openHost();
}

function openHost() {
  const nm = nameField();
  const status = el('div', { class: 'collab-status' });
  const step2 = el('div', { class: 'collab-step hidden' });
  const make = el('button', { class: 'btn primary' }, 'Make an invite code');
  const body = el('div', { class: 'modal-body collab-body' },
    el('p', { class: 'hint' }, 'Edit this project together with a friend, live. They need the same MixTape version. Media files they don\'t have are copied to them.'),
    nm.node, el('div', { class: 'collab-actions' }, make, el('button', { class: 'btn ghost', onclick: () => { dlg.close(); openJoin(); } }, 'Join a friend instead…')),
    step2, status);
  const dlg = modal('Collaborate', body);
  make.onclick = async () => {
    make.disabled = true;
    say(status, 'Making the code…');
    try {
      const s = newSession('host', nm.get());
      wire(s.pc.createDataChannel('mt', { ordered: true }));
      wire(s.pc.createDataChannel('media', { ordered: true }));
      await s.pc.setLocalDescription(await s.pc.createOffer());
      await gathered(s.pc);
      if (S !== s) return;
      const code = await makeCode(INVITE, { p: PROTO, v: appVersion, sdp: s.pc.localDescription.sdp });
      const reply = el('textarea', { class: 'collab-code', spellcheck: false, rows: 3, placeholder: 'Paste their reply code here' });
      const go = el('button', { class: 'btn primary' }, 'Connect');
      step2.classList.remove('hidden');
      step2.append(
        el('div', { class: 'collab-label' }, '1. Send this invite code to your friend (Discord, a message…). They open MixTape › Join a friend and paste it.'), codeBox(code),
        el('div', { class: 'collab-label' }, '2. They get a reply code. Paste it here:'), reply, el('div', { class: 'collab-actions' }, go));
      say(status, '');
      go.onclick = async () => {
        try {
          const r = await readCode(REPLY, reply.value);
          go.disabled = true;
          say(status, 'Connecting…');
          s.onOpen = () => dlg.close();
          await s.pc.setRemoteDescription({ type: 'answer', sdp: r.sdp });
          setTimeout(() => { if (S === s && !s.open) say(status, 'Still connecting… If this takes more than a minute, your networks may block direct connections.', 'warn'); }, 15000);
        } catch (e) { go.disabled = false; say(status, e.message || String(e), 'error'); }
      };
    } catch (e) { make.disabled = false; say(status, `Couldn't make a code: ${e.message || e}`, 'error'); end(null); }
  };
}

function openJoin() {
  const nm = nameField();
  const status = el('div', { class: 'collab-status' });
  const invite = el('textarea', { class: 'collab-code', spellcheck: false, rows: 4, placeholder: 'Paste the invite code here (starts with MTINVITE-)' });
  const go = el('button', { class: 'btn primary' }, 'Make my reply code');
  const step2 = el('div', { class: 'collab-step hidden' });
  const body = el('div', { class: 'modal-body collab-body' },
    el('p', { class: 'hint' }, `Join a friend's project. You get your own copy (saved with your projects), kept in step with theirs while you're connected. Media files you don't have are copied into Documents\\MixTape\\Shared media.${state.project ? ' The project you have open now is saved and closed.' : ''}`),
    nm.node, el('div', { class: 'collab-label' }, 'Invite code from your friend'), invite, el('div', { class: 'collab-actions' }, go), step2, status);
  const dlg = modal('Join a friend', body);
  go.onclick = async () => {
    let s;
    try {
      const o = await readCode(INVITE, invite.value);
      go.disabled = true; invite.disabled = true;
      say(status, 'Making the reply code…');
      s = newSession('guest', nm.get());
      s.pc.ondatachannel = (e) => wire(e.channel);
      await s.pc.setRemoteDescription({ type: 'offer', sdp: o.sdp });
      await s.pc.setLocalDescription(await s.pc.createAnswer());
      await gathered(s.pc);
      if (S !== s) return;
      const code = await makeCode(REPLY, { p: PROTO, v: appVersion, sdp: s.pc.localDescription.sdp });
      step2.classList.remove('hidden');
      step2.append(el('div', { class: 'collab-label' }, 'Send this reply code back to your friend. The project opens as soon as they paste it.'), codeBox(code));
      say(status, 'Waiting for your friend to paste the reply code…');
      s.onOpen = () => dlg.close();
    } catch (e) { go.disabled = false; invite.disabled = false; say(status, e.message || String(e), 'error'); if (s) end(null); }
  };
}

function openSessionPanel() {
  const info = el('div', { class: 'collab-info' });
  const draw = () => {
    if (!inSession()) { dlg.close(); return; }
    const P = S.pres || {};
    const sel = [...(P.multi || []), ...(P.sel ? [P.sel] : [])];
    const row = (k, v) => el('div', { class: 'collab-inforow' }, el('span', { class: 'muted' }, k), el('span', {}, v));
    info.innerHTML = '';
    info.append(
      row('Selected', sel.length > 1 ? `${sel.length} layers` : P.sel ? clipName(P.sel) || 'a layer' : 'nothing'),
      row('Inside group', P.ctx && P.ctx.length ? clipName(P.ctx[P.ctx.length - 1]) || 'a group' : 'no (main timeline)'),
      row('Library tab', P.lib ? `${tabLabel('.lib-tab', P.lib)}${P.drawer ? '' : ' (closed)'}` : '-'),
      row('Inspector tab', P.insp ? tabLabel('.insp-tab', P.insp) : P.sel ? '-' : 'Details'),
      row('Playhead', `${fmtTime(Number(P.time) || 0)}${P.playing ? ' (playing)' : ''}`),
      row('You are', S.role === 'host' ? 'the host (your copy is the reference)' : 'a guest'),
    );
    const x = S.xfer;
    if (x.files) info.append(row('Files received', `${x.done} of ${x.files}`));
  };
  const body = el('div', { class: 'modal-body collab-body' },
    el('p', { class: 'hint' }, 'Their selection shows in their colour on the timeline and canvas, their playhead as a thin line, and their open tabs with a dot.'), info);
  const foot = el('div', { class: 'modal-foot' },
    el('button', { class: 'btn ghost', onclick: () => { if (S && S.pres) import('./player.js').then((M) => { M.pause(); M.seek(Math.max(0, Number(S.pres.time) || 0)); }); } }, 'Go to their playhead'),
    el('button', { class: 'btn ghost', onclick: () => { const P = S && S.pres; if (!P) return; const ids = [...(P.multi || []), ...(P.sel ? [P.sel] : [])].filter((id) => findClip(id)); select(ids.pop() || null); state.multi = ids; emit('select', state.sel); } }, 'Select what they have'),
    el('button', { class: 'btn ghost', onclick: () => window.api.collabSharedFolder() }, 'Media folder'),
    el('span', { style: { flex: '1' } }),
    el('button', { class: 'btn danger', onclick: () => { sendNow({ t: 'bye' }).finally(() => end('You ended the session. You keep your copy of the project.')); } }, 'End session'));
  const dlg = modal(el('span', {}, el('span', { class: 'peer-dot' }), ` Editing with ${S.peer.name}`), body, foot);
  draw();
  const t = setInterval(() => { if (!dlg.back.isConnected) clearInterval(t); else draw(); }, 400);
}

function started() {
  setStepPatcher((from, to) => apply(state.project, diff(JSON.parse(from), JSON.parse(to))));
  lastPres = '';
  if (S.onOpen) S.onOpen();
  toast(`You're editing together with ${S.peer.name}.`, 'ok', 5000);
  paintPresence();
}

function end(msg) {
  const s = S;
  if (!s || s.ended) return;
  s.ended = true;
  S = null;
  try { s.ch && s.ch.close(); } catch { /* closed */ }
  try { s.med && s.med.close(); } catch { /* closed */ }
  try { s.pc.close(); } catch { /* closed */ }
  clearTimeout(s.sumTimer);
  if (s.pending) for (const p of s.pending.values()) window.api.collabFileAbort(p.token).catch(() => {});
  setStepPatcher(null);
  paintPresence();
  if (msg) toast(msg, s.open ? 'info' : 'error', 8000);
}
export function endSession(msg) { if (S) { sendNow({ t: 'bye' }); end(msg || null); } }

export async function initCollab(onOpenEditor) {
  openEditor = onOpenEditor;
  appVersion = (await window.api.info().catch(() => ({}))).version || '';
  on('changed', onLocalChange);
  // opening another project (or going home) ends the session; the shared copy stays saved
  on('load', () => { if (S && S.open) endSession('You opened another project, so the shared session ended.'); });
  for (const evt of ['project', 'select', 'ctx']) on(evt, () => { if (inSession()) requestAnimationFrame(paintPresence); });
  window.addEventListener('pointerdown', () => { pointerDown = true; }, true);
  const up = () => { pointerDown = false; setTimeout(flushInbox, 60); };
  window.addEventListener('pointerup', up, true);
  window.addEventListener('pointercancel', up, true);
  window.addEventListener('blur', up);
  window.addEventListener('keydown', () => { lastKey = Date.now(); }, true);
  setInterval(presenceTick, 200);
  const b = document.getElementById('collab-btn');
  if (b) b.onclick = () => openCollab();
  const h = document.getElementById('collab-btn-home');
  if (h) { h.append(icon('users', 15), 'Join a friend'); h.onclick = () => openCollab('join'); }
  paintChip();
}
