// Leaves out the bones that nothing needs. MEs counts every joint in the skins, not the nodes, so the nodes stay where they
// are: every number that points at a node (movement, physics, face shapes, sound) stays right. Only the skins get shorter.
import { el, toggle, whole } from './ui.js';
import { split, moving, primData } from './plan.js';
import { isVrm0, parentsOf } from './rig.js';
import { writePhysics } from './physics.js';

/* ---------- which bones are needed ---------- */
const POINTS = new Set(['node', 'center', 'source', 'firstPersonBone']);
// Every node that a VRM extension names, whatever it uses it for.
function named(x, out) {
  if (!x || typeof x !== 'object') return;
  for (const [k, v] of Object.entries(x)) {
    if (POINTS.has(k) && Number.isInteger(v) && v >= 0) out.add(v);
    else if (k === 'bones' && Array.isArray(v)) v.forEach(i => Number.isInteger(i) && out.add(i));
    if (k !== 'materialProperties') named(v, out);
  }
}
const under = (json, i) => [i, ...(json.nodes[i].children ?? []).flatMap(c => under(json, c))];
const keyed = json => new Set((json.animations?.[0]?.channels ?? []).flatMap(({ target: t }) => {
  if (t.node !== undefined) return t.path === 'weights' ? [] : [t.node];
  const at = /^\/nodes\/(\d+)\/(?!weights)/.exec(t.extensions?.KHR_animation_pointer?.pointer ?? '');
  return at ? [+at[1]] : [];
}));
// A shape, a sound or anything else that hangs on the node itself.
const carries = n => n.mesh !== undefined || n.camera !== undefined || Object.keys(n.extensions ?? {}).length > 0;

// Physics chains that move no corner of any shape, and nothing else either. Answers a test for the first bone of a chain.
function deadChain(json, weighted) {
  const { VRM, VRMC_vrm, VRMC_springBone } = json.extensions ?? {}, busy = new Set([...weighted, ...keyed(json)]);
  named(VRM?.humanoid, busy); named(VRM?.firstPerson, busy); named(VRMC_vrm?.humanoid, busy);
  named(VRM?.secondaryAnimation?.colliderGroups, busy); named(VRMC_springBone?.colliders, busy);
  json.nodes.forEach((n, i) => { if (carries(n)) busy.add(i); named(n.extensions, busy); });
  return root => !under(json, root).some(i => busy.has(i));
}
// Takes those chains out of the file. Answers how many there were.
function dropDead(json, weighted) {
  const dead = deadChain(json, weighted), sec = json.extensions?.VRM?.secondaryAnimation, ext = json.extensions?.VRMC_springBone;
  let count = 0;
  const gone = root => dead(root) && ++count > 0;
  if (isVrm0(json)) {
    if (sec?.boneGroups) sec.boneGroups = sec.boneGroups.flatMap(g => { const bones = (g.bones ?? []).filter(b => !gone(b)); return bones.length ? [{ ...g, bones }] : []; });
  } else if (ext?.springs) {
    ext.springs = ext.springs.filter(s => s.joints?.length && !gone(s.joints[0].node));
    if (!ext.springs.length) delete ext.springs;
  }
  return count;
}
function neededJoints(json, weighted) {
  const joints = new Set((json.skins ?? []).flatMap(s => s.joints)), parents = parentsOf(json), need = new Set([...weighted, ...keyed(json)]);
  if (json.skins?.length) need.add(json.skins[0].joints[0]); // MEs takes this one as the root of the skeleton
  named(json.extensions, need);
  if (isVrm0(json)) for (const g of json.extensions.VRM.secondaryAnimation?.boneGroups ?? []) for (const b of g.bones ?? []) for (const i of under(json, b)) need.add(i); // 0.x physics runs down to the last bone
  json.nodes.forEach((n, i) => {
    named(n.extensions, need);
    if (n.extensions?.VRMC_node_constraint) need.add(i);
    if (!carries(n)) return;
    while (i !== undefined && !joints.has(i)) i = parents[i];
    if (i !== undefined) need.add(i);
  });
  return new Set([...joints].filter(i => need.has(i)));
}
// The nodes that pull at least one corner of a triangle. sets: [[joints, weights]] of one shape.
function pulled(out, list, index, sets) {
  for (const [j, w] of sets) for (const v of index) for (let k = v * 4; k < v * 4 + 4; k++) if (w[k] > 0) out.add(list[j[k]]);
}

