import { createLattice } from "./lattice.ts";
import { buildRotation, project, unproject, fitScale, clampFocal } from "./projection.ts";
import { buildRay, createPickList, setDepthIndex, resetDepthIndex, getPickedCell } from "./pick.ts";
import type { PickList } from "./pick.ts";
import { render } from "./render.ts";
import { updateDebugOverlay } from "./debug.ts";

// Configuration state (from UI or query params)
const config = (() => {
  const params = new URLSearchParams(window.location.search);
  return {
    N: Math.max(1, Number(params.get("n")) || 16),
    focal: Math.max(1, Number(params.get("focal")) || 24),
    spin: Math.max(0, Number(params.get("spin")) || 0.15),
    debug: params.has("debug") ? !(params.get("debug")?.startsWith("0") ?? false) : true,
    orbitOnDrag: !params.has("orbitOnDrag") || !(params.get("orbitOnDrag")?.startsWith("0") ?? false),
  };
})();

// DOM elements
const canvas = document.getElementById("cube") as HTMLCanvasElement | null;
const ctx = canvas?.getContext("2d") ?? null;
const crosshair = document.getElementById("crosshair") as HTMLDivElement;
const overlay = document.createElement("div") as HTMLDivElement;
overlay.style.cssText = "position:absolute;top:10px;right:10px;background:rgba(0,0,0,0.6);color:#0f0;padding:4px 6px;font:10px monospace;pointer-events:none;user-select:none;";
overlay.hidden = !config.debug;
document.body.appendChild(overlay);

// UI controls
const nInput = document.getElementById("n") as HTMLInputElement;
const focalInput = document.getElementById("focal") as HTMLInputElement;
const spinInput = document.getElementById("spin") as HTMLInputElement;
const debugCheckbox = document.getElementById("debug") as HTMLInputElement;
const resetButton = document.getElementById("reset") as HTMLButtonElement;

// Initialize controls from config
nInput.value = String(config.N);
focalInput.value = String(config.focal);
spinInput.value = String(config.spin);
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
let orbitAngleX = 0, orbitAngleY = 0;
let isOrbiting = false;
let orbitStartX = 0, orbitStartY = 0;
let canOrbit = false;
let isDragging = false;
let frames = 0, lastFpsTime = 0, fps = 0;
// Persisted depth index across pick list rebuilds
let currentDepthIndex = 0;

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
  canvas.width = w * dpr;
  canvas.height = h * dpr;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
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
  const ray = buildRay(screenPoint, projectionCenter, scale, f, rotation, rayScratch);
  const newPickList = createPickList(ray, lattice.N) as PickList;
  // Restore persisted depth index, clamped to new count
  if (newPickList.count > 0) {
    newPickList.depthIndex = Math.min(currentDepthIndex, newPickList.count - 1);
  } else {
    newPickList.depthIndex = 0;
  }
  pickList = newPickList;
  // Sync state to the new pick list's depth index
  currentDepthIndex = pickList.depthIndex;
}
rebuildPickList();

// Determine if a screen point (in device pixels) is inside the projected cube's bounding box.
function isInsideProjectedCube(sx: number, sy: number): boolean {
  const N = lattice.N;
  let minX = Infinity, maxX = -Infinity;
  let minY = Infinity, maxY = -Infinity;
  // Project the 8 corners of the cube (all combinations of 0 and N)
  for (let i = 0; i < 8; i++) {
    insideTestP[0] = (i & 1) ? N : 0;
    insideTestP[1] = (i & 2) ? N : 0;
    insideTestP[2] = (i & 4) ? N : 0;
    project(insideTestP, projectionCenter, scale, f, rotation, N, insideTestS);
    const px = insideTestS[0]!;
    const py = insideTestS[1]!;
    if (px < minX) minX = px;
    if (px > maxX) maxX = px;
    if (py < minY) minY = py;
    if (py > maxY) maxY = py;
  }
  return sx >= minX && sx <= maxX && sy >= minY && sy <= maxY;
}

