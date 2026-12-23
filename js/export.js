// Writes the avatar with its loop baked in, the way MEs plays it:
// one clip, copied face shapes, moving parts as real joints, and "keep-alive" joints
// (without a moving joint MEs freezes a face loop after 2 seconds).
import * as THREE from 'three';
import { GlbEditor } from './glb.js';
import { WEIGHTS, faceKeys, motionAt, cyclesFor, swayAt, swayTimes, steadyOnly } from './loop.js';
import { humanBones, placeIn, placement, restWorlds } from './rig.js';
import { build, holesIn, isOver, isTouched, lookOf, moving, partOf, pieceMovers, split } from './plan.js';
import { allMoving, isFree, joinShapes, movedShapes, worldMovers } from './movers.js';
import { evenOut } from './unpack.js';
import { asFloats, cut, restPose, unpackMask, writeShape } from './geometry.js';
import { dress } from './dress.js';
import { copiesOf, copyShape, playsOwn } from './objects.js';
import { pictureNow } from './sticker.js';
import { swarmTimes, swarmMaterial, swarmPose, swarmShape } from './particles.js';
import { hairIsSet, writeHair } from './hair.js';
import { features } from './features.js';

// live: what is on screen (its measurements are reused). models: object id -> readObject() result. music: { bytes, mime, name, volume, range }
export async function exportAvatar({ app, avatar, live, doc, files, models, music, shapes, tall, beat }) {
  const { loop } = doc, g = new GlbEditor(avatar.source), { json } = g;
  const worlds = restWorlds(json), bones = humanBones(json);
  json.animations = json.animations?.length ? json.animations : [{ name: 'Loop', samplers: [], channels: [] }];
  const clip = json.animations[0], joints = [], waiting = [];
  repeatClip(g, clip, loop);

  const key = (times, values, type, target) => {
    clip.samplers.push({ input: g.accessor(Float32Array.from(times), 'SCALAR'), output: g.accessor(Float32Array.from(values), type), interpolation: 'LINEAR' });
    clip.channels.push({ sampler: clip.samplers.length - 1, target });
  };
  const pointerKey = (times, values, type, pointer) => {
    clip.channels = clip.channels.filter(c => c.target.extensions?.KHR_animation_pointer?.pointer !== pointer);
    g.uses('KHR_animation_pointer');
    key(times, values, type, { path: 'pointer', extensions: { KHR_animation_pointer: { pointer } } });
  };
  const addNode = (parent, node) => { const i = json.nodes.push(node) - 1; (json.nodes[parent].children ??= []).push(i); return i; };
  const newJoint = (parent, node, world) => { const i = addNode(parent, node); joints.push({ i, world }); return i; };
  const motionKeys = (node, o, side) => {
    const n = cyclesFor(loop, o.seconds) * ({ orbit: 48, alive: Math.max(48, Math.round(o.seconds * 15)) }[o.motion] ?? 16), times = o.beat && beat && !steadyOnly(o) ? beat.times(o.beat) : Array.from({ length: n + 1 }, (_, i) => loop * i / n), poses = times.map(t => motionAt(o, t, loop, side, beat));
    if (o.motion === 'float') key(times, poses.flatMap(p => p.t), 'VEC3', { node, path: 'translation' });
    else if (o.motion === 'pulse') key(times, poses.flatMap(p => [p.s, p.s, p.s]), 'VEC3', { node, path: 'scale' });
    else if (o.motion === 'orbit' || o.motion === 'alive') {
      key(times, poses.flatMap(p => p.t), 'VEC3', { node, path: 'translation' }); key(times, poses.flatMap(p => p.r), 'VEC4', { node, path: 'rotation' });
      if (o.motion === 'alive') key(times, poses.flatMap(p => [p.s, p.s, p.s]), 'VEC3', { node, path: 'scale' });
    } else if (o.motion !== 'still') key(times, poses.flatMap(p => p.r), 'VEC4', { node, path: 'rotation' });
  };
  // For the features: `clip` gets the keys, `newJoint(parent, node, world)` adds a moving bone, `waiting` holds promises to wait for.
  const kit = { g, json, clip, joints, waiting, key, pointerKey, addNode, newJoint, motionKeys, worlds, bones, loop, beat };

  addShapes(kit, avatar, live, doc, files);
  if (doc.events.length) addFace(g, clip, key, faceKeys(doc.events, doc.face, loop), shapes, doc.face);
  for (const o of doc.objects) addObject(kit, o, models.get(o.id));
  if (doc.swarms.length) addSwarms(kit, doc.swarms, tall);
  if (music) addMusic(g, music, bones.hips ?? json.scenes?.[json.scene ?? 0]?.nodes[0] ?? 0);
  if (hairIsSet(doc.hair)) writeHair(g, avatar, doc.hair);
  for (const f of features) await f.write?.(kit, app);
  await Promise.all(waiting);

  if (clip.channels.length) avatar.world || keepAlive(json, clip, worlds, bones, loop, key, newJoint);
  else json.animations.shift();
  if (!json.animations.length) delete json.animations;
  registerJoints(g, joints);
  kit.late?.forEach(f => f()); // skins of their own, which must not get the joints above
  declareExtensions(g);
  dropWrongBounds(json);
  if (kit.moved) dropLostMeshes(json);
  g.dropUnused();
  return g.toBlob();
}

