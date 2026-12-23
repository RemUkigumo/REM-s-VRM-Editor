// Movement in world objects: a loose piece or a whole part, all together or every copy around its own middle.
// The viewer and the export both take the groups and their shapes from here, so they always agree.
// doc.moves[part]: { motion, amount, seconds, far, along, way, each, pivot, spot, hang }. A moving piece has the same settings in its pick.
//   each   'all' together, 'node' every object of the file, 'piece' every loose piece
//   along  the axis: x sideways, y up, z front.   way  0 back and forth, 1 one way, -1 the other way
//   pivot  middle, bottom, top or spot (then `spot` is a place on the resting object)
import * as THREE from 'three';
import { asFloats, piecesOf, restPose } from './geometry.js';
import { parentsOf, placeIn } from './rig.js';
import { build, inPiece, moving, partOf, primData } from './plan.js';

export const MOST_MOVING = 128, MANY_MOVING = 100; // MEs drops motion beyond the first number

/* ---------- what the file moves by itself ---------- */
function ownMotion(avatar) { // node -> what its animation changes
  if (avatar.ownMotion) return avatar.ownMotion;
  const out = avatar.ownMotion = new Map();
  for (const { target: t } of avatar.json.animations?.[0]?.channels ?? []) {
    const [, n, path] = t.extensions?.KHR_animation_pointer?.pointer.match(/^\/nodes\/(\d+)\/(\w+)/) ?? [0, t.node, t.path];
    if (n === undefined) continue;
    const kind = path === 'weights' ? 'shape' : 'place';
    if (out.get(+n) !== 'place') out.set(+n, kind);
  }
  return out;
}
// The nearest node above (or the node itself) that the file moves, or null.
function anchorOf(avatar, node) {
  const own = ownMotion(avatar), up = avatar.parentOf ??= parentsOf(avatar.json);
  for (let i = node; i !== undefined; i = up[i]) if (own.get(i) === 'place') return i;
  return null;
}
const flat = m => Math.abs(m.determinant()) < 1e-18;
// Shapes that bend or change by themselves cannot get a second movement.
function stuckMesh(avatar, m) {
  const known = avatar.stuckMeshes ??= new Map();
  if (known.has(m)) return known.get(m);
  const { json, worlds } = avatar, i = json.nodes.findIndex(n => n.mesh === m), node = json.nodes[i], own = ownMotion(avatar), anchor = i < 0 ? null : anchorOf(avatar, i);
  const stuck = i < 0 || flat(worlds[i]) || anchor !== null && flat(worlds[anchor]) || own.get(i) === 'shape' || json.animations?.[0]?.channels.some(c => c.target.extensions?.KHR_animation_pointer?.pointer.startsWith(`/meshes/${m}/`)) || (node.weights ?? json.meshes[m].weights ?? []).some(Boolean)
    || !!json.skins?.[node.skin]?.joints.some(j => anchorOf(avatar, j) !== null);
  known.set(m, stuck);
  return stuck;
}
export const isStuck = (avatar, part) => avatar.entries.some(e => e.part === part && stuckMesh(avatar, e.m));
// Pieces of a bending shape keep the older, simpler movement of avatars.
export const isFree = (avatar, pick) => avatar.world && (pick.kind === 'part' || !pick.seeds.some(s => stuckMesh(avatar, s[0])));

/* ---------- groups ---------- */
export const wholeMove = (avatar, doc, part) => { const o = avatar.world && doc.moves?.[part]; return o && o.motion !== 'still' && !isStuck(avatar, part) ? { ...o, id: `part:${part}`, kind: 'part', part } : null; };
export const allMoving = (avatar, doc) => [...doc.picks.filter(moving), ...avatar.world ? avatar.parts.map(p => wholeMove(avatar, doc, p.key)).filter(Boolean) : []];

