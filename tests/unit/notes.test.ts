import { describe, it, expect } from 'vitest';
import {
  buildLexicalStateFromText,
  extractPlainText,
  normalizeNotesInput,
} from '@/lib/notes';
import { taskCreateSchema, taskUpdateSchema } from '@/lib/validators/task';

// The EXACT canonical minimal Lexical state the live web notes path writes
// (RightPanel.tsx buildLexicalStateFromText) for a single-line plain-text note.
// SYNC-001: the server must emit this byte-identically for a plain string.
function canonical(text: string) {
  return {
    root: {
      type: 'root',
      format: '',
      indent: 0,
      version: 1,
      direction: 'ltr',
      children: [
        {
          type: 'paragraph',
          format: '',
          indent: 0,
          version: 1,
          direction: 'ltr',
          children: [
            {
              type: 'text',
              text,
              detail: 0,
              format: 0,
              mode: 'normal',
              style: '',
              version: 1,
            },
          ],
        },
      ],
    },
  };
}

describe('buildLexicalStateFromText', () => {
  it('produces the exact canonical shape for a single-line note', () => {
    expect(buildLexicalStateFromText('buy milk')).toEqual(canonical('buy milk'));
  });

  it('creates one paragraph per newline; empty line -> empty paragraph (children: [])', () => {
    const state = buildLexicalStateFromText('a\n\nb');
    const children = state.root.children;
    expect(children).toHaveLength(3);
    // first line
    expect(children[0].children).toEqual([
      {
        type: 'text',
        text: 'a',
        detail: 0,
        format: 0,
        mode: 'normal',
        style: '',
        version: 1,
      },
    ]);
    // middle empty line -> no text node
    expect(children[1].children).toEqual([]);
    // last line
    expect(children[2].children[0].text).toBe('b');
  });
});

describe('extractPlainText (inverse round-trip)', () => {
  it('extracts the original text from the canonical shape', () => {
    expect(extractPlainText(canonical('buy milk'))).toBe('buy milk');
  });

  it('round-trips multi-line text', () => {
    const text = 'a\n\nb';
    expect(extractPlainText(buildLexicalStateFromText(text))).toBe(text);
  });

  it('returns "" for nullish / non-object input', () => {
    expect(extractPlainText(null)).toBe('');
    expect(extractPlainText(undefined)).toBe('');
    expect(extractPlainText({})).toBe('');
  });
});

describe('normalizeNotesInput', () => {
  it('string -> canonical Lexical object', () => {
    expect(normalizeNotesInput('buy milk')).toEqual(canonical('buy milk'));
  });

  it('already-object { root } -> passthrough unchanged (referentially identical)', () => {
    const obj = canonical('web note');
    const result = normalizeNotesInput(obj);
    expect(result).toBe(obj); // same reference — not re-wrapped
    expect(result).toEqual(canonical('web note'));
  });

  it('already-serialized-Lexical-JSON string -> parsed, NOT double-wrapped', () => {
    const serialized = JSON.stringify(canonical('serialized note'));
    const result = normalizeNotesInput(serialized);
    // Must equal the parsed object, NOT a paragraph whose text is the raw JSON.
    expect(result).toEqual(canonical('serialized note'));
    // Prove it was not double-wrapped: the text node is the note, not JSON.
    const textNode = (result as ReturnType<typeof canonical>).root.children[0]
      .children[0];
    expect(textNode.text).toBe('serialized note');
  });

  it('null -> null', () => {
    expect(normalizeNotesInput(null)).toBeNull();
  });

  it('undefined -> null', () => {
    expect(normalizeNotesInput(undefined)).toBeNull();
  });

  it('empty string -> null', () => {
    expect(normalizeNotesInput('')).toBeNull();
  });

  it('whitespace-only string -> null', () => {
    expect(normalizeNotesInput('   \n\t  ')).toBeNull();
  });

  it('a string that starts with { but is NOT valid JSON -> treated as plain text', () => {
    const notJson = '{ this is not json';
    expect(normalizeNotesInput(notJson)).toEqual(canonical(notJson));
  });

  it('a JSON string that is an object WITHOUT root -> treated as plain text (wrapped)', () => {
    const jsonNoRoot = JSON.stringify({ foo: 'bar' });
    expect(normalizeNotesInput(jsonNoRoot)).toEqual(canonical(jsonNoRoot));
  });
});

describe('taskCreateSchema — notes normalization (SYNC-001)', () => {
  it('ACCEPTS a plain string note (previously 400) and normalizes to canonical object', () => {
    const parsed = taskCreateSchema.parse({ title: 'x', notes: 'plain string' });
    expect(parsed.notes).toEqual(canonical('plain string'));
  });

  it('accepts an existing { root } object and stores it unchanged', () => {
    const obj = canonical('web note');
    const parsed = taskCreateSchema.parse({ title: 'x', notes: obj });
    expect(parsed.notes).toEqual(obj);
  });

  it('notes: null -> null', () => {
    const parsed = taskCreateSchema.parse({ title: 'x', notes: null });
    expect(parsed.notes).toBeNull();
  });

  it('notes: "" (whitespace) -> null', () => {
    const parsed = taskCreateSchema.parse({ title: 'x', notes: '   ' });
    expect(parsed.notes).toBeNull();
  });

  it('notes absent -> undefined (key not present)', () => {
    const parsed = taskCreateSchema.parse({ title: 'x' });
    expect(parsed.notes).toBeUndefined();
  });
});

describe('taskUpdateSchema — notes normalization (SYNC-001)', () => {
  it('ACCEPTS a plain string note and normalizes it (PATCH path)', () => {
    const parsed = taskUpdateSchema.parse({ notes: 'plain string' });
    expect(parsed.notes).toEqual(canonical('plain string'));
  });

  it('a serialized-Lexical-JSON string is parsed, not double-wrapped (deploy-window guard)', () => {
    const serialized = JSON.stringify(canonical('round trip'));
    const parsed = taskUpdateSchema.parse({ notes: serialized });
    expect(parsed.notes).toEqual(canonical('round trip'));
  });

  it('notes absent on PATCH -> key omitted (leaves column unchanged)', () => {
    const parsed = taskUpdateSchema.parse({ title: 'x' });
    expect('notes' in parsed).toBe(false);
  });
});
