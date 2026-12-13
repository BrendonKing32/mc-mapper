import { describe, expect, it } from 'vitest';
import { DimensionViews } from '../src/map/dimensionViews';

describe('dimension views', () => {
  it('remembers each dimension independently and clears views for a different world', () => {
    const views = new DimensionViews();
    const overworld = { cx: 100, cz: -200, zoom: 0.5 };
    const nether = { cx: -30, cz: 40, zoom: 1 };
    views.changeWorld('world-a');
    views.remember('overworld', overworld);
    views.remember('nether', nether);
    views.changeWorld('world-a');
    expect(views.target('overworld', null)).toEqual(overworld);
    expect(views.target('nether', null)).toEqual(nether);
    expect(views.target('end', null)).toBeNull();
    views.changeWorld('world-b');
    expect(views.target('overworld', null)).toBeNull();
    expect(views.target('nether', null)).toBeNull();
  });

  it('prioritizes shared views and explicit destinations over remembered centers', () => {
    const views = new DimensionViews();
    views.changeWorld('world');
    views.remember('end', { cx: 1, cz: 2, zoom: 2 });
    expect(views.target('end', { x: 8, z: -9 })).toEqual({ cx: 8, cz: -9, zoom: 2 });
    expect(views.target('nether', { x: 8, z: -9 })).toEqual({ cx: 8, cz: -9, zoom: 0.25 });
    const shared = { cx: 5, cz: 6, zoom: 0.5 };
    expect(views.target('end', { x: 8, z: -9 }, shared)).toEqual(shared);
  });
});
