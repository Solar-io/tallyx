/** The web and the iPhone (`KeptEdits.swift`) must stamp generated writes the same, whatever they are given. */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { after, generatedStamp } from '@/lib/devsync/keptEdits';

const fixture = JSON.parse(readFileSync(new URL('../fixtures/generated-stamp.json', import.meta.url), 'utf8')) as {
  wall: number; device: string; cases: Array<{ name: string; over: string | null; want: string }>;
  after: Array<{ name: string; of: string; want: string }>;
};

describe('the stamp of what a completion makes', () => {
  it('has its cases', () => { expect(fixture.cases.length).toBe(9); });
  for (const c of fixture.cases) {
    it(c.name, () => {
      expect(generatedStamp(fixture.wall, fixture.device, c.over ?? undefined)).toBe(c.want);
    });
  }
});

describe('the next stamp after a synced one', () => {
  it('has its cases', () => { expect(fixture.after.length).toBe(4); });
  for (const c of fixture.after) {
    it(c.name, () => { expect(after(c.of)).toBe(c.want); });
  }
});
