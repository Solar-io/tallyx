/**
 * "Bring" and restore in a real browser, with enough tasks that a transaction closed early shows: what
 * is saved must also be queued to sync.
 */
import { test, expect, type Page } from '@playwright/test';
import { build } from 'esbuild';
import path from 'node:path';

const root = path.resolve(__dirname, '../..');
let script = '';

test.beforeAll(async () => {
  const out = await build({
    entryPoints: [path.join(__dirname, 'fixtures/bringHarness.ts')], bundle: true, write: false, logLevel: 'error',
    tsconfig: path.join(root, 'tsconfig.json'), define: { 'process.env': '{"NODE_ENV":"production"}' },
  });
  script = out.outputFiles[0]!.text;
});

async function open(page: Page) {
  await page.route('http://bring.test/**', (route) => route.fulfill(route.request().url().endsWith('.js')
    ? { contentType: 'text/javascript', body: script }
    : { contentType: 'text/html', body: '<script src="/h.js"></script>' }));
  await page.goto('http://bring.test/');
}
const run = (page: Page, name: string, n: number) => page.evaluate(([f, c]) => (window as unknown as Record<string, (c: number) => Promise<unknown>>)[f as string]!(c as number), [name, n] as const);

test('every task brought into a synced library is queued to sync', async ({ page }) => {
  await open(page);
  expect(await run(page, 'bringPlain', 2000)).toEqual({ tasks: 2001, unsent: 0 });
});

test('so is every conflict copy brought', async ({ page }) => {
  await open(page);
  expect(await run(page, 'bringCopies', 600)).toMatchObject({ unsent: 0 });
});

test('and every task restored from a file', async ({ page }) => {
  await open(page);
  const all = { tasks: 1001, unsent: 0 };
  expect(await run(page, 'restoreThenBring', 1000)).toEqual({ before: all, after: all, brought: all });
});

test('a Bring cut off half way saves nothing unsent, and doing it again brings all', async ({ page }) => {
  await open(page);
  const ids = (await run(page, 'startBring', 4000)) as unknown as [string, string];
  await page.waitForTimeout(300);
  await open(page);
  const out = (await page.evaluate((i) => (window as unknown as { retryBring(x: unknown): Promise<unknown> }).retryBring(i), ids)) as { found: { tasks: number; unsent: number }; then: unknown };
  expect(out.found.unsent).toBe(0);
  expect(out.found.tasks).toBeLessThan(4001); // it really was cut off
  expect(out.then).toEqual({ tasks: 4001, unsent: 0 });
});
