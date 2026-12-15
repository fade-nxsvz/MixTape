// Patches between two versions of a project, for collaboration (collab.js).
//
// A patch only names what changed, so two people editing different layers don't overwrite each other:
//   { $: value }                               the value was replaced
//   { o: { key: patch, … }, d: [key, …] }      an object: changed keys, deleted keys
//   { a: { order, rm, add, ch } }              a list of things with ids (tracks, clips, media, effects):
//        order: the ids in their new order · rm: ids taken out · add: { id: item } new ones · ch: { id: patch }
// Lists without ids (keyframes, points) are replaced whole when they change.

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const keyed = (arr) => Array.isArray(arr) && arr.length > 0 && arr.every((x) => isObj(x) && typeof x.id === 'string');
const same = (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b);
const clone = (v) => (v === undefined ? v : JSON.parse(JSON.stringify(v)));

// Patch that turns a into b, or null when they are the same.
export function diff(a, b) {
  if (a === b) return null;
  if (isObj(a) && isObj(b)) {
    const o = {}; const d = [];
    for (const k of Object.keys(b)) {
      if (!(k in a)) { o[k] = { $: clone(b[k]) }; continue; }
      const p = diff(a[k], b[k]);
      if (p) o[k] = p;
    }
    for (const k of Object.keys(a)) if (!(k in b)) d.push(k);
    if (!Object.keys(o).length && !d.length) return null;
    const out = {};
    if (Object.keys(o).length) out.o = o;
    if (d.length) out.d = d;
    return out;
  }
  if (Array.isArray(a) && Array.isArray(b) && (keyed(a) || keyed(b)) && (!a.length || keyed(a)) && (!b.length || keyed(b))) {
    const A = new Map(a.map((x) => [x.id, x]));
    const B = new Set(b.map((x) => x.id));
    const order = b.map((x) => x.id);
    const rm = a.filter((x) => !B.has(x.id)).map((x) => x.id);
    const add = {}; const ch = {};
    for (const x of b) {
      if (!A.has(x.id)) add[x.id] = clone(x);
      else { const p = diff(A.get(x.id), x); if (p) ch[x.id] = p; }
    }
    const moved = order.join('\u0001') !== a.filter((x) => B.has(x.id)).map((x) => x.id).join('\u0001');
    if (!rm.length && !Object.keys(add).length && !Object.keys(ch).length && !moved) return null;
    return { a: { order, rm, add, ch } };
  }
  return same(a, b) ? null : { $: clone(b) };
}

// Apply a patch to `target` (changed in place where it can be) and return the result.
export function apply(target, p) {
  if (!p) return target;
  if ('$' in p) return clone(p.$);
  if (p.o || p.d) {
    const t = isObj(target) ? target : {};
    for (const [k, sub] of Object.entries(p.o || {})) t[k] = apply(t[k], sub);
    for (const k of p.d || []) delete t[k];
    return t;
  }
  if (p.a) {
    const list = Array.isArray(target) ? target : [];
    const { order, rm = [], add = {}, ch = {} } = p.a;
    const gone = new Set(rm);
    const byId = new Map(list.filter((x) => isObj(x)).map((x) => [x.id, x]));
    for (const [id, sub] of Object.entries(ch)) if (byId.has(id)) byId.set(id, apply(byId.get(id), sub));
    for (const [id, item] of Object.entries(add)) byId.set(id, clone(item));
    // the sender's order for what it knows; things only this side has (not yet seen there) stay after their neighbour
    const known = new Set(order);
    const out = order.filter((id) => byId.has(id) && !gone.has(id)).map((id) => byId.get(id));
    let prev = null;
    for (const x of list) {
      if (!isObj(x) || gone.has(x.id)) continue;
      if (known.has(x.id)) { prev = x.id; continue; }
      const i = prev ? out.findIndex((y) => y.id === prev) : -1;
      out.splice(i + 1, 0, byId.get(x.id) || x);
      prev = x.id;
    }
    list.length = 0; list.push(...out);
    return list;
  }
  return target;
}

// JSON with sorted keys, so both sides hash the same project the same way whatever order keys were added in.
export function stableStringify(v) {
  if (Array.isArray(v)) return `[${v.map((x) => (x === undefined ? 'null' : stableStringify(x))).join(',')}]`;
  if (isObj(v)) return `{${Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => `${JSON.stringify(k)}:${stableStringify(v[k])}`).join(',')}}`;
  return JSON.stringify(v);
}

// Short hash of a string (FNV-1a, two lanes).
export function hashString(s) {
  let h1 = 0x811c9dc5; let h2 = 0x01000193;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 16777619);
    h2 = Math.imul(h2 ^ c, 2246822519);
  }
  return (h1 >>> 0).toString(36) + (h2 >>> 0).toString(36) + s.length.toString(36);
}
