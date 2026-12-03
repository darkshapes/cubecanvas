import { createLattice } from "./interface/lattice.ts";
import { buildRotation, project, unproject, fitScale, clampFocal } from "./projection.ts";
import { buildRay, createPickList, setDepthIndex, resetDepthIndex, getPickedCell } from "./pick.ts";
import type { PickList } from "./pick.ts";
import { render, isPointInNearPolygon } from "./render.ts";
import { updateDebugOverlay } from "./debug.ts";
import { createOrbitState, beginOrbit, updateOrbit } from "./interface/orbit.ts";
import { createStateClient, type StateClient } from "./client.ts";
import { applyStateToLattice, type StateMessage } from "./protocol.ts";

// Configuration state (from UI or query params)
const config = (() => {
  const params = new URLSearchParams(window.location.search);
  return {
    N: Math.max(1, Number(params.get("n")) || 16),
    focal: Math.max(1, Number(params.get("focal")) || 24),
    spin: Math.min(0.25, Math.max(0.001, Number(params.get("spin")) || 0.02)),
    debug: params.has("debug") ? !(params.get("debug")?.startsWith("0") ?? false) : false,
    orbitOnDrag: !params.has("orbitOnDrag") || !(params.get("orbitOnDrag")?.startsWith("0") ?? false),
    // Local server to sync placed cubes against. `?server=` overrides the URL,
    // `?server=off` (or `0`) disables the connection entirely.
    server: (() => {
      let url = params.get("server");
      // Default to same-origin: the Vite dev server mounts the state
      // endpoints (see src/server/vite-plugin.ts); `?server=<url>` overrides it.
      if (url === null) return window.location.origin;
      if (url === "" || url === "off" || url === "0") return null;
      if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) url = "http://" + url;
      return url;
    })(),
  };
})();

// DOM elements
const canvas = document.getElementById("cube") as HTMLCanvasElement | null;
const ctx = canvas?.getContext("2d") ?? null;
const crosshair = document.getElementById("crosshair") as HTMLDivElement;
const candidateDisplay = document.getElementById("candidate-display") as HTMLDivElement;
const overlay = document.createElement("div") as HTMLDivElement;
overlay.style.cssText = "position:absolute;top:10px;right:10px;background:rgba(0,0,0,0.6);color:#ffb000;padding:4px 6px;font:10px monospace;pointer-events:none;user-select:none;";
overlay.hidden = !config.debug;
document.body.appendChild(overlay);

// UI controls
const nSlider = document.getElementById("n") as HTMLInputElement;
const nValueDisplay = document.getElementById("n-value-display") as HTMLSpanElement;
const focalSlider = document.getElementById("focal") as HTMLInputElement;
const focalValueDisplay = document.getElementById("focal-value-display") as HTMLSpanElement;
const spinSlider = document.getElementById("spin") as HTMLInputElement;
const spinValueDisplay = document.getElementById("spin-value-display") as HTMLSpanElement;
const debugCheckbox = document.getElementById("debug") as HTMLInputElement;
const resetButton = document.getElementById("reset") as HTMLButtonElement;

// Initialize controls from config
nSlider.value = String(config.N);
nValueDisplay.textContent = String(config.N);
updateSliderTrackFill(nSlider, config.N, 1, 64);
focalSlider.value = String(config.focal);
focalValueDisplay.textContent = String(config.focal);
updateSliderTrackFill(focalSlider, config.focal, 1, 64);
spinSlider.value = String(config.spin);
spinValueDisplay.textContent = String(config.spin);
updateSliderTrackFill(spinSlider, config.spin, 0.001, 0.25);
debugCheckbox.checked = config.debug;

