import { extractPlainText } from '@/lib/notes';

/** Task search: a case-insensitive substring of the title, the notes text or a tag name. */
export function matchesSearch(
  task: { title: string; notes?: unknown },
  tagNames: string[],
  query: string,
): boolean {
  const needle = query.toLowerCase();
  if (task.title.toLowerCase().includes(needle)) return true;
  if (tagNames.some((name) => name.toLowerCase().includes(needle))) return true;
  return noteText(task.notes).toLowerCase().includes(needle);
}

/** Notes reach the client as Lexical JSON, as that JSON in a string, or as plain text. */
function noteText(notes: unknown): string {
  if (typeof notes === 'string' && notes.startsWith('{')) {
    try {
      return extractPlainText(JSON.parse(notes)) || notes;
    } catch { /* plain text that starts with a brace */ }
  }
  return extractPlainText(notes);
}
