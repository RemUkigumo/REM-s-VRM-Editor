import * as THREE from 'three';
import { loadAvatar, newLoader, restorePart, preparePart, drawPart } from './avatar.js';
import { VRMUtils } from '../vendor/three-vrm.module.min.js';
import { schedule, faceAt, pulseAt, motionAt, cyclesFor } from './loop.js';
import { exportAvatar, readObject } from './export.js';
import { readGlb } from './glb.js';
import { placement } from './rig.js';
import { checkAvatar } from './check.js';
import { Viewer } from './viewer.js';

const $ = id => document.getElementById(id);
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };

const state = { avatar: null, time: 0, playing: true, seed: 5, events: [], open: null, objects: [], openObject: null, music: null };
const face = { blink: {}, smile: {}, wink: {} };
let loop = 24;
const viewer = new Viewer($('view'));

/* ---------- opening a file ---------- */
function say(text) { $('status').textContent = text; $('status').hidden = !text; }

async function open(file) {
  if (!file) return;
  if (!/\.vrm$/i.test(file.name)) return say('Choose a file that ends in .vrm.');
  say(`Opening ${file.name}…`);
  await new Promise(r => setTimeout(r, 30)); // let the message show
  try {
    const next = await loadAvatar(file);
    if (state.avatar) { viewer.remove(state.avatar.vrm); VRMUtils.deepDispose(state.avatar.vrm.scene); }
    state.avatar = next; state.open = null; state.time = 0;
    for (const o of state.objects.splice(0)) disposeObject(o);
    viewer.show(next.vrm);
    setCam('face');
    $('fileName').textContent = file.name;
    $('drop').hidden = true;
    document.querySelector('.cams').hidden = false;
    fillLengths(); fillShapes(); drawParts(); drawObjects(); drawChecks(); readFace();
    $('oldMusic').hidden = !next.json.extensions?.KHR_audio_emitter?.emitters?.length;
    $('exportBtn').disabled = false;
    say('');
  } catch (e) {
    console.error(e);
    say(`Could not open this avatar. ${e.message}`);
  }
}
for (const id of ['openBtn', 'drop']) $(id).onclick = () => $('file').click();
$('file').onchange = e => { open(e.target.files[0]); e.target.value = ''; };
addEventListener('dragover', e => { e.preventDefault(); $('stage').classList.add('over'); });
addEventListener('dragleave', e => { if (!e.relatedTarget) $('stage').classList.remove('over'); });
addEventListener('drop', e => {
  e.preventDefault();
  $('stage').classList.remove('over');
  const file = e.dataTransfer.files[0];
  if (/\.(glb)$/i.test(file?.name)) addObject(file);
  else if (/\.(mp3|wav|ogg|flac)$/i.test(file?.name)) addMusic(file);
  else open(file);
});

/* ---------- tabs, camera ---------- */
function setTab(tab) {
  for (const b of document.querySelectorAll('[data-tab]')) {
    const on = b.dataset.tab === tab;
    b.setAttribute('aria-selected', on);
    $(`tab-${b.dataset.tab}`).hidden = !on;
  }
}
for (const b of document.querySelectorAll('[data-tab]')) b.onclick = () => setTab(b.dataset.tab);
setTab('face');

function setCam(cam) {
  viewer.look(cam);
  for (const b of document.querySelectorAll('[data-cam]')) b.setAttribute('aria-pressed', b.dataset.cam === cam);
}
for (const b of document.querySelectorAll('[data-cam]')) b.onclick = () => setCam(b.dataset.cam);

/* ---------- face ---------- */
const UNITS = { blinkCount: v => `${v} per loop`, blinkSpeed: v => `${v}×`, smileAmount: v => `${Math.round(v * 100)}%`,
  smileCount: v => `${v} per loop`, smileHold: v => `${v} s`, winkCount: v => `${v} per loop` };

