// Loads a VRM and gives simple handles on its face shapes and its parts.
import * as THREE from 'three';
import { GLTFLoader } from '../vendor/GLTFLoader.js';
import { VRMLoaderPlugin, VRMUtils } from '../vendor/three-vrm.module.min.js';
import { GlbEditor } from './glb.js';
import { openGlb } from './unpack.js';
import { clipLength } from './export.js';
import { frontOf, humanBones, isUnder, isVrm0, parentsOf, restWorlds } from './rig.js';
import { primData } from './plan.js';
import { restPose } from './geometry.js';

const SHAPES = { // expression names first, then common shape names on avatars without expressions
  blink: [['blink'], /^(Fcl_EYE_Close|blink|eyes?_?closed?|まばたき)$/i],
  winkL: [['blinkLeft'], /^(Fcl_EYE_Close_L|(blink|wink|eye_?close)_?(L|left)|ウィンク)$/i],
  winkR: [['blinkRight'], /^(Fcl_EYE_Close_R|(blink|wink|eye_?close)_?(R|right)|ウィンク右)$/i],
};
// The first shape that fits is suggested; the visitor can pick any other.
const MOODS = {
  smile: [/^Fcl_MTH_Fun$/, /^relaxed$/, /^happy$/, /smile|笑/i],
  sad: [/^sad$/, /sorrow|sad|worr|cry|悲|困/i],
  angry: [/^angry$/, /angry|mad(?!e)|怒/i],
  surprised: [/^surprised$/i, /surpris|startl|shock|驚|びっくり/i],
};

// Textures through <img>, which works in every browser and under strict page rules.
export function newLoader() {
  const loader = new GLTFLoader();
  loader.register(p => { p.textureLoader = new THREE.TextureLoader(p.options.manager); return { name: 'img-textures' }; });
  return loader;
}

// Parts go by the name of their material, so in a world object every name must be there once.
export function nameMaterials(defs, world) {
  const names = new Map();
  defs.forEach((d, i) => {
    d.name ||= world ? `Material ${i + 1}` : '';
    if (!world) return;
    const n = (names.get(d.name) ?? 0) + 1;
    names.set(d.name, n);
    if (n > 1) d.name += ` (${n})`;
  });
}

