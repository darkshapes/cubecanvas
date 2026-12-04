# DarkMatter — build instructions

A desktop-style web window showing one rotating transparent wireframe cube, divided invisibly into a large `N³` lattice. Hovering places a ghost interior cube plus guideline crosshairs; clicking toggles it visible or hidden.

Audience: the developer or agent implementing this. Follow it literally, then run the checks in §12.

## 1. Goals

- G1: one window, one `<canvas>`, one rotating wireframe cube.
- G2: the cube holds an invisible `N×N×N` lattice of cells, `N >= 16` and `N % 16 === 0`, chosen at runtime.
- G3: hovering the interior previews the cell that will be placed, with guideline lines revealing its position inside the main cube.
- G4: clicking toggles that cell between hidden and placed. Placed cubes render opaque.
- G5: Canvas 2D. No WebGL. No 3D engine. No build step required to run.

## 2. The word "grid" means three different things

Use these names in code and comments so future edits do not blur them.

| Name       | What it is                                      | Visible?            |
| ---------- | ----------------------------------------------- | ------------------- |
| lattice    | the `N³` division of the main cube              | never               |
| guidelines | the 3-axis crosshair at the hovered cell        | only while hovering |
| faces      | surfaces between a placed cell and an empty one | yes                 |

"Grid lines corresponding to the x and y of the cursor" means the **guidelines** item. Never draw lattice edges.

## 3. Rules

### R1 Lattice

- `N` is runtime-configurable, MUST satisfy `N >= 16` and `N % 16 === 0`. Enforce `N % 16 === 0` by rounding the requested value up to the next multiple of 16, never by rejecting it.
- Store occupancy as `occupied: Uint8Array(N³)` — `0` empty, `1` placed. One bit per cell, no per-cell objects.
- Index as `i = (gz * N + gy) * N + gx`. Cell `[gx, gy, gz]` occupies the unit cube `[gx, gx+1] × [gy, gy+1] × [gz, gz+1]` in lattice coordinates.
- Start fully hollow: every cell `0`. The cube looks empty because it is.
- `toggle(gx, gy, gz)` flips one cell and returns the new state.

### R2 Projection

- Rotate in object space on a fixed lattice frame. Yaw about `y`, pitch about `x`, roll about `z`.
- Perspective: camera on `-z`, focal `f`, screen point from object point `p` is `s = center + scale * (p.x * f / (f + p.z), p.y * f / (f + p.z))`.
- `f` in units of lattice cells, `f >= 1.5 * N` to keep distortion mild. Expose it, do not hardcode.
- Screen `y` increases downward. Negate `p.y` when computing the screen point so cube up is screen up.
- `scale` = pixels per cell, derived so the cube fits ~80% of the viewport across all three axes, and MUST be recomputed on `N` change and on resize.

### R3 Draw order

Draw per frame in exactly this order. Later items paint over earlier ones.

```
1. far shell edges
2. opaque placed faces (front to back)
3. near shell edges
4. guidelines + ghost preview
```

- Split the 12 shell edges by comparing each edge's view-space midpoint depth against the placed contents' near-face depth. ~12 comparisons, no sorting.
- Guideline and ghost pass last, unconditionally on top, regardless of depth. A locator you cannot see is useless.
- Draw all shell edges in **one** `beginPath()`. Do not `stroke()` per edge.

### R4 Faces

- Draw only faces between a placed cell and an empty or out-of-bounds neighbour. A shared internal face MUST NOT be drawn.
- Cost therefore scales with placed count, not `N³`.
- Sort by marching the lattice front-to-back along the view axis. Depth is monotone along the march, so no depth artefacts, no sorting artefacts.
- Faces are opaque and lit flat per axis-normal. Shading exists only to make depth legible.

### R5 Picking

- Pick with math, not GPU readback, not DOM hit-testing.
- Invert the rotation matrix by transposing it, giving the ray in object space from the camera through the cursor.
- Walk the lattice with the Amanatides–Woo grid-march algorithm. It MUST return **every** cell the ray crosses, ordered near to far, not the first hit. The near-to-far list is the pick list.
- Clamp the march to the `N³` bounds. Do not allocate per frame; reuse buffers.
- Cost MUST stay bounded by `O(N)` per frame, not `O(N³)`.