function readFace() {
  loop = +$('length').value;
  for (const [id, unit] of Object.entries(UNITS)) $(id).parentElement.querySelector('output').textContent = unit(+$(id).value);
  const roles = state.avatar?.roles, shapes = state.avatar?.shapes;
  const winkName = $('winkShape').value, wink = roles?.[winkName] ?? shapes?.get(winkName);
  const has = { blink: !roles || roles.blink, smile: !roles || shapes.size, wink: !roles || wink };
  for (const card of document.querySelectorAll('[data-face]')) {
    const k = card.dataset.face, box = $(`${k}On`);
    box.disabled = !has[k];
    card.classList.toggle('off', !box.checked || !(has[k] || k === 'wink' && shapes.size));
    card.querySelector('.missing')?.remove();
    if (!has[k]) card.append(el('p', { className: 'missing', textContent: 'This avatar has no shape for it.' }));
    face[k].on = box.checked && !!has[k] && (k !== 'smile' || !roles || !!$('smileShape').value);
  }
  Object.assign(face.blink, { count: +$('blinkCount').value, speed: +$('blinkSpeed').value });
  Object.assign(face.smile, { count: +$('smileCount').value, hold: +$('smileHold').value, amount: +$('smileAmount').value, shape: $('smileShape').value });
  Object.assign(face.wink, { count: +$('winkCount').value, shape: wink?.name });
  state.events = schedule(face, loop, state.seed);
  state.time %= loop;
  drawLanes();
}
$('tab-face').addEventListener('input', readFace);
$('shuffle').onclick = () => { state.seed += 17; readFace(); };

// A loop that is already in the file sets the possible lengths: whole repeats of it.
function fillLengths() {
  const own = state.avatar.clipLength, list = own > 0.1 ? [] : [8, 16, 24, 32];
  if (own > 0.1) for (let k = 1; k === 1 || k * own <= 40 && k <= 8; k++) if (k * own >= 6 || own > 20 || (k + 1) * own > 40) list.push(k * own);
  const best = list.reduce((a, b) => Math.abs(b - 24) < Math.abs(a - 24) ? b : a);
  $('length').replaceChildren(...list.map(v => new Option(`${+v.toFixed(1)} seconds`, v, false, v === best)));
}
const NICE = { happy: 'Happy', relaxed: 'Relaxed', angry: 'Angry', sad: 'Sad', surprised: 'Surprised', Fcl_MTH_Fun: 'Soft smile, mouth only' };
function fillShapes() {
  const { shapes, smile } = state.avatar;
  $('smileShape').replaceChildren(...(smile ? [] : [new Option('Choose a shape', '')]), ...[...shapes.keys()].map(n => new Option(NICE[n] ?? n.replace(/_/g, ' '), n, false, n === smile)));
  const { roles } = state.avatar;
  $('winkShape').replaceChildren(new Option('Left eye', 'winkL'), new Option('Right eye', 'winkR'), ...[...shapes.keys()].map(n => new Option(NICE[n] ?? n.replace(/_/g, ' '), n)));
  if (!roles.winkL && roles.winkR) $('winkShape').value = 'winkR';
}

/* ---------- colour and glow ---------- */
const KINDS = { none: 'Off', glow: 'Glow', colour: 'Colour', fade: 'Fade' };

