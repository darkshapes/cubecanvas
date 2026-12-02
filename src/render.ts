// src/render.ts
// Rendering module for CubeCanvas. No allocation inside the frame loop.
// Preallocates scratch buffers and reuses them.

import { project } from "./projection.ts";
import type { Mat3 } from "./projection.ts";

// Vertex multipliers for the 8 corners of the cube (0 or 1 multiplied by N)
const CORNER_MULTIPLIERS: [number, number, number][] = [
  [0,0,0], [1,0,0], [0,1,0], [1,1,0],
  [0,0,1], [1,0,1], [0,1,1], [1,1,1]
];

// Edge definitions: pairs of indices into the corner list
const EDGE_PAIRS: [number, number][] = [
  [0,1], [0,2], [0,4],
  [1,3], [1,5],
  [2,3], [2,6],
  [3,7],
  [4,5], [4,6],
  [5,7],
  [6,7]
];

// Candidate face definitions (6 faces of a cell)
const CANDIDATE_FACE_DEFS: { axis: 0|1|2; side: -1|1 }[] = [
  { axis: 0, side: -1 }, { axis: 0, side: 1 },
  { axis: 1, side: -1 }, { axis: 1, side: 1 },
  { axis: 2, side: -1 }, { axis: 2, side: 1 }
];

// Scratch buffers (reused each frame)
const scratchP = new Float64Array(3);
const scratchOut = new Float64Array(2);
const cornerCoords = new Float64Array(24); // 8 * 3
const cornerDepths = new Float64Array(8);
const faceVertBuffer = new Float64Array(12);
const candidateFaces: { axis: 0|1|2; side: -1|1; shared: boolean; depth: number }[] = (() => {
  const arr = new Array(6);
  for (let i = 0; i < 6; i++) {
    arr[i] = { axis: 0, side: -1, shared: false, depth: 0 };
  }
  return arr;
})();

let nearCornerCount = 0;
// Screen-space positions of the 4 near-facing corners (updated each frame)
/** Point-in-polygon using ray casting (even-odd rule). */
export function isPointInNearPolygon(sx: number, sy: number): boolean {
  let inside = false;
  for (let i = 0, j = nearCornerCount - 1; i < nearCornerCount; j = i++) {
    const xi = nearCornerScreenCoords[i * 2]!, yi = nearCornerScreenCoords[i * 2 + 1]!;
    const xj = nearCornerScreenCoords[j * 2]!, yj = nearCornerScreenCoords[j * 2 + 1]!;
    if (((yi > sy) !== (yj > sy)) && (sx < (xj - xi) * (sy - yi) / (yj - yi) + xi)) {
      inside = !inside;
    }
  }
  return inside;
}
let min4Buffer: [number, number, number, number] = [Infinity, Infinity, Infinity, Infinity];
const farEdgeIndices = new Int16Array(12);
const nearEdgeIndices = new Int16Array(12);
let farEdgeCount = 0;
let nearEdgeCount = 0;
const nearCornerScreenCoords = new Float64Array(8); // [sx0,sy0, sx1,sy1, sx2,sy2, sx3,sy3]

/**
 * Render the cube and interactive overlays.
 * @param state Rendering state (all fields are reused across frames, no allocation here)
 */
