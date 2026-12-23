// "Collision and shadow": which parts players can bump into, and whether the object casts a shadow.
// doc.switches: { solid, shadow: true, false or null (as the file says), parts: { part: true or false } }
// MEs reads extras.mes_collision on nodes with a shape, then on the scene; mes_cast_shadow only on the scene.
import * as THREE from 'three';
import { partOf, primData } from './plan.js';
import { piecesOf, restPose } from './geometry.js';
import { parentsOf } from './rig.js';
import { button, el, group, toggle } from './ui.js';

const settings = doc => ({ solid: null, shadow: null, ...doc.switches, parts: { ...doc.switches?.parts } });
const sceneOf = json => json.scenes?.[json.scene ?? 0];
// What the visitor chose for a part; undefined leaves it as the file has it.
export const chosen = (doc, part) => { const s = settings(doc); return s.parts[part] ?? s.solid ?? undefined; };
const inFile = (json, node) => node?.extras?.mes_collision ?? sceneOf(json)?.extras?.mes_collision;
export const castsShadow = (json, doc) => (doc && settings(doc).shadow) ?? sceneOf(json)?.extras?.mes_cast_shadow ?? true;

// The part that a material of the written file belongs to. Selections get materials of their own, "Name (piece s3)".
export function partOfMaterial(json, i, defs) {
  const name = json.materials?.[i]?.name ?? '', known = n => defs.some(d => d.name === n);
  if (i < defs.length && (!name || name === defs[i].name || defs[i].name.startsWith(`${name} (`))) return defs[i].name; // names that were missing or there twice
  const short = name.replace(/ \((piece|paint|sticker) s\d+\)$/, '');
  return known(name) ? name : known(short) ? short : undefined;
}

/* ---------- on screen ---------- */
let tint = false, group3d = [], list = null, told = '', seen = '', picked = null;
const BLUE = '#8fcdf5', ORANGE = '#f0b35a'; // the page's own accent and warning colours
const paints = [ORANGE, BLUE].map(color => new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.8, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, toneMapped: false }));

const solidPrim = (app, m, p) => {
  const { avatar, doc } = app.state;
  avatar.nodeOf ??= new Map(avatar.json.nodes.flatMap((n, i) => n.mesh === undefined ? [] : [[n.mesh, i]]));
  return chosen(doc, partOf(avatar, m, p)) ?? inFile(avatar.json, avatar.json.nodes[avatar.nodeOf.get(m)]) ?? true;
};
// true, false, or null when some of its shapes are solid and some are not
function solidPart(app, key) {
  const all = new Set(app.state.avatar.entries.filter(e => e.part === key).map(e => solidPrim(app, e.m, e.p)));
  return all.size > 1 ? null : all.has(true);
}
function clearTint() { for (const m of group3d) m.removeFromParent(); group3d = []; }
function showTint(app) {
  clearTint();
  if (!tint) return;
  for (const meshes of app.state.live.targets?.values() ?? []) for (const { mesh, m, p } of meshes) {
    const paint = paints[+solidPrim(app, m, p)], c = mesh.isSkinnedMesh ? new THREE.SkinnedMesh(mesh.geometry, paint) : new THREE.Mesh(mesh.geometry, paint);
    if (mesh.isSkinnedMesh) c.bind(mesh.skeleton, mesh.bindMatrix);
    c.position.copy(mesh.position); c.quaternion.copy(mesh.quaternion); c.scale.copy(mesh.scale);
    if (mesh.morphTargetInfluences) { c.morphTargetInfluences = mesh.morphTargetInfluences; c.morphTargetDictionary = mesh.morphTargetDictionary; }
    c.frustumCulled = false; c.renderOrder = 40; c.userData.mark = true;
    mesh.parent.add(c); group3d.push(c);
  }
}

// Plants by their name, or by their build: many small cut-out cards. And things that are small as a whole.
const PLANT = /plant|lea(f|ves)|foliage|flower|petal|blossom|fern|bush|shrub|ivy|frond|palm|bamboo|twig|weed|(^|[^a-z])(vines?|reeds?)([^a-z]|$)/i, GROUND = /grass|moss|lawn|hedge|turf/i;
const HARD = /pot(s|[^a-z]|$)|planter|vase|trunk|bark|wood|soil|ground|floor|wall|roof|tile|paper|glass|window|fence|rail|net(s|[^a-z]|$)|grid|grate|cage/i;
async function softParts(app) {
  const { avatar } = app.state, whole = avatar.box.getSize(new THREE.Vector3()), longest = Math.max(whole.x, whole.y, whole.z), out = [], v = new THREE.Vector3(), s = new THREE.Vector3();
  for (const { key } of avatar.parts) {
    const entries = avatar.entries.filter(e => e.part === key), def = avatar.defs[entries[0].material], box = new THREE.Box3(), pieces = [];
    const cutout = (def?.alphaMode ?? 'OPAQUE') !== 'OPAQUE' && !!def.pbrMetallicRoughness?.baseColorTexture, name = PLANT.test(key), maybe = GROUND.test(key) || cutout;
    if (name && !HARD.test(key)) { out.push(key); continue; }
    for (const { m, p } of entries) {
      const data = primData(avatar, m, p), { at } = restPose(avatar, m, data), own = maybe && !HARD.test(key) && piecesOf(data), boxes = new Map();
      for (const i of data.index) {
        box.expandByPoint(v.fromArray(at, i * 3));
        if (own) (boxes.get(own[i]) ?? boxes.set(own[i], new THREE.Box3()).get(own[i])).expandByPoint(v);
      }
      for (const b of boxes.values()) { b.getSize(s); pieces.push(Math.max(s.x, s.y, s.z)); }
      await app.breath();
    }
    box.getSize(s);
    const small = Math.max(s.x, s.y, s.z), cards = pieces.length >= 12 && pieces.sort((a, b) => a - b)[pieces.length >> 1] < 1.5;
    if (cards || small < 0.25 && small < longest / 2) out.push(key);
  }
  return out;
}