// Get placed faces sorted far-to-nearest by depth (descending)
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
    ctx.clearRect(0, 0, canvas.clientWidth, canvas.clientHeight);
  }

  // Update rotation from spin (rad/s)
  yaw += config.spin * (1/60); // assume 60fps for spin step
  updateRotation();

  // Project cursor to screen point (for pick list)
  if (canvas) {
    const rect = canvas.getBoundingClientRect();
    const sx = cursorX - rect.left;
    const sy = cursorY - rect.top;
    screenPoint[0] = sx;
    screenPoint[1] = sy;
    rebuildPickList();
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
      fps
    );
  }

  requestAnimationFrame(frame);
}

// Input handling
if (canvas) {
  canvas.addEventListener("click", (e) => {
    if (isOrbiting) return; // ignore click if we just orbited
    if (!pickList || pickList.count === 0) return;
    const cell = getPickedCell(pickList);
    if (!cell) return;
    const { gx, gy, gz } = cell;
    const newState = lattice.toggle(gx, gy, gz);
    console.log(`Toggled (${gx},${gy},${gz}) → ${newState}`);
  });

  canvas.addEventListener("wheel", (e) => {
    e.preventDefault();
    if (!pickList || pickList.count === 0) return;
    let delta = 0;
    if (e.deltaY < 0) delta = 1;    // scroll up = move farther
    else if (e.deltaY > 0) delta = -1; // scroll down = move nearer
    // Update persisted depth and current pick list immediately
    currentDepthIndex = Math.max(0, Math.min(currentDepthIndex + delta, pickList.count - 1));
    pickList.depthIndex = currentDepthIndex;
  }, { passive: false });

  canvas.addEventListener("pointerdown", (e) => {
    isDragging = true;
    // Determine if starting outside the projected cube
    if (canvas) {
      const rect = canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      canOrbit = !isInsideProjectedCube(sx, sy);
    } else {
      canOrbit = false;
    }
    isOrbiting = false;
    orbitStartX = e.clientX;
    orbitStartY = e.clientY;
  });

  canvas.addEventListener("pointermove", (e) => {
    const dx = e.clientX - orbitStartX;
    const dy = e.clientY - orbitStartY;
    const dist = Math.hypot(dx, dy);
    if (isDragging && canOrbit && dist > 3) {
      isOrbiting = true;
      orbitAngleY += dx * 0.005;
      orbitAngleX += dy * 0.005;
      yaw = orbitAngleY;
      pitch = orbitAngleX;
      roll = 0;
    }
    // Update cursor position for pick list
    cursorX = e.clientX;
    cursorY = e.clientY;
  });

  canvas.addEventListener("pointerup", () => {
    isDragging = false;
    isOrbiting = false;
  });
}

// UI control changes
nInput.addEventListener("change", () => {
  let val = Math.max(1, Number(nInput.value) || 16);
  nInput.value = String(val);
  config.N = val;
  // Rebuild lattice
  lattice = createLattice(val);
  f = clampFocal(config.focal, lattice.N);
  scale = computeScale();
  rebuildPickList();
});

focalInput.addEventListener("change", () => {
  const val = Math.max(1, Number(focalInput.value) || 24);
  focalInput.value = String(val);
  config.focal = val;
  f = clampFocal(val, lattice.N);
  scale = computeScale();
  rebuildPickList();
});

spinInput.addEventListener("change", () => {
  const val = Math.max(0, Number(spinInput.value) || 0.15);
  spinInput.value = String(val);
  config.spin = val;
});

debugCheckbox.addEventListener("change", () => {
  config.debug = debugCheckbox.checked;
  overlay.hidden = !config.debug;
});

resetButton.addEventListener("click", () => {
  lattice = createLattice(config.N);
  f = clampFocal(config.focal, lattice.N);
  scale = computeScale();
  rebuildPickList();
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
  }
});

// Start animation loop
requestAnimationFrame(frame);