const keep = (avatar, key, make) => { // a few results stay, so that sliders are quick
  const known = avatar.moveCache ??= new Map();
  if (!known.has(key)) { if (known.size > 60) known.delete(known.keys().next().value); known.set(key, make()); }
  return known.get(key);
};
// Every loose piece below a pick or a whole part: { m, p, own, node, anchor, box }. Pieces that move by themselves are left out.
export function unitsOf(avatar, doc, pick) {
  const apart = pick.kind === 'piece' ? [] : doc.picks.filter(k => k.part === pick.part && moving(k));
  return keep(avatar, `units ${JSON.stringify([pick.kind === 'piece' ? pick.seeds : pick.part, apart.map(k => k.seeds)])}`, () => {
    const units = [], v = new THREE.Vector3();
    for (const { m, p } of avatar.entries.filter(e => e.part === pick.part)) {
      const here = k => k.seeds.filter(s => s[0] === m && s[1] === p), data = primData(avatar, m, p);
      if (pick.kind === 'piece' && !here(pick).length) continue;
      const own = piecesOf(data), { at, node } = restPose(avatar, m, data), found = new Map(), anchor = anchorOf(avatar, node);
      const inside = pick.kind === 'piece' ? inPiece(data, here(pick)) : () => true, others = apart.map(k => here(k)).filter(s => s.length).map(s => inPiece(data, s));
      for (const i of new Set(data.index)) {
        let u = found.get(own[i]);
        if (u === undefined) {
          u = inside(i) && !others.some(f => f(i)) ? { m, p, own: own[i], node, anchor, box: new THREE.Box3() } : null;
          found.set(own[i], u);
          if (u) units.push(u);
        }
        u?.box.expandByPoint(v.fromArray(at, i * 3));
      }
    }
    return units;
  });
}
// The moving groups: [{ i, parent (null: the scene itself), place: { t, r, s, world }, shift, side, axis, sway }], plus `where`: which triangle belongs to which.
export function worldMovers(avatar, doc, pick) {
  const units = unitsOf(avatar, doc, pick), sway = pick.motion === 'sway', flap = pick.motion === 'flap';
  const sign = JSON.stringify([pick.id, pick.each, !sway && !flap && [pick.pivot, pick.pivot === 'spot' && pick.spot], sway && [!!pick.hang], flap && [pick.axis]]);
  const known = units.lists ??= new Map();
  if (known.has(sign)) return known.get(sign);
  if (known.size > 20) known.clear();

  const each = pick.each ?? (pick.kind === 'piece' ? 'node' : 'all'), groups = new Map();
  units.forEach((u, n) => {
    const key = `${u.anchor}/${each === 'piece' ? n : each === 'node' ? u.node : ''}`, g = groups.get(key) ?? groups.set(key, { anchor: u.anchor, units: [], box: new THREE.Box3() }).get(key);
    g.units.push(u); g.box.union(u.box);
  });
  const list = [], table = new Map(), all = [...groups.values()], size = new THREE.Vector3();
  const put = (u, x) => (table.get(`${u.m}/${u.p}`) ?? table.set(`${u.m}/${u.p}`, new Map()).get(`${u.m}/${u.p}`)).set(u.own, x);
  // A tapped spot counts for the copy it lies on. The other copies take the same place of their own.
  let spot = null;
  if (pick.pivot === 'spot' && pick.spot) {
    const p = new THREE.Vector3(...pick.spot), near = all.reduce((a, b) => a.box.distanceToPoint(p) <= b.box.distanceToPoint(p) ? a : b);
    near.box.getSize(size);
    spot = p.sub(near.box.min).toArray().map((v, k) => v / (size.getComponent(k) || 1));
  }
  const joints = all.length > 48 ? 1 : all.length > 32 ? 2 : 3; // many plants: fewer joints each
  const add = (g, box, at, more) => {
    const place = g.anchor === null ? { t: at, r: new THREE.Quaternion(), s: new THREE.Vector3(1, 1, 1), world: new THREE.Matrix4().makeTranslation(at) } : placeIn(avatar.json, avatar.worlds[g.anchor], at);
    return list.push({ i: list.length, parent: g.anchor, at, place, box, shift: 0, side: 1, axis: [0, 1, 0], ...more }) - 1;
  };
  all.forEach((g, n) => {
    const shift = n * 0.618034 % 1, at = g.box.getCenter(new THREE.Vector3()); // copies start at different moments of the same loop
    g.box.getSize(size);
    if (flap) { // left and right half, hinged where they meet
      const c = pick.each === undefined && pick.kind === 'piece' ? 0 : g.units.length > 1 ? at.x : avatar.box.getCenter(new THREE.Vector3()).x, thin = 0.01 * Math.min(1, avatar.unit), boxes = [new THREE.Box3(), new THREE.Box3()];
      const sides = g.units.map(({ box }) => box.min.x < c - thin && box.max.x > c + thin ? 2 : box.min.x + box.max.x >= 2 * c ? 0 : 1); // 0 left, 1 right, 2 across
      g.units.forEach(({ box }, k) => { for (const s of [0, 1]) if (sides[k] === s) boxes[s].union(box); else if (sides[k] === 2) { const half = box.clone(); half[s ? 'max' : 'min'].x = c; boxes[s].union(half); } });
      const at2 = boxes.map((b, s) => b.isEmpty() ? -1 : add(g, b, b.getCenter(new THREE.Vector3()).setX(s ? b.max.x : b.min.x), { shift, side: s ? -1 : 1, axis: pick.axis === 'z' ? [0, 0, 1] : [0, 1, 0] }));
      return g.units.forEach((u, k) => put(u, sides[k] === 2 ? [...at2, c] : at2[sides[k]]));
    }
    if (sway) at.y = pick.hang ? g.box.max.y : g.box.min.y;
    else if (spot) at.fromArray(spot.map((v, k) => g.box.min.getComponent(k) + v * size.getComponent(k)));
    else if (pick.pivot === 'top') at.y = g.box.max.y;
    else if (pick.pivot === 'bottom') at.y = g.box.min.y;
    const i = add(g, g.box, at, { shift, sway: sway && { joints, step: (pick.hang ? -1 : 1) * Math.max(size.y, 1e-4) / joints } });
    for (const u of g.units) put(u, i);
  });
  list.where = table;
  known.set(sign, list);
  return list;
}
// Sorts triangles into the groups: Map(number of the group -> triangles)
function sortFaces(avatar, m, p, index, list) {
  const data = primData(avatar, m, p), own = piecesOf(data), { at } = restPose(avatar, m, data), here = list.where.get(`${m}/${p}`), out = new Map();
  for (let i = 0; i < index.length; i += 3) {
    const [a, b, c] = [index[i], index[i + 1], index[i + 2]];
    let to = here?.get(own[a]) ?? 0;
    if (Array.isArray(to)) to = at[a * 3] + at[b * 3] + at[c * 3] >= 3 * to[2] ? to[0] : to[1];
    (out.get(to) ?? out.set(to, []).get(to)).push(a, b, c);
  }
  return out;
}

