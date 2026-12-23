// Softer hair that keeps out of the body. Only chains below the head are touched: skirts and so on stay as they are.
import * as THREE from 'three';
import { VRMSpringBoneCollider, VRMSpringBoneColliderShapePlane } from '../vendor/three-vrm.module.min.js';
import { primData } from './plan.js';
import { restPose } from './geometry.js';
import { boneAt, frontOf, isUnder, isVrm0, parentsOf } from './rig.js';

export const soften = (v, soft) => ({ stiffness: v.stiffness * (1 - 0.73 * soft), drag: v.drag + (0.3 - v.drag) * soft, gravity: v.gravity + 0.15 * soft });

// Chains of joints under the head, and which of them hang down the back.
export function hairOf(avatar) {
  if (avatar.hair) return avatar.hair;
  const { json, worlds, bones } = avatar, parents = parentsOf(json), old = isVrm0(json), chains = [];
  const below = i => [i, ...(json.nodes[i].children ?? []).flatMap(below)], y = i => boneAt(json, worlds[i]).y;
  if (old) (json.extensions?.VRM?.secondaryAnimation?.boneGroups ?? []).forEach((g, group) => { for (const root of g.bones ?? []) chains.push({ group, root, nodes: below(root) }); });
  else (json.extensions?.VRMC_springBone?.springs ?? []).forEach((s, group) => { if (s.joints?.length) chains.push({ group, root: s.joints[0].node, nodes: s.joints.map(j => j.node) }); });
  const list = chains.filter(c => bones.head !== undefined && c.root !== bones.head && isUnder(parents, c.root, bones.head));
  const head = bones.head === undefined ? null : boneAt(json, worlds[bones.head]);
  for (const c of list) c.back = boneAt(json, worlds[c.root]).z < head.z + 0.01 && Math.min(...c.nodes.map(y)) < head.y - 0.12;

  // The back of the body: hair must stay behind this.
  const chest = bones.upperChest ?? bones.chest ?? bones.spine ?? bones.hips, trunk = new Set([bones.spine, bones.chest, bones.upperChest]), depth = [];
  avatar.entries.forEach(({ m, p }) => { const { at, follows } = restPose(avatar, m, primData(avatar, m, p)); follows.forEach((n, i) => { if (trunk.has(n)) depth.push(at[i * 3 + 2]); }); });
  depth.sort((a, b) => a - b);
  const middle = boneAt(json, worlds[chest]), z = depth.length ? depth[Math.floor(depth.length * 0.02)] : middle.z - 0.1;
  // From avatar space into the chest bone, which may be turned in some files.
  const into = frontOf(json).premultiply(new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().extractRotation(worlds[chest])).invert());
  return avatar.hair = { list, chest, wall: z - middle.z, local: (x, y, z) => new THREE.Vector3(x, y, z).applyQuaternion(into) };
}
export const hairIsSet = h => h && (h.soft > 0 || h.keepOut || h.free);

/* ---------- on screen ---------- */
export function showHair(avatar, h) {
  const manager = avatar.vrm.springBoneManager;
  if (!manager) return;
  const info = hairOf(avatar), kinds = new Map(info.list.flatMap(c => c.nodes.map(n => [n, c.back])));
  avatar.springs ??= [...manager.joints].map(joint => ({ joint, node: avatar.nodes.indexOf(joint.bone), keep: { ...joint.settings }, center: joint.center, groups: joint.colliderGroups }))
    .filter(s => kinds.has(s.node));
  if (!avatar.springs.length) return;
  if (!avatar.wall) {
    const shape = new VRMSpringBoneColliderShapePlane({ offset: info.local(0, 0, info.wall), normal: info.local(0, 0, -1) });
    const collider = new VRMSpringBoneCollider(shape);
    avatar.nodes[info.chest].add(collider);
    avatar.wall = { colliders: [collider] };
  }
  for (const { joint, node, keep, center, groups } of avatar.springs) {
    const s = soften({ stiffness: keep.stiffness, drag: keep.dragForce, gravity: keep.gravityPower }, h?.soft ?? 0);
    Object.assign(joint.settings, { stiffness: s.stiffness, dragForce: s.drag, gravityPower: s.gravity });
    joint.center = h?.free ? null : center;
    joint.colliderGroups = h?.keepOut && kinds.get(node) ? [...groups, avatar.wall] : groups;
  }
  // Letting go of a centre also breaks it for the other joints that use it, so they take hold again.
  for (const joint of manager.joints) if (joint.center) joint.center = joint.center;
}

/* ---------- in the file ---------- */
export function writeHair(g, avatar, h) {
  const { json } = g, info = hairOf(avatar);
  if (!info.list.length) return;
  const turn = (x, y, z) => info.local(x, y, z).toArray().map(v => +v.toFixed(5));
  if (isVrm0(json)) {
    const sec = json.extensions.VRM.secondaryAnimation, round = sec.colliderGroups ??= [];
    const wall = h.keepOut ? round.push({ node: info.chest, colliders: [{ offset: (([x, y, z]) => ({ x, y, z }))(turn(0, 0, info.wall + 1)), radius: 1 }] }) - 1 : -1;
    for (const i of new Set(info.list.map(c => c.group))) {
      const group = sec.boneGroups[i], own = info.list.filter(c => c.group === i).map(c => c.root), others = group.bones.filter(b => !own.includes(b));
      if (others.length) { sec.boneGroups.push({ ...structuredClone(group), bones: others }); group.bones = own; } // a skirt in the same group stays as it is
      const back = info.list.filter(c => c.group === i && c.back).map(c => c.root);
      const s = soften({ stiffness: group.stiffiness, drag: group.dragForce, gravity: group.gravityPower }, h.soft);
      Object.assign(group, { stiffiness: s.stiffness, dragForce: s.drag, gravityPower: s.gravity });
      if (h.free) group.center = -1;
      if (h.keepOut && back.length) {
        const rest = group.bones.filter(b => !back.includes(b));
        const behind = { ...structuredClone(group), bones: back, colliderGroups: [...group.colliderGroups ?? [], wall] };
        if (rest.length) { group.bones = rest; sec.boneGroups.push(behind); } else sec.boneGroups[i] = behind;
      }
    }
    return;
  }
  const ext = json.extensions.VRMC_springBone;
  let wall;
  if (h.keepOut) {
    const NAME = 'VRMC_springBone_extended_collider';
    const collider = (ext.colliders ??= []).push({ node: info.chest, shape: { sphere: { offset: turn(0, 0, info.wall + 1), radius: 1 } }, // for apps that only know spheres
      extensions: { [NAME]: { specVersion: '1.0', shape: { plane: { offset: turn(0, 0, info.wall), normal: turn(0, 0, -1) } } } } }) - 1;
    g.uses(NAME);
    wall = (ext.colliderGroups ??= []).push({ name: 'Keep hair out of the body', colliders: [collider] }) - 1;
  }
  for (const c of info.list) {
    const spring = ext.springs[c.group];
    for (const j of spring.joints) {
      const s = soften({ stiffness: j.stiffness ?? 1, drag: j.dragForce ?? 0.5, gravity: j.gravityPower ?? 0 }, h.soft);
      Object.assign(j, { stiffness: s.stiffness, dragForce: s.drag, gravityPower: s.gravity });
    }
    if (h.free) delete spring.center;
    if (h.keepOut && c.back) spring.colliderGroups = [...spring.colliderGroups ?? [], wall];
  }
}
