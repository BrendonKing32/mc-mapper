import { parseCoord } from '../portal';

export type Point = { x: number; z: number };

export function parseMapCoordinate(value: string): number | null {
  const coord = parseCoord(value);
  return coord !== null && Number.isSafeInteger(coord) && Math.abs(coord) <= 30000000 ? coord : null;
}

/** A readable 1/2/5 interval, no larger than the requested size. */
export function niceInterval(max: number): number {
  const power = 10 ** Math.floor(Math.log10(max));
  const n = max / power;
  return (n >= 5 ? 5 : n >= 2 ? 2 : 1) * power;
}

export function distance(a: Point, b: Point) {
  return Math.hypot(b.x - a.x, b.z - a.z);
}

/** Sample evenly across the viewport, including samples whose tiles are not yet loaded. */
export function sampleViewport(width: number, height: number, sample: (x: number, y: number) => number | null) {
  const step = Math.max(8, Math.sqrt(width * height / 10000));
  const counts = new Map<number, number>();
  let missing = 0;
  for (let y = step / 2; y < height; y += step)
    for (let x = step / 2; x < width; x += step) {
      const id = sample(x, y);
      if (id === null) missing++;
      else counts.set(id, (counts.get(id) ?? 0) + 1);
    }
  return { counts, missing };
}
