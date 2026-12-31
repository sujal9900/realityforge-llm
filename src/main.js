// main.js — the entry point. Sets up Three.js, starts AR, tracks planes, and handles taps.
// A tap can: identify the surface material with an LLM, set it by hand, pour particles,
// place a cube, or save a labelled crop.
import * as THREE from 'three';
import { isARSupported, startARSession } from './xr/session.js';
import { PlaneTracker } from './xr/planes.js';
import { pickPlane } from './xr/select.js';
import { AnchoredObject } from './xr/anchors.js';
import { CameraCapture } from './vision/capture.js';
import { LABELS, addSample, countByLabel, exportZip, clearSamples } from './data/dataset.js';
import { listModels, pickDefaultModel, classifyWithLLM } from './ml/llmClassifier.js';
import { getMaterial } from './physics/materials.js';
import { makeLabel } from './render/label.js';
import { ParticleSimulator } from './sim/simulator.js';
import { ParticleRenderer } from './render/particles.js';

// ---------- 1. HTML elements ----------
const overlay      = document.getElementById('overlay');
const statusEl     = document.getElementById('status');
const startBtn     = document.getElementById('startBtn');
const stopBtn      = document.getElementById('stopBtn');
const clearBtn     = document.getElementById('clearBtn');
const setupPanel   = document.getElementById('setupPanel');
const collectPanel = document.getElementById('collectPanel');
const modeSelect   = document.getElementById('mode');
const countsEl     = document.getElementById('counts');
const lastCropImg  = document.getElementById('lastCrop');
const roomInput    = document.getElementById('room');
const datasetInfo  = document.getElementById('datasetInfo');
const downloadBtn  = document.getElementById('downloadBtn');
const deleteBtn    = document.getElementById('deleteBtn');
const apiKeyInput  = document.getElementById('apiKey');
const modelSelect  = document.getElementById('model');
const loadModelsBtn = document.getElementById('loadModelsBtn');
const saveLlmBox   = document.getElementById('saveLlm');
const perfEl       = document.getElementById('perf');

// A tap on our on-screen controls should NOT also count as a tap on the world behind them.
// 'beforexrselect' fires before the XR 'select' event and bubbles up the page, so one
// listener on each container covers every button and the dropdown inside it.
for (const el of [document.getElementById('controls'), collectPanel]) {
  el.addEventListener('beforexrselect', (e) => e.preventDefault());
}

// Fill the mode dropdown. Values are 'action' or 'action:label', for example 'set:wood'.
modeSelect.add(new Option('Identify material (LLM)', 'identify'));
modeSelect.add(new Option('Pour particles', 'pour'));
modeSelect.add(new Option('Place cubes', 'place'));
for (const [action, title] of [['set', 'Set material by hand'], ['collect', 'Collect training photos']]) {
  const group = document.createElement('optgroup');
  group.label = title;
  for (const label of LABELS) {
    group.append(new Option(`${action === 'set' ? 'Set' : 'Collect'}: ${label}`, `${action}:${label}`));
  }
  modeSelect.append(group);
}

// Remember the room name between visits (convenience only; ignore storage errors).
try { roomInput.value = localStorage.getItem('rf_room') || ''; } catch {}
roomInput.addEventListener('change', () => {
  try { localStorage.setItem('rf_room', roomInput.value.trim()); } catch {}
});

// ---------- LLM settings (key + model live only in this browser's localStorage) ----------
function loadSetting(k) { try { return localStorage.getItem(k) || ''; } catch { return ''; } }
function saveSetting(k, v) { try { localStorage.setItem(k, v); } catch {} }

apiKeyInput.value = loadSetting('rf_gemini_key');
apiKeyInput.addEventListener('change', () => saveSetting('rf_gemini_key', apiKeyInput.value.trim()));
saveLlmBox.checked = loadSetting('rf_save_llm') === '1';
saveLlmBox.addEventListener('change', () => saveSetting('rf_save_llm', saveLlmBox.checked ? '1' : '0'));

