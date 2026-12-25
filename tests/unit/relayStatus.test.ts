import { describe, it, expect } from 'vitest';
import { clockWarning, relayLine, skippedNote, syncedAgo } from '@/components/sync/relayStatus';
import type { EngineStatus } from '@/lib/localdb/engine';

const NOW = Date.UTC(2026, 10, 19, 12, 0, 0);
const st = (s: Partial<EngineStatus>): EngineStatus => ({ state: 'idle', failures: 0, pending: 0, relay: { maxFailures: 10 }, ...s });

describe('relay status words (B2_DESIGN section 4)', () => {
  it('idle: up to date, with when it last synced', () => {
    const l = relayLine(st({ relay: { maxFailures: 10, lastSyncAt: NOW - 4 * 60_000 } }), NOW);
    expect(l).toMatchObject({ tag: 'Up to date', tone: 'ok', retry: false, short: 'Up to date', text: 'Last synced 4 min ago' });
    expect(relayLine(st({ relay: { lastSyncAt: NOW - 5_000 } }), NOW).text).toBe('Last synced just now');
  });

  it('backoff: offline, a countdown and which attempt is next, no Retry yet', () => {
    const l = relayLine(st({ state: 'error', failures: 3, relay: { maxFailures: 10, retryInMs: 8_000 } }), NOW, NOW + 8_000);
    expect(l.text).toBe('Offline, retrying in 8 s (attempt 4 of 10)');
    expect(l.short).toBe('Offline · retry in 8 s');
    expect(l.retry).toBe(false);
    expect(l.tone).toBe('warn');
  });

  it('after the 10th failure: "Sync stopped after 10 failed attempts" with Retry', () => {
    const l = relayLine(st({ state: 'stopped', failures: 10, pending: 2 }), NOW);
    expect(l).toMatchObject({ tag: 'Stopped', tone: 'bad', retry: true, text: 'Sync stopped after 10 failed attempts', short: 'Sync stopped · 2 pending' });
  });

  it('relay full and mailbox gone have their own messages; gone offers no Retry', () => {
    expect(relayLine(st({ state: 'stopped', failures: 0, relay: { relayFull: true } }), NOW)).toMatchObject({ text: 'The sync service is full, so changes made here are not being sent.', retry: true });
    const gone = relayLine(st({ state: 'stopped', relay: { mailboxGone: true } }), NOW);
    expect(gone.text).toMatch(/^The sync service no longer has this library/);
    expect(gone.retry).toBe(false);
  });

  it('an email domain at its cap is told so, with or without the number', () => {
    const text = (max?: number) => relayLine(st({ state: 'stopped', relay: { libraryCap: { scope: 'domain', max } } }), NOW).text;
    expect(text(20)).toBe('Your email domain has reached the limit of 20 synced libraries. This library is not syncing. Your tasks are safe on this device.');
    expect(text()).toBe('Your email domain has reached the limit of synced libraries. This library is not syncing. Your tasks are safe on this device.');
  });

  it('clock skew beyond 5 minutes and skipped changes are worded; nothing when absent', () => {
    expect(clockWarning(st({ relay: { clockOffsetMs: -7 * 60_000 } }))).toMatch(/^This device's clock is off by 7 min\./);
    expect(clockWarning(st({ relay: { clockOffsetMs: 3 * 3_600_000 } }))).toMatch(/off by 3 hours/);
    expect(clockWarning(st({}))).toBeNull();
    expect(skippedNote(st({ relay: { skippedBad: 2 } }))).toBe('2 changes from another device could not be read and were skipped.');
    expect(skippedNote(st({}))).toBeNull();
  });

  it('syncedAgo', () => {
    expect(syncedAgo(NOW - 30_000, NOW)).toBe('just now');
    expect(syncedAgo(NOW - 2 * 3_600_000, NOW)).toBe('2 h ago');
  });
});
