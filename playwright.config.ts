import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { defineConfig } from '@playwright/test';

// A free loopback port, chosen once: the workers load this file again and inherit E2E_PORT.
const port = (process.env.E2E_PORT ??= execFileSync(process.execPath, [
  '-e',
  "const s = require('net').createServer().listen(0, '127.0.0.1', () => { process.stdout.write(String(s.address().port)); s.close(); })",
]).toString());
const baseURL = `http://localhost:${port}`;
// The public copy ships the apps without a server, so it has neither this nor the specs that use it.
const serverApp = 'tests/helpers/e2eServer.ts';

export default defineConfig({
  testDir: './tests/e2e',
  // Above the longest single wait in the specs (30 s), so a busy machine fails on the wait that names
  // what is missing and not on the test's own budget.
  timeout: 60_000,
  use: {
    baseURL,
    // Nothing retries here, so 'on-first-retry' recorded nothing: keep the trace of any failure.
    trace: 'retain-on-failure',
  },
  webServer: existsSync(join(__dirname, serverApp))
    ? {
        command: `npx tsx ${serverApp}`,
        url: baseURL,
        timeout: 120_000,
        gracefulShutdown: { signal: 'SIGTERM', timeout: 5_000 },
      }
    : undefined,
  reporter: 'line',
});