### R6 Depth axis

- The cursor supplies two numbers for a cell needing three. Resolve the third with wheel/scroll scrolling the pick list along the view axis.
- Wheel MUST change depth by one cell per notch, clamped to the pick list length, with a small amount of hysteresis so fast scroll does not skip more than intended.
- Arrow up/down and page up/down MUST map to the same action.
- Show a readout `z <index>/<count>`.

### R7 Guidelines and preview

- On hover inside the volume, resolve the pick list to one candidate cell at the current depth index.
- Draw guidelines through the candidate's centre along object-space `x`, `y`, and `z`, each extended to the shell wall in both directions. They meet at the candidate and read as a 3D crosshair pinned to a location, rotating with the cube. Guidelines MUST live in the lattice frame — a screen-space crosshair conveys no 3D position.
- Draw the candidate as a ghost: translucent fill, plus a thin outline. It MUST stay visually distinct from placed cubes and MUST render on top of them.
- Highlight the candidate's shared faces differently from placed faces.
- When the cursor leaves the volume, guidelines and ghost MUST disappear on the next frame. No fade.
- Add one to two frames of hysteresis before letting the highlight move between cells, or it chatters across cell boundaries.
- When no cell is hovered, draw the shell edges only.

### R8 Interaction

- `click` toggles the candidate cell. `click` MUST be suppressed if the pointer moved more than 3 px while down, so orbiting never places a cell.
- `wheel` changes depth index (§R6).
- Drag, or drag with no modifier, MUST orbit the cube. Orbiting MUST NOT toggle cells.
- `N` MUST be changeable at runtime by UI control or query parameter, e.g. `?n=64`. Changing `N` MUST discard placed cells and rebuild.
- Keyboard: `g` toggles a debug overlay showing lattice `N`, placed count, drawn face count, candidate cell, depth index, and fps.
- Keyboard: `r` resets placed cells to hollow.
- Do NOT warp the hardware cursor. A browser cannot position it. Draw a crosshair inside the canvas; leave the pointer free.

### R9 Module layout

`src/` files and their single responsibility:

```
src/lattice.ts    occupancy, toggle, bounds test, face enumeration
src/pick.ts       ray construction, grid march, pick list, depth index
src/projection.ts rotation matrix, project, unproject, fit-scale
src/render.ts     draw order (R3), shell edges, faces, guidelines, ghost
src/main.ts       canvas setup, RAF loop, input wiring, N config
src/debug.ts      debug overlay (g key)
```

- No module imports from `main.ts`.
- `lattice.ts` and `pick.ts` MUST NOT touch the DOM. They are testable headless.
- Keep the renderer a swappable leaf. Nothing outside `render.ts` calls `ctx`.

### R10 Style

- TypeScript strict, `noUncheckedIndexedAccess: true`.
- No classes for state containers; use plain objects and functions.
- No allocation inside the frame loop. Preallocate scratch arrays sized to the maximum expected face and pick counts; grow on demand, never per frame.
- `devicePixelRatio` MUST be applied to the backing store: `canvas.width = clientWidth * dpr`. Omitting it produces a blurry cube, which is the most common failure of this project.
- Antialias: keep the browser default `true` on the 2D context. Do not fight it.
- Comments only where a block is non-obvious, and keep them one line.

## 4. Algorithm notes

### Grid march (R5)

Amanatides & Woo. Object-space ray `o + t*dir`, axis-aligned cell size 1, `N` cells per axis.

1. Scale the ray by `N`, offset by the cell origin, so it walks unit cells.
2. `tMax[axis] = ((cellIndex[axis] + 1 - origin[axis]) / dir[axis])` normalised; `tDelta[axis] = 1 / |dir[axis]|`.
3. Repeatedly step the axis with the smallest `tMax`, appending `(gx, gy, gz)` while inside bounds, until leaving bounds or exceeding the pick list cap.
4. Guard `dir[axis] === 0` with `Infinity`, never `NaN`.

Return the full list. A list capped at `N * 3` is sufficient — a ray cannot cross more than `3N - 2` cells of an `N³` lattice.

### Depth sort (R4)

