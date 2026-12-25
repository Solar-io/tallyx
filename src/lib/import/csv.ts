/** RFC 4180 reading for files people bring from other apps. They are untrusted: everything is capped. */

export class ImportError extends Error {}

export const MAX_IMPORT_ROWS = 20_000;
export const MAX_IMPORT_BYTES = 5 * 1024 * 1024;

/** UTF-8 (with or without BOM), UTF-16 with a BOM, else Windows-1252 (what Outlook writes). */
export function decodeImportFile(bytes: Uint8Array): string {
  if (bytes.length > MAX_IMPORT_BYTES) throw new ImportError('That file is too large. The limit is 5 MB.');
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
    throw new ImportError('That is a zip or Excel file. Unzip it, or save it as CSV, then choose the CSV file.');
  }
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

/** Rows of cells, blank rows dropped. An unclosed quote rejects the file rather than import part of it. */
export function parseCsv(text: string, delimiter = ','): string[][] {
  const source = text.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  const endRow = () => {
    row.push(field);
    if (row.some((c) => c.trim() !== '')) rows.push(row);
    row = [];
    field = '';
    if (rows.length > MAX_IMPORT_ROWS) {
      throw new ImportError(`That file has more than ${MAX_IMPORT_ROWS} rows. Split it and import the parts.`);
    }
  };
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (quoted) {
      if (ch !== '"') field += ch;
      else if (source[i + 1] === '"') { field += '"'; i++; }
      else quoted = false;
    } else if (ch === '"' && field === '') quoted = true;
    else if (ch === delimiter) { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && source[i + 1] === '\n') i++;
      endRow();
    } else field += ch;
  }
  if (quoted) throw new ImportError('That file is damaged: a quoted value is never closed.');
  if (field !== '' || row.length) endRow();
  return rows;
}

/** Comma, semicolon (spreadsheets in many European locales) or tab: whichever the first line uses most. */
export function detectDelimiter(text: string): string {
  const first = text.split(/\r\n|\r|\n/, 1)[0].replace(/"[^"]*"/g, '');
  const count = (d: string) => first.split(d).length - 1;
  return [';', '\t'].reduce((best, d) => (count(d) > count(best) ? d : best), ',');
}

export type Row = (...columns: string[]) => string;

/** The rows under `rows[headerIndex]`, each read by column name (case-insensitive, first non-empty alias). */
export function readRows(rows: string[][], headerIndex: number): Row[] {
  const col = new Map<string, number>();
  rows[headerIndex].forEach((name, i) => {
    const key = name.trim().toLowerCase();
    if (!col.has(key)) col.set(key, i);
  });
  return rows.slice(headerIndex + 1).map((cells) => (...columns: string[]) => {
    for (const c of columns) {
      const i = col.get(c.toLowerCase());
      const v = i === undefined ? '' : (cells[i] ?? '').trim();
      if (v) return v;
    }
    return '';
  });
}