// Application state
let lattice = createLattice(config.N);
let f = clampFocal(config.focal, lattice.N);
let projectionCenter: Float64Array = new Float64Array([0, 0]);
let scale = computeScale();
let rotation: Float64Array = new Float64Array(9);
let yaw = 0, pitch = 0, roll = 0;
let pickList: PickList | null = null;
let cursorX = 0, cursorY = 0;
const orbit = createOrbitState();
// Wheel deltas accumulate until they reach ~3 mouse ticks before a single depth step.
const WHEEL_STEP_THRESHOLD = 50; // ~1/2 ticks x 100 device px/tick
let wheelAccumulator = 0;
// True while a candidate preview is drawn; idle spin pauses.
let spinPaused = false;
let frames = 0, lastFpsTime = 0, fps = 0;
// Persisted depth index across pick list rebuilds
let currentDepthIndex = 0;
// Last text written to the candidate display (avoids redundant DOM writes)
let lastCandidateText = "";

// Server connection for syncing placed cubes. Null when `?server=off`.
let client: StateClient | null = null;
let serverConnected = false;
const serverDot = document.getElementById("server-dot") as HTMLElement | null;

// Reflect connection state in the control-panel dot.
function updateServerDot(): void {
  if (!serverDot) return;
  const state = config.server === null ? "off" : serverConnected ? "on" : "connecting";
  serverDot.classList.toggle("on", state === "on");
  serverDot.classList.toggle("off", state === "off");
  serverDot.title = "server: " + state;
}

// Apply a server state snapshot to the lattice. If the size differs, rebuild
// the lattice (and the N-dependent config) first, then apply.
function applyServerState(msg: StateMessage): void {
  if (msg.n !== lattice.N) {
    config.N = msg.n;
    nSlider.value = String(msg.n);
    nValueDisplay.textContent = String(msg.n);
    updateSliderTrackFill(nSlider, msg.n, 1, 64);
    lattice = createLattice(msg.n);
    f = clampFocal(config.focal, lattice.N);
    scale = computeScale();
  }
  applyStateToLattice(lattice, msg);
  rebuildPickList();
}

// Rebuild the local lattice (drops all cells) and refresh the N-dependent
// config. Used by the local N control and the reset actions.
function rebuildLocalLattice(n: number): void {
  config.N = n;
  nSlider.value = String(n);
  nValueDisplay.textContent = String(n);
  updateSliderTrackFill(nSlider, n, 1, 64);
  lattice = createLattice(n);
  f = clampFocal(config.focal, lattice.N);
  scale = computeScale();
  rebuildPickList();
}

// Establish the connection (if enabled). The server is the source of truth:
// the first snapshot it sends replaces the local lattice.
function connectToServer(): void {
  if (config.server === null) return;
  client = createStateClient({ base: config.server });
  client.onState((msg) => applyServerState(msg));
  client.onStatus((connected) => {
    serverConnected = connected;
    updateServerDot();
  });
  client.connect();
}
connectToServer();
updateServerDot();
window.addEventListener("beforeunload", () => client?.disconnect());

// Preallocated scratch buffers (reused each frame)
const rayScratch = { origin: new Float64Array(3), dir: new Float64Array(3) };
const screenPoint = new Float64Array(2);
// Scratch buffers for inside-cube test (reused)
const insideTestP = new Float64Array(3);
const insideTestS = new Float64Array(2);

// Compute scale based on current canvas size and lattice.N
function computeScale(): number {
  if (!canvas) return 0;
  const w = canvas.clientWidth, h = canvas.clientHeight;
  return fitScale(lattice.N, w, h, f);
}

// Resize handler (recomputes scale and projection center)
function resize(): void {
  if (!canvas || !ctx) return;
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth, h = canvas.clientHeight;
  // Use CSS pixel dimensions for both canvas and context to keep coordinate system consistent
  // DPR scaling is applied only to the internal buffer for resolution, not to the coordinate space
  canvas.width = w * dpr;
  canvas.height = h * dpr;
  // Reset transform so that drawing coordinates are interpreted as CSS pixels
  // (the canvas coordinate space is effectively CSS-relative due to CSS sizing)
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.scale(dpr, dpr);
  // Projection center in CSS pixels (matches e.clientX, rect.left, etc.)
  projectionCenter[0] = w / 2;
  projectionCenter[1] = h / 2;
  scale = computeScale();
}
window.addEventListener("resize", resize);
resize();

