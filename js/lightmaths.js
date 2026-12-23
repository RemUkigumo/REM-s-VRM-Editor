// The maths of painted lamp light: where the light of some lamps falls, with shadows, one bounce and a little fill.
// Everything is in metres of the resting object. It knows nothing about files or the screen.
// The numbers come from the Blender version of this tool that was tested in the game, so both give the same light.
const GAIN = 0.5, KNEE = 0.75, FILL = 0.25, NEAR = 0.004, LIFT = 0.002, THROWN = 0.6 / (1 - 0.6 * 0.55);
export const DETAIL = { fine: { near: 0.2, step: 0.07, most: 400000 }, normal: { near: 0.3, step: 0.1, most: 200000 }, coarse: { near: 0.6, step: 0.18, most: 70000 } };
export const luminance = c => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];

/* ---------- a tree of boxes, to find quickly what a ray meets ---------- */
// T: nine numbers for every triangle
export function makeTree(T) {
  const n = T.length / 9, order = Uint32Array.from({ length: n }, (_, i) => i), mid = new Float32Array(n * 3), low = new Float32Array(n * 3), high = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) {
    const a = T[i * 9 + k], b = T[i * 9 + 3 + k], c = T[i * 9 + 6 + k];
    low[i * 3 + k] = Math.min(a, b, c); high[i * 3 + k] = Math.max(a, b, c); mid[i * 3 + k] = (a + b + c) / 3;
  }
  const box = [], first = [], count = [], BINS = 12, bins = new Float64Array(BINS * 7), right = new Float64Array(BINS);
  const half = (x, y, z) => x * y + y * z + z * x;
  const node = (from, to) => { // answers its number; `first` is a triangle in a leaf, else the second child (the first child comes right after its parent)
    const at = first.length, b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity], m = [...b];
    for (let i = from; i < to; i++) for (let k = 0, t = order[i] * 3; k < 3; k++, t++) {
      if (low[t] < b[k]) b[k] = low[t]; if (high[t] > b[k + 3]) b[k + 3] = high[t];
      if (mid[t] < m[k]) m[k] = mid[t]; if (mid[t] > m[k + 3]) m[k + 3] = mid[t];
    }
    box.push(...b); first.push(from); count.push(to - from);
    if (to - from <= 3) return at;
    const size = [m[3] - m[0], m[4] - m[1], m[5] - m[2]], k = size[0] > size[1] && size[0] > size[2] ? 0 : size[1] > size[2] ? 1 : 2;
    let cut = (from + to) >> 1;
    if (size[k] > 1e-7) {
      const scale = BINS * 0.9999 / size[k], bin = i => Math.floor((mid[order[i] * 3 + k] - m[k]) * scale);
      for (let j = 0; j < BINS; j++) { bins.fill(Infinity, j * 7, j * 7 + 3); bins.fill(-Infinity, j * 7 + 3, j * 7 + 6); bins[j * 7 + 6] = 0; }
      for (let i = from; i < to; i++) { const j = bin(i) * 7, t = order[i] * 3; for (let q = 0; q < 3; q++) { if (low[t + q] < bins[j + q]) bins[j + q] = low[t + q]; if (high[t + q] > bins[j + 3 + q]) bins[j + 3 + q] = high[t + q]; } bins[j + 6]++; }
      const sweep = (j, s) => { for (let q = 0; q < 3; q++) { s[q] = Math.min(s[q], bins[j * 7 + q]); s[q + 3] = Math.max(s[q + 3], bins[j * 7 + 3 + q]); } s[6] += bins[j * 7 + 6]; return s[6] ? half(s[3] - s[0], s[4] - s[1], s[5] - s[2]) * s[6] : 0; };
      const empty = () => [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity, 0];
      let s = empty(), best = Infinity, where = -1;
      for (let j = BINS - 1; j > 0; j--) right[j] = sweep(j, s);
      s = empty();
      for (let j = 0; j < BINS - 1; j++) { const cost = sweep(j, s) + right[j + 1]; if (s[6] && s[6] < to - from && cost < best) { best = cost; where = j; } }
      if (where >= 0) {
        let i = from, j = to - 1;
        while (i <= j) if (bin(i) <= where) i++; else { const t = order[i]; order[i] = order[j]; order[j--] = t; }
        if (i > from && i < to) cut = i;
      }
    }
    count[at] = 0;
    node(from, cut);
    first[at] = node(cut, to);
    return at;
  };
  if (n) node(0, n);
  const B = Float32Array.from(box), F = Int32Array.from(first), C = Int32Array.from(count), E = new Float32Array(n * 9); // one corner and two edges
  for (let i = 0; i < B.length; i += 6) for (let k = 0; k < 3; k++) { B[i + k] -= 1e-5 + Math.abs(B[i + k]) * 1e-6; B[i + k + 3] += 1e-5 + Math.abs(B[i + k + 3]) * 1e-6; }
  order.forEach((t, i) => { for (let k = 0; k < 3; k++) { E[i * 9 + k] = T[t * 9 + k]; E[i * 9 + 3 + k] = T[t * 9 + 3 + k] - T[t * 9 + k]; E[i * 9 + 6 + k] = T[t * 9 + 6 + k] - T[t * 9 + k]; } });
  const stack = new Int32Array(128), hit = { tri: -1, far: 0, u: 0, w: 0, E };
  // The nearest triangle within `far`, or with `any` the first one found. Answers true and fills `hit`.
  hit.cast = (ox, oy, oz, dx, dy, dz, far, any) => {
    hit.tri = -1;
    if (!n || !(far > 0)) return false;
    const ix = 1 / (dx || 1e-12), iy = 1 / (dy || 1e-12), iz = 1 / (dz || 1e-12);
    let top = 0;
    stack[top++] = 0;
    while (top) {
      const at = stack[--top], b = at * 6;
      const x1 = (B[b] - ox) * ix, x2 = (B[b + 3] - ox) * ix, y1 = (B[b + 1] - oy) * iy, y2 = (B[b + 4] - oy) * iy, z1 = (B[b + 2] - oz) * iz, z2 = (B[b + 5] - oz) * iz;
      const start = Math.max(x1 < x2 ? x1 : x2, y1 < y2 ? y1 : y2, z1 < z2 ? z1 : z2, 0), end = Math.min(x1 > x2 ? x1 : x2, y1 > y2 ? y1 : y2, z1 > z2 ? z1 : z2, far);
      if (start > end) continue;
      const c = C[at];
      if (!c) { // the child on the ray's side last, so that it is looked at first
        const l = at + 1, r = F[at], lb = l * 6, rb = r * 6, nearer = (B[rb] + B[rb + 3] - B[lb] - B[lb + 3]) * dx + (B[rb + 1] + B[rb + 4] - B[lb + 1] - B[lb + 4]) * dy + (B[rb + 2] + B[rb + 5] - B[lb + 2] - B[lb + 5]) * dz > 0;
        stack[top++] = nearer ? r : l; stack[top++] = nearer ? l : r;
        continue;
      }
      for (let i = F[at], stop = i + c; i < stop; i++) {
        const t = i * 9, ax = E[t + 3], ay = E[t + 4], az = E[t + 5], bx = E[t + 6], by = E[t + 7], bz = E[t + 8];
        const px = dy * bz - dz * by, py = dz * bx - dx * bz, pz = dx * by - dy * bx, det = ax * px + ay * py + az * pz;
        if (det < 1e-14 && det > -1e-14) continue;
        const sx = ox - E[t], sy = oy - E[t + 1], sz = oz - E[t + 2], u = (sx * px + sy * py + sz * pz) / det;
        if (u < 0 || u > 1) continue;
        const qx = sy * az - sz * ay, qy = sz * ax - sx * az, qz = sx * ay - sy * ax, w = (dx * qx + dy * qy + dz * qz) / det;
        if (w < 0 || u + w > 1) continue;
        const f = (bx * qx + by * qy + bz * qz) / det;
        if (f <= 0 || f >= far) continue;
        far = f; hit.tri = i; hit.far = f; hit.u = u; hit.w = w;
        if (any) return true;
      }
    }
    return hit.tri >= 0;
  };
  return hit;
}

