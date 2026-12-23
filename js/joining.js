// Rewrites a world object with less in it: fewer triangles, separate shapes, materials and dots. Used by lighten.js.
// `items` are the shapes that stand in the scene, one per node and material: { node, mesh, prim, part, data, index, world, ... }
import * as THREE from 'three';
import { asFloats, readPrim, writeShape } from './geometry.js';
import { isUnder, parentsOf, restWorlds } from './rig.js';

const SAFE = ['KHR_audio_emitter', 'KHR_lights_punctual', 'KHR_xmp_json_ld']; // these do not number materials or nodes in places we do not know
const pointers = json => (json.animations ?? []).flatMap(a => a.channels).map(c => c.target).filter(t => t.path === 'pointer');
const pointerOf = t => t.extensions?.KHR_animation_pointer?.pointer ?? '';
const pointed = (json, what) => new Set(pointers(json).map(t => +(pointerOf(t).match(new RegExp(`^/${what}/(\\d+)`))?.[1] ?? -1)));
const each = (x, f) => { if (x && typeof x === 'object') { f(x); for (const [k, v] of Object.entries(x)) if (k !== 'extras') each(v, f); } };
const texturesIn = (m, f) => { const look = x => { for (const [k, v] of Object.entries(x)) if (k !== 'extras' && v && typeof v === 'object') { if (/texture$/i.test(k) && v.index !== undefined) f(v, k); look(v); } }; look(m); };

export const seeThrough = m => !!m && ((m.alphaMode ?? 'OPAQUE') !== 'OPAQUE' || !!m.extensions?.KHR_materials_transmission || !!m.extensions?.KHR_materials_diffuse_transmission);

// Parts go by the name of their material, so every name must be there once. The same rule as in avatar.js, before anything is renumbered.
export function nameMaterials(json) {
  const names = new Map();
  json.materials.forEach((m, i) => { m.name ||= `Material ${i + 1}`; const n = (names.get(m.name) ?? 0) + 1; names.set(m.name, n); if (n > 1) m.name += ` (${n})`; });
}
export function count(json, size) {
  let triangles = 0, shapes = 0;
  const go = i => { const n = json.nodes[i]; for (const p of json.meshes[n.mesh]?.primitives ?? []) { shapes++; if ((p.mode ?? 4) === 4) triangles += json.accessors[p.indices ?? p.attributes.POSITION].count / 3; } n.children?.forEach(go); };
  json.scenes[json.scene ?? 0].nodes?.forEach(go);
  return { triangles, shapes, materials: json.materials.length, size };
}

export function itemsOf(g) {
  const { json } = g, worlds = restWorlds(json), parents = parentsOf(json), items = [], known = new Map(), users = new Map();
  const moved = new Set([...pointed(json, 'nodes'), ...(json.animations ?? []).flatMap(a => a.channels).map(c => c.target.node)].filter(i => i >= 0));
  const oddMeshes = pointed(json, 'meshes'), oddMaterials = new Set(pointers(json).filter(t => /transmission|alpha/i.test(pointerOf(t))).map(t => +pointerOf(t).split('/')[2]));
  for (const n of json.nodes) if (n.mesh !== undefined) users.set(n.mesh, (users.get(n.mesh) ?? 0) + 1);
  const go = i => {
    const node = json.nodes[i], mesh = json.meshes[node.mesh], up = [];
    for (let k = i; k !== undefined; k = parents[k]) up.push(json.nodes[k]);
    for (const prim of mesh?.primitives ?? []) {
      if ((prim.mode ?? 4) !== 4) continue;
      const key = JSON.stringify([prim.attributes, prim.indices]), data = known.get(key) ?? known.set(key, { ...readPrim(g, prim), uses: 0 }).get(key), material = json.materials[prim.material];
      data.uses++;
      const moving = [...moved].some(m => isUnder(parents, i, m)) || node.skin !== undefined || data.targets.length > 0 || oddMeshes.has(node.mesh) || users.get(node.mesh) > 1;
      items.push({ node: i, mesh: node.mesh, prim, data, index: data.index, material, part: material?.name ?? '', world: worlds[i], moving, solid: up.find(n => n.extras?.mes_collision !== undefined)?.extras.mes_collision ?? json.scenes[json.scene ?? 0].extras?.mes_collision ?? true,
        clear: seeThrough(material) || oddMaterials.has(prim.material), odd: !!prim.extensions, alone: moving || !!prim.extensions || !!mesh.extensions || up.some(n => n.extensions || n.camera !== undefined) });
    }
    node.children?.forEach(go);
  };
  json.scenes[json.scene ?? 0].nodes?.forEach(go);
  return items;
}
export const MANY = 2000; // a shape that stands in several places and has more triangles than this stays shared, copies would only make the file bigger
export const shared = x => x.data.uses > 1 && x.data.index.length / 3 > MANY;