// Update rotation matrix from yaw/pitch/roll
function updateRotation(): void {
  buildRotation(yaw, pitch, roll, rotation);
}
updateRotation();

// Rebuild pick list when needed (cursor moved, lattice changed, or projection changed)
function rebuildPickList(): void {
  const ray = buildRay(screenPoint, projectionCenter, scale, f, rotation, lattice.N, rayScratch);
  const newPickList = createPickList(ray, lattice.N) as PickList;
  // Restore the persisted depth index, clamped to this ray's count. The
  // clamping is only applied to the pick list: currentDepthIndex is the
  // wheel-set depth and must survive count dropping to 0 (cursor outside
  // the cube) so re-entering the preview does not jump to the near surface.
  if (newPickList.count > 0) {
    newPickList.depthIndex = Math.min(currentDepthIndex, newPickList.count - 1);
  } else {
    newPickList.depthIndex = 0;
  }
  pickList = newPickList;
}

// Determine if a screen point (in CSS pixels) is inside the rendered cube face.
// Uses the 4 near-corner screen positions computed during render.
function isInsideProjectedCube(sx: number, sy: number): boolean {
  return isPointInNearPolygon(sx, sy);
}

function getSortedFaces(): { gx: number; gy: number; gz: number; axis: 0|1|2; side: -1|1 }[] {
  const faces = lattice.enumerateFaces();
  // Sort far-to-nearest by face center depth along view axis
  const vx = rotation[6]!, vy = rotation[7]!, vz = rotation[8]!;
  for (let i = 0; i < faces.length; i++) {
    let maxIdx = i;
    for (let j = i + 1; j < faces.length; j++) {
      const f1 = faces[maxIdx]!, f2 = faces[j]!;
      // compute center for f1
      let cx1 = f1.gx!, cy1 = f1.gy!, cz1 = f1.gz!;
      if (f1.axis === 0) cx1 += f1.side === 1 ? 1 : 0;
      else if (f1.axis === 1) cy1 += f1.side === 1 ? 1 : 0;
      else cz1 += f1.side === 1 ? 1 : 0;
      if (f1.axis !== 0) cx1 += 0.5;
      if (f1.axis !== 1) cy1 += 0.5;
      if (f1.axis !== 2) cz1 += 0.5;
      const d1 = cx1 * vx + cy1 * vy + cz1 * vz;
      // compute center for f2
      let cx2 = f2.gx!, cy2 = f2.gy!, cz2 = f2.gz!;
      if (f2.axis === 0) cx2 += f2.side === 1 ? 1 : 0;
      else if (f2.axis === 1) cy2 += f2.side === 1 ? 1 : 0;
      else cz2 += f2.side === 1 ? 1 : 0;
      if (f2.axis !== 0) cx2 += 0.5;
      if (f2.axis !== 1) cy2 += 0.5;
      if (f2.axis !== 2) cz2 += 0.5;
      const d2 = cx2 * vx + cy2 * vy + cz2 * vz;
      if (d2 > d1) maxIdx = j;
    }
    if (maxIdx !== i) {
      const tmp = faces[i]!;
      faces[i] = faces[maxIdx]!;
      faces[maxIdx] = tmp;
    }
  }
  return faces;
}

