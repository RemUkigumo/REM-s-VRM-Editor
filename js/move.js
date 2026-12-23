// "Movement" in the Look tab for world objects: any part or piece can float, spin, swing, sway, pulse or flap.
// The groups come from movers.js, the motion from loop.js. Settings of whole parts live in doc.moves.
import * as THREE from 'three';
import { MOTIONS } from './loop.js';
import { MANY_MOVING, MOST_MOVING, countMoving, isFree, isStuck, unitsOf, wholeMove, worldMovers } from './movers.js';
import { moving, primData } from './plan.js';
import { restPose } from './geometry.js';
import { chips, choose, el, percent, secs, slider } from './ui.js';

const KINDS = { still: MOTIONS.still, float: MOTIONS.float, spin: MOTIONS.spin, swing: MOTIONS.swing, sway: 'Sway', pulse: MOTIONS.pulse, flap: MOTIONS.flap };
const metres = v => v < 0.1 ? `${(v * 100).toFixed(1)} cm` : v < 1 ? `${Math.round(v * 100)} cm` : `${v.toFixed(1)} m`;
const small = text => el('p', { className: 'small', textContent: text }), hint = text => el('p', { className: 'hint', textContent: text });
let aim = null; // the part that waits for a tap on its turning point

function tell(app, text, time = 5000) { app.say(text); clearTimeout(tell.timer); tell.timer = setTimeout(() => app.say(''), time); }

