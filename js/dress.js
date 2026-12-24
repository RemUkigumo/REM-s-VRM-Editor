// Turns a "look" (toon or PBR, glass, metal, glow, patterns, effects) into a glTF material and its animated values.
// The viewer loads the same material that the export writes, so the preview is the result.
import * as THREE from 'three';
import { MASK } from './geometry.js';
import { pulseAt, cyclesFor, random } from './loop.js';

export const GLOW = 2; // full glow strength; MEs starts to bloom around 1.2
const plain = { shade: 'pbr', amount: 0, flat: false, coat: 0, glass: 0, sheen: 0, glow: 0 };
// metal and rough are null while the part keeps the values from its file.
export const PRESETS = {
  original: { label: 'Original', shade: 'original', metal: null, rough: null },
  toon: { label: 'Toon', shade: 'toon', metal: null, rough: null },
  pbr: { label: 'PBR', metal: null, rough: null },
  matte: { label: 'Matte', metal: 0, rough: 0.95 },
  metal: { label: 'Metal', metal: 1, rough: 0.32, colour: '#d9dde2', amount: 0.85 },
  chrome: { label: 'Chrome', metal: 1, rough: 0.06, colour: '#eef2f6', amount: 1, flat: true },
  glass: { label: 'Glass', metal: 0, rough: 0.05, glass: 1, colour: '#d6f0ff', amount: 1, flat: true },
  neon: { label: 'Neon', metal: 0, rough: 0.6, glow: 0.8, glowColour: '#ff2fa0', colour: '#201018', amount: 1, flat: true },
  latex: { label: 'Latex', metal: 0, rough: 0.28, coat: 1 },
  velvet: { label: 'Velvet', metal: 0, rough: 0.9, sheen: 1 },
};
// Some materials bring a colour. The visitor's own colour waits in `own` and comes back with the next material that has none.
export const newLook = (preset = 'original', old = {}) => {
  const { label, ...values } = PRESETS[preset], { own: kept, ...rest } = old, last = PRESETS[old.preset];
  const own = last?.colour && old.colour === last.colour ? kept : old.colour ? { colour: old.colour, amount: old.amount } : undefined;
  return { glowColour: '#ff2fa0', pattern: null, effect: null, ...rest, ...plain, colour: '#8fcdf5', ...own, ...values, ...(values.colour && own ? { own } : {}), preset };
};
export const isPlain = look => !look || look.shade === 'original' && !look.amount && !look.glow && !look.pattern && !look.effect;

export const PATTERNS = { rain: 'Number rain', stars: 'Stars', hearts: 'Hearts', stripes: 'Stripes', dots: 'Dots', waves: 'Waves', grid: 'Grid', spiral: 'Spiral' };
export const newPattern = kind => ({ kind, colour: { rain: '#38ff7a', stars: '#fff1a8', hearts: '#ff5d9e', spiral: '#ff2f55' }[kind] ?? '#6fd0ff',
  size: kind === 'rain' ? 0.35 : 0.18, seconds: kind === 'spiral' ? 4 : 8, strength: 0.8, up: false });

/* ---------- pictures ---------- */
const canvas = size => Object.assign(document.createElement('canvas'), { width: size, height: size });

