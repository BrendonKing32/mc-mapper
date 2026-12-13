import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { comparisonBounds, compareStructures } from '../src/map/compare';

describe('edition comparison', () => {
  beforeEach(() => vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(new Uint8Array([0])))));
  afterEach(() => vi.unstubAllGlobals());

  it('bounds the same square around positive and negative centers', () => {
    expect(comparisonBounds(-200, 300)).toEqual({ x0: -1800, z0: -1300, x1: 1400, z1: 1900 });
    expect(() => comparisonBounds(2147483647, 0)).toThrow('outside the supported');
  });

  it('queries the chosen edition, version, dimension and bounds and reports results', async () => {
    const sent: any[] = [];
    class FakeWorker {
      onmessage: ((event: { data: unknown }) => void) | null = null;
      onerror = null;
      postMessage(message: unknown) { sent.push(message); }
      terminate = vi.fn();
    }
    let worker: FakeWorker;
    vi.stubGlobal('Worker', class extends FakeWorker { constructor() { super(); worker = this; } });
    const request = compareStructures({ mc: 28, lo: 6666, hi: 0, large: false, dim: 0, edition: 'bedrock', type: 5, x: -200, z: 300 });
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[0]).toMatchObject({ op: 'init', mc: 28, bedrock: true, lo: 6666, dim: 0 });
    expect(sent[0].wasm).toBeInstanceOf(ArrayBuffer);
    expect(sent[1]).toMatchObject({ op: 'structures', types: [5], x0: -1800, z1: 1900 });
    worker!.onmessage!({ data: { op: 'structures', result: { 5: [744, -344] }, truncated: [] } });
    await expect(request.result).resolves.toEqual({ points: [744, -344], truncated: false });
    expect(worker!.terminate).toHaveBeenCalledOnce();
  });

  it('surfaces unavailable structures rather than reporting no results', async () => {
    class FakeWorker {
      onmessage: ((event: { data: unknown }) => void) | null = null;
      onerror = null;
      postMessage() {}
      terminate() {}
    }
    let worker: FakeWorker;
    vi.stubGlobal('Worker', class extends FakeWorker { constructor() { super(); worker = this; } });
    const request = compareStructures({ mc: 28, lo: 0, hi: 0, large: false, dim: 0, edition: 'java', type: 5, x: 0, z: 0 });
    worker!.onmessage!({ data: { op: 'structures', unavailable: [5], result: { 5: [] } } });
    await expect(request.result).rejects.toThrow('unavailable');
  });

  it('does not send work after cancellation while the generator is loading', async () => {
    let finish!: (response: Response) => void;
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((resolve) => { finish = resolve; })));
    class FakeWorker {
      onmessage = null;
      onerror = null;
      postMessage = vi.fn();
      terminate = vi.fn();
    }
    let worker!: FakeWorker;
    vi.stubGlobal('Worker', class extends FakeWorker { constructor() { super(); worker = this; } });
    const request = compareStructures({ mc: 28, lo: 0, hi: 0, large: false, dim: 0, edition: 'java', type: 5, x: 0, z: 0 });
    request.cancel();
    await expect(request.result).rejects.toThrow('cancelled');
    finish(new Response(new Uint8Array([0])));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(worker.postMessage).not.toHaveBeenCalled();
    expect(worker.terminate).toHaveBeenCalledOnce();
  });

  it('reports generator fetch failures', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    const terminate = vi.fn();
    vi.stubGlobal('Worker', class { onmessage = null; onerror = null; terminate = terminate; });
    const request = compareStructures({ mc: 28, lo: 0, hi: 0, large: false, dim: 0, edition: 'java', type: 5, x: 0, z: 0 });
    await expect(request.result).rejects.toThrow('offline');
    expect(terminate).toHaveBeenCalledOnce();
  });
});
