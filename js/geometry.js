// Works on the triangles of a file: finds loose pieces, cuts parts out, wraps patterns around them,
// and removes triangles. The viewer and the exporter both use it, so they always agree.
import * as THREE from 'three';
import { MeshoptSimplifier } from '../vendor/meshopt_simplifier.js';
import { GlbEditor, SIZES } from './glb.js';
import { frontOf, isUnder, parentsOf, boneAt } from './rig.js';

const mapValues = (o, f) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, f(v, k)]));

// { attrs: { POSITION: { a, n, type, normalized } }, targets: [...], index, count }
export function readPrim(g, prim) {
  const get = i => { const a = g.json.accessors[i]; return { a: g.read(i), n: SIZES[a.type], type: a.type, normalized: a.normalized }; };
  const attrs = mapValues(prim.attributes, get), count = attrs.POSITION.a.length / 3;
  return { attrs, count, targets: (prim.targets ?? []).map(t => mapValues(t, get)),
    index: prim.indices === undefined ? Uint32Array.from({ length: count }, (_, i) => i) : Uint32Array.from(g.read(prim.indices)) };
}

// Where painted lamp light (lights.js) is kept on a primitive, or undefined.
export const lightOf = (json, prim) => { const m = json.materials?.[prim.material]; return m?.extras?.painted_light && prim.attributes[`TEXCOORD_${m.emissiveTexture?.texCoord}`] !== undefined ? `TEXCOORD_${m.emissiveTexture.texCoord}` : undefined; };

// A smaller set of the same data with only the given triangles.
// uv: { at: Float32Array (2 per corner), variant: Uint8Array (corners that must not be shared) }
export function cut(data, index, { uv, offset = 0, extraTarget } = {}) {
  const from = [], index2 = new Uint32Array(index.length), known = new Map(), uv1 = [];
  for (let i = 0; i < index.length; i++) {
    const key = index[i] * 256 + (uv?.variant[i] ?? 0);
    let v = known.get(key);
    if (v === undefined) {
      known.set(key, v = from.push(index[i]) - 1);
      if (uv) uv1.push(uv.at[i * 2], uv.at[i * 2 + 1]);
    }
    index2[i] = v;
  }
  const pick = x => {
    const a = new x.a.constructor(from.length * x.n);
    from.forEach((v, i) => { for (let k = 0; k < x.n; k++) a[i * x.n + k] = x.a[v * x.n + k]; });
    return { ...x, a };
  };
  const out = { attrs: mapValues(data.attrs, pick), targets: data.targets.map(t => mapValues(t, pick)), index: index2, count: from.length, from };
  if (extraTarget) for (const t of extraTarget) out.targets.push(mapValues(t, pick));
  if (uv) out.attrs.TEXCOORD_0 ??= { a: new Float32Array(from.length * 2), n: 2, type: 'VEC2' }; // sets must be numbered without gaps
  if (uv) out.attrs.TEXCOORD_1 = { a: Float32Array.from(uv1), n: 2, type: 'VEC2' };
  if (offset && out.attrs.NORMAL) {
    const p = out.attrs.POSITION.a, n = asFloats(out.attrs.NORMAL);
    for (let i = 0; i < p.length; i++) p[i] += n[i] * offset;
  }
  return out;
}
const UNIT = new Map([[Int8Array, 127], [Uint8Array, 255], [Int16Array, 32767], [Uint16Array, 65535]]);
export function asFloats({ a, normalized }) {
  if (a instanceof Float32Array) return a;
  const unit = normalized ? UNIT.get(a.constructor) : 1;
  return Float32Array.from(a, v => normalized ? Math.max(-1, v / unit) : v);
}

