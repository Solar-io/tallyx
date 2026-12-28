import Dexie from 'dexie';
import type { QueryClient } from '@tanstack/react-query';
import { getActiveEngine, setActiveEngine } from './engine';
import { DEVICE_DB_PREFIX, META_DB_NAME } from './device/db';
import { forgetRememberedAccount } from '@/lib/offline/shell';
import { dropAllNewTaskDrafts, dropNoteDraft, noteDraftIds } from '@/lib/noteDrafts';
import { forgetHealth } from '@/lib/backup/health';
import { clearOpfsBackups, getActiveBackupManager, setActiveBackupManager } from '@/lib/backup/manager';

/**
 * Explicit sign-out: stop the sync engine and the backup timers, delete EVERY local task
 * database (`tallyx-*`) and clear React Query's cache, so nothing of any account's tasks stays
 * in the browser. (An expired session is different: the copy stays readable offline by design.)
 *
 * The deletion does not depend on an active engine. If the engine never started, was stopped,
 * or belongs to a different account than the data on disk (an earlier account, a tab that
 * crashed), the databases are still found by name and removed.
 *
 * The account's OPFS backups (browser-storage mode) are removed too. A folder the user chose is
 * theirs and is never wiped. The backup-folder link (database `txbackup-folder`) is deliberately not a `tallyx-*` name and
 * stays: it holds a folder handle, not task data, and the next sign-in reuses it.
 *
 * UNSYNCED EDITS (Phase 4): the outbox holds writes the server does not have, and deleting the
 * databases would destroy them. So this first tries to send them (bounded), and if any remain it
 * REFUSES: nothing is touched and `{ cleared: false, unsynced: n }` comes back. The caller asks
 * the user, and only an explicit "sign out anyway" calls again with `{ discardUnsynced: true }`.
 *
 * Call it before supabase.auth.signOut(), and sign out only when `cleared` is true. It never
 * throws: a failed delete must not block signing out.
 */
export interface SignOutClearResult {
  cleared: boolean;
  /** Edits made here that never reached the server (0 when cleared normally). */
  unsynced: number;
}

const FLUSH_WAIT_MS = 8_000;

/**
 * A server account's copy (`tallyx-<accountId>`). Device libraries (`tallyx-lib-*`) and the
 * `tallyx-meta` pointer are not account data: a server sign-out must never delete them.
 */
const isAccountDb = (name: string) =>
  name.startsWith('tallyx-') && !name.startsWith(DEVICE_DB_PREFIX) && name !== META_DB_NAME;

/** Unsent writes across every `tallyx-*` database in this browser (any account). */
export async function countUnsyncedEdits(): Promise<number> {
  let total = 0;
  let names: string[] = [];
  try {
    names = (await Dexie.getDatabaseNames()).filter(isAccountDb);
  } catch {
    return 0;
  }
  const active = getActiveEngine();
  for (const name of names) {
    try {
      if (active && name === `tallyx-${active.store.accountId}`) {
        total += await active.store.pendingCount();
        continue;
      }
      const d = new Dexie(name);
      await d.open(); // an existing database opens at its stored schema
      try {
        if (d.tables.some((t) => t.name === 'outbox')) total += await d.table('outbox').count();
      } finally {
        d.close();
      }
    } catch {
      // unreadable: cannot prove it holds edits, do not block on it
    }
  }
  return total;
}

export async function clearLocalDataForSignOut(
  queryClient: QueryClient,
  opts: { discardUnsynced?: boolean } = {},
): Promise<SignOutClearResult> {
  if (!opts.discardUnsynced) {
    let unsynced = await countUnsyncedEdits();
    if (unsynced > 0) {
      // Try to send them first: the user may simply be online with a replay not yet run.
      const engine = getActiveEngine();
      if (engine) {
        await Promise.race([engine.kick('manual'), new Promise<void>((r) => setTimeout(r, FLUSH_WAIT_MS))]).catch(() => {});
        unsynced = await countUnsyncedEdits();
      }
      if (unsynced > 0) return { cleared: false, unsynced };
    }
  }
  await wipeLocalData(queryClient);
  return { cleared: true, unsynced: 0 };
}

async function wipeLocalData(queryClient: QueryClient): Promise<void> {
  const accountIds = new Set<string>();
  try {
    const engine = getActiveEngine();
    if (engine) {
      accountIds.add(engine.store.accountId);
      engine.stop();
      setActiveEngine(null);
      engine.store.db.close();
    }
    const backups = getActiveBackupManager();
    if (backups) {
      backups.stop();
      setActiveBackupManager(null);
    }
  } catch {
    // best effort; the databases are still deleted below
  }
  try {
    const names = await Dexie.getDatabaseNames();
    for (const n of names) if (isAccountDb(n)) accountIds.add(n.slice('tallyx-'.length));
    await Promise.all(
      names.filter(isAccountDb).map((name) =>
        // A delete blocked by another open tab must not hold up signing out.
        Promise.race([Dexie.delete(name), new Promise<void>((r) => setTimeout(r, 3_000))]).catch(() => {})),
    );
  } catch {
    // best effort; the cache is still cleared below
  }
  await clearOpfsBackups([...accountIds]);
  // the copies it speaks of are gone
  for (const id of accountIds) forgetHealth(id);
  for (const id of noteDraftIds()) dropNoteDraft(id);
  for (const id of noteDraftIds('title')) dropNoteDraft(id, undefined, 'title');
  dropAllNewTaskDrafts();
  // An explicit sign-out forgets the account that may open offline; an expired session does not.
  forgetRememberedAccount();
  queryClient.clear();
}
