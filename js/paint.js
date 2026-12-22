// The brush and the same-colour picker. A painted area lives in the part's own picture coordinates.
import * as THREE from 'three';
import { MASK } from './geometry.js';
import { pictureOf } from './plan.js';

// Spots of the picture that lie within `radius` of a point on the avatar.
export function dab(live, solids, mask, point, normal, radius, erase) {
  const { avatar } = live, value = new THREE.Vector3(), r2 = radius * radius;
  for (const s of solids) {
    const { at, index } = s, uv = s.picture ??= movedUv(avatar, s);
    if (!uv) continue;
    for (let i = 0; i < index.length; i += 3) {
      const a = index[i], b = index[i + 1], c = index[i + 2], A = a * 3, B = b * 3, C = c * 3;
      if (Math.min(at[A], at[B], at[C]) > point.x + radius || Math.max(at[A], at[B], at[C]) < point.x - radius || Math.min(at[A + 1], at[B + 1], at[C + 1]) > point.y + radius
        || Math.max(at[A + 1], at[B + 1], at[C + 1]) < point.y - radius || Math.min(at[A + 2], at[B + 2], at[C + 2]) > point.z + radius || Math.max(at[A + 2], at[B + 2], at[C + 2]) < point.z - radius) continue;
      const ux = at[B] - at[A], uy = at[B + 1] - at[A + 1], uz = at[B + 2] - at[A + 2], vx = at[C] - at[A], vy = at[C + 1] - at[A + 1], vz = at[C + 2] - at[A + 2];
      value.set(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
      const area = value.length();
      if (!area || value.dot(normal) / area < -0.1) continue; // the far side of a thin part stays clean
      const x0 = uv[a * 2] * MASK, y0 = uv[a * 2 + 1] * MASK, x1 = uv[b * 2] * MASK, y1 = uv[b * 2 + 1] * MASK, x2 = uv[c * 2] * MASK, y2 = uv[c * 2 + 1] * MASK;
      const det = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0);
      if (Math.abs(det) < 1e-9) continue;
      const dot = Math.sqrt(area / Math.abs(det)), edge = 1.2 * Math.max(Math.hypot(x1 - x0, y1 - y0), Math.hypot(x2 - x0, y2 - y0), Math.hypot(x2 - x1, y2 - y1)) / Math.abs(det); // metres per dot; one dot over the edge
      const top = Math.ceil(Math.max(y0, y1, y2)) + 1, right = Math.ceil(Math.max(x0, x1, x2)) + 1;
      for (let y = Math.floor(Math.min(y0, y1, y2)) - 1; y <= top; y++) for (let x = Math.floor(Math.min(x0, x1, x2)) - 1; x <= right; x++) {
        const px = x + 0.5 - x0, py = y + 0.5 - y0, u = (px * (y2 - y0) - (x2 - x0) * py) / det, w = ((x1 - x0) * py - px * (y1 - y0)) / det;
        if (u < -edge || w < -edge || u + w > 1 + edge) continue;
        const dx = at[A] + ux * u + vx * w - point.x, dy = at[A + 1] + uy * u + vy * w - point.y, dz = at[A + 2] + uz * u + vz * w - point.z, d2 = dx * dx + dy * dy + dz * dz;
        if (d2 > r2 * 1.3) continue;
        const v = 255 * Math.min(1, Math.max(0, (radius - Math.sqrt(d2)) / dot + 0.5)), k = (y & MASK - 1) * MASK + (x & MASK - 1);
        if (erase) mask[k] = Math.min(mask[k], 255 - v); else mask[k] = Math.max(mask[k], v);
      }
    }
  }
}
function movedUv(avatar, s) {
  const t = pictureOf(avatar, s.m, s.p), from = s.mesh.geometry.attributes[t?.texCoord ? `uv${t.texCoord}` : 'uv'];
  if (!from) return null;
  const uv = new Float32Array(from.count * 2), move = t?.extensions?.KHR_texture_transform, { offset: [x, y] = [0, 0], rotation = 0, scale: [a, b] = [1, 1] } = move ?? {}, c = Math.cos(rotation), n = Math.sin(rotation);
  for (let i = 0; i < from.count; i++) { const u = from.getX(i), v = from.getY(i); uv[i * 2] = c * a * u + n * b * v + x; uv[i * 2 + 1] = -n * a * u + c * b * v + y; }
  return uv;
}
export const normalAt = (s, [a, b, c]) => { const p = i => new THREE.Vector3().fromArray(s.at, i * 3), o = p(a); return p(b).sub(o).cross(p(c).sub(o)).normalize(); };

// Adds every spot whose colour is close to the one that was tapped. Answers false when the part has no picture.
export function sameColour(live, hit, mask, tolerance, joined, erase) {
  const { avatar } = live, t = pictureOf(avatar, hit.m, hit.p), image = avatar.images[t?.index], uv = movedUv(avatar, hit.solid);
  if (!image || !uv) return false;
  const c = Object.assign(document.createElement('canvas'), { width: MASK, height: MASK }), g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(image, 0, 0, MASK, MASK);
  const d = g.getImageData(0, 0, MASK, MASK).data, [a, b, e] = hit.corners, k = 1 - hit.u - hit.w;
  const x = Math.floor((uv[a * 2] * k + uv[b * 2] * hit.u + uv[e * 2] * hit.w) * MASK) & MASK - 1, y = Math.floor((uv[a * 2 + 1] * k + uv[b * 2 + 1] * hit.u + uv[e * 2 + 1] * hit.w) * MASK) & MASK - 1;
  const at = (y * MASK + x) * 4, want = [d[at], d[at + 1], d[at + 2]], limit = 6 + tolerance * 130;
  // Brightness counts less than hue, so folds and shadows of the same cloth are caught too.
  const near = i => { const r = d[i * 4] - want[0], q = d[i * 4 + 1] - want[1], s = d[i * 4 + 2] - want[2], l = (r + q + s) / 3; return Math.sqrt((r - l) ** 2 + (q - l) ** 2 + (s - l) ** 2) * 1.6 + Math.abs(l) * 0.7; };
  const put = i => { const v = 255 * Math.min(1, Math.max(0, (limit - near(i)) / 8 + 0.5)); if (d[i * 4 + 3] < 40) return; mask[i] = erase ? Math.min(mask[i], 255 - v) : Math.max(mask[i], v); };
  if (!joined) { for (let i = 0; i < MASK * MASK; i++) put(i); return true; }
  const seen = new Uint8Array(MASK * MASK), stack = [y * MASK + x];
  while (stack.length) {
    const i = stack.pop();
    if (seen[i]) continue;
    seen[i] = 1; put(i);
    if (near(i) > limit) continue;
    const u = i % MASK, v = (i - u) / MASK;
    if (u) stack.push(i - 1); if (u < MASK - 1) stack.push(i + 1); if (v) stack.push(i - MASK); if (v < MASK - 1) stack.push(i + MASK);
  }
  return true;
}
