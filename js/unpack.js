// Opens any .glb or .vrm. Compressed files are unpacked, and a mesh that stands in several places gets one copy per place,
// so that the rest of the editor only meets plain files. A file that is plain already stays as it is.
import { GlbEditor, readGlb } from './glb.js';
import { asFloats } from './geometry.js';

const MESHOPT = ['EXT_meshopt_compression', 'KHR_meshopt_compression'], DRACO = 'KHR_draco_mesh_compression', QUANT = 'KHR_mesh_quantization', GLOSS = 'KHR_materials_pbrSpecularGlossiness', COPIES = 'EXT_mesh_gpu_instancing';

export async function openGlb(buffer) { // answers { source, buffer }
  let source = readGlb(buffer);
  const uses = n => source.json.extensionsUsed?.includes(n);
  if (uses('KHR_texture_basisu')) throw new Error('Its pictures are saved as KTX2. Save it with PNG, JPEG or WebP pictures.');
  if (uses(COPIES)) throw new Error('It repeats one shape with "GPU instancing". Save it without that option.');
  const step = async change => {
    const g = new GlbEditor(source);
    await change(g);
    g.dropUnused();
    buffer = await g.toBlob().arrayBuffer(); source = readGlb(buffer);
  };
  if (MESHOPT.some(uses)) await step(unpackViews);
  if (uses(DRACO)) await step(unpackShapes);
  const { meshes = [], nodes = [] } = source.json, prims = meshes.flatMap(m => m.primitives), used = nodes.map(n => n.mesh).filter(m => m !== undefined);
  if (uses(QUANT) || uses(GLOSS) || new Set(used).size < used.length || prims.some(p => p.material === undefined)) await step(tidy);
  return { source, buffer };
}
function forget(json, ...names) {
  for (const k of ['extensionsUsed', 'extensionsRequired']) if (json[k]) { json[k] = json[k].filter(e => !names.includes(e)); if (!json[k].length) delete json[k]; }
}

/* ---------- Meshopt: whole blocks of data are packed ---------- */
async function unpackViews(g) {
  const { MeshoptDecoder } = await import('../vendor/meshopt_decoder.js');
  await MeshoptDecoder.ready;
  for (const v of g.json.bufferViews) {
    const x = MESHOPT.map(n => v.extensions?.[n]).find(Boolean);
    if (!x) continue;
    const out = new Uint8Array(x.count * x.byteStride), at = x.byteOffset ?? 0;
    MeshoptDecoder.decodeGltfBuffer(out, x.count, x.byteStride, g.bin.slice(at, at + x.byteLength), x.mode, x.filter);
    v.buffer = 0; v.byteOffset = g.bytes(out); v.byteLength = out.byteLength;
    for (const n of MESHOPT) delete v.extensions[n];
    if (!Object.keys(v.extensions).length) delete v.extensions;
  }
  forget(g.json, ...MESHOPT);
}

// Packing rounds the numbers; the pull of a corner's bones must still add up to 1.
export function evenOut(w) {
  for (let i = 0; i < w.length; i += 4) { const sum = w[i] + w[i + 1] + w[i + 2] + w[i + 3]; if (sum) for (let k = 0; k < 4; k++) w[i + k] /= sum; else w[i] = 1; }
  return w;
}