export function render(state: {
  ctx: CanvasRenderingContext2D;
  width: number;    // canvas clientWidth
  height: number;   // canvas clientHeight
  N: number;
  occupied: Uint8Array;
  faces: readonly { gx: number; gy: number; gz: number; axis: 0|1|2; side: -1|1 }[]; // placed faces, sorted far-to-nearest (descending depth)
  pickCount: number;
  pickDepthIndex: number;
  pickCells: Int32Array; // flattened [gx,gy,gz]
  projectionCenter: Float64Array; // [cx, cy]
  scale: number;
  f: number;
  rotation: Float64Array; // 3x3 row-major
  yaw: number;
  pitch: number;
  roll: number;
  debug: boolean;
}): void {
  const {
    ctx,
    N,
    occupied,
    faces,
    pickCount,
    pickDepthIndex,
    pickCells,
    projectionCenter,
    scale,
    f,
    rotation,
  } = state;

  // View-axis direction: third row of rotation matrix (object-space direction of increasing view-space z)
  const vx = rotation[6]!, vy = rotation[7]!, vz = rotation[8]!;

  // Helper: project an object-space point to screen coords (CSS pixels)
  function projectPoint(x: number, y: number, z: number): Float64Array {
    scratchP[0] = x; scratchP[1] = y; scratchP[2] = z;
    return project(scratchP, projectionCenter, scale, f, rotation, N, scratchOut);
  }

  // Helper: fill faceVertBuffer with the 4 vertices of a face (in object space)
  function fillFaceVertices(face: { gx: number; gy: number; gz: number; axis: 0|1|2; side: -1|1 }): void {
    const { gx, gy, gz, axis, side } = face;
    let offset = 0;
    if (axis === 0) {
      const x = side === 1 ? gx + 1 : gx;
      faceVertBuffer[offset++] = x; faceVertBuffer[offset++] = gy;   faceVertBuffer[offset++] = gz;
      faceVertBuffer[offset++] = x; faceVertBuffer[offset++] = gy+1; faceVertBuffer[offset++] = gz;
      faceVertBuffer[offset++] = x; faceVertBuffer[offset++] = gy+1; faceVertBuffer[offset++] = gz+1;
      faceVertBuffer[offset++] = x; faceVertBuffer[offset++] = gy;   faceVertBuffer[offset++] = gz+1;
    } else if (axis === 1) {
      const y = side === 1 ? gy + 1 : gy;
      faceVertBuffer[offset++] = gx;   faceVertBuffer[offset++] = y; faceVertBuffer[offset++] = gz;
      faceVertBuffer[offset++] = gx+1; faceVertBuffer[offset++] = y; faceVertBuffer[offset++] = gz;
      faceVertBuffer[offset++] = gx+1; faceVertBuffer[offset++] = y; faceVertBuffer[offset++] = gz+1;
      faceVertBuffer[offset++] = gx;   faceVertBuffer[offset++] = y; faceVertBuffer[offset++] = gz+1;
    } else {
      const z = side === 1 ? gz + 1 : gz;
      faceVertBuffer[offset++] = gx;   faceVertBuffer[offset++] = gy; faceVertBuffer[offset++] = z;
      faceVertBuffer[offset++] = gx+1; faceVertBuffer[offset++] = gy; faceVertBuffer[offset++] = z;
      faceVertBuffer[offset++] = gx+1; faceVertBuffer[offset++] = gy+1; faceVertBuffer[offset++] = z;
      faceVertBuffer[offset++] = gx;   faceVertBuffer[offset++] = gy+1; faceVertBuffer[offset++] = z;
    }
  }

  // Precompute the 8 corner coordinates and their depths
  for (let i = 0; i < 8; i++) {
    const mx = CORNER_MULTIPLIERS[i]![0]!;
    const my = CORNER_MULTIPLIERS[i]![1]!;
    const mz = CORNER_MULTIPLIERS[i]![2]!;
    const x = mx * N;
    const y = my * N;
    const z = mz * N;
    cornerCoords[i*3+0] = x;
    cornerCoords[i*3+1] = y;
    cornerCoords[i*3+2] = z;
    cornerDepths[i] = x*vx! + y*vy! + z*vz!;
  }

  // Determine far and near edges
  let nearFaceDepth: number | null = null;

  if (faces.length > 0) {
    // Compute the minimum depth among placed face centers
    let minDepth = Infinity;
    for (const face of faces) {
      // Compute face center
      const { gx, gy, gz, axis, side } = face;
      let cx = gx, cy = gy, cz = gz;
      if (axis === 0) cx += side === 1 ? 1 : 0;
      else if (axis === 1) cy += side === 1 ? 1 : 0;
      else cz += side === 1 ? 1 : 0;
      if (axis !== 0) cx += 0.5;
      if (axis !== 1) cy += 0.5;
      if (axis !== 2) cz += 0.5;
      const depth = cx*vx! + cy*vy! + cz*vz!;
      if (depth < minDepth) minDepth = depth;
    }
    nearFaceDepth = minDepth;
  }

  // Classify edges into far and near
  farEdgeCount = 0;
  nearEdgeCount = 0;

  if (nearFaceDepth !== null) {
    for (let e = 0; e < EDGE_PAIRS.length; e++) {
      const pair = EDGE_PAIRS[e]!;
      const i1 = pair[0]!, i2 = pair[1]!;
      const d1 = cornerDepths[i1]!;
      const d2 = cornerDepths[i2]!;
      const mid = (d1 + d2) * 0.5;
      if (mid < nearFaceDepth) {
        nearEdgeIndices[nearEdgeCount++] = e;
      } else {
        farEdgeIndices[farEdgeCount++] = e;
      }
    }
  } else {
    // No placed faces: use heuristic: near edges are those whose both endpoints are among the 4 corners with smallest depth.
    // Find the 4th smallest depth (threshold). Edges with both endpoints having depth <= threshold are near.
    // Reset min4Buffer to Infinity
    min4Buffer = [Infinity, Infinity, Infinity, Infinity];
    // Find the four smallest depths from cornerDepths
    for (let i = 0; i < 8; i++) {
      const d = cornerDepths[i]!;
      if (d < min4Buffer[0]) {
        min4Buffer[3] = min4Buffer[2];
        min4Buffer[2] = min4Buffer[1];
        min4Buffer[1] = min4Buffer[0];
        min4Buffer[0] = d;
      } else if (d < min4Buffer[1]) {
        min4Buffer[3] = min4Buffer[2];
        min4Buffer[2] = min4Buffer[1];
        min4Buffer[1] = d;
      } else if (d < min4Buffer[2]) {
        min4Buffer[3] = min4Buffer[2];
        min4Buffer[2] = d;
      } else if (d < min4Buffer[3]) {
        min4Buffer[3] = d;
      }
    }
    const threshold = min4Buffer[3];
    for (let e = 0; e < EDGE_PAIRS.length; e++) {
      const pair = EDGE_PAIRS[e]!;
      const i1 = pair[0]!, i2 = pair[1]!;
      const d1 = cornerDepths[i1]!;
      const d2 = cornerDepths[i2]!;
      if (d1 <= threshold && d2 <= threshold) {
        nearEdgeIndices[nearEdgeCount++] = e;
      } else {
        farEdgeIndices[farEdgeCount++] = e;
      }
    }
  }

  // 1. Draw far shell edges in one path
  if (farEdgeCount > 0) {
    ctx.beginPath();
    for (let i = 0; i < farEdgeCount; i++) {
      const e = farEdgeIndices[i]!;
      const pair = EDGE_PAIRS[e]!;
      const i1 = pair[0]!, i2 = pair[1]!;
      const x1 = cornerCoords[i1*3+0]!, y1 = cornerCoords[i1*3+1]!, z1 = cornerCoords[i1*3+2]!;
      const x2 = cornerCoords[i2*3+0]!, y2 = cornerCoords[i2*3+1]!, z2 = cornerCoords[i2*3+2]!;
      const p1 = projectPoint(x1, y1, z1);
      const sx1 = p1[0]!, sy1 = p1[1]!;
      const p2 = projectPoint(x2, y2, z2);
      const sx2 = p2[0]!, sy2 = p2[1]!;
      ctx.moveTo(sx1, sy1);
      ctx.lineTo(sx2, sy2);
    }
    ctx.strokeStyle = "rgba(255,255,255,0.6)";
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  // 2. Draw opaque placed faces (far to near order). The faces array is assumed sorted far-to-nearest (descending depth).
  for (const face of faces) {
    fillFaceVertices(face);
    const p0 = projectPoint(faceVertBuffer[0]!, faceVertBuffer[1]!, faceVertBuffer[2]!);
    const x0 = p0[0]!, y0 = p0[1]!;
    const p1 = projectPoint(faceVertBuffer[3]!, faceVertBuffer[4]!, faceVertBuffer[5]!);
    const x1 = p1[0]!, y1 = p1[1]!;
    const p2 = projectPoint(faceVertBuffer[6]!, faceVertBuffer[7]!, faceVertBuffer[8]!);
    const x2 = p2[0]!, y2 = p2[1]!;
    const p3 = projectPoint(faceVertBuffer[9]!, faceVertBuffer[10]!, faceVertBuffer[11]!);
    const x3 = p3[0]!, y3 = p3[1]!;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.lineTo(x3, y3);
    ctx.closePath();
    ctx.fillStyle = "rgba(200,200,200,1)";
    ctx.fill();
  }

  if (nearEdgeCount > 0) {
    // Collect unique near-corner screen positions from near edges
    nearCornerCount = 0;
    for (let i = 0; i < nearEdgeCount; i++) {
      const e = nearEdgeIndices[i]!;
      const pair = EDGE_PAIRS[e]!;
      const i1 = pair[0]!, i2 = pair[1]!;
      const x1 = cornerCoords[i1*3+0]!, y1 = cornerCoords[i1*3+1]!, z1 = cornerCoords[i1*3+2]!;
      const x2 = cornerCoords[i2*3+0]!, y2 = cornerCoords[i2*3+1]!, z2 = cornerCoords[i2*3+2]!;
      const p1 = projectPoint(x1, y1, z1);
      const sx1 = p1[0]!, sy1 = p1[1]!;
      const p2 = projectPoint(x2, y2, z2);
      const sx2 = p2[0]!, sy2 = p2[1]!;
      // Add sx1,sy1 if not already present (simple linear search, 4 is small)
      let has1 = false, has2 = false;
      outer: for (let k = 0; k < nearCornerCount; k++) {
        if (nearCornerScreenCoords[k*2] === sx1 && nearCornerScreenCoords[k*2+1] === sy1) { has1 = true; }
        if (nearCornerScreenCoords[k*2] === sx2 && nearCornerScreenCoords[k*2+1] === sy2) { has2 = true; }
      // k loop body ends, closing brace after the two if blocks
      if (!has1 && nearCornerCount < 4) {
        nearCornerScreenCoords[nearCornerCount*2] = sx1;
        nearCornerScreenCoords[nearCornerCount*2+1] = sy1;
        nearCornerCount++;
      }
      if (!has2 && nearCornerCount < 4) {
        nearCornerScreenCoords[nearCornerCount*2] = sx2;
        nearCornerScreenCoords[nearCornerCount*2+1] = sy2;
        nearCornerCount++;
      }
    }
    }
    ctx.beginPath();
    for (let i = 0; i < nearEdgeCount; i++) {
      const e = nearEdgeIndices[i]!;
      const pair = EDGE_PAIRS[e]!;
      const i1 = pair[0]!, i2 = pair[1]!;
      const x1 = cornerCoords[i1*3+0]!, y1 = cornerCoords[i1*3+1]!, z1 = cornerCoords[i1*3+2]!;
      const x2 = cornerCoords[i2*3+0]!, y2 = cornerCoords[i2*3+1]!, z2 = cornerCoords[i2*3+2]!;
      const p1 = projectPoint(x1, y1, z1);
      const sx1 = p1[0]!, sy1 = p1[1]!;
      const p2 = projectPoint(x2, y2, z2);
      const sx2 = p2[0]!, sy2 = p2[1]!;
      ctx.moveTo(sx1, sy1);
      ctx.lineTo(sx2, sy2);
    }
    ctx.strokeStyle = "rgba(255,255,255,1)";
    ctx.lineWidth = 1;
    ctx.stroke();
  } else {
    // No near edges — reset corner count so hit test returns false
    nearCornerCount = 0;
  }

  // 4. Guidelines + ghost preview (only if there is a candidate cell)
  if (pickCount > 0 && pickDepthIndex < pickCount) {
    const i = pickDepthIndex * 3;
    const gx = pickCells[i + 0]!;
    const gy = pickCells[i + 1]!;
    const gz = pickCells[i + 2]!;
    const cx = gx + 0.5, cy = gy + 0.5, cz = gz + 0.5;

    // Helper to check occupancy
    function isOccupied(nx: number, ny: number, nz: number): boolean {
      if (nx < 0 || nx >= N || ny < 0 || ny >= N || nz < 0 || nz >= N) return false;
      return occupied[(nz * N + ny) * N + nx] === 1;
    }

    // Draw guidelines: lines from candidate center to shell walls along x, y, and z.
    // Green when a click would place (cell is empty), red when it would erase (cell is occupied).
    const candidateOccupied = occupied[(gz * N + gy) * N + gx] === 1;
    ctx.strokeStyle = candidateOccupied ? "rgba(204,51,17,0.9)" : "rgba(0,153,136,0.9)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    // X axis lines
    const pMinX = projectPoint(0, cy, cz);
    const mx1 = pMinX[0]!, my1 = pMinX[1]!;
    const pCenter = projectPoint(cx, cy, cz);
    const mx2 = pCenter[0]!, my2 = pCenter[1]!;
    const pMaxX = projectPoint(N, cy, cz);
    const mx3 = pMaxX[0]!, my3 = pMaxX[1]!;
    ctx.moveTo(mx1, my1);
    ctx.lineTo(mx2, my2);
    ctx.moveTo(mx2, my2);
    ctx.lineTo(mx3, my3);
    // Y axis lines
    const pMinY = projectPoint(cx, 0, cz);
    const mx4 = pMinY[0]!, my4 = pMinY[1]!;
    const pMaxY = projectPoint(cx, N, cz);
    const mx5 = pMaxY[0]!, my5 = pMaxY[1]!;
    ctx.moveTo(mx4, my4);
    ctx.lineTo(mx2, my2);
    ctx.moveTo(mx2, my2);
    ctx.lineTo(mx5, my5);
    // Z axis lines
    const pMinZ = projectPoint(cx, cy, 0);
    const mx6 = pMinZ[0]!, my6 = pMinZ[1]!;
    const pMaxZ = projectPoint(cx, cy, N);
    const mx7 = pMaxZ[0]!, my7 = pMaxZ[1]!;
    ctx.moveTo(mx6, my6);
    ctx.lineTo(mx2, my2);
    ctx.moveTo(mx2, my2);
    ctx.lineTo(mx7, my7);
    ctx.stroke();

    // Build candidate faces (6) with shared flag and depth.
    for (let idx = 0; idx < 6; idx++) {
      const def = CANDIDATE_FACE_DEFS[idx]!;
      const axis = def.axis, side = def.side;
      // Neighbor cell
      let nx = gx, ny = gy, nz = gz;
      if (axis === 0) nx += side;
      else if (axis === 1) ny += side;
      else nz += side;
      const shared = isOccupied(nx, ny, nz);
      // Face center depth
      let cx = gx, cy = gy, cz = gz;
      if (axis === 0) cx += side === 1 ? 1 : 0;
      if (axis === 1) cy += side === 1 ? 1 : 0;
      if (axis === 2) cz += side === 1 ? 1 : 0;
      if (axis !== 0) cx += 0.5;
      if (axis !== 1) cy += 0.5;
      if (axis !== 2) cz += 0.5;
      const depth = cx*vx! + cy*vy! + cz*vz!;
      candidateFaces[idx] = { axis, side, shared, depth };
    }
    // Sort candidateFaces by depth descending (far first)
    for (let i = 0; i < 6; i++) {
      let maxIdx = i;
      for (let j = i+1; j < 6; j++) {
        if (candidateFaces[j]!.depth > candidateFaces[maxIdx]!.depth) maxIdx = j;
      }
      if (maxIdx !== i) {
      const temp = candidateFaces[i]!;
        candidateFaces[i] = candidateFaces[maxIdx]!;
        candidateFaces[maxIdx] = temp;
      }
    }
    // Draw candidate faces
    for (let idx = 0; idx < 6; idx++) {
      const face = candidateFaces[idx]!;
      fillFaceVertices({ gx, gy, gz, axis: face.axis, side: face.side });
      const p0 = projectPoint(faceVertBuffer[0]!, faceVertBuffer[1]!, faceVertBuffer[2]!);
      const x0 = p0[0]!, y0 = p0[1]!;
      const p1 = projectPoint(faceVertBuffer[3]!, faceVertBuffer[4]!, faceVertBuffer[5]!);
      const x1 = p1[0]!, y1 = p1[1]!;
      const p2 = projectPoint(faceVertBuffer[6]!, faceVertBuffer[7]!, faceVertBuffer[8]!);
      const x2 = p2[0]!, y2 = p2[1]!;
      const p3 = projectPoint(faceVertBuffer[9]!, faceVertBuffer[10]!, faceVertBuffer[11]!);
      const x3 = p3[0]!, y3 = p3[1]!;
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.lineTo(x3, y3);
      ctx.closePath();
      if (face.shared) {
        ctx.fillStyle = "rgba(255,255,0,0.3)";
      } else {
        ctx.fillStyle = "rgba(200,200,255,0.15)";
      }
      ctx.fill();
    }
    // Draw candidate cube outline
    ctx.strokeStyle = "rgba(255,255,255,0.8)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let e = 0; e < EDGE_PAIRS.length; e++) {
      const pair = EDGE_PAIRS[e]!;
      const i1 = pair[0]!, i2 = pair[1]!;
      const x1 = gx + CORNER_MULTIPLIERS[i1]![0]!, y1 = gy + CORNER_MULTIPLIERS[i1]![1]!, z1 = gz + CORNER_MULTIPLIERS[i1]![2]!;
      const x2 = gx + CORNER_MULTIPLIERS[i2]![0]!, y2 = gy + CORNER_MULTIPLIERS[i2]![1]!, z2 = gz + CORNER_MULTIPLIERS[i2]![2]!;
      const p1 = projectPoint(x1, y1, z1);
      const sx1 = p1[0]!, sy1 = p1[1]!;
      const p2 = projectPoint(x2, y2, z2);
      const sx2 = p2[0]!, sy2 = p2[1]!;
      ctx.moveTo(sx1, sy1);
      ctx.lineTo(sx2, sy2);
    }
    ctx.stroke();
  }

}
