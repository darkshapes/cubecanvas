import { test } from "node:test";
import assert from "node:assert/strict";
import { createLattice, faces } from "../src/lattice.ts";
import {
  cellAt,
  clampDepthIndex,
  createPickList,
  createPointerRay,
  march,
  maxPickCells,
  rayFromPointer,
  type Cell,
  type PickList,
  type PointerRay,
  type Ray,
} from "../src/pick.ts";
import {
  enforceFocal,
  fitScale,
  identityMatrix,
  project,
  rotationMatrix,
  type Mat3,
  type Vec2,
  type Vec3,
} from "../src/projection.ts";

/** Object space is lattice-cell units centred on the origin; the lattice's own coordinates start at object -N/2. */
const toLattice = (r: Ray, n: number): Ray => ({
  origin: { x: r.origin.x + n / 2, y: r.origin.y + n / 2, z: r.origin.z + n / 2 },
  direction: r.direction,
});

const unit = (o: Vec3, d: Vec3): Ray => {
  const length = Math.hypot(d.x, d.y, d.z);
  return { origin: o, direction: { x: d.x / length, y: d.y / length, z: d.z / length } };
};

/** Axis-aligned cell size 1 in lattice coordinates: the parameter interval where the ray lies inside the cell. */
function intervalInCell(latticeRay: Ray, gx: number, gy: number, gz: number): [number, number] | null {
  let tNear = -Infinity;
  let tFar = Infinity;
  const lo = [gx, gy, gz];
  const o = [latticeRay.origin.x, latticeRay.origin.y, latticeRay.origin.z];
  const d = [latticeRay.direction.x, latticeRay.direction.y, latticeRay.direction.z];
  for (let a = 0; a < 3; a++) {
    const offset = o[a]! - lo[a]!;
    if (d[a] === 0) {
      if (offset < 0 || offset >= 1) return null; // parallel outside the slab: the ray never lies in the cell
      continue;
    }
    const t0 = -offset / d[a]!;
    const t1 = (1 - offset) / d[a]!;
    tNear = Math.max(tNear, Math.min(t0, t1));
    tFar = Math.min(tFar, Math.max(t0, t1));
  }
  return tFar > tNear ? [tNear, tFar] : null;
}

/** Deterministic PRNG, so a failure reproduces exactly (same generator as the projection tests). */
const randomBetween = (seed: number): (() => number) => {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state, (state ^ 0x88eb915) >>> 0);
    t ^= t >>> 11;
    t = Math.imul(t, (t ^ 0x4245fe5) >>> 0) ^ t ^ (t >>> 7);
    t ^= t >>> 8;
    return (t >>> 0) * (1 / 4294967296);
  };
};

/** Rays starting inside the volume with arbitrary directions. */
const raysThroughVolume = (count: number, n: number, seed = 1): Ray[] => {
  const next = randomBetween(seed);
  const rays: Ray[] = [];
  for (let i = 0; i < count; i++) {
    const o = { x: (next() - 0.5) * n, y: (next() - 0.5) * n, z: (next() - 0.5) * n };
    const d = { x: next() * 2 - 1, y: next() * 2 - 1, z: next() * 2 - 1 };
    rays.push(unit(o, d));
  }
  return rays;
};

const readCells = (list: PickList): [number, number, number][] => {
  const scratch: Cell = { gx: -1, gy: -1, gz: -1 };
  const cells: [number, number, number][] = [];
  for (let i = 0; i < list.count; i++) {
    const c = cellAt(list, i, scratch);
    cells.push([c.gx, c.gy, c.gz]);
  }
  return cells;
};

const axes = ["x", "y", "z"] as const;

