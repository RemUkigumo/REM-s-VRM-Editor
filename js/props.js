// Attached objects and particles on screen.
import * as THREE from 'three';
import { newLoader } from './avatar.js';
import { clone } from '../vendor/SkeletonUtils.js';
import { roundsIn } from './export.js';
import { copiesOf, copyShape, playsOwn, readObject } from './objects.js';
import { toGeometry } from './live.js';
import { motionAt } from './loop.js';
import { placement } from './rig.js';
import { swarmMaterial, swarmPose, swarmShape } from './particles.js';
import { shrink, triangles } from './geometry.js';

export async function loadModel(file) {
  const model = await readObject(file), gltf = await newLoader().parseAsync(model.buffer, ''), made = new Map();
  model.materials = await Promise.all(model.prims.map(async p => {
    const m = p.material === undefined ? new THREE.MeshStandardMaterial() : await gltf.parser.getDependency('material', p.material), key = `${p.material}${!!p.attrs.COLOR_0}${!p.attrs.NORMAL}`;
    if (!made.has(key)) made.set(key, Object.assign(m.clone(), { vertexColors: !!p.attrs.COLOR_0, flatShading: !p.attrs.NORMAL }));
    return made.get(key);
  }));
  model.triangles = triangles(model.prims);
  model.cuts = new Map();
  model.buffer = null;
  if (model.own) { // kept as it is, to be copied when it plays its own animation
    const numbers = new Map(model.prims.map((p, k) => [`${p.raw.node}/${p.order}`, k]));
    gltf.scene.traverse(o => {
      if (!o.isMesh) return;
      const a = gltf.parser.associations.get(o), node = a?.nodes ?? gltf.parser.associations.get(o.parent)?.nodes;
      o.userData.prim = numbers.get(`${node}/${a?.primitives ?? 0}`); o.frustumCulled = false;
      if (o.morphTargetInfluences) { o.geometry.morphAttributes = {}; delete o.morphTargetInfluences; delete o.morphTargetDictionary; }
    });
    gltf.animations[0].tracks = gltf.animations[0].tracks.filter(t => !t.name.endsWith('.morphTargetInfluences'));
    Object.assign(model.own, { scene: gltf.scene, clip: gltf.animations[0] });
  }
  return model;
}
export async function lighten(model, goal) { // fewer triangles, remembered per number
  if (goal && !model.cuts.has(goal)) model.cuts.set(goal, await shrink(model.prims.map(p => ({ data: p, index: p.index })), goal));
}
export const objectTriangles = (o, model) => (o.tris ? model.cuts.get(o.tris)?.reduce((n, i) => n + i.length / 3, 0) : 0) || model.triangles;

export class Props {
  constructor() { this.shown = new Map(); this.swarms = []; }
  clear() { for (const id of [...this.shown.keys()]) this.drop(id); this.showSwarms(null, []); }
  drop(id) { for (const c of this.shown.get(id).copies) { c.holder.removeFromParent(); c.mover.children.forEach(m => m.geometry?.dispose()); } this.shown.delete(id); }