/* ---------- loose pieces ---------- */
// For every vertex the number of the piece it belongs to. Vertices at the same spot count as joined.
export function piecesOf(data) {
  if (data.pieces) return data.pieces;
  const p = data.attrs.POSITION.a, up = new Int32Array(data.count), spot = new Map();
  for (let v = 0; v < data.count; v++) {
    const key = `${Math.round(p[v * 3] * 2e4)},${Math.round(p[v * 3 + 1] * 2e4)},${Math.round(p[v * 3 + 2] * 2e4)}`;
    up[v] = spot.get(key) ?? (spot.set(key, v), v);
  }
  const top = v => { while (up[v] !== v) v = up[v] = up[up[v]]; return v; };
  const { index } = data;
  for (let i = 0; i < index.length; i += 3) {
    const a = top(index[i]), b = top(index[i + 1]), c = top(index[i + 2]), low = Math.min(a, b, c);
    up[a] = up[b] = up[c] = low;
  }
  return data.pieces = Int32Array.from(up, (_, v) => top(v));
}

/* ---------- where things rest ---------- */
// Resting position of every vertex in avatar space, and the node each one mostly follows.
export function restPose(avatar, m, data) {
  if (data.rest) return data.rest;
  const { json, worlds } = avatar, node = json.nodes.findIndex(n => n.mesh === m), skin = json.skins?.[json.nodes[node].skin];
  const back = new THREE.Matrix4().makeRotationFromQuaternion(frontOf(json).invert());
  const at = new Float32Array(data.count * 3), follows = new Int32Array(data.count), v = new THREE.Vector3();
  const p = data.attrs.POSITION.a, j = data.attrs.JOINTS_0?.a, w = data.attrs.WEIGHTS_0?.a;
  const inverse = skin && (skin.inverseBindMatrices === undefined ? null : avatar.editor.read(skin.inverseBindMatrices));
  const ready = new Map();
  const matrix = slot => { // -1 is "no skin"
    if (!ready.has(slot)) {
      const m = worlds[slot < 0 ? node : skin.joints[slot]].clone();
      if (slot >= 0 && inverse) m.multiply(new THREE.Matrix4().fromArray(inverse, slot * 16));
      ready.set(slot, m.premultiply(back));
    }
    return ready.get(slot);
  };
  for (let i = 0; i < data.count; i++) {
    let slot = -1;
    if (skin && j) { let best = 0; for (let k = 1; k < 4; k++) if (w[i * 4 + k] > w[i * 4 + best]) best = k; slot = j[i * 4 + best]; }
    follows[i] = slot < 0 ? node : skin.joints[slot];
    v.fromArray(p, i * 3).applyMatrix4(matrix(slot)).toArray(at, i * 3);
  }
  return data.rest = { at, follows, node, skinned: !!(skin && j) };
}