test("a ray through the lattice centre returns exactly N cells in near-to-far order", () => {
  for (const n of [16, 64]) {
    const list = createPickList(n);
    for (const axis of axes) {
      for (const sign of [1, -1]) {
        // A full line through the centre: start outside the shell on the axis, so the march covers the column.
        const entry: Vec3 = { x: 0, y: 0, z: 0 };
        entry[axis] = sign * (n / 2 + 5);
        const d: Vec3 = { x: 0, y: 0, z: 0 };
        d[axis] = -sign;
        const r = unit(entry, d);
        march(r, n, list);
        const cells = readCells(list);

        assert.equal(list.count, n, `N=${n} along ${axis}${sign < 0 ? "-" : "+"} gave ${list.count} cells`);
        const expected: number[] = [];
        for (let i = sign > 0 ? n - 1 : 0; sign > 0 ? i >= 0 : i < n; sign > 0 ? i-- : i++) expected.push(i);
        const along: 0 | 1 | 2 = axis === "x" ? 0 : axis === "y" ? 1 : 2;
        cells.forEach((c, i) => {
          assert.equal(c[along], expected[i], `cell ${i} of ${axis}-column`);
          assert.ok(c.every((v) => v >= 0 && v < n), `cell ${c} outside the lattice`);
          // Near to far: the entry parameter of each cell follows the previous one.
          const interval = intervalInCell(toLattice(r, n), c[0], c[1], c[2]);
          assert.ok(interval, `cell ${c} is not crossed by the ray`);
          if (i > 0) {
            const previous = intervalInCell(toLattice(r, n), cells[i - 1]![0], cells[i - 1]![1], cells[i - 1]![2])!;
            assert.ok(interval[0] >= previous[0], `cell ${c} entered at ${interval[0]} after ${previous[0]}`);
            // The march steps one cell at a time along a single axis, in order.
            assert.equal(Math.abs(c[along] - cells[i - 1]![along]), 1);
          }
        });
      }
    }
  }
});

test("the march lists every cell a ray crosses, contiguous and ordered", () => {
  for (const n of [16, 64]) {
    const list = createPickList(n);
    for (const r of raysThroughVolume(300, n, 21)) {
      march(r, n, list);
      const latticeRay = toLattice(r, n);
      const cells = readCells(list);
      assert.ok(list.count > 0, `a ray starting inside N=${n} crossed nothing`);

      let previousEntry = -Infinity;
      for (const c of cells) {
        assert.ok(c.every((v) => v >= 0 && v < n), `cell ${c} outside the lattice`);
        const interval = intervalInCell(latticeRay, c[0], c[1], c[2]);
        assert.ok(interval !== null, `listed cell ${c} is not crossed`);
        assert.ok(interval[0] >= previousEntry - 1e-9, `entries go backwards at ${c}`);
        previousEntry = interval[0];
      }

      // Consecutive cells touch: the march never teleports over a cell it should have listed.
      for (let i = 1; i < cells.length; i++) {
        const a = cells[i - 1]!;
        const b = cells[i]!;
        assert.equal(
          Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2])),
          1,
          `cells ${a} and ${b} are not neighbours`,
        );
      }

      // Sample the ray densely: every cell it passes through must appear in the list.
      const listed = new Set(cells.map((c) => c.join(",")));
      let samples = 0;
      for (let t = 0; t < 3 * n; t += 0.05) {
        const gx = Math.floor(latticeRay.origin.x + latticeRay.direction.x * t);
        const gy = Math.floor(latticeRay.origin.y + latticeRay.direction.y * t);
        const gz = Math.floor(latticeRay.origin.z + latticeRay.direction.z * t);
        if (gx < 0 || gx >= n || gy < 0 || gy >= n || gz < 0 || gz >= n) continue;
        samples++;
        assert.ok(listed.has(`${gx},${gy},${gz}`), `crossed cell ${gx},${gy},${gz} at t=${t} is missing`);
      }
      assert.ok(samples > 0);
    }
  }
});

