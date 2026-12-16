// label.js — a floating text tag ("WOOD 87%") drawn in 3D.
//
// Trick: draw the text onto a normal 2D <canvas>, use that canvas as a TEXTURE,
// and show it on a Sprite (a flat picture that always turns to face the camera).
import * as THREE from 'three';

export function makeLabel(text, colorHex) {
  const canvas = document.createElement('canvas');
  canvas.width = 512; canvas.height = 128;
  const ctx = canvas.getContext('2d');

  // Rounded dark background with a coloured edge.
  ctx.fillStyle = 'rgba(0,0,0,0.7)';
  ctx.strokeStyle = '#' + colorHex.toString(16).padStart(6, '0');
  ctx.lineWidth = 8;
  ctx.beginPath();
  ctx.roundRect(4, 4, 504, 120, 24);
  ctx.fill(); ctx.stroke();

  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 56px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 256, 66);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, depthTest: false }));
  sprite.scale.set(0.24, 0.06, 1);   // metres: 24 cm wide, same 4:1 shape as the canvas
  sprite.position.y = 0.08;          // float 8 cm above the anchor
  return sprite;
}