/* ---------- Draco: every shape is packed ---------- */
let draco;
const loadDraco = () => draco ??= new Promise((ok, no) => {
  const s = Object.assign(document.createElement('script'), { src: new URL('../vendor/draco_decoder.js', import.meta.url).href, onerror: () => { draco = null; no(new Error('The unpacker did not load. Check your connection.')); } });
  s.onload = () => { const made = window.DracoDecoderModule({ onModuleLoaded: m => ok({ m }) }); made?.catch?.(no); };
  document.head.append(s);
});
const KINDS = { 5120: ['DT_INT8', Int8Array], 5121: ['DT_UINT8', Uint8Array], 5122: ['DT_INT16', Int16Array], 5123: ['DT_UINT16', Uint16Array], 5125: ['DT_UINT32', Uint32Array], 5126: ['DT_FLOAT32', Float32Array] };
async function unpackShapes(g) {
  const { m } = await loadDraco(), { json } = g, decoder = new m.Decoder();
  const take = (T, count, read) => { // memory of the unpacker is copied out right away
    const bytes = count * T.BYTES_PER_ELEMENT, at = m._malloc(bytes);
    read(bytes, at);
    const out = new T(m.HEAPF32.buffer.slice(at, at + bytes));
    m._free(at);
    return out;
  };
  const put = (i, a) => { const old = json.accessors[i]; json.accessors[i] = { ...old, bufferView: g.view(a), byteOffset: 0, count: a.length / { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }[old.type] }; };
  for (const p of json.meshes.flatMap(x => x.primitives)) {
    const x = p.extensions?.[DRACO];
    if (!x) continue;
    const v = json.bufferViews[x.bufferView], at = v.byteOffset ?? 0, bytes = new Int8Array(g.bin.slice(at, at + v.byteLength).buffer), mesh = new m.Mesh();
    if (!decoder.DecodeArrayToMesh(bytes, bytes.length, mesh).ok()) throw new Error('Its Draco data is damaged.');
    const points = mesh.num_points(), faces = mesh.num_faces() * 3;
    for (const [name, id] of Object.entries(x.attributes)) {
      const i = p.attributes[name], a = decoder.GetAttributeByUniqueId(mesh, id), [kind, T] = KINDS[json.accessors[i].componentType];
      const values = take(T, points * a.num_components(), (size, to) => decoder.GetAttributeDataArrayForAllPoints(mesh, a, m[kind], size, to));
      if (/^WEIGHTS/.test(name) && T === Float32Array) evenOut(values);
      put(i, values);
    }
    if (p.indices !== undefined) { json.accessors[p.indices].componentType = 5125; put(p.indices, take(Uint32Array, faces, (size, to) => decoder.GetTrianglesUInt32Array(mesh, size, to))); }
    m.destroy(mesh);
    delete p.extensions[DRACO];
    if (!Object.keys(p.extensions).length) delete p.extensions;
  }
  m.destroy(decoder);
  forget(json, DRACO);
}

/* ---------- plain numbers, one mesh per place, a material for everything ---------- */
function tidy(g) {
  const { json } = g, done = new Set(), seen = new Set();
  for (const p of json.meshes.flatMap(m => m.primitives)) {
    for (const set of [p.attributes, ...p.targets ?? []]) for (const [k, i] of Object.entries(set)) {
      const a = json.accessors[i];
      if (done.has(i) || a.componentType === 5126 || !(/^(POSITION|NORMAL|TANGENT)$/.test(k) || /^TEXCOORD/.test(k) && (!a.normalized || a.componentType % 2 === 0))) continue;
      done.add(i);
      json.accessors[i] = json.accessors[g.accessor(asFloats({ a: g.read(i), normalized: a.normalized }), a.type)];
    }
  }
  for (const n of json.nodes) if (n.mesh !== undefined) { if (seen.has(n.mesh)) n.mesh = json.meshes.push(structuredClone(json.meshes[n.mesh])) - 1; else seen.add(n.mesh); }
  let blank;
  for (const p of json.meshes.flatMap(m => m.primitives)) if (!json.extensions?.VRM) p.material ??= blank ??= json.materials.push({ name: 'Plain', pbrMetallicRoughness: { metallicFactor: 0, roughnessFactor: 0.8 } }) - 1;
  for (const m of json.materials) { // an old way to describe surfaces that MEs and this page do not draw
    const s = m.extensions?.[GLOSS];
    if (!s) continue;
    m.pbrMetallicRoughness = { baseColorFactor: s.diffuseFactor ?? [1, 1, 1, 1], ...s.diffuseTexture && { baseColorTexture: s.diffuseTexture }, metallicFactor: 0, roughnessFactor: Math.max(0.2, 1 - (s.glossinessFactor ?? 1) * (s.specularGlossinessTexture ? 0.5 : 1)) };
    delete m.extensions[GLOSS];
    if (!Object.keys(m.extensions).length) delete m.extensions;
  }
  forget(json, QUANT, GLOSS);
}