/* ---------- light at one spot ---------- */
const golden = 2.399963, ball = Array.from({ length: 6 }, (_, i) => { const z = 1 - (2 * i + 1) / 6, r = Math.sqrt(1 - z * z); return [r * Math.cos(i * golden), r * Math.sin(i * golden), z]; });
const RAYS = 16, dome = Array.from({ length: RAYS }, (_, i) => { const s = (i + 0.5) / RAYS, r = Math.sqrt(s); return [r * Math.cos(i * golden), r * Math.sin(i * golden), Math.sqrt(1 - s)]; });
// lamps: [{ at: [x, y, z], power, radius, colour (number in the list of colours) }]
export function makeLight(lamps, colours, tree) {
  const known = new Map(), list = lamps.map(l => ({ x: l.at[0], y: l.at[1], z: l.at[2], r: l.radius, power: l.power, colour: l.colour, reach: Math.max(1, Math.sqrt(l.power * 670)) }));
  const straight = (px, py, pz, nx, ny, nz, points, share, out) => {
    for (const l of list) {
      const dx = l.x - px, dy = l.y - py, dz = l.z - pz, d2 = dx * dx + dy * dy + dz * dz;
      if (d2 > l.reach * l.reach) continue;
      if (dx * nx + dy * ny + dz * nz < -l.r) continue;
      const q = d2 / (l.reach * l.reach), edge = (1 - q * q) ** 2; // fades out softly where it would be too weak to see
      let sum = 0;
      for (let k = 0; k < points; k++) {
        const s = ball[k], size = points > 1 ? l.r * 0.8 : 0, x = dx + s[0] * size, y = dy + s[1] * size, z = dz + s[2] * size, far = Math.sqrt(x * x + y * y + z * z);
        if (far < 1e-6) continue;
        const c = (x * nx + y * ny + z * nz) / far;
        if (c <= 0) continue;
        // What is inside the bulb's own size, such as the shade of a lamp, does not hold its light back.
        if (!tree.cast(px + x / far * LIFT, py + y / far * LIFT, pz + z / far * LIFT, x / far, y / far, z / far, far - l.r * 1.1, true)) sum += c / (far * far + NEAR);
      }
      out[l.colour] += sum / points * l.power * edge * share;
    }
  };
  const fill = (px, py, pz, nx, ny, nz, out) => { // light thrown back by the room, without shadows, also a little on sides turned away
    for (const l of list) {
      const dx = l.x - px, dy = l.y - py, dz = l.z - pz, d2 = dx * dx + dy * dy + dz * dz;
      if (d2 > l.reach * l.reach || d2 < 1e-9) continue;
      const q = d2 / (l.reach * l.reach);
      out[l.colour] += FILL * l.power * ((dx * nx + dy * ny + dz * nz) / Math.sqrt(d2) + 1) / 2 / (d2 + NEAR) * (1 - q * q) ** 2;
    }
  };
  const lit = (ox, oy, oz, dx, dy, dz) => { // how bright the surface is that a ray just met. Remembered for every bit of about 40 cm
    const { E, tri, u, w, far } = tree, t = tri * 9;
    let nx = E[t + 4] * E[t + 8] - E[t + 5] * E[t + 7], ny = E[t + 5] * E[t + 6] - E[t + 3] * E[t + 8], nz = E[t + 3] * E[t + 7] - E[t + 4] * E[t + 6];
    const long = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1, side = nx * dx + ny * dy + nz * dz > 0 ? -1 : 1;
    const cells = (a, b, c) => Math.min(63, Math.ceil(Math.sqrt(a * a + b * b + c * c) / 0.4));
    const key = ((tri * 2 + (side > 0 ? 1 : 0)) * 64 + Math.floor(u * cells(E[t + 3], E[t + 4], E[t + 5]))) * 64 + Math.floor(w * cells(E[t + 6], E[t + 7], E[t + 8]));
    let e = known.get(key);
    if (!e) {
      nx *= side / long; ny *= side / long; nz *= side / long;
      known.set(key, e = new Float32Array(colours));
      straight(ox + dx * far + nx * LIFT, oy + dy * far + ny * LIFT, oz + dz * far + nz * LIFT, nx, ny, nz, 1, 1, e);
    }
    return e;
  };
  const fromBehind = (dx, dy, dz) => { const { E, tri } = tree, t = tri * 9; return (E[t + 4] * E[t + 8] - E[t + 5] * E[t + 7]) * dx + (E[t + 5] * E[t + 6] - E[t + 3] * E[t + 8]) * dy + (E[t + 3] * E[t + 7] - E[t + 4] * E[t + 6]) * dz > 0; };
  const near = (x, y, z, more) => list.some(l => (l.x - x) ** 2 + (l.y - y) ** 2 + (l.z - z) ** 2 < (l.reach + more) ** 2);
  const side = (px, py, pz, nx, ny, nz, out) => {
    px += nx * LIFT; py += ny * LIFT; pz += nz * LIFT;
    straight(px, py, pz, nx, ny, nz, 6, 1 - FILL, out); fill(px, py, pz, nx, ny, nz, out);
    const a = Math.abs(nx) > 0.6 ? [0, 1, 0] : [1, 0, 0], k = a[0] * nx + a[1] * ny;
    let tx = a[0] - nx * k, ty = a[1] - ny * k, tz = -nz * k;
    const t = Math.sqrt(tx * tx + ty * ty + tz * tz);
    tx /= t; ty /= t; tz /= t;
    const sx = ny * tz - nz * ty, sy = nz * tx - nx * tz, sz = nx * ty - ny * tx;
    let shut = 0; // directions that end right here, or on the wrong side of a wall
    for (const [x, y, z] of dome) {
      const dx = tx * x + sx * y + nx * z, dy = ty * x + sy * y + ny * z, dz = tz * x + sz * y + nz * z;
      if (!tree.cast(px, py, pz, dx, dy, dz, 6, false)) continue;
      if (tree.far < 0.1 || tree.far < 0.6 && fromBehind(dx, dy, dz)) shut++;
      const e = lit(px, py, pz, dx, dy, dz);
      for (let c = 0; c < colours; c++) out[c] += e[c] / RAYS * THROWN;
    }
    return shut > RAYS * 0.55;
  };
  const back = new Float32Array(colours), sum = a => { let s = 0; for (const v of a) s += v; return s; };
  // Fills `out` with the light of every colour. A thin sheet that is seen from both sides gets its brighter side.
  // Answers true when the spot is buried in a wall or under a floor, so that its darkness means nothing.
  return (x, y, z, nx, ny, nz, both, out) => {
    out.fill(0);
    if (!near(x, y, z, 6)) return false;
    const shut = side(x, y, z, nx, ny, nz, out);
    if (!both) return shut;
    back.fill(0);
    straight(x - nx * LIFT, y - ny * LIFT, z - nz * LIFT, -nx, -ny, -nz, 1, 1, back);
    if (sum(back) < 1e-4) return shut;
    back.fill(0);
    const other = side(x, y, z, -nx, -ny, -nz, back);
    if (sum(back) <= sum(out)) return shut;
    out.set(back);
    return other;
  };
}
export const brightness = e => 1 - Math.exp(-e * GAIN / KNEE);

