// The loop: when each face event happens, and how strong everything is at time t.
// Pure functions, so the viewer and the exporter share the same timing.
import * as THREE from 'three';

// Everything a face can do. "eyes" and "hold" say how an event rises, stays and falls.
export const FACES = {
  blink: { label: 'Blink', max: 14 },
  smile: { label: 'Smile', max: 4, hold: true },
  wink: { label: 'Wink', max: 4 },
  sad: { label: 'Sad', max: 4, hold: true },
  angry: { label: 'Angry', max: 4, hold: true },
  surprised: { label: 'Surprised', max: 4, hold: true },
  glance: { label: 'Look sideways', max: 6, hold: true },
};
export const KINDS = Object.keys(FACES);
const RAMPS = { blink: [0.09, 0.16], wink: [0.1, 0.18], surprised: [0.15, 0.5], glance: [0.12, 0.15] };
const rampOf = (kind, f) => (RAMPS[kind] ?? [0.45, 0.6]).map(v => v / (f.speed ?? 1));

export function lengthOf(kind, f) {
  if (kind === 'blink') return 0.3 / f.speed;
  if (kind === 'wink') return 0.95;
  const [up, down] = rampOf(kind, f);
  return f.hold + up + down;
}

const smooth = x => { x = Math.min(1, Math.max(0, x)); return x * x * (3 - 2 * x); };

export function random(seed) { // mulberry32
  return () => {
    seed = seed + 0x6d2b79f5 | 0;
    let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

// A loop as long as a song counts as several normal ones.
export const roundsOf = loop => loop > 45 ? Math.round(loop / 24) : 1;
// Spreads events over the loop at uneven gaps, away from the seam and from events already placed.
function place(kind, f, loop, taken, rnd, gap = 0.25) {
  const out = [], length = lengthOf(kind, f), count = f.count * roundsOf(loop), slot = loop / count;
  const put = (start, end, i) => { const e = { kind, start, end }; if (kind === 'glance') e.side = i % 2 ? -1 : 1; taken.push(e); out.push(e); };
  for (let i = 0; i < count; i++) {
    const before = out.length;
    for (let tries = 0; tries < 60; tries++) {
      const wide = tries > 25; // no room in its own slot: try anywhere
      const start = wide ? rnd() * loop : slot * (i + 0.1 + 0.8 * rnd());
      if (start < 0.3 || start + length > loop - 0.3) continue;
      if (taken.some(e => start < e.end + gap && start + length > e.start - gap)) continue;
      put(start, start + length, i);
      break;
    }
    if (out.length > before) continue;
    // A crowded loop: take the longest free stretch, and be a little shorter if needed.
    const edges = [...taken].sort((a, b) => a.start - b.start);
    let best = [0, 0], from = 0.2;
    for (const e of [...edges, { start: loop - 0.2, end: loop }]) { if (e.start - from > best[1] - best[0]) best = [from, e.start]; from = Math.max(from, e.end); }
    const free = best[1] - best[0] - 0.1;
    if (free >= Math.min(length, 1)) { const l = Math.min(length, free), start = best[0] + 0.05 + (free - l) / 2; put(start, start + l, i); }
  }
  return out;
}

// New events for the kinds in `redo`; the others stay where they are.
export function schedule(face, loop, seed, events = [], redo = KINDS) {
  const taken = events.filter(e => !redo.includes(e.kind));
  for (const [i, kind] of ['wink', 'smile', 'sad', 'angry', 'surprised', 'glance', 'blink'].entries()) {
    if (redo.includes(kind) && face[kind].on) place(kind, face[kind], loop, taken, random(seed + i * 101));
  }
  return taken.sort((a, b) => a.start - b.start);
}

const ramp = (t, start, end, up, down) =>
  t <= start || t >= end ? 0 : Math.min(smooth((t - start) / up), smooth((end - t) / down));

// Strength of every kind at time t. A glance has two sides, so it answers as glanceL and glanceR.
export const WEIGHTS = [...KINDS.filter(k => k !== 'glance'), 'glanceL', 'glanceR'];
export function faceAt(t, events, face) {
  const w = Object.fromEntries(WEIGHTS.map(k => [k, 0]));
  for (const e of events) {
    const f = face[e.kind];
    if (!f.on || t <= e.start || t >= e.end) continue;
    const key = e.kind === 'glance' ? e.side > 0 ? 'glanceL' : 'glanceR' : e.kind;
    w[key] = Math.max(w[key], (f.amount ?? 1) * ramp(t, e.start, e.end, ...rampOf(e.kind, f)));
  }
  return w;
}

// 0..1, back to 0 at the end of the loop because `cycles` is a whole number.
export const pulseAt = (t, loop, cycles) => 0.5 - 0.5 * Math.cos(2 * Math.PI * cycles * t / loop);
export const cyclesFor = (loop, seconds) => Math.max(1, Math.round(loop / seconds));

export const MOTIONS = { still: 'Still', float: 'Float', spin: 'Spin', swing: 'Swing', pulse: 'Pulse', flap: 'Flap', orbit: 'Walks around you', alive: 'Alive' };
export const steadyOnly = o => /^(spin|orbit|alive)$/.test(o.motion); // these do not follow a song
// Movement at time t, inside its holder. With `beat` it follows the song instead of a steady wave. `side` and `axis` are for wings: 1 is the avatar's left.
// World objects can also have `far` (metres), `along` (axis), `way` (one direction only) and `shift` (starts later, as part of a round).
const AXES = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };
export function motionAt(o, t, loop, { side = 1, axis = [0, 1, 0], shift = 0, place = o } = {}, beat = null) {
  const out = { t: [0, 0, 0], r: [0, 0, 0, 1], s: 1 };
  const turn = cyclesFor(loop, o.seconds) * t / loop + shift, wave = o.beat && beat ? beat.at(o.beat, t) * (o.way || 1) : o.way ? o.way * (0.5 - 0.5 * Math.cos(2 * Math.PI * turn)) : Math.sin(2 * Math.PI * turn);
  const spin = (axis, angle) => { const s = Math.sin(angle / 2); out.r = [axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(angle / 2)]; };
  if (o.motion === 'float') out.t['xyz'.indexOf(o.along ?? 'y')] = o.far === undefined ? wave * o.amount * 0.15 : wave * o.far; // up to 15 cm, or as far as it says
  if (o.motion === 'spin') spin(AXES[o.along ?? 'y'], 2 * Math.PI * turn * (o.way || 1));
  if (o.motion === 'swing') spin(AXES[o.along ?? 'z'], wave * o.amount * Math.PI / 3);  // up to 60 degrees
  if (o.motion === 'pulse') out.s = 1 + wave * o.amount * 0.4;               // up to 40 percent
  if (o.motion === 'flap') spin(axis, side * wave * o.amount * Math.PI / 3);
  if (o.motion === 'orbit' && place.q) orbit(out, o, place, 2 * Math.PI * turn);
  if (o.motion === 'alive') alive(out, o, place.q, turn);
  return out;
}
const UP = new THREE.Vector3(0, 1, 0);
// A round trip around the bone it hangs on. It starts and ends where the visitor put it, so its place sets the distance and the height.
function orbit(out, o, { x, z, q }, angle) {
  const way = o.way === -1 ? -1 : 1, far = Math.hypot(x, z), start = Math.atan2(x, z), now = start + way * angle, wide = far * (1 + 0.08 * o.amount * Math.sin(2 * angle));
  const turn = new THREE.Quaternion(...q), back = turn.clone().invert(), high = 0.3 * o.amount; // waves up to 30 cm
  new THREE.Vector3(Math.sin(now) * wide - x, high * (1 - Math.cos(3 * angle)) / 2, Math.cos(now) * wide - z).applyQuaternion(back).toArray(out.t);
  const climb = way * 0.7 * Math.atan2(high * 1.5 * Math.sin(3 * angle), Math.max(far, 0.05)); // the nose goes up and down with the way
  back.multiply(new THREE.Quaternion().setFromAxisAngle(UP, way * angle)).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(Math.sin(start), 0, Math.cos(start)), climb)).multiply(turn).toArray(out.r);
}
// Breathes, looks to both sides and hops. Every round begins and ends at rest.
function alive(out, o, q, turn) {
  const round = Math.floor(turn + 1e-6), at = Math.max(0, turn - round), odd = round % 2 ? -1 : 1, size = o.size ?? 0.1;
  const look = ramp(at, 0.12, 0.36, 0.07, 0.07) - 0.8 * ramp(at, 0.42, 0.62, 0.07, 0.07), hop = (a, b, high) => at > a && at < b ? high * 4 * (at - a) * (b - at) / (b - a) ** 2 : 0;
  const up = size * o.amount * (hop(0.72, 0.8, 0.5) + hop(0.8, 0.87, 0.3)), up3 = UP.clone(), front = new THREE.Vector3(0, 0, 1);
  if (q) { const back = new THREE.Quaternion(...q).invert(); up3.applyQuaternion(back); front.applyQuaternion(back); }
  out.t = up3.clone().multiplyScalar(up).toArray();
  out.r = new THREE.Quaternion().setFromAxisAngle(up3, odd * look * o.amount * 1.3).multiply(new THREE.Quaternion().setFromAxisAngle(front, look * o.amount * 0.25)).toArray();
  out.s = 1 + 0.05 * o.amount * Math.sin(4 * Math.PI * turn);
}

