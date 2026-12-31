// simMain.js — entry point of sim.html: the particle simulation on its own, without AR.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { ParticleSimulator, DT } from './sim/simulator.js';
import { ParticleRenderer } from './render/particles.js';
import { MATERIALS } from './physics/materials.js';

const $ = (id) => document.getElementById(id);

// ---------- 1. Three.js scene ----------
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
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
  const size = sim.params.halfSize * 2;
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(size, size).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ side: THREE.DoubleSide })
  );
  scene.add(floor);

  // ---------- 3. Controls ----------
  const sliders = ['friction', 'restitution', 'damping'];
  const showValue = (name) => { $(name + 'Val').textContent = sim.params[name].toFixed(2); };

  function applyMaterial(label) {
    const m = MATERIALS[label];
    for (const name of sliders) {
      sim.params[name] = m[name];
      $(name).value = m[name];
      showValue(name);
    }
    floor.material.color.setHex(m.color).multiplyScalar(0.45);    // darker, so particles stand out
  }
  for (const label of Object.keys(MATERIALS)) $('material').add(new Option(label, label));
  $('material').onchange = () => { applyMaterial($('material').value); sim.pour(); };
  for (const name of sliders) {
    $(name).oninput = () => { sim.params[name] = Number($(name).value); showValue(name); };
  }
  $('count').onchange = () => sim.setCount(Number($('count').value));
  $('pour').onclick = () => sim.pour();
  applyMaterial('wood');

  // ---------- 4. Frame loop ----------
  let last = performance.now(), leftover = 0, frames = 0, statsTime = last;
  renderer.setAnimationLoop(() => {
    const now = performance.now();
    // Run as many fixed 1/60 s steps as real time has passed. The physics then has the same
    // speed on a 30, 60 or 120 fps screen. The cap avoids a huge catch-up after a pause.
    leftover = Math.min(leftover + (now - last) / 1000, 4 * DT);
    last = now;
    const steps = Math.floor(leftover / DT);
    leftover -= steps * DT;
    sim.step(steps);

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
