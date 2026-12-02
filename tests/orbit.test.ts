import { ok, strictEqual } from "node:assert";
import { test } from "node:test";
import {
  createOrbitState,
  beginOrbit,
  updateOrbit,
  ORBIT_THRESHOLD_PX,
  ORBIT_RAD_PER_PX,
} from "../src/interface/orbit.ts";

const k = ORBIT_RAD_PER_PX; // radians per pixel

let s: ReturnType<typeof createOrbitState>;

// Pointer-event helper.
function makePointer() {
  return {
    down(x: number, y: number) {
      updateOrbit(s, { action: "start", x, y });
    },
    move(x: number, y: number) {
      updateOrbit(s, { action: "move", x, y });
    },
    up() {
      updateOrbit(s, { action: "end" });
    },
  };
}

// `n` steps of (sx, sy) starting at (x, y).
function steps(p: ReturnType<typeof makePointer>, n: number, x: number, y: number, sx: number, sy: number): void {
  for (let i = 0; i < n; i++) {
    x += sx;
    y += sy;
    p.move(x, y);
  }
}

// Per-step rotation accumulates floating-point error, so compare loosely.
function eq(actual: number, expected: number, label: string): void {
  ok(Math.abs(actual - expected) < 1e-15, `${label}: ${actual} vs ${expected}`);
}

// Simulates the caller (main.ts): drag starts outside the projected cube.
function orbitDrag(p: ReturnType<typeof makePointer>, x: number, y: number): void {
  beginOrbit(s, 0, 0);
  p.down(x, y);
  s.canOrbit = true;
}

test("sub-threshold movement: no orbit, no rotation, click stays live", () => {
  s = createOrbitState();
  const p = makePointer();
  orbitDrag(p, 100, 100);
  p.move(101, 100);
  p.move(102, 101); // displacement 2.2px < 3
  strictEqual(s.orbiting, false);
  strictEqual(s.movedSinceDown, false);
  strictEqual(s.yaw, 0);
  strictEqual(s.pitch, 0);
  p.up();
  strictEqual(s.dragging, false);
});

test("still click after pointerdown rotates nothing", () => {
  s = createOrbitState();
  const p = makePointer();
  orbitDrag(p, 100, 100);
  p.move(101, 100);
  p.move(101, 100);
  p.up();
  strictEqual(s.yaw, 0);
  strictEqual(s.pitch, 0);
  strictEqual(s.movedSinceDown, false);
});

test("movement past threshold orbits and suppresses the trailing click", () => {
  s = createOrbitState();
  const p = makePointer();
  orbitDrag(p, 100, 100);
  p.move(104, 100); // 4px displacement
  strictEqual(s.orbiting, true);
  strictEqual(s.movedSinceDown, true);
  p.up();
  // movedSinceDown survives pointerup so the trailing click is suppressed
  strictEqual(s.movedSinceDown, true);
  strictEqual(s.orbiting, false);
});

test("drag right rotates yaw negative, drag left rotates yaw positive", () => {
  for (const dir of [-1, 1] as const) {
    s = createOrbitState();
    const p = makePointer();
    orbitDrag(p, 100, 100);
    steps(p, 5, 100, 100, dir, 0);
    p.up();
    eq(s.yaw, -dir * 5 * k, "yaw");
    strictEqual(s.pitch, 0);
  }
});

test("drag down rotates pitch negative, drag up rotates pitch positive", () => {
  for (const dir of [-1, 1] as const) {
    s = createOrbitState();
    const p = makePointer();
    orbitDrag(p, 100, 100);
    steps(p, 5, 100, 100, 0, dir);
    p.up();
    eq(s.pitch, -dir * 5 * k, "pitch");
    strictEqual(s.yaw, 0);
  }
});

test("reversing the cursor mid-drag reverses the rotation immediately", () => {
  s = createOrbitState();
  const p = makePointer();
  orbitDrag(p, 100, 100);
  steps(p, 10, 100, 100, 1, 0); // yaw = -10k
  eq(s.yaw, -10 * k, "yaw");
  steps(p, 4, 110, 100, -1, 0); // cursor reverses: rotation follows it
  eq(s.yaw, -6 * k, "yaw");
  steps(p, 2, 106, 100, 1, 0); // and back
  eq(s.yaw, -8 * k, "yaw");
});

