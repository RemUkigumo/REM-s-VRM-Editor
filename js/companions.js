// Puts an attached object on the head, a shoulder, into a hand and so on. Nothing here is a fixed number of centimetres:
// the resting avatar is measured first, so small and big ones both work.
import * as THREE from 'three';
import { boneAt, parentsOf } from './rig.js';
import { primData } from './plan.js';
import { restPose } from './geometry.js';
import { kindOfPart } from './seasons.js';
import { FIRST, ITEMS, makeItem } from './items.js';
import { button, chips, cm, el, percent, secs, slider, toggle } from './ui.js';

const SPOTS = { head: 'On the head', leftShoulder: 'Left shoulder', rightShoulder: 'Right shoulder', chest: 'On the chest', back: 'On the back', beside: 'Beside you', leftHand: 'Left hand', rightHand: 'Right hand', around: 'Around you' };
const TRUNK = /^(hips|spine|chest|upperChest|neck|leftShoulder|rightShoulder|leftUpperArm|rightUpperArm)$/;
const V = (x, y, z) => new THREE.Vector3(x, y, z);

// Triangles of the resting body, sorted by what they belong to: { trunk, head, hair, leftHand, rightHand } with nine numbers each.
function measure(avatar) {
  if (avatar.body) return avatar.body;
  const { json, bones, worlds } = avatar, parents = parentsOf(json), names = new Map(Object.entries(bones).map(([k, n]) => [n, k])), known = [];
  const boneOf = i => { if (known[i] === undefined) { let n = i; while (n !== undefined && !names.has(n)) n = parents[n]; known[i] = names.get(n) ?? 'root'; } return known[i]; };
  const body = { trunk: [], head: [], hair: [], leftHand: [], rightHand: [], all: new THREE.Box3() }, v = V(0, 0, 0);
  for (const { m, p, part } of avatar.entries) {
    const data = primData(avatar, m, p), { at, follows } = restPose(avatar, m, data), kind = kindOfPart(avatar, part);
    if (kind === 'effect' || kind === 'eyes') continue;
    for (let i = 0; i < data.index.length; i += 3) {
      const bone = boneOf(follows[data.index[i]]), to = kind === 'hair' ? 'hair' : /^(head|jaw)$/.test(bone) ? 'head' : TRUNK.test(bone) ? 'trunk' : bone.startsWith('leftHand') || /^left(Thumb|Index|Middle|Ring|Little)/.test(bone) ? 'leftHand' : bone.startsWith('rightHand') || /^right(Thumb|Index|Middle|Ring|Little)/.test(bone) ? 'rightHand' : null;
      if (bone === 'root') continue; // things that float around it
      for (let k = 0; k < 3; k++) { v.fromArray(at, data.index[i + k] * 3); body.all.expandByPoint(v); if (to) body[to].push(v.x, v.y, v.z); }
    }
  }
  const bone = (...list) => { for (const b of list) if (bones[b] !== undefined) return boneAt(json, worlds[bones[b]]); return V(0, 0, 0); };
  body.bone = bone;
  body.tall = Math.max(0.05, body.all.max.y - Math.max(0, body.all.min.y)); body.unit = body.tall / 1.6;
  body.arm = Math.abs(bone('leftUpperArm').x - bone('rightUpperArm').x) / 2 || 0.1 * body.unit;
  // The skull: what follows the head above its middle, without hair. Some files have only hair there.
  const skull = new THREE.Box3(), from = body.head.length > 30 ? body.head : body.hair, low = bone('head').y;
  for (let i = 0; i < from.length; i += 3) if (from[i + 1] > low) skull.expandByPoint(v.fromArray(from, i));
  if (skull.isEmpty()) skull.setFromCenterAndSize(bone('head').add(V(0, 0.1 * body.unit, 0)), V(0.18, 0.2, 0.18).multiplyScalar(body.unit));
  return avatar.body = Object.assign(body, { skull });
}
// The outermost surface in one direction (axis 1 or 2, sign +1 or -1) above each point of the other two axes, or null.
function surface(lists, axis, sign, points) {
  const a = 0, b = axis === 1 ? 2 : 1, out = points.map(() => null);
  for (const t of lists) for (let i = 0; i < t.length; i += 9) {
    const x0 = t[i + a], y0 = t[i + b], x1 = t[i + 3 + a] - x0, y1 = t[i + 3 + b] - y0, x2 = t[i + 6 + a] - x0, y2 = t[i + 6 + b] - y0, d = x1 * y2 - x2 * y1;
    if (Math.abs(d) < 1e-12) continue;
    points.forEach(([x, y], k) => {
      const u = ((x - x0) * y2 - x2 * (y - y0)) / d, w = (x1 * (y - y0) - (x - x0) * y1) / d;
      if (u < 0 || w < 0 || u + w > 1) return;
      const h = t[i + axis] * (1 - u - w) + t[i + 3 + axis] * u + t[i + 6 + axis] * w;
      if (out[k] === null || h * sign > out[k] * sign) out[k] = h;
    });
  }
  return out;
}
const middle = (list, at = 0.5) => { const s = list.filter(v => v !== null).sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(s.length * at))] : null; };
const grid = (x, y, w, h = w, n = 5) => Array.from({ length: n * n }, (_, i) => [x + w * (i % n / (n - 1) - 0.5), y + h * (Math.floor(i / n) / (n - 1) - 0.5)]);