// Render frame
let lastRenderTime = 0;
function frame(timestamp: number): void {
  // FPS accounting
  frames++;
  if (timestamp - lastFpsTime >= 1000) {
    fps = frames / ((timestamp - lastFpsTime) / 1000);
    frames = 0;
    lastFpsTime = timestamp;
  }

  // Clear canvas
  if (ctx && canvas) {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
  }

  // Apply manual orbit rotation accumulated by drag movements since last frame
  if (orbit.pending) {
    yaw = orbit.yaw;
    pitch = orbit.pitch;
    roll = 0;
    orbit.pending = false;
  }
  // Update rotation from spin (rad/s)
  // Idle spin; paused while a candidate preview is drawn and while orbiting.
  if (!spinPaused && !orbit.orbiting) {
    yaw += config.spin * (1/60);
  }
  updateRotation();

  // Project cursor to screen point (for pick list)
  if (canvas) {
    const rect = canvas.getBoundingClientRect();
    const sx = cursorX - rect.left;
    const sy = cursorY - rect.top;
    screenPoint[0] = sx;
    screenPoint[1] = sy;
    if (!orbit.orbiting) {
      rebuildPickList();
    }
  }

  // Get placed faces (already sorted in render, but we also need for face count)
  const faces = getSortedFaces();

  // Render
  if (ctx && canvas && pickList) {
    render({
      ctx,
      width: canvas.clientWidth,
      height: canvas.clientHeight,
      N: lattice.N,
      occupied: lattice.occupied,
      faces,
      pickCount: pickList.count,
      pickDepthIndex: pickList.depthIndex,
      pickCells: new Int32Array(pickList.cells),
      projectionCenter,
      scale,
      f,
      rotation,
      yaw,
      pitch,
      roll,
      debug: config.debug,
    });
  }

  // Update debug overlay
  if (config.debug && pickList) {
    const candidate = pickList.count > 0 && pickList.depthIndex < pickList.count ? getPickedCell(pickList) : null;
    updateDebugOverlay(
      overlay,
      lattice.N,
      lattice.enumerateFaces().length,
      faces.length,
      candidate?.gx ?? null,
      candidate?.gy ?? null,
      candidate?.gz ?? null,
      pickList.depthIndex,
      pickList.count,
      fps,
      config.server === null ? "off" : (serverConnected ? "on" : "connecting")
    );
  }

  // Update the large candidate display (bottom-right), always visible
  if (pickList) {
    const candidate = pickList.count > 0 && pickList.depthIndex < pickList.count ? getPickedCell(pickList) : null;
    // A drawn candidate preview pauses the idle spin (resumed when it disappears).
    spinPaused = candidate !== null;
    const candidateText = candidate
      ? `[${candidate.gx}, ${candidate.gy}, ${candidate.gz}]`
      : "";
    if (candidateText !== lastCandidateText) {
      lastCandidateText = candidateText;
      candidateDisplay.textContent = candidateText;
    }
  }
  requestAnimationFrame(frame);
}

// Input handling
if (canvas) {
  canvas.addEventListener("click", (e) => {
    if (orbit.orbiting || orbit.movedSinceDown) return; // orbit drags never place a cell
    if (!pickList || pickList.count === 0) return;
    const cell = getPickedCell(pickList);
    if (!cell) return;
    const { gx, gy, gz } = cell;
    const newState = lattice.toggle(gx, gy, gz);
    console.log(`Toggled (${gx},${gy},${gz}) → ${newState}`);
    client?.send(newState === 1 ? { op: "place", cell: [gx, gy, gz] } : { op: "erase", cell: [gx, gy, gz] });
  });

  canvas.addEventListener("wheel", (e) => {
    e.preventDefault();
    if (orbit.orbiting || !pickList || pickList.count === 0) return;
    // Accumulate wheel travel; step one depth cell only every ~3 mouse ticks.
    wheelAccumulator += e.deltaY;
    if (Math.abs(wheelAccumulator) < WHEEL_STEP_THRESHOLD) return;
    // Scroll up (deltaY < 0) = move farther, scroll down = move nearer.
    const steps = Math.trunc(wheelAccumulator / WHEEL_STEP_THRESHOLD);
    wheelAccumulator %= WHEEL_STEP_THRESHOLD;
    currentDepthIndex = Math.max(0, Math.min(currentDepthIndex - steps, pickList.count - 1));
    pickList.depthIndex = currentDepthIndex;
  }, { passive: false });

  canvas.addEventListener("pointerdown", (e) => {
    beginOrbit(orbit, yaw, pitch);
    updateOrbit(orbit, { action: "start", x: e.clientX, y: e.clientY });
    // Determine if starting outside the projected cube
    const rect = canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    orbit.canOrbit = !isInsideProjectedCube(sx, sy);
  });

  canvas.addEventListener("pointermove", (e) => {
    if (orbit.dragging) {
      updateOrbit(orbit, { action: "move", x: e.clientX, y: e.clientY });
    }
    // Update cursor position for pick list
    cursorX = e.clientX;
    cursorY = e.clientY;
  });

  canvas.addEventListener("pointerup", () => {
    updateOrbit(orbit, { action: "end" });
  });
}

