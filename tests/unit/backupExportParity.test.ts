// The iPhone app writes the same CSV (tallyx-ios TaskCSV.swift); its test reads these two fixtures too.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseBackup } from '@/lib/backup/snapshot';
import { buildTaskCsv } from '@/lib/backup/spreadsheet';

process.env.TZ = 'UTC';
const fixture = (name: string) => readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8');

describe('the CSV the iPhone app must match', () => {
  it('is what the web makes of the same backup', () => {
    expect(buildTaskCsv(parseBackup(fixture('backup-export.json')))).toBe(fixture('backup-export.csv'));
  });
});
