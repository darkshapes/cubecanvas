import { test } from "node:test";
import assert from "node:assert/strict";
import {
  enforceFocal,
  fitScale,
  identityMatrix,
  minFocal,
  normalizeN,
  project,
  projectedHalfExtent,
  rotate,
  rotateInverse,
  rotationMatrix,
  setRotation,
  unproject,
  FIT_FRACTION,
  MIN_FOCAL_RATIO,
  type Mat3,
  type Vec2,
  type Vec3,
} from "../src/projection.ts";

const shellCorners = (n: number): Vec3[] => {
  const half = n / 2;
  const corners: Vec3[] = [];
  for (const sx of [-half, half]) {
    for (const sy of [-half, half]) {
      for (const sz of [-half, half]) corners.push({ x: sx, y: sy, z: sz });
    }
  }
  return corners;
};

const viewAxis = (matrix: Mat3, p: Vec3): Vec3 => rotate(matrix, p, { x: 0, y: 0, z: 0 });

/** Deterministic PRNG, so a failure reproduces exactly. */
const randomBetween = (seed: number): (() => number) => {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state, (state ^ 0x88eb915) >>> 0);
    t ^= t >>> 11;
    t = Math.imul(t, (t ^ 0x4245fe5) >>> 0) ^ t ^ (t >>> 7);
    t ^= t >>> 8;
    // Map the 32-bit result onto [0, 1) without a bias step.
    return ((t >>> 0) * (1 / 4294967296)) as number;
  };
};

/** Arbitrary yaw/pitch/roll triples, not just identity. */
const arbitraryRotations = (count: number, seed = 1): Mat3[] => {
  const next = randomBetween(seed);
  const matrices: Mat3[] = [];
  for (let i = 0; i < count; i++) {
    const matrix = identityMatrix();
    setRotation(
      matrix,
      (next() * 2 - 1) * Math.PI,
      (next() * 2 - 1) * Math.PI / 2,
      (next() * 2 - 1) * Math.PI,
    );
    matrices.push(matrix);
  }
  return matrices;
};

const near = (a: number, b: number, tolerance = 1e-6): boolean => Math.abs(a - b) <= tolerance;

test("project follows the documented perspective formula", () => {
  const center: Vec2 = { x: 400, y: 300 };
  const scale = 7;
  const focal = 48;
  const point: Vec3 = { x: 3, y: -2, z: 5 };
  const s = project(identityMatrix(), center, scale, focal, point);
  const perspective = focal / (focal + point.z);

  assert.ok(near(s.x, center.x + scale * (point.x * perspective)));
  assert.ok(near(s.y, center.y + scale * (-point.y * perspective)));

  // The negation must live on p.y, not on the whole term: a point below centre projects downward.
  assert.ok(s.y > center.y, `p.y = ${point.y} (below centre) projected to y=${s.y}, center.y=${center.y}`);
});

test("cube-up is screen-up, and screen y grows downward", () => {
  const center: Vec2 = { x: 0, y: 0 };
  const up = project(identityMatrix(), center, 1, 24, { x: 0, y: 1, z: 0 }).y;
  const down = project(identityMatrix(), center, 1, 24, { x: 0, y: -1, z: 0 }).y;
  assert.ok(up < 0, `cube-up maps to a negative (upward) screen y, got ${up}`);
  assert.ok(down > 0, `cube-down maps to a positive (downward) screen y, got ${down}`);

  // A point closer to the camera spreads further from the centre: perspective, not orthographic.
  const near = project(identityMatrix(), center, 1, 24, { x: 1, y: 0, z: -4 }).x;
  const far = project(identityMatrix(), center, 1, 24, { x: 1, y: 0, z: 4 }).x;
  assert.ok(Math.abs(near) > Math.abs(far), "camera on -z magnifies points nearer the camera");
});

test("project then unproject round-trips within 1e-6 for several rotations", () => {
  const center: Vec2 = { x: 512, y: 400 };
  const scale = 11.5;
  const focal = 48;
  const scratch: Vec2 = { x: 0, y: 0 };
  const viewOnPlane: Vec3 = { x: 0, y: 0, z: 0 };
  const object: Vec3 = { x: 0, y: 0, z: 0 };
  const back: Vec3 = { x: 0, y: 0, z: 0 };

  // project drops depth, so the exact round trip lives on the plane through the shell centre at
  // view-space depth 0: take object points as the *preimage* of that plane under the rotation.
  for (const matrix of arbitraryRotations(64)) {
    for (const vx of [-7, -1.25, 0, 0.75, 9]) {
      for (const vy of [-5, -0.5, 0, 2.25, 6]) {
        viewOnPlane.x = vx;
        viewOnPlane.y = vy;
        const source = rotateInverse(matrix, viewOnPlane, object);
        assert.ok(near(viewAxis(matrix, source).z, 0), "the source sits on the central plane");

        const projected = project(matrix, center, scale, focal, source, scratch);
        unproject(matrix, center, scale, focal, projected, back);
        assert.ok(near(back.x, source.x), `x drifted by ${back.x - source.x}`);
        assert.ok(near(back.y, source.y), `y drifted by ${back.y - source.y}`);
        assert.ok(near(back.z, source.z), `z drifted by ${back.z - source.z}`);
      }
    }
  }
});

