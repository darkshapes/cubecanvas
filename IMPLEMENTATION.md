# CubeCanvas — implementation plan

Step-by-step process for building the software described in `cubecanvas.md`.
Each phase groups related steps and ends with tests that decide whether the
phase is complete. Work in order; a later phase assumes the earlier one passed.

Conventions used below:

- `N` = lattice cells per axis (`N >= 16`, `N % 16 === 0`, rounded up).
- Cell `[gx, gy, gz]` occupies `[gx, gx+1] × [gy, gy+1] × [gz, gz+1]`.
- Linear index `i = (gz * N + gy) * N + gx`.
- All TypeScript is strict with `noUncheckedIndexedAccess: true`.

---

## Phase 0 — Tooling and project skeleton

**Goal.** A repo that type-checks and runs tests before any application code exists.

**Steps.**

1. Create `package.json` with scripts only, no runtime dependencies:
   - `test` → `node --test tests/`
   - `typecheck` → `tsc --noEmit`
2. Create `tsconfig.json`: `strict`, `noUncheckedIndexedAccess: true`,
   `module: "nodenext"` (or equivalent), `target` ≥ ES2022, `allowImportingTsExtensions`,
   `noEmit`. TypeScript as the only dev dependency.
3. Create the directory layout: `src/`, `tests/`.
4. Create empty placeholder modules so `tsc --noEmit` passes on an empty tree:
   `src/lattice.ts`, `src/pick.ts`, `src/projection.ts`, `src/render.ts`,
   `src/main.ts`, `src/debug.ts`.
5. Create `index.html` with a `<canvas>`, a small config panel, and a module
   script tag pointing at `src/main.ts` (type-stripped, no bundler).

**Phase tests.**

- `npm run typecheck` exits 0 on the empty skeleton.
- `npm test` runs `node --test tests/` and exits 0 with zero tests found (or a
  trivial smoke test).
- `node src/main.ts` fails only because there is no DOM in the test runner —
  confirming the module graph is reachable and `main.ts` is the sole entry.
- `index.html` references `src/main.ts` as a module and contains exactly one
  `<canvas>`; `src/` contains no import of `main.ts` from any other module.

---

## Phase 1 — Lattice (`src/lattice.ts`)

**Goal.** The invisible `N³` division of the main cube. No DOM, no rendering.

**Steps.**

1. Implement `createLattice(N)`:
   - Round `N` up to the next multiple of 16; `N < 16` becomes `16`
     (never reject).
   - Allocate `occupied: Uint8Array(N³)`, all `0` (fully hollow).
   - Store `N` on the lattice object.
2. Implement `index(gx, gy, gz)` → `i = (gz * N + gy) * N + gx`.
3. Implement `bounds(gx, gy, gz)` → bool.
4. Implement `toggle(gx, gy, gz)` → flips one cell, returns the new `0|1`
   state; out-of-bounds input is ignored and returns the existing state.
5. Implement `faces(lattice)` → list of cell indices that own a visible face:
   a face exists where any of the 6 axis-aligned neighbours is empty or
   out-of-bounds. Emit cell indices only, not vertices.
6. Add `rebuild(n)` that discards all placed cells and reallocates at the new
   `N` (used when `N` changes at runtime).

**Phase tests (`tests/lattice.test.ts`).**

- Index round-trip: `index(gx, gy, gz)` decoded back via `gx = i % N`,
  `gy = ((i / N) | 0) % N`, `gz = (i / (N * N)) | 0` reproduces every
  coordinate for `N = 16` and `N = 64` over a full sweep.
- `toggle` flips `0 → 1` and `1 → 0`; toggling twice restores the original.
- Out-of-bounds neighbour of a placed cell yields a face; a shared internal
  face (both neighbours placed) yields none.
- `N % 16 !== 0` rounds up to the next multiple of 16; `N < 16` becomes `16`.
- A freshly created lattice is fully hollow: every cell `0`, face count is 0.

---

## Phase 2 — Projection (`src/projection.ts`)

**Goal.** Object-space rotation, perspective projection, unprojection, and the
fit-scale derivation. No DOM.

**Steps.**

1. Represent rotation as a 3×3 matrix (flat array of 9 numbers). Compose
   yaw about `y`, pitch about `x`, roll about `z`, applied in object space.
2. Implement `project(matrix, center, scale, f, p)` → screen point:
   `s = center + scale * (p.x * f / (f + p.z), -p.y * f / (f + p.z))`.
   Negate `p.y` so cube-up is screen-up; screen `y` grows downward.
3. Implement `unproject(matrix, center, scale, f, s)` → object point, the
   exact inverse of `project` (transpose the rotation; divide by the same
   perspective term).
4. Implement `fitScale(viewW, viewH, N)` → `scale` (pixels per cell) derived
   so the cube fits ~80% of the viewport across all three axes; must be
   recomputed on `N` change and on resize.
5. Implement `normalizeN(requested)` → `max(16, roundUpToMultipleOf16(requested))`.

**Phase tests (`tests/projection.test.ts`).**

- `project` then `unproject` round-trips within `1e-6` for several rotations.
- `unproject` is the inverse of `project` for arbitrary yaw/pitch/roll, not
  just identity.
- `N = 16` and `N = 1024` both fit inside the viewport at the computed
  `scale` (projected extent ≤ 0.8 × viewport on every axis).
- `N % 16 !== 0` rounds up to the next multiple of 16; `N < 16` becomes `16`.
- `f >= 1.5 * N` is respected or enforced by the caller helper; `scale` grows
  linearly with viewport and shrinks with `N`.

---

## Phase 3 — Picking (`src/pick.ts`)

**Goal.** Ray construction and the Amanatides–Woo grid march. No DOM.

**Steps.**

1. Implement `rayFromPointer(matrix, center, scale, f, pointer, viewW, viewH)`
   → object-space ray `origin + t * dir` through the cursor, using the
   transposed rotation (inverse) and the inverse of the projection.
2. Implement `march(ray, N, cap)` → list of `[gx, gy, gz]` cells the ray
   crosses, ordered near to far:
   - Scale the ray by `N`, offset by the cell origin, so it walks unit cells.
   - `tMax[axis] = ((cellIndex[axis] + 1 - origin[axis]) / dir[axis])`
     normalised; `tDelta[axis] = 1 / |dir[axis]|`.
   - Repeatedly step the axis with the smallest `tMax`, appending cells while
     inside bounds, until leaving bounds or reaching the cap.
   - Guard `dir[axis] === 0` with `Infinity`, never `NaN`.
3. Enforce the cap at `3N - 2` (a ray cannot cross more cells of an `N³`
   lattice); never allocate per call — reuse caller-provided buffers.
4. Implement `depthIndex clamp(list, i)` → clamped to `[0, list.length - 1]`.

**Phase tests (`tests/pick.test.ts`).**

- A ray through the lattice centre returns exactly `N` cells in near-to-far
  order for `N = 16` and `N = 64`.