  sync(avatar, objects, models) {
    for (const id of [...this.shown.keys()]) if (!objects.some(o => o.id === id)) this.drop(id);
    for (const o of objects) {
      const model = models.get(o.id), list = copiesOf(o, model), own = playsOwn(o, model), sign = JSON.stringify([o.wings, own, o.tris, o.wings === 'split' && o.q]);
      if (this.shown.get(o.id)?.sign !== sign) {
        if (this.shown.has(o.id)) this.drop(o.id);
        const copies = list.map(copy => {
          const holder = new THREE.Group(), mover = new THREE.Group();
          holder.add(mover); holder.userData.object = o.id;
          if (own) {
            const wrap = new THREE.Group(), scene = clone(model.own.scene), mixer = new THREE.AnimationMixer(scene);
            scene.traverse(x => {
              const index = x.isMesh && model.cuts.get(o.tris)?.[x.userData.prim];
              if (index) { x.geometry = x.geometry.clone(); x.geometry.setIndex([...model.prims[x.userData.prim].raw.flip ? Uint32Array.from(index).reverse() : index]); x.geometry.clearGroups(); }
            });
            mixer.clipAction(model.own.clip).play();
            scene.position.sub(model.own.centre);
            wrap.add(scene); mover.add(wrap);
            return { holder, mover, mixer };
          }
          model.prims.forEach((prim, k) => {
            const data = copyShape({ ...copy, scale: 1, hinge: [0, 0, 0] }, prim, model.cuts.get(o.tris)?.[k]);
            if (!data) return;
            const mesh = new THREE.Mesh(toGeometry(data), model.materials[k]);
            mesh.frustumCulled = false;
            mover.add(mesh);
          });
          return { holder, mover };
        });
        this.shown.set(o.id, { sign, copies });
      }
      const shown = this.shown.get(o.id);
      shown.copies.forEach((c, i) => {
        const copy = list[i], bone = avatar.bones[copy.place.bone] ?? avatar.bones[o.bone], p = placement(avatar.json, avatar.worlds, { [copy.place.bone]: bone }, copy.place);
        c.copy = copy;
        c.holder.position.copy(p.t); c.holder.quaternion.copy(p.r); c.holder.scale.copy(p.s);
        for (const m of c.mover.children) { m.scale.setScalar(copy.scale); m.position.fromArray(copy.hinge).negate(); }
        avatar.nodes[bone].add(c.holder);
      });
    }
  }
  holder(id) { return this.shown.get(id)?.copies[0].holder; }
  pick(ray) {
    let best = null;
    for (const [id, { copies }] of this.shown) for (const c of copies) { const hit = ray.intersectObject(c.holder, true)[0]; if (hit && (!best || hit.distance < best.far)) best = { id, far: hit.distance, point: hit.point }; }
    return best;
  }

  showSwarms(scene, swarms, front) {
    const sign = JSON.stringify(swarms);
    if (sign === this.swarmSign) return;
    this.swarmSign = sign;
    for (const s of this.swarms) { s.mesh.removeFromParent(); s.mesh.geometry.dispose(); s.mesh.material.dispose(); }
    this.swarms = swarms.map(s => {
      const { position, normal, index, colour: tint } = swarmShape(s.kind, s), g = new THREE.BufferGeometry(), def = swarmMaterial(s), e = def.extensions ?? {}, colour = new THREE.Color(s.colour);
      g.setAttribute('position', new THREE.BufferAttribute(position, 3)); g.setAttribute('normal', new THREE.BufferAttribute(normal, 3)); g.setIndex(new THREE.BufferAttribute(index, 1));
      if (tint) g.setAttribute('color', new THREE.BufferAttribute(tint, 3));
      const m = new THREE.MeshPhysicalMaterial({ color: colour, roughness: def.pbrMetallicRoughness.roughnessFactor, metalness: 0, transmission: e.KHR_materials_transmission ? 1 : 0, ior: 1.15, clearcoat: e.KHR_materials_clearcoat ? 1 : 0, clearcoatRoughness: 0.02, vertexColors: !!tint });
      if (s.glow) { m.emissive.copy(colour).multiplyScalar(s.glow); m.emissiveIntensity = 2; }
      const mesh = new THREE.InstancedMesh(g, m, s.count);
      mesh.frustumCulled = false; mesh.quaternion.copy(front);
      scene.add(mesh);
      return { s, mesh };
    });
  }
  animate(objects, t, loop, tall, beat, models) {
    for (const o of objects) for (const c of this.shown.get(o.id)?.copies ?? []) {
      const m = motionAt(o, t, loop, c.copy, beat), own = c.mixer && models.get(o.id).own;
      if (own) c.mixer.setTime(t * roundsIn(loop, own.length) / loop * own.length % own.length);
      c.mover.position.fromArray(m.t).add(new THREE.Vector3(...c.copy.hinge)); c.mover.quaternion.fromArray(m.r); c.mover.scale.setScalar(m.s);
    }
    const matrix = new THREE.Matrix4(), p = new THREE.Vector3(), q = new THREE.Quaternion(), k = new THREE.Vector3();
    for (const { s, mesh } of this.swarms) {
      for (let i = 0; i < s.count; i++) { const x = swarmPose(s, i, t, loop, tall); mesh.setMatrixAt(i, matrix.compose(p.fromArray(x.t), q.fromArray(x.r), k.fromArray(x.s))); }
      mesh.instanceMatrix.needsUpdate = true;
    }
  }
  dispose() { this.clear(); }
}