// Long things have a handle. Answers { axis, sign, grip } where sign says which way the tip is and grip is how far the hand is from the middle, or null.
function handleOf(model) {
  const { half } = model, axis = half.indexOf(Math.max(...half)), others = [0, 1, 2].filter(k => k !== axis);
  if (half[axis] < 2 * Math.max(...others.map(k => half[k]))) return null;
  const N = 24, wide = new Float32Array(N), v = [0, 0, 0];
  for (const { attrs: { POSITION: { a } }, index } of model.prims) for (let i = 0; i < index.length; i += 3) {
    const [p, q, r] = [index[i] * 3, index[i + 1] * 3, index[i + 2] * 3];
    for (let s = 0; s <= 6; s++) for (const [x, y] of [[p, q], [q, r], [r, p]]) { // along the edges, so that long triangles count everywhere
      for (let k = 0; k < 3; k++) v[k] = a[x + k] + (a[y + k] - a[x + k]) * s / 6;
      const slot = Math.min(N - 1, Math.max(0, Math.floor((v[axis] / half[axis] + 1) / 2 * N)));
      wide[slot] = Math.max(wide[slot], Math.hypot(v[others[0]], v[others[1]]));
    }
  }
  const best = wide.indexOf(Math.max(...wide)), low = best < N / 2, end = low ? best : N - 1 - best, beyond = low ? wide.slice(0, best) : wide.slice(best + 1), thin = beyond.length && middle([...beyond]) < wide[best] * 0.6;
  if (Math.min(...wide.slice(2, -2)) > wide[best] * 0.8) return { axis, sign: 1, grip: half[axis] * 0.76, flat: others[0] }; // a plain stick
  // Like a sword: a wide guard with a thin rest behind it. Otherwise the wide end is the head, as on a wand or an axe.
  const guard = thin && end >= 2 && end < N * 0.42, tip = guard === low ? 1 : -1, back = guard ? end / N : 0.24;
  return { axis, sign: tip, grip: half[axis] * (1 - back), flat: others[half[others[0]] >= half[others[1]] ? 0 : 1] };
}

const put = (avatar, o, bone, at, q = new THREE.Quaternion()) => { const c = at.sub(boneAt(avatar.json, avatar.worlds[avatar.bones[bone]])); Object.assign(o, { bone, x: c.x, y: c.y, z: c.z, q: q.toArray() }); };
const turned = (x, y, z) => new THREE.Quaternion().setFromEuler(new THREE.Euler(x, y, z, 'YXZ'));
const has = (avatar, ...list) => list.find(b => avatar.bones[b] !== undefined);

