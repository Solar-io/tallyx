import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { base32, sha256 } from '@/lib/recurrence/sha256';
import { decideSuccessor, isPristineSuccessor, successorId, type SeriesRow, type SuccessorSource } from '@/lib/recurrence/successor';

const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');

describe('sha256 / base32 (the id must be identical on every device and the server)', () => {
  it('matches the FIPS 180-4 known answers', () => {
    expect(hex(sha256(''))).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(hex(sha256('abc'))).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(hex(sha256('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq')))
      .toBe('248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1');
  });

  it('agrees with node:crypto across padding boundaries and non-ASCII text', () => {
    for (const len of [0, 1, 54, 55, 56, 57, 63, 64, 65, 119, 120, 1000]) {
      const s = 'x'.repeat(len);
      expect(hex(sha256(s))).toBe(createHash('sha256').update(s).digest('hex'));
    }
    expect(hex(sha256('ser_abc|2026-11-20 é中'))).toBe(createHash('sha256').update('ser_abc|2026-11-20 é中').digest('hex'));
  });

  it('base32 follows RFC 4648 (lowercase, unpadded)', () => {
    const enc = (s: string) => base32(new TextEncoder().encode(s));
    expect(enc('f')).toBe('my');
    expect(enc('fo')).toBe('mzxq');
    expect(enc('foo')).toBe('mzxw6');
    expect(enc('foobar')).toBe('mzxw6ytboi');
  });
});

describe('successorId', () => {
  it('is occ_ + the first 24 base32 characters of SHA-256(seriesId|nextDueDate)', () => {
    const id = successorId('ser_fixture', '2026-11-20');
    expect(id).toBe(`occ_${base32(createHash('sha256').update('ser_fixture|2026-11-20').digest()).slice(0, 24)}`);
    expect(id).toMatch(/^occ_[a-z2-7]{24}$/);
    expect(id).toBe('occ_ckogvmjxmex6qu2nzloqsjjd');
  });

  it('is stable for the same instance and differs by series or date', () => {
    expect(successorId('ser_a', '2026-11-20')).toBe(successorId('ser_a', '2026-11-20'));
    expect(successorId('ser_a', '2026-11-20')).not.toBe(successorId('ser_a', '2026-11-21'));
    expect(successorId('ser_a', '2026-11-20')).not.toBe(successorId('ser_b', '2026-11-20'));
  });

  it('fits the client id format the REST layer accepts (8-64 of A-Za-z0-9_-)', () => {
    expect(successorId('ser_a', '2026-11-20')).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
  });
});

const DAILY = { pattern: 'daily', interval: 1, baseOnCompletion: false };
const anchor = (over: Partial<SuccessorSource> = {}): SuccessorSource => ({
  id: 'a', userId: 'u', title: 'Water plants', notes: null, categoryId: null, parentTaskId: null,
  dueDate: '2099-03-10', dueTime: null, duration: null, priority: 'none', difficulty: null, isImportant: false,
  recurrence: DAILY, seriesId: 'ser_x', seriesEndedAt: null, ...over,
});
const row = (id: string, dueDate: string, over: Partial<SeriesRow> = {}): SeriesRow => ({ id, dueDate, isCompleted: false, isArchived: false, ...over });
const COMPLETED_AT = new Date(2099, 2, 10, 9, 0, 0);

describe('decideSuccessor', () => {
  it('spawns the next instance with the copied fields and the deterministic id', () => {
    const d = decideSuccessor(anchor({ title: 'T', priority: 'high', isImportant: true }), COMPLETED_AT, [row('a', '2099-03-10', { isCompleted: true })]);
    expect(d).toMatchObject({ spawn: true, nextDueDate: '2099-03-11', id: successorId('ser_x', '2099-03-11') });
    if (!d.spawn) throw new Error('unreachable');
    expect(d.fields).toMatchObject({ title: 'T', priority: 'high', isImportant: true, dueDate: '2099-03-11', seriesId: 'ser_x', userId: 'u' });
  });

  it.each([
    ['no_recurrence', anchor({ recurrence: null }), []],
    ['series_ended', anchor({ seriesEndedAt: '2099-03-01' }), []],
    ['end_date_passed', anchor({ recurrence: { ...DAILY, endDate: '2099-03-09' } }), []],
    ['has_open_instance', anchor(), [row('b', '2099-03-05')]],
  ] as const)('skips with %s', (reason, before, rows) => {
    expect(decideSuccessor(before, COMPLETED_AT, [...rows])).toMatchObject({ spawn: false, reason });
  });

  it('steps past a completed copy that already holds the next date', () => {
    const rows = [row('a', '2099-03-10', { isCompleted: true }), row('c', '2099-03-11', { isCompleted: true })];
    expect(decideSuccessor(anchor(), COMPLETED_AT, rows)).toMatchObject({ spawn: true, nextDueDate: '2099-03-12' });
  });

  it('a legacy row (no series id) gets no deterministic id and is guarded by its title rows', () => {
    const legacy = anchor({ seriesId: null });
    expect(decideSuccessor(legacy, COMPLETED_AT, [])).toMatchObject({ spawn: true, id: undefined });
    expect(decideSuccessor(legacy, COMPLETED_AT, [row('z', '2099-03-11')])).toMatchObject({ spawn: false, reason: 'legacy_guard' });
  });
});

describe('isPristineSuccessor', () => {
  it('is true for an untouched copy and false after an edit, a tag or an attachment', () => {
    const a = anchor({ title: 'Same' });
    expect(isPristineSuccessor(a, anchor({ id: 'n', title: 'Same' }), false)).toBe(true);
    expect(isPristineSuccessor(a, anchor({ id: 'n', title: 'Renamed' }), false)).toBe(false);
    expect(isPristineSuccessor(a, anchor({ id: 'n', title: 'Same', priority: 'high' }), false)).toBe(false);
    expect(isPristineSuccessor(a, anchor({ id: 'n', title: 'Same' }), true)).toBe(false);
  });
});
