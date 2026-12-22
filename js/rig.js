// Bones and resting positions, straight from the file, for VRM 0.x and 1.0.
import * as THREE from 'three';

export function humanBones(json) { // bone name -> node index
  const v1 = json.extensions?.VRMC_vrm, v0 = json.extensions?.VRM;
  if (v1) return Object.fromEntries(Object.entries(v1.humanoid.humanBones).map(([k, v]) => [k, v.node]));
  return Object.fromEntries((v0?.humanoid.humanBones ?? []).map(b => [b.bone, b.node]));
}
export const isVrm0 = json => !json.extensions?.VRMC_vrm;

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

const rad = d => d * Math.PI / 180;
// Where an object's holder sits inside its bone. Offsets are seen from the avatar:
// x to its left, y up, z forward, in metres.
export function placement(json, worlds, bones, o) {
  const bone = worlds[bones[o.bone]];
  const front = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), isVrm0(json) ? Math.PI : 0);
  const at = new THREE.Vector3().setFromMatrixPosition(bone).add(new THREE.Vector3(o.x, o.y, o.z).applyQuaternion(front));
  const turn = front.clone().multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(rad(o.tilt), rad(o.turn), rad(o.roll), 'YXZ')));
  const local = bone.clone().invert().multiply(new THREE.Matrix4().compose(at, turn, new THREE.Vector3(1, 1, 1)));
  const t = new THREE.Vector3(), r = new THREE.Quaternion(), s = new THREE.Vector3();
  local.decompose(t, r, s);
  return { t, r, s };
}
