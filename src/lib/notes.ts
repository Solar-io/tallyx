// --- Lexical notes helpers (single source of truth) -----------------------
// Notes are stored in the DB as Lexical editor state JSON (`{ root: … }`).
// The web notes UI is a plain textarea (see `RightPanel.tsx`) that serializes
// freshly-typed text into a minimal Lexical state on save, and extracts plain
// text from the serialized state to display.
//
// This module is the ONE canonical home for the shape builder + extractor so
// the server validator (`validators/task.ts`) and the web component
// (`RightPanel.tsx`) can never drift. iOS pushes `notes` as a plain string;
// `normalizeNotesInput` converts it to the EXACT same shape the web writes,
// so web-authored and iOS-authored notes are indistinguishable downstream.
//
// SYNC-001: the shape produced here MUST be byte-identical to what the web
// previously wrote inline in `RightPanel.tsx` (buildLexicalStateFromText).

export type LexicalNode = {
  type?: string;
  text?: string;
  children?: LexicalNode[];
};

export type LexicalState = {
  root: {
    type: string;
    format: string;
    indent: number;
    version: number;
    direction: string;
    children: Array<{
      type: string;
      format: string;
      indent: number;
      version: number;
      direction: string;
      children: Array<{
        type: string;
        text: string;
        detail: number;
        format: number;
        mode: string;
        style: string;
        version: number;
      }>;
    }>;
  };
};

/**
 * Extract readable plain text from a serialized Lexical state.
 * Mirrors the web's display path. Tolerant of unexpected shapes (returns '').
 */
export function extractPlainText(notes: unknown): string {
  if (!notes) return '';
  if (typeof notes === 'string') return notes;
  if (typeof notes !== 'object' || notes === null) return '';
  const record = notes as Record<string, unknown>;
  const root = record.root as LexicalNode | undefined;
  if (!root || !Array.isArray(root.children)) return '';
  const paragraphs: string[] = [];
  const walkInline = (nodes: LexicalNode[]): string =>
    nodes
      .map((n) => {
        if (typeof n.text === 'string') return n.text;
        if (Array.isArray(n.children)) return walkInline(n.children);
        return '';
      })
      .join('');
  for (const block of root.children) {
    if (Array.isArray(block.children)) {
      paragraphs.push(walkInline(block.children));
    } else if (typeof block.text === 'string') {
      paragraphs.push(block.text);
    } else {
      paragraphs.push('');
    }
  }
  return paragraphs.join('\n');
}

/**
 * Build a minimal Lexical editor state from plain text.
 *
 * BYTE-IDENTICAL to the shape the live web notes path writes on every save.
 * Each `\n`-split line becomes one paragraph; a non-empty line gets a single
 * text child, an empty line gets `children: []` (empty paragraph).
 */
export function buildLexicalStateFromText(text: string): LexicalState {
  const paragraphs = text.split(/\n/);
  return {
    root: {
      type: 'root',
      format: '',
      indent: 0,
      version: 1,
      direction: 'ltr',
      children: paragraphs.map((line) => ({
        type: 'paragraph',
        format: '',
        indent: 0,
        version: 1,
        direction: 'ltr',
        children: line
          ? [
              {
                type: 'text',
                text: line,
                detail: 0,
                format: 0,
                mode: 'normal',
                style: '',
                version: 1,
              },
            ]
          : [],
      })),
    },
  };
}

/**
 * Normalize an incoming `notes` value (from the API) into the canonical
 * Lexical object, or `null`. Used as a zod `.transform` so it covers both the
 * create (POST) and update (PATCH) paths automatically.
 *
 * Handling:
 *   - `null` / `undefined`               -> `null`
 *   - empty / whitespace-only string     -> `null`
 *   - string that is ITSELF serialized    -> parse and passthrough the object
 *     Lexical JSON (`{ root: … }`)          (round-trip hardening: prevents
 *                                           double-wrapping a pre-fix iOS
 *                                           build's re-sent JSON string)
 *   - any other string                   -> wrap via buildLexicalStateFromText
 *   - already an object (`{ root: … }`)  -> passthrough unchanged (zod has
 *                                           already validated the shape)
 */
export function normalizeNotesInput(value: unknown): LexicalState | null {
  // nil -> null
  if (value === null || value === undefined) return null;

  if (typeof value === 'string') {
    const trimmed = value.trim();
    // empty / whitespace-only -> null
    if (trimmed === '') return null;

    // Round-trip hardening: a string that is itself serialized Lexical JSON
    // must be parsed back to the object, not double-wrapped as literal text.
    if (trimmed.startsWith('{')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (
          parsed !== null &&
          typeof parsed === 'object' &&
          'root' in parsed
        ) {
          return parsed as LexicalState;
        }
      } catch {
        // Not valid JSON -> fall through and treat as plain text.
      }
    }

    // Plain text -> minimal Lexical state.
    return buildLexicalStateFromText(value);
  }

  // Already an object. zod has guaranteed `{ root: … }` at this point; pass
  // it through unchanged so existing web-authored notes are byte-identical.
  if (typeof value === 'object') {
    return value as LexicalState;
  }

  // Anything else (number/boolean) is unreachable via the zod union, but be
  // safe and treat it as "no note".
  return null;
}