// The controls, or null where the simpler ones of avatars apply. `timing` are the controls for steady or in step with the song.
export function moveControls(app, id, timing) {
  const { doc, avatar } = app.state, pick = doc.picks.find(k => k.id === id);
  if (!avatar.world || pick && !isFree(avatar, pick)) return null;
  if (!pick && isStuck(avatar, id)) return [hint('This part already bends or moves by itself inside the file. A second movement cannot be added to it.')];
  const o = pick ?? { motion: 'still', amount: 0.3, seconds: 4, each: 'all', ...doc.moves[id] };
  const draw = () => app.draw('look');
  // Every choice is tried on a copy first, because it can make too many moving parts.
  const change = edit => {
    const next = structuredClone(o);
    edit(next);
    const trial = { ...doc, picks: pick ? doc.picks.map(k => k === pick ? next : k) : doc.picks, moves: pick ? doc.moves : { ...doc.moves, [id]: next } };
    const now = countMoving(avatar, doc), then = countMoving(avatar, trial);
    if (then > MOST_MOVING && then > now) { tell(app, `That would make ${then.toLocaleString('en')} moving parts. MEs plays up to ${MOST_MOVING}. Let more of them move together.`); return draw(); }
    app.say('');
    app.act(() => {
      if (!pick) { doc.moves[id] = next; return; }
      for (const k of Object.keys(pick)) if (!(k in next)) delete pick[k];
      Object.assign(pick, next);
    }, draw);
  };
  const list = [chips(o.motion, KINDS, m => change(x => {
    x.motion = m; delete x.along; delete x.way;
    if (x.pivot !== 'spot') x.pivot = m === 'swing' ? 'top' : 'middle'; // a lamp hangs from its top
    if (m === 'float') x.far ??= +(0.06 * avatar.unit).toPrecision(2);
    if (m === 'flap' && x.seconds > 3) x.seconds = 1.5;
  }), { columns: 4 })];
  const along = pick && doc.moves[pick.part] && wholeMove(avatar, doc, pick.part);
  if (o.motion === 'still') return along ? [...list, hint('It goes along with its part, which moves. Pick a movement here to let it move on its own.')] : list;

  const units = unitsOf(avatar, doc, pick ?? { kind: 'part', part: id }), nodes = new Set(units.map(u => u.node)).size, each = o.each ?? 'node', edit = f => v => { f(v); };
  if (units.length > 1) list.push(choose('Copies', nodes < 2 && each === 'node' ? 'all' : each, [['all', 'Move together'], ...nodes > 1 ? [['node', `Each object alone (${nodes})`]] : [], ...units.length > nodes ? [['piece', `Each piece alone (${units.length.toLocaleString('en')})`]] : []], v => queueMicrotask(() => change(x => { x.each = v; }))));

  if (o.motion === 'sway') list.push(small('What stays in place'), chips(o.hang ? 'top' : 'bottom', { bottom: 'Bottom, like a plant', top: 'Top, like a lantern' }, v => change(x => { x.hang = v === 'top'; }), { columns: 2 }));
  if (/spin|swing|pulse/.test(o.motion)) list.push(small(o.motion === 'pulse' ? 'Grows from' : 'Turning point'), chips(o.pivot ?? 'middle', { middle: 'Middle', bottom: 'Bottom', top: 'Top', spot: 'Tap a spot' }, v => {
    if (v !== 'spot') { aim = null; app.say(''); return change(x => { x.pivot = v; }); }
    aim = id; tell(app, 'Tap the spot on the object, such as a hinge or the middle of a wheel.', 15000);
  }));
  const way = { x: 'Sideways', y: 'Up', z: 'Front' };
  if (o.motion === 'spin' || o.motion === 'swing') list.push(small('Turns around a line that points'), chips(o.along ?? (o.motion === 'spin' ? 'y' : 'z'), way, v => change(x => { x.along = v; }), { columns: 3 }));
  if (o.motion === 'float') list.push(small('Moves'), chips(o.along ?? 'y', { y: 'Up', x: 'Sideways', z: 'Front' }, v => change(x => { x.along = v; }), { columns: 3 }));
  if (o.motion === 'sway') list.push(small('Wind blows'), chips(o.along ?? 'x', { x: 'Sideways', z: 'Front and back' }, v => change(x => { x.along = v; }), { columns: 2 }));
  if (o.motion === 'spin') list.push(small('Direction'), chips(o.way === -1 ? 'back' : 'on', { on: 'One way', back: 'Other way' }, v => change(x => { x.way = v === 'back' ? -1 : 1; }), { columns: 2 }));
  if (o.motion === 'float' || o.motion === 'swing') list.push(small('Direction'), chips(`${o.way ?? 0}`, { 0: 'Both ways', 1: 'One side', '-1': 'Other side' }, v => change(x => { x.way = +v; }), { columns: 3 }));
  if (o.motion === 'flap') list.push(choose('Wings beat', o.axis ?? 'y', [['y', 'Open and close'], ['z', 'Up and down']], edit(v => { o.axis = v; keep(); })));

  // Sliders write straight into the document, like everywhere else.
  function keep() { if (!pick) doc.moves[id] = Object.assign(doc.moves[id] ?? {}, o); }
  if (o.motion === 'float') list.push(slider('How far', o.far ?? o.amount * 0.15, [0.005, 1, 0.005].map(v => v * avatar.unit), metres, v => { o.far = v; keep(); }));
  else if (o.motion === 'swing') list.push(slider('How far', Math.round(o.amount * 60), [2, 180, 1], v => `${v}°`, v => { o.amount = v / 60; keep(); }));
  else if (o.motion !== 'spin') list.push(slider('How much', o.amount, [0.05, 1, 0.05], percent, v => { o.amount = v; keep(); }));
  const steady = () => slider({ spin: 'One round takes', flap: 'One beat takes', sway: 'One gust takes' }[o.motion] ?? 'There and back takes', o.seconds, [0.5, 24, 0.5], secs, v => { o.seconds = v; keep(); });
  list.push(...o.motion === 'spin' ? [steady()] : timing(o, change, steady));
  const count = countMoving(avatar, doc);
  if (count >= MANY_MOVING) list.push(hint(`${count} parts move now. MEs plays up to ${MOST_MOVING}${count > MOST_MOVING ? ', so some or all of them can stand still. Let more of them move together' : ''}.`));
  return list;
}