test("unproject is the inverse of project for arbitrary yaw/pitch/roll", () => {
  const center: Vec2 = { x: 512, y: 400 };
  const scale = 11.5;
  const focal = 48;
  const scratch: Vec2 = { x: 0, y: 0 };
  const object: Vec3 = { x: 0, y: 0, z: 0 };

  for (const matrix of arbitraryRotations(200, 7)) {
    // Every screen point round-trips exactly, at any rotation — including off-centre and negative.
    for (const s of [{ x: 0, y: 0 }, { x: 512, y: 400 }, { x: 1023.75, y: 799.25 }, { x: -40, y: 1200 }]) {
      const projected = project(matrix, center, scale, focal, unproject(matrix, center, scale, focal, s, object), scratch);
      assert.ok(near(projected.x, s.x, 1e-6), `x drift ${projected.x - s.x} at scale ${scale}`);
      assert.ok(near(projected.y, s.y, 1e-6), `y drift ${projected.y - s.y}`);
    }
  }

  // Identity alone passing would not prove the transpose works.
  const identity = identityMatrix();
  const offIdentity = rotationMatrix(0.7, -0.4, 1.1);
  assert.notDeepEqual(offIdentity, identity);
  const s = { x: 700, y: 33 };
  const viaObject = project(offIdentity, center, scale, focal, unproject(offIdentity, center, scale, focal, s, object), scratch);
  assert.ok(near(viaObject.x, s.x) && near(viaObject.y, s.y));
});

test("rotateInverse undoes rotate by transposing", () => {
  const scratch: Vec3 = { x: 0, y: 0, z: 0 };
  const point: Vec3 = { x: 3, y: -4, z: 5 };
  for (const matrix of arbitraryRotations(64, 3)) {
    const back = rotateInverse(matrix, rotate(matrix, point, { x: 0, y: 0, z: 0 }), scratch);
    assert.ok(near(back.x, point.x) && near(back.y, point.y) && near(back.z, point.z));
  }

  // Still an isometry: the transpose of a proper rotation is its inverse.
  for (const matrix of arbitraryRotations(16, 5)) {
    const rotated = rotate(matrix, point, { x: 0, y: 0, z: 0 });
    assert.ok(near(Math.hypot(rotated.x, rotated.y, rotated.z), Math.hypot(point.x, point.y, point.z)));
  }
});

test("rotate and rotateInverse stay correct when out aliases p", () => {
  // R10 forbids allocating in the frame loop, so callers rotate a scratch point in place. Writing
  // matrix row results straight into `out` would poison the later rows with already-rotated values.
  const source: Vec3 = { x: 2.5, y: -1.5, z: 0.75 };
  for (const matrix of arbitraryRotations(32, 13)) {
    // Two independent copies of the same input: one rotated in place, one into a fresh buffer.
    const inPlace: Vec3 = { ...source };
    rotate(matrix, inPlace, inPlace);
    const separate = rotate(matrix, { ...source }, { x: 0, y: 0, z: 0 });
    assert.deepEqual(inPlace, separate, "rotating into the input must match rotating into a fresh buffer");

    const inverseInPlace: Vec3 = { ...source };
    rotateInverse(matrix, inverseInPlace, inverseInPlace);
    const inverseSeparate = rotateInverse(matrix, { ...source }, { x: 0, y: 0, z: 0 });
    assert.deepEqual(inverseInPlace, inverseSeparate, "the transpose path must be alias-safe too");
  }
});