// Repeating white shapes on black. Everything is drawn nine times so that the edges fit together.
export function drawPattern(kind) {
  const S = 512, c = canvas(S), g = c.getContext('2d'), rnd = random(kind.length * 7 + 3);
  g.fillStyle = '#000'; g.fillRect(0, 0, S, S);
  g.fillStyle = g.strokeStyle = '#fff'; g.lineCap = 'round';
  const tiled = draw => { for (const x of [-S, 0, S]) for (const y of [-S, 0, S]) { g.save(); g.translate(x, y); draw(); g.restore(); } };
  const shape = (x, y, r, points) => tiled(() => { g.beginPath(); points.forEach(([a, b], i) => g[i ? 'lineTo' : 'moveTo'](x + a * r, y + b * r)); g.fill(); });
  const spots = (n, gap) => { // scattered, never touching
    const out = [];
    for (let i = 0; out.length < n && i < 4000; i++) {
      const x = rnd() * S, y = rnd() * S;
      const near = (a, b) => { const d = Math.abs(a - b); return Math.min(d, S - d); };
      if (out.every(o => Math.hypot(near(o[0], x), near(o[1], y)) > gap)) out.push([x, y]);
    }
    return out;
  };
  if (kind === 'rain') {
    const cell = 32;
    g.font = `700 ${cell - 4}px ui-monospace,Menlo,Consolas,monospace`; g.textAlign = 'center'; g.textBaseline = 'middle';
    for (let x = 0; x < S / cell; x++) {
      const start = Math.floor(rnd() * 16), length = 7 + Math.floor(rnd() * 6);
      for (let i = 0; i < length; i++) {
        g.globalAlpha = i === length - 1 ? 1 : 0.25 + 0.65 * (i / length);
        g.fillText(Math.floor(rnd() * 10), (x + 0.5) * cell, ((start + i) % 16 + 0.5) * cell);
      }
    }
    g.globalAlpha = 1;
  }
  if (kind === 'stars') for (const [x, y] of spots(20, 84)) {
    const r = 12 + rnd() * 24;
    shape(x, y, r, Array.from({ length: 8 }, (_, i) => { const a = i * Math.PI / 4, d = i % 2 ? 0.26 : 1; return [Math.sin(a) * d, Math.cos(a) * d]; }));
  }
  if (kind === 'hearts') for (const [x, y] of spots(15, 104)) {
    shape(x, y, (20 + rnd() * 14) / 16, Array.from({ length: 40 }, (_, i) => { const a = i / 40 * 2 * Math.PI;
      return [16 * Math.sin(a) ** 3, -(13 * Math.cos(a) - 5 * Math.cos(2 * a) - 2 * Math.cos(3 * a) - Math.cos(4 * a))]; }));
  }
  if (kind === 'dots') for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) shape((x + (y % 2) / 2) * 128, (y + 0.5) * 128, 30, Array.from({ length: 28 }, (_, i) => [Math.sin(i / 14 * Math.PI), Math.cos(i / 14 * Math.PI)]));
  if (kind === 'stripes') tiled(() => { for (const x of [0, S / 2]) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x + 90, 0); g.lineTo(x + 90 + S, S); g.lineTo(x + S, S); g.fill(); } });
  if (kind === 'waves') { g.lineWidth = 16; tiled(() => { for (let y = 64; y < S; y += 128) { g.beginPath(); for (let x = 0; x <= S; x += 8) g.lineTo(x, y + Math.sin(x / S * 4 * Math.PI) * 26); g.stroke(); } }); }
  if (kind === 'grid') { g.lineWidth = 9; tiled(() => { for (let k = 0; k < S; k += 128) { g.strokeRect(k, -9, 0.01, S + 18); g.strokeRect(-9, k, S + 18, 0.01); } }); }
  if (kind === 'spiral') {
    g.lineWidth = 24;
    for (const arm of [0, Math.PI]) { g.beginPath(); for (let a = 0; a < 5.2 * Math.PI; a += 0.08) { const r = a * 14; g.lineTo(S / 2 + Math.cos(a + arm) * r, S / 2 + Math.sin(a + arm) * r); } g.stroke(); }
  }
  return c;
}

