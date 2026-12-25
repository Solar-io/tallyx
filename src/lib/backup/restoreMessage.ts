/** What a restore did, in words. Both the device and the server restore report these counts. */
export interface RestoreCounts {
  inserted: { tasks: number; categories: number; tags: number };
  skipped: { existing: { tasks: number }; invalid: number; recurrenceConflicts: number };
}

export function restoreMessage(r: RestoreCounts): { ok: boolean; title: string; description: string } {
  const { tasks, categories, tags } = r.inserted;
  const { invalid, recurrenceConflicts } = r.skipped;
  const unreadable = invalid ? `${invalid} ${invalid === 1 ? 'item' : 'items'} in the file could not be read.` : '';
  if (invalid && !tasks && !categories && !tags && !r.skipped.existing.tasks) {
    return { ok: false, title: 'Nothing was restored', description: unreadable };
  }
  return {
    ok: true,
    title: 'Restore finished',
    description: [
      `Added ${tasks} tasks, ${categories} lists, ${tags} tags. ${r.skipped.existing.tasks} tasks were already here.`,
      recurrenceConflicts ? `${recurrenceConflicts} repeating tasks skipped (already open).` : '',
      unreadable,
    ].filter(Boolean).join(' '),
  };
}
