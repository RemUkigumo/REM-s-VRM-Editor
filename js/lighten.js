// "Make it lighter": a world object with the same look and less to draw. A step that changes the opened file, see base.js.
import { GlbEditor } from './glb.js';
import { asFloats } from './geometry.js';
import { needsHole } from './dress.js';
import { count, dropLoose, itemsOf, joinMaterials, joinShapes, nameMaterials, shared, shrinkPictures, trimData, writeItems } from './joining.js';
import { COVER, FREE, ONE_SIDED, SOLID, findSeen } from './hidden.js';
import { baseKey, Stopped } from './base.js';
import { button, chips, el, toggle, whole } from './ui.js';

const blank = () => ({ on: false, hidden: true, join: true, same: true, unused: true, pictures: true, most: 2048, hold: [], still: [] });
const settings = doc => ({ ...blank(), ...doc.lighten });
const SWITCHES = { hidden: ['Remove faces nobody can see', 'Such as the inside of a wall. Rooms, and floors you can stand on, stay as they are.'], join: ['Join parts with the same material', 'Fewer separate shapes run smoother. In a big place, things far apart stay separate.'],
  same: ['Join materials that are the same', ''], unused: ['Remove data that nothing uses', ''], pictures: ['Shrink very big pictures', 'Only pictures bigger than the size below. Very close up they look a little softer.'] };

/* ---------- what the visitor already did ---------- */
const partsOf = (doc, id) => { const pick = doc.picks.find(k => k.id === id); return pick ? [pick.part] : [id]; };
const unique = list => [...new Set(list)].sort();
// Parts that were made see-through or that move now. What is behind them can be seen.
const opened = doc => unique([...Object.entries(doc.looks).filter(([, l]) => needsHole(l)).flatMap(([id]) => partsOf(doc, id)), ...doc.picks.filter(k => k.kind === 'piece' && k.motion !== 'still').map(k => k.part)]);
const changed = doc => unique([...Object.keys(doc.looks).filter(id => id !== '*').flatMap(id => partsOf(doc, id)), ...doc.picks.map(k => k.part)]);
const pieced = doc => unique(doc.picks.filter(k => k.kind === 'piece').map(k => k.part));

const key = doc => {
  const s = settings(doc);
  if (!s.on || !Object.keys(SWITCHES).some(k => s[k])) return '';
  return JSON.stringify([1, s.hidden && opened(doc), s.join && s.still, s.same && s.hold, s.unused, s.pictures && s.most]); // the first number changes when the result of the same settings changes
};

async function run(source, doc, app, wanted) {
  const s = settings(doc), g = new GlbEditor(source), { json } = g;
  const pause = async text => { if (text) app.say(text); await app.breath(); if (!wanted()) throw new Stopped(); };
  await pause('Making it lighter…');
  nameMaterials(json);
  const before = count(json, g.length + JSON.stringify(json).length), items = itemsOf(g);
  let same = {};
  if (s.hidden) await dropHidden(items, opened(doc), app.state.files.get('avatar'), share => pause(`Looking for hidden faces… ${Math.round(share * 100)}%`));
  await pause('Putting it together…');
  if (s.same) same = joinMaterials(g, items, s.hold);
  if (s.unused) for (const x of items) if (!x.data.targets.length && !x.odd && !shared(x)) { trimData(x); await slow(pause); }
  if (s.join) joinShapes(g, items, s.still);
  await pause();
  writeItems(g, items);
  dropLoose(g, same, s.unused);
  if (s.pictures) await shrinkPictures(g, s.most, () => pause('Shrinking pictures…'));
  g.dropUnused();
  await pause();
  (json.asset.extras ??= {}).lightened = { before, after: count(json, g.length + JSON.stringify(json).length), same };
  return g.toBlob();
}
let last = 0;
const slow = async pause => { if (performance.now() - last > 200) { await pause(); last = performance.now(); } };