// A plant or a flag in the wind: turn of joint k (0 is the lowest). Two waves with whole rounds, so that it looks uneven and still closes.
const gusts = (o, loop) => { const n = cyclesFor(loop, o.seconds); return [n, n + Math.max(1, Math.round(n * 0.6))]; };
export function swayAt(o, t, loop, { shift, sway: { joints } }, k, beat = null) {
  const [n, m] = gusts(o, loop), a = 2 * Math.PI * (n * t / loop + shift) - k * 0.5, b = 2 * Math.PI * (m * t / loop + shift * 1.7) - k * 0.7, song = o.beat && beat;
  const main = song ? beat.at(o.beat, t) : 0.2 + 0.6 * Math.sin(a) + 0.2 * Math.sin(b), across = song ? 0 : 0.22 * Math.sin(a + 1.9) + 0.12 * Math.sin(b + 0.8);
  const most = o.amount * Math.PI / 3.6 / joints * (o.hang ? -1 : 1), [x, z] = o.along === 'z' ? [main, across] : [across, -main], angle = Math.hypot(x, z) * most, s = Math.sin(angle / 2) / (Math.hypot(x, z) || 1); // up to 50 degrees at the tip
  return [x * s, 0, z * s, Math.cos(angle / 2)];
}
export function swayTimes(o, loop, beat) {
  if (o.beat && beat) return beat.times(o.beat);
  const count = gusts(o, loop)[1] * 12;
  return Array.from({ length: count + 1 }, (_, i) => loop * i / count);
}

// Face strengths at 30 frames a second, without the frames where nothing changes.
export function faceKeys(events, face, loop) {
  const n = Math.round(loop * 30), all = [];
  for (let i = 0; i <= n; i++) all.push({ time: loop * i / n, ...faceAt(i === n ? 0 : loop * i / n, events, face) });
  const same = (a, b) => WEIGHTS.every(k => a[k] === b[k]);
  return all.filter((k, i) => i === 0 || i === n || !same(k, all[i - 1]) || !same(k, all[i + 1]));
}
