import type { NextConfig } from 'next';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import withSerwistInit from '@serwist/next';
import { SHELL_PATHS } from './src/lib/offline/shell';
import { buildSecurityHeaders, SERVER_CONNECT_SRC } from './src/lib/securityHeaders';
import { reportBuildEnv } from './src/lib/report/buildEnv';
import { reportSettingsFromEnv } from './src/lib/report/settings';

// The running build version, shown in Settings > What's New and compared by the
// new-build popup. scripts/release.sh bumps package.json when it cuts a release.
const { version: appVersion } = JSON.parse(
  readFileSync(path.join(process.cwd(), 'package.json'), 'utf8'),
) as { version: string };

// One revision per build: the shell pages are precached under it, so a new build re-fetches
// them and the old set is dropped together with the old chunks.
const buildRevision = randomUUID();

// Build target. `server` (default) is today's Next server build. `static` is the client-only
// bundle (scripts/build-static.sh): no API routes, no middleware, any static host.
// TALLYX_BASE_PATH is the optional path it is hosted under (e.g. `/tallyx`).
const isStaticTarget = process.env.TALLYX_TARGET === 'static';
const staticBasePath = isStaticTarget
  ? (process.env.TALLYX_BASE_PATH ?? '').trim().replace(/^\/*/, '/').replace(/\/+$/, '')
  : '';
const basePath = staticBasePath === '/' ? '' : staticBasePath;

const withSerwist = withSerwistInit({
  swSrc: 'src/sw.ts',
  swDest: 'public/sw.js',
  register: false, // ServiceWorkerRegistrar registers it on every boot
  reloadOnOnline: false,
  cacheOnNavigation: false,
  globPublicPatterns: ['icon*', 'manifest.json'],
  additionalPrecacheEntries: SHELL_PATHS.map((url) => ({
    // The static build is served with trailing slashes, under its base path.
    url: isStaticTarget ? `${basePath}${url === '/' ? '' : url}/` : url,
    revision: buildRevision,
  })),
  disable: process.env.NODE_ENV === 'development',
});

// "Report a problem" (src/lib/report): all four TALLYX_REPORT_* settings, or it sends nothing.
// From the environment or a settings file outside the checkout (src/lib/report/buildEnv.ts).
const report = reportSettingsFromEnv(reportBuildEnv(process.env));
const securityHeaders = buildSecurityHeaders(
  report ? `${SERVER_CONNECT_SRC} ${new URL(report.endpoint).origin}` : SERVER_CONNECT_SRC,
);

const nextConfig: NextConfig = {
  // Static export for the client-only builds. TALLYX_STANDALONE asks for Next's standalone
  // output instead; every other build keeps the default.
  output: process.env.CAPACITOR_BUILD === 'true' || isStaticTarget
    ? 'export'
    : process.env.TALLYX_STANDALONE === 'true' ? 'standalone' : undefined,

  ...(basePath ? { basePath } : {}),

  // Required for static export
  images: {
    unoptimized: process.env.CAPACITOR_BUILD === 'true' || isStaticTarget,
  },

  // Trailing slashes for static file serving
  trailingSlash: process.env.CAPACITOR_BUILD === 'true' || isStaticTarget,

  // Extra origins allowed to reach `next dev` (comma-separated, e.g. a tunnel or
  // tailnet hostname). Empty by default: localhost always works.
  allowedDevOrigins: (process.env.ALLOWED_DEV_ORIGINS ?? '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean),
  experimental: {
    serverActions: {
      bodySizeLimit: '10mb',
    },
  },
  // Disable telemetry
  env: {
    NEXT_TELEMETRY_DISABLED: '1',
    // `/` is a static shell, so the E2E auth bypass has to be decided at build time.
    NEXT_PUBLIC_E2E_TEST_MODE: process.env.E2E_TEST_MODE === 'true' ? 'true' : '',
    NEXT_PUBLIC_APP_VERSION: appVersion,
    NEXT_PUBLIC_TALLYX_REPORT: report ? JSON.stringify(report) : '',
    // Read by src/lib/config/target.ts. Not defined at all in the server target.
    ...(isStaticTarget
      ? { NEXT_PUBLIC_TALLYX_TARGET: 'static', NEXT_PUBLIC_TALLYX_BASE_PATH: basePath }
      : {}),
  },
  // A static build cannot set response headers (the host does), and Next rejects `headers()` there.
  ...(isStaticTarget ? {} : { async headers() {
    return [
      {
        // The worker script is re-checked on every load, so a deploy is picked up promptly.
        source: '/sw.js',
        headers: [
          { key: 'Cache-Control', value: 'no-cache, no-store, must-revalidate' },
          { key: 'Service-Worker-Allowed', value: '/' },
        ],
      },
      {
        source: '/:path*',
        headers: securityHeaders,
      },
    ];
  } }),
};

export default withSerwist(nextConfig);
