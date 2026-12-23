// Some tools change the opened file itself, such as painted lamp light. They are steps that run in a fixed order,
// always from the original, so undo only has to switch their settings back.
// step.key(doc): text with its settings, or '' when it has nothing to do.
// step.run({ json, bin }, doc, app, wanted): the new file as a Blob, or null when nothing changed. `doc` is a copy that does not change
// while it works. Long steps should ask wanted() after every pause, and throw new Stopped() when the visitor changed his mind.
import * as THREE from 'three';
import { GlbEditor, readGlb } from './glb.js';
import { piecesOf, readPrim, restPose } from './geometry.js';
import { restWorlds } from './rig.js';
import { openGlb } from './unpack.js';
import { features } from './features.js';

export class Stopped extends Error {}
const steps = () => features.filter(f => f.step), nameOf = done => `base${hash(JSON.stringify(done))}`;
export const baseKey = doc => { const keys = steps().map(f => [f.id, f.step.key(doc)]).filter(([, k]) => k); return keys.length ? nameOf(keys) : 'avatar'; };
function hash(text) { let a = 0xdeadbeef, b = 0x41c6ce57; for (const c of text) { const n = c.codePointAt(0); a = Math.imul(a ^ n, 2654435761); b = Math.imul(b ^ n, 1597334677); } return (a >>> 0).toString(36) + (b >>> 0).toString(36); }

// The file with all steps done, or null when the visitor changed something meanwhile. Finished ones are kept in state.files, also halfway ones.
export async function makeBase(app, now, wanted = () => true) {
  const { files } = app.state, original = files.get('avatar'), doc = structuredClone(now), done = [], ready = files.get(baseKey(doc));
  if (ready) return { name: baseKey(doc), file: ready }; // also in a saved project, which only keeps the last one
  let name = 'avatar', file = original;
  for (const f of steps()) {
    const key = f.step.key(doc);
    if (!key) continue;
    done.push([f.id, key]);
    const next = nameOf(done);
    if (!files.has(next)) {
      try {
        const { source } = await openGlb(await file.arrayBuffer()), blob = await f.step.run(source, doc, app, wanted);
        if (!wanted()) return null;
        files.set(next, new File([blob ?? file], original.name));
      } catch (e) { if (e instanceof Stopped) return null; throw e; }
    }
    name = next; file = files.get(next);
  }
  forgetOld(app.state, name);
  return { name, file };
}
// Every change of a setting leaves a whole copy of the file behind. The newest few are enough for undo, older ones can be made again.
function forgetOld({ files, avatar, past, future }, name) {
  const old = [...files.keys()].filter(n => /^base\w+$/.test(n)).slice(0, -5), texts = [...past, ...future];
  for (const n of old) if (n !== name && n !== avatar.base && !texts.some(t => t.includes(`"base":"${n}"`) && t.includes('"seeds":'))) files.delete(n);
}

/* ---------- pieces that the visitor picked ---------- */
// A loose piece is known by one of its corners: mesh, primitive, vertex. Those numbers belong to one file, so doc.base tells which.
// Here they are looked up again in the file that takes over. A piece can come apart there, or lie in another part.
export async function movePicks(app, doc, before, next) {
  const was = doc.base ?? 'avatar', picks = doc.picks.filter(k => k.seeds?.length);
  if (was === next.base) return;
  if (picks.length) {
    const from = was === before.base ? before : app.state.files.has(was) ? await plain(app.state.files.get(was), before.unit) : null;
    for (const pick of picks) if (from) movePick(pick, from, next); else pick.seeds = []; // that file is gone, and its numbers mean something else here
  }
  doc.base = next.base;
}
async function plain(file, unit) {
  const { source } = await openGlb(await file.arrayBuffer());
  return { json: source.json, editor: new GlbEditor(source), prims: new Map(), worlds: restWorlds(source.json), unit };
}
const dataOf = (a, m, p) => { const k = `${m}/${p}`; return a.prims.get(k) ?? a.prims.set(k, readPrim(a.editor, a.json.meshes[m].primitives[p])).get(k); };
function movePick(pick, from, to) {
  const near = 2e-4 * from.unit, cell = near * 4, spots = new Map(), v = new THREE.Vector3(), name = (x, y, z) => `${x},${y},${z}`;
  for (const [m, p, seed] of pick.seeds) { // every place where the picked pieces have a corner
    if (!from.json.meshes[m]?.primitives[p]) continue;
    const data = dataOf(from, m, p), own = piecesOf(data), { at } = restPose(from, m, data);
    for (const i of new Set(data.index)) if (own[i] === own[seed]) { const k = name(...[0, 1, 2].map(c => Math.round(at[i * 3 + c] / cell))); (spots.get(k) ?? spots.set(k, []).get(k)).push(at[i * 3], at[i * 3 + 1], at[i * 3 + 2]); }
  }
  const meets = () => {
    const low = v.toArray().map(x => Math.floor(x / cell));
    for (let k = 0; k < 8; k++) { const list = spots.get(name(low[0] + (k & 1), low[1] + (k >> 1 & 1), low[2] + (k >> 2))); for (let i = 0; i < list?.length; i += 3) if ((list[i] - v.x) ** 2 + (list[i + 1] - v.y) ** 2 + (list[i + 2] - v.z) ** 2 < near ** 2) return true; }
    return false;
  };
  const search = entries => { // pieces with most of their corners there, or else the one that comes closest to it
    const found = [];
    for (const e of entries) {
      const data = dataOf(to, e.m, e.p), own = piecesOf(data), { at } = restPose(to, e.m, data), pieces = new Map();
      for (const i of new Set(data.index)) { const x = pieces.get(own[i]) ?? pieces.set(own[i], { seed: null, hits: 0, all: 0, part: e.part }).get(own[i]); x.all++; if (meets(v.fromArray(at, i * 3))) { x.hits++; x.seed ??= [e.m, e.p, i]; } }
      for (const x of pieces.values()) if (x.hits) found.push(x);
    }
    const most = Math.max(0, ...found.map(x => x.hits / x.all));
    return found.filter(x => x.hits / x.all > 0.5 || x.hits / x.all === most);
  };
  let found = search(to.entries.filter(e => e.part === pick.part));
  if (!found.length && (found = search(to.entries.filter(e => e.part !== pick.part))).length) { // its material goes by another name now
    const [{ part }] = found;
    if (pick.on === pick.part) pick.on = part;
    pick.part = part; found = found.filter(x => x.part === part);
  }
  pick.seeds = found.map(x => x.seed);
}

// Runs every `finish` hook on the written file.
export async function finishFile(app, blob) {
  for (const f of features) if (f.finish) {
    const g = new GlbEditor(readGlb(await blob.arrayBuffer()));
    if (await f.finish(g, app)) { g.dropUnused(); blob = g.toBlob(); }
  }
  return blob;
}
