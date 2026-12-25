/**
 * The task list's grid tracks. The heading row and every task row ask here, so they always line up.
 *
 * With every column on, in a table, this is the original prototype grid (styles.css:348):
 *   [sub-toggle] [completion] [title] [list] [due] [time] [dur] [R] [↻] [diff] [tags] [⚑★]
 *
 * All in-flow cells of a row must map 1:1 to these tracks, or cells shift one column left.
 * `.tr-grip` is `position:absolute` and takes no track.
 *
 * The title gets its room first. In a list too narrow for that and every chosen column, some
 * columns are left out (`fitColumns`) until it is wider; the layout itself is not changed.
 */
import type { ColumnId, Columns } from './layout';

export interface GridOptions {
  /**
   * No heading row. The due date and time share one cell, written out in words, and there is no
   * sub-toggle track, so the checkboxes line up with the one in the add box.
   */
  plain?: boolean;
  /** A checkbox before the completion check, while several tasks are being selected. */
  multiSelect?: boolean;
}

/** Does the due cell also show the time? Then the time has no cell of its own. */
export const mergesTime = (columns: Columns, plain: boolean) => plain && columns.due && columns.time;

function tracks(columns: Columns, { plain = false, multiSelect = false }: GridOptions): string[] {
  const merged = mergesTime(columns, plain);
  // Rows are separate grids, so a track only lines up between rows at a fixed width. In a plain
  // list the date is right-aligned: with nothing before it, it can be as wide as its own words
  // and leave the rest to the title.
  const plainDue = columns.list || columns.tags ? (merged ? '140px' : '92px') : 'auto';
  return [
    !plain && '14px',
    multiSelect && '18px',
    '18px',
    'minmax(0px, 1fr)',
    columns.list && '100px',
    columns.due && (plain ? plainDue : '58px'),
    columns.time && !merged && (plain ? '72px' : '58px'),
    columns.duration && '50px',
    columns.reminder && '22px',
    columns.repeat && '22px',
    columns.difficulty && '32px',
    columns.tags && 'minmax(80px, 140px)',
    (columns.priority || columns.important) && (columns.priority && columns.important ? '50px' : '26px'),
  ].filter((track) => track !== false);
}

export const gridTemplate = (columns: Columns, options: GridOptions = {}) => tracks(columns, options).join(' ');

/** Room for a title of about forty letters. */
export const TITLE_ROOM = 280;
/** A row's own padding and the list's border, either side. */
const ROW_EDGES = 26;
/** A date written in words, where the track is only as wide as they are. */
const AUTO_TRACK = 110;

/** What a row needs besides its title: every other track at its widest, and the 8px gaps, in px. */
export function widthBesidesTitle(columns: Columns, options: GridOptions = {}): number {
  const others = tracks(columns, options).filter((track) => !track.endsWith('1fr)'));
  return others.reduce((sum, track) => sum + Number(track.match(/\d+/g)?.at(-1) ?? AUTO_TRACK) + 8, 0);
}

/** Left out first when the title needs the room. The check, due date, flag and star always stay. */
const GIVES_WAY: ColumnId[] = ['reminder', 'repeat', 'difficulty', 'duration', 'tags', 'time', 'list'];

/** The chosen columns that fit a list `width` px wide. */
export function fitColumns(columns: Columns, width: number, options: GridOptions = {}): Columns {
  const shown = { ...columns };
  for (const id of GIVES_WAY) {
    if (width - ROW_EDGES - widthBesidesTitle(shown, options) >= TITLE_ROOM) break;
    shown[id] = false;
  }
  return shown;
}
