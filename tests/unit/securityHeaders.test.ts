import { describe, it, expect } from 'vitest';
import { buildSecurityHeaders, buildStaticSecurityHeaders, formatHeadersFile } from '@/lib/securityHeaders';

describe('security headers', () => {
  it("the emitted _headers for the static build contains frame-ancestors 'none'", () => {
    const file = formatHeadersFile(buildStaticSecurityHeaders('https://relay.example'));
    expect(file.startsWith('/*\n')).toBe(true);
    expect(file).toContain("frame-ancestors 'none'");
    expect(file).toContain('X-Frame-Options: SAMEORIGIN');
    expect(file).toContain('X-Content-Type-Options: nosniff');
    expect(file).toContain("connect-src 'self' https://relay.example;");
    expect(file).not.toContain('supabase');
  });

  it('the server build keeps exactly its original CSP', () => {
    const csp = buildSecurityHeaders().find((h) => h.key === 'Content-Security-Policy')?.value;
    expect(csp).toBe(
      "default-src 'self'; script-src 'self' 'unsafe-eval' 'unsafe-inline' https://static.cloudflareinsights.com; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; font-src 'self' data:; connect-src 'self' https://*.supabase.co wss://*.supabase.co; frame-ancestors 'none';",
    );
    expect(buildSecurityHeaders().map((h) => h.key)).toEqual([
      'X-DNS-Prefetch-Control', 'Strict-Transport-Security', 'X-XSS-Protection',
      'X-Frame-Options', 'X-Content-Type-Options', 'Referrer-Policy', 'Content-Security-Policy',
    ]);
  });
});