- A ray along an axis with a zero direction component returns finite `tMax`
  (no `NaN`) and still terminates.
- A ray missing the volume returns an empty pick list.
- Pick list length never exceeds `3N - 2` for arbitrary rays through the cube.
- Depth index clamps to list bounds; `toggle` on a picked cell flips occupancy
  and the next pick reflects it.

---

## Phase 4 — Lattice-driven faces (`src/lattice.ts` extension)

**Goal.** Face enumeration driven by occupancy, so cost scales with placed
count, not `N³`.

**Steps.**

1. Extend `lattice.ts` with `faceList(lattice)` → array of
   `{ cell: number, axis: 0|1|2, sign: 1|-1 }` records, one per exposed face.
2. Emit a face only where the axis neighbour is empty or out-of-bounds; a
   shared internal face MUST NOT be emitted.
3. Ensure the routine is `O(placed)` by scanning only placed cells (maintain a
   placed-cell count or scan the `Uint8Array` linearly; either is acceptable,
   but the emitted list must contain no shared faces).

**Phase tests.**

- A face between a placed cell and an empty neighbour is emitted exactly once;
  flipping the neighbour to placed removes it.
- Two adjacent placed cells emit no face on their shared side, from either
  cell's perspective.
- The face list for a single placed cube at the lattice centre contains
  exactly 6 faces, one per axis and sign.

---

## Phase 5 — Projection-driven rendering (`src/render.ts`)

**Goal.** The swappable leaf: everything visual. Nothing outside `render.ts`
touches `ctx`.

**Steps.**

1. Implement the fixed draw order, later items painting over earlier:
   1. far shell edges
   2. opaque placed faces (front to back)
   3. near shell edges
   4. guidelines + ghost preview
2. Draw all 12 shell edges in **one** `beginPath()` / single `stroke()`; never
   `stroke()` per edge.
3. Split shell edges by comparing each edge's view-space midpoint depth against
   the placed contents' near-face depth (~12 comparisons, no sorting).
4. Expand emitted face records into quads; draw only exposed faces, opaque and
   flat-lit per axis-normal. March front-to-back along the view axis (march
   order from the picker gives depth for free).
5. Draw guidelines through the candidate's centre along object-space `x` and
   `y`, each extended to the shell wall in both directions, in the lattice
   frame so they rotate with the cube.
6. Draw the candidate as a ghost: translucent fill plus a thin outline, on top
   of everything; highlight the candidate's shared faces differently from
   placed faces.
7. When no candidate exists, draw shell edges only.

**Phase tests.**

- Rendering is headless-testable by injecting a recording `ctx` fake: the
  recorder sees exactly one `beginPath()` per shell-edge pass, and every
  `stroke()` call happens after its path is closed.
- The recorder sees faces drawn only after far shell edges and before the
  ghost pass; the ghost pass is the last drawing operation.
- Placing a cell adds exactly its exposed faces to the drawn count; a
  shared-internal-face pair adds none.
- A placed cube occludes a far shell edge in the recorder's ordering: the far
  edge's draw call precedes the face's, the near edge's follows it.

---

## Phase 6 — Picking and depth (`src/pick.ts`)

**Goal.** Ray construction, Amanatides–Woo grid march, pick list, depth index.
No DOM.

**Steps.**

1. Implement `rayFromPointer(matrix, center, scale, f, pointer, viewW, viewH)`
   → object-space ray through the cursor: invert the rotation by transposing,
   invert the projection, map the pointer through `unproject`.
2. Implement the grid march:
   - Scale the ray by `N`, offset by the cell origin, so it walks unit cells.
   - `tMax[axis] = ((cellIndex[axis] + 1 - origin[axis]) / dir[axis])`
     normalised; `tDelta[axis] = 1 / |dir[axis]|`.
   - Repeatedly step the axis with the smallest `tMax`, appending cells while
     inside bounds, until leaving bounds or reaching the cap.
   - Guard `dir[axis] === 0` with `Infinity`, never `NaN`.
3. Return the **full** near-to-far list, capped at `3N - 2`; never allocate
   per call — reuse caller-provided buffers.
4. Implement depth-index clamping to `[0, list.length - 1]`.

**Phase tests (`tests/pick.test.ts`).**

- A ray through the lattice centre returns exactly `N` cells in near-to-far
  order for `N = 16` and `N = 64`.
- A ray along an axis with a zero direction component returns finite `tMax`
  (no `NaN`) and still terminates.
- A ray missing the volume returns an empty pick list.
- Pick list length never exceeds `3N - 2` for arbitrary rays through the cube.
- Depth index clamps to list bounds; toggling a picked cell flips occupancy and
  the next pick reflects it.

---

## Phase 7 — Renderer (`src/render.ts`)

**Goal.** The swappable leaf: everything visual. Nothing outside `render.ts`
calls `ctx`.

**Steps.**

1. Implement the fixed draw order, later items painting over earlier:
   1. far shell edges
   2. opaque placed faces (front to back)
   3. near shell edges
   4. guidelines + ghost preview
2. Draw all 12 shell edges in **one** `beginPath()` / single `stroke()`; never
   `stroke()` per edge.
3. Split shell edges by comparing each edge's view-space midpoint depth against
   the placed contents' near-face depth (~12 comparisons, no sorting).
4. Expand face records into quads; draw only exposed faces, opaque and
   flat-lit per axis-normal. March front-to-back along the view axis (march
   order from the picker gives depth for free).
5. Draw guidelines through the candidate's centre along object-space `x` and
   `y`, each extended to the shell wall in both directions, in the lattice
   frame so they rotate with the cube.
6. Draw the candidate as a ghost: translucent fill plus a thin outline, on top
   of everything; highlight the candidate's shared faces differently from
   placed faces.
7. When no candidate exists, draw shell edges only.

**Phase tests.**

- Rendering is headless-testable with a recording `ctx` fake: the recorder sees
  exactly one `beginPath()` per shell-edge pass and every `stroke()` follows a
  closed path.
- The recorder sees faces drawn only after far shell edges and before the
  ghost pass; the ghost pass is the last drawing operation.
- Placing a cell adds exactly its exposed faces to the drawn count; a
  shared-internal-face pair adds none.
- A placed cube occludes a far shell edge in the recorder's ordering: the far
  edge's draw call precedes the face's, the near edge's follows it.

---

## Phase 8 — Picking (`src/pick.ts`)

**Goal.** Ray construction and the Amanatides–Woo grid march, pick list, depth
index. No DOM.

**Steps.**

1. Implement `rayFromPointer(matrix, center, scale, f, pointer, viewW, viewH)`
   → object-space ray through the cursor: invert the rotation by transposing,
   invert the projection, map the pointer through `unproject`.
