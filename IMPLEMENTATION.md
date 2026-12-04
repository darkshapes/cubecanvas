# DarkMatter — implementation plan

Step-by-step process to build the software described in `darkmatter.md`.

Work is divided into phases. Each phase groups steps by concern and ends with a set of completion tests. Do not start the next phase until the current phase's tests pass.

Prerequisites: `node >= 22`. TypeScript is a dev dependency only (`tsc --noEmit`). No runtime dependencies, no build step to run the app.

```
npm test        → node --test tests/
npm run typecheck → tsc --noEmit
```

---

## Phase 0 — Project scaffolding

Goal: a runnable static page with one `<canvas>` and a TypeScript project that type-checks.

Steps:

1. Create `package.json` with scripts:
   - `test` → `node --test tests/`
   - `typecheck` → `tsc --noEmit`
2. Create `tsconfig.json` with `strict` and `noUncheckedIndexedAccess: true`.
3. Create `index.html` containing one `<canvas id="cube">`, a `<script type="module" src="/src/main.ts"></script>`, and a small control panel (N input, focal input, spin input, debug checkbox, reset button). Panel text must not overlap the cube.
4. Create `src/main.ts` stub that grabs the canvas, sets up a 2D context, applies `devicePixelRatio` to the backing store (`canvas.width = clientWidth * dpr`), and runs an empty `requestAnimationFrame` loop that clears the canvas.
5. Verify `npx http-server . -p 5173` serves the page and the canvas clears each frame without console errors.

Completion tests:

- `tsc --noEmit` exits 0 with no errors.
- Opening `http://localhost:5173/` shows a blank canvas sized to the viewport at `devicePixelRatio` (sharp, not blurry).
- No console errors on load.
- The control panel exists and does not cover the canvas area.

---

## Phase 1 — Lattice module (`src/lattice.ts`)

Goal: headless occupancy store. `lattice.ts` and `pick.ts` MUST NOT touch the DOM.

Steps:

1. Implement `createLattice(N)` returning a plain object holding:
   - `N` (any positive integer, minimum 1),
   - `occupied: Uint8Array(N³)` (0 empty, 1 placed),
   - `toggle(gx, gy, gz)` flipping one cell and returning the new state (`0` or `1`),
   - `inBounds(gx, gy, gz)` bounds test,
   - `hasNeighbourFace(gx, gy, gz, axis, side)` returning true when the neighbour in that direction is empty or out of bounds,
   - `enumerateFaces()` returning emitted faces (cell indices, not vertices) for each placed cell whose axis neighbour is empty or out of bounds.
2. Indexing: `i = (gz * N + gy) * N + gx`. Cell `[gx, gy, gz]` occupies unit cube `[gx, gx+1] × [gy, gy+1] × [gz, gz+1]`.
3. Start fully hollow (every cell `0`).
4. No classes for state containers — plain objects and functions only.
5. No DOM access anywhere in the file.

Completion tests (`tests/lattice.test.ts`):

- Index round-trip: `encode(gx, gy, gz)` then `decode(i)` returns the original triplet for all cells.
- `toggle` flips state; `toggle` twice restores the original state.
- Out-of-bounds neighbour yields a face; a shared internal face (both cells placed) yields none.
- `enumerateFaces` cost scales with placed count, not `N³` (empty lattice → zero faces; one placed cell → up to 6 faces).
- `N` can be any positive integer (no rounding)
- `inBounds` rejects coordinates outside `[0, N)`.

---

## Phase 2 — Projection module (`src/projection.ts`)

Goal: headless 3D→2D projection with rotation, perspective, and fit-scale. No DOM access.

Steps:

1. Implement rotation matrix builder: yaw about `y`, pitch about `x`, roll about `z`, in object space on a fixed lattice frame. Compose into a single 3×3 matrix.
2. Implement `project(p, center, scale, f)`:
   - Rotation is performed about the cube's center (N/2, N/2, N/2). The cube occupies [0, N]^3.
   - Screen point: `s = center + scale * (pv.x * f / (f + pv.z), -pv.y * f / (f + pv.z))` where pv = rotated + translated point.
   - Screen `y` increases downward — negate the y component.
3. Implement `unproject(s, center, scale, f, rotation)` inverting the projection (transpose the rotation matrix, giving object-space ray through the cursor).
4. Implement `fitScale(N, viewportW, viewportH, f)` deriving pixels-per-cell so the cube fits ~80% of the viewport across all three axes. Must be recomputed on `N` change and on resize.
   - The cube extends from (0,0,0) to (N,N,N) with rotation about its center.
5. `f` in units of lattice cells, `f >= 1.5 * N`. Expose it (parameter, not hardcoded).
6. No DOM access. No allocation hot paths (preallocate scratch matrices/vectors).