function swatch(part) {
  const c = el('canvas', { width: 72, height: 72 }), g = c.getContext('2d'), { m } = part.materials[0], img = m.map?.image;
  g.fillStyle = m.color ? `#${m.color.getHexString()}` : '#fff';
  g.fillRect(0, 0, 72, 72);
  if (img?.width) { g.clearRect(0, 0, 72, 72); g.drawImage(img, 0, 0, 72, 72); }
  return c;
}
function drawParts() {
  const parts = state.avatar?.parts ?? [];
  $('parts').replaceChildren(...parts.map(part => {
    const open = state.open === part;
    const head = el('button', { onclick: () => { state.open = open ? null : part; if (!open) flash(part); drawParts(); } },
      part.swatch ??= swatch(part), el('b', { textContent: part.label }), el('em', { textContent: part.effect ? KINDS[part.effect.type] : '' }));
    head.setAttribute('aria-expanded', open);
    const box = el('div', { className: `part${open ? ' open' : ''}` }, head);
    if (open) box.append(editor(part));
    part.box = box;
    return box;
  }));
}
function editor(part) {
  const fx = part.effect, box = el('div', { className: 'edit' });
  const chips = el('div', { className: 'chips' }, ...Object.entries(KINDS).map(([type, label]) => {
    const b = el('button', { textContent: label, onclick: () => setEffect(part, type) });
    b.setAttribute('aria-pressed', (fx?.type ?? 'none') === type);
    return b;
  }));
  box.append(chips);
  if (!fx) return box;
  if (fx.type !== 'fade') {
    const pick = el('input', { type: 'color', value: fx.colour, oninput: () => { fx.colour = pick.value; drawLanes(); } });
    box.append(el('label', { className: 'row' }, fx.type === 'glow' ? 'Glow colour' : 'Changes to', pick));
  }
  const slider = (label, key, min, max, step, unit, after) => {
    const out = el('output', { textContent: unit(fx[key]) });
    const input = el('input', { type: 'range', min, max, step, oninput: () => { fx[key] = +input.value; out.textContent = unit(fx[key]); after?.(); } });
    input.value = fx[key];
    box.append(el('label', {}, label + ' ', out, input));
  };
  slider('Strength', 'strength', 0.1, 1, 0.05, v => `${Math.round(v * 100)}%`);
  slider('One pulse takes', 'seconds', 1, 12, 0.5, v => `${v} s`, readFace);
  return box;
}
function setEffect(part, type) {
  part.flash = 0;
  if (type === 'none') { part.effect = null; restorePart(part); }
  else {
    part.effect = { colour: '#ff3d8b', strength: type === 'fade' ? 1 : 0.7, seconds: 4, ...part.effect, type };
    preparePart(part);
  }
  readFace(); drawParts();
}
// Blink the chosen part once so you can see which one it is.
const FLASH = { type: 'colour', colour: '#ff3d8b', strength: 0.8 };
function flash(part) {
  if (!part.effect) part.flash = performance.now();
}

let down;
$('view').addEventListener('pointerdown', e => { down = [e.clientX, e.clientY]; });
$('view').addEventListener('pointerup', e => {
  if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 6 || $('tab-colour').hidden) return;
  const name = viewer.pick(e.clientX, e.clientY), part = state.avatar?.parts.find(p => p.key === name);
  if (!part) return;
  if (state.open !== part) flash(part);
  state.open = part; drawParts();
  part.box.scrollIntoView({ block: 'nearest' });
});

/* ---------- objects ---------- */
const BONES = { head: 'Head', neck: 'Neck', upperChest: 'Chest and back', chest: 'Ribs', hips: 'Hips', leftShoulder: 'Left shoulder', rightShoulder: 'Right shoulder',
  leftHand: 'Left hand', rightHand: 'Right hand', leftLowerArm: 'Left forearm', rightLowerArm: 'Right forearm', leftLowerLeg: 'Left shin', rightLowerLeg: 'Right shin', leftFoot: 'Left foot', rightFoot: 'Right foot' };
const MOTIONS = { still: 'Still', float: 'Float', spin: 'Spin', swing: 'Swing', pulse: 'Pulse' };
let nextId = 1;

$('addObject').onclick = () => state.avatar ? $('objectFile').click() : say('Open an avatar first.');
$('objectFile').onchange = e => { addObject(e.target.files[0]); e.target.value = ''; };