/* ---------- finer triangles where the light needs them ---------- */
// The light is kept at the corners, so big flat faces need more of them: fine near a lamp and along shadows, coarse far away.
// shapes: [{ at, normal (plain lists, in metres), index, both, count, parents: [] }]. New corners go to the end of the lists,
// and `parents` says between which two old ones each new one lies. Edges that touch are always split together, so no gaps open.
export async function paintShapes(shapes, lamps, colours, tree, detail, size, tick) {
  const set = DETAIL[detail] ?? DETAIL.normal, light = makeLight(lamps, colours, tree), start = shapes.reduce((n, s) => n + s.index.length / 3, 0);
  const total = () => shapes.reduce((n, s) => n + s.index.length / 3, 0);
  let spots = joinSpots(shapes, size * 1e-5);
  const originals = shapes.map(s => s.index), firstSpots = spots;
  const length = (s, a, b) => Math.hypot(s.at[a * 3] - s.at[b * 3], s.at[a * 3 + 1] - s.at[b * 3 + 1], s.at[a * 3 + 2] - s.at[b * 3 + 2]);
  const key = (s, a, b) => { const p = s.spot[a], q = s.spot[b]; return p < q ? p * 67108864 + q : q * 67108864 + p; };
  // One round: every edge that `wants` asks for gets a new corner in its middle.
  const round = async wants => {
    const cuts = new Map();
    for (const s of shapes) for (let i = 0; i < s.index.length; i += 3) { wants(s, i, cuts); if (i % 3000 === 0) await tick(); }
    if (!cuts.size) return false;
    for (const s of shapes) {
      const out = [], mids = new Map(), { index, at, normal } = s;
      const middle = (a, b) => {
        const cut = cuts.get(key(s, a, b));
        if (cut === undefined) return -1;
        const k = a < b ? a * 67108864 + b : b * 67108864 + a;
        let v = mids.get(k);
        if (v !== undefined) return v;
        mids.set(k, v = at.length / 3);
        s.parents.push(a, b);
        for (let c = 0; c < 3; c++) at.push((at[a * 3 + c] + at[b * 3 + c]) / 2);
        const x = normal[a * 3] + normal[b * 3], y = normal[a * 3 + 1] + normal[b * 3 + 1], z = normal[a * 3 + 2] + normal[b * 3 + 2], l = Math.hypot(x, y, z);
        if (l > 1e-6) normal.push(x / l, y / l, z / l); else normal.push(normal[a * 3], normal[a * 3 + 1], normal[a * 3 + 2]);
        if (cut < 0) cuts.set(key(s, a, b), spots); // first one here gives the spot its number
        s.spot.push(cut < 0 ? spots++ : cut);
        return v;
      };
      for (let i = 0; i < index.length; i += 3) {
        if (i % 3000 === 0) await tick();
        let a = index[i], b = index[i + 1], c = index[i + 2], x = middle(a, b), y = middle(b, c), z = middle(c, a);
        const n = (x >= 0) + (y >= 0) + (z >= 0);
        if (!n) { out.push(a, b, c); continue; }
        if (n === 3) { out.push(a, x, z, x, b, y, z, y, c, x, y, z); continue; }
        while (n === 1 ? x < 0 : z >= 0) [a, b, c, x, y, z] = [b, c, a, y, z, x]; // turned until ab is cut (one), or ab and bc (two)
        if (n === 1) out.push(a, x, c, x, b, c);
        else if (length(s, a, y) < length(s, x, c)) out.push(x, b, y, a, x, y, a, y, c); else out.push(x, b, y, a, x, c, x, y, c);
      }
      s.index = out;
    }
    return true;
  };
  // By distance. When that would add too many triangles, everything gets a little coarser and starts again.
  for (let coarser = 1; ; coarser *= 1.35) {
    const near = set.near * coarser, far = Math.max(1.2, near), over = () => total() - start > set.most * 0.7;
    for (let turn = 0; turn < 12; turn++) {
      const more = await round((s, i, cuts) => {
        const t = [s.index[i], s.index[i + 1], s.index[i + 2]], n = t.map(v => v * 3);
        const long = [length(s, t[0], t[1]), length(s, t[1], t[2]), length(s, t[2], t[0])];
        if (Math.max(...long) <= near) return;
        const faces = lamps.some(({ at: l }) => n.some(v => { const d = (l[0] - s.at[v]) * s.normal[v] + (l[1] - s.at[v + 1]) * s.normal[v + 1] + (l[2] - s.at[v + 2]) * s.normal[v + 2]; return s.both ? Math.abs(d) > 1e-3 : d > 0; }));
        for (let k = 0; k < 3; k++) {
          if (long[k] <= near) continue;
          const a = n[k], b = n[(k + 1) % 3];
          let d = Infinity, inside = false;
          for (const l of lamps) { const q = Math.hypot((s.at[a] + s.at[b]) / 2 - l.at[0], (s.at[a + 1] + s.at[b + 1]) / 2 - l.at[1], (s.at[a + 2] + s.at[b + 2]) / 2 - l.at[2]); if (q < d) d = q; if (q < Math.sqrt(l.power * 170) + long[k] / 2) inside = true; }
          if (inside && long[k] > (faces ? Math.min(far, Math.max(near, d * 0.35)) : Math.min(2.4 * far, Math.max(near * 3, d * 0.7)))) cuts.set(key(s, t[k], t[(k + 1) % 3]), -1);
        }
      });
      if (!more || over()) break;
    }
    if (!over() || coarser > 20) break;
    spots = firstSpots;
    shapes.forEach((s, i) => { s.index = originals[i]; s.at.length = s.normal.length = s.count * 3; s.spot.length = s.count; s.parents = []; });
  }

  // The light itself, then a few rounds along the edges of shadows.
  const e = new Float32Array(colours);
  const shine = async (from, to) => {
    const all = shapes.reduce((n, s) => n + s.at.length / 3 - (s.done ?? 0), 0);
    let ready = 0;
    for (const s of shapes) {
      const n = s.at.length / 3, inward = new Int32Array(n).fill(-1);
      s.light ??= []; s.value ??= []; s.shut ??= new Set();
      s.index.forEach((v, i) => { if (inward[v] < 0) inward[v] = i - i % 3; });
      for (let v = s.done ?? 0; v < n; v++, ready++) {
        if (inward[v] < 0) { for (let c = 0; c < colours; c++) s.light.push(0); s.value.push(0); continue; }
        // A corner stands right at the next wall. A small step into its own face keeps it out of there.
        const i = inward[v], p = [0, 1, 2].map(c => (s.at[s.index[i] * 3 + c] + s.at[s.index[i + 1] * 3 + c] + s.at[s.index[i + 2] * 3 + c]) / 3 - s.at[v * 3 + c]), step = Math.min(0.06, 0.02 / (Math.hypot(...p) || 1));
        if (light(s.at[v * 3] + p[0] * step, s.at[v * 3 + 1] + p[1] * step, s.at[v * 3 + 2] + p[2] * step, s.normal[v * 3], s.normal[v * 3 + 1], s.normal[v * 3 + 2], s.both, e)) s.shut.add(v);
        let sum = 0;
        for (let c = 0; c < colours; c++) { s.light.push(e[c]); sum += e[c]; }
        s.value.push(brightness(sum));
        if (v % 16 === 0) await tick(from + (to - from) * ready / all);
      }
      s.done = n;
      await uncover(s);
    }
  };
  // Corners inside a wall would pull a dark edge into the room. They take over the light of the free corners beside them.
  const uncover = async s => {
    let left = new Set(s.shut);
    for (let turn = 0; turn < 3 && left.size; turn++) {
      const sums = new Map();
      for (let i = 0; i < s.index.length; i++) {
        const a = s.index[i], b = s.index[i % 3 === 2 ? i - 2 : i + 1];
        for (const [v, w] of [[a, b], [b, a]]) if (left.has(v) && !left.has(w)) { const t = sums.get(v) ?? sums.set(v, new Float64Array(colours + 1)).get(v); for (let c = 0; c < colours; c++) t[c] += s.light[w * colours + c]; t[colours]++; }
        if (i % 9000 === 0) await tick();
      }
      for (const [v, t] of sums) { let sum = 0; for (let c = 0; c < colours; c++) sum += s.light[v * colours + c] = t[c] / t[colours]; s.value[v] = brightness(sum); left.delete(v); }
    }
  };
  await shine(0.05, 0.7);
  for (let turn = 0; turn < 3; turn++) {
    const short = set.near * 0.35, room = set.most - (total() - start), edges = [];
    const contrast = (s, a, b) => Math.abs(Math.sqrt(s.value[a]) - Math.sqrt(s.value[b])); // about how the eye sees it
    for (const s of shapes) for (let i = 0; i < s.index.length; i += 3) for (let k = 0; k < 3; k++) {
      const a = s.index[i + k], b = s.index[i + (k + 1) % 3], c = contrast(s, a, b);
      if (c > set.step && length(s, a, b) > short) edges.push(c);
    }
    if (room < 1000 || !edges.length) break;
    const limit = edges.length <= room / 2 ? set.step : Float32Array.from(edges).sort()[edges.length - Math.floor(room / 2)];
    if (!await round((s, i, cuts) => { for (let k = 0; k < 3; k++) { const a = s.index[i + k], b = s.index[i + (k + 1) % 3]; if (contrast(s, a, b) > limit && length(s, a, b) > short) cuts.set(key(s, a, b), -1); } })) break;
    await shine(0.7 + turn * 0.1, 0.8 + turn * 0.1);
  }
  return { before: start, after: total() };
}
// Corners at the same place get the same number.
function joinSpots(shapes, step) {
  const all = shapes.reduce((n, s) => n + s.count, 0), size = 2 ** Math.ceil(Math.log2(all * 2 + 2)), table = new Int32Array(size).fill(-1), at = new Int32Array(all * 3);
  let n = 0;
  for (const s of shapes) {
    s.spot = [];
    for (let v = 0; v < s.count; v++) {
      const x = Math.round(s.at[v * 3] / step), y = Math.round(s.at[v * 3 + 1] / step), z = Math.round(s.at[v * 3 + 2] / step);
      let h = (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)) & (size - 1);
      while (table[h] >= 0 && !(at[table[h] * 3] === x && at[table[h] * 3 + 1] === y && at[table[h] * 3 + 2] === z)) h = (h + 1) & (size - 1);
      if (table[h] < 0) { at[n * 3] = x; at[n * 3 + 1] = y; at[n * 3 + 2] = z; table[h] = n++; }
      s.spot.push(table[h]);
    }
  }
  return n;
}

