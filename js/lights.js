// "Lamp light": paints the light of lamps onto the walls, floors and ceilings of a world object.
// MEs ignores real lamps in a file. So the light is worked out here (lightmaths.js) and kept at every corner: the first number
// of an extra texture position says how bright it is, and a small strip from black to the lamp's colour turns that into a soft glow.
// doc.lights.painted holds the lamps of the last painting. The step below makes the file from it, always from the unpainted one.
import * as THREE from 'three';
import { GlbEditor } from './glb.js';
import { Stopped, makeBase } from './base.js';
import { nameMaterials } from './avatar.js';
import { parentsOf, restWorlds } from './rig.js';
import { asFloats, readPrim, restPose, writeShape } from './geometry.js';
import { primData } from './plan.js';
import { brightness, lightsOfPart, luminance, makeTree, paintShapes, rowsFor } from './lightmaths.js';
import { button, chips, choose, colour, el, group, slider, toggle, whole } from './ui.js';

const STEPS = { table: ['Table lamp', 0.05], wall: ['Wall lamp', 0.35], room: ['Room', 1], hall: ['Hall', 3] }, stepOf = power => Object.keys(STEPS).find(k => STEPS[k][1] === power), STRENGTH = 12, MOST = 24;
const linear = hex => { const c = new THREE.Color(hex).toArray(), top = Math.max(...c); return top > 0.01 ? c.map(v => v / top) : [1, 1, 1]; };
const blank = () => ({ lamps: [], detail: 'normal', parts: {}, painted: null }); // parts: only what the visitor switched
const settings = app => app.state.doc.lights ??= blank();
// What a painting depends on. Two equal ones give the same file.
const recipe = s => ({ lamps: s.lamps.map(({ part, at, colour, power, size, bulb }) => ({ part, at, colour, power, size, bulb })), detail: s.detail, parts: s.parts });
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/* ---------- which materials can take light ---------- */
const GLASS = ['KHR_materials_transmission', 'KHR_materials_volume'];
// Answers a list with { name, kind, colour, clear, both }. kind: '' can be painted, 'light' has painted light already,
// or why not: 'glass', 'plain' (always fully bright), 'glows'. `look(i)` answers { mean, holes, dark } of a picture.
function survey(json, look) {
  const names = structuredClone(json.materials ?? []).map(m => ({ name: m.name })), glowKeys = new Set();
  nameMaterials(names, true);
  for (const c of json.animations?.[0]?.channels ?? []) { const m = /^\/materials\/(\d+)\/(emissive|extensions\/KHR_materials_emissive)/.exec(c.target.extensions?.KHR_animation_pointer?.pointer ?? ''); if (m) glowKeys.add(+m[1]); }
  return (json.materials ?? []).map((m, i) => {
    const ext = m.extensions ?? {}, pbr = m.pbrMetallicRoughness ?? {}, base = pbr.baseColorFactor ?? [1, 1, 1, 1], picture = pbr.baseColorTexture && look(pbr.baseColorTexture.index);
    const glass = ext[GLASS[0]]?.transmissionFactor > 0.1 || m.alphaMode === 'BLEND' && ((base[3] ?? 1) < 0.95 || picture?.holes > 0.02);
    const glow = m.emissiveTexture && look(m.emissiveTexture.index), painted = !!m.extras?.painted_light || /^Light strip/.test(json.images?.[pictureIn(json, m.emissiveTexture?.index)]?.name ?? '');
    const glows = glowKeys.has(i) || (m.emissiveFactor ?? []).some(v => v > 0.001) && ext.KHR_materials_emissive_strength?.emissiveStrength !== 0 && !glow?.dark;
    return { name: names[i].name, colour: [0, 1, 2].map(k => base[k] * (picture?.mean[k] ?? 1)), clear: glass || m.alphaMode === 'MASK' && picture?.holes > 0.15, both: !!m.doubleSided,
      kind: glass ? 'glass' : ext.KHR_materials_unlit ? 'plain' : painted ? 'light' : glows ? 'glows' : '' };
  });
}
const pictureIn = (json, texture) => { const t = json.textures?.[texture]; return t && (t.extensions?.EXT_texture_webp?.source ?? t.extensions?.EXT_texture_avif?.source ?? t.source); };
// Middle colour of a picture, how much of it is see-through, and whether it is just black.
function glanceAt(image) {
  if (!image?.width) return null;
  const S = 64, c = el('canvas', { width: S, height: S }), g = c.getContext('2d', { willReadFrequently: true }), sum = [0, 0, 0, 0], to = v => (v / 255) ** 2.2;
  g.drawImage(image, 0, 0, S, S);
  const d = g.getImageData(0, 0, S, S).data;
  let holes = 0, top = 0;
  for (let i = 0; i < d.length; i += 4) { const a = d[i + 3] / 255; if (a < 0.5) holes++; for (let k = 0; k < 3; k++) { sum[k] += to(d[i + k]) * a; top = Math.max(top, d[i + k] * a); } sum[3] += a; }
  return { mean: sum[3] ? sum.slice(0, 3).map(v => v / sum[3]) : [1, 1, 1], holes: holes / S / S, dark: top < 6 };
}
async function pictures(g) { // looks at all pictures that colour or light a material
  const { json } = g, seen = new Map();
  for (const m of json.materials) for (const t of [m.pbrMetallicRoughness?.baseColorTexture, m.emissiveTexture]) {
    const image = json.images?.[pictureIn(json, t?.index)];
    if (!image || image.bufferView === undefined || seen.has(t.index)) continue;
    const v = json.bufferViews[image.bufferView], at = v.byteOffset ?? 0, url = URL.createObjectURL(new Blob([g.bin.subarray(at, at + v.byteLength)], { type: image.mimeType })), img = new Image();
    try { img.src = url; await img.decode(); seen.set(t.index, glanceAt(img)); } catch { seen.set(t.index, null); }
    URL.revokeObjectURL(url);
  }
  return i => seen.get(i);
}