async function addObject(file) {
  if (!file) return;
  if (!state.avatar) return say('Open an avatar first.');
  if (!/\.glb$/i.test(file.name)) return say('Choose a file that ends in .glb.');
  if (state.objects.length >= 8) return say('8 objects is the most this editor adds.');
  say(`Adding ${file.name}…`);
  try {
    const buffer = await file.arrayBuffer(), data = readObject(buffer), { bones } = state.avatar;
    const model = (await newLoader().parseAsync(buffer, '')).scene;
    const o = { id: nextId++, name: file.name.replace(/\.glb$/i, ''), ...data, holder: new THREE.Group(), mover: new THREE.Group(), sizer: new THREE.Group(),
      bone: ['upperChest', 'chest', 'hips'].find(b => bones[b] !== undefined), x: 0, y: 0, z: -0.25, tilt: 0, turn: 0, roll: 0, motion: 'float', amount: 0.3, seconds: 4 };
    o.holder.add(o.mover); o.mover.add(o.sizer); o.sizer.add(model);
    model.traverse(n => { n.frustumCulled = false; });
    state.objects.push(o); state.openObject = o;
    placeObject(o); drawObjects(); drawChecks(); setTab('objects'); setCam('back');
    say('');
  } catch (e) {
    console.error(e);
    say(`Could not add ${file.name}. ${e.message}`);
  }
}
function placeObject(o) {
  const { vrm, json, worlds, bones } = state.avatar, p = placement(json, worlds, bones, o);
  o.scale = o.size / o.longest;
  o.holder.position.copy(p.t); o.holder.quaternion.copy(p.r); o.holder.scale.copy(p.s);
  o.sizer.scale.setScalar(o.scale);
  o.sizer.position.fromArray(o.centre).multiplyScalar(-o.scale);
  vrm.humanoid.getRawBoneNode(o.bone).add(o.holder);
}
function moveObject(o, t) {
  const m = motionAt(o, t, loop);
  o.mover.position.fromArray(m.t); o.mover.quaternion.fromArray(m.r); o.mover.scale.setScalar(m.s);
}
function disposeObject(o) { o.holder.removeFromParent(); VRMUtils.deepDispose(o.holder); }

function drawObjects() {
  $('objects').replaceChildren(...state.objects.map(o => {
    const open = state.openObject === o;
    const head = el('button', { onclick: () => { state.openObject = open ? null : o; drawObjects(); } },
      el('b', { textContent: o.name }), el('em', { textContent: MOTIONS[o.motion] }));
    head.setAttribute('aria-expanded', open);
    const box = el('div', { className: `part${open ? ' open' : ''}` }, head);
    if (open) box.append(objectEditor(o));
    return box;
  }));
}
function objectEditor(o) {
  const box = el('div', { className: 'edit' });
  const bone = el('select', { onchange: () => { o.bone = bone.value; placeObject(o); } },
    ...Object.entries(BONES).filter(([b]) => state.avatar.bones[b] !== undefined).map(([b, label]) => new Option(label, b, false, b === o.bone)));
  box.append(el('label', { className: 'row' }, 'Attach to', bone));
  const slide = (label, key, min, max, step, unit) => {
    const out = el('output', { textContent: unit(o[key]) });
    const input = el('input', { type: 'range', min, max, step, oninput: () => { o[key] = +input.value; out.textContent = unit(o[key]); placeObject(o); } });
    input.value = o[key];
    box.append(el('label', {}, label + ' ', out, input));
  };
  const cm = v => `${Math.round(v * 100)} cm`, deg = v => `${v}°`;
  slide('Size', 'size', 0.03, 2.5, 0.01, cm);
  slide('Up and down', 'y', -1, 1, 0.01, cm);
  slide('Forward and back', 'z', -1, 1, 0.01, cm);
  slide('Side to side', 'x', -1, 1, 0.01, cm);
  slide('Turn', 'turn', -180, 180, 5, deg);
  slide('Tilt', 'tilt', -180, 180, 5, deg);
  slide('Roll', 'roll', -180, 180, 5, deg);
  box.append(el('div', { className: 'chips five' }, ...Object.entries(MOTIONS).map(([type, label]) => {
    const b = el('button', { textContent: label, onclick: () => { o.motion = type; drawObjects(); } });
    b.setAttribute('aria-pressed', o.motion === type);
    return b;
  })));
  if (o.motion !== 'still') {
    if (o.motion !== 'spin') slide('How much', 'amount', 0.05, 1, 0.05, v => `${Math.round(v * 100)}%`);
    slide('One round takes', 'seconds', 1, 24, 0.5, v => `${v} s`);
  }
  box.append(el('button', { className: 'quiet wide remove', textContent: 'Remove this object', onclick: () => {
    disposeObject(o); state.objects.splice(state.objects.indexOf(o), 1); drawObjects(); drawChecks();
  } }));
  return box;
}