const found = new WeakMap(); // the opened file -> what was found last time, so that the other switches answer quickly
async function dropHidden(items, open, file, pause) {
  const total = items.reduce((n, x) => n + x.index.length / 3, 0), at = new Float32Array(total * 9), flags = new Uint8Array(total);
  let t = 0;
  for (const x of items) {
    const p = asFloats(x.data.attrs.POSITION), e = x.world.elements, clear = x.clear || open.includes(x.part) || open.includes('*');
    x.from = t;
    flags.fill(x.moving ? 0 : (clear ? 0 : COVER) | (x.material?.doubleSided ? 0 : ONE_SIDED) | (x.solid ? SOLID : 0) | (x.odd || open.includes(x.part) && !x.clear ? 0 : FREE), t, t += x.index.length / 3);
    const flip = x.world.determinant() < 0;
    for (let i = 0, o = x.from * 9; i < x.index.length; i++, o += 3) {
      const v = x.index[flip && i % 3 ? i % 3 === 1 ? i + 1 : i - 1 : i] * 3, a = p[v], b = p[v + 1], c = p[v + 2];
      at[o] = e[0] * a + e[4] * b + e[8] * c + e[12]; at[o + 1] = e[1] * a + e[5] * b + e[9] * c + e[13]; at[o + 2] = e[2] * a + e[6] * b + e[10] * c + e[14];
    }
  }
  let { sign, keep } = found.get(file) ?? {};
  if (sign !== JSON.stringify(open)) {
    keep = await findSeen(at, flags, pause);
    dropDoubles(items, at, flags, keep);
    found.set(file, { sign: JSON.stringify(open), keep });
  }
  const together = new Map(); // shapes that share their data only lose what is hidden in every place
  for (const x of items) if (shared(x)) { const all = together.get(x.data) ?? together.set(x.data, new Uint8Array(x.index.length / 3)).get(x.data); for (let i = 0; i < all.length; i++) all[i] |= keep[x.from + i]; }
  for (const x of items) {
    const mine = together.get(x.data) ?? keep.subarray(x.from, x.from + x.index.length / 3);
    if (mine.every(Boolean)) continue;
    x.index = x.index.filter((_, i) => mine[Math.floor(i / 3)]); x.changed = true; x.shareKey = together.has(x.data) && x.data;
  }
}
// Triangles without area, and the same triangle a second time in the same place.
function dropDoubles(items, at, flags, keep) {
  const known = new Map(), round = v => Math.round(v * 2e4), whose = new Uint32Array(keep.length);
  items.forEach((x, k) => whose.fill(k, x.from, x.from + x.data.index.length / 3));
  const corner = (t, c, k) => { const x = items[whose[t]], i = x.data.index[(t - x.from) * 3 + c], a = x.data.attrs[k]; return a ? Array.from({ length: a.n }, (_, n) => Math.fround(a.a[i * a.n + n]).toFixed(4)).join() : ''; };
  for (const x of items) if (!x.moving && !x.odd) for (let t = x.from, end = t + x.index.length / 3; t < end; t++) {
    const a = t * 9, e = k => at[a + 3 + k] - at[a + k % 3], nx = e(1) * e(5) - e(2) * e(4), ny = e(2) * e(3) - e(0) * e(5), nz = e(0) * e(4) - e(1) * e(3);
    if (!(nx * nx + ny * ny + nz * nz > 1e-24)) { if (flags[t] & FREE) keep[t] = 0; continue; }
    if (!keep[t] || !(flags[t] & FREE) || x.material?.alphaMode === 'BLEND') continue;
    const spot = Math.imul(round(at[a] + at[a + 3] + at[a + 6]), 73856093) ^ Math.imul(round(at[a + 1] + at[a + 4] + at[a + 7]), 19349663) ^ Math.imul(round(at[a + 2] + at[a + 5] + at[a + 8]), 83492791), list = known.get(spot);
    const twin = list?.find(u => {
      const y = items[whose[u]];
      if (y.prim.material !== x.prim.material || y.solid !== x.solid) return false;
      return [0, 1, 2].some(turn => [0, 1, 2].every(c => { const b = u * 9 + (c + turn) % 3 * 3; return [0, 1, 2].every(k => at[a + c * 3 + k] === at[b + k]); }) && [0, 1, 2].every(c => ['TEXCOORD_0', 'TEXCOORD_1', 'COLOR_0', ...x.node === y.node ? ['NORMAL'] : []].every(k => corner(t, c, k) === corner(u, (c + turn) % 3, k))) && (x.node === y.node || sameTurn(x, y)));
    });
    if (twin !== undefined) keep[t] = 0; else if (list) list.push(t); else known.set(spot, [t]);
  }
}
const sameTurn = (x, y) => x.data === y.data && x.world.elements.every((v, i) => v === y.world.elements[i]);

