// planes.js — keeps track of the planes ARCore detects and draws them.
//
// Key idea: every XRPlane has its OWN coordinate system ("plane space").
//   - In plane space the plane is flat at y = 0, and its "up" (normal) is +Y.
//   - plane.polygon = the outline corners in plane space: points (x, 0, z).
//   - frame.getPose(plane.planeSpace, refSpace) = where that plane space sits in the room.
// So: the SHAPE comes from the polygon, the POSITION comes from the pose.
//
// Each plane is drawn twice, inside one group that follows the pose:
//   - a see-through filled surface (easy to see on a phone screen)
//   - an outline (WebGL lines are only 1 pixel wide, which is hard to see on its own)
import * as THREE from 'three';

const COLOR_NORMAL   = 0xffffff;  // white
const COLOR_SELECTED = 0x3ddc84;  // green for the tapped plane

export class PlaneTracker {
  constructor(scene) {
    this.scene = scene;
    // Map from XRPlane -> record { group, fill, line, matrix, polygon, lastChanged, orientation, material }
    this.planes = new Map();
    this.selected = null;     // the XRPlane the user tapped, or null
    this.available = null;    // true/false once we know if this session gives us planes
  }

  // Call once per frame with the current XRFrame.
  update(frame, refSpace) {
    const detected = frame.detectedPlanes;   // a Set of XRPlane (only if plane-detection is enabled)
    this.available = !!detected;
    if (!detected) return;

    // 1. Remove planes ARCore no longer reports (it sometimes merges planes).
    for (const [plane, rec] of this.planes) {
      if (!detected.has(plane)) {
        this.scene.remove(rec.group);
        rec.fill.geometry.dispose(); rec.fill.material.dispose();
        rec.line.geometry.dispose(); rec.line.material.dispose();
        this.planes.delete(plane);
        if (this.selected === plane) this.selected = null;
      }
    }

    // 2. Add new planes, rebuild changed ones, and move all of them to their latest pose.
    for (const plane of detected) {
      let rec = this.planes.get(plane);

      if (!rec) {
        rec = { matrix: new THREE.Matrix4(), polygon: [], lastChanged: -1, material: null };
        rec.fill = new THREE.Mesh(
          new THREE.BufferGeometry(),
          new THREE.MeshBasicMaterial({
            color: COLOR_NORMAL, transparent: true, opacity: 0.25,
            side: THREE.DoubleSide,   // visible from below too
            depthWrite: false,        // see-through surfaces should not hide things behind them
          })
        );
        rec.line = new THREE.LineLoop(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: COLOR_NORMAL }));
        rec.group = new THREE.Group();
        rec.group.add(rec.fill, rec.line);
        // We set the group's matrix ourselves from the XR pose, so stop Three.js overwriting it.
        rec.group.matrixAutoUpdate = false;
        this.scene.add(rec.group);
        this.planes.set(plane, rec);
        this.recolor();
      }

      // The shape only needs rebuilding when ARCore changes the plane.
      if (plane.lastChangedTime !== rec.lastChanged) {
        rec.lastChanged = plane.lastChangedTime;
        rec.polygon = plane.polygon.map(p => ({ x: p.x, z: p.z }));   // keep a plain copy

        // Outline: the corners at y = 0.
        rec.line.geometry.dispose();
        rec.line.geometry = new THREE.BufferGeometry()
          .setFromPoints(rec.polygon.map(p => new THREE.Vector3(p.x, 0, p.z)));

        // Fill: THREE.Shape works in 2D (x, y). Rotating it -90° about X maps (x, y) to (x, 0, -y),
        // so we feed it (x, -z) to land back on (x, 0, z).
        const shape = new THREE.Shape(rec.polygon.map(p => new THREE.Vector2(p.x, -p.z)));
        rec.fill.geometry.dispose();
        rec.fill.geometry = new THREE.ShapeGeometry(shape).rotateX(-Math.PI / 2);
      }

      // The pose can change every frame as tracking improves, so always update it.
      const pose = frame.getPose(plane.planeSpace, refSpace);
      if (pose) {
        rec.matrix.fromArray(pose.transform.matrix);   // 4x4 matrix: plane space -> room space
        rec.group.matrix.copy(rec.matrix);
        rec.group.matrixWorldNeedsUpdate = true;
      }
      rec.orientation = plane.orientation;             // 'horizontal' or 'vertical'
    }
  }

  // Highlight one plane (and un-highlight the rest).
  select(plane) {
    this.selected = plane;
    this.recolor();
  }

  // Remember what material a plane is made of. It then takes the material's colour.
  setMaterial(plane, label, color) {
    const rec = this.planes.get(plane);
    if (!rec) return;
    rec.material = { label, color };
    this.recolor();
  }

  getMaterial(plane) {
    return this.planes.get(plane)?.material || null;
  }

  // Colour: material colour if known, else green when selected, else white.
  recolor() {
    for (const [p, rec] of this.planes) {
      const c = rec.material ? rec.material.color : (p === this.selected ? COLOR_SELECTED : COLOR_NORMAL);
      rec.line.material.color.setHex(c);
      rec.fill.material.color.setHex(c);
    }
  }

  // The surfaces as plain data for the particle simulator, most important first:
  // the tapped plane, then the biggest ones (the simulator has room for a limited number).
  forSimulation(getMaterial) {
    const list = [];
    for (const [plane, rec] of this.planes) {
      list.push({
        matrix: rec.matrix,
        polygon: rec.polygon,
        material: getMaterial(rec.material?.label),
        rank: plane === this.selected ? Infinity : polygonArea(rec.polygon),
      });
    }
    return list.sort((a, b) => b.rank - a.rank);
  }

  count() {
    let horizontal = 0;
    for (const rec of this.planes.values()) if (rec.orientation === 'horizontal') horizontal++;
    return { total: this.planes.size, horizontal };
  }
}

// Shoelace formula: the area of any flat polygon from its corners, in square metres.
function polygonArea(poly) {
  let sum = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    sum += poly[j].x * poly[i].z - poly[i].x * poly[j].z;
  }
  return Math.abs(sum) / 2;
}
