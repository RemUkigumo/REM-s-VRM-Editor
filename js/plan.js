// Which triangles get which look. "Targets" are the parts of the file, loose pieces and painted areas.
//   part:  id is the material name
//   piece: { id, kind: 'piece', on, seeds: [[mesh, primitive, vertex]], motion… }
//   part of a world object that moves: see movers.js
//   paint: { id, kind: 'paint', on, mask }   `on` is the part or piece it lies on
//   sticker: { id, kind: 'sticker', on, picture, at, normal, size, … }
import * as THREE from 'three';
import { lightOf, readPrim, piecesOf, maskFaces, cut, uvAround, uvFront, uvSides, restPose, unpackMask, asFloats, stickerFaces, stickerUv, metresPer } from './geometry.js';
import { isPlain, needsHole } from './dress.js';
import { placeIn } from './rig.js';
import { wholeMove } from './movers.js';

export const lookOf = (doc, id) => doc.looks[id] ?? (doc.picks.some(p => p.id === id) ? null : doc.looks['*']) ?? null;

export function primData(avatar, m, p) {
  const key = `${m}/${p}`;
  if (avatar.prims.has(key)) return avatar.prims.get(key);
  const prim = avatar.json.meshes[m].primitives[p], data = readPrim(avatar.editor, prim);
  data.light = lightOf(avatar.json, prim);
  avatar.prims.set(key, data);
  return data;
}
export const partOf = (avatar, m, p) => avatar.defs[avatar.json.meshes[m].primitives[p].material]?.name ?? '';

// The picture on a part, and its coordinates for every vertex.
export const pictureOf = (avatar, m, p) => avatar.defs[avatar.json.meshes[m].primitives[p].material]?.pbrMetallicRoughness?.baseColorTexture;
export function pictureUv(avatar, m, p) {
  const data = primData(avatar, m, p);
  if (data.picture) return data.picture;
  const t = pictureOf(avatar, m, p), source = data.attrs[`TEXCOORD_${t?.texCoord ?? 0}`], uv = source ? Float32Array.from(asFloats(source)) : new Float32Array(data.count * 2);
  const move = t?.extensions?.KHR_texture_transform;
  if (move) {
    const { offset: [x, y] = [0, 0], rotation = 0, scale: [a, b] = [1, 1] } = move, c = Math.cos(rotation), s = Math.sin(rotation);
    for (let i = 0; i < uv.length; i += 2) { const u = uv[i], v = uv[i + 1]; uv[i] = c * a * u + s * b * v + x; uv[i + 1] = -s * a * u + c * b * v + y; }
  }
  return data.picture = uv;
}

export const isOver = pick => pick?.kind === 'paint' || pick?.kind === 'sticker'; // lies on top of something
export const inPiece = (data, seeds) => { const own = piecesOf(data), want = new Set(seeds.map(s => own[s[2]])); return v => want.has(own[v]); };

// Splits one primitive. Answers null when nothing about its shape changes.
export function split(avatar, doc, files, m, p) {
  const data = primData(avatar, m, p), part = partOf(avatar, m, p), short = avatar.shorter?.get(`${m}/${p}`), whole = wholeMove(avatar, doc, part);
  const picks = doc.picks.filter(k => k.part === part || k.all); // a sticker can cover several parts
  let rest = short ?? data.index;
  const out = [];
  for (const k of picks.filter(k => k.kind === 'piece')) {
    const seeds = k.seeds.filter(s => s[0] === m && s[1] === p);
    if (!seeds.length) continue;
    const inside = inPiece(data, seeds), a = [], b = [];
    for (let i = 0; i < rest.length; i += 3) (inside(rest[i]) ? a : b).push(rest[i], rest[i + 1], rest[i + 2]);
    if (!a.length) continue;
    out.push({ target: k.id, index: Uint32Array.from(a), pick: whole && !moving(k) ? whole : k }); // a piece goes along with its part
    rest = Uint32Array.from(b);
  }
  if (rest.length) out.unshift({ target: part, index: rest, ...whole && { pick: whole } });
  for (const [n, k] of picks.filter(k => k.kind === 'sticker' || k.kind === 'paint' && files.get(k.mask)?.length).entries()) { // newer areas lie on top
    const sticker = k.kind === 'sticker' && k;
    for (const below of out.filter(o => !o.offset && (k.all || o.target === k.on))) {
      const faces = sticker ? stickerFaces(avatar, m, data, below.index, k) : maskFaces(pictureUv(avatar, m, p), below.index, unpackMask(files.get(k.mask)));
      if (faces.length) out.push({ target: k.id, index: faces, pick: below.pick, sticker, offset: (0.0008 + n * 0.0004) * avatar.gap });
    }
  }
  const shaped = out.map(o => ({ ...o, pattern: lookOf(doc, o.target)?.pattern }));
  return out.length === 1 && !short && !shaped[0].pattern && !moving(shaped[0].pick) ? null : shaped;
}
export const moving = pick => (pick?.kind === 'piece' || pick?.kind === 'part') && pick.motion !== 'still';