/* ---------- a part of the object as a lamp ---------- */
// Splits its triangles (nine numbers each, in metres) into groups that lie together, and long or wide ones into several lights.
export function lightsOfPart(T, power) {
  const n = T.length / 9, points = [];
  for (let i = 0; i < n; i++) { // evenly spread points, each with the area around it
    const t = T.subarray(i * 9, i * 9 + 9), a = [t[3] - t[0], t[4] - t[1], t[5] - t[2]], b = [t[6] - t[0], t[7] - t[1], t[8] - t[2]];
    const area = Math.hypot(a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]) / 2, k = Math.min(12, Math.ceil(Math.max(Math.hypot(...a), Math.hypot(...b)) / 0.25));
    for (let x = 0; x < k; x++) for (let y = 0; y < k - x; y++) { const u = (x + 1 / 3) / k, w = (y + 1 / 3) / k; points.push([0, 1, 2].map(c => t[c] + a[c] * u + b[c] * w).concat(area / (k * (k + 1) / 2) + 1e-9)); }
  }
  if (!points.length) return [];
  for (let cell = 0.4; ; cell *= 1.5) {
    const cells = new Map();
    for (const p of points) { const k = p.slice(0, 3).map(v => Math.floor(v / cell)).join(); (cells.get(k) ?? cells.set(k, []).get(k)).push(p); }
    // Neighbouring cells of one small thing belong together.
    const groups = [...cells.values()].map(list => { const sum = [0, 0, 0, 0]; for (const p of list) { for (let c = 0; c < 3; c++) sum[c] += p[c] * p[3]; sum[3] += p[3]; } return { list, weight: sum[3], at: sum.slice(0, 3).map(v => v / sum[3]) }; }).sort((a, b) => b.weight - a.weight), out = [];
    for (const g of groups) {
      const near = out.find(o => Math.hypot(...o.at.map((v, c) => v - g.at[c])) < cell * 0.8);
      if (!near) { out.push(g); continue; }
      const w = near.weight + g.weight;
      near.at = near.at.map((v, c) => (v * near.weight + g.at[c] * g.weight) / w); near.weight = w; near.list = near.list.concat(g.list);
    }
    if (out.length > 32) continue;
    // The power belongs to one lamp-sized thing. Lights that stand close together share it.
    return out.map(g => {
      const close = out.filter(o => Math.hypot(...o.at.map((v, c) => v - g.at[c])) < cell * 1.8).length;
      return { at: g.at, power: power / close, radius: Math.max(0.02, Math.min(cell, Math.max(...g.list.map(p => Math.hypot(p[0] - g.at[0], p[1] - g.at[1], p[2] - g.at[2]))))) };
    });
  }
}

