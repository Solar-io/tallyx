/**
 * What shows on screen (Settings > Layout). Saved per device, in the layout store.
 *
 * Two presets: SIMPLE (a clean list, where new users start) and FULL (the table with everything
 * on, which is what Tallyx always looked like). Anything between the two is the user's own mix.
 */

/** Task list columns, in the order they are drawn. The checkbox and title are always there. */
export const COLUMN_IDS = [
  'list', 'due', 'time', 'duration', 'reminder', 'repeat', 'difficulty', 'tags', 'priority', 'important',
] as const;
export type ColumnId = (typeof COLUMN_IDS)[number];

/** Everything above the rows that can be switched off, top to bottom. */
export const ABOVE_IDS = [
  'breadcrumb', 'newTask', 'counts', 'selectAll', 'sort', 'filter', 'group', 'headings',
] as const;
export type AboveId = (typeof ABOVE_IDS)[number];

export const ROW_HEIGHTS = ['compact', 'roomy'] as const;
export type RowHeight = (typeof ROW_HEIGHTS)[number];

/** The task details panel: beside the list on a click, always there, or never until asked for. */
export const DETAILS_MODES = ['click', 'always', 'hidden'] as const;
export type DetailsMode = (typeof DETAILS_MODES)[number];

export type Columns = Record<ColumnId, boolean>;

export interface Layout {
  columns: Columns;
  above: Record<AboveId, boolean>;
  rows: RowHeight;
  details: DetailsMode;
}

export const PRESET_IDS = ['simple', 'full'] as const;
export type PresetId = (typeof PRESET_IDS)[number];

const only = <K extends string>(ids: readonly K[], on: readonly K[]) =>
  Object.fromEntries(ids.map((id) => [id, on.includes(id)])) as Record<K, boolean>;

export const LAYOUT_PRESETS: Record<PresetId, Layout> = {
  simple: { columns: only(COLUMN_IDS, ['due', 'time']), above: only(ABOVE_IDS, []), rows: 'roomy', details: 'click' },
  full: { columns: only(COLUMN_IDS, COLUMN_IDS), above: only(ABOVE_IDS, ABOVE_IDS), rows: 'compact', details: 'click' },
};

/** Which preset this layout is, or null when it is the user's own mix. */
export function matchPreset(layout: Layout): PresetId | null {
  return PRESET_IDS.find((id) => {
    const p = LAYOUT_PRESETS[id];
    return layout.rows === p.rows && layout.details === p.details &&
      COLUMN_IDS.every((c) => layout.columns[c] === p.columns[c]) &&
      ABOVE_IDS.every((a) => layout.above[a] === p.above[a]);
  }) ?? null;
}

/** Lenient read of a stored value: a missing or malformed field takes Full's value for it. */
export function normalizeLayout(value: unknown): Layout {
  const object = (x: unknown) => (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
  const flags = <K extends string>(ids: readonly K[], stored: Record<string, unknown>, fallback: Record<K, boolean>) =>
    Object.fromEntries(ids.map((id) => [id, typeof stored[id] === 'boolean' ? stored[id] : fallback[id]])) as Record<K, boolean>;
  const v = object(value);
  const { full } = LAYOUT_PRESETS;
  return {
    columns: flags(COLUMN_IDS, object(v.columns), full.columns),
    above: flags(ABOVE_IDS, object(v.above), full.above),
    rows: ROW_HEIGHTS.find((r) => r === v.rows) ?? full.rows,
    details: DETAILS_MODES.find((d) => d === v.details) ?? full.details,
  };
}
