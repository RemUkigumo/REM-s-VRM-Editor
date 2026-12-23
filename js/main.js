import * as THREE from 'three';
import { loadAvatar } from './avatar.js';
import { VRMUtils } from '../vendor/three-vrm.module.min.js';
import { FACES, KINDS, MOTIONS, steadyOnly, cyclesFor, faceAt, lengthOf, roundsOf, schedule } from './loop.js';
import { exportAvatar, roundsIn } from './export.js';
import { readGlb } from './glb.js';
import { frontOf, readPlacement } from './rig.js';
import { checkAvatar } from './check.js';
import { fixButton } from './audit.js';
import { Viewer } from './viewer.js';
import { Live } from './live.js';
import { Props, lighten, loadModel, objectTriangles } from './props.js';
import { playsOwn } from './objects.js';
import { orbitControls, startOrbit } from './companions.js';
import { PATTERNS, PRESETS, newLook, newPattern } from './dress.js';
import { SWARMS, MOST, newSwarm } from './particles.js';
import { hairOf, showHair } from './hair.js';
import { packMask, piecesOf, restPose, shrink, triangles, unpackMask } from './geometry.js';
import { isOver, lookOf, primData } from './plan.js';
import { dab, normalAt, sameColour } from './paint.js';
import { readLicence } from './licence.js';
import { listProjects, loadFiles, removeProject, saveProject } from './projects.js';
import { saveFile } from './save.js';
import { openFile, setupShrinker } from './shrinker.js';
import { listen } from './beat.js';
import { readPicture } from './sticker.js';
import { setupClip } from './clip.js';
import { setupHelp } from './help.js';
import { features } from './features.js';
import { moveControls } from './move.js';
import { countBones } from './bones.js';
import { moveBody } from './physics.js';
import { baseKey, finishFile, makeBase, movePicks } from './base.js';
import { $, button, chips, choose, cm, colour, el, group, percent, secs, slider, toggle, whole } from './ui.js';

const VERSION = '4.0';
const redraw = Object.fromEntries(['face', 'look', 'objects', 'extras', 'music', 'place', 'check'].map(tab => [tab, () => pages[tab]()]));
/* ---------- the document: everything that can be undone and saved ---------- */
const mood = (on, more) => ({ on, count: 1, hold: 2, amount: 0.8, shape: '', ...more });
const blank = () => ({ version: 2, loop: 24, seed: 5, events: [], looks: {}, picks: [], objects: [], music: null, swarms: [], hair: { soft: 0, keepOut: false, free: false }, shrink: 0,
  face: { blink: { on: true, count: 7, speed: 1 }, smile: mood(true, { count: 2, hold: 2.5, amount: 0.85 }), wink: { on: true, count: 1, shape: '' }, sad: mood(false), angry: mood(false), surprised: mood(false, { hold: 1.2 }), glance: { on: false, count: 2, hold: 0.9, amount: 1 } }, ...ownSettings() });
function ownSettings() { return Object.fromEntries(features.filter(f => f.blank).map(f => [f.id, f.blank()])); }

const state = { doc: blank(), files: new Map(), models: new Map(), avatar: null, live: null, time: 0, playing: true, open: null, openObject: null, openEvent: null, tab: 'face',
  tool: { kind: 'part', size: 0.03, erase: false, near: 0.25, joined: false }, project: null, past: [], future: [] };
const viewer = new Viewer($('view')), props = new Props();
let nextId = 1;
const newId = letter => `${letter}${nextId++}`;

function say(text) { $('status').textContent = text; $('status').hidden = !text; }
const breath = () => new Promise(r => setTimeout(r, 30)); // lets a message show before heavy work

// Brings the screen in step with the document. Cheap when nothing changed.
async function sync() {
  while (outdated()) await rebase();
  const { avatar, live, doc } = state;
  if (!avatar) return;
  if (avatar.shrunk !== doc.shrink) await shrinkAvatar(doc.shrink);
  live.beat = follows() ? await listen(state.files.get(doc.music.file)).catch(() => null) : null;
  for (const o of doc.objects) await lighten(state.models.get(o.id), o.tris);
  if (state.doc !== doc || state.avatar !== avatar) return;
  props.sync(avatar, doc.objects, state.models);
  props.showSwarms(viewer.scene, doc.swarms, new THREE.Quaternion());
  const hair = JSON.stringify(doc.hair);
  if (avatar.hairShown !== hair) { showHair(avatar, doc.hair); avatar.hairShown = hair; }
  await live.sync(doc);
  for (const f of features) await f.sync?.(app);
  holdObject();
}
// One undo step.
let kept = '';
function commit() {
  const now = JSON.stringify(state.doc);
  if (now === kept || !state.avatar) return;
  if (kept) { state.past.push(kept); if (state.past.length > 80) state.past.shift(); }
  state.future = []; kept = now;
  steps(); saveSoon();
}
function steps() { $('undo').disabled = !state.past.length; $('redo').disabled = !state.future.length; }
async function step(from, to) {
  if (!state[from].length) return;
  state[to].push(kept); kept = state[from].pop();
  state.doc = JSON.parse(kept);
  steps(); saveSoon(); fixOpen(); drawAll(); loadSong();
  await sync(); redraw.check();
}
const undo = () => step('past', 'future'), redo = () => step('future', 'past');
$('undo').onclick = undo; $('redo').onclick = redo;
function fixOpen() { // things that no longer exist cannot stay selected
  const { doc } = state;
  if (state.openObject && !doc.objects.some(o => o.id === state.openObject)) state.openObject = null;
  if (/^s\d+$/.test(state.open ?? '') && !doc.picks.some(k => k.id === state.open)) state.open = null;
  state.openEvent = null;
}
// Runs a change, then redraws and remembers it.
function act(change, draw) { change(); draw?.(); drawLanes(); sync().then(redraw.check); commit(); }
$('panel').addEventListener('change', () => commit());
let committing; // a redrawn panel can swallow the 'change' event, so a pause counts too
$('panel').addEventListener('input', () => { sync(); drawLanes(); clearTimeout(committing); committing = setTimeout(commit, 700); });

/* ---------- opening ---------- */
async function open(file, saved) {
  if (!file) return;
  if (!/\.(vrm|glb)$/i.test(file.name)) return say('Choose a file that ends in .vrm or .glb.');
  say(`Opening ${file.name}…`);
  await breath();
  try {
    const next = await loadAvatar(file);
    if (!saved && !await agree(next)) { VRMUtils.deepDispose(next.vrm.scene); return say(''); }
    next.base = 'avatar';
    takeDown();
    Object.assign(state, { avatar: next, doc: saved ? { ...ownSettings(), ...saved.doc } : blank(), files: saved?.files ?? new Map(), models: new Map(), open: null, openObject: null, openEvent: null, time: 0, past: [], future: [] });
    state.files.set('avatar', file);
    state.project = saved?.id ?? `p${Date.now()}`;
    state.live = new Live(next, state.files);
    nextId = 1 + Math.max(0, ...[...state.doc.picks, ...state.doc.objects].map(x => +x.id.slice(1)));
    for (const o of [...state.doc.objects]) state.models.set(o.id, await loadModel(await state.files.get(o.file).arrayBuffer()));
    if (!saved) startFace();
    viewer.show(next);
    for (const f of features) f.opened?.(app);
    document.body.classList.toggle('world', next.world);
    if (next.world ? state.tab === 'objects' : state.tab === 'place' || !saved) setTab(next.world ? 'look' : 'face');
    document.querySelector('[data-tab=face]').textContent = next.world ? 'Loop' : 'Face';
    state.tall = viewer.box.max.y - viewer.box.min.y;
    setCam('face');
    $('fileName').textContent = file.name; $('drop').hidden = $('start').hidden = true; document.body.classList.add('open');
    kept = ''; drawAll(); loadSong(); await sync(); redraw.check(); commit();
    $('exportBtn').disabled = false;
    say('');
  } catch (e) {
    console.error(e);
    say(`Could not open ${file.name}. ${e.message}`);
  }
}
function takeDown() {
  if (!state.avatar) return;
  for (const f of features) f.closed?.(app);
  props.clear(); state.live.dispose(); viewer.remove(state.avatar.vrm); VRMUtils.deepDispose(state.avatar.vrm.scene);
}
// Swaps the file below the document, after a tool changed the file itself. The camera and the selection stay.
const outdated = () => { const { avatar, doc } = state, key = avatar && baseKey(doc); return !!avatar && avatar.base !== key && avatar.failed !== key; };
let rebasing;
function rebase() {
  return rebasing ??= (async () => {
    let fine = true;
    try {
      while (outdated()) {
        const { project } = state, before = state.avatar, key = baseKey(state.doc), wanted = () => state.project === project && state.avatar === before && baseKey(state.doc) === key;
        try {
          const made = await makeBase(app, state.doc, wanted);
          if (!made || !wanted()) continue; // undone, changed again, or another file was opened meanwhile
          const next = await loadAvatar(made.file);
          Object.assign(next, { base: made.name, name: before.name });
          if (wanted()) await movePicks(app, state.doc, before, next);
          if (!wanted()) { VRMUtils.deepDispose(next.vrm.scene); continue; }
          const { doc } = state, { shot, camera, controls } = viewer, eye = camera.position.clone(), target = controls.target.clone();
          takeDown();
          Object.assign(state, { avatar: next, live: new Live(next, state.files) });
          viewer.show(next);
          camera.position.copy(eye); controls.target.copy(target); controls.update(); viewer.shot = shot;
          fixOpen();
          for (const f of features) f.opened?.(app);
          if (kept) kept = JSON.stringify({ ...JSON.parse(kept), base: doc.base, picks: doc.picks }); // the moved corners are no undo step of their own
          drawAll(); fine = true;
        } catch (e) { // without the note the same step would fail again and again
          console.error(e); lastErrors.push(`Step: ${e.message}`);
          if (wanted()) { say(`That did not work. ${e.message}`); fine = false; before.failed = key; await movePicks(app, state.doc, before, before); }
        }
      }
    } finally { rebasing = null; if (fine) say(''); }
  })();
}
// The maker's rules, and that the visitor is responsible.
function agree(avatar) {
  const { rows, link } = readLicence(avatar.json);
  $('rules').replaceChildren(...rows.map(r => el('div', { className: `rule${r.bad ? ' strict' : ''}` }, el('span', { textContent: r.name }), el('b', { textContent: r.value }))),
    ...(rows.length ? [] : [el('p', { textContent: 'The maker left no licence inside this file. Look at the page where you got it.' })]), ...(link ? [el('a', { href: link, target: '_blank', rel: 'noopener', textContent: 'Read the full licence' })] : []));
  $('strict').hidden = !rows.some(r => r.bad);
  $('licence').returnValue = '';
  $('licence').showModal(); say('');
  return new Promise(ok => { $('licence').onclose = () => ok($('licence').returnValue === 'yes'); });
}
for (const id of ['openBtn', 'drop']) $(id).onclick = () => $('file').click();
$('file').onchange = e => { open(e.target.files[0]); e.target.value = ''; };
addEventListener('dragover', e => { e.preventDefault(); $('stage').classList.add('over'); });
addEventListener('dragleave', e => { if (!e.relatedTarget) $('stage').classList.remove('over'); });
addEventListener('drop', e => {
  e.preventDefault();
  $('stage').classList.remove('over');
  const file = e.dataTransfer.files[0];
  if ($('light').open) openFile(file);
  else if (/\.glb$/i.test(file?.name) && state.avatar && !state.avatar.world) addObject(file);
  else if (/^image\//.test(file?.type)) addSticker(file);
  else if (/\.(mp3|wav|ogg|flac)$/i.test(file?.name)) addMusic(file);
  else open(file);
});

/* ---------- saved projects ---------- */
let saving;
function saveSoon() { clearTimeout(saving); saving = setTimeout(save, 1200); }
const written = new WeakSet(); // files that are already stored
async function save() {
  if (!state.avatar) return;
  const { project: id, doc, files } = state, used = new Set(['avatar', ...doc.objects.map(o => o.file), ...doc.picks.map(p => p.mask ?? p.picture), doc.music?.file, state.avatar.base, ...features.flatMap(f => f.files?.(doc) ?? [])]);
  const fresh = [...files].filter(([name, f]) => used.has(name) && !(written.has(f) && f.project === id));
  try {
    viewer.draw();
    const c = Object.assign(document.createElement('canvas'), { width: 120, height: 120 }), v = $('view'), s = Math.min(v.width, v.height);
    c.getContext('2d').drawImage(v, (v.width - s) / 2, (v.height - s) / 2, s, s, 0, 0, 120, 120);
    await saveProject({ id, name: state.avatar.name, changed: Date.now(), doc, picture: c.toDataURL('image/jpeg', 0.8) }, fresh, used);
    for (const [, f] of fresh) { written.add(f); f.project = id; }
    $('saved').textContent = 'Saved on this device';
  } catch (e) { console.warn('Not saved', e); $('saved').textContent = 'Saving is off in this browser'; }
}
async function drawProjects() {
  let list = [];
  try { list = await listProjects(); } catch { /* private windows have no storage */ }
  $('start').hidden = !list.length || !!state.avatar;
  document.body.classList.toggle('projects', !!list.length);
  $('projects').replaceChildren(...list.map(p => el('div', { className: 'project' },
    el('button', { onclick: async () => { const files = await loadFiles(p.id); for (const f of files.values()) if (typeof f === 'object') { written.add(f); f.project = p.id; } open(files.get('avatar'), { id: p.id, doc: p.doc, files }); } },
      el('img', { src: p.picture, alt: '' }), el('b', { textContent: p.name.replace(/\.(vrm|glb)$/i, '') }), el('span', { textContent: new Date(p.changed).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) })),
    el('button', { className: 'x', title: 'Delete this project', textContent: '×', onclick: async e => {
      const b = e.currentTarget;
      if (b.textContent === '×') { b.textContent = 'Delete?'; b.onblur = () => { b.textContent = '×'; }; return; }
      await removeProject(p.id); drawProjects();
    } }))));
}

