// Finds triangles that nobody can see. Plain numbers in, plain numbers out: nothing here knows about files or the page.
//
// First a grid of small cells fills the space, and water runs in from outside: through doors and windows into every room, but
// not into solid things or through cracks. Where the water gets, a camera can get. Then rays leave each triangle from many places.
// It can be seen when one of them meets the water before it meets a wall. Whenever there is doubt, a triangle stays.
export const COVER = 1, ONE_SIDED = 2, SOLID = 4, FREE = 8; // blocks the view, is only drawn from the front, stops a player, may be removed

// at: 9 numbers per triangle, in metres. flags: one number per triangle. Answers a list with 1 for every triangle that stays.
// pause(share) is called often; it may wait, and it may throw to stop.
export async function findSeen(at, flags, pause) {
  const n = flags.length, box = bounds(at), size = Math.max(...box.size) || 1;
  const gap = Math.min(0.0005, size * 1e-4), shape = { at, n, normal: normals(at), gap, size, box, tall: Math.min(1.5, size * 0.3) }; // closer than `gap` counts as touching
  const pick = bit => { const list = []; for (let i = 0; i < n; i++) if (flags[i] & bit && shape.normal[i * 4 + 3] > 0) list.push(i); return Uint32Array.from(list); };
  const cover = pick(COVER), walls = pick(SOLID), keep = Uint8Array.from(flags, f => f & FREE ? 0 : 1), slice = slicer(pause);

  const view = await tree(shape, cover, slice, flags), air = await flood(shape, cover, view, slice);
  await look(shape, view, air, keep, share => slice(0.05 + share * 0.85));

  // Feet and hands: things without collision hide what is behind them, but a player goes through them and stands on it.
  const hidden = [];
  for (let i = 0; i < n; i++) if (!keep[i] && flags[i] & SOLID) hidden.push(i);
  const everyWall = cover.every(i => flags[i] & SOLID), touch = everyWall && walls.length === cover.length ? view : await tree(shape, walls, slice);
  for (const i of hidden) if (shape.normal[i * 4 + 1] > 0.5 && headroom(shape, touch, i)) keep[i] = 1;
  if (!everyWall) {
    const mine = Uint8Array.from(flags, (f, i) => f & SOLID && !keep[i] ? 0 : 1), before = mine.slice(), body = await flood(shape, walls, touch, slice);
    await look(shape, touch, body, mine, share => slice(0.9 + share * 0.1), body.cell * 3);
    for (const i of hidden) if (mine[i] && !before[i]) keep[i] = 1;
  }
  await slice(1);
  return keep;
}
function slicer(pause) { // gives the page a moment to breathe a few times per second
  let last = 0;
  return async share => { const now = performance.now(); if (now - last < 150 && share < 1) return; await pause?.(share); last = performance.now(); };
}
function bounds(at) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < at.length; i++) { const k = i % 3, v = at[i]; if (v < min[k]) min[k] = v; if (v > max[k]) max[k] = v; }
  return { min, max, size: max.map((v, k) => Math.max(0, v - min[k])) };
}
// x, y, z of the direction it faces, and its area. Triangles without area get 0.
function normals(at) {
  const out = new Float32Array(at.length / 9 * 4);
  for (let i = 0, a = 0; a < at.length; i += 4, a += 9) {
    const e1x = at[a + 3] - at[a], e1y = at[a + 4] - at[a + 1], e1z = at[a + 5] - at[a + 2], e2x = at[a + 6] - at[a], e2y = at[a + 7] - at[a + 1], e2z = at[a + 8] - at[a + 2];
    const x = e1y * e2z - e1z * e2y, y = e1z * e2x - e1x * e2z, z = e1x * e2y - e1y * e2x, l = Math.sqrt(x * x + y * y + z * z);
    if (l > 1e-14) { out[i] = x / l; out[i + 1] = y / l; out[i + 2] = z / l; out[i + 3] = l / 2; }
  }
  return out;
}

