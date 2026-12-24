// One tap dresses the avatar for a season: new colours for its clothes and fitting particles around it.
// The colours are ordinary looks, so every part can still be changed in the Look tab.
//   doc.seasons: { kind, strong, hair, over, off: [parts], made: { target: the look given }, was: { target: the look before, or null } }
import { isPlain, newLook } from './dress.js';
import { isOver, lookOf, primData } from './plan.js';
import { restPose } from './geometry.js';
import { parentsOf } from './rig.js';
import { MOST, newSwarm } from './particles.js';
import { chips, el, group, percent, slider, toggle } from './ui.js';

const NAMES = { winter: 'Winter', christmas: 'Christmas', spring: 'Spring', summer: 'Summer', autumn: 'Autumn', halloween: 'Halloween', none: 'None' };
// [main colour, second colour] for each kind of clothes, one shade for the folds and one tint for the light spots.
const SEASONS = {
  winter: { top: ['#8db8e2', '#e4eef8'], bottom: ['#4a70a8', '#c4daf0'], dress: ['#7fabd9', '#dfeaf6'], shoes: ['#dce7f2', '#6d93c2'], extra: ['#b9d3ec', '#5d86bd'], hair: ['#b4d3ee', '#e4eef8'], deep: '#16264a', light: '#f0f6fc', swarms: [['snow', {}]] },
  christmas: { top: ['#b8242f', '#efe2c8'], bottom: ['#23704a', '#d8a63f'], dress: ['#b8242f', '#23704a'], shoes: ['#7a1b22', '#efe2c8'], extra: ['#d8a63f', '#b8242f'], hair: ['#9c3a31', '#e0b45c'], deep: '#2a0d14', light: '#fbf5ea', swarms: [['snow', { count: 12 }], ['sparkles', { count: 10, colour: '#ffc861', size: 0.045 }]] },
  spring: { top: ['#f4a9c4', '#fbe9ee'], bottom: ['#a3d3a4', '#f9d9e4'], dress: ['#f4a9c4', '#a9d8ac'], shoes: ['#f3dfd0', '#ee95b4'], extra: ['#c8b0e6', '#f7e3a0'], hair: ['#f3b3cb', '#fbe3ec'], deep: '#6b3558', light: '#fdf3f3', swarms: [['petals', { count: 14, colour: '#ffb7d0' }]] },
  summer: { top: ['#2fb3c2', '#ffd766'], bottom: ['#ff8763', '#fff0cf'], dress: ['#2fb3c2', '#ff8f68'], shoes: ['#f7ead2', '#ff8763'], extra: ['#ffcf55', '#2fb3c2'], hair: ['#f0c878', '#ffe9b8'], deep: '#12405c', light: '#fff5dc', swarms: [['fireflies', {}]] },
  autumn: { top: ['#b9562c', '#e0a63a'], bottom: ['#75502f', '#c98a35'], dress: ['#b9562c', '#d99b34'], shoes: ['#5e3823', '#c98a35'], extra: ['#8a2c38', '#e0a63a'], hair: ['#a5552e', '#d99b4a'], deep: '#2b130f', light: '#faecd0', swarms: [['leaves', {}]] },
  halloween: { top: ['#6a45a4', '#f5862a'], bottom: ['#433a5c', '#f5862a'], dress: ['#6a45a4', '#f5862a'], shoes: ['#4b3a6a', '#f5862a'], extra: ['#f5862a', '#6a45a4'], hair: ['#7a57b8', '#f5a04a'], deep: '#120c22', light: '#eadcf6', swarms: [['bats', { count: 5 }], ['fireflies', { count: 10, colour: '#ff8a2b' }]] },
};