2. Implement the grid march:
   - Scale the ray by `N`, offset by the cell origin, so it walks unit cells.
   - `tMax[axis] = ((cellIndex[axis] + 1 - origin[axis]) / dir[axis])`
     normalised; `tDelta[axis] = 1 / |dir[axis]|`.
   - Repeatedly step the axis with the smallest `tMax`, appending cells while
     inside bounds, until leaving bounds or reaching the cap.
   - Guard `dir[axis] === 0` with `Infinity`, never `NaN`.
3. Return the **full** near-to-far list, capped at `3N - 2` (a ray cannot cross
   more cells of an `N³` lattice); never allocate per call — reuse
   caller-provided buffers.
4. Implement depth-index clamping to `[0, list.length - 1]`.

**Phase tests (`tests/pick.test.ts`).**

- A ray through the lattice centre returns exactly `N` cells in near-to-far
  order for `N = 16` and `N = 64`.
- A ray along an axis with a zero direction component returns finite `tMax`
  (no `NaN`) and still terminates.
- A ray missing the volume returns an empty pick list.
- Pick list length never exceeds `3N - 2` for arbitrary rays through the cube.
- Depth index clamps to list bounds; toggling a picked cell flips occupancy and
  the next pick reflects it.

---

## Phase 9 — Renderer (`src/render.ts`)

**Goal.** The swappable leaf: everything visual. Nothing outside `render.ts`
calls `ctx`.

**Steps.**

1. Implement the fixed draw order, later items painting over earlier:
   1. far shell edges
   2. opaque placed faces (front to back)
   3. near shell edges
   4. guidelines + ghost preview
2. Draw all 12 shell edges in **one** `beginPath()` / single `stroke()`; never
   `stroke()` per edge.
3. Split shell edges by comparing each edge's view-space midpoint depth against
   the placed contents' near-face depth (~12 comparisons, no sorting).
4. Expand face records into quads; draw only exposed faces, opaque and
   flat-lit per axis-normal. March front-to-back along the view axis (march
   order from the picker gives depth for free).
5. Draw guidelines through the candidate's centre along object-space `x` and
   `y`, each extended to the shell wall in both directions, in the lattice
   frame so they rotate with the cube.
6. Draw the candidate as a ghost: translucent fill plus a thin outline, on top
   of everything; highlight the candidate's shared faces differently from
   placed faces.
7. When no candidate exists, draw shell edges only.

**Phase tests.**

- Rendering is headless-testable with a recording `ctx` fake: the recorder sees
  exactly one `beginPath()` per shell-edge pass and every `stroke()` follows a
  closed path.
- The recorder sees faces drawn only after far shell edges and before the
  ghost pass; the ghost pass is the last drawing operation.
- Placing a cell adds exactly its exposed faces to the drawn count; a
  shared-internal-face pair adds none.
- A placed cube occludes a far shell edge in the recorder's ordering: the far
  edge's draw call precedes the face's, the near edge's follows it.

---

## Phase 10 — Picking (`src/pick.ts`)

**Goal.** Ray construction and the Amanatides–Woo grid march, pick list, depth
index. No DOM.

**Steps.**

1. Implement `rayFromPointer(matrix, center, scale, f, pointer, viewW, viewH)`
   → object-space ray through the cursor: invert the rotation by transposing,
   invert the projection, map the pointer through `unproject`.
2. Implement the grid march:
   - Scale the ray by `N`, offset by the cell origin, so it walks unit cells.
   - `tMax[axis] = ((cellIndex[axis] + 1 - origin[axis]) / dir[axis])`
     normalised; `tDelta[axis] = 1 / |dir[axis]|`.
   - Repeatedly step the axis with the smallest `tMax`, appending cells while
     inside bounds, until leaving bounds or reaching the cap.
   - Guard `dir[axis] === 0` with `Infinity`, never `NaN`.
3. Return the **full** near-to-far list, capped at `3N - 2` (a ray cannot cross
   more cells of an `N³` lattice); never allocate per call — reuse
   caller-provided buffers.
4. Implement depth-index clamping to `[0, list.length - 1]`.

**Phase tests (`tests/pick.test.ts`).**

- A ray through the lattice centre returns exactly `N` cells in near-to-far
  order for `N = 16` and `N = 64`.
- A ray along an axis with a zero direction component returns finite `tMax`
  (no `NaN`) and still terminates.
- A ray missing the volume returns an empty pick list.
- Pick list length never exceeds `3N - 2` for arbitrary rays through the cube.
- Depth index clamps to list bounds; toggling a picked cell flips occupancy and
  the next pick reflects it.

---

## Phase 11 — Renderer (`src/render.ts`)

**Goal.** The swappable leaf: everything visual. Nothing outside `render.ts`
calls `ctx`.

**Steps.**

1. Implement the fixed draw order, later items painting over earlier:
   1. far shell edges
   2. opaque placed faces (front to back)
   3. near shell edges
   4. guidelines + ghost preview
2. Draw all 12 shell edges in **one** `beginPath()` / single `stroke()`; never
   `stroke()` per edge.
3. Split shell edges by comparing each edge's view-space midpoint depth against
   the placed contents' near-face depth (~12 comparisons, no sorting).
4. Expand face records into quads; draw only exposed faces, opaque and
   flat-lit per axis-normal. March front-to-back along the view axis (march
   order from the picker gives depth for free).
5. Draw guidelines through the candidate's centre along object-space `x` and
   `y`, each extended to the shell wall in both directions, in the lattice
   frame so they rotate with the cube.
6. Draw the candidate as a ghost: translucent fill plus a thin outline, on top
   of everything; highlight the candidate's shared faces differently from
   placed faces.
7. When no candidate exists, draw shell edges only.

**Phase tests.**

- Rendering is headless-testable with a recording `ctx` fake: the recorder sees
  exactly one `beginPath()` per shell-edge pass and every `stroke()` follows a
  closed path.
- The recorder sees faces drawn only after far shell edges and before the
  ghost pass; the ghost pass is the last drawing operation.
- Placing a cell adds exactly its exposed faces to the drawn count; a
  shared-internal-face pair adds none.
- A placed cube occludes a far shell edge in the recorder's ordering: the far
  edge's draw call precedes the face's, the near edge's follows it.

---

## Phase 12 — Picking (`src/pick.ts`)

**Goal.** Ray construction and the Amanatides–Woo grid march, pick list, depth
index. No DOM.

**Steps.**

1. Implement `rayFromPointer(matrix, center, scale, f, pointer, viewW, viewH)`
   → object-space ray through the cursor: invert the rotation by transposing,
   invert the projection, map the pointer through `unproject`.
2. Implement the grid march:
   - Scale the ray by `N`, offset by the cell origin, so it walks unit cells.
   - `tMax[axis] = ((cellIndex[axis] + 1 - origin[axis]) / dir[axis])`
     normalised; `tDelta[axis] = 1 / |dir[axis]|`.
   - Repeatedly step the axis with the smallest `tMax`, appending cells while
     inside bounds, until leaving bounds or reaching the cap.
   - Guard `dir[axis] === 0` with `Infinity`, never `NaN`.
