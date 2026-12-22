// The 3D workspace: camera, light, floor, glow, and the handles for moving objects.
import * as THREE from 'three';
import { OrbitControls } from '../vendor/OrbitControls.js';
import { TransformControls } from '../vendor/TransformControls.js';
import { EffectComposer } from '../vendor/EffectComposer.js';
import { RenderPass } from '../vendor/RenderPass.js';
import { UnrealBloomPass } from '../vendor/UnrealBloomPass.js';
import { OutputPass } from '../vendor/OutputPass.js';
import { studio } from './room.js';

const SHOTS = { front: [0, 0, 1], back: [0, 0, -1], left: [1, 0, 0], right: [-1, 0, 0], top: [0, 1, 0.001] };

export class Viewer {
  constructor(canvas) {
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.scene = new THREE.Scene();
    this.scene.background = this.backdrop();
    this.camera = new THREE.PerspectiveCamera(28, 1, 0.05, 100);
    const sun = new THREE.DirectionalLight(0xffffff, Math.PI * 0.7);
    sun.position.set(0.6, 1.4, 2);
    this.scene.add(sun, new THREE.AmbientLight(0xffffff, Math.PI * 0.27));
    this.scene.environment = studio(this.renderer);
    this.scene.environmentIntensity = 0.6;
    this.floor = new THREE.GridHelper(6, 24, 0x8fcdf5, 0x5b6771);
    Object.assign(this.floor.material, { transparent: true, opacity: 0.2, depthWrite: false });
    this.floor.visible = false;
    this.scene.add(this.floor);

    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.minDistance = 0.2;
    this.controls.maxDistance = 12;
    this.controls.zoomToCursor = true;
    this.handles = new TransformControls(this.camera, canvas);
    this.handles.setSize(matchMedia('(pointer:coarse)').matches ? 1.15 : 0.8);
    this.handles.setSpace('local');
    this.handles.addEventListener('dragging-changed', e => { this.controls.enabled = !e.value; });
    this.scene.add(this.handles.getHelper());

    this.composer = new EffectComposer(this.renderer, new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples: 4 }));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(4, 4), 0.36, 0.45, 1.4);
    // Judge by the brightest colour channel: a full red or blue glow is dark for the eye, but still glows.
    this.bloom.materialHighPassFilter.fragmentShader = this.bloom.materialHighPassFilter.fragmentShader.replace(/float v = luminance\([^;]+;/, 'float v = max( texel.r, max( texel.g, texel.b ) );').replace(/gl_FragColor/, 'texel = min( texel, vec4( 2.5 ) );\n\t\t\tgl_FragColor'); // a tiny sun reflection must not flood the picture
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());
    this.glow = true;

    this.resizer = new ResizeObserver(() => this.resize());
    this.resizer.observe(canvas.parentElement);
    this.resize();
  }
  backdrop() {
    const c = Object.assign(document.createElement('canvas'), { width: 256, height: 256 }), g = c.getContext('2d'), r = g.createRadialGradient(128, 115, 0, 128, 115, 190);
    r.addColorStop(0, '#39424a'); r.addColorStop(1, '#0b0d0f');
    g.fillStyle = r; g.fillRect(0, 0, 256, 256);
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  }
  resize() {
    const { clientWidth, clientHeight } = this.canvas.parentElement, [w, h] = this.fixed ?? [clientWidth, clientHeight]; // a film has its own size
    if (!w || !h) return;
    this.renderer.setPixelRatio(this.fixed ? 1 : Math.min(devicePixelRatio, 2));
    this.renderer.setSize(w, h, false);
    this.composer.setPixelRatio(this.renderer.getPixelRatio());
    this.composer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    if (this.shot) this.look(this.shot);
    this.draw(); // resizing empties the canvas
  }
  show({ vrm, entries, world, unit, box }) {
    this.vrm = vrm; this.world = world;
    this.scene.add(vrm.scene);
    vrm.update(0);
    vrm.scene.updateMatrixWorld(true);
    this.box = new THREE.Box3();
    if (world) this.box.copy(box);
    else for (const { mesh: m } of entries) if (m.isSkinnedMesh) this.box.expandByObject(m, true); // things that float around it do not count
    if (this.box.isEmpty()) this.box.setFromObject(vrm.scene, true);
    const head = vrm.humanoid.getNormalizedBoneNode('head');
    this.head = head ? head.getWorldPosition(new THREE.Vector3()) : new THREE.Vector3(0, this.box.max.y * 0.88, 0);
    this.floor.visible = true;
    this.floor.scale.setScalar(world ? Math.max(0.1, unit) : 1); this.floor.position.y = world ? this.box.min.y : 0;
    this.controls.minDistance = Math.min(0.2, 0.2 * unit); this.controls.maxDistance = 12 * Math.max(1, unit);
    this.camera.near = Math.max(0.005, Math.min(0.5, 0.05 * unit)); this.camera.far = 100 * Math.max(1, unit); this.camera.updateProjectionMatrix();
  }
  remove(vrm) { this.handles.detach(); this.scene.remove(vrm.scene); this.vrm = null; }
  look(shot) {
    this.shot = shot;
    if (!this.box) return;
    const size = this.box.getSize(new THREE.Vector3()), target = this.box.getCenter(new THREE.Vector3()), way = new THREE.Vector3(...SHOTS[shot] ?? SHOTS.front);
    let tall = size.y * 1.12, wide = Math.min(size.x, size.y) * 1.1, deep = 0;
    if (this.world) { wide = (shot === 'left' ? size.z : size.x) * 1.12; deep = (shot === 'left' ? size.x : size.z) / 2; } else target.setX(0).setZ(0);
    if (this.world && shot === 'face') shot = 'front';
    if (shot === 'face') {
      const top = this.box.max.y;
      tall = wide = Math.max((top - this.head.y) * 1.5, size.y * 0.16);
      target.set(this.head.x, this.head.y + (top - this.head.y) * 0.4, this.head.z);
      deep = Math.max(0.1, this.box.max.z - this.head.z);
    }
    if (shot === 'top') { tall = this.world ? size.z * 1.12 : Math.max(size.z, 1); deep = size.y / 2; }
    this.place(target, way, tall, wide, deep);
  }
  place(target, way, tall, wide, deep = 0) {
    const half = Math.tan(this.camera.fov * Math.PI / 360);
    this.controls.target.copy(target);
    this.camera.position.copy(target).addScaledVector(way.normalize(), Math.max(tall / 2 / half, wide / 2 / half / this.camera.aspect) + deep);
    this.controls.update();
  }
  focus(object) { // brings one thing to the middle and keeps the angle
    const box = new THREE.Box3().setFromObject(object, true), s = box.getSize(new THREE.Vector3()).length() || 0.3;
    this.shot = null;
    this.place(box.getCenter(new THREE.Vector3()), this.camera.position.clone().sub(this.controls.target), s * 1.6, s * 1.6);
  }
  ray(x, y) {
    const r = this.canvas.getBoundingClientRect(), ray = new THREE.Raycaster();
    this.camera.updateMatrixWorld();
    ray.setFromCamera(new THREE.Vector2((x - r.left) / r.width * 2 - 1, 1 - (y - r.top) / r.height * 2), this.camera);
    return ray;
  }
  // Is a move, turn or size handle under the finger?
  onHandle(e) {
    if (!this.handles.object) return false;
    this.handles.pointerHover(this.handles._getPointer(e));
    return this.handles.axis !== null;
  }
  draw() {
    this.before?.();
    this.controls.update();
    if (this.glow) this.composer.render(); else this.renderer.render(this.scene, this.camera);
    this.after?.();
  }
}
