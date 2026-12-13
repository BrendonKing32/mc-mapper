import { canonicalJson, normalize, type SavedSeed, type SeedStore } from './storage';

export class SyncError extends Error {
  constructor(message: string, readonly reason?: 'session' | 'account') { super(message); }
}
export type SyncUser = { id: string; login: string };
export type Conflict = { id: string; local: SavedSeed | null; cloud: SavedSeed | null };
type Snapshot = { revision: number; seeds: SavedSeed[] };

const same = (a: SavedSeed | null, b: SavedSeed | null) => JSON.stringify(a) === JSON.stringify(b);

function seedsFrom(value: unknown): SavedSeed[] {
  if (!Array.isArray(value)) throw new SyncError('The cloud returned invalid seed data. Sync stopped.');
  const ids = new Set<string>();
  return value.map((item) => {
    const seed = normalize(item);
    if (!seed || ids.has(seed.id) || canonicalJson(seed) !== canonicalJson(item)) {
      throw new SyncError('The cloud returned invalid or unsupported seed data. Sync stopped.');
    }
    ids.add(seed.id);
    return seed;
  });
}

/** Reconcile individual seeds against the last successful sync, including deletions. */
export async function mergeSeeds(
  base: SavedSeed[] | null, local: SavedSeed[], cloud: SavedSeed[],
  resolve: (conflict: Conflict) => Promise<'local' | 'cloud' | null>,
): Promise<SavedSeed[]> {
  const before = new Map((base ?? []).map((s) => [s.id, s]));
  const here = new Map(local.map((s) => [s.id, s]));
  const there = new Map(cloud.map((s) => [s.id, s]));
  const ids = new Set([...before.keys(), ...here.keys(), ...there.keys()]);
  const result: SavedSeed[] = [];
  for (const id of ids) {
    const b = before.get(id) ?? null, l = here.get(id) ?? null, r = there.get(id) ?? null;
    let selected: SavedSeed | null;
    if (same(l, r)) selected = l;
    else if (!b && !l) selected = r;
    else if (!b && !r) selected = l;
    else if (b && same(l, b)) selected = r;
    else if (b && same(r, b)) selected = l;
    else {
      const choice = await resolve({ id, local: l, cloud: r });
      if (!choice) throw new SyncError('Sync cancelled. No changes were applied.');
      selected = choice === 'local' ? l : r;
    }
    if (selected) result.push(selected);
  }
  return result.sort((a, b) => b.created_at - a.created_at || a.id.localeCompare(b.id));
}

async function responseJson(response: Response): Promise<unknown> {
  if (response.status === 401) throw new SyncError('Your session expired. Sign in again to sync.', 'session');
  if (response.status === 409) {
    let body: unknown;
    try { body = await response.json(); } catch { throw new SyncError('Cloud data changed during sync. Please sync again.'); }
    if (body && typeof body === 'object' && 'error' in body && body.error === 'Signed-in user changed.') {
      throw new SyncError('The signed-in account changed in another tab. Reload before syncing.', 'account');
    }
    throw new SyncError('Cloud data changed during sync. Please sync again.');
  }
  if (!response.ok) throw new SyncError(`Cloud sync failed (HTTP ${response.status}).`);
  try { return await response.json(); } catch { throw new SyncError('The cloud returned an invalid response.'); }
}

export async function getSyncUser(): Promise<SyncUser | null> {
  const body = await responseJson(await fetch('/api/session', { cache: 'no-store' }));
  if (!body || typeof body !== 'object' || !('user' in body)) throw new SyncError('Invalid account response.');
  const user = body.user;
  if (user === null) return null;
  if (!user || typeof user !== 'object' || !('id' in user) || !('login' in user)
    || typeof user.id !== 'string' || typeof user.login !== 'string' || !user.id || !user.login) {
    throw new SyncError('Invalid account response.');
  }
  return { id: user.id, login: user.login };
}

export async function signOut(user: SyncUser): Promise<void> {
  await responseJson(await fetch('/api/logout', { method: 'POST', headers: { 'X-Sync-User': user.id } }));
}

function parseSnapshot(value: unknown): Snapshot {
  if (!value || typeof value !== 'object' || !('revision' in value) || !('seeds' in value)
    || !Number.isSafeInteger(value.revision) || (value.revision as number) < 0) {
    throw new SyncError('The cloud returned an invalid revision. Sync stopped.');
  }
  return { revision: value.revision as number, seeds: seedsFrom(value.seeds) };
}

/** Sync never overwrites local edits made while a network request or conflict dialog is open. */
export async function syncSeeds(
  user: SyncUser, store: SeedStore, storage: Storage,
  resolve: (conflict: Conflict) => Promise<'local' | 'cloud' | null>,
  flushLocal: () => void = () => {},
): Promise<void> {
  const key = `mc-mapper:sync-base:${user.id}`;
  let base: SavedSeed[] | null = null;
  try {
    const raw = storage.getItem(key);
    if (raw !== null) base = seedsFrom(JSON.parse(raw));
  } catch {
    throw new SyncError('Could not read the previous sync state. Sync stopped.');
  }
  flushLocal();
  const local = store.syncSnapshot();
  const headers = { 'X-Sync-User': user.id };
  const remote = parseSnapshot(await responseJson(await fetch('/api/seeds', { cache: 'no-store', headers })));
  const merged = await mergeSeeds(base, local, remote.seeds, resolve);
  flushLocal();
  if (JSON.stringify(store.syncSnapshot()) !== JSON.stringify(local)) {
    throw new SyncError('Local seeds changed during sync. Please sync again.');
  }
  if (JSON.stringify(merged) !== JSON.stringify(remote.seeds)) {
    const updated = parseSnapshot(await responseJson(await fetch('/api/seeds', {
      method: 'PUT', headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ revision: remote.revision, seeds: merged }),
    })));
    if (JSON.stringify(updated.seeds) !== JSON.stringify(merged)) {
      throw new SyncError('The cloud returned unexpected data after sync. Local seeds were not changed.');
    }
  }
  flushLocal();
  if (JSON.stringify(store.syncSnapshot()) !== JSON.stringify(local)) {
    throw new SyncError('Local seeds changed during sync. Please sync again.');
  }
  store.replaceForSync(merged);
  try { storage.setItem(key, JSON.stringify(merged)); } catch {
    throw new SyncError('Seeds were synced, but the sync state could not be saved. Free browser storage and sync again.');
  }
}
