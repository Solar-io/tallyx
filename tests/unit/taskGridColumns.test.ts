/**
 * The task list's grid. The heading and every row use one template, so its tracks have to match the
 * cells one to one, and the full table has to stay exactly what it was before columns were optional.
 */
import { describe, expect, it } from 'vitest';
import { COLUMN_IDS, LAYOUT_PRESETS, type ColumnId, type Columns } from '@/lib/layout';
import { fitColumns, gridTemplate, widthBesidesTitle } from '@/lib/taskGridColumns';

const FULL = LAYOUT_PRESETS.full.columns;
const cols = (...on: ColumnId[]) => Object.fromEntries(COLUMN_IDS.map((id) => [id, on.includes(id)])) as Columns;

describe('gridTemplate', () => {
  it('every column on is the original table', () => {
    expect(gridTemplate(FULL)).toBe(
      '14px 18px minmax(0px, 1fr) 100px 58px 58px 50px 22px 22px 32px minmax(80px, 140px) 50px');
  });

  it('selecting several tasks adds one checkbox track', () => {
    expect(gridTemplate(FULL, { multiSelect: true })).toBe(
      '14px 18px 18px minmax(0px, 1fr) 100px 58px 58px 50px 22px 22px 32px minmax(80px, 140px) 50px');
  });

  it.each<[ColumnId, string]>([
    ['list', '14px 18px minmax(0px, 1fr) 100px'],
    ['due', '14px 18px minmax(0px, 1fr) 58px'],
    ['time', '14px 18px minmax(0px, 1fr) 58px'],
    ['duration', '14px 18px minmax(0px, 1fr) 50px'],
    ['reminder', '14px 18px minmax(0px, 1fr) 22px'],
    ['repeat', '14px 18px minmax(0px, 1fr) 22px'],
    ['difficulty', '14px 18px minmax(0px, 1fr) 32px'],
    ['tags', '14px 18px minmax(0px, 1fr) minmax(80px, 140px)'],
    ['priority', '14px 18px minmax(0px, 1fr) 26px'],
    ['important', '14px 18px minmax(0px, 1fr) 26px'],
  ])('%s alone has one track of its own', (id, template) => {
    expect(gridTemplate(cols(id))).toBe(template);
  });

  it('says what the table needs besides its title: 652px, and 26px more while selecting tasks', () => {
    expect(widthBesidesTitle(FULL)).toBe(652);
    expect(widthBesidesTitle(FULL, { multiSelect: true })).toBe(678);
    expect(widthBesidesTitle(cols('due'))).toBe(114);
  });

  it('Simple is the check, the title and the date, which is only as wide as its words', () => {
    expect(gridTemplate(LAYOUT_PRESETS.simple.columns, { plain: true })).toBe('18px minmax(0px, 1fr) auto');
  });

  it('a date with a column before it keeps a fixed width, so the rows line up', () => {
    expect(gridTemplate(cols('list', 'due', 'time'), { plain: true })).toBe('18px minmax(0px, 1fr) 100px 140px');
    expect(gridTemplate(cols('list', 'due'), { plain: true })).toBe('18px minmax(0px, 1fr) 100px 92px');
  });
});

describe('fitColumns', () => {
  const shown = (columns: Columns) => COLUMN_IDS.filter((id) => columns[id]);

  it('keeps everything where the title still has 280px', () => {
    expect(shown(fitColumns(FULL, 958))).toEqual([...COLUMN_IDS]);
    expect(shown(fitColumns(FULL, 957))).not.toContain('reminder');
  });

  it('leaves out the least needed first, never the date, the flag or the star', () => {
    expect(shown(fitColumns(FULL, 688))).toEqual(['list', 'due', 'time', 'priority', 'important']);
    expect(shown(fitColumns(FULL, 300))).toEqual(['due', 'priority', 'important']);
  });

  it('does not change what it was given', () => {
    fitColumns(FULL, 300);
    expect(shown(FULL)).toEqual([...COLUMN_IDS]);
  });
});
