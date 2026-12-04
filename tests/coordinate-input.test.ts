import { strictEqual, ok } from "node:assert";
import { test } from "node:test";
import {
  sanitizeCoordinateInput,
  parseCoordinate,
  resolveTypedCell,
} from "../src/interface/coordinate-input.ts";

// --- sanitizeCoordinateInput ---

test("keeps digits and commas", () => {
  strictEqual(sanitizeCoordinateInput("3,4,5"), "3,4,5");
  strictEqual(sanitizeCoordinateInput("12 34,56"), "1234,56");
});

test("drops letters and symbols", () => {
  strictEqual(sanitizeCoordinateInput("abc"), "");
  strictEqual(sanitizeCoordinateInput("1-2-3"), "123");
  strictEqual(sanitizeCoordinateInput("x=3,y=4"), "3,4");
  strictEqual(sanitizeCoordinateInput("  3 , 4 "), "3,4");
  // commas are allowed characters, so the letters are dropped but commas stay
  strictEqual(sanitizeCoordinateInput("a,b,c"), ",,");
});

test("empty and whitespace-only become empty", () => {
  strictEqual(sanitizeCoordinateInput(""), "");
  strictEqual(sanitizeCoordinateInput("   "), "");
});

// --- parseCoordinate ---

test("complete in-bounds triple parses", () => {
  const c = parseCoordinate("3,4,5", 16);
  strictEqual(c.gx, 3);
  strictEqual(c.gy, 4);
  strictEqual(c.gz, 5);
  strictEqual(c.complete, true);
});

test("partial input is not complete", () => {
  strictEqual(parseCoordinate("3", 16).complete, false);
  strictEqual(parseCoordinate("3,", 16).complete, false);
  strictEqual(parseCoordinate("3,4", 16).complete, false);
  strictEqual(parseCoordinate("", 16).complete, false);
});

test("a component exceeding N is ignored", () => {
  // N=16: valid 0..15; 16 is out of bounds.
  strictEqual(parseCoordinate("3,4,16", 16).complete, false);
  strictEqual(parseCoordinate("3,4,16", 16).gz, null);
  strictEqual(parseCoordinate("16,4,5", 16).gx, null);
  strictEqual(parseCoordinate("3,16,5", 16).gy, null);
});

test("boundary values at N-1 are accepted", () => {
  const c = parseCoordinate("15,15,15", 16);
  strictEqual(c.complete, true);
  strictEqual(c.gx, 15);
  strictEqual(c.gz, 15);
});

test("a fourth field is ignored (a cell is 3D)", () => {
  const c = parseCoordinate("1,2,3,9", 16);
  strictEqual(c.complete, true);
  strictEqual(c.gx, 1);
  strictEqual(c.gy, 2);
  strictEqual(c.gz, 3);
});

test("leading zeros are read as the number", () => {
  const c = parseCoordinate("01,2,3", 16);
  strictEqual(c.complete, true);
  strictEqual(c.gx, 1);
});

test("extra commas are tolerated as empty fields", () => {
  strictEqual(parseCoordinate(",3,4", 16).complete, false); // x missing
  strictEqual(parseCoordinate("3,,5", 16).complete, false); // y missing
  strictEqual(parseCoordinate("3,4,", 16).complete, false); // z missing
});

// --- resolveTypedCell ---

test("resolves a complete in-bounds cell", () => {
  strictEqual(JSON.stringify(resolveTypedCell("3,4,5", 16)), JSON.stringify({ gx: 3, gy: 4, gz: 5 }));
});

test("returns null for incomplete or out-of-bounds", () => {
  strictEqual(resolveTypedCell("3,4", 16), null);
  strictEqual(resolveTypedCell("3,4,16", 16), null);
  strictEqual(resolveTypedCell("", 16), null);
  strictEqual(resolveTypedCell("a,b,c", 16), null);
});

test("respects the lattice size", () => {
  strictEqual(resolveTypedCell("10,10,10", 16) === null, false);
  strictEqual(resolveTypedCell("10,10,10", 11) === null, false);
  ok(resolveTypedCell("10,10,10", 10) === null, "10 == N is out of bounds for N=10");
});

test("a very long digit field is out of bounds, not an error", () => {
  // A huge number exceeds N and is ignored; parsing must not throw.
  strictEqual(resolveTypedCell("999999999999999999999,1,2", 16), null);
  strictEqual(parseCoordinate("999999999999999999999,1,2", 16).complete, false);
});