/* ---------- which part is what ---------- */
// skin, eyes, hair, clothes, effect (glass, bubbles, outlines) or unsure
export function kindOfPart(avatar, key) { return sortParts(avatar).get(key)?.kind; }
function sortParts(avatar) {
  if (avatar.kinds) return avatar.kinds;
  const { json, bones } = avatar, parents = parentsOf(json), names = new Map(Object.entries(bones).map(([k, n]) => [n, k])), known = [], out = new Map();
  const boneOf = i => { if (known[i] === undefined) { let n = i; while (n !== undefined && !names.has(n)) n = parents[n]; known[i] = names.get(n) ?? 'root'; } return known[i]; };
  let floor = Infinity, top = -Infinity;
  for (const part of avatar.parts) {
    const on = {}, list = avatar.entries.filter(e => e.part === part.key);
    let n = 0, low = Infinity, high = -Infinity;
    for (const e of list) { const data = primData(avatar, e.m, e.p), { at, follows } = restPose(avatar, e.m, data); for (const v of data.index) { const b = boneOf(follows[v]); on[b] = (on[b] ?? 0) + 1; n++; const y = at[v * 3 + 1]; if (y < low) low = y; if (y > high) high = y; } }
    const share = test => Object.entries(on).reduce((s, [b, c]) => s + (test.test(b) ? c : 0), 0) / (n || 1), blend = avatar.defs[list[0].material]?.alphaMode === 'BLEND';
    const p = { key: part.key, label: part.label, low, high, head: share(/^(head|jaw|leftEye|rightEye)$/) }, name = `${part.key} ${part.label}`.replace(/\(Instance\)/g, ''), says = test => test.test(name);
    out.set(part.key, p);
    if (share(/^root$/) < 0.3) { floor = Math.min(floor, low); top = Math.max(top, high); }
    // Names first. VRoid calls a hair band _HAIR too, so that stays with the hair.
    p.kind = says(/outline/i) ? 'effect' : says(/eye(?!let)|iris|pupil|sclera|brow|lash|mouth|teeth|tooth|tongue|lips?\b|\bnose|瞳|目|眉|口|歯|舌/i) ? 'eyes' : says(/skin|face(?!t)|\bbody\b|flesh|肌|顔|体/i) ? 'skin'
      : says(/hair|bangs|ponytail|髪/i) ? 'hair' : says(/bubble|halo|fx|gloss|sheen|aura|aurora|glow|light|shadow|particle|effect|lens|glass|wing/i) || share(/^root$/) > 0.5 ? 'effect'
        : says(/tops?\b|bottoms|onepiece|dress|skirt|shirt|shoes?\b|boots?\b|accessory|cloth|jacket|coat|pants|sock|stocking|glove|hat\b|cap\b|ribbon|bow\b|tie\b|belt|scarf|hood|服|靴|スカート|リボン/i) ? 'clothes' : '';
    if (p.kind) continue;
    // The name says nothing: look at the colours, and at what it covers.
    const like = skinShare(avatar, list), hands = share(/Hand|Thumb|Index|Middle|Ring|Little/);
    p.kind = share(/^(leftEye|rightEye)$/) > 0.25 ? 'eyes' : like > 0.8 && (hands > 0.02 || p.head > 0.6) ? 'skin' : p.head > 0.9 || like > 0.35 && (hands > 0.02 || p.head > 0.1) || blend && share(/^root$/) > 0.1 ? 'unsure' : 'clothes';
    p.mixed = p.kind === 'unsure' && like > 0.2;
  }
  const tall = top - floor || 1;
  for (const p of out.values()) {
    const from = (p.low - floor) / tall, to = (p.high - floor) / tall, says = test => test.test(p.label);
    p.role = p.kind === 'hair' ? 'hair' 
      : to - from > 0.55 && !says(/^(top|bottoms)/i) ? 'dress' : says(/^(neck )?accessory/i) || p.head > 0.6 ? 'extra' : says(/^top/i) ? 'top' : says(/^bottoms/i) ? 'bottom' : says(/^dress/i) ? 'dress' : says(/^shoes/i) || to < 0.3 ? 'shoes'
      : (from + to) / 2 > 0.62 ? to - from < 0.12 ? 'extra' : 'top' : to - from < 0.06 ? 'extra' : 'bottom';
  }
  return avatar.kinds = out;
}
// How much of its surface has the colour of skin.
function skinShare(avatar, list) {
  let n = 0, skin = 0;
  for (const e of list) {
    const pbr = avatar.defs[e.material]?.pbrMetallicRoughness, t = pbr?.baseColorTexture, image = avatar.images[t?.index], data = primData(avatar, e.m, e.p), uv = data.attrs[`TEXCOORD_${t?.texCoord ?? 0}`]?.a;
    let d = null;
    if (image && uv) { const c = Object.assign(document.createElement('canvas'), { width: 128, height: 128 }), g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(image, 0, 0, 128, 128); d = g.getImageData(0, 0, 128, 128).data; }
    const wrap = v => Math.floor((v - Math.floor(v)) * 128), f = pbr?.baseColorFactor ?? [1, 1, 1];
    for (let i = 0; i < data.index.length; i += 9) {
      const v = data.index[i] * 2, at = d && (wrap(uv[v + 1]) * 128 + wrap(uv[v])) * 4, [r, g, b] = d ? [d[at], d[at + 1], d[at + 2]] : f.slice(0, 3).map(c => 255 * c ** (1 / 2.2)), high = Math.max(r, g, b), low = Math.min(r, g, b), strong = (high - low) / (high || 1);
      n++;
      if (r === high && b === low && high > 90 && strong > 0.1 && strong < 0.6 && (g - b) / (high - low || 1) < 0.85 && (g - b) / (high - low || 1) > 0.15) skin++;
    }
  }
  return n ? skin / n : 0;
}

