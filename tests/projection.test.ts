import { strictEqual, ok } from "node:assert";
import { test } from "node:test";
import {
  buildRotation,
  project,
  unproject,
  fitScale,
  roundUpN,
  clampFocal,
} from "../src/projection.ts";

function v3(x: number, y: number, z: number): Float64Array {
  return new Float64Array([x, y, z]);
}

function v2(x: number, y: number): Float64Array {
  return new Float64Array([x, y]);
}

// Round-trip: project p -> s, unproject s -> ray, verify p lies on the ray.
function roundTrip(yaw: number, pitch: number, roll: number) {
  return () => {
    const center = v2(400, 300);
    const scale = 50;
    const f = 48;
    const rot = buildRotation(yaw, pitch, roll);
    const points = [
      v3(0, 0, 0),
      v3(16, 16, 16),
      v3(-5, 3, 10),
      v3(100, -100, 50),
      v3(0.1, -0.2, 0.3),
    ];
    const o = new Float64Array(3);
    const d = new Float64Array(3);
    for (const p of points) {
      const s = v2(0, 0);
      project(p, center, scale, f, rot, s);
      unproject(s, center, scale, f, rot, o, d);
      const dd = d[0]! * d[0]! + d[1]! * d[1]! + d[2]! * d[2]!;
      const po0 = p[0]! - o[0]!;
      const po1 = p[1]! - o[1]!;
      const po2 = p[2]! - o[2]!;
      const tParam = (po0 * d[0]! + po1 * d[1]! + po2 * d[2]!) / dd;
      const rx = o[0]! + tParam * d[0]!;
      const ry = o[1]! + tParam * d[1]!;
      const rz = o[2]! + tParam * d[2]!;
      ok(Math.abs(rx - p[0]!) < 1e-6, `x: ${rx} vs ${p[0]!}`);
      ok(Math.abs(ry - p[1]!) < 1e-6, `y: ${ry} vs ${p[1]!}`);
      ok(Math.abs(rz - p[2]!) < 1e-6, `z: ${rz} vs ${p[2]!}`);
    }
  };
}

test("roundUpN: N < 16 becomes 16", () => {
  strictEqual(roundUpN(1), 16);
  strictEqual(roundUpN(15), 16);
  strictEqual(roundUpN(16), 16);
});

test("roundUpN: N % 16 !== 0 rounds up", () => {
  strictEqual(roundUpN(17), 32);
  strictEqual(roundUpN(33), 48);
  strictEqual(roundUpN(32), 32);
  strictEqual(roundUpN(48), 48);
});

test("project/unproject round-trip, identity rotation", roundTrip(0, 0, 0));

test("project/unproject round-trip, non-zero rotation", roundTrip(0.7, -0.4, 0.9));

test("clampFocal enforces f >= 1.5 * N", () => {
  strictEqual(clampFocal(10, 16), 24); // 1.5 * 16
  strictEqual(clampFocal(30, 16), 30); // already above floor
  strictEqual(clampFocal(0, 16), 24);
  strictEqual(clampFocal(100, 100), 150); // 1.5 * 100
});

test("fitScale: N = 16 and N = 1024 fit within 80% of viewport", () => {
  const viewportW = 800;
  const viewportH = 600;
  const limitW = 0.8 * viewportW;
  const limitH = 0.8 * viewportH;
  const rot = buildRotation(0, 0, 0);
  const center = v2(0, 0);
  const p = v3(0, 0, 0);
  const s = v2(0, 0);

  for (const N of [16, 1024]) {
    const f = 1.5 * N; // at the floor
    const scale = fitScale(N, viewportW, viewportH, f);
    ok(scale > 0, `scale must be positive for N=${N}`);
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (let z = 0; z <= 1; z++) {
      p[2] = z * N;
      for (let y = 0; y <= 1; y++) {
        p[1] = y * N;
        for (let x = 0; x <= 1; x++) {
          p[0] = x * N;
          project(p, center, scale, f, rot, s);
          const sx = s[0]!;
          const sy = s[1]!;
          if (sx < minX) minX = sx;
          if (sx > maxX) maxX = sx;
          if (sy < minY) minY = sy;
          if (sy > maxY) maxY = sy;
        }
      }
    }
    const spanW = maxX - minX;
    const spanH = maxY - minY;
    ok(spanW <= limitW + 1e-3, `N=${N} width ${spanW} > ${limitW}`);
    ok(spanH <= limitH + 1e-3, `N=${N} height ${spanH} > ${limitH}`);
  }
});