test("a ray along an axis with a zero direction component stays finite and terminates", () => {
  for (const n of [16, 64]) {
    const list = createPickList(n);
    const cases: Ray[] = [];
    for (const axis of axes) {
      for (const sign of [1, -1]) {
        const d: Vec3 = { x: 0, y: 0, z: 0 };
        d[axis] = sign;
        cases.push(
          unit({ x: 0, y: 0, z: 0 }, d),
          unit({ x: -n / 2 - 2, y: 3.5, z: -0.25 }, d),
          // Beside the volume on a perpendicular axis: parallel to an axis and missing the slab.
          unit({ x: 0, y: n / 2 + 0.5, z: 0 }, d),
        );
      }
    }
    // Two zero components, and all three: the march must still finish.
    cases.push({ origin: { x: 0, y: 0, z: 0 }, direction: { x: 0, y: 0, z: 0 } });

    for (const r of cases) {
      march(r, n, list);
      const zeroAxes = axes.map((a) => r.direction[a] === 0);
      for (let a = 0; a < 3; a++) {
        assert.ok(!Number.isNaN(list.tMax[a]!), `tMax[${a}] is NaN for ${JSON.stringify(r.direction)}`);
        assert.ok(!Number.isNaN(list.tDelta[a]!), `tDelta[${a}] is NaN for ${JSON.stringify(r.direction)}`);
        // A zero component never steps: its boundary stays forever ahead, so it is never the smallest.
        if (zeroAxes[a]) {
          assert.ok(list.tMax[a] === Infinity || list.tMax[a]! > list.count + list.count, `tMax[${a}] = ${list.tMax[a]}`);
          assert.equal(list.tDelta[a], Infinity, "a zero component has no per-cell cost");
        }
      }
      assert.ok(list.count <= maxPickCells(n), `a parallel march listed ${list.count} cells`);
      const latticeRay = toLattice(r, n);
      for (const c of readCells(list)) {
        assert.ok(intervalInCell(latticeRay, c[0], c[1], c[2]) !== null, `cell ${c} is not on the ray`);
      }
    }

    // The axis through the centre crosses a full column; a parallel line beside the volume crosses nothing.
    march(unit({ x: -n / 2 - 1, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }), n, list);
    assert.equal(list.count, n, "an axis line through the centre crosses N cells");
    march(unit({ x: 0, y: n / 2 + 0.5, z: 0 }, { x: 1, y: 0, z: 0 }), n, list);
    assert.equal(list.count, 0, "a line parallel to the volume outside its slab crosses nothing");
  }
});

test("a ray missing the volume returns an empty pick list", () => {
  const n = 16;
  const list = createPickList(n);
  const half = n / 2;

  const misses: Ray[] = [
    unit({ x: 0, y: half + 0.5, z: 0 }, { x: 1, y: 0, z: 0 }),
    unit({ x: -half - 1, y: 0, z: 0 }, { x: 0, y: 1, z: 0 }),
    unit({ x: half + 0.25, y: 0, z: 0 }, { x: 0, y: 0, z: -1 }),
    unit({ x: 0, y: half + 0.02, z: 0 }, { x: 1, y: 0, z: 0 }),
    // Angled rays that pass the shell entirely, including one aimed along the diagonal away from it.
    unit({ x: -half * 3, y: half + 1, z: 0 }, { x: 1, y: 0.1, z: 0 }),
    unit({ x: half * 3, y: half * 3, z: half * 3 }, { x: 1, y: 1, z: 1 }),
    unit({ x: 0, y: 0, z: -half * 2 }, { x: 1, y: 0, z: 0 }),
  ];
  for (const r of misses) {
    march(r, n, list);
    assert.equal(list.count, 0, `${JSON.stringify(r)} must cross nothing`);
    assert.deepEqual(readCells(list), []);
  }

  // A tangent along a shell face grazes the volume without entering it (R5's cap and bounds still apply).
  march(unit({ x: -half - 1, y: 0, z: half }, { x: 1, y: 0, z: 0 }), n, list);
  assert.equal(list.count, 0, "a ray running along the near-far seam of the shell enters no cell");
  march(unit({ x: -half - 1, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }), n, list);
  assert.equal(list.count, n, "the list is usable again after a miss");
});

