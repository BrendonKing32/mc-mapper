import { afterEach, describe, expect, it, vi } from 'vitest';
import { MapView } from '../src/map/map';

describe('structure markers while moving the map', () => {
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it('keeps prior markers during replacement requests but clears invalid ones', () => {
    vi.useFakeTimers();
    const workers: FakeWorker[] = [];
    class FakeWorker {
      onmessage: ((event: { data: unknown }) => void) | null = null;
      messages: Record<string, unknown>[] = [];
      constructor() { workers.push(this); }
      postMessage(message: Record<string, unknown>) { this.messages.push(message); }
      receive(data: unknown) { this.onmessage?.({ data }); }
    }
    vi.stubGlobal('Worker', FakeWorker);
    vi.stubGlobal('ResizeObserver', class { observe() {} });
    vi.stubGlobal('devicePixelRatio', 1);
    vi.stubGlobal('window', globalThis);
    vi.stubGlobal('requestAnimationFrame', (callback: () => void) => setTimeout(callback, 16));
    const context = new Proxy({}, { get: () => () => {} });
    const canvas = {
      parentElement: { clientWidth: 400, clientHeight: 300 },
      getContext: () => context, addEventListener() {},
      style: {}, classList: { toggle() {}, remove() {} },
      width: 0, height: 0,
    } as unknown as HTMLCanvasElement;
    const map = new MapView(canvas);
    let stats: { count: number; state: string } = { count: 0, state: '' };
    map.onStats = (_biomes, _missing, structures, state) => { stats = { count: structures.get(5) ?? 0, state }; };
    map.setStatsEnabled(true);
    map.setWorld(28, 1, 0);
    workers[0].receive({ op: 'ready', gen: 1, spawn: null });
    vi.advanceTimersByTime(150);
    const first = workers[1].messages.at(-1)!;
    workers[1].receive({ op: 'structures', gen: 1, key: first.key, result: { 5: [0, 0] } });
    vi.advanceTimersByTime(16);
    expect(stats).toEqual({ count: 1, state: 'ready' });

    map.goTo(10, 0);
    vi.advanceTimersByTime(16);
    expect(stats).toEqual({ count: 1, state: 'loading' });
    workers[1].receive({ op: 'structures', gen: 1, key: first.key, result: { 5: [100000, 100000] } });
    vi.advanceTimersByTime(16);
    expect(stats).toEqual({ count: 1, state: 'loading' });
    vi.advanceTimersByTime(150);
    const second = workers[1].messages.at(-1)!;
    workers[1].receive({ op: 'structures', gen: 1, key: second.key, result: { 5: [20, 0] } });
    vi.advanceTimersByTime(16);
    expect(stats).toEqual({ count: 1, state: 'ready' });

    map.setStructures(new Set([10]));
    vi.advanceTimersByTime(16);
    expect(stats).toEqual({ count: 0, state: 'loading' });
    map.setStructures(new Set([5]));
    vi.advanceTimersByTime(150);
    const third = workers[1].messages.at(-1)!;
    workers[1].receive({ op: 'structures', gen: 1, key: third.key, result: { 5: [20, 0] } });
    vi.advanceTimersByTime(16);
    expect(stats).toEqual({ count: 1, state: 'ready' });
    map.zoomBy(0.001);
    vi.advanceTimersByTime(16);
    expect(stats).toEqual({ count: 0, state: 'unavailable' });
    map.setWorld(28, 2, 0);
    vi.advanceTimersByTime(16);
    expect(stats).toEqual({ count: 0, state: 'unavailable' });
  });
});
