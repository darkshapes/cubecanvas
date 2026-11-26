import { strictEqual } from "node:assert";
import { test } from "node:test";
import { createLattice } from "../src/lattice.ts";

test("N < 16 becomes 16", () => {
  const lat = createLattice(1);
  strictEqual(lat.N, 16);
});

test("N % 16 !== 0 rounds up to next multiple of 16", () => {
  strictEqual(createLattice(17).N, 32);
  strictEqual(createLattice(33).N, 48);
  strictEqual(createLattice(16).N, 16);
  strictEqual(createLattice(32).N, 32);
});

test("index round-trip", () => {
  const lat = createLattice(16);
  const { encode, decode } = lat;
  for (let gz = 0; gz < 16; gz++) {
    for (let gy = 0; gy < 16; gy++) {
      for (let gx = 0; gx < 16; gx++) {
        const d = decode(encode(gx, gy, gz));
        strictEqual(d.gx, gx);
        strictEqual(d.gy, gy);
        strictEqual(d.gz, gz);
      }
    }
  }
});

test("toggle flips state; toggle twice restores", () => {
  const lat = createLattice(16);
  strictEqual(lat.toggle(0, 0, 0), 1);
  strictEqual(lat.toggle(0, 0, 0), 0);
  strictEqual(lat.toggle(0, 0, 0), 1);
});

test("out-of-bounds neighbour yields a face", () => {
  const lat = createLattice(16);
  lat.toggle(0, 0, 0);
  strictEqual(lat.hasNeighbourFace(0, 0, 0, 0, -1), true);
  strictEqual(lat.hasNeighbourFace(0, 0, 0, 0, 1), true);
  strictEqual(lat.hasNeighbourFace(0, 0, 0, 1, -1), true);
  strictEqual(lat.hasNeighbourFace(0, 0, 0, 1, 1), true);
  strictEqual(lat.hasNeighbourFace(0, 0, 0, 2, -1), true);
  strictEqual(lat.hasNeighbourFace(0, 0, 0, 2, 1), true);
});

test("shared internal face yields none", () => {
  const lat = createLattice(16);
  lat.toggle(0, 0, 0);
  lat.toggle(1, 0, 0);
  strictEqual(lat.hasNeighbourFace(0, 0, 0, 0, 1), false);
  strictEqual(lat.hasNeighbourFace(1, 0, 0, 0, -1), false);
});

test("inBounds rejects coordinates outside [0, N)", () => {
  const lat = createLattice(16);
  strictEqual(lat.inBounds(0, 0, 0), true);
  strictEqual(lat.inBounds(15, 15, 15), true);
  strictEqual(lat.inBounds(-1, 0, 0), false);
  strictEqual(lat.inBounds(0, -1, 0), false);
  strictEqual(lat.inBounds(0, 0, -1), false);
  strictEqual(lat.inBounds(16, 0, 0), false);
  strictEqual(lat.inBounds(0, 16, 0), false);
  strictEqual(lat.inBounds(0, 0, 16), false);
});

test("enumerateFaces: empty lattice → zero faces", () => {
  const lat = createLattice(16);
  strictEqual(lat.enumerateFaces().length, 0);
});

test("enumerateFaces: one placed cell → up to 6 faces", () => {
  const lat = createLattice(16);
  lat.toggle(0, 0, 0);
  strictEqual(lat.enumerateFaces().length, 6);
});

test("enumerateFaces: two adjacent cells share no internal face", () => {
  const lat = createLattice(16);
  lat.toggle(0, 0, 0);
  lat.toggle(1, 0, 0);
  const faces = lat.enumerateFaces();
  // each cell has 6 faces, they share 1 internal face (x+ of cell 0 / x- of cell 1)
  // total = 6 + 6 - 2 = 10
  strictEqual(faces.length, 10);
});