// UI control changes
// Handle N slider changes
nSlider.addEventListener("input", () => {
  const val = Math.max(1, Math.min(64, Number(nSlider.value) || config.N));
  nSlider.value = String(val);
  nValueDisplay.textContent = String(val);
  updateSliderTrackFill(nSlider, val, 1, 64);
});

nSlider.addEventListener("change", () => {
  const val = Math.max(1, Number(nSlider.value) || config.N);
  rebuildLocalLattice(val);
  client?.send({ op: "setN", n: val });
});

nValueDisplay.addEventListener("keydown", (e) => {
  if (e.key === "Enter" || e.key === "Escape") {
    e.preventDefault();
    (e.target as HTMLElement).blur();
  }
});

nValueDisplay.addEventListener("blur", () => {
  let val = Math.max(1, Math.min(64, Number(nValueDisplay.textContent) || config.N));
  rebuildLocalLattice(val);
  client?.send({ op: "setN", n: val });
});

nValueDisplay.addEventListener("input", () => {
  const val = Math.max(1, Math.min(64, Number(nValueDisplay.textContent) || config.N));
  nSlider.value = String(val);
  // Update display but don't rebuild lattice until blur
  nValueDisplay.textContent = String(val);
  updateSliderTrackFill(nSlider, Number(val) || config.N, 1, 64);
});

// Handle focal slider changes
focalSlider.addEventListener("input", () => {
  const val = Math.max(1, Math.min(64, Number(focalSlider.value) || config.focal));
  focalSlider.value = String(val);
  focalValueDisplay.textContent = String(val);
  updateSliderTrackFill(focalSlider, val, 1, 64);
});

focalSlider.addEventListener("change", () => {
  const val = Math.max(1, Number(focalSlider.value) || config.focal);
  config.focal = val;
  focalValueDisplay.textContent = String(val);
  updateSliderTrackFill(focalSlider, val, 1, 64);
  f = clampFocal(val, lattice.N);
  scale = computeScale();
  rebuildPickList();
});

focalValueDisplay.addEventListener("keydown", (e) => {
  if (e.key === "Enter" || e.key === "Escape") {
    e.preventDefault();
    (e.target as HTMLElement).blur();
  }
});

focalValueDisplay.addEventListener("blur", () => {
  let val = Math.max(1, Math.min(64, Number(focalValueDisplay.textContent) || config.focal));
  config.focal = val;
  focalSlider.value = String(val);
  focalValueDisplay.textContent = String(val);
  f = clampFocal(val, lattice.N);
  scale = computeScale();
  rebuildPickList();
});

focalValueDisplay.addEventListener("input", () => {
  const val = Math.max(1, Math.min(64, Number(focalValueDisplay.textContent) || config.focal));
  focalSlider.value = String(val);
  focalValueDisplay.textContent = String(val);
  updateSliderTrackFill(focalSlider, Number(val) || config.focal, 1, 64);
});

// Handle spin slider changes
spinSlider.addEventListener("input", () => {
  const val = Math.max(0.001, Math.min(0.25, Number(spinSlider.value) || config.spin));
  spinSlider.value = String(val);
  spinValueDisplay.textContent = String(val);
  updateSliderTrackFill(spinSlider, val, 0.001, 0.25);
});

