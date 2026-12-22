// Reading and writing .glb / .vrm files. Nothing already in the file is moved or rewritten:
// new data goes after the old, so every index in the avatar stays valid.

const ARRAYS = { 5120: Int8Array, 5121: Uint8Array, 5122: Int16Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array };
const SIZES = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 };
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
    const out = new T(a.count * n);
    if (a.bufferView === undefined) return out;
    const view = this.json.bufferViews[a.bufferView], step = view.byteStride ?? n * T.BYTES_PER_ELEMENT;
    const start = this.bin.byteOffset + (view.byteOffset ?? 0) + (a.byteOffset ?? 0);
    for (let i = 0; i < a.count; i++) {
      const from = start + i * step;
      out.set(new T(this.bin.buffer.slice(from, from + n * T.BYTES_PER_ELEMENT)), i * n);
    }
    return out;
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
