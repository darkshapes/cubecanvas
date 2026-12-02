import { strictEqual, deepEqual } from "node:assert";
import { test } from "node:test";
import { createLattice } from "../src/interface/lattice.ts";
import {
  parseOp,
  encodeOp,
  encodeState,
  parseState,
  cellsFromLattice,
  applyStateToLattice,
  type ClientOp,
  type StateMessage,
} from "../src/protocol.ts";

// --- parseOp ---

test("parseOp accepts every valid operation", () => {
  deepEqual(parseOp({ op: "sync" }), { op: "sync" });
  deepEqual(parseOp({ op: "reset" }), { op: "reset" });
  deepEqual(parseOp({ op: "place", cell: [0, 3, 15] }), { op: "place", cell: [0, 3, 15] });
  deepEqual(parseOp({ op: "erase", cell: [2, 3, 4] }), { op: "erase", cell: [2, 3, 4] });
  deepEqual(parseOp({ op: "setN", n: 32 }), { op: "setN", n: 32 });
});

test("parseOp rejects malformed input without throwing", () => {
  strictEqual(parseOp(null), null);
  strictEqual(parseOp("toggle"), null);
  strictEqual(parseOp({}), null);
  strictEqual(parseOp({ op: "nope" }), null);
  strictEqual(parseOp({ op: "toggle", x: 0, y: 0, z: 0 }), null); // legacy op is gone
  strictEqual(parseOp({ op: "place" }), null); // missing cell
  strictEqual(parseOp({ op: "place", cell: [0, 0] }), null); // 2-tuple
  strictEqual(parseOp({ op: "place", cell: [0, 0, 0, 0] }), null); // 4-tuple
  strictEqual(parseOp({ op: "place", cell: [1.5, 0, 0] }), null); // non-integer
  strictEqual(parseOp({ op: "place", cell: [-1, 0, 0] }), null); // negative
  strictEqual(parseOp({ op: "erase", cell: "nope" }), null);
  strictEqual(parseOp({ op: "setN", n: 0 }), null);
  strictEqual(parseOp({ op: "setN", n: 2.5 }), null);
});

test("encodeOp round-trips through parseOp", () => {
  const ops: ClientOp[] = [
    { op: "sync" },
    { op: "reset" },
    { op: "place", cell: [5, 6, 7] },
    { op: "erase", cell: [5, 6, 7] },
    { op: "setN", n: 48 },
  ];
  for (const op of ops) {
    deepEqual(parseOp(JSON.parse(encodeOp(op))), op);
  }
});

// --- parseState / encodeState ---

test("parseState accepts a well-formed snapshot", () => {
  const msg = { type: "state", revision: 3, n: 16, cells: [[0, 0, 0], [15, 15, 15]] };
  deepEqual(parseState(msg), msg);
});

test("parseState rejects malformed snapshots without throwing", () => {
  strictEqual(parseState(null), null);
  strictEqual(parseState({ type: "other", revision: 0, n: 1, cells: [] }), null);
  strictEqual(parseState({ type: "state", revision: "x", n: 1, cells: [] }), null);
  strictEqual(parseState({ type: "state", revision: -1, n: 1, cells: [] }), null);
  strictEqual(parseState({ type: "state", revision: 0, n: 0, cells: [] }), null);
  strictEqual(parseState({ type: "state", revision: 0, n: 1 }), null); // no cells
  strictEqual(parseState({ type: "state", revision: 0, n: 1, cells: "nope" }), null);
  strictEqual(parseState({ type: "state", revision: 0, n: 1, cells: [[0, 0]] }), null); // 2-tuple
  strictEqual(parseState({ type: "state", revision: 0, n: 1, cells: [[0, 0, 0.5]] }), null);
});

test("encodeState round-trips through parseState", () => {
  const msg: StateMessage = { type: "state", revision: 42, n: 32, cells: [[1, 2, 3], [31, 31, 31]] };
  deepEqual(parseState(JSON.parse(encodeState(msg))), msg);
});

// --- cellsFromLattice ---

test("cellsFromLattice is empty for a hollow lattice", () => {
  deepEqual(cellsFromLattice(createLattice(16)), []);
});

test("cellsFromLattice lists exactly the placed cells", () => {
  const lat = createLattice(16);
  lat.toggle(0, 0, 0);
  lat.toggle(3, 4, 5);
  lat.toggle(15, 15, 15);
  const cells = cellsFromLattice(lat);
  deepEqual(cells.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]), [
    [0, 0, 0],
    [3, 4, 5],
    [15, 15, 15],
  ]);
  strictEqual(cells.length, 3);
});

// --- applyStateToLattice ---

test("applyStateToLattice replaces all cells", () => {
  const lat = createLattice(16);
  lat.toggle(0, 0, 0);
  lat.toggle(1, 0, 0);
  applyStateToLattice(lat, { type: "state", revision: 1, n: 16, cells: [[9, 9, 9]] });
  const cells = cellsFromLattice(lat);
  deepEqual(cells, [[9, 9, 9]]);
});

test("applyStateToLattice clears everything for an empty snapshot", () => {
  const lat = createLattice(16);
  lat.toggle(2, 2, 2);
  applyStateToLattice(lat, { type: "state", revision: 2, n: 16, cells: [] });
  deepEqual(cellsFromLattice(lat), []);
});

test("applyStateToLattice skips out-of-bounds coordinates", () => {
  const lat = createLattice(4);
  applyStateToLattice(lat, {
    type: "state",
    revision: 1,
    n: 4,
    cells: [[0, 0, 0], [99, 0, 0], [0, -1, 0], [0, 0, 16]],
  });
  deepEqual(cellsFromLattice(lat), [[0, 0, 0]]);
});
