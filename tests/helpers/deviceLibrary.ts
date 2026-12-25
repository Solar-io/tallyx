import type { Page } from '@playwright/test';

/** Row fields a test cares about; the rest are filled in. `due` is days from today. */
export interface SeedTask {
  id: string;
  title: string;
  due?: number;
  [field: string]: unknown;
}
export interface SeedLibrary {
  lists?: Array<{ id: string; name: string; color: string }>;
  tags?: Array<{ id: string; name: string; color: string }>;
  tasks: SeedTask[];
}

/**
 * Replaces what is in the open page's device library (IndexedDB) and loads the app again. The page
 * must already show the app, so the library exists. Only for a browser profile the test owns.
 */
export async function seedLibrary(page: Page, seed: SeedLibrary): Promise<void> {
  await page.evaluate(async ({ lists = [], tags = [], tasks }) => {
    const name = (await indexedDB.databases()).map((d) => d.name!).find((n) => n.startsWith('tallyx-lib-'))!;
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(name);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const day = (offset: number) => {
      const d = new Date();
      d.setDate(d.getDate() + offset);
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    };
    const stamp = new Date().toISOString();
    const base = { rev: 0, userId: 'device', createdAt: stamp, updatedAt: stamp };
    const tx = db.transaction(['tasks', 'categories', 'tags'], 'readwrite');
    const [t, c, g] = ['tasks', 'categories', 'tags'].map((s) => tx.objectStore(s));
    for (const store of [t, c, g]) store.clear();
    lists.forEach((l, i) => c.put({ ...base, icon: null, parentId: null, sortOrder: (i + 1) * 1000, ...l }));
    tags.forEach((x) => g.put({ ...base, ...x }));
    tasks.forEach(({ due, ...x }, i) => t.put({
      ...base, notes: null, categoryId: null, parentTaskId: null, dueDate: due === undefined ? null : day(due), dueTime: null,
      reminderAt: null, duration: null, priority: 'none', difficulty: null, isImportant: false, isCompleted: false,
      completedAt: null, isArchived: false, archivedAt: null, recurrence: null, seriesId: null, seriesEndedAt: null,
      sortOrder: (i + 1) * 1000, subtaskSettings: null, tagIds: [], ...x,
    }));
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  }, seed);
  await page.reload();
}