Completion tests (`tests/projection.test.ts`):

- `project` then `unproject` round-trips within `1e-6` for arbitrary object points.
- `unproject` is the inverse of `project` for any rotation, not just identity (test with non-zero yaw/pitch/roll).
- `N = 16` and `N = 1024` both fit inside the viewport at the computed `scale` (projected extents ≤ 80% of viewport).
- No rounding rules; any positive N is valid.
- `f >= 1.5 * N` enforced.

---

## Phase 3 — Picking module (`src/pick.ts`)

Goal: headless ray construction, Amanatides–Woo grid march, pick list, depth index. No DOM access.

Steps:

1. Implement `buildRay(cursorScreen, center, scale, f, rotation)` constructing an object-space ray `o + t*dir` from the camera through the cursor (invert rotation by transposing it).
2. Implement `march(ray, N)` — Amanatides–Woo grid march:
   - Scale ray by `N`, offset by cell origin, so it walks unit cells.
   - `tMax[axis] = ((cellIndex[axis] + 1 - origin[axis]) / dir[axis])` normalised; `tDelta[axis] = 1 / |dir[axis]|`.
   - Repeatedly step the axis with the smallest `tMax`, appending `(gx, gy, gz)` while inside bounds, until leaving bounds or exceeding the pick list cap.
   - Guard `dir[axis] === 0` with `Infinity`, never `NaN`.
3. Return the full near-to-far list (every cell the ray crosses, ordered near to far — not just the first hit). Cap at `N * 3` (a ray cannot cross more than `3N - 2` cells of an `N³` lattice).
4. Clamp the march to `N³` bounds. Reuse buffers; do not allocate per frame. Cost bounded by `O(N)` per frame.
5. Implement depth index: clamp to list bounds; wheel changes depth by one cell per notch with hysteresis; arrow up/down and page up/down map to the same action.

Completion tests (`tests/pick.test.ts`):

- A ray through the lattice centre returns `N` cells in near-to-far order.
- A ray along an axis with a zero component returns finite `tMax` (no `NaN`).
- A ray missing the volume returns an empty pick list.
- List length never exceeds `3N - 2`.
- Depth index clamps to list bounds (below 0 → 0, above count → count - 1).
- `N` change rebuilds occupancy at the new size (lattice integration: pick works against current `N`).

---

## Phase 4 — Rendering module (`src/render.ts`)

Goal: the swappable leaf renderer. Nothing outside `render.ts` calls `ctx`.

Steps:

1. Implement the fixed draw order per frame (later items paint over earlier ones):
   1. far shell edges
   2. opaque placed faces (front to back)
   3. near shell edges
   4. guidelines + ghost preview
2. Draw the 12 shell edges in **one** `beginPath()`; do not `stroke()` per edge. Split far/near by comparing each edge's view-space midpoint depth against the placed contents' near-face depth (~12 comparisons, no sorting).
3. Draw only faces between a placed cell and an empty or out-of-bounds neighbour (no shared internal faces). Sort front-to-back by marching the lattice along the view axis (depth is monotone along the march — no depth artefacts, no sorting artefacts). Faces are opaque, lit flat per axis-normal.
4. Guidelines: on hover inside the volume, resolve the pick list to one candidate cell at the current depth index. Draw guidelines through the candidate's centre along object-space `x`, `y`, and `z`, each extended to the shell wall in both directions. They meet at the candidate and read as a 3D crosshair pinned to a location, rotating with the cube. Guidelines live in the lattice frame (never screen-space).
5. Ghost: draw the candidate as a ghost — translucent fill plus a thin outline. Visually distinct from placed cubes; renders on top of them.
6. Highlight the candidate's shared faces differently from placed faces.
7. When the cursor leaves the volume, guidelines and ghost disappear on the next frame (no fade). Add 1–2 frames of hysteresis before the highlight moves between cells (no chatter).
8. When no cell is hovered, draw shell edges only.
9. Preallocate scratch arrays sized to max expected face and pick counts; grow on demand, never per frame.

Completion tests (render tests are visual/behavioural; verify via `main.ts` integration plus headless checks where possible):

- Shell edges render as exactly 12 segments in a single path (verify via integration: wireframe cube visible on hollow lattice).
- Placed faces appear only on the boundary of placed clusters; a fully filled 2×2×2 block shows zero internal faces.
- Ghost renders translucent with outline; placed cubes render opaque.
- Guidelines rotate with the cube and stay pinned to the candidate cell (integration with pick/projection).
- Guidelines + ghost disappear when the cursor leaves the volume.
- No `ctx` calls occur outside `render.ts` (grep/enforce in code review).

---

## Phase 5 — Application shell (`src/main.ts` + `index.html`)