/* ---------- putting it on and taking it off ---------- */
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const usable = p => p.kind === 'clothes' || p.kind === 'unsure' || p.kind === 'hair';
const chosen = (s, p) => p.kind === 'hair' ? s.hair && !s.off.includes(p.key) : p.kind === 'unsure' ? s.off.includes(`+${p.key}`) : p.kind === 'clothes' && !s.off.includes(p.key);

function takeOff(doc) {
  const s = doc.seasons, back = (id, from) => { if (s.was[from]) doc.looks[id] = structuredClone(s.was[from]); else delete doc.looks[id]; };
  for (const k of doc.picks) if (!s.made[k.id] && s.made[k.part] && same(doc.looks[k.id], s.made[k.part])) back(k.id, k.part); // a piece cut out later took the season's colours with it
  for (const id of Object.keys(s.made)) if (same(doc.looks[id], s.made[id])) back(id, id); // what was changed since then belongs to the visitor
  s.made = {}; s.was = {};
  doc.swarms = doc.swarms.filter(x => !x.season);
}
// Answers { parts, kept, few } for the messages.
export function dressUp(doc, avatar) {
  const s = doc.seasons, all = SEASONS[s.kind], told = { parts: 0, kept: 0, few: false };
  takeOff(doc);
  if (!all) return told;
  if (!avatar.world) for (const p of sortParts(avatar).values()) {
    if (!usable(p) || !chosen(s, p)) continue;
    for (const id of [p.key, ...doc.picks.filter(k => k.kind === 'piece' && !isOver(k) && k.part === p.key).map(k => k.id)]) {
      const now = lookOf(doc, id), mine = !isPlain(now);
      if (mine && !s.over) { told.kept++; continue; }
      const [base, second] = all[p.role], look = { ...newLook(), ...structuredClone(now ?? {}), colour: base, amount: s.strong, tones: { base, second, deep: all.deep, light: all.light } };
      if (look.glow) look.glowColour = base; // neon outshines the colour below it
      if (look.effect?.type === 'glow') look.effect.colour = base;
      s.was[id] = doc.looks[id] ? structuredClone(doc.looks[id]) : null; s.made[id] = look; doc.looks[id] = structuredClone(look); told.parts++;
    }
  }
  for (const [kind, more] of s.flakes === false ? [] : all.swarms) {
    if (doc.swarms.some(x => x.kind === kind)) continue; // the visitor's own ones stay as they are
    const x = { ...newSwarm(kind), ...more, season: true }, room = MOST - doc.swarms.reduce((n, y) => n + y.count, 0), big = avatar.unit;
    if (room < 2) { told.few = true; continue; }
    x.count = Math.min(x.count, room); x.size *= big; x.spread *= big * (avatar.world ? 1.3 : 1);
    doc.swarms.push(x);
  }
  return told;
}

