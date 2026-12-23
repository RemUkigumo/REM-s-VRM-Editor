// Keeps the avatar on screen in step with the document: split parts, looks, moving pieces, patterns.
import * as THREE from 'three';
import { split, build, pieceMovers, lookOf, moving, isOver, holesIn, isTouched, pictureOf, pictureUv, primData } from './plan.js';
import { dress } from './dress.js';
import { restPose, unpackMask, MASK } from './geometry.js';
import { frontOf } from './rig.js';
import { motionAt, swayAt } from './loop.js';
import { allMoving, isFree, movedShapes, worldMovers } from './movers.js';
import { pictureNow, readPicture } from './sticker.js';

const NAMES = { POSITION: 'position', NORMAL: 'normal', TANGENT: 'tangent', TEXCOORD_0: 'uv', TEXCOORD_1: 'uv1', TEXCOORD_2: 'uv2', TEXCOORD_3: 'uv3', COLOR_0: 'color', JOINTS_0: 'skinIndex', WEIGHTS_0: 'skinWeight' };
export function toGeometry(data) {
  const g = new THREE.BufferGeometry(), make = x => new THREE.BufferAttribute(x.a, x.n, !!x.normalized);
  for (const [k, v] of Object.entries(data.attrs)) if (NAMES[k]) g.setAttribute(NAMES[k], make(v));
  g.setIndex(new THREE.BufferAttribute(data.index, 1));
  if (data.targets.length) {
    g.morphTargetsRelative = true;
    const zero = () => new THREE.BufferAttribute(new Float32Array(data.count * 3), 3);
    for (const [key, name] of [['position', 'POSITION'], ['normal', 'NORMAL']]) if (data.targets.some(t => t[name])) g.morphAttributes[key] = data.targets.map(t => t[name] ? make(t[name]) : zero());
  }
  return g;
}

