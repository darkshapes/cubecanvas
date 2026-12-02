// Wire format shared by the browser client and the local server.
//
// Client -> server: one of the operations in ClientOp, JSON-encoded.
// Server -> client: a StateMessage (full snapshot), JSON-encoded.
//
// Headless: no DOM, no network. Pure data in, data out.

// The subset of the lattice the protocol needs; `createLattice` satisfies it.
export interface LatticeLike {
  readonly N: number;
  readonly occupied: Uint8Array;
  encode: (gx: number, gy: number, gz: number) => number;
  decode: (i: number) => { gx: number; gy: number; gz: number };
  inBounds: (gx: number, gy: number, gz: number) => boolean;
}

// Client -> server. `cell` is an [x, y, z] coordinate in [0, N), like `cells`.
export type ClientOp =
  | { op: "sync" }
  | { op: "place"; cell: [number, number, number] }
  | { op: "erase"; cell: [number, number, number] }
  | { op: "reset" }
  | { op: "setN"; n: number };

// Server -> client. `revision` is monotonically increasing; `cells` is the
// full set of placed cubes as [x, y, z] triples.
export interface StateMessage {
  type: "state";
  revision: number;
  n: number;
  cells: [number, number, number][];
}

export type ServerMessage = StateMessage;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null;

// Narrow an unknown to a finite number; NaN is rejected (it is not an integer).
const asNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

// Parse and validate an incoming client operation. Returns null for anything
// malformed, so the caller can drop it without throwing.
export function parseOp(value: unknown): ClientOp | null {
  if (!isRecord(value)) return null;
  switch (value.op) {
    case "sync":
      return { op: "sync" };
    case "reset":
      return { op: "reset" };
    case "place":
    case "erase": {
      const cell = value.cell;
      if (!Array.isArray(cell) || cell.length !== 3) return null;
      const x = cell[0];
      const y = cell[1];
      const z = cell[2];
      if (!asNumber(x) || !asNumber(y) || !asNumber(z)) return null;
      if (!Number.isInteger(x) || !Number.isInteger(y) || !Number.isInteger(z)) return null;
      if (x < 0 || y < 0 || z < 0) return null;
      return { op: value.op, cell: [x, y, z] };
    }
    case "setN": {
      const n = value.n;
      if (!asNumber(n) || !Number.isInteger(n) || n < 1) return null;
      return { op: "setN", n };
    }
    default:
      return null;
  }
}

export function encodeOp(op: ClientOp): string {
  return JSON.stringify(op);
}

// Encode a state snapshot as a JSON string (one SSE `data:` payload).
export function encodeState(msg: StateMessage): string {
  return JSON.stringify(msg);
}

// Parse and validate an incoming state snapshot. Returns null if malformed.
export function parseState(value: unknown): StateMessage | null {
  if (!isRecord(value)) return null;
  const type = value.type;
  const revision = value.revision;
  const n = value.n;
  const cells = value.cells;
  if (type !== "state") return null;
  if (!asNumber(revision) || !Number.isInteger(revision) || revision < 0) return null;
  if (!asNumber(n) || !Number.isInteger(n) || n < 1) return null;
  if (!Array.isArray(cells)) return null;
  for (const c of cells) {
    if (!Array.isArray(c) || c.length !== 3) return null;
    const x = c[0];
    const y = c[1];
    const z = c[2];
    if (!asNumber(x) || !asNumber(y) || !asNumber(z)) return null;
    if (!Number.isInteger(x) || !Number.isInteger(y) || !Number.isInteger(z)) return null;
  }
  return { type, revision, n, cells };
}

// Enumerate the placed cells of a lattice as [x, y, z] triples, in index order.
export function cellsFromLattice(lattice: LatticeLike): [number, number, number][] {
  const cells: [number, number, number][] = [];
  const { N } = lattice;
  for (let i = 0; i < N * N * N; i++) {
    if (lattice.occupied[i]) {
      const { gx, gy, gz } = lattice.decode(i);
      cells.push([gx, gy, gz]);
    }
  }
  return cells;
}

// Apply a state snapshot to a lattice, replacing every current cell. The
// lattice MUST already be the right size: if msg.n differs from lattice.N the
// caller must rebuild the lattice first, then call this. Out-of-bounds
// coordinates are skipped rather than throwing.
export function applyStateToLattice(lattice: LatticeLike, msg: StateMessage): void {
  const occupied = lattice.occupied;
  occupied.fill(0);
  for (const [x, y, z] of msg.cells) {
    if (!lattice.inBounds(x, y, z)) continue;
    occupied[lattice.encode(x, y, z)] = 1;
  }
}
