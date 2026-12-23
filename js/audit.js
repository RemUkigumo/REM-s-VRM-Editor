// The "MEs check" of a world object: what is inside, what may not work, and what probably costs the most frames.
// It reads any glTF json with its data, so the opened file and the exported one go the same way.
// doc.audit.fixes: { name: true, or a list of parts }. They are a step (base.js), so the screen shows the result and undo works.
import * as THREE from 'three';
import { GlbEditor } from './glb.js';
import { asFloats, readPrim, writeShape } from './geometry.js';
import { parentsOf, restWorlds } from './rig.js';
import { castsShadow, chosen, partOfMaterial } from './switches.js';
import { button } from './ui.js';

const whole = v => Math.round(v).toLocaleString('en'), many = (n, one, more = `${one}s`) => `${whole(n)} ${n === 1 ? one : more}`;
const some = (names, most = 3) => names.slice(0, most).join(', ') + (names.length > most ? ` and ${names.length - most} more` : '');
const megabytes = b => b < 1048576 ? 'less than 1 MB' : `about ${whole(b / 1048576)} MB`;
const GLASS = 'KHR_materials_transmission', POINTER = 'KHR_animation_pointer', SOUND = 'KHR_audio_emitter', HIDE = 'KHR_node_visibility';
// From the tests in the game and the maker's list.
const REFUSED = { EXT_mesh_gpu_instancing: 'repeated copies ("GPU instancing")', KHR_materials_variants: 'several looks in one file ("variants")', KHR_materials_iridescence: 'the pearl shimmer ("iridescence")', VRMC_vrm_animation: 'an avatar animation' };
const KNOWN = /^(KHR_materials_(clearcoat|transmission|ior|volume|emissive_strength|unlit|sheen|specular|anisotropy)|KHR_(texture_transform|animation_pointer|node_visibility|audio_emitter|mesh_quantization|draco_mesh_compression|texture_basisu|lights_punctual)|(EXT|KHR)_meshopt_compression|EXT_texture_(webp|avif)|VRM|VRMC_(vrm|springBone|springBone_extended_collider|node_constraint|materials_mtoon|materials_hdr_emissiveMultiplier))$/;

/* ---------- measuring ---------- */
// Width and height from the first bytes of a picture.
export function pictureSize(b) {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength), text = (at, n) => String.fromCharCode(...b.subarray(at, at + n));
  if (b.length < 30) return null;
  if (text(1, 3) === 'PNG') return [v.getUint32(16), v.getUint32(20)];
  if (text(8, 4) === 'WEBP') {
    const kind = text(12, 4);
    if (kind === 'VP8X') return [1 + (v.getUint32(24, true) & 0xffffff), 1 + (v.getUint32(26, true) >>> 8)];
    if (kind === 'VP8L') { const n = v.getUint32(21, true); return [1 + (n & 0x3fff), 1 + (n >>> 14 & 0x3fff)]; }
    return [v.getUint16(26, true) & 0x3fff, v.getUint16(28, true) & 0x3fff];
  }
  if (b[0] === 0xff && b[1] === 0xd8) for (let i = 2; i + 9 < b.length;) {
    if (b[i] !== 0xff) { i++; continue; }
    const k = b[i + 1];
    if (k >= 0xc0 && k <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(k)) return [v.getUint16(i + 7), v.getUint16(i + 5)];
    i += k === 0xff ? 1 : k === 1 || k >= 0xd0 && k <= 0xd8 ? 2 : 2 + v.getUint16(i + 2);
  }
  return null;
}
const triangleCount = (json, p) => { const n = json.accessors[p.indices ?? p.attributes.POSITION].count, mode = p.mode ?? 4; return mode === 4 ? n / 3 : mode > 4 ? n - 2 : 0; };

