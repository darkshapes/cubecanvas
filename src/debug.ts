// Debug overlay for CubeCanvas. Toggled with 'g' key.
// Shows: lattice N, placed count, drawn face count, candidate cell, depth index, fps.

export function updateDebugOverlay(
  overlay: HTMLDivElement,
  N: number,
  placedCount: number,
  faceCount: number,
  candidateGx: number | null,
  candidateGy: number | null,
  candidateGz: number | null,
  depthIndex: number,
  depthCount: number,
  fps: number
): void {
  const parts: string[] = [];
  parts.push(`N=${N}`);
  parts.push(`placed=${placedCount}`);
  parts.push(`faces=${faceCount}`);
  if (candidateGx !== null && candidateGy !== null && candidateGz !== null) {
    parts.push(`candidate=[${candidateGx},${candidateGy},${candidateGz}]`);
  } else {
    parts.push(`candidate=none`);
  }
  parts.push(`depth=${depthIndex}/${depthCount}`);
  parts.push(`fps=${fps.toFixed(1)}`);
  overlay.textContent = parts.join(' ');
}
