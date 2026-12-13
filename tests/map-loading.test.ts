import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MapView } from '../src/map/map';

class FakeWorker {
  static instances: FakeWorker[] = [];
  onmessage: ((event: { data: unknown }) => void) | null = null;
  postMessage = vi.fn();
  constructor() { FakeWorker.instances.push(this); }
  receive(data: unknown) { this.onmessage?.({ data }); }
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

let frames: FrameRequestCallback[];
function frame() {
  const pending = frames;
  frames = [];
  pending.forEach((callback) => callback(0));
}
async function flush() {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}
function createMap() {
  const ctx = new Proxy({}, { get: () => () => {} });
  const canvas = {
    parentElement: { clientWidth: 256, clientHeight: 256 },
    getContext: () => ctx,
    addEventListener: () => {},
    classList: { toggle: () => {}, remove: () => {} },
    style: {},
    width: 0,
    height: 0,
  } as unknown as HTMLCanvasElement;
  return new MapView(canvas);
}
function ops(worker: FakeWorker) {
  return worker.postMessage.mock.calls.map(([message]) => message);
}

beforeEach(() => {
  vi.useFakeTimers();
  FakeWorker.instances = [];
  frames = [];
  vi.stubGlobal('Worker', FakeWorker);
  vi.stubGlobal('devicePixelRatio', 1);
  vi.stubGlobal('window', globalThis);
  vi.stubGlobal('ResizeObserver', class { observe() {} });
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { frames.push(callback); return frames.length; });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('map generator startup', () => {
  it('does not request tiles until delayed WASM and the latest world are ready', async () => {
    const request = deferred<Response>();
    vi.stubGlobal('fetch', vi.fn(() => request.promise));
    const map = createMap();
    const [tiles, structures] = FakeWorker.instances;
    map.setWorld(29, 1, 0);
    frame();
    expect(ops(tiles)).toEqual([]);
    map.setWorld(29, 2, 0);
    frame();
    expect(ops(tiles)).toEqual([]);
    request.resolve(new Response(new Uint8Array([0])));
    await flush();
    expect(ops(tiles)).toEqual([expect.objectContaining({ op: 'init', gen: 2, lo: 2 })]);
    expect(ops(structures)).toEqual([expect.objectContaining({ op: 'init', gen: 2, lo: 2 })]);
    tiles.receive({ op: 'ready', gen: 1, spawn: null });
    frame();
    expect(ops(tiles).filter((message) => message.op === 'tile')).toHaveLength(0);
    tiles.receive({ op: 'ready', gen: 2, spawn: null });
    frame();
    expect(ops(tiles).filter((message) => message.op === 'tile').length).toBeGreaterThan(0);
  });

  it('retains the load error and retries on a new generation', async () => {
    const first = deferred<Response>();
    const fetch = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValueOnce(new Response(new Uint8Array([0])));
    vi.stubGlobal('fetch', fetch);
    const map = createMap();
    const [tiles] = FakeWorker.instances;
    const status = vi.fn();
    map.onStatus = status;
    map.setWorld(29, 1, 0);
    frame();
    first.reject(new Error('offline'));
    await flush();
    expect(status).toHaveBeenLastCalledWith('Generation failed: Error: offline');
    vi.advanceTimersByTime(150);
    expect(status).toHaveBeenLastCalledWith('Generation failed: Error: offline');
    frame();
    expect(ops(tiles)).toEqual([]);
    map.setWorld(29, 2, 0);
    await flush();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(ops(tiles)).toEqual([expect.objectContaining({ op: 'init', gen: 2 })]);
    tiles.receive({ op: 'ready', gen: 2, spawn: null });
    frame();
    expect(ops(tiles).filter((message) => message.op === 'tile').length).toBeGreaterThan(0);
  });

  it('preserves navigation while generator bytes are loading', async () => {
    const request = deferred<Response>();
    vi.stubGlobal('fetch', vi.fn(() => request.promise));
    const map = createMap();
    const [tiles] = FakeWorker.instances;
    const view = { cx: 300, cz: -400, zoom: 0.5 };
    map.setWorld(29, 1, 0, false, 0, null, false, view);
    expect(map.getView()).toEqual(view);
    map.goTo(450, -300, 1);
    request.resolve(new Response(new Uint8Array([0])));
    await flush();
    tiles.receive({ op: 'ready', gen: 1, spawn: { x: 100, z: 200 } });
    expect(map.getView()).toEqual({ cx: 450, cz: -300, zoom: 1 });
  });
});