/* ---------- the card in the Check tab ---------- */
// Joined materials share one look. When they come apart again, each of them gets it.
function spreadLooks(doc, same) { for (const [gone, kept] of Object.entries(same ?? {})) if (doc.looks[kept] && !doc.looks[gone]) doc.looks[gone] = structuredClone(doc.looks[kept]); }

function draw(app, box) {
  const { avatar, doc } = app.state;
  if (!avatar.world) return;
  const s = doc.lighten = settings(doc), report = avatar.json.asset?.extras?.lightened, card = el('div', { className: 'card' }), redraw = () => app.draw('check'), busy = key(doc) && avatar.base !== baseKey(doc) && avatar.failed !== baseKey(doc);
  const start = () => app.act(() => { Object.assign(s, blank(), { on: true, hold: changed(doc), still: pieced(doc) }); }, redraw);
  const back = () => app.act(() => { spreadLooks(doc, report?.same); s.on = false; }, redraw);
  if (!s.on) card.append(el('p', { className: 'hint', textContent: 'Removes what nobody can see and joins parts that belong together. It looks the same and runs smoother. Nothing you made here gets lost.' }), button('Make it lighter', start, 'main wide'));
  else {
    if (busy) card.append(el('p', { className: 'hint', textContent: 'Working on it. Big objects can take a minute.' }));
    else if (avatar.failed === baseKey(doc)) card.append(el('p', { className: 'hint', textContent: 'This did not work with this object, so it stayed as it was.' }));
    else if (report) {
      const { before: a, after: b } = report, mb = v => `${(v / 1048576).toFixed(1)} MB`, cell = textContent => el('span', { textContent });
      card.append(el('div', { className: 'tally' }, cell(''), el('b', { textContent: 'Before' }), el('b', { textContent: 'Now' }), ...[['Triangles', 'triangles', whole], ['Separate shapes', 'shapes', whole], ['Materials', 'materials', whole], ['File size', 'size', mb]].flatMap(([label, k, f]) => [cell(label), cell(f(a[k])), el('b', { textContent: f(b[k]) })])));
      const lit = avatar.json.asset.extras.painted_light, more = lit ? lit.after - lit.before : 0;
      if (more > 0) card.append(el('p', { className: 'hint', textContent: `Your painted light adds ${whole(more)} triangles on top of that.` }));
    }
    for (const [k, [label, hint]] of Object.entries(SWITCHES)) {
      card.append(toggle(label, s[k], on => {
        // The panel's own 'input' handler would start working before `act` made its undo step, so both happen here in one go.
        app.act(() => {
          if (k === 'same') { if (on) s.hold = unique([...s.hold, ...changed(doc)]); else spreadLooks(doc, report?.same); }
          if (k === 'join' && on) s.still = unique([...s.still, ...pieced(doc)]);
          s[k] = on;
        }, redraw);
      }));
      if (hint) card.append(el('p', { className: 'hint', textContent: hint }));
      if (k === 'pictures' && s.pictures) card.append(el('p', { className: 'small', textContent: 'Biggest size, in dots' }), chips(String(s.most), { 1024: '1024', 2048: '2048', 4096: '4096' }, v => app.act(() => { s.most = +v; }, redraw), { columns: 3 }));
    }
    card.append(button('Back to the original', back));
  }
  const title = el('p', { className: 'small', textContent: 'Make it lighter' }), next = box.querySelector('p.small');
  if (next) next.before(title, card); else box.append(title, card);
}

export const lighten = {
  id: 'lighten', blank, draw: { check: draw }, step: { key, run },
  write({ json }) { const { extras } = json.asset; if (extras?.lightened) { delete extras.lightened; if (!Object.keys(extras).length) delete json.asset.extras; } }, // our notes are not for the finished file
};