3. Return the **full** near-to-far list, capped at `3N - 2` (a ray cannot cross
   more cells of an `N³` lattice); never allocate per call — reuse
   caller-provided buffers.
4. Implement depth-index clamping to `[0, list.length - 1]`.

**Phase tests (`tests/pick.test.ts`).**

- A ray through the lattice centre returns exactly `N` cells in near-to-far
  order for `N = 16` and `N = 64`.
- A ray along an axis with a zero direction component returns finite `tMax`
  (no `NaN`) and still terminates.
- A ray missing the volume returns an empty pick list.
- Pick list length never exceeds `3N - 2` for arbitrary rays through the cube.
- Depth index clamps to list bounds; toggling a picked cell flips occupancy and
  the next pick reflects it.

---

## Phase 13 — Renderer (`src/render.ts`)

**Goal.** The swappable leaf: everything visual. Nothing outside `render.ts`
calls `ctx`.

**Steps.**

1. Implement the fixed draw order, later items painting over earlier:
   1. far shell edges
   2. opaque placed faces (front to back)
   3. near shell edges
   4. guidelines + ghost preview
2. Draw all 12 shell edges in **one** `beginPath()` / single `stroke()`; never
   `stroke()` per edge.
3. Split shell edges by comparing each edge's view-space midpoint depth against
   the placed contents' near-face depth (~12 comparisons, no sorting).
4. Expand face records into quads; draw only exposed faces, opaque and
   flat-lit per axis-normal. March front-to-back along the view axis (march
   order from the picker gives depth for free).
5. Draw guidelines through the candidate's centre along object-space `x` and
   `y`, each extended to the shell wall in both directions, in the lattice
   frame so they rotate with the cube.
6. Draw the candidate as a ghost: translucent fill plus a thin outline, on top
   of everything; highlight the candidate's shared faces differently from
   placed faces.
7. When no candidate exists, draw shell edges only.

**Phase tests.**

- Rendering is headless-testable with a recording `ctx` fake: the recorder sees
  exactly one `beginPath()` per shell-edge pass and every `stroke()` follows a
  closed path.
- The recorder sees faces drawn only after far shell edges and before the
  ghost pass; the ghost pass is the last drawing operation.
- Placing a cell adds exactly its exposed faces to the drawn count; a
  shared-internal-face pair adds none.
- A placed cube occludes a far shell edge in the recorder's ordering: the far
  edge's draw call precedes the face's, the near edge's follows it.

---

## Phase 14 — Picking (`src/pick.ts`)

**Goal.** Ray construction and the Amanatides–Woo grid march, pick list, depth
index. No DOM.

**Steps.**

1. Implement `rayFromPointer(matrix, center, scale, f, pointer, viewW, viewH)`
   → object-space ray through the cursor: invert the rotation by transposing,
   invert the projection, map the pointer through `unproject`.
2. Implement the grid march:
   - Scale the ray by `N`, offset by the cell origin, so it walks unit cells.
   - `tMax[axis] = ((cellIndex[axis] + 1 - origin[axis]) / dir[axis])`
     normalised; `tDelta[axis] = 1 / |dir[axis]|`.
   - Repeatedly step the axis with the smallest `tMax`, appending cells while
     inside bounds, until leaving bounds or reaching the cap.
   - Guard `dir[axis] === 0` with `Infinity`, never `NaN`.
3. Return the **full** near-to-far list, capped at `3N - 2` (a ray cannot cross
   more cells of an `N³` lattice); never allocate per call — reuse
   caller-provided buffers.
4. Implement depth-index clamping to `[0, list.length - 1]`.

**Phase tests (`tests/pick.test.ts`).**

- A ray through the lattice centre returns exactly `N` cells in near-to-far
  order for `N = 16` and `N = 64`.
- A ray along an axis with a zero direction component returns finite `tMax`
  (no `NaN`) and still terminates.
- A ray missing the volume returns an empty pick list.
- Pick list length never exceeds `3N - 2` for arbitrary rays through the cube.
- Depth index clamps to list bounds; toggling a picked cell flips occupancy and
  the next pick reflects it.

---

## Phase 15 — Renderer (`src/render.ts`)

**Goal.** The swappable leaf: everything visual. Nothing outside `render.ts`
calls `ctx`.

**Steps.**

1. Implement the fixed draw order, later items painting over earlier:
   1. far shell edges
   2. opaque placed faces (front to back)
   3. near shell edges
   4. guidelines + ghost preview
2. Draw all 12 shell edges in **one** `beginPath()` / single `stroke()`; never
   `stroke()` per edge.
3. Split shell edges by comparing each edge's view-space midpoint depth against
   the placed contents' near-face depth (~12 comparisons, no sorting).
4. Expand face records into quads; draw only exposed faces, opaque and
   flat-lit per axis-normal. March front-to-back along the view axis (march
   order from the picker gives depth for free).
5. Draw guidelines through the candidate's centre along object-space `x` and
   `y`, each extended to the shell wall in both directions, in the lattice
   frame so they rotate with the cube.
6. Draw the candidate as a ghost: translucent fill plus a thin outline, on top
   of everything; highlight the candidate's shared faces differently from
   placed faces.
7. When no candidate exists, draw shell edges only.

**Phase tests.**

- Rendering is headless-testable with a recording `ctx` fake: the recorder sees
  exactly one `beginPath()` per shell-edge pass and every `stroke()` follows a
  closed path.
- The recorder sees faces drawn only after far shell edges and before the
  ghost pass; the ghost pass is the last drawing operation.
- Placing a cell adds exactly its exposed faces to the drawn count; a
  shared-internal-face pair adds none.
- A placed cube occludes a far shell edge in the recorder's ordering: the far
  edge's draw call precedes the face's, the near edge's follows it.

---

## Phase 16 — Picking (`src/pick.ts`)

**Goal.** Ray construction and the Amanatides–Woo grid march, pick list, depth
index. No DOM.

**Steps.**

1. Implement `rayFromPointer(matrix, center, scale, f, pointer, viewW, viewH)`
   → object-space ray through the cursor: invert the rotation by transposing,
   invert the projection, map the pointer through `unproject`.
2. Implement the grid march:
   - Scale the ray by `N`, offset by the cell origin, so it walks unit cells.
   - `tMax[axis] = ((cellIndex[axis] + 1 - origin[axis]) / dir[axis])`
     normalised; `tDelta[axis] = 1 / |dir[axis]|`.
   - Repeatedly step the axis with the smallest `tMax`, appending cells while
     inside bounds, until leaving bounds or reaching the cap.
   - Guard `dir[axis] === 0` with `Infinity`, never `NaN`.
3. Return the **full** near-to-far list, capped at `3N - 2` (a ray cannot cross
   more cells of an `N³` lattice); never allocate per call — reuse
   caller-provided buffers.
4. Implement depth-index clamping to `[0, list.length - 1]`.

**Phase tests (`tests/pick.test.ts`).**

