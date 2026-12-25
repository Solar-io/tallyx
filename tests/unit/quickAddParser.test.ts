import { describe, it, expect } from 'vitest';
import { parseQuickAdd, detectTokens } from '@/lib/quickAddParser';
import type { Category } from '@/types';

const mockCategories: Category[] = [
  { id: 'cat-1', name: 'Work', color: '#FF0000', userId: 'user-1', createdAt: new Date(), updatedAt: new Date(), sortOrder: 0, parentId: null, icon: null, depth: 0, path: 'cat-1', rev: 0 },
  { id: 'cat-2', name: 'Personal', color: '#00FF00', userId: 'user-1', createdAt: new Date(), updatedAt: new Date(), sortOrder: 1, parentId: null, icon: null, depth: 0, path: 'cat-2', rev: 0 },
  { id: 'cat-3', name: 'Shopping', color: '#0000FF', userId: 'user-1', createdAt: new Date(), updatedAt: new Date(), sortOrder: 2, parentId: null, icon: null, depth: 0, path: 'cat-3', rev: 0 },
];

describe('parseQuickAdd', () => {
  describe('priority parsing', () => {
    it.each([
      ['merge check task !high', 'merge check task', 'high'],
      ['merge check task !HIGH', 'merge check task', 'high'],
      ['merge check task !med', 'merge check task', 'medium'],
      ['merge check task !medium', 'merge check task', 'medium'],
      ['merge check task !low', 'merge check task', 'low'],
      ['!high merge check task', 'merge check task', 'high'],
      ['merge !low check task', 'merge check task', 'low'],
    ])('parses the long form in %j', (input, title, priority) => {
      const result = parseQuickAdd(input, []);
      expect(result.title).toBe(title);
      expect(result.priority).toBe(priority);
    });

    it('does not treat !highway as a priority', () => {
      const result = parseQuickAdd('take the !highway', []);
      expect(result.priority).toBeUndefined();
      expect(result.title).toBe('take the !highway');
    });

    it('detectTokens finds !high, !med and !low', () => {
      const t = detectTokens('a !high b !med c !low', []).filter((x) => x.type === 'priority');
      expect(t.map((x) => [x.raw, x.value])).toEqual([['!high', 'high'], ['!med', 'medium'], ['!low', 'low']]);
      expect(detectTokens('take the !highway', []).filter((x) => x.type === 'priority')).toEqual([]);
    });

    it('should parse !h as high priority', () => {
      const result = parseQuickAdd('Buy groceries !h', []);
      expect(result.title).toBe('Buy groceries');
      expect(result.priority).toBe('high');
    });

    it('should parse !m as medium priority', () => {
      const result = parseQuickAdd('Review code !m', []);
      expect(result.title).toBe('Review code');
      expect(result.priority).toBe('medium');
    });

    it('should parse !l as low priority', () => {
      const result = parseQuickAdd('Clean desk !l', []);
      expect(result.title).toBe('Clean desk');
      expect(result.priority).toBe('low');
    });

    it('should be case insensitive for priority', () => {
      const result = parseQuickAdd('Task !H', []);
      expect(result.priority).toBe('high');
    });
  });

  describe('category parsing', () => {
    it('should match category by name (case-insensitive)', () => {
      const result = parseQuickAdd('Meeting #work', mockCategories);
      expect(result.title).toBe('Meeting');
      expect(result.categoryId).toBe('cat-1');
    });

    it('should match category with different case', () => {
      const result = parseQuickAdd('Meeting #WORK', mockCategories);
      expect(result.categoryId).toBe('cat-1');
    });

    it('should keep an unmatched #word in the title', () => {
      const result = parseQuickAdd('Meeting #unknown', mockCategories);
      expect(result.title).toBe('Meeting #unknown');
      expect(result.categoryId).toBeUndefined();
    });
  });

  describe('difficulty parsing', () => {
    it('should parse ^hard', () => {
      const result = parseQuickAdd('Write report ^hard', []);
      expect(result.title).toBe('Write report');
      expect(result.difficulty).toBe('hard');
    });

    it('should parse ^h shorthand', () => {
      const result = parseQuickAdd('Write report ^h', []);
      expect(result.difficulty).toBe('hard');
    });

    it('should parse ^medium', () => {
      const result = parseQuickAdd('Review docs ^medium', []);
      expect(result.difficulty).toBe('medium');
    });

    it('should parse ^e shorthand for easy', () => {
      const result = parseQuickAdd('Simple task ^e', []);
      expect(result.difficulty).toBe('easy');
    });
  });

  describe('duration parsing', () => {
    it('should parse *30m as 30 minutes', () => {
      const result = parseQuickAdd('Quick call *30m', []);
      expect(result.title).toBe('Quick call');
      expect(result.duration).toBe(30);
    });

    it('should parse *2h as 120 minutes', () => {
      const result = parseQuickAdd('Long meeting *2h', []);
      expect(result.duration).toBe(120);
    });

    it('should parse plain number as minutes', () => {
      const result = parseQuickAdd('Task *45', []);
      expect(result.duration).toBe(45);
    });

    it('should parse *1h30m as 90 minutes', () => {
      const result = parseQuickAdd('Workshop *1h30m', []);
      expect(result.duration).toBe(90);
    });

    it('should parse *1.5h as 90 minutes', () => {
      const result = parseQuickAdd('Workshop *1.5h', []);
      expect(result.duration).toBe(90);
    });
  });

  describe('due date parsing', () => {
    it('should parse today', () => {
      const result = parseQuickAdd('Do this today', []);
      expect(result.title).toBe('Do this');
      expect(result.dueDate).toBeDefined();
      const today = new Date();
      expect(result.dueDate?.toDateString()).toBe(today.toDateString());
    });

    it('should parse tomorrow', () => {
      const result = parseQuickAdd('Call mom tomorrow', []);
      expect(result.title).toBe('Call mom');
      expect(result.dueDate).toBeDefined();
      const tomorrow = new Date();
      tomorrow.setDate(tomorrow.getDate() + 1);
      expect(result.dueDate?.toDateString()).toBe(tomorrow.toDateString());
    });

    it('should parse day names', () => {
      const result = parseQuickAdd('Dentist friday', []);
      expect(result.title).toBe('Dentist');
      expect(result.dueDate).toBeDefined();
      expect(result.dueDate?.getDay()).toBe(5); // Friday is day 5
    });

    it('should parse next week', () => {
      const result = parseQuickAdd('Plan trip next week', []);
      expect(result.title).toBe('Plan trip');
      expect(result.dueDate).toBeDefined();
      expect(result.dueDate?.getDay()).toBe(1); // Monday is day 1
    });
  });

  describe('reminder parsing', () => {
    it('should parse @tomorrow 9am', () => {
      const result = parseQuickAdd('Dentist @tomorrow 9am', []);
      expect(result.title).toBe('Dentist');
      expect(result.reminderAt).toBeDefined();
      expect(result.reminderAt?.getHours()).toBe(9);
      expect(result.reminderAt?.getMinutes()).toBe(0);
    });

    it('should parse @friday 2pm', () => {
      const result = parseQuickAdd('Meeting @friday 2pm', []);
      expect(result.reminderAt).toBeDefined();
      expect(result.reminderAt?.getHours()).toBe(14);
      expect(result.reminderAt?.getDay()).toBe(5);
    });

    it('should parse time with minutes', () => {
      const result = parseQuickAdd('Call @today 3:30pm', []);
      expect(result.reminderAt?.getHours()).toBe(15);
      expect(result.reminderAt?.getMinutes()).toBe(30);
    });
  });

  describe('combined parsing', () => {
    it('should parse multiple tokens', () => {
      const result = parseQuickAdd('Buy milk !h #shopping tomorrow *30m ^e', mockCategories);
      expect(result.title).toBe('Buy milk');
      expect(result.priority).toBe('high');
      expect(result.categoryId).toBe('cat-3');
      expect(result.dueDate).toBeDefined();
      expect(result.duration).toBe(30);
      expect(result.difficulty).toBe('easy');
    });

    it('should handle tokens in any order', () => {
      const result = parseQuickAdd('#work ^hard !h Write report *2h tomorrow', mockCategories);
      expect(result.title).toBe('Write report');
      expect(result.priority).toBe('high');
      expect(result.categoryId).toBe('cat-1');
      expect(result.difficulty).toBe('hard');
      expect(result.duration).toBe(120);
      expect(result.dueDate).toBeDefined();
    });
  });

  describe('edge cases', () => {
    it('should return input as title when no tokens', () => {
      const result = parseQuickAdd('Simple task', []);
      expect(result.title).toBe('Simple task');
      expect(result.priority).toBeUndefined();
      expect(result.categoryId).toBeUndefined();
      expect(result.dueDate).toBeUndefined();
    });

    it('should handle empty input', () => {
      const result = parseQuickAdd('', []);
      expect(result.title).toBe('');
    });

    it('should clean up extra whitespace', () => {
      const result = parseQuickAdd('  Buy   groceries   !h  ', []);
      expect(result.title).toBe('Buy groceries');
    });
  });

  describe('day-of-month parsing', () => {
    const dom = (d: Date) => d.getDate();
    const startOfToday = () => new Date(new Date().setHours(0, 0, 0, 0));

    it('N after today this month → this month, day N', () => {
      const today = new Date();
      // a day still ahead this month, safe for all months (<= 28)
      const n = Math.min(28, today.getDate() + 1);
      const r = parseQuickAdd(`Pay rent on the ${n}th`, []);
      expect(r.title).toBe('Pay rent');
      expect(r.dueDate).toBeDefined();
      expect(dom(r.dueDate!)).toBe(n);
      expect(r.dueDate! >= startOfToday()).toBe(true);
    });

    it('N before today → next month, day N', () => {
      const today = new Date();
      // only meaningful when today's dom > 1
      const n = today.getDate() > 1 ? today.getDate() - 1 : 1;
      const r = parseQuickAdd(`Bill the ${n}th`, []);
      expect(r.dueDate).toBeDefined();
      if (today.getDate() > 1) {
        expect(dom(r.dueDate!)).toBe(n);
        // strictly in the future (next month) since n < today's dom
        expect(r.dueDate! > today).toBe(true);
      }
    });

    it('N == today → today', () => {
      const today = new Date();
      const n = today.getDate();
      const r = parseQuickAdd(`Do it the ${n}th`, []);
      expect(r.dueDate).toBeDefined();
      expect(r.dueDate?.toDateString()).toBe(today.toDateString());
    });

    it('handles "on the" prefix', () => {
      const r = parseQuickAdd('Renew on the 21st', []);
      expect(r.dueDate).toBeDefined();
      expect(dom(r.dueDate!)).toBe(21);
      expect(r.title).toBe('Renew');
    });

    it('supports 1st/2nd/3rd ordinals', () => {
      expect(dom(parseQuickAdd('A the 1st', []).dueDate!)).toBe(1);
      expect(dom(parseQuickAdd('B the 2nd', []).dueDate!)).toBe(2);
      expect(dom(parseQuickAdd('C the 3rd', []).dueDate!)).toBe(3);
    });

    it('ignores out-of-range N (32)', () => {
      const r = parseQuickAdd('Nope the 32nd', []);
      expect(r.dueDate).toBeUndefined();
    });

    it('keyword wins over day-of-month when both present', () => {
      const r = parseQuickAdd('Do it tomorrow the 19th', []);
      expect(r.dueDate).toBeDefined();
      const tomorrow = new Date();
      tomorrow.setDate(tomorrow.getDate() + 1);
      // keyword (tomorrow) resolves the dueDate, "the 19th" is left in the title
      expect(r.dueDate?.toDateString()).toBe(tomorrow.toDateString());
      expect(r.dueDate?.getDate()).not.toBe(19);
    });
  });

  describe('remind-me-to phrase stripping', () => {
    it('strips a leading "remind me to" from the title', () => {
      const result = parseQuickAdd('remind me to call the dentist', []);
      expect(result.title).toBe('call the dentist');
    });

    it('is case-insensitive', () => {
      const result = parseQuickAdd('Remind Me To file expenses', []);
      expect(result.title).toBe('file expenses');
    });

    it('composes with a trailing date keyword', () => {
      const result = parseQuickAdd('remind me to call mom tomorrow', []);
      expect(result.title).toBe('call mom');
      expect(result.dueDate).toBeDefined();
      const tomorrow = new Date();
      tomorrow.setDate(tomorrow.getDate() + 1);
      expect(result.dueDate!.toDateString()).toBe(tomorrow.toDateString());
    });

    it('composes with tokens after stripping', () => {
      const result = parseQuickAdd('remind me to write review #work !h', mockCategories);
      expect(result.title).toBe('write review');
      expect(result.categoryId).toBe('cat-1');
      expect(result.priority).toBe('high');
    });

    it('does NOT strip the phrase mid-title', () => {
      const result = parseQuickAdd('Email Alex to remind me to file', []);
      expect(result.title).toBe('Email Alex to remind me to file');
    });

    it('leaves a bare "remind me" (no "to") untouched', () => {
      const result = parseQuickAdd('remind me', []);
      expect(result.title).toBe('remind me');
    });
  });
});

