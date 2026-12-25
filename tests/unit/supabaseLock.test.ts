import { describe, it, expect, vi } from 'vitest';
import { tolerantNavigatorLock } from '@/lib/supabase/lock';

describe('tolerantNavigatorLock', () => {
  it('runs fn under the lock when it is free', async () => {
    const fn = vi.fn(async () => 'ok');
    expect(await tolerantNavigatorLock('lock:free-1', 10000, fn, 50)).toBe('ok');
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('runs fn anyway when another context holds the lock past the wait, instead of aborting', async () => {
    void navigator.locks.request('lock:stuck-1', () => new Promise<void>(() => {}));
    const fn = vi.fn(async () => 'ran-without-lock');
    const started = Date.now();
    expect(await tolerantNavigatorLock('lock:stuck-1', 10000, fn, 60)).toBe('ran-without-lock');
    expect(fn).toHaveBeenCalledTimes(1);
    expect(Date.now() - started).toBeGreaterThanOrEqual(50);
  });

  it('still fails fast for the skip-if-busy probe (acquireTimeout 0)', async () => {
    void navigator.locks.request('lock:stuck-2', () => new Promise<void>(() => {}));
    const fn = vi.fn(async () => 'x');
    await expect(tolerantNavigatorLock('lock:stuck-2', 0, fn, 50)).rejects.toMatchObject({ isAcquireTimeout: true });
    expect(fn).not.toHaveBeenCalled();
  });

  it('does not re-run fn when fn itself throws an AbortError after the lock was acquired', async () => {
    const fn = vi.fn(async () => {
      throw new DOMException('fetch aborted', 'AbortError');
    });
    await expect(tolerantNavigatorLock('lock:free-2', 10000, fn, 50)).rejects.toMatchObject({ name: 'AbortError' });
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('serialises two callers while the lock is healthy', async () => {
    const order: string[] = [];
    const slow = tolerantNavigatorLock('lock:free-3', 10000, async () => {
      order.push('a-start');
      await new Promise((r) => setTimeout(r, 20));
      order.push('a-end');
    }, 500);
    const next = tolerantNavigatorLock('lock:free-3', 10000, async () => { order.push('b'); }, 500);
    await Promise.all([slow, next]);
    expect(order).toEqual(['a-start', 'a-end', 'b']);
  });
});