export async function loadAvatar(file) {
  const { source, buffer } = await openGlb(await file.arrayBuffer()), { json } = source, world = !json.extensions?.VRMC_vrm && !json.extensions?.VRM;
  if (world && /\.vrm$/i.test(file.name)) throw new Error('This file has no VRM avatar inside.');
  if (world && !json.meshes?.length) throw new Error('There is no shape inside.');
  const loader = newLoader();
  loader.register(p => new VRMLoaderPlugin(p));
  const gltf = await loader.parseAsync(buffer, '');
  // A world object plays the part of an avatar without a body.
  const vrm = world ? { scene: gltf.scene, humanoid: { getNormalizedBoneNode: () => null }, update() {} } : gltf.userData.vrm;
  if (!vrm) throw new Error('This file has no VRM avatar inside.');
  if (!world) VRMUtils.rotateVRM0(vrm);
  vrm.scene.traverse(o => { o.frustumCulled = false; });

  // Arms down, only for looking at it.
  const side = vrm.meta?.metaVersion === '0' ? 1 : -1;
  for (const [bone, s] of [['leftUpperArm', 1], ['rightUpperArm', -1]]) {
    const n = vrm.humanoid.getNormalizedBoneNode(bone);
    if (n) n.rotation.z = side * s * 1.2;
  }

  // The loop that is already in the file. Its face part is apart, because the editor's own face loop replaces it.
  const clip = gltf.animations[0], isFace = t => t.name.endsWith('.morphTargetInfluences');
  const player = want => {
    const tracks = clip?.tracks.filter(t => isFace(t) === want) ?? [];
    if (!tracks.length) return null;
    const mixer = new THREE.AnimationMixer(gltf.scene);
    mixer.clipAction(new THREE.AnimationClip(want ? 'face' : 'body', clip.duration, tracks)).play();
    return mixer;
  };
  const mixer = player(false), oldFace = player(true);

  // Links between the file and the screen: nodes, and one entry for every primitive.
  const { parser } = gltf, nodes = [], entries = [], editor = new GlbEditor(source), defs = structuredClone(parser.json.materials ?? []);
  for (const d of defs) if (d.emissiveFactor) d.emissiveFactor.length = 3;
  nameMaterials(defs, world);
  parser.associations.forEach((a, o) => {
    if (!a) return;
    if (a.nodes !== undefined) nodes[a.nodes] = o;
    if (a.meshes === undefined || !o.isMesh) return;
    const p = a.primitives ?? 0, material = json.meshes[a.meshes].primitives[p].material;
    if ((json.meshes[a.meshes].primitives[p].mode ?? 4) === 4) entries.push({ mesh: o, original: o.material, m: a.meshes, p, material, part: defs[material]?.name ?? '' });
  });
  const images = await Promise.all((json.textures ?? []).map((_, i) => parser.getDependency('texture', i).then(t => t?.image, () => null)));
  const avatar = { vrm, source, json, editor, parser, nodes, entries, defs, images, mixer, oldFace, old: isVrm0(json), unlit: !!json.extensionsUsed?.includes('KHR_materials_unlit'),
    prims: new Map(), clipLength: clipLength(json), size: buffer.byteLength, world, name: file.name, bones: humanBones(json), worlds: restWorlds(json) };
  const s = new THREE.Vector3();
  if (world) { // only corners that a triangle uses; some files keep lost ones far away
    const box = avatar.box = new THREE.Box3(), all = [], v = new THREE.Vector3();
    for (const { m, p } of entries) { const data = primData(avatar, m, p), { at } = restPose(avatar, m, data); for (const i of data.index) { box.expandByPoint(v.fromArray(at, i * 3)); all.push(v.x, v.y, v.z); } }
    box.getSize(s);
    // One lost crumb far away must not make the real thing look tiny.
    const most = new THREE.Box3(), n = all.length / 3;
    for (const k of [0, 1, 2]) { const line = Float32Array.from({ length: n }, (_, i) => all[i * 3 + k]).sort(); most.min.setComponent(k, line[Math.floor(n * 0.01)]); most.max.setComponent(k, line[Math.ceil(n * 0.99) - 1]); }
    const m = most.getSize(v);
    if (Math.max(s.x, s.y, s.z) > 2.5 * Math.max(m.x, m.y, m.z, 1e-6)) { box.copy(most).expandByScalar(m.length() * 0.05); box.getSize(s); }
  }
  avatar.unit = world ? Math.min(60, Math.max(0.05, Math.max(s.x, s.y, s.z) / 1.6)) : 1; // brushes, stickers and patterns grow with the object
  avatar.gap = Math.min(10, Math.max(0.3, avatar.unit));
  if (!world) addGlances(avatar);
  avatar.parts = findParts(avatar);
  return Object.assign(avatar, findShapes(vrm));
}

// Two new shapes that slide the irises to the left and to the right.
function addGlances(avatar) {
  const { json, bones } = avatar, parents = parentsOf(json), eyes = [bones.leftEye, bones.rightEye].filter(b => b !== undefined);
  const follow = json.nodes.map((_, i) => eyes.some(e => isUnder(parents, i, e)));
  const find = test => avatar.entries.flatMap(e => {
    if (/white|白/i.test(e.part)) return [];
    const data = primData(avatar, e.m, e.p), rest = restPose(avatar, e.m, data), list = [...new Set(data.index)].filter(v => test(e, rest.follows[v]));
    return list.length ? [{ e, data, rest, list }] : [];
  });
  let found = eyes.length ? find((_, node) => follow[node]) : [];
  if (!found.length) found = find(e => /iris|pupil|eye_?highlight|瞳/i.test(e.part));
  if (!found.length) return;
  const box = [new THREE.Box3(), new THREE.Box3()], v = new THREE.Vector3();
  for (const { rest, list } of found) for (const i of list) { v.fromArray(rest.at, i * 3); box[v.x > 0 ? 0 : 1].expandByPoint(v); }
  const wide = Math.min(...box.filter(b => !b.isEmpty()).map(b => b.max.x - b.min.x));
  if (!(wide > 0.002 && wide < 0.12)) return;
  avatar.glance = new Map();
  const front = frontOf(json), meshes = new Set(found.map(f => f.e.m));
  for (const e of avatar.entries.filter(e => meshes.has(e.m))) {
    const data = primData(avatar, e.m, e.p), hit = found.find(f => f.e.m === e.m && f.e.p === e.p);
    const targets = [1, -1].map(side => {
      const a = new Float32Array(data.count * 3);
      for (const i of hit?.list ?? []) v.set(side * wide * 0.3, 0, -wide * 0.04).applyQuaternion(front).toArray(a, i * 3);
      const t = { POSITION: { a, n: 3, type: 'VEC3' } };
      for (const k of ['NORMAL', 'TANGENT']) if (data.targets.length && data.targets.every(x => x[k])) t[k] = { a: new Float32Array(data.count * 3), n: 3, type: 'VEC3' };
      return t;
    });
    avatar.glance.set(`${e.m}/${e.p}`, targets);
    const g = e.mesh.geometry, names = ['Look_L', 'Look_R'];
    for (const [key, name] of [['position', 'POSITION'], ['normal', 'NORMAL']]) {
      if (key === 'normal' && !g.morphAttributes.normal) continue;
      (g.morphAttributes[key] ??= []).push(...targets.map((t, i) => Object.assign(new THREE.BufferAttribute(t[name]?.a ?? new Float32Array(data.count * 3), 3), { name: names[i] })));
    }
    g.morphTargetsRelative = true;
    const old = e.mesh.morphTargetDictionary, before = g.morphAttributes.position.length - 2, start = e.mesh.morphTargetInfluences;
    e.mesh.updateMorphTargets();
    start?.forEach((w, i) => { e.mesh.morphTargetInfluences[i] = w; });
    e.mesh.morphTargetDictionary = { ...old, [names[0]]: before, [names[1]]: before + 1 };
  }
}

