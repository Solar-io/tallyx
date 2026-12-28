import { rowToRegisters, TAG_PREFIX, TASKS, SCHEMA, type Row } from './schema';

/**
 * How old restored values are. An edit rewrites a task's `updatedAt`, so without this "Bring" would
 * count every value of a restored task as new as that one edit.
 *
 * In a synced library it is the register `asOf`, written when the record is created: the row's
 * `updatedAt` then. Older apps keep it and never look at it. A library not yet syncing has no
 * history, so restore keeps the values it wrote beside the row (`asRestored`) until sync starts.
 */
export const AS_OF = 'asOf';
export const AS_RESTORED = 'asRestored';

const GROUPS = Object.values(SCHEMA.collections[TASKS]!.groups!);

/** The values `row` was restored with, if it was. A copy of the row under another id has none. */
export function asRestored(row: Row): Row | undefined {
  const was = row[AS_RESTORED] as Row | undefined;
  return was && was.id === row.id ? was : undefined;
}

export const restoredValues = (row: Row): Row => ({ ...rowToRegisters(TASKS, row), id: row.id, tagIds: [...((row.tagIds as string[] | undefined) ?? [])] });

/** The registers changed since `was`, as an edit of them would write (groups whole). */
export function changedSince(row: Row, was: Row): Row {
  const now = rowToRegisters(TASKS, row);
  const then = rowToRegisters(TASKS, was);
  const names = new Set(Object.keys(now).filter((k) => JSON.stringify(now[k]) !== JSON.stringify(then[k])));
  for (const group of GROUPS) if (group.some((m) => names.has(m))) group.forEach((m) => names.add(m));
  const out: Row = {};
  for (const k of names) out[k] = now[k];
  for (const k of Object.keys(then)) if (k.startsWith(TAG_PREFIX) && !(k in now)) out[k] = false;
  return out;
}
