// "Place sounds" in the World tab: audio files that play from a spot in or around a world object.
// doc.sounds: { list: [{ id, file, name, volume, full, silent, at }], gone: [numbers of sounds inside the opened file to leave out] }
import * as THREE from 'three';
import { button, el, percent, slider, toggle } from './ui.js';

const NAME = 'KHR_audio_emitter', MOST = 8;
const AUDIO = { mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', flac: 'audio/flac' };
const kindOf = name => AUDIO[name.split('.').pop().toLowerCase()];
const metres = v => `${+v.toFixed(1)} m`, small = text => el('p', { className: 'small', textContent: text }), hint = text => el('p', { className: 'hint', textContent: text }), below = p => { p.style.marginTop = '8px'; return p; };
let open = null, aiming = false, ears = null, shown = null; // ears: the player of "Listen from here"

const listOf = app => app.state.doc.sounds?.list ?? [];
const find = (app, id) => listOf(app).find(s => s.id === id);
const draw = app => app.draw('place');
// Linear, the way MEs plays it.
export const loudness = (s, far) => s.volume * Math.min(1, Math.max(0, 1 - (far - s.full) / Math.max(0.01, s.silent - s.full)));

/* ---------- adding ---------- */
const input = el('input', { type: 'file', id: 'placeSoundFile', hidden: true });
document.body.append(input);
async function add(app, file) {
  const { state } = app, { avatar, files } = state;
  if (!file || !avatar) return;
  if (!kindOf(file.name)) return app.say('Choose an .mp3, .wav, .ogg or .flac file.');
  if (listOf(app).length >= MOST) return app.say(`${MOST} sounds is the most this editor places.`);
  // The same file chosen twice is kept once.
  const bytes = new Uint8Array(await file.arrayBuffer());
  let name;
  for (const n of new Set(listOf(app).map(s => s.file))) { const f = files.get(n); if (f?.size === file.size && kindOf(f.name) === kindOf(file.name)) { const b = new Uint8Array(await f.arrayBuffer()); if (b.every((v, i) => v === bytes[i])) { name = n; break; } } }
  if (state.avatar !== avatar) return;
  if (!name) { name = `sound${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`; files.set(name, file); }
  app.act(() => {
    const doc = state.doc.sounds ??= { list: [], gone: [] };
    app.only('sounds'); open = freshId(app); aiming = true;
    doc.list.push({ id: open, file: name, name: file.name.replace(/\.\w+$/, '').slice(0, 40) || 'Sound', volume: 0.3, full: 2, silent: 8, at: avatar.box.getCenter(new THREE.Vector3()).toArray() });
  }, () => draw(app));
  app.say('Tap where the sound should come from. It is in the middle now.');
}
const freshId = app => `a${1 + Math.max(0, ...listOf(app).map(s => +s.id.slice(1)))}`;

/* ---------- the panel ---------- */
// Sounds that the opened file brought along: [{ n, name, range }]
const oldSounds = avatar => {
  const x = avatar.json.extensions?.[NAME];
  return (x?.emitters ?? []).map((e, n) => {
    const p = e.positional, first = x.sources?.[e.sources?.[0]], name = e.name || first?.name || x.audio?.[first?.audio]?.name || `Sound ${n + 1}`;
    return { n, name, range: p ? p.distanceModel === 'linear' ? `Full volume up to ${metres(p.refDistance ?? 1)}, silent from ${metres(p.maxDistance ?? 10000)}` : p.maxDistance < 1e4 ? `Gets quieter from ${metres(p.refDistance ?? 1)}, up to ${metres(p.maxDistance)}` : `Gets quieter from ${metres(p.refDistance ?? 1)}` : 'Heard everywhere' };
  });
};
function drawPanel(app, box) {
  const { state } = app, { avatar, doc } = state;
  if (!avatar.world) return;
  const list = listOf(app), old = oldSounds(avatar), song = doc.music && state.files.has(doc.music.file);
  box.append(small('Sounds at a spot'), hint('Water at a fountain, a crackle at the fire. Each sound has its own spot and gets quieter as you walk away.'),
    button('Add a sound', () => { if (list.length >= MOST) return app.say(`${MOST} sounds is the most this editor places.`); input.onchange = () => { const f = input.files[0]; input.value = ''; add(app, f); }; input.click(); }));
  for (const s of list) {
    const on = open === s.id, head = el('button', { onclick: () => { app.only('sounds'); open = on ? null : s.id; aiming = false; app.say(''); draw(app); app.hold(); show(app); } }, el('span', { className: 'mark all' }), el('b', { textContent: s.name }), el('em', { textContent: percent(s.volume) }));
    head.setAttribute('aria-expanded', on);
    const card = el('div', { className: `part${on ? ' open' : ''}` }, head);
    card.dataset.sound = s.id;
    head.firstChild.style.cssText = 'display:grid;place-items:center'; head.firstChild.innerHTML = '<svg viewBox="0 0 24 24" width="22" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9v6h4l6 5V4L8 9zM18 8c2 2 2 6 0 8"/></svg>';
    if (on) card.append(editor(app, s, head));
    box.append(card);
  }
  if (list.length) box.append(button(ears ? 'Stop listening' : 'Listen from here', () => ears ? stop(app) : listen(app)), below(hint(ears ? 'Move the camera. You hear every sound as loud as it is at that place.' : 'Plays all placed sounds as loud as they are where the camera stands.')));
  if (old.length) {
    box.append(small('Sounds already in this file'));
    if (song) box.append(hint('Your song from the Music tab replaces them.'));
    else for (const x of old) {
      const gone = doc.sounds?.gone ?? [];
      box.append(el('div', { className: 'card' }, toggle(x.name, !gone.includes(x.n), v => { const d = state.doc.sounds ??= { list: [], gone: [] }; d.gone = v ? (d.gone ?? []).filter(n => n !== x.n) : [...d.gone ?? [], x.n]; }), hint(x.range)));
    }
  }
}
function editor(app, s, head) {
  const { unit, box: b } = app.state.avatar, area = el('div', { className: 'edit' }), top = Math.max(60, Math.ceil(unit * 4 / 10) * 10);
  const full = slider('Full volume up to', s.full, [0.5, top / 2, 0.5], metres, v => { s.full = v; if (s.silent < v + 0.5) follow(silent, s.silent = v + 0.5); });
  const silent = slider('Silent from', s.silent, [1, top, 0.5], metres, v => { s.silent = v; if (s.full > v - 0.5) follow(full, s.full = v - 0.5); });
  const follow = (label, v) => { label.querySelector('input').value = v; label.querySelector('output').textContent = metres(v); };
  area.append(el('label', { className: 'row' }, 'Name', el('input', { value: s.name, maxLength: 40, oninput: e => { s.name = e.target.value; head.querySelector('b').textContent = s.name; } })),
    slider('Volume', s.volume, [0.01, 1, 0.01], percent, v => { s.volume = v; if (!ears) head.querySelector('em').textContent = percent(v); }), full, silent,
    button(aiming ? 'Tap a spot in 3D now' : 'Tap a new spot', () => { app.only('sounds'); aiming = !aiming; app.say(aiming ? 'Tap where the sound should come from.' : ''); draw(app); }), below(hint('Or drag the coloured handles in 3D. The two balls show both distances.')),
    el('div', { className: 'two' }, button('Copy', () => {
      if (listOf(app).length >= MOST) return app.say(`${MOST} sounds is the most this editor places.`);
      const id = freshId(app), x = (b.max.x - b.min.x) * 0.2 || 0.5;
      app.act(() => { listOf(app).push({ ...structuredClone(s), id, at: [s.at[0] + x, s.at[1], s.at[2]] }); open = id; aiming = false; }, () => draw(app));
    }), button('Remove', () => app.act(() => { const l = listOf(app); l.splice(l.findIndex(x => x.id === s.id), 1); open = null; aiming = false; app.say(''); }, () => draw(app)), 'quiet wide remove')));
  return area;
}

/* ---------- in 3D ---------- */
let icon;
const speaker = () => {
  if (icon) return icon;
  const c = el('canvas', { width: 128, height: 128 }), g = c.getContext('2d');
  g.fillStyle = '#15181b'; g.strokeStyle = '#8fcdf5'; g.lineWidth = 6; g.beginPath(); g.arc(64, 64, 58, 0, 7); g.fill(); g.stroke();
  g.fillStyle = '#8fcdf5'; g.beginPath(); for (const [x, y] of [[30, 50], [44, 50], [66, 32], [66, 96], [44, 78], [30, 78]]) g.lineTo(x, y); g.fill();
  g.lineCap = 'round'; for (const r of [16, 30]) { g.beginPath(); g.arc(68, 64, r, -0.8, 0.8); g.stroke(); }
  icon = new THREE.CanvasTexture(c); icon.colorSpace = THREE.SRGBColorSpace;
  return icon;
};
// One see-through ball with three outlines, 1 metre in radius.
function ball(strong) {
  const g = new THREE.Group(), line = new THREE.BufferGeometry().setFromPoints(Array.from({ length: 97 }, (_, i) => new THREE.Vector3(Math.cos(i * Math.PI / 48), Math.sin(i * Math.PI / 48), 0)));
  const ink = new THREE.LineBasicMaterial({ color: '#8fcdf5', transparent: true, opacity: strong ? 0.95 : 0.5, depthWrite: false, toneMapped: false });
  g.add(new THREE.Mesh(new THREE.SphereGeometry(1, 40, 24), new THREE.MeshBasicMaterial({ color: '#8fcdf5', transparent: true, opacity: strong ? 0.12 : 0.05, depthWrite: false, toneMapped: false })));
  for (const turn of [[0, 0, 0], [Math.PI / 2, 0, 0], [0, Math.PI / 2, 0]]) { const l = new THREE.Line(line, ink); l.rotation.set(...turn); g.add(l); }
  g.children.forEach(m => { m.frustumCulled = false; m.renderOrder = 40; });
  return g;
}
function show(app) {
  const { state, viewer } = app, list = state.avatar?.world ? listOf(app) : [];
  if (open && !find(app, open)) { open = null; aiming = false; }
  if (!shown && !list.length) return;
  shown ??= { all: new THREE.Group(), marks: new Map(), balls: [ball(true), ball(false)] };
  if (shown.all.parent !== viewer.scene) { viewer.scene.add(shown.all); shown.all.add(...shown.balls); }
  for (const [id, m] of shown.marks) if (!list.some(s => s.id === id)) { m.removeFromParent(); m.children[0].material.dispose(); shown.marks.delete(id); }
  for (const s of list) {
    let m = shown.marks.get(s.id);
    if (!m) { m = new THREE.Group(); const face = new THREE.Sprite(new THREE.SpriteMaterial({ map: speaker(), depthTest: false, transparent: true, toneMapped: false, sizeAttenuation: false })); face.renderOrder = 55; m.add(face); shown.marks.set(s.id, m); shown.all.add(m); }
    m.position.fromArray(s.at);
    m.children[0].scale.setScalar(s.id === open ? 0.036 : 0.026);
  }
  const s = find(app, open);
  shown.balls.forEach((b, i) => { b.visible = !!s; if (s) { b.position.fromArray(s.at); b.scale.setScalar(i ? s.silent : s.full); } });
  shown.all.visible = state.tab === 'place' && !state.clock;
}

/* ---------- Listen from here ---------- */
async function listen(app) {
  try {
    const Context = window.AudioContext ?? window.webkitAudioContext;
    ears = { context: new Context(), players: new Map() };
    tune(app); draw(app);
    await ears.context.resume();
  } catch (e) { console.error(e); stop(app); app.say('This browser does not play the sounds here.'); }
}
function hush(p) { p.audio.pause(); p.source.disconnect(); p.gain.disconnect(); URL.revokeObjectURL(p.audio.src); p.audio.removeAttribute('src'); }
function stop(app, quiet) {
  if (!ears) return;
  for (const p of ears.players.values()) hush(p);
  ears.context.close().catch(() => {});
  ears = null;
  if (!quiet) draw(app);
}
// Starts and stops players so that they fit the list, and sets how loud each one is at the camera.
function tune(app) {
  const list = listOf(app), { context, players } = ears, here = app.viewer.camera.position;
  for (const [id, p] of players) if (find(app, id)?.file !== p.file) { hush(p); players.delete(id); }
  for (const s of list) {
    let p = players.get(s.id);
    if (!p) {
      const file = app.state.files.get(s.file);
      if (!file) continue;
      const audio = el('audio', { loop: true, src: URL.createObjectURL(file) }), source = context.createMediaElementSource(audio), gain = context.createGain();
      gain.gain.value = 0; source.connect(gain).connect(context.destination);
      players.set(s.id, p = { file: s.file, audio, source, gain });
      audio.play().catch(e => { console.warn(e); if (ears) app.say(`${s.name} cannot be played by this browser.`); });
    }
    p.loud = loudness(s, here.distanceTo(new THREE.Vector3(...s.at)));
    p.gain.gain.setTargetAtTime(p.loud, context.currentTime, 0.05);
    const em = document.querySelector(`[data-sound="${s.id}"] em`), text = `${percent(p.loud)} here`;
    if (em && em.textContent !== text) em.textContent = text;
  }
}

/* ---------- the file ---------- */
// Leaves out emitters that the file had, with everything only they used. The others get new numbers.
function dropOld(json, clip, gone) {
  const x = json.extensions?.[NAME];
  if (!x?.emitters || !gone.length) return;
  const map = {}, keep = (list, test) => { const at = new Map(); return [(list ?? []).filter((_, i) => test(i) && at.set(i, at.size)), at]; };
  [x.emitters, map.emitters] = keep(x.emitters, i => !gone.includes(i));
  const sources = new Set(x.emitters.flatMap(e => e.sources ?? []));
  [x.sources, map.sources] = keep(x.sources, i => sources.has(i));
  for (const e of x.emitters) if (e.sources) e.sources = e.sources.map(i => map.sources.get(i));
  const audio = new Set(x.sources.map(s => s.audio));
  [x.audio, map.audio] = keep(x.audio, i => audio.has(i));
  for (const s of x.sources) if (s.audio !== undefined) s.audio = map.audio.get(s.audio);
  for (const n of [...json.nodes, ...json.scenes ?? []]) {
    const own = n.extensions?.[NAME];
    if (!own) continue;
    if (own.emitter !== undefined) { own.emitter = map.emitters.get(own.emitter); if (own.emitter === undefined) delete own.emitter; }
    if (own.emitters) { own.emitters = own.emitters.filter(i => map.emitters.has(i)).map(i => map.emitters.get(i)); if (!own.emitters.length) delete own.emitters; }
    if (own.emitter === undefined && !own.emitters) { delete n.extensions[NAME]; if (!Object.keys(n.extensions).length) delete n.extensions; }
  }
  clip.channels = clip.channels.filter(c => { // keys for their volume
    const p = c.target.extensions?.KHR_animation_pointer, hit = p?.pointer.match(/^\/extensions\/KHR_audio_emitter\/(emitters|sources|audio)\/(\d+)(.*)$/);
    if (!hit) return true;
    const to = map[hit[1]].get(+hit[2]);
    if (to !== undefined) p.pointer = `/extensions/${NAME}/${hit[1]}/${to}${hit[3]}`;
    return to !== undefined;
  });
  if (!x.emitters.length) { delete json.extensions[NAME]; if (!Object.keys(json.extensions).length) delete json.extensions; json.extensionsUsed = json.extensionsUsed?.filter(e => e !== NAME); if (!json.extensionsUsed?.length) delete json.extensionsUsed; }
}

export const sounds = {
  id: 'sounds',
  blank: () => ({ list: [], gone: [] }),
  draw: { place: drawPanel },
  files: doc => doc.sounds?.list.map(s => s.file) ?? [],
  sync: show,
  opened(app) { if (!find(app, open)) { open = null; aiming = false; } },
  closed(app) { stop(app, true); shown?.all.removeFromParent(); },
  frame(app) {
    if (aiming && app.state.tab !== 'place') { aiming = false; app.say(''); draw(app); }
    if (shown) shown.all.visible = app.state.tab === 'place' && !app.state.clock;
    if (ears) tune(app);
  },
  hold: app => app.state.tab === 'place' && find(app, open) ? shown?.marks.get(open) ?? null : null,
  grips: ['translate'],
  waiting: () => aiming,
  release(app) { if (!open) return; open = null; if (aiming) app.say(''); aiming = false; draw(app); show(app); },
  moved(app, m) {
    const s = find(app, open);
    if (!s) return;
    s.at = m.position.toArray(); aiming = false; app.say('');
    show(app);
  },
  tap(app, e, ray) {
    const { state, viewer } = app;
    if (state.tab !== 'place' || !state.avatar.world) return false;
    if (aiming && find(app, open)) {
      state.live.freeze();
      const hit = state.live.hit(ray.ray), floor = new THREE.Plane(new THREE.Vector3(0, 1, 0), -viewer.box.min.y), to = hit?.point ?? ray.ray.intersectPlane(floor, new THREE.Vector3());
      if (!to || to.distanceTo(viewer.camera.position) > viewer.camera.far / 2) return true;
      aiming = false; app.say('');
      app.act(() => { find(app, open).at = to.toArray(); }, () => draw(app));
      return true;
    }
    const r = viewer.canvas.getBoundingClientRect(), v = new THREE.Vector3(); // on a marker?
    const near = listOf(app).map(s => { v.fromArray(s.at).project(viewer.camera); return { s, far: v.z < 1 ? Math.hypot(r.left + (v.x + 1) / 2 * r.width - e.clientX, r.top + (1 - v.y) / 2 * r.height - e.clientY) : Infinity }; }).sort((a, b) => a.far - b.far)[0];
    if (!(near?.far < 26)) return false;
    if (open !== near.s.id) { app.only('sounds'); open = near.s.id; draw(app); show(app); app.hold(); }
    return true;
  },
  // Runs after the song of the Music tab, which takes the place of old sounds. These are added next to what is there.
  async write({ g, json, clip }, app) {
    const { doc, files, avatar } = app.state, song = doc.music && files.get(doc.music.file), list = listOf(app).filter(s => files.has(s.file));
    if (!avatar.world) return;
    if (!song) dropOld(json, clip, doc.sounds?.gone ?? []);
    if (!list.length) return;
    const x = (json.extensions ??= {})[NAME] ??= {}, scene = json.scenes[json.scene ?? 0], audio = new Map();
    for (const k of ['audio', 'sources', 'emitters']) x[k] ??= [];
    for (const s of list) {
      if (!audio.has(s.file)) { const f = files.get(s.file); audio.set(s.file, x.audio.push({ bufferView: g.view(new Uint8Array(await f.arrayBuffer())), mimeType: kindOf(f.name), name: f.name }) - 1); }
      const source = x.sources.push({ audio: audio.get(s.file), gain: 1, loop: true, autoplay: true, autoPlay: true }) - 1;
      const emitter = x.emitters.push({ name: s.name, type: 'positional', gain: s.volume, sources: [source], positional: { shapeType: 'omnidirectional', distanceModel: 'linear', refDistance: s.full, maxDistance: s.silent, rolloffFactor: 1 } }) - 1;
      scene.nodes.push(json.nodes.push({ name: `Sound: ${s.name}`, translation: [...s.at], extensions: { [NAME]: { emitters: [emitter] } } }) - 1); // at the top of the scene, so that nothing scales its distances
    }
    g.uses(NAME);
  },
};
