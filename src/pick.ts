// Headless ray construction, Amanatides–Woo grid march, pick list, depth index.
// No DOM access. Reuses buffers; no per-frame allocation.

export interface Ray {
  readonly origin: Float64Array; // [x, y, z]
  readonly dir: Float64Array;    // [x, y, z]
}

export interface PickList {
  readonly cells: Int32Array; // flattened [gx,gy,gz] triples, length = 3 * count
  readonly count: number;
  depthIndex: number; // mutable cursor into the list
}

// Scratch buffers reused across calls.
const SCRATCH_RAY_ORIGIN = new Float64Array(3);
const SCRATCH_RAY_DIR = new Float64Array(3);
const SCRATCH_ENTRY_POINT = new Float64Array(3);
let cellBuffer: Int32Array = new Int32Array(3 * 1024); // grows on demand

function ensureCellCapacity(minCells: number): void {
  const needed = 3 * minCells;
  if (cellBuffer.length < needed) {
    let newLen = cellBuffer.length;
    while (newLen < needed) newLen *= 2;
    cellBuffer = new Int32Array(newLen);
  }
}

function inBounds(gx: number, gy: number, gz: number, N: number): boolean {
  return gx >= 0 && gx < N && gy >= 0 && gy < N && gz >= 0 && gz < N;
}

// Compute the intersection of the ray with the axis-aligned box [0, N)^3.
// Returns the entry point and the first cell inside the box, or null if no intersection.
function computeEntry(ray: Ray, N: number): { point: Float64Array; cell: [number, number, number]; } | null {
  const origin = ray.origin;
  const dir = ray.dir;
  let tEnter = -Infinity;
  let tExit = Infinity;

  for (let axis = 0; axis < 3; axis++) {
    const o = origin[axis]!;
    const d = dir[axis]!;
    if (d === 0) {
      // Parallel: if origin is outside the slab, no intersection.
      if (o < 0 || o > N) {
        return null;
      }
      // else, slab is infinite along this axis; tEnter/tExit unaffected.
      continue;
    }
    const t0 = (0 - o) / d;
    const t1 = (N - o) / d;
    const tNear = Math.min(t0, t1);
    const tFar = Math.max(t0, t1);
    if (tNear > tEnter) tEnter = tNear;
    if (tFar < tExit) tExit = tFar;
  }

  // If the entering t is greater than the exiting t, the ray misses the box.
  if (tEnter > tExit) return null;
  // If the entire intersection is behind the ray origin (tExit < 0), ignore.
  if (tExit < 0) return null;
  // If tEnter is negative, the ray starts inside the box; start at t = 0.
  if (tEnter < 0) tEnter = 0;

  // Compute entry point coordinates.
  const point = SCRATCH_ENTRY_POINT;
  point[0] = origin[0]! + tEnter * dir[0]!;
  point[1] = origin[1]! + tEnter * dir[1]!;
  point[2] = origin[2]! + tEnter * dir[2]!;

  // Determine the cell indices (0 <= index < N).
  let gx = Math.floor(point[0]);
  let gy = Math.floor(point[1]);
  let gz = Math.floor(point[2]);
  if (gx < 0) gx = 0;
  if (gy < 0) gy = 0;
  if (gz < 0) gz = 0;
  if (gx >= N) gx = N - 1;
  if (gy >= N) gy = N - 1;
  if (gz >= N) gz = N - 1;

  return { point, cell: [gx, gy, gz] };
}