/* ---------- parts, pieces, painted areas and their looks ---------- */
function addShapes(kit, avatar, live, doc, files) {
  const { g, json, joints, newJoint, addNode, motionKeys } = kit, movers = new Map(), glance = doc.face.glance.on && avatar.glance;
  const loose = new Map(); // shapes that go to a mover of a world object, sorted by mover and material
  for (const pick of allMoving(avatar, doc)) {
    if (isFree(avatar, pick)) { movers.set(pick.id, addMovers(kit, worldMovers(avatar, doc, pick), pick)); continue; }
    const list = pieceMovers(avatar, pick).map((x, i) => {
      const node = { name: `Moving_${pick.id}_${i}`, translation: x.place.t.toArray(), rotation: x.place.r.toArray(), scale: x.place.s.toArray() };
      const holder = addNode(x.parent, node), joint = joints.length, mover = newJoint(holder, { name: `${node.name}_Move` }, x.place.world);
      motionKeys(mover, pick, x);
      return { ...x, joint, mover };
    });
    movers.set(pick.id, list);
  }
  const used = new Map(); // "target|material" -> new material index
  const materialFor = (target, mi, meshes) => {
    const id = `${target}|${mi}`;
    if (used.has(id)) return used.get(id);
    const paint = doc.picks.find(k => k.id === target && isOver(k)), own = target === partOf(avatar, meshes.m, meshes.p);
    let out = mi;
    if (paint || isTouched(doc, target)) {
      const look = lookOf(doc, target) ?? { shade: 'original', amount: 0, glow: 0 }, holes = holesIn(doc, target), sticker = paint?.kind === 'sticker' && pictureNow(files.get(paint.picture), paint.cutout);
      const ctx = { loop, beat: kit.beat, sticker, max: 2048, old: avatar.old, unlit: avatar.unlit, average: sticker ? sticker.average : live.brightness({ material: mi, meshes: live.targets.get(target) ?? [] }),
        mask: paint?.mask && unpackMask(files.get(paint.mask)), cuts: holes.map(h => unpackMask(files.get(h.mask))), maskKey: [paint?.mask ?? [paint?.picture, paint?.cutout], ...holes.map(h => h.mask)].join(),
        image: i => avatar.images[i], texture: (key, make, o) => addPicture(kit, key, make, o) };
      const image = avatar.images[avatar.defs[mi]?.pbrMetallicRoughness?.baseColorTexture?.index];
      ctx.max = Math.min(4096, Math.max(2048, image?.width ?? 0));
      const { def, anims } = dress(avatar.defs[mi], look, ctx);
      if (own && !pieceKeepsOriginal(doc, target)) json.materials[mi] = def; else out = json.materials.push(def) - 1;
      if (out !== mi) def.name = `${def.name || 'Part'} (${paint?.kind ?? 'piece'} ${target})`;
      if (avatar.old) oldMaterial(kit, avatar, def, mi, out, sticker);
      for (const a of anims) kit.pointerKey(a.times, a.times.flatMap(a.at), a.type, `/materials/${out}${a.path}`);
    }
    used.set(id, out);
    return out;
  };
  const { loop } = kit;
  // Pieces and painted areas first: they start from the untouched material.
  for (const pass of ['new', 'own']) avatar.entries.forEach(({ m, p, material, part }) => {
    for (const { target } of split(avatar, doc, files, m, p) ?? [{ target: part }]) if ((target === part) === (pass === 'own') && material !== undefined) materialFor(target, material, { m, p });
  });

  for (const m of new Set(avatar.entries.map(e => e.m))) {
    const mesh = json.meshes[m], node = json.nodes.findIndex(n => n.mesh === m), skin = json.skins?.[json.nodes[node]?.skin], out = [];
    const extra = glance && avatar.glance.has(`${m}/0`);
    mesh.primitives.forEach((prim, p) => {
      const entry = avatar.entries.find(e => e.m === m && e.p === p), items = entry && split(avatar, doc, files, m, p), more = extra && avatar.glance.get(`${m}/${p}`);
      if (!items) {
        if (entry && entry.material !== undefined) prim.material = materialFor(entry.part, entry.material, { m, p });
        if (extra) prim.targets = [...prim.targets ?? [], ...(more ?? []).map(t => Object.fromEntries(Object.entries(t).map(([k, x]) => [k, g.accessor(x.a, x.type)])))];
        return out.push(prim);
      }
      for (const item of items) {
        const material = materialFor(item.target, entry.material, { m, p }), move = moving(item.pick) && movers.get(item.pick.id);
        if (move?.free) { collect(loose, move, movedShapes(avatar, m, p, item, move.list), material, json.nodes[node]); continue; }
        const data = build(avatar, m, p, item, more);
        const rest = { ...prim, material, extras: prim.extras };
        delete rest.extensions;
        if (!move) { out.push({ ...rest, ...writeShape(g, data) }); continue; }
        const slots = data.from.map(v => move.find(x => x.has(`${m}/${p}`, v)) ?? move[0]);
        if (move[0].rigid) { // no skin: the piece becomes its own mesh below its joint
          const to = slots[0], t = new THREE.Vector3(), r = new THREE.Quaternion(), s = new THREE.Vector3();
          to.place.world.clone().invert().multiply(kit.worlds[to.parent]).decompose(t, r, s);
          data.targets = [];
          const { targets, ...clean } = rest;
          addNode(to.mover, { name: 'Moving piece', translation: t.toArray(), rotation: r.toArray(), scale: s.toArray(), mesh: json.meshes.push({ primitives: [{ ...clean, ...writeShape(g, data) }] }) - 1 });
          continue;
        }
        const at = restPose(avatar, m, avatar.prims.get(`${m}/${p}`)).at, front = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), avatar.old ? Math.PI : 0), v = new THREE.Vector3();
        data.from.forEach((s, i) => { v.fromArray(at, s * 3).applyQuaternion(front).toArray(data.attrs.POSITION.a, i * 3); });
        data.attrs.JOINTS_0 = { a: Uint16Array.from(slots.flatMap(s => [skin.joints.length + s.joint, 0, 0, 0])), n: 4, type: 'VEC4' };
        data.attrs.WEIGHTS_0 = { a: Float32Array.from(slots.flatMap(() => [1, 0, 0, 0])), n: 4, type: 'VEC4' };
        for (const k of ['JOINTS_1', 'WEIGHTS_1']) delete data.attrs[k];
        out.push({ ...rest, ...writeShape(g, data) });
      }
    });
    if (!out.length) { for (const n of json.nodes) if (n.mesh === m) { delete n.mesh; delete n.skin; delete n.weights; } out.push(...mesh.primitives); }
    mesh.primitives = out;
    if (!extra) continue;
    const count = out[0].targets.length - 2, names = [...mesh.extras?.targetNames ?? mesh.primitives[0].extras?.targetNames ?? Array.from({ length: count }, (_, i) => `shape_${i}`), 'Look_L', 'Look_R'];
    mesh.weights = [...mesh.weights ?? Array(count).fill(0), 0, 0];
    mesh.extras = { ...mesh.extras, targetNames: names };
    for (const p of out) p.extras = { ...p.extras, targetNames: names };
    for (const n of json.nodes) if (n.mesh === m && n.weights) n.weights = [...n.weights, 0, 0];
  }
  for (const x of loose.values()) x.write(joinShapes(x.shapes).map(d => ({ ...x.material !== undefined && { material: x.material }, ...writeShape(g, d) })), x.extras);
}
// The groups of a moving part in a world object. Stiff ones are nodes, bending ones are joints of a skin. All of them stand at the top
// of the scene, or below the node that the file itself moves.
function addMovers(kit, list, pick) {
  const { json, key, addNode, motionKeys, loop, beat } = kit, scene = json.scenes[json.scene ?? 0], top = node => scene.nodes.push(json.nodes.push(node) - 1) && json.nodes.length - 1;
  const name = `Moving_${pick.name ?? pick.part}`, skins = new Map();
  kit.moved = true;
  const nodes = list.map((x, i) => {
    const at = { name: `${name}_${i + 1}`, translation: x.place.t.toArray(), rotation: x.place.r.toArray(), scale: x.place.s.toArray() };
    if (!x.sway) {
      const holder = x.parent === null ? kit.movingTop ??= top({ name: 'Moving parts' }) : x.parent, mover = addNode(addNode(holder, at), { name: `${name}_${i + 1}_Move` });
      motionKeys(mover, pick, x);
      return { mover };
    }
    const id = `${x.parent}`, skin = skins.get(id) ?? skins.set(id, { joints: [], inverse: [], meshes: [], root: x.parent ?? top({ name: `${name}_Joints` }) }).get(id), first = skin.joints.length, times = swayTimes(pick, loop, beat);
    let parent = addNode(skin.root, at);
    for (let k = 0; k <= x.sway.joints; k++) {
      if (k) {
        parent = addNode(parent, { name: `${at.name}_Bend_${k}`, translation: [0, k > 1 ? x.sway.step : 0, 0] });
        key(times, times.flatMap(t => swayAt(pick, t, loop, x, k - 1, beat)), 'VEC4', { node: parent, path: 'rotation' });
      }
      skin.joints.push(parent);
      skin.inverse.push(...x.place.world.clone().multiply(new THREE.Matrix4().makeTranslation(0, Math.max(0, k - 1) * x.sway.step, 0)).invert().toArray());
    }
    return { skin, first };
  });
  if (skins.size) (kit.late ??= []).push(() => {
    for (const s of skins.values()) if (s.meshes.length) {
      const i = (json.skins ??= []).push({ joints: s.joints, inverseBindMatrices: kit.g.accessor(Float32Array.from(s.inverse), 'MAT4') }) - 1;
      for (const n of s.meshes) json.nodes[n].skin = i;
    }
  });
  const hang = (node, primitives, extras) => ({ ...node, ...extras && { extras }, mesh: json.meshes.push({ name, primitives }) - 1 });
  return { free: true, list, nodes, key: pick.id, write: n => n.skin ? (primitives, extras) => n.skin.meshes.push(top(hang({ name }, primitives, extras))) : (primitives, extras) => addNode(n.mover, hang({ name: 'Moving piece' }, primitives, extras)) };
}
function collect(loose, move, shapes, material, node) {
  const kept = Object.entries(node.extras ?? {}).filter(([k]) => k.startsWith('mes_')), extras = kept.length ? Object.fromEntries(kept) : undefined; // what you can walk through stays that way
  for (const { mover, data } of shapes) {
    const n = move.nodes[mover.i], id = JSON.stringify([move.key, n.skin ? mover.parent : mover.i, material, extras]);
    if (n.skin) data.attrs.JOINTS_0.a.forEach((j, i, a) => { if (data.attrs.WEIGHTS_0.a[i]) a[i] = j + n.first; });
    (loose.get(id) ?? loose.set(id, { material, extras, shapes: [], write: move.write(n) }).get(id)).shapes.push(data);
  }
}
// Shapes that were moved elsewhere leave empty meshes behind.
function dropLostMeshes(json) {
  const used = new Set(json.nodes.map(n => n.mesh)), at = new Map();
  if (json.meshes.every((_, i) => used.has(i))) return;
  json.meshes = json.meshes.filter((_, i) => used.has(i) && at.set(i, at.size));
  for (const n of json.nodes) if (n.mesh !== undefined) n.mesh = at.get(n.mesh);
  for (const a of json.animations ?? []) for (const c of a.channels) { const p = c.target.extensions?.KHR_animation_pointer; if (p) p.pointer = p.pointer.replace(/^\/meshes\/(\d+)/, (all, i) => at.has(+i) ? `/meshes/${at.get(+i)}` : all); }
}
// True while something else still needs the material as it was.
function pieceKeepsOriginal(doc, part) { return doc.picks.some(k => k.part === part && !isTouched(doc, k.id) && k.kind === 'piece'); }