/* ---------- a tree of boxes, so that a ray meets few triangles ---------- */
async function tree({ at, gap, normal }, list, slice, flags) {
  const n = list.length, mid = new Float32Array(n * 3), low = new Float32Array(n * 3), high = new Float32Array(n * 3), order = Uint32Array.from({ length: n }, (_, i) => i);
  for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) {
    const a = list[i] * 9 + k, lo = Math.min(at[a], at[a + 3], at[a + 6]) - gap * 1.01, hi = Math.max(at[a], at[a + 3], at[a + 6]) + gap * 1.01;
    low[i * 3 + k] = lo; high[i * 3 + k] = hi; mid[i * 3 + k] = (lo + hi) / 2;
  }
  // kid: the first of two children, or for an end the first triangle; many: how many triangles, 0 when it has children
  const most = Math.max(2, n * 2), side = new Float32Array(most * 6), kid = new Uint32Array(most), many = new Uint32Array(most), BINS = 12;
  const stack = [[0, 0, n]], c = new Uint32Array(BINS), b = new Float64Array(BINS * 6), right = new Float64Array(BINS), box = new Float64Array(6);
  let used = 1, work = 0;
  const grow = (into, o, i) => { for (let k = 0; k < 3; k++) { if (low[i + k] < into[o + k]) into[o + k] = low[i + k]; if (high[i + k] > into[o + 3 + k]) into[o + 3 + k] = high[i + k]; } };
  const empty = (into, o) => { for (let k = 0; k < 3; k++) { into[o + k] = Infinity; into[o + 3 + k] = -Infinity; } };
  const area = () => { const x = box[3] - box[0], y = box[4] - box[1], z = box[5] - box[2]; return x < 0 ? 0 : x * y + y * z + z * x; };
  while (stack.length) {
    const [node, from, to] = stack.pop(), size = to - from, o = node * 6;
    work += size;
    if (work > 400000) { work = 0; await slice(0); }
    empty(side, o);
    for (let i = from; i < to; i++) grow(side, o, order[i] * 3);
    let split = -1;
    if (size > 4) {
      let axis = 0, lo = 0, wide = -1;
      for (let k = 0; k < 3; k++) {
        let a = Infinity, z = -Infinity;
        for (let i = from; i < to; i++) { const m = mid[order[i] * 3 + k]; if (m < a) a = m; if (m > z) z = m; }
        if (z - a > wide) { wide = z - a; axis = k; lo = a; }
      }
      if (wide > 0) {
        const f = BINS * 0.9999 / wide;
        c.fill(0); for (let k = 0; k < BINS; k++) empty(b, k * 6);
        for (let i = from; i < to; i++) { const t = order[i], k = Math.floor((mid[t * 3 + axis] - lo) * f); c[k]++; grow(b, k * 6, t * 3); }
        const add = k => { for (let q = 0; q < 3; q++) { box[q] = Math.min(box[q], b[k * 6 + q]); box[q + 3] = Math.max(box[q + 3], b[k * 6 + q + 3]); } };
        empty(box, 0);
        for (let k = BINS - 1, sum = 0; k > 0; k--) { add(k); sum += c[k]; right[k] = sum * area(); }
        empty(box, 0);
        let best = Infinity, cut = 0;
        for (let k = 1, sum = 0; k < BINS; k++) { add(k - 1); sum += c[k - 1]; const cost = sum * area() + right[k]; if (sum && sum < size && cost < best) { best = cost; cut = k; } }
        if (cut) {
          let i = from, j = to - 1;
          while (i <= j) { const t = order[i]; if (Math.floor((mid[t * 3 + axis] - lo) * f) < cut) i++; else { order[i] = order[j]; order[j--] = t; } }
          split = i;
        }
      }
      if (split < 0 && size > 200) split = from + size >> 1; // many at the very same place
    }
    if (split <= from || split >= to) { kid[node] = from; many[node] = size; continue; }
    kid[node] = used; many[node] = 0;
    stack.push([used, from, split], [used + 1, split, to]);
    used += 2;
  }
  // The triangles in the order of the tree: a corner, two edges, and how far past each edge a hit still counts.
  const tri = new Float32Array(n * 12), id = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    const t = id[i] = list[order[i]], a = t * 9, o = i * 12, e = [0, 1, 2, 3, 4, 5].map(k => at[a + 3 + k] - at[a + k % 3]);
    for (let k = 0; k < 3; k++) { tri[o + k] = at[a + k]; tri[o + 3 + k] = e[k]; tri[o + 6 + k] = e[3 + k]; }
    const l1 = Math.hypot(e[0], e[1], e[2]), l2 = Math.hypot(e[3], e[4], e[5]), l3 = Math.hypot(e[3] - e[0], e[4] - e[1], e[5] - e[2]);
    const twice = Math.hypot(e[1] * e[5] - e[2] * e[4], e[2] * e[3] - e[0] * e[5], e[0] * e[4] - e[1] * e[3]), cap = 8 * gap / Math.max(l1, l2, l3);
    tri[o + 9] = Math.min(cap, gap * l2 / twice); tri[o + 10] = Math.min(cap, gap * l1 / twice); tri[o + 11] = 1 + Math.min(cap, gap * l3 / twice);
  }
  const todo = new Int32Array(128), T = { hit: -1, far: 0 };
  // The nearest triangle on the way, or -1. T.far tells how far away it is. With `any` the first one found is enough,
  // and a triangle that is only drawn from the front does not count when it is met from there: from behind nobody sees it, so a view goes through.
  T.cast = (ox, oy, oz, dx, dy, dz, max, any) => {
    const ix = 1 / (dx || 1e-20), iy = 1 / (dy || 1e-20), iz = 1 / (dz || 1e-20);
    let best = -1, near = max, top = 0;
    const enter = o => {
      const x1 = (side[o] - ox) * ix, x2 = (side[o + 3] - ox) * ix, y1 = (side[o + 1] - oy) * iy, y2 = (side[o + 4] - oy) * iy, z1 = (side[o + 2] - oz) * iz, z2 = (side[o + 5] - oz) * iz;
      let a = x1 < x2 ? x1 : x2, b = x1 < x2 ? x2 : x1;
      const ya = y1 < y2 ? y1 : y2, yb = y1 < y2 ? y2 : y1, za = z1 < z2 ? z1 : z2, zb = z1 < z2 ? z2 : z1;
      if (ya > a) a = ya; if (za > a) a = za; if (yb < b) b = yb; if (zb < b) b = zb;
      return b >= a && b >= 0 ? a : Infinity;
    };
    if (!n || enter(0) >= near) { T.far = max; return -1; }
    todo[top++] = 0;
    while (top) {
      const node = todo[--top], count = many[node];
      if (!count) {
        const l = kid[node], a = enter(l * 6), b = enter(l * 6 + 6);
        if (a < b) { if (b < near) todo[top++] = l + 1; if (a < near) todo[top++] = l; } else { if (a < near) todo[top++] = l; if (b < near) todo[top++] = l + 1; }
        continue;
      }
      for (let i = kid[node], end = i + count; i < end; i++) {
        const o = i * 12, ax = tri[o + 3], ay = tri[o + 4], az = tri[o + 5], bx = tri[o + 6], by = tri[o + 7], bz = tri[o + 8];
        const px = dy * bz - dz * by, py = dz * bx - dx * bz, pz = dx * by - dy * bx, det = ax * px + ay * py + az * pz;
        if (det === 0) continue;
        const inv = 1 / det, tx = ox - tri[o], ty = oy - tri[o + 1], tz = oz - tri[o + 2], u = (tx * px + ty * py + tz * pz) * inv;
        if (!(u >= -tri[o + 9])) continue;
        const qx = ty * az - tz * ay, qy = tz * ax - tx * az, qz = tx * ay - ty * ax, v = (dx * qx + dy * qy + dz * qz) * inv;
        if (!(v >= -tri[o + 10]) || u + v > tri[o + 11]) continue;
        const t = (bx * qx + by * qy + bz * qz) * inv;
        if (!(t > 0 && t < near)) continue;
        if (any) { const q = id[i] * 4; if (flags && flags[id[i]] & ONE_SIDED && dx * normal[q] + dy * normal[q + 1] + dz * normal[q + 2] < 0) continue; T.far = t; return id[i]; }
        near = t; best = id[i];
      }
    }
    T.far = near;
    return best;
  };
  return T;
}