export function putOn(app, o, spot) {
  const { avatar, models } = app.state, model = models.get(o.id), body = measure(avatar), { unit, tall, arm, skull, bone } = body, half = V(...model.half).divideScalar(model.longest);
  const chest = has(avatar, 'upperChest', 'chest', 'spine', 'hips'), size = v => { o.size = Math.min(3, Math.max(0.01, v)); }, flies = o.item ? o.item !== 'cat' : false, floats = /^(halo)$/.test(o.item);
  let motion = 'still';
  if (spot === 'head') {
    const wide = Math.max(skull.max.x - skull.min.x, 0.12 * unit), foot = Math.max(half.x, half.z) * 2, c = skull.getCenter(V(0, 0, 0));
    size(Math.min(wide * (floats ? 1.05 : o.item ? 0.62 : 0.9) / foot, wide * 1.6));
    const top = middle(surface([body.head, body.hair], 1, 1, grid(c.x, c.z, foot * o.size * 0.5))) ?? skull.max.y;
    put(avatar, o, has(avatar, 'head', chest), V(c.x, top + half.y * o.size + (floats ? wide * 0.3 : -0.05 * half.y * 2 * o.size), c.z));
    motion = o.item === 'cat' || o.item === 'ghost' ? 'alive' : o.item && spot === 'head' && floats ? 'float' : 'still';
  }
  if (/Shoulder$/.test(spot)) {
    const side = spot === 'leftShoulder' ? 1 : -1, z0 = bone('leftUpperArm', chest).z;
    size(Math.min(0.2 * unit, Math.max(0.15 * unit, 1.5 * arm)));
    const h = half.clone().multiplyScalar(o.size), spots = [0.65, 0.75, 0.85, 0.95, 1.05].flatMap(f => [-0.03, 0, 0.03].map(z => [side * f * arm, z0 + z * unit, f, z]));
    const ground = surface([body.trunk], 1, 1, spots), high = bone('neck', 'head').y;
    let best = null;
    spots.forEach(([x, z, f, dz], i) => {
      const y = ground[i];
      if (y === null || y > high + 0.05 * unit) return;
      const inside = (list, k) => { let n = 0; for (let j = 0; j < list.length; j += 9) if (((list[j] - x) / h.x) ** 2 + ((list[j + 1] - y - h.y) / h.y) ** 2 + ((list[j + 2] - z) / h.z) ** 2 < k) n++; return n; };
      const cost = 3 * inside(body.hair, 1) + 5 * inside(body.head, 1) + (Math.abs(f - 0.8) + Math.abs(dz) * 4) * 60; // out of the hair, but not off the shoulder
      if (!best || cost < best.cost) best = { cost, x, y, z };
    });
    best ??= { ...bone(`${side > 0 ? 'left' : 'right'}UpperArm`), y: bone('leftUpperArm').y + 0.05 * unit };
    // The shoulder slopes: rest on the middle of what is below the object.
    const under = middle(surface([body.trunk], 1, 1, grid(best.x, best.z, Math.min(h.x, 0.04 * unit), Math.min(h.z, 0.04 * unit)))) ?? best.y;
    put(avatar, o, chest, V(best.x, under + h.y * 0.96, best.z)); // not on the shoulder bone: that one turns with every move of the arm
    motion = 'alive';
  }
  if (spot === 'chest' || spot === 'back') {
    const front = spot === 'chest' ? 1 : -1, long = front < 0 && handleOf(model), wings = /wing|fl(ue|ü)gel|cape/i.test(o.name) || o.motion === 'flap';
    const neck = bone('neck', 'head').y, from = bone('upperChest', 'chest', 'spine').y, y = from + (neck - from) * (front > 0 ? 0.45 : 0.25);
    size(front > 0 ? 0.1 * unit : long ? 0.6 * tall : (wings ? 0.75 : 0.3) * unit);
    const h = half.clone().multiplyScalar(o.size), w = Math.min(h.x, arm * 0.7), tallness = Math.min(h.y, 0.06 * unit), rows = [-1, 1].map(s => middle(surface([body.trunk], 2, front, grid(0, y + s * tallness, w, 0.001, 3))));
    const z = middle(surface([body.trunk], 2, front, grid(0, y, w * 1.4, tallness * 1.4)), front > 0 ? 0.7 : 0.3) ?? bone(chest).z + front * 0.08 * unit;
    const lean = front > 0 && rows.every(v => v !== null) ? Math.min(0.5, Math.max(-0.5, Math.atan2(rows[0] - rows[1], 2 * tallness))) : 0;
    let q = turned(-lean, front < 0 && o.item ? Math.PI : 0, 0), deep = h.z;
    if (long) { // across the back, handle up on the right
      const way = V(0, 0, 0).setComponent(long.axis, long.sign), side = V(0, 0, 0).setComponent(long.flat, 1);
      q = basis(way, side, V(0.5, -0.85, 0).normalize(), V(0.85, 0.5, 0).normalize()); deep = h.getComponent([0, 1, 2].find(k => k !== long.axis && k !== long.flat));
    }
    put(avatar, o, chest, V(0, y - (long ? 0.12 * unit : 0), z + front * deep * 0.92), q);
    motion = wings && front < 0 ? 'flap' : 'still';
  }
  if (/Hand$/.test(spot)) {
    const side = spot === 'leftHand' ? 1 : -1, name = side > 0 ? 'left' : 'right', wrist = bone(`${name}Hand`), long = handleOf(model);
    const finger = f => has(avatar, `${name}${f}Proximal`) && bone(`${name}${f}Proximal`), knuckle = finger('Middle') || finger('Index');
    const way = (knuckle ? knuckle.clone().sub(wrist) : wrist.clone().sub(bone(`${name}LowerArm`))).normalize(), reach = knuckle ? knuckle.distanceTo(wrist) : 0.08 * unit;
    const thumb = finger('Index') && finger('Little') ? finger('Index').sub(finger('Little')) : V(0, 0, 1); // the side of the thumb
    thumb.addScaledVector(way, -thumb.dot(way)).normalize();
    const palm = way.clone().cross(thumb).multiplyScalar(side), at = wrist.clone().addScaledVector(way, reach * 0.85), v = V(0, 0, 0), list = body[spot];
    let thick = 0.012 * unit; // from the bone to the skin of the palm
    const near = []; for (let i = 0; i < list.length; i += 3) { v.fromArray(list, i).sub(at); if (Math.abs(v.dot(way)) < reach * 0.4 && Math.abs(v.dot(thumb)) < reach * 0.3) near.push(v.dot(palm)); }
    if (near.length) thick = Math.max(0.2 * thick, middle(near, 0.9));
    if (long) {
      size(Math.min(0.65 * tall, Math.max(0.2 * tall, model.longest)));
      const tip = V(0, 0, 0).setComponent(long.axis, long.sign * (o.turnGrip ? -1 : 1)), flat = V(0, 0, 0).setComponent(long.flat, 1), aim = thumb.clone().multiplyScalar(0.92).addScaledVector(way, -0.39).normalize(); // forward and a little up when the arm hangs down
      const q = basis(tip, flat, aim, way.clone().multiplyScalar(0.92).addScaledVector(thumb, 0.39).normalize());
      put(avatar, o, spot, at.addScaledVector(palm, thick + 0.008 * unit).addScaledVector(aim, long.grip / model.longest * o.size), q);
    } else {
      size(0.17 * unit);
      const q = basis(V(0, 1, 0), V(0, 0, 1), way.clone().negate(), thumb), tips = middle(list.filter((_, i) => i % 3 === 0).map((_, i) => v.fromArray(list, i * 3).sub(wrist).dot(way)), 0.99) ?? reach * 2; // hangs just below the fingers of a lowered arm
      put(avatar, o, spot, wrist.clone().addScaledVector(way, tips + half.y * o.size * (o.item === 'halo' ? 1 : 0.9)), q);
    }
  }
  if (spot === 'beside' || spot === 'around') {
    const ground = has(avatar, 'root', 'hips'), pet = !flies, near = arm + 0.17 * unit; // the hands hang there
    size(o.item === 'butterfly' ? 0.2 * unit : spot === 'around' ? 0.26 * unit : pet ? 0.42 * unit : 0.3 * unit);
    const wide = Math.max(half.x, half.z) * o.size, floor = Math.max(0, body.all.min.y);
    const y = o.item === 'cat' || spot === 'beside' && !flies ? floor + half.y * o.size : floor + tall * 0.68;
    if (spot === 'beside') { put(avatar, o, ground, V(-(near + wide + 0.06 * unit), y, 0.08 * unit)); motion = flies ? 'float' : 'alive'; }
    else { put(avatar, o, ground, V(-0.87, 0, 0.5).multiplyScalar(near + wide + 0.12 * unit).setY(y)); faceAlong(o); motion = 'orbit'; }
  }
  if (motion === 'alive' && (o.own && model.own)) motion = 'still'; // it has a life of its own
  const was = o.motion;
  if (!/^(spin|swing|pulse)$/.test(was) || motion === 'orbit') Object.assign(o, { motion }, motion === was ? {} : { amount: motion === 'orbit' ? 0.3 : 0.4, seconds: { orbit: 9, alive: 7, flap: 1.5 }[motion] ?? 4 }, { beat: undefined });
  if (o.wings === 'split' && motion !== 'flap') o.wings = 'one';
  Object.assign(o, { spot, spotAt: [o.x, o.y, o.z] });
}
// The turn that brings two directions of the object to two directions of the avatar.
function basis(a, b, toA, toB) {
  const make = (x, y) => { const z = x.clone().cross(y).normalize(); return new THREE.Matrix4().makeBasis(x, z.clone().cross(x), z); };
  return new THREE.Quaternion().setFromRotationMatrix(make(toA, toB).multiply(make(a, b).invert()));
}

