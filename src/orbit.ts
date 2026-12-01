// Manual orbit (click-drag) state machine.
//
// Once the cursor has moved more than ORBIT_THRESHOLD_PX from the pointerdown
// position (and the drag started outside the projected cube), each pointermove
// rotates the cube by its movement since the last applied rotation: yaw by
// dx, pitch by dy. Rotating by the step — not the net displacement from
// pointerdown — makes the rotation follow the cursor's instantaneous
// direction, including direction changes mid-drag. Both axes are free, so a
// diagonal drag rotates both.
//
// The caller captures the current rotation with beginOrbit() before each drag
// so a new drag continues from where the cube is, including any idle spin.
//
// Headless (no DOM); tested directly from tests/orbit.test.ts.

export interface OrbitState {
  yaw: number;
  pitch: number;
  // Interaction state
  dragging: boolean;
  canOrbit: boolean;      // drag started outside the projected cube (set by the caller)
  orbiting: boolean;      // drag threshold passed, rotation active
  // Pointer position at pointerdown (click vs. drag threshold)
  startX: number;
  startY: number;
  // Rotation anchor: pointer position where rotation was last applied. Steps
  // are measured from here, and it advances on each applied step, so a
  // reversal rotates from the reversal point instead of unwinding the
  // accumulated rotation (what a displacement-from-pointerdown model does).
  anchorX: number;
  anchorY: number;
  // Cursor displacement from pointerdown exceeded the threshold (suppresses the trailing click)
  movedSinceDown: boolean;
  // A rotation step happened since the last frame consumed the state
  pending: boolean;
}

export type OrbitEvent =
  | { action: "start"; x: number; y: number }
  | { action: "move"; x: number; y: number }
  | { action: "end" };

// Pixels the cursor must displace from pointerdown before the drag orbits.
export const ORBIT_THRESHOLD_PX = 3;
// Radians of rotation per pixel of cursor movement along the matching axis.
export const ORBIT_RAD_PER_PX = 0.002;

export function createOrbitState(): OrbitState {
  return {
    yaw: 0,
    pitch: 0,
    dragging: false,
    canOrbit: false,
    orbiting: false,
    startX: 0,
    startY: 0,
    anchorX: 0,
    anchorY: 0,
    movedSinceDown: false,
    pending: false,
  };
}

// Capture the current rotation so a new drag continues from it.
export function beginOrbit(s: OrbitState, yaw: number, pitch: number): void {
  s.yaw = yaw;
  s.pitch = pitch;
}

export function updateOrbit(s: OrbitState, e: OrbitEvent): void {
  switch (e.action) {
    case "start": {
      s.dragging = true;
      s.canOrbit = false; // set by the caller after its own inside-cube test
      s.orbiting = false;
      s.startX = e.x;
      s.startY = e.y;
      s.anchorX = e.x;
      s.anchorY = e.y;
      s.movedSinceDown = false;
      s.pending = false;
      return;
    }

    case "end": {
      s.dragging = false;
      s.orbiting = false;
      return;
    }

    case "move": {
      if (!s.dragging) return;
      s.movedSinceDown = Math.hypot(e.x - s.startX, e.y - s.startY) > ORBIT_THRESHOLD_PX;
      if (!s.orbiting && s.canOrbit && s.movedSinceDown) s.orbiting = true;
      if (!s.orbiting) return;
      // Apply each axis independently from its anchor; pre-threshold
      // movement is applied in full when the drag crosses the threshold.
      const ddx = e.x - s.anchorX;
      const ddy = e.y - s.anchorY;
      if (ddx !== 0) {
        s.yaw -= ddx * ORBIT_RAD_PER_PX;
        s.anchorX = e.x;
        s.pending = true;
      }
      if (ddy !== 0) {
        s.pitch -= ddy * ORBIT_RAD_PER_PX;
        s.anchorY = e.y;
        s.pending = true;
      }
    }
  }
}