/* ---------- the same thing twice ---------- */
export function joinMaterials(g, items, hold) { // answers { name that is gone: name that took over }
  const { json } = g, same = {}, known = new Map(), first = [], images = new Map(), samplers = json.samplers ?? [];
  if (json.extensionsUsed?.includes('KHR_materials_variants')) return same;
  const picture = i => { // pictures with the same bytes count as one
    const im = json.images?.[i], v = json.bufferViews[im?.bufferView];
    if (!v) return JSON.stringify([i, im?.uri]);
    const b = g.bin.subarray(v.byteOffset ?? 0, (v.byteOffset ?? 0) + v.byteLength);
    let a = b.length, c = 7;
    for (let k = 0; k < b.length; k++) { a = Math.imul(a ^ b[k], 16777619); c = Math.imul(c + b[k], 31) + (c >>> 15) | 0; }
    const key = `${im.mimeType},${b.length},${a},${c}`;
    return images.has(key) ? images.get(key) : images.set(key, i).get(key);
  };
  const pictures = json.images?.map((_, i) => picture(i));
  for (const t of json.textures ?? []) for (const x of [t, ...Object.values(t.extensions ?? {})]) if (Number.isInteger(pictures?.[x.source])) x.source = pictures[x.source];
  const textures = new Map(), texture = (json.textures ?? []).map((t, i) => { const { name, ...rest } = t, key = JSON.stringify([rest, samplers[t.sampler] ?? {}, null].map(x => x && { ...x, sampler: undefined })); return textures.get(key) ?? textures.set(key, i).get(key); });
  const animated = pointed(json, 'materials');
  json.materials.forEach((m, i) => {
    texturesIn(m, t => { t.index = texture[t.index]; });
    if (animated.has(i) || hold.includes(m.name)) return;
    const { name, ...rest } = m, key = sorted(rest);
    if (known.has(key)) { first[i] = known.get(key); same[name] = json.materials[first[i]].name; } else known.set(key, i);
  });
  const all = new Set(json.meshes.flatMap(m => m.primitives));
  for (const p of all) if (first[p.material] !== undefined) p.material = first[p.material];
  for (const x of items) { x.material = json.materials[x.prim.material]; x.part = x.material?.name ?? ''; }
  return same;
}
const sorted = x => JSON.stringify(x, (_, v) => v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a < b ? -1 : 1)) : v);

/* ---------- numbers that nothing reads ---------- */
export function trimData(x) {
  const { material: m, data } = x, sets = new Set([0]);
  let normals = false;
  texturesIn(m ?? {}, (t, k) => { sets.add(t.extensions?.KHR_texture_transform?.texCoord ?? t.texCoord ?? 0); normals ||= /normal/i.test(k); });
  const attrs = { ...data.attrs };
  if (!normals && !m?.extensions?.KHR_materials_anisotropy) delete attrs.TANGENT;
  for (let k = 9; k > 0 && !sets.has(k); k--) delete attrs[`TEXCOORD_${k}`]; // sets must be numbered without gaps
  const { index, count } = weld(attrs, data.count, x.index);
  if (Object.keys(attrs).length < Object.keys(data.attrs).length || count < used(x.index, data.count) || used(x.index, data.count) < data.count) { x.index = index; x.data = { ...data, attrs }; x.changed = true; }
}
const used = (index, n) => { const seen = new Uint8Array(n); let k = 0; for (const v of index) if (!seen[v]) { seen[v] = 1; k++; } return k; };
function weld(attrs, n, index) { // corners that are exactly the same become one
  const list = Object.values(attrs), size = 2 ** Math.ceil(Math.log2(n * 2 + 2)), table = new Int32Array(size).fill(-1), to = new Int32Array(n).fill(-1), f = new Float32Array(1), bits = new Int32Array(f.buffer);
  let count = 0;
  const same = (a, b) => { for (const x of list) for (let k = 0; k < x.n; k++) if (x.a[a * x.n + k] !== x.a[b * x.n + k]) return false; return true; };
  const find = v => {
    let h = 17;
    for (const x of list) for (let k = 0; k < x.n; k++) { f[0] = x.a[v * x.n + k] + 0; h = Math.imul(h ^ bits[0], 0x9e3779b1); h ^= h >>> 15; }
    for (let s = h & size - 1; ; s = s + 1 & size - 1) { if (table[s] < 0) { count++; return table[s] = v; } if (same(table[s], v)) return table[s]; }
  };
  return { index: index.map(v => to[v] < 0 ? to[v] = find(v) : to[v]), count };
}
function compact({ data, index }) { // only the corners that are still in use
  const to = new Int32Array(data.count).fill(-1), from = [], next = index.map(v => to[v] < 0 ? to[v] = from.push(v) - 1 : to[v]);
  const take = x => { const a = new x.a.constructor(from.length * x.n); from.forEach((v, i) => { for (let k = 0; k < x.n; k++) a[i * x.n + k] = x.a[v * x.n + k]; }); return { ...x, a }; };
  return { attrs: Object.fromEntries(Object.entries(data.attrs).map(([k, x]) => [k, take(x)])), targets: data.targets.map(t => Object.fromEntries(Object.entries(t).map(([k, x]) => [k, take(x)]))), index: next, count: from.length };
}