export class Live {
  constructor(avatar, files) {
    Object.assign(this, { avatar, files, shapes: new Map(), looks: new Map(), movers: new Map(), pictures: new Map(), anims: [], marks: [] });
  }
  // Runs one at a time; changes that arrive meanwhile are joined into the next run.
  sync(doc) {
    this.next = doc;
    return this.busy ??= (async () => {
      try { while (this.next) { const d = this.next; this.next = null; await this.apply(d); } } finally { this.busy = null; }
    })();
  }
  async apply(doc) {
    const { avatar } = this, wanted = new Map(); // look key -> [three meshes]
    await Promise.all(doc.picks.filter(k => k.kind === 'sticker').map(k => readPicture(this.files.get(k.picture), k.cutout)));
    this.syncMovers(doc);
    for (const entry of avatar.entries) {
      const items = split(avatar, doc, this.files, entry.m, entry.p), key = `${entry.m}/${entry.p}`;
      const sign = items ? JSON.stringify(items.map(i => [i.target, i.index.length, i.pattern?.kind === 'spiral' || i.pattern?.size, i.pick && moving(i.pick) && [i.pick.motion === 'flap', i.pick.id], this.seedsOf(doc, i.target)])) + (avatar.shorter?.stamp ?? '') : '';
      let shape = this.shapes.get(key);
      if (shape?.sign !== sign) {
        shape?.meshes.forEach(x => { x.mesh.removeFromParent(); x.mesh.geometry.dispose(); });
        shape = { sign, meshes: items ? items.flatMap(i => [this.make(entry, i, key)].flat().map(mesh => ({ target: i.target, mesh }))) : [] };
        this.shapes.set(key, shape);
        entry.mesh.layers.mask = items ? 0 : 1; // `visible` would also hide what hangs below it, such as its own moving pieces
      }
      for (const { target, mesh } of items ? shape.meshes : [{ target: entry.part, mesh: entry.mesh }]) {
        const id = `${target}|${entry.material}`;
        (wanted.get(id) ?? wanted.set(id, { target, material: entry.material, original: entry.original, meshes: [] }).get(id)).meshes.push({ mesh, m: entry.m, p: entry.p });
      }
    }
    this.targets = new Map();
    for (const w of wanted.values()) this.targets.set(w.target, [...this.targets.get(w.target) ?? [], ...w.meshes]);

    this.doc = doc;
    const anims = [];
    for (const [id, w] of wanted) {
      const paint = doc.picks.find(k => k.id === w.target && isOver(k)), holes = holesIn(doc, w.target);
      const look = lookOf(doc, w.target) ?? { shade: 'original', amount: 0, glow: 0 };
      const sign = isTouched(doc, w.target) || paint ? JSON.stringify([look, paint?.mask ?? [paint?.picture, paint?.cutout], holes.map(h => h.mask), doc.loop, look.effect?.beat && this.beat && doc.music.file]) : '';
      let ready = this.looks.get(id);
      if (ready?.sign !== sign) {
        const old = ready;
        ready = { sign, material: w.original, anims: [] };
        if (sign) {
          const { def, anims } = dress(avatar.defs[w.material], look, this.context(doc, w, paint, holes));
          ready = { sign, anims, def, material: await this.load(def, w.meshes[0].mesh) };
        }
        this.looks.set(id, ready);
        for (const { mesh } of w.meshes) mesh.material = ready.material;
        if (old?.sign) { for (const m of [old.material].flat()) for (const t of Object.values(m)) if (t?.isCanvasTexture) t.dispose(); old.material.dispose(); }
      }
      for (const { mesh } of w.meshes) {
        mesh.material = ready.material;
        mesh.geometry.clearGroups();
        if (Array.isArray(ready.material)) ready.material.forEach((_, i) => mesh.geometry.addGroup(0, Infinity, i));
      }
      if (ready.anims.length) anims.push(ready);
    }
    for (const id of this.looks.keys()) if (!wanted.has(id)) { const l = this.looks.get(id); if (l.sign) l.material.dispose(); this.looks.delete(id); }
    this.anims = anims;
    this.forget();
    this.onchange?.();
  }
  forget() { // recoloured pictures that no look uses any more; trying many colours would fill the memory
    const used = JSON.stringify([...this.looks.values()].map(l => l.def));
    for (const [key, i] of this.pictures) if (key.startsWith('bake') && !new RegExp(`"index":${i}\\b`).test(used)) {
      const { cache } = this.avatar.parser;
      cache.get(`texture:${i}`)?.then(t => t.dispose()); cache.remove(`texture:${i}`); this.pictures.delete(key);
    }
  }
  seedsOf(doc, id) { const k = doc.picks.find(k => k.id === id); return k && (k.kind === 'sticker' ? [k.at, k.normal, k.size, k.turn, k.flip, k.all] : k.seeds ?? k.mask); }
  context(doc, w, paint, holes) {
    const { avatar } = this;
    const sticker = paint?.kind === 'sticker' && pictureNow(this.files.get(paint.picture), paint.cutout);
    return { loop: doc.loop, beat: this.beat, max: 1024, old: avatar.old, unlit: avatar.unlit, average: sticker ? sticker.average : this.brightness(w), sticker,
      mask: paint?.mask && unpackMask(this.files.get(paint.mask)), cuts: holes.map(h => unpackMask(this.files.get(h.mask))), maskKey: [paint?.mask ?? [paint?.picture, paint?.cutout], ...holes.map(h => h.mask)].join(),
      image: i => avatar.images[i],
      texture: (key, make, { alpha, clamp } = {}) => {
        if (!this.pictures.has(key)) {
          const t = new THREE.CanvasTexture(make());
          t.flipY = false; t.wrapS = t.wrapT = clamp ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping; t.anisotropy = 4;
          const { json, cache } = avatar.parser, i = (json.textures ??= []).push({}) - 1;
          cache.add(`texture:${i}`, Promise.resolve(t));
          this.pictures.set(key, i);
        }
        return this.pictures.get(key);
      } };
  }
  async load(def, mesh) {
    const { parser } = this.avatar, i = parser.json.materials.push(structuredClone(def)) - 1;
    const m = await parser.getDependency('material', i);
    m.vertexColors = !!mesh.geometry.attributes.color;
    m.flatShading = !mesh.geometry.attributes.normal;
    if (m.emissiveMap) m.emissiveMap.needsUpdate = true;
    m.update?.(0); // toon materials pass on their see-through limit only here
    if (m.normalScale && !mesh.geometry.attributes.tangent) m.normalScale.y = -Math.abs(m.normalScale.y);
    return m;
  }
  // How bright the part's own picture is, so a new colour keeps its strength on dark clothes.
  brightness(w) {
    const { avatar } = this, i = avatar.defs[w.material]?.pbrMetallicRoughness?.baseColorTexture?.index, image = avatar.images[i];
    if (!image) return 1;
    avatar.small ??= [];
    const S = 256, d = avatar.small[i] ??= (() => { const c = Object.assign(document.createElement('canvas'), { width: S, height: S }), g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(image, 0, 0, S, S); return g.getImageData(0, 0, S, S).data; })();
    let sum = 0, n = 0;
    for (const { m, p } of avatar.world ? new Map(w.meshes.map(x => [`${x.m}/${x.p}`, x])).values() : w.meshes) { // one shape can stand on many movers
      const uv = pictureUv(avatar, m, p), { index } = primData(avatar, m, p), wrap = x => Math.floor((x - Math.floor(x)) * S);
      for (let k = 0; k < index.length; k += 3) {
        const [a, b, c] = [index[k] * 2, index[k + 1] * 2, index[k + 2] * 2], at = (wrap((uv[a + 1] + uv[b + 1] + uv[c + 1]) / 3) * S + wrap((uv[a] + uv[b] + uv[c]) / 3)) * 4;
        if (d[at + 3] > 60) { sum += 0.3 * d[at] + 0.59 * d[at + 1] + 0.11 * d[at + 2]; n++; }
      }
    }
    return n ? Math.max(0.06, sum / n / 255) : 1;
  }

