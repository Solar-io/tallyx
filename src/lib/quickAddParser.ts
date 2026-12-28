import type { Priority, Difficulty, Category, RecurrencePattern, Tag } from '@/types';
import { addDays, nextMonday, startOfDay, startOfMonth, addMonths, setHours, setMinutes, nextTuesday, nextWednesday, nextThursday, nextFriday, nextSaturday, nextSunday, format } from 'date-fns';
import { findSchedule } from '@/lib/quickAddSchedule';

export interface ParsedQuickAdd {
  title: string;           // Clean title with tokens removed
  priority?: Priority;     // from !h/!high, !m/!med/!medium, !l/!low
  categoryId?: string;     // Resolved from #name
  tagIds?: string[];       // from #name that is a tag and not a list
  dueDate?: Date;          // from a date phrase or a repeat (see quickAddSchedule)
  reminderAt?: Date;       // from @date time, or a time after a date
  dueTime?: string;        // HH:mm, from a time after a date or repeat
  recurrence?: RecurrencePattern; // from "every …"
  duration?: number;       // Minutes, from *value
  difficulty?: Difficulty; // from ^value
  /** The typed words each "when" came from, so the user can say they are not one. */
  sources?: { dueDate?: string; reminder?: string; recurrence?: string };
}

/**
 * Blank out phrases the user said are not dates ("Shop Black Friday"), keeping positions, so the
 * date search cannot see them and they stay in the title.
 */
function hidePhrases(text: string, phrases: string[]): string {
  return phrases.reduce((out, phrase) => {
    const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return out.replace(new RegExp(`(?<!\\w)${escaped}(?!\\w)`, 'gi'), (hit) => '_'.repeat(hit.length));
  }, text);
}

export interface DetectedToken {
  type: 'priority' | 'category' | 'dueDate' | 'reminder' | 'recurrence' | 'duration' | 'difficulty';
  start: number;        // Start position in input
  end: number;          // End position in input
  raw: string;          // Original text (e.g., "!h", "#Work")
  display: string;      // Display value (e.g., "High", "Work")
  color?: string;       // Pill color
  value: unknown;       // Parsed value for API
}

/** `h`/`high`, `m`/`med`/`medium`, `l`/`low` (any case) to a priority. */
function priorityFromCode(code: string): Priority {
  const c = code.toLowerCase();
  return c.startsWith('h') ? 'high' : c.startsWith('m') ? 'medium' : 'low';
}

/** `#name` as a whole token: not the middle of a word ("C#") and not part of a longer one. */
const HASH_TOKEN = /(?<!\S)#([\p{L}\p{M}\p{N}_-]+)/gu;

/**
 * Parse quick add input string for natural language task properties
 * Tokens are extracted in order and removed from the title
 *
 * @param input - Raw user input string
 * @param categories - List of available categories for matching
 * @param notDates - Phrases from `sources` the user rejected; they stay in the title
 * @param tags - Existing tags; `#name` adds one when no list has that name
 * @returns Parsed task properties with cleaned title
 */
