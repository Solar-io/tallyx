/**
 * The letter shortcuts must leave ⌘ and Ctrl combinations alone: ⌘C used to complete the open task.
 *
 *   npm run build:static && npx playwright test tests/e2e/modifier-keys.spec.ts
 */
import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { serveStatic, type StaticSite } from '../helpers/staticServer';
import { acceptDisclaimer } from '../helpers/acceptDisclaimer';
import { seedLibrary } from '../helpers/deviceLibrary';

let site: StaticSite;
test.beforeAll(async () => { site = await serveStatic(join(__dirname, '../../out')); });
test.afterAll(async () => { await site.close(); });

test('⌘ and Ctrl with c, a, i leave the open task alone; plain c still completes it', async ({ page, context }) => {
  await acceptDisclaimer(context);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(site.url);
  await page.getByText('Delete these samples any time').first().waitFor();
  await seedLibrary(page, { tasks: [{ id: 'tax', title: 'Send the tax payment' }] });
  const row = page.locator('.task-row, .tr-phone').filter({ hasText: 'Send the tax payment' });
  await row.getByText('Send the tax payment').click();

  const stored = () => page.evaluate(() => new Promise<string>((resolve, reject) => {
    const open = indexedDB.databases().then(async (dbs) => {
      for (const { name } of dbs) {
        const db = await new Promise<IDBDatabase>((ok) => { const r = indexedDB.open(name!); r.onsuccess = () => ok(r.result); });
        if (!db.objectStoreNames.contains('tasks')) { db.close(); continue; }
        const get = db.transaction('tasks').objectStore('tasks').get('tax');
        const task = await new Promise<Record<string, unknown> | undefined>((ok) => { get.onsuccess = () => ok(get.result); });
        db.close();
        if (task) return resolve(JSON.stringify([!!task.isCompleted, !!task.isImportant, !!task.isArchived]));
      }
      reject(new Error('task not found'));
    });
    open.catch(reject);
  }));

  for (const combo of ['Meta+c', 'Meta+a', 'Meta+i', 'Control+c', 'Control+a', 'Control+i']) {
    await page.keyboard.press(combo);
  }
  await page.waitForTimeout(500);
  expect(await stored()).toBe('[false,false,false]');

  await page.keyboard.press('c');
  await expect.poll(stored).toBe('[true,false,false]');
});

test('the reminder picker can be finished in a short window', async ({ page, context }) => {
  await acceptDisclaimer(context);
  await page.setViewportSize({ width: 1280, height: 620 });
  await page.goto(site.url);
  await page.getByText('Delete these samples any time').first().waitFor();
  await seedLibrary(page, { tasks: [{ id: 'tax', title: 'Send the tax payment' }] });
  await page.locator('.task-row, .tr-phone').filter({ hasText: 'Send the tax payment' }).getByText('Send the tax payment').click();
  await page.locator('.dp-label', { hasText: 'REMINDER' }).click();
  const done = page.getByRole('button', { name: 'Done', exact: true });
  await done.click({ timeout: 5000 });
  await expect(done).toBeHidden();
});