function addPicture({ g, json, waiting }, key, make, { alpha, clamp } = {}) {
  const known = g.pictures ??= new Map();
  if (known.has(key)) return known.get(key);
  const canvas = make(), image = { mimeType: alpha ? 'image/png' : 'image/jpeg', name: key.split(',')[0] };
  waiting.push(new Promise((ok, no) => canvas.toBlob(async b => { try { image.bufferView = g.view(new Uint8Array(await b.arrayBuffer())); ok(); } catch (e) { no(e); } }, image.mimeType, 0.93)));
  const wrap = clamp ? 33071 : 10497; // smaller copies would lose the clear edge of a sticker, and its colour would run on
  const sampler = (json.samplers ??= []).push({ magFilter: 9729, minFilter: clamp ? 9729 : 9987, wrapS: wrap, wrapT: wrap }) - 1;
  const index = (json.textures ??= []).push({ sampler, source: (json.images ??= []).push(image) - 1 }) - 1;
  known.set(key, index);
  return index;
}

// VRM 0.x keeps its toon settings in a list of its own, one per material.
function oldMaterial({ json }, avatar, def, from, to, bare) {
  const list = json.extensions.VRM.materialProperties ??= [], toon = def.extensions?.VRMC_materials_mtoon;
  const was = structuredClone(avatar.json.extensions.VRM.materialProperties?.[from] ?? {});
  const blank = { name: def.name, shader: 'VRM_USE_GLTFSHADER', renderQueue: 2000, floatProperties: {}, vectorProperties: {}, textureProperties: {}, keywordMap: {}, tagMap: {} };
  if (!toon) { list[to] = { ...blank, renderQueue: def.alphaMode === 'BLEND' ? 3000 : def.alphaMode === 'MASK' ? 2450 : 2000 }; return; }
  delete def.extensions.VRMC_materials_mtoon;
  if (!Object.keys(def.extensions).length) delete def.extensions;
  const srgb = c => new THREE.Color(...c).getRGB({}, THREE.SRGBColorSpace), four = (c, a = 1) => { const { r, g, b } = srgb(c); return [r, g, b, a]; };
  const pbr = def.pbrMetallicRoughness, mask = def.alphaMode === 'MASK', blend = def.alphaMode === 'BLEND';
  const next = was.shader === 'VRM/MToon' ? was : { ...blank, shader: 'VRM/MToon',
    floatProperties: { _Cutoff: 0.5, _BumpScale: 1, _ReceiveShadowRate: 1, _ShadingGradeRate: 1, _ShadeShift: 0, _ShadeToony: 0.9, _LightColorAttenuation: 0, _IndirectLightIntensity: 0.1, _RimLightingMix: 0, _RimFresnelPower: 1, _RimLift: 0,
      _OutlineWidth: 0, _OutlineScaledMaxDistance: 1, _OutlineLightingMix: 1, _DebugMode: 0, _OutlineWidthMode: 0, _OutlineColorMode: 0, _CullMode: def.doubleSided ? 0 : 2, _OutlineCullMode: 1, _MToonVersion: 38 },
    vectorProperties: { _EmissionColor: [0, 0, 0, 1], _OutlineColor: [0, 0, 0, 1], _RimColor: [0, 0, 0, 1] } };
  next.name = def.name;
  if (bare) { // a sticker: nothing of the base's other pictures, and no outline
    next.textureProperties = {};
    next.keywordMap = {};
    Object.assign(next.floatProperties, { _OutlineWidthMode: 0, _OutlineWidth: 0 });
    for (const [k, v] of Object.entries(next.vectorProperties ?? {})) if (/Tex|Map/.test(k) && v.length === 4) next.vectorProperties[k] = [0, 0, 1, 1];
  }
  next.vectorProperties._Color = four(pbr.baseColorFactor, pbr.baseColorFactor[3]);
  if (toon.shadeColorFactor) next.vectorProperties._ShadeColor = four(toon.shadeColorFactor);
  const set = (k, t) => { if (t) next.textureProperties[k] = t.index; else delete next.textureProperties[k]; };
  set('_MainTex', pbr.baseColorTexture); set('_ShadeTexture', toon.shadeMultiplyTexture);
  if (mask || blend || was.shader !== 'VRM/MToon') {
    Object.assign(next.floatProperties, { _BlendMode: blend ? 2 : mask ? 1 : 0, _SrcBlend: blend ? 5 : 1, _DstBlend: blend ? 10 : 0, _ZWrite: blend ? 0 : 1, _Cutoff: def.alphaCutoff ?? 0.5 });
    next.keywordMap = { ...next.keywordMap, _ALPHATEST_ON: mask, _ALPHABLEND_ON: blend };
    next.tagMap = { RenderType: blend ? 'Transparent' : mask ? 'TransparentCutout' : 'Opaque' };
    next.renderQueue = blend ? 3000 : mask ? 2450 : 2000;
  }
  list[to] = next;
}