const rgb = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
// Several colours in one picture (a look with `tones`): the main colour of the picture becomes the new colour, other colours become the
// second one, the dark spots a deep shade and the bright ones a light tint. So a drawing with many colours stays one.
function toner(image, { base, second, deep, light }, average) {
  const c = canvas(96), g = c.getContext('2d', { willReadFrequently: true }), count = new Float32Array(24);
  g.drawImage(image, 0, 0, 96, 96);
  const d = g.getImageData(0, 0, 96, 96).data, [B, S, D, L] = [base, second, deep, light].map(rgb), smooth = (x, a, b) => { x = Math.min(1, Math.max(0, (x - a) / (b - a))); return x * x * (3 - 2 * x); };
  let hue = 0, strong = 0, all = 0, main = -1;
  const read = (r, g, b) => { const high = Math.max(r, g, b), k = high - Math.min(r, g, b); strong = high ? k / high * Math.min(1, high / 60) : 0; hue = !k ? 0 : high === r ? ((g - b) / k + 6) % 6 * 4 : high === g ? ((b - r) / k + 2) * 4 : ((r - g) / k + 4) * 4; };
  for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 100) { read(d[i], d[i + 1], d[i + 2]); all++; if (strong > 0.3) count[Math.floor(hue) % 24]++; }
  const near = Array.from(count, (n, i) => n + 0.7 * (count[(i + 1) % 24] + count[(i + 23) % 24]));
  if (count.reduce((n, v) => n + v, 0) > all * 0.12) main = near.indexOf(Math.max(...near)) + 0.5; // -1: a black, white or grey picture
  const middle = Math.max(average, 0.17); // black clothes stay darker than white ones
  return (d, i, amount) => {
    const lum = (0.3 * d[i] + 0.59 * d[i + 1] + 0.11 * d[i + 2]) / 255 / middle;
    read(d[i], d[i + 1], d[i + 2]);
    const away = Math.abs(hue - main), other = smooth(strong, 0.2, 0.4) * (main < 0 ? 1 : smooth(Math.min(away, 24 - away), 1.8, 3.4)), dark = 1 - Math.min(1, lum) ** 0.8, over = Math.min(0.96, Math.max(0, (lum - 1.08) * 0.75));
    const white = main < 0 ? 0 : 0.97 * (1 - smooth(strong, 0.08, 0.24)) * smooth(lum * middle, 0.6, 0.85); // white cuffs and collars stay light
    for (let k = 0; k < 3; k++) { let v = B[k] + (S[k] - B[k]) * other; v += (D[k] - v) * dark; v += (L[k] - v) * Math.max(over, white); d[i + k] += (v - d[i + k]) * amount; }
  };
}
// The part's own picture, recoloured, cut to a painted area, or with painted areas cut out of it.
function bake(image, { mask, cuts, colour, amount, flat, average, max, tones }) {
  const size = Math.min(max, Math.max(image?.width ?? 0, mask || cuts.length ? MASK : 64)), c = canvas(size), g = c.getContext('2d', { willReadFrequently: true });
  if (image) g.drawImage(image, 0, 0, size, size); else { g.fillStyle = '#fff'; g.fillRect(0, 0, size, size); }
  const pixels = g.getImageData(0, 0, size, size), d = pixels.data;
  if (amount && tones && image && !flat) {
    const tone = toner(image, { base: colour, ...tones }, average);
    for (let i = 0; i < d.length; i += 4) tone(d, i, amount);
  } else if (amount) {
    const to = rgb(colour);
    for (let i = 0; i < d.length; i += 4) {
      // Keep the shading of the picture: darker spots get a darker shade of the new colour.
      const light = flat ? 1 : (0.3 * d[i] + 0.59 * d[i + 1] + 0.11 * d[i + 2]) / 255 / average, over = Math.min(1, Math.max(0, (light - 1) * 0.5));
      for (let k = 0; k < 3; k++) {
        const v = to[k] * Math.min(1, light);
        d[i + k] += (v + (255 - v) * over - d[i + k]) * amount;
      }
    }
  }
  const layer = m => { // a mask at the picture's size
    const small = canvas(MASK), sg = small.getContext('2d'), dots = sg.createImageData(MASK, MASK);
    for (let i = 0; i < m.length; i++) dots.data[i * 4 + 3] = m[i];
    sg.putImageData(dots, 0, 0);
    if (size === MASK) return dots.data;
    const big = canvas(size), bg = big.getContext('2d', { willReadFrequently: true });
    bg.drawImage(small, 0, 0, size, size);
    return bg.getImageData(0, 0, size, size).data;
  };
  if (mask) { const a = layer(mask); for (let i = 3; i < d.length; i += 4) d[i] = d[i] * a[i] / 255; }
  for (const m of cuts) { const a = layer(m); for (let i = 3; i < d.length; i += 4) d[i] = d[i] * (255 - a[i]) / 255; }
  g.putImageData(pixels, 0, 0);
  return c;
}

/* ---------- the material ---------- */
const linear = hex => new THREE.Color(hex).toArray();
const mix = (a, b, t) => a + (b - a) * t;

// A sticker keeps only the way its base is lit: every other picture is laid out for the base.
function bare({ name, alphaCutoff, doubleSided, extensions: { VRMC_materials_mtoon: toon, KHR_materials_unlit: unlit } = {} }) {
  return { name, doubleSided, alphaMode: 'MASK', alphaCutoff: 0.5, pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 1], baseColorTexture: { index: -1 }, metallicFactor: 0, roughnessFactor: 0.7 },
    extensions: { ...toon && { VRMC_materials_mtoon: { specVersion: '1.0', shadeColorFactor: [0.85, 0.82, 0.88], shadingShiftFactor: toon.shadingShiftFactor ?? 0, shadingToonyFactor: toon.shadingToonyFactor ?? 0.9, giEqualizationFactor: toon.giEqualizationFactor ?? 0.9 } }, ...unlit && { KHR_materials_unlit: {} } } };
}
// Painted areas on top of glass or see-through looks need a hole in the part below.
export const needsHole = look => !!look && (look.glass > 0 || look.effect?.type === 'fade');

