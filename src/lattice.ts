export type Axis = 0 | 1 | 2;
export type Side = -1 | 1;

export interface Lattice {
  readonly N: number;
  readonly occupied: Uint8Array;
  encode: (gx: number, gy: number, gz: number) => number;
  decode: (i: number) => { gx: number; gy: number; gz: number };
  toggle: (gx: number, gy: number, gz: number) => 0 | 1;
  inBounds: (gx: number, gy: number, gz: number) => boolean;
  hasNeighbourFace: (gx: number, gy: number, gz: number, axis: Axis, side: Side) => boolean;
  enumerateFaces: () => { gx: number; gy: number; gz: number; axis: Axis; side: Side }[];
}

function roundUpN(n: number): number {
  let N = n | 0;
  if (N < 16) N = 16;
  const rem = N % 16;
  if (rem !== 0) N += 16 - rem;
  return N;
}

export function createLattice(N: number): Lattice {
  const size = roundUpN(N);
  const occupied = new Uint8Array(size * size * size);

  function encode(gx: number, gy: number, gz: number): number {
    return (gz * size + gy) * size + gx;
  }

  function decode(i: number): { gx: number; gy: number; gz: number } {
    const gz = (i / (size * size)) | 0;
    const gy = ((i / size) | 0) % size;
    const gx = i % size;
    return { gx, gy, gz };
  }

  function inBounds(gx: number, gy: number, gz: number): boolean {
    return gx >= 0 && gx < size && gy >= 0 && gy < size && gz >= 0 && gz < size;
  }

  function toggle(gx: number, gy: number, gz: number): 0 | 1 {
    const i = encode(gx, gy, gz);
    const current = occupied[i] ?? 0;
    const next = current ? 0 : 1;
    occupied[i] = next;
    return next;
  }

  function hasNeighbourFace(gx: number, gy: number, gz: number, axis: Axis, side: Side): boolean {
    let nx = gx, ny = gy, nz = gz;
    if (axis === 0) nx += side;
    else if (axis === 1) ny += side;
    else nz += side;
    if (!inBounds(nx, ny, nz)) return true;
    return (occupied[encode(nx, ny, nz)] ?? 0) === 0;
  }

  function enumerateFaces(): { gx: number; gy: number; gz: number; axis: Axis; side: Side }[] {
    const faces: { gx: number; gy: number; gz: number; axis: Axis; side: Side }[] = [];
    for (let gz = 0; gz < size; gz++) {
      for (let gy = 0; gy < size; gy++) {
        for (let gx = 0; gx < size; gx++) {
          if ((occupied[encode(gx, gy, gz)] ?? 0) === 0) continue;
          if (hasNeighbourFace(gx, gy, gz, 0, -1)) faces.push({ gx, gy, gz, axis: 0, side: -1 });
          if (hasNeighbourFace(gx, gy, gz, 0, 1)) faces.push({ gx, gy, gz, axis: 0, side: 1 });
          if (hasNeighbourFace(gx, gy, gz, 1, -1)) faces.push({ gx, gy, gz, axis: 1, side: -1 });
          if (hasNeighbourFace(gx, gy, gz, 1, 1)) faces.push({ gx, gy, gz, axis: 1, side: 1 });
          if (hasNeighbourFace(gx, gy, gz, 2, -1)) faces.push({ gx, gy, gz, axis: 2, side: -1 });
          if (hasNeighbourFace(gx, gy, gz, 2, 1)) faces.push({ gx, gy, gz, axis: 2, side: 1 });
        }
      }
    }
    return faces;
  }

  return { N: size, occupied, encode, decode, toggle, inBounds, hasNeighbourFace, enumerateFaces };
}