export function parseQuickAdd(
  input: string,
  categories: Category[],
  notDates: string[] = [],
  tags: Pick<Tag, 'id' | 'name'>[] = [],
): ParsedQuickAdd {
  const rejected = new Set(notDates.map((p) => p.toLowerCase()));
  let atSource: string | undefined;
  let title = input;
  let priority: Priority | undefined;
  let categoryId: string | undefined;
  let reminderAt: Date | undefined;
  let duration: number | undefined;
  let difficulty: Difficulty | undefined;

  // 0. Strip a leading Todoist-style "remind me to" phrase — the task is the rest.
  //    Leading-only by design: the phrase mid-title is task content, not a capture verb.
  //    iOS parity: QuickAddDateParser.stripReminderPhrase (QUICKADD_ENHANCEMENTS_PLAN §0 contract).
  title = title.replace(/^\s*remind me to\s+/i, '');

  // 1. Extract priority: !h, !m, !l
  const priorityMatch = title.match(/\s*!(high|medium|med|low|h|m|l)\b/i);
  if (priorityMatch) {
    priority = priorityFromCode(priorityMatch[1]);
    title = title.replace(/\s*!(high|medium|med|low|h|m|l)\b/gi, '');
  }

  // 2. Extract #name. Only the name of an existing list, or else of an existing tag, is a token
  //    (case-insensitive); any other #word ("bug #42") is part of the task and stays.
  //    The first list named wins. Nothing is created from typed text.
  const tagIds: string[] = [];
  title = title.replace(HASH_TOKEN, (token, name: string) => {
    const named = (item: { name: string }) => item.name.toLowerCase() === name.toLowerCase();
    const list = categories.find(named);
    if (list) {
      categoryId ??= list.id;
      return '';
    }
    const tag = tags.find(named);
    if (!tag) return token;
    if (!tagIds.includes(tag.id)) tagIds.push(tag.id);
    return '';
  });

  // 3. Extract difficulty: ^hard, ^medium, ^easy, ^h, ^m, ^e
  const difficultyMatch = title.match(/\s*\^(hard|medium|easy|h|m|e)\b/i);
  if (difficultyMatch) {
    const diffCode = difficultyMatch[1].toLowerCase();
    if (diffCode === 'hard' || diffCode === 'h') {
      difficulty = 'hard';
    } else if (diffCode === 'medium' || diffCode === 'm') {
      difficulty = 'medium';
    } else if (diffCode === 'easy' || diffCode === 'e') {
      difficulty = 'easy';
    }
    title = title.replace(/\s*\^(hard|medium|easy|h|m|e)\b/gi, '');
  }

  // 4. Extract duration: *30m, *2h, *1h30m, *1.5h, *90
  const durationMatch = title.match(/(?<!\S)\*(\d+(?:\.\d+)?)(h|m)?(\d+m)?(?![\w*])/i);
  if (durationMatch) {
    const value = parseFloat(durationMatch[1]);
    const unit = durationMatch[2]?.toLowerCase();
    const extraMinutes = durationMatch[3];

    if (unit === 'h') {
      duration = Math.round(value * 60);
      // Add extra minutes if present (e.g., *1h30m)
      if (extraMinutes) {
        const mins = parseInt(extraMinutes.replace('m', ''), 10);
        duration += mins;
      }
    } else if (unit === 'm' || !unit) {
      // Default to minutes if no unit specified
      duration = Math.round(value);
    }
    title = title.replace(/(?<!\S)\*\d+(?:\.\d+)?(?:h|m)?(?:\d+m)?(?![\w*])/gi, '');
  }

  // 5. Extract reminder: @date time
  // Pattern: @tomorrow 9am, @friday 2pm, @today 3:30pm
  // "@word 3" where the word is not a date ("ask @alex 3 questions") stays in the title.
  title = title.replace(
    /\s*@(\w+)\s+(\d{1,2}(?::\d{2})?)\s*(am|pm)?/gi,
    (token, dateKeyword: string, timeStr: string, meridiem?: string) => {
      const baseDate = parseDateKeyword(dateKeyword);
      if (!baseDate || rejected.has(token.trim().toLowerCase())) return token;
      if (!reminderAt) {
        atSource = token.trim();
        const [h, m] = timeStr.split(':');
        let hours = parseInt(h, 10);
        const minutes = m ? parseInt(m, 10) : 0;
        const ampm = meridiem?.toLowerCase();

        // Handle AM/PM
        if (ampm === 'pm' && hours < 12) {
          hours += 12;
        } else if (ampm === 'am' && hours === 12) {
          hours = 0;
        }

        reminderAt = setMinutes(setHours(baseDate, hours), minutes);
      }
      return '';
    },
  );

  // 6. Repeats, dates and a time after them. An @reminder keeps its own time.
  // An @reminder already has its time, so no bare time is looked for.
  const schedule = findSchedule(hidePhrases(title, notDates), new Date(), { bareTime: !reminderAt });
  const phrases = schedule.phrases.filter(p => !(reminderAt && p.type === 'reminder'));
  const sources: NonNullable<ParsedQuickAdd['sources']> = {};
  for (const p of phrases) sources[p.type] = title.slice(p.start, p.end).trim();
  if (atSource) sources.reminder = atSource;
  for (const phrase of [...phrases].reverse()) {
    if (phrase.keep) continue;
    title = `${title.slice(0, phrase.start)} ${title.slice(phrase.end)}`;
  }
  const { dueDate } = schedule;
  const dueTime = !reminderAt && schedule.reminderAt ? format(schedule.reminderAt, 'HH:mm') : undefined;
  reminderAt ??= schedule.reminderAt;

  // Clean up extra whitespace in title
  title = title.replace(/\s+/g, ' ').trim();

  return {
    title,
    priority,
    categoryId,
    ...(tagIds.length > 0 && { tagIds }),
    dueDate,
    reminderAt,
    dueTime,
    recurrence: schedule.recurrence,
    duration,
    difficulty,
    ...(Object.keys(sources).length > 0 && { sources }),
  };
}

