// simulator.js — owns the GPU side: buffers, the compute pipeline, and copying results back.
//
// Every frame:  write params -> run the shader -> copy positions to a "staging" buffer -> read it.
// The copy back is needed because Chrome on the phone cannot draw WebGPU inside AR, so WebGL
// (Three.js) does the drawing. The laptop page uses the same route, so its code carries over.

const WORKGROUP_SIZE = 64;    // must match @workgroup_size in particles.wgsl
export const DT = 1 / 60;     // fixed physics step, in seconds
export const MAX_PLANES = 8;  // surfaces the particles can hit at once
const MAX_CORNERS = 32;       // outline corners per surface, must match particles.wgsl
const PLANE_FLOATS = 104;     // size of the Plane struct: 16 + 16 + 4 + 4 + 64 floats

export class ParticleSimulator {
  // Constructors cannot be async, so use:  const sim = await ParticleSimulator.create(50000);
  static async create(count) {
    if (!navigator.gpu) throw new Error('WebGPU is not available in this browser.');
    const adapter = await navigator.gpu.requestAdapter();     // the physical GPU
    if (!adapter) throw new Error('No WebGPU adapter found.');
    const device = await adapter.requestDevice();             // our connection to it

    const url = new URL('./particles.wgsl', import.meta.url); // relative to THIS file
    const res = await fetch(url);
    if (!res.ok) throw new Error('Could not load particles.wgsl (HTTP ' + res.status + ')');
    return new ParticleSimulator(device, await res.text(), count);
  }

