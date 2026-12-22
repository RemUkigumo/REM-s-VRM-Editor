// The pictures of stickers, ready to be pressed onto an avatar.
const known = new WeakMap(); // file -> { plain, cutout }: finished pictures

export const pictureNow = (file, cutout) => known.get(file)?.[cutout ? 'cutout' : 'plain'];
export async function readPicture(file, cutout = false) { // answers { canvas, ratio, average }
  const have = known.get(file) ?? known.set(file, {}).get(file), kind = cutout ? 'cutout' : 'plain';
  return have[kind] ??= make(await load(file), cutout);
}
async function load(file) {
  const image = new Image(), url = URL.createObjectURL(file);
  try {
    await new Promise((ok, no) => { image.onload = ok; image.onerror = () => no(new Error('It is not a picture this browser can read.')); image.src = url; });
    return image;
  } finally { setTimeout(() => URL.revokeObjectURL(url), 1000); }
}
function make(image, cutout) {
  const w = image.naturalWidth || 512, h = image.naturalHeight || 512, S = Math.max(w, h) > 512 ? 1024 : 512, EDGE = 4;
  const canvas = Object.assign(document.createElement('canvas'), { width: S, height: S }), g = canvas.getContext('2d', { willReadFrequently: true });
  g.imageSmoothingQuality = 'high';
  g.drawImage(image, EDGE, EDGE, S - 2 * EDGE, S - 2 * EDGE); // an empty edge, so that nothing smears past the picture
  const p = g.getImageData(0, 0, S, S), d = p.data;
  if (cutout) clear(d, S, EDGE);
  let sum = 0, n = 0;
  for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 128) { sum += 0.3 * d[i] + 0.59 * d[i + 1] + 0.11 * d[i + 2]; n++; }
  spread(d, S);
  g.putImageData(p, 0, 0);
  return { canvas, ratio: w / h, average: n ? Math.max(0.06, sum / n / 255) : 1 };
}
// Takes away a plain background: everything of the corner's colour that touches the border.
function clear(d, S, EDGE) {
  const last = S - 1 - EDGE - 2, first = EDGE + 2, corner = (first * S + first) * 4, base = [d[corner], d[corner + 1], d[corner + 2]], seen = new Uint8Array(S * S), stack = [];
  for (let i = first; i <= last; i++) stack.push(first * S + i, last * S + i, i * S + first, i * S + last);
  while (stack.length) {
    const i = stack.pop(), x = i % S, y = (i - x) / S;
    if (seen[i]) continue;
    seen[i] = 1;
    const k = i * 4, far = Math.abs(d[k] - base[0]) + Math.abs(d[k + 1] - base[1]) + Math.abs(d[k + 2] - base[2]);
    if (d[k + 3] > 20 && far > 110) continue;
    d[k + 3] = far < 60 ? 0 : d[k + 3] * (far - 60) / 50;
    if (x > 0) stack.push(i - 1); if (x < S - 1) stack.push(i + 1); if (y > 0) stack.push(i - S); if (y < S - 1) stack.push(i + S);
  }
  for (let i = 0; i < S * S; i++) { const x = i % S, y = (i - x) / S; if (x < first || y < first || x > last || y > last) d[i * 4 + 3] = 0; }
}
// Gives the empty dots next to the picture its colour, or the outline would turn dark. They stay invisible.
function spread(d, S) {
  const FAINT = 24;
  for (let round = 0; round < 3; round++) {
    const add = [];
    for (let i = 0; i < S * S; i++) {
      if (d[i * 4 + 3] >= FAINT) continue;
      const x = i % S;
      let r = 0, g = 0, b = 0, n = 0;
      for (const [k, ok] of [[i - 1, x > 0], [i + 1, x < S - 1], [i - S, i >= S], [i + S, i < S * (S - 1)]]) if (ok && d[k * 4 + 3] >= FAINT) { r += d[k * 4]; g += d[k * 4 + 1]; b += d[k * 4 + 2]; n++; }
      if (n) add.push([i, r / n, g / n, b / n]);
    }
    for (const [i, r, g, b] of add) { d[i * 4] = r; d[i * 4 + 1] = g; d[i * 4 + 2] = b; d[i * 4 + 3] = FAINT; }
  }
}