// A clip that was already inside is repeated until the new loop ends.
function repeatClip(g, clip, loop) {
  const { accessors } = g.json;
  if (!clip.samplers.length) return;
  const length = clipLength(g.json), times = roundsIn(loop, length);
  if (times === 1 && Math.abs(loop - length) < 0.002) return;
  clip.samplers = clip.samplers.map(s => {
    const out = accessors[s.output], r = repeated(g.read(s.input), g.read(s.output), s.interpolation === 'CUBICSPLINE', length, times, loop);
    return { ...s, input: g.accessor(r.input, 'SCALAR'), output: g.accessor(r.output, out.type, out.normalized ? { normalized: true } : {}) };
  });
}
// How often a clip fits into the loop. It then runs a little faster or slower, so that both end together.
export const roundsIn = (loop, length) => Math.max(1, Math.round(loop / length));
function repeated(input, output, cubic, length, times, loop) {
  const step = output.length / input.length, speed = loop / (times * length);
  const T = [], V = [];
  const push = (t, i, still) => {
    T.push(T.length && t <= T.at(-1) ? T.at(-1) + 0.001 : t);
    const part = output.slice(i * step, (i + 1) * step);
    if (still && cubic) { part.fill(0, 0, step / 3); part.fill(0, step * 2 / 3); }
    V.push(part);
  };
  const last = input.length - 1;
  if (cubic && speed !== 1) output = output.map((v, i) => { const part = Math.floor(i % step / (step / 3)); return part === 1 ? v : v / speed; }); // slopes
  for (let k = 0; k < times; k++) {
    if (input[0] > 0.002) push(k * length, 0, true);
    input.forEach((t, i) => push(k * length + t, i));
    if (input[last] < length - 0.002) push((k + 1) * length - 0.001, last, true);
  }
  const values = new output.constructor(V.length * step);
  V.forEach((v, i) => values.set(v, i * step));
  return { input: Float32Array.from(T, t => t * speed), output: values };
}
export function clipLength(json) {
  const clip = json.animations?.[0];
  return clip?.samplers.length ? Math.max(...clip.samplers.map(s => json.accessors[s.input].max?.[0] ?? 0)) : 0;
}

