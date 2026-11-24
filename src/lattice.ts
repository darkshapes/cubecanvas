// Occupancy of the invisible N³ lattice. No DOM, no rendering: headless-testable.

/** `occupied` is indexed as `i = (gz * N + gy) * N + gx`; cell `[gx,gy,gz]` spans `[gx,gx+1] × [gy,gy+1] × [gz,gz+1]`. */
export type Lattice = {
  /** Cells per axis: always `>= 16` and `N % 16 === 0`. */
  N: number;
  /** One byte per cell, `0` empty, `1` placed. */
  occupied: Uint8Array;
  index(gx: number, gy: number, gz: number): number;
  bounds(gx: number, gy: number, gz: number): boolean;
  toggle(gx: number, gy: number, gz: number): 0 | 1;
  rebuild(n: number): void;
};

/** The lattice owns the `N` invariant: 16 is the floor and off-multiples round up instead of being rejected. */
export function normalizeN(requested: number): number {
  if (!Number.isFinite(requested)) return 16;
  return Math.ceil(Math.max(16, requested) / 16) * 16;
}

const volume = (n: number): number => n * n * n;

export function createLattice(n: number): Lattice {
  const size = normalizeN(n);
  const lattice: Lattice = {
    N: size,
    occupied: new Uint8Array(volume(size)),
    index: (gx, gy, gz) => (gz * lattice.N + gy) * lattice.N + gx,
    bounds: (gx, gy, gz) =>
      gx >= 0 &&
      gx < lattice.N &&
      gy >= 0 &&
      gy < lattice.N &&
      gz >= 0 &&
      gz < lattice.N,
    toggle: (gx, gy, gz) => {
      // Out-of-bounds input is ignored; an absent cell reports its existing state: empty.
      if (!lattice.bounds(gx, gy, gz)) return 0;
      const i = lattice.index(gx, gy, gz);
      const state: 0 | 1 = (lattice.occupied[i] ?? 0) === 0 ? 1 : 0;
      lattice.occupied[i] = state;
      return state;
    },
    rebuild: (next) => {
      // Mutates in place so callers holding this reference keep working; a new
      // Uint8Array is zero-filled, which makes the rebuilt lattice hollow.
      const size = normalizeN(next);
      lattice.N = size;
      lattice.occupied = new Uint8Array(volume(size));
    },
  };
  return lattice;
}

function emptyOrOutside(lattice: Lattice, gx: number, gy: number, gz: number): boolean {
  if (!lattice.bounds(gx, gy, gz)) return true;
  return (lattice.occupied[lattice.index(gx, gy, gz)] ?? 0) === 0;
}

/** True when any of the 6 axis-aligned neighbours is empty or outside the lattice. */
function hasVisibleFace(lattice: Lattice, gx: number, gy: number, gz: number): boolean {
  return (
    emptyOrOutside(lattice, gx + 1, gy, gz) ||
    emptyOrOutside(lattice, gx - 1, gy, gz) ||
    emptyOrOutside(lattice, gx, gy + 1, gz) ||
    emptyOrOutside(lattice, gx, gy - 1, gz) ||
    emptyOrOutside(lattice, gx, gy, gz + 1) ||
    emptyOrOutside(lattice, gx, gy, gz - 1)
  );
}

/** Cell indices owning at least one visible face; one entry per cell, no vertices. */
export function faces(lattice: Lattice): number[] {
  const owners: number[] = [];
  const { N, occupied } = lattice;
  let i = 0;
  for (let gz = 0; gz < N; gz++) {
    for (let gy = 0; gy < N; gy++) {
      for (let gx = 0; gx < N; gx++, i++) {
        if (occupied[i] === 1 && hasVisibleFace(lattice, gx, gy, gz)) owners.push(i);
      }
    }
  }
  return owners;
}