// def: the material from the file. look: what the visitor chose.
// ctx: { loop, beat, max, old, unlit, average, mask, sticker, cuts, image(i), texture(canvas, { alpha, clamp }) }
// Answers { def, anims: [{ path, type, times, at(t) }] }; paths are below the material.
export function dress(source, look, ctx) {
  const def = ctx.sticker ? bare(source) : structuredClone(source), ext = def.extensions ??= {}, anims = [], { loop } = ctx, effect = look.effect, pattern = look.pattern, follows = effect?.beat && ctx.beat;
  const pbr = def.pbrMetallicRoughness ??= {}, base = pbr.baseColorFactor ??= [1, 1, 1, 1];
  const lights = look.glow > 0 || pattern || effect?.type === 'glow';
  let toon = !!ext.VRMC_materials_mtoon, unlit = !!ext.KHR_materials_unlit;

  if (look.shade === 'toon' && !toon) {
    ext.VRMC_materials_mtoon = { specVersion: '1.0', shadeColorFactor: [0.72, 0.66, 0.74], shadingShiftFactor: -0.1, shadingToonyFactor: 0.9, giEqualizationFactor: 0.9,
      ...pbr.baseColorTexture && { shadeMultiplyTexture: structuredClone(pbr.baseColorTexture) } };
    toon = true;
  }
  const realistic = look.shade === 'pbr' || lights;
  if (realistic || ctx.old && effect) { // MEs does not animate VRM 0.x toon materials, so they turn into plain ones
    if (toon || unlit) {
      pbr.metallicFactor = 0; // left out it means "chrome"
      pbr.roughnessFactor = Math.max(pbr.roughnessFactor ?? 0.9, 0.6);
      delete pbr.metallicRoughnessTexture;
    }
    delete ext.VRMC_materials_mtoon;
    if (realistic || !ctx.unlit) delete ext.KHR_materials_unlit; else ext.KHR_materials_unlit = {};
    toon = unlit = false;
  }
  if (look.shade === 'pbr') {
    if (look.metal !== null) { pbr.metallicFactor = look.metal; delete pbr.metallicRoughnessTexture; }
    if (look.rough !== null) { pbr.roughnessFactor = look.rough; delete pbr.metallicRoughnessTexture; }
    if (look.coat) ext.KHR_materials_clearcoat = { clearcoatFactor: look.coat, clearcoatRoughnessFactor: 0.08 };
    if (look.sheen) ext.KHR_materials_sheen = { sheenColorFactor: linear(look.amount ? look.colour : '#ffffff').map(c => c * look.sheen), sheenRoughnessFactor: 0.4 };
    if (look.glass) {
      ext.KHR_materials_transmission = { transmissionFactor: look.glass };
      ext.KHR_materials_ior = { ior: 1.45 };
      ext.KHR_materials_volume = { thicknessFactor: 0.02, attenuationColor: linear(look.colour), attenuationDistance: 0.15 };
      def.doubleSided = false;
      if (def.alphaMode === 'BLEND') def.alphaMode = pbr.baseColorTexture ? 'MASK' : 'OPAQUE';
    }
    if (look.flat && look.preset !== 'velvet') { delete def.normalTexture; delete def.occlusionTexture; }
  }

  // Colour. A part without a picture takes the colour directly.
  const cutting = ctx.mask || ctx.cuts.length || ctx.sticker, needsAlpha = cutting || (def.alphaMode ?? 'OPAQUE') !== 'OPAQUE';
  if (look.amount && (look.flat && !needsAlpha || !pbr.baseColorTexture)) {
    linear(look.colour).forEach((c, k) => { base[k] = look.flat ? c * look.amount + base[k] * (1 - look.amount) : mix(base[k], c, look.amount); });
    if (look.flat) { delete pbr.baseColorTexture; if (toon) delete ext.VRMC_materials_mtoon.shadeMultiplyTexture; }
    if (toon) ext.VRMC_materials_mtoon.shadeColorFactor = base.slice(0, 3).map(c => c * 0.6);
  }
  if (cutting || look.amount && pbr.baseColorTexture) {
    const was = pbr.baseColorTexture, amount = pbr.baseColorTexture ? look.amount : 0;
    const tones = look.tones?.base === look.colour && look.tones; // another colour picked by hand ends them
    const image = ctx.sticker?.canvas ?? (was && ctx.image(was.index));
    const index = ctx.texture(['bake', was?.index, look.colour, amount, look.flat, ctx.average, ctx.maskKey, ctx.max, tones && Object.values(tones)].join(),
      () => bake(image, { mask: ctx.mask, cuts: ctx.cuts, colour: look.colour, amount, flat: look.flat, average: ctx.average, max: ctx.max, tones }), { alpha: needsAlpha, clamp: !!ctx.sticker });
    pbr.baseColorTexture = { ...was, index };
    if (amount) for (let k = 0; k < 3; k++) base[k] = mix(base[k], 1, amount);
    const shade = ext.VRMC_materials_mtoon;
    if (shade && (amount || ctx.sticker)) { shade.shadeMultiplyTexture = structuredClone(pbr.baseColorTexture); }
    if (cutting && (def.alphaMode ?? 'OPAQUE') === 'OPAQUE') def.alphaMode = 'MASK';
    if (def.alphaMode === 'MASK') def.alphaCutoff ??= 0.5;
  }

  // Painted lamp light (lights.js) is a glow that stays under a new colour, in the colour that the surface has now. Glass takes none.
  const tint = def.extras?.painted_light;
  if (tint && lights) delete def.extras.painted_light;
  else if (tint && (look.amount || look.glass)) {
    const to = linear(look.colour), now = tint.map((c, k) => mix(c, to[k], look.amount)), factor = now.map((c, k) => (0.12 + 0.88 * c) / (0.12 + 0.88 * tint[k]) * (1 - (look.shade === 'pbr' ? look.glass : 0))), top = Math.max(1, ...factor);
    def.emissiveFactor = factor.map(v => v / top);
    if (top > 1) ext.KHR_materials_emissive_strength = { emissiveStrength: top };
    def.extras.painted_light = now;
  }

  if (lights) {
    const colour = linear(effect?.type === 'glow' ? effect.colour : pattern ? pattern.colour : look.glowColour);
    const high = Math.max(look.glow, pattern?.strength ?? 0, effect?.type === 'glow' ? effect.strength : 0), low = effect?.type === 'glow' ? pattern ? pattern.strength * 0.15 : Math.min(look.glow, high * 0.8) : high;
    def.emissiveFactor = colour.map(c => c * high); // a dark start could be loaded as "never glows"
    ext.KHR_materials_emissive_strength = { emissiveStrength: GLOW };
    delete def.emissiveTexture;
    if (pattern) {
      const spiral = pattern.kind === 'spiral';
      def.emissiveTexture = { index: ctx.texture(`pattern,${pattern.kind}`, () => drawPattern(pattern.kind), { clamp: spiral }), texCoord: 1,
        extensions: { KHR_texture_transform: { offset: [0, 0], rotation: 0, scale: [1, 1], texCoord: 1 } } };
      const at = '/emissiveTexture/extensions/KHR_texture_transform/', turns = cyclesFor(loop, pattern.seconds), way = pattern.up ? 1 : -1;
      if (spiral) {
        const times = Array.from({ length: turns * 24 + 1 }, (_, i) => loop * i / turns / 24), angle = t => way * 2 * Math.PI * turns * t / loop;
        anims.push({ path: `${at}rotation`, type: 'SCALAR', times, at: t => [angle(t)] });
        // Turn around the middle of the picture instead of its corner.
        anims.push({ path: `${at}offset`, type: 'VEC2', times, at: t => { const c = Math.cos(angle(t)), s = Math.sin(angle(t)); return [0.5 - 0.5 * (c + s), 0.5 - 0.5 * (c - s)]; } });
      } else anims.push({ path: `${at}offset`, type: 'VEC2', times: Array.from({ length: 9 }, (_, i) => loop * i / 8), at: t => [0, way * turns * t / loop] });
    } else if (pbr.baseColorTexture && !look.flat) def.emissiveTexture = structuredClone(pbr.baseColorTexture);
    if (low !== high) anims.push({ path: '/emissiveFactor', type: 'VEC3', at: t => colour.map(c => c * mix(low, high, level(t))) });
  }

  if (effect && effect.type !== 'glow') {
    const from = [...base], to = linear(effect.colour);
    if (effect.type === 'fade') {
      def.alphaMode = 'BLEND';
      delete def.alphaCutoff;
      if (ext.VRMC_materials_mtoon) ext.VRMC_materials_mtoon.transparentWithZWrite = true;
      anims.push({ path: '/pbrMetallicRoughness/baseColorFactor', type: 'VEC4', at: t => [from[0], from[1], from[2], from[3] * (1 - effect.strength * level(t))] });
    } else anims.push({ path: '/pbrMetallicRoughness/baseColorFactor', type: 'VEC4', at: t => [0, 1, 2].map(k => mix(from[k], to[k], effect.strength * level(t))).concat(from[3]) });
  }
  function level(t) { return follows ? ctx.beat.at(effect.beat, t) : pulseAt(t, loop, cyclesFor(loop, effect.seconds)); }
  const beats = effect ? cyclesFor(loop, effect.seconds) * 16 : 1;
  for (const a of anims) a.times ??= follows ? ctx.beat.times(effect.beat) : Array.from({ length: beats + 1 }, (_, i) => loop * i / beats);
  if (!Object.keys(ext).length) delete def.extensions;
  return { def, anims };
}