test("setRotation composes yaw about y, pitch about x, roll about z in object space", () => {
  const xAxis: Vec3 = { x: 1, y: 0, z: 0 };
  const yAxis: Vec3 = { x: 0, y: 1, z: 0 };

  // Yaw alone rotates about y: object +x swings to the camera on -z.
  const yaw = rotationMatrix(Math.PI / 2, 0, 0);
  const yawed = rotate(yaw, xAxis, { x: 0, y: 0, z: 0 });
  assert.ok(near(yawed.x, 0) && near(yawed.y, 0) && near(yawed.z, -1), `yaw about y gave ${JSON.stringify(yawed)}`);

  // Pitch alone rotates about x: object +y swings away from the camera.
  const pitch = rotationMatrix(0, Math.PI / 2, 0);
  const pitched = rotate(pitch, yAxis, { x: 0, y: 0, z: 0 });
  assert.ok(near(pitched.x, 0) && near(pitched.y, 0) && near(pitched.z, 1), `pitch about x gave ${JSON.stringify(pitched)}`);

  // Roll alone rotates about z: object +x swings to object +y.
  const roll = rotationMatrix(0, 0, Math.PI / 2);
  const rolled = rotate(roll, xAxis, { x: 0, y: 0, z: 0 });
  assert.ok(near(rolled.x, 0) && near(rolled.y, 1) && near(rolled.z, 0), `roll about z gave ${JSON.stringify(rolled)}`);

  // Applying yaw, then pitch, then roll one axis at a time must equal the composed matrix, because
  // each axis is the cube's own frame: R = Rz · Rx · Ry.
  const applied: Vec3 = { x: 0, y: 0, z: 0 };
  const composed: Vec3 = { x: 0, y: 0, z: 0 };
  const triples: [number, number, number][] = [[0.4, -0.2, 0.9], [1.7, 0.6, -2.3], [-2.9, 1.2, 0.1]];
  for (const [yaw2, pitch2, roll2] of triples) {
    const point: Vec3 = { x: 2.5, y: -1.5, z: 0.75 };
    const step: Vec3 = { x: 0, y: 0, z: 0 };
    rotate(rotationMatrix(yaw2, 0, 0), point, step);
    rotate(rotationMatrix(0, pitch2, 0), step, step);
    rotate(rotationMatrix(0, 0, roll2), step, applied);
    rotate(rotationMatrix(yaw2, pitch2, roll2), point, composed);
    assert.ok(near(applied.x, composed.x) && near(applied.y, composed.y) && near(applied.z, composed.z), `composed ${JSON.stringify(composed)} vs applied ${JSON.stringify(applied)}`);
  }
});

test("setRotation writes an orthonormal matrix with determinant +1", () => {
  for (const matrix of arbitraryRotations(48, 11)) {
    for (let i = 0; i < 3; i++) {
      for (let j = 0; j < 3; j++) {
        let dot = 0;
        for (let k = 0; k < 3; k++) dot += matrix[i * 3 + k]! * matrix[j * 3 + k]!;
        assert.ok(near(dot, i === j ? 1 : 0, 1e-12), `row ${i} · row ${j} = ${dot}`);
      }
    }
    const m = matrix;
    const det =
      m[0] * (m[4] * m[8] - m[5] * m[7]) - m[1] * (m[3] * m[8] - m[5] * m[6]) + m[2] * (m[3] * m[7] - m[4] * m[6]);
    assert.ok(near(det, 1, 1e-12), `det = ${det}, a reflection would need -1`);
  }
});

test("f >= 1.5 * N is enforced rather than assumed", () => {
  assert.equal(MIN_FOCAL_RATIO, 1.5);
  assert.equal(minFocal(16), 24);
  assert.equal(minFocal(64), 96);

  // A too-small focal is raised to the floor; a legal focal is respected, never lowered.
  assert.equal(enforceFocal(1, 16), 24);
  assert.equal(enforceFocal(24, 16), 24);
  assert.equal(enforceFocal(200, 16), 200);
  assert.equal(enforceFocal(-5, 64), 96);
  assert.equal(enforceFocal(Number.NaN, 64), 96);
  // 17 rounds up to 32, so the floor is 48: 50 already clears it and must pass through untouched.
  assert.equal(enforceFocal(30, 17), 48, "the floor uses the normalized N");
  assert.equal(enforceFocal(50, 17), 50, "a focal clearing the rounded-up N is respected");

  // An illegal focal passed straight through must still behave as if it were the floor.
  assert.equal(projectedHalfExtent(16, 1), projectedHalfExtent(16, 24));
  for (const n of [16, 64, 1024]) {
    const focal = enforceFocal(10, n);
    assert.ok(focal >= MIN_FOCAL_RATIO * n);
    assert.ok(Number.isFinite(projectedHalfExtent(n, focal)), "the bound must stay finite at the floor");
  }
});

