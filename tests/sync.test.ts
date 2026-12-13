import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSeedStore, KEY, type SavedSeed } from '../src/storage';
import { mergeSeeds, startSyncPolling, syncSeeds, withSyncLock } from '../src/sync';

class MemoryStorage implements Storage {
  private data = new Map<string, string>();
  get length() { return this.data.size; }
  clear() { this.data.clear(); }
  getItem(key: string) { return this.data.get(key) ?? null; }
  key(index: number) { return [...this.data.keys()][index] ?? null; }
  removeItem(key: string) { this.data.delete(key); }
  setItem(key: string, value: string) { this.data.set(key, value); }
}

const seed = (id: string, name = id): SavedSeed => ({
  id, name, seed: id, edition: 'java', version: '1.20', dimension: 'overworld',
  notes: '', visited: [], pins: [], tags: [], rating: null, created_at: 1,
});
const user = { id: '123', login: 'player' };
const chooseLocal = async () => 'local' as const;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
afterEach(() => vi.unstubAllGlobals());

describe('sync merge', () => {
  it('combines unrelated seeds on the first sync without treating absence as deletion', async () => {
    expect(await mergeSeeds(null, [seed('local')], [seed('cloud')], chooseLocal))
      .toEqual([seed('cloud'), seed('local')]);
  });

  it('propagates deletions and independent edits since the common base', async () => {
    const base = [seed('a'), seed('b'), seed('c')];
    expect(await mergeSeeds(base, [seed('b', 'local'), seed('c')], [seed('a'), seed('b'), seed('c', 'cloud')], chooseLocal))
      .toEqual([seed('b', 'local'), seed('c', 'cloud')]);
  });

  it('asks before resolving a deletion against an edit and supports cancellation', async () => {
    const resolve = vi.fn(async () => 'cloud' as const);
    expect(await mergeSeeds([seed('a')], [], [seed('a', 'edited')], resolve)).toEqual([seed('a', 'edited')]);
    expect(resolve).toHaveBeenCalledWith({ id: 'a', local: null, cloud: seed('a', 'edited') });
    await expect(mergeSeeds([seed('a')], [], [seed('a', 'edited')], async () => null)).rejects.toThrow('cancelled');
  });
});

