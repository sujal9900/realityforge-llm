// session.js — everything about starting a WebXR AR session.
// Kept separate from main.js so the rest of the app never talks to navigator.xr directly.

// Returns true if this browser + device can run an AR session.
export async function isARSupported() {
  if (!navigator.xr) return false;                         // no WebXR at all (e.g. a laptop browser)
  return navigator.xr.isSessionSupported('immersive-ar');  // asks the browser, returns a Promise<boolean>
}

// Starts an AR session and returns it.
// overlayRoot = the HTML element that should stay visible on top of the camera view.
export async function startARSession(overlayRoot) {
  return navigator.xr.requestSession('immersive-ar', {
    // Required: the session fails if these are missing.
    // 'local-floor' = coordinates measured from the floor below where you started.
    requiredFeatures: ['local-floor'],

    // Optional: used if available. We confirmed all of these work on your phone in Phase 0.
    optionalFeatures: ['plane-detection', 'dom-overlay', 'camera-access', 'anchors'],

    domOverlay: { root: overlayRoot },
  });
}