/* ---------- joining ---------- */
// Still shapes with the same material, the same kind of data and the same collision become one. In a big place, what stands far apart stays apart,
// and small things are not glued to big ones such as the walls around them, so that the game can still skip what is out of sight.
export function joinShapes(g, items, still) {
  const { json } = g, scene = json.scenes[json.scene ?? 0], groups = new Map(), all = new THREE.Box3(), v = new THREE.Vector3();
  for (const x of items) {
    x.box = new THREE.Box3();
    const p = asFloats(x.data.attrs.POSITION);
    for (const i of x.index) x.box.expandByPoint(v.fromArray(p, i * 3).applyMatrix4(x.world));
    all.union(x.box);
    if (x.alone || !x.index.length || still.includes(x.part) || x.material?.alphaMode === 'BLEND' || shared(x)) continue; // see-through shapes are drawn from far to near, one by one
    const { name, ...extras } = json.nodes[x.node].extras ?? {}, kind = Object.entries(x.data.attrs).map(([k, a]) => [k, a.type, /^(POSITION|NORMAL|TANGENT)$/.test(k) || [a.a.constructor.name, !!a.normalized]]).sort();
    const key = JSON.stringify([x.prim.material, kind, x.solid, { ...extras, mes_collision: 0 }, json.meshes[x.mesh].extras, x.prim.extras]);
    (groups.get(key) ?? groups.set(key, []).get(key)).push(x);
  }
  const long = b => b.getSize(v).length(), reach = Math.max(10, long(all) * 0.35);
  let joined = 0;
  for (const group of groups.values()) {
    const heaps = [];
    for (const x of group.sort((a, b) => long(b.box) - long(a.box))) {
      const size = long(x.box), heap = heaps.find(h => { const box = h.box.clone().union(x.box), was = long(h.box); return was > reach ? size > reach / 2 && long(box) < was * 1.1 : long(box) <= reach; });
      if (heap) { heap.list.push(x); heap.box.union(x.box); } else heaps.push({ list: [x], box: x.box.clone() });
    }
    for (const { list } of heaps) if (list.length > 1) {
      const [x] = list, { name, ...extras } = json.nodes[x.node].extras ?? {}, label = x.part || 'Joined';
      if (json.nodes[x.node].extras?.mes_collision === undefined && x.solid !== (scene.extras?.mes_collision ?? true)) extras.mes_collision = x.solid;
      const prim = { material: x.prim.material, ...x.prim.extras && { extras: x.prim.extras } }, mesh = json.meshes.push({ name: label, primitives: [prim], ...json.meshes[x.mesh].extras && { extras: json.meshes[x.mesh].extras } }) - 1;
      const node = json.nodes.push({ name: label, mesh, ...Object.keys(extras).length && { extras } }) - 1;
      (scene.nodes ??= []).push(node);
      items.push({ ...x, node, mesh, prim, data: glue(list), index: null, world: new THREE.Matrix4(), changed: true });
      items.at(-1).index = items.at(-1).data.index;
      for (const y of list) { y.gone = true; joined++; }
    }
  }
  return joined;
}
function glue(list) {
  const shapes = list.map(x => ({ ...compact(x), world: x.world })), count = shapes.reduce((n, s) => n + s.count, 0), index = new Uint32Array(shapes.reduce((n, s) => n + s.index.length, 0)), attrs = {}, v = new THREE.Vector3();
  for (const [k, like] of Object.entries(shapes[0].attrs)) {
    const place = /^(POSITION|NORMAL|TANGENT)$/.test(k), out = new (place ? Float32Array : like.a.constructor)(count * like.n);
    let at = 0;
    for (const s of shapes) {
      const x = s.attrs[k], a = place ? asFloats(x) : x.a;
      out.set(a, at * x.n);
      if (place) {
        const turn = new THREE.Matrix3().getNormalMatrix(s.world);
        for (let i = at * x.n; i < (at + s.count) * x.n; i += x.n) {
          v.fromArray(out, i);
          if (k === 'POSITION') v.applyMatrix4(s.world); else if (k === 'NORMAL') v.applyMatrix3(turn).normalize(); else v.transformDirection(s.world); // the fourth number of a tangent stays: viewers work it out after the move
          v.toArray(out, i);
        }
      }
      at += s.count;
    }
    attrs[k] = { a: out, n: like.n, type: like.type, normalized: place ? false : like.normalized };
  }
  let at = 0, base = 0;
  for (const s of shapes) {
    const flip = s.world.determinant() < 0; // a mirrored shape turns its triangles inside out
    for (let i = 0; i < s.index.length; i += 3) { index[at++] = base + s.index[i]; index[at++] = base + s.index[i + (flip ? 2 : 1)]; index[at++] = base + s.index[i + (flip ? 1 : 2)]; }
    base += s.count;
  }
  return { attrs, targets: [], index, count, uses: 1 };
}

