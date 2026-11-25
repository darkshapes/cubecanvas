// Ray construction and the Amanatides–Woo grid march. No DOM, no rendering: headless-testable.

import { normalizeN } from "./lattice.ts";
import { rotateInverse, unproject, type Mat3, type Vec2, type Vec3 } from "./projection.ts";

/** Object-space ray: the point at parameter `t` is `origin + t * direction`; `direction` is unit length, so `t` counts cells. */
export type Ray = { origin: Vec3; direction: Vec3 };

/** The cursor's ray, plus whether the cursor lies inside the viewport (R7 clears the preview once it leaves). */
export type PointerRay = Ray & { insideViewport: boolean };

/** Cell coordinate triple; `out` params keep the frame loop allocation-free (R10). */
export type Cell = { gx: number; gy: number; gz: number };

/**
 * Caller-owned pick list (R5, R10): crossed cells as `gx, gy, gz` triplets in near-to-far order, `count` of them.
 * `tMax`/`tDelta` are the march's boundary times from the entry cell — `Infinity` where a direction component is
 * zero, never `NaN` — and `count` is `0` when the ray misses the volume.
 */
export type PickList = {
  /** Crossed cells as `[gx, gy, gz]` triplets, near to far. */
  cells: Int32Array;
  /** Cells written by the last march; `0` for a miss, never above `3N - 2`. */
  count: number;
  /** Parameter of the next cell boundary per axis, measured from the ray origin. */
  tMax: [number, number, number];
  /** Parameter cost of one cell along each axis. */
  tDelta: [number, number, number];
};

/** Past or exactly on a cell boundary by this much; keeps an entry landing on a cell face resolving to the cell entered. */
const EPS = 1e-12;

/** Relative slack on a boundary comparison, so a ray crossing an edge or corner advances all its axes together. */
const TIE_TOLERANCE = 2 ** -45;

/** A ray cannot cross more than `3N - 2` cells of an `N³` lattice (R5): the march's hard cap and the buffer size. */
export function maxPickCells(n: number): number {
  return 3 * normalizeN(n) - 2;
}

/** A pick list sized for `N`, so a full march reuses it across every frame (R10). */
export function createPickList(n = 16): PickList {
  return {
    cells: new Int32Array(maxPickCells(n) * 3),
    count: 0,
    tMax: [Infinity, Infinity, Infinity],
    tDelta: [Infinity, Infinity, Infinity],
  };
}

/** A scratch pointer ray for the frame loop; `rayFromPointer` writes into one instead of allocating (R10). */
export function createPointerRay(): PointerRay {
  return {
    origin: { x: 0, y: 0, z: 0 },
    direction: { x: 0, y: 0, z: 1 },
    insideViewport: false,
  };
}

// Module scratch, reused across calls: the frame loop must not allocate (R10), and nothing here is reentered.
const cameraInObject = { x: 0, y: 0, z: 0 };
const pointerOnPlane = { x: 0, y: 0, z: 0 };

/**
 * The cursor's object-space ray (R5): the projection divides by `f + vz`, so view-space `z = -focal` is the
 * vanishing point and the camera sits there. The ray runs from that camera through the object point
 * `unproject` resolves the pointer to, on the plane through the shell centre at view-space depth `0`.
 * Every point of the returned ray projects back to `pointer`, which is the test's handle on it.
 *
 * `viewW`/`viewH` are the viewport the pointer belongs to, in the same CSS pixels as `pointer` and `center`;
 * `insideViewport` reports whether the cursor is still over the canvas, since a ray from a cursor that has
 * left the canvas must not keep previewing cells (R7).
 */
export function rayFromPointer(
  matrix: Mat3,
  center: Vec2,
  scale: number,
  focal: number,
  pointer: Vec2,
  viewW: number,
  viewH: number,
  out: PointerRay = createPointerRay(),
): PointerRay {
  cameraInObject.x = 0;
  cameraInObject.y = 0;
  cameraInObject.z = -focal;
  rotateInverse(matrix, cameraInObject, out.origin);
  unproject(matrix, center, scale, focal, pointer, pointerOnPlane);

  const dx = pointerOnPlane.x - out.origin.x;
  const dy = pointerOnPlane.y - out.origin.y;
  const dz = pointerOnPlane.z - out.origin.z;
  const length = Math.hypot(dx, dy, dz);
  if (length > 0 && Number.isFinite(length)) {
    out.direction.x = dx / length;
    out.direction.y = dy / length;
    out.direction.z = dz / length;
  } else {
    // A degenerate viewport (`scale = 0`, phase 2's detached-canvas case) or a non-finite pointer must not
    // poison the march with NaN: fall back to the view axis, the orthographic limit through the cursor.
    out.direction.x = matrix[6];
    out.direction.y = matrix[7];
    out.direction.z = matrix[8];
    if (!isFiniteVec3(out.origin)) {
      out.origin.x = Number.isFinite(pointerOnPlane.x) ? pointerOnPlane.x : 0;
      out.origin.y = Number.isFinite(pointerOnPlane.y) ? pointerOnPlane.y : 0;
      out.origin.z = Number.isFinite(pointerOnPlane.z) ? pointerOnPlane.z : 0;
    }
  }

  out.insideViewport =
    pointer.x >= 0 && pointer.x <= viewW && pointer.y >= 0 && pointer.y <= viewH &&
    Number.isFinite(pointer.x) && Number.isFinite(pointer.y);
  return out;
}

