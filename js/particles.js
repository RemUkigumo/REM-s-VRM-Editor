// Petals, bubbles, bats, snow and so on around the avatar. Small coloured shapes, each on its own joint.
import * as THREE from 'three';
import { cyclesFor, random } from './loop.js';

export const SWARMS = {
  petals: { label: 'Petals', colour: '#ffb3cf', size: 0.05, count: 10, seconds: 8 },
  bubbles: { label: 'Bubbles', colour: '#bfe9ff', size: 0.09, count: 8, seconds: 8 },
  bats: { label: 'Bats', colour: '#6a4cff', size: 0.16, count: 5, seconds: 8 },
  sparkles: { label: 'Sparkles', colour: '#fff0a0', size: 0.06, count: 12, seconds: 4 },
  snow: { label: 'Snow', colour: '#f4f9ff', size: 0.022, count: 14, seconds: 13 },
  leaves: { label: 'Falling leaves', colour: '#f08a2c', size: 0.09, count: 12, seconds: 10 },
  fireflies: { label: 'Fireflies', colour: '#ffe27a', size: 0.03, count: 14, seconds: 9 },
};
export const MOST = 24; // joints for all swarms together
export const newSwarm = kind => { const { label, ...v } = SWARMS[kind]; return { kind, spread: 0.6, glow: { sparkles: 0.8, bats: 0.35, snow: 0.25, fireflies: 1 }[kind] ?? 0, ...v }; };