/* ---------- face ---------- */
// The shapes behind an expression or shape name: [{ mesh, index, weight }]
export function shapeBinds(json, name) {
  const out = [], v1 = json.extensions?.VRMC_vrm, v0 = json.extensions?.VRM;
  const add = (mesh, index, weight) => { if (mesh !== undefined && weight) out.push({ mesh, index, weight }); };
  if (v1) {
    const e = v1.expressions?.preset?.[name] ?? v1.expressions?.custom?.[name];
    for (const b of e?.morphTargetBinds ?? []) add(json.nodes[b.node].mesh, b.index, b.weight);
  } else {
    const old = { happy: 'joy', relaxed: 'fun', sad: 'sorrow', blinkLeft: 'blink_l', blinkRight: 'blink_r', aa: 'a', ih: 'i', ou: 'u', ee: 'e', oh: 'o' }[name] ?? name;
    const groups = v0?.blendShapeMaster?.blendShapeGroups ?? [];
    const e = groups.find(x => x.presetName === old) ?? groups.find(x => x.name === name);
    for (const b of e?.binds ?? []) add(b.mesh, b.index, b.weight / 100);
  }
  if (!out.length) json.meshes.forEach((m, mesh) => {
    const names = m.extras?.targetNames ?? m.primitives[0].extras?.targetNames ?? [];
    names.forEach((n, i) => { if (n === name) add(mesh, i, 1); });
  });
  return out;
}

