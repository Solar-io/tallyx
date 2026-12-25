import type { BrowserContext } from '@playwright/test';

/** Starts a browser profile past the first-run disclaimer, whose card would cover what is under test. */
export async function acceptDisclaimer(ctx: BrowserContext): Promise<void> {
  await ctx.addInitScript(() => localStorage.setItem('txdisclaimer-accepted', 'e2e'));
}