test("a ray crossing a lattice edge or corner enters the diagonal cell, not the cells it only touches", () => {
  // Object space is centred on the shell, so the lattice centre is object 0 and cell boundaries sit on integers.
  const n = 16;
  const list = createPickList(n);
  const cornerRay = unit({ x: -n / 2, y: -n / 2, z: -n / 2 }, { x: 1, y: 1, z: 1 });
  const edgeRay = unit({ x: -n / 2, y: -n / 2, z: 0 }, { x: 1, y: 1, z: 0 });
  /** The ray must lie inside the cell for a stretch of parameter, not at a single instant. */
  const spendsTimeIn = (r: Ray, c: [number, number, number]): boolean => {
    const latticeRay = toLattice(r, n);
    const interval = intervalInCell(latticeRay, c[0], c[1], c[2]);
    return interval !== null && interval[1] - interval[0] > 1e-9;
  };

  // Diagonal through the lattice corner: it crosses x, y and z planes at the same parameter. Listing one axis at
  // a time would report cells the ray only touches at a single point; stepping all tied axes gives the N cells
  // the ray actually spends time inside.
  march(cornerRay, n, list);
  const corner = readCells(list);
  assert.equal(list.count, n, `the corner diagonal listed ${list.count} cells, not ${n}`);
  corner.forEach((c, i) => assert.deepEqual(c, [i, i, i], `cell ${i} of the corner diagonal`));

  // Same, crossing an edge: y and z share a boundary while x crosses alone.
  march(edgeRay, n, list);
  const edge = readCells(list);
  assert.equal(list.count, n, `the edge diagonal listed ${list.count} cells, not ${n}`);
  edge.forEach((c, i) => assert.deepEqual(c, [i, i, n / 2], `cell ${i} of the edge diagonal`));

  // Every listed cell must hold the ray for a stretch of parameter, never at a single instant.
  corner.forEach((c) => assert.ok(spendsTimeIn(cornerRay, c), `corner cell ${c} is only touched at one point`));
  edge.forEach((c) => assert.ok(spendsTimeIn(edgeRay, c), `edge cell ${c} is only touched at one point`));
  // The cells the ray passes between, at a single instant, must not appear in the list.
  assert.ok(!corner.some((c) => c[0] !== c[1] || c[1] !== c[2]), "a corner diagonal cell off the diagonal was listed");
  assert.ok(!edge.some((c) => c[2] !== n / 2), "the edge march left its plane");

  // Unequal slopes resolve the plane crossings one at a time, so the march lists the intermediate cells between the
  // diagonal ones. The tolerance keeps a crossing resolved by the tie slack counted as a tie rather than a step.
  march(unit({ x: -n / 2, y: -n / 2, z: -n / 2 }, { x: 1, y: 2, z: 3 }), n, list);
  const uneven = readCells(list);
  assert.ok(uneven.length > 0, "an uneven diagonal must cross cells");
  assert.ok(uneven.some((c) => !(c[0] === c[1] && c[1] === c[2])), `the uneven diagonal listed only diagonal cells: ${uneven}`);
  const unevenRay = unit({ x: -n / 2, y: -n / 2, z: -n / 2 }, { x: 1, y: 2, z: 3 });
  uneven.forEach((c) => assert.ok(spendsTimeIn(unevenRay, c), `uneven cell ${c} is only touched at one point`));
});

