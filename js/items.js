// A few things to wear for visitors without a .glb of their own. Built here as small GLB files, so the rest of the editor treats them like any other.
import * as THREE from 'three';
import { GlbEditor } from './glb.js';

// Colours are as on screen. glow is emission in the same colour.
const M = {
  sheet: { colour: '#ccd8ee', rough: 0.6, glow: 0.06 }, ink: { colour: '#1b1a24', rough: 0.15 }, blush: { colour: '#ff9db4', rough: 0.7, glow: 0.12 }, shine: { colour: '#ffffff', rough: 0.3, glow: 0.7 },
  gold: { colour: '#ffc93d', rough: 0.3, glow: 0.3, coat: 0.7 }, halo: { colour: '#ffd766', rough: 0.3, glow: 1 }, love: { colour: '#ff3f74', rough: 0.22, glow: 0.16, coat: 1 },
  fur: { colour: '#5d6473', rough: 0.85 }, soft: { colour: '#f1ece6', rough: 0.85 }, pink: { colour: '#f39bad', rough: 0.6 }, eye: { colour: '#f5b83d', rough: 0.12, glow: 0.22 },
  edge: { colour: '#17254f', rough: 0.5 }, wing: { colour: '#3ea8ff', rough: 0.35, glow: 0.45 }, tip: { colour: '#c6efff', rough: 0.4, glow: 0.5 },
};
export const ITEMS = { ghost: 'Ghost', cat: 'Cat', butterfly: 'Butterfly', star: 'Star', heart: 'Heart', halo: 'Halo' };
// Where each one goes first, and how it moves there.
export const FIRST = { ghost: 'around', cat: 'leftShoulder', butterfly: 'around', star: 'leftHand', heart: 'chest', halo: 'head' };

const ball = (x, y, z, wide = 16, high = 10) => new THREE.SphereGeometry(1, wide, high).scale(x, y, z);
const soft = g => { g.computeVertexNormals(); return g; };
// Rows of points, each row closed to a ring.
function rings(rows) {
  const n = rows[0].length, g = new THREE.BufferGeometry(), index = [];
  for (let r = 0; r + 1 < rows.length; r++) for (let i = 0; i < n; i++) { const a = r * n + i, b = r * n + (i + 1) % n; index.push(a, a + n, b, b, a + n, b + n); }
  const p = Float32Array.from(rows.flat(2)), a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  let inside = 0; // below zero when the triangles look inwards
  for (let i = 0; i < index.length; i += 3) inside += a.fromArray(p, index[i] * 3).dot(b.fromArray(p, index[i + 1] * 3).cross(c.fromArray(p, index[i + 2] * 3)));
  if (inside < 0) index.reverse();
  g.setAttribute('position', new THREE.BufferAttribute(p, 3)); g.setIndex(index);
  return soft(g);
}
// A flat outline (anticlockwise), blown up like a cushion.
function cushion(line, deep, [cx, cy] = [0, 0]) {
  const at = (s, z) => line.map(([x, y]) => [cx + (x - cx) * s, cy + (y - cy) * s, z]), steps = [0.0005, 0.35, 0.62, 0.82, 0.95];
  return rings([...steps.map(s => at(s, deep * Math.sqrt(1 - s * s))), at(1, 0), ...steps.reverse().map(s => at(s, -deep * Math.sqrt(1 - s * s)))]);
}
const circle = (n, f) => Array.from({ length: n }, (_, i) => f(2 * Math.PI * i / n));
function flat(line, y) { // a thin leaf that is seen from both sides
  if (line.reduce((n, [x, z], i) => { const [u, w] = line[(i + 1) % line.length]; return n + x * w - u * z; }, 0) < 0) line = [...line].reverse();
  const P = [], N = [], from = line[0];
  for (let i = 1; i + 1 < line.length; i++) for (const [s, set] of [[1, [from, line[i + 1], line[i]]], [-1, [from, line[i], line[i + 1]]]]) for (const [x, z] of set) { P.push(x, y * s, z); N.push(0, s, 0); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(Float32Array.from(P), 3)); g.setAttribute('normal', new THREE.BufferAttribute(Float32Array.from(N), 3));
  g.setIndex(P.filter((_, i) => i % 3 === 0).map((_, i) => i));
  return g;
}