function isFiniteVec3(p: Vec3): boolean {
  return Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z);
}

// A miss leaves no boundary state behind, so a stale tMax from a previous frame can never be read as real.
function noCells(out: PickList): PickList {
  out.count = 0;
  out.tMax[0] = out.tMax[1] = out.tMax[2] = Infinity;
  out.tDelta[0] = out.tDelta[1] = out.tDelta[2] = Infinity;
  return out;
}

/** Parameter at which the ray leaves `cell` along one axis, in lattice coordinates; `Infinity` for a parallel axis. */
function boundary(o: number, d: number, cell: number): number {
  if (d === 0) return Infinity;
  return ((d > 0 ? cell + 1 : cell) - o) / d;
}

/**
 * Amanatides–Woo march (R5): every cell of the `N³` lattice the ray crosses, near to far, into `out`.
 *
 * The lattice's cell origin is `object + N/2` (a cell `[gx,gy,gz]` spans `[gx,gx+1]³` in lattice coordinates,
 * while object space is already lattice-cell units with the shell centred on the origin), so the walk needs the
 * offset only: `tMax[axis] = (boundary[axis] - origin[axis]) / dir[axis]` from the ray origin, `tDelta[axis] =
 * 1 / |dir[axis]|`, and a zero component gets `Infinity` rather than `NaN` so that axis never steps.
 *
 * `cap` is the caller's limit, bounded by the hard `3N - 2` ceiling; `out.cells` grows on demand for a larger
 * `N`, never per frame (R10). A ray that misses the volume leaves `count` at `0`.
 */
