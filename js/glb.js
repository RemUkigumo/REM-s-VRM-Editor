// Reading and writing .glb / .vrm files. Nothing already in the file is moved or rewritten:
// new data goes after the old, so every index in the avatar stays valid.

const ARRAYS = { 5120: Int8Array, 5121: Uint8Array, 5122: Int16Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array };
export const SIZES = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 };
const pad = n => (4 - n % 4) % 4;

export function readGlb(buffer) {
  const v = new DataView(buffer);
  if (buffer.byteLength < 20 || v.getUint32(0, true) !== 0x46546c67) throw new Error('It is not a real .vrm or .glb file.');
  const jsonLength = v.getUint32(12, true), binStart = 20 + jsonLength + 8;
  const json = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 20, jsonLength)));
  const required = json.extensionsRequired ?? [];
  if (required.some(e => /draco|meshopt/i.test(e))) throw new Error('It is compressed (Draco or Meshopt). Save it again without compression.');
  if (json.buffers?.some(b => b.uri)) throw new Error('Its data is in separate files. Save it as one .glb file.');
  const bin = binStart <= buffer.byteLength
    ? new Uint8Array(buffer, binStart, Math.min(v.getUint32(binStart - 8, true), buffer.byteLength - binStart))
    : new Uint8Array(0);
  return { json, bin };
}

// A copy of a file that new things can be added to.
export class GlbEditor {
  constructor({ json, bin }) {
    this.json = structuredClone(json);
    this.bin = bin;
    this.pieces = [bin];
    this.length = bin.byteLength;
    for (const k of ['bufferViews', 'accessors', 'nodes', 'materials', 'meshes']) this.json[k] ??= [];
  }
  bytes(data) { // returns the offset
    const gap = pad(this.length);
    if (gap) { this.pieces.push(new Uint8Array(gap)); this.length += gap; }
    const at = this.length;
    this.pieces.push(data);
    this.length += data.byteLength;
    return at;
  }
  view(data, extra = {}) {
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    return this.json.bufferViews.push({ buffer: 0, byteOffset: this.bytes(bytes), byteLength: bytes.byteLength, ...extra }) - 1;
  }
  accessor(values, type, extra = {}) {
    const n = SIZES[type], min = Array(n).fill(Infinity), max = Array(n).fill(-Infinity);
    values.forEach((v, i) => { if (v < min[i % n]) min[i % n] = v; if (v > max[i % n]) max[i % n] = v; });
    const componentType = +Object.keys(ARRAYS).find(k => values instanceof ARRAYS[k]);
    return this.json.accessors.push({ bufferView: this.view(values), componentType, count: values.length / n, type, min, max, ...extra }) - 1;
  }
  read(index) { // only for data that was in the file from the start
    const a = this.json.accessors[index], n = SIZES[a.type], T = ARRAYS[a.componentType];
    const take = (viewIndex, offset, count, T, n) => {
      const view = this.json.bufferViews[viewIndex], size = n * T.BYTES_PER_ELEMENT, step = view.byteStride ?? size;
      const start = this.bin.byteOffset + (view.byteOffset ?? 0) + (offset ?? 0);
      if (step === size) return new T(this.bin.buffer.slice(start, start + count * size));
      const out = new T(count * n);
      for (let i = 0; i < count; i++) out.set(new T(this.bin.buffer.slice(start + i * step, start + i * step + size)), i * n);
      return out;
    };
    const out = a.bufferView === undefined ? new T(a.count * n) : take(a.bufferView, a.byteOffset, a.count, T, n);
    if (a.sparse) {
      const { count, indices, values } = a.sparse;
      const at = take(indices.bufferView, indices.byteOffset, count, ARRAYS[indices.componentType], 1);
      const v = take(values.bufferView, values.byteOffset, count, T, n);
      at.forEach((i, k) => out.set(v.subarray(k * n, k * n + n), i * n));
    }
    return out;
  }
  // Leaves out data that nothing points at any more, such as the triangles a smaller copy replaced.
  dropUnused() {
    const { json } = this, seen = new Set(), use = [];
    const each = f => {
      for (const m of json.meshes) for (const p of m.primitives) {
        if (p.indices !== undefined) p.indices = f(p.indices);
        for (const set of [p.attributes, ...p.targets ?? []]) if (!seen.has(set)) { seen.add(set); for (const k in set) set[k] = f(set[k]); }
      }
      for (const s of json.skins ?? []) if (s.inverseBindMatrices !== undefined) s.inverseBindMatrices = f(s.inverseBindMatrices);
      for (const a of json.animations ?? []) for (const s of a.samplers) if (!seen.has(s)) { seen.add(s); s.input = f(s.input); s.output = f(s.output); }
      for (const n of json.nodes) for (const [k, v] of Object.entries(n.extensions?.EXT_mesh_gpu_instancing?.attributes ?? {})) n.extensions.EXT_mesh_gpu_instancing.attributes[k] = f(v);
      seen.clear();
    };
    each(i => { use[i] = 1; return i; });
    let next = 0;
    const accessorAt = json.accessors.map((_, i) => use[i] ? next++ : -1);
    json.accessors = json.accessors.filter((_, i) => use[i]);
    each(i => accessorAt[i]);

    const holders = [], look = x => { // everything that says { bufferView: n }
      if (!x || typeof x !== 'object') return;
      if (Number.isInteger(x.bufferView)) holders.push(x);
      for (const v of Object.values(x)) look(v);
    };
    for (const [k, v] of Object.entries(json)) if (k !== 'extras') look(v);
    const views = [...new Set(holders.map(h => h.bufferView))].sort((a, b) => a - b), viewAt = new Map(views.map((v, i) => [v, i]));
    for (const h of holders) h.bufferView = viewAt.get(h.bufferView);
    let from = 0;
    const starts = this.pieces.map(p => { const at = from; from += p.byteLength; return at; }), old = this.pieces;
    this.pieces = []; this.length = 0;
    json.bufferViews = views.map(i => {
      const v = json.bufferViews[i], at = v.byteOffset ?? 0;
      let k = starts.length - 1;
      while (starts[k] > at || !old[k].byteLength) k--;
      return { ...v, byteOffset: this.bytes(old[k].subarray(at - starts[k], at - starts[k] + v.byteLength)) };
    });
  }
  uses(...names) {
    const used = this.json.extensionsUsed ??= [];
    for (const n of names) if (!used.includes(n)) used.push(n);
  }
  toBlob() {
    this.json.buffers = [{ byteLength: this.length }];
    const text = new TextEncoder().encode(JSON.stringify(this.json));
    const jsonPad = pad(text.length), binPad = pad(this.length);
    const jsonLength = text.length + jsonPad, binLength = this.length + binPad;
    const head = new Uint32Array([0x46546c67, 2, 28 + jsonLength + binLength, jsonLength, 0x4e4f534a]);
    return new Blob([head, text, ' '.repeat(jsonPad), new Uint32Array([binLength, 0x004e4942]), ...this.pieces, new Uint8Array(binPad)],
      { type: 'model/gltf-binary' });
  }
}