const savedModel = loadSetting('rf_model');
if (savedModel) modelSelect.add(new Option(savedModel, savedModel, true, true));
modelSelect.addEventListener('change', () => saveSetting('rf_model', modelSelect.value));

loadModelsBtn.onclick = async () => {
  const key = apiKeyInput.value.trim();
  saveSetting('rf_gemini_key', key);
  statusEl.textContent = 'Loading models…';
  try {
    const models = await listModels(key);
    const current = modelSelect.value || pickDefaultModel(models);
    modelSelect.innerHTML = '';
    for (const m of models) modelSelect.add(new Option(m, m, false, m === current));
    saveSetting('rf_model', modelSelect.value);
    statusEl.textContent = `${models.length} models found. Selected: ${modelSelect.value}`;
  } catch (err) {
    statusEl.textContent = 'Could not load models: ' + err.message;
  }
};

// ---------- 2. Three.js basics ----------
const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
renderer.setPixelRatio(window.devicePixelRatio);
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.xr.enabled = true;
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(70, window.innerWidth / window.innerHeight, 0.01, 20);
scene.add(new THREE.HemisphereLight(0xffffff, 0x444444, 3));

// ---------- 3. Cubes, each pinned to the real world by its own anchor ----------
const CUBE_SIZE = 0.1;    // metres
const placedCubes = [];   // every AnchoredObject we have created

// Each cube needs its OWN mesh: a Three.js object can have only one parent group.
function makeCube() {
  const cube = new THREE.Mesh(
    new THREE.BoxGeometry(CUBE_SIZE, CUBE_SIZE, CUBE_SIZE),
    new THREE.MeshStandardMaterial({ color: 0x2b8cff })
  );
  // The cube is a CHILD of its anchor group, so this position is relative to the anchor.
  // The anchor's local +Y is the plane's normal, so "half a cube up" works on desks and walls.
  cube.position.y = CUBE_SIZE / 2;
  return cube;
}

// Remove every placed object (cubes and labels): delete its anchor, take it out of the
// scene, and free its GPU memory (geometry, material, and texture for labels).
function clearCubes() {
  for (const obj of placedCubes) {
    obj.remove();                                // delete the anchor
    scene.remove(obj.group);                     // take it out of the scene
    obj.group.traverse((o) => {
      o.geometry?.dispose();                     // sprites share one geometry; dispose is harmless
      o.material?.map?.dispose();                // label texture
      o.material?.dispose();
    });
  }
  placedCubes.length = 0;                        // empty the list
  planes.select(null);                           // un-highlight the plane
}

// ---------- 4. Plane tracking + camera capture ----------
const planes = new PlaneTracker(scene);
const capture = new CameraCapture(renderer);
const CROP_PX = 256;   // size of each saved square crop, in camera pixels

// ---------- Particles ----------
const PARTICLE_COUNT = 10000;    // raise this if your phone still runs smoothly
const POUR_HEIGHT = 0.4;         // metres above the tapped point
const particles = new ParticleRenderer(scene);
let sim = null;                  // created on page load, stays null if WebGPU is unavailable
let simError = 'still loading';

async function setUpParticles() {
  try {
    sim = await ParticleSimulator.create(PARTICLE_COUNT);
    sim.device.lost.then((info) => { sim = null; simError = 'GPU connection lost: ' + info.message; });
  } catch (err) {
    simError = err.message;
  }
}

function pourParticles(hit, direction) {
  if (!sim) { statusEl.textContent = 'Particles are not available: ' + simError; return; }
  const label = planes.getMaterial(hit.plane)?.label;
  const m = getMaterial(label);

  // Give the stream a sideways push away from you, so sliding and friction are visible.
  const push = new THREE.Vector3(direction.x, 0, direction.z);
  if (push.lengthSq() > 1e-6) push.normalize().multiplyScalar(0.4);

  // Start slightly off the surface, so that pouring next to a wall works too.
  const start = hit.point.clone().addScaledVector(hit.normal, 0.05);
  sim.pour({ x: start.x, y: start.y + POUR_HEIGHT, z: start.z, vx: push.x, vz: push.z });
  statusEl.textContent = (label ? `Pouring on ${label}: ` : 'Pouring. No material set yet, using default values: ') +
    `friction ${m.friction}, bounce ${m.restitution}, damping ${m.damping}`;
}

