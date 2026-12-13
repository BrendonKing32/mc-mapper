import { afterEach, describe, expect, it, vi } from 'vitest';
import { comparisonBounds, compareStructures } from '../src/map/compare';

describe('edition comparison', () => {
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
    expect(sent[0]).toMatchObject({ op: 'init', mc: 28, bedrock: true, lo: 6666, dim: 0 });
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
});
