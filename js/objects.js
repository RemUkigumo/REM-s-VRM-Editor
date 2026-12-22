// Attached .glb files, flattened to plain triangles, so that they can be mirrored, split into two wings and made lighter.
import * as THREE from 'three';
import { GlbEditor } from './glb.js';
import { openGlb } from './unpack.js';
import { restWorlds } from './rig.js';
import { asFloats, cut, readPrim } from './geometry.js';

const BIG = 0.9, SMALL = 0.03; // metres; sizes outside this are brought to 0.4 m
export async function readObject(file) {
  const { source, buffer } = await openGlb(file), { json } = source;
  if (!json.meshes?.length) throw new Error('There is no shape inside.');
  json.nodes ??= [];
  const g = new GlbEditor(source), worlds = restWorlds(json), box = new THREE.Box3(), prims = [], v = new THREE.Vector3();
  const roots = json.scenes?.[json.scene ?? 0]?.nodes ?? json.nodes.map((_, i) => i).filter(i => !json.nodes.some(n => n.children?.includes(i)));
  const look = i => {
    const n = json.nodes[i], turn = new THREE.Matrix3().getNormalMatrix(worlds[i]), flip = worlds[i].determinant() < 0;
    for (const [order, p] of (json.meshes[n.mesh]?.primitives ?? []).entries()) {
      if ((p.mode ?? 4) !== 4) continue;
      const data = readPrim(g, p), attrs = {}, skin = data.attrs.JOINTS_0 && data.attrs.WEIGHTS_0 ? json.skins?.[n.skin] : null;
      const raw = { attrs: {}, count: data.count, node: i, skin: skin?.joints, flip: flip && !skin }; // as it is in the file, for objects that move by themselves
      for (const [k, x] of Object.entries(data.attrs)) if (/^(POSITION|NORMAL|TANGENT|TEXCOORD_[01]|COLOR_0)$/.test(k) || skin && /^(JOINTS|WEIGHTS)_0$/.test(k)) raw.attrs[k] = x;
      for (const [k, x] of Object.entries(data.attrs)) if (/^(POSITION|NORMAL|TANGENT|TEXCOORD_[01]|COLOR_0)$/.test(k)) attrs[k] = { a: Float32Array.from(asFloats(x)), n: x.n, type: x.type };
      const P = attrs.POSITION.a, pose = skin && posed(g, json, worlds, skin, data);
      for (let k = 0; k < P.length; k += 3) { v.fromArray(P, k).applyMatrix4(pose ? pose(k / 3) : worlds[i]).toArray(P, k); box.expandByPoint(v); }
      for (const [name, step] of [['NORMAL', 3], ['TANGENT', 4]]) if (attrs[name]) for (let k = 0, a = attrs[name].a; k < a.length; k += step) { v.fromArray(a, k); if (pose) v.transformDirection(pose(k / step)); else v.applyMatrix3(turn).normalize(); v.toArray(a, k); }
      if (raw.flip) data.index.reverse();
      prims.push({ attrs, raw, order, targets: [], index: data.index, count: data.count, material: p.material });
    }
    (n.children ?? []).forEach(look);
  };
  roots.forEach(look);
  if (!prims.length) throw new Error('There is no shape inside.');
  const centre = box.getCenter(new THREE.Vector3()), s = box.getSize(v), longest = Math.max(s.x, s.y, s.z) || 1;
  for (const { attrs: { POSITION: { a } } } of prims) for (let k = 0; k < a.length; k += 3) { a[k] -= centre.x; a[k + 1] -= centre.y; a[k + 2] -= centre.z; }
  return { source, buffer, prims, own: ownMotion(g, json, worlds, roots, centre), half: s.clone().divideScalar(2).toArray(), longest, size: longest > BIG || longest < SMALL ? 0.4 : longest };
}

