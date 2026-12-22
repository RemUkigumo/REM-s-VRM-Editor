// The 3D stage: camera, light, tapping on parts.
import * as THREE from 'three';
import { OrbitControls } from '../vendor/OrbitControls.js';

export class Viewer {
  constructor(canvas) {
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(28, 1, 0.05, 100);
    const sun = new THREE.DirectionalLight(0xffffff, Math.PI * 0.75);
    sun.position.set(0.6, 1.4, 2);
    this.scene.add(sun, new THREE.AmbientLight(0xffffff, Math.PI * 0.35));
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.minDistance = 0.2;
    this.controls.maxDistance = 12;
    this.resizer = new ResizeObserver(() => this.resize());
    this.resizer.observe(canvas.parentElement);
    this.resize();
  }
  resize() {
    const { clientWidth: w, clientHeight: h } = this.canvas.parentElement;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    if (this.shot) this.look(this.shot);
    this.draw(); // resizing empties the canvas
  }
  show(vrm) {
    this.vrm = vrm;
    this.scene.add(vrm.scene);
    vrm.update(0);
    vrm.scene.updateMatrixWorld(true);
    this.box = new THREE.Box3().setFromObject(vrm.scene, true);
    const head = vrm.humanoid.getNormalizedBoneNode('head');
    this.head = head ? head.getWorldPosition(new THREE.Vector3()) : new THREE.Vector3(0, this.box.max.y * 0.88, 0);
  }
  remove(vrm) { this.scene.remove(vrm.scene); this.vrm = null; }
  look(shot) {
    this.shot = shot;
    if (!this.box) return;
    const size = this.box.getSize(new THREE.Vector3()), half = Math.tan(this.camera.fov * Math.PI / 360);
    const target = new THREE.Vector3(0, (this.box.min.y + this.box.max.y) / 2, 0);
    let tall = size.y * 1.12, wide = Math.min(size.x, size.y) * 1.1;
    if (shot === 'face') {
      const top = this.box.max.y;
      tall = wide = Math.max((top - this.head.y) * 1.5, size.y * 0.16);
      target.set(this.head.x, this.head.y + (top - this.head.y) * 0.4, this.head.z);
    }
    const far = Math.max(tall / 2 / half, wide / 2 / half / this.camera.aspect) + (shot === 'face' ? Math.max(0.1, this.box.max.z - this.head.z) : 0);
    this.controls.target.copy(target);
    this.camera.position.set(target.x, target.y, target.z + (shot === 'back' ? -far : far));
    this.controls.update();
  }
  // The material name under a point on the screen, or null.
  pick(x, y) {
    if (!this.vrm) return null;
    const r = this.canvas.getBoundingClientRect(), ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2((x - r.left) / r.width * 2 - 1, 1 - (y - r.top) / r.height * 2), this.camera);
    for (const hit of ray.intersectObject(this.vrm.scene, true)) {
      const list = [hit.object.material].flat(), m = list[hit.face.materialIndex] ?? list[0];
      if (m.visible !== false) return m.name.replace(/ \(Outline\)$/, '');
    }
    return null;
  }
  draw() { this.controls.update(); this.renderer.render(this.scene, this.camera); }
}