/* ---------- music ---------- */
const AUDIO = { mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', flac: 'audio/flac' };
$('addMusic').onclick = () => $('musicFile').click();
$('musicFile').onchange = e => { addMusic(e.target.files[0]); e.target.value = ''; };

async function addMusic(file) {
  if (!file) return;
  const mime = AUDIO[file.name.split('.').pop().toLowerCase()];
  if (!mime) return say('Choose an .mp3, .wav, .ogg or .flac song.');
  URL.revokeObjectURL($('player').src);
  state.music = { name: file.name, mime, bytes: new Uint8Array(await file.arrayBuffer()) };
  $('player').src = URL.createObjectURL(new Blob([state.music.bytes], { type: mime }));
  $('musicName').textContent = `${file.name} (${(file.size / 1048576).toFixed(1)} MB)`;
  $('musicBox').hidden = false;
  $('addMusic').textContent = 'Choose another song';
  readMusic(); setTab('music'); say('');
  if (state.avatar) drawChecks();
}
function readMusic() {
  if (!state.music) return;
  const volume = +$('volume').value, range = +$('range').value, full = Math.min(1, range / 2);
  Object.assign(state.music, { volume, range });
  $('player').volume = volume;
  $('volume').parentElement.querySelector('output').textContent = `${Math.round(volume * 100)}%`;
  $('range').parentElement.querySelector('output').textContent = `${range} m`;
  $('fullRing').setAttribute('r', Math.max(7, 56 * full / range));
  $('rangeText').textContent = `Full volume up to ${full} m, silent from ${range} m`;
}
for (const id of ['volume', 'range']) $(id).addEventListener('input', readMusic);
$('removeMusic').onclick = () => {
  $('player').pause(); $('player').removeAttribute('src'); state.music = null;
  $('musicBox').hidden = true; $('addMusic').textContent = 'Add a song';
  if (state.avatar) drawChecks();
};

/* ---------- export ---------- */
function build() {
  const a = state.avatar;
  return exportAvatar({ source: a.source, loop, events: state.events, face, parts: a.parts, objects: state.objects, music: state.music,
    shapes: { blink: a.roles.blink?.name, smile: face.smile.shape, wink: face.wink.shape } });
}
let finished = null;
$('exportBtn').onclick = async () => {
  $('exportBtn').disabled = true;
  say('Building your avatar…');
  await new Promise(r => setTimeout(r, 30));
  try {
    finished = build();
    const head = await finished.slice(0, 20).arrayBuffer(), length = new DataView(head).getUint32(12, true);
    const json = JSON.parse(await finished.slice(20, 20 + length).text());
    const checks = checkAvatar({ ...state.avatar, json, size: finished.size }, true), bad = checks.some(c => c.state === 'bad');
    $('doneTitle').textContent = bad ? 'MEs will not take this one yet' : 'Ready for MEs';
    $('doneChecks').replaceChildren(...checks.map(checkRow));
    $('done').showModal();
    say('');
  } catch (e) {
    console.error(e);
    say(`Could not export. ${e.message}`);
  }
  $('exportBtn').disabled = false;
};
$('closeDone').onclick = () => $('done').close();
$('save').onclick = () => {
  const filename = state.avatar.name.replace(/\.vrm$/i, '') + '_animated.vrm';
  const link = el('a', { href: URL.createObjectURL(finished), download: filename });
  document.body.append(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 60000);
  $('done').close();
};

/* ---------- loop strip ---------- */
function drawLanes() {
  const lane = (label, cls, blocks) => el('div', { className: 'lane' }, el('span', { textContent: label }), el('div', { className: `track ${cls}` }, ...blocks));
  const block = (a, b, colour) => { const i = el('i'); i.style.left = `${a / loop * 100}%`; i.style.width = `${(b - a) / loop * 100}%`; if (colour) i.style.background = colour; return i; };
  const rows = ['blink', 'smile', 'wink'].filter(k => face[k].on)
    .map(k => lane(k[0].toUpperCase() + k.slice(1), k, state.events.filter(e => e.kind === k).map(e => block(e.start, e.end))));
  for (const p of (state.avatar?.parts ?? []).filter(p => p.effect).slice(0, 3)) {
    const n = cyclesFor(loop, p.effect.seconds), step = loop / n, colour = p.effect.type === 'fade' ? 'var(--soft)' : p.effect.colour;
    rows.push(lane(p.label, '', Array.from({ length: n }, (_, i) => block((i + 0.2) * step, (i + 0.8) * step, colour))));
  }
  $('lanes').replaceChildren(...rows, el('div', { id: 'head' }));
}
$('play').onclick = () => {
  state.playing = !state.playing;
  $('play').textContent = state.playing ? 'Pause' : 'Play';
  $('play').setAttribute('aria-label', $('play').textContent);
};
function scrub(e) {
  const track = document.querySelector('.track')?.getBoundingClientRect();
  if (track) state.time = Math.min(0.9999, Math.max(0, (e.clientX - track.left) / track.width)) * loop;
}
$('lanes').onpointerdown = e => { $('lanes').setPointerCapture(e.pointerId); scrub(e); };
$('lanes').onpointermove = e => { if ($('lanes').hasPointerCapture(e.pointerId)) scrub(e); };

/* ---------- check ---------- */
const ICONS = { good: 'M5 13l5 5 9-11', warn: 'M12 5v9M12 18v1', bad: 'M6 6l12 12M18 6L6 18' };
function drawChecks() {
  $('checkEmpty').hidden = true;
  $('checks').replaceChildren(...checkAvatar(withExtras()).map(checkRow));
}
// The avatar plus what has been added to it so far.
function withExtras() {
  const a = state.avatar, extra = state.objects.map(o => o.source);
  return { ...a, extra: extra.map(s => s.json), size: a.size + (state.music?.bytes.length ?? 0) + extra.reduce((n, s) => n + s.bin.length, 0) };
}
function checkRow(c) {
  const row = el('div', { className: `check ${c.state}` });
  row.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"><path d="${ICONS[c.state]}"/></svg>`;
  row.append(el('b', { textContent: c.name }), el('span', { textContent: c.value }), el('p', { textContent: c.note }));
  return row;
}

/* ---------- every frame ---------- */
function frame(delta) {
  if (state.playing) state.time = (state.time + delta) % loop;
  const a = state.avatar, t = state.time;
  if (a) {
    const w = faceAt(t, state.events, face), values = new Map();
    const add = (shape, v) => { if (shape) values.set(shape, Math.min(1, (values.get(shape) ?? 0) + v)); };
    add(a.roles.blink, w.blink);
    add(a.shapes.get(face.wink.shape), w.wink);
    add(a.shapes.get(face.smile.shape), w.smile);
    for (const s of a.used ?? []) if (!values.has(s)) values.set(s, 0); // shapes used a moment ago
    a.used = new Set(values.keys());
    for (const [s, v] of values) if (s.expression) s.set(v);
    a.mixer?.setTime(t % a.clipLength);
    if (a.oldFace) {
      if (!state.events.length) a.oldFace.setTime(t % a.clipLength);
      else if (a.oldFacePlayed) a.vrm.scene.traverse(o => { if (o.morphTargetInfluences) o.morphTargetInfluences.fill(0); });
      a.oldFacePlayed = !state.events.length;
    }
    a.vrm.update(delta);
    for (const o of state.objects) moveObject(o, t);
    for (const [s, v] of values) if (!s.expression && (v || !a.quiet?.has(s))) s.set(v);
    a.quiet = new Set([...values].filter(([, v]) => !v).map(([s]) => s));
    for (const p of a.parts) {
      if (p.flash) {
        const f = (performance.now() - p.flash) / 700;
        if (f >= 1) { p.flash = 0; restorePart(p); } else drawPart(p, Math.sin(f * Math.PI), FLASH);
      } else if (p.effect) drawPart(p, pulseAt(t, loop, cyclesFor(loop, p.effect.seconds)));
    }
  }
  $('head')?.style.setProperty('--at', t / loop);
  $('clock').textContent = `${t.toFixed(1)} s`;
  viewer.draw();
}
let last = performance.now();
function tick(now) {
  if (app.running) frame(Math.min(0.1, (now - last) / 1000));
  last = now;
  requestAnimationFrame(tick);
}
export const app = { state, face, viewer, open, frame, setTab, setCam, setEffect, addObject, addMusic, drawObjects, placeObject, build, readFace, running: true };
window.vrmEditor = app; // handle for tests
readFace();
requestAnimationFrame(tick);
