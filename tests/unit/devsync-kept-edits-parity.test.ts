/** The web and the iPhone (`KeptEdits.swift`) must make the same copies, under the same ids, from one state. */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { reviveState } from '@/lib/devsync/core';
import { keepEdits } from '@/lib/devsync/keptEdits';
import { freshPersisted } from '@/lib/devsync/store';

const fixture = JSON.parse(readFileSync(new URL('../fixtures/kept-edits.json', import.meta.url), 'utf8'));

describe('kept edits', () => {
  it('makes the copies the fixture lists, once', () => {
    const p = freshPersisted('DEVICE_A');
    p.state = reviveState(fixture.state);
    const keys = Object.entries(p.state.colls).flatMap(([coll, records]) => Object.keys(records).map((id) => [coll, id] as [string, string]));
    const made = keepEdits(p, keys).map(([coll, id]) => {
      const f = p.state.colls[coll]![id]!.fields;
      return { coll, id, name: (f.title ?? f.name)![0], notes: f.notes?.[0] ?? null, parent: f.parentTaskId?.[0] ?? null };
    }).sort((a, b) => a.id.localeCompare(b.id));
    expect(made).toEqual(fixture.expected);
    expect(keepEdits(p, keys)).toEqual([]);
  });
});