/* ---------- making the painted file ---------- */
let job = null; // { stop } while it works
async function run(source, doc, app, wanted) {
  const want = doc.lights.painted, g = new GlbEditor(source), { json } = g, own = job ??= {};
  if (!own.asked) app.draw('place'); // shows the Stop button
  let last = performance.now(), told = -1;
  const channel = new MessageChannel(), rest = () => new Promise(ok => { channel.port1.onmessage = ok; channel.port2.postMessage(0); });
  const tick = part => { // a short pause now and then, so that the page stays alive
    const now = performance.now();
    if (now - last < 40) return;
    const percent = Math.round((part ?? 0.02) * 100);
    if (percent > told) app.say(`Painting the light: ${told = percent}%`);
    return rest().then(() => { last = performance.now(); if (own.stop || !wanted()) throw new Stopped(); });
  };
  try { return await paint(g, json, want, tick); } catch (e) {
    if (e instanceof Stopped && own.stop && !own.asked) { // the file below changed and it was painted again by itself: go on without the painting
      if (app.state.doc.lights) app.state.doc.lights.painted = null;
      setTimeout(() => { app.commit(); app.draw('place'); });
    }
    throw e;
  } finally { channel.port1.close(); if (job === own && !own.asked) { job = null; app.say(''); } }
}
async function paint(g, json, want, tick) {
  const kinds = survey(json, await pictures(g)), worlds = restWorlds(json), still = stillNodes(json), glowing = new Set(want.lamps.filter(l => l.part).map(l => l.part));
  const on = kinds.map(k => !glowing.has(k.name) && (k.kind === '' || k.kind === 'light') && (want.parts[k.name] ?? k.kind !== 'light'));
  await tick();
  // Every triangle in metres.
  const list = [], v = new THREE.Vector3(), solid = [], lampParts = new Map();
  for (const [ni, node] of json.nodes.entries()) if (node.mesh !== undefined && still.shown.has(ni)) for (const prim of json.meshes[node.mesh].primitives) {
    if ((prim.mode ?? 4) !== 4 || prim.attributes.POSITION === undefined) continue;
    const moves = node.skin !== undefined || still.moving.has(ni), k = kinds[prim.material], lamp = glowing.has(k?.name), take = on[prim.material] && !moves;
    if (!take && !lamp && (moves || k?.clear)) continue;
    const data = readPrim(g, prim), at = data.attrs.POSITION.a, world = new Float32Array(data.count * 3);
    for (let i = 0; i < data.count; i++) v.fromArray(at, i * 3).applyMatrix4(worlds[ni]).toArray(world, i * 3);
    const T = new Float32Array(data.index.length * 3);
    data.index.forEach((c, i) => { for (let q = 0; q < 3; q++) T[i * 3 + q] = world[c * 3 + q]; });
    if (lamp) lampParts.set(k.name, [...lampParts.get(k.name) ?? [], T]);
    else if (!moves && !k?.clear) solid.push(T);
    if (take) list.push(shapeOf(prim, data, world, worlds[ni], k.both));
    await tick();
  }
  const colours = [], lamps = [], numberOf = hex => { const i = colours.indexOf(hex); return i < 0 ? colours.push(hex) - 1 : i; };
  for (const l of want.lamps) {
    if (!l.part) lamps.push({ at: l.at, power: l.power, radius: l.size / 2, colour: numberOf(l.colour) });
    else for (const x of lightsOfPart(joined(lampParts.get(l.part) ?? []), l.power)) lamps.push({ ...x, colour: numberOf(l.colour) });
  }
  if (!lamps.length) return null;
  if (!list.length) throw new Error('Nothing can take light. Parts that move cannot be painted, and the others may be switched off under "What gets painted".');
  const box = new THREE.Box3();
  for (const s of list) for (let i = 0; i < s.count; i++) box.expandByPoint(v.fromArray(s.at, i * 3));
  const tree = makeTree(joined(solid));
  await tick();
  const counts = await paintShapes(list, lamps, colours.length, tree, want.detail, box.getSize(v).length() || 1, tick);

  // The strips, and which set of texture positions is free on every primitive of a material.
  const shapes = new Map(list.map(s => [s.prim, s])), { rows, find } = rowsFor(colours.map(linear)), order = colours.map(linear), prims = json.meshes.flatMap(m => m.primitives);
  for (const [mi, m] of json.materials.entries()) {
    const mine = prims.filter(p => p.material === mi);
    if (!on[mi] || !mine.some(p => shapes.has(p))) continue;
    if (kinds[mi].kind === 'light') delete m.emissiveTexture; // the old painting goes
    const used = new Set(setsOf(m)), set = [1, 2, 3].find(n => !used.has(n));
    if (set === undefined) continue;
    const tint = kinds[mi].colour.map((c, k) => c * (shapes.get(mine.find(p => shapes.has(p))).tint?.[k] ?? 1));
    m.emissiveTexture = { index: await strip(g, m.name ?? 'part', rows.map(c => c.map((x, k) => x * (0.12 + 0.88 * Math.min(1, tint[k]))))), texCoord: set };
    m.emissiveFactor = [1, 1, 1];
    if (m.extensions) { delete m.extensions.KHR_materials_emissive_strength; if (!Object.keys(m.extensions).length) delete m.extensions; }
    m.extras = { ...m.extras, painted_light: tint.map(c => +c.toFixed(4)) }; // dress.js needs to know that this glow is light
    for (const p of mine) {
      const s = shapes.get(p), n = s ? s.at.length / 3 : json.accessors[p.attributes.POSITION].count, uv = new Float32Array(n * 2);
      for (let i = 0; i < n; i++) {
        let sum = 0;
        const c = [0, 0, 0];
        if (s) for (let k = 0; k < order.length; k++) { const e = s.light[i * order.length + k]; sum += e; for (let q = 0; q < 3; q++) c[q] += e * order[k][q]; }
        uv[i * 2] = 0.002 + 0.996 * Math.min(1, brightness(sum) * (s?.shade?.[i] ?? 1));
        uv[i * 2 + 1] = rows.length > 1 && sum ? find(c.map(x => x / sum)) : 0.5;
      }
      if (s && (s.parents.length || s.loose)) { const { targets, ...shape } = writeShape(g, grown(s)); Object.assign(p, shape); if (targets) p.targets = targets; }
      p.attributes = { ...p.attributes };
      const spare = p.attributes.TEXCOORD_0 ??= g.accessor(new Float32Array(n * 2), 'VEC2'); // sets must be numbered without gaps
      for (let k = 1; k < set; k++) p.attributes[`TEXCOORD_${k}`] ??= spare;
      p.attributes[`TEXCOORD_${set}`] = g.accessor(uv, 'VEC2');
    }
    await tick(0.99);
  }
  // Glowing bulbs: one mesh, one material for every colour.
  const bulbs = new Map();
  for (const l of want.lamps) if (l.bulb && !l.part) (bulbs.get(l.colour) ?? bulbs.set(l.colour, []).get(l.colour)).push(l);
  for (const m of json.materials.filter((_, i) => glowing.has(kinds[i].name))) {
    const l = want.lamps.find(l => l.part === kinds[json.materials.indexOf(m)].name);
    if (l.bulb) { const old = { ...m }; for (const k in m) delete m[k]; Object.assign(m, glow(old.name, l.colour), old.doubleSided && { doubleSided: true }); g.uses('KHR_materials_emissive_strength'); }
  }
  if (bulbs.size) {
    const primitives = [];
    for (const [hex, list] of bulbs) {
      let name = 'Lamp glow';
      for (let n = 2; json.materials.some(m => m.name === name); n++) name = `Lamp glow ${n}`;
      const b = spheres(list);
      primitives.push({ attributes: { POSITION: g.accessor(b.at, 'VEC3'), NORMAL: g.accessor(b.normal, 'VEC3') }, indices: g.accessor(b.index, 'SCALAR'), material: json.materials.push(glow(name, hex)) - 1 });
    }
    g.uses('KHR_materials_emissive_strength');
    json.scenes[json.scene ?? 0].nodes.push(json.nodes.push({ name: 'Lamps', mesh: json.meshes.push({ name: 'Lamps', primitives }) - 1, extras: { mes_collision: false } }) - 1);
  }
  g.json.asset.extras = { ...g.json.asset.extras, painted_light: counts };
  g.dropUnused();
  return g.toBlob();
}
const joined = lists => { const out = new Float32Array(lists.reduce((n, a) => n + a.length, 0)); let at = 0; for (const a of lists) { out.set(a, at); at += a.length; } return out; };
const glow = (name, hex) => { const c = linear(hex); return { name, pbrMetallicRoughness: { baseColorFactor: [...c.map(v => 0.4 + 0.6 * v), 1], metallicFactor: 0, roughnessFactor: 0.4 }, emissiveFactor: c, extensions: { KHR_materials_emissive_strength: { emissiveStrength: STRENGTH } } }; };
function setsOf(x) { // the numbers of all texture positions a material reads
  return Object.entries(x).flatMap(([k, v]) => k === 'extras' || !v || typeof v !== 'object' ? [] : /Texture$/.test(k) ? [v.texCoord ?? 0, v.extensions?.KHR_texture_transform?.texCoord ?? 0] : setsOf(v));
}
// Which nodes are in the scene, and which of them move in the file's own animation.
function stillNodes(json) {
  const shown = new Set(), moving = new Set(), parents = parentsOf(json), walk = i => { shown.add(i); json.nodes[i].children?.forEach(walk); };
  (json.scenes?.[json.scene ?? 0]?.nodes ?? json.nodes.map((_, i) => i).filter(i => parents[i] === undefined)).forEach(walk);
  const start = new Set();
  for (const c of json.animations?.[0]?.channels ?? []) { const p = /^\/nodes\/(\d+)\//.exec(c.target.extensions?.KHR_animation_pointer?.pointer ?? ''); if (p) start.add(+p[1]); else if (c.target.node !== undefined) start.add(c.target.node); }
  const mark = i => { moving.add(i); json.nodes[i].children?.forEach(mark); };
  start.forEach(mark);
  return { shown, moving };
}
function shapeOf(prim, data, world, matrix, both) {
  const n = data.attrs.NORMAL && asFloats(data.attrs.NORMAL), s = { prim, data, both, parents: [] }, v = new THREE.Vector3(), a = new THREE.Vector3(), b = new THREE.Vector3();
  if (n) {
    const turn = new THREE.Matrix3().getNormalMatrix(matrix); // also right for mirrored and stretched things
    s.at = Array.from(world); s.index = Array.from(data.index); s.normal = [];
    for (let i = 0; i < data.count; i++) { v.fromArray(n, i * 3).applyMatrix3(turn).normalize(); s.normal.push(v.x, v.y, v.z); }
  } else { // no directions in the file means flat faces, so every triangle gets corners of its own
    const flip = matrix.determinant() < 0 ? -1 : 1;
    Object.assign(s, { loose: data.index, at: [], normal: [], index: Array.from(data.index, (_, i) => i) });
    for (let i = 0; i < data.index.length; i += 3) {
      const [p, q, r] = [0, 1, 2].map(k => new THREE.Vector3().fromArray(world, data.index[i + k] * 3));
      a.subVectors(q, p).cross(b.subVectors(r, p)).multiplyScalar(flip).normalize();
      for (const c of [p, q, r]) { s.at.push(c.x, c.y, c.z); s.normal.push(a.x, a.y, a.z); }
    }
  }
  s.count = s.at.length / 3;
  const c = data.attrs.COLOR_0;
  if (c) { // colours at the corners are part of the surface's colour
    const f = asFloats(c), at = i => (s.loose ? s.loose[i] : i) * c.n;
    s.tint = [0, 1, 2].map(k => { let sum = 0; for (let i = 0; i < s.count; i++) sum += f[at(i) + k]; return sum / s.count || 0; });
    const mean = 0.12 + 0.88 * luminance(s.tint);
    s.shade = Array.from({ length: s.count }, (_, i) => (0.12 + 0.88 * luminance([f[at(i)], f[at(i) + 1], f[at(i) + 2]])) / mean);
  }
  return s;
}
// The data of a shape with its new corners. Everything on a new corner lies halfway between its two parents.
function grown(s) {
  const extra = s.parents.length / 2, count = s.count + extra;
  const grow = (x, k) => {
    const a = new x.a.constructor(count * x.n), whole = !(a instanceof Float32Array);
    if (s.loose) s.loose.forEach((v, i) => { for (let c = 0; c < x.n; c++) a[i * x.n + c] = x.a[v * x.n + c]; }); else a.set(x.a);
    for (let i = 0; i < extra; i++) {
      const to = (s.count + i) * x.n, p = s.parents[i * 2] * x.n, q = s.parents[i * 2 + 1] * x.n;
      for (let c = 0; c < x.n; c++) { const m = (a[p + c] + a[q + c]) / 2; a[to + c] = whole ? Math.round(m) : m; }
      if (k === 'TANGENT') a[to + 3] = a[p + 3];
      if ((k === 'NORMAL' || k === 'TANGENT') && !whole) { const l = Math.hypot(a[to], a[to + 1], a[to + 2]); for (let c = 0; c < 3; c++) a[to + c] = l > 1e-6 ? a[to + c] / l : a[p + c]; }
    }
    return { ...x, a };
  };
  const all = (set, target) => Object.fromEntries(Object.entries(set).map(([k, x]) => [k, grow(x, target ? '' : k)]));
  return { attrs: all(s.data.attrs), targets: s.data.targets.map(t => all(t, true)), index: Uint32Array.from(s.index), count };
}
async function strip(g, name, rows) {
  const { json } = g, c = el('canvas', { width: 256, height: rows.length > 1 ? rows.length : 4 }), x = c.getContext('2d'), d = x.createImageData(c.width, c.height), srgb = v => 255 * (v < 0.0031308 ? v * 12.92 : 1.055 * Math.min(1, v) ** (1 / 2.4) - 0.055);
  for (let y = 0, i = 0; y < c.height; y++) for (let u = 0; u < 256; u++, i += 4) { for (let k = 0; k < 3; k++) d.data[i + k] = Math.round(srgb((rows[y] ?? rows[0])[k] * u / 255)); d.data[i + 3] = 255; }
  x.putImageData(d, 0, 0);
  const blob = await new Promise(ok => c.toBlob(ok, 'image/png')), view = g.view(new Uint8Array(await blob.arrayBuffer()));
  // No smaller copies of the picture: they would mix dark and bright.
  const sampler = (json.samplers ??= []).push({ magFilter: 9729, minFilter: 9729, wrapS: 33071, wrapT: 33071 }) - 1;
  return (json.textures ??= []).push({ sampler, source: (json.images ??= []).push({ bufferView: view, mimeType: 'image/png', name: `Light strip ${name}` }) - 1 }) - 1;
}
function spheres(list) {
  const ball = new THREE.SphereGeometry(1, 20, 12), p = ball.attributes.position.array, n = p.length, at = new Float32Array(n * list.length), normal = new Float32Array(n * list.length), index = [];
  list.forEach((l, k) => { for (let i = 0; i < n; i++) { at[k * n + i] = p[i] * l.size / 2 + l.at[i % 3]; normal[k * n + i] = ball.attributes.normal.array[i]; } for (const i of ball.index.array) index.push(i + k * n / 3); });
  ball.dispose();
  return { at, normal, index: at.length / 3 < 65535 ? Uint16Array.from(index) : Uint32Array.from(index) };
}

/* ---------- on the screen ---------- */
// Things that only help while placing lamps. Nothing of it is saved.
const eye = { project: null, kinds: [], open: null, placing: '', night: false, roof: 1, inside: false, marks: null, icons: new Map(), shown: '', cut: new THREE.Plane(new THREE.Vector3(0, -1, 0)) };
const HINTS = 6, usual = app => Math.min(1, Math.max(0.04, app.state.avatar.unit * 1.6 / 5)); // small objects get small lamps
const isPainted = s => !!s.painted, isFresh = s => s.painted && same(recipe(s), s.painted);

function opened(app) {
  const { avatar, project } = app.state, s = settings(app);
  if (eye.project !== project) { Object.assign(eye, { project, open: null, placing: '', inside: false, roof: 1 }); night(app, false); }
  // What can be painted is read from the file without painted light. A saved project opens that one first.
  if (avatar.world && (avatar.base === 'avatar' || !s.painted)) { const seen = new Map(); eye.kinds = survey(avatar.json, i => { if (!seen.has(i)) seen.set(i, glanceAt(avatar.images[i])); return seen.get(i); }); }
  eye.sources = new Map(); eye.shown = '';
  if (avatar.world) roof(app, eye.roof);
}
function closed(app) { if (eye.marks) { eye.marks.removeFromParent(); eye.marks.traverse(o => { o.geometry?.dispose(); if (o.isPointLight) o.dispose(); }); eye.marks = null; } app.viewer.canvas.style.cursor = ''; }

// A round sign with a bulb, so that a lamp can be seen through walls and is never mistaken for painted light.
function sign(hex, on) {
  const key = `${hex}${on}`;
  if (eye.icons.has(key)) return eye.icons.get(key);
  const c = el('canvas', { width: 96, height: 96 }), g = c.getContext('2d');
  g.beginPath(); g.arc(48, 48, 42, 0, 7); g.fillStyle = on ? '#8fcdf5' : '#15181bd0'; g.fill(); g.lineWidth = 5; g.strokeStyle = on ? '#0a1720' : '#e9eef2'; g.stroke();
  g.beginPath(); g.arc(48, 41, 18, 0, 7); g.fillStyle = hex; g.fill(); g.lineWidth = 4; g.strokeStyle = on ? '#0a1720' : '#e9eef2'; g.stroke();
  g.fillStyle = g.strokeStyle; g.fillRect(40, 60, 16, 14);
  const map = new THREE.CanvasTexture(c);
  map.colorSpace = THREE.SRGBColorSpace;
  const m = new THREE.SpriteMaterial({ map, depthTest: false, depthWrite: false, transparent: true, sizeAttenuation: false, toneMapped: false });
  eye.icons.set(key, m);
  return m;
}
const markOf = id => eye.marks?.children.find(o => o.userData.lamp === id);
const visible = app => app.state.tab === 'place' && !app.state.clock && !!app.state.avatar?.world; // not while a film is made
function sync(app) {
  const { avatar } = app.state;
  if (!avatar.world) return;
  const s = settings(app);
  if (eye.roof < 0.995) roof(app, eye.roof); // a new look brings new materials
  if (!s.lamps.some(l => l.id === eye.open)) eye.open = null;
  if (!s.lamps.length && !eye.marks) return;
  if (!eye.marks) {
    app.viewer.scene.add(eye.marks = new THREE.Group());
    for (let i = 0; i < HINTS; i++) eye.marks.add(new THREE.PointLight(0xffffff, 0, 0, 2)); // always the same number: a new light makes every material start over
  }
  const old = eye.marks.children.filter(o => o.userData.lamp);
  for (const m of old) if (!s.lamps.some(l => l.id === m.userData.lamp)) m.removeFromParent();
  const done = (s.painted?.lamps ?? []).map(l => JSON.stringify(l)), glad = [];
  for (const l of s.lamps) {
    const isDone = done.includes(JSON.stringify(recipe({ lamps: [l] }).lamps[0]));
    if (!isDone) for (const x of l.part ? sourcesOf(avatar, l) : [l]) glad.push({ at: x.at, power: x.power, colour: l.colour });
    if (l.part) continue;
    let m = markOf(l.id);
    if (!m) { m = new THREE.Group(); m.userData.lamp = l.id; const icon = new THREE.Sprite(); icon.renderOrder = 60; m.add(icon, new THREE.Mesh(new THREE.SphereGeometry(0.5, 20, 12), new THREE.MeshBasicMaterial())); eye.marks.add(m); }
    if (app.viewer.handles.object !== m || !app.viewer.handles.dragging) m.position.fromArray(l.at);
    m.children[0].material = sign(l.colour, l.id === eye.open);
    m.children[1].material.color.set(l.colour); m.children[1].scale.setScalar(l.size); m.children[1].visible = l.bulb && !isDone;
  }
  const chosen = s.lamps.find(l => l.id === eye.open);
  if (chosen && !chosen.part) glad.sort((a, b) => (b.at === chosen.at) - (a.at === chosen.at)); // the lamp in hand always shows
  eye.marks.children.filter(o => o.isPointLight).forEach((p, i) => {
    const x = glad[i];
    p.intensity = x ? x.power * 2.1 : 0; // as strong as the painting, but it has no shadows
    if (x) { p.position.fromArray(x.at); p.color.setRGB(...linear(x.colour)); }
  });
  eye.marks.visible = visible(app);
  const shown = `${isPainted(s)}${isFresh(s)}`;
  if (eye.shown !== shown) { eye.shown = shown; drawState(app); }
}
function sourcesOf(avatar, l) { // the lights that a part will give, on the resting object
  const key = l.part;
  if (!eye.sources.has(key)) eye.sources.set(key, lightsOfPart(joined(avatar.entries.filter(e => e.part === key).map(e => { const data = primData(avatar, e.m, e.p), { at } = restPose(avatar, e.m, data), T = new Float32Array(data.index.length * 3); data.index.forEach((v, i) => { for (let k = 0; k < 3; k++) T[i * 3 + k] = at[v * 3 + k]; }); return T; })), 1));
  return eye.sources.get(key).map(x => ({ at: x.at, power: x.power * l.power }));
}
function frame(app) {
  const { viewer } = app;
  if (eye.inside && viewer.shot) { eye.inside = false; viewer.camera.fov = 28; viewer.camera.updateProjectionMatrix(); viewer.look(viewer.shot); } // one of the camera buttons
  if (!eye.marks) return;
  const on = visible(app);
  if (eye.marks.visible !== on) eye.marks.visible = on;
  if (!on) return;
  const size = 34 / viewer.canvas.clientHeight * 2 * Math.tan(viewer.camera.fov * Math.PI / 360);
  for (const o of eye.marks.children) if (o.userData.lamp) o.children[0].scale.setScalar(size);
}
function hold(app) { return visible(app) && !job && eye.open ? markOf(eye.open) ?? null : null; }
function moved(app, object) {
  const l = settings(app).lamps.find(l => l.id === object.userData.lamp);
  if (l) { l.at = object.position.toArray().map(v => +v.toFixed(3)); sync(app); }
}

function tap(app, e, ray) {
  if (!visible(app) || job) return false;
  const near = eye.marks?.children.filter(o => o.userData.lamp).map(o => { const p = o.position.clone().project(app.viewer.camera), r = app.viewer.canvas.getBoundingClientRect(); return { id: o.userData.lamp, far: p.z > 1 ? Infinity : Math.hypot(r.left + (p.x + 1) / 2 * r.width - e.clientX, r.top + (1 - p.y) / 2 * r.height - e.clientY) }; }).sort((a, b) => a.far - b.far)[0];
  if (!eye.placing) { if (!(near?.far < 20)) return false; choosing(app, near.id); return true; }
  const hit = hitBelowRoof(app, ray);
  if (!hit) { app.say('Tap a wall, a floor or a ceiling.'); return true; }
  if (eye.placing === 'part') { addPart(app, app.state.avatar.entries.find(x => x.m === hit.m && x.p === hit.p).part); return true; }
  const at = hit.solid.at, [a, b, c] = hit.corners.map(i => new THREE.Vector3().fromArray(at, i * 3)), n = b.sub(a).cross(c.sub(a)).normalize(), k = usual(app);
  if (n.dot(ray.ray.direction) > 0) n.negate();
  addLamp(app, hit.point.addScaledVector(n, 0.25 * k).toArray());
  return true;
}
function hitBelowRoof(app, { ray }) { // what is cut away on the screen cannot be tapped
  const { live } = app.state, plane = eye.roof < 0.995 && eye.cut, from = ray.origin.clone();
  live.freeze();
  for (let i = 0; i < 60; i++) {
    const hit = live.hit({ origin: from, direction: ray.direction });
    if (!hit || !plane || plane.distanceToPoint(hit.point) >= 0) return hit;
    from.copy(hit.point).addScaledVector(ray.direction, 1e-3);
  }
  return null;
}
function release(app) { if (!eye.open && !eye.placing) return; stopPlacing(app); eye.open = null; app.draw('place'); app.sync(); }
function choosing(app, id) { if (id) app.only('lights'); eye.open = id; app.draw('place'); app.sync(); }
function addLamp(app, at, like) {
  const s = settings(app), k = usual(app), last = s.lamps.findLast(l => !l.part);
  if (s.lamps.length >= MOST) return app.say(`${MOST} lamps is the most.`);
  stopPlacing(app); app.only('lights');
  const lamp = { id: app.newId('l') + Date.now().toString(36), colour: '#ffe0ad', power: +(k * k).toPrecision(2), size: +(0.2 * k).toPrecision(2), bulb: true, ...last && { colour: last.colour, power: last.power, size: last.size, bulb: last.bulb }, ...like, at: at.map(v => +v.toFixed(3)) };
  eye.open = lamp.id;
  app.act(() => s.lamps.push(lamp), () => app.draw('place'));
}
function addPart(app, part) {
  const s = settings(app), kind = eye.kinds.find(k => k.name === part), k = usual(app);
  stopPlacing(app);
  if (!part) return;
  app.only('lights');
  const known = s.lamps.find(l => l.part === part);
  if (known) return choosing(app, known.id);
  if (kind?.kind === 'light') { app.say('That part has painted light on it, so it cannot be a lamp.'); return; }
  const m = app.state.avatar.defs.find(d => d.name === part), own = kind?.kind === 'glows' && m?.emissiveFactor;
  const lamp = { id: app.newId('l') + Date.now().toString(36), part, colour: own ? `#${new THREE.Color().setRGB(...linearTop(own)).getHexString()}` : '#ffe0ad', power: +(k * k).toPrecision(2), bulb: !own };
  eye.open = lamp.id;
  app.act(() => s.lamps.push(lamp), () => app.draw('place'));
}
const linearTop = c => { const top = Math.max(...c, 1e-3); return c.map(v => v / top); };
function startPlacing(app, kind) {
  app.only('lights');
  eye.placing = eye.placing === kind ? '' : kind; eye.open = null;
  app.say(!eye.placing ? '' : kind === 'part' ? 'Tap the part that should give light.' : 'Tap where the lamp should hang or stand.');
  app.viewer.canvas.style.cursor = eye.placing ? 'crosshair' : '';
  app.draw('place'); app.hold();
}
function stopPlacing(app) { if (eye.placing) app.say(''); eye.placing = ''; app.viewer.canvas.style.cursor = ''; }

/* ---------- looking around ---------- */
function night(app, on) { // only the viewer's own light
  const { scene } = app.viewer, lights = scene.children.filter(o => o.isDirectionalLight || o.isAmbientLight);
  eye.day ??= { env: scene.environmentIntensity, lights: lights.map(l => l.intensity) };
  eye.night = on;
  scene.environmentIntensity = eye.day.env * (on ? 0.06 : 1);
  lights.forEach((l, i) => { l.intensity = eye.day.lights[i] * (on ? 0.04 : 1); });
}
// Everything above a height is not drawn. Only the object is cut, not the lamp signs and the handles.
function roof(app, share) {
  const { avatar } = app.state, { box } = avatar;
  eye.roof = share;
  app.viewer.renderer.localClippingEnabled = true;
  eye.cut.constant = box.min.y + (box.max.y - box.min.y) * share;
  const planes = share < 0.995 ? [eye.cut] : null;
  avatar.vrm.scene.traverse(o => { for (const m of [o.material ?? []].flat()) if (!m.clippingPlanes !== !planes) { m.clippingPlanes = planes; m.needsUpdate = true; } });
}
function goInside(app) { // stands in the middle at the height of the eyes, or beside the chosen lamp
  const { viewer, state } = app, { box } = state.avatar, l = settings(app).lamps.find(l => l.id === eye.open && !l.part), size = box.getSize(new THREE.Vector3()), at = box.getCenter(new THREE.Vector3());
  const reach = Math.min(2, Math.max(size.x, size.z) * 0.2);
  at.y = box.min.y + Math.min(size.y * 0.45, 2);
  if (l) at.fromArray(l.at);
  eye.inside = true; viewer.controls.dispatchEvent({ type: 'start' }); roof(app, 1); // also lets go of the camera buttons
  app.draw('place');
  viewer.camera.fov = 62; viewer.camera.updateProjectionMatrix();
  viewer.controls.target.copy(at); viewer.camera.position.copy(at).add(new THREE.Vector3(0, l ? -reach * 0.3 : 0, reach)); viewer.controls.update();
}

/* ---------- painting ---------- */
async function start(app) {
  const { state } = app, s = settings(app), { project } = state;
  if (job) return;
  if (!s.lamps.length) return app.act(() => { s.painted = null; }, () => app.draw('place'));
  const want = structuredClone(recipe(s)), doc = structuredClone(state.doc), mine = job = { asked: true };
  doc.lights.painted = want;
  stopPlacing(app); eye.open = null;
  app.draw('place'); app.hold(); app.say('Painting the light…');
  await app.breath();
  let text = '';
  try {
    const made = await makeBase(app, doc, () => state.project === project);
    if (state.project !== project) return;
    if (!made) throw new Stopped();
    app.say('Showing the light…');
    settings(app).painted = want;
    app.commit(); await app.sync();
  } catch (e) { if (e instanceof Stopped) text = 'Stopped. Nothing was changed.'; else { console.error(e); text = `The light could not be painted. ${e.message}`; } } finally { if (job === mine) job = null; app.say(text); if (text) setTimeout(() => { if (document.getElementById('status').textContent === text) app.say(''); }, 4000); app.draw('place'); app.draw('check'); app.hold(); }
}

/* ---------- the panel ---------- */
const percentOf = v => `${v < 0.1 ? +(v * 100).toFixed(1) : Math.round(v * 100)}%`, wide = v => v < 1 ? `${+(v * 100).toFixed(1)} cm` : `${v.toFixed(1)} m`;
function draw(app, box) {
  const { avatar } = app.state;
  if (!avatar?.world) return;
  const s = settings(app), redraw = () => app.draw('place'), usable = eye.kinds.filter(k => k.kind === '' || k.kind === 'light'), nameOf = part => avatar.parts.find(p => p.key === part)?.label ?? part;
  const card = el('div', { className: 'card lights', id: 'lightCard' });
  box.append(el('p', { className: 'small', textContent: 'Lamp light' }), card);
  card.append(el('p', { className: 'hint', textContent: 'Put lamps in a house and paint their light onto it. It lights only this object, not the ground or other people\'s objects, and it cannot be switched on and off.' }));
  if (job) { card.append(eye.state = el('div')); drawState(app); return; }
  if (!usable.length) return card.append(el('p', { className: 'missing', textContent: 'Everything here is glass or glows already, so there is nothing to paint.' }));
  card.append(button(eye.placing === 'lamp' ? 'Tap a spot in 3D, or cancel' : 'Add a lamp', () => startPlacing(app, 'lamp')), button(eye.placing === 'part' ? 'Tap a part in 3D, or cancel' : 'Use a part as a lamp', () => startPlacing(app, 'part')));
  for (const b of card.querySelectorAll('button')) b.style.marginTop = '6px';
  if (eye.placing === 'part') card.append(choose('Or pick it here', '', [['', 'Choose'], ...avatar.parts.filter(p => eye.kinds.some(k => k.name === p.key && k.kind !== 'light')).map(p => [p.key, p.label])], v => queueMicrotask(() => addPart(app, v))));
  let n = 0;
  for (const l of s.lamps) {
    const on = eye.open === l.id, dot = el('span', { className: 'mark all' }), head = el('button', { onclick: () => { stopPlacing(app); choosing(app, on ? null : l.id); } }, dot, el('b', { textContent: l.part ? nameOf(l.part) : `Lamp ${++n}` }), el('em', { textContent: l.part ? 'Part' : STEPS[stepOf(l.power)]?.[0] ?? '' }));
    dot.style.cssText = `background:${l.colour};border-radius:50%;width:26px;height:26px`;
    head.setAttribute('aria-expanded', on);
    const row = el('div', { className: `part${on ? ' open' : ''}` }, head);
    if (on) row.append(editor(app, l, dot));
    card.append(row);
  }
  if (s.lamps.length) {
    card.append(el('p', { className: 'small', textContent: 'Detail' }), chips(s.detail, { fine: 'Fine', normal: 'Normal', coarse: 'Coarse' }, k => app.act(() => { s.detail = k; }, redraw), { columns: 3 }), el('p', { className: 'hint', textContent: 'Fine gives sharper shadows, but adds more triangles and takes longer.' }));
    const lampParts = new Set(s.lamps.map(l => l.part));
    card.append(group('What gets painted', ...eye.kinds.filter(k => !lampParts.has(k.name) && avatar.parts.some(p => p.key === k.name)).map(k => {
      if (usable.includes(k)) return toggle(k.kind ? `${nameOf(k.name)} (replaces its old painted light)` : nameOf(k.name), s.parts[k.name] ?? !k.kind, v => { if (v === !k.kind) delete s.parts[k.name]; else s.parts[k.name] = v; });
      return el('p', { className: 'missing', textContent: `${nameOf(k.name)}: ${{ glass: 'see-through, so light passes', plain: 'always fully bright', glows: 'glows already' }[k.kind]}` });
    })));
  }
  card.append(eye.state = el('div'));
  drawState(app);
  const from = slider('Take the roof off', eye.roof, [0.05, 1, 0.01], v => v > 0.99 ? 'Whole' : `Up to ${Math.round(v * 100)}%`, v => roof(app, v));
  card.append(el('p', { className: 'small', textContent: 'Only for looking, not saved' }), toggle('Night', eye.night, v => night(app, v)), from, button('Look from inside', () => goInside(app)), el('p', { className: 'hint', textContent: 'Drag to look around. Front, Side or Top brings you out again.' }));
}
function editor(app, l, dot) {
  const s = settings(app), k = usual(app), redraw = () => app.draw('place'), box = el('div', { className: 'edit' });
  box.append(colour('Light colour', l.colour, v => { l.colour = v; dot.style.background = v; }), el('p', { className: 'small', textContent: 'Brightness' }), chips(stepOf(l.power), Object.fromEntries(Object.entries(STEPS).map(([k, [text]]) => [k, text])), k => app.act(() => { l.power = STEPS[k][1]; }, redraw)));
  const bar = slider('Exactly', Math.log2(l.power), [Math.log2(0.002), Math.log2(8), 0.05], v => percentOf(2 ** v), v => { l.power = +(2 ** v).toPrecision(2); for (const b of box.querySelectorAll('.chips button')) b.setAttribute('aria-pressed', b.dataset.value === stepOf(l.power)); });
  box.append(bar);
  if (l.part) {
    const kind = eye.kinds.find(k => k.name === l.part)?.kind;
    box.append(toggle('Let this part glow', l.bulb, v => { l.bulb = v; }), el('p', { className: 'hint', textContent: kind === 'glows' ? 'It glows already and keeps its own look while this is off.' : 'Every loose piece of this part gives light.' }));
  } else {
    box.append(slider('Bulb size', l.size, [0.02 * k, 1 * k, 0.01 * k], wide, v => { l.size = +v.toPrecision(3); }), toggle('Show a glowing bulb', l.bulb, v => { l.bulb = v; queueMicrotask(redraw); }));
    box.append(el('p', { className: 'hint', textContent: l.bulb ? 'Keep the bulb clear of the walls.' : 'For a lamp the house already has. Make the size as big as that lamp, so that it does not block its own light.' }));
  }
  box.append(el('div', { className: 'two' }, l.part ? null : button('Copy', () => addLamp(app, [l.at[0] + 0.5 * k, l.at[1], l.at[2]], { colour: l.colour, power: l.power, size: l.size, bulb: l.bulb })), button('Remove', () => app.act(() => { s.lamps.splice(s.lamps.indexOf(l), 1); eye.open = null; }, redraw))));
  return box;
}
// The big button, and whether the picture shows the lamps as they are now.
function drawState(app) {
  const box = eye.state, s = settings(app);
  if (!box) return;
  const line = text => el('p', { className: 'hint', textContent: text });
  if (job) return box.replaceChildren(line('Working out the light. You can stop it at any time, nothing changes until it is ready.'), button('Stop', () => { job.stop = true; }));
  const fresh = isFresh(s), counts = app.state.avatar?.json.asset.extras?.painted_light, main = text => { const b = button(text, () => start(app), 'main wide'); b.style.margin = '12px 0'; return b; };
  if (!s.lamps.length && !s.painted) return box.replaceChildren();
  box.replaceChildren(...!s.painted ? [main('Paint the light'), line('What you see now is only a rough hint, without shadows. Painting shows the real light and can take up to a minute.')]
    : fresh ? [line(`Painted. This is how the file looks. Switch on Night below to see it best.${counts?.after ? ` ${counts.after > counts.before ? `${whole(counts.after - counts.before)} triangles were added, so that the shadows fit.` : 'No triangles were added.'}` : ''}`)]
      : [main('Paint again'), line(s.lamps.length ? 'Something changed after the last painting. The old light is still on the walls.' : 'There are no lamps any more. Paint again to take the light off.')],
    ...s.painted ? [button('Take the painted light off', () => app.act(() => { s.painted = null; }, () => app.draw('place')))] : []);
  box.style.marginTop = '12px'; box.lastChild.style.marginBottom = '12px';
}

export const lights = { id: 'lights', blank, draw: { place: draw }, sync, frame, opened, closed, hold, moved, grips: ['translate'], tap, waiting: () => !!eye.placing, release,
  step: { key: doc => doc.lights?.painted?.lamps.length ? JSON.stringify(doc.lights.painted) : '', run } };