export function march(ray: Ray, n: number, out: PickList, cap = maxPickCells(n)): PickList {
  const size = normalizeN(n);
  const half = size / 2;
  const ox = ray.origin.x + half;
  const oy = ray.origin.y + half;
  const oz = ray.origin.z + half;
  const dx = ray.direction.x;
  const dy = ray.direction.y;
  const dz = ray.direction.z;

  if (!Number.isFinite(ox) || !Number.isFinite(oy) || !Number.isFinite(oz) ||
    !Number.isFinite(dx) || !Number.isFinite(dy) || !Number.isFinite(dz) ||
    (dx === 0 && dy === 0 && dz === 0)) {
    // A NaN ray has no defined cells, and a zero direction never advances: report crossing nothing.
    return noCells(out);
  }

  const tDeltaX = dx === 0 ? Infinity : 1 / Math.abs(dx);
  const tDeltaY = dy === 0 ? Infinity : 1 / Math.abs(dy);
  const tDeltaZ = dz === 0 ? Infinity : 1 / Math.abs(dz);
  out.tDelta[0] = tDeltaX;
  out.tDelta[1] = tDeltaY;
  out.tDelta[2] = tDeltaZ;

  // Slab clip against `[0, size]` per axis: the first entry into the volume is where the walk starts. A ray
  // parallel to an axis and outside its slab never enters, and clipping the rest cannot rescue it.
  let tNear = -Infinity;
  let tFar = Infinity;
  if (dx === 0) {
    if (ox < 0 || ox >= size) return noCells(out);
  } else {
    const inv = 1 / dx;
    tNear = Math.max(tNear, Math.min(-ox * inv, (size - ox) * inv));
    tFar = Math.min(tFar, Math.max(-ox * inv, (size - ox) * inv));
  }
  if (dy === 0) {
    if (oy < 0 || oy >= size) return noCells(out);
  } else {
    const inv = 1 / dy;
    tNear = Math.max(tNear, Math.min(-oy * inv, (size - oy) * inv));
    tFar = Math.min(tFar, Math.max(-oy * inv, (size - oy) * inv));
  }
  if (dz === 0) {
    if (oz < 0 || oz >= size) return noCells(out);
  } else {
    const inv = 1 / dz;
    tNear = Math.max(tNear, Math.min(-oz * inv, (size - oz) * inv));
    tFar = Math.min(tFar, Math.max(-oz * inv, (size - oz) * inv));
  }

  // Nudging past an entry face hands the cell entered over from the face behind it, so an origin sitting exactly
  // on a boundary counts as entering. A zero-thickness intersection touches a boundary only and crosses no cell.
  const t0 = tNear >= 0 ? tNear + EPS : 0;
  if (!(tFar > t0)) return noCells(out);

  const stepX = dx > 0 ? 1 : dx < 0 ? -1 : 0;
  const stepY = dy > 0 ? 1 : dy < 0 ? -1 : 0;
  const stepZ = dz > 0 ? 1 : dz < 0 ? -1 : 0;

  // The nudge follows the direction, so an origin exactly on a cell face resolves to the cell entered, not the
  // one merely touched; clamping keeps an entry landing on the outer face inside the lattice.
  const t1 = t0 + EPS;
  let gx = clampCell(Math.floor(ox + dx * t1), size);
  let gy = clampCell(Math.floor(oy + dy * t1), size);
  let gz = clampCell(Math.floor(oz + dz * t1), size);

  let tMaxX = boundary(ox, dx, gx);
  let tMaxY = boundary(oy, dy, gy);
  let tMaxZ = boundary(oz, dz, gz);
  out.tMax[0] = tMaxX;
  out.tMax[1] = tMaxY;
  out.tMax[2] = tMaxZ;

  const needed = maxPickCells(size) * 3;
  if (out.cells.length < needed) out.cells = new Int32Array(needed);
  // A fractional cap means whole cells, so floor it: a limit of 2.5 must write 2 cells, not 3.
  const limit = Math.min(Math.floor(cap), needed / 3);

  let count = 0;
  while (count < limit) {
    const j = count * 3;
    out.cells[j] = gx;
    out.cells[j + 1] = gy;
    out.cells[j + 2] = gz;
    count++;
    if (count >= limit) break;

    // Advance every axis whose boundary comes at the same parameter. A ray crossing a lattice edge or corner
    // enters the diagonal cell through it; the cells merely touched at that point are not on the ray, and
    // stepping one axis at a time would list them.
    const tStep = Math.min(tMaxX, tMaxY, tMaxZ);
    if (!Number.isFinite(tStep)) break; // no boundary ahead: the remaining axes run parallel to the volume
    // Recomputed from the cell's own boundary, and compared with a tolerance: accumulating `tDelta` drifts,
    // and drift would break a real edge or corner crossing into separate steps that list point-touched cells.
    const tie = Math.abs(tStep) * TIE_TOLERANCE;
    if (tMaxX <= tStep + tie) {
      gx += stepX;
      tMaxX = boundary(ox, dx, gx);
    }
    if (tMaxY <= tStep + tie) {
      gy += stepY;
      tMaxY = boundary(oy, dy, gy);
    }
    if (tMaxZ <= tStep + tie) {
      gz += stepZ;
      tMaxZ = boundary(oz, dz, gz);
    }
    if (gx < 0 || gx >= size || gy < 0 || gy >= size || gz < 0 || gz >= size) break;
  }
  out.count = count;
  return out;
}

function clampCell(cell: number, size: number): number {
  return cell < 0 ? 0 : cell > size - 1 ? size - 1 : cell;
}

/** Read cell `i` of the pick list; `out` keeps the frame loop allocation-free (R10). A missing cell reads `-1`. */
export function cellAt(list: PickList, i: number, out: Cell = { gx: -1, gy: -1, gz: -1 }): Cell {
  if (i < 0 || i >= list.count) {
    out.gx = -1;
    out.gy = -1;
    out.gz = -1;
    return out;
  }
  const j = Math.floor(i) * 3;
  out.gx = list.cells[j] ?? -1;
  out.gy = list.cells[j + 1] ?? -1;
  out.gz = list.cells[j + 2] ?? -1;
  return out;
}

/**
 * Clamp the wheel-driven depth index into the pick list (R6). An empty list has no candidate, so it yields
 * `-1` rather than an index into nothing; fractional `i` floors and a non-finite `i` becomes `0`.
 */
export function clampDepthIndex(list: { count: number }, i: number): number {
  if (list.count <= 0) return -1;
  // NaN has no end to clamp toward; an infinite index falls to the end it points at.
  if (Number.isNaN(i)) return 0;
  return Math.min(Math.max(Math.floor(i), 0), list.count - 1);
}