/* ---------- walking around ---------- */
const faceAlong = o => { o.q = turned(0, Math.atan2(o.x, o.z) + (o.way === -1 ? -1 : 1) * Math.PI / 2, 0).toArray(); };
export function startOrbit(app, o) { // a circle needs some distance, and a middle that does not sway
  if (o.bone === 'root' && Math.hypot(o.x, o.z) > 0.2 * measure(app.state.avatar).unit) { faceAlong(o); Object.assign(o, { amount: 0.3, seconds: 9 }); } else { const { size } = o; putOn(app, o, 'around'); o.size = size; }
}
export function orbitControls(app, o, redraw) {
  const far = () => Math.hypot(o.x, o.z) || 0.01;
  return [slider('Distance', far(), [0.2, 2.5, 0.05], cm, v => { const k = v / far(); if (far() < 0.02) o.z = v; else { o.x *= k; o.z *= k; } }), slider('Height', o.y, [0, 2.5, 0.01], cm, v => { o.y = v; }), slider('Ups and downs', o.amount, [0, 1, 0.05], percent, v => { o.amount = v; }),
    slider('One round takes', o.seconds, [2, 24, 0.5], secs, v => { o.seconds = v; }), toggle('Go the other way round', o.way === -1, v => { o.way = v ? -1 : 1; faceAlong(o); queueMicrotask(redraw); }), el('p', { className: 'hint', textContent: 'The handles stay where a round begins.' })];
}