// One flat-shaded shape, about 1 m wide: { position, normal, index, colour? }
export function swarmShape(kind, { size = 0.03, spread = 0.6 } = {}) {
  const P = [], N = [], I = [], C = [];
  const face = (...pts) => { // one-sided triangle with its own corners
    const [a, b, c] = pts.map(p => new THREE.Vector3(...p)), n = b.clone().sub(a).cross(c.clone().sub(a)).normalize();
    for (const p of [a, b, c]) { I.push(P.length / 3); P.push(...p); N.push(...n); }
  };
  const both = (a, b, c) => { face(a, b, c); face(a, c, b); };
  if (kind === 'petals') {
    const rim = [[0, -0.5, 0.1], [0.28, -0.1, 0.12], [0.3, 0.25, 0.08], [0.12, 0.5, 0.16], [0, 0.4, 0.02], [-0.12, 0.5, 0.16], [-0.3, 0.25, 0.08], [-0.28, -0.1, 0.12]];
    rim.forEach((p, i) => both([0, 0, 0], p, rim[(i + 1) % rim.length]));
  }
  if (kind === 'bats') {
    const wing = [[0.05, 0.08, 0], [0.3, 0.24, 0.06], [0.5, 0.06, 0.1], [0.4, -0.02, 0.08], [0.34, -0.14, 0.07], [0.24, -0.03, 0.05], [0.14, -0.12, 0.03], [0.05, -0.06, 0]];
    for (const s of [1, -1]) for (let i = 1; i < wing.length - 1; i++) both([0, 0, 0], ...[wing[i], wing[i + 1]].map(([x, y, z]) => [x * s, y, z]));
    for (const s of [1, -1]) both([0.05 * s, 0.05, 0], [0.09 * s, 0.17, 0], [0.01 * s, 0.09, 0]);
    both([0.06, 0.09, 0.01], [-0.06, 0.09, 0.01], [0, -0.14, 0.01]);
  }
  if (kind === 'sparkles') {
    const tips = [[0.5, 0, 0], [0, 0.5, 0], [-0.5, 0, 0], [0, -0.5, 0]], d = 0.09, inner = [[d, d, 0], [-d, d, 0], [-d, -d, 0], [d, -d, 0]];
    for (const z of [0.09, -0.09]) for (let i = 0; i < 4; i++) for (const [a, b] of [[tips[i], inner[i]], [inner[i], tips[(i + 1) % 4]]]) z > 0 ? face([0, 0, z], a, b) : face([0, 0, z], b, a);
  }
  if (kind === 'bubbles') {
    const g = new THREE.IcosahedronGeometry(0.5, 3), at = g.attributes.position, seen = new Map();
    for (let i = 0; i < at.count; i++) {
      const p = [at.getX(i), at.getY(i), at.getZ(i)], k = p.map(v => v.toFixed(4)).join();
      if (!seen.has(k)) { seen.set(k, P.length / 3); P.push(...p); N.push(...p.map(v => v * 2)); }
      I.push(seen.get(k));
    }
  }
  const ball = (x, y, z, r) => { // twenty sides, lit like a ball
    const first = P.length / 3, ring = (h, w, turn) => Array.from({ length: 5 }, (_, i) => { const a = (i + turn) * 0.4 * Math.PI; return [Math.sin(a) * w, h, Math.cos(a) * w]; });
    for (const t of [[0, 1, 0], ...ring(0.447, 0.894, 0), ...ring(-0.447, 0.894, 0.5), [0, -1, 0]]) { P.push(x + t[0] * r, y + t[1] * r, z + t[2] * r); N.push(...t); }
    for (let k = 0; k < 5; k++) { const n = (k + 1) % 5; for (const v of [0, k + 1, n + 1, k + 1, k + 6, n + 1, n + 1, k + 6, n + 6, k + 6, 11, n + 6]) I.push(first + v); }
  };
  if (kind === 'fireflies') ball(0, 0, 0, 0.5);
  if (kind === 'snow') { // seven flakes hang on one joint, far apart from each other
    const rnd = random(5), wide = spread / size;
    for (let i = 0; i < 7; i++) { const a = 2 * Math.PI * (i + rnd() * 0.7) / 7, far = wide * (0.25 + 0.65 * rnd()); ball(Math.sin(a) * far, wide * 0.9 * (rnd() - 0.5), Math.cos(a) * far, 0.28 + 0.24 * rnd()); }
  }
  if (kind === 'leaves') { // a maple leaf, yellow inside and red at the tips
    const half = [[0, 0.5], [0.09, 0.27], [0.2, 0.34], [0.19, 0.16], [0.48, 0.2], [0.33, 0.03], [0.38, -0.08], [0.16, -0.14], [0.19, -0.28], [0.03, -0.2]], bend = ([x, y]) => [x, y, 0.5 * x * x + 0.25 * y * y];
    const rim = [...half, [0.02, -0.5], [-0.02, -0.5], ...half.slice(1).reverse().map(([x, y]) => [-x, y])].map(bend), tint = p => { const k = Math.min(1, Math.hypot(p[0], p[1]) / 0.42); return [1, 1.25 - 0.95 * k, 0.9 - 0.6 * k].map(v => Math.min(1, v)); };
    rim.forEach((p, i) => { const q = rim[(i + 1) % rim.length], o = [0, -0.02, 0]; both(o, p, q); C.push(...[o, p, q, o, q, p].flatMap(tint)); });
  }
  return { position: Float32Array.from(P), normal: Float32Array.from(N), index: Uint16Array.from(I), colour: C.length ? Float32Array.from(C) : null };
}
export function swarmMaterial(s) {
  const colour = new THREE.Color(s.colour).toArray(), m = { name: `Particles ${s.kind}`, pbrMetallicRoughness: { baseColorFactor: [...colour, 1], metallicFactor: 0, roughnessFactor: 0.6 }, extensions: {} };
  if (s.kind === 'bubbles') {
    m.pbrMetallicRoughness.roughnessFactor = 0.03;
    m.extensions = { KHR_materials_transmission: { transmissionFactor: 1 }, KHR_materials_ior: { ior: 1.15 }, KHR_materials_clearcoat: { clearcoatFactor: 1, clearcoatRoughnessFactor: 0.02 } };
  }
  if (s.glow) { m.emissiveFactor = colour.map(c => c * s.glow); m.extensions.KHR_materials_emissive_strength = { emissiveStrength: 2 }; }
  if (!Object.keys(m.extensions).length) delete m.extensions;
  return m;
}