/* ---------- pattern coordinates ---------- */
const LIMBS = { armL: 'leftUpperArm', armR: 'rightUpperArm', legL: 'leftUpperLeg', legR: 'rightUpperLeg' };
const MIDDLE = { armL: 'leftLowerArm', armR: 'rightLowerArm', legL: 'leftLowerLeg', legR: 'rightLowerLeg' };
function limbOf(avatar) {
  if (avatar.limb) return avatar.limb;
  const { json, bones } = avatar, parents = parentsOf(json);
  avatar.limb = json.nodes.map((_, i) => Object.keys(LIMBS).find(k => bones[LIMBS[k]] !== undefined && isUnder(parents, i, bones[LIMBS[k]])) ?? 'trunk');
  return avatar.limb;
}
// Wraps a pattern around the body, each arm and each leg. `tile` is the pattern's size in metres.
export function uvAround(avatar, m, data, index, tile) {
  const { json, worlds, bones } = avatar, { at, follows } = restPose(avatar, m, data), limb = limbOf(avatar);
  const names = ['trunk', ...Object.keys(LIMBS)], rings = {};
  for (const name of names) {
    const arm = name.startsWith('arm'), bone = name === 'trunk' ? bones.head : bones[MIDDLE[name]];
    const c = bone === undefined ? new THREE.Vector3() : boneAt(json, worlds[bone]);
    const [a, b] = arm ? [1, 2] : [0, 2];
    let sum = 0, n = 0;
    for (const v of index) if (limb[follows[v]] === name) { sum += Math.hypot(at[v * 3 + a] - c.getComponent(a), at[v * 3 + b] - c.getComponent(b)); n++; }
    rings[name] = { a, b, ca: c.getComponent(a), cb: c.getComponent(b), arm, times: Math.max(1, Math.round(2 * Math.PI * (n ? sum / n : 0.1) / tile)) };
  }
  const uv = new Float32Array(index.length * 2), variant = new Uint8Array(index.length);
  for (let i = 0; i < index.length; i += 3) {
    const name = limb[follows[index[i]]], r = rings[name];
    let first;
    for (let k = 0; k < 3; k++) {
      const v = index[i + k] * 3, turn = Math.atan2(at[v + r.a] - r.ca, at[v + r.b] - r.cb) / (2 * Math.PI);
      const shift = k && turn - first > 0.5 ? -1 : k && turn - first < -0.5 ? 1 : 0;
      if (!k) first = turn;
      uv[(i + k) * 2] = (turn + shift) * r.times;
      uv[(i + k) * 2 + 1] = (r.arm ? Math.abs(at[v]) : -at[v + 1]) / tile;
      variant[i + k] = names.indexOf(name) * 3 + shift + 1;
    }
  }
  return { at: uv, variant };
}
// For things without a body: lays the pattern on every side from the direction it faces.
export function uvSides(avatar, m, data, index, tile) {
  const { at } = restPose(avatar, m, data), uv = new Float32Array(index.length * 2), variant = new Uint8Array(index.length);
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  for (let i = 0; i < index.length; i += 3) {
    a.fromArray(at, index[i] * 3); b.fromArray(at, index[i + 1] * 3).sub(a); c.fromArray(at, index[i + 2] * 3).sub(a);
    const n = b.cross(c), [x, y, z] = n.toArray().map(Math.abs), way = y > x && y > z ? 1 : x > z ? 0 : 2, sign = n.getComponent(way) < 0 ? -1 : 1;
    for (let k = 0; k < 3; k++) {
      const v = index[i + k] * 3;
      uv[(i + k) * 2] = (way === 0 ? -at[v + 2] * sign : way === 1 ? at[v] : at[v] * sign) / tile;
      uv[(i + k) * 2 + 1] = (way === 1 ? at[v + 2] * sign : -at[v + 1]) / tile;
      variant[i + k] = way * 2 + (sign > 0 ? 1 : 0);
    }
  }
  return { at: uv, variant };
}
// Lays one picture on from the front. Things that exist left and right (eyes) get one each.
export function uvFront(avatar, m, data, index) {
  const { at } = restPose(avatar, m, data), own = piecesOf(data), reach = new Map(), box = Array.from({ length: 3 }, () => [9, -9, 9, -9]);
  for (const v of index) { const x = at[v * 3], r = reach.get(own[v]) ?? reach.set(own[v], [9, -9]).get(own[v]); r[0] = Math.min(r[0], x); r[1] = Math.max(r[1], x); }
  const side = i => { const [a, b] = reach.get(own[index[i]]); return a < -0.003 && b > 0.003 ? 0 : a + b > 0 ? 1 : 2; }; // across the middle, left, right
  index.forEach((v, i) => {
    const b = box[side(i)], x = at[v * 3], y = at[v * 3 + 1];
    b[0] = Math.min(b[0], x); b[1] = Math.max(b[1], x); b[2] = Math.min(b[2], y); b[3] = Math.max(b[3], y);
  });
  const uv = new Float32Array(index.length * 2), variant = new Uint8Array(index.length);
  index.forEach((v, i) => {
    const s = side(i), b = box[s], size = Math.max(b[1] - b[0], b[3] - b[2], 1e-4);
    uv[i * 2] = (at[v * 3] - (b[0] + b[1]) / 2) / size + 0.5;
    uv[i * 2 + 1] = 0.5 - (at[v * 3 + 1] - (b[2] + b[3]) / 2) / size;
    variant[i] = s;
  });
  return { at: uv, variant };
}

