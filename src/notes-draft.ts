/** Tracks the last displayed or saved notes separately from focus state. */
export function createNotesDraft() {
  let owner: string | null = null;
  let original = '';
  return {
    refresh(id: string | null, notes: string, value: string): string {
      if (id !== owner || value === original) {
        owner = id;
        original = notes;
        return notes;
      }
      return value;
    },
    isDirty(value: string) { return value !== original; },
    hasConflict(stored: string, value: string) {
      return value !== original && stored !== original && value !== stored;
    },
    saved(value: string) { original = value; },
    accept(id: string | null, value: string) { owner = id; original = value; return value; },
  };
}
