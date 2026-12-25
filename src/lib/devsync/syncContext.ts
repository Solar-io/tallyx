/**
 * Sync needs WebCrypto (the library key, the sealed envelopes, the request signatures). Browsers only expose
 * it on a secure context: https, or localhost. On a plain-http address (for example http://10.0.1.236:7100)
 * `crypto.subtle` is missing and every sync step would fail with a raw TypeError. This names that case instead.
 */

export const SYNC_NEEDS_HTTPS = 'Tallyx sync needs https or localhost. Open Tallyx at an https address, or on this computer at localhost.';

/** The page's secure-context state, read in the browser (`window.isSecureContext`, `crypto.subtle`). */
export interface PageCrypto {
  isSecureContext?: boolean;
  subtle?: unknown;
}

/** The message to show when this page cannot run sync, or undefined when it can. Pure: the caller passes the page's state. */
export function syncContextProblem(page: PageCrypto): string | undefined {
  return page.isSecureContext === true && page.subtle !== undefined && page.subtle !== null ? undefined : SYNC_NEEDS_HTTPS;
}

/** The current page's state. Call it only in the browser (in an event handler or an effect), not while rendering on the server. */
export function currentPageCrypto(): PageCrypto {
  return { isSecureContext: globalThis.isSecureContext, subtle: globalThis.crypto?.subtle };
}