describe('sync transport', () => {
  it('uploads merged data and saves the account-specific baseline', async () => {
    const memory = new MemoryStorage(), store = createSeedStore(memory);
    memory.setItem(KEY, JSON.stringify([seed('a')]));
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json({ revision: 3, seeds: [seed('b')] }))
      .mockImplementationOnce(async (_url, init: RequestInit) => {
        expect(init.headers).toMatchObject({ 'X-Sync-User': user.id });
        const body = JSON.parse(String(init.body));
        expect(body.revision).toBe(3);
        return json({ revision: 4, seeds: body.seeds });
      });
    vi.stubGlobal('fetch', fetchMock);
    await syncSeeds(user, store, memory, chooseLocal);
    expect(store.list()).toEqual([seed('a'), seed('b')]);
    expect(JSON.parse(memory.getItem('mc-mapper:sync-base:123')!).base).toEqual(store.list());
    expect(fetchMock.mock.calls[0][1].headers).toEqual({ 'X-Sync-User': user.id });
  });

  it('does not overwrite local edits made during an in-flight upload', async () => {
    const memory = new MemoryStorage(), store = createSeedStore(memory);
    memory.setItem(KEY, JSON.stringify([seed('a')]));
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(json({ revision: 0, seeds: [] }))
      .mockImplementationOnce(async (_url, init: RequestInit) => {
        memory.setItem(KEY, JSON.stringify([seed('a', 'edited')]));
        return json({ revision: 1, seeds: JSON.parse(String(init.body)).seeds });
      }));
    await expect(syncSeeds(user, store, memory, chooseLocal)).rejects.toThrow('Local seeds changed');
    expect(store.list()).toEqual([seed('a', 'edited')]);
    expect(JSON.parse(memory.getItem('mc-mapper:sync-base:123')!).pending.acknowledged).toBe(true);
  });

  it('preserves a deletion during first upload without deleting remote-only seeds on retry', async () => {
    const memory = new MemoryStorage(), store = createSeedStore(memory);
    memory.setItem(KEY, JSON.stringify([seed('a')]));
    let remote = [seed('b')], revision = 0, first = true;
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method !== 'PUT') return json({ revision, seeds: remote });
      remote = JSON.parse(String(init.body)).seeds;
      revision++;
      if (first) { first = false; store.remove('a'); }
      return json({ revision, seeds: remote });
    }));
    await expect(syncSeeds(user, store, memory, chooseLocal)).rejects.toThrow('Local seeds changed');
    await syncSeeds(user, store, memory, chooseLocal);
    expect(store.list()).toEqual([seed('b')]);
    expect(remote).toEqual([seed('b')]);
  });

  it('recovers a committed upload whose response was lost', async () => {
    const memory = new MemoryStorage(), store = createSeedStore(memory);
    memory.setItem(KEY, JSON.stringify([seed('a')]));
    let remote: SavedSeed[] = [], revision = 0, first = true;
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method !== 'PUT') return json({ revision, seeds: remote });
      remote = JSON.parse(String(init.body)).seeds;
      revision++;
      if (first) { first = false; store.remove('a'); throw new TypeError('connection lost'); }
      return json({ revision, seeds: remote });
    }));
    await expect(syncSeeds(user, store, memory, chooseLocal)).rejects.toThrow('connection lost');
    await syncSeeds(user, store, memory, chooseLocal);
    expect(store.list()).toEqual([]);
    expect(remote).toEqual([]);
  });

  it('does not assume an uncertain upload succeeded if another cloud revision intervened', async () => {
    const memory = new MemoryStorage(), store = createSeedStore(memory);
    memory.setItem(KEY, JSON.stringify([seed('a')]));
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json({ revision: 1, seeds: [] }))
      .mockRejectedValueOnce(new TypeError('connection lost'))
      .mockResolvedValueOnce(json({ revision: 3, seeds: [seed('b')] }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(syncSeeds(user, store, memory, chooseLocal)).rejects.toThrow('connection lost');
    await expect(syncSeeds(user, store, memory, chooseLocal)).rejects.toThrow('could not be confirmed');
    expect(store.list()).toEqual([seed('a')]);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('accepts earlier cloud snapshots without tags or ratings and adds their defaults locally', async () => {
    const memory = new MemoryStorage(), store = createSeedStore(memory);
    const { tags, rating, ...legacy } = seed('a');
    const fetchMock = vi.fn().mockResolvedValueOnce(json({ revision: 1, seeds: [legacy] }));
    vi.stubGlobal('fetch', fetchMock);
    await syncSeeds(user, store, memory, chooseLocal);
    expect(store.list()).toEqual([{ ...legacy, tags, rating }]);
  });

  it('stops on malformed local data and stale cloud revisions without replacing local data', async () => {
    const memory = new MemoryStorage(), store = createSeedStore(memory);
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    memory.setItem(KEY, '{broken');
    await expect(syncSeeds(user, store, memory, chooseLocal)).rejects.toThrow('damaged');
    expect(fetchMock).not.toHaveBeenCalled();
    memory.setItem(KEY, JSON.stringify([seed('a')]));
    fetchMock.mockResolvedValueOnce(json({ revision: 2, seeds: [] })).mockResolvedValueOnce(json({}, 409));
    await expect(syncSeeds(user, store, memory, chooseLocal)).rejects.toThrow('changed during sync');
    expect(store.list()).toEqual([seed('a')]);
  });

  describe('sync polling', () => {
    it('polls visible, enabled sessions and on visibility changes, and stops when disabled', () => {
      vi.useFakeTimers();
      try {
        const page = new EventTarget() as Document;
        Object.defineProperty(page, 'visibilityState', { value: 'visible', writable: true });
        let enabled = true;
        const schedule = vi.fn();
        const stop = startSyncPolling(() => enabled, schedule, page);
        vi.advanceTimersByTime(30_000);
        expect(schedule).toHaveBeenCalledTimes(1);
        Object.defineProperty(page, 'visibilityState', { value: 'hidden' });
        vi.advanceTimersByTime(30_000);
        expect(schedule).toHaveBeenCalledTimes(1);
        Object.defineProperty(page, 'visibilityState', { value: 'visible' });
        page.dispatchEvent(new Event('visibilitychange'));
        expect(schedule).toHaveBeenCalledTimes(2);
        enabled = false;
        vi.advanceTimersByTime(30_000);
        expect(schedule).toHaveBeenCalledTimes(2);
        stop();
      } finally { vi.useRealTimers(); }
    });

    it('requires a cross-tab lock before running synchronization', async () => {
      const operation = vi.fn(async () => 'done');
      await expect(withSyncLock(undefined, operation)).rejects.toThrow('Web Locks');
      expect(operation).not.toHaveBeenCalled();
      const locks = { async request<T>(_name: string, callback: () => Promise<T>) { return callback(); } };
      const request = vi.spyOn(locks, 'request');
      await expect(withSyncLock(locks, operation)).resolves.toBe('done');
      expect(request).toHaveBeenCalledWith('mc-mapper:seed-sync', operation);
    });
  });

  it('rejects cloud records that would be silently normalized or truncated', async () => {
    const memory = new MemoryStorage(), store = createSeedStore(memory);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json({ revision: 1, seeds: [{ ...seed('a'), notes: 'x'.repeat(5001) }] })));
    await expect(syncSeeds(user, store, memory, chooseLocal)).rejects.toThrow('invalid or unsupported');
    expect(store.list()).toEqual([]);
  });

  it('does not sync or overwrite locally stored fields that normalization would discard', async () => {
    const memory = new MemoryStorage(), store = createSeedStore(memory);
    const raw = JSON.stringify([{ ...seed('a'), pins: [{ id: 'p', x: 'bad', z: 1 }] }]);
    memory.setItem(KEY, raw);
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await expect(syncSeeds(user, store, memory, chooseLocal)).rejects.toThrow('unsupported or damaged');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(memory.getItem(KEY)).toBe(raw);
  });
});