describe('detectTokens', () => {
  describe('priority tokens', () => {
    it('should detect !h with red color', () => {
      const tokens = detectTokens('Task !h', []);
      expect(tokens).toHaveLength(1);
      expect(tokens[0].type).toBe('priority');
      expect(tokens[0].display).toBe('High');
      expect(tokens[0].color).toBe('#ef4444'); // red
      expect(tokens[0].value).toBe('high');
    });

    it('should detect !m with amber color', () => {
      const tokens = detectTokens('Task !m', []);
      expect(tokens).toHaveLength(1);
      expect(tokens[0].type).toBe('priority');
      expect(tokens[0].display).toBe('Medium');
      expect(tokens[0].color).toBe('#f59e0b'); // amber
      expect(tokens[0].value).toBe('medium');
    });

    it('should detect !l with green color', () => {
      const tokens = detectTokens('Task !l', []);
      expect(tokens).toHaveLength(1);
      expect(tokens[0].type).toBe('priority');
      expect(tokens[0].display).toBe('Low');
      expect(tokens[0].color).toBe('#22c55e'); // green
      expect(tokens[0].value).toBe('low');
    });

    it('should be case insensitive for priority', () => {
      const tokens = detectTokens('Task !H', []);
      expect(tokens).toHaveLength(1);
      expect(tokens[0].value).toBe('high');
    });
  });

  describe('category tokens', () => {
    it('should detect category when it exists', () => {
      const tokens = detectTokens('Meeting #Work', mockCategories);
      expect(tokens).toHaveLength(1);
      expect(tokens[0].type).toBe('category');
      expect(tokens[0].display).toBe('Work');
      expect(tokens[0].color).toBe('#FF0000'); // category color
      expect(tokens[0].value).toBe('cat-1');
    });

    it('should be case insensitive for category matching', () => {
      const tokens = detectTokens('Meeting #work', mockCategories);
      expect(tokens).toHaveLength(1);
      expect(tokens[0].display).toBe('Work');
    });

    it('should NOT detect category when it does not exist', () => {
      const tokens = detectTokens('Meeting #unknown', mockCategories);
      // Should return empty since unknown category doesn't match
      expect(tokens).toHaveLength(0);
    });
  });

  describe('difficulty tokens', () => {
    it('should detect ^hard with red color', () => {
      const tokens = detectTokens('Task ^hard', []);
      expect(tokens).toHaveLength(1);
      expect(tokens[0].type).toBe('difficulty');
      expect(tokens[0].display).toBe('Hard');
      expect(tokens[0].color).toBe('#ef4444'); // red
      expect(tokens[0].value).toBe('hard');
    });

    it('should detect ^e shorthand for easy with green color', () => {
      const tokens = detectTokens('Task ^e', []);
      expect(tokens).toHaveLength(1);
      expect(tokens[0].display).toBe('Easy');
      expect(tokens[0].color).toBe('#22c55e'); // green
      expect(tokens[0].value).toBe('easy');
    });

    it('should detect ^m shorthand for medium with amber color', () => {
      const tokens = detectTokens('Task ^m', []);
      expect(tokens).toHaveLength(1);
      expect(tokens[0].display).toBe('Medium');
      expect(tokens[0].color).toBe('#f59e0b'); // amber
    });

    it('should be case insensitive for difficulty', () => {
      const tokens = detectTokens('Task ^HARD', []);
      expect(tokens).toHaveLength(1);
      expect(tokens[0].value).toBe('hard');
    });
  });

  describe('duration tokens', () => {
    it('should detect *30m as 30 minutes', () => {
      const tokens = detectTokens('Call *30m', []);
      expect(tokens).toHaveLength(1);
      expect(tokens[0].type).toBe('duration');
      expect(tokens[0].display).toBe('30m');
      expect(tokens[0].value).toBe(30);
    });

    it('should detect *2h as 120 minutes with hour display', () => {
      const tokens = detectTokens('Meeting *2h', []);
      expect(tokens).toHaveLength(1);
      expect(tokens[0].display).toBe('2h');
      expect(tokens[0].value).toBe(120);
    });

    it('should detect *1h30m as 90 minutes with combined display', () => {
      const tokens = detectTokens('Workshop *1h30m', []);
      expect(tokens).toHaveLength(1);
      expect(tokens[0].display).toBe('1h 30m');
      expect(tokens[0].value).toBe(90);
    });

    it('should detect *90 as 90 minutes with hour display', () => {
      const tokens = detectTokens('Task *90', []);
      expect(tokens).toHaveLength(1);
      expect(tokens[0].display).toBe('1h 30m');
      expect(tokens[0].value).toBe(90);
    });

    it('should detect *15 as 15 minutes', () => {
      const tokens = detectTokens('Quick call *15', []);
      expect(tokens).toHaveLength(1);
      expect(tokens[0].display).toBe('15m');
      expect(tokens[0].value).toBe(15);
    });
  });

  describe('date keyword tokens', () => {
    it('should detect today', () => {
      const tokens = detectTokens('Do this today', []);
      expect(tokens).toHaveLength(1);
      expect(tokens[0].type).toBe('dueDate');
      expect(tokens[0].display).toBe('Today');
      expect(tokens[0].value).toBeInstanceOf(Date);
    });

    it('should detect tomorrow', () => {
      const tokens = detectTokens('Call mom tomorrow', []);
      expect(tokens).toHaveLength(1);
      expect(tokens[0].type).toBe('dueDate');
      expect(tokens[0].display).toBe('Tomorrow');
    });

    it('should detect day names like monday', () => {
      const tokens = detectTokens('Meeting monday', []);
      expect(tokens).toHaveLength(1);
      expect(tokens[0].display).toBe('Monday');
      expect((tokens[0].value as Date).getDay()).toBe(1);
    });

    it('should detect next week', () => {
      const tokens = detectTokens('Plan next week', []);
      expect(tokens).toHaveLength(1);
      expect(tokens[0].display).toBe('Next Week');
    });
  });

  describe('reminder tokens', () => {
    it('should detect @tomorrow 9am', () => {
      const tokens = detectTokens('Dentist @tomorrow 9am', []);
      // Note: May also detect "tomorrow" as a separate dueDate token
      const reminderToken = tokens.find(t => t.type === 'reminder');
      expect(reminderToken).toBeDefined();
      expect(reminderToken!.display).toContain('Tomorrow');
      const reminderDate = reminderToken!.value as Date;
      expect(reminderDate.getHours()).toBe(9);
    });

    it('should detect @friday 2pm', () => {
      const tokens = detectTokens('Meeting @friday 2pm', []);
      const reminderToken = tokens.find(t => t.type === 'reminder');
      expect(reminderToken).toBeDefined();
      const reminderDate = reminderToken!.value as Date;
      expect(reminderDate.getHours()).toBe(14);
      expect(reminderDate.getDay()).toBe(5);
    });

    it('should detect @today 3:30pm with minutes', () => {
      const tokens = detectTokens('Call @today 3:30pm', []);
      const reminderToken = tokens.find(t => t.type === 'reminder');
      expect(reminderToken).toBeDefined();
      const reminderDate = reminderToken!.value as Date;
      expect(reminderDate.getHours()).toBe(15);
      expect(reminderDate.getMinutes()).toBe(30);
    });
  });

  describe('token ordering', () => {
    it('should return tokens sorted by start position', () => {
      const tokens = detectTokens('!h Task ^hard *30m', []);
      expect(tokens.length).toBeGreaterThanOrEqual(3);
      // Verify sorted by start position
      for (let i = 1; i < tokens.length; i++) {
        expect(tokens[i].start).toBeGreaterThanOrEqual(tokens[i - 1].start);
      }
    });

    it('should include start and end positions for each token', () => {
      const input = 'Buy groceries !h';
      const tokens = detectTokens(input, []);
      expect(tokens).toHaveLength(1);
      expect(tokens[0].start).toBe(14); // !h starts at position 14
      expect(tokens[0].end).toBe(16); // !h ends at position 16
      expect(input.substring(tokens[0].start, tokens[0].end)).toBe('!h');
    });
  });

  describe('edge cases', () => {
    it('should return empty array for empty input', () => {
      const tokens = detectTokens('', []);
      expect(tokens).toHaveLength(0);
    });

    it('should return empty array when no tokens found', () => {
      const tokens = detectTokens('Simple task with no tokens', []);
      expect(tokens).toHaveLength(0);
    });

    it('should detect multiple different token types', () => {
      const tokens = detectTokens('Buy milk !h #Shopping *30m ^e tomorrow', mockCategories);
      // Should have: priority (!h), category (#Shopping), duration (*30m), difficulty (^e), dueDate (tomorrow)
      expect(tokens).toHaveLength(5);

      const types = tokens.map(t => t.type);
      expect(types).toContain('priority');
      expect(types).toContain('category');
      expect(types).toContain('duration');
      expect(types).toContain('difficulty');
      expect(types).toContain('dueDate');
    });

    it('should not detect tokens that are part of words', () => {
      // !h in the middle of a word should not match
      const tokens = detectTokens('hashtag', []);
      expect(tokens).toHaveLength(0);
    });

    it('should include raw text for each token', () => {
      const tokens = detectTokens('Task !h #Work', mockCategories);
      expect(tokens).toHaveLength(2);
      expect(tokens.find(t => t.type === 'priority')?.raw).toBe('!h');
      expect(tokens.find(t => t.type === 'category')?.raw).toBe('#Work');
    });
  });

  describe('detectTokens day-of-month', () => {
    it('detects "on the 19th" as a gray dueDate token', () => {
      const tokens = detectTokens('Pay on the 19th', []);
      const t = tokens.find(x => x.type === 'dueDate');
      expect(t).toBeDefined();
      expect(t!.color).toBe('#6b7280'); // gray
      expect(t!.display).toBe('The 19th');
      expect((t!.value as Date).getDate()).toBe(19);
    });

    it('detects bare "the 21st" (no "on" prefix)', () => {
      const tokens = detectTokens('Renew the 21st', []);
      const t = tokens.find(x => x.type === 'dueDate');
      expect(t).toBeDefined();
      expect(t!.display).toBe('The 21st');
      expect((t!.value as Date).getDate()).toBe(21);
    });

    it('emits no day-of-month token for out-of-range N (32)', () => {
      const tokens = detectTokens('Nope the 32nd', []);
      expect(tokens.filter(x => x.type === 'dueDate')).toHaveLength(0);
    });

    it('keyword wins over day-of-month when both present', () => {
      const tokens = detectTokens('Do it tomorrow the 19th', []);
      const due = tokens.filter(x => x.type === 'dueDate');
      expect(due).toHaveLength(1);
      expect(due[0].display).toBe('Tomorrow');
    });
  });
});