const kept = new WeakMap(); // measured once per file
export function measure(json, bin) {
  if (kept.has(json)) return kept.get(json);
  const g = bin && new GlbEditor({ json, bin }), worlds = restWorlds({ ...json, nodes: json.nodes ?? [] }), prims = [], seen = new Map();
  const [a, b, c, n, s] = Array.from({ length: 5 }, () => new THREE.Vector3());
  (json.nodes ?? []).forEach((node, i) => (json.meshes?.[node.mesh]?.primitives ?? []).forEach((p, k) => {
    const x = { node: i, m: node.mesh, p: k, material: p.material, triangles: triangleCount(json, p), skinned: node.skin !== undefined, normals: p.attributes.NORMAL !== undefined, area: 0, tiny: 0, straight: 1 };
    prims.push(x);
    if (!g || (p.mode ?? 4) !== 4 || !x.triangles) return;
    let own = seen.get(p);
    if (!own) seen.set(p, own = { at: asFloats({ a: g.read(p.attributes.POSITION), normalized: json.accessors[p.attributes.POSITION].normalized }), index: p.indices === undefined ? null : g.read(p.indices),
      normal: x.normals && json.materials?.[p.material]?.doubleSided ? asFloats({ a: g.read(p.attributes.NORMAL), normalized: json.accessors[p.attributes.NORMAL].normalized }) : null });
    let world = worlds[i];
    const skin = json.skins?.[node.skin];
    if (skin) world = worlds[skin.joints[0]].clone().multiply(new THREE.Matrix4().fromArray(skin.inverseBindMatrices === undefined ? new THREE.Matrix4().elements : asFloats({ a: g.read(skin.inverseBindMatrices) })));
    const size = world.getMaxScaleOnAxis(), { at, index, normal } = own, step = Math.ceil(x.triangles / 40000); // a sample is enough for a share
    let area = 0, tiny = 0, along = 0, looked = 0;
    for (let t = 0; t < x.triangles; t += step) {
      const [u, v, w] = [0, 1, 2].map(q => index ? index[t * 3 + q] : t * 3 + q);
      a.fromArray(at, u * 3); b.fromArray(at, v * 3); c.fromArray(at, w * 3);
      if (Math.max(a.distanceTo(b), b.distanceTo(c), c.distanceTo(a)) * size < 0.01) tiny++;
      n.subVectors(b, a).cross(c.sub(a));
      const big = n.length();
      area += big / 2; looked++;
      if (normal && big) along += big * Math.abs(n.divideScalar(big).dot(s.fromArray(normal, u * 3).normalize()));
    }
    x.area = area * step * size * size; x.tiny = tiny / looked * x.triangles;
    if (normal && area) x.straight = along / area / 2;
  }));
  const wanted = new Set(), look = x => { for (const [k, v] of Object.entries(x ?? {})) { if (k === 'extras' || !v || typeof v !== 'object') continue; if (/Texture$/.test(k) && v.index !== undefined) wanted.add(v.index); look(v); } };
  look(json.materials);
  const files = new Set([...wanted].map(t => json.textures?.[t]).filter(Boolean).map(t => Object.values(t.extensions ?? {}).find(e => e.source !== undefined)?.source ?? t.source).filter(i => i !== undefined));
  const pictures = [...files].map(i => {
    const { bufferView, name } = json.images[i], v = json.bufferViews?.[bufferView], from = v?.byteOffset ?? 0, size = bin && v && pictureSize(bin.subarray(from, from + v.byteLength));
    return { name: name || `Picture ${i + 1}`, size, memory: size ? size[0] * size[1] * 4 * 1.33 : 0 };
  }).sort((x, y) => y.memory - x.memory);
  const out = { prims, pictures, memory: pictures.reduce((x, y) => x + y.memory, 0) };
  kept.set(json, out);
  return out;
}