function addFace(g, clip, key, keys, shapes, face) {
  const { json } = g, added = new Map(); // mesh -> [{ kind, weight }]
  for (const kind of WEIGHTS) {
    if (!face[kind.replace(/[LR]$/, '')]?.on || !shapes[kind]) continue;
    for (const { mesh: mi, index, weight } of shapeBinds(json, shapes[kind])) {
      const mesh = json.meshes[mi];
      if (!mesh.primitives.every(p => p.targets?.[index])) continue;
      const list = added.get(mi) ?? added.set(mi, []).get(mi);
      const count = mesh.primitives[0].targets.length;
      const names = mesh.extras?.targetNames ?? mesh.primitives[0].extras?.targetNames ?? Array.from({ length: count }, (_, i) => `shape_${i}`);
      const label = `Anim_${kind[0].toUpperCase()}${kind.slice(1)}`;
      let name = label;
      for (let n = 2; names.includes(name); n++) name = `${label}_${n}`;
      // A copy of the shape, so the avatar's own expressions keep working beside the loop.
      for (const p of mesh.primitives) {
        p.targets.push({ ...p.targets[index] });
        p.extras = { ...p.extras, targetNames: [...names, name] };
      }
      mesh.extras = { ...mesh.extras, targetNames: [...names, name] };
      mesh.weights = [...(mesh.weights ?? Array(count).fill(0)), 0];
      list.push({ kind, weight });
    }
  }
  for (const [mi, list] of added) {
    const count = json.meshes[mi].weights.length, first = count - list.length;
    json.nodes.forEach((node, ni) => {
      if (node.mesh !== mi) return;
      if (node.weights) node.weights = [...node.weights, ...Array(list.length).fill(0)];
      const rest = node.weights ?? json.meshes[mi].weights;
      const values = new Float32Array(keys.length * count);
      keys.forEach((k, i) => {
        values.set(rest, i * count);
        list.forEach(({ kind, weight }, n) => { values[i * count + first + n] = k[kind] * weight; });
      });
      clip.channels = clip.channels.filter(c => !(c.target.node === ni && c.target.path === 'weights'));
      key(keys.map(k => k.time), values, 'SCALAR', { node: ni, path: 'weights' });
    });
  }
}