test("the pick list never exceeds 3N - 2 cells", () => {
  // Entering exactly at the near corner and leaving through the opposite x face crosses N-1 planes of each axis:
  // 3N-2 cells, the cap itself. The slopes sit just under 1 and distinct, so every crossing has its own parameter
  // and x leaves last. Any tie (a shared slope, or a non-corner entry) drops the count, so this is the worst case.
  const longestRay = (n: number): Ray =>
    unit({ x: -n / 2, y: -n / 2, z: -n / 2 }, { x: 1, y: (n - 1 / n) / n, z: (n - 2 / n) / n });

  for (const n of [16, 32, 64]) {
    assert.equal(maxPickCells(n), 3 * n - 2);
    const list = createPickList(n);
    let longest = 0;
    for (const r of raysThroughVolume(600, n, 5)) {
      march(r, n, list);
      longest = Math.max(longest, list.count);
      assert.ok(list.count <= 3 * n - 2, `${list.count} cells of an N=${n} lattice exceeds 3N-2`);
    }
    march(longestRay(n), n, list);
    assert.equal(list.count, 3 * n - 2, `N=${n} longest ray gave ${list.count} of ${3 * n - 2} cells`);
    longest = Math.max(longest, list.count);
    assert.equal(longest, 3 * n - 2, `the longest march reached only ${longest} of ${3 * n - 2}`);
  }

  // A smaller caller cap is honoured; an oversized one stays bounded by the 3N-2 ceiling.
  const n = 32;
  const list = createPickList(n);
  for (const r of raysThroughVolume(60, n, 9)) {
    march(r, n, list, 5);
    assert.ok(list.count <= 5, `a cap of 5 produced ${list.count} cells`);
    march(r, n, list, maxPickCells(n) * 10);
    assert.ok(list.count <= maxPickCells(n), "an oversized cap must still be bounded by 3N-2");
  }
});

test("the caller's buffer is reused across frames and grows only on demand", () => {
  const list = createPickList(16);
  const buffer = list.cells;
  for (const r of raysThroughVolume(300, 16, 3)) march(r, 16, list);
  assert.equal(list.cells, buffer, "the same list must keep the same buffer across frames (R10)");

  march(unit({ x: -33, y: -33, z: -33 }, { x: 1, y: 1, z: 1 }), 64, list);
  assert.ok(list.cells.length > buffer.length, "a larger N must grow the buffer");
  const grown = list.cells;
  for (const r of raysThroughVolume(300, 64, 4)) march(r, 64, list);
  assert.equal(list.cells, grown, "growth must happen on demand, not per call");
});

test("rayFromPointer builds an object-space ray that projects back to the cursor", () => {
  const view = { w: 1200, h: 800 };
  const center: Vec2 = { x: view.w / 2, y: view.h / 2 };
  const n = 32;
  const scale = fitScale(view.w, view.h, n);
  const focal = enforceFocal(24, n);
  const scratch: PointerRay = createPointerRay();
  const projected: Vec2 = { x: 0, y: 0 };
  const points: Vec2[] = [
    { x: 120, y: 90 },
    { x: view.w / 2, y: view.h / 2 },
    { x: view.w - 1, y: view.h - 1 },
    { x: 600, y: 40 },
    { x: 1199.5, y: 800 },
  ];
  const rotations: Mat3[] = [identityMatrix(), rotationMatrix(0.6, -0.3, 0.2), rotationMatrix(-2.2, 1.1, 0.9), rotationMatrix(Math.PI / 2, 0, Math.PI / 4)];

  for (const matrix of rotations) {
    for (const pointer of points) {
      const r = rayFromPointer(matrix, center, scale, focal, pointer, view.w, view.h, scratch);
      assert.equal(r, scratch, "rayFromPointer must write the caller's scratch ray (R10)");
      assert.ok(r.insideViewport, `cursor ${pointer.x},${pointer.y} is inside the viewport`);
      assert.ok(Number.isFinite(r.direction.x + r.direction.y + r.direction.z));
      assert.ok(Math.abs(Math.hypot(r.direction.x, r.direction.y, r.direction.z) - 1) < 1e-12, "the direction is unit length");

      // Every point of the ray past the camera projects back onto the cursor.
      for (const t of [0.5, 4, 40, focal * 2]) {
        const p: Vec3 = {
          x: r.origin.x + r.direction.x * t,
          y: r.origin.y + r.direction.y * t,
          z: r.origin.z + r.direction.z * t,
        };
        project(matrix, center, scale, focal, p, projected);
        assert.ok(Math.abs(projected.x - pointer.x) < 1e-6, `x drift ${projected.x - pointer.x} at t=${t}`);
        assert.ok(Math.abs(projected.y - pointer.y) < 1e-6, `y drift ${projected.y - pointer.y} at t=${t}`);
      }
    }
  }
});