/* ---------- judging ---------- */
// Answers rows for the panel: { title } or { state, name, value, note, fix: { label, to, part } or { label, fix, parts } or { label, undo } }
export function audit({ json, bin, source, size, triangles, joints: more = 0, defs = [], parts = [], shorter, images, doc, world }, exported) {
  const { prims, pictures, memory } = measure(json, bin ?? source?.bin), nodes = json.nodes ?? [], materials = json.materials ?? [], clip = json.animations?.[0];
  const now = exported ? null : doc, key = i => (exported ? partOfMaterial(json, i, defs) : defs[i]?.name) ?? materials[i]?.name ?? 'Unnamed part', label = k => parts.find(p => p.key === k)?.label ?? k, known = k => parts.some(p => p.key === k);
  const count = x => !exported && shorter?.get(`${x.m}/${x.p}`)?.length / 3 || x.triangles;
  const byPart = new Map();
  for (const x of prims) { const k = key(x.material), t = byPart.get(k) ?? byPart.set(k, { key: k, triangles: 0, area: 0 }).get(k); t.triangles += count(x); t.area += x.area; }
  const partsOf = test => [...new Set(prims.filter(x => test(materials[x.material] ?? {}, x)).map(x => key(x.material)))], sum = (list, f) => list.reduce((n, x) => n + f(x), 0);
  const stops = [], costs = [];
  const stop = (name, value, note, fix, state = 'warn') => stops.push({ state, name, value, note, fix }), cost = (score, name, value, note, fix) => costs.push({ score, state: 'warn', name, value, note, fix });
  const pointers = (json.animations ?? []).flatMap(a => a.channels.map(c => c.target.extensions?.[POINTER]?.pointer ?? ''));

  /* what MEs may not play */
  const used = new Set([...json.extensionsUsed ?? [], ...json.extensionsRequired ?? []]), must = new Set(json.extensionsRequired);
  for (const e of used) {
    const what = REFUSED[e], can = /variants|iridescence/.test(e) && !exported;
    if (what) stop(must.has(e) ? 'MEs will not load this file' : 'MEs leaves something out', '', `The file ${must.has(e) ? 'insists on' : 'uses'} ${what}, and MEs does not know that.`, can ? { label: 'Take it out', fix: 'unknown' } : null, must.has(e) ? 'bad' : 'warn');
    else if (!KNOWN.test(e) && must.has(e)) stop('Unknown extra', '', `The file insists on ${e}. Nobody has tested that in MEs, so it may not load.`);
  }
  let moving = 0, alive = false, movers = new Set();
  if (world) {
    movers = new Set(clip?.channels.filter(c => /^(translation|rotation|scale)$/.test(c.target.path)).map(c => c.target.node));
    moving = movers.size + (exported ? 0 : more);
    alive = !!clip || !exported && (more > 0 || Object.values(doc?.looks ?? {}).some(l => l.effect || l.pattern));
    if (alive && materials.length > 33) stop('Many materials', whole(materials.length), 'With more than about 33 materials all movement can stop in MEs. Join some of them.', { label: 'Go to Make it lighter', to: 'lighten' });
    if (moving > 128) stop('Many moving parts', whole(moving), 'With more than about 128 moving parts some or all movement can stop in MEs.', nodes.some(n => /^Particle_/.test(n.name)) || doc?.swarms?.length ? { label: 'Use fewer particles', to: 'extras' } : null);
    const morphing = new Set(clip?.channels.filter(c => c.target.path === 'weights').map(c => c.target.node)), still = [...morphing].filter(i => nodes[i]?.skin === undefined).length;
    if (still) stop('Shape changes stand still', many(still, 'shape'), 'MEs plays changing shapes only when the shape also has bones. In the 3D program, move it with a bone instead.');
    const hidden = nodes.filter(n => n.extensions?.[HIDE]).length;
    if (json.skins?.length && (hidden || pointers.some(p => p.includes(HIDE)))) stop('Bones may stand still', '', 'The file switches shapes on and off, and MEs then skips movement by bones. In the 3D program, shrink a shape to nothing instead of hiding it.');
    const lamps = json.extensions?.KHR_lights_punctual?.lights?.length ?? 0;
    if (lamps) stop('Lamps inside the file', many(lamps, 'lamp'), 'MEs ignores them. Light that is painted onto the object does show.', { label: 'Paint the light in the World tab', to: 'light' });
    const extra = (json.animations?.length ?? 0) - 1;
    if (extra > 0) stop('Animations that never play', whole(extra), `MEs plays only the first one${clip.name ? `, "${clip.name}"` : ''}. The others just make the file bigger.`, exported ? null : { label: 'Leave the others out', fix: 'clips' });
    const plain = partsOf((m, x) => !x.normals && x.triangles && !m.extensions?.KHR_materials_unlit);
    if (plain.length) stop('Light data is missing', many(plain.length, 'part'), `${some(plain.map(label))}: the file does not say which way the surface faces, so the light may look wrong.`, exported ? null : { label: 'Add it', fix: 'normals' });
    // Normals that point away from the surface are common on leaf cards. MEs flips them on the back side, which then looks up from the ground and gets no light.
    const dark = partsOf((m, x) => m.doubleSided && !m.extensions?.KHR_materials_unlit && x.normals && x.straight < 0.6);
    if (dark.length) stop('Dark from behind', some(dark.map(label), 2), 'These cards are drawn on both sides, and in a game test the backs were almost black. Real back sides looked right there, but they double the triangles of these cards.', exported || !dark.every(known) ? null : { label: 'Add real back sides', fix: 'backs', parts: dark });
    sounds(json, nodes, stop);
  }

  /* what costs frames */
  const go = k => known(k) ? { label: 'Show this part', to: 'part', part: k } : null, all = triangles ?? sum(prims, count), surface = sum(prims, x => x.area);
  const seen = partsOf((m, x) => x.triangles && (m.alphaMode === 'BLEND' || m.extensions?.[GLASS])), through = prims.filter(x => seen.includes(key(x.material))), share = surface ? sum(through, x => x.area) / surface : 0, first = [...seen].sort((a, b) => byPart.get(b).area - byPart.get(a).area)[0];
  const leaves = exported || !images ? [] : partsOf((m, x) => x.triangles && hardEdges(m, images));
  if (seen.length && (world ? share > 0.03 || sum(through, count) > 2000 : share > 0.25)) cost(0.4 + share + sum(through, count) * 4e-6, 'See-through parts', bin || source ? `${Math.max(1, Math.round(share * 100))}% of the surface` : many(seen.length, 'part'),
    `${some(seen.map(label))}. Everything behind them is drawn too, and they can show in the wrong order. ${leaves.length ? 'Leaves look nearly the same with hard edges.' : 'Use them only where you need them.'}`, world && leaves.length ? { label: 'Give leaves hard edges', fix: 'edges', parts: leaves } : go(first));
  const large = pictures.filter(p => p.size && Math.max(...p.size) > 4096), heavy = memory > 268435456;
  if (large.length || heavy) cost(0.2 + memory / 1e9, 'Big pictures', megabytes(memory), `The biggest is ${pictures[0].size.join(' x ')}. This is an estimate of the graphics memory it fills in the game. Pictures above 4096 are rarely worth it.`, { label: 'Make them smaller', to: 'lighten' });
  if (!world) return costs.sort((a, b) => b.score - a.score).concat(stops);

  const top = [...byPart.values()].filter(p => p.triangles).sort((a, b) => b.triangles - a.triangles), draws = prims.filter(x => x.triangles).length, shadow = castsShadow(json, now);
  if (all > 50000 && top.length > 1) cost(all * 5e-6, 'Most triangles', `${Math.round(top[0].triangles / sum(top, p => p.triangles) * 100)}% in one part`, `${top.slice(0, 3).map(p => `${label(p.key)} ${whole(p.triangles)}`).join(', ')}. Every triangle is drawn in every frame, so start with the first one.`, go(top[0].key));
  else if (all > 50000) cost(all * 5e-6, 'Many triangles', whole(all), 'Every triangle is drawn in every frame. Flat areas often need far fewer.', exported ? null : { label: 'Use fewer triangles', to: 'fewer' });
  const up = parentsOf({ nodes }), moved = i => i !== undefined && (movers.has(i) || moved(up[i])), drawn = prims.filter(x => x.triangles), still = drawn.filter(x => !moved(x.node));
  const least = drawn.length - still.length + new Set(still.map(x => `${x.material}|${nodes[x.node].skin}`)).size; // when everything that can be joined is joined
  if (draws > 60) cost(draws * 0.004, 'Many separate shapes', whole(draws), `Each one is an extra order to the graphics card. ${least < draws * 0.7 ? `Joining those that stand still and look the same would leave about ${whole(least)}.` : 'They move or look different, so few of them can be joined.'}`, least < draws * 0.7 ? { label: 'Go to Make it lighter', to: 'lighten' } : null);
  const tiny = sum(prims, x => x.tiny * count(x) / (x.triangles || 1));
  if (tiny > 20000 && tiny > all * 0.25) cost(tiny * 3e-6, 'Tiny triangles', whole(tiny), 'They are smaller than 1 cm. From a few steps away nobody can see them.', exported ? null : { label: 'Use fewer triangles', to: 'fewer' });
  if (shadow && all > 50000) cost(all * 2.5e-6, 'Casts a shadow', 'Yes', 'A game usually draws an object once more for its shadow. How much that costs in MEs is not measured.', { label: 'Go to the shadow switch', to: 'shadow' });
  const flag = nodes.map(n => n.extras?.mes_collision ?? json.scenes?.[json.scene ?? 0]?.extras?.mes_collision ?? true), solid = new Map();
  for (const x of prims) if ((now && chosen(now, key(x.material))) ?? flag[x.node]) solid.set(key(x.material), (solid.get(key(x.material)) ?? 0) + count(x));
  const dense = [...solid].filter(([k, n]) => n > 30000 || n > 3000 && /plant|leaf|leaves|grass|flower|bush|ivy|foliage/i.test(k)).sort((a, b) => b[1] - a[1]);
  if (dense.length) cost(sum(dense, d => d[1]) * 1.5e-6, 'Solid parts with many triangles', some(dense.map(d => label(d[0])), 2), `The game has to check players against ${whole(sum(dense, d => d[1]))} triangles. What that costs is not measured. Plants and decoration rarely need it.`, { label: 'Go to the collision switches', to: 'solid' });
  const double = partsOf((m, x) => m.doubleSided && x.triangles), backs = sum(prims.filter(x => materials[x.material]?.doubleSided), count);
  if (backs > 50000) cost(backs * 1e-6, 'Drawn on both sides', many(double.length, 'part'), 'The inside of closed shapes is drawn although nobody sees it. In the 3D program, switch on "backface culling" for them.');

  /* the headline */
  // Tests fit one straight line: 0.13 ms for a small patch, 1.0 for 187,000 triangles, 1.6 for 280,000 and 2.1 for 390,000.
  const ms = 0.1 + all * 5.1e-6, level = Math.min(2, (all > 250000 ? 2 : all > 60000 ? 1 : 0) + (draws > 300 ? 1 : 0)), more2 = draws > 300 ? ' It counts one step heavier because of its many separate shapes, which no test has measured.' : '';
  const bones = new Set((json.skins ?? []).flatMap(s => s.joints)).size, mb = size / 1048576;
  const near = all < 15000 ? 'a plant patch with 2,000 to 10,000 triangles cost about 0.13 ms.' : all < 230000 ? 'a building with 187,000 triangles cost about 1.0 ms.' : all < 330000 ? 'plants with 280,000 triangles and see-through leaves cost about 1.6 ms.' : 'a building with 390,000 triangles cost about 2.1 ms.';
  const fact = (name, value, note, state = 'good') => ({ state, name, value, note });
  const rows = [
    fact('Your object is', ['Light', 'Fine', 'Heavy'][level], `${all > 420000 ? 'It has more triangles than anything measured so far.' : `By its triangles it may take ${ms < 0.3 ? 'less than 0.3' : `about ${ms.toFixed(1)}`} ms of each frame. At 60 frames per second there are 16.7 ms for everything.`} Measured on one player's PC: ${near}${more2}`, level === 2 ? 'warn' : 'good'),
  ];
  const fixed = Object.keys(now?.audit?.fixes ?? {}).filter(k => FIXES[k]).map(k => ({ state: 'good', name: FIXES[k].name, value: 'Fixed here', note: FIXES[k].note, fix: { label: 'Undo this fix', undo: k } }));
  if (stops.length) rows.push({ title: 'May not work in MEs' }, ...stops.sort((a, b) => (b.state === 'bad') - (a.state === 'bad')));
  if (costs.length) rows.push({ title: 'What probably costs the most, biggest first' }, ...costs.sort((a, b) => b.score - a.score));
  if (fixed.length) rows.push({ title: 'Your fixes' }, ...fixed);
  rows.push({ title: 'What is inside' },
    fact('Triangles', whole(all), 'World objects have no limit, but fewer run smoother.'),
    fact('Materials', whole(materials.length), alive ? 'An animated object can stand still with more than about 33.' : 'The limit of about 33 counts only for objects that move.', alive && materials.length > 33 ? 'warn' : 'good'),
    fact('Moving parts', whole(moving), 'MEs plays up to about 128.', moving > 128 ? 'warn' : 'good'),
    ...bones ? [fact('Bones', whole(bones), 'MEs takes up to 256.', bones > 256 ? 'warn' : 'good')] : [],
    ...pictures.length ? [fact('Pictures', whole(pictures.length), memory ? `They fill ${megabytes(memory)} of graphics memory. This is an estimate.` : 'Their size could not be read.')] : [],
    fact('File size', `${mb.toFixed(1)} MB`, mb <= 25 ? 'Small enough for every MEs account.' : mb <= 100 ? 'Over 25 MB needs MEs premium.' : 'MEs takes up to 100 MB with premium.', mb <= 25 ? 'good' : mb <= 100 ? 'warn' : 'bad'));
  return rows;
}