/* ---------- objects ---------- */
function addObject(kit, o, model) {
  const { g, json, worlds, bones, newJoint, addNode, motionKeys } = kit, src = structuredClone(model.source.json), start = {}, offset = g.bytes(model.source.bin);
  const take = (name, list, fix) => { start[name] = (json[name] ??= []).length; for (const x of list ?? []) { fix?.(x); json[name].push(x); } };
  const tex = holder => { // every { index: n } that points at a texture
    for (const [k, v] of Object.entries(holder ?? {})) {
      if (k === 'extras' || !v || typeof v !== 'object') continue;
      if (/Texture$/.test(k) && v.index !== undefined) v.index += start.textures;
      else tex(v);
    }
  };
  take('bufferViews', src.bufferViews, v => { v.buffer = 0; v.byteOffset = (v.byteOffset ?? 0) + offset; });
  take('images', src.images, i => { if (i.bufferView !== undefined) i.bufferView += start.bufferViews; });
  take('samplers', src.samplers);
  take('textures', src.textures, t => {
    if (t.sampler !== undefined) t.sampler += start.samplers;
    if (t.source !== undefined) t.source += start.images;
    for (const e of Object.values(t.extensions ?? {})) if (e.source !== undefined) e.source += start.images;
  });
  if (!src.materials?.length) src.materials = [{ name: 'Object' }];
  take('materials', src.materials, m => { tex(m); m.name = `${o.name}: ${m.name ?? 'material'}`; plainMaterial(json, m.name); });
  g.uses(...(src.extensionsUsed ?? []).filter(e => /^(KHR_materials_(?!variants)|KHR_texture_transform|EXT_texture_)/.test(e)));
  const must = (src.extensionsRequired ?? []).filter(e => e.startsWith('EXT_texture_'));
  if (must.length) json.extensionsRequired = [...new Set([...json.extensionsRequired ?? [], ...must])];

  if (playsOwn(o, model)) return addPlaying(kit, o, model, start.materials);
  copiesOf(o, model).forEach((copy, i) => {
    const { place, hinge } = copy, bone = bones[place.bone] ?? bones[o.bone], p = placement(json, worlds, { [place.bone]: bone }, place);
    const primitives = model.prims.map((prim, k) => [prim, copyShape(copy, prim, model.cuts?.get(o.tris)?.[k])]).filter(([, d]) => d).map(([prim, d]) => ({ ...writeShape(g, d), material: (prim.material ?? 0) + start.materials }));
    if (!primitives.length) return;
    const name = `Object_${o.id}${i ? '_B' : ''}`, holder = addNode(bone, { name, translation: p.t.toArray(), rotation: p.r.toArray(), scale: p.s.toArray() });
    const mover = newJoint(holder, { name: `${name}_Move`, translation: hinge }, p.world.clone().multiply(new THREE.Matrix4().makeTranslation(...hinge)));
    addNode(mover, { name: `${name}_Shape`, mesh: json.meshes.push({ name, primitives }) - 1 });
    motionKeys(mover, o, copy);
  });
}
// An object that brings its own bones and animation. All its moving nodes become joints of the avatar.
function addPlaying(kit, o, model, firstMaterial) {
  const { g, json, clip, joints, worlds, bones, newJoint, addNode, motionKeys, key, loop } = kit, { own } = model, [copy] = copiesOf(o, model), bone = bones[o.bone];
  const p = placement(json, worlds, bones, copy.place), name = `Object_${o.id}`, holder = addNode(bone, { name, translation: p.t.toArray(), rotation: p.r.toArray(), scale: p.s.toArray() });
  const mover = newJoint(holder, { name: `${name}_Move`, translation: copy.hinge }, p.world.clone().multiply(new THREE.Matrix4().makeTranslation(...copy.hinge)));
  motionKeys(mover, o, copy);
  const middle = own.centre.clone().multiplyScalar(-copy.scale).sub(new THREE.Vector3(...copy.hinge));
  const wrap = addNode(mover, { name: `${name}_Own`, translation: middle.toArray(), scale: [copy.scale, copy.scale, copy.scale] });
  const base = p.world.clone().multiply(new THREE.Matrix4().makeTranslation(...copy.hinge)).multiply(new THREE.Matrix4().compose(middle, new THREE.Quaternion(), new THREE.Vector3().setScalar(copy.scale)));
  const at = new Map(), slot = new Map(); // its node -> our node, its node -> joint number
  const copyNode = (i, parent) => {
    const { translation, rotation, scale, matrix } = own.json.nodes[i], node = { name: `${name}_${i}`, ...translation && { translation }, ...rotation && { rotation }, ...scale && { scale } };
    if (matrix) { const t = new THREE.Vector3(), r = new THREE.Quaternion(), s = new THREE.Vector3(); new THREE.Matrix4().fromArray(matrix).decompose(t, r, s); Object.assign(node, { translation: t.toArray(), rotation: r.toArray(), scale: s.toArray() }); }
    if (own.joints.has(i)) {
      const inverse = own.joints.get(i);
      slot.set(i, joints.length);
      at.set(i, newJoint(parent, node, base.clone().multiply(own.worlds[i])));
      if (inverse) joints.at(-1).inverse = inverse;
    } else at.set(i, addNode(parent, node));
    for (const c of own.json.nodes[i].children ?? []) copyNode(c, at.get(i));
  };
  for (const r of own.roots) copyNode(r, wrap);
  const skin = json.skins[0], first = skin.joints.length;
  model.prims.forEach((prim, k) => {
    const { raw } = prim, faces = model.cuts?.get(o.tris)?.[k] ?? prim.index, index = raw.flip ? Uint32Array.from(faces).reverse() : faces;
    if (!index.length) return;
    const data = cut({ ...raw, targets: [] }, index);
    if (raw.skin) {
      const w = evenOut(Float32Array.from(asFloats(data.attrs.WEIGHTS_0)));
      data.attrs.WEIGHTS_0 = { a: w, n: 4, type: 'VEC4' };
      data.attrs.JOINTS_0 = { a: Uint16Array.from(data.attrs.JOINTS_0.a, (j, i) => w[i] ? first + slot.get(raw.skin[j]) : 0), n: 4, type: 'VEC4' };
    }
    const mesh = json.meshes.push({ name: `${name}_${k}`, primitives: [{ ...writeShape(g, data), material: (prim.material ?? 0) + firstMaterial }] }) - 1;
    if (raw.skin) addNode(bone, { name: `${name}_Skin_${k}`, mesh, skin: 0 }); else addNode(at.get(raw.node), { name: `${name}_Shape_${k}`, mesh });
  });
  const times = roundsIn(loop, own.length);
  for (const c of own.channels) {
    const r = repeated(c.input, c.output, c.interpolation === 'CUBICSPLINE', own.length, times, loop);
    key(r.input, r.output, c.type, { node: at.get(c.node), path: c.path });
    clip.samplers.at(-1).interpolation = c.interpolation ?? 'LINEAR';
  }
}
// VRM 0.x files list every material a second time.
function plainMaterial(json, name) {
  json.extensions?.VRM?.materialProperties?.push({ name, shader: 'VRM_USE_GLTFSHADER', renderQueue: 2000, floatProperties: {}, vectorProperties: {}, textureProperties: {}, keywordMap: {}, tagMap: {} });
}

