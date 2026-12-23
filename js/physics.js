// Sliders for everything that swings: hair, chest, skirt and so on. Each is a change from the maker's own value.
// The screen and the file both use `tune`, on top of "Softer hair", so they always agree.
import * as THREE from 'three';
import { hairOf, soften } from './hair.js';
import { humanBones, isUnder, isVrm0, parentsOf } from './rig.js';
import { button, chips, el, slider, toggle } from './ui.js';

const KINDS = { hair: 'Hair', chest: 'Chest', skirt: 'Skirt and coat', ears: 'Ears', tail: 'Tail', ribbons: 'Sleeves and ribbons', other: 'Other' };

/* ---------- what a chain is ---------- */
// Tested in this order on the words of a bone's name: "J_Sec_L_CoatSkirtBack_01" is sec, coat, skirt, back.
const WORDS = [
  ['other', /^(ear-?rings?|piercings?|halo|hats?|horns?|antennae?|glasses|butt|ass|oshiri|belly|thigh)$|帽子|イヤリング|ピアス|角|お尻/],
  ['ribbons', /^(ribb?ons?|bows?|bowties?|ties?|neckties?|scarf|scarves|muffler|strings?|laces?|straps?|belts?|himo|sleeves?|sode|cuffs?|upperarm|lowerarm|forearm)|(ribbon|sleeve|sode|necktie|scarf)$|リボン|袖|ひも|紐|ネクタイ|マフラー|帯|ベルト/],
  ['ears', /^(ears?|mimi)$|(cat|fox|dog|wolf|bunny|rabbit|usa|neko|inu|kitsune|kemo|animal)(ears?|mimi)|耳|ミミ/],
  ['hair', /^(hairs?|bangs?|ahoge|braids?|fringe|sidelocks?|kami)|hair|(pony|twin|side|pig)_?tails?|gami$|髪|毛|ヘア|アホ|もみあげ|ツインテ|ポニテ|ポニーテール|おさげ|三つ編み|前髪/],
  ['chest', /^(bust|breasts?|boobs?|oppai|mune|chichi|tits?|tit)|breast|胸|乳|おっぱい|バスト/],
  ['skirt', /^(skirts?|skert|sukato|coats?|dress|capes?|cloaks?|mantle|manto|hem|suso|aprons?|jackets?|robes?|outer|frills?|onepiece|kilt|tabard|poncho|pareo)|skirt|スカート|コート|ドレス|マント|裾|すそ|上着|エプロン|ケープ/],
  ['tail', /^(tails?|shippo|sippo)$|tail$|尻尾|しっぽ|シッポ|尾/],
];
function kindOfName(name = '') {
  const words = name.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/([A-Z])([A-Z][a-z])/g, '$1 $2').toLowerCase().replace(/\b(upper|lower|fore) arm/g, '$1arm').replace(/\b(pony|twin|side|pig) tail/g, '$1tail').replace(/\bear ring/g, 'earring').split(/[^\p{L}]+/u).filter(Boolean);
  return WORDS.find(([, test]) => words.some(w => test.test(w)))?.[0];
}
// Every chain of the file: { group, root, kind }. A 0.x group can hold several.
export function chainsOf(json) {
  const parents = parentsOf(json), bones = humanBones(json), human = new Map(Object.entries(bones).map(([k, i]) => [i, k])), old = isVrm0(json);
  const kindOf = (root, label) => {
    let i = root, found = kindOfName(json.nodes[root].name), last;
    for (; i !== undefined && !human.has(i); i = parents[i]) { found ??= kindOfName(json.nodes[i].name); last = i; }
    const headed = bones.head !== undefined && isUnder(parents, root, bones.head), place = human.get(i) ?? '';
    if (found === 'tail' && headed) return 'hair'; // "tails" on a head are hair
    if (found) return found;
    if (/Arm$|Hand$/.test(place)) return 'ribbons';
    return kindOfName(label) ?? (headed ? 'hair' : 'other');
  };
  const one = (group, root, label) => ({ group, root, kind: kindOf(root, label) });
  if (old) return (json.extensions.VRM.secondaryAnimation?.boneGroups ?? []).flatMap((g, i) => (g.bones ?? []).filter(b => json.nodes[b]).map(b => one(i, b, g.comment)));
  return (json.extensions?.VRMC_springBone?.springs ?? []).flatMap((s, i) => s.joints?.length ? [one(i, s.joints[0].node, s.name)] : []);
}
const chains = avatar => avatar.chains ??= chainsOf(avatar.json);