function sounds(json, nodes, stop) {
  if (['MSFT_audio_emitter', 'OMI_audio_emitter'].some(e => json.extensionsUsed?.includes(e))) stop('Sound MEs cannot play', '', 'The sound is saved in an old way. Add the song again here.', { label: 'Open the Music tab', to: 'music' });
  const x = json.extensions?.[SOUND], here = x && new Set([...nodes, ...json.scenes ?? []].flatMap(n => { const e = n.extensions?.[SOUND]; return e ? e.emitters ?? [e.emitter] : []; }));
  (x?.emitters ?? []).forEach((e, i) => {
    const list = (e.sources ?? []).map(s => x.sources?.[s] ?? {}), loud = (e.gain ?? 1) * Math.max(0, ...list.map(s => s.gain ?? 1)), p = e.positional ?? {}, full = p.refDistance ?? 1, far = p.maxDistance;
    const say = !here.has(i) ? ['Not placed', 'It hangs on nothing in the file, so nobody will hear it.'] : !list.length || !loud && !JSON.stringify(json.animations ?? []).includes('/gain') ? ['Silent', 'Its volume is 0, so nobody will hear it.']
      : list.every(s => !(s.autoplay ?? s.autoPlay)) ? ['Does not start', 'It is not set to start by itself.'] : loud > 1 ? [`${Math.round(loud * 100)}%`, 'It is louder than the song itself, which can sound broken and annoy others.']
      : e.type === 'global' ? ['Everywhere', 'It plays at the same volume at any distance.'] : (p.distanceModel ?? 'inverse') !== 'linear' ? ['Fades slowly', 'It gets quieter with distance but may never be fully silent.'] : !far ? ['No end', 'It has no distance where it stops.']
      : far > 60 ? [`${Math.round(far)} m`, 'People very far away will hear it.'] : full >= far ? ['Sudden stop', 'It stays at full volume and then cuts off, because both distances are the same.'] : null;
    if (say) stop('Sound', say[0], `${say[1]} A song added here gets good values.`, { label: 'Open the Music tab', to: 'music' });
  });
}

