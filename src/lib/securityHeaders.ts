/**
 * The one definition of the app's security response headers. next.config.ts serves it from the
 * server build; scripts/build-static.sh writes it to out/_headers for the static build (a static
 * export cannot set headers itself). Keep it plain TypeScript (no enums, no path aliases) because
 * Node loads this file directly to emit _headers.
 */

export interface SecurityHeader { key: string; value: string }

export const SERVER_CONNECT_SRC = "'self' https://*.supabase.co wss://*.supabase.co";

/**
 * `connectSrc` is the CSP connect-src value. The default is the server build's, unchanged.
 * The static build passes `'self'` plus any relay or server origins the operator names.
 */
export function buildSecurityHeaders(connectSrc: string = SERVER_CONNECT_SRC): SecurityHeader[] {
  return [
    { key: 'X-DNS-Prefetch-Control', value: 'on' },
    { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains; preload' },
    { key: 'X-XSS-Protection', value: '1; mode=block' },
    { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
    { key: 'X-Content-Type-Options', value: 'nosniff' },
    { key: 'Referrer-Policy', value: 'origin-when-cross-origin' },
    {
      key: 'Content-Security-Policy',
      value: `
      default-src 'self';
      script-src 'self' 'unsafe-eval' 'unsafe-inline' https://static.cloudflareinsights.com;
      style-src 'self' 'unsafe-inline';
      img-src 'self' blob: data:;
      font-src 'self' data:;
      connect-src ${connectSrc};
      frame-ancestors 'none';
    `.replace(/\s{2,}/g, ' ').trim(),
    },
  ];
}

/** Static build headers: connect-src is 'self' plus the extra origins (space separated), no more. */
export function buildStaticSecurityHeaders(extraConnectOrigins: string = ''): SecurityHeader[] {
  const extra = extraConnectOrigins.trim().split(/\s+/).filter(Boolean);
  return buildSecurityHeaders(["'self'", ...extra].join(' '));
}

/** Netlify / Cloudflare Pages `_headers` file applying the headers to every path. */
export function formatHeadersFile(headers: SecurityHeader[]): string {
  return `/*\n${headers.map((h) => `  ${h.key}: ${h.value}`).join('\n')}\n`;
}
