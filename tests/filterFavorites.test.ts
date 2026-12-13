import { describe, expect, it, vi } from 'vitest';
import { createFilterFavorites, matchesFilter } from '../src/filterFavorites';

function storage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
  } as Storage;
}

describe('filter favorites', () => {
  it('persists favorites separately and drops unknown ids', () => {
    const saved = storage();
    const structures = createFilterFavorites(saved, 'structures', new Set([1, 2]));
    const biomes = createFilterFavorites(saved, 'biomes', new Set([2, 3]));
    structures.write(new Set([1, 2, 99]));
    biomes.write(new Set([3]));
    expect(structures.read()).toEqual(new Set([1, 2]));
    expect(biomes.read()).toEqual(new Set([3]));
  });

  it('reports unavailable, invalid, and failed storage instead of silently saving', () => {
    expect(() => createFilterFavorites(null, 'f', new Set()).read()).toThrow('unavailable');
    const saved = storage();
    saved.setItem('f', '{');
    const favorites = createFilterFavorites(saved, 'f', new Set());
    expect(() => favorites.read()).toThrow('invalid');
    vi.spyOn(saved, 'setItem').mockImplementation(() => { throw new Error('full'); });
    expect(() => favorites.write(new Set([1]))).toThrow('Could not save');
  });

  it('combines case-insensitive trimmed search with favorites-only visibility', () => {
    expect(matchesFilter('Nether Fortress', '  FORT ', true, true)).toBe(true);
    expect(matchesFilter('Nether Fortress', 'fort', false, true)).toBe(false);
    expect(matchesFilter('Nether Fortress', 'village', true, true)).toBe(false);
    expect(matchesFilter('Nether Fortress', '', false, false)).toBe(true);
  });
});