function findShapes(vrm) {
  const all = new Map(); // name -> { label, set(weight) }
  const manager = vrm.expressionManager;
  for (const e of manager?.expressions ?? []) {
    const name = e.expressionName;
    if (/^(look|neutral)/.test(name) || !(e.binds ?? e._binds ?? [1]).length) continue;
    all.set(name, { name, expression: true, set: w => manager.setValue(name, w) });
  }
  const morphs = new Map();
  vrm.scene.traverse(o => {
    for (const [name, i] of Object.entries(o.morphTargetDictionary ?? {})) {
      if (!morphs.has(name)) morphs.set(name, []);
      morphs.get(name).push([o.morphTargetInfluences, i]);
    }
  });
  for (const [name, list] of morphs) {
    if (!all.has(name)) all.set(name, { name, set: w => { for (const [inf, i] of list) inf[i] = w; } });
  }
  const names = [...all.keys()];
  const find = ([known, pattern]) => all.get(known.find(n => all.has(n)) ?? names.find(n => pattern.test(n)));
  const roles = Object.fromEntries(Object.entries(SHAPES).map(([k, v]) => [k, find(v)]));
  const moods = Object.fromEntries(Object.entries(MOODS).map(([k, list]) => [k, list.map(p => names.find(n => p.test(n))).find(Boolean) ?? '']));
  const glances = all.has('Look_L') && { L: all.get('Look_L'), R: all.get('Look_R') };
  all.delete('Look_L'); all.delete('Look_R');
  return { shapes: all, roles, moods, glances };
}

const WORDS = [ // VRoid's material names, in plain words
  [/HairBack/i, 'Back hair'], [/FaceMouth/i, 'Mouth'], [/EyeIris/i, 'Irises'], [/EyeHighlight/i, 'Eye highlights'],
  [/EyeWhite/i, 'Eye whites'], [/FaceBrow/i, 'Eyebrows'], [/FaceEyelash/i, 'Eyelashes'], [/FaceEyeline/i, 'Eyeliner'],
  [/Face_\d+_SKIN/i, 'Face skin'], [/Body_\d+_SKIN/i, 'Body skin'], [/Tops/i, 'Top'], [/Bottoms/i, 'Bottoms'], [/Onepiece/i, 'Dress'],
  [/Shoes/i, 'Shoes'], [/AccessoryNeck/i, 'Neck accessory'], [/Accessory/i, 'Accessory'], [/_HAIR/, 'Hair'],
];
function plainName(raw) {
  const name = raw.replace(/\s*\((Instance|Outline)\)/g, '').trim();
  if (/^N\d\d_/.test(name)) for (const [p, word] of WORDS) if (p.test(name)) return word;
  return name.replace(/_/g, ' ') || 'Unnamed part';
}

function findParts(avatar) {
  const parts = new Map(), seen = new Map();
  for (const e of avatar.entries) {
    if (parts.has(e.part)) continue;
    let label = plainName(e.part);
    const n = (seen.get(label) ?? 0) + 1;
    seen.set(label, n);
    if (n > 1) label += ` ${n}`;
    const def = avatar.defs[e.material];
    parts.set(e.part, { key: e.part, label, image: avatar.images[def?.pbrMetallicRoughness?.baseColorTexture?.index], colour: def?.pbrMetallicRoughness?.baseColorFactor });
  }
  return [...parts.values()];
}
