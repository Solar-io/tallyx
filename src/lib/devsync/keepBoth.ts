import {
  copyIdSync, hlcDevice, isVisible, mergeChange,
  type Change, type Persisted, type RecordState,
} from './core';
import { extractPlainText } from '@/lib/notes';
import { SCHEMA, TASKS } from './schema';
import type { Key } from './materialize';

/**
 * Two devices that change a task's notes (or title) apart from each other keep BOTH texts: the
 * later one stays on the task, the other becomes a copy of the task, "<title> (conflict copy)".
 *
 * The schema stays last-writer-wins, so older apps keep working. Beside each notes or title edit
 * the writer records its own version in a register only it writes (`nv.<device>`, `tv.<device>`):
 * the value as written (web notes are a Lexical object, iPhone notes a string), and the newest version
 * of every other device it had seen. Older apps keep registers they
 * do not know and never show them. A version no other version has seen, next to another one like it,
 * was written apart from it. An edit made by an older app carries no version, so it cannot be told
 * apart from an ordinary later edit and is not copied.
 *
 * The iPhone app has the same rule (`KeepBoth.swift`); the register shape must match.
 */

const VERSIONED = { title: 'tv.', notes: 'nv.' } as const;
type Field = keyof typeof VERSIONED;
export const CONFLICT_SUFFIX = ' (conflict copy)';
/** A longer text is versioned without its text, so one change still fits in a sync envelope. */
const MAX_VERSION_CHARS = 120_000;
/** A copy is a plain task: a second series or a second reminder would act twice. */
/** `kc` marks a kept copy (`keptEdits.ts`); a copy of one is not one. */
const NOT_COPIED = new Set(['series', 'reminderAt', 'kc']);

interface Version { device: string; hlc: string; value: unknown; seen: Record<string, string> }

/** What a person reads: the same words in the web's and the iPhone's note shapes are one text. */
const textOf = (field: Field, value: unknown): string =>
  field === 'notes' ? extractPlainText(value).trimEnd() : typeof value === 'string' ? value : '';

function versionsOf(rec: RecordState, prefix: string): Version[] {
  const out: Version[] = [];
  for (const [name, [value, hlc]] of Object.entries(rec.fields)) {
    if (!name.startsWith(prefix) || !value || typeof value !== 'object') continue;
    const v = value as { t?: unknown; s?: unknown };
    out.push({
      device: name.slice(prefix.length), hlc,
      value: v.t ?? null,
      seen: v.s && typeof v.s === 'object' ? (v.s as Record<string, string>) : {},
    });
  }
  return out;
}

/** The version registers to write with an edit of `fields`, made over what `rec` holds now. */
export function versionFields(rec: RecordState | undefined, device: string, fields: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [field, prefix] of Object.entries(VERSIONED)) {
    if (!(field in fields)) continue;
    const seen: Record<string, string> = {};
    const see = (d: string, h: string) => { if (d !== device && !(seen[d]! >= h)) seen[d] = h; };
    for (const v of rec ? versionsOf(rec, prefix) : []) {
      see(v.device, v.hlc);
      for (const [d, h] of Object.entries(v.seen)) see(d, h);
    }
    const t = fields[field];
    out[prefix + device] = { t: JSON.stringify(t ?? null).length <= MAX_VERSION_CHARS ? (t ?? null) : null, s: seen };
  }
  return out;
}

/** The texts of `field` that were written apart from the newest one and are not on the task. */
export function lostTexts(rec: RecordState, field: Field): Version[] {
  const all = versionsOf(rec, VERSIONED[field]);
  const heads = all.filter((v) => !all.some((o) => o !== v && (o.seen[v.device] ?? '') >= v.hlc));
  if (heads.length < 2) return [];
  const newest = heads.reduce((a, b) => (b.hlc > a.hlc ? b : a));
  const same = [textOf(field, newest.value), textOf(field, rec.fields[field]?.[0])];
  return heads.filter((v) => v !== newest && textOf(field, v.value) !== '' && !same.includes(textOf(field, v.value)));
}

/**
 * Add the missing conflict copies of the tasks in `keys` to `p` (state and outbox), and return their
 * keys. The id comes from the task and the losing write, so every device makes the same copy, and one
 * that was deleted is not made again. The copy is stamped with the lowest time, so any real edit or
 * delete of it wins.
 */
export function keepBoth(p: Persisted, keys: Key[]): Key[] {
  const added: Key[] = [];
  for (const [coll, id] of keys) {
    const rec = p.state.colls[coll]?.[id];
    if (coll !== TASKS || !rec || !isVisible(rec)) continue;
    const byWrite = new Map<string, Partial<Record<Field, unknown>>>();
    for (const field of Object.keys(VERSIONED) as Field[]) {
      for (const v of lostTexts(rec, field)) byWrite.set(v.hlc, { ...byWrite.get(v.hlc), [field]: v.value });
    }
    for (const [hlc, texts] of byWrite) {
      const copy = copyIdSync(id, hlc);
      if (p.state.colls[coll]![copy]) continue;
      const h0 = '0000000000000000-' + hlcDevice(hlc);
      const change: Change = { coll, id: copy, alive: [true, h0], fields: {} };
      for (const [name, [value]] of Object.entries(rec.fields)) {
        if (NOT_COPIED.has(name) || Object.values(VERSIONED).some((x) => name.startsWith(x))) continue;
        change.fields[name] = [value, h0];
      }
      const title = String(texts.title ?? rec.fields.title?.[0] ?? '');
      change.fields.title = [title + CONFLICT_SUFFIX, h0];
      if (texts.notes !== undefined) change.fields.notes = [texts.notes, h0];
      if (!mergeChange(p.state, change, SCHEMA)) continue;
      p.outbox.changes.push(change);
      added.push([coll, copy]);
    }
  }
  return added;
}