test("the pointer ray picks the volume at the centre and misses beyond it", () => {
  const view = { w: 900, h: 900 };
  const center: Vec2 = { x: view.w / 2, y: view.h / 2 };
  const n = 32;
  const scale = fitScale(view.w, view.h, n);
  const focal = enforceFocal(10, n);
  const list = createPickList(n);
  const scratch: PointerRay = createPointerRay();
  const matrix = rotationMatrix(0.4, 0.3, 0.1);

  march(rayFromPointer(matrix, center, scale, focal, center, view.w, view.h, scratch), n, list);
  assert.ok(list.count > 0, "the screen centre must hit the lattice");

  // A cursor at the viewport corner sits outside the fitted shell, so there is nothing to preview (R7).
  march(rayFromPointer(matrix, center, scale, focal, { x: view.w, y: view.h }, view.w, view.h, scratch), n, list);
  assert.equal(list.count, 0, `the corner cursor hit ${list.count} cells`);

  assert.equal(rayFromPointer(identityMatrix(), center, scale, focal, { x: view.w + 0.5, y: 300 }, view.w, view.h, scratch).insideViewport, false);
  assert.equal(rayFromPointer(identityMatrix(), center, scale, focal, { x: -0.5, y: 300 }, view.w, view.h, scratch).insideViewport, false);
  assert.equal(rayFromPointer(identityMatrix(), center, scale, focal, { x: view.w, y: 0 }, view.w, view.h, scratch).insideViewport, true, "the canvas edge is still over the canvas");
  assert.equal(rayFromPointer(identityMatrix(), center, scale, focal, { x: Number.NaN, y: 10 }, view.w, view.h, scratch).insideViewport, false);
});

test("a degenerate projection still yields a usable, finite ray", () => {
  const n = 16;
  const list = createPickList(n);
  const view = { w: 800, h: 600 };
  const center: Vec2 = { x: view.w / 2, y: view.h / 2 };
  const scratch: PointerRay = createPointerRay();

  // A zero scale is phase 2's detached-canvas viewport: unproject divides by it, so the ray would be NaN.
  rayFromPointer(rotationMatrix(0.3, 0.2, 0.1), center, 0, enforceFocal(10, n), { x: 400, y: 300 }, view.w, view.h, scratch);
  const values = [scratch.origin.x, scratch.origin.y, scratch.origin.z, scratch.direction.x, scratch.direction.y, scratch.direction.z];
  for (const v of values) assert.ok(Number.isFinite(v), `scale 0 produced ${v}`);
  march(scratch, n, list);
  assert.ok(list.count <= maxPickCells(n));

  march({ origin: { x: 0, y: 0, z: 0 }, direction: { x: Number.NaN, y: 0, z: 0 } }, n, list);
  assert.equal(list.count, 0, "a NaN ray crosses nothing rather than looping");
});

test("the depth index clamps to the pick list", () => {
  const n = 16;
  const list = createPickList(n);
  march(unit({ x: -n / 2 - 1, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }), n, list);
  assert.equal(list.count, n);

  assert.equal(clampDepthIndex(list, 0), 0);
  assert.equal(clampDepthIndex(list, n - 1), n - 1);
  assert.equal(clampDepthIndex(list, -1), 0, "wheeling past the near end clamps");
  assert.equal(clampDepthIndex(list, -50), 0);
  assert.equal(clampDepthIndex(list, n), n - 1, "wheeling past the far end clamps");
  assert.equal(clampDepthIndex(list, 10_000), n - 1);
  assert.equal(clampDepthIndex(list, 7.9), 7, "a fractional index resolves to a cell");
  assert.equal(clampDepthIndex(list, Number.NaN), 0);
  assert.equal(clampDepthIndex(list, Infinity), n - 1);

  // An empty list has no candidate: -1, never an index into nothing.
  march(unit({ x: -40, y: -40, z: -40 }, { x: -1, y: 0, z: 0 }), n, list);
  assert.equal(list.count, 0);
  assert.equal(clampDepthIndex(list, 0), -1);
  assert.equal(clampDepthIndex(list, 5), -1);
});

