// Object-space rotation, perspective projection, unprojection and the fit-scale derivation.
// No DOM, no rendering: headless-testable.

import { normalizeN } from "./lattice.ts";

/**
 * Row-major 3×3 rotation matrix `[r00 r01 r02 r10 r11 r12 r20 r21 r22]`.
 * A tuple keeps literal indexing typed as `number` under `noUncheckedIndexedAccess`, and callers
 * reuse one scratch matrix across frames instead of allocating per frame (R10).
 */
export type Mat3 = [number, number, number, number, number, number, number, number, number];

/** Screen point in CSS pixels; `y` grows downward. */
export type Vec2 = { x: number; y: number };

/** Point in object space, in lattice-cell units (the shell spans `[-N/2, N/2]³`). */
export type Vec3 = { x: number; y: number; z: number };

/** Focal distance is measured in lattice cells and must stay `>= 1.5 * N` to keep distortion mild (R2). */
export const MIN_FOCAL_RATIO = 1.5;

/** Fraction of the viewport the shell's shadow may occupy; `fitScale` targets it at every rotation (R2). */
export const FIT_FRACTION = 0.8;

/** The lattice owns the `N` invariant, so projection re-exports the single rule rather than restating it. */
export { normalizeN };

/** Focal floor in cells for the lattice `N` will actually have. */
export function minFocal(n: number): number {
  return MIN_FOCAL_RATIO * normalizeN(n);
}

/** Raise a requested focal to `1.5 * N`; never lower it. A non-focal value falls back to the floor. */
export function enforceFocal(focal: number, n: number): number {
  const floor = minFocal(n);
  return Number.isFinite(focal) ? Math.max(floor, focal) : floor;
}

/** Identity rotation. */
export function identityMatrix(): Mat3 {
  return [1, 0, 0, 0, 1, 0, 0, 0, 1];
}

/**
 * Write yaw about `y`, then pitch about `x`, then roll about `z`. Applied in object space, so each
 * axis is the cube's own frame and each new axis is rotated by the earlier ones: `R = Rz · Rx · Ry`.
 */
export function setRotation(matrix: Mat3, yaw: number, pitch: number, roll: number): void {
  const cy = Math.cos(yaw), sy = Math.sin(yaw);
  const cp = Math.cos(pitch), sp = Math.sin(pitch);
  const cr = Math.cos(roll), sr = Math.sin(roll);
  matrix[0] = cr * cy - sr * sp * sy;
  matrix[1] = -sr * cp;
  matrix[2] = cr * sy + sr * sp * cy;
  matrix[3] = sr * cy + cr * sp * sy;
  matrix[4] = cr * cp;
  matrix[5] = sr * sy - cr * sp * cy;
  matrix[6] = -cp * sy;
  matrix[7] = sp;
  matrix[8] = cp * cy;
}

/** `setRotation` for one-shot use; frame loops keep a scratch matrix (R10). */
export function rotationMatrix(yaw: number, pitch: number, roll: number): Mat3 {
  const matrix = identityMatrix();
  setRotation(matrix, yaw, pitch, roll);
  return matrix;
}

/** Rotate an object-space point into view space: each row dotted with the point. */
export function rotate(matrix: Mat3, p: Vec3, out: Vec3): Vec3 {
  const { x, y, z } = p; // read before writing, so `out` may be `p` (scratch reuse, R10)
  out.x = matrix[0] * x + matrix[1] * y + matrix[2] * z;
  out.y = matrix[3] * x + matrix[4] * y + matrix[5] * z;
  out.z = matrix[6] * x + matrix[7] * y + matrix[8] * z;
  return out;
}

/** View-space point back into the object frame by transposing the rotation (R5). */
export function rotateInverse(matrix: Mat3, p: Vec3, out: Vec3): Vec3 {
  const { x, y, z } = p; // alias-safe for the same reason
  out.x = matrix[0] * x + matrix[3] * y + matrix[6] * z;
  out.y = matrix[1] * x + matrix[4] * y + matrix[7] * z;
  out.z = matrix[2] * x + matrix[5] * y + matrix[8] * z;
  return out;
}

/**
 * Object point to screen point (R2): rotate into view space, then
 * `s = center + scale * (v.x * f / (f + v.z), -v.y * f / (f + v.z))`. The `y` negation makes cube-up
 * screen-up, since screen `y` grows downward. Omitting `out` allocates a point; the frame loop passes scratch.
 */
export function project(matrix: Mat3, center: Vec2, scale: number, focal: number, p: Vec3, out: Vec2 = { x: 0, y: 0 }): Vec2 {
  const vx = matrix[0] * p.x + matrix[1] * p.y + matrix[2] * p.z;
  const vy = matrix[3] * p.x + matrix[4] * p.y + matrix[5] * p.z;
  const vz = matrix[6] * p.x + matrix[7] * p.y + matrix[8] * p.z;
  const perspective = focal / (focal + vz);
  out.x = center.x + scale * vx * perspective;
  out.y = center.y - scale * vy * perspective;
  return out;
}

/**
 * Screen point to the object point on the plane through the shell centre at view-space depth `0`
 * (camera on `-z`). `project` loses depth, so this plane is the one choice where it is the exact
 * inverse: undoing `scale` and the `y` negation, then dividing by the same perspective term,
 * `f / (f + 0) = 1`, and rotating by the transpose. Every object point on that plane round-trips,
 * and any screen point round-trips back through `project`.
 */
export function unproject(matrix: Mat3, center: Vec2, scale: number, focal: number, s: Vec2, out: Vec3 = { x: 0, y: 0, z: 0 }): Vec3 {
  const vx = (s.x - center.x) / scale;
  const vy = -(s.y - center.y) / scale;
  // View-space depth on the central plane is 0, so its matrix column drops out of the transpose product.
  out.x = matrix[0] * vx + matrix[3] * vy;
  out.y = matrix[1] * vx + matrix[4] * vy;
  out.z = matrix[2] * vx + matrix[5] * vy;
  return out;
}

/**
 * Widest shadow half-width, in cells, that the shell can cast at *any* rotation: the circumsphere of
 * radius `d = √3·N/2` bounds every corner, and the sphere's widest projected point is `f·d / √(f² − d²)`.
 * Exact at `f = 1.5·N` (the enforced floor), so it is a true upper bound for every legal focal.
 */
export function projectedHalfExtent(n: number, focal: number): number {
  const radius = (Math.sqrt(3) / 2) * normalizeN(n);
  // enforceFocal keeps a caller that skipped the check out of the singular region; the enforced floor
  // sits above `radius`, so `1 − (d/f)²` never reaches zero.
  const safeFocal = enforceFocal(focal, n);
  // Dividing by the focal instead of writing `f·d / √(f² − d²)` keeps `f = Infinity` finite: the
  // orthographic limit, `d`. Written the other way it would be `Infinity / Infinity`.
  return radius / Math.sqrt(1 - (radius / safeFocal) ** 2);
}

/**
 * Pixels per cell so the shell's shadow stays inside `FIT_FRACTION` of the viewport on both axes at
 * every rotation (R2). The fit uses the enforced minimum focal because a larger focal only shrinks the
 * shadow, which keeps one derivation valid for any legal focal; recompose on `N` change and on resize.
 */
export function fitScale(viewW: number, viewH: number, n: number): number {
  const side = Math.min(viewW, viewH);
  if (!Number.isFinite(side) || side <= 0) return 0;
  return (FIT_FRACTION * side) / (2 * projectedHalfExtent(n, minFocal(n)));
}