/* ---------- particles ---------- */
function addSwarms({ g, json, worlds, loop, key, addNode, newJoint }, swarms, tall) {
  const root = json.skins?.[0]?.joints[0] ?? json.scenes[json.scene ?? 0].nodes[0];
  const at = placeIn(json, worlds[root], new THREE.Vector3());
  const holder = addNode(root, { name: 'Particles', translation: at.t.toArray(), rotation: at.r.toArray(), scale: at.s.toArray() });
  swarms.forEach((s, n) => {
    const shape = swarmShape(s.kind, s), material = json.materials.push(swarmMaterial(s)) - 1;
    plainMaterial(json, json.materials[material].name);
    const mesh = json.meshes.push({ name: `Particles_${s.kind}`, primitives: [{ material, attributes: { POSITION: g.accessor(shape.position, 'VEC3'), NORMAL: g.accessor(shape.normal, 'VEC3'), ...shape.colour && { COLOR_0: g.accessor(shape.colour, 'VEC3') } }, indices: g.accessor(shape.index, 'SCALAR') }] }) - 1;
    for (let i = 0; i < s.count; i++) {
      const times = swarmTimes(s, i, loop), poses = times.map(t => swarmPose(s, i, t === loop ? 0 : t, loop, tall)), first = poses[0];
      // Turns must take the short way round.
      poses.forEach((p, k) => { if (k && p.r.reduce((d, v, j) => d + v * poses[k - 1].r[j], 0) < 0) p.r = p.r.map(v => -v); });
      const world = at.world.clone().multiply(new THREE.Matrix4().compose(new THREE.Vector3(...first.t), new THREE.Quaternion(...first.r), new THREE.Vector3(...first.s)));
      const node = newJoint(holder, { name: `Particle_${n}_${i}`, mesh, translation: first.t, rotation: first.r, scale: first.s }, world);
      for (const [path, k, type] of [['translation', 't', 'VEC3'], ['rotation', 'r', 'VEC4'], ['scale', 's', 'VEC3']]) key(times, poses.flatMap(p => p[k]), type, { node, path });
    }
  });
}

/* ---------- music ---------- */
function addMusic(g, music, node) {
  const { json } = g, NAME = 'KHR_audio_emitter';
  for (const n of [...json.nodes, ...json.scenes ?? []]) if (n.extensions?.[NAME]) { delete n.extensions[NAME]; if (!Object.keys(n.extensions).length) delete n.extensions; }
  (json.extensions ??= {})[NAME] = {
    audio: [{ bufferView: g.view(music.bytes), mimeType: music.mime, name: music.name }],
    sources: [{ audio: 0, gain: 1, loop: true, autoplay: true, autoPlay: true }],
    emitters: [{ type: 'positional', gain: music.volume, sources: [0], positional: {
      shapeType: 'omnidirectional', distanceModel: 'linear', refDistance: Math.min(1, music.range / 2), maxDistance: music.range, rolloffFactor: 1 } }],
  };
  (json.nodes[node].extensions ??= {})[NAME] = { emitters: [0] };
  g.uses(NAME);
}

// Some avatar makers forget to list the extensions they use.
function declareExtensions(g) {
  const look = x => {
    if (!x || typeof x !== 'object') return;
    for (const [k, v] of Object.entries(x)) {
      if (k === 'extensions') g.uses(...Object.keys(v));
      if (k !== 'extras') look(v);
    }
  };
  look(g.json);
}

// Some makers also write wrong minimums and maximums. They are only needed for positions and key times.
function dropWrongBounds(json) {
  const needed = new Set(json.animations?.flatMap(a => a.samplers.map(s => s.input)));
  for (const m of json.meshes) for (const p of m.primitives) for (const a of [p.attributes, ...p.targets ?? []]) needed.add(a.POSITION);
  json.accessors.forEach((a, i) => { if (!needed.has(i)) { delete a.min; delete a.max; } });
}

/* ---------- joints ---------- */
function keepAlive(json, clip, worlds, bones, loop, key, newJoint) {
  const known = new Set(json.skins?.flatMap(s => s.joints));
  if (!known.size || clip.channels.some(c => known.has(c.target.node) && c.target.path !== 'weights')) return;
  const times = Array.from({ length: 49 }, (_, i) => loop * i / 48);
  for (const bone of ['head', 'hips', bones.upperChest !== undefined ? 'upperChest' : 'chest']) {
    if (bones[bone] === undefined) continue;
    const i = newJoint(bones[bone], { name: `KeepAlive_${bone}`, translation: [0, 0, 0] }, worlds[bones[bone]]);
    key(times, times.flatMap(t => [0, 0.0005 * Math.sin(2 * Math.PI * t / loop), 0]), 'VEC3', { node: i, path: 'translation' });
  }
}
function registerJoints(g, joints) {
  if (!joints.length) return;
  const inverse = joints.flatMap(j => j.inverse ?? j.world.clone().invert().toArray());
  for (const skin of g.json.skins ?? []) {
    const before = skin.inverseBindMatrices === undefined
      ? skin.joints.flatMap(() => new THREE.Matrix4().toArray()) : [...g.read(skin.inverseBindMatrices)];
    skin.joints.push(...joints.map(j => j.i));
    skin.inverseBindMatrices = g.accessor(Float32Array.from([...before, ...inverse]), 'MAT4');
  }
}

