// The levels the diff view can zoom to, from smallest to largest.
const DIFF_ZOOM_LEVELS: readonly number[] = [0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2];
export const DEFAULT_DIFF_ZOOM = 1;
const MIN_DIFF_ZOOM = DIFF_ZOOM_LEVELS[0] ?? DEFAULT_DIFF_ZOOM;
const MAX_DIFF_ZOOM = DIFF_ZOOM_LEVELS.at(-1) ?? DEFAULT_DIFF_ZOOM;

/** A stored zoom, falling back to 100% outside the range and to the nearest level between them. */
export function toDiffZoom(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < MIN_DIFF_ZOOM || value > MAX_DIFF_ZOOM) return DEFAULT_DIFF_ZOOM;
  let nearest = DEFAULT_DIFF_ZOOM;
  for (const level of DIFF_ZOOM_LEVELS) {
    if (Math.abs(level - value) < Math.abs(nearest - value)) nearest = level;
  }
  return nearest;
}

/** The level next to this one in the given direction, or the same level at either end. */
export function stepDiffZoom(value: number, direction: -1 | 1): number {
  const current = toDiffZoom(value);
  return DIFF_ZOOM_LEVELS[DIFF_ZOOM_LEVELS.indexOf(current) + direction] ?? current;
}