/* ---------- tabs and camera ---------- */
const pages = Object.fromEntries(Object.entries({ face: drawFace, look: drawLook, objects: drawObjects, extras: drawExtras, music: drawMusic, place: drawPlace, check: drawChecks }).map(([tab, draw]) => [tab, () => { draw(); if (state.avatar) for (const f of features) f.draw?.[tab]?.(app, $(`tab-${tab}`)); }]));
function drawPlace() { $('tab-place').replaceChildren(el('h2', { textContent: 'In the world' }), ...(state.avatar ? [] : [el('p', { className: 'hint', textContent: 'Open an object first.' })])); }
function setTab(tab) {
  state.tab = tab;
  for (const b of document.querySelectorAll('[data-tab]')) {
    const on = b.dataset.tab === tab;
    b.setAttribute('aria-selected', on);
    $(`tab-${b.dataset.tab}`).hidden = !on;
  }
  $('stage').classList.toggle('painting', painting());
  holdObject();
}
for (const b of document.querySelectorAll('[data-tab]')) b.onclick = () => setTab(b.dataset.tab);
function drawAll() { for (const draw of Object.values(pages)) draw(); drawLanes(); }

function setCam(cam) {
  viewer.look(cam);
  for (const b of document.querySelectorAll('[data-cam]')) b.setAttribute('aria-pressed', b.dataset.cam === cam);
}
for (const b of document.querySelectorAll('[data-cam]')) b.onclick = () => setCam(b.dataset.cam);
viewer.controls.addEventListener('start', () => { viewer.shot = null; for (const b of document.querySelectorAll('[data-cam]')) b.setAttribute('aria-pressed', false); });
function setGlow(on) { viewer.glow = on; $('glowBtn').setAttribute('aria-pressed', on); }
$('glowBtn').onclick = () => setGlow(!viewer.glow);

/* ---------- face ---------- */
const NICE = { happy: 'Happy', relaxed: 'Relaxed', angry: 'Angry', sad: 'Sad', surprised: 'Surprised', Fcl_MTH_Fun: 'Soft smile, mouth only' };
const niceShape = n => NICE[n] ?? n.replace(/_/g, ' ');
const lengths = () => { // a loop that is already in the file sets the possible lengths: whole repeats of it
  const own = state.avatar?.clipLength ?? 0, list = own > 0.1 ? [] : [8, 16, 24, 32];
  if (follows()) return [state.doc.loop];
  if (own > 0.1) for (let k = 1; k === 1 || k * own <= 40 && k <= 8; k++) if (k * own >= 6 || own > 20 || (k + 1) * own > 40) list.push(k * own);
  return list;
};
function usualLoop() { state.doc.loop = lengths().reduce((a, b) => Math.abs(b - 24) < Math.abs(a - 24) ? b : a); }
function startFace() {
  const { doc, avatar } = state, { face } = doc;
  usualLoop();
  if (avatar.world) { for (const k of KINDS) face[k].on = false; return; }
  for (const k of ['smile', 'sad', 'angry', 'surprised']) face[k].shape = avatar.moods[k];
  face.wink.shape = (avatar.roles.winkL ?? avatar.roles.winkR)?.name ?? '';
  if (!avatar.roles.blink) face.blink.on = false;
  if (!face.wink.shape) face.wink.on = false;
  if (!face.smile.shape) face.smile.on = false;
  doc.events = schedule(face, doc.loop, doc.seed);
}
const canDo = kind => !state.avatar || !state.avatar.world && (kind === 'blink' ? !!state.avatar.roles.blink : kind === 'glance' ? !!state.avatar.glances : state.avatar.shapes.size > 0);
function drawFace() {
  const { doc, avatar } = state, { face } = doc;
  const redo = kinds => { doc.events = schedule(face, doc.loop, doc.seed, doc.events, kinds); state.openEvent = null; drawLanes(); };
  const cards = KINDS.map(kind => {
    const f = face[kind], info = FACES[kind], can = canDo(kind), card = el('div', { className: 'card' });
    card.append(toggle(info.label, f.on && can, on => { f.on = on; redo([kind]); redraw.face(); }, true));
    card.querySelector('input').disabled = !can;
    if (!can) card.append(el('p', { className: 'missing', textContent: kind === 'glance' ? 'The irises of this avatar cannot be told apart.' : 'This avatar has no shape for it.' }));
    if (!f.on || !can) return card;
    if (f.shape !== undefined && avatar) {
      const names = [...avatar.shapes.keys()].map(n => [n, niceShape(n)]), { winkL, winkR } = avatar.roles;
      if (kind === 'wink') for (const n of names) { if (n[0] === winkL?.name) n[1] = 'Left eye'; if (n[0] === winkR?.name) n[1] = 'Right eye'; }
      card.append(choose('Shape', f.shape, [...(f.shape ? [] : [['', 'Choose a shape']]), ...names], v => { f.shape = v; }));
    }
    if (kind !== 'blink' && kind !== 'wink') card.append(slider('Strength', f.amount, [0.1, 1, 0.05], percent, v => { f.amount = v; }));
    card.append(slider('How often', f.count, [1, info.max, 1], v => `${v} per ${roundsOf(doc.loop) > 1 ? '24 s' : 'loop'}`, v => { f.count = v; redo([kind]); }));
    if (kind === 'blink') card.append(slider('Speed', f.speed, [0.5, 2, 0.1], v => `${v}×`, v => { f.speed = v; redo([kind]); }));
    if (info.hold) card.append(slider('Stays for', f.hold, [0.5, 5, 0.5], secs, v => { f.hold = v; redo([kind]); }));
    return card;
  });
  const now = lengths(), following = follows() && el('p', { className: 'hint', textContent: 'The loop is as long as the song, because something can follow the music. You can switch that off in the Music tab.' });
  if (avatar?.world) return $('tab-face').replaceChildren(el('h2', { textContent: 'Loop' }), choose('Loop length', doc.loop, now.map(v => [v, `${+v.toFixed(1)} seconds`]), v => { doc.loop = +v; state.time %= doc.loop; drawLanes(); }),
    following || el('p', { className: 'hint', textContent: 'Everything that glows, flows or moves repeats after this time. Colours, patterns and movement are in the Look tab.' }), ...(avatar.clipLength ? [el('p', { className: 'hint', textContent: 'This object already moves by itself. That animation stays.' })] : []));
  $('tab-face').replaceChildren(el('h2', { textContent: 'Face loop' }),
    following || choose('Loop length', doc.loop, now.map(v => [v, `${+v.toFixed(1)} seconds`]), v => { doc.loop = +v; state.time %= doc.loop; redo(KINDS); }),
    el('p', { className: 'hint', textContent: 'Drag any block on the timeline to move it. Tap a block to remove it or change its length.' }),
    ...cards, button('Shuffle the timing', () => act(() => { doc.seed += 17; redo(KINDS); })));
}

