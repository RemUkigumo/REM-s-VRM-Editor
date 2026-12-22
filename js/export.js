// Writes the avatar with its loop baked in, the way MEs plays it:
// one clip, copied face shapes, moving parts as real joints, and "keep-alive" joints
// (without a moving joint MEs freezes a face loop after 2 seconds).
import * as THREE from 'three';
import { GlbEditor, readGlb } from './glb.js';
import { faceKeys, pulseAt, motionAt, cyclesFor } from './loop.js';
import { humanBones, isVrm0, placement, restWorlds } from './rig.js';

export function exportAvatar({ source, loop, events, face, shapes, parts, objects, music }) {
  const g = new GlbEditor(source), { json } = g;
  const worlds = restWorlds(json), bones = humanBones(json);
  json.animations = json.animations?.length ? json.animations : [{ name: 'Loop', samplers: [], channels: [] }];
  const clip = json.animations[0];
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
  const newJoint = (parent, node, world) => {
    const i = json.nodes.push(node) - 1;
    (json.nodes[parent].children ??= []).push(i);
    joints.push({ i, world });
    return i;
  };
  const joints = [];

  if (events.length) addFace(g, clip, key, faceKeys(events, face, loop), shapes, face);
  for (const p of parts) if (p.effect) addEffect(g, p, loop, pointerKey);
  for (const o of objects) addObject(g, o, placement(json, worlds, bones, o), worlds[bones[o.bone]], bones[o.bone], loop, key, newJoint);
  if (music) addMusic(g, music, bones.hips ?? 0);

  if (clip.channels.length) keepAlive(json, clip, worlds, bones, loop, key, newJoint);
  else json.animations.shift();
  if (!json.animations.length) delete json.animations;
  registerJoints(g, joints);
  declareExtensions(g);
  dropWrongBounds(json);
  return g.toBlob();
}

