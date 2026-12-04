// Headless parsing of a typed cell coordinate, e.g. "3,4,5".
//
// Mirrors a phone-number field: only digits and commas are accepted, so letters
// and other symbols are dropped. A coordinate is a 3-component [x, y, z]; each
// component must lie in [0, N) to be usable. A component that exceeds the
// lattice size (>= N) is ignored, and any field beyond the third is ignored too
// (a cell is 3D). No DOM access.

export interface TypedCoordinate {
  gx: number | null;
  gy: number | null;
  gz: number | null;
  // True when all three components are present and within [0, N).
  complete: boolean;
}

// Keep only digits and commas; drop everything else.
export function sanitizeCoordinateInput(raw: string): string {
  return raw.replace(/[^0-9,]/g, "");
}

// Parse a raw or sanitized string into per-component values, bounded by N.
// A component is null when its field is absent/empty or when it exceeds the
// lattice (>= N).
export function parseCoordinate(raw: string, N: number): TypedCoordinate {
  const fields = sanitizeCoordinateInput(raw).split(",").slice(0, 3);
  const read = (i: number): number | null => {
    const field = fields[i];
    if (field === undefined || field === "") return null;
    const v = parseInt(field, 10);
    if (!Number.isFinite(v)) return null;
    if (v < 0 || v >= N) return null; // exceeds the dimensions -> ignored
    return v;
  };
  const gx = read(0);
  const gy = read(1);
  const gz = read(2);
  return { gx, gy, gz, complete: gx !== null && gy !== null && gz !== null };
}

// The candidate cell a typed string jumps to, or null when it is not a
// complete, in-bounds [x, y, z].
export function resolveTypedCell(
  raw: string,
  N: number,
): { gx: number; gy: number; gz: number } | null {
  const c = parseCoordinate(raw, N);
  if (!c.complete || c.gx === null || c.gy === null || c.gz === null) return null;
  return { gx: c.gx, gy: c.gy, gz: c.gz };
}