  /* ---------- shapes ---------- */
  make(entry, item, key) {
    const { avatar } = this, move = moving(item.pick) && this.movers.get(item.pick.id);
    if (move?.free) return this.makeMoving(entry, item, move);
    const data = build(avatar, entry.m, entry.p, item, avatar.glance?.get(key));
    const like = entry.mesh;
    if (!move) {
      const mesh = like.isSkinnedMesh ? new THREE.SkinnedMesh(toGeometry(data)) : new THREE.Mesh(toGeometry(data));
      mesh.position.copy(like.position); mesh.quaternion.copy(like.quaternion); mesh.scale.copy(like.scale);
      if (like.isSkinnedMesh) mesh.bind(like.skeleton, like.bindMatrix);
      return this.join(mesh, like, like.parent, item, data.from);
    }
    const slots = data.from.map(v => Math.max(0, move.list.findIndex(x => x.has(key, v))));
    if (move.list[0].rigid) { // a part without skin hangs below its mover
      const mesh = new THREE.Mesh(toGeometry(data)), x = move.list[slots[0]];
      mesh.applyMatrix4(x.place.world.clone().invert().multiply(avatar.worlds[x.parent]));
      return this.join(mesh, like, move.nodes[slots[0]].mover, item, data.from);
    }
    const { at } = restPose(avatar, entry.m, primData(avatar, entry.m, entry.p)), front = frontOf(avatar.json), v = new THREE.Vector3(), p = data.attrs.POSITION.a;
    data.from.forEach((s, i) => { v.fromArray(at, s * 3).applyQuaternion(front).toArray(p, i * 3); });
    data.attrs.JOINTS_0 = { a: Uint16Array.from(slots.flatMap(s => [s, 0, 0, 0])), n: 4 };
    data.attrs.WEIGHTS_0 = { a: Float32Array.from(slots.flatMap(() => [1, 0, 0, 0])), n: 4 };
    const mesh = new THREE.SkinnedMesh(toGeometry(data));
    mesh.bind(move.skeleton, new THREE.Matrix4());
    return this.join(mesh, like, like.parent, item, data.from);
  }
  makeMoving(entry, item, move) { // one mesh for every group
    return movedShapes(this.avatar, entry.m, entry.p, item, move.list).map(({ mover, data }) => {
      const n = move.nodes[mover.i], mesh = n.skeleton ? new THREE.SkinnedMesh(toGeometry(data)) : new THREE.Mesh(toGeometry(data));
      if (n.skeleton) mesh.bind(n.skeleton, new THREE.Matrix4());
      return this.join(mesh, { renderOrder: entry.mesh.renderOrder }, n.skeleton ? this.avatar.vrm.scene : n.mover, item, data.from);
    });
  }
  join(mesh, like, parent, item, from) {
    if (like.morphTargetInfluences) { mesh.morphTargetInfluences = like.morphTargetInfluences; mesh.morphTargetDictionary = like.morphTargetDictionary; }
    mesh.frustumCulled = false;
    mesh.renderOrder = like.renderOrder + (item.offset ? 1 : 0);
    mesh.userData.from = from;
    parent.add(mesh);
    return mesh;
  }
  syncMovers(doc) {
    const { avatar } = this, list = allMoving(avatar, doc);
    for (const [id, m] of this.movers) if (!list.some(k => k.id === id)) { m.nodes.forEach(n => n.holder.removeFromParent()); this.movers.delete(id); }
    for (const pick of list) {
      if (isFree(avatar, pick)) { this.syncFree(doc, pick); continue; }
      const sign = JSON.stringify([pick.seeds, pick.motion === 'flap' && pick.axis]), old = this.movers.get(pick.id);
      if (old) old.pick = pick;
      if (old?.sign === sign) continue;
      old?.nodes.forEach(n => n.holder.removeFromParent());
      const movers = pieceMovers(avatar, pick);
      const nodes = movers.map(x => {
        const holder = new THREE.Group(), mover = new THREE.Bone();
        holder.position.copy(x.place.t); holder.quaternion.copy(x.place.r); holder.scale.copy(x.place.s);
        holder.add(mover); avatar.nodes[x.parent].add(holder);
        return { holder, mover };
      });
      const skeleton = new THREE.Skeleton(nodes.map(n => n.mover), movers.map(x => x.place.world.clone().invert()));
      this.movers.set(pick.id, { sign, pick, list: movers, nodes, skeleton });
      for (const [key, s] of this.shapes) if (s.meshes.length) { s.sign = null; } // their meshes hold the old joints
    }
  }