/* ---------- where a camera can be ---------- */
const WALL = 1, WATER = 2; // 0 is a cell that nothing reached yet
async function flood(shape, list, world, slice) {
  const { at, normal, box, size, tall, gap } = shape;
  let cell = Math.min(0.1, size / 60);
  const count = c => box.size.reduce((p, v) => p * (Math.ceil(v / c) + 4), 1);
  while (count(cell) > 2.4e7) cell *= 1.1;
  const [nx, ny, nz] = box.size.map(v => Math.ceil(v / cell) + 4), step = [1, nx, nx * ny], many = [nx, ny, nz], low = box.min.map(v => v - cell * 2), grid = new Uint8Array(nx * ny * nz);
  // Every cell that a triangle touches is wall. Seen along the axis it faces most, each column needs only a short stretch.
  const p = new Float64Array(9);
  for (let q = 0; q < list.length; q++) {
    if (!(q & 255)) await slice(0.02);
    const t = list[q], a = t * 9, m = [0, 1, 2].map(k => Math.abs(normal[t * 4 + k])), k = m[0] > m[1] && m[0] > m[2] ? 0 : m[1] > m[2] ? 1 : 2, u = (k + 1) % 3, v = (k + 2) % 3;
    for (let c = 0; c < 9; c++) p[c] = (at[a + c] - low[c % 3]) / cell;
    const lo = c => Math.min(p[c], p[c + 3], p[c + 6]), hi = c => Math.max(p[c], p[c + 3], p[c + 6]), nk = normal[t * 4 + k], su = -normal[t * 4 + u] / nk, sv = -normal[t * 4 + v] / nk;
    const kLow = Math.max(0, Math.floor(lo(k) - 0.01)), kHigh = Math.min(many[k] - 1, Math.floor(hi(k) + 0.01)), u1 = Math.floor(hi(u) + 0.01), v1 = Math.floor(hi(v) + 0.01), spread = (Math.abs(su) + Math.abs(sv)) / 2 + 0.01;
    const edges = [0, 3, 6].map(c => { const d = (c + 3) % 9, x = p[d + u] - p[c + u], y = p[d + v] - p[c + v]; return [-y, x, y * p[c + u] - x * p[c + v]]; }), turn = nk < 0 ? -1 : 1;
    for (const e of edges) { for (let c = 0; c < 3; c++) e[c] *= turn; e[2] += (Math.abs(e[0]) + Math.abs(e[1])) * 0.51; }
    for (let i = Math.floor(lo(u) - 0.01); i <= u1; i++) for (let j = Math.floor(lo(v) - 0.01); j <= v1; j++) {
      const x = i + 0.5, y = j + 0.5;
      if (edges[0][0] * x + edges[0][1] * y + edges[0][2] < 0 || edges[1][0] * x + edges[1][1] * y + edges[1][2] < 0 || edges[2][0] * x + edges[2][1] * y + edges[2][2] < 0) continue;
      const z = p[k] + su * (x - p[u]) + sv * (y - p[v]), first = Math.max(kLow, Math.floor(z - spread)), last = Math.min(kHigh, Math.floor(z + spread)), o = i * step[u] + j * step[v];
      for (let d = first; d <= last; d++) grid[o + d * step[k]] = WALL;
    }
  }
  const stack = new Uint32Array(grid.length);
  const fill = async (seed, as) => { // answers how many cells it filled; they stay listed in `stack`
    let read = 0, end = 1;
    stack[0] = seed; grid[seed] = as;
    while (read < end) {
      if (!(read & 65535)) await slice(0.04);
      const c = stack[read++], x = c % nx, y = Math.floor(c / nx) % ny, z = Math.floor(c / (nx * ny));
      if (x > 0 && !grid[c - 1]) { grid[c - 1] = as; stack[end++] = c - 1; }
      if (x < nx - 1 && !grid[c + 1]) { grid[c + 1] = as; stack[end++] = c + 1; }
      if (y > 0 && !grid[c - nx]) { grid[c - nx] = as; stack[end++] = c - nx; }
      if (y < ny - 1 && !grid[c + nx]) { grid[c + nx] = as; stack[end++] = c + nx; }
      if (z > 0 && !grid[c - nx * ny]) { grid[c - nx * ny] = as; stack[end++] = c - nx * ny; }
      if (z < nz - 1 && !grid[c + nx * ny]) { grid[c + nx * ny] = as; stack[end++] = c + nx * ny; }
    }
    return end;
  };
  await fill(0, WATER);
  // Closed spaces. A room without a way in could still be a place that somebody is taken to, so it counts when a person fits in
  // and most of its walls face into it. Inside a solid thing the walls face away.
  const DRY = 3, least = Math.max(1, 0.3 * tall ** 3 / cell ** 3);
  for (let c = 0; c < grid.length; c++) {
    if (!(c & 1048575)) await slice(0.04);
    if (grid[c]) continue;
    const cells = await fill(c, DRY);
    if (cells < least) continue;
    let fronts = 0, hits = 0, fits = 0;
    for (let k = 0; k < 400; k++) {
      const s = stack[Math.floor((k * 0.618034 % 1) * cells)], o = [s % nx, Math.floor(s / nx) % ny, Math.floor(s / (nx * ny))].map((v, i) => low[i] + (v + 0.5) * cell);
      const free = (x, y, z) => { const j = world.cast(...o, x, y, z, 1e9, false); if (j >= 0) { hits++; if (x * normal[j * 4] + y * normal[j * 4 + 1] + z * normal[j * 4 + 2] < 0) fronts++; } return world.far; };
      const r = [[0, 1, 0], [1, 0, 0], [0, 0, 1]].map(([x, y, z]) => { const e = 1e-4; return free(x || e, y || e, z || e) + free(-x || e, -y || e, -z || e); });
      if (r[0] > tall && r[1] > tall * 0.5 && r[2] > tall * 0.5) fits++;
    }
    if (fits > 4 && fronts > hits * 0.5) for (let i = 0; i < cells; i++) grid[stack[i]] = WATER;
  }
  // How far it is to the water, or Infinity when that is more than `max`. Outside the grid there is always water.
  const toWater = (x, y, z, dx, dy, dz, max) => {
    x = (x - low[0]) / cell; y = (y - low[1]) / cell; z = (z - low[2]) / cell; max /= cell;
    let i = Math.floor(x), j = Math.floor(y), k = Math.floor(z);
    const sx = dx < 0 ? -1 : 1, sy = dy < 0 ? -1 : 1, sz = dz < 0 ? -1 : 1, ex = Math.abs(1 / (dx || 1e-12)), ey = Math.abs(1 / (dy || 1e-12)), ez = Math.abs(1 / (dz || 1e-12));
    let tx = (sx > 0 ? i + 1 - x : x - i) * ex, ty = (sy > 0 ? j + 1 - y : y - j) * ey, tz = (sz > 0 ? k + 1 - z : z - k) * ez;
    for (let t = 0; t <= max;) {
      if (i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nz || grid[i + j * nx + k * nx * ny] === WATER) return t * cell;
      if (tx < ty && tx < tz) { t = tx; i += sx; tx += ex; } else if (ty < tz) { t = ty; j += sy; ty += ey; } else { t = tz; k += sz; tz += ez; }
    }
    return Infinity;
  };
  return { toWater, cell };
}

