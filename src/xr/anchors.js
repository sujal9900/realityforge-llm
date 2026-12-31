// anchors.js — keeps virtual objects pinned to the real world.
//
// Why: ARCore keeps refining its map of the room. When it corrects itself, the room
// coordinates of a real desk can shift by a few centimetres. An object placed at fixed
// room coordinates then drifts off the desk. An ANCHOR is a point ARCore promises to keep
// glued to the real world: each frame we ask "where is the anchor now?" and move our object there.
import * as THREE from 'three';

export class AnchoredObject {
  // object3D = anything Three.js can draw. It becomes a child of an "anchor group",
  // so its own position/rotation are now measured RELATIVE to the anchor.
  constructor(scene, object3D) {
    this.group = new THREE.Group();
    this.group.matrixAutoUpdate = false;   // we set the matrix from the anchor pose ourselves
    this.group.visible = false;
    this.group.add(object3D);
    scene.add(this.group);

    this.anchor = null;     // the current XRAnchor, or null
    this.plane = null;      // which XRPlane it sits on (we will need this for materials later)
    this.usingAnchor = false;
  }

  // Pin the object to a point on a plane.
  //   frame : the XRFrame from the tap event
  //   plane : the XRPlane that was tapped
  //   local : {x, z} hit point in that plane's own space
  //   fallbackMatrix : room-space matrix to use if anchors are not supported
  async placeOnPlane(frame, plane, local, fallbackMatrix) {
    this.remove();          // only one placement at a time for now
    this.plane = plane;

    if (frame.createAnchor) {
      try {
        // Pose of the anchor, expressed in PLANE space: at the hit point, no extra rotation.
        // So the anchor's "up" is the plane's normal: objects stand upright on desks AND on walls.
        const poseInPlane = new XRRigidTransform({ x: local.x, y: 0, z: local.z });
        // Creating it relative to planeSpace lets ARCore attach it to that plane.
        this.anchor = await frame.createAnchor(poseInPlane, plane.planeSpace);
        this.usingAnchor = true;
        return true;
      } catch (e) {
        console.warn('Anchor failed, using fixed position:', e);
      }
    }
    // Fallback: a fixed matrix in room space (may drift slightly).
    this.usingAnchor = false;
    this.group.matrix.copy(fallbackMatrix);
    this.group.matrixWorldNeedsUpdate = true;
    this.group.visible = true;
    return false;
  }

  // Call every frame: move the group to wherever the anchor is now.
  update(frame, refSpace) {
    if (!this.anchor) return;
    if (!frame.trackedAnchors?.has(this.anchor)) {   // ARCore lost it (e.g. tracking lost)
      this.group.visible = false;
      return;
    }
    const pose = frame.getPose(this.anchor.anchorSpace, refSpace);
    if (!pose) { this.group.visible = false; return; }
    this.group.matrix.fromArray(pose.transform.matrix);
    this.group.matrixWorldNeedsUpdate = true;
    this.group.visible = true;
  }

  remove() {
    this.anchor?.delete();   // tell ARCore it no longer needs to track this point
    this.anchor = null;
    this.plane = null;
    this.group.visible = false;
  }
}