  syncFree(doc, pick) { // in a world object
    const { avatar } = this, list = worldMovers(avatar, doc, pick), old = this.movers.get(pick.id);
    if (old) old.pick = pick;
    if (old?.list === list) return;
    old?.nodes.forEach(n => n.holder.removeFromParent());
    const nodes = list.map(x => {
      const holder = new THREE.Group(), chain = [];
      holder.position.copy(x.place.t); holder.quaternion.copy(x.place.r); holder.scale.copy(x.place.s);
      for (let k = 0; k < (x.sway?.joints ?? 1); k++) { const b = new THREE.Bone(); if (k) b.position.y = x.sway.step; (chain.at(-1) ?? holder).add(b); chain.push(b); }
      (x.parent === null ? avatar.vrm.scene : avatar.nodes[x.parent]).add(holder);
      const skeleton = x.sway && new THREE.Skeleton([holder, ...chain], [0, ...chain.keys()].map(k => x.place.world.clone().multiply(new THREE.Matrix4().makeTranslation(0, k * x.sway.step, 0)).invert()));
      return { holder, mover: chain[0], chain, skeleton };
    });
    this.movers.set(pick.id, { pick, list, nodes, free: true });
    for (const e of avatar.entries) if (e.part === pick.part) { const s = this.shapes.get(`${e.m}/${e.p}`); if (s?.meshes.length) s.sign = null; }
  }