/* ---------- timeline ---------- */
function drawLanes() {
  const { doc } = state, { loop } = doc, rows = [];
  const lane = (label, cls, blocks, add) => el('div', { className: 'lane' }, el('span', { textContent: label }), el('div', { className: `track ${cls}` }, ...blocks), add ?? el('i'));
  const block = (a, b, color) => { const i = el('i'); i.style.left = `${a / loop * 100}%`; i.style.width = `${(b - a) / loop * 100}%`; if (color) i.style.background = color; return i; };
  for (const kind of KINDS) if (doc.face[kind].on && canDo(kind)) {
    const add = el('button', { textContent: '+', title: `Add ${FACES[kind].label.toLowerCase()} here`, onclick: () => act(() => {
      const length = lengthOf(kind, doc.face[kind]), start = Math.min(loop - length, state.time);
      doc.events.push(state.openEvent = { kind, start, end: start + length, ...(kind === 'glance' ? { side: 1 } : {}) });
    }) });
    rows.push(lane(FACES[kind].label, kind, doc.events.filter(e => e.kind === kind).map(e => {
      const b = block(e.start, e.end); b.event = e; b.classList.add('event'); b.classList.toggle('on', e === state.openEvent); if (kind === 'glance') b.classList.toggle('back', e.side < 0);
      return b;
    }), add));
  }
  const pulsing = Object.entries(doc.looks).filter(([, l]) => l.effect).slice(0, 3);
  for (const [id, { effect }] of pulsing) {
    const n = cyclesFor(loop, effect.seconds), beat = loop / n, color = effect.type === 'fade' ? 'var(--soft)' : effect.colour, song = effect.beat && state.live?.beat;
    if (song) { rows.push(lane(nameOf(id), 'song', [wave(song, effect.beat, color)])); continue; }
    rows.push(lane(nameOf(id), '', Array.from({ length: n }, (_, i) => block((i + 0.2) * beat, (i + 0.8) * beat, color))));
  }
  $('lanes').replaceChildren(...rows, el('div', { id: 'head' }));
  const e = state.openEvent, bar = $('event');
  bar.hidden = !e;
  if (!e) return;
  bar.replaceChildren(el('b', { textContent: `${FACES[e.kind].label} at ${e.start.toFixed(1)} s` }));
  if (e.kind === 'glance') bar.append(button(e.side > 0 ? 'Looks left' : 'Looks right', () => act(() => { e.side *= -1; }), 'quiet'));
  if (FACES[e.kind].hold) bar.append(button('Shorter', () => act(() => { e.end = Math.max(e.start + 0.6, e.end - 0.5); }), 'quiet'), button('Longer', () => act(() => { e.end = Math.min(loop, e.end + 0.5); }), 'quiet'));
  bar.append(button('Remove', () => act(() => { doc.events.splice(doc.events.indexOf(e), 1); state.openEvent = null; }), 'quiet'));
}
let drag = null;
$('lanes').addEventListener('pointerdown', e => {
  if (e.target.closest('button')) return;
  const track = document.querySelector('.track')?.getBoundingClientRect();
  if (!track) return;
  const near = [...document.querySelectorAll('.event')].map(b => { const r = b.getBoundingClientRect(); return { b, off: Math.max(r.left - e.clientX, e.clientX - r.right, 0) + (e.clientY < r.top - 4 || e.clientY > r.bottom + 4 ? 999 : 0) }; }).sort((a, b) => a.off - b.off)[0];
  drag = { track, x: e.clientX, event: near?.off < 9 ? near.b.event : null };
  if (drag.event) drag.start = drag.event.start;
  $('lanes').setPointerCapture(e.pointerId);
  if (!drag.event) scrub(e);
});
$('lanes').addEventListener('pointermove', e => {
  if (!drag) return;
  if (!drag.event) return scrub(e);
  if (!drag.moved && Math.abs(e.clientX - drag.x) < 4) return;
  drag.moved = true;
  const { loop } = state.doc, length = drag.event.end - drag.event.start;
  drag.event.start = Math.min(loop - length, Math.max(0, drag.start + (e.clientX - drag.x) / drag.track.width * loop));
  drag.event.end = drag.event.start + length;
  state.time = Math.min(loop - 0.001, drag.event.start + length / 2);
  drawLanes();
});
$('lanes').addEventListener('pointerup', () => {
  if (drag?.event && !drag.moved) { state.openEvent = state.openEvent === drag.event ? null : drag.event; state.time = (drag.event.start + drag.event.end) / 2; }
  if (drag?.moved) commit();
  drag = null; drawLanes();
});
function scrub(e) { state.time = Math.min(0.9999, Math.max(0, (e.clientX - drag.track.left) / drag.track.width)) * state.doc.loop; state.scrubbed = true; }
function setPlaying(on) { state.playing = on; $('play').textContent = on ? 'Pause' : 'Play'; }
$('play').onclick = () => playOrStop();
function playOrStop() {
  const on = !(follows() ? !player.paused || state.playing : state.playing);
  setPlaying(on);
  if (follows()) { if (on) { player.currentTime = Math.min(state.time, player.duration - 0.05 || 0); player.play().catch(() => {}); } else player.pause(); }
}

/* ---------- look: selecting ---------- */
const TOOLS = { part: 'Part', piece: 'Piece', colour: 'Same colour', brush: 'Brush', sticker: 'Sticker' };
const HINTS = { sticker: 'Any picture as a tattoo, logo or print. Tap where it should go, or drag it over the surface.', part: 'Tap a part in 3D, or pick it below.', piece: 'Tap a loose piece, such as one strand, a button or a wing. Tap more pieces to add them, or tap one again to take it out.',
  colour: 'Tap a colour on the avatar. Everything on that part with the same colour is selected.', brush: 'Paint on the avatar: a tattoo, a logo, a stripe. Drag beside the avatar to turn it, or use two fingers.' };
const painting = () => state.tab === 'look' && (state.tool.kind === 'brush' || state.tool.kind === 'colour');
const pickOf = id => state.doc.picks.find(k => k.id === id);
const nameOf = id => id === '*' ? whole3d() : pickOf(id)?.name ?? state.avatar?.parts.find(p => p.key === id)?.label ?? id;

const whole3d = () => state.avatar?.world ? 'Whole object' : 'Whole avatar', unit = () => state.avatar?.unit ?? 1;
const length = v => v < 0.1 ? `${(v * 100).toFixed(1)} cm` : v < 1 ? `${Math.round(v * 100)} cm` : `${v.toFixed(1)} m`;
function drawLook() {
  const { doc, avatar, tool } = state, box = $('tab-look');
  box.replaceChildren(el('h2', { textContent: 'Colour and material' }));
  if (!avatar) return box.append(el('p', { className: 'hint', textContent: 'Open an avatar first.' }));
  box.append(el('p', { className: 'small', textContent: 'Select by' }), chips(tool.kind, TOOLS, kind => { tool.kind = kind; redraw.look(); setTab('look'); }, { columns: 5 }), el('p', { className: 'hint', textContent: HINTS[tool.kind] }));
  const paint = tool.kind === 'brush' || tool.kind === 'colour';
  if (tool.kind === 'brush') box.append(slider('Brush size', tool.size, [0.005, 0.12, 0.005], v => length(v * unit()), v => { tool.size = v; }));
  if (tool.kind === 'sticker') box.append(button('Add a picture', () => $('stickerFile').click()));
  if (tool.kind === 'colour') box.append(slider('How close the colour must be', 1 - tool.near, [0, 1, 0.05], percent, v => { tool.near = 1 - v; }), toggle('Only where it is joined together', tool.joined, v => { tool.joined = v; }));
  if (paint) box.append(toggle('Erase', tool.erase, v => { tool.erase = v; }));
  if (tool.kind !== 'part' && tool.kind !== 'sticker' && pickOf(state.open)?.kind === (paint ? 'paint' : 'piece')) box.append(button('Start a new selection', () => { state.open = null; redraw.look(); }));
  const row = (id, label, picture) => {
    const on = state.open === id, look = doc.looks[id];
    const head = el('button', { onclick: () => { state.open = on ? null : id; if (!on && id !== '*') state.live.mark(id); redraw.look(); } }, picture, el('b', { textContent: label }), el('em', { textContent: look && look.preset !== 'original' ? PRESETS[look.preset].label : look ? 'Changed' : '' }));
    head.setAttribute('aria-expanded', on);
    const part = el('div', { className: `part${on ? ' open' : ''}` }, head);
    part.dataset.target = id;
    if (on) part.append(lookEditor(id));
    return part;
  };
  if (doc.picks.length) box.append(el('p', { className: 'small', textContent: 'Your selections' }), ...doc.picks.map(k => row(k.id, k.name, k.kind === 'sticker' ? stickerImage(k) : el('span', { className: `mark ${k.kind}` }))));
  box.append(el('p', { className: 'small', textContent: avatar.world ? 'Parts of the object' : 'Parts of the avatar' }), row('*', whole3d(), el('span', { className: 'mark all' })), ...avatar.parts.map(p => row(p.key, p.label, swatch(p))));
}
function swatch(part) {
  if (part.swatch) return part.swatch;
  const c = part.swatch = el('canvas', { width: 72, height: 72 }), g = c.getContext('2d'), rgb = new THREE.Color().setRGB(...(part.colour ?? [1, 1, 1]).slice(0, 3));
  g.fillStyle = `#${rgb.getHexString()}`; g.fillRect(0, 0, 72, 72);
  if (part.image?.width) { g.clearRect(0, 0, 72, 72); g.drawImage(part.image, 0, 0, 72, 72); }
  return c;
}