spinSlider.addEventListener("change", () => {
  const val = Math.max(0.001, Math.min(0.25, Number(spinSlider.value) || config.spin));
  config.spin = val;
  spinValueDisplay.textContent = String(val);
  updateSliderTrackFill(spinSlider, val, 0.001, 0.25);
});

spinValueDisplay.addEventListener("keydown", (e) => {
  if (e.key === "Enter" || e.key === "Escape") {
    e.preventDefault();
    (e.target as HTMLElement).blur();
  }
});

spinValueDisplay.addEventListener("blur", () => {
  let val = Math.max(0.001, Math.min(0.25, Number(spinValueDisplay.textContent) || config.spin));
  config.spin = val;
  spinSlider.value = String(val);
  spinValueDisplay.textContent = String(val);
});

spinValueDisplay.addEventListener("input", () => {
  const val = Math.max(0.001, Math.min(0.25, Number(spinValueDisplay.textContent) || config.spin));
  spinSlider.value = String(val);
  spinValueDisplay.textContent = String(val);
  updateSliderTrackFill(spinSlider, Number(val) || config.spin, 0.001, 0.25);
});

debugCheckbox.addEventListener("change", () => {
  config.debug = debugCheckbox.checked;
  overlay.hidden = !config.debug;
});

resetButton.addEventListener("click", () => {
  // Reset sliders to their default values
  const defaults = { N: 16, focal: 24, spin: 0.02 };

  nSlider.value = String(defaults.N);
  nValueDisplay.textContent = String(defaults.N);
  updateSliderTrackFill(nSlider, defaults.N, 1, 64);

  focalSlider.value = String(defaults.focal);
  focalValueDisplay.textContent = String(defaults.focal);
  updateSliderTrackFill(focalSlider, defaults.focal, 1, 64);

  spinSlider.value = String(defaults.spin);
  spinValueDisplay.textContent = String(defaults.spin);
  updateSliderTrackFill(spinSlider, defaults.spin, 0.001, 0.25);

  // Reset config state
  config.N = defaults.N;
  config.focal = defaults.focal;
  config.spin = defaults.spin;

  // Rebuild state
  lattice = createLattice(config.N);
  f = clampFocal(config.focal, lattice.N);
  scale = computeScale();
  rebuildPickList();
  // Server-authoritative: resetting N to the default also clears cells there.
  client?.send({ op: "setN", n: defaults.N });
});

// Keyboard shortcuts
window.addEventListener("keydown", (e) => {
  if (e.key === "g") {
    config.debug = !config.debug;
    debugCheckbox.checked = config.debug;
    overlay.hidden = !config.debug;
  } else if (e.key === "r") {
    lattice = createLattice(config.N);
    f = clampFocal(config.focal, lattice.N);
    scale = computeScale();
    rebuildPickList();
    client?.send({ op: "reset" });
  }
});

// Position label at the current slider value along its track
function updateSliderLabelPosition(slider: HTMLInputElement, label: HTMLElement): void {
  const min = Number(slider.min);
  const max = Number(slider.max);
  const val = Number(slider.value);
  const percentage = ((val - min) / (max - min)) * 100;
  // Calculate the pixel position within the track
  const trackWidth = slider.clientWidth; // after rotation, this is the height
  const thumbOffset = (percentage / 100) * trackWidth;
  // Position label centered on thumb, then translate back to align with original axis
  // After -90deg rotation, X becomes Y, so we use `top` to position vertically
  const labelTop = thumbOffset - label.clientWidth / 2;
  label.style.top = `${labelTop}px`;
}

// Update the track fill gradient based on current value
function updateSliderTrackFill(slider: HTMLInputElement, value: number, min: number, max: number): void {
  const percentage = ((value - min) / (max - min)) * 100;
  slider.style.setProperty("--track-fill", `${percentage}%`);
  // Also update the label position
  const labelId = slider.id + "-display";
  const label = document.getElementById(labelId);
  if (label) {
    updateSliderLabelPosition(slider, label);
  }
}


requestAnimationFrame(frame);
