/**
 * What the Full table does when the window has less room than it wants. Only a real browser lays
 * text out, so these are the checks the unit tests cannot make.
 *
 *   npm run build:static && npx playwright test tests/e2e/layout-fit.spec.ts
 */
import { test, expect, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { join } from 'node:path';
import { serveStatic, type StaticSite } from '../helpers/staticServer';
import { acceptDisclaimer } from '../helpers/acceptDisclaimer';
import { seedLibrary } from '../helpers/deviceLibrary';

let site: StaticSite;
test.beforeAll(async () => { site = await serveStatic(join(__dirname, '../../out')); });
test.afterAll(async () => { await site.close(); });

const row = (page: Page, title: string) => page.locator('.task-row, .tr-phone').filter({ hasText: title });

/** The Full layout over a few tasks, with nothing selected. */
async function openFull(page: Page, context: BrowserContext, width: number) {
  await acceptDisclaimer(context);
  // A browser that has used Tallyx before keeps the Full layout.
  await context.addInitScript(() => localStorage.setItem('tallyx-used-before', '1'));
  await page.setViewportSize({ width, height: 800 });
  await page.goto(site.url);
  await page.getByText('Delete these samples any time').first().waitFor();
  await seedLibrary(page, {
    lists: [{ id: 'home', name: 'Home', color: '#2f855a' }],
    tags: [{ id: 'phone', name: 'phone', color: '#0e7490' }],
    tasks: [
      {
        id: 'dentist', title: 'Call the dentist about moving the appointment', due: 1, dueTime: '15:00', duration: 45,
        categoryId: 'home', tagIds: ['phone'], priority: 'high', difficulty: 'hard', isImportant: true,
      },
      { id: 'tax', title: 'Send the tax payment', due: -1 },
      { id: 'car', title: 'Renew the car registration', due: -12 },
      { id: 'old', title: 'Clear out the garage', due: -200 },
    ],
  });
  await row(page, 'Call the dentist').waitFor();
}

async function openDetails(page: Page) {
  await row(page, 'Send the tax payment').click({ position: { x: 90, y: 10 } });
  const panel = page.locator('aside.panel-slide-in');
  await expect(panel).toBeVisible();
  await panel.evaluate((e) => Promise.all(e.getAnimations().map((a) => a.finished)));
  return panel;
}

/** What a pointer meets at the left and right edges of an element: itself, or something else (or nothing). */
const edges = (target: Locator) => target.evaluate((e) => {
  const r = e.getBoundingClientRect();
  return [r.left + 1, r.right - 1].map((x) => e.contains(document.elementFromPoint(x, r.top + r.height / 2)));
});

for (const width of [768, 820, 1000]) {
  test(`clicking a task shows its details inside a ${width}px window`, async ({ page, context }) => {
    await openFull(page, context, width);
    const panel = await openDetails(page);
    expect(await edges(panel)).toEqual([true, true]);
    expect((await panel.boundingBox())!.width).toBe(320);
    await panel.getByRole('button', { name: 'Close' }).click();
    await expect(panel).toBeHidden();
  });
}

test('at 1440px the star is all there beside the open details', async ({ page, context }) => {
  await openFull(page, context, 1440);
  await openDetails(page);
  expect(await edges(row(page, 'Call the dentist').locator('.tr-star'))).toEqual([true, true]);
  // Nothing to scroll to either.
  expect(await page.locator('.task-list').first().evaluate((e) => e.scrollWidth - e.clientWidth)).toBe(0);
});

test('at 1100px the table scrolls sideways in its card to reach the star', async ({ page, context }) => {
  await openFull(page, context, 1100);
  await openDetails(page);
  const star = row(page, 'Call the dentist').locator('.tr-star');
  await row(page, 'Call the dentist').hover({ position: { x: 90, y: 10 } });
  await page.mouse.wheel(1000, 0);
  await expect.poll(() => edges(star)).toEqual([true, true]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(1100);
});

test('an overdue date fits its pill', async ({ page, context }) => {
  await openFull(page, context, 1440);
  const pills = page.locator('.pill-date');
  await expect(pills).toHaveCount(4);
  expect(await pills.evaluateAll((all) => all.filter((e) => e.scrollWidth > e.clientWidth).map((e) => e.textContent))).toEqual([]);
  await expect(row(page, 'Send the tax payment').locator('.pill-date')).toHaveText('1d ago');
});

test('a phone has no column headings above its cards', async ({ page, context }) => {
  await openFull(page, context, 390);
  await expect(page.locator('.tr-phone')).toHaveCount(4);
  await expect(page.locator('.task-head')).toHaveCount(0);
});
