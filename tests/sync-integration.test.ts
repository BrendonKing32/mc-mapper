import { afterEach, expect, it, vi } from 'vitest';
import worker from '../worker/index';
import { createSeedStore, KEY, type SavedSeed } from '../src/storage';
import { syncSeeds } from '../src/sync';
import { createNotesDraft } from '../src/notes-draft';

class MemoryStorage implements Storage {
  private data = new Map<string, string>();
  get length() { return this.data.size; }
  clear() { this.data.clear(); }
  getItem(key: string) { return this.data.get(key) ?? null; }
  key(index: number) { return [...this.data.keys()][index] ?? null; }
  removeItem(key: string) { this.data.delete(key); }
  setItem(key: string, value: string) { this.data.set(key, value); }
}

afterEach(() => vi.unstubAllGlobals());

it('syncs two devices through the Worker, including conflicts and deletions', async () => {
  let document: { revision: number; seeds_json: string } | null = null;
  const env = {
    ASSETS: { fetch: async () => new Response('asset') },
    DB: {
      prepare(query: string) {
        return {
          bind(...args: unknown[]) {
            return {
              async first<T>(): Promise<T | null> {
                if (query.includes('FROM sessions')) return { user_id: '123', login: 'player' } as T;
                if (query.startsWith('SELECT revision')) return document as T | null;
                if (query.startsWith('INSERT INTO seed_documents')) {
                  const [, serialized, revision] = args;
                  if ((document?.revision ?? 0) !== revision) return null;
                  document = { revision: Number(revision) + 1, seeds_json: String(serialized) };
                  return document as T;
                }
                throw new Error(`Unexpected query: ${query}`);
              },
              async run() { throw new Error(`Unexpected query: ${query}`); },
              bind() { throw new Error('Unexpected bind'); },
            };
          },
          async first<T>(): Promise<T | null> { throw new Error('Unbound query'); },
          async run() { throw new Error('Unbound query'); },
        };
      },
    },
  };
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    headers.set('Cookie', `__Host-mc_session=${'a'.repeat(64)}`);
    if (init?.method === 'PUT') headers.set('Origin', 'https://mapper.example');
    return worker.fetch(new Request(`https://mapper.example${input}`, { ...init, headers }), env);
  });

  const user = { id: '123', login: 'player' };
  const a = new MemoryStorage(), b = new MemoryStorage();
  const storeA = createSeedStore(a), storeB = createSeedStore(b);
  const seed: SavedSeed = { id: 'seed', name: 'Home', seed: '1', edition: 'java', version: '1.20',
    dimension: 'overworld', notes: '', visited: [],
    pins: [{ id: 'pin', name: 'Home', x: 5, z: 8, dimension: 'overworld', color: '#55b9ff', created_at: 2 }],
    routes: [{ id: 'route', name: 'Path', dimension: 'overworld', pinIds: ['pin'], created_at: 3 }],
    tags: [], rating: null, created_at: 1 };
  a.setItem(KEY, JSON.stringify([seed]));
  const chooseLocal = async () => 'local' as const;
  await syncSeeds(user, storeA, a, chooseLocal);
  await syncSeeds(user, storeB, b, chooseLocal);
  expect(storeB.list()).toEqual([seed]);

  storeA.setNotes(seed.id, 'device A');
  storeB.setNotes(seed.id, 'device B');
  await syncSeeds(user, storeA, a, chooseLocal);
  const chooseCloud = vi.fn(async () => 'cloud' as const);
  await syncSeeds(user, storeB, b, chooseCloud);
  expect(chooseCloud).toHaveBeenCalledOnce();
  expect(storeB.list()[0].notes).toBe('device A');

  storeA.remove(seed.id);
  await syncSeeds(user, storeA, a, chooseLocal);
  await syncSeeds(user, storeB, b, chooseLocal);
  expect(storeB.list()).toEqual([]);
});

it('preserves a draft typed during a cloud pull instead of replacing it', async () => {
  const memory = new MemoryStorage(), store = createSeedStore(memory);
  const seed: SavedSeed = { id: 'seed', name: 'Home', seed: '1', edition: 'java', version: '1.20',
    dimension: 'overworld', notes: 'old', visited: [], pins: [], routes: [], tags: [], rating: null, created_at: 1 };
  memory.setItem(KEY, JSON.stringify([seed]));
  memory.setItem('mc-mapper:sync-base:123', JSON.stringify([seed]));
  const draft = createNotesDraft();
  let input = draft.refresh(seed.id, seed.notes, '');
  const flush = () => {
    if (draft.isDirty(input)) { store.setNotes(seed.id, input); draft.saved(input); }
  };
  vi.stubGlobal('fetch', vi.fn(async () => {
    input = 'typing during pull';
    return Response.json({ revision: 1, seeds: [{ ...seed, notes: 'remote edit' }] });
  }));
  await expect(syncSeeds({ id: '123', login: 'player' }, store, memory, async () => 'cloud', flush))
    .rejects.toThrow('Local seeds changed');
  expect(store.list()[0].notes).toBe('typing during pull');
  expect(input).toBe('typing during pull');
});