// ---------- 5. Dataset helpers ----------
async function refreshCounts() {
  const counts = await countByLabel();
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  datasetInfo.textContent = `Dataset: ${total} samples`;
  countsEl.textContent = Object.entries(counts).map(([k, v]) => `${k} ${v}`).join(' · ');
}

downloadBtn.onclick = async () => {
  try {
    const n = await exportZip();
    statusEl.textContent = `Exported ${n} samples. Check your Downloads folder.`;
  } catch (err) { statusEl.textContent = 'Export failed: ' + err.message; }
};

deleteBtn.onclick = async () => {
  // A plain browser confirm is fine here: this button only shows outside AR.
  if (!confirm('Delete ALL collected samples from this phone? This cannot be undone.')) return;
  await clearSamples();
  await refreshCounts();
  statusEl.textContent = 'Dataset deleted.';
};

// ---------- 6. Start / stop AR ----------
startBtn.onclick = async () => {
  try {
    const session = await startARSession(overlay);
    renderer.xr.setReferenceSpaceType('local-floor');
    await renderer.xr.setSession(session);

    // 'select' fires when the user taps the screen (outside our controls).
    session.addEventListener('select', onTap);

    startBtn.hidden = true;
    setupPanel.hidden = true;
    stopBtn.hidden = false;
    clearBtn.hidden = false;
    collectPanel.hidden = false;
    perfEl.hidden = false;
    statusEl.textContent = 'Move the phone slowly over the desk or floor until shaded areas appear.';

    session.addEventListener('end', () => {
      startBtn.hidden = false;
      setupPanel.hidden = false;
      stopBtn.hidden = true;
      clearBtn.hidden = true;
      collectPanel.hidden = true;
      perfEl.hidden = true;
      clearCubes();
      sim?.clear();
      statusEl.textContent = 'AR ended. Tap Start AR to try again.';
    });
  } catch (err) {
    statusEl.textContent = 'Could not start AR: ' + err.message;
  }
};
stopBtn.onclick = () => renderer.xr.getSession()?.end();
clearBtn.onclick = () => {
  clearCubes();
  sim?.clear();
  statusEl.textContent = 'Cleared. Tap inside a shaded area.';
};

// ---------- 7. Handling a tap ----------
async function onTap(event) {
  const refSpace = renderer.xr.getReferenceSpace();

  // For a screen tap, the input source's "target ray" starts at the phone and points
  // through the tapped pixel. Its pose = ray origin + orientation; the ray points along local -Z.
  const rayPose = event.frame.getPose(event.inputSource.targetRaySpace, refSpace);
  if (!rayPose) return;

  const p = rayPose.transform.position;
  const o = rayPose.transform.orientation;
  const origin = new THREE.Vector3(p.x, p.y, p.z);
  const direction = new THREE.Vector3(0, 0, -1)
    .applyQuaternion(new THREE.Quaternion(o.x, o.y, o.z, o.w));

  const hit = pickPlane(origin, direction, planes.planes);
  if (!hit) {
    statusEl.textContent = 'No surface there. Tap inside a shaded area.';
    return;
  }
  planes.select(hit.plane);

  const [action, label] = modeSelect.value.split(':');
  if (action === 'identify') await identifyMaterial(event.frame, hit);
  else if (action === 'pour') pourParticles(hit, direction);
  else if (action === 'place') await placeCube(event.frame, hit);
  else if (action === 'set') setMaterialByHand(hit, label);
  else if (action === 'collect') await collectSample(hit, label);
}

