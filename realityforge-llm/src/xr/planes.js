// planes.js — keeps track of the planes ARCore detects and draws their outlines.
//
// Key idea: every XRPlane has its OWN coordinate system ("plane space").
//   - In plane space the plane is flat at y = 0, and its "up" (normal) is +Y.
//   - plane.polygon = the outline corners in plane space: points (x, 0, z).
//   - frame.getPose(plane.planeSpace, refSpace) = where that plane space sits in the room.
// So: outline shape comes from the polygon, outline position comes from the pose.
import * as THREE from 'three';

const COLOR_NORMAL   = 0xffffff;  // white outline
const COLOR_SELECTED = 0x3ddc84;  // green outline for the tapped plane

export class PlaneTracker {
  constructor(scene) {
    this.scene = scene;
    // Map from XRPlane -> our record { line, matrix, polygon, lastChanged, orientation }
    this.planes = new Map();
    this.selected = null;   // the XRPlane the user tapped, or null
  }

  // Call once per frame with the current XRFrame.
  update(frame, refSpace) {
    const detected = frame.detectedPlanes;   // a Set of XRPlane (only if plane-detection is enabled)
    if (!detected) return;

    // 1. Remove planes ARCore no longer reports (it sometimes merges planes).
    for (const [plane, rec] of this.planes) {
      if (!detected.has(plane)) {
        this.scene.remove(rec.line);
        rec.line.geometry.dispose();
        this.planes.delete(plane);
        if (this.selected === plane) this.selected = null;
      }
    }

    // 2. Add new planes, rebuild changed ones, and move all of them to their latest pose.
    for (const plane of detected) {
      let rec = this.planes.get(plane);

      if (!rec) {
        rec = { line: null, matrix: new THREE.Matrix4(), polygon: [], lastChanged: -1, material: null };
        rec.line = new THREE.LineLoop(
          new THREE.BufferGeometry(),
          new THREE.LineBasicMaterial({ color: COLOR_NORMAL })
        );
        // We set the line's matrix ourselves from the XR pose, so stop Three.js overwriting it.
        rec.line.matrixAutoUpdate = false;
        this.scene.add(rec.line);
        this.planes.set(plane, rec);
      }

      // The outline only needs rebuilding when ARCore changes the plane's shape.
      if (plane.lastChangedTime !== rec.lastChanged) {
        rec.lastChanged = plane.lastChangedTime;
        rec.polygon = plane.polygon.map(p => ({ x: p.x, z: p.z }));   // keep a plain copy
        const pts = rec.polygon.map(p => new THREE.Vector3(p.x, 0, p.z));
        rec.line.geometry.dispose();
        rec.line.geometry = new THREE.BufferGeometry().setFromPoints(pts);
      }

      // The pose can change every frame as tracking improves, so always update it.
      const pose = frame.getPose(plane.planeSpace, refSpace);
      if (pose) {
        rec.matrix.fromArray(pose.transform.matrix);   // 4x4 matrix: plane space -> room space
        rec.line.matrix.copy(rec.matrix);
        rec.line.matrixWorldNeedsUpdate = true;
      }
      rec.orientation = plane.orientation;             // 'horizontal' or 'vertical'
    }
  }

  // Highlight one plane (and un-highlight the rest).
  select(plane) {
    this.selected = plane;
    this.recolor();
  }

  // Remember what material a plane is made of. Its outline then takes the material's colour.
  setMaterial(plane, label, color) {
    const rec = this.planes.get(plane);
    if (!rec) return;
    rec.material = { label, color };
    this.recolor();
  }

  getMaterial(plane) {
    return this.planes.get(plane)?.material || null;
  }

  // Outline colour: material colour if known, else green when selected, else white.
  recolor() {
    for (const [p, rec] of this.planes) {
      const c = rec.material ? rec.material.color : (p === this.selected ? COLOR_SELECTED : COLOR_NORMAL);
      rec.line.material.color.setHex(c);
    }
  }

  count() {
    let horizontal = 0;
    for (const rec of this.planes.values()) if (rec.orientation === 'horizontal') horizontal++;
    return { total: this.planes.size, horizontal };
  }
}