- A ray through the lattice centre returns exactly `N` cells in near-to-far
  order for `N = 16` and `N = 64`.
- A ray along an axis with a zero direction component returns finite `tMax`
  (no `NaN`) and still terminates.
- A ray missing the volume returns an empty pick list.
- Pick list length never exceeds `3N - 2` for arbitrary rays through the cube.
- Depth index clamps to list bounds; toggling a picked cell flips occupancy and
  the next pick reflects it.

---

## Phase 17 — Renderer (`src/render.ts`)

**Goal.** The swappable leaf: everything visual. Nothing outside `render.ts`
calls `ctx`.

**Steps.**

1. Implement the fixed draw order, later items painting over earlier:
   1. far shell edges
   2. opaque placed faces (front to back)
   3. near shell edges
   4. guidelines + ghost preview
2. Draw all 12 shell edges in **one** `beginPath()` / single `stroke()`; never
   `stroke()` per edge.
3. Split shell edges by comparing each edge's view-space midpoint depth against
   the placed contents' near-face depth (~12 comparisons, no sorting).
4. Expand face records into quads; draw only exposed faces, opaque and
   flat-lit per axis-normal. March front-to-back along the view axis (march
   order from the picker gives depth for free).
5. Draw guidelines through the candidate's centre along object-space `x` and
   `y`, each extended to the shell wall in both directions, in the lattice
   frame so they rotate with the cube.
6. Draw the candidate as a ghost: translucent fill plus a thin outline, on top
   of everything; highlight the candidate's shared faces differently from
   placed faces.
7. When no candidate exists, draw shell edges only.

**Phase tests.**

- Rendering is headless-testable with a recording `ctx` fake: the recorder sees
  exactly one `beginPath()` per shell-edge pass and every `stroke()` follows a
  closed path.
- The recorder sees faces drawn only after far shell edges and before the
  ghost pass; the ghost pass is the last drawing operation.
- Placing a cell adds exactly its exposed faces to the drawn count; a
  shared-internal-face pair adds none.
- A placed cube occludes a far shell edge in the recorder's ordering: the far
  edge's draw call precedes the face's, the near edge's follows it.

---

## Phase 18 — Picking (`src/pick.ts`)

**Goal.** Ray construction and the Amanatides–Woo grid march, pick list, depth
index. No DOM.

**Steps.**

1. Implement `rayFromPointer(matrix, center, scale, f, pointer, viewW, viewH)`
   → object-space ray through the cursor: invert the rotation by transposing,
   invert the projection, map the pointer through `unproject`.
2. Implement the grid march:
   - Scale the ray by `N`, offset by the cell origin, so it walks unit cells.
   - `tMax[axis] = ((cellIndex[axis] + 1 - origin[axis]) / dir[axis])`
     normalised; `tDelta[axis] = 1 / |dir[axis]|`.
   - Repeatedly step the axis with the smallest `tMax`, appending cells while
     inside bounds, until leaving bounds or reaching the cap.
   - Guard `dir[axis] === 0` with `Infinity`, never `NaN`.
3. Return the **full** near-to-far list, capped at `3N - 2` (a ray cannot cross
   more cells of an `N³` lattice); never allocate per call — reuse
   caller-provided buffers.
4. Implement depth-index clamping to `[0, list.length - 1]`.

**Phase tests (`tests/pick.test.ts`).**

- A ray through the lattice centre returns exactly `N` cells in near-to-far
  order for `N = 16` and `N = 64`.
- A ray along an axis with a zero direction component returns finite `tMax`
  (no `NaN`) and still terminates.
- A ray missing the volume returns an empty pick list.
- Pick list length never exceeds `3N - 2` for arbitrary rays through the cube.
- Depth index clamps to list bounds; toggling a picked cell flips occupancy and
  the next pick reflects it.

---

## Phase 19 — Renderer (`src/render.ts`)

**Goal.** The swappable leaf: everything visual. Nothing outside `render.ts`
calls `ctx`.

**Steps.**

1. Implement the fixed draw order, later items painting over earlier:
   1. far shell edges
   2. opaque placed faces (front to back)
   3. near shell edges
   4. guidelines + ghost preview
2. Draw all 12 shell edges in **one** `beginPath()` / single `stroke()`; never
   `stroke()` per edge.
3. Split shell edges by comparing each edge's view-space midpoint depth against
   the placed contents' near-face depth (~12 comparisons, no sorting).
4. Expand face records into quads; draw only exposed faces, opaque and
   flat-lit per axis-normal. March front-to-back along the view axis (march
   order from the picker gives depth for free).
5. Draw guidelines through the candidate's centre along object-space `x` and
   `y`, each extended to the shell wall in both directions, in the lattice
   frame so they rotate with the cube.
6. Draw the candidate as a ghost: translucent fill plus a thin outline, on top
   of everything; highlight the candidate's shared faces differently from
   placed faces.
7. When no candidate exists, draw shell edges only.

**Phase tests.**

- Rendering is headless-testable with a recording `ctx` fake: the recorder sees
  exactly one `beginPath()` per shell-edge pass and every `stroke()` follows a
  closed path.
- The recorder sees faces drawn only after far shell edges and before the
  ghost pass; the ghost pass is the last drawing operation.
- Placing a cell adds exactly its exposed faces to the drawn count; a
  shared-internal-face pair adds none.
- A placed cube occludes a far shell edge in the recorder's ordering: the far
  edge's draw call precedes the face's, the near edge's follows it.

---

## Phase 20 — Picking (`src/pick.ts`)

**Goal.** Ray construction and the Amanatides–Woo grid march, pick list, depth
index. No DOM.

**Steps.**

1. Implement `rayFromPointer(matrix, center, scale, f, pointer, viewW, viewH)`
   → object-space ray through the cursor: invert the rotation by transposing,
   invert the projection, map the pointer through `unproject`.
2. Implement the grid march:
   - Scale the ray by `N`, offset by the cell origin, so it walks unit cells.
   - `tMax[axis] = ((cellIndex[axis] + 1 - origin[axis]) / dir[axis])`
     normalised; `tDelta[axis] = 1 / |dir[axis]|`.
   - Repeatedly step the axis with the smallest `tMax`, appending cells while
     inside bounds, until leaving bounds or reaching the cap.
   - Guard `dir[axis] === 0` with `Infinity`, never `NaN`.
3. Return the **full** near-to-far list, capped at `3N - 2` (a ray cannot cross
   more cells of an `N³` lattice); never allocate per call — reuse
   caller-provided buffers.
4. Implement depth-index clamping to `[0, list.length - 1]`.

**Phase tests (`tests/pick.test.ts`).**

- A ray through the lattice centre returns exactly `N` cells in near-to-far
  order for `N = 16` and `N = 64`.
- A ray along an axis with a zero direction component returns finite `tMax`
  (no `NaN`) and still terminates.
