// Listens to a song: how strong the bass and the whole sound are at every moment.
const RATE = 30; // values per second
const known = new WeakMap(); // file -> promise

export function listen(file) {
  if (!known.has(file)) known.set(file, study(file).catch(e => { known.delete(file); throw e; }));
  return known.get(file);
}
async function study(file) {
  const sound = await new OfflineAudioContext(1, 1, 44100).decodeAudioData(await file.arrayBuffer());
  const step = sound.sampleRate / RATE, n = Math.max(2, Math.round(sound.duration * RATE)), bass = new Float32Array(n), loud = new Float32Array(n);
  const left = sound.getChannelData(0), right = sound.numberOfChannels > 1 ? sound.getChannelData(1) : left, soft = 1 - Math.exp(-2 * Math.PI * 140 / sound.sampleRate);
  let a = 0, b = 0;
  for (let i = 0; i < left.length; i++) {
    const x = (left[i] + right[i]) / 2, k = Math.min(n - 1, Math.floor(i / step));
    a += (x - a) * soft; b += (a - b) * soft; // keeps only what is below about 140 Hz
    bass[k] += b * b; loud[k] += x * x;
  }
  const song = { sound, seconds: sound.duration, bass: shape(bass, 1.6, 0.8), loud: shape(loud, 1, 0.9) }, keys = {};
  return Object.assign(song, {
    at(kind, t) {
      const v = song[kind], x = Math.min(n - 1, Math.max(0, t * RATE)), i = Math.min(n - 2, Math.floor(x));
      return v[i] + (v[i + 1] - v[i]) * (x - i);
    },
    times: kind => keys[kind] ??= corners(song[kind], song.seconds),
  });
}
// 0..1, compared with the loudest and quietest moments nearby, so that quiet verses move too.
function shape(energy, power, fall) {
  const v = Float32Array.from(energy, e => Math.sqrt(e)), n = v.length, peak = v.reduce((a, b) => Math.max(a, b), 0) || 1, out = new Float32Array(n), W = RATE * 2;
  let now = 0;
  for (let i = 0; i < n; i++) {
    let low = Infinity, high = peak * 0.08;
    for (let k = Math.max(0, i - W); k <= Math.min(n - 1, i + W); k += 2) { if (v[k] < low) low = v[k]; if (v[k] > high) high = v[k]; }
    now = Math.max(high > low ? Math.min(1, Math.max(0, (v[i] - low) / (high - low))) ** power : 0, now * fall); // up at once, down slowly
    out[i] = now;
  }
  const first = out[0], tail = Math.min(n - 1, 8); // the end leads back to the start
  for (let k = 0; k <= tail; k++) out[n - 1 - k] = first + (out[n - 1 - k] - first) * k / Math.max(1, tail);
  return out;
}
// The moments that need a key: leaves out those that a straight line already hits.
function corners(v, seconds) {
  const out = [0], n = v.length;
  for (let from = 0, i = 2; i < n; i++) {
    let far = 0;
    for (let k = from + 1; k < i; k++) far = Math.max(far, Math.abs(v[from] + (v[i] - v[from]) * (k - from) / (i - from) - v[k]));
    if (far > 0.05 || i - from > RATE * 2) { from = i - 1; out.push(from / RATE); }
  }
  if (seconds - out.at(-1) < 0.02) out.pop();
  return [...out, seconds];
}