test("fitScale keeps N = 16 and N = 1024 inside the viewport at every rotation", () => {
  const view = { w: 1200, h: 800 };
  const center: Vec2 = { x: view.w / 2, y: view.h / 2 };
  const scratch: Vec2 = { x: 0, y: 0 };

  for (const n of [16, 1024]) {
    const focal = enforceFocal(10, n); // the fit uses the floor; anything larger only shrinks the shadow
    const scale = fitScale(view.w, view.h, n);
    assert.ok(scale > 0, `scale must be positive at N=${n}, got ${scale}`);

    const corners = shellCorners(n);
    let worst = 0;
    // Sweep the rotation space densely enough to catch the widest shadow.
    for (let yaw = 0; yaw < Math.PI * 2; yaw += Math.PI / 12) {
      for (let pitch = -Math.PI / 2; pitch < Math.PI / 2; pitch += Math.PI / 12) {
        for (let roll = 0; roll < Math.PI * 2; roll += Math.PI / 12) {
          const matrix = rotationMatrix(yaw, pitch, roll);
          let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
          for (const corner of corners) {
            const s = project(matrix, center, scale, focal, corner, scratch);
            if (s.x < minX) minX = s.x;
            if (s.x > maxX) maxX = s.x;
            if (s.y < minY) minY = s.y;
            if (s.y > maxY) maxY = s.y;
          }
          worst = Math.max(worst, maxX - minX, maxY - minY);
          assert.ok(
            maxX - minX <= FIT_FRACTION * view.w + 1e-9 && maxY - minY <= FIT_FRACTION * view.h + 1e-9,
            `N=${n} shadow spans ${maxX - minX}×${maxY - minY} in a ${view.w}×${view.h} viewport`,
          );
        }
      }
    }

    // ~80% means filling most of the view, not merely clearing the cap.
    assert.ok(worst >= 0.7 * FIT_FRACTION * Math.min(view.w, view.h), `N=${n} fills only ${worst}px of the widest ${Math.min(view.w, view.h)}px axis`);
  }
});

test("fitScale grows linearly with the viewport and shrinks with N", () => {
  const n = 32;
  // The fit tracks the shorter side, so lengthening the long side leaves the scale alone.
  assert.equal(fitScale(1600, 600, n), fitScale(800, 600, n), "1600×600 fits the same as 800×600");
  assert.equal(fitScale(800, 1600, n), fitScale(800, 1200, n), "800×1600 fits the same as 800×1200");
  // Doubling the limiting side (600 → 1200) doubles the scale exactly.
  assert.ok(near(fitScale(1600, 1200, n), fitScale(800, 600, n) * 2), "pixels per cell double with the viewport");
  // Whichever axis is shorter drives the fit: 600 → 800 scales by 800/600, never by 2.
  assert.ok(near(fitScale(1600, 800, n), fitScale(800, 600, n) * (800 / 600)), "the shorter side drives the scale");
  assert.ok(near(fitScale(800, 1200, n), fitScale(1600, 800, n)), "the shorter side drives it whichever axis it is on");
  // Doubling N halves the scale: the shell's shadow width is exactly linear in N.
  assert.ok(near(fitScale(1600, 1200, n * 2), fitScale(1600, 1200, n) / 2), "doubling N halves pixels per cell");
  assert.ok(near(fitScale(1600, 1200, n * 4), fitScale(1600, 1200, n) / 4), "quadrupling N divides the scale by 4");

  const scales = [16, 32, 64, 128, 256, 512].map((axis) => fitScale(1000, 1000, axis));
  for (let i = 1; i < scales.length; i++) {
    assert.ok((scales[i] as number) < (scales[i - 1] as number), `scale must shrink as N grows: ${scales}`);
  }

  // The shadow width scales exactly with N, so pixels-per-cell times cells is constant.
  const axes = [16, 32, 64, 128, 256, 512];
  const product = scales.map((scale, i) => scale * axes[i]!);
  for (const value of product) assert.ok(near(value, product[0]!, 1e-9), `scale*N drift: ${product}`);
});

test("fitScale and the projection bound use the normalized N", () => {
  assert.equal(normalizeN(17), 32);
  assert.equal(normalizeN(1), 16);
  assert.equal(normalizeN(1024), 1024);
  assert.equal(fitScale(1000, 1000, 17), fitScale(1000, 1000, 32), "17 fits as 32");
  assert.equal(fitScale(1000, 1000, 1), fitScale(1000, 1000, 16), "below the floor fits as 16");
  assert.equal(projectedHalfExtent(17, 48), projectedHalfExtent(32, 48));
});

test("fitScale survives a degenerate viewport without producing NaN", () => {
  // Resize can report 0 while the canvas is detached; scale must stay usable, not NaN.
  assert.equal(fitScale(0, 600, 16), 0);
  assert.equal(fitScale(800, -1, 16), 0);
  assert.equal(fitScale(Number.NaN, 600, 16), 0);
  assert.ok(Number.isFinite(fitScale(800, 600, 16)));
});
