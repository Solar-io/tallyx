/**
 * Backup snapshot format and rules (OFFLINE_FIRST_WEB_PLAN 3.7; behaviour copied from noet's
 * Backups in noet-extras.js). Pure functions only: no browser APIs, so every rule is unit
 * tested directly.
 *
 * File set in a backup folder:
 *   tallyx-backup-YYYY-MM-DD-HHmmss.json   dated snapshots (pruned)
 *   tallyx-live.json                       the latest snapshot (never pruned)
 */

export const BACKUP_TYPE = 'tallyx-backup';
export const BACKUP_VERSION = 2;
export const KEEP_COUNT = 30;
export const KEEP_DAYS = 30;
export const LIVE_NAME = 'tallyx-live.json';

/** The only names retention may ever delete. */
export const DATED_PATTERN = /^tallyx-backup-(\d{4})-(\d{2})-(\d{2})-(\d{2})(\d{2})(\d{2})\.json$/;

export interface BackupRows {
  tasks: Array<Record<string, unknown> & { id: string; tagIds?: string[] }>;
  categories: Array<Record<string, unknown> & { id: string }>;
  tags: Array<Record<string, unknown> & { id: string }>;
}

export interface BackupFile extends BackupRows {
  type: typeof BACKUP_TYPE;
  version: number;
  capturedAt: string;
  counts: { tasks: number; categories: number; tags: number };
}

const byId = <T extends { id: string }>(list: T[]) =>
  [...list].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

/**
 * Snapshot of the local copy. Rows keep every field the change feed sent, including `rev`.
 * Task-to-tag links are each task's `tagIds` (the same shape the iPhone v1 snapshot used).
 */
export function buildBackup(rows: BackupRows, now: Date): BackupFile {
  // `asRestored` is this device's own note about a restore (`devsync/asOf.ts`), not part of the task.
  const tasks = byId(rows.tasks).map((t) => {
    const { asRestored: _asRestored, ...row } = t as typeof t & { asRestored?: unknown };
    return { ...row, tagIds: [...(t.tagIds ?? [])].sort() };
  });
  const categories = byId(rows.categories);
  const tags = byId(rows.tags);
  return {
    type: BACKUP_TYPE,
    version: BACKUP_VERSION,
    capturedAt: now.toISOString(),
    counts: { tasks: tasks.length, categories: categories.length, tags: tags.length },
    tasks,
    categories,
    tags,
  };
}

/** Fields that change on every sync without any change the user can see. */
const VOLATILE_ROW_KEYS = new Set(['rev', 'updatedAt']);

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as object).sort()) {
      out[key] = canonical((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

/**
 * The encoded form two snapshots are compared in (dedupe). It drops capturedAt and each row's
 * `rev` / `updatedAt`, sorts rows and keys, and is computed from JSON text on BOTH sides (the
 * in-memory rows are encoded, the on-disk file is parsed then encoded), so a date that prints
 * differently in memory than on disk can never defeat it. (The iPhone attempt wrote a duplicate
 * on every sync for exactly that reason, commits 0d0028a / 12d3a44.)
 */
export function contentKey(backup: BackupRows): string {
  const strip = (row: Record<string, unknown>) => {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(row)) if (!VOLATILE_ROW_KEYS.has(k)) out[k] = v;
    return out;
  };
  const rows = (list: Array<Record<string, unknown> & { id: string }>) =>
    list.map(strip).sort((a, b) => (String(a.id) < String(b.id) ? -1 : 1));
  const tasks = rows(backup.tasks).map((t) => ({ ...t, tagIds: [...((t.tagIds as string[] | undefined) ?? [])].sort() }));
  return JSON.stringify(canonical({ tasks, categories: rows(backup.categories), tags: rows(backup.tags) }));
}

/** True when `a` and `b` hold the same user content once both are round-tripped through JSON. */
export function sameContent(a: BackupRows, b: BackupRows): boolean {
  return contentKey(JSON.parse(JSON.stringify(a))) === contentKey(JSON.parse(JSON.stringify(b)));
}

const p2 = (n: number) => String(n).padStart(2, '0');

/** Local time, like noet: tallyx-backup-2026-11-16-143005.json */
export function backupFileName(d: Date): string {
  return `tallyx-backup-${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}.json`;
}

/** The time a dated backup name encodes, or null when the name is not one of ours. */
export function parseBackupFileName(name: string): Date | null {
  const m = DATED_PATTERN.exec(name);
  if (!m) return null;
  const [y, mo, d, h, mi, s] = m.slice(1).map(Number);
  const date = new Date(y, mo - 1, d, h, mi, s);
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * Which files retention deletes: newest 30 dated files, nothing older than 30 days, and never
 * a file whose name does not match the dated pattern. The newest dated file always survives, so
 * a long quiet spell (no change, so no new snapshot) cannot prune away the last real backup.
 */
export function planPrune(names: string[], now: Date, keepCount = KEEP_COUNT, keepDays = KEEP_DAYS): string[] {
  const dated = names
    .map((name) => ({ name, at: parseBackupFileName(name) }))
    .filter((e): e is { name: string; at: Date } => e.at !== null)
    .sort((a, b) => b.at.getTime() - a.at.getTime());
  const cutoff = now.getTime() - keepDays * 86_400_000;
  return dated
    .filter((e, i) => i > 0 && (i >= keepCount || e.at.getTime() < cutoff))
    .map((e) => e.name);
}

/**
 * How much here the user made: lists, tags and tasks, not counting untouched example tasks
 * (fixed `sample_` ids, see localdb/device/samples.ts). Retention compares snapshots by this.
 */
export function ownRowCount(rows: BackupRows): number {
  return rows.categories.length + rows.tags.length
    + rows.tasks.filter((t) => !(t.id.startsWith('sample_') && String(t.updatedAt) === String(t.createdAt))).length;
}

/**
 * False for an empty library and for one holding only the examples. No such snapshot is written,
 * so a lost database can never replace a real backup with nothing.
 */
export function hasUserData(rows: BackupRows): boolean {
  return ownRowCount(rows) > 0;
}

export class BackupFormatError extends Error {}

/** Parse and sanity-check backup text (v2, or the v1 shape the iPhone app wrote). */
export function parseBackup(text: string): BackupFile {
  let data: unknown;
  try { data = JSON.parse(text); } catch { throw new BackupFormatError('This file is not valid JSON.'); }
  const o = data as Partial<BackupFile> | null;
  if (!o || typeof o !== 'object' || o.type !== BACKUP_TYPE) throw new BackupFormatError('This is not a Tallyx backup file.');
  if (typeof o.version !== 'number' || o.version < 1 || o.version > BACKUP_VERSION) {
    throw new BackupFormatError(`Unsupported backup version ${String(o.version)}.`);
  }
  if (!Array.isArray(o.tasks) || !Array.isArray(o.categories) || !Array.isArray(o.tags)) {
    throw new BackupFormatError('The backup is missing its tasks, categories or tags.');
  }
  return o as BackupFile;
}

/** What the restore confirmation shows. */
export function describeBackup(b: BackupFile): { tasks: number; categories: number; tags: number; capturedAt: string } {
  return { tasks: b.tasks.length, categories: b.categories.length, tags: b.tags.length, capturedAt: b.capturedAt };
}

export const RESTORE_URL = '/api/restore/json';

/** The one request a restore makes: a JSON version of the existing /api/restore. */
export function buildRestoreRequest(backup: BackupFile): { url: string; init: RequestInit } {
  return {
    url: RESTORE_URL,
    init: {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ backup }),
    },
  };
}
