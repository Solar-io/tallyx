/**
 * The only import point for the vendored devsync library (B2_DESIGN section 1). Everything under
 * src/lib/devsync imports it from here, never from `@/vendor/devsync` directly.
 */
export * from '@/vendor/devsync/devsync.esm.js';
