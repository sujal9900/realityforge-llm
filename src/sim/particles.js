// particles.js — draws the simulator's positions with Three.js (WebGL), as one single draw call.
import * as THREE from 'three';

// These two shaders are GLSL (WebGL's language). They only DRAW; the physics is in particles.wgsl.
const vertexShader = `
  attribute vec4 particle;      // xyz = position, w = age (negative = not poured yet)
  uniform float diameter;       // metres
  uniform float viewportHeight; // pixels
  void main() {
    vec4 viewPos = modelViewMatrix * vec4(particle.xyz, 1.0);
    gl_Position = projectionMatrix * viewPos;
    // Farther away = smaller on screen.
    gl_PointSize = max(1.5, diameter * projectionMatrix[1][1] * 0.5 * viewportHeight / gl_Position.w);
    if (particle.w < 0.0) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);   // outside the screen = hidden
  }`;
const fragmentShader = `
  uniform vec3 color;
  void main() {
    vec2 c = gl_PointCoord * 2.0 - 1.0;            // -1..1 across the little square
    float r2 = dot(c, c);
    if (r2 > 1.0) discard;                          // cut the square into a circle
    float light = 0.55 + 0.45 * sqrt(1.0 - r2);     // brighter in the middle, looks like a ball
    gl_FragColor = vec4(color * light, 1.0);
    #include <colorspace_fragment>
  }`;

export class ParticleRenderer {
  constructor(scene, color = 0xe8c27a) {
    this.material = new THREE.ShaderMaterial({
      vertexShader, fragmentShader,
      uniforms: {
        diameter: { value: 0.008 }, viewportHeight: { value: 800 },
        color: { value: new THREE.Color(color) },
      },
    });
    this.points = new THREE.Points(new THREE.BufferGeometry(), this.material);
    this.points.frustumCulled = false;    // particles move, so skip Three.js's visibility guess
    scene.add(this.points);
  }

  // positions: the simulator's Float32Array (4 numbers per particle).
  update(positions, viewportHeight) {
    let attr = this.points.geometry.getAttribute('particle');
    if (!attr || attr.array !== positions) {      // first time, or the particle count changed
      this.points.geometry.dispose();
      this.points.geometry = new THREE.BufferGeometry();
      attr = new THREE.BufferAttribute(positions, 4).setUsage(THREE.DynamicDrawUsage);
      this.points.geometry.setAttribute('particle', attr);
      this.points.geometry.setDrawRange(0, positions.length / 4);
    }
    attr.needsUpdate = true;                      // upload the new positions to WebGL
    this.material.uniforms.viewportHeight.value = viewportHeight;
  }
}