// Works without the LLM, and also corrects a wrong LLM answer.
function setMaterialByHand(hit, label) {
  const m = getMaterial(label);
  planes.setMaterial(hit.plane, label, m.color);
  statusEl.textContent = `Set to ${label}: friction ${m.friction}, bounce ${m.restitution}, ` +
    `damping ${m.damping}. Now choose "Pour particles".`;
}

// Builds the fallback matrix used when anchors are unavailable.
function fallbackMatrix(hit) {
  const rec = planes.planes.get(hit.plane);
  // ARCore may have dropped or merged the plane while we waited for the LLM.
  if (!rec) return new THREE.Matrix4().makeTranslation(hit.point.x, hit.point.y, hit.point.z);
  return rec.matrix.clone()
    .multiply(new THREE.Matrix4().makeTranslation(hit.local.x, 0, hit.local.z));
}

let identifying = 0;   // how many LLM requests are in flight
async function identifyMaterial(frame, hit) {
  try {
    // 1. Crop the camera image at the tap (taken on the next frame).
    const crop = await capture.requestCrop(hit.point, CROP_PX);
    const blob = await new Promise(r => crop.canvas.toBlob(r, 'image/jpeg', 0.92));
    if (lastCropImg.src) URL.revokeObjectURL(lastCropImg.src);
    lastCropImg.src = URL.createObjectURL(blob);

    // 2. Ask the LLM.
    identifying++;
    statusEl.textContent = `Identifying… (${modelSelect.value})`;
    const result = await classifyWithLLM(blob, {
      apiKey: apiKeyInput.value.trim(),
      model: modelSelect.value,
      labels: LABELS,
    });

    // 3. Look up physics values and attach the material to the plane.
    const mat = getMaterial(result.label);
    planes.setMaterial(hit.plane, result.label, mat.color);

    // 4. Show a floating 3D label at the tapped spot, pinned with an anchor.
    //    An anchor can only be created INSIDE a frame callback. The tap's frame expired during
    //    the network wait, so we queue the placement and the frame loop does it next frame.
    const pct = Math.round(result.confidence * 100);
    const obj = new AnchoredObject(scene, makeLabel(`${result.label.toUpperCase()} ${pct}%`, mat.color));
    placedCubes.push(obj);
    pendingPlacements.push({ obj, hit });

    statusEl.textContent =
      `${result.label} ${pct}% in ${(result.latencyMs / 1000).toFixed(1)} s: ${result.reason}. ` +
      `friction ${mat.friction}, bounce ${mat.restitution}, damping ${mat.damping}`;

    // 5. Optional: keep the crop as a pre-labelled training sample (check these later!).
    if (saveLlmBox.checked) {
      await addSample({
        label: result.label,
        room: roomInput.value.trim() || 'unnamed',
        blob,
        meta: {
          orientation: hit.plane.orientation, distance: hit.distance,
          cropPx: crop.width, imageWidth: crop.imageWidth, imageHeight: crop.imageHeight,
          source: 'llm', llmConfidence: result.confidence.toFixed(2),
        },
      });
      await refreshCounts();
    }
  } catch (err) {
    statusEl.textContent = 'Identify failed: ' + err.message;
  } finally {
    identifying = Math.max(0, identifying - 1);
  }
}

async function placeCube(frame, hit) {
  const obj = new AnchoredObject(scene, makeCube());
  placedCubes.push(obj);
  const anchored = await obj.placeOnPlane(frame, hit.plane, hit.local, fallbackMatrix(hit));

  statusEl.textContent =
    `Selected ${hit.plane.orientation} plane, ${hit.distance.toFixed(2)} m away. ` +
    `${placedCubes.length} cube(s). ` +
    (anchored ? 'Anchored.' : 'Anchors unavailable: placed at a fixed position.');
}