/* ---------- the turning point, shown in 3D ---------- */
let mark = null;
function showMark(app) {
  const { state, viewer } = app, { doc, avatar, open, tab } = state, pick = doc.picks.find(k => k.id === open), o = pick ? moving(pick) && isFree(avatar, pick) && pick : open && wholeMove(avatar, doc, open);
  const on = tab === 'look' && avatar.world && o && /spin|swing|pulse/.test(o.motion);
  if (mark) mark.visible = !!on;
  if (!on) return;
  if (!mark) {
    const look = { color: '#8fcdf5', depthTest: false, transparent: true, toneMapped: false };
    mark = new THREE.Group();
    mark.add(new THREE.Mesh(new THREE.SphereGeometry(0.012, 16, 12), new THREE.MeshBasicMaterial(look)), new THREE.Mesh(new THREE.CylinderGeometry(0.003, 0.003, 1, 8), new THREE.MeshBasicMaterial({ ...look, opacity: 0.6 })));
    mark.children.forEach(m => { m.renderOrder = 60; m.frustumCulled = false; });
  }
  if (mark.parent !== viewer.scene) viewer.scene.add(mark);
  const list = worldMovers(avatar, doc, o), near = o.pivot === 'spot' && o.spot ? list.reduce((a, b) => a.at.distanceToSquared(new THREE.Vector3(...o.spot)) <= b.at.distanceToSquared(new THREE.Vector3(...o.spot)) ? a : b) : list[0], line = mark.children[1];
  if (!near) { mark.visible = false; return; }
  mark.position.copy(near.at); mark.scale.setScalar(avatar.unit);
  line.visible = o.motion !== 'pulse';
  line.scale.y = Math.max(0.12, near.box.getSize(new THREE.Vector3()).length() * 0.8 / avatar.unit);
  const along = o.along ?? (o.motion === 'spin' ? 'y' : 'z');
  line.rotation.set(along === 'z' ? Math.PI / 2 : 0, 0, along === 'x' ? Math.PI / 2 : 0);
}

export const moves = {
  id: 'moves',
  blank: () => ({}),
  opened() { aim = null; },
  closed() { aim = null; mark?.removeFromParent(); },
  sync: showMark,
  frame(app) { if (mark?.visible && (app.state.clock || app.state.tab !== 'look')) mark.visible = false; else if (!app.state.clock && app.state.tab === 'look' && !mark?.visible) showMark(app); }, // not in a film
  tap(app, e, ray) {
    const { state } = app, { live, avatar, doc } = state, id = aim;
    if (!id || state.tab !== 'look' || state.open !== id) { aim = null; return false; }
    live.freeze();
    const hit = live.hit(ray.ray);
    if (!hit) return true;
    // The same spot on the resting object, even if it was just moving.
    const { at } = restPose(avatar, hit.m, primData(avatar, hit.m, hit.p)), from = hit.solid.mesh.userData.from, spot = new THREE.Vector3(), v = new THREE.Vector3();
    [1 - hit.u - hit.w, hit.u, hit.w].forEach((part, k) => spot.addScaledVector(v.fromArray(at, (from ? from[hit.corners[k]] : hit.corners[k]) * 3), part));
    aim = null; app.say('');
    app.act(() => { const o = doc.picks.find(k => k.id === id) ?? doc.moves[id]; if (o) Object.assign(o, { pivot: 'spot', spot: spot.toArray() }); }, () => app.draw('look'));
    return true;
  },
  draw: {
    check(app, box) {
      const { avatar, doc } = app.state, n = avatar.world ? countMoving(avatar, doc) : 0;
      if (!n) return;
      const row = el('div', { className: `check ${n >= MANY_MOVING ? n > MOST_MOVING ? 'bad' : 'warn' : 'good'}` });
      row.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"><path d="${n >= MANY_MOVING ? 'M12 5v9M12 18v1' : 'M5 13l5 5 9-11'}"/></svg>`;
      row.append(el('b', { textContent: 'Moving parts' }), el('span', { textContent: n }), el('p', { textContent: n > MOST_MOVING ? `MEs plays up to ${MOST_MOVING}. Above that some or all of them can stand still.` : `MEs plays up to ${MOST_MOVING}.` }));
      [...box.querySelectorAll('.check')].at(-1)?.after(row);
    },
  },
};