// add(shape, material, x, y, z, turns, node)
const MAKE = {
  ghost(add) {
    const n = 40, row = (r, y, wave = 0) => circle(n, a => [Math.sin(a) * r * (1 + wave * 0.5 * Math.cos(a * 7)), y + wave * Math.cos(a * 7), Math.cos(a) * r * 0.92]);
    add(rings([row(0.005, 0.5), row(0.12, 0.485), row(0.24, 0.43), row(0.33, 0.33), row(0.375, 0.19), row(0.385, 0.04), row(0.39, -0.12, 0.01), row(0.41, -0.28, 0.035), row(0.45, -0.42, 0.06), row(0.38, -0.4, 0.05), row(0.2, -0.3), row(0.005, -0.27)]), 'sheet');
    for (const s of [1, -1]) {
      add(ball(0.13, 0.085, 0.09, 12, 8), 'sheet', s * 0.4, -0.02, 0.1, [0, -s * 0.5, s * 0.6]);
      add(ball(0.052, 0.082, 0.03, 12, 8), 'ink', s * 0.125, 0.15, 0.318, [-0.12, s * 0.36, 0]);
      add(ball(0.017, 0.02, 0.012, 8, 6), 'shine', s * 0.125 + 0.018, 0.185, 0.343);
      add(ball(0.05, 0.028, 0.015, 10, 6), 'blush', s * 0.215, 0.05, 0.29, [0, s * 0.65, 0]);
    }
    add(ball(0.03, 0.04, 0.02, 10, 6), 'ink', 0, 0.045, 0.347);
  },
  star(add) {
    const line = circle(50, a => { const k = Math.abs((a * 5 / (2 * Math.PI) + 0.5) % 1 - 0.5) * 2, r = 0.5 - 0.235 * Math.sin(k * Math.PI / 2) ** 0.85; return [-Math.sin(a) * r, Math.cos(a) * r]; });
    add(cushion(line, 0.17), 'gold');
    for (const s of [1, -1]) { add(ball(0.03, 0.048, 0.02, 10, 8), 'ink', s * 0.09, 0.035, 0.158, [0, s * 0.25, 0]); add(ball(0.01, 0.013, 0.008, 6, 5), 'shine', s * 0.09 + 0.01, 0.056, 0.176); add(ball(0.034, 0.018, 0.012, 8, 6), 'blush', s * 0.165, -0.025, 0.14, [0, s * 0.4, 0]); }
    add(new THREE.TorusGeometry(0.032, 0.009, 6, 10, Math.PI), 'ink', 0, -0.005, 0.168, [0, 0, Math.PI]);
  },
  heart(add) {
    const line = circle(48, t => { const a = -t; return [16 * Math.sin(a) ** 3 / 34, (13 * Math.cos(a) - 5 * Math.cos(2 * a) - 2 * Math.cos(3 * a) - Math.cos(4 * a) + 2.5) / 34]; });
    add(cushion(line, 0.2, [0, 0.03]), 'love');
  },
  halo(add) { add(new THREE.TorusGeometry(0.46, 0.04, 8, 48), 'halo', 0, 0, 0, [Math.PI / 2, 0, 0]); },
  cat(add) {
    add(ball(0.2, 0.25, 0.2), 'fur', 0, -0.23, -0.05); add(ball(0.12, 0.17, 0.08, 12, 8), 'soft', 0, -0.2, 0.09);
    add(ball(0.25, 0.21, 0.21, 20, 12), 'fur', 0, 0.16, 0.03);
    add(ball(0.1, 0.07, 0.07, 12, 8), 'soft', 0, 0.09, 0.2);
    for (const s of [1, -1]) {
      add(ball(0.075, 0.05, 0.1, 10, 8), 'soft', s * 0.09, -0.435, 0.12); add(ball(0.09, 0.12, 0.13, 10, 8), 'fur', s * 0.15, -0.37, -0.04);
      add(new THREE.ConeGeometry(0.09, 0.17, 10).scale(1, 1, 0.55), 'fur', s * 0.15, 0.37, 0.02, [0, 0, -s * 0.28]); add(new THREE.ConeGeometry(0.052, 0.11, 8).scale(1, 1, 0.4), 'pink', s * 0.147, 0.362, 0.055, [0.08, 0, -s * 0.28]);
      add(ball(0.054, 0.06, 0.03, 12, 8), 'eye', s * 0.105, 0.185, 0.21, [-0.05, s * 0.42, 0]); add(ball(0.029, 0.049, 0.015, 10, 8), 'ink', s * 0.108, 0.185, 0.236, [-0.05, s * 0.42, 0]); add(ball(0.012, 0.014, 0.008, 6, 5), 'shine', s * 0.108 + 0.012, 0.207, 0.25);
      for (const k of [0, 1]) add(new THREE.CylinderGeometry(0.004, 0.0025, 0.19, 4), 'soft', s * 0.2, 0.1 - k * 0.035, 0.2, [0, -s * 0.35, s * (1.45 + k * 0.22)]);
    }
    add(ball(0.022, 0.015, 0.015, 8, 6), 'pink', 0, 0.118, 0.268);
    const tail = new THREE.CatmullRomCurve3([[0.05, -0.42, -0.2], [0.24, -0.44, -0.2], [0.33, -0.42, 0], [0.25, -0.41, 0.17], [0.13, -0.42, 0.24]].map(p => new THREE.Vector3(...p)));
    add(new THREE.TubeGeometry(tail, 14, 0.042, 8), 'fur'); add(ball(0.052, 0.044, 0.044, 10, 8), 'soft', 0.12, -0.42, 0.242);
  },
  butterfly(add) {
    add(ball(0.028, 0.03, 0.13, 10, 8), 'edge', 0, 0, 0); add(ball(0.034, 0.034, 0.036, 10, 8), 'edge', 0, 0.005, 0.14);
    for (const s of [1, -1]) {
      add(new THREE.CylinderGeometry(0.004, 0.004, 0.16, 4), 'edge', s * 0.035, 0.03, 0.225, [1.25, 0, -s * 0.42]); add(ball(0.011, 0.011, 0.011, 6, 5), 'tip', s * 0.067, 0.055, 0.298);
      const way = list => list.map(([x, z]) => [x * s, z]), inner = (list, k, dx = 0, dz = 0) => { const m = [0, 1].map(j => list.reduce((n, p) => n + p[j], 0) / list.length); return list.map(p => [m[0] + (p[0] - m[0]) * k + dx, m[1] + (p[1] - m[1]) * k + dz]); };
      const upper = [[0.01, 0], [0.13, -0.03], [0.33, -0.01], [0.43, 0.08], [0.49, 0.22], [0.5, 0.33], [0.44, 0.38], [0.3, 0.34], [0.14, 0.21], [0.02, 0.07]], lower = [[0.01, 0.02], [0.02, -0.09], [0.09, -0.24], [0.19, -0.35], [0.27, -0.37], [0.34, -0.3], [0.36, -0.18], [0.31, -0.06], [0.18, -0.005]];
      const node = s > 0 ? 'left' : 'right';
      for (const [line, y] of [[upper, 0.004], [lower, 0.001]]) { add(flat(way(line), y), 'edge', 0, 0, 0, null, node); add(flat(way(inner(line, 0.76, -0.02)), y + 0.003), 'wing', 0, 0, 0, null, node); add(flat(way(inner(line, 0.36, -0.03)), y + 0.006), 'tip', 0, 0, 0, null, node); }
      for (const [x, z] of [[0.455, 0.3], [0.455, 0.2]]) add(flat(way(circle(8, a => [x + 0.014 * Math.cos(a), z + 0.014 * Math.sin(a)])), 0.011), 'tip', 0, 0, 0, null, node);
    }
  },
};