// Where the bones put a vertex, before anything moves.
function posed(g, json, worlds, skin, data) {
  const inverse = skin.inverseBindMatrices === undefined ? null : g.read(skin.inverseBindMatrices), { a: J } = data.attrs.JOINTS_0, W = asFloats(data.attrs.WEIGHTS_0), sum = new THREE.Matrix4();
  const ready = skin.joints.map((n, i) => { const m = worlds[n].clone(); if (inverse) m.multiply(new THREE.Matrix4().fromArray(inverse, i * 16)); return m.elements; });
  return v => {
    const e = sum.elements.fill(0);
    for (let k = 0; k < 4; k++) { const w = W[v * 4 + k]; if (w) { const m = ready[J[v * 4 + k]]; for (let i = 0; i < 16; i++) e[i] += m[i] * w; } }
    return sum;
  };
}
// The animation an object brings along, or null. Only movement of nodes is taken over.
function ownMotion(g, json, worlds, roots, centre) {
  const clip = json.animations?.[0], channels = (clip?.channels ?? []).filter(c => c.target.node !== undefined && /^(translation|rotation|scale)$/.test(c.target.path)).map(c => {
    const s = clip.samplers[c.sampler], out = json.accessors[s.output];
    return { node: c.target.node, path: c.target.path, input: g.read(s.input), output: asFloats({ a: g.read(s.output), normalized: out.normalized }), type: out.type, interpolation: s.interpolation };
  });
  const length = Math.max(0, ...channels.map(c => c.input.at(-1)));
  if (length < 0.05) return null;
  const joints = new Map(channels.map(c => [c.node, null])); // node -> its inverse bind matrix, or null
  for (const s of json.skins ?? []) {
    const inverse = s.inverseBindMatrices === undefined ? null : g.read(s.inverseBindMatrices);
    for (const [i, n] of s.joints.entries()) {
      const m = inverse ? [...inverse.subarray(i * 16, i * 16 + 16)] : new THREE.Matrix4().toArray(), before = joints.get(n);
      if (before && before.some((v, k) => Math.abs(v - m[k]) > 1e-3 * Math.max(1, Math.abs(v)))) return null; // one bone, two resting places: only the still pose is possible
      joints.set(n, m);
    }
  }
  return { json, worlds, roots, centre, channels, length, joints };
}
export const playsOwn = (o, model) => !!(o.own && model.own && (o.wings ?? 'one') === 'one');

// The copies of an object: one, a mirrored pair, or one file split into a left and a right half.
// Answers [{ place: { bone, x, y, z, q }, side, axis, hinge, mirror, halfOf }]
export function copiesOf(o, model) {
  const q = new THREE.Quaternion(...o.q), scale = o.size / model.longest, flap = o.motion === 'flap', wings = o.wings ?? 'one';
  const make = (place, side, more = {}) => {
    const turn = new THREE.Quaternion(...place.q), back = turn.clone().invert(), axis = new THREE.Vector3(...(o.axis === 'z' ? [0, 0, 1] : [0, 1, 0])).applyQuaternion(back).toArray();
    let hinge = [0, 0, 0];
    if (flap && wings !== 'split') { // the end of the object that is nearest to the body
      let best = Infinity;
      for (let k = 0; k < 3; k++) for (const s of [1, -1]) {
        const p = new THREE.Vector3().setComponent(k, s * model.half[k] * scale), x = p.clone().applyQuaternion(turn).x * side;
        if (x < best - 1e-6) { best = x; hinge = p.toArray(); }
      }
    }
    return { place, side, axis, hinge, scale, ...more };
  };
  const own = { bone: o.bone, x: o.x, y: o.y, z: o.z, q: o.q };
  if (wings === 'split') return [1, -1].map(side => make(own, side, { halfOf: q.toArray() }));
  const side = o.x < -0.001 ? -1 : 1, list = [make(own, side)];
  if (wings === 'pair') {
    const swap = { left: 'right', right: 'left' }, bone = o.bone.replace(/^(left|right)/, w => swap[w]);
    list.push(make({ bone, x: -o.x, y: o.y, z: o.z, q: [q.x, -q.y, -q.z, q.w] }, -side, { mirror: true }));
  }
  return list;
}

// Triangles of one copy at their final size, around its hinge.
export function copyShape(copy, prim, index = prim.index) {
  let faces = index;
  if (copy.halfOf) {
    const q = new THREE.Quaternion(...copy.halfOf), v = new THREE.Vector3(), p = prim.attrs.POSITION.a, x = i => v.fromArray(p, i * 3).applyQuaternion(q).x, out = [];
    for (let i = 0; i < faces.length; i += 3) if ((x(faces[i]) + x(faces[i + 1]) + x(faces[i + 2]) >= 0 ? 1 : -1) === copy.side) out.push(faces[i], faces[i + 1], faces[i + 2]);
    faces = Uint32Array.from(out);
  }
  if (!faces.length) return null;
  const data = cut(prim, faces), P = data.attrs.POSITION.a, m = copy.mirror ? -1 : 1;
  for (let k = 0; k < P.length; k += 3) { P[k] = P[k] * m * copy.scale - copy.hinge[0]; P[k + 1] = P[k + 1] * copy.scale - copy.hinge[1]; P[k + 2] = P[k + 2] * copy.scale - copy.hinge[2]; }
  if (copy.mirror) {
    for (const [name, step] of [['NORMAL', 3], ['TANGENT', 4]]) if (data.attrs[name]) for (let k = 0, a = data.attrs[name].a; k < a.length; k += step) { a[k] *= -1; if (step === 4) a[k + 3] *= -1; }
    data.index.reverse();
  }
  return data;
}