/* ---------- looking out of every triangle ---------- */
// Marks in `keep` what can be seen. reach: how far the water may be away.
async function look({ at, normal, gap, size, n }, world, air, keep, slice, reach = Infinity) {
  const { cast } = world, off = gap * 1.2, p = new Float64Array(3);
  let seed = 2463534242;
  const rnd = () => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return (seed >>> 0) / 4294967296; }; // always the same, so the same file gives the same result
  // Places on a triangle: its middle, its corners, then evenly over its edges and its face.
  const place = (i, k) => {
    let u, v;
    if (k === 0) u = v = 1 / 3;
    else if (k < 4) { u = k === 1 ? 0.96 : 0.02; v = k === 2 ? 0.96 : 0.02; }
    else {
      const s = (i * 0.618034 + k * 0.7548776662) % 1, t = (i * 0.414214 + k * 0.5698402910) % 1;
      if (k % 2) { // edges: mostly within millimetres, where a narrow gap still lets something show
        const e = k % 3, a = i * 9, b = e === 0 ? 3 : 0, c = e === 2 ? 3 : 6, from = e === 2 ? 0 : b, long = Math.hypot(at[a + c] - at[a + from], at[a + c + 1] - at[a + from + 1], at[a + c + 2] - at[a + from + 2]);
        const w = Math.min(0.2, (gap * 2 + t * t * t * size * 0.004) * long / (2 * normal[i * 4 + 3])), z = s * (1 - w);
        if (e === 0) { v = z; u = 1 - w - z; } else if (e === 1) { u = w; v = z; } else { v = w; u = z; }
      }
      else { u = s; v = t; if (u + v > 1) { u = 1 - u; v = 1 - v; } }
    }
    const a = i * 9, w = 1 - u - v;
    for (let c = 0; c < 3; c++) p[c] = at[a + c] * w + at[a + 3 + c] * u + at[a + 6 + c] * v;
  };
  const seen = (i, back, k) => {
    place(i, k);
    const s = back ? -1 : 1, nx = normal[i * 4] * s, ny = normal[i * 4 + 1] * s, nz = normal[i * 4 + 2] * s;
    let x = p[0] + nx * off, y = p[1] + ny * off, z = p[2] + nz * off, dx, dy, dz, l;
    do { dx = rnd() * 2 - 1; dy = rnd() * 2 - 1; dz = rnd() * 2 - 1; l = dx * dx + dy * dy + dz * dz; } while (l > 1 || l < 1e-4);
    l = Math.sqrt(l); dx /= l; dy /= l; dz /= l;
    if (k & 2) { const flat = dx * nx + dy * ny + dz * nz, f = Math.abs(flat) * flat * flat - flat; dx += nx * f; dy += ny * f; dz += nz * f; } // along the surface, the way out of narrow gaps
    else { dx += nx; dy += ny; dz += nz; }
    l = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (l < 1e-3) { dx = nx; dy = ny; dz = nz; l = 1; }
    dx /= l; dy /= l; dz /= l;
    const far = air.toWater(x, y, z, dx, dy, dz, reach);
    return far < Infinity && (far === 0 || cast(x, y, z, dx, dy, dz, far, true) < 0);
  };
  // Bigger triangles are tried in more places. Everybody gets a first try before anybody gets a second.
  const step = Math.max(0.03, size / 250), goal = i => { const a = i * 9, round = Math.hypot(at[a + 3] - at[a], at[a + 4] - at[a + 1], at[a + 5] - at[a + 2]) + Math.hypot(at[a + 6] - at[a], at[a + 7] - at[a + 1], at[a + 8] - at[a + 2]); return Math.min(1500, Math.max(40, 2 * normal[i * 4 + 3] / step ** 2, 6 * round / step)); };
  let left = [], tries = 2, k = 0;
  for (let i = 0; i < n; i++) if (!keep[i] && normal[i * 4 + 3] > 0) left.push(i);
  const rounds = 10;
  let more = 1; // small objects are quick, so they are searched more closely
  for (let r = 0; left.length; r++) {
    for (let q = 0; q < left.length; q++) {
      const i = left[q];
      if (!(q & 63)) await slice(Math.min(1, (r + q / left.length) / rounds));
      const end = Math.min(k + tries, goal(i) * more);
      for (let c = k; c < end; c++) if (seen(i, 0, c) || seen(i, 1, c)) { keep[i] = 1; break; }
    }
    k += tries; if (r) tries *= 2;
    left = left.filter(i => !keep[i]);
    if (r === 3) more = Math.min(12, Math.max(1, 5e4 / left.length));
    left = left.filter(i => goal(i) * more > k);
  }
}

// Is there a place to stand on this triangle?
function headroom({ at, normal, gap, tall }, { cast }, i) {
  const a = i * 9, spots = [[1 / 3, 1 / 3], [0.9, 0.05], [0.05, 0.9], [0.05, 0.05], [0.48, 0.48], [0.48, 0.04], [0.04, 0.48]], step = Math.max(0.2, tall / 5), more = Math.min(200, Math.ceil(normal[i * 4 + 3] / step ** 2));
  for (let k = 0; k < more; k++) { const u = (k * 0.7548776662) % 1, v = (k * 0.5698402910) % 1; spots.push(u + v > 1 ? [1 - u, 1 - v] : [u, v]); }
  return spots.some(([u, v]) => { const w = 1 - u - v, o = k => at[a + k] * w + at[a + 3 + k] * u + at[a + 6 + k] * v + normal[i * 4 + k] * gap * 1.2; return cast(o(0), o(1), o(2), 1e-4, 1, 1e-4, tall, false) < 0; });
}