/* ---------- the Extras tab ---------- */
let told = null; // about the last tap
function drawTab(app, box) {
  const { state } = app, { doc, avatar } = state, s = doc.seasons;
  if (!avatar || !s) return;
  const change = (f, say) => app.act(() => { f(); const x = dressUp(doc, avatar); told = say === false ? null : x; }, () => { app.draw('extras'); app.draw('look'); });
  const pick = kind => { change(() => { s.kind = kind; }); if (kind !== 'none') app.setCam('front'); };
  const card = el('div', { className: 'card' }, chips(s.kind, NAMES, async kind => { app.say(kind === 'none' ? '' : 'Changing the season…'); await app.breath(); pick(kind); await app.sync(); app.say(''); }, { columns: 3 }));
  const parts = avatar.world ? [] : [...sortParts(avatar).values()].filter(usable);
  if (s.kind !== 'none') {
    card.append(toggle(({ winter: 'Snow', christmas: 'Snow and warm sparkles', spring: 'Petals', summer: 'Fireflies', autumn: 'Falling leaves', halloween: 'Bats and orange lights' })[s.kind], s.flakes !== false, v => change(() => { s.flakes = v; })));
    if (parts.length) {
      const strong = slider('How strong', s.strong, [0.2, 1, 0.05], percent, () => {}), input = strong.querySelector('input'), show = input.oninput;
      input.oninput = e => { e.stopPropagation(); show(); }; // every step paints all pictures again, so only when the finger lifts
      input.onchange = e => { e.stopPropagation(); change(() => { s.strong = +input.value; }); };
      const flip = (list, key, on) => on ? [...new Set([...list, key])] : list.filter(k => k !== key);
      card.append(strong, toggle('Change the hair too', s.hair, v => change(() => { s.hair = v; })));
      if (told?.kept || s.over) card.append(toggle('Also change parts I already coloured', s.over, v => change(() => { s.over = v; })));
      card.append(group('Which parts change', ...parts.filter(p => p.kind !== 'hair' || s.hair).map(p => toggle(p.label, chosen(s, p), v => change(() => { s.off = p.kind === 'unsure' ? flip(s.off, `+${p.key}`, v) : flip(s.off, p.key, !v); })))));
    }
    const notes = [told?.kept && !s.over && 'Parts you coloured yourself stay as they are.', told?.few && `${MOST} particles is the most, so there was no room for all of them.`, !avatar.world && !Object.keys(s.made).length && !told?.kept && (parts.some(p => p.mixed) ? 'Clothes and skin share one part here, so its colour stays. Use the Look tab for single colours.' : 'No clothes were found to colour.'), tooMuch(app)];
    for (const text of notes) if (text) card.append(el('p', { className: 'hint', textContent: text }));
    if (Object.keys(s.made).length) card.append(el('p', { className: 'hint', textContent: 'You can still change every part in the Look tab. None brings the old colours back.' }));
  } else card.append(el('p', { className: 'hint', textContent: avatar.world ? 'Adds particles that fit the season. The colours of the object stay.' : 'New colours for the clothes, and snow, petals or leaves around you. Skin, face and eyes stay.' }));
  box.querySelector('h2').after(el('p', { className: 'small', textContent: 'Season' }), card);
}
function tooMuch({ state: { avatar, doc } }) { // particles are bones, and an avatar can only have so many
  if (avatar.world) return '';
  const bones = new Set((avatar.json.skins ?? []).flatMap(k => k.joints)).size + doc.swarms.reduce((n, s) => n + s.count, 0);
  return bones > 250 ? `With these particles the avatar has ${bones} bones, and MEs takes up to 256. Lower the number of particles below.` : '';
}
export const seasons = { id: 'seasons', blank: () => ({ kind: 'none', strong: 1, hair: false, over: false, off: [], made: {}, was: {} }), opened: () => { told = null; }, draw: { extras: drawTab } };
