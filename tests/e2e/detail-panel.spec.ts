/**
 * The task detail panel slides in from the right. While it does, the page must not grow sideways: in the Mac
 * app the scrollbar that appeared moved the window across a layout breakpoint, rebuilt the panel, restarted
 * the animation and left it invisible for good.
 *
 *   npm run build:static && npx playwright test tests/e2e/detail-panel.spec.ts
 */
import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { serveStatic, type StaticSite } from '../helpers/staticServer';
import { acceptDisclaimer } from '../helpers/acceptDisclaimer';

let site: StaticSite;
test.beforeAll(async () => { site = await serveStatic(join(__dirname, '../../out')); });
test.afterAll(async () => { await site.close(); });

for (const width of [900, 1024, 1400]) {
  test(`the sliding panel adds no sideways scroll at ${width}px`, async ({ page, context }) => {
    await acceptDisclaimer(context);
    await page.setViewportSize({ width, height: 700 });
    await page.goto(site.url);
    await page.getByText('Delete these samples any time').first().click();
    const panel = page.locator('aside.panel-slide-in');
    await expect(panel).toBeVisible();
    // Hold the animation at its first frame, where the panel is furthest to the right.
    await panel.evaluate((e) => e.getAnimations().forEach((a) => { a.pause(); a.currentTime = 0; }));
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  });
}
