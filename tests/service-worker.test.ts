import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

const origin = 'https://example.test/';
const cacheName = `mc-mapper:${origin}:version`;
const assets = [
  { path: './', integrity: 'sha256-index' },
  { path: 'wasm/cubiomes.wasm', integrity: 'sha256-wasm' },
];

function worker(precache = assets) {
  const handlers: Record<string, (event: any) => void> = {};
  const cache = { addAll: vi.fn().mockResolvedValue(undefined), match: vi.fn() };
  const caches = {
    open: vi.fn().mockResolvedValue(cache),
    delete: vi.fn().mockResolvedValue(true),
    keys: vi.fn().mockResolvedValue([cacheName, `mc-mapper:${origin}:old`, 'other']),
  };
  const fetch = vi.fn().mockResolvedValue('network');
  const source = readFileSync('scripts/sw-template.js', 'utf8')
    .replace('__PRECACHE_ASSETS__', JSON.stringify(precache))
    .replace('__PRECACHE_VERSION__', 'version');
  runInNewContext(source, {
    self: { registration: { scope: origin }, addEventListener: (type: string, handler: (event: any) => void) => { handlers[type] = handler; } },
    caches, fetch, Request, URL,
  });
  return { handlers, cache, caches, fetch };
}

describe('offline service worker', () => {
  it('pre-caches integrity-checked files and removes only old app caches after activation', async () => {
    const { handlers, cache, caches } = worker();
    let task: Promise<void> = Promise.resolve();
    handlers.install({ waitUntil: (p: Promise<void>) => { task = p; } });
    await task;
    const requests: Request[] = cache.addAll.mock.calls[0][0];
    expect(requests.map((r) => [r.url, r.integrity, r.cache])).toEqual(
      assets.map((asset) => [new URL(asset.path, origin).href, asset.integrity, 'reload']),
    );
    handlers.activate({ waitUntil: (p: Promise<void>) => { task = p; } });
    await task;
    expect(caches.delete).toHaveBeenCalledOnce();
    expect(caches.delete).toHaveBeenCalledWith(`mc-mapper:${origin}:old`);
  });

  it('rejects a failed installation without deleting the old cache', async () => {
    const { handlers, cache, caches } = worker();
    cache.addAll.mockRejectedValue(new Error('missing asset'));
    let task: Promise<void> = Promise.resolve();
    handlers.install({ waitUntil: (p: Promise<void>) => { task = p; } });
    await expect(task).rejects.toThrow('missing asset');
    expect(caches.delete).toHaveBeenCalledExactlyOnceWith(cacheName);
  });

  it('serves shared-link navigations and WASM from the version cache, without intercepting unrelated requests', async () => {
    const { handlers, cache, fetch } = worker();
    cache.match.mockResolvedValue('cached');
    let response: Promise<unknown> = Promise.resolve();
    const respondWith = vi.fn((p: Promise<unknown>) => { response = p; });
    handlers.fetch({ request: { method: 'GET', mode: 'navigate', url: `${origin}?seed=42` }, respondWith });
    expect(await response).toBe('cached');
    expect(cache.match).toHaveBeenLastCalledWith(origin);
    handlers.fetch({ request: { method: 'GET', mode: 'navigate', url: `${origin}index.html` }, respondWith });
    expect(await response).toBe('cached');
    expect(cache.match).toHaveBeenLastCalledWith(origin);
    handlers.fetch({ request: { method: 'GET', mode: 'cors', url: `${origin}wasm/cubiomes.wasm` }, respondWith });
    expect(await response).toBe('cached');
    expect(cache.match).toHaveBeenLastCalledWith(`${origin}wasm/cubiomes.wasm`);
    handlers.fetch({ request: { method: 'GET', mode: 'cors', url: `${origin}other` }, respondWith });
    handlers.fetch({ request: { method: 'GET', mode: 'cors', url: 'https://other.test/' }, respondWith });
    expect(respondWith).toHaveBeenCalledTimes(3);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('never intercepts sync or OAuth requests, even if a matching asset is precached', () => {
    const { handlers, caches } = worker([
      ...assets,
      ...['api/session', 'api/seeds', 'auth/github', 'auth/github/callback'].map((path) => ({ path, integrity: 'sha256-test' })),
    ]);
    const respondWith = vi.fn();
    for (const [path, mode, method] of [
      ['api/session', 'cors', 'GET'],
      ['api/seeds?revision=1', 'cors', 'GET'],
      ['api/seeds', 'cors', 'PUT'],
      ['api/logout', 'cors', 'POST'],
      ['auth/github', 'navigate', 'GET'],
      ['auth/github/callback?code=secret', 'navigate', 'GET'],
    ]) {
      handlers.fetch({ request: { method, mode, url: origin + path }, respondWith });
    }
    expect(respondWith).not.toHaveBeenCalled();
    expect(caches.open).not.toHaveBeenCalled();
  });
});
