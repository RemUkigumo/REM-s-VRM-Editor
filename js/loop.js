// The loop: when each face event happens, and how strong everything is at time t.
// Pure functions, so the viewer and the exporter share the same timing.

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

export const MOTIONS = { still: 'Still', float: 'Float', spin: 'Spin', swing: 'Swing', pulse: 'Pulse', flap: 'Flap' };
// Movement at time t, inside its holder. With `beat` it follows the song instead of a steady wave. `side` and `axis` are for wings: 1 is the avatar's left.
export function motionAt(o, t, loop, { side = 1, axis = [0, 1, 0] } = {}, beat = null) {
  const out = { t: [0, 0, 0], r: [0, 0, 0, 1], s: 1 };
  const turn = cyclesFor(loop, o.seconds) * t / loop, wave = o.beat && beat ? beat.at(o.beat, t) : Math.sin(2 * Math.PI * turn);
  const spin = (axis, angle) => { const s = Math.sin(angle / 2); out.r = [axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(angle / 2)]; };
  if (o.motion === 'float') out.t[1] = wave * o.amount * 0.15;               // up to 15 cm
  if (o.motion === 'spin') spin([0, 1, 0], 2 * Math.PI * turn);
  if (o.motion === 'swing') spin([0, 0, 1], wave * o.amount * Math.PI / 3);  // up to 60 degrees
  if (o.motion === 'pulse') out.s = 1 + wave * o.amount * 0.4;               // up to 40 percent
  if (o.motion === 'flap') spin(axis, side * wave * o.amount * Math.PI / 3);
  return out;
}

// Face strengths at 30 frames a second, without the frames where nothing changes.
export function faceKeys(events, face, loop) {
  const n = Math.round(loop * 30), all = [];
  for (let i = 0; i <= n; i++) all.push({ time: loop * i / n, ...faceAt(i === n ? 0 : loop * i / n, events, face) });
  const same = (a, b) => WEIGHTS.every(k => a[k] === b[k]);
  return all.filter((k, i) => i === 0 || i === n || !same(k, all[i - 1]) || !same(k, all[i + 1]));
}