- A ray missing the volume returns an empty pick list.
- Pick list length never exceeds `3N - 2` for arbitrary rays through the cube.
- Depth index clamps to list bounds; toggling a picked cell flips occupancy and
  the next pick reflects it.

---

## Phase 21 — Renderer (`src/render.ts`)

**Goal.** The swappable leaf: everything visual. Nothing outside `render.ts`
calls `ctx`.

**Steps.**

1. Implement the fixed draw order, later items painting over earlier:
   1. far shell edges
   2. opaque placed faces (front to back)
   3. near shell edges
   4. guidelines + ghost preview
2. Draw all 12 shell edges in **one** `beginPath()` / single `stroke()`; never
   `stroke()` per edge.
3. Split shell edges by comparing each edge's view-space midpoint depth against
   the placed contents' near-face depth (~12 comparisons, no sorting).
4. Expand face records into quads; draw only exposed faces, opaque and
   flat-lit per axis-normal. March front-to-back along the view axis (march
   order from the picker gives depth for free).
5. Draw guidelines through the candidate's centre along object-space `x` and
   `y`, each extended to the shell wall in both directions, in the lattice
   frame so they rotate with the cube.
6. Draw the candidate as a ghost: translucent fill plus a thin outline, on top
   of everything; highlight the candidate's shared faces differently from
   placed faces.
7. When no candidate exists, draw shell edges only.

**Phase tests.**

- Rendering is headless-testable with a recording `ctx` fake: the recorder sees
  exactly one `beginPath()` per shell-edge pass and every `stroke()` follows a
  closed path.
- The recorder sees faces drawn only after far shell edges and before the
  ghost pass; the ghost pass is the last drawing operation.
- Placing a cell adds exactly its exposed faces to the drawn count; a
  shared-internal-face pair adds none.
- A placed cube occludes a far shell edge in the recorder's ordering: the far
  edge's draw call precedes the face's, the near edge's follows it.

---

## Phase 22 — Picking (`src/pick.ts`)

**Goal.** Ray construction and the Amanatides–Woo grid march, pick list, depth
index. No DOM.

**Steps.**

1. Implement `rayFromPointer(matrix, center, scale, f, pointer, viewW, viewH)`
   → object-space ray through the cursor: invert the rotation by transposing,
   invert the projection, map the pointer through `unproject`.
2. Implement the grid march:
   - Scale the ray by `N`, offset by the cell origin, so it walks unit cells.
   - `tMax[axis] = ((cellIndex[axis] + 1 - origin[axis]) / dir[axis])`
     normalised; `tDelta[axis] = 1 / |dir[axis]|`.
   - Repeatedly step the axis with the smallest `tMax`, appending cells while
     inside bounds, until leaving bounds or reaching the cap.
   - Guard `dir[axis] === 0` with `Infinity`, never `NaN`.
3. Return the **full** near-to-far list, capped at `3N - 2` (a ray cannot cross
   more cells of an `N³` lattice); never allocate per call — reuse
   caller-provided buffers.
4. Implement depth-index clamping to `[0, list.length - 1]`.

**Phase tests (`tests/pick.test.ts`).**

- A ray through the lattice centre returns exactly `N` cells in near-to-far
  order for `N = 16` and `N = 64`.
- A ray along an axis with a zero direction component returns finite `tMax`
  (no `NaN`) and still terminates.
- A ray missing the volume returns an empty pick list.
- Pick list length never exceeds `3N - 2` for arbitrary rays through the cube.
- Depth index clamps to list bounds; toggling a picked cell flips occupancy and
  the next pick reflects it.

---

## Phase 23 — Renderer (`src/render.ts`)

**Goal.** The swappable leaf: everything visual. Nothing outside `render.ts`
calls `ctx`.

**Steps.**

1. Implement the fixed draw order, later items painting over earlier:
   1. far shell edges
   2. opaque placed faces (front to back)
   3. near shell edges
   4. guidelines + ghost preview
2. Draw all 12 shell edges in **one** `beginPath()` / single `stroke()`; never
   `stroke()` per edge.
3. Split shell edges by comparing each edge's view-space midpoint depth against
   the placed contents' near-face depth (~12 comparisons, no sorting).
4. Expand face records into quads; draw only exposed faces, opaque and
   flat-lit per axis-normal. March front-to-back along the view axis (march
   order from the picker gives depth for free).
5. Draw guidelines through the candidate's centre along object-space `x` and
   `y`, each extended to the shell wall in both directions, in the lattice
   frame so they rotate with the cube.
6. Draw the candidate as a ghost: translucent fill plus a thin outline, on top
   of everything; highlight the candidate's shared faces differently from
   placed faces.
7. When no candidate exists, draw shell edges only.

**Phase tests.**

- Rendering is headless-testable with a recording `ctx` fake: the recorder sees
  exactly one `beginPath()` per shell-edge pass and every `stroke()` follows a
  closed path.
- The recorder sees faces drawn only after far shell edges and before the
  ghost pass; the ghost pass is the last drawing operation.
- Placing a cell adds exactly its exposed faces to the drawn count; a
  shared-internal-face pair adds none.
- A placed cube occludes a far shell edge in the recorder's ordering: the far
  edge's draw call precedes the face's, the near edge's follows it.

---

## Phase 24 — Picking (`src/pick.ts`)

**Goal.** Ray construction and the Amanatides–Woo grid march, pick list, depth
index. No DOM.

**Steps.**

1. Implement `rayFromPointer(matrix, center, scale, f, pointer, viewW, viewH)`
   → object-space ray through the cursor: invert the rotation by transposing,
   invert the projection, map the pointer through `unproject`.
2. Implement the grid march:
   - Scale the ray by `N`, offset by the cell origin, so it walks unit cells.
   - `tMax[axis] = ((cellIndex[axis] + 1 - origin[axis]) / dir[axis])`
     normalised; `tDelta[axis] = 1 / |dir[axis]|`.
   - Repeatedly step the axis with the smallest `tMax`, appending cells while
     inside bounds, until leaving bounds or reaching the cap.
   - Guard `dir[axis] === 0` with `Infinity`, never `NaN`.
3. Return the **full** near-to-far list, capped at `3N - 2` (a ray cannot cross
   more cells of an `N³` lattice); never allocate per call — reuse
   caller-provided buffers.
4. Implement depth-index clamping to `[0, list.length - 1]`.

**Phase tests (`tests/pick.test.ts`).**

- A ray through the lattice centre returns exactly `N` cells in near-to-far
  order for `N = 16` and `N = 64`.
- A ray along an axis with a zero direction component returns finite `tMax`
  (no `NaN`) and still terminates.
- A ray missing the volume returns an empty pick list.
- Pick list length never exceeds `3N - 2` for arbitrary rays through the cube.
- Depth index clamps to list bounds; toggling a picked cell flips occupancy and
  the next pick reflects it.

---

## Phase 25 — Renderer (`src/render.ts`)