// A clip that was already inside is repeated until the new loop ends.
function repeatClip(g, clip, loop) {
  const { accessors } = g.json;
  if (!clip.samplers.length) return;
  const length = clipLength(g.json), times = Math.round(loop / length);
  if (times <= 1) return;
  clip.samplers = clip.samplers.map(s => {
    const input = g.read(s.input), output = g.read(s.output), out = accessors[s.output];
    const step = output.length / input.length, cubic = s.interpolation === 'CUBICSPLINE';
    const T = [], V = [];
    const push = (t, i, still) => {
      T.push(T.length && t <= T.at(-1) ? T.at(-1) + 0.001 : t);
      const part = output.slice(i * step, (i + 1) * step);
      if (still && cubic) { part.fill(0, 0, step / 3); part.fill(0, step * 2 / 3); }
      V.push(part);
    };
    const last = input.length - 1;
    for (let k = 0; k < times; k++) {
      if (input[0] > 0.002) push(k * length, 0, true);
      input.forEach((t, i) => push(k * length + t, i));
      if (input[last] < length - 0.002) push((k + 1) * length - 0.001, last, true);
    }
    const values = new output.constructor(V.length * step);
    V.forEach((v, i) => values.set(v, i * step));
    return { ...s, input: g.accessor(Float32Array.from(T), 'SCALAR'), output: g.accessor(values, out.type, out.normalized ? { normalized: true } : {}) };
  });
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
  for (const kind of ['blink', 'smile', 'wink']) {
    if (!face[kind].on || !shapes[kind]) continue;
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

/* ---------- colour, glow, fade ---------- */
function addEffect(g, part, loop, pointerKey) {
  const { json } = g, { type, colour, strength, seconds } = part.effect;
  const cycles = cyclesFor(loop, seconds), n = cycles * 16;
  const times = Array.from({ length: n + 1 }, (_, i) => loop * i / n);
  const level = i => pulseAt(i % n / n * loop, loop, cycles) * strength;
  const to = new THREE.Color(colour).toArray();

  json.materials.forEach((m, mi) => {
    if ((m.name ?? '') !== part.key) return;
    m.extensions ??= {};
    const old = json.extensions?.VRM?.materialProperties?.[mi];
    // MEs ignores animated colours on VRM 0.x toon materials; as plain glTF materials they play.
    if (old) old.shader = 'VRM_USE_GLTFSHADER';
    const pbr = m.pbrMetallicRoughness ??= {};
    if (type === 'glow') {
      if (m.extensions.KHR_materials_unlit || m.extensions.VRMC_materials_mtoon) {
        delete m.extensions.KHR_materials_unlit; // unlit materials cannot glow
        pbr.metallicFactor = 0; // left out it means "chrome", which nobody saw while the part was unlit
        pbr.roughnessFactor = Math.max(pbr.roughnessFactor ?? 0.9, 0.6);
      }
      m.emissiveFactor = to.map(c => c * strength); // a dark start could be loaded as "never glows"
      if (pbr.baseColorTexture) m.emissiveTexture = structuredClone(pbr.baseColorTexture); else delete m.emissiveTexture;
      m.extensions.KHR_materials_emissive_strength = { emissiveStrength: GLOW };
      g.uses('KHR_materials_emissive_strength');
      pointerKey(times, times.flatMap((_, i) => to.map(c => c * level(i))), 'VEC3', `/materials/${mi}/emissiveFactor`);
    } else {
      const from = pbr.baseColorFactor ??= [1, 1, 1, 1];
      if (type === 'fade') {
        m.alphaMode = 'BLEND';
        delete m.alphaCutoff;
        const toon = m.extensions.VRMC_materials_mtoon;
        if (toon) toon.transparentWithZWrite = true;
      }
      const at = l => type === 'fade' ? [from[0], from[1], from[2], from[3] * (1 - l)] : [0, 1, 2].map(c => from[c] + (to[c] - from[c]) * l).concat(from[3]);
      pointerKey(times, times.flatMap((_, i) => at(level(i))), 'VEC4', `/materials/${mi}/pbrMetallicRoughness/baseColorFactor`);
    }
    if (!Object.keys(m.extensions).length) delete m.extensions;
  });
}
export const GLOW = 2;

/* ---------- objects ---------- */
function addObject(g, o, place, boneWorld, bone, loop, key, newJoint) {
  const { json } = g, src = structuredClone(o.source.json), old = isVrm0(json);
  const start = {}, offset = g.bytes(o.source.bin);
  const take = (name, list, fix) => { start[name] = (json[name] ??= []).length; for (const x of list ?? []) { fix?.(x); json[name].push(x); } };
  const tex = holder => { // every { index: n } that points at a texture
    for (const [k, v] of Object.entries(holder ?? {})) {
      if (k === 'extras' || !v || typeof v !== 'object') continue;
      if (/Texture$/.test(k) && v.index !== undefined) v.index += start.textures;
      else tex(v);
    }
  };
  take('bufferViews', src.bufferViews, v => { v.buffer = 0; v.byteOffset = (v.byteOffset ?? 0) + offset; });
  take('accessors', src.accessors, a => {
    if (a.bufferView !== undefined) a.bufferView += start.bufferViews;
    if (a.sparse) { a.sparse.indices.bufferView += start.bufferViews; a.sparse.values.bufferView += start.bufferViews; }
  });
  take('images', src.images, i => { if (i.bufferView !== undefined) i.bufferView += start.bufferViews; });
  take('samplers', src.samplers);
  take('textures', src.textures, t => {
    if (t.sampler !== undefined) t.sampler += start.samplers;
    if (t.source !== undefined) t.source += start.images;
    for (const e of Object.values(t.extensions ?? {})) if (e.source !== undefined) e.source += start.images;
  });
  if (!src.materials?.length) src.materials = [{ name: 'Object' }];
  take('materials', src.materials, m => {
    tex(m);
    m.name = `${o.name}: ${m.name ?? 'material'}`;
  });
  if (old) for (const m of src.materials) json.extensions.VRM.materialProperties.push({
    name: m.name, shader: 'VRM_USE_GLTFSHADER', renderQueue: 2000, floatProperties: {}, vectorProperties: {}, textureProperties: {}, keywordMap: {}, tagMap: {} });
  take('meshes', src.meshes, m => {
    for (const p of m.primitives) {
      for (const k in p.attributes) p.attributes[k] += start.accessors;
      if (p.indices !== undefined) p.indices += start.accessors;
      for (const t of p.targets ?? []) for (const k in t) t[k] += start.accessors;
      p.material = (p.material ?? 0) + start.materials;
      delete p.extensions; // material variants, which MEs does not support
    }
  });
  g.uses(...(src.extensionsUsed ?? []).filter(e => /^(KHR_materials_(?!variants)|KHR_texture_transform|KHR_mesh_quantization|EXT_texture_)/.test(e)));
  const must = (src.extensionsRequired ?? []).filter(e => e === 'KHR_mesh_quantization' || e.startsWith('EXT_texture_'));
  if (must.length) json.extensionsRequired = [...new Set([...json.extensionsRequired ?? [], ...must])];

  const base = json.nodes.length; // the object's own nodes come first, then its holder
  for (const n of src.nodes) {
    if (n.mesh !== undefined) n.mesh += start.meshes;
    if (n.children) n.children = n.children.map(c => c + base);
    delete n.camera; delete n.extensions;
    json.nodes.push(n);
  }
  const size = { name: `Object_${o.id}_Size`, scale: Array(3).fill(o.scale), translation: o.centre.map(c => -c * o.scale), children: o.roots.map(r => r + base) };
  const sizeNode = json.nodes.push(size) - 1;
  const holder = { name: `Object_${o.id}`, translation: place.t.toArray(), rotation: place.r.toArray(), scale: place.s.toArray() };
  const holderNode = json.nodes.push(holder) - 1;
  (json.nodes[bone].children ??= []).push(holderNode);
  const world = boneWorld.clone().multiply(new THREE.Matrix4().compose(place.t, place.r, place.s));
  const mover = newJoint(holderNode, { name: `Object_${o.id}_Move`, children: [sizeNode] }, world);

  if (o.motion === 'still') return;
  const n = cyclesFor(loop, o.seconds) * 16, times = Array.from({ length: n + 1 }, (_, i) => loop * i / n);
  const poses = times.map(t => motionAt(o, t, loop));
  if (o.motion === 'float') key(times, poses.flatMap(p => p.t), 'VEC3', { node: mover, path: 'translation' });
  else if (o.motion === 'pulse') key(times, poses.flatMap(p => [p.s, p.s, p.s]), 'VEC3', { node: mover, path: 'scale' });
  else key(times, poses.flatMap(p => p.r), 'VEC4', { node: mover, path: 'rotation' });
}

/* ---------- music ---------- */
function addMusic(g, music, node) {
  const { json } = g, NAME = 'KHR_audio_emitter';
  for (const n of json.nodes) if (n.extensions?.[NAME]) { delete n.extensions[NAME]; if (!Object.keys(n.extensions).length) delete n.extensions; }
  json.extensions[NAME] = {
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
  const inverse = joints.flatMap(j => j.world.clone().invert().toArray());
  for (const skin of g.json.skins ?? []) {
    const before = skin.inverseBindMatrices === undefined
      ? skin.joints.flatMap(() => new THREE.Matrix4().toArray()) : [...g.read(skin.inverseBindMatrices)];
    skin.joints.push(...joints.map(j => j.i));
    skin.inverseBindMatrices = g.accessor(Float32Array.from([...before, ...inverse]), 'MAT4');
  }
}

/* ---------- objects from disk ---------- */
const BIG = 1.5, SMALL = 0.03; // metres; sizes outside this are brought to 0.5 m
export function readObject(buffer) {
  const source = readGlb(buffer), { json } = source;
  if (!json.meshes?.length) throw new Error('There is no shape inside.');
  if (json.skins?.length) throw new Error('It has its own bones. Save it without a rig first.');
  json.accessors ??= []; json.nodes ??= [];
  const roots = json.scenes?.[json.scene ?? 0]?.nodes ?? json.nodes.map((_, i) => i).filter(i => !json.nodes.some(n => n.children?.includes(i)));
  const worlds = restWorlds(json), box = new THREE.Box3(), seen = new Set();
  const look = i => {
    if (seen.has(i)) return; seen.add(i);
    for (const p of json.meshes[json.nodes[i].mesh]?.primitives ?? []) {
      const a = json.accessors[p.attributes.POSITION], unit = a.normalized ? { 5120: 127, 5121: 255, 5122: 32767, 5123: 65535 }[a.componentType] : 1;
      box.union(new THREE.Box3(new THREE.Vector3(...a.min).divideScalar(unit), new THREE.Vector3(...a.max).divideScalar(unit)).applyMatrix4(worlds[i]));
    }
    (json.nodes[i].children ?? []).forEach(look);
  };
  roots.forEach(look);
  const s = box.getSize(new THREE.Vector3()), longest = Math.max(s.x, s.y, s.z) || 1;
  return { source, roots, centre: box.getCenter(new THREE.Vector3()).toArray(), longest, size: longest > BIG || longest < SMALL ? 0.5 : longest };
}