function draw(app, box) {
  const { avatar, doc } = app.state;
  if (!avatar?.world) return;
  const { parts } = avatar, states = new Map(parts.map(p => [p.key, solidPart(app, p.key)])), change = f => app.act(() => { doc.switches = settings(doc); f(doc.switches); }, () => app.draw('place'));
  const now = settings(doc), any = now.solid ?? [...states.values()].some(x => x !== false), count = [...states.values()].filter(x => x !== false).length;
  const silent = now.solid === null && !Object.keys(now.parts).length && inFile(avatar.json) === undefined && !avatar.json.nodes.some(n => n.extras?.mes_collision !== undefined);

  const card = el('div', { className: 'card', id: 'solidCard' },
    toggle('Players can bump into it and stand on it', any, v => { told = ''; change(s => { s.solid = v; s.parts = {}; }); }, true),
    el('p', { className: 'hint', textContent: silent ? 'The file does not say it yet, so MEs decides. This switch sets every part the same.' : `${count} of ${parts.length} ${parts.length === 1 ? 'part is' : 'parts are'} solid. This switch sets every part the same.` }),
    toggle('Show what is solid', tint, v => { tint = v; showTint(app); app.draw('place'); }),
    tint && el('p', { className: 'hint', textContent: 'Blue is solid. Orange lets players through.' }),
    button('Plants and small things let players through', async () => {
      app.say('Looking for plants and small things…'); await app.breath();
      const soft = await softParts(app), names = soft.map(k => parts.find(p => p.key === k).label);
      app.say('');
      if (app.state.avatar !== avatar) return;
      told = soft.length ? `Players now walk through: ${names.slice(0, 4).join(', ')}${names.length > 4 ? ` and ${names.length - 4} more` : ''}.` : 'No plants or small things found. You can still switch single parts.';
      change(s => { for (const k of soft) s.parts[k] = false; });
    }),
    told && el('p', { className: 'hint', textContent: told }));

  list = group('Part by part', el('p', { className: 'hint', textContent: 'Tap a part in 3D to find it here.' }), ...parts.map(p => {
    const row = toggle('', states.get(p.key) !== false, v => { told = ''; if (!tint) app.state.live.mark(p.key); change(s => { s.parts[p.key] = v; }); });
    const picture = el('canvas', { width: 72, height: 72 });
    if (p.swatch) picture.getContext('2d').drawImage(p.swatch, 0, 0); // drawn by the Look tab
    row.append(picture, el('b', { textContent: p.label }), el('em', { textContent: { true: 'Solid', false: 'Walk through', null: 'Some of it' }[states.get(p.key)] }));
    const part = el('div', { className: `part${picked === p.key ? ' open' : ''}` }, row);
    part.dataset.solid = p.key;
    return part;
  }));
  card.append(el('p', { className: 'hint', textContent: 'In one game test players still walked on very dense, low flowers with this off. The reason is not known yet.' }), list);

  box.append(el('p', { className: 'small', textContent: 'Collision and shadow' }), card,
    el('div', { className: 'card', id: 'shadowCard' }, toggle('Casts a shadow', castsShadow(avatar.json, doc), v => change(s => { s.shadow = v; }), true),
      el('p', { className: 'hint', textContent: 'MEs has one shadow switch for the whole object, not one per part.' })));
}