/**
 * Parse a date keyword into a Date object
 * @param keyword - Date keyword (today, tomorrow, monday, etc.)
 * @returns Date object or undefined if not recognized
 */
function parseDateKeyword(keyword: string): Date | undefined {
  const today = startOfDay(new Date());
  const lowerKeyword = keyword.toLowerCase();

  switch (lowerKeyword) {
    case 'today':
      return today;
    case 'tomorrow':
      return addDays(today, 1);
    case 'monday':
      return nextMonday(today);
    case 'tuesday':
      return nextTuesday(today);
    case 'wednesday':
      return nextWednesday(today);
    case 'thursday':
      return nextThursday(today);
    case 'friday':
      return nextFriday(today);
    case 'saturday':
      return nextSaturday(today);
    case 'sunday':
      return nextSunday(today);
    case 'next week':
      return nextMonday(today);
    case 'next month':
      return startOfMonth(addMonths(today, 1));
    default:
      return undefined;
  }
}

/**
 * Detect tokens in real-time for pill formatting
 * Returns all detected tokens with their positions and display values
 *
 * @param input - Raw user input string
 * @param categories - List of available categories for matching
 * @returns Array of detected tokens with positions
 */
export function detectTokens(input: string, categories: Category[]): DetectedToken[] {
  const tokens: DetectedToken[] = [];

  // 1. Detect priority: !h, !m, !l (at word boundaries)
  const priorityPattern = /!(high|medium|med|low|h|m|l)(?=\s|$)/gi;
  let match;
  while ((match = priorityPattern.exec(input)) !== null) {
    const priority = priorityFromCode(match[1]);
    const display = priority.charAt(0).toUpperCase() + priority.slice(1);

    // Color based on priority
    const color = priority === 'high'
      ? '#ef4444'  // red
      : priority === 'medium'
      ? '#f59e0b'  // amber
      : '#22c55e'; // green

    tokens.push({
      type: 'priority',
      start: match.index,
      end: match.index + match[0].length,
      raw: match[0],
      display,
      color,
      value: priority,
    });
  }

  // 2. Detect category: #name (at word boundaries)
  for (match of input.matchAll(HASH_TOKEN)) {
    const categoryName = match[1];
    const matchedCategory = categories.find(
      c => c.name.toLowerCase() === categoryName.toLowerCase()
    );

    if (matchedCategory) {
      tokens.push({
        type: 'category',
        start: match.index,
        end: match.index + match[0].length,
        raw: match[0],
        display: matchedCategory.name,
        color: matchedCategory.color,
        value: matchedCategory.id,
      });
    }
  }

  // 3. Detect difficulty: ^hard, ^medium, ^easy, ^h, ^m, ^e (at word boundaries)
  const difficultyPattern = /\^(hard|medium|easy|h|m|e)(?=\s|$)/gi;
  while ((match = difficultyPattern.exec(input)) !== null) {
    const code = match[1].toLowerCase();
    let difficulty: Difficulty;
    let display: string;
    let color: string;

    if (code === 'hard' || code === 'h') {
      difficulty = 'hard';
      display = 'Hard';
      color = '#ef4444'; // red
    } else if (code === 'medium' || code === 'm') {
      difficulty = 'medium';
      display = 'Medium';
      color = '#f59e0b'; // amber
    } else {
      difficulty = 'easy';
      display = 'Easy';
      color = '#22c55e'; // green
    }

    tokens.push({
      type: 'difficulty',
      start: match.index,
      end: match.index + match[0].length,
      raw: match[0],
      display,
      color,
      value: difficulty,
    });
  }

  // 4. Detect duration: *30m, *2h, *1h30m, *1.5h, *90 (at word boundaries)
  const durationPattern = /(?<!\S)\*(\d+(?:\.\d+)?)(h|m)?(\d+m)?(?=\s|$)/gi;
  while ((match = durationPattern.exec(input)) !== null) {
    const value = parseFloat(match[1]);
    const unit = match[2]?.toLowerCase();
    const extraMinutes = match[3];
    let minutes: number;

    if (unit === 'h') {
      minutes = Math.round(value * 60);
      if (extraMinutes) {
        const mins = parseInt(extraMinutes.replace('m', ''), 10);
        minutes += mins;
      }
    } else {
      minutes = Math.round(value);
    }

    // Format display
    const display = minutes >= 60
      ? `${Math.floor(minutes / 60)}h${minutes % 60 > 0 ? ` ${minutes % 60}m` : ''}`
      : `${minutes}m`;

    tokens.push({
      type: 'duration',
      start: match.index,
      end: match.index + match[0].length,
      raw: match[0],
      display,
      color: '#a855f7', // purple
      value: minutes,
    });
  }

  // 5. Detect reminder: @date time (more complex, skip for now in real-time)
  // This is complex because it has two parts - we'll handle it if user completes the pattern
  const reminderPattern = /@(\w+)\s+(\d{1,2}(?::\d{2})?)\s*(am|pm)?(?=\s|$)/gi;
  while ((match = reminderPattern.exec(input)) !== null) {
    const dateKeyword = match[1].toLowerCase();
    const timeStr = match[2];
    const ampm = match[3]?.toLowerCase();

    const baseDate = parseDateKeyword(dateKeyword);
    if (baseDate) {
      const timeParts = timeStr.split(':');
      let hours = parseInt(timeParts[0], 10);
      const minutes = timeParts.length > 1 ? parseInt(timeParts[1], 10) : 0;

      if (ampm === 'pm' && hours < 12) {
        hours += 12;
      } else if (ampm === 'am' && hours === 12) {
        hours = 0;
      }

      const reminderDate = setMinutes(setHours(baseDate, hours), minutes);

      // Format display
      const dateDisplay = dateKeyword.charAt(0).toUpperCase() + dateKeyword.slice(1);
      const timeDisplay = `${hours > 12 ? hours - 12 : hours === 0 ? 12 : hours}:${minutes.toString().padStart(2, '0')}${hours >= 12 ? 'pm' : 'am'}`;
      const display = `${dateDisplay} ${timeDisplay}`;

      tokens.push({
        type: 'reminder',
        start: match.index,
        end: match.index + match[0].length,
        raw: match[0],
        display,
        color: '#3b82f6', // blue
        value: reminderDate,
      });
    }
  }

  // 6. Dates, repeats and times, found the same way parseQuickAdd finds them: with the tokens
  //    above blanked out, so positions still match the input.
  let rest = input;
  for (const t of tokens) {
    rest = rest.slice(0, t.start) + ' '.repeat(t.end - t.start) + rest.slice(t.end);
  }
  const schedule = findSchedule(rest, new Date(), { bareTime: !tokens.some((t) => t.type === 'reminder') });
  const values = { dueDate: schedule.dueDate, reminder: schedule.reminderAt, recurrence: schedule.recurrence };
  for (const phrase of schedule.phrases) {
    tokens.push({
      type: phrase.type,
      start: phrase.start,
      end: phrase.end,
      raw: input.slice(phrase.start, phrase.end),
      display: phrase.label,
      color: phrase.type === 'reminder' ? '#3b82f6' : '#6b7280',
      value: values[phrase.type],
    });
  }

  // Sort tokens by start position
  return tokens.sort((a, b) => a.start - b.start);
}
