// Loads a VRM and gives simple handles on its face shapes and its parts.
import * as THREE from 'three';
import { GLTFLoader } from '../vendor/GLTFLoader.js';
import { VRMLoaderPlugin, VRMUtils } from '../vendor/three-vrm.module.min.js';
import { readGlb } from './glb.js';
import { GLOW, clipLength } from './export.js';
import { humanBones, restWorlds } from './rig.js';

const SHAPES = { // expression names first, then common shape names on avatars without expressions
  blink: [['blink'], /^(Fcl_EYE_Close|blink|eyes?_?closed?|まばたき)$/i],
  winkL: [['blinkLeft'], /^(Fcl_EYE_Close_L|(blink|wink|eye_?close)_?(L|left)|ウィンク)$/i],
  winkR: [['blinkRight'], /^(Fcl_EYE_Close_R|(blink|wink|eye_?close)_?(R|right)|ウィンク右)$/i],
};
const SMILE_FIRST = [/^Fcl_MTH_Fun$/, /^relaxed$/, /^happy$/, /smile|笑/i];

// Textures through <img>, which works in every browser and under strict page rules.
export function newLoader() {
  const loader = new GLTFLoader();
  loader.register(p => { p.textureLoader = new THREE.TextureLoader(p.options.manager); return { name: 'img-textures' }; });
  return loader;
}

export async function loadAvatar(file) {
  const buffer = await file.arrayBuffer();
  const source = readGlb(buffer), { json } = source;
  const loader = newLoader();
  loader.register(p => new VRMLoaderPlugin(p));
  const gltf = await loader.parseAsync(buffer, '');
  const vrm = gltf.userData.vrm;
  if (!vrm) throw new Error('This file has no VRM avatar inside.');
  VRMUtils.rotateVRM0(vrm);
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
  return { vrm, source, json, mixer, oldFace, clipLength: clipLength(json), size: file.size, name: file.name,
    bones: humanBones(json), worlds: restWorlds(json), ...findShapes(vrm), parts: findParts(vrm) };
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
  const smile = SMILE_FIRST.map(p => names.find(n => p.test(n))).find(Boolean);
  return { shapes: all, roles, smile };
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

function findParts(vrm) {
  const parts = new Map();
  vrm.scene.traverse(o => {
    if (!o.isMesh) return;
    for (const m of [o.material].flat()) {
      if (m.isOutline) continue;
      const key = m.name.replace(/ \(Outline\)$/, '');
      if (!parts.has(key)) parts.set(key, { key, label: plainName(m.name), materials: new Set(), effect: null });
      parts.get(key).materials.add(m);
    }
  });
  const seen = new Map();
  for (const p of parts.values()) {
    p.materials = [...p.materials].map(m => ({ m, keep: {
      color: m.color?.clone(), emissive: m.emissive?.clone(), emissiveIntensity: m.emissiveIntensity, emissiveMap: m.emissiveMap ?? null,
      opacity: m.opacity, transparent: m.transparent } }));
    const n = (seen.get(p.label) ?? 0) + 1;
    seen.set(p.label, n);
    if (n > 1) p.label += ` ${n}`;
  }
  return [...parts.values()];
}

const tint = new THREE.Color();
export function restorePart(part) {
  for (const { m, keep } of part.materials) {
    if (keep.color) m.color.copy(keep.color);
    if (keep.emissive) { m.emissive.copy(keep.emissive); m.emissiveIntensity = keep.emissiveIntensity; m.emissiveMap = keep.emissiveMap; }
    m.opacity = keep.opacity; m.transparent = keep.transparent; m.needsUpdate = true;
  }
}
// Call once when an effect is picked, before drawing it.
export function preparePart(part) {
  restorePart(part);
  for (const { m } of part.materials) {
    if (part.effect.type === 'glow' && m.emissive) m.emissiveMap = m.map ?? null; // glow through the part's own picture
    if (part.effect.type === 'fade') m.transparent = true;
  }
}
export function drawPart(part, level, effect = part.effect) {
  const { type, colour, strength } = effect;
  for (const { m, keep } of part.materials) {
    if (type === 'glow') {
      if (m.emissive) { m.emissive.set(colour); m.emissiveIntensity = level * strength * GLOW; }
      else m.color.copy(keep.color).lerp(tint.set(colour), level * strength); // unlit parts cannot glow
    }
    if (type === 'colour' && keep.color) m.color.copy(keep.color).lerp(tint.set(colour), level * strength);
    if (type === 'fade') m.opacity = keep.opacity * (1 - level * strength);
  }
}
