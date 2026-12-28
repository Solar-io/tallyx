/**
 * A warning never covers a control. Only a real browser lays the page out.
 *
 *   npm run build:static && npx playwright test tests/e2e/warnings-fit.spec.ts
 */
import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { serveStatic, type StaticSite } from '../helpers/staticServer';
import { acceptDisclaimer } from '../helpers/acceptDisclaimer';
import { seedLibrary } from '../helpers/deviceLibrary';

let site: StaticSite;
test.beforeAll(async () => { site = await serveStatic(join(__dirname, '../../out')); });
test.afterAll(async () => { await site.close(); });

for (const [width, height] of [[1440, 900], [390, 844]] as const) {
  test(`with a warning up, the settings and the app stay clickable at ${width}x${height}`, async ({ page, context }) => {
    await acceptDisclaimer(context);
    // A browser that refuses notifications, with a reminder waiting to be shown.
    await context.addInitScript(() => {
      Object.defineProperty(window, 'Notification', { value: class { static permission = 'denied'; static requestPermission = async () => 'denied'; }, configurable: true });
    });
    await page.setViewportSize({ width, height });
    await page.goto(site.url);
    await page.getByText('Delete these samples any time').first().waitFor();
    await seedLibrary(page, { tasks: [{ id: 'bins', title: 'Put the bins out', reminderAt: new Date(Date.now() + 86_400_000).toISOString() }] });
    await page.getByText('Put the bins out').first().waitFor();
    await page.goto(`${site.url}/settings/storage/`);
    const warning = page.getByTestId('reminders-notice');
    await expect(warning).toBeVisible();

    // Whatever is scrolled to the bottom of the window, and the button the tester could not press.
    const covered = () => page.evaluate(() => {
      const notice = document.querySelector('[data-testid="reminders-notice"]')!;
      return [...document.querySelectorAll('button, a[href], input')].filter((e) => {
        if (notice.contains(e)) return false;
        const r = e.getBoundingClientRect();
        const x = r.left + r.width / 2, y = r.top + r.height / 2;
        return r.width > 0 && notice.contains(document.elementFromPoint(x, y));
      }).map((e) => e.textContent || e.getAttribute('aria-label') || e.tagName);
    });
    for (let y = 0; y < await page.evaluate(() => document.body.scrollHeight); y += 200) {
      await page.evaluate((top) => window.scrollTo(0, top), y);
      expect(await covered()).toEqual([]);
    }

    // The app itself is exactly as much shorter as the warning is tall: no page scroll.
    await page.goto(site.url);
    await expect(warning).toBeVisible();
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight)).toBeLessThanOrEqual(0);
    expect(await covered()).toEqual([]);
  });
}