function lookEditor(id) {
  const { doc } = state, pick = pickOf(id), look = lookOf(doc, id) ?? newLook(), box = el('div', { className: 'edit' });
  // The first change gives the part a look of its own.
  const set = change => { doc.looks[id] ??= structuredClone(look); change(doc.looks[id]); };
  const turn = change => act(() => set(change), redraw.look);
  if (pick) box.append(el('label', { className: 'row' }, 'Name', el('input', { value: pick.name, maxLength: 30, oninput: e => { pick.name = e.target.value; } })));
  if (pick?.kind === 'sticker') box.append(...stickerControls(pick));

  const mats = chips(look.preset, Object.fromEntries(Object.entries(PRESETS).map(([k, p]) => [k, p.label])), k => act(() => { doc.looks[id] = newLook(k, doc.looks[id] ?? look); }, redraw.look), { columns: 5, className: 'mats' });
  const knob = (label, key, fallback) => slider(label, look[key] ?? fallback, [0, 1, 0.01], percent, v => set(l => { l[key] = v; }));
  const materials = [mats];
  if (look.shade === 'pbr') materials.push(knob('Metallic', 'metal', 0), knob('Roughness', 'rough', 0.85), knob('Shiny coat', 'coat', 0), knob('See-through glass', 'glass', 0), knob('Velvet', 'sheen', 0));
  if (look.preset === 'original' || look.preset === 'toon') materials.push(el('p', { className: 'hint', textContent: look.preset === 'toon' ? 'Flat anime shading. MEs shows it, but glow and patterns switch a part to PBR.' : 'Pick a material to get its sliders.' }));

  const much = slider('How much', look.amount, [0, 1, 0.05], percent, v => set(l => { l.amount = v; }));
  const paint = [colour('New colour', look.colour, v => set(l => { l.colour = v; if (!l.amount) { l.amount = 1; much.querySelector('input').value = 1; much.querySelector('output').textContent = '100%'; } })), much,
    toggle('Keep the folds and drawing', !look.flat, v => set(l => { l.flat = !v; }))];

  const p = look.pattern, glow = [slider('Glow', look.glow, [0, 1, 0.05], percent, v => set(l => { l.glow = v; })), colour('Glow colour', look.glowColour, v => set(l => { l.glowColour = v; })),
    el('p', { className: 'small', textContent: 'Moving pattern' }), chips(p?.kind ?? 'none', { none: 'None', ...PATTERNS }, k => turn(l => { l.pattern = k === 'none' ? null : { ...newPattern(k), size: newPattern(k).size * unit(), ...(l.pattern && { seconds: l.pattern.seconds, strength: l.pattern.strength, up: l.pattern.up }) }; }))];
  if (p) {
    const edit = change => set(l => change(l.pattern));
    glow.push(colour('Pattern colour', p.colour, v => edit(x => { x.colour = v; })), slider('Pattern glow', p.strength, [0.1, 1, 0.05], percent, v => edit(x => { x.strength = v; })));
    if (p.kind !== 'spiral') glow.push(slider('Pattern size', p.size, [0.04, 0.8, 0.02].map(v => v * unit()), length, v => edit(x => { x.size = v; })));
    glow.push(slider('One round takes', p.seconds, [1, 24, 0.5], secs, v => edit(x => { x.seconds = v; })), toggle(p.kind === 'spiral' ? 'Turn the other way' : 'Move up', p.up, v => edit(x => { x.up = v; })));
  }

  const e = look.effect, moves = [chips(e?.type ?? 'none', { none: 'Off', glow: 'Glow', colour: 'Colour', fade: 'Fade' }, type => turn(l => { l.effect = type === 'none' ? null : { colour: '#ff3d8b', seconds: 4, ...l.effect, strength: type === 'fade' ? 1 : 0.7, type }; }))];
  if (e) {
    const edit = change => set(l => change(l.effect));
    if (e.type !== 'fade') moves.push(colour(e.type === 'glow' ? 'Glow colour' : 'Changes to', e.colour, v => edit(x => { x.colour = v; })));
    moves.push(slider('Strength', e.strength, [0.1, 1, 0.05], percent, v => edit(x => { x.strength = v; })), ...timing(e, change => turn(l => change(l.effect)), () => slider('One pulse takes', e.seconds, [1, 12, 0.5], secs, v => edit(x => { x.seconds = v; }))));
  }
  box.append(group('Material', ...materials), group('Colour', ...paint), group('Glow and patterns', ...glow), group('Pulse over time', ...moves));
  if (state.avatar.world ? id !== '*' && !isOver(pick) : pick?.kind === 'piece') box.append(group('Movement', ...moveControls(app, id, timing) ?? motionControls(pick, redraw.look)));
  if (doc.looks[id] && !pick) box.append(button('Back to the original look', () => act(() => { delete doc.looks[id]; }, redraw.look)));
  if (pick) box.append(button('Remove this selection', () => act(() => {
    const gone = new Set([id, ...doc.picks.filter(k => k.on === id).map(k => k.id)]); // areas painted on it go with it
    doc.picks = doc.picks.filter(k => !gone.has(k.id)); for (const g of gone) delete doc.looks[g]; state.open = null;
  }, redraw.look), 'quiet wide remove'));
  return box;
}
function motionControls(o, redraw) {
  const { orbit, alive, ...others } = MOTIONS; // only for companions of an avatar
  const list = [chips(o.motion, o.kind || state.avatar.world ? others : MOTIONS, m => act(() => { o.motion = m; if (m === 'flap' && o.seconds > 3) o.seconds = 1.5; if (m === 'alive') o.seconds = 7; if (m === 'orbit') startOrbit(app, o); }, redraw), { columns: 3 })];
  if (o.motion === 'orbit') return [...list, ...orbitControls(app, o, redraw)];
  if (o.motion === 'still') return list;
  if (o.motion === 'flap') list.push(choose('Wings beat', o.axis ?? 'y', [['y', 'Open and close'], ['z', 'Up and down']], v => { o.axis = v; }));
  if (o.motion !== 'spin') list.push(slider('How much', o.amount, [0.05, 1, 0.05], percent, v => { o.amount = v; }));
  const steady = () => slider(o.motion === 'flap' ? 'One beat takes' : 'One round takes', o.seconds, [0.5, 24, 0.5], secs, v => { o.seconds = v; });
  list.push(...steadyOnly(o) ? [steady()] : timing(o, change => act(() => change(o), redraw), steady));
  return list;
}

// Steady, or in step with the song.
function timing(o, change, steady) {
  const pick = chips(o.beat ?? 'none', { none: 'Steady', bass: 'Beat', loud: 'Whole song' }, async k => {
    if (k !== 'none' && !state.doc.music) { state.wantBeat = change; state.wantKind = k; return $('musicFile').click(); }
    if (k !== 'none' && !await follow(true, true)) return;
    change(x => { if (k === 'none') delete x.beat; else x.beat = k; });
  }, { columns: 3 });
  return [el('p', { className: 'small', textContent: 'Timing' }), pick, ...(o.beat ? [el('p', { className: 'hint', textContent: follows() ? o.beat === 'bass' ? 'Follows the drums and bass of your song.' : 'Follows how loud the whole song is.' : 'The song is off or missing, so it moves steadily for now.' })] : []), ...(o.beat && follows() ? [] : [steady()])];
}

/* ---------- look: stickers ---------- */
$('stickerFile').onchange = e => { addSticker(e.target.files[0]); e.target.value = ''; };
async function addSticker(file) {
  const { avatar, files, live, doc } = state;
  if (!file) return;
  if (!avatar) return say('Open an avatar or an object first.');
  try {
    const { ratio } = await readPicture(file), name = `picture${Date.now().toString(36)}${nextId++}`;
    state.tool.kind = 'sticker'; setTab('look');
    // It lands in the middle of what is on the screen, or on the front of the body.
    if (viewer.shot === 'face' && !avatar.world) setCam('front');
    live.freeze();
    const r = view.getBoundingClientRect(), rays = [...viewer.shot === 'front' && !avatar.world ? [[0.5, 0.36]] : [], [0.5, 0.5], [0.5, 0.4], [0.5, 0.62], [0.44, 0.5], [0.56, 0.5], [0.5, 0.3], [0.4, 0.6], ...Array.from({ length: 221 }, (_, i) => [(i % 17 + 1) / 18, (Math.floor(i / 17) + 1) / 14]).sort((a, b) => Math.hypot(a[0] - 0.5, a[1] - 0.5) - Math.hypot(b[0] - 0.5, b[1] - 0.5))].map(([x, y]) => viewer.ray(r.left + r.width * x, r.top + r.height * y).ray);
    let hit = null;
    for (const x of rays) if (hit = live.hit(x)) break;
    if (!hit) return say('Turn the model so that it is in the middle, then add the picture again.');
    files.set(name, file);
    act(() => {
      const on = baseOf(hit.target), far = viewer.camera.position.distanceTo(hit.point), pick = { id: newId('s'), kind: 'sticker', part: partKeyOf(hit.m, hit.p), on, name: file.name.replace(/\.\w+$/, '').slice(0, 30) || 'Sticker', picture: name, ratio, cutout: false,
        size: Math.min(0.16 * unit(), far * 0.16), turn: 0, flip: false, all: !!avatar.world, ...restSpot(hit) };
      doc.picks.push(pick);
      doc.looks[pick.id] = { ...newLook(), glowColour: '#ffffff' };
      state.open = pick.id;
    }, redraw.look);
    say(''); showOpen();
  } catch (e) { console.error(e); say(`Could not use ${file.name}. ${e.message}`); }
}
// The same spot on the resting avatar. The direction is an average, so that small bumps do not tilt the picture.
function restSpot(hit) {
  const { avatar } = state, data = primData(avatar, hit.m, hit.p), { at } = restPose(avatar, hit.m, data), from = hit.solid.mesh.userData.from, [a, b, c] = hit.corners.map(i => new THREE.Vector3().fromArray(at, (from ? from[i] : i) * 3));
  const own = b.clone().sub(a).cross(c.clone().sub(a)).normalize(), spot = a.clone().multiplyScalar(1 - hit.u - hit.w).addScaledVector(b, hit.u).addScaledVector(c, hit.w), reach = 0.04 * unit(), sum = own.clone().multiplyScalar(1e-9), p = [0, 1, 2].map(() => new THREE.Vector3());
  for (let i = 0; i < data.index.length; i += 3) {
    p.forEach((v, k) => v.fromArray(at, data.index[i + k] * 3));
    if (p[0].distanceTo(spot) > reach && p[1].distanceTo(spot) > reach && p[2].distanceTo(spot) > reach) continue;
    const n = p[1].sub(p[0]).cross(p[2].sub(p[0]));
    if (n.dot(own) > n.length() * 0.3) sum.add(n);
  }
  return { at: spot.toArray(), normal: sum.normalize().toArray() };
}
function moveSticker(pick, hit) { Object.assign(pick, { part: partKeyOf(hit.m, hit.p), on: baseOf(hit.target) }, restSpot(hit)); }
function stickerImage(k) {
  const c = el('canvas', { width: 72, height: 72 });
  readPicture(state.files.get(k.picture), k.cutout).then(({ canvas, ratio }) => { const w = ratio > 1 ? 72 : 72 * ratio, h = ratio > 1 ? 72 / ratio : 72; c.getContext('2d').drawImage(canvas, (72 - w) / 2, (72 - h) / 2, w, h); }, () => {});
  return c;
}
const stickerControls = k => [
  slider('Size', k.size, [0.01, 0.8, 0.005].map(v => v * unit()), length, v => { k.size = v; }), slider('Turn', k.turn, [-180, 180, 1], v => `${v}°`, v => { k.turn = v; }),
  toggle('Cover all parts below it', k.all, v => { k.all = v; }), toggle('Mirror it', k.flip, v => { k.flip = v; }), toggle('Remove a plain background', k.cutout, v => { k.cutout = v; }),
  button('Copy this sticker', () => act(() => { const { doc } = state, id = newId('s'); doc.picks.push({ ...structuredClone(k), id, at: [k.at[0], k.at[1] - k.size * 0.6, k.at[2]] }); doc.looks[id] = structuredClone(doc.looks[k.id]); state.open = id; }, redraw.look)),
];

