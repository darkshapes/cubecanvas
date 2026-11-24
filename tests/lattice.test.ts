import { test } from "node:test";
import assert from "node:assert/strict";
import { createLattice, faces, normalizeN, type Lattice } from "../src/lattice.ts";

const coordsOf = (lattice: Lattice, i: number): [number, number, number] => {
  const { N } = lattice;
  const gx = i % N;
  const gy = ((i / N) | 0) % N;
  const gz = (i / (N * N)) | 0;
  return [gx, gy, gz];
};

const isPlaced = (lattice: Lattice, i: number): boolean => (lattice.occupied[i] ?? 0) === 1;

/** Cells touched by a 3×3×3 block centred on `[cx,cy,cz]`, minus the centre itself. */
const shell3x3x3 = (cx: number, cy: number, cz: number): [number, number, number][] =>
  block3x3x3(cx, cy, cz).filter(
    ([dx, dy, dz]) => !(dx === cx && dy === cy && dz === cz),
  );

/** All 27 cells of the 3×3×3 block centred on `[cx,cy,cz]`, centre included. */
const block3x3x3 = (cx: number, cy: number, cz: number): [number, number, number][] => {
  const cells: [number, number, number][] = [];
  for (let dz = -1; dz <= 1; dz++) {
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) cells.push([cx + dx, cy + dy, cz + dz]);
    }
  }
  return cells;
};

/** Place cells without toggling ones already set, so overlapping blocks stay placed. */
const place = (lattice: Lattice, cells: [number, number, number][]): void => {
  for (const cell of cells) {
    if (!isPlaced(lattice, lattice.index(...cell))) lattice.toggle(...cell);
  }
};

test("index round-trips through the documented decode over a full sweep", () => {
  for (const requested of [16, 64]) {
    const lattice = createLattice(requested);
    assert.equal(lattice.N, requested);
    assert.equal(lattice.occupied.length, requested ** 3);
    for (let gz = 0; gz < lattice.N; gz++) {
      for (let gy = 0; gy < lattice.N; gy++) {
        for (let gx = 0; gx < lattice.N; gx++) {
          const i = lattice.index(gx, gy, gz);
          assert.ok(i >= 0 && i < lattice.occupied.length, `i=${i} out of range`);
          const [dx, dy, dz] = coordsOf(lattice, i);
          assert.deepEqual([dx, dy, dz], [gx, gy, gz], `decode of i=${i} at N=${lattice.N}`);
        }
      }
    }
  }
});

test("index matches i = (gz * N + gy) * N + gx", () => {
  const lattice = createLattice(16);
  const { N } = lattice;
  assert.equal(lattice.index(3, 5, 7), (7 * N + 5) * N + 3);
  assert.equal(lattice.index(0, 0, 0), 0);
  assert.equal(lattice.index(N - 1, N - 1, N - 1), N ** 3 - 1);
});

test("toggle flips 0 to 1 and back, and reports the new state", () => {
  const lattice = createLattice(16);
  const cell: [number, number, number] = [4, 9, 2];
  const i = lattice.index(...cell);

  assert.equal(isPlaced(lattice, i), false);
  assert.equal(lattice.toggle(...cell), 1);
  assert.equal(isPlaced(lattice, i), true);
  assert.equal(lattice.toggle(...cell), 0);
  assert.equal(isPlaced(lattice, i), false);

  // Toggling twice restores the original state byte-for-byte.
  lattice.toggle(...cell);
  lattice.toggle(...cell);
  assert.equal(lattice.occupied[i], 0);
});

test("toggle ignores out-of-bounds input instead of writing a wrapped index", () => {
  const lattice = createLattice(16);
  const { N } = lattice;
  // index(N, 0, 0) would alias index(0, 1, 0) — the guard must stop that write.
  assert.equal(lattice.toggle(N, 0, 0), 0);
  assert.equal(lattice.toggle(-1, 3, 3), 0);
  assert.equal(lattice.toggle(3, 3, N), 0);
  assert.equal(lattice.occupied.every((byte) => byte === 0), true, "nothing was toggled");

  // A placed cell keeps its state when an out-of-bounds toggle is attempted.
  lattice.toggle(0, 1, 0);
  assert.equal(lattice.toggle(N, 0, 0), 0);
  assert.equal(lattice.occupied[lattice.index(0, 1, 0)], 1);
});

