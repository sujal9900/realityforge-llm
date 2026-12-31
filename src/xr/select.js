// select.js — "which plane did the user tap?" Our own math, no built-in hit-test.
//
// Steps for each plane:
//   1. Move the ray from room space into that plane's own space (multiply by the INVERSE matrix).
//   2. In plane space the plane is just y = 0, so intersecting is one division.
//   3. Check the hit point (x, z) is inside the plane's outline polygon.
// The closest plane that passes all three checks wins.
import * as THREE from 'three';

// origin, direction: THREE.Vector3 in room space. planes: the PlaneTracker's Map.
// Returns { plane, point (room space), normal (room space), distance, local (plane space) } or null.
export function pickPlane(origin, direction, planes) {
  let best = null;
  const inv = new THREE.Matrix4();

  for (const [plane, rec] of planes) {
    // 1. Room space -> plane space.
    inv.copy(rec.matrix).invert();
    const o = origin.clone().applyMatrix4(inv);             // a point: position AND rotation apply
    const d = direction.clone().transformDirection(inv);     // a direction: only rotation applies

    // 2. Ray: P(t) = o + t·d.  Plane: y = 0.  Solve o.y + t·d.y = 0  ->  t = -o.y / d.y
    if (Math.abs(d.y) < 1e-6) continue;   // ray parallel to the plane: never hits
    const t = -o.y / d.y;
    if (t <= 0) continue;                 // plane is behind the phone

    const hx = o.x + t * d.x;
    const hz = o.z + t * d.z;

    // 3. Inside the outline?
    if (!pointInPolygon(hx, hz, rec.polygon)) continue;

    // Plane space and room space both use metres here, so t is the distance in metres.
    if (!best || t < best.distance) {
      const point = new THREE.Vector3(hx, 0, hz).applyMatrix4(rec.matrix);             // back to room space
      const normal = new THREE.Vector3(0, 1, 0).transformDirection(rec.matrix);        // plane's "up" in room space
      best = { plane, point, normal, distance: t, local: { x: hx, z: hz } };   // local = hit point in plane space
    }
  }
  return best;
}

// Ray-casting test: shoot a line from (x, z) towards +x and count how many polygon edges it crosses.
// Odd number of crossings = inside, even = outside.
export function pointInPolygon(x, z, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    const crosses = (a.z > z) !== (b.z > z) &&                       // edge spans our z
                    x < (b.x - a.x) * (z - a.z) / (b.z - a.z) + a.x;  // crossing is to our right
    if (crosses) inside = !inside;
  }
  return inside;
}