/* ---------- look: on the avatar ---------- */
const partKeyOf = (m, p) => state.avatar.entries.find(e => e.m === m && e.p === p).part;
const openPick = kind => { const k = pickOf(state.open); return k?.kind === kind ? k : null; };
function newPick(kind, hit, on, more) {
  const { doc } = state, part = partKeyOf(hit.m, hit.p), n = doc.picks.filter(k => k.kind === kind).length + 1;
  const pick = { id: newId('s'), kind, part, on, name: `${kind === 'paint' ? 'Painted area' : 'Piece'} ${n}`, ...more };
  doc.picks.push(pick);
  const from = lookOf(doc, on);
  if (from) doc.looks[pick.id] = structuredClone(from); // starts out looking like the thing it lies on
  state.open = pick.id;
  return pick;
}
const baseOf = target => { const k = pickOf(target); return isOver(k) ? k.on : target; };

function tapPart(hit) {
  state.open = hit.target;
  state.live.mark(hit.target); redraw.look(); showOpen();
}
function tapPiece(hit) {
  const { live, avatar } = state, base = baseOf(hit.target), known = pickOf(base), current = openPick('piece');
  if (known && known !== current) return tapPart({ target: base });
  const at = hit.corners[0], vertex = hit.solid.mesh.userData.from?.[at] ?? at, seed = [hit.m, hit.p, vertex], own = piecesOf(primData(avatar, hit.m, hit.p));
  const same = s => s[0] === hit.m && s[1] === hit.p && own[s[2]] === own[vertex], part = partKeyOf(hit.m, hit.p);
  act(() => {
    if (current?.seeds.some(same)) {
      current.seeds = current.seeds.filter(s => !same(s));
      if (!current.seeds.length) { state.doc.picks.splice(state.doc.picks.indexOf(current), 1); delete state.doc.looks[current.id]; state.open = null; }
    } else if (current?.part === part) current.seeds.push(seed);
    else newPick('piece', hit, part, { seeds: [seed], motion: 'still', amount: 0.4, seconds: 4, ...avatar.world && { each: 'all' } });
  }, redraw.look);
  live.sync(state.doc).then(() => { if (state.open) live.mark(state.open); }); showOpen();
}
function showOpen() { document.querySelector(`[data-target="${CSS.escape(state.open ?? '')}"]`)?.scrollIntoView({ block: 'nearest' }); }

let stroke = null;
function startPaint(e, hit) {
  const base = baseOf(hit.target), current = openPick('paint'), mine = current?.on === base ? current : null, { tool, live, files } = state;
  if (tool.erase && !mine) { say('Open a painted area first, then erase in it.'); setTimeout(() => say(''), 2500); return; }
  const mask = unpackMask(mine && files.get(mine.mask));
  if (tool.kind === 'colour') {
    if (!sameColour(live, hit, mask, 1 - tool.near, tool.joined, tool.erase)) { say('This part has one plain colour. Select it as a part or a piece.'); setTimeout(() => say(''), 3000); return; }
    return endPaint(mask, mine, hit, base);
  }
  stroke = { id: e.pointerId, mask, mine, hit, base, playing: state.playing, solids: live.solid.filter(s => baseOf(s.target) === base && s.target === base), mark: live.mark(base, mask), last: null };
  setPlaying(false);
  paintAt(hit);
}
function paintAt(hit) {
  const { tool, live } = state, normal = normalAt(hit.solid, hit.corners), from = stroke.last ?? hit.point, far = from.distanceTo(hit.point), n = Math.max(1, Math.min(12, Math.ceil(far / (tool.size * unit() * 0.3))));
  for (let i = 1; i <= n; i++) dab(live, stroke.solids, stroke.mask, from.clone().lerp(hit.point, i / n), normal, tool.size * unit() / 2, tool.erase);
  stroke.last = hit.point;
  stroke.mark.material.alphaMap.needsUpdate = true;
}
function endPaint(mask, mine, hit, base) {
  const { files, doc, live } = state, runs = packMask(mask), name = `mask${Date.now().toString(36)}${nextId++}`;
  if (runs.length === 2 && !runs[1] && !mine) return;
  files.set(name, runs);
  act(() => { const pick = mine ?? newPick('paint', hit, base, {}); pick.mask = name; }, redraw.look);
  live.sync(doc).then(() => live.mark(state.open)); showOpen();
}

/* ---------- pointer on the stage ---------- */
const view = $('view'), touches = new Set();
let down = null, moveObject = null, moveSticky = null, taker = null;
view.addEventListener('pointerdown', e => {
  touches.add(e.pointerId);
  if (touches.size > 1 && stroke) { state.live.unmark(stroke.mark); setPlaying(stroke.playing); stroke = null; viewer.controls.enabled = true; return; } // the second finger means: turn the avatar
  down = { x: e.clientX, y: e.clientY };
  if (!state.avatar || e.button) return;
  if (viewer.onHandle(e)) return;
  const ray = viewer.ray(e.clientX, e.clientY);
  if (taker = features.find(f => f.down?.(app, e, ray))) { viewer.controls.enabled = false; return; }
  if (painting()) {
    state.live.freeze();
    const hit = state.live.hit(ray.ray);
    if (hit) { viewer.controls.enabled = state.tool.kind === 'colour'; if (state.tool.kind === 'brush') startPaint(e, hit); }
    return;
  }
  if (state.tab === 'look' && state.tool.kind === 'sticker' && openPick('sticker')) { // a drag that starts on the sticker moves it, anything else turns the view
    state.live.freeze();
    const hit = state.live.hit(ray.ray);
    if (hit?.target === state.open) { moveSticky = { id: e.pointerId, moved: false }; viewer.controls.enabled = false; }
    return;
  }
  const hit = props.pick(ray);
  if (!hit) return;
  const holder = props.holder(hit.id), at = holder.getWorldPosition(new THREE.Vector3()), plane = new THREE.Plane().setFromNormalAndCoplanarPoint(viewer.camera.getWorldDirection(new THREE.Vector3()), hit.point);
  moveObject = { id: hit.id, plane, offset: at.sub(hit.point), moved: false };
  viewer.controls.enabled = false;
}, true);
view.addEventListener('pointermove', e => {
  ring(e);
  if (taker) return taker.move?.(app, e, viewer.ray(e.clientX, e.clientY));
  if (stroke) {
    if (stroke.id !== e.pointerId) return;
    const hit = state.live.hit(viewer.ray(e.clientX, e.clientY).ray);
    if (hit && baseOf(hit.target) === stroke.base) paintAt(hit); else stroke.last = null;
    return;
  }
  if (moveSticky?.id === e.pointerId) {
    if (!moveSticky.moved && Math.hypot(e.clientX - down.x, e.clientY - down.y) < 5) return;
    const hit = state.live.hit(viewer.ray(e.clientX, e.clientY).ray), pick = openPick('sticker');
    if (!hit || !pick) return;
    if (!moveSticky.moved) { moveSticky.moved = true; moveSticky.playing = state.playing; setPlaying(false); }
    moveSticker(pick, hit); sync();
    return;
  }
  if (!moveObject || !moveObject.moved && Math.hypot(e.clientX - down.x, e.clientY - down.y) < 5) return;
  moveObject.moved = true;
  const to = viewer.ray(e.clientX, e.clientY).ray.intersectPlane(moveObject.plane, new THREE.Vector3());
  if (!to) return;
  if (state.openObject !== moveObject.id) { state.openObject = moveObject.id; if (state.tab !== 'objects') setTab('objects'); }
  const holder = props.holder(moveObject.id);
  holder.position.copy(holder.parent.worldToLocal(to.add(moveObject.offset)));
  readHolder(moveObject.id);
});
const lift = e => {
  touches.delete(e.pointerId);
  if (taker) { const f = taker; taker = null; viewer.controls.enabled = true; f.up?.(app, e, viewer.ray(e.clientX, e.clientY)); return; }
  if (stroke && stroke.id === e.pointerId) { const s = stroke; stroke = null; state.live.unmark(s.mark); setPlaying(s.playing); viewer.controls.enabled = true; endPaint(s.mask, s.mine, s.hit, s.base); return; }
  if (moveSticky?.id === e.pointerId) { const { moved, playing } = moveSticky; moveSticky = null; viewer.controls.enabled = true; if (moved) { setPlaying(playing); commit(); return; } }
  const tapped = down && Math.hypot(e.clientX - down.x, e.clientY - down.y) < 6 && !touches.size && e.type === 'pointerup' && !e.button;
  if (moveObject) {
    const { id, moved } = moveObject;
    moveObject = null; viewer.controls.enabled = true;
    if (moved) { redraw.objects(); commit(); } else if (tapped) { state.openObject = id; setTab('objects'); redraw.objects(); }
    return;
  }
  if (!tapped || !state.avatar || viewer.handles.dragging) return;
  viewer.controls.enabled = true;
  const waits = f => f.waiting?.() ? 0 : 1; // whoever asked for a spot comes first
  if (features.toSorted((a, b) => waits(a) - waits(b)).some(f => f.tap?.(app, e, viewer.ray(e.clientX, e.clientY)))) return;
  if (state.tab === 'objects') { if (state.openObject && viewer.handles.axis === null) { state.openObject = null; redraw.objects(); } return; }
  if (state.tab !== 'look') return;
  state.live.freeze();
  const hit = state.live.hit(viewer.ray(e.clientX, e.clientY).ray);
  if (!hit) return;
  if (state.tool.kind === 'part') tapPart(hit);
  if (state.tool.kind === 'piece') tapPiece(hit);
  if (state.tool.kind === 'sticker') {
    const known = pickOf(hit.target)?.kind === 'sticker' && hit.target !== state.open;
    if (known) tapPart(hit); else if (openPick('sticker')) act(() => moveSticker(openPick('sticker'), hit)); else say('Add a picture first, or tap a sticker to change it.');
  }
  if (state.tool.kind === 'colour') startPaint(e, hit);
};
view.addEventListener('pointerup', lift); view.addEventListener('pointercancel', lift);
function ring(e) { // shows how big the brush is
  const on = painting() && state.tool.kind === 'brush' && state.avatar && e.pointerType !== 'touch', r = $('ring');
  r.hidden = !on;
  if (!on) return;
  const box = $('stage').getBoundingClientRect(), far = viewer.camera.position.distanceTo(stroke?.last ?? viewer.controls.target), size = state.tool.size * unit() / far / Math.tan(viewer.camera.fov * Math.PI / 360) * box.height / 2;
  Object.assign(r.style, { width: `${size}px`, height: `${size}px`, left: `${e.clientX - box.left - size / 2}px`, top: `${e.clientY - box.top - size / 2}px` });
}
view.addEventListener('pointerleave', () => { $('ring').hidden = true; });