export function makeItem(kind) { // a File, as if the visitor had picked it
  const g = new GlbEditor({ json: { asset: { version: '2.0', generator: "REM's VRM Editor" }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ name: ITEMS[kind], children: [] }] }, bin: new Uint8Array(0) }), { json } = g, sets = new Map(), used = [];
  MAKE[kind]((shape, look, x = 0, y = 0, z = 0, turns = null, node = '') => {
    shape.applyMatrix4(new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(...turns ?? [0, 0, 0], 'YXZ')), new THREE.Vector3(1, 1, 1)));
    const { position: { array: p }, normal: { array: n } } = shape.attributes, byLook = sets.get(node) ?? sets.set(node, new Map()).get(node), s = byLook.get(look) ?? byLook.set(look, { P: [], N: [], I: [] }).get(look), first = s.P.length / 3;
    for (const v of p) s.P.push(v);
    for (const v of n) s.N.push(v);
    for (const i of shape.index.array) s.I.push(first + i);
  });
  const material = look => {
    if (!used.includes(look)) {
      const { colour, rough, glow, coat } = M[look], c = new THREE.Color(colour).toArray();
      used.push(look);
      json.materials.push({ name: look, pbrMetallicRoughness: { baseColorFactor: [...c, 1], metallicFactor: 0, roughnessFactor: rough }, ...glow && { emissiveFactor: c.map(v => v * glow) }, ...coat && { extensions: { KHR_materials_clearcoat: { clearcoatFactor: coat, clearcoatRoughnessFactor: 0.12 } } } });
      if (coat) g.uses('KHR_materials_clearcoat');
    }
    return used.indexOf(look);
  };
  const tilt = kind === 'butterfly' ? new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.6, 0, 0)).toArray() : null; // so that its wings show from the front
  if (tilt) json.nodes[0].rotation = tilt;
  for (const [node, byLook] of sets) {
    const primitives = [...byLook].map(([look, s]) => ({ material: material(look), attributes: { POSITION: g.accessor(Float32Array.from(s.P), 'VEC3'), NORMAL: g.accessor(Float32Array.from(s.N), 'VEC3') }, indices: g.accessor(Uint16Array.from(s.I), 'SCALAR') }));
    json.nodes[0].children.push(json.nodes.push({ name: node || 'body', mesh: json.meshes.push({ primitives }) - 1 }) - 1);
  }
  if (kind === 'butterfly') { // wing beats
    const N = 12, length = 0.6, input = g.accessor(Float32Array.from({ length: N + 1 }, (_, i) => length * i / N), 'SCALAR'), clip = { name: 'Flap', samplers: [], channels: [] };
    for (const [name, s] of [['left', 1], ['right', -1]]) {
      const turn = i => s * (0.45 + 0.75 * Math.sin(2 * Math.PI * i / N)), node = json.nodes.findIndex(n => n.name === name), q = i => [0, 0, Math.sin(turn(i) / 2), Math.cos(turn(i) / 2)];
      json.nodes[node].rotation = q(0);
      clip.channels.push({ sampler: clip.samplers.push({ input, output: g.accessor(Float32Array.from(Array.from({ length: N + 1 }, (_, i) => q(i)).flat()), 'VEC4'), interpolation: 'LINEAR' }) - 1, target: { node, path: 'rotation' } });
    }
    json.animations = [clip];
  }
  return new File([g.toBlob()], `${ITEMS[kind]}.glb`, { type: 'model/gltf-binary' });
}