// ── Quick add must not eat words ────────────────────────────────────────────

describe('parseQuickAdd keeps what is not a token', () => {
  const lists = [{ id: 'cat-work', name: 'Work', color: '#000000' }] as unknown as Category[];

  it('keeps a #word that is not a list', () => {
    const parsed = parseQuickAdd('Fix bug #42 in parser', lists);
    expect(parsed.title).toBe('Fix bug #42 in parser');
    expect(parsed.categoryId).toBeUndefined();
  });

  it('takes the list it knows and keeps the other #words, in either order', () => {
    expect(parseQuickAdd('Fix bug #42 #work', lists)).toMatchObject({ title: 'Fix bug #42', categoryId: 'cat-work' });
    expect(parseQuickAdd('#Work ship #launch', lists)).toMatchObject({ title: 'ship #launch', categoryId: 'cat-work' });
  });

  it('does not read a list name inside or at the start of a longer word', () => {
    expect(parseQuickAdd('Read issue#work and #work-life notes', lists)).toMatchObject({
      title: 'Read issue#work and #work-life notes', categoryId: undefined,
    });
    expect(detectTokens('Read issue#work and #work-life notes', lists)).toEqual([]);
  });

  it('keeps "@word number" when the word is not a date, and still reads a real reminder after it', () => {
    expect(parseQuickAdd('Ask @alex 3 questions', lists).title).toBe('Ask @alex 3 questions');
    const parsed = parseQuickAdd('Ask @alex 3 questions @tomorrow 9am', lists);
    expect(parsed.title).toBe('Ask @alex 3 questions');
    expect(parsed.reminderAt?.getHours()).toBe(9);
  });
});

