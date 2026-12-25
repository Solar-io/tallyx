import { useEffect } from 'react';
import { useUpdateTask } from '@/hooks/useTasks';
import { readLocal } from '@/lib/localdb/engine';
import { getTask } from '@/lib/localdb/views';
import { buildLexicalStateFromText, extractPlainText } from '@/lib/notes';
import { dropNoteDraft, noteDraftIds, readNoteDraft } from '@/lib/noteDrafts';

async function savedTask(taskId: string): Promise<{ title: string; notes: unknown } | null> {
  const local = await readLocal();
  const hit = local ? getTask(local, taskId) : null;
  if (hit) return hit.task as unknown as { title: string; notes: unknown };
  if (local) return null;
  const response = await fetch(`/api/tasks/${taskId}`);
  return response.ok ? (await response.json()).task : null;
}

/** Save the notes and titles that were still being typed when the page was reloaded or closed. */
export function useRecoverNoteDrafts() {
  const { mutateAsync } = useUpdateTask();

  useEffect(() => {
    for (const id of noteDraftIds()) {
      void (async () => {
        const draft = readNoteDraft(id);
        const task = draft && (await savedTask(id));
        // A task this library does not hold keeps its draft: it may belong to another one.
        if (!draft || !task) return;
        const saved = extractPlainText(task.notes);
        if (saved !== draft.text) {
          // Changed elsewhere since it was typed: keep both.
          const text = draft.seen.includes(saved) ? draft.text : [saved, draft.text].filter(Boolean).join('\n\n');
          await mutateAsync({ id, data: { notes: text ? buildLexicalStateFromText(text) : null } });
        }
        dropNoteDraft(id, draft.text);
      })().catch(() => {}); // the draft stays for the next start
    }
    for (const id of noteDraftIds('title')) {
      void (async () => {
        const draft = readNoteDraft(id, 'title');
        const task = draft && (await savedTask(id));
        if (!draft || !task) return;
        if (task.title !== draft.text) {
          // `over` is what was typed over: a title changed elsewhere since is kept in a copy.
          const over = draft.seen.includes(task.title) ? task.title : draft.seen[0];
          await mutateAsync({ id, data: { title: draft.text }, over: { title: over } });
        }
        dropNoteDraft(id, draft.text, 'title');
      })().catch(() => {});
    }
  }, [mutateAsync]);
}
