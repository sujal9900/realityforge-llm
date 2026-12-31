// particles.wgsl — the physics. This runs ON THE GPU, once per particle, thousands in parallel.
// Language: WGSL (WebGPU Shading Language). "let" = constant, "var" = can change.

// Values shared by every particle. JavaScript fills this in (see simulator.js).
// The order and sizes here must match the Float32Array in simulator.js exactly.
struct Params {
  dt          : f32,   // time step in seconds
  gravity     : f32,   // m/s², negative = down
  radius      : f32,   // particle radius in metres
  friction    : f32,   // 0..1  sliding speed lost per contact
  restitution : f32,   // 0..1  bounce speed kept per contact
  damping     : f32,   // 0..1  extra speed lost per contact
  halfSize    : f32,   // the floor is a square from -halfSize to +halfSize
  _pad        : f32,   // unused: uniform structs are padded to multiples of 16 bytes
};

@group(0) @binding(0) var<uniform>             params     : Params;
@group(0) @binding(1) var<storage, read_write> positions  : array<vec4f>;  // xyz = position, w = age
@group(0) @binding(2) var<storage, read_write> velocities : array<vec4f>;  // xyz = velocity, w unused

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

  // 2. Collision with the floor: the plane y = 0, whose normal points straight up.
  let n       = vec3f(0.0, 1.0, 0.0);
  let oldDist = dot(old, n);      // signed distance to the plane before the move
  let newDist = dot(p, n);        // and after it

  // Comparing before and after catches fast particles that jump right through in one step.
  let crossed = oldDist >= 0.0 && newDist < params.radius;
  let onFloor = abs(p.x) <= params.halfSize && abs(p.z) <= params.halfSize;

  if (crossed && onFloor) {
    p += n * (params.radius - newDist);           // push it back to the surface

    let vn = dot(v, n);                           // speed along the normal (negative = into the floor)
    if (vn < 0.0) {
      let normalPart  = vn * n;                   // the part of v going into the floor
      let tangentPart = v - normalPart;           // the part of v sliding along the floor

      // Very slow impacts do not bounce, otherwise particles would jitter forever.
      var bounce = params.restitution;
      if (vn > -0.25) { bounce = 0.0; }

      v = (-bounce * normalPart + (1.0 - params.friction) * tangentPart) * (1.0 - params.damping);
    }
  }

  // 3. Park particles that fell off the edge, so their numbers do not grow forever.
  if (p.y < -3.0) { p.y = -3.0; v = vec3f(0.0); }

  positions[i]  = vec4f(p, age);
  velocities[i] = vec4f(v, 0.0);
}