/* ---------- stickers ---------- */
// A sticker lies flat in front of the surface and is pressed straight onto it.
// k: { at, normal, size (longest side), ratio (width / height), turn (degrees), flip, all (every part below it) }
function stickerFrame({ at, normal, size, ratio, turn = 0, flip, all }) {
  const n = new THREE.Vector3(...normal).normalize(), up = new THREE.Vector3(0, 1, 0);
  if (Math.abs(n.y) > 0.95) up.set(0, 0, -Math.sign(n.y));
  up.addScaledVector(n, -up.dot(n)).normalize().applyAxisAngle(n, -turn * Math.PI / 180);
  const right = up.clone().cross(n);
  if (flip) right.negate();
  const w = ratio >= 1 ? size : size * ratio, h = ratio >= 1 ? size / ratio : size;
  return { o: new THREE.Vector3(...at), n, x: right.divideScalar(w), y: up.divideScalar(-h), deep: size * (all ? 0.22 : 0.5) };
}
// The triangles below it. Sides that look away stay clean.
export function stickerFaces(avatar, m, data, index, k) {
  const { at } = restPose(avatar, m, data), f = stickerFrame(k), out = [], p = [0, 1, 2].map(() => new THREE.Vector3()), a = new THREE.Vector3(), b = new THREE.Vector3();
  const outside = d => Math.min(...d) > 0.5 || Math.max(...d) < -0.5;
  // A big triangle can reach under the picture far behind it, so only the piece inside the picture counts.
  const inside = shape => {
    for (const axis of [0, 1]) for (const side of [1, -1]) shape = shape.flatMap((v, j) => {
      const w = shape[(j + 1) % shape.length], dv = 0.5 - v[axis] * side, dw = 0.5 - w[axis] * side, cut = v.map((s, c) => s + (w[c] - s) * dv / (dv - dw));
      return [...dv >= 0 ? [v] : [], ...dv >= 0 !== dw >= 0 ? [cut] : []];
    });
    return shape.length > 0 && !outside(shape.map(v => v[2]));
  };
  for (let i = 0; i < index.length; i += 3) {
    p.forEach((v, j) => v.fromArray(at, index[i + j] * 3).sub(f.o));
    if (outside(p.map(v => v.dot(f.x))) || outside(p.map(v => v.dot(f.y))) || outside(p.map(v => v.dot(f.n) / f.deep / 2))) continue;
    a.subVectors(p[1], p[0]).cross(b.subVectors(p[2], p[0]));
    if (a.dot(f.n) > a.length() * 0.12 && inside(p.map(v => [v.dot(f.x), v.dot(f.y), v.dot(f.n) / f.deep / 2]))) out.push(index[i], index[i + 1], index[i + 2]);
  }
  return Uint32Array.from(out);
}
export function stickerUv(avatar, m, data, from, k) {
  const { at } = restPose(avatar, m, data), f = stickerFrame(k), v = new THREE.Vector3(), a = new Float32Array(from.length * 2);
  from.forEach((s, i) => { v.fromArray(at, s * 3).sub(f.o); a[i * 2] = v.dot(f.x) + 0.5; a[i * 2 + 1] = v.dot(f.y) + 0.5; });
  return { a, n: 2, type: 'VEC2' };
}
// How many metres one step inside the file is; parts of bigger objects are often saved in centimetres.
export function metresPer(avatar, m, data) {
  if (data.metres) return data.metres;
  const { at } = restPose(avatar, m, data), p = data.attrs.POSITION.a, far = (q, a, b) => Math.hypot(q[a] - q[b], q[a + 1] - q[b + 1], q[a + 2] - q[b + 2]);
  let real = 0, file = 0;
  for (let i = 0; i + 1 < data.index.length && i < 900; i += 3) { const a = data.index[i] * 3, b = data.index[i + 1] * 3; real += far(at, a, b); file += far(p, a, b); }
  return data.metres = file ? real / file || 1 : 1;
}