  constructor(device, shaderCode, count) {
    this.device = device;
    this.pipeline = device.createComputePipeline({
      layout: 'auto',
      compute: { module: device.createShaderModule({ code: shaderCode }), entryPoint: 'main' },
    });

    this.params = { gravity: -9.81, radius: 0.004 };
    this.paramBuffer = device.createBuffer({
      size: 4 * 4,    // 4 values of 4 bytes each
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.planeCount = 0;
    this.planeData = new Float32Array(MAX_PLANES * PLANE_FLOATS);
    this.planeBuffer = device.createBuffer({
      size: this.planeData.byteLength,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });

    this.active = false;     // false = nothing poured, so do no GPU work
    this.generation = 0;     // goes up on every pour/clear, so late results can be ignored
    this.roundTripMs = 0;    // submit -> positions readable in JavaScript
    this.lastTime = null;    // for advance()
    this.leftover = 0;
    this.setCount(count);
  }

  // (Re)create everything whose size depends on the number of particles.
  setCount(count) {
    this.positionBuffer?.destroy();
    this.velocityBuffer?.destroy();
    this.staging?.forEach((s) => s.buffer.destroy());

    this.count = count;
    const size = count * 16;    // one vec4 = 4 floats = 16 bytes
    const { STORAGE, COPY_SRC, COPY_DST, MAP_READ } = GPUBufferUsage;
    this.positionBuffer = this.device.createBuffer({ size, usage: STORAGE | COPY_SRC | COPY_DST });
    this.velocityBuffer = this.device.createBuffer({ size, usage: STORAGE | COPY_DST });

    // JavaScript cannot read a STORAGE buffer directly, only a MAP_READ one. We keep three and
    // rotate, because one that is still being read cannot be written to.
    this.staging = [0, 1, 2].map(() => ({
      buffer: this.device.createBuffer({ size, usage: MAP_READ | COPY_DST }), busy: false,
    }));

    this.latest = new Float32Array(count * 4);    // the newest positions, for drawing
    this.bindGroup = this.device.createBindGroup({   // connects buffers to @binding(0) to (3)
      layout: this.pipeline.getBindGroupLayout(0),
      entries: [this.paramBuffer, this.positionBuffer, this.velocityBuffer, this.planeBuffer]
        .map((buffer, binding) => ({ binding, resource: { buffer } })),
    });
    this.clear();
  }

  // Tell the GPU which surfaces exist right now.
  // list: [{ matrix: THREE.Matrix4 (plane -> room), polygon: [{x, z}], material: {friction, ...} }]
  setPlanes(list) {
    this.planeCount = Math.min(list.length, MAX_PLANES);
    for (let k = 0; k < this.planeCount; k++) {
      const { matrix, polygon, material } = list[k];
      const at = k * PLANE_FLOATS;    // where this plane starts in the big array
      this.planeData.set(matrix.elements, at);
      this.planeData.set(matrix.clone().invert().elements, at + 16);
      this.planeData.set([material.friction, material.restitution, material.damping, 0], at + 32);

      // If ARCore gives more corners than we have room for, keep evenly spaced ones.
      const n = Math.min(polygon.length, MAX_CORNERS);
      this.planeData[at + 36] = n;
      for (let c = 0; c < n; c++) {
        const corner = polygon[Math.floor(c * polygon.length / n)];
        this.planeData[at + 40 + c * 2]     = corner.x;
        this.planeData[at + 40 + c * 2 + 1] = corner.z;
      }
    }
    if (this.planeCount) {
      this.device.queue.writeBuffer(this.planeBuffer, 0, this.planeData, 0, this.planeCount * PLANE_FLOATS);
    }
  }

  // Hide every particle and stop working.
  clear() {
    this.generation++;
    this.active = false;
    this.latest.fill(-1);    // age (every 4th number) below 0 = not drawn
  }

  // Put every particle in the nozzle at (x, y, z), each with its own start time.
  // vx, vz = sideways speed in m/s, so that friction has something to do.
  pour({ x, y, z, vx = 0, vz = 0, seconds = 3 }) {
    this.generation++;
    this.active = true;
    const pos = new Float32Array(this.count * 4);
    const vel = new Float32Array(this.count * 4);
    const rnd = (r) => (Math.random() * 2 - 1) * r;    // random number between -r and +r
    for (let i = 0; i < this.count; i++) {
      const k = i * 4;
      pos[k]     = x + rnd(0.03);
      pos[k + 1] = y + rnd(0.03);
      pos[k + 2] = z + rnd(0.03);
      pos[k + 3] = -seconds * i / this.count;    // negative age = seconds left to wait
      vel[k]     = vx + rnd(0.25);
      vel[k + 1] = rnd(0.2);
      vel[k + 2] = vz + rnd(0.25);
    }
    this.device.queue.writeBuffer(this.positionBuffer, 0, pos);
    this.device.queue.writeBuffer(this.velocityBuffer, 0, vel);
    this.latest.set(pos);
  }

  // Call once per drawn frame. Runs as many fixed 1/60 s steps as real time has passed, so the
  // physics has the same speed at 30, 60 or 120 fps. The cap avoids a big catch-up after a pause.
  advance(nowMs) {
    const elapsed = this.lastTime === null ? 0 : (nowMs - this.lastTime) / 1000;
    this.lastTime = nowMs;
    this.leftover = Math.min(this.leftover + elapsed, 4 * DT);
    const steps = Math.floor(this.leftover / DT + 1e-6);
    this.leftover -= steps * DT;
    if (this.active) this.step(steps);
  }

  // Run `steps` physics steps, then start copying the result back (without waiting for it).
  step(steps = 1) {
    if (steps < 1) return;
    const data = new ArrayBuffer(16);
    new Float32Array(data).set([DT, this.params.gravity, this.params.radius]);
    new Uint32Array(data)[3] = this.planeCount;    // the 4th value is a whole number (u32)
    this.device.queue.writeBuffer(this.paramBuffer, 0, data);

    // Commands are recorded first, then submitted to the GPU all at once.
    const encoder = this.device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.bindGroup);
    for (let i = 0; i < steps; i++) pass.dispatchWorkgroups(Math.ceil(this.count / WORKGROUP_SIZE));
    pass.end();

    const slot = this.staging.find((s) => !s.busy);    // all busy? skip this copy, draw the old one
    if (slot) encoder.copyBufferToBuffer(this.positionBuffer, 0, slot.buffer, 0, this.count * 16);
    this.device.queue.submit([encoder.finish()]);
    if (slot) this.readBack(slot);
  }

  async readBack(slot) {
    slot.busy = true;
    const target = this.latest;
    const generation = this.generation;
    const t0 = performance.now();
    try {
      await slot.buffer.mapAsync(GPUMapMode.READ);    // resolves when the GPU has finished
      // Skip results from before the latest pour or clear.
      if (generation === this.generation) target.set(new Float32Array(slot.buffer.getMappedRange()));
      slot.buffer.unmap();
      this.roundTripMs += (performance.now() - t0 - this.roundTripMs) * 0.1;    // smoothed
    } catch (err) {
      // Expected when setCount() destroyed this buffer mid-read. Anything else is a real problem.
      if (this.staging.includes(slot)) console.error('Readback failed:', err);
    } finally {
      slot.busy = false;
    }
  }
}