const HIDDEN = 1e-4;
// Where particle i is at time t, in avatar space; `tall` is the avatar's height. Loops without a jump.
export function swarmPose(s, i, t, loop, tall) {
  const rnd = random(i * 977 + s.kind.length * 31), a = Array.from({ length: 8 }, rnd);
  const cycles = cyclesFor(loop, s.seconds * (0.8 + 0.4 * a[0])), phase = (cycles * t / loop + (i + a[1]) / s.count) % 1;
  const around = 2 * Math.PI * (i / s.count + a[2] * 0.15), far = s.spread * (0.65 + 0.5 * a[3]), wave = k => Math.sin(2 * Math.PI * (phase * k + a[4]));
  const p = new THREE.Vector3(Math.sin(around) * far, 0, Math.cos(around) * far), q = new THREE.Quaternion(), e = new THREE.Euler();
  let scale = s.size * (0.75 + 0.5 * a[5]), wide = 1;
  const ends = Math.min(1, phase / 0.06, (1 - phase) / 0.06); // small at both ends, so the jump back is not seen
  if (s.kind === 'petals') {
    p.y = tall * (1.15 - 1.15 * phase); p.x += wave(2) * 0.09; p.z += wave(1) * 0.07;
    q.setFromEuler(e.set(2 * Math.PI * (phase * 2 + a[6]), wave(2) * 0.8, 2 * Math.PI * (phase + a[7]))); scale *= ends;
  } else if (s.kind === 'bubbles') {
    p.y = tall * (0.05 + 1.05 * phase); p.x += wave(1) * 0.05; p.z += wave(2) * 0.04;
    scale *= phase > 0.95 ? (phase < 0.98 ? 1 + 0.35 * (phase - 0.95) / 0.03 : HIDDEN) : Math.min(1, phase / 0.12); // swells, then pops
  } else if (s.kind === 'bats') {
    const angle = around + 2 * Math.PI * phase * (i % 2 ? 1 : -1), way = i % 2 ? 1 : -1;
    p.set(Math.sin(angle) * far, tall * (0.55 + 0.45 * a[6]) + wave(3) * 0.06, Math.cos(angle) * far);
    q.setFromEuler(e.set(0.5, angle + way * Math.PI / 2, 0, 'YXZ'));
    wide = 0.62 + 0.38 * Math.sin(2 * Math.PI * (cyclesFor(loop, 0.45) * t / loop + a[7])); // wing beats
  } else if (s.kind === 'snow') {
    const wide = s.spread / 0.6;
    p.multiplyScalar(0.55 + 0.75 * a[7]); p.y = (tall + 0.4 * wide) * (1 - phase); p.x += wave(1) * 0.12 * wide; p.z += wave(2) * 0.05 * wide;
    q.setFromEuler(e.set(0, 2 * Math.PI * (a[6] + phase * (i % 2 ? 1 : -1) * 0.3), 0)); scale *= Math.min(1, phase / 0.025, (1 - phase) / 0.025);
  } else if (s.kind === 'leaves') {
    const wide = s.spread / 0.6, way = i % 2 ? 1 : -1;
    p.y = tall * 1.15 * (1 - phase) + 0.03 * wide * (1 - Math.cos(8 * Math.PI * phase)); p.x += wave(2) * 0.16 * wide; p.z += wave(1) * 0.12 * wide; // sails from side to side
    q.setFromEuler(e.set(-1.1 + wave(2) * 0.7, 2 * Math.PI * (phase * 2 * way + a[6]), wave(4) * 0.9, 'YXZ')); scale *= ends;
  } else if (s.kind === 'fireflies') {
    const wide = s.spread / 0.6, fly = (k, b) => Math.sin(2 * Math.PI * (cycles * k * t / loop + b));
    p.x += fly(1, a[4]) * 0.2 * wide; p.z += fly(1, a[5]) * 0.2 * wide; p.y = tall * (0.12 + 0.95 * a[6]) + fly(2, a[7]) * 0.07 * wide + fly(1, a[3]) * 0.09 * wide;
    scale *= 0.25 + 0.75 * (0.5 + 0.5 * Math.sin(2 * Math.PI * (cyclesFor(loop, s.seconds * 0.35) * t / loop + a[1]))) ** 2; // lights up and dims
  } else {
    p.y = tall * (0.1 + a[6]);
    scale *= Math.max(HIDDEN, Math.sin(Math.PI * phase) ** 2);
    q.setFromEuler(e.set(0, 2 * Math.PI * a[7], 0));
  }
  scale = Math.max(scale, HIDDEN);
  return { t: p.toArray(), r: q.toArray(), s: [scale * wide, scale, scale] };
}
// Key times of one particle. One that falls needs two more right where it goes back to the top, or it would be seen flying up.
export function swarmTimes(s, i, loop) {
  const count = Math.round(loop * keysPerSecond(s)), times = Array.from({ length: count + 1 }, (_, k) => loop * k / count);
  if (!/^(petals|snow|leaves)$/.test(s.kind)) return times;
  const a = Array.from({ length: 2 }, random(i * 977 + s.kind.length * 31)), cycles = cyclesFor(loop, s.seconds * (0.8 + 0.4 * a[0])), from = (i + a[1]) / s.count;
  const back = Array.from({ length: cycles + 1 }, (_, k) => (Math.floor(from) + k + 1 - from) * loop / cycles).filter(t => t > 0.01 && t < loop - 0.01);
  return [...times.filter((t, k) => !k || k === count || back.every(b => Math.abs(t - b) > 0.01)), ...back.flatMap(b => [b - 0.004, b + 0.004])].sort((x, y) => x - y);
}
export const keysPerSecond = s => s.kind === 'bats' ? 12 : s.kind === 'bubbles' ? 15 : s.kind === 'snow' ? 5 : 8;