/* ---------- objects ---------- */
const BONES = { head: 'Head', neck: 'Neck', upperChest: 'Chest and back', chest: 'Ribs', hips: 'Hips', leftShoulder: 'Left shoulder', rightShoulder: 'Right shoulder',
  leftHand: 'Left hand', rightHand: 'Right hand', leftLowerArm: 'Left forearm', rightLowerArm: 'Right forearm', leftLowerLeg: 'Left shin', rightLowerLeg: 'Right shin', leftFoot: 'Left foot', rightFoot: 'Right foot', root: 'Ground below you' };
const GRIPS = { translate: 'Move', rotate: 'Turn', scale: 'Size' };
const objectOf = id => state.doc.objects.find(o => o.id === id);

$('objectFile').onchange = e => { addObject(e.target.files[0]); e.target.value = ''; };
async function addObject(file, change) { // `change` can set the new object up
  const { doc, files, models, avatar } = state;
  if (!file) return;
  if (!avatar || avatar.world) return say('Open an avatar first.');
  if (!/\.glb$/i.test(file.name)) return say('Choose a file that ends in .glb.');
  if (doc.objects.length >= 8) return say('8 objects is the most this editor adds.');
  say(`Adding ${file.name}…`);
  try {
    const model = await loadModel(await file.arrayBuffer()), id = newId('o');
    const wings = /wing|fl(ue|ü)gel/i.test(file.name);
    files.set(id, file); models.set(id, model);
    doc.objects.push({ id, file: id, name: file.name.replace(/\.glb$/i, ''), bone: ['upperChest', 'chest', 'hips'].find(b => avatar.bones[b] !== undefined), x: 0, y: 0, z: -0.25, q: [0, 0, 0, 1], size: model.size,
      own: !!model.own, motion: model.own ? 'still' : wings ? 'flap' : 'float', amount: wings ? 0.5 : 0.3, seconds: wings ? 1.5 : 4, wings: 'one', axis: 'y', tris: 0 });
    state.openObject = id;
    setTab('objects'); setCam('back'); change?.(doc.objects.at(-1));
    act(() => {}, redraw.objects); say('');
  } catch (e) {
    console.error(e);
    say(`Could not add ${file.name}. ${e.message}`);
  }
}
// Only one feature has something selected at a time.
function only(id) { for (const f of features) if (f.id !== id) f.release?.(app); }
let holding = null; // the feature whose thing the handles hold
// The handles hold the selected object while the Objects tab is open.
function holdObject() {
  const holder = state.tab === 'objects' && state.openObject ? props.holder(state.openObject) : null;
  holding = holder ? null : state.avatar && features.find(f => f.hold?.(app));
  const target = holder ?? (holding ? holding.hold(app) : null), can = holding ? holding.grips ?? ['translate'] : Object.keys(GRIPS);
  if (target) { if (viewer.handles.object !== target) viewer.handles.attach(target); } else viewer.handles.detach();
  if (target && !can.includes(viewer.handles.mode)) setGrip(can[0]);
  $('grips').hidden = !target || can.length < 2;
  for (const b of $('grips').querySelectorAll('[data-grip]')) b.hidden = !can.includes(b.dataset.grip);
}
function setGrip(mode) {
  viewer.handles.setMode(mode);
  for (const b of $('grips').querySelectorAll('[data-grip]')) b.setAttribute('aria-pressed', b.dataset.grip === mode);
}
for (const [mode, text] of Object.entries(GRIPS)) { const b = button(text, () => setGrip(mode), ''); b.dataset.grip = mode; $('grips').append(b); }
$('grips').append(button('Zoom to it', () => viewer.focus(viewer.handles.object), ''));
setGrip('translate');
viewer.handles.addEventListener('objectChange', () => holding ? holding.moved?.(app, viewer.handles.object) : readHolder(state.openObject));
viewer.handles.addEventListener('mouseUp', () => { if (holding) pages[state.tab](); else pages.objects(); commit(); });
let sizeAt = 1;
viewer.handles.addEventListener('mouseDown', () => { sizeAt = objectOf(state.openObject)?.size ?? 1; });
function readHolder(id) {
  const o = objectOf(id), holder = props.holder(id), { avatar } = state;
  if (!o || !holder) return;
  if (viewer.handles.dragging && viewer.handles.mode === 'scale') { // any size handle makes the whole object bigger or smaller
    const rest = viewer.handles._scaleStart, ratios = ['x', 'y', 'z'].map(k => Math.abs(holder.scale[k] / rest[k])), k = ratios.reduce((a, b) => Math.abs(Math.log(b || 1e-3)) > Math.abs(Math.log(a || 1e-3)) ? b : a);
    o.size = Math.min(3, Math.max(0.01, sizeAt * k));
  } else Object.assign(o, readPlacement(avatar.json, avatar.worlds, avatar.bones, o.bone, holder.position, holder.quaternion));
  props.sync(avatar, state.doc.objects, state.models);
}
function changeBone(o, bone) { // stays where it is, but follows another bone
  const { avatar } = state, holder = props.holder(o.id), world = holder.matrixWorld.clone(), p = new THREE.Vector3(), q = new THREE.Quaternion();
  avatar.nodes[avatar.bones[bone]].matrixWorld.clone().invert().multiply(world).decompose(p, q, new THREE.Vector3());
  Object.assign(o, { bone }, readPlacement(avatar.json, avatar.worlds, avatar.bones, bone, p, q));
}
function copyObject(o) {
  if (state.doc.objects.length >= 8) return say('8 objects is the most this editor adds.');
  const id = newId('o');
  state.models.set(id, state.models.get(o.id));
  act(() => { state.doc.objects.push({ ...structuredClone(o), id, x: o.x + 0.1 }); state.openObject = id; }, redraw.objects);
}
const removeObject = o => act(() => { state.doc.objects.splice(state.doc.objects.indexOf(o), 1); state.openObject = null; }, redraw.objects);

