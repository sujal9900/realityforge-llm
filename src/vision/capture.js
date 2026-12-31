// capture.js — grabs a square crop of the real camera image around a 3D point.
//
// How it works:
//   1. The camera image is only available DURING an XR frame, so a tap just leaves a
//      "please capture" request; the next frame fulfils it.
//   2. WebXR gives the camera image as a WebGL texture (XRWebGLBinding.getCameraImage).
//   3. We PROJECT the tapped 3D point into that image (same maths a GPU uses to draw):
//        room space --(inverse of view pose)--> view space --(projection matrix)--> clip space
//        --(divide by w)--> NDC (-1..1) --> pixel coordinates.
//   4. We read just the pixels around that spot (gl.readPixels) into a canvas.
import * as THREE from 'three';

// If saved crops come out upside down (or the crop is taken from the wrong half of the
// screen), set this to true. It depends on how the browser stores the camera texture.
const TEXTURE_IS_TOP_DOWN = false;

export class CameraCapture {
  constructor(renderer) {
    this.renderer = renderer;
    this.gl = renderer.getContext();
    this.binding = null;     // XRWebGLBinding, created per session
    this.session = null;
    this.pending = [];       // capture requests waiting for the next frame
    this.fb = null;          // framebuffer used to read the camera texture
  }

  // Ask for a crop centred on worldPoint (THREE.Vector3, room space).
  // Resolves with { canvas, width, height } or rejects with an Error.
  requestCrop(worldPoint, size = 256) {
    return new Promise((resolve, reject) => {
      this.pending.push({ point: worldPoint.clone(), size, resolve, reject });
    });
  }

  // Call every frame, BEFORE renderer.render().
  processFrame(frame, refSpace) {
    if (this.pending.length === 0) return;
    const requests = this.pending;
    this.pending = [];

    const fail = (msg) => requests.forEach(r => r.reject(new Error(msg)));

    const session = frame.session;
    if (this.session !== session) {              // new AR session: new binding
      this.session = session;
      this.binding = typeof XRWebGLBinding !== 'undefined' ? new XRWebGLBinding(session, this.gl) : null;
    }
    if (!this.binding?.getCameraImage) return fail('Camera access is not supported here.');

    const pose = frame.getViewerPose(refSpace);
    const view = pose?.views[0];                 // phones have one view
    if (!view?.camera) return fail('No camera image this frame (camera-access not granted?).');

    const tex = this.binding.getCameraImage(view.camera);
    if (!tex) return fail('Camera image not available.');

    const W = view.camera.width, H = view.camera.height;
    const gl = this.gl;

    // Attach the camera texture to a framebuffer so readPixels can read it.
    if (!this.fb) this.fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;

    // Matrices for projecting room space -> camera image.
    const viewMatrix = new THREE.Matrix4().fromArray(view.transform.inverse.matrix);
    const projMatrix = new THREE.Matrix4().fromArray(view.projectionMatrix);

    for (const req of requests) {
      if (!ok) { req.reject(new Error('Camera texture is not readable.')); continue; }

      // 3D point -> clip space (x, y, z, w). Use a Vector4 so we keep w.
      const clip = new THREE.Vector4(req.point.x, req.point.y, req.point.z, 1)
        .applyMatrix4(viewMatrix)
        .applyMatrix4(projMatrix);
      if (clip.w <= 0) { req.reject(new Error('Point is behind the camera.')); continue; }

      // Perspective divide -> NDC in [-1, 1].
      const ndcX = clip.x / clip.w;
      const ndcY = clip.y / clip.w;

      // NDC -> pixel. WebGL's pixel origin is the BOTTOM-left, so y grows upwards.
      const px = (ndcX + 1) / 2 * W;
      let py = (ndcY + 1) / 2 * H;
      if (TEXTURE_IS_TOP_DOWN) py = H - py;

      // Crop rectangle, kept inside the image.
      const s = Math.min(req.size, W, H);
      const x0 = Math.round(Math.min(Math.max(px - s / 2, 0), W - s));
      const y0 = Math.round(Math.min(Math.max(py - s / 2, 0), H - s));

      const pixels = new Uint8Array(s * s * 4);
      gl.readPixels(x0, y0, s, s, gl.RGBA, gl.UNSIGNED_BYTE, pixels);

      // readPixels gives rows bottom-to-top; canvases are top-to-bottom, so flip rows.
      const canvas = document.createElement('canvas');
      canvas.width = s; canvas.height = s;
      const ctx = canvas.getContext('2d');
      const img = ctx.createImageData(s, s);
      const rowBytes = s * 4;
      for (let row = 0; row < s; row++) {
        const src = TEXTURE_IS_TOP_DOWN ? row : (s - 1 - row);
        img.data.set(pixels.subarray(src * rowBytes, (src + 1) * rowBytes), row * rowBytes);
      }
      ctx.putImageData(img, 0, 0);
      req.resolve({ canvas, width: s, height: s, imageWidth: W, imageHeight: H });
    }

    // We changed WebGL state behind Three.js's back: tell it to forget its cached state.
    // Then point it back at the AR view, or this one frame would be drawn in the wrong place.
    const target = this.renderer.getRenderTarget();
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.renderer.resetState();
    this.renderer.setRenderTarget(target);
  }
}