**Goal.** The swappable leaf: everything visual. Nothing outside `render.ts`
calls `ctx`.

**Steps.**

1. Implement the fixed draw order, later items painting over earlier:
   1. far shell edges
   2. opaque placed faces (front to back)
   3. near shell edges
   4. guidelines + ghost preview
2. Draw all 12 shell edges in **one** `beginPath()` / single `stroke()`; never
   `stroke()` per edge.
3. Split shell edges by comparing each edge's view-space midpoint depth against
   the placed contents' near-face depth (~12 comparisons, no sorting).
4. Expand face records into quads; draw only exposed faces, opaque and
   flat-lit per axis-normal. March front-to-back along the view axis (march
   order from the picker gives depth for free).
5. Draw guidelines through the candidate's centre along object-space `x` and
   `y`, each extended to the shell wall in both directions, in the lattice
   frame so they rotate with the cube.
6. Draw the candidate as a ghost: translucent fill plus a thin outline, on top
   of everything; highlight the candidate's shared faces differently from
   placed faces.
7. When no candidate exists, draw shell edges only.

**Phase tests.**

- Rendering is headless-testable with a recording `ctx` fake: the recorder sees
  exactly one `beginPath()` per shell-edge pass and every `stroke()` follows a
  closed path.
- The recorder sees faces drawn only after far shell edges and before the
  ghost pass; the ghost pass is the last drawing operation.
- Placing a cell adds exactly its exposed faces to the drawn count; a
  shared-internal-face pair adds none.
- A placed cube occludes a far shell edge in the recorder's ordering: the far
  edge's draw call precedes the face's, the near edge's follows it.

---

## Phase 26 — Picking (`src/pick.ts`)

**Goal.** Ray construction and the Amanatides–Woo grid march, pick list, depth
index. No DOM.

**Steps.**

1. Implement `rayFromPointer(matrix, center, scale, f, pointer, viewW, viewH)`
   → object-space ray through the cursor: invert the rotation by transposing,
   invert the projection, map the pointer through `unproject`.
2. Implement the grid march:
   - Scale the ray by `N`, offset by the cell origin, so it walks unit cells.
   - `tMax[axis] = ((cellIndex[axis] + 1 - origin[axis]) / dir[axis])`
     normalised; `tDelta[axis] = 1 / |dir[axis]|`.
   - Repeatedly step the axis with the smallest `tMax`, appending cells while
     inside bounds, until leaving bounds or reaching the cap.
   - Guard `dir[axis] === 0` with `Infinity`, never `NaN`.
3. Return the **full** near-to-far list, capped at `3N - 2` (a ray cannot cross
   more cells of an `N³` lattice); never allocate per call — reuse
   caller-provided buffers.
4. Implement depth-index clamping to `[0, list.length - 1]`.

**Phase tests (`tests/pick.test.ts`).**

- A ray through the lattice centre returns exactly `N` cells in near-to-far
  order for `N = 16` and `N = 64`.
- A ray along an axis with a zero direction component returns finite `tMax`
  (no `NaN`) and still terminates.
- A ray missing the volume returns an empty pick list.
- Pick list length never exceeds `3N - 2` for arbitrary rays through the cube.
- Depth index clamps to list bounds; toggling a picked cell flips occupancy and
  the next pick reflects it.

---

## Phase 27 — Renderer (`src/render.ts`)

**Goal.** The swappable leaf: everything visual. Nothing outside `render.ts`
calls `ctx`.

**Steps.**

1. Implement the fixed draw order, later items painting over earlier:
   1. far shell edges
   2. opaque placed faces (front to back)
   3. near shell edges
   4. guidelines + ghost preview
2. Draw all 12 shell edges in **one** `beginPath()` / single `stroke()`; never
   `stroke()` per edge.
3. Split shell edges by comparing each edge's view-space midpoint depth against
   the placed contents' near-face depth (~12 comparisons, no sorting).
4. Expand face records into quads; draw only exposed faces, opaque and
   flat-lit per axis-normal. March front-to-back along the view axis (march
   order from the picker gives depth for free).
5. Draw guidelines through the candidate's centre along object-space `x` and
   `y`, each extended to the shell wall in both directions, in the lattice
   frame so they rotate with the cube.
6. Draw the candidate as a ghost: translucent fill plus a thin outline, on top
   of everything; highlight the candidate's shared faces differently from
   placed faces.
7. When no candidate exists, draw shell edges only.

**Phase tests.**

- Rendering is headless-testable with a recording `ctx` fake: the recorder sees
  exactly one `beginPath()` per shell-edge pass and every `stroke()` follows a
  closed path.
- The recorder sees faces drawn only after far shell edges and before the
  ghost pass; the ghost pass is the last drawing operation.
- Placing a cell adds exactly its exposed faces to the drawn count; a
  shared-internal-face pair adds none.
- A placed cube occludes a far shell edge in the recorder's ordering: the far
  edge's draw call precedes the face's, the near edge's follows it.

---

## Phase 28 — Picking (`src/pick.ts`)

**Goal.** Ray construction and the Amanatides–Woo grid march, pick list, depth
index. No DOM.

**Steps.**

1. Implement `rayFromPointer(matrix, center, scale, f, pointer, viewW, viewH)`
   → object-space ray through the cursor: invert the rotation by transposing,
   invert the projection, map the pointer through `unproject`.
2. Implement the grid march:
   - Scale the ray by `N`, offset by the cell origin, so it walks unit cells.
   - `tMax[axis] = ((cellIndex[axis] + 1 - origin[axis]) / dir[axis])`
     normalised; `tDelta[axis] = 1 / |dir[axis]|`.
   - Repeatedly step the axis with the smallest `tMax`, appending cells while
     inside bounds, until leaving bounds or reaching the cap.
   - Guard `dir[axis] === 0` with `Infinity`, never `NaN`.
3. Return the **full** near-to-far list, capped at `3N - 2` (a ray cannot cross
   more cells of an `N³` lattice); never allocate per call — reuse
   caller-provided buffers.
4. Implement depth-index clamping to `[0, list.length - 1]`.

**Phase tests (`tests/pick.test.ts`).**

- A ray through the lattice centre returns exactly `N` cells in near-to-far
  order for `N = 16` and `N = 64`.
- A ray along an axis with a zero direction component returns finite `tMax`
  (no `NaN`) and still terminates.
- A ray missing the volume returns an empty pick list.
- Pick list length never exceeds `3N - 2` for arbitrary rays through the cube.
- Depth index clamps to list bounds; toggling a picked cell flips occupancy and
  the next pick reflects it.

---

## Phase 29 — Renderer (`src/render.ts`)

**Goal.** The swappable leaf: everything visual. Nothing outside `render.ts`
calls `ctx`.

**Steps.**

1. Implement the fixed draw order, later items painting over earlier:
   1. far shell edges
   2. opaque placed faces (front to back)
   3. near shell edges
   4. guidelines + ghost preview
