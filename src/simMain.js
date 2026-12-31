// simMain.js — entry point of sim.html: the particle simulation on its own, without AR.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { ParticleSimulator } from './sim/simulator.js';
import { ParticleRenderer } from './render/particles.js';
import { MATERIALS } from './physics/materials.js';

const $ = (id) => document.getElementById(id);

// ---------- 1. Three.js scene ----------
// Kept light for slower laptops: no antialiasing, and one drawn pixel per CSS pixel.
const renderer = new THREE.WebGLRenderer({ antialias: false });
renderer.setPixelRatio(1);
document.body.prepend(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x111418);
const camera = new THREE.PerspectiveCamera(50, 1, 0.01, 20);
camera.position.set(0.5, 0.8, 1.7);
const controls = new OrbitControls(camera, renderer.domElement);    // drag to look around
controls.target.set(0, 0.2, 0);
controls.update();

function resize() {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
}
window.addEventListener('resize', resize);
resize();

try {
  // ---------- 2. Simulator, particles and floor ----------
  const sim = await ParticleSimulator.create(Number($('count').value));
  const particles = new ParticleRenderer(scene);
  const H = 0.6;    // half the floor's width, in metres
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(2 * H, 2 * H).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ side: THREE.DoubleSide })
  );
  scene.add(floor);

  // The same floor for the physics: one surface with four corners. In AR, ARCore supplies these.
  const surface = {
    matrix: new THREE.Matrix4(),
    polygon: [{ x: -H, z: -H }, { x: H, z: -H }, { x: H, z: H }, { x: -H, z: H }],
    material: { friction: 0, restitution: 0, damping: 0 },
  };
  const pour = () => sim.pour({ x: -0.35, y: 0.7, z: 0, vx: 0.8 });

  // ---------- 3. Controls ----------
  const sliders = ['friction', 'restitution', 'damping'];
  const showValue = (name) => { $(name + 'Val').textContent = surface.material[name].toFixed(2); };

  function applyMaterial(label) {
    const m = MATERIALS[label];
    for (const name of sliders) {
      surface.material[name] = m[name];
      $(name).value = m[name];
      showValue(name);
    }
    floor.material.color.setHex(m.color).multiplyScalar(0.45);    // darker, so particles stand out
  }
  for (const label of Object.keys(MATERIALS)) $('material').add(new Option(label, label));
  $('material').onchange = () => { applyMaterial($('material').value); pour(); };
  for (const name of sliders) {
    $(name).oninput = () => { surface.material[name] = Number($(name).value); showValue(name); };
  }
  $('count').onchange = () => { sim.setCount(Number($('count').value)); pour(); };
  $('pour').onclick = pour;
  applyMaterial('wood');
  pour();

  // ---------- 4. Frame loop ----------
  let frames = 0, statsTime = performance.now();
  renderer.setAnimationLoop(() => {
    const now = performance.now();
    sim.setPlanes([surface]);
    sim.advance(now);

    particles.update(sim.latest, renderer.domElement.height);
    renderer.render(scene, camera);

    frames++;
    if (now - statsTime > 500) {
      $('stats').textContent = `${Math.round(frames * 1000 / (now - statsTime))} fps · ` +
        `${sim.count.toLocaleString()} particles · GPU step + copy back ${sim.roundTripMs.toFixed(1)} ms`;
      frames = 0; statsTime = now;
    }
  });
  sim.device.lost.then((info) => { $('stats').textContent = 'GPU connection lost: ' + info.message; });
  window.sim = sim;    // so you can experiment in the browser console
} catch (err) {
  $('stats').textContent = 'Could not start: ' + err.message;
}