Order face groups by the view-space depth of their cell centre, descending far-to-near. March order gives this for free. Ties MUST NOT produce visible seams: because placed faces are opaque and coplanar neighbours merge, a tie is unobservable.

### Face enumeration

For each placed cell, for each of 6 axis neighbours: emit a face if the neighbour is empty or out of bounds. Emit cell indices, not vertices; `render.ts` expands them.

## 5. Interaction states

```
idle            → hover  : cursor ray crosses at least one cell
hover           → hover  : depth index change, same rules
hover           → idle   : ray crosses zero cells
idle | hover    → orbit  : pointerdown, then moved > 3px
orbit           → hover  : pointerup, cursor still inside
hover           → toggle : pointerup, moved <= 3px
```

## 6. Configuration

| Key           | Default   | Range          | Notes                      |
| ------------- | --------- | -------------- | -------------------------- |
| `n`           | `16`      | `16, 32, 48 …` | multiple of 16, rounded up |
| `focal`       | `1.5 * n` | `> n`          | lattice cells              |
| `spin`        | `0.15`    | any            | rad/s, 0 freezes           |
| `orbitOnDrag` | `true`    | bool           |                            |
| `debug`       | `false`   | bool           | `g` toggles                |

Expose all through `?param=` on the URL and a small DOM control panel. Panel text must not overlap the cube.

## 7. File layout

```
index.html          <canvas>, config panel, module script tag
src/main.ts
src/lattice.ts
src/pick.ts
src/projection.ts
src/render.ts
src/debug.ts
tests/lattice.test.ts
tests/pick.test.ts
tests/projection.test.ts
package.json        scripts only, no runtime deps
tsconfig.json       strict, noUncheckedIndexedAccess
darkmatter.md       this file
```

## 8. Dependencies

None at runtime. TypeScript only as a dev dependency, for `tsc --noEmit`. `node >= 22`, which type-strips `.ts` at import and needs no loader.

## 9. Run

```
npx http-server . -p 5173     # any static server
open http://localhost:5173/?n=16
```

## 10. Tests

Test behaviour, not exact pixel state. `node --test` runs `.ts` directly under `node >= 22`.

```
npm test      → node --test tests/
npm run typecheck → tsc --noEmit
```

Required cases:

- `lattice`: index round-trip `[gx,gy,gz] ↔ i`; `toggle` flips; `toggle` twice restores; out-of-bounds neighbour yields a face; a shared internal face yields none.
- `pick`: a ray through the lattice centre returns `N` cells in near-to-far order; a ray along an axis with a zero component returns finite `tMax`; a ray missing the volume returns an empty pick list; list length never exceeds `3N - 2`.
- `pick`: depth index clamps to list bounds; `N` change rebuilds occupancy at the new size.
- `projection`: `project` then `unproject` round-trips within `1e-6`; `unproject` is the inverse of `project` for any rotation, not just identity.
- `projection`: `N = 16` and `N = 1024` both fit inside the viewport at the computed `scale`.
- `projection`: `N % 16 !== 0` rounds up to the next multiple of 16; `N < 16` becomes `16`.

## 11. Acceptance

Run each against `?n=16` and `?n=64`.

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

## 12. Known hard parts

Do not treat these as bugs to fix silently.

- **The missing axis.** Two pointer coordinates cannot select a 3D cell. Wheel along the view axis is the chosen answer (§R6). Without it, only the near layer is reachable, and interior placement silently fails.
- **Cursor warping is impossible in a browser.** No JS API positions the hardware cursor. Pointer Lock yields deltas only. A native layer (Tauri `setCursorPosition`, raylib `SetCursorPos`, `NSWindow.warpCursorLocation`) is required if that ever becomes a requirement.
- **`N = 1024` is a memory floor, not a performance one.** `occupied` costs `N³` bytes: `1 GiB` at `N = 1024`. `pick` cost stays `O(N)`. A user choosing `N = 1024` has asked for a gigabyte; the app MUST report the allocation it is about to make and MUST NOT allocate silently.
- **Blurriness is a `devicePixelRatio` failure**, not antialiasing (§R10).
- **Guideline depth.** Guidelines drawn on top read as flat stickers over deep lattices. That is intended (§R3): locator legibility beats physical correctness.
