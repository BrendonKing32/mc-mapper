import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MapView } from '../src/map/map';
import { DimensionViews } from '../src/map/dimensionViews';

class MockWorker {
  static instances: MockWorker[] = [];
  onmessage: ((event: { data: unknown }) => void) | null = null;
  postMessage = vi.fn();
  constructor() { MockWorker.instances.push(this); }
  ready(gen: number, spawn: { x: number; z: number } | null) {
    this.onmessage?.({ data: { op: 'ready', gen, spawn } });
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  MockWorker.instances = [];
  vi.stubGlobal('Worker', MockWorker);
  vi.stubGlobal('ResizeObserver', class { observe() {} });
  vi.stubGlobal('devicePixelRatio', 1);
  vi.stubGlobal('requestAnimationFrame', () => 1);
  vi.stubGlobal('window', globalThis);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

function createMap() {
  const canvas = {
    getContext: () => ({}),
    parentElement: { clientWidth: 400, clientHeight: 300 },
    style: {},
    classList: { toggle() {}, remove() {} },
    addEventListener: () => {},
  } as unknown as HTMLCanvasElement;
  return new MapView(canvas);
}

describe('map navigation during generation', () => {
  it.each([false, true])('restores spawn or an early navigation after rapid dimension switches (navigated=%s)', (navigate) => {
    const map = createMap();
    const views = new DimensionViews();
    views.changeWorld('world');
    map.setWorld(1, 0, 0);
    if (navigate) map.goTo(12, -34, 1);
    views.remember('overworld', map.getRememberableView());
    map.setWorld(1, 0, 0, false, -1, null, false, views.target('nether', null));
    MockWorker.instances[0].ready(1, { x: 999, z: 999 });
    views.remember('nether', map.getRememberableView());
    map.setWorld(1, 0, 0, false, 0, null, false, views.target('overworld', null));
    MockWorker.instances[0].ready(3, { x: 100, z: 200 });
    expect(map.getView()).toEqual(navigate
      ? { cx: 12, cz: -34, zoom: 1 }
      : { cx: 100, cz: 200, zoom: 0.25 });
  });

  it('sets restored views immediately and ignores stale worker responses', () => {
    const map = createMap();
    const first = { cx: 100, cz: 200, zoom: 0.5 };
    const second = { cx: -20, cz: 30, zoom: 2 };
    map.setWorld(1, 0, 0, false, 0, null, false, first);
    expect(map.getView()).toEqual(first);
    map.setWorld(1, 0, 0, false, -1, null, false, second);
    MockWorker.instances[0].ready(1, { x: 999, z: 999 });
    MockWorker.instances[0].ready(2, null);
    expect(map.getView()).toEqual(second);
  });

  it('does not replace navigation performed while waiting for spawn', () => {
    const map = createMap();
    map.setWorld(1, 0, 0);
    map.goTo(12, -34, 1);
    MockWorker.instances[0].ready(1, { x: 100, z: 200 });
    expect(map.getView()).toEqual({ cx: 12, cz: -34, zoom: 1 });
    map.setWorld(1, 0, 0);
    MockWorker.instances[0].ready(2, { x: 100, z: 200 });
    expect(map.getView()).toEqual({ cx: 100, cz: 200, zoom: 0.25 });
  });
});
