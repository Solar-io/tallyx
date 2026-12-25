/**
 * Reads the chosen files, previews them against the local copy and writes the new rows through
 * the same insert-only paths a backup restore uses.
 */
import { getActiveEngine } from '@/lib/localdb/engine';
import { getWriteContext } from '@/lib/localdb/writes';
import { restoreBackupLocal } from '@/lib/localdb/device/restore';
import type { DeviceStore } from '@/lib/localdb/device/store';
import { buildRestoreRequest } from '@/lib/backup/snapshot';
import { decodeImportFile, ImportError, MAX_IMPORT_BYTES } from './csv';
import { planImport, type ImportPlan } from './plan';
import { isZip, readCsvZip } from './zip';
import { IMPORT_SOURCES, type SourceId } from './sources';

const NOT_READY = 'Your tasks are still loading. Try again in a moment.';

export async function previewImport(source: SourceId, files: File[], now = new Date()): Promise<ImportPlan> {
  // Checked before anything is read, so a huge file is never loaded.
  if (files.reduce((n, f) => n + f.size, 0) > MAX_IMPORT_BYTES) {
    throw new ImportError('That is too large. The limit is 5 MB at a time.');
  }
  const { parse } = IMPORT_SOURCES.find((s) => s.id === source)!;
  const parsed = [];
  let unpacked = 0;
  for (const file of files) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    // A Todoist backup is a zip of one CSV per project.
    const entries = source === 'todoist' && isZip(bytes)
      ? await readCsvZip(bytes, MAX_IMPORT_BYTES - unpacked)
      : [{ name: file.name, bytes }];
    for (const entry of entries) {
      unpacked += entry.bytes.length;
      parsed.push(parse(decodeImportFile(entry.bytes), entry.name, now));
    }
  }

  const ctx = await getWriteContext();
  if (!ctx) throw new ImportError(NOT_READY);
  const server = ctx.engine.backend === 'server';
  if (server) await ctx.engine.kick('manual'); // compare with what the server has now
  const snapshot = await ctx.store.snapshot();
  if (!snapshot) throw new ImportError(NOT_READY);
  return planImport(source, parsed, snapshot, server ? ctx.store.accountId : '', now);
}

/** Adds the previewed rows. Nothing existing is changed or removed. Returns how many tasks were added. */
export async function applyImport(plan: ImportPlan): Promise<number> {
  const engine = getActiveEngine();
  if (!engine) throw new ImportError(NOT_READY);
  if (engine.backend === 'device') {
    const result = await restoreBackupLocal((engine.store as DeviceStore).deviceDb, plan.backup);
    engine.localWrite();
    return result.inserted.tasks;
  }
  const { url, init } = buildRestoreRequest(plan.backup);
  const response = await fetch(url, init);
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { error?: string } | null;
    throw new ImportError(body?.error ?? `The server refused the import (HTTP ${response.status}).`);
  }
  const result = (await response.json()) as { inserted: { tasks: number } };
  await engine.kick('manual');
  return result.inserted.tasks;
}