test("back-and-forth drag depends on the path, not the pointerdown position", () => {
  // The old displacement-from-pointerdown model kept rotating in the original
  // direction until the cursor crossed the pointerdown position; the step
  // model rotates with each movement, in either direction.
  s = createOrbitState();
  const p = makePointer();
  orbitDrag(p, 100, 100);
  steps(p, 10, 100, 100, 1, 0); // to x=110, yaw = -10k
  steps(p, 10, 110, 100, -1, 0); // back to x=100 (pointerdown position), yaw = 0
  eq(s.yaw, 0, "yaw");
  steps(p, 5, 100, 100, -1, 0); // past the pointerdown position, yaw = +5k
  eq(s.yaw, 5 * k, "yaw");
});

test("rotation is path-based, independent of event granularity", () => {
  // Same path, different pointer-event counts -> same total rotation.
  const results: number[] = [];
  for (const stepPx of [1, 2, 5]) {
    s = createOrbitState();
    const p = makePointer();
    orbitDrag(p, 100, 100);
    const target = 137;
    let x = 100;
    while (x < target) {
      x = Math.min(x + stepPx, target);
      p.move(x, 100);
    }
    results.push(s.yaw);
  }
  ok(Math.abs(results[0]! - results[1]!) < 1e-15);
  ok(Math.abs(results[1]! - results[2]!) < 1e-15);
  ok(Math.abs(results[0]! - -37 * k) < 1e-12);
});

test("diagonal drag rotates both axes by their components", () => {
  s = createOrbitState();
  const p = makePointer();
  orbitDrag(p, 100, 100);
  steps(p, 6, 100, 100, 1, 2);
  eq(s.yaw, -6 * k, "yaw");
  eq(s.pitch, -12 * k, "pitch");
});

test("drag starting inside the projected cube never orbits", () => {
  s = createOrbitState();
  const p = makePointer();
  beginOrbit(s, 0.5, -0.25);
  p.down(100, 100);
  s.canOrbit = false;
  steps(p, 20, 100, 100, 1, 0);
  p.up();
  strictEqual(s.orbiting, false);
  strictEqual(s.yaw, 0.5);
  strictEqual(s.pitch, -0.25);
  // No rotation, but the pointer moved > 3px, so a trailing click is still
  // suppressed.
  strictEqual(s.movedSinceDown, true);
});

test("a new drag continues from the captured rotation, including idle spin", () => {
  s = createOrbitState();
  const p = makePointer();
  orbitDrag(p, 100, 100);
  steps(p, 10, 100, 100, 1, 0);
  p.up();
  const yawAfterFirst = s.yaw;
  // Idle spin advanced yaw between drags.
  beginOrbit(s, yawAfterFirst + 0.01, 0);
  p.down(200, 200);
  s.canOrbit = true;
  steps(p, 5, 200, 200, 1, 0);
  eq(s.yaw, yawAfterFirst + 0.01 - 5 * k, "yaw");
});

test("moves before pointerdown are ignored", () => {
  s = createOrbitState();
  const p = makePointer();
  p.move(100, 100);
  p.move(150, 100);
  strictEqual(s.yaw, 0);
  strictEqual(s.orbiting, false);
});

test("pending is set by a rotation step and cleared by consumption", () => {
  s = createOrbitState();
  const p = makePointer();
  orbitDrag(p, 100, 100);
  strictEqual(s.pending, false);
  steps(p, 5, 100, 100, 1, 0);
  strictEqual(s.pending, true);
  s.pending = false; // frame() consumes
  p.move(105, 100); // still: no new rotation
  strictEqual(s.pending, false);
});

test("pre-threshold movement is not applied to the rotation", () => {
  s = createOrbitState();
  const p = makePointer();
  orbitDrag(p, 100, 100);
  p.move(102, 100); // 2px: below threshold, no rotation
  strictEqual(s.yaw, 0);
  p.move(106, 100); // 6px total: orbits, and the whole movement applies
  // (same total as a displacement-from-pointerdown model)
  eq(s.yaw, -6 * k, "yaw");
});