/* ---------- the numbers ---------- */
export const isSet = s => !!s && !!(s.off || s.bounce || s.drag || s.weight);
const toward = (from, to, t) => from + (to - from) * t;
// bounce, drag and weight run from -1 to 1. The far ends are still calm enough for every bone length.
export function tune(v, s) {
  if (!isSet(s)) return v;
  const { bounce = 0, drag = 0, weight = 0 } = s, { stiffness: a, drag: b, gravity: c } = v;
  return { stiffness: bounce > 0 ? a * 0.1 ** bounce : toward(a, Math.max(a, 4), -bounce),
    drag: drag > 0 ? toward(b, Math.max(b, 0.95), drag) : toward(b, Math.min(b, 0.05), -drag),
    gravity: weight > 0 ? toward(c, Math.max(c, 1.5), weight) : c * (1 + weight),
    down: weight > 0 && !(c > 0) }; // it had no weight, so its direction may be anything
}
// What the maker wrote, one entry for every joint of a chain.
function made(json, c) {
  if (isVrm0(json)) { const g = json.extensions.VRM.secondaryAnimation.boneGroups[c.group]; return [{ stiffness: g.stiffiness ?? 1, drag: g.dragForce ?? 0.4, gravity: g.gravityPower ?? 0 }]; }
  return json.extensions.VRMC_springBone.springs[c.group].joints.map(j => ({ stiffness: j.stiffness ?? 1, drag: j.dragForce ?? 0.5, gravity: j.gravityPower ?? 0 }));
}

/* ---------- on screen ---------- */
// Pairs the joints on screen with the chains of the file. A bone can be in several chains, always in the same order.
function opened({ state: { avatar } }) {
  const manager = avatar.vrm.springBoneManager;
  if (!manager) return;
  const { json, nodes } = avatar, waiting = new Map();
  for (const j of manager.joints) (waiting.get(j.bone) ?? waiting.set(j.bone, []).get(j.bone)).push(j);
  avatar.swings = chains(avatar).map(c => {
    const values = made(json, c), list = [], take = (bone, v) => { const joint = waiting.get(bone)?.shift(); if (joint) list.push({ joint, v, dir: joint.settings.gravityDir.clone() }); };
    if (isVrm0(json)) nodes[c.root].traverse(o => take(o, values[0]));
    else json.extensions.VRMC_springBone.springs[c.group].joints.slice(0, -1).forEach((j, i) => take(nodes[j.node], values[i]));
    return { ...c, list };
  });
}
function sync({ state: { avatar, doc } }) {
  const key = JSON.stringify([doc.physics, doc.hair]);
  if (!avatar.swings || avatar.swingsShown === key) return;
  avatar.swingsShown = key;
  const manager = avatar.vrm.springBoneManager, hair = new Set(hairOf(avatar).list.map(c => `${c.group}/${c.root}`)), back = [];
  for (const c of avatar.swings) {
    const s = doc.physics?.[c.kind], soft = hair.has(`${c.group}/${c.root}`) ? doc.hair?.soft ?? 0 : 0;
    for (const { joint, v, dir } of c.list) {
      const n = tune(soft ? soften(v, soft) : v, s), there = manager.joints.has(joint);
      Object.assign(joint.settings, { stiffness: n.stiffness, dragForce: n.drag, gravityPower: n.gravity });
      if (n.down) joint.settings.gravityDir.set(0, -1, 0); else joint.settings.gravityDir.copy(dir);
      if (s?.off && there) { joint.reset(); manager.deleteJoint(joint); }
      if (!s?.off && !there) { manager.addJoint(joint); back.push(joint); }
    }
  }
  for (const joint of manager.joints) if (joint.center) joint.center = joint.center; // see hair.js
  for (const joint of back) joint.reset();
}