/* ---------- painted areas ---------- */
export const MASK = 1024; // a painted area is a grey picture of this size, laid out like the part's own picture
export function packMask(mask) { // runs of equal values
  const out = [];
  for (let i = 0; i < mask.length;) { let j = i; while (mask[j] === mask[i] && j < mask.length) j++; out.push(j - i, mask[i]); i = j; }
  return Uint32Array.from(out);
}
export function unpackMask(runs) {
  const mask = new Uint8Array(MASK * MASK);
  for (let i = 0, at = 0; i < runs?.length; i += 2) { mask.fill(runs[i + 1], at, at + runs[i]); at += runs[i]; }
  return mask;
}
// The triangles that a painted area touches.
export function maskFaces(uv, index, mask) {
  const S = MASK + 1, sum = new Uint32Array(S * S); // how many painted dots lie above and to the left
  for (let y = 0; y < MASK; y++) for (let x = 0, row = 0; x < MASK; x++) { row += mask[y * MASK + x] > 100 ? 1 : 0; sum[(y + 1) * S + x + 1] = sum[y * S + x + 1] + row; }
  const out = [], clamp = v => Math.min(MASK, Math.max(0, v));
  for (let i = 0; i < index.length; i += 3) {
    const u = [0, 1, 2].map(k => uv[index[i + k] * 2]), v = [0, 1, 2].map(k => uv[index[i + k] * 2 + 1]);
    const du = Math.floor((u[0] + u[1] + u[2]) / 3), dv = Math.floor((v[0] + v[1] + v[2]) / 3);
    const x0 = clamp(Math.floor((Math.min(...u) - du) * MASK) - 1), x1 = clamp(Math.ceil((Math.max(...u) - du) * MASK) + 1);
    const y0 = clamp(Math.floor((Math.min(...v) - dv) * MASK) - 1), y1 = clamp(Math.ceil((Math.max(...v) - dv) * MASK) + 1);
    if (sum[y1 * S + x1] - sum[y0 * S + x1] - sum[y1 * S + x0] + sum[y0 * S + x0] > 0) out.push(index[i], index[i + 1], index[i + 2]);
  }
  return Uint32Array.from(out);
}

/* ---------- fewer triangles ---------- */
export const triangles = list => list.reduce((n, p) => n + p.index.length / 3, 0);

