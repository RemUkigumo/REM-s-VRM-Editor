// A soft photo studio around the model: a grey room with a few lamps, for metal and glass to mirror.
import * as THREE from 'three';

export function studio(renderer) {
  const scene = new THREE.Scene(), colour = new THREE.Color(), sphere = new THREE.SphereGeometry(10, 32, 24), at = sphere.attributes.position, colours = [];
  for (let i = 0; i < at.count; i++) { const h = at.getY(i) / 20 + 0.5; colour.setRGB(0.08 + 0.55 * h ** 1.6, 0.09 + 0.6 * h ** 1.6, 0.11 + 0.68 * h ** 1.6); colours.push(colour.r, colour.g, colour.b); }
  sphere.setAttribute('color', new THREE.Float32BufferAttribute(colours, 3));
  scene.add(new THREE.Mesh(sphere, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide })));
  for (const [x, y, z, wide, tall, power] of [[5, 5, 6, 3, 4, 2.6], [-7, 2, 3, 1.2, 7, 2.2], [0, 9, -2, 6, 3, 2], [6, 1, -6, 1.2, 6, 2.2], [-4, 3, -7, 3, 3, 2.5]]) {
    const lamp = new THREE.Mesh(new THREE.PlaneGeometry(wide, tall), new THREE.MeshBasicMaterial({ color: new THREE.Color(power, power, power), side: THREE.DoubleSide }));
    lamp.position.set(x, y, z); lamp.lookAt(0, 0, 0);
    scene.add(lamp);
  }
  const maker = new THREE.PMREMGenerator(renderer), { texture } = maker.fromScene(scene, 0.02);
  maker.dispose();
  return texture;
}
