// Bones and resting positions, straight from the file, for VRM 0.x and 1.0.
// "Avatar space" below always means: x to the avatar's left, y up, z forward, in metres.
import * as THREE from 'three';

export function humanBones(json) { // bone name -> node index. `root` is the node above the hips, which does not sway
  const v1 = json.extensions?.VRMC_vrm, v0 = json.extensions?.VRM;
  const bones = Object.fromEntries(v1 ? Object.entries(v1.humanoid.humanBones).map(([k, v]) => [k, v.node]) : (v0?.humanoid.humanBones ?? []).map(b => [b.bone, b.node]));
  const root = parentsOf(json)[bones.hips];
  return root === undefined ? bones : { ...bones, root };
}
export const isVrm0 = json => !!json.extensions?.VRM && !json.extensions.VRMC_vrm;
// VRM 0.x files look the other way.
export const frontOf = json => new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), isVrm0(json) ? Math.PI : 0);

export function restWorlds(json) {
  const out = [];
  const walk = (i, parent) => {
    const n = json.nodes[i], m = new THREE.Matrix4();
    if (n.matrix) m.fromArray(n.matrix);
    else m.compose(new THREE.Vector3(...n.translation ?? [0, 0, 0]), new THREE.Quaternion(...n.rotation ?? [0, 0, 0, 1]), new THREE.Vector3(...n.scale ?? [1, 1, 1]));
    out[i] = m.premultiply(parent);
    for (const c of n.children ?? []) walk(c, out[i]);
  };
  const children = new Set(json.nodes.flatMap(n => n.children ?? []));
  json.nodes.forEach((_, i) => { if (!children.has(i)) walk(i, new THREE.Matrix4()); });
  return out;
}
export function parentsOf(json) {
  const out = [];
  json.nodes.forEach((n, i) => { for (const c of n.children ?? []) out[c] = i; });
  return out;
}
export const isUnder = (parents, node, top) => { for (let i = node; i !== undefined; i = parents[i]) if (i === top) return true; return false; };

// The place of something that stands at `at`, turned by `turn` (both in avatar space), inside a node.
export function placeIn(json, nodeWorld, at, turn = new THREE.Quaternion()) {
  const front = frontOf(json);
  const world = new THREE.Matrix4().compose(at.clone().applyQuaternion(front), front.clone().multiply(turn), new THREE.Vector3(1, 1, 1));
  const local = nodeWorld.clone().invert().multiply(world), t = new THREE.Vector3(), r = new THREE.Quaternion(), s = new THREE.Vector3();
  local.decompose(t, r, s);
  return { t, r, s, world };
}
export const boneAt = (json, nodeWorld) => new THREE.Vector3().setFromMatrixPosition(nodeWorld).applyQuaternion(frontOf(json).invert());

// Where an object's holder sits inside its bone. o.x, o.y, o.z count from the bone.
export function placement(json, worlds, bones, o) {
  const bone = worlds[bones[o.bone]];
  return placeIn(json, bone, boneAt(json, bone).add(new THREE.Vector3(o.x, o.y, o.z)), new THREE.Quaternion(...o.q));
}
// The other way round: reads x, y, z and q from a holder that was dragged.
export function readPlacement(json, worlds, bones, name, position, quaternion) {
  const bone = worlds[bones[name]], back = frontOf(json).invert();
  const t = new THREE.Vector3(), r = new THREE.Quaternion(), s = new THREE.Vector3();
  bone.clone().multiply(new THREE.Matrix4().compose(position, quaternion, new THREE.Vector3(1, 1, 1))).decompose(t, r, s);
  t.applyQuaternion(back).sub(boneAt(json, bone));
  return { x: t.x, y: t.y, z: t.z, q: back.multiply(r).normalize().toArray() };
}