/* ---------- in the finished file ---------- */
const setsOf = attributes => Object.keys(attributes).filter(k => /^JOINTS_\d+$/.test(k)).map(k => k.slice(7)).filter(n => attributes[`WEIGHTS_${n}`] !== undefined);
export function trimBones(g, alsoDead) {
  const { json } = g, { skins = [] } = json, read = new Map(), weighted = new Set();
  if (!skins.length) return false;
  const data = i => read.get(i) ?? read.set(i, g.read(i)).get(i);
  const users = json.nodes.filter(n => n.mesh !== undefined && n.skin !== undefined);
  for (const n of users) for (const p of json.meshes[n.mesh].primitives) {
    const { attributes: a } = p, index = p.indices === undefined ? Array.from({ length: json.accessors[a.POSITION].count }, (_, i) => i) : data(p.indices);
    pulled(weighted, skins[n.skin].joints, index, setsOf(a).map(k => [data(a[`JOINTS_${k}`]), data(a[`WEIGHTS_${k}`])]));
  }
  if (alsoDead) dropDead(json, weighted);
  const need = neededJoints(json, weighted), slots = [];
  skins.forEach((skin, s) => {
    let keep = skin.joints.map((_, i) => i).filter(i => need.has(skin.joints[i]));
    if (!keep.length) keep = [0];
    slots[s] = new Map(keep.map((from, to) => [from, to]));
    if (keep.length === skin.joints.length) return;
    if (skin.inverseBindMatrices !== undefined) {
      const old = data(skin.inverseBindMatrices), out = new Float32Array(keep.length * 16);
      keep.forEach((from, to) => out.set(old.subarray(from * 16, from * 16 + 16), to * 16));
      skin.inverseBindMatrices = g.accessor(out, 'MAT4');
      read.set(skin.inverseBindMatrices, out);
      const a = json.accessors[skin.inverseBindMatrices]; delete a.min; delete a.max;
    }
    skin.joints = keep.map(i => skin.joints[i]);
    skin.changed = true;
  });
  const done = new Map(), before = structuredClone(json.meshes); // shapes often share their numbers
  for (const n of users) if (skins[n.skin].changed) json.meshes[n.mesh].primitives.forEach((p, k) => {
    for (const set of setsOf(p.attributes)) {
      const from = before[n.mesh].primitives[k].attributes[`JOINTS_${set}`], key = `${from}/${n.skin}`;
      if (!done.has(key)) {
        const a = json.accessors[g.accessor(data(from).map(j => slots[n.skin].get(j) ?? 0), 'VEC4')];
        delete a.min; delete a.max;
        done.set(key, json.accessors.length - 1);
      }
      p.attributes[`JOINTS_${set}`] = done.get(key);
    }
  });
  // Skins that are the same now become one.
  const known = new Map(), at = [], left = [];
  skins.forEach((skin, s) => {
    delete skin.changed;
    const key = JSON.stringify([skin.joints, skin.skeleton, skin.inverseBindMatrices === undefined ? 0 : [...data(skin.inverseBindMatrices)]]);
    at[s] = known.get(key) ?? known.set(key, left.push(skin) - 1).get(key);
  });
  for (const n of json.nodes) if (n.skin !== undefined) n.skin = at[n.skin];
  json.skins = left;
  return true;
}

