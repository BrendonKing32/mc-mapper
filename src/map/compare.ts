import type { Edition } from '../data/versions';

export type ComparisonQuery = {
  mc: number; lo: number; hi: number; large: boolean; dim: number;
  edition: Edition; type: number; x: number; z: number;
};
export const COMPARISON_RADIUS = 1600;

export function comparisonBounds(x: number, z: number) {
  const r = COMPARISON_RADIUS;
  if (!Number.isInteger(x) || !Number.isInteger(z) ||
      x - r < -2147483648 || x + r > 2147483647 || z - r < -2147483648 || z + r > 2147483647)
    throw new Error('Map center is outside the supported comparison range.');
  return { x0: x - r, z0: z - r, x1: x + r, z1: z + r };
}

export function compareStructures(query: ComparisonQuery) {
  const bounds = comparisonBounds(query.x, query.z);
  const worker = new Worker(new URL('../worker/gen.worker.ts', import.meta.url), { type: 'module' });
  let cancel = () => {};
  const result = new Promise<{ points: number[]; truncated: boolean }>((resolve, reject) => {
    cancel = () => { worker.terminate(); reject(new Error('Comparison cancelled.')); };
    worker.onerror = (event) => {
      worker.terminate();
      reject(new Error(event.message || 'Comparison worker failed.'));
    };
    worker.onmessage = (event) => {
      const m = event.data;
      if (m.op === 'error') {
        worker.terminate();
        reject(new Error(m.message));
      } else if (m.op === 'structures') {
        worker.terminate();
        if (m.unavailable?.includes(query.type)) reject(new Error('Structure is unavailable in this generator.'));
        else resolve({ points: m.result[query.type], truncated: m.truncated?.includes(query.type) ?? false });
      }
    };
    worker.postMessage({ op: 'init', gen: 1, mc: query.mc, lo: query.lo, hi: query.hi,
      large: query.large, dim: query.dim, bedrock: query.edition === 'bedrock', quiet: true });
    worker.postMessage({ op: 'structures', gen: 1, key: 'compare', types: [query.type], ...bounds });
  });
  return { result, cancel };
}
