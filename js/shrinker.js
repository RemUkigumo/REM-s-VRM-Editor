// "Shrink a GLB": makes any .glb or .vrm lighter, apart from the avatar on the stage.
import * as THREE from 'three';
import { OrbitControls } from '../vendor/OrbitControls.js';
import { studio } from './room.js';
import { newLoader } from './avatar.js';
import { GlbEditor } from './glb.js';
import { openGlb } from './unpack.js';
import { primsOf, shrinkFile, triangles } from './geometry.js';
import { $, whole } from './ui.js';
import { saveFile } from './save.js';

let view, file, source, count, result, turn = 0;
const say = text => { $('lightSay').textContent = text; };

function stage() {
  if (view) return view;
  const canvas = $('lightView'), renderer = new THREE.WebGLRenderer({ canvas, antialias: true }), scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(32, 1, 0.01, 1000), controls = new OrbitControls(camera, canvas);
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  scene.background = new THREE.Color('#20252a');
  const sun = new THREE.DirectionalLight(0xffffff, 2);
  sun.position.set(0.5, 1, 1.5);
  scene.add(sun);
  scene.environment = studio(renderer);
  const wires = new THREE.MeshBasicMaterial({ color: '#8fcdf5', wireframe: true });
  view = { renderer, scene, camera, controls, wires, shown: null, draw() {
    const { clientWidth: w, clientHeight: h } = canvas;
    if (canvas.width !== Math.round(w * renderer.getPixelRatio())) { renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix(); }
    scene.overrideMaterial = $('lightWires').checked ? wires : null;
    renderer.render(scene, camera);
  } };
  controls.addEventListener('change', () => view.draw());
  $('lightWires').onchange = () => view.draw();
  return view;
}
async function show(buffer, keepView) {
  const v = stage(), model = (await newLoader().parseAsync(buffer, '')).scene;
  if (v.shown) { v.scene.remove(v.shown); v.shown.traverse(o => { o.geometry?.dispose(); [o.material].flat().forEach(m => m?.dispose()); }); }
  v.scene.add(v.shown = model);
  if (!keepView) {
    const box = new THREE.Box3().setFromObject(model), size = box.getSize(new THREE.Vector3()).length() || 1, middle = box.getCenter(new THREE.Vector3());
    v.controls.target.copy(middle); v.camera.position.copy(middle).add(new THREE.Vector3(0.45, 0.3, 1).normalize().multiplyScalar(size * 1.5));
    v.camera.near = size / 200; v.camera.far = size * 20; v.camera.updateProjectionMatrix(); v.controls.update();
  }
  v.draw();
}
const goal = () => Math.max(4, Math.round(count * +$('lightGoal').value / 100));
const label = () => { $('lightGoalText').textContent = `${whole(goal())} triangles (${$('lightGoal').value}%)`; };

export async function openFile(f) {
  if (!f) return;
  say(`Opening ${f.name}…`);
  $('lightWork').hidden = true;
  try {
    const opened = await openGlb(await f.arrayBuffer()), { buffer } = opened;
    source = opened.source; file = f; result = null;
    count = triangles(primsOf(new GlbEditor(source)));
    $('lightWork').hidden = false; $('lightSave').hidden = true;
    $('lightInfo').textContent = `${f.name}: ${whole(count)} triangles, ${(f.size / 1048576).toFixed(1)} MB`;
    label();
    await show(buffer);
    say('');
  } catch (e) { console.error(e); say(`Could not open it. ${e.message}`); }
}
async function work() {
  const mine = ++turn;
  say('Working…'); $('lightGo').disabled = true;
  await new Promise(r => setTimeout(r, 30));
  try {
    const r = await shrinkFile(source, goal());
    if (mine !== turn) return;
    result = r.blob;
    await show(await result.arrayBuffer(), true);
    $('lightInfo').textContent = `${whole(count)} triangles are now ${whole(r.after)}. ${(file.size / 1048576).toFixed(1)} MB is now ${(result.size / 1048576).toFixed(1)} MB.`;
    say(r.after > goal() * 1.1 ? 'This is as far as it goes without breaking the shape.' : '');
    $('lightSave').hidden = false;
  } catch (e) { console.error(e); say(`Could not shrink it. ${e.message}`); }
  $('lightGo').disabled = false;
}
export function setupShrinker() {
  for (const b of document.querySelectorAll('[data-shrink]')) b.onclick = () => $('light').showModal();
  $('lightPick').onclick = () => $('lightFile').click();
  $('lightFile').onchange = e => { openFile(e.target.files[0]); e.target.value = ''; };
  $('lightGoal').oninput = label;
  $('lightGo').onclick = work;
  $('lightSave').onclick = async () => { try { await saveFile(file.name.replace(/(\.\w+)$/, '_light$1'), result); } catch (e) { say(`Not saved. ${e.message ?? e.code}`); } };
  $('lightClose').onclick = () => $('light').close();
}