  /* ---------- every frame ---------- */
  animate(t, loop) {
    for (const { material: m, anims } of this.anims) for (const a of anims) {
      const v = a.at(t);
      if (a.path === '/emissiveFactor') m.emissive.setRGB(...v);
      else if (a.path.endsWith('baseColorFactor')) { m.color.setRGB(v[0], v[1], v[2]); m.opacity = v[3]; }
      else if (a.path.endsWith('offset')) m.emissiveMap.offset.set(...v);
      else if (a.path.endsWith('rotation')) m.emissiveMap.rotation = v[0];
    }
    for (const { pick, list, nodes } of this.movers.values()) list.forEach((x, i) => {
      if (x.sway) return nodes[i].chain.forEach((b, k) => b.quaternion.fromArray(swayAt(pick, t, loop, x, k, this.beat)));
      const m = motionAt(pick, t, loop, x, this.beat), n = nodes[i].mover;
      n.position.fromArray(m.t); n.quaternion.fromArray(m.r); n.scale.setScalar(m.s);
    });
    for (const mark of [...this.marks]) if (mark.until) {
      const left = (mark.until - performance.now()) / 700;
      if (left <= 0) this.unmark(mark); else mark.material.opacity = 0.75 * Math.sin(left * Math.PI);
    }
  }

