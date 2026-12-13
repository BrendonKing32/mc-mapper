import { describe, expect, it } from 'vitest';
import { distance, niceInterval, parseMapCoordinate, sampleViewport } from '../src/map/utilities';

describe('map utilities', () => {
  it('uses readable scale intervals', () => {
    expect([niceInterval(8), niceInterval(150), niceInterval(450), niceInterval(5000)]).toEqual([5, 100, 200, 5000]);
  });

  it('measures horizontal distance including negative coordinates', () => {
    expect(distance({ x: -3, z: 2 }, { x: 0, z: 6 })).toBe(5);
  });

  it('accepts complete, bounded coordinates and floors decimals', () => {
    expect(parseMapCoordinate('-1.2')).toBe(-2);
    expect(parseMapCoordinate('+30000000')).toBe(30000000);
    for (const invalid of ['', '12abc', 'Infinity', '30000001', '-30000001', '9'.repeat(400)])
      expect(parseMapCoordinate(invalid)).toBeNull();
  });

  it('counts loaded samples and reports missing tiles', () => {
    const result = sampleViewport(24, 16, (x, y) => x >= 16 ? null : y < 8 ? 1 : 2);
    expect([...result.counts]).toEqual([[1, 2], [2, 2]]);
    expect(result.missing).toBe(2);
  });
});