Goal: wire canvas, RAF loop, input, and `N` config together.

Steps:

1. Canvas setup: apply `devicePixelRatio` to backing store; recompute `scale` on `N` change and on resize; handle `devicePixelRatio` changes.
2. RAF loop: clear canvas, update rotation (spin rad/s, 0 freezes), call render with current state.
3. Input wiring:
   - `click` toggles the candidate cell; suppress `click` if the pointer moved more than 3 px while down (orbiting never places a cell).
   - `wheel` changes depth index (§R6, Phase 3).
   - Drag (no modifier) orbits the cube, but only if the drag started with the cursor outside the projected cube; orbiting must not toggle cells.
   - Do not warp the hardware cursor; draw a crosshair inside the canvas instead.
4. `N` config: changeable at runtime by UI control or query parameter (`?n=64`). Changing `N` discards placed cells and rebuilds.
   - Any positive integer N is allowed; no rounding to multiples of 16.
5. Expose config through `?param=` on the URL (`n`, `focal`, `spin`, `orbitOnDrag`, `debug`) and the DOM control panel.
6. No module imports from `main.ts` (main imports the modules, not vice versa).
7. No allocation inside the frame loop.

Completion tests:

- On load: one rotating transparent wireframe cube, no other geometry.
- Move `N` at runtime (UI or `?n=`): the cube rebuilds and stays hollow.
- Wheel changes the depth index; `z <i>/<count>` readout updates; the ghost moves along the view axis.
- Orbit-drag never places a cell; a still click places one.
- `g` toggles the debug overlay (delegated to Phase 6); `r` resets placed cells to hollow.
- `?n=1024` reports the ~1 GiB allocation before making it (known hard part) and does not allocate silently.

---

## Phase 6 — Debug overlay (`src/debug.ts`)

Goal: `g` key toggles a debug overlay.

Steps:

1. Implement overlay showing: lattice `N`, placed count, drawn face count, candidate cell, depth index, fps.
2. Wire `g` key to toggle visibility in `main.ts`.
3. Overlay text must not overlap the cube.

Completion tests:

- Pressing `g` toggles the overlay on/off.
- Overlay reports `N`, placed count, drawn face count, candidate, depth, fps.
- Pressing `r` restores the lattice to hollow (placed count → 0).

---

## Phase 7 — Integration & acceptance

Goal: run the full acceptance suite against `?n=16` and `?n=64`.

Steps:

1. Run `npm test` and `npm run typecheck`; both must pass.
2. Open `http://localhost:5173/?n=16` and `http://localhost:5173/?n=64`; verify each acceptance item below.
3. Test `?n=1024` renders and rotates, with placed-face count and fps reported rather than assumed.

Acceptance checklist (from `darkmatter.md` §11):

1. On load: one rotating transparent wireframe cube, no other geometry.
2. Move `N` at runtime; the cube rebuilds and stays hollow.
3. Hover inside the shell: one ghost cube plus `x`/`y`/`z` guidelines to the shell wall appear; leave the shell: both disappear.
4. Guidelines rotate with the cube and stay pinned to the candidate cell.
5. Wheel changes the depth index; `z <i>/<count>` updates; the ghost moves along the view axis.
6. Orbit-drag never places a cell. A still click does place one.
7. Placed cubes are opaque and occlude each other correctly; the far shell edge passing behind them is hidden, the near shell edge over them is visible.
8. A placed cube at the lattice centre is reachable by wheeling back to it and clicking.
9. Removing a placed cube leaves a cavity in whatever cluster surrounds it.
10. `g` reports `N`, placed count, drawn face count, candidate, depth, fps.
11. `r` restores hollow.
12. `?n=1024` renders and rotates, with placed-face count and fps reported rather than assumed.

Completion tests:

- All 12 acceptance items pass on both `?n=16` and `?n=64`.
- `npm test` and `npm run typecheck` exit 0.
- `?n=1024` loads without silent allocation and reports stats.

---

## Known hard parts (do not treat as bugs)

- **The missing axis.** Two pointer coordinates cannot select a 3D cell; wheel along the view axis is the chosen answer. Without it, only the near layer is reachable.
- **Cursor warping is impossible in a browser.** No JS API positions the hardware cursor. Draw a crosshair inside the canvas; leave the pointer free.
- **`N = 1024` is a memory floor.** `occupied` costs `N³` bytes (~1 GiB). Report the allocation before making it; never allocate silently.
- **Blurriness is a `devicePixelRatio` failure**, not antialiasing. Always set `canvas.width = clientWidth * dpr`.
- **Guideline depth.** Guidelines drawn on top read as flat stickers over deep lattices. That is intended: locator legibility beats physical correctness.
