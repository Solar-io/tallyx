/**
 * The last few errors the page raised, for a problem report. No free text is kept at all: an
 * error's message, name and stack can hold a task, a token or an address. An entry is the error's
 * class (from a fixed list, else "Error"), where it was caught, the time and, when the stack names
 * a script this page loaded, that file's name with line and column.
 * Kept in memory only, and shown to the person before anything is sent.
 */

export type ErrorSource = 'window' | 'promise' | 'console';

export interface ErrorEntry {
  at: string;
  source: ErrorSource;
  name: string;
  /** `file.js:line:column` in the app's own code. */
  location?: string;
}

export const MAX_ERRORS = 10;

const KNOWN_NAMES = new Set([
  'Error', 'AggregateError', 'EvalError', 'RangeError', 'ReferenceError', 'SyntaxError', 'TypeError', 'URIError',
  'AbortError', 'ConstraintError', 'DataCloneError', 'DataError', 'InvalidStateError', 'NetworkError',
  'NotAllowedError', 'NotFoundError', 'NotReadableError', 'QuotaExceededError', 'SecurityError', 'TimeoutError',
  'TransactionInactiveError', 'UnknownError', 'VersionError',
  'ChunkLoadError', 'DatabaseClosedError',
]);

const entries: ErrorEntry[] = [];

export function recentErrors(): ErrorEntry[] {
  return [...entries];
}

type TappedWindow = Window & { console: Console };

/** The scripts of this app that the page has loaded, by full address. */
function appScripts(win: TappedWindow): Map<string, string> {
  const urls = [
    ...Array.from(win.document?.scripts ?? [], (s) => s.src),
    ...(win.performance?.getEntriesByType('resource') ?? []).map((r) => r.name),
  ];
  const files = new Map<string, string>();
  for (const url of urls) {
    try {
      const { protocol, host, pathname } = new URL(url);
      if (protocol !== win.location.protocol || host !== win.location.host) continue;
      if (!pathname.includes('/_next/static/') || !pathname.endsWith('.js')) continue;
      files.set(url, pathname.slice(pathname.lastIndexOf('/') + 1));
    } catch {
      // not an address
    }
  }
  return files;
}

/** The first stack frame that is in a loaded app script. The file name comes from our list, never from the stack. */
function codeLocation(stack: string, win: TappedWindow): string | undefined {
  const files = appScripts(win);
  for (const line of stack.split('\n')) {
    const frame = /:(\d{1,7}):(\d{1,7})\)?$/.exec(line.trim());
    if (!frame) continue;
    const before = line.trim().slice(0, frame.index);
    // "at fn (url" in Chromium, "fn@url" in WebKit and Firefox, "at url"
    const url = before.slice(Math.max(before.lastIndexOf('('), before.lastIndexOf('@'), before.lastIndexOf(' ')) + 1);
    const file = files.get(url);
    if (file) return `${file}:${frame[1]}:${frame[2]}`;
  }
  return undefined;
}

function isError(value: unknown): value is Error {
  return value instanceof Error || (typeof DOMException !== 'undefined' && value instanceof DOMException);
}

/** The class and code position of an error, with no free text (also used by the app log). */
export function describeError(win: TappedWindow | undefined, value: unknown, frame?: string): { name: string; location?: string } {
  let name = 'Error';
  let location: string | undefined;
  try {
    if (isError(value) && KNOWN_NAMES.has(value.name)) name = value.name;
    const stack = isError(value) && typeof value.stack === 'string' ? value.stack : frame;
    if (stack && win) location = codeLocation(stack, win);
  } catch {
    // an error that cannot be read is still counted
  }
  return { name, ...(location ? { location } : {}) };
}

function record(win: TappedWindow, source: ErrorSource, value: unknown, frame?: string): void {
  entries.push({ at: new Date().toISOString(), source, ...describeError(win, value, frame) });
  if (entries.length > MAX_ERRORS) entries.splice(0, entries.length - MAX_ERRORS);
}

/** Starts listening on `win` and its console. Returns the stop function. */
export function installErrorTap(win: TappedWindow): () => void {
  const onError = (e: ErrorEvent) =>
    record(win, 'window', e.error, e.filename ? `${e.filename}:${e.lineno}:${e.colno}` : undefined);
  const onRejection = (e: PromiseRejectionEvent) => record(win, 'promise', e.reason);
  win.addEventListener('error', onError);
  win.addEventListener('unhandledrejection', onRejection);
  const original = win.console.error;
  win.console.error = (...args: unknown[]) => {
    // only error objects count; logged text is never looked at
    for (const arg of args) if (isError(arg)) record(win, 'console', arg);
    original.apply(win.console, args);
  };
  return () => {
    win.removeEventListener('error', onError);
    win.removeEventListener('unhandledrejection', onRejection);
    win.console.error = original;
    entries.length = 0;
  };
}
