/**
 * The note (or a task's new title) being typed, kept in localStorage until it is saved. A reload gives the page no time to
 * write to IndexedDB or the server, so the draft is written on each keystroke (synchronously) and
 * saved by `useRecoverNoteDrafts` the next time the app opens.
 */
const PREFIXES = { notes: 'tallyx-note-draft:', title: 'tallyx-title-draft:' };
export type DraftField = keyof typeof PREFIXES;

export interface NoteDraft {
  text: string;
  /** Every saved (or sent) text this draft was typed over. A note that now reads otherwise was changed elsewhere. */
  seen: string[];
}

export function readNoteDraft(taskId: string, field: DraftField = 'notes'): NoteDraft | null {
  try {
    const raw = localStorage.getItem(PREFIXES[field] + taskId);
    return raw ? (JSON.parse(raw) as NoteDraft) : null;
  } catch {
    return null;
  }
}

export function keepNoteDraft(taskId: string, text: string, saved: string, field: DraftField = 'notes'): void {
  const seen = [...new Set([...(readNoteDraft(taskId, field)?.seen ?? []), saved])];
  try {
    localStorage.setItem(PREFIXES[field] + taskId, JSON.stringify({ text, seen }));
  } catch {
    // storage full or blocked: saving on blur and on close still works
  }
}

/** Forget the draft, unless more has been typed since `text` was saved. */
export function dropNoteDraft(taskId: string, text?: string, field: DraftField = 'notes'): void {
  if (text !== undefined && readNoteDraft(taskId, field)?.text !== text) return;
  try {
    localStorage.removeItem(PREFIXES[field] + taskId);
  } catch {
    // nothing to remove where storage is blocked
  }
}

export function noteDraftIds(field: DraftField = 'notes'): string[] {
  try {
    return Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i))
      .filter((k): k is string => !!k?.startsWith(PREFIXES[field]))
      .map((k) => k.slice(PREFIXES[field].length));
  } catch {
    return [];
  }
}

/** A title being typed in the new-task box, kept per account or library so it never shows in another. */
const NEW_TASK = 'tallyx-new-task-draft:';
let owner = '';
const ownerListeners = new Set<() => void>();

export function setNewTaskDraftOwner(accountId: string): void {
  if (accountId === owner) return;
  owner = accountId;
  for (const listener of ownerListeners) listener();
}

export const newTaskDraftOwner = (): string => owner;

export function onNewTaskDraftOwner(listener: () => void): () => void {
  ownerListeners.add(listener);
  return () => void ownerListeners.delete(listener);
}

export function readNewTaskDraft(): string {
  try {
    return (owner && localStorage.getItem(NEW_TASK + owner)) || '';
  } catch {
    return '';
  }
}

export function keepNewTaskDraft(text: string): void {
  if (!owner) return;
  try {
    if (text) localStorage.setItem(NEW_TASK + owner, text);
    else localStorage.removeItem(NEW_TASK + owner);
  } catch {
    // storage full or blocked: the box still works
  }
}

/** Sign-out: forget every account's half-typed new task. */
export function dropAllNewTaskDrafts(): void {
  try {
    for (const key of Object.keys(localStorage)) if (key.startsWith(NEW_TASK)) localStorage.removeItem(key);
  } catch {
    // nothing to remove where storage is blocked
  }
}
