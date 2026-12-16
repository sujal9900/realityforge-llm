// materials.js — maps a material label to physics values and a display colour.
//
// friction:    0 = ice-slippery, 1 = sticky (how much sliding speed is lost on contact)
// restitution: 0 = no bounce,    1 = perfect bounce
// damping:     extra energy loss per contact (soft, absorbing surfaces are high)
//
// These are TUNED APPROXIMATIONS chosen to look right in the simulation, not measured values.
// Phase 5 will use them in the particle collision shader.
export const MATERIALS = {
  wood:       { friction: 0.50, restitution: 0.40, damping: 0.30, color: 0xc68642 },
  fabric:     { friction: 0.85, restitution: 0.05, damping: 0.75, color: 0xd16ba5 },
  tile_stone: { friction: 0.35, restitution: 0.55, damping: 0.15, color: 0x9aa5b1 },
  metal:      { friction: 0.25, restitution: 0.60, damping: 0.10, color: 0x6fa8dc },
  plastic:    { friction: 0.40, restitution: 0.50, damping: 0.20, color: 0x8bd450 },
  glass:      { friction: 0.15, restitution: 0.65, damping: 0.08, color: 0x7fe0e8 },
  other:      { friction: 0.50, restitution: 0.30, damping: 0.30, color: 0xffffff },
};

export function getMaterial(label) {
  return MATERIALS[label] || MATERIALS.other;
}