/* ---------- shapes ---------- */
// Vertices as they stand at rest, in metres. Mirrored parts get their triangles turned, so that they do not end up inside out.
function toWorld(avatar, m, data) {
  const { json, worlds } = avatar, node = json.nodes.findIndex(n => n.mesh === m), skin = json.skins?.[json.nodes[node].skin], { attrs } = data;
  const slots = skin && attrs.JOINTS_0?.a, pull = slots && asFloats(attrs.WEIGHTS_0), inverse = slots && skin.inverseBindMatrices !== undefined && avatar.editor.read(skin.inverseBindMatrices);
  const bone = [], part = new THREE.Matrix4(), full = new THREE.Matrix4(), n3 = new THREE.Matrix3(), v = new THREE.Vector3();
  const boneOf = s => bone[s] ??= worlds[skin.joints[s]].clone().multiply(inverse ? part.clone().fromArray(inverse, s * 16) : new THREE.Matrix4());
  for (const [k, x] of Object.entries(attrs)) if (/^(POSITION|NORMAL|TANGENT)$/.test(k)) { x.a = asFloats(x); delete x.normalized; }
  let turned = false;
  for (let i = 0; i < data.count; i++) {
    if (slots) {
      full.elements.fill(0);
      for (let k = 0; k < 4; k++) if (pull[i * 4 + k]) boneOf(slots[i * 4 + k]).elements.forEach((e, q) => { full.elements[q] += e * pull[i * 4 + k]; });
    } else if (!i) full.copy(worlds[node]);
    if (slots || !i) { n3.getNormalMatrix(full); turned = full.determinant() < 0; }
    v.fromArray(attrs.POSITION.a, i * 3).applyMatrix4(full).toArray(attrs.POSITION.a, i * 3);
    if (attrs.NORMAL) v.fromArray(attrs.NORMAL.a, i * 3).applyMatrix3(n3).normalize().toArray(attrs.NORMAL.a, i * 3);
    if (attrs.TANGENT) { v.fromArray(attrs.TANGENT.a, i * 4).transformDirection(full).toArray(attrs.TANGENT.a, i * 4); if (turned) attrs.TANGENT.a[i * 4 + 3] *= -1; }
  }
  for (const k of Object.keys(attrs)) if (/^(JOINTS|WEIGHTS)_/.test(k)) delete attrs[k];
  if (turned) data.index.reverse();
  data.targets = [];
  return data;
}
const smooth = x => x * x * (3 - 2 * x);
// The shapes of one split item, one for each group: [{ mover, data }]. Stiff ones count from their turning point, bending ones get joints 0 (still) to 3.
export function movedShapes(avatar, m, p, item, list) {
  return [...sortFaces(avatar, m, p, item.index, list)].map(([i, faces]) => {
    const mover = list[i], data = toWorld(avatar, m, build(avatar, m, p, { ...item, index: Uint32Array.from(faces) })), at = data.attrs.POSITION.a, { sway } = mover;
    if (sway) {
      const joints = new Uint16Array(data.count * 4), weights = new Float32Array(data.count * 4);
      for (let k = 0; k < data.count; k++) {
        const high = Math.min(sway.joints, Math.max(0, (at[k * 3 + 1] - mover.at.y) / sway.step)), low = Math.min(sway.joints - 1, Math.floor(high)), w = smooth(high - low);
        joints[k * 4] = low; joints[k * 4 + 1] = w ? low + 1 : 0; weights[k * 4] = 1 - w; weights[k * 4 + 1] = w;
        if (w === 1) { joints[k * 4] = low + 1; joints[k * 4 + 1] = 0; weights[k * 4] = 1; weights[k * 4 + 1] = 0; }
      }
      data.attrs.JOINTS_0 = { a: joints, n: 4, type: 'VEC4' }; data.attrs.WEIGHTS_0 = { a: weights, n: 4, type: 'VEC4' };
    } else for (let k = 0; k < at.length; k++) at[k] -= mover.at.getComponent(k % 3);
    return { mover, data };
  });
}
// Shapes with the same kind of data become one, which is quicker to draw.
export function joinShapes(list) {
  const same = new Map();
  for (const d of list) { const key = Object.entries(d.attrs).map(([k, x]) => `${k}:${x.a.constructor.name}:${x.n}:${!!x.normalized}`).sort().join(); (same.get(key) ?? same.set(key, []).get(key)).push(d); }
  return [...same.values()].map(set => {
    if (set.length === 1) return set[0];
    const count = set.reduce((n, d) => n + d.count, 0), attrs = {}, index = new Uint32Array(set.reduce((n, d) => n + d.index.length, 0));
    for (const [k, x] of Object.entries(set[0].attrs)) { const a = new x.a.constructor(count * x.n); let at = 0; for (const d of set) { a.set(d.attrs[k].a, at); at += d.attrs[k].a.length; } attrs[k] = { ...x, a }; }
    let at = 0, first = 0;
    for (const d of set) { d.index.forEach((v, i) => { index[at + i] = v + first; }); at += d.index.length; first += d.count; }
    return { attrs, targets: [], index, count };
  });
}

// How many things move in the finished file. MEs counts every one of them.
export function countMoving(avatar, doc) {
  const own = [...ownMotion(avatar).values()].filter(k => k === 'place').length, added = allMoving(avatar, doc).reduce((n, k) => n + (isFree(avatar, k) ? worldMovers(avatar, doc, k).reduce((s, x) => s + (x.sway?.joints ?? 1), 0) : 1), 0);
  return own + added + doc.swarms.reduce((n, s) => n + s.count, 0);
}