// Puts changed shapes into the file and takes away empty ones.
export function writeItems(g, items) {
  const { json } = g, gone = new Set(), written = new Map();
  for (const x of items) {
    if (x.gone || !x.index.length) { gone.add(x.prim); continue; }
    if (!x.changed) continue;
    const key = x.data.uses > 1 && x.shareKey, shape = key && written.get(key) || writeShape(g, compact(x));
    if (key) written.set(key, shape);
    Object.assign(x.prim, structuredClone(shape));
  }
  if (!gone.size) return;
  json.meshes.forEach((m, i) => {
    const left = m.primitives.filter(p => !gone.has(p));
    if (left.length || !m.primitives.length) { m.primitives = left; return; }
    for (const n of json.nodes) if (n.mesh === i) { delete n.mesh; delete n.weights; }
  });
}

/* ---------- things nothing points at ---------- */
export function dropLoose(g, keepNames, thorough) {
  const { json } = g, list = (name, use, set) => { // keeps the used ones of a list and gives them new numbers
    const old = json[name] ?? [], at = [];
    let next = 0;
    if (!old.length || old.every((_, i) => use.has(i))) return;
    json[name] = old.filter((_, i) => use.has(i) && (at[i] = next++, true));
    set(i => at[i]);
    for (const t of pointers(json)) t.extensions.KHR_animation_pointer.pointer = pointerOf(t).replace(new RegExp(`^/${name}/(\\d+)`), (_, i) => `/${name}/${at[i]}`);
    if (!json[name].length) delete json[name];
  };
  const known = Object.keys(json.extensions ?? {}).every(e => SAFE.includes(e)) && !json.extensionsUsed?.includes('KHR_materials_variants');
  if (known && thorough) {
    const parents = parentsOf(json), need = new Set(), scenes = new Set(json.scenes.flatMap(s => s.nodes ?? [])), top = i => { while (parents[i] !== undefined) i = parents[i]; return i; };
    const want = i => { for (; i !== undefined && !need.has(i); i = parents[i]) need.add(i); };
    for (const i of [...pointed(json, 'nodes'), ...(json.animations ?? []).flatMap(a => a.channels).map(c => c.target.node), ...(json.skins ?? []).flatMap(s => [...s.joints, s.skeleton])]) if (i >= 0) want(i);
    json.nodes.forEach((n, i) => { if (scenes.has(top(i)) && (n.mesh !== undefined || n.camera !== undefined || n.extensions || Object.keys(n.extras ?? {}).some(k => !/^(name|mes_\w+)$/.test(k)))) want(i); });
    if (need.size) list('nodes', need, to => {
      for (const n of json.nodes) if (n.children) { n.children = n.children.filter(i => need.has(i)).map(to); if (!n.children.length) delete n.children; }
      for (const s of json.scenes) if (s.nodes) { s.nodes = s.nodes.filter(i => need.has(i)).map(to); if (!s.nodes.length) delete s.nodes; }
      for (const s of json.skins ?? []) { s.joints = s.joints.map(to); if (s.skeleton !== undefined) s.skeleton = to(s.skeleton); }
      for (const a of json.animations ?? []) for (const c of a.channels) if (c.target.node !== undefined) c.target.node = to(c.target.node);
    });
  }
  if (!known) return;
  list('meshes', new Set([...json.nodes.map(n => n.mesh), ...pointed(json, 'meshes')]), to => { for (const n of json.nodes) if (n.mesh !== undefined) n.mesh = to(n.mesh); });
  const materials = new Set([...json.meshes.flatMap(m => m.primitives.map(p => p.material)), ...pointed(json, 'materials')]);
  json.materials.forEach((m, i) => { if (!thorough && !(m.name in keepNames)) materials.add(i); }); // without "unused" only the ones that were joined go
  list('materials', materials, to => { for (const m of json.meshes) for (const p of m.primitives) if (p.material !== undefined) p.material = to(p.material); });
  const textures = new Set(), images = new Set(), samplers = new Set();
  for (const m of json.materials ?? []) texturesIn(m, t => textures.add(t.index));
  list('textures', textures, to => { for (const m of json.materials ?? []) texturesIn(m, t => { t.index = to(t.index); }); });
  const sources = t => [t, ...Object.values(t.extensions ?? {})].filter(x => x.source !== undefined);
  for (const t of json.textures ?? []) { for (const x of sources(t)) images.add(x.source); if (t.sampler !== undefined) samplers.add(t.sampler); }
  list('images', images, to => { for (const t of json.textures ?? []) for (const x of sources(t)) x.source = to(x.source); });
  list('samplers', samplers, to => { for (const t of json.textures ?? []) if (t.sampler !== undefined) t.sampler = to(t.sampler); });
  json.materials ??= []; json.meshes ??= [];
}

