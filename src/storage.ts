import { currentVersionLabel, type Edition } from './data/versions';

export type Dimension = 'overworld' | 'nether' | 'end';
/** A spot the user marked on the map, in one dimension of a saved seed. */
export const PIN_COLORS = ['#ff5c8a', '#ffb84d', '#f4e04d', '#4cc38a', '#55b9ff', '#bd8cff'] as const;
export type PinColor = typeof PIN_COLORS[number];
export type Pin = { id: string; name: string; x: number; z: number; dimension: Dimension; color: PinColor; created_at: number };
export type Route = { id: string; name: string; dimension: Dimension; pinIds: string[]; created_at: number };
export type SavedSeed = {
  id: string; name: string; seed: string; edition: Edition; version: string; dimension: Dimension; notes: string;
  /** Structures marked as visited, as `structureKey()` strings. */
  visited: string[];
  pins: Pin[];
  routes: Route[];
  tags: string[];
  rating: number | null;
  created_at: number;
};
export type NewSeed = Omit<SavedSeed, 'id' | 'created_at' | 'visited' | 'pins' | 'routes' | 'tags' | 'rating'> & {
  visited?: string[]; pins?: Pin[]; routes?: Route[]; tags?: string[]; rating?: number | null;
};

export const MAX_NOTES = 5000;
export const MAX_VISITED = 5000;
export const MAX_PINS = 1000;
export const MAX_PIN_NAME = 60;
export const MAX_ROUTES = 100;
export const MAX_TAGS = 20;
export const MAX_TAG_LENGTH = 30;
/** Minecraft's world border; pins outside it are dropped. */
const WORLD_LIMIT = 30_000_000;
/** Identifies a structure within a seed: cubiomes type plus block position (types are unique per dimension). */
export const structureKey = (type: number, x: number, z: number) => `${type}:${x}:${z}`;
const KEY_RE = /^\d+:-?\d+:-?\d+$/;

export const KEY = 'mc-mapper:seeds:v1';
/** Key used when seeds were mirrored from the old D1 API; migrated on first read. */
export const LEGACY_KEY = 'mc-mapper:seeds';

export class StorageError extends Error {}

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '');
const dimension = (v: unknown): Dimension => (v === 'nether' || v === 'end' ? v : 'overworld');
const coord = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) && Math.abs(v) <= WORLD_LIMIT ? v : null);
const pinName = (v: unknown) => str(v, 200).trim().slice(0, MAX_PIN_NAME);
function normalizeTags(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  const seen = new Set<string>();
  return v.filter((tag): tag is string => typeof tag === 'string')
    .map((tag) => tag.trim().slice(0, MAX_TAG_LENGTH))
    .filter((tag) => !!tag && !seen.has(tag.toLowerCase()) && !!seen.add(tag.toLowerCase()))
    .slice(0, MAX_TAGS);
}
const normalizeRating = (v: unknown): number | null =>
  typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 5 ? v : null;