test("toggling the picked cell flips occupancy and the next pick reflects it", () => {
  const n = 16;
  const lattice = createLattice(n);
  const list = createPickList(n);
  const line = unit({ x: -n / 2 - 1, y: 0, z: 0 }, { x: 1, y: 0, z: 0 });

  march(line, n, list);
  const depth = clampDepthIndex(list, 9);
  const candidate: Cell = { gx: -1, gy: -1, gz: -1 };
  cellAt(list, depth, candidate);
  assert.ok(lattice.bounds(candidate.gx, candidate.gy, candidate.gz), "the candidate must be a real cell");

  const index = lattice.index(candidate.gx, candidate.gy, candidate.gz);
  assert.equal(lattice.occupied[index], 0, "the cell starts empty");
  assert.deepEqual(faces(lattice), [], "a hollow lattice owns no faces");
  assert.equal(lattice.toggle(candidate.gx, candidate.gy, candidate.gz), 1);
  assert.equal(lattice.occupied[index], 1);

  // The pick list is geometry, not occupancy: the same ray re-picks the same cells at the same depth.
  march(line, n, list);
  assert.equal(clampDepthIndex(list, 9), depth);
  const again: Cell = { gx: -1, gy: -1, gz: -1 };
  cellAt(list, clampDepthIndex(list, 9), again);
  assert.deepEqual(again, candidate, "the same depth index resolves the same candidate");
  assert.ok(faces(lattice).includes(index), "the placed cell now owns a visible face");

  // Wheeling past the end reaches the deep cell of the column, so an interior cell is placeable (acceptance 8).
  const deep: Cell = { gx: -1, gy: -1, gz: -1 };
  cellAt(list, clampDepthIndex(list, 999), deep);
  assert.notEqual(deep.gx, candidate.gx, "the far cell differs from the near one");
  assert.equal(lattice.toggle(deep.gx, deep.gy, deep.gz), 1);
  march(line, n, list);
  const far: Cell = { gx: -1, gy: -1, gz: -1 };
  cellAt(list, clampDepthIndex(list, list.count - 1), far);
  assert.deepEqual(far, deep, "the far candidate survives wheeling past the end");
});

test("an N change rebuilds occupancy at the new size and the march follows it", () => {
  const lattice = createLattice(16);
  lattice.toggle(3, 4, 5);
  assert.equal(faces(lattice).length > 0, true, "phase 4 face enumeration needs a placed cell");

  const list = createPickList(16);
  march(unit({ x: -9, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }), 16, list);
  assert.equal(list.count, 16);

  lattice.rebuild(64);
  assert.equal(lattice.N, 64);
  assert.equal(lattice.occupied.length, 64 ** 3);
  assert.ok(lattice.occupied.every((v) => v === 0), "the rebuilt lattice is hollow");

  march(unit({ x: -33, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }), 64, list);
  assert.equal(list.count, 64, "the same reusable list walks the new lattice");
  assert.ok(list.cells.length >= maxPickCells(64) * 3, "the buffer grew to the new cap");

  // A requested N that is not a multiple of 16 marches the rounded-up lattice (R1).
  const rounded = createPickList(17);
  march(unit({ x: -17, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }), 17, rounded);
  assert.equal(rounded.count, 32, "N=17 marches as 32");
  march(unit({ x: -9, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }), 1, rounded);
  assert.equal(rounded.count, 16, "an N below the floor marches as 16");
});