test("a cell exposed to the shell boundary owns a face", () => {
  const lattice = createLattice(16);
  // Corner cell with all three in-bounds neighbours placed, so the only thing it
  // is exposed to are the three out-of-bounds neighbours.
  place(lattice, [[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1]]);
  const owner = lattice.index(0, 0, 0);
  assert.ok(faces(lattice).includes(owner), "out-of-bounds neighbour must yield a face");
});

test("a cell surrounded by placed cells owns no face", () => {
  const lattice = createLattice(16);
  place(lattice, shell3x3x3(8, 8, 8));

  const buried = lattice.index(8, 8, 8);
  assert.equal(faces(lattice).includes(buried), false, "shared internal faces yield none");

  // The block around it is still hollow on the outside, so its corners own faces.
  const corner = lattice.index(7, 7, 7);
  assert.ok(faces(lattice).includes(corner));
});

test("a shared internal face is not emitted from either side", () => {
  const lattice = createLattice(16);
  const a: [number, number, number] = [8, 8, 8];
  const b: [number, number, number] = [9, 8, 8];

  // Two overlapping 2×3×3 blocks: a and b share the face between them, and every
  // other neighbour of both cells is placed.
  place(lattice, block3x3x3(...a).concat(block3x3x3(...b)));

  const owners = new Set(faces(lattice));
  assert.equal(owners.has(lattice.index(...a)), false);
  assert.equal(owners.has(lattice.index(...b)), false);
});

test("faces lists each owner once and only owners of exposed placed cells", () => {
  const lattice = createLattice(16);
  const centre: [number, number, number] = [8, 8, 8];
  lattice.toggle(...centre);

  const owners = faces(lattice);
  assert.deepEqual(owners, [lattice.index(...centre)], "single cube owns exactly one entry");
  assert.equal(owners.length, new Set(owners).size, "no duplicate owners");

  for (const i of owners) {
    assert.ok(isPlaced(lattice, i), "only placed cells can own a face");
    const [gx, gy, gz] = coordsOf(lattice, i);
    const emptyNeighbour = ([
      [gx + 1, gy, gz],
      [gx - 1, gy, gz],
      [gx, gy + 1, gz],
      [gx, gy - 1, gz],
      [gx, gy, gz + 1],
      [gx, gy, gz - 1],
    ] as [number, number, number][]).some(
      ([nx, ny, nz]) => !lattice.bounds(nx, ny, nz) || !isPlaced(lattice, lattice.index(nx, ny, nz)),
    );
    assert.ok(emptyNeighbour, `owner ${i} has no empty or outside neighbour`);
  }
});

test("N is rounded up to the next multiple of 16 and never rejected", () => {
  assert.equal(normalizeN(17), 32);
  assert.equal(normalizeN(31), 32);
  assert.equal(normalizeN(33), 48);
  assert.equal(normalizeN(16), 16);
  assert.equal(normalizeN(1024), 1024);
  assert.equal(normalizeN(0), 16);
  assert.equal(normalizeN(-100), 16);
  assert.equal(normalizeN(1), 16);
  assert.equal(normalizeN(Number.NaN), 16);
  assert.deepEqual(
    [1, 17, 63, 65].map((requested) => createLattice(requested).N),
    [16, 32, 64, 80],
  );
});

test("a freshly created lattice is fully hollow", () => {
  const lattice = createLattice(16);
  assert.equal(lattice.N, 16);
  assert.equal(lattice.occupied.length, 16 ** 3);
  assert.equal(lattice.occupied.every((byte) => byte === 0), true, "every cell is empty");
  assert.deepEqual(faces(lattice), [], "hollow lattice owns no faces");
});

test("rebuild discards placed cells and reallocates at the new N", () => {
  const lattice = createLattice(16);
  lattice.toggle(3, 3, 3);
  assert.equal(faces(lattice).length, 1);

  const reference = lattice;
  lattice.rebuild(40);
  assert.equal(lattice, reference, "rebuild keeps the object callers hold");
  assert.equal(lattice.N, 48, "40 rounds up to the next multiple of 16");
  assert.equal(lattice.occupied.length, 48 ** 3);
  assert.equal(lattice.occupied.every((byte) => byte === 0), true, "placed cells discarded");
  assert.deepEqual(faces(lattice), []);
  assert.equal(lattice.toggle(47, 47, 47), 1, "new bounds are live");
});