function drawObjects() {
  const { doc, models } = state;
  $('tab-objects').replaceChildren(el('h2', { textContent: 'Objects' }), el('p', { className: 'hint', textContent: 'Add a sword, wings, a pet or anything else saved as .glb. Drag it on the avatar, or use the coloured handles.' }),
    button('Add an object', () => state.avatar ? $('objectFile').click() : say('Open an avatar first.')),
    ...doc.objects.map(o => {
      const on = state.openObject === o.id, head = el('button', { onclick: () => { state.openObject = on ? null : o.id; redraw.objects(); } }, el('b', { textContent: o.name }), el('em', { textContent: MOTIONS[o.motion] }));
      head.setAttribute('aria-expanded', on);
      const box = el('div', { className: `part${on ? ' open' : ''}` }, head);
      if (on) box.append(objectEditor(o, models.get(o.id)));
      return box;
    }));
  holdObject();
}
function objectEditor(o, model) {
  const box = el('div', { className: 'edit' }), angles = new THREE.Euler().setFromQuaternion(new THREE.Quaternion(...o.q), 'YXZ'), deg = v => `${v}°`;
  const turn = axis => v => { angles[axis] = v * Math.PI / 180; o.q = new THREE.Quaternion().setFromEuler(angles).toArray(); }, angle = axis => Math.round(angles[axis] * 180 / Math.PI);
  box.append(choose('Attach to', o.bone, Object.entries(BONES).filter(([b]) => state.avatar.bones[b] !== undefined), v => changeBone(o, v)));
  if (model.own) box.append(toggle('Play its own animation', o.own && o.wings === 'one', v => { o.own = v; if (v) o.wings = 'one'; queueMicrotask(redraw.objects); }));
  box.append(el('p', { className: 'small', textContent: model.own ? 'Extra movement' : 'Movement' }), ...motionControls(o, redraw.objects));
  if (o.motion === 'flap') box.append(choose('This file is', o.wings, [['one', 'One wing'], ['pair', 'One wing, add its mirror image'], ['split', 'Both wings together']], v => { o.wings = v; }));
  else if (o.wings !== 'one') box.append(toggle('Left and right pair', o.wings === 'pair', v => { o.wings = v ? 'pair' : 'one'; }));
  else box.append(toggle('Add a mirrored copy on the other side', false, () => { o.wings = 'pair'; }));
  box.append(group('Exact position', slider('Size', o.size, [0.03, 2.5, 0.01], cm, v => { o.size = v; }), slider('Up and down', o.y, [-1.5, o.bone === 'root' ? 2.5 : 1.5, 0.01], cm, v => { o.y = v; }), slider('Forward and back', o.z, [-1, 1, 0.01], cm, v => { o.z = v; }),
    slider('Side to side', o.x, [-1, 1, 0.01], cm, v => { o.x = v; }), slider('Turn', angle('y'), [-180, 180, 1], deg, turn('y')), slider('Tilt', angle('x'), [-90, 90, 1], deg, turn('x')), slider('Roll', angle('z'), [-180, 180, 1], deg, turn('z'))));
  if (model.triangles > 200) {
    const s = slider('Triangles', o.tris ? Math.round(o.tris / model.triangles * 100) : 100, [2, 100, 1], v => whole(model.triangles * v / 100), () => {});
    const input = s.querySelector('input'), keep = input.oninput;
    input.oninput = e => { e.stopPropagation(); keep(); }; // heavy, so only when the finger lifts
    input.onchange = async e => { e.stopPropagation(); say('Making it lighter…'); await breath(); act(() => { o.tris = +input.value < 100 ? Math.round(model.triangles * input.value / 100) : 0; }); await sync(); say(''); };
    box.append(s);
  }
  box.append(el('div', { className: 'two' }, button('Copy', () => copyObject(o)), button('Remove', () => removeObject(o), 'quiet wide')));
  return box;
}

/* ---------- extras: particles and hair ---------- */
function drawExtras() {
  const { doc, avatar } = state, box = $('tab-extras');
  box.replaceChildren(el('h2', { textContent: 'Extras' }));
  if (!avatar) return box.append(el('p', { className: 'hint', textContent: 'Open an avatar first.' }));
  box.append(el('p', { className: 'small', textContent: avatar.world ? 'Around the object' : 'Around the avatar' }));
  const others = s => doc.swarms.reduce((n, x) => n + (x === s ? 0 : x.count), 0);
  for (const [kind, info] of Object.entries(SWARMS)) {
    const s = doc.swarms.find(x => x.kind === kind), card = el('div', { className: 'card' });
    card.append(toggle(info.label, !!s, on => {
      if (!on) doc.swarms.splice(doc.swarms.indexOf(s), 1);
      else { const fresh = newSwarm(kind), room = MOST - others(); if (room < 2) { say(`${MOST} particles is the most. Lower another number first.`); return queueMicrotask(redraw.extras); } fresh.count = Math.min(fresh.count, room); fresh.size *= unit(); fresh.spread *= unit(); doc.swarms.push(fresh); setCam('front'); }
      redraw.extras();
    }, true));
    if (s) card.append(slider('How many', s.count, [1, Math.max(1, Math.min(20, MOST - others(s))), 1], v => v, v => { s.count = v; }), slider('Size', s.size, [0.01, 0.4, 0.002].map(v => v * unit()), length, v => { s.size = v; }), slider('Distance', s.spread, [0.3, 1.5, 0.05].map(v => v * unit()), length, v => { s.spread = v; }),
      slider('One round takes', s.seconds, [2, 24, 1], secs, v => { s.seconds = v; }), slider('Glow', s.glow, [0, 1, 0.05], percent, v => { s.glow = v; }), colour('Colour', s.colour, v => { s.colour = v; }));
    box.append(card);
  }
  if (avatar.world) return;
  box.append(el('p', { className: 'small', textContent: 'Hair' }));
  const n = hairOf(avatar).list.length, h = doc.hair;
  if (!n) return box.append(el('p', { className: 'hint', textContent: 'The hair of this avatar has no moving bones.' }));
  box.append(el('div', { className: 'card' }, slider('Softer hair', h.soft, [0, 1, 0.05], percent, v => { h.soft = v; }), toggle('Keep long hair out of the back', h.keepOut, v => { h.keepOut = v; }), toggle('Hair flies behind when running', h.free, v => { h.free = v; }),
    button('Shake it', () => { state.shake = performance.now(); state.move = 'shake'; setCam('back'); })));
}