/* ---------- in the file ---------- */
// The editor's parts are materials, but MEs switches whole nodes, so a shape with solid and soft parts becomes two.
export function writeSwitches(json, s, part) {
  json.scenes ??= [{ nodes: (kids => json.nodes.map((_, i) => i).filter(i => !kids.has(i)))(new Set(json.nodes.flatMap(n => n.children ?? []))) }];
  const scene = sceneOf(json), flags = { ...s.shadow !== null && { mes_cast_shadow: s.shadow }, ...s.solid !== null && { mes_collision: s.solid } };
  if (Object.keys(flags).length) scene.extras = { ...scene.extras, ...flags };
  const parents = parentsOf(json), users = json.nodes.map(n => n.mesh), full = json.meshes.map(m => m.primitives), made = new Map(), { animations = [] } = json, last = json.nodes.length;
  const flag = (node, v) => { if (v !== undefined) node.extras = { ...node.extras, mes_collision: v }; };
  const meshOf = (m, prims) => { // equal halves of a shape that stands in several places stay shared
    const key = `${m}|${prims.map(p => full[m].indexOf(p))}`;
    return made.get(key) ?? made.set(key, json.meshes.push({ ...json.meshes[m], primitives: prims }) - 1).get(key);
  };
  for (let i = 0; i < last; i++) {
    const node = json.nodes[i], m = node.mesh;
    if (m === undefined) continue;
    const was = node.extras?.mes_collision, sorted = new Map();
    let mine = false;
    for (const p of full[m]) {
      const key = part(p.material), want = key === undefined ? s.solid === false || /^Particle_/.test(node.name) ? false : undefined : s.parts[key] ?? s.solid ?? undefined;
      if (want !== undefined) mine = true;
      const v = want ?? was;
      (sorted.get(v) ?? sorted.set(v, []).get(v)).push(p);
    }
    const on = c => c.target.extensions?.KHR_animation_pointer?.pointer ?? '';
    if (mine) for (const a of animations) a.channels = a.channels.filter(c => on(c) !== `/nodes/${i}/extras/mes_collision`); // the switch wins over an old key
    const [[first, prims], ...rest] = sorted;
    if (!rest.length) { flag(node, first); continue; }
    const say = v => v ?? inFile(json) ?? true; // halves say it themselves, in case one takes after its parent
    flag(node, say(first));
    if (users.filter(x => x === m).length > 1) node.mesh = meshOf(m, prims); else json.meshes[m] = { ...json.meshes[m], primitives: prims };
    for (const [v, some] of rest) {
      const skinned = node.skin !== undefined, copy = { name: `${node.name ?? 'Shape'} (${say(v) ? 'solid' : 'walk through'})`, mesh: meshOf(m, some), ...node.weights && { weights: [...node.weights] } };
      flag(copy, say(v));
      if (skinned) { // a skinned shape follows its bones, not its parent, so it stands beside the first half
        copy.skin = node.skin;
        for (const k of ['translation', 'rotation', 'scale', 'matrix']) if (node[k]) copy[k] = node[k];
        if (node.extensions?.KHR_node_visibility) copy.extensions = { KHR_node_visibility: { ...node.extensions.KHR_node_visibility } };
      }
      const at = json.nodes.push(copy) - 1;
      if (!skinned) (node.children ??= []).push(at); // moves, turns and hides with the first half
      else if (parents[i] !== undefined) json.nodes[parents[i]].children.push(at);
      else for (const x of json.scenes) if (x.nodes?.includes(i)) x.nodes.push(at);
      for (const a of animations) for (const c of [...a.channels]) {
        const pointer = on(c), start = `/nodes/${i}/`;
        if (c.target.path === 'weights' && c.target.node === i) a.channels.push({ ...c, target: { ...c.target, node: at } });
        else if (pointer.startsWith(`${start}weights`) || skinned && pointer.startsWith(`${start}extensions/KHR_node_visibility`)) a.channels.push({ ...c, target: { ...c.target, extensions: { KHR_animation_pointer: { pointer: pointer.replace(start, `/nodes/${at}/`) } } } });
      }
    }
  }
  if (json.animations) { json.animations = animations.filter(a => a.channels.length); if (!json.animations.length) delete json.animations; }
}

export const switches = {
  id: 'switches',
  blank: () => ({ solid: null, shadow: null, parts: {} }),
  draw: { place: draw },
  opened() { clearTint(); told = ''; picked = null; },
  closed: clearTint,
  sync(app) {
    if (!app.state.avatar.world) return;
    showTint(app);
    const now = JSON.stringify(app.state.doc.switches);
    if (now !== seen) { seen = now; app.draw('check'); } // the check counts solid triangles
  },
  frame(app) { const on = app.state.tab === 'place' && !app.state.clock; for (const m of group3d) m.visible = on; },
  tap(app, e, ray) { // only while the visitor has the list open
    const { avatar, live, tab } = app.state;
    if (tab !== 'place' || !avatar.world || !list?.isConnected || !list.open) return false;
    live.freeze();
    const hit = live.hit(ray.ray);
    if (!hit) return false;
    picked = partOf(avatar, hit.m, hit.p);
    for (const row of list.querySelectorAll('[data-solid]')) row.classList.toggle('open', row.dataset.solid === picked);
    list.querySelector('.part.open')?.scrollIntoView({ block: 'nearest' });
    live.mark(picked);
    return true;
  },
  finish(g, app) {
    const { avatar, doc } = app.state, s = settings(doc);
    if (!avatar.world || s.solid === null && s.shadow === null && !Object.keys(s.parts).length) return false;
    writeSwitches(g.json, s, i => partOfMaterial(g.json, i, avatar.defs));
    return true;
  },
};