describe('that is not a date', () => {
  it('names the words each date came from', () => {
    expect(parseQuickAdd('Shop Black Friday', []).sources).toEqual({ dueDate: 'Friday' });
    expect(parseQuickAdd('gym on friday 7am', []).sources).toEqual({ dueDate: 'on friday', reminder: '7am' });
    expect(parseQuickAdd('buy milk', []).sources).toBeUndefined();
  });

  it.each([
    ['Shop Black Friday', ['Friday']],
    ['Read every day', ['every day']],
    ['Watch The Day After Tomorrow', ['Tomorrow']],
    ['Reply to @tomorrow 9am', ['@tomorrow 9am']],
  ])('keeps %j whole once rejected', (input, rejected) => {
    const result = parseQuickAdd(input, [], rejected);
    expect(result.title).toBe(input);
    expect(result.dueDate).toBeUndefined();
    expect(result.reminderAt).toBeUndefined();
    expect(result.recurrence).toBeUndefined();
  });

  it('still reads a real date elsewhere in the same text', () => {
    const result = parseQuickAdd('Shop Black Friday deals dec 30', [], ['dec 30']);
    expect(result.title).toBe('Shop Black Friday deals dec 30');
    const other = parseQuickAdd('Call about May 5 tomorrow', [], ['May 5']);
    expect(other.title).toBe('Call about May 5');
    expect(other.sources).toEqual({ dueDate: 'tomorrow' });
  });
});
