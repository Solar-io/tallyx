import { defineConfig } from 'vitest/config';
import path from 'path';
import { existsSync } from 'node:fs';

// Vitest lets this variable override `fileParallelism: false` below.
delete process.env.VITEST_MAX_WORKERS;

export default defineConfig({
  // Match Next's automatic JSX runtime when testing real React components.
  oxc: { jsx: { runtime: 'automatic' } },
  test: {
    globals: true,
    environment: 'node',
    include: ['src/**/*.{test,spec}.{ts,tsx}', 'tests/**/*.{test,spec}.{ts,tsx}'],
    exclude: ['node_modules', '.next', '.static-stage', 'out', 'tests/e2e/**'],
    // The database setup, where there is a database.
    setupFiles: ['./tests/setup.server.ts'].filter((file) => existsSync(path.resolve(__dirname, file))),
    // One file at a time: the component tests wait on real timers and go flaky on a busy machine.
    fileParallelism: false,
    // Node 25+ ships a `localStorage` global that is undefined without a storage file and hides
    // jsdom's. Switch it off in the test workers where Node has it.
    execArgv: process.allowedNodeEnvironmentFlags.has('--experimental-webstorage') ? ['--no-experimental-webstorage'] : [],
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
});
