/**
 * "Report a problem". What a report carries is what the person types, plus the app version, the
 * platform and (if they leave the box ticked) the kind and code location of recent errors, never
 * their messages. No tasks, no screenshot.
 * The send code is loaded only when a build has settings and there is something to send.
 */

import { APP_VERSION } from '@/lib/changelogBundle';
import { isDesktop } from '@/lib/desktop/bridge';
import type { Outbox } from '@/vendor/reporter/outbox';
import type { SendResult } from '@/vendor/reporter/upload';
import type { ErrorEntry } from './errorTap';
import type { ReportSettings } from './settings';

export const REPORT_APP = 'tallyx';

export type ReportKind = 'bug' | 'feature';

export interface ReportDiagnostics {
  version: string;
  platform: string;
  recentErrors: ErrorEntry[];
}

export interface ReportInput {
  kind: ReportKind;
  notes: string;
  email: string;
  diagnostics: ReportDiagnostics;
}

export function diagnostics(errors: ErrorEntry[]): ReportDiagnostics {
  const where = isDesktop() ? 'Mac app' : 'web';
  const agent = typeof navigator === 'undefined' ? 'unknown' : navigator.userAgent;
  return { version: APP_VERSION || 'unknown', platform: `${where}; ${agent}`, recentErrors: errors };
}

/** The text "Copy report text" puts on the clipboard: the same facts a sent report holds. */
export function reportText({ kind, notes, email, diagnostics: d }: ReportInput): string {
  const errors = d.recentErrors.map((e) => `- ${e.at} [${e.source}] ${e.name}${e.location ? ` at ${e.location}` : ''}`);
  return [
    `Tallyx ${kind === 'bug' ? 'problem report' : 'idea'}`,
    `Version: ${d.version}`,
    `Platform: ${d.platform}`,
    ...(email.trim() ? [`Email: ${email.trim()}`] : []),
    '',
    notes.trim(),
    ...(errors.length ? ['', 'Recent errors:', ...errors] : []),
  ].join('\n');
}

export interface SendDeps {
  fetch?: typeof fetch;
  outbox?: Outbox;
  queueWaitMs?: number;
}

/** Browser storage can stay silent for ever; "Sending..." must not. */
const QUEUE_WAIT_MS = 5_000;

async function defaultOutbox(): Promise<Outbox> {
  const { Outbox, IdbOutboxStore } = await import('@/vendor/reporter/outbox');
  // Not `tallyx-*`: signing out wipes those, and a waiting report should still be sent.
  return new Outbox(new IdbOutboxStore(undefined, 'txreport-outbox'));
}

/** Seals the report to the app's public key and uploads it, or queues it until the server answers. */
export async function sendReport(input: ReportInput, settings: ReportSettings, deps: SendDeps = {}): Promise<{ ok: boolean; message: string }> {
  const [{ buildBundle, BundleError }, { sealEnvelope }, { sendEnvelope }] = await Promise.all([
    import('@/vendor/reporter/bundle'),
    import('@/vendor/reporter/seal'),
    import('@/vendor/reporter/upload'),
  ]);
  const upload = { app: REPORT_APP, ...settings };
  let envelope: Uint8Array;
  try {
    const { zip } = buildBundle({
      config: {
        app: REPORT_APP,
        appVersion: input.diagnostics.version,
        commit: 'unknown',
        platform: input.diagnostics.platform,
        categories: [],
      },
      submission: { kind: input.kind, category: 'general', notes: input.notes, email: input.email, screenshot: null, annotated: null },
      context: { ...input.diagnostics },
    });
    envelope = await sealEnvelope(zip, settings.publicKey, settings.keyId);
  } catch (e) {
    return { ok: false, message: e instanceof BundleError ? e.message : 'Could not prepare the report.' };
  }
  const result: SendResult = await sendEnvelope(upload, envelope, deps);
  if (result.kind === 'sent') return { ok: true, message: `Sent. Your report ID is ${result.id}.` };
  if (result.kind === 'rejected') return { ok: false, message: result.message };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const silent = new Promise<never>((_, reject) => { timer = setTimeout(reject, deps.queueWaitMs ?? QUEUE_WAIT_MS); });
    const queued = (async () => (deps.outbox ?? (await defaultOutbox())).enqueue(envelope, result.message, result.retryAfterSec))();
    await Promise.race([queued, silent]);
  } catch {
    return { ok: false, message: 'Could not send it, or save it to send later. Use Copy report text to keep it.' };
  } finally {
    clearTimeout(timer);
  }
  // The server answered and said no for now: that is not "could not reach".
  const why = result.status === 429 ? result.message : 'Could not reach the report server.';
  return { ok: true, message: `${why} Your report is saved and will be sent later.` };
}

/** Sends any reports still waiting. */
export async function flushReports(settings: ReportSettings, deps: SendDeps = {}): Promise<void> {
  const { sendEnvelope } = await import('@/vendor/reporter/upload');
  const outbox = deps.outbox ?? (await defaultOutbox());
  await outbox.flush((envelope) => sendEnvelope({ app: REPORT_APP, ...settings }, envelope, deps));
}