/* ---------- repairs ---------- */
const FIXES = {
  unknown: { name: 'Unknown extras', note: 'What MEs does not know was taken out.' },
  clips: { name: 'Animations', note: 'Only the first one is kept.' },
  normals: { name: 'Light data', note: 'Every triangle now knows which way it faces.' },
  backs: { name: 'Back sides', note: 'These cards now have real back sides.' },
  edges: { name: 'Hard edges', note: 'Leaves are now cut out instead of see-through.' },
};
// Leaves saved as see-through although their picture is nearly all "there" or "not there".
function hardEdges(m, images) {
  const i = m.pbrMetallicRoughness?.baseColorTexture?.index, image = images[i];
  if (m.alphaMode !== 'BLEND' || !image?.width || (m.pbrMetallicRoughness.baseColorFactor?.[3] ?? 1) < 0.9 || m.extensions?.[GLASS]) return false;
  const known = hardEdges.known ??= new WeakMap();
  if (!known.has(image)) {
    const c = Object.assign(document.createElement('canvas'), { width: 256, height: 256 }), g = c.getContext('2d', { willReadFrequently: true });
    g.imageSmoothingEnabled = false; g.drawImage(image, 0, 0, 256, 256); // single dots, not their average
    const d = g.getImageData(0, 0, 256, 256).data;
    let clear = 0, soft = 0;
    for (let k = 3; k < d.length; k += 4) if (d[k] < 26) clear++; else if (d[k] < 230) soft++;
    known.set(image, clear > 3000 && soft < (65536 - clear) * 0.3);
  }
  return known.get(image);
}
function repair({ json, bin }, doc) {
  const { fixes } = doc.audit, g = new GlbEditor({ json, bin }), out = g.json, names = new Map();
  const named = out.materials.map((m, i) => { const name = m.name || `Material ${i + 1}`, n = (names.get(name) ?? 0) + 1; names.set(name, n); return n > 1 ? `${name} (${n})` : name; }); // as in avatar.js
  const prims = out.meshes.flatMap(m => m.primitives), flat = new Map(), of = list => new Set(named.flatMap((n, i) => list?.includes?.(n) ? [i] : []));
  if (fixes.unknown) {
    const drop = Object.keys(REFUSED), clean = x => { if (!x?.extensions) return; for (const e of drop) delete x.extensions[e]; if (!Object.keys(x.extensions).length) delete x.extensions; };
    [out, ...out.materials, ...prims].forEach(clean);
    for (const k of ['extensionsUsed', 'extensionsRequired']) if (out[k]) { out[k] = out[k].filter(e => !drop.includes(e)); if (!out[k].length) delete out[k]; }
  }
  if (fixes.clips && out.animations) out.animations.length = 1;
  if (fixes.normals) for (const p of prims) if (p.attributes.NORMAL === undefined && (p.mode ?? 4) === 4) {
    const data = readPrim(g, p), pick = x => { const a = new x.a.constructor(data.index.length * x.n); data.index.forEach((v, i) => { for (let k = 0; k < x.n; k++) a[i * x.n + k] = x.a[v * x.n + k]; }); return { ...x, a }; }; // no shared corners: every triangle is flat
    const attrs = Object.fromEntries(Object.entries(data.attrs).map(([k, x]) => [k, pick(x)])), at = attrs.POSITION.a, normal = new Float32Array(at.length), [a, b, c] = [0, 1, 2].map(() => new THREE.Vector3());
    for (let i = 0; i < at.length; i += 9) { a.fromArray(at, i); b.fromArray(at, i + 3).sub(a); c.fromArray(at, i + 6).sub(a); b.cross(c).normalize(); if (!b.lengthSq()) b.set(0, 1, 0); for (let k = 0; k < 9; k += 3) b.toArray(normal, i + k); }
    const index = Uint32Array.from({ length: data.index.length }, (_, i) => i);
    flat.set(p, index);
    Object.assign(p, writeShape(g, { attrs: { ...attrs, NORMAL: { a: normal, n: 3, type: 'VEC3' } }, targets: data.targets.map(t => Object.fromEntries(Object.entries(t).map(([k, x]) => [k, pick(x)]))), index, count: index.length }));
  }
  const cards = of(fixes.backs), leaves = of(fixes.edges);
  // The back is the same triangle turned round, with the light data of the front. That is what looked right in the game.
  for (const p of prims) if (cards.has(p.material) && (p.mode ?? 4) === 4) {
    const { count } = out.accessors[p.attributes.POSITION], index = flat.get(p) ?? (p.indices === undefined ? Uint32Array.from({ length: count }, (_, i) => i) : g.read(p.indices));
    const both = new (count < 65535 ? Uint16Array : Uint32Array)(index.length * 2);
    both.set(index);
    for (let i = 0; i < index.length; i += 3) both.set([index[i], index[i + 2], index[i + 1]], index.length + i);
    p.indices = g.accessor(both, 'SCALAR');
  }
  for (const i of cards) out.materials[i].doubleSided = false;
  for (const i of leaves) Object.assign(out.materials[i], { alphaMode: 'MASK', alphaCutoff: 0.5 });
  g.dropUnused();
  return g.toBlob();
}