async function collectSample(hit, label) {
  try {
    // The crop is taken on the NEXT frame (the camera image only exists inside a frame).
    const crop = await capture.requestCrop(hit.point, CROP_PX);
    const blob = await new Promise(r => crop.canvas.toBlob(r, 'image/jpeg', 0.92));

    await addSample({
      label,
      room: roomInput.value.trim() || 'unnamed',
      blob,
      meta: {
        orientation: hit.plane.orientation,
        distance: hit.distance,
        cropPx: crop.width,
        imageWidth: crop.imageWidth,
        imageHeight: crop.imageHeight,
      },
    });

    // Show the saved crop so you can check it really is the surface you tapped.
    if (lastCropImg.src) URL.revokeObjectURL(lastCropImg.src);
    lastCropImg.src = URL.createObjectURL(blob);
    await refreshCounts();
    statusEl.textContent = `Saved "${label}" (${hit.distance.toFixed(2)} m away). Check the thumbnail.`;
  } catch (err) {
    statusEl.textContent = 'Capture failed: ' + err.message;
  }
}

// ---------- 8. Frame loop ----------
let lastStatusUpdate = 0;
let perfFrames = 0, perfTime = 0;
const pendingPlacements = [];   // objects waiting to be anchored inside a frame callback
renderer.setAnimationLoop((time, frame) => {
  if (frame) {
    // Anchor any objects queued by slow async work (e.g. after an LLM answer).
    while (pendingPlacements.length) {
      const { obj, hit } = pendingPlacements.shift();
      if (placedCubes.includes(obj)) obj.placeOnPlane(frame, hit.plane, hit.local, fallbackMatrix(hit));
    }

    const refSpace = renderer.xr.getReferenceSpace();
    planes.update(frame, refSpace);
    for (const obj of placedCubes) obj.update(frame, refSpace);   // follow each anchor
    capture.processFrame(frame, refSpace);                         // fulfil pending crops

    // Particles: send the current surfaces to the GPU, simulate, and update what is drawn.
    if (sim) {
      if (sim.active) sim.setPlanes(planes.forSimulation(getMaterial));
      sim.advance(time);
      const viewport = renderer.xr.getCamera().cameras[0]?.viewport;
      particles.update(sim.latest, viewport?.w || renderer.domElement.height);
    }

    // Frame rate and GPU time, once a second.
    perfFrames++;
    if (time - perfTime > 1000) {
      const fps = Math.round(perfFrames * 1000 / (time - perfTime));
      perfEl.textContent = sim?.active
        ? `${fps} fps · ${sim.count.toLocaleString()} particles · GPU step + copy back ${sim.roundTripMs.toFixed(1)} ms`
        : `${fps} fps`;
      perfFrames = 0; perfTime = time;
    }

    // Until something is selected, show how many planes we see (twice a second, not every frame).
    if (!planes.selected && !identifying && time - lastStatusUpdate > 500) {
      lastStatusUpdate = time;
      const c = planes.count();
      if (planes.available === false) {
        // The browser did not turn plane detection on for this session.
        const feats = frame.session.enabledFeatures ? [...frame.session.enabledFeatures].join(', ') : 'unknown';
        statusEl.textContent = `Plane detection is OFF in this session. Enabled: ${feats}`;
      } else {
        statusEl.textContent = c.total
          ? `${c.total} plane(s) found (${c.horizontal} horizontal). Tap inside a shaded area.`
          : 'Plane detection ON. Move the phone slowly over a desk or floor in good light…';
      }
    }
  }
  for (const obj of placedCubes) {                       // spin cubes (not labels)
    const child = obj.group.children[0];
    if (child.isMesh) child.rotation.y += 0.01;
  }
  renderer.render(scene, camera);
});

// ---------- 9. Resize + support check ----------
window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

refreshCounts();
isARSupported().then((ok) => {
  if (ok) setUpParticles();
  startBtn.disabled = !ok;
  statusEl.textContent = ok
    ? 'Ready. Enter your Gemini key, tap Load models, then Start AR.'
    : 'AR is not supported here. Open this page in Chrome on your phone.';
});
