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
  notes: '', visited: [], pins: [], routes: [], tags: [], rating: null, created_at: 1,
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

  it('does not apply an earlier recovery choice if a later conflict is cancelled', async () => {
    const memory = new MemoryStorage(), store = createSeedStore(memory);
    const initial = [seed('a'), seed('c')];
    memory.setItem('mc-mapper:sync-base:123', JSON.stringify(initial));
    memory.setItem(KEY, JSON.stringify([...initial, seed('x')]));
    let remote = [seed('a'), seed('c', 'cloud first')], revision = 1, first = true;
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method !== 'PUT') return json({ revision, seeds: remote });
      remote = JSON.parse(String(init.body)).seeds;
      revision++;
      const response = json({ revision, seeds: remote });
      if (first) {
        first = false;
        store.rename('a', 'local a');
        store.rename('c', 'local c');
        remote = remote.map((item) => item.id === 'a' ? seed('a', 'cloud later') : item);
        revision++;
      }
      return response;
    }));
    await expect(syncSeeds(user, store, memory, chooseLocal)).rejects.toThrow('Local seeds changed');
    const localBefore = memory.getItem(KEY);
    const journalBefore = memory.getItem('mc-mapper:sync-base:123');
    const cloudBefore = JSON.stringify(remote);
    const resolve = vi.fn(async ({ id }: { id: string }) => id === 'c' ? 'cloud' as const : null);
    await expect(syncSeeds(user, store, memory, resolve)).rejects.toThrow('cancelled');
    expect(resolve.mock.calls.map(([conflict]) => conflict.id)).toEqual(['c', 'a']);
    expect(memory.getItem(KEY)).toBe(localBefore);
    expect(memory.getItem('mc-mapper:sync-base:123')).toBe(journalBefore);
    expect(JSON.stringify(remote)).toBe(cloudBefore);

    await syncSeeds(user, store, memory, async ({ id }) => id === 'c' ? 'cloud' : 'local');
    expect(store.list()).toEqual([seed('a', 'local a'), seed('c', 'cloud first'), seed('x')]);
    expect(remote).toEqual(store.list());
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

  it.each(['local', 'cloud'] as const)('recovers an uncertain upload after a cloud edit, keeping %s', async (choice) => {
    const memory = new MemoryStorage(), store = createSeedStore(memory);
    memory.setItem(KEY, JSON.stringify([seed('a')]));
    let remote = [seed('b')], revision = 1, first = true;
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method !== 'PUT') return json({ revision, seeds: remote });
      const body = JSON.parse(String(init.body));
      expect(body.revision).toBe(revision);
      remote = body.seeds;
      revision++;
      if (first) {
        first = false;
        store.remove('a');
        remote = [seed('a', 'cloud edit'), seed('b'), seed('c')];
        revision++;
        throw new TypeError('connection lost');
      }
      return json({ revision, seeds: remote });
    }));
    await expect(syncSeeds(user, store, memory, chooseLocal)).rejects.toThrow('connection lost');
    const resolve = vi.fn(async () => choice);
    await syncSeeds(user, store, memory, resolve);
    expect(resolve).toHaveBeenCalledExactlyOnceWith({
      id: 'a', local: null, cloud: seed('a', 'cloud edit'), reason: 'uncertain-upload',
    });
    const expected = choice === 'local' ? [seed('b'), seed('c')] : [seed('a', 'cloud edit'), seed('b'), seed('c')];
    expect(store.list()).toEqual(expected);
    expect(remote).toEqual(expected);
    expect(JSON.parse(memory.getItem('mc-mapper:sync-base:123')!).pending).toBeNull();
  });

  it('leaves both sides intact when uncertain recovery is cancelled and can retry', async () => {
    const memory = new MemoryStorage(), store = createSeedStore(memory);
    memory.setItem(KEY, JSON.stringify([seed('a')]));
    let remote: SavedSeed[] = [], revision = 0, first = true;
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method !== 'PUT') return json({ revision, seeds: remote });
      remote = JSON.parse(String(init.body)).seeds;
      revision++;
      if (first) {
        first = false;
        remote = [seed('a', 'cloud'), seed('b')];
        revision++;
        throw new TypeError('connection lost');
      }
      return json({ revision, seeds: remote });
    }));
    await expect(syncSeeds(user, store, memory, chooseLocal)).rejects.toThrow('connection lost');
    await expect(syncSeeds(user, store, memory, async () => null)).rejects.toThrow('cancelled');
    expect(store.list()).toEqual([seed('a')]);
    expect(remote).toEqual([seed('a', 'cloud'), seed('b')]);
    await syncSeeds(user, store, memory, async () => 'cloud');
    expect(store.list()).toEqual([seed('a', 'cloud'), seed('b')]);
    expect(remote).toEqual(store.list());
  });

  it('recovers when the interrupted upload did not reach the server', async () => {
    const memory = new MemoryStorage(), store = createSeedStore(memory);
    memory.setItem(KEY, JSON.stringify([seed('a')]));
    let remote = [seed('b')], revision = 0, first = true;
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method !== 'PUT') return json({ revision, seeds: remote });
      if (first) {
        first = false;
        remote = [seed('b'), seed('c')];
        revision++;
        throw new TypeError('connection lost');
      }
      remote = JSON.parse(String(init.body)).seeds;
      revision++;
      return json({ revision, seeds: remote });
    }));
    await expect(syncSeeds(user, store, memory, chooseLocal)).rejects.toThrow('connection lost');
    const resolve = vi.fn(chooseLocal);
    await syncSeeds(user, store, memory, resolve);
    expect(resolve).toHaveBeenCalledExactlyOnceWith({ id: 'a', local: seed('a'), cloud: null, reason: 'uncertain-upload' });
    expect(store.list()).toEqual([seed('a'), seed('b'), seed('c')]);
    expect(remote).toEqual(store.list());
  });

  it('does not replace new local edits made during uncertain-upload conflict resolution', async () => {
    const memory = new MemoryStorage(), store = createSeedStore(memory);
    memory.setItem(KEY, JSON.stringify([seed('a')]));
    let remote: SavedSeed[] = [], revision = 0, first = true;
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method !== 'PUT') return json({ revision, seeds: remote });
      remote = JSON.parse(String(init.body)).seeds;
      revision++;
      if (first) {
        first = false;
        remote = [seed('a', 'cloud')];
        revision++;
        throw new TypeError('connection lost');
      }
      return json({ revision, seeds: remote });
    }));
    await expect(syncSeeds(user, store, memory, chooseLocal)).rejects.toThrow('connection lost');
    await expect(syncSeeds(user, store, memory, async () => {
      store.rename('a', 'new local edit');
      return 'cloud';
    })).rejects.toThrow('Local seeds changed');
    expect(store.list()).toEqual([seed('a', 'new local edit')]);
    expect(remote).toEqual([seed('a', 'cloud')]);
    await syncSeeds(user, store, memory, chooseLocal);
    expect(remote).toEqual([seed('a', 'new local edit')]);
  });

  it('re-prompts if the cloud changes while a recovered version is being uploaded', async () => {
    const memory = new MemoryStorage(), store = createSeedStore(memory);
    memory.setItem(KEY, JSON.stringify([seed('a')]));
    let remote: SavedSeed[] = [], revision = 0, uploads = 0;
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method !== 'PUT') return json({ revision, seeds: remote });
      uploads++;
      if (uploads === 1) {
        remote = [seed('a', 'cloud first')];
        revision += 2;
        throw new TypeError('connection lost');
      }
      if (uploads === 2) {
        remote = [seed('a', 'cloud later')];
        revision++;
        return json({ revision, seeds: remote }, 409);
      }
      remote = JSON.parse(String(init.body)).seeds;
      revision++;
      return json({ revision, seeds: remote });
    }));
    await expect(syncSeeds(user, store, memory, chooseLocal)).rejects.toThrow('connection lost');
    await expect(syncSeeds(user, store, memory, chooseLocal)).rejects.toThrow('changed during sync');
    expect(store.list()).toEqual([seed('a')]);
    const resolve = vi.fn(async () => 'cloud' as const);
    await syncSeeds(user, store, memory, resolve);
    expect(resolve).toHaveBeenCalledExactlyOnceWith({ id: 'a', local: seed('a'), cloud: seed('a', 'cloud later') });
    expect(store.list()).toEqual(remote);
  });

  it('asks about deletion during an upload even when that seed was unchanged by the upload', async () => {
    const memory = new MemoryStorage(), store = createSeedStore(memory);
    memory.setItem(KEY, JSON.stringify([seed('a'), seed('c')]));
    let remote = [seed('a')], revision = 0, first = true;
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method !== 'PUT') return json({ revision, seeds: remote });
      remote = JSON.parse(String(init.body)).seeds;
      revision++;
      if (first) {
        first = false;
        store.remove('a');
        remote = [...remote, seed('b')];
        revision++;
        throw new TypeError('connection lost');
      }
      return json({ revision, seeds: remote });
    }));
    await expect(syncSeeds(user, store, memory, chooseLocal)).rejects.toThrow('connection lost');
    const resolve = vi.fn(chooseLocal);
    await syncSeeds(user, store, memory, resolve);
    expect(resolve).toHaveBeenCalledWith({ id: 'a', local: null, cloud: seed('a'), reason: 'uncertain-upload' });
    expect(store.list()).toEqual([seed('b'), seed('c')]);
    expect(remote).toEqual(store.list());
  });

  it('accepts earlier cloud snapshots without tags or ratings and adds their defaults locally', async () => {
    const memory = new MemoryStorage(), store = createSeedStore(memory);
    const { tags, rating, ...legacy } = seed('a');
    const fetchMock = vi.fn().mockResolvedValueOnce(json({ revision: 1, seeds: [legacy] }));
    vi.stubGlobal('fetch', fetchMock);
    await syncSeeds(user, store, memory, chooseLocal);
    expect(store.list()).toEqual([{ ...legacy, tags, rating }]);
  });

  it('recovers legacy local, cloud, and pending snapshots without routes or pin colors', async () => {
    const memory = new MemoryStorage(), store = createSeedStore(memory);
    const { routes, ...withoutRoutes } = seed('a');
    const pin = { id: 'p', name: 'Pin', x: 1, z: 2, dimension: 'overworld', created_at: 1 };
    const legacy = { ...withoutRoutes, pins: [pin] };
    memory.setItem(KEY, JSON.stringify([legacy]));
    memory.setItem('mc-mapper:sync-base:123', JSON.stringify({
      base: [legacy], pending: { revision: 1, local: [legacy], remote: [legacy], target: [legacy], acknowledged: true },
    }));
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json({ revision: 2, seeds: [legacy] })));
    await syncSeeds(user, store, memory, chooseLocal);
    expect(store.list()).toEqual([{ ...legacy, pins: [{ ...pin, color: '#ff5c8a' }], routes }]);
    expect(JSON.parse(memory.getItem('mc-mapper:sync-base:123')!).pending).toBeNull();
  });

  for (const [legacyVersion, currentVersion] of [
    ['1.21 (Winter Drop)', '1.21.4'],
    ['1.20 (approx.)', '1.20'],
  ]) {
    it.each(['local', 'cloud', 'journal'])('syncs legacy %s snapshots with version ' + legacyVersion, async (source) => {
      const memory = new MemoryStorage(), store = createSeedStore(memory);
      const legacy = { ...seed('a'), version: legacyVersion };
      let remote = source === 'local' ? [] : [legacy];
      let revision = 1;
      if (source !== 'cloud') memory.setItem(KEY, JSON.stringify([legacy]));
      if (source === 'journal') memory.setItem('mc-mapper:sync-base:123', JSON.stringify({
        base: [legacy], pending: { revision: 0, local: [legacy], remote: [legacy], target: [legacy], acknowledged: true },
      }));
      vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
        if (init?.method === 'PUT') {
          remote = JSON.parse(String(init.body)).seeds;
          revision++;
        }
        return json({ revision, seeds: remote });
      }));
      const resolve = vi.fn(chooseLocal);
      await syncSeeds(user, store, memory, resolve);
      expect(store.list()).toEqual([{ ...legacy, version: currentVersion }]);
      expect(resolve).not.toHaveBeenCalled();
      expect(JSON.parse(memory.getItem('mc-mapper:sync-base:123')!).pending).toBeNull();
    });
  }

  it('rejects a version that would be truncated even if its prefix is valid', async () => {
    const memory = new MemoryStorage(), store = createSeedStore(memory);
    const raw = JSON.stringify([{ ...seed('a'), version: '1.20'.padEnd(41, 'x') }]);
    memory.setItem(KEY, raw);
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await expect(syncSeeds(user, store, memory, chooseLocal)).rejects.toThrow('unsupported or damaged');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(memory.getItem(KEY)).toBe(raw);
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

  it('rejects invalid pin colors and unknown pin data instead of discarding them', async () => {
    const memory = new MemoryStorage(), store = createSeedStore(memory);
    const pin = { id: 'p', name: 'Pin', x: 1, z: 2, dimension: 'overworld', created_at: 1 };
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json({ revision: 1, seeds: [{ ...seed('a'), pins: [{ ...pin, color: 'invalid' }] }] }))
      .mockResolvedValueOnce(json({ revision: 1, seeds: [{ ...seed('a'), pins: [{ ...pin, future: true }] }] }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(syncSeeds(user, store, memory, chooseLocal)).rejects.toThrow('invalid or unsupported');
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