// list: [{ data, index }]. Returns new triangle lists with about `goal` triangles together.
// The same error is allowed everywhere, so flat areas lose triangles first and small details last.
// `limit` is how far a surface may move, compared to the size of the whole thing.
export async function shrink(list, goal, limit = 0.03) {
  try { await MeshoptSimplifier.ready; } catch { throw new Error('This page is not allowed to run the triangle shrinker. It works on the website itself.'); }
  const start = triangles(list);
  if (goal >= start) return list.map(p => p.index);
  // Edges where two parts meet must not move, or gaps open.
  const spots = new Map(), key = (p, v) => `${Math.round(p[v * 3] * 1e4)},${Math.round(p[v * 3 + 1] * 1e4)},${Math.round(p[v * 3 + 2] * 1e4)}`;
  if (list.length > 1) list.forEach((item, i) => { const p = item.data.attrs.POSITION.a; for (const v of new Set(item.index)) { const k = key(p, v), s = spots.get(k); spots.set(k, s === undefined || s === i ? i : -1); } });
  const work = list.map(item => {
    const { attrs, targets, count } = item.data, p = attrs.POSITION.a, index = weld(item), lock = new Uint8Array(count);
    if (list.length > 1) for (const v of new Set(item.index)) if (spots.get(key(p, v)) === -1) lock[v] = 1;
    // Shapes that move (faces) keep every vertex that a shape touches.
    let moving = 0;
    for (const t of targets) if (t.POSITION) { const d = t.POSITION.a; for (let v = 0; v < count; v++) if (!lock[v] && Math.abs(d[v * 3]) + Math.abs(d[v * 3 + 1]) + Math.abs(d[v * 3 + 2]) > 1e-5) { lock[v] = 1; moving++; } }
    const light = item.data.light && attrs[item.data.light] && asFloats(attrs[item.data.light]), wide = light ? 6 : 5, extra = new Float32Array(count * wide), n = attrs.NORMAL && asFloats(attrs.NORMAL), uv = attrs.TEXCOORD_0 && asFloats(attrs.TEXCOORD_0);
    for (let v = 0; v < count; v++) {
      if (n) extra.set(n.subarray(v * 3, v * 3 + 3), v * wide);
      if (uv) extra.set(uv.subarray(v * 2, v * 2 + 2), v * wide + 3);
      if (light) extra[v * wide + 5] = light[v * 2]; // flat walls must keep the corners that hold their light
    }
    return { item, index, lock, extra, wide, p: Float32Array.from(p), scale: MeshoptSimplifier.getScale(p, 3) || 1, face: moving > 0 };
  });
  const whole = Math.max(...work.map(w => w.scale)) * limit;
  const at = (error, faces, flags) => work.map(w => w.face && !faces ? w.item.index
    : MeshoptSimplifier.simplifyWithAttributes(w.index, w.p, 3, w.extra, w.wide, [0.5, 0.5, 0.5, 0.4, 0.4, 1].slice(0, w.wide), w.lock, 3, Math.min(1, error / w.scale), flags)[0]);
  const count = r => r.reduce((n, i) => n + i.length / 3, 0);
  let best;
  for (const [faces, flags] of [[false, []], [true, []], [true, ['Permissive']]]) { // faces and hard edges only when the rest is not enough
    let low = Math.log(whole * 1e-4), high = Math.log(whole);
    best = at(Math.exp(high), faces, flags);
    if (count(best) > goal) continue;
    for (let i = 0; i < 9; i++) {
      const middle = (low + high) / 2, r = at(Math.exp(middle), faces, flags);
      if (count(r) > goal) low = middle; else { high = middle; best = r; }
    }
    break;
  }
  return best;
}

// Points every triangle at one vertex where several are exactly the same.
function weld({ data, index }) {
  const known = new Map(), sets = [data.attrs, ...data.targets].flatMap(Object.values);
  const same = Array.from({ length: data.count }, () => -1);
  return index.map(v => {
    if (same[v] < 0) {
      let key = '';
      for (const { a, n } of sets) for (let k = 0; k < n; k++) key += `${Math.round(a[v * n + k] * 1e5)},`;
      same[v] = known.get(key) ?? (known.set(key, v), v);
    }
    return same[v];
  });
}

// A lighter copy of a whole .glb or .vrm file. Answers { blob, before, after }.
export async function shrinkFile(source, goal) {
  const g = new GlbEditor(source), list = primsOf(g), before = triangles(list), index = await shrink(list, goal);
  list.forEach((item, i) => { if (index[i] !== item.index) Object.assign(item.prim, writeShape(g, cut(item.data, index[i]))); });
  g.json.meshes.forEach(m => { const full = m.primitives.filter(p => g.json.accessors[p.indices]?.count !== 0); if (full.length) m.primitives = full; });
  g.dropUnused();
  return { blob: g.toBlob(), before, after: index.reduce((n, i) => n + i.length / 3, 0) };
}
export const primsOf = g => g.json.meshes.flatMap(m => m.primitives.filter(p => (p.mode ?? 4) === 4).map(prim => { const data = readPrim(g, prim); data.light = lightOf(g.json, prim); return { prim, data, index: data.index }; }));

export function writeShape(g, data) { // adds geometry data to a file
  const put = x => g.accessor(x.a, x.type, x.normalized ? { normalized: true } : {}), all = set => mapValues(set, put);
  return { attributes: all(data.attrs), ...(data.targets.length ? { targets: data.targets.map(all) } : {}), indices: g.accessor(data.count < 65535 ? Uint16Array.from(data.index) : data.index, 'SCALAR') };
}
