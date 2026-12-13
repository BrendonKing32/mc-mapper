import { describe, expect, it } from 'vitest';
import { createNotesDraft } from '../src/notes-draft';

describe('notes drafts', () => {
  it('refreshes an unchanged focused editor from synced notes without saving stale text', () => {
    const draft = createNotesDraft();
    let input = draft.refresh('seed', 'old', '');
    input = draft.refresh('seed', 'cloud update', input);
    expect(input).toBe('cloud update');
    expect(draft.isDirty(input)).toBe(false);
    expect(draft.hasConflict('cloud update', input)).toBe(false);
  });

  it('preserves actual typing and detects competing saved changes until explicitly resolved', () => {
    const draft = createNotesDraft();
    draft.refresh('seed', 'old', '');
    let input = 'my unsaved edit';
    input = draft.refresh('seed', 'cloud update', input);
    expect(input).toBe('my unsaved edit');
    expect(draft.isDirty(input)).toBe(true);
    expect(draft.hasConflict('cloud update', input)).toBe(true);
    input = draft.accept('seed', 'cloud update');
    expect(draft.isDirty(input)).toBe(false);
  });
});