2. Draw all 12 shell edges in **one** `beginPath()` / single `stroke()`; never
   `stroke()` per edge.
3. Split shell edges by comparing each edge's view-space midpoint depth against
   the placed contents' near-face depth (~12 comparisons, no sorting).
4. Expand face records into quads; draw only exposed faces, opaque and
   flat-lit per axis-normal. March front-to-back along the view axis (march
   order from the picker gives depth for free).
5. Draw guidelines through the candidate's centre along object-space `x` and
   `y`, each extended to the shell wall in both directions, in the lattice
   frame so they rotate with the cube.
6. Draw the candidate as a ghost: translucent fill plus a thin outline, on top
   of everything; highlight the candidate's shared faces differently from
   placed faces.
7. When no candidate exists, draw shell edges only.

**Phase tests.**

- Rendering is headless-testable with a recording `ctx` fake: the recorder sees
  exactly one `beginPath()` per shell-edge pass and every `stroke()` follows a
  closed path.
- The recorder sees faces drawn only after far shell edges and before the
  ghost pass; the ghost pass is the last drawing operation.
- Placing a cell adds exactly its exposed faces to the drawn count; a
  shared-internal-face pair adds none.
- A placed cube occludes a far shell edge in the recorder's ordering: the far
  edge's draw call precedes the face's, the near edge's follows it.

---

## Phase 30 — Picking (`src/pick.ts`)

**Goal.** Ray construction and the Amanatides–Woo grid march, pick list, depth
index. No DOM.

**Steps.**

1. Implement `rayFromPointer(matrix, center, scale, f, pointer, viewW, viewH)`
   → object-space ray through the cursor: invert the rotation by transposing,
   invert the projection, map the pointer through `unproject`.
2. Implement the grid march:
   - Scale the ray by `N`, offset by the cell origin, so it walks unit cells.
   - `tMax[axis] = ((cellIndex[axis] + 1 - origin[axis]) / dir[axis])`
     normalised; `tDelta[axis] = 1 / |dir[axis]|`.
   - Repeatedly step the axis with the smallest `tMax`, appending cells while
     inside bounds, until leaving bounds or reaching the cap.
   - Guard `dir[axis] === 0` with `Infinity`, never `NaN`.
3. Return the **full** near-to-far list, capped at `3N - 2` (a ray cannot cross
   more cells of an `N³` lattice); never allocate per call — reuse
   caller-provided buffers.
4. Implement depth-index clamping to `[0, list.length - 1]`.

**Phase tests (`tests/pick.test.ts`).**

- A ray through the lattice centre returns exactly `N` cells in near-to-far
  order for `N = 16` and `N = 64`.
- A ray along an axis with a zero direction component returns finite `tMax`
  (no `NaN`) and still terminates.
- A ray missing the volume returns an empty pick list.
- Pick list length never exceeds `3N - 2` for arbitrary rays through the cube.
- Depth index clamps to list bounds; toggling a picked cell flips occupancy and
  the next pick reflects it.

---

## Phase 31 — Wiring, interaction, and configuration (`src/main.ts`, `src/debug.ts`, `index.html`)

**Goal.** The running application: one window, one canvas, input wiring, and
the debug overlay. `main.ts` is the only module that touches the DOM.

**Steps.**

1. In `index.html`: one `<canvas>`, a small DOM config panel (N, focal, spin,
   orbit-on-drag, debug), and a `<script type="module">` tag for `src/main.ts`.
   Panel text must not overlap the cube.
2. In `src/main.ts`:
   - Create the canvas, apply `devicePixelRatio` to the backing store
     (`canvas.width = clientWidth * dpr`), keep the default `antialias: true`.
   - Wire the RAF loop; recompute the fit-scale on `N` change and on resize.
   - Wire `click` (suppressed when the pointer moved > 3 px while down),
     `wheel` (depth ±1 per notch, clamped, with hysteresis), drag-to-orbit
     (never toggles), pointermove hover.
   - Wire keyboard: `g` debug overlay, `r` reset to hollow.
   - Parse `?n=`, `?focal=`, `?spin=`, `?orbitOnDrag=`, `?debug=` from the URL
     and mirror them into the panel.
3. In `src/debug.ts`: the `g` overlay reporting `N`, placed count, drawn face
   count, candidate cell, depth index, fps.
4. Enforce the interaction state machine:
   `idle → hover → orbit → hover → toggle`, with `click` suppressed on > 3 px
   movement and orbit never toggling.

**Phase tests.**

- A headless DOM stub (or jsdom-free fake) verifies `main.ts` calls
  `canvas.getContext('2d')` exactly once and applies
  `canvas.width = clientWidth * devicePixelRatio`.
- Input wiring tests: a pointerup after > 3 px of movement does not call
  `toggle`; a still click does; a drag emits orbit deltas and no toggle.
- Wheel events move the depth index by exactly one notch per event and clamp
  at both ends; arrow up/down and page up/down produce the same depth change.
- `?n=64` on the URL rebuilds the lattice at `N = 64` and discards all placed
  cells; `r` restores the fully hollow state.
- The debug overlay contains `N`, placed count, drawn face count, candidate
  cell, depth index, and fps after pressing `g`.

---

## Phase 32 — Full-project verification

**Goal.** Prove the integrated system satisfies `cubecanvas.md` §10–§11.

**Steps.**

1. Run `npm test` and `npm run typecheck`; both must pass with zero errors.
2. Serve the app (`npx http-server . -p 5173`) and open
   `http://localhost:5173/?n=16`, then `?n=64`, then `?n=1024`.
3. Against the acceptance list in `cubecanvas.md` §11, verify each numbered
   item by hand in the browser, recording the observed behaviour:
   1. one rotating transparent wireframe cube on load, no other geometry
   2. changing `N` at runtime rebuilds and stays hollow
   3. hover shows one ghost cube plus `x`/`y` guidelines; leaving the shell
      removes both on the next frame, no fade
   4. guidelines rotate with the cube and stay pinned to the candidate
   5. wheel changes the depth index; `z <i>/<count>` updates; the ghost moves
      along the view axis
   6. orbit-drag never places a cell; a still click does
   7. placed cubes are opaque and occlude each other; the far shell edge behind
      them is hidden, the near edge over them is visible
   8. a placed cube at the lattice centre is reachable by wheeling back and
      clicking
   9. removing a placed cube leaves a cavity in the surrounding cluster
   10. `g` reports `N`, placed count, drawn face count, candidate, depth, fps
   11. `r` restores hollow
   12. `?n=1024` renders and rotates, with placed-face count and fps reported
4. Fix any failing item by editing the responsible module, then re-run the full
   phase tests and the typecheck before moving on.

**Phase tests.**

- `npm test` and `npm run typecheck` both pass after every change.
- The acceptance checklist above is marked item-by-item with the observed
  behaviour for `?n=16`, `?n=64`, and `?n=1024`; no item is left unverified.
- The project contains no runtime dependencies and no build step required to
  run.