/* ---------- the Objects tab ---------- */
function drawTab(app, box) {
  const { state } = app, { avatar, doc } = state, o = doc.objects.find(x => x.id === state.openObject), edit = box.querySelector('.part.open .edit');
  if (avatar && !avatar.world) box.querySelector('h2 ~ button').after(el('p', { className: 'small', textContent: 'No file? Try one of these' }), chips('', ITEMS, kind => app.addObject(makeItem(kind), x => {
    Object.assign(x, { item: kind, name: ITEMS[kind] }); putOn(app, x, FIRST[kind]); app.setCam('front');
  }), { columns: 3 }));
  if (!o || !edit) return;
  const same = o.spotAt && ['x', 'y', 'z'].every((k, i) => Math.abs(o[k] - o.spotAt[i]) < 0.002) ? o.spot : '';
  const list = [el('p', { className: 'small', textContent: 'Put it' }), chips(same, SPOTS, spot => app.act(() => { putOn(app, o, spot); app.setCam(spot === 'back' ? 'back' : 'front'); }, () => app.draw('objects')), { columns: 3 })];
  if (/Hand$/.test(same) && handleOf(state.models.get(o.id))) list.push(button('Hold the other end', () => app.act(() => { o.turnGrip = !o.turnGrip; const { size } = o; putOn(app, o, same); o.size = size; }, () => app.draw('objects'))));
  edit.prepend(...list);
}
export const companions = { id: 'companions', draw: { objects: drawTab } };
