// Editing preferences shared by the timeline, player and Details tab. Kept for every project.
//   ripple: Q, W and Delete close the gap they leave on that track.
//   returnOnStop: pausing with Space or the play button puts the playhead back where playback started.
const subs = new Set();
const get = (k) => localStorage.getItem(k) === '1';
const set = (k, v) => { localStorage.setItem(k, v ? '1' : '0'); subs.forEach((f) => f()); };

export const rippleOn = () => get('mixtape.ripple');
export const setRipple = (v) => set('mixtape.ripple', v);
export const returnOnStop = () => get('mixtape.returnOnStop');
export const setReturnOnStop = (v) => set('mixtape.returnOnStop', v);
// edgeMode: what a scrub past the timeline's edge does — 'jump' (the view jumps 75%) or 'smooth' (it scrolls along).
export const edgeMode = () => (localStorage.getItem('mixtape.edgeMode') === 'smooth' ? 'smooth' : 'jump');
export const setEdgeMode = (v) => { localStorage.setItem('mixtape.edgeMode', v === 'smooth' ? 'smooth' : 'jump'); subs.forEach((f) => f()); };
export function onEditPrefs(f) { subs.add(f); return () => subs.delete(f); }
