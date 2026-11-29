#    Comprehensive Codebase Overview

    1. Overall Project Structure

    This is a TypeScript project for an interactive 3D wireframe cube visualization using Canvas 2D. The project follows a modular architecture:

    cubecanvas/
    ├── src/
    │   ├── main.ts        # Application entry point, UI wiring, animation loop
    │   ├── lattice.ts     # Lattice occupancy grid (N³)
    │   ├── projection.ts  # 3D→2D projection, rotation, fit-scale
    │   ├── pick.ts       # Ray marching, pick list, depth index
    │   ├── render.ts     # Canvas rendering (faces, edges, guidelines, ghost)
    │   └── debug.ts      # Debug overlay
    ├── tests/
    │   ├── ambient.d.ts
    │   ├── lattice.test.ts
    │   ├── projection.test.ts
    │   └── pick.test.ts
    ├── index.html         # Main page with canvas and control panel
    ├── package.json       # Build/test scripts (vite, node --test, tsc)
    ├── tsconfig.json
    └── IMPLEMENTATION.md # Detailed development plan

    Key characteristics:

    • No runtime dependencies; pure TypeScript modules
    • Uses Node.js test runner (node --test)
    • Vite for dev server (no build step required)
    • Strict TypeScript configuration (strict, noUncheckedIndexedAccess)

    ────────────────────────────────────────

    2. Main Cube Rotation Logic

    File: src/projection.ts (lines 25-41)

    The rotation is implemented via buildRotation(yaw, pitch, roll, out) which composes three rotation matrices:

    • Yaw (about Y axis)
    • Pitch (about X axis)
    • Roll (about Z axis)

    Composition order: R = Ry(yaw) × Rx(pitch) × Rz(roll) — intrinsic/object-space rotations.

    The rotation is applied about the cube's center (N/2, N/2, N/2) rather than the corner. The cube occupies the space [0, N]^3.

    The rotation matrix is updated each frame in main.ts (lines 151-152) based on the spin rate:

    yaw += config.spin * (1/60); // assume 60fps for spin step
    updateRotation();

    Orbiting via mouse drag (lines 239-249) directly sets yaw, pitch, and resets roll to 0.

    ────────────────────────────────────────

    3. Dimension Rules (No Restrictions)

    There are no longer any restrictions on N. The cube can have any positive integer dimension.

    - lattice.ts: createLattice(N) uses N directly (minimum 1).
    - projection.ts: project, unproject, and fitScale all take N as a parameter.
    - The old roundUpN function has been removed.

    ────────────────────────────────────────

    4. Test Locations

    Tests are in the /tests directory using Node's test runner:

    • tests/lattice.test.ts — Tests lattice functionality:
      • N can be any positive integer (no rounding)
      • Index encode/decode round-trip
      • Toggle state flips
      • Neighbor face detection (out-of-bounds vs shared internal)
      • inBounds checks
      • enumerateFaces scaling (empty → 0, one cell → 6, adjacent cells → 10)
    • tests/projection.test.ts — Tests projection:
      • Project/unproject round-trip for identity and non-zero rotations (1e-6 tolerance)
      • clampFocal enforces f ≥ 1.5 × N
      • fitScale ensures cube fits within 80% of viewport for N=16 and N=1024
    • tests/pick.test.ts — Tests ray marching:
      • Ray through lattice centre returns ~N cells (order near-to-far)
      • Zero direction component handled without NaN
      • Missing volume returns empty pick list
      • List length ≤ 3N - 2 bound
      • Depth index clamps to valid range
      • N change rebuilds pick list
    • `tests/ambient.d.ts — Type declarations for Node test/assert modules

    Run tests: npm test → node --test tests/

    ────────────────────────────────────────

    5. IMPLEMENTATION.md Content

    This is the development plan outlining 7 phases with detailed steps and completion tests for each phase. Key sections:

    • Phase 0 — Scaffolding: static page with canvas, TypeScript project that type-checks
    • Phase 1 — Lattice module: occupancy grid, toggle, face enumeration (no DOM)
    • Phase 2 — Projection module: rotation matrix, project/unproject, fit-scale, focal clamp (no DOM)
    • Phase 3 — Picking module: ray construction, Amanatides–Woo grid march, depth index (no DOM)
    • Phase 4 — Rendering module: draw order (far edges → faces → near edges → guidelines/ghost), sorting faces by depth, guidelines to shell,
    ghost candidate, hysteresis (no allocation in frame loop)
    • Phase 5 — Application shell: canvas setup, RAF loop, input handling (click, wheel, drag), N config from UI/URL, keyboard shortcuts
    • Phase 6 — Debug overlay: 'g' key toggles overlay showing N, placed count, face count, candidate cell, depth, fps; 'r' resets lattice
    • Phase 7 — Integration & acceptance: full checklist of 12 acceptance items tested on N=16 and N=64; also N=1024 for memory behavior

    Known hard parts (not bugs):

    • Missing axis: wheel along view axis solves 3D picking
    • Cursor warping impossible in browser → draw crosshair inside canvas instead
    • N=1024 uses ~1 GiB; report allocation before making it
    • devicePixelRatio handling for sharp canvas
    • Guidelines as flat stickers for legibility

    The plan emphasizes:

    • No allocation inside animation frame loop
    • Preallocated scratch buffers reused across calls
    • Strict separation: lattice/pick/projection have no DOM; only render.ts calls canvas
    • All state passed from main.ts; modules are pure functions
    • TypeScript strict mode

    ────────────────────────────────────────

    Key Insights

    1. Architecture: Clean functional decomposition with minimal shared state. main.ts orchestrates all modules but modules themselves are
    side-effect-free (except render.ts for drawing).
    2. Memory Management: For N=1024, the lattice occupies 1 GiB (N³ bytes). The plan requires reporting before allocation (not silent).
    3. Rendering Order (from far to near):
       • Far shell edges (lighter)
       • Opaque placed faces (sorted by depth)
       • Near shell edges (solid white)
       • Guidelines (yellow) and ghost (translucent candidate cube with highlighted faces)
    4. Interaction:
       • Click toggles candidate cell (only if not orbiting)
       • Wheel moves depth index along pick list
       • Drag orbits (updates yaw/pitch)
       • 'g' toggles debug overlay; 'r' resets lattice
    5. Scaling: fitScale computes pixels-per-cell so the cube occupies ~80% of viewport across all rotations.