export const auditFeature = {
  id: 'audit',
  blank: () => ({ fixes: {} }),
  step: { key: doc => { const f = doc.audit?.fixes; return f && Object.keys(f).length ? JSON.stringify(f) : ''; }, run: (source, doc) => repair(source, doc) },
};

/* ---------- the button of a row ---------- */
const PLACES = { lighten: ['check', '#lightenCard'], fewer: ['check', '#fewerCard'], solid: ['place', '#solidCard'], shadow: ['place', '#shadowCard'], light: ['place', '#lightCard'], music: ['music'], extras: ['extras'] };
export function fixButton(app, fix) {
  const b = button(fix.label, async () => {
    document.getElementById('done').close();
    if (fix.fix || fix.undo) {
      app.say('Repairing…'); await app.breath();
      const { doc } = app.state;
      app.act(() => { const fixes = { ...doc.audit?.fixes }; if (fix.undo) delete fixes[fix.undo]; else fixes[fix.fix] = fix.parts ? [...new Set([...fixes[fix.fix] ?? [], ...fix.parts])] : true; doc.audit = { ...doc.audit, fixes }; });
      await app.sync(); app.draw('check');
      return app.say('');
    }
    if (fix.to === 'part') { app.state.tool.kind = 'part'; app.state.open = fix.part; app.draw('look'); app.setTab('look'); app.state.live.mark(fix.part); return document.querySelector('#tab-look .part.open')?.scrollIntoView({ block: 'start' }); }
    const [tab, spot] = PLACES[fix.to];
    app.setTab(tab);
    (spot && document.querySelector(spot))?.scrollIntoView({ block: 'center' });
  }, 'quiet');
  // "Make it lighter" is a tool of its own. Its card is drawn after these rows.
  if (fix.to === 'lighten') queueMicrotask(() => { b.hidden = !document.querySelector(PLACES.lighten[1]); });
  return b;
}