// The triangles of one split item, ready to draw or write.
export function build(avatar, m, p, item, extraTarget) {
  const data = primData(avatar, m, p), { pattern } = item;
  const uv = pattern && (pattern.kind === 'spiral' ? uvFront(avatar, m, data, item.index) : (avatar.world ? uvSides : uvAround)(avatar, m, data, item.index, pattern.size));
  const out = cut(data, item.index, { uv, offset: item.offset && item.offset / metresPer(avatar, m, data), extraTarget });
  if (item.sticker) {
    for (const k of Object.keys(out.attrs)) if (/^(TEXCOORD|COLOR|TANGENT)/.test(k) && !(uv && k === 'TEXCOORD_1')) delete out.attrs[k];
    out.attrs.TEXCOORD_0 = stickerUv(avatar, m, data, out.from, item.sticker);
  }
  return out;
}

// The joints of a moving piece. A flapping piece moves its left and right half apart.
// Answers [{ side, axis, parent, place: { t, r, s, world }, has(primKey, vertex) }]
export function pieceMovers(avatar, pick) {
  const groups = new Map(), v = new THREE.Vector3(), { bones } = avatar;
  for (const [m, p] of new Map(pick.seeds.map(s => [`${s[0]}/${s[1]}`, s])).values()) {
    const data = primData(avatar, m, p), inside = inPiece(data, pick.seeds.filter(s => s[0] === m && s[1] === p)), own = piecesOf(data);
    const { at, follows, skinned, node } = restPose(avatar, m, data), used = new Set(data.index), boxes = new Map();
    for (const i of used) if (inside(i)) (boxes.get(own[i]) ?? boxes.set(own[i], new THREE.Box3()).get(own[i])).expandByPoint(v.fromArray(at, i * 3));
    for (const i of used) {
      if (!inside(i)) continue;
      const box = boxes.get(own[i]), across = box.min.x < -0.01 && box.max.x > 0.01;
      const side = pick.motion !== 'flap' ? 1 : (across ? at[i * 3] : box.min.x + box.max.x) >= 0 ? 1 : -1;
      const key = skinned ? `${side}` : `${side}/${m}`;
      const g = groups.get(key) ?? groups.set(key, { side, box: new THREE.Box3(), count: new Map(), rigid: skinned ? null : node, verts: new Map() }).get(key);
      g.box.expandByPoint(v.fromArray(at, i * 3));
      g.count.set(follows[i], (g.count.get(follows[i]) ?? 0) + 1);
      (g.verts.get(`${m}/${p}`) ?? g.verts.set(`${m}/${p}`, new Set()).get(`${m}/${p}`)).add(i);
    }
  }
  return [...groups.values()].map(g => {
    const at = g.box.getCenter(new THREE.Vector3());
    if (pick.motion === 'flap') { at.x = g.side > 0 ? g.box.min.x : g.box.max.x; }
    const parent = g.rigid ?? [...g.count].sort((a, b) => b[1] - a[1])[0][0] ?? bones.hips;
    return { side: g.side, axis: pick.axis === 'z' ? [0, 0, 1] : [0, 1, 0], parent, rigid: g.rigid !== null, place: placeIn(avatar.json, avatar.worlds[parent], at), has: (key, i) => !!g.verts.get(key)?.has(i) };
  });
}

// Which painted areas must be cut out of the thing below them, and with which mask.
export const holesIn = (doc, id) => doc.picks.filter(k => k.kind === 'paint' && k.on === id && k.mask && needsHole(lookOf(doc, k.id)));
export const isTouched = (doc, id) => !isPlain(lookOf(doc, id)) || holesIn(doc, id).length > 0;
