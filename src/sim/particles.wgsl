// particles.wgsl — the physics. This runs ON THE GPU, once per particle, thousands in parallel.
// Language: WGSL (WebGPU Shading Language). "let" = constant, "var" = can change.
//
// All particles live in ROOM space. Each surface has its own PLANE space, where the surface is
// simply y = 0 (the same trick as in select.js). So for every surface we ask:
// "seen from this surface, did the particle just cross y = 0 inside the outline?"

// Values shared by every particle. JavaScript fills this in (see simulator.js).
// The order and sizes here must match simulator.js exactly.
struct Params {
  dt         : f32,   // time step in seconds
  gravity    : f32,   // m/s², negative = down
  radius     : f32,   // particle radius in metres
  planeCount : u32,   // how many entries of `planes` are in use
};

// One real surface. 104 floats = 416 bytes.
struct Plane {
  toRoom   : mat4x4f,            // plane space -> room space
  toPlane  : mat4x4f,            // room space -> plane space (the inverse)
  material : vec4f,              // x = friction, y = restitution (bounce), z = damping
  info     : vec4f,              // x = number of corners
  corners  : array<vec4f, 16>,   // up to 32 outline corners, two per vec4: (x, z, x, z)
};

@group(0) @binding(0) var<uniform>             params     : Params;
@group(0) @binding(1) var<storage, read_write> positions  : array<vec4f>;  // xyz = position, w = age
@group(0) @binding(2) var<storage, read_write> velocities : array<vec4f>;  // xyz = velocity, w unused
@group(0) @binding(3) var<storage, read>       planes     : array<Plane>;

fn corner(plane : u32, i : u32) -> vec2f {
  let pair = planes[plane].corners[i / 2u];
  return select(pair.xy, pair.zw, (i & 1u) == 1u);   // select(a, b, condition): b if true, else a
}

// Same test as pointInPolygon() in select.js: count the edges crossed going right. Odd = inside.
fn insideOutline(plane : u32, p : vec2f) -> bool {
  let count = u32(planes[plane].info.x);
  if (count < 3u) { return false; }
  var inside = false;
  var j = count - 1u;
  for (var i = 0u; i < count; i++) {
    let a = corner(plane, i);
    let b = corner(plane, j);
    if ((a.y > p.y) != (b.y > p.y)) {
      if (p.x < (b.x - a.x) * (p.y - a.y) / (b.y - a.y) + a.x) { inside = !inside; }
    }
    j = i;
  }
  return inside;
}

// The GPU runs 64 copies of main() per "workgroup". id.x tells each copy which particle is its own.
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id : vec3u) {
  let i = id.x;
  if (i >= arrayLength(&positions)) { return; }   // the last workgroup may have spare copies

  var p   = positions[i].xyz;
  var age = positions[i].w;
  var v   = velocities[i].xyz;

  // A negative age means "still waiting in the nozzle". That is what makes it pour.
  age += params.dt;
  if (age < 0.0) {
    positions[i].w = age;
    return;
  }

  // 1. Gravity changes velocity, then velocity changes position ("semi-implicit Euler").
  v.y += params.gravity * params.dt;
  let old = p;
  p += v * params.dt;

  // 2. Collide with every surface.
  for (var k = 0u; k < params.planeCount; k++) {
    // Points use w = 1 (rotate + move). Directions use w = 0 (rotate only).
    let oldLocal = (planes[k].toPlane * vec4f(old, 1.0)).xyz;
    var local    = (planes[k].toPlane * vec4f(p, 1.0)).xyz;
    var vLocal   = (planes[k].toPlane * vec4f(v, 0.0)).xyz;

    // Comparing before and after catches fast particles that jump right through in one step.
    // The 3 cm allowance is for ARCore: when it moves a plane up slightly, particles lying on
    // it are suddenly just below it, and they should be lifted, not dropped.
    let crossed = oldLocal.y > -0.03 && local.y < params.radius;
    if (!crossed || vLocal.y >= 0.0 || !insideOutline(k, local.xz)) { continue; }

    let m = planes[k].material;
    let friction    = m.x;
    let restitution = m.y;
    let damping     = m.z;

    local.y = params.radius;                     // push it back to the surface

    // In plane space the normal is +Y, so splitting the velocity is easy:
    let into  = vLocal.y;                        // speed into the surface (negative)
    let along = vec3f(vLocal.x, 0.0, vLocal.z);  // velocity along the surface

    // Very slow impacts do not bounce, otherwise particles would jitter forever.
    let bounce = select(restitution, 0.0, into > -0.25);
    vLocal = (vec3f(0.0, -bounce * into, 0.0) + (1.0 - friction) * along) * (1.0 - damping);

    p = (planes[k].toRoom * vec4f(local, 1.0)).xyz;    // back to room space
    v = (planes[k].toRoom * vec4f(vLocal, 0.0)).xyz;
  }

  // 3. Park particles that fell out of the scene, so their numbers do not grow forever.
  if (p.y < -5.0) { p.y = -5.0; v = vec3f(0.0); }

  positions[i]  = vec4f(p, age);
  velocities[i] = vec4f(v, 0.0);
}