/* ---------- in the file ---------- */
// Runs after "Softer hair", so it starts from the values that are in the file by then.
export function writePhysics(json, avatar, set) {
  if (!Object.values(set ?? {}).some(isSet)) return;
  const kinds = new Map(chains(avatar).map(c => [c.root, c.kind]));
  if (isVrm0(json)) {
    const sec = json.extensions.VRM.secondaryAnimation;
    sec.boneGroups = (sec.boneGroups ?? []).flatMap(g => {
      const parts = new Map(); // roots with their own sliders need a group of their own
      for (const b of g.bones ?? []) { const kind = isSet(set[kinds.get(b)]) ? kinds.get(b) : ''; parts.set(kind, [...parts.get(kind) ?? [], b]); }
      if (!parts.size) return [g];
      return [...parts].filter(([kind]) => !set[kind]?.off).map(([kind, bones]) => {
        const n = tune({ stiffness: g.stiffiness ?? 1, drag: g.dragForce ?? 0.4, gravity: g.gravityPower ?? 0 }, set[kind]), out = { ...structuredClone(g), bones };
        return kind ? { ...out, stiffiness: n.stiffness, dragForce: n.drag, gravityPower: n.gravity, ...n.down && { gravityDir: { x: 0, y: -1, z: 0 } } } : out;
      });
    });
    return;
  }
  const ext = json.extensions.VRMC_springBone, of = s => set[kinds.get(s.joints?.[0]?.node)];
  ext.springs = ext.springs.filter(s => !of(s)?.off);
  for (const s of ext.springs) if (isSet(of(s))) for (const j of s.joints) {
    const n = tune({ stiffness: j.stiffness ?? 1, drag: j.dragForce ?? 0.5, gravity: j.gravityPower ?? 0 }, of(s));
    Object.assign(j, { stiffness: n.stiffness, dragForce: n.drag, gravityPower: n.gravity }, n.down && { gravityDir: [0, -1, 0] });
  }
  if (!ext.springs.length) delete ext.springs;
}

/* ---------- moving the avatar, only on screen ---------- */
const MOVES = { shake: ['Shake', 4], jump: ['Jump', 4.8], turn: ['Turn', 5], walk: ['Walk', 7] };
const smooth = x => { x = Math.min(1, Math.max(0, x)); return x * x * (3 - 2 * x); };
let run = null;
// main.js calls this before the springs while state.shake is set. state.move says which movement.
export function moveBody({ state }, delta) {
  const { avatar: a } = state, { scene, humanoid, springBoneManager } = a.vrm, kind = MOVES[state.move] ? state.move : 'shake';
  if (run?.at !== state.shake || run.a !== a || run.kind !== kind) { if (run?.a === a) stand(run); run = { at: state.shake, a, kind, s: 0, limbs: [] }; }
  a.turn ??= scene.rotation.y;
  const s = run.s += delta, long = MOVES[kind][1];
  let x = 0, y = 0, turn = 0;
  if (kind === 'shake') { const wave = Math.sin(s * 5) * Math.min(1, long - s); x = wave * 0.18; turn = wave * 0.5; } // side to side and around
  if (kind === 'jump') { const u = s % 1.2 / 0.62; if (u < 1) y = 1.2 * u * (1 - u); }
  if (kind === 'turn') turn = 2 * Math.PI * (smooth(s / 1.1) - smooth((s - 2.4) / 1.1));
  if (kind === 'walk') {
    const strength = Math.min(1, s / 0.6, (long - s) / 0.6), step = s * 2 * Math.PI * 0.95, front = a.old ? 1 : -1;
    y = -0.02 * strength * (0.5 - 0.5 * Math.cos(step * 2)); turn = 0.06 * strength * Math.sin(step);
    const bend = (bone, angle) => {
      const n = humanoid.getNormalizedBoneNode(bone);
      if (!n) return;
      let l = run.limbs.find(l => l.n === n);
      if (!l) run.limbs.push(l = { n, q: n.quaternion.clone() });
      n.quaternion.setFromAxisAngle(new THREE.Vector3(1, 0, 0), front * angle * strength).multiply(l.q);
    };
    for (const [side, w] of [['left', Math.sin(step)], ['right', -Math.sin(step)]]) { bend(`${side}UpperLeg`, 0.45 * w); bend(`${side}LowerLeg`, -0.35 * (1 - w)); bend(`${side}UpperArm`, -0.35 * w); }
    // It walks on the spot: the free ends of the chains fall back instead. Chains tied to the body's own space do not notice, as in the game.
    if (delta > 0) for (const j of springBoneManager?.joints ?? []) if (!j.center) for (const tail of [j._currentTail, j._prevTail]) tail.z -= 1.6 * strength * delta;
  }
  scene.position.set(x, y, 0); scene.rotation.y = a.turn + turn;
  if (s >= long) { stand(run); run = null; state.shake = 0; state.move = null; }
}
function stand({ a, limbs }) {
  a.vrm.scene.position.set(0, 0, 0); a.vrm.scene.rotation.y = a.turn;
  for (const { n, q } of limbs) n.quaternion.copy(q);
}