/* ---------- several lamp colours ---------- */
// The strip has one row for every colour. A corner between two colours reads between their rows.
// Answers the colours in an order in which neighbours are alike, and a function that finds the place for a mix.
export function rowsFor(colours) {
  const far = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
  let rows = [];
  for (const first of colours) { // the shortest way through all of them
    const left = colours.filter(c => c !== first), way = [first];
    let long = 0;
    while (left.length) { left.sort((a, b) => far(a, way.at(-1)) - far(b, way.at(-1))); long += far(left[0], way.at(-1)); way.push(left.shift()); }
    if (!rows.length || long < rows.long) { rows = way; rows.long = long; }
  }
  return { rows, find: c => {
    let best = Infinity, at = 0;
    for (let i = 0; i < Math.max(1, rows.length - 1); i++) {
      const a = rows[i], b = rows[i + 1] ?? a, d = b.map((v, k) => v - a[k]), l = d[0] ** 2 + d[1] ** 2 + d[2] ** 2, t = l ? Math.min(1, Math.max(0, d.reduce((s, v, k) => s + v * (c[k] - a[k]), 0) / l)) : 0, f = far(c, a.map((v, k) => v + d[k] * t));
      if (f < best) { best = f; at = i + t; }
    }
    return (at + 0.5) / rows.length;
  } };
}
