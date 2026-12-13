import { canonicalJson, normalize, type SavedSeed, type SeedStore } from './storage';

export class SyncError extends Error {
  constructor(message: string, readonly reason?: 'session' | 'account' | 'cancelled') { super(message); }
}
export type SyncUser = { id: string; login: string };
export type Conflict = {
  id: string; local: SavedSeed | null; cloud: SavedSeed | null;
  reason?: 'uncertain-upload';
};
type Snapshot = { revision: number; seeds: SavedSeed[] };

const same = (a: SavedSeed | null, b: SavedSeed | null) => JSON.stringify(a) === JSON.stringify(b);

function seedsFrom(value: unknown): SavedSeed[] {
  if (!Array.isArray(value)) throw new SyncError('The cloud returned invalid seed data. Sync stopped.');
  const ids = new Set<string>();
  return value.map((item) => {
    const seed = normalize(item);
    if (!seed || ids.has(seed.id) || !item || typeof item !== 'object'
      || Object.entries(item).some(([key, value]) =>
        !(key in seed) || canonicalJson(value) !== canonicalJson(seed[key as keyof SavedSeed]))
      || Object.keys(seed).some((key) => !(key in item) && key !== 'tags' && key !== 'rating')) {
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
      if (!choice) throw new SyncError('Sync cancelled. Select Sync now to resume.', 'cancelled');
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

export function startSyncPolling(enabled: () => boolean, schedule: () => void, page: Document = document): () => void {
  const poll = () => { if (page.visibilityState === 'visible' && enabled()) schedule(); };
  const timer = setInterval(poll, 30_000);
  page.addEventListener('visibilitychange', poll);
  return () => { clearInterval(timer); page.removeEventListener('visibilitychange', poll); };
}

type SyncLocks = { request<T>(name: string, callback: () => Promise<T>): Promise<T> };
export async function withSyncLock<T>(locks: SyncLocks | undefined, operation: () => Promise<T>): Promise<T> {
  if (!locks) throw new SyncError('Cloud sync requires browser support for Web Locks. Local seeds are unchanged.');
  return locks.request('mc-mapper:seed-sync', operation);
}

function parseSnapshot(value: unknown): Snapshot {
  if (!value || typeof value !== 'object' || !('revision' in value) || !('seeds' in value)
    || !Number.isSafeInteger(value.revision) || (value.revision as number) < 0) {
    throw new SyncError('The cloud returned an invalid revision. Sync stopped.');
  }
  return { revision: value.revision as number, seeds: seedsFrom(value.seeds) };
}

type PendingUpload = { revision: number; local: SavedSeed[]; remote: SavedSeed[]; target: SavedSeed[]; acknowledged: boolean };
type SyncState = { base: SavedSeed[] | null; pending: PendingUpload | null };

async function recoverUncertainUpload(
  pending: PendingUpload, local: SavedSeed[], cloud: SavedSeed[],
  resolve: (conflict: Conflict) => Promise<'local' | 'cloud' | null>,
): Promise<SavedSeed[]> {
  const beforeLocal = new Map(pending.local.map((seed) => [seed.id, seed]));
  const beforeCloud = new Map(pending.remote.map((seed) => [seed.id, seed]));
  const attempted = new Map(pending.target.map((seed) => [seed.id, seed]));
  const here = new Map(local.map((seed) => [seed.id, seed]));
  const there = new Map(cloud.map((seed) => [seed.id, seed]));
  const ids = new Set([...beforeLocal.keys(), ...beforeCloud.keys(), ...attempted.keys(), ...here.keys(), ...there.keys()]);
  const result: SavedSeed[] = [];
  for (const id of ids) {
    const oldLocal = beforeLocal.get(id) ?? null, oldCloud = beforeCloud.get(id) ?? null;
    const target = attempted.get(id) ?? null, currentLocal = here.get(id) ?? null, currentCloud = there.get(id) ?? null;
    let selected: SavedSeed | null;
    if (same(currentLocal, currentCloud)) selected = currentLocal;
    else if (!oldLocal && !currentLocal && same(oldCloud, target)) selected = currentCloud;
    else if (!oldLocal && !oldCloud && !target && !currentCloud) selected = currentLocal;
    else {
      const choice = await resolve({ id, local: currentLocal, cloud: currentCloud, reason: 'uncertain-upload' });
      if (!choice) throw new SyncError('Sync cancelled. Select Sync now to resume.', 'cancelled');
      selected = choice === 'local' ? currentLocal : currentCloud;
    }
    if (selected) result.push(selected);
  }
  return result.sort((a, b) => b.created_at - a.created_at || a.id.localeCompare(b.id));
}

function readSyncState(storage: Storage, key: string): SyncState {
  try {
    const raw = storage.getItem(key);
    if (raw === null) return { base: null, pending: null };
    const value: unknown = JSON.parse(raw);
    if (Array.isArray(value)) return { base: seedsFrom(value), pending: null };
    if (!value || typeof value !== 'object' || !('base' in value) || !('pending' in value)) throw new Error();
    const base = value.base === null ? null : seedsFrom(value.base);
    if (value.pending === null) return { base, pending: null };
    const p = value.pending;
    if (!p || typeof p !== 'object' || !('revision' in p) || !Number.isSafeInteger(p.revision)
      || (p.revision as number) < 0 || !('local' in p) || !('remote' in p) || !('target' in p)
      || !('acknowledged' in p) || typeof p.acknowledged !== 'boolean') throw new Error();
    return { base, pending: { revision: p.revision as number, local: seedsFrom(p.local), remote: seedsFrom(p.remote),
      target: seedsFrom(p.target), acknowledged: p.acknowledged } };
  } catch {
    throw new SyncError('Could not read the previous sync state. Sync stopped.');
  }
}

/** Sync never overwrites local edits made while a network request or conflict dialog is open. */
export async function syncSeeds(
  user: SyncUser, store: SeedStore, storage: Storage,
  resolve: (conflict: Conflict) => Promise<'local' | 'cloud' | null>,
  flushLocal: () => void = () => {},
): Promise<void> {
  const key = `mc-mapper:sync-base:${user.id}`;
  const state = readSyncState(storage, key);
  const saveState = () => {
    try { storage.setItem(key, JSON.stringify(state)); } catch {
      throw new SyncError('Could not save sync state. Free browser storage and sync again.');
    }
  };
  flushLocal();
  let local = store.syncSnapshot();
  const headers = { 'X-Sync-User': user.id };
  const remote = parseSnapshot(await responseJson(await fetch('/api/seeds', { cache: 'no-store', headers })));
  if (state.pending) {
    const pending = state.pending;
    const confirmed = pending.acknowledged || (remote.revision === pending.revision + 1
      && canonicalJson(remote.seeds) === canonicalJson(pending.target));
    if (confirmed) {
      const reconciled = await mergeSeeds(pending.local, local, pending.target, resolve);
      flushLocal();
      if (canonicalJson(store.syncSnapshot()) !== canonicalJson(local)) {
        throw new SyncError('Local seeds changed during sync. Please sync again.');
      }
      store.replaceForSync(reconciled);
      state.base = pending.target;
      state.pending = null;
      saveState();
      local = reconciled;
    } else if (remote.revision === pending.revision && canonicalJson(remote.seeds) === canonicalJson(pending.remote)) {
      state.pending = null;
      saveState();
    } else {
      const reconciled = await recoverUncertainUpload(pending, local, remote.seeds, resolve);
      flushLocal();
      if (canonicalJson(store.syncSnapshot()) !== canonicalJson(local)) {
        throw new SyncError('Local seeds changed during sync. Please sync again.');
      }
      store.replaceForSync(reconciled);
      state.base = remote.seeds;
      state.pending = null;
      saveState();
      local = reconciled;
    }
  }
  const merged = await mergeSeeds(state.base, local, remote.seeds, resolve);
  flushLocal();
  if (canonicalJson(store.syncSnapshot()) !== canonicalJson(local)) {
    throw new SyncError('Local seeds changed during sync. Please sync again.');
  }
  if (JSON.stringify(merged) !== JSON.stringify(remote.seeds)) {
    state.pending = { revision: remote.revision, local, remote: remote.seeds, target: merged, acknowledged: false };
    saveState();
    const response = await fetch('/api/seeds', {
      method: 'PUT', headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ revision: remote.revision, seeds: merged }),
    });
    if (response.status >= 400 && response.status < 500) {
      state.pending = null;
      saveState();
    }
    const updated = parseSnapshot(await responseJson(response));
    if (canonicalJson(updated.seeds) !== canonicalJson(merged) || updated.revision !== remote.revision + 1) {
      throw new SyncError('The cloud returned unexpected data after sync. Local seeds were not changed.');
    }
    state.pending!.acknowledged = true;
    saveState();
  }
  flushLocal();
  if (canonicalJson(store.syncSnapshot()) !== canonicalJson(local)) {
    throw new SyncError('Local seeds changed during sync. Please sync again.');
  }
  store.replaceForSync(merged);
  state.base = merged;
  state.pending = null;
  saveState();
}
