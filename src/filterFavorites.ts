export function createFilterFavorites(storage: Storage | null, key: string, allowed: Set<number>) {
  function read(): Set<number> {
    if (!storage) throw new Error('Browser storage is unavailable; favorites cannot be loaded or saved.');
    let raw: string | null;
    try { raw = storage.getItem(key); } catch { throw new Error('Could not load filter favorites from browser storage.'); }
    if (raw === null) return new Set();
    let ids: unknown;
    try { ids = JSON.parse(raw); } catch { throw new Error('Filter favorites are invalid and could not be loaded.'); }
    if (!Array.isArray(ids)) throw new Error('Filter favorites are invalid and could not be loaded.');
    return new Set(ids.filter((id): id is number => typeof id === 'number' && allowed.has(id)));
  }

  function write(ids: Set<number>) {
    if (!storage) throw new Error('Browser storage is unavailable; favorites cannot be saved.');
    try { storage.setItem(key, JSON.stringify([...ids])); }
    catch { throw new Error('Could not save filter favorites to browser storage.'); }
  }

  return { read, write };
}

export function matchesFilter(name: string, query: string, favorite: boolean, favoritesOnly: boolean) {
  return name.toLowerCase().includes(query.trim().toLowerCase()) && (!favoritesOnly || favorite);
}