export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const object = value as Record<string, unknown>;
    return `{${Object.keys(object).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(object[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export function matchesSeedFields(item: object, seed: SavedSeed): boolean {
  return Object.entries(item).every(([key, value]) => {
    if (!(key in seed)) return false;
    if (key === 'version') {
      return typeof value === 'string' && value.length <= 40 && currentVersionLabel(value) === seed.version;
    }
    if (key !== 'pins') return canonicalJson(value) === canonicalJson(seed[key as keyof SavedSeed]);
    return Array.isArray(value) && value.length === seed.pins.length && value.every((pin, index) => {
      if (!pin || typeof pin !== 'object' || Array.isArray(pin)) return false;
      const withColor = 'color' in pin ? pin : { ...pin, color: seed.pins[index].color };
      return canonicalJson(withColor) === canonicalJson(seed.pins[index]);
    });
  });
}

function normalizePin(v: unknown): Pin | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  const x = coord(o.x), z = coord(o.z);
  if (x === null || z === null || typeof o.id !== 'string' || !o.id) return null;
  return {
    id: o.id.slice(0, 100),
    name: pinName(o.name) || 'Pin',
    x, z,
    dimension: dimension(o.dimension),
    color: PIN_COLORS.find((color) => color === o.color) ?? PIN_COLORS[0],
    created_at: typeof o.created_at === 'number' && Number.isFinite(o.created_at) ? o.created_at : Date.now(),
  };
}

/** Returns a cleaned record, or null if the entry is not a usable saved seed. */
export function normalize(v: unknown): SavedSeed | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  const seed = str(o.seed, 100).trim();
  const version = currentVersionLabel(str(o.version, 40));
  if (!seed || !version || typeof o.id !== 'string' || !o.id) return null;
  const seen = new Set<string>(); // pin ids
  const pins = Array.isArray(o.pins)
    ? o.pins.map(normalizePin).filter((p): p is Pin => !!p && !seen.has(p.id) && !!seen.add(p.id)).slice(0, MAX_PINS)
    : [];
  const routeIds = new Set<string>();
  const routes: Route[] = [];
  if (Array.isArray(o.routes)) for (const value of o.routes) {
    if (!value || typeof value !== 'object') continue;
    const r = value as Record<string, unknown>;
    if (typeof r.id !== 'string' || !r.id) continue;
    const id = r.id.slice(0, 100);
    if (routeIds.has(id)) continue;
    routeIds.add(id);
    const dim = dimension(r.dimension);
    const valid = new Set(pins.filter((p) => p.dimension === dim).map((p) => p.id));
    const pinIds = Array.isArray(r.pinIds)
      ? [...new Set(r.pinIds.filter((pinId): pinId is string => typeof pinId === 'string' && valid.has(pinId)))].slice(0, MAX_PINS)
      : [];
    routes.push({ id, name: pinName(r.name) || 'Route', dimension: dim, pinIds,
      created_at: typeof r.created_at === 'number' && Number.isFinite(r.created_at) ? r.created_at : Date.now() });
    if (routes.length >= MAX_ROUTES) break;
  }
  return {
    id: o.id,
    name: str(o.name, 100).trim() || seed,
    seed,
    edition: o.edition === 'bedrock' ? 'bedrock' : 'java',
    version,
    dimension: dimension(o.dimension),
    notes: str(o.notes, MAX_NOTES),
    visited: Array.isArray(o.visited)
      ? [...new Set(o.visited.filter((k): k is string => typeof k === 'string' && KEY_RE.test(k)))].slice(0, MAX_VISITED)
      : [],
    pins,
    routes,
    tags: normalizeTags(o.tags),
    rating: normalizeRating(o.rating),
    created_at: typeof o.created_at === 'number' && Number.isFinite(o.created_at) ? o.created_at : Date.now(),
  };
}

const parseList = (raw: string | null): SavedSeed[] => {
  if (!raw) return [];
  try {
    const data = JSON.parse(raw);
    return Array.isArray(data) ? data.map(normalize).filter((s): s is SavedSeed => !!s) : [];
  } catch {
    return [];
  }
};

function defaultStorage(): Storage | null {
  try { return globalThis.localStorage ?? null; } catch { return null; } // access throws when site data is blocked
}

/** Saved seeds kept in this browser only. Write failures throw a StorageError so the UI can report them. */
export function createSeedStore(storage: Storage | null = defaultStorage()) {
  const read = (key: string): string | null => {
    try { return storage?.getItem(key) ?? null; } catch { return null; }
  };
  const write = (list: SavedSeed[]) => {
    if (!storage) throw new StorageError('Browser storage is not available, so seeds cannot be saved.');
    try {
      storage.setItem(KEY, JSON.stringify(list));
    } catch (e) {
      const full = e instanceof DOMException && (e.name === 'QuotaExceededError' || e.code === 22);
      throw new StorageError(full
        ? 'Browser storage is full; delete some saved seeds and try again.'
        : 'Could not save to browser storage (it may be disabled or in private mode).');
    }
  };

  function list(): SavedSeed[] {
    const current = read(KEY);
    if (current !== null) return parseList(current);
    const legacy = parseList(read(LEGACY_KEY));
    if (legacy.length) {
      try { write(legacy); storage?.removeItem(LEGACY_KEY); } catch { /* keep legacy key; retry next time */ }
    }
    return legacy;
  }

  return {
    list,
    /** Refuse to sync unreadable or damaged storage as an empty collection. */
    syncSnapshot(): SavedSeed[] {
      if (!storage) throw new StorageError('Browser storage is not available, so seeds cannot be synced.');
      list(); // migrate the legacy key before reading it
      let raw: string | null;
      try { raw = storage.getItem(KEY); } catch { throw new StorageError('Could not read browser storage for sync.'); }
      if (raw === null) {
        try {
          if (storage.getItem(LEGACY_KEY) !== null) throw new StorageError('Could not migrate browser storage for sync.');
        } catch { throw new StorageError('Could not read or migrate browser storage for sync.'); }
        return [];
      }
      let data: unknown;
      try { data = JSON.parse(raw); } catch { throw new StorageError('Saved seeds are damaged; sync was stopped.'); }
      if (!Array.isArray(data)) throw new StorageError('Saved seeds are damaged; sync was stopped.');
      const ids = new Set<string>();
      return data.map((item) => {
        const seed = normalize(item);
        if (!seed || ids.has(seed.id) || !item || typeof item !== 'object' ||
          !('created_at' in item) || !matchesSeedFields(item, seed)) {
          throw new StorageError('Saved seeds contain unsupported or damaged data; sync was stopped to avoid data loss.');
        }
        ids.add(seed.id);
        return seed;
      });
    },
    replaceForSync(list: SavedSeed[]) {
      write(list);
    },
    add(s: NewSeed): SavedSeed {
      const n = normalize({ ...s, id: crypto.randomUUID(), created_at: Date.now() });
      if (!n) throw new StorageError('A seed and version are required.');
      write([n, ...list()]);
      return n;
    },
    rename(id: string, name: string) {
      write(list().map((s) => (s.id === id ? { ...s, name: name.trim().slice(0, 100) || s.name } : s)));
    },
    setNotes(id: string, notes: string) {
      write(list().map((s) => (s.id === id ? { ...s, notes: notes.slice(0, MAX_NOTES) } : s)));
    },
    setTags(id: string, tags: string[]) {
      if (tags.some((tag) => tag.trim().length > MAX_TAG_LENGTH) ||
          new Set(tags.map((tag) => tag.trim().toLowerCase()).filter(Boolean)).size > MAX_TAGS) {
        throw new StorageError(`Use at most ${MAX_TAGS} tags, each at most ${MAX_TAG_LENGTH} characters.`);
      }
      write(list().map((s) => (s.id === id ? { ...s, tags: normalizeTags(tags) } : s)));
    },
    setRating(id: string, rating: number | null) {
      if (rating !== null && normalizeRating(rating) === null) throw new StorageError('Choose a rating from 1 to 5, or clear it.');
      write(list().map((s) => (s.id === id ? { ...s, rating } : s)));
    },
    setVisited(id: string, key: string, visited: boolean) {
      write(list().map((s) => {
        if (s.id !== id) return s;
        const rest = s.visited.filter((k) => k !== key);
        if (visited && rest.length >= MAX_VISITED) throw new StorageError(`You can mark at most ${MAX_VISITED} structures as visited per seed.`);
        return { ...s, visited: visited ? [...rest, key] : rest };
      }));
    },
    addPin(id: string, p: { name: string; x: number; z: number; dimension: Dimension }): Pin {
      const pin = normalizePin({ ...p, id: crypto.randomUUID(), created_at: Date.now() });
      if (!pin) throw new StorageError('Pins must be within the world border.');
      write(list().map((s) => {
        if (s.id !== id) return s;
        if (s.pins.length >= MAX_PINS) throw new StorageError(`You can have at most ${MAX_PINS} pins per seed.`);
        return { ...s, pins: [...s.pins, pin] };
      }));
      return pin;
    },
    renamePin(id: string, pinId: string, name: string) {
      write(list().map((s) => (s.id !== id ? s : { ...s, pins: s.pins.map((p) => (p.id === pinId ? { ...p, name: pinName(name) || p.name } : p)) })));
    },
    setPinColor(id: string, pinId: string, color: PinColor) {
      if (!PIN_COLORS.includes(color)) throw new StorageError('Choose a valid pin color.');
      write(list().map((s) => (s.id !== id ? s : { ...s, pins: s.pins.map((p) => p.id === pinId ? { ...p, color } : p) })));
    },
    removePin(id: string, pinId: string) {
      write(list().map((s) => (s.id !== id ? s : { ...s, pins: s.pins.filter((p) => p.id !== pinId),
        routes: s.routes.map((r) => ({ ...r, pinIds: r.pinIds.filter((p) => p !== pinId) })) })));
    },
    addRoute(id: string, name: string, dim: Dimension): Route {
      const route: Route = { id: crypto.randomUUID(), name: pinName(name) || 'Route', dimension: dim, pinIds: [], created_at: Date.now() };
      write(list().map((s) => {
        if (s.id !== id) return s;
        if (s.routes.length >= MAX_ROUTES) throw new StorageError(`You can have at most ${MAX_ROUTES} routes per seed.`);
        return { ...s, routes: [...s.routes, route] };
      }));
      return route;
    },
    removeRoute(id: string, routeId: string) {
      write(list().map((s) => s.id !== id ? s : { ...s, routes: s.routes.filter((r) => r.id !== routeId) }));
    },
    setRoutePins(id: string, routeId: string, pinIds: string[]) {
      write(list().map((s) => {
        if (s.id !== id) return s;
        const route = s.routes.find((r) => r.id === routeId);
        if (!route) throw new StorageError('Route not found.');
        const valid = new Set(s.pins.filter((p) => p.dimension === route.dimension).map((p) => p.id));
        if (pinIds.length > MAX_PINS || new Set(pinIds).size !== pinIds.length || pinIds.some((p) => !valid.has(p)))
          throw new StorageError('Route pins must be unique and in the same dimension.');
        return { ...s, routes: s.routes.map((r) => r.id === routeId ? { ...r, pinIds: [...pinIds] } : r) };
      }));
    },
    remove(id: string) {
      write(list().filter((s) => s.id !== id));
    },
    exportJson(): string {
      return JSON.stringify(list(), null, 2);
    },
    /** Merges seeds from an export file; entries whose id already exists are skipped. Returns how many were added. */
    importJson(text: string): number {
      let data: unknown;
      try { data = JSON.parse(text); } catch { throw new StorageError('That file is not valid JSON.'); }
      if (!Array.isArray(data)) throw new StorageError('That file is not an MC Mapper seed export.');
      const existing = list();
      const ids = new Set(existing.map((s) => s.id));
      const added = data.map(normalize).filter((s): s is SavedSeed => !!s && !ids.has(s.id) && !!ids.add(s.id));
      if (added.length) write([...added, ...existing].sort((a, b) => b.created_at - a.created_at));
      return added.length;
    },
  };
}

export type SeedStore = ReturnType<typeof createSeedStore>;