/* ---------- music ---------- */
const AUDIO = { mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', flac: 'audio/flac' };
const player = el('audio', { controls: true, loop: true });
$('musicFile').onchange = e => { addMusic(e.target.files[0]); e.target.value = ''; };
async function addMusic(file) {
  if (!file) return;
  if (!AUDIO[file.name.split('.').pop().toLowerCase()]) return say('Choose an .mp3, .wav, .ogg or .flac song.');
  if (!state.avatar) return say('Open an avatar first.');
  const id = `song${Date.now()}`;
  state.files.set(id, file); say('');
  const again = state.doc.music?.follow;
  act(() => { state.doc.music = { volume: 0.1, range: 5, ...state.doc.music, follow: false, file: id, name: file.name }; }, redraw.music);
  loadSong();
  if (state.wantBeat) { const change = state.wantBeat, kind = state.wantKind; state.wantBeat = null; if (await follow(true, true)) change(x => { x.beat = kind; }); return; }
  setTab('music');
  if (again) await follow(true);
}
const follows = () => !!(state.doc.music?.follow && state.files.has(state.doc.music.file));
// The loop becomes exactly as long as the song, so that lights and movement stay in step with it.
// `quiet`: the caller makes the undo step. Answers whether it worked.
async function follow(on, quiet) {
  const { doc, files } = state;
  if (!doc.music || !!doc.music.follow === on) return !!doc.music;
  if (on) {
    say('Listening to the song…'); await breath();
    try {
      const song = await listen(files.get(doc.music.file));
      if (song.seconds > 420) { say('The song is longer than 7 minutes. Cut a shorter part for this.'); return false; }
      doc.music.follow = true; doc.loop = song.seconds;
    } catch (e) { console.error(e); say('This browser cannot read the song. Try an .mp3 file.'); return false; }
  } else { doc.music.follow = false; usualLoop(); }
  state.time = 0;
  doc.events = schedule(doc.face, doc.loop, doc.seed); state.openEvent = null;
  say('');
  if (quiet) drawAll(); else act(() => {}, drawAll);
  return true;
}
function wave(song, kind, color) { // the strength of the music, as a small curve
  const c = el('canvas', { width: 600, height: 28 }), g = c.getContext('2d');
  g.fillStyle = color.startsWith('#') ? color : '#9aa6b0';
  for (let x = 0; x < 600; x++) { let v = 0; for (let k = 0; k < 4; k++) v = Math.max(v, song.at(kind, (x + k / 4) / 600 * song.seconds)); g.fillRect(x, 28 - v * 28, 1, v * 28); }
  return c;
}
function loadSong() {
  const { music } = state.doc, file = music && state.files.get(music.file);
  if (player.file === file) return;
  URL.revokeObjectURL(player.src); player.file = file; player.pause();
  if (file) player.src = URL.createObjectURL(file); else player.removeAttribute('src');
}
function drawMusic() {
  const { music } = state.doc, box = $('tab-music');
  box.replaceChildren(el('h2', { textContent: 'Music' }));
  if (state.avatar?.json.extensions?.KHR_audio_emitter?.emitters?.length) box.append(el('p', { className: 'hint', textContent: 'This avatar already has sound inside. A new song replaces it.' }));
  box.append(button(music ? 'Choose another song' : 'Add a song', () => $('musicFile').click()));
  if (!music) return;
  const ring = el('div', { className: 'reach' }), show = () => {
    const full = Math.min(1, music.range / 2);
    player.volume = music.volume;
    ring.innerHTML = `<svg viewBox="0 0 300 130" aria-hidden="true"><circle cx="150" cy="60" r="56"/><circle cx="150" cy="60" r="${Math.max(7, 56 * full / music.range)}"/><circle class="dot" cx="150" cy="60" r="5"/><text x="150" y="129">Full volume up to ${full} m, silent from ${music.range} m</text></svg>`;
  };
  box.append(el('p', { className: 'name' }, el('b', { textContent: music.name })), player, slider('Volume', music.volume, [0.01, 1, 0.01], percent, v => { music.volume = v; show(); }), slider('Heard up to', music.range, [2, 50, 1], v => `${v} m`, v => { music.range = v; show(); }), ring,
    toggle('Let things follow this song', !!music.follow, v => { follow(v); }), el('p', { className: 'hint', textContent: music.follow ? 'Choose "Beat" or "Whole song" under Pulse over time in the Look tab, or under Movement. The loop is now as long as the song, so long songs make bigger files.' : 'Glow, colours and movement can then pulse with the music. The loop becomes as long as the song.' }),
    button('Remove the song', () => { act(() => { const was = state.doc.music.follow; state.doc.music = null; if (was) { usualLoop(); state.doc.events = schedule(state.doc.face, state.doc.loop, state.doc.seed); state.time = 0; } }, drawAll); loadSong(); }, 'quiet wide remove'));
  show();
}

/* ---------- check, triangles, bug report ---------- */
const FORM = 'https://form.jotform.com/263554353138055';
const ICONS = { good: 'M5 13l5 5 9-11', warn: 'M12 5v9M12 18v1', bad: 'M6 6l12 12M18 6L6 18' };
function checkRow(c) {
  if (c.title) return el('p', { className: 'small', textContent: c.title });
  const row = el('div', { className: `check ${c.state}` });
  row.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"><path d="${ICONS[c.state]}"/></svg>`;
  row.append(el('b', { textContent: c.name }), el('span', { textContent: c.value }), el('p', { textContent: c.note }));
  if (c.fix) row.append(fixButton(app, c.fix));
  return row;
}
const avatarPrims = () => state.avatar.entries.map(({ m, p }) => { const data = primData(state.avatar, m, p); return { m, p, data, index: data.index }; });
async function shrinkAvatar(goal) {
  const { avatar } = state;
  avatar.shrunk = goal;
  if (!goal) { avatar.shorter = null; return; }
  const list = avatarPrims();
  let index;
  try { index = await shrink(list, goal, 0.007); } catch (e) { avatar.shorter = null; setTimeout(() => say(e.message)); return; }
  avatar.shorter = new Map(list.map((x, i) => [`${x.m}/${x.p}`, index[i]]));
  avatar.shorter.stamp = `,${goal}`;
}
function drawChecks() {
  const { avatar, doc, files, models } = state, box = $('tab-check');
  box.replaceChildren(el('h2', { textContent: 'Ready for MEs?' }));
  if (avatar) {
    const own = triangles(avatarPrims()), now = avatar.shorter ? [...avatar.shorter.values()].reduce((n, i) => n + i.length / 3, 0) : own;
    const extra = doc.objects.reduce((n, o) => n + objectTriangles(o, models.get(o.id)) * (o.wings === 'pair' ? 2 : 1), 0) + state.props.swarms.reduce((n, { s, mesh }) => n + s.count * mesh.geometry.index.count / 3, 0);
    const size = avatar.size + (files.get(doc.music?.file)?.size ?? 0) + doc.objects.reduce((n, o) => n + files.get(o.file).size, 0) + [...new Set(doc.sounds?.list.map(s => s.file))].reduce((n, f) => n + (files.get(f)?.size ?? 0), 0), joints = doc.objects.reduce((n, o) => n + (o.wings === 'one' ? 1 : 2) + (playsOwn(o, models.get(o.id)) ? models.get(o.id).own.joints.size : 0), 0) + doc.swarms.reduce((n, s) => n + s.count, 0) + doc.picks.filter(k => k.kind === 'piece' && k.motion !== 'still').length;
    avatar.moreBones = joints;
    box.append(...checkAvatar({ ...avatar, doc, size, joints, jointsLeft: countBones(app)?.now, triangles: now + extra }).map(checkRow));
    const s = slider(avatar.world ? 'Triangles of the object' : 'Triangles of the avatar', Math.round((doc.shrink || own) / own * 100), [5, 100, 1], v => whole(own * v / 100), () => {}), input = s.querySelector('input'), keep = input.oninput;
    input.oninput = e => { e.stopPropagation(); keep(); };
    input.onchange = async e => { e.stopPropagation(); say('Making it lighter…'); await breath(); doc.shrink = +input.value < 100 ? Math.round(own * input.value / 100) : 0; await sync(); commit(); redraw.check(); say(''); };
    box.append(el('p', { className: 'small', textContent: 'Fewer triangles' }), el('div', { className: 'card', id: 'fewerCard' }, s, el('p', { className: 'hint', textContent: now < own ? `${whole(own)} became ${whole(now)}. The moving face and the edges between parts keep their shape.` : 'Flat areas lose triangles first. The moving face and the edges between parts keep their shape.' }),
      ...(now > doc.shrink * 1.05 && doc.shrink ? [el('p', { className: 'hint', textContent: 'This is as far as it goes without breaking the shape.' })] : [])));
  } else box.append(el('p', { className: 'hint', textContent: 'Open an avatar to check it.' }));
  box.append(el('p', { className: 'small', textContent: 'Other tools' }), button('Shrink a separate GLB', () => $('light').showModal()), button('Report a bug or idea', report));
}
function report() {
  const { avatar, doc } = state, facts = [`Editor ${VERSION}`, navigator.userAgent, `${innerWidth}×${innerHeight}`, avatar ? `${avatar.world ? 'GLB' : `VRM ${avatar.old ? '0.x' : '1.0'}`}, ${whole(triangles(avatarPrims()))} triangles, ${doc.picks.length} selections, ${doc.objects.length} objects` : 'No avatar open', ...lastErrors];
  window.open(`${FORM}?q5_textarea3=${encodeURIComponent(facts.join('\n').slice(0, 1500))}`, '_blank', 'noopener');
}
const lastErrors = [];
addEventListener('error', e => lastErrors.push(e.message)); addEventListener('unhandledrejection', e => lastErrors.push(String(e.reason?.message ?? e.reason)));
$('bug').onclick = report;

/* ---------- export ---------- */
async function build() {
  await sync();
  const { avatar, live, doc, files, models, tall } = state, { face } = doc, song = doc.music && files.get(doc.music.file);
  const blob = await exportAvatar({ app, avatar, live, beat: live.beat, doc, files, models, tall, music: song && { ...doc.music, bytes: new Uint8Array(await song.arrayBuffer()), mime: AUDIO[song.name.split('.').pop().toLowerCase()] },
    shapes: { blink: avatar.roles.blink?.name, wink: face.wink.shape, smile: face.smile.shape, sad: face.sad.shape, angry: face.angry.shape, surprised: face.surprised.shape, glanceL: 'Look_L', glanceR: 'Look_R' } });
  return finishFile(app, blob);
}
let finished = null;
$('exportBtn').onclick = async () => {
  $('exportBtn').disabled = true;
  say('Building your file…');
  await breath();
  try {
    finished = await build();
    const { json, bin } = readGlb(await finished.arrayBuffer());
    const checks = checkAvatar({ ...state.avatar, json, bin, size: finished.size }, true), bad = checks.some(c => c.state === 'bad');
    $('doneTitle').textContent = bad ? 'MEs will not take this one yet' : 'Ready for MEs';
    $('doneChecks').replaceChildren(...checks.map(checkRow));
    $('done').showModal();
    say('');
  } catch (e) {
    console.error(e); lastErrors.push(`Export: ${e.message}`);
    say(`Could not export. ${e.message}`);
  }
  $('exportBtn').disabled = false;
};
$('closeDone').onclick = () => $('done').close();
$('save').onclick = async () => {
  try { await saveFile(state.avatar.name.replace(/(\.\w+)$/, state.avatar.world ? '_edited$1' : '_animated$1'), finished); } catch (e) { console.error(e); say(`Not saved. ${e.message ?? e.code}`); }
  $('done').close();
};

/* ---------- keys ---------- */
addEventListener('keydown', e => {
  if (e.target.matches('input:not([type=range]):not([type=checkbox]),select') || document.querySelector('dialog[open]')) return;
  const key = e.key.toLowerCase(), held = e.ctrlKey || e.metaKey, o = state.tab === 'objects' && objectOf(state.openObject);
  const does = held ? { z: () => e.shiftKey ? redo() : undo(), y: redo, d: o && (() => copyObject(o)) }[key]
    : { ' ': playOrStop, g: () => setGrip('translate'), r: () => setGrip('rotate'), s: () => setGrip('scale'), delete: o && (() => removeObject(o)), backspace: o && (() => removeObject(o)), f: o ? () => viewer.focus(props.holder(o.id)) : () => setCam('front'), 1: () => setCam('front'), 3: () => setCam('left'), 7: () => setCam('top'),
      '[': () => { state.tool.size = Math.max(0.005, state.tool.size - 0.005); redraw.look(); }, ']': () => { state.tool.size = Math.min(0.12, state.tool.size + 0.005); redraw.look(); } }[key];
  if (!does || key === ' ' && e.target.matches('button')) return;
  e.preventDefault(); does();
});

/* ---------- every frame ---------- */
function frame(delta) {
  const { avatar: a, doc, live } = state, { loop } = doc;
  if (state.clock) state.time = state.clock() % loop; // while filming
  else if (follows() && !player.paused && state.playing) { // the song leads
    if (state.scrubbed) { player.currentTime = Math.min(state.time, player.duration - 0.05); state.scrubbed = false; } else state.time = Math.min(player.currentTime, loop - 0.001);
  } else if (state.playing) state.time = (state.time + delta) % loop;
  const t = state.time;
  if (a) {
    const w = faceAt(t, doc.events, doc.face), values = new Map();
    const add = (shape, v) => { if (shape) values.set(shape, Math.min(1, (values.get(shape) ?? 0) + v)); };
    add(a.roles.blink, w.blink);
    for (const k of ['wink', 'smile', 'sad', 'angry', 'surprised']) add(a.shapes.get(doc.face[k].shape), w[k]);
    add(a.glances?.L, w.glanceL); add(a.glances?.R, w.glanceR);
    for (const s of a.used ?? []) if (!values.has(s)) values.set(s, 0); // shapes used a moment ago
    a.used = new Set(values.keys());
    for (const [s, v] of values) if (s.expression) s.set(v);
    const own = a.clipLength && t * roundsIn(loop, a.clipLength) / loop * a.clipLength % a.clipLength; // the file's own animation, fitted into the loop
    a.mixer?.setTime(own);
    if (a.oldFace) {
      if (!doc.events.length) a.oldFace.setTime(own);
      else if (a.oldFacePlayed) a.vrm.scene.traverse(o => { if (o.morphTargetInfluences) o.morphTargetInfluences.fill(0); });
      a.oldFacePlayed = !doc.events.length;
    }
    if (state.shake) moveBody(app, delta); // to see how hair and clothes move
    a.wall?.colliders[0].updateWorldMatrix(true, false);
    a.vrm.update(delta);
    for (const [s, v] of values) if (!s.expression && (v || !a.quiet?.has(s))) s.set(v);
    a.quiet = new Set([...values].filter(([, v]) => !v).map(([s]) => s));
    props.animate(doc.objects, t, loop, state.tall, live.beat, state.models);
    live.animate(t, loop);
    for (const f of features) f.frame?.(app, t, delta);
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
player.onplay = () => { if (follows()) setPlaying(true); };
setupClip({ state, viewer, say, setPlaying, player });
setupHelp(setTab);
export const app = { state, viewer, props, open, frame, setTab, setCam, setGlow, addObject, addMusic, addSticker, follow, build, sync, commit, undo, redo, act, drawAll, save, say, breath, newId, setPlaying, only, hold: holdObject, draw: tab => pages[tab]?.(), running: true };
state.props = props;
window.vrmEditor = app; // handle for tests
setupShrinker(); setTab('face'); setGlow(true); drawAll(); drawProjects(); steps();
requestAnimationFrame(tick);
