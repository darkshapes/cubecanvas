// Headless 3D -> 2D projection with rotation, perspective, and fit-scale.
// No DOM access. Scratch matrices/vectors are preallocated and reused.

export type Vec2 = Float64Array; // [x, y]
export type Vec3 = Float64Array; // [x, y, z]
export type Mat3 = Float64Array; // 3x3 row-major: 9 elements

// Scratch buffers reused across calls; never returned to callers for storage.
const MAT_SCRATCH = new Float64Array(9);
const MAT_SCRATCH2 = new Float64Array(9);
const VEC_A = new Float64Array(3);
const VEC_B = new Float64Array(3);
const SCRATCH_EYE = new Float64Array(3);
const SCRATCH_DIR = new Float64Array(3);
const SCRATCH_CVEC = new Float64Array(3);

// Build rotation matrix: yaw about Y, pitch about X, roll about Z,
// composed as R = Ry(yaw) * Rx(pitch) * Rz(roll) (intrinsic / object-space).
export function buildRotation(yaw: number, pitch: number, roll: number, out: Mat3 = MAT_SCRATCH): Mat3 {
  const cy = Math.cos(yaw), sy = Math.sin(yaw);
  const cp = Math.cos(pitch), sp = Math.sin(pitch);
  const cr = Math.cos(roll), sr = Math.sin(roll);

  // Direct product R = Ry * Rx * Rz, row-major.
  out[0] = cy * cr + sy * sp * sr;
  out[1] = -cy * sr + sy * sp * cr;
  out[2] = sy * cp;
  out[3] = cp * sr;
  out[4] = cp * cr;
  out[5] = -sp;
  out[6] = -sy * cr + cy * sp * sr;
  out[7] = sy * sr + cy * sp * cr;
  out[8] = cy * cp;
  return out;
}

// out = M * v (row-major 3x3 times vec3).
function matVec3(M: Mat3, v: Float64Array, out: Float64Array): Float64Array {
  out[0] = M[0]! * v[0]! + M[1]! * v[1]! + M[2]! * v[2]!;
  out[1] = M[3]! * v[0]! + M[4]! * v[1]! + M[5]! * v[2]!;
  out[2] = M[6]! * v[0]! + M[7]! * v[1]! + M[8]! * v[2]!;
  return out;
}

// out = M^T.
function transpose3(M: Mat3, out: Mat3): Mat3 {
  out[0] = M[0]!; out[1] = M[3]!; out[2] = M[6]!;
  out[3] = M[1]!; out[4] = M[4]!; out[5] = M[7]!;
  out[6] = M[2]!; out[7] = M[5]!; out[8] = M[8]!;
  return out;
}

// Project object point p to screen.
// Rotation is about the cube's center (N/2, N/2, N/2).
//   pRel = p - cubeCenter
//   pRot = rot * pRel
//   pv = pRot + cubeCenter
//   s = center + scale * (pv.x * f / (f + pv.z), -pv.y * f / (f + pv.z))  // screen y down
export function project(
  p: Float64Array, center: Float64Array, scale: number, f: number, rot: Mat3, N: number, out: Float64Array
): Float64Array {
  const cx = N / 2, cy = N / 2, cz = N / 2;

  // Translate to cube center
  const pRel = VEC_A;
  pRel[0] = p[0]! - cx;
  pRel[1] = p[1]! - cy;
  pRel[2] = p[2]! - cz;

  // Rotate
  const pRot = VEC_B;
  matVec3(rot, pRel, pRot);

  // Translate back
  const pv = VEC_A;
  pv[0] = pRot[0]! + cx;
  pv[1] = pRot[1]! + cy;
  pv[2] = pRot[2]! + cz;

  // Project
  const denom = f + pv[2]!;
  const projX = scale * (pv[0]! * f / denom);
  const projY = scale * (pv[1]! * f / denom);
  const offset = scale * cx * f / (f + cx); // cube center's projected offset
  out[0] = center[0]! + projX - offset;
  out[1] = center[1]! - projY + offset;
  return out;
}

// Unproject screen point s to an object-space ray o + t * dir.
// Inverts the rotation and the centering translation.
// Forward: p_view = R*(p - c) + c, where c = (N/2, N/2, N/2).
// Inverse: We want ray_obj(t) = o + t*d such that R*(o + t*d - c) + c = eye + t*dir.
// This yields:
//   d = R^T * dir
//   o = R^T * eye + (c - R^T*c)
export function unproject(
  s: Float64Array, center: Float64Array, scale: number, f: number, rot: Mat3, N: number, o: Float64Array, d: Float64Array
): void {
  // View-space ray parameters from screen point
  const offset = scale * (N / 2) * f / (f + N / 2); // cube center's projected offset (undo the one added in project)
  const a = (s[0]! - center[0]! + offset) / (scale * f);
  const c_val = (center[1]! - s[1]! + offset) / (scale * f);

  // View-space ray: eye at (0, 0, -f), direction (a, c, 1).
  const eyeView = SCRATCH_EYE;
  const dirView = SCRATCH_DIR;
  eyeView[0] = 0; eyeView[1] = 0; eyeView[2] = -f;
  dirView[0] = a; dirView[1] = c_val; dirView[2] = 1;

  // Cube center
  const cx = N / 2, cy = N / 2, cz = N / 2;
  const cVec = SCRATCH_CVEC;
  cVec[0] = cx; cVec[1] = cy; cVec[2] = cz;

  // Transpose rotation matrix once
  const rotT = MAT_SCRATCH2;
  transpose3(rot, rotT);

  // Compute d = R^T * dirView (directly to output)
  matVec3(rotT, dirView, d);

  // Compute RTeye = R^T * eyeView (into VEC_A)
  const RTeye = VEC_A;
  matVec3(rotT, eyeView, RTeye);

  // Compute RTc = R^T * cVec (into VEC_B)
  const RTc = VEC_B;
  matVec3(rotT, cVec, RTc);

  // o = RTeye + (c - RTc)
  o[0] = RTeye[0]! + cx - RTc[0]!;
  o[1] = RTeye[1]! + cy - RTc[1]!;
  o[2] = RTeye[2]! + cz - RTc[2]!;
}

// pixels-per-cell so the cube [0, N]^3 fits ~80% of the viewport.
export function fitScale(N: number, viewportW: number, viewportH: number, f: number): number {
  const size = N;
  const center = new Float64Array([0, 0]);
  const rot = buildRotation(0, 0, 0, MAT_SCRATCH);
  const p = new Float64Array(3);
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (let z = 0; z <= 1; z++) {
    p[2] = z * size;
    for (let y = 0; y <= 1; y++) {
      p[1] = y * size;
      for (let x = 0; x <= 1; x++) {
        p[0] = x * size;
        project(p, center, 1, f, rot, size, VEC_B);
        const sx = VEC_B[0]!;
        const sy = VEC_B[1]!;
        if (sx < minX) minX = sx;
        if (sx > maxX) maxX = sx;
        if (sy < minY) minY = sy;
        if (sy > maxY) maxY = sy;
      }
    }
  }
  const screenW = maxX - minX;
  const screenH = maxY - minY;
  const scaleW = 0.8 * viewportW / screenW;
  const scaleH = 0.8 * viewportH / screenH;
  return Math.min(scaleW, scaleH);
}

// Enforce f >= 1.5 * N.
export function clampFocal(f: number, N: number): number {
  return Math.max(f, 1.5 * N);
}
