// What MEs will accept. Limits from in-game tests.
// `triangles` and `joints` tell about things that are not in the file yet.
export function checkAvatar({ json, size, roles, vrm, world, triangles: known, joints: more = 0 }, exported = false) {
  let triangles = exported || !known ? 0 : known;
  if (!triangles) for (const n of json.nodes ?? []) for (const p of json.meshes?.[n.mesh]?.primitives ?? []) {
    const count = json.accessors[p.indices ?? p.attributes.POSITION].count;
    triangles += (p.mode ?? 4) === 4 ? count / 3 : p.mode > 4 ? count - 2 : 0;
  }
  if (world) return checkObject(json, size, triangles);
  const joints = new Set((json.skins ?? []).flatMap(s => s.joints));
  const bones = joints.size + more;
  const mb = size / 1048576;
  const version = vrm.meta?.metaVersion === '0' ? '0.x' : '1.0';
  const clip = json.animations?.[0];
  const moves = clip?.channels.some(c => joints.has(c.target.node) && c.target.path !== 'weights');
  const face = clip?.channels.some(c => c.target.path === 'weights');
  const fmt = n => Math.round(n).toLocaleString('en');

  const list = [
    [triangles < 70000 ? 'good' : 'bad', 'Triangles', fmt(triangles), triangles < 70000 ? 'MEs takes avatars under 70,000.' : exported ? 'MEs takes avatars under 70,000, so this one will not load.' : 'MEs takes avatars under 70,000. Lower it below.'],
    // The face fix adds three bones on export.
    [bones <= (exported ? 256 : 253) ? 'good' : 'bad', 'Bones', fmt(bones), bones <= (exported ? 256 : 253) ? exported ? 'MEs takes up to 256.' : 'MEs takes up to 256. A face loop adds 3.' : 'MEs takes up to 256, and a face loop adds 3.'],
    [mb <= 25 ? 'good' : mb <= 100 ? 'warn' : 'bad', 'File size', `${mb.toFixed(1)} MB`, mb <= 25 ? 'Small enough for every MEs account.' : mb <= 100 ? 'Over 25 MB needs MEs premium.' : 'MEs takes up to 100 MB with premium.'],
  ];
  const found = ['blink', 'winkL', 'winkR'].filter(k => roles[k]).length;
  if (!exported) list.push(found === 3 ? ['good', 'Face shapes', 'Found', 'Blink and both winks are ready to animate.']
    : found ? ['warn', 'Face shapes', 'Some', 'Part of the blink and wink shapes are missing. The Face tab shows which.']
    : ['warn', 'Face shapes', 'None', 'This avatar has no blink shapes, so its face cannot blink. Everything else works.']);
  if (face && !moves) list.push(['warn', 'Face freeze', 'Will freeze', 'Its face animation stops after 2 seconds in MEs. Exporting here will fix that.']);
  else if (face) list.push(['good', 'Face freeze', 'Safe', 'Its face animation keeps playing in MEs.']);
  if (clip && !exported) list.push(['warn', 'Loop inside', 'Yes', 'It already has a loop. Yours is joined to it, and its old face animation is replaced when you use the Face tab.']);
  list.push(['good', 'VRM version', version, 'MEs plays both 0.x and 1.0.']);
  return list.map(([state, name, value, note]) => ({ state, name, value, note }));
}

// World objects have no triangle limit. An animated one with many materials stops moving.
function checkObject(json, size, triangles) {
  const mb = size / 1048576, count = json.materials?.length ?? 0, moves = !!json.animations?.length;
  return [
    { state: 'good', name: 'Triangles', value: Math.round(triangles).toLocaleString('en'), note: 'World objects have no limit, but fewer run smoother.' },
    { state: moves && count > 33 ? 'warn' : 'good', name: 'Materials', value: String(count), note: moves && count > 33 ? 'With more than about 33 materials an animated object can stand still in MEs.' : 'Few enough for an animated object.' },
    { state: mb <= 25 ? 'good' : mb <= 100 ? 'warn' : 'bad', name: 'File size', value: `${mb.toFixed(1)} MB`, note: mb <= 25 ? 'Small enough for every MEs account.' : mb <= 100 ? 'Over 25 MB needs MEs premium.' : 'MEs takes up to 100 MB with premium.' },
  ];
}
