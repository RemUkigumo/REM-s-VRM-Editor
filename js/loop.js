// The loop: when each face event happens, and how strong everything is at time t.
// Pure functions, so the viewer and the exporter share the same timing.

const smooth = x => { x = Math.min(1, Math.max(0, x)); return x * x * (3 - 2 * x); };

function random(seed) { // mulberry32
  return () => {
    seed = seed + 0x6d2b79f5 | 0;
    let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

// Spreads `count` events over the loop at uneven gaps, away from the seam and from events already placed.
function place(kind, count, length, loop, taken, rnd, gap = 0.25) {
  const out = [];
  for (let i = 0; i < count; i++) {
    const slot = loop / count;
    for (let tries = 0; tries < 60; tries++) {
      const wide = tries > 25; // no room in its own slot: try anywhere
      const start = wide ? rnd() * loop : slot * (i + 0.1 + 0.8 * rnd());
      if (start < 0.3 || start + length > loop - 0.3) continue;
      if (taken.some(e => start < e.end + gap && start + length > e.start - gap)) continue;
      const e = { kind, start, end: start + length };
      taken.push(e); out.push(e);
      break;
    }
  }
  return out;
}

export function schedule(face, loop, seed) {
  const taken = [];
  // Every kind has its own random stream, so changing one leaves the others alone where it can.
  if (face.wink.on) place('wink', face.wink.count, 0.95, loop, taken, random(seed + 1));
  if (face.smile.on) place('smile', face.smile.count, face.smile.hold + 1.05, loop, taken, random(seed + 2));
  if (face.blink.on) place('blink', face.blink.count, 0.3 / face.blink.speed, loop, taken, random(seed + 3));
  return taken.sort((a, b) => a.start - b.start);
}

const ramp = (t, start, end, up, down) =>
  t <= start || t >= end ? 0 : Math.min(smooth((t - start) / up), smooth((end - t) / down));

export function faceAt(t, events, face) {
  const w = { blink: 0, smile: 0, wink: 0 };
  for (const e of events) {
    if (t <= e.start || t >= e.end) continue;
    if (e.kind === 'blink') w.blink = ramp(t, e.start, e.end, 0.09 / face.blink.speed, 0.16 / face.blink.speed);
    if (e.kind === 'wink') w.wink = ramp(t, e.start, e.end, 0.1, 0.18);
    if (e.kind === 'smile') w.smile = face.smile.amount * ramp(t, e.start, e.end, 0.45, 0.6);
  }
  return w;
}

// 0..1, back to 0 at the end of the loop because `cycles` is a whole number.
export const pulseAt = (t, loop, cycles) => 0.5 - 0.5 * Math.cos(2 * Math.PI * cycles * t / loop);

export const cyclesFor = (loop, seconds) => Math.max(1, Math.round(loop / seconds));

// Movement of an attached object at time t, inside its holder.
export function motionAt(o, t, loop) {
  const out = { t: [0, 0, 0], r: [0, 0, 0, 1], s: 1 };
  const turn = cyclesFor(loop, o.seconds) * t / loop, wave = Math.sin(2 * Math.PI * turn);
  const spin = (axis, angle) => { out.r[axis] = Math.sin(angle / 2); out.r[3] = Math.cos(angle / 2); };
  if (o.motion === 'float') out.t[1] = wave * o.amount * 0.15;       // up to 15 cm
  if (o.motion === 'spin') spin(1, 2 * Math.PI * turn);
  if (o.motion === 'swing') spin(2, wave * o.amount * Math.PI / 3);  // up to 60 degrees
  if (o.motion === 'pulse') out.s = 1 + wave * o.amount * 0.4;       // up to 40 percent
  return out;
}

// Face strengths at 30 frames a second, without the frames where nothing changes.
export function faceKeys(events, face, loop) {
  const n = Math.round(loop * 30), all = [];
  for (let i = 0; i <= n; i++) all.push({ time: loop * i / n, ...faceAt(i === n ? 0 : loop * i / n, events, face) });
  const same = (a, b) => a.blink === b.blink && a.smile === b.smile && a.wink === b.wink;
  return all.filter((k, i) => i === 0 || i === n || !same(k, all[i - 1]) || !same(k, all[i + 1]));
}