/* ---------- pictures ---------- */
export async function shrinkPictures(g, most, pause) { // answers how many it changed
  const { json } = g, alpha = new Set(), sources = t => [t, ...Object.values(t.extensions ?? {})].filter(x => x.source !== undefined);
  for (const m of json.materials ?? []) texturesIn(m, (t, k) => { if (k === 'baseColorTexture' && (m.alphaMode ?? 'OPAQUE') !== 'OPAQUE' || /^(specularTexture|sheenRoughnessTexture)$/.test(k)) for (const x of sources(json.textures[t.index])) alpha.add(x.source); });
  const fine = new Set();
  for (const m of json.materials ?? []) texturesIn(m, (t, k) => { if (/normal/i.test(k)) for (const x of sources(json.textures[t.index])) fine.add(x.source); });
  let changed = 0;
  for (const [i, im] of (json.images ?? []).entries()) {
    const v = json.bufferViews[im.bufferView];
    if (!v) continue;
    await pause();
    const bytes = g.bin.subarray(v.byteOffset ?? 0, (v.byteOffset ?? 0) + v.byteLength);
    let picture;
    try { picture = await createImageBitmap(new Blob([bytes], { type: im.mimeType }), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' }); } catch { continue; }
    const { width: w, height: h } = picture, scale = most / Math.max(w, h);
    if (scale >= 1) { picture.close(); continue; }
    const blob = await smaller(picture, Math.max(1, Math.round(w * scale)), Math.max(1, Math.round(h * scale)), alpha.has(i), fine.has(i) ? 0.96 : 0.92);
    picture.close();
    if (!blob || blob.size > bytes.length * 1.5) continue;
    im.bufferView = g.view(new Uint8Array(await blob.arrayBuffer())); im.mimeType = blob.type; changed++;
    for (const t of json.textures) { // it is a plain PNG or JPEG now, so the note for newer kinds of pictures goes
      const newer = Object.keys(t.extensions ?? {}).find(k => t.extensions[k].source === i);
      if (!newer) continue;
      t.source = i;
      for (const k of Object.keys(t.extensions)) if (t.extensions[k].source !== undefined) delete t.extensions[k];
      if (!Object.keys(t.extensions).length) delete t.extensions;
    }
  }
  for (const e of ['EXT_texture_webp', 'EXT_texture_avif']) if (!json.textures?.some(t => t.extensions?.[e])) for (const k of ['extensionsUsed', 'extensionsRequired']) if (json[k]) { json[k] = json[k].filter(x => x !== e); if (!json[k].length) delete json[k]; }
  return changed;
}
// The graphics card does it, because a canvas forgets the colour of see-through dots, and leaves would get dark edges.
async function smaller(picture, w, h, alpha, quality) {
  const canvas = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }), gl = canvas.getContext('webgl2');
  if (!gl || Math.max(picture.width, picture.height) > gl.getParameter(gl.MAX_TEXTURE_SIZE)) return null;
  const shader = (type, text) => { const s = gl.createShader(type); gl.shaderSource(s, text); gl.compileShader(s); return s; }, program = gl.createProgram(), out = new Uint8Array(w * h * 4);
  gl.attachShader(program, shader(gl.VERTEX_SHADER, '#version 300 es\nout vec2 at;void main(){vec2 p=vec2(gl_VertexID&1,gl_VertexID>>1)*2.;at=p;gl_Position=vec4(p*2.-1.,0,1);}'));
  gl.attachShader(program, shader(gl.FRAGMENT_SHADER, '#version 300 es\nprecision highp float;uniform sampler2D map;in vec2 at;out vec4 dot;void main(){dot=texture(map,at);}'));
  gl.linkProgram(program); gl.useProgram(program);
  const from = gl.createTexture(), to = gl.createTexture();
  gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
  gl.bindTexture(gl.TEXTURE_2D, to); gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, w, h);
  gl.bindFramebuffer(gl.FRAMEBUFFER, gl.createFramebuffer()); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, to, 0);
  gl.bindTexture(gl.TEXTURE_2D, from); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, picture); gl.generateMipmap(gl.TEXTURE_2D);
  gl.viewport(0, 0, w, h); gl.drawArrays(gl.TRIANGLES, 0, 3); gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, out);
  const bad = gl.getError() || gl.isContextLost();
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  if (bad) return null;
  if (alpha) alpha = out.some((v, i) => i % 4 === 3 && v < 255);
  if (alpha && typeof CompressionStream !== 'undefined') return png(out, w, h);
  if (!alpha) for (let i = 3; i < out.length; i += 4) out[i] = 255;
  const c = Object.assign(document.createElement('canvas'), { width: w, height: h });
  c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(out.buffer), w, h), 0, 0);
  return new Promise(ok => c.toBlob(ok, alpha ? 'image/png' : 'image/jpeg', quality));
}
async function png(dots, w, h) { // the canvas' own PNG would lose the colour of see-through dots
  const row = w * 4, raw = new Uint8Array((row + 1) * h), line = [new Uint8Array(row), new Uint8Array(row), new Uint8Array(row)];
  for (let y = 0; y < h; y++) { // each line is written as the difference to the left, to the line above or to both, whichever is smallest
    const o = y * row, sum = [0, 0, 0];
    for (let i = 0; i < row; i++) {
      const v = dots[o + i], a = i > 3 ? dots[o + i - 4] : 0, b = y ? dots[o + i - row] : 0, c = i > 3 && y ? dots[o + i - row - 4] : 0, pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c);
      const d = [v - a, v - b, v - (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)];
      for (let k = 0; k < 3; k++) { const x = line[k][i] = d[k]; sum[k] += Math.abs(line[k][i] << 24 >> 24); }
    }
    const k = sum.indexOf(Math.min(...sum));
    raw[y * (row + 1)] = [1, 2, 4][k]; raw.set(line[k], y * (row + 1) + 1);
  }
  const packed = new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());
  const table = Uint32Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ n >>> 1 : n >>> 1; return n; });
  const chunk = (type, data) => {
    const b = new Uint8Array(data.length + 12), v = new DataView(b.buffer);
    v.setUint32(0, data.length); for (let i = 0; i < 4; i++) b[4 + i] = type.charCodeAt(i); b.set(data, 8);
    let c = ~0; for (let i = 4; i < b.length - 4; i++) c = table[(c ^ b[i]) & 255] ^ c >>> 8;
    v.setUint32(b.length - 4, ~c >>> 0);
    return b;
  };
  const head = new Uint8Array(13), v = new DataView(head.buffer);
  v.setUint32(0, w); v.setUint32(4, h); head[8] = 8; head[9] = 6;
  return new Blob([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', packed), chunk('IEND', new Uint8Array(0))], { type: 'image/png' });
}