/* ---------- numbers for the Check tab ---------- */
// How many joints the avatar itself has with and without the ones nothing needs, as things are set up now.
export function countBones(app) {
  const { avatar, doc, files } = app.state, skins = avatar.json.skins ?? [], set = doc.bones ?? {};
  if (avatar.world || !skins.length) return null;
  const picks = doc.picks.filter(moving), key = JSON.stringify([doc.physics, picks, avatar.shorter?.stamp]);
  if (avatar.boneCount?.key !== key) {
    const { json } = avatar, weighted = new Set();
    for (const n of json.nodes) if (n.mesh !== undefined && n.skin !== undefined) json.meshes[n.mesh].primitives.forEach((prim, p) => {
      const data = primData(avatar, n.mesh, p), sets = setsOf(prim.attributes).map(k => [data.attrs[`JOINTS_${k}`].a, data.attrs[`WEIGHTS_${k}`].a]);
      const items = picks.length && split(avatar, doc, files, n.mesh, p);
      const parts = items ? items.filter(i => !moving(i.pick)).map(i => i.index) : [avatar.shorter?.get(`${n.mesh}/${p}`) ?? data.index]; // a moving piece leaves its old bones
      for (const index of parts) pulled(weighted, skins[n.skin].joints, index, sets);
    });
    const copy = { ...json, extensions: structuredClone(json.extensions) };
    writePhysics(copy, avatar, doc.physics);
    const used = neededJoints(copy, weighted).size, dead = dropDead(copy, weighted);
    avatar.boneCount = { key, all: new Set(skins.flatMap(s => s.joints)).size, used, dead, bare: neededJoints(copy, weighted).size };
  }
  const { all, used, bare, dead } = avatar.boneCount;
  return { all, used, bare, dead, now: !set.trim ? all : set.springs ? bare : used };
}
const LIMIT = 253; // a face loop adds three
function draw(app, box) {
  const { avatar, doc } = app.state, n = avatar && countBones(app);
  if (!n) return;
  const set = doc.bones ??= bones.blank(), more = avatar.moreBones ?? 0, over = n.all + more > LIMIT, spare = n.all - n.used;
  if (!spare && !n.dead && !over) return;
  const again = change => v => { change(v); queueMicrotask(() => app.draw('check')); }, num = v => whole(v + more);
  const card = el('div', { className: 'card' });
  if (!spare && !n.dead) card.append(el('p', { className: 'hint', textContent: 'Every bone of this avatar is needed, so none can go.' }));
  else {
    card.append(toggle('Remove unused bones', set.trim, again(v => { set.trim = v; })));
    const best = set.springs ? n.bare : n.used;
    card.append(el('p', { className: 'hint', textContent: best === n.all ? 'Every bone is used by something, but some of them only move physics that nobody can see.'
      : set.trim ? `${num(n.all)} bones become ${num(best)}. It looks and moves the same.`
      : over ? `Too many for MEs. Switch this on: ${num(n.all)} bones become ${num(best)}, and nothing changes on screen.`
      : `${whole(n.all - best)} bones do nothing. Without them ${num(n.all)} become ${num(best)}.` }));
    if (set.trim && n.dead) card.append(toggle('Also remove physics that moves nothing', set.springs, again(v => { set.springs = v; })),
      el('p', { className: 'hint', textContent: `${whole(n.dead)} ${n.dead > 1 ? 'chains of bones swing' : 'chain of bones swings'} without moving any part of the avatar. ${set.springs ? `They are gone, and so are ${whole(n.used - n.bare)} bones.` : `This leaves ${num(n.bare)} bones.`}` }));
    if (set.trim && n.bare + more > LIMIT) card.append(el('p', { className: 'hint', textContent: 'That is still too many for MEs. Fewer objects and particles help too.' }));
  }
  const title = el('p', { className: 'small', textContent: 'Unused bones' }), row = over && [...box.querySelectorAll('.check')].find(r => r.querySelector('b').textContent === 'Bones'), next = box.querySelector('.check ~ .small');
  if (row) row.after(title, card); else if (next) next.before(title, card); else box.append(title, card);
}

export const bones = {
  id: 'bones',
  blank: () => ({ trim: false, springs: false }),
  draw: { check: draw },
  finish: (g, app) => { const set = app.state.doc.bones; return !app.state.avatar.world && !!set?.trim && trimBones(g, set.springs); },
};