/* ---------- controls ---------- */
let open = '', last = 'shake';
const change = v => v ? `${v > 0 ? '+' : ''}${Math.round(v * 100)}%` : 'As made';
const mean = list => list.reduce((a, b) => a + b, 0) / list.length;
// What a loose, natural chest uses. Tested in the game.
const LOOSE = { stiffness: 0.3, drag: 0.15, gravity: 0.1 };
const barely = v => v.stiffness > 1.2 || v.drag > 0.85;
function loosen(v) {
  return { bounce: v.stiffness > LOOSE.stiffness ? Math.min(1, Math.log10(v.stiffness / LOOSE.stiffness)) : 0,
    drag: v.drag > LOOSE.drag ? -(v.drag - LOOSE.drag) / (v.drag - 0.05) : 0,
    weight: v.gravity < LOOSE.gravity ? (LOOSE.gravity - v.gravity) / (1.5 - v.gravity) : 0 };
}
function draw(app, box) {
  const { state } = app, { avatar, doc } = state;
  if (!avatar || avatar.world) return;
  const has = Object.keys(KINDS).filter(k => chains(avatar).some(c => c.kind === k)), again = () => app.draw('extras');
  if (!has.length) return;
  if (!has.includes(open)) open = has[0];
  const set = doc.physics ??= {}, s = set[open] ?? {}, edit = more => { set[open] = { ...set[open], ...more }; if (!isSet(set[open])) delete set[open]; };
  const go = kind => { last = state.move = kind; state.shake = performance.now(); };
  const own = chains(avatar).filter(c => c.kind === open).flatMap(c => made(avatar.json, c)), v = { stiffness: mean(own.map(x => x.stiffness)), drag: mean(own.map(x => x.drag)), gravity: mean(own.map(x => x.gravity)) };
  // Moving a slider also moves the avatar, so that the change is seen at once.
  const knob = (label, key, low = -1) => slider(label, Math.max(low, s[key] ?? 0), [low, 1, 0.01], change, x => { edit({ [key]: x }); if (!state.shake) go(last); });
  box.append(el('p', { className: 'small', textContent: 'How things swing' }), el('p', { className: 'hint', textContent: 'Let the avatar move and drag the sliders. The middle is how the maker made it. These buttons only move it here, not in your file.' }),
    chips('', Object.fromEntries(Object.entries(MOVES).map(([k, [text]]) => [k, text])), kind => { go(kind); if (app.viewer.shot === 'face') app.setCam(open === 'hair' ? 'back' : 'front'); }));
  if (has.length > 1) box.append(chips(open, Object.fromEntries(has.map(k => [k, KINDS[k]])), k => { open = k; again(); }, { columns: Math.min(3, has.length) }));
  const card = el('div', { className: 'card' }, toggle(KINDS[open], !s.off, on => { edit({ off: !on }); queueMicrotask(again); }, true));
  if (s.off) card.append(el('p', { className: 'hint', textContent: 'Off. It stands still.' }));
  else {
    if (open === 'chest' && barely(tune(v, s))) card.append(el('p', { className: 'hint', textContent: 'The chest has physics, but it is too stiff to be seen.' }), button('Make the chest move', () => { app.act(() => { set.chest = loosen(v); }, again); go('jump'); }));
    card.append(knob('Bounce', 'bounce'), knob('Slows down', 'drag'), knob('Weight', 'weight', v.gravity > 0.005 ? -1 : 0));
    card.append(el('p', { className: 'hint', textContent: v.gravity > 0.005 ? 'More bounce is softer. More weight hangs down.' : 'More bounce is softer. It has no weight of its own, so it can only get heavier.' }));
  }
  card.append(button('Reset', () => app.act(() => { delete set[open]; }, again)));
  box.append(card);
}

export const physics = { id: 'physics', blank: () => ({}), draw: { extras: draw }, opened, sync, write: (kit, app) => { if (!app.state.avatar.world) writePhysics(kit.json, app.state.avatar, app.state.doc.physics); } };
