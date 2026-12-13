import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';

function createWorker() {
  const self = { onmessage: async (_event: { data: unknown }) => {}, postMessage: vi.fn() };
  const source = readFileSync('src/worker/gen.worker.ts', 'utf8');
  const js = ts.transpile(source, { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None });
  const fetch = vi.fn(() => { throw new Error('Worker must not fetch WASM'); });
  runInNewContext(js, { self, fetch, WebAssembly, ArrayBuffer, Uint8Array, Int32Array, Proxy });
  return { self, fetch };
}

describe('generator worker loading', () => {
  it('initializes from page-supplied WASM and reuses it for later worlds', async () => {
    const { self, fetch } = createWorker();
    const wasm = Uint8Array.from(readFileSync('public/wasm/cubiomes.wasm')).buffer;
    await self.onmessage({ data: { op: 'init', gen: 1, mc: 29, lo: 1, hi: 0, dim: 0, wasm } });
    expect(self.postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ op: 'ready', gen: 1 }));
    await self.onmessage({ data: { op: 'init', gen: 2, mc: 29, lo: 2, hi: 0, dim: 0 } });
    expect(self.postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ op: 'ready', gen: 2 }));
    expect(fetch).not.toHaveBeenCalled();
  });

  it('reports an invalid generator to the page', async () => {
    const { self } = createWorker();
    await self.onmessage({ data: { op: 'init', gen: 3, wasm: new ArrayBuffer(0) } });
    expect(self.postMessage).toHaveBeenCalledWith(expect.objectContaining({ op: 'error', gen: 3 }));
  });
});