  /* ---------- showing what is selected ---------- */
  mark(id, mask) { // with a mask it stays, without one it flashes once
    const color = new THREE.Color('#ff3d8b');
    const material = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: mask ? 0.6 : 0, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, toneMapped: false });
    const list = this.targets?.get(id) ?? [];
    if (mask) {
      const map = new THREE.DataTexture(mask, MASK, MASK, THREE.RedFormat);
      map.minFilter = map.magFilter = THREE.LinearFilter; map.wrapS = map.wrapT = THREE.RepeatWrapping; map.unpackAlignment = 1; map.needsUpdate = true;
      const t = list[0] && pictureOf(this.avatar, list[0].m, list[0].p), move = t?.extensions?.KHR_texture_transform;
      map.channel = t?.texCoord ?? 0;
      if (move) { map.offset.fromArray(move.offset ?? [0, 0]); map.rotation = move.rotation ?? 0; map.repeat.fromArray(move.scale ?? [1, 1]); }
      material.alphaMap = map;
      material.onBeforeCompile = s => { s.fragmentShader = s.fragmentShader.replace('#include <alphamap_fragment>', 'diffuseColor.a *= texture2D( alphaMap, vAlphaMapUv ).r;'); };
    }
    const meshes = list.map(({ mesh }) => {
      const c = mesh.isSkinnedMesh ? new THREE.SkinnedMesh(mesh.geometry, material) : new THREE.Mesh(mesh.geometry, material);
      if (mesh.isSkinnedMesh) c.bind(mesh.skeleton, mesh.bindMatrix);
      c.position.copy(mesh.position); c.quaternion.copy(mesh.quaternion); c.scale.copy(mesh.scale);
      if (mesh.morphTargetInfluences) { c.morphTargetInfluences = mesh.morphTargetInfluences; c.morphTargetDictionary = mesh.morphTargetDictionary; }
      c.frustumCulled = false; c.renderOrder = 50; c.userData.mark = true;
      mesh.parent.add(c);
      return c;
    });
    const mark = { material, meshes, until: mask ? 0 : performance.now() + 700 };
    this.marks.push(mark);
    return mark;
  }
  unmark(mark) {
    mark.meshes.forEach(m => m.removeFromParent());
    mark.material.alphaMap?.dispose(); mark.material.dispose();
    this.marks = this.marks.filter(m => m !== mark);
  }

  /* ---------- finding what is under the finger ---------- */
  // World positions of everything visible, as it stands right now.
  freeze() {
    const v = new THREE.Vector3();
    this.solid = [];
    for (const [target, list] of this.targets ?? []) for (const { mesh, m, p } of list) {
      const { position } = mesh.geometry.attributes, at = new Float32Array(position.count * 3);
      mesh.updateWorldMatrix(true, false);
      for (let i = 0; i < position.count; i++) mesh.getVertexPosition(i, v).applyMatrix4(mesh.matrixWorld).toArray(at, i * 3);
      this.solid.push({ target, mesh, m, p, at, index: mesh.geometry.index?.array ?? Uint32Array.from({ length: position.count }, (_, i) => i), uv: mesh.geometry.attributes.uv });
    }
    return this.solid;
  }
  hit({ origin: o, direction: d }) {
    let best = null, near = Infinity;
    for (const s of this.solid) {
      const { at, index } = s;
      for (let i = 0; i < index.length; i += 3) {
        const a = index[i] * 3, b = index[i + 1] * 3, c = index[i + 2] * 3;
        const e1x = at[b] - at[a], e1y = at[b + 1] - at[a + 1], e1z = at[b + 2] - at[a + 2], e2x = at[c] - at[a], e2y = at[c + 1] - at[a + 1], e2z = at[c + 2] - at[a + 2];
        const px = d.y * e2z - d.z * e2y, py = d.z * e2x - d.x * e2z, pz = d.x * e2y - d.y * e2x, det = e1x * px + e1y * py + e1z * pz;
        if (Math.abs(det) < 1e-14) continue;
        const tx = o.x - at[a], ty = o.y - at[a + 1], tz = o.z - at[a + 2], u = (tx * px + ty * py + tz * pz) / det;
        if (u < 0 || u > 1) continue;
        const qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x, w = (d.x * qx + d.y * qy + d.z * qz) / det;
        if (w < 0 || u + w > 1) continue;
        const far = (e2x * qx + e2y * qy + e2z * qz) / det;
        if (far < 0.01 || far >= near || !this.isSolidAt(s, a / 3, b / 3, c / 3, u, w)) continue;
        near = far; best = { solid: s, target: s.target, m: s.m, p: s.p, face: i / 3, corners: [a / 3, b / 3, c / 3], u, w, far, point: new THREE.Vector3(o.x + d.x * far, o.y + d.y * far, o.z + d.z * far) };
      }
    }
    return best;
  }
  // Hair cards and lashes have see-through spots; a tap goes through those.
  isSolidAt(s, a, b, c, u, w) {
    const mat = [s.mesh.material].flat()[0];
    if (!s.uv || !(mat.alphaTest > 0 || mat.transparent) || !mat.map?.image) return true;
    const drawn = mat.map.image.getContext?.('2d', { willReadFrequently: true }); // painted areas and stickers
    const i = drawn ? -1 : this.avatar.images.indexOf(mat.map.image), small = this.avatar.small?.[i];
    if (i >= 0 && !small) this.brightness({ material: this.avatar.entries.find(e => e.m === s.m && e.p === s.p).material, meshes: [] });
    const d = this.avatar.small?.[i];
    if (!d && !drawn) return true;
    const x = s.uv.getX(a) * (1 - u - w) + s.uv.getX(b) * u + s.uv.getX(c) * w, y = s.uv.getY(a) * (1 - u - w) + s.uv.getY(b) * u + s.uv.getY(c) * w, wrap = q => Math.floor((q - Math.floor(q)) * 256);
    if (drawn) { const { width: S } = mat.map.image, dot = q => Math.min(S - 1, Math.max(0, Math.floor((mat.map.wrapS === THREE.ClampToEdgeWrapping ? q : q - Math.floor(q)) * S))); return drawn.getImageData(dot(x), dot(y), 1, 1).data[3] > 60; }
    return d[(wrap(y) * 256 + wrap(x)) * 4 + 3] > 60;
  }
  dispose() { for (const s of this.shapes.values()) s.meshes.forEach(x => { x.mesh.removeFromParent(); x.mesh.geometry.dispose(); }); }
}
