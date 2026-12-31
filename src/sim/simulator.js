// simulator.js — owns the GPU side: buffers, the compute pipeline, and copying results back.
//
// Every frame:  write params -> run the shader -> copy positions to a "staging" buffer -> read it.
// The copy back is needed because Chrome on the phone cannot draw WebGPU inside AR, so WebGL
// (Three.js) does the drawing. The laptop page uses the same route, so its code carries over.

const WORKGROUP_SIZE = 64;    // must match @workgroup_size in particles.wgsl
export const DT = 1 / 60;     // fixed physics step, in seconds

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

    this.params = {
      gravity: -9.81, radius: 0.004,
      friction: 0.5, restitution: 0.4, damping: 0.3,
      halfSize: 0.6,
    };
    this.paramBuffer = device.createBuffer({
      size: 8 * 4,    // 8 floats of 4 bytes each
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.roundTripMs = 0;    // submit -> positions readable in JavaScript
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
    this.bindGroup = this.device.createBindGroup({   // connects buffers to @binding(0), (1), (2)
      layout: this.pipeline.getBindGroupLayout(0),
      entries: [this.paramBuffer, this.positionBuffer, this.velocityBuffer]
        .map((buffer, binding) => ({ binding, resource: { buffer } })),
    });
    this.pour();
  }

  // Put every particle back in the nozzle, each with its own start time.
  pour({ x = -0.35, y = 0.7, z = 0, seconds = 3 } = {}) {
    const pos = new Float32Array(this.count * 4);
    const vel = new Float32Array(this.count * 4);
    const rnd = (r) => (Math.random() * 2 - 1) * r;    // random number between -r and +r
    for (let i = 0; i < this.count; i++) {
      const k = i * 4;
      pos[k]     = x + rnd(0.03);
      pos[k + 1] = y + rnd(0.03);
      pos[k + 2] = z + rnd(0.03);
      pos[k + 3] = -seconds * i / this.count;    // negative age = seconds left to wait
      vel[k]     = 0.8 + rnd(0.2);               // sideways, so that friction has something to do
      vel[k + 1] = rnd(0.2);
      vel[k + 2] = rnd(0.25);
    }
    this.device.queue.writeBuffer(this.positionBuffer, 0, pos);
    this.device.queue.writeBuffer(this.velocityBuffer, 0, vel);
    this.latest.set(pos);
  }

  // Run `steps` physics steps, then start copying the result back (without waiting for it).
  step(steps = 1) {
    if (steps < 1) return;
    const p = this.params;
    this.device.queue.writeBuffer(this.paramBuffer, 0, new Float32Array([
      DT, p.gravity, p.radius, p.friction, p.restitution, p.damping, p.halfSize, 0,
    ]));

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
    const t0 = performance.now();
    try {
      await slot.buffer.mapAsync(GPUMapMode.READ);    // resolves when the GPU has finished
      target.set(new Float32Array(slot.buffer.getMappedRange()));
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