// Build an object-space ray from the camera through the cursor.
// The camera is positioned at cube center (N/2, N/2, N/2) offset by -f along the view axis.
// Uses the transpose of the rotation matrix to invert the rotation.
// This ensures the ray passes through the cube center when the cursor is at screen center.
function buildRayImpl(
  cursorScreen: Float64Array,
  center: Float64Array,
  scale: number,
  f: number,
  rotation: Float64Array,
  N: number,
  outOrigin: Float64Array,
  outDir: Float64Array
): void {
  const r = rotation;
  const r00 = r[0]!, r01 = r[1]!, r02 = r[2]!;
  const r10 = r[3]!, r11 = r[4]!, r12 = r[5]!;
  const r20 = r[6]!, r21 = r[7]!, r22 = r[8]!;

  // Cursor offset from screen center in normalized view-space coordinates
  const a = (cursorScreen[0]! - center[0]!) / (scale * f);
  const c = (center[1]! - cursorScreen[1]!) / (scale * f);

  // Camera position: cube center + R^T * (0, 0, -f)
  const cx = N / 2, cy = N / 2, cz = N / 2;
  outOrigin[0] = r20 * (-f) + cx;
  outOrigin[1] = r21 * (-f) + cy;
  outOrigin[2] = r22 * (-f) + cz;

  // Ray direction: R^T * (a, c, 1) (transform view-space direction to object space)
  outDir[0] = r00 * a + r10 * c + r20 * 1;
  outDir[1] = r01 * a + r11 * c + r21 * 1;
  outDir[2] = r02 * a + r12 * c + r22 * 1;
}

export function buildRay(
  cursorScreen: Float64Array,
  center: Float64Array,
  scale: number,
  f: number,
  rotation: Float64Array,
  N: number,
  out: { origin: Float64Array; dir: Float64Array } = { origin: SCRATCH_RAY_ORIGIN, dir: SCRATCH_RAY_DIR }
): Ray {
  buildRayImpl(cursorScreen, center, scale, f, rotation, N, out.origin, out.dir);
  return out as Ray;
}

export function createPickList(ray: Ray, N: number): PickList {
  const maxCells = 3 * N - 2;
  ensureCellCapacity(N);
  const entry = computeEntry(ray, N);
  if (!entry) {
    return { cells: new Int32Array(0), count: 0, depthIndex: 0 };
  }

  const { point, cell } = entry;
  let gx = cell[0]!, gy = cell[1]!, gz = cell[2]!;
  const dir = ray.dir;

  // Compute initial tMax and tDelta for each axis.
  const tMax = [0, 0, 0];
  const tDelta = [0, 0, 0];
  for (let axis = 0; axis < 3; axis++) {
    const d = dir[axis]!;
    if (d > 0) {
      tMax[axis] = (cell[axis]! + 1 - point[axis]!) / d;
      tDelta[axis] = 1 / d;
    } else if (d < 0) {
      tMax[axis] = (cell[axis]! - point[axis]!) / d; // d negative, result positive
      tDelta[axis] = 1 / -d;
    } else {
      tMax[axis] = Infinity;
      tDelta[axis] = Infinity;
    }
  }

  let count = 0;
  while (count < maxCells) {
    if (!inBounds(gx, gy, gz, N)) break;

    // Append current cell.
    cellBuffer[count * 3 + 0] = gx;
    cellBuffer[count * 3 + 1] = gy;
    cellBuffer[count * 3 + 2] = gz;
    count++;

    // Find axis with smallest tMax.
    let axis = 0;
    if (tMax[1]! < tMax[axis]!) axis = 1;
    if (tMax[2]! < tMax[axis]!) axis = 2;
    if (tMax[axis] === Infinity) break;

    // Step to next cell along that axis.
    const d = dir[axis]!;
    if (d > 0) {
      if (axis === 0) gx++; else if (axis === 1) gy++; else gz++;
    } else if (d < 0) {
      if (axis === 0) gx--; else if (axis === 1) gy--; else gz--;
    }
    tMax[axis] = tMax[axis]! + tDelta[axis]!;
  }

  return {
    cells: cellBuffer.subarray(0, count * 3),
    count: count,
    depthIndex: 0,
  };
}

export function setDepthIndex(pick: PickList, delta: number): void {
  let newIndex = pick.depthIndex + delta;
  if (newIndex < 0) newIndex = 0;
  else if (newIndex >= pick.count) newIndex = pick.count - 1;
  pick.depthIndex = newIndex;
}

export function resetDepthIndex(pick: PickList): void {
  pick.depthIndex = 0;
}

export function getPickedCell(pick: PickList): { gx: number; gy: number; gz: number } | null {
  if (pick.count === 0) return null;
  const i = pick.depthIndex * 3;
  return { gx: pick.cells[i + 0]!, gy: pick.cells[i + 1]!, gz: pick.cells[i + 2]! };
}
