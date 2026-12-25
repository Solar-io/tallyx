import Foundation

// MARK: - QuickAddDateParser
//
// Pure, Foundation-only natural-language date detector for the Quick Add title field.
// This is the iOS half of the cross-platform date-semantics contract defined in
// `docs/QUICKADD_ENHANCEMENTS_PLAN.md` §0. It MUST produce identical results to the
// web parser (`src/lib/quickAddParser.ts`) for the same input on the same day.
//
// Detected signals (date layer only — the `!h #cat ^diff *dur @rem` grammar is NOT
// handled here):
//   - keywords: today, tomorrow, monday..sunday, next week, next month
//   - day-of-month: `the Nth` / `on the Nth` (N = 1...31)
//
// Precedence (§0.6): all candidates are collected and the one with the EARLIEST start
// index in the string wins; ties break by keyword-list order (keyword over day-of-month).

/// A single resolved date detection within an input string.
struct DateDetection: Equatable {
    /// Resolved due date, normalized to start-of-day.
    let date: Date
    /// Matched phrase range in the ORIGINAL string (for highlight + strip).
    /// NOTE: `String.Index` ranges are invalidated when the string mutates — callers
    /// must re-run `detect` against the current string before stripping.
    let range: Range<String.Index>
    /// Human-readable label, e.g. "Today", "Next Week", "Friday", "The 19th".
    let display: String
}

enum QuickAddDateParser {

    // MARK: Public API

    /// Returns the single best (earliest-start) date detection, or nil.
    /// `now`/`calendar` are injectable for deterministic testing.
    /// `ignoring` holds phrases the user said are not dates ("Shop Black Friday"): they are
    /// blanked before the search, so they stay in the title. Web parity: `hidePhrases`.
    static func detect(in text: String, ignoring: Set<String> = [], now: Date = Date(), calendar: Calendar = .current) -> DateDetection? {
        if !ignoring.isEmpty {
            var hidden = text
            for phrase in ignoring {
                let pattern = "(?<!\\w)\(NSRegularExpression.escapedPattern(for: phrase))(?!\\w)"
                for match in matches(of: pattern, in: hidden).reversed() {
                    guard let range = Range(match.range, in: hidden) else { continue }
                    hidden.replaceSubrange(range, with: String(repeating: "_", count: match.range.length))
                }
            }
            // Same UTF-16 length, so the range found there is valid in the original.
            guard let found = detect(in: hidden, now: now, calendar: calendar),
                  let range = Range(NSRange(found.range, in: hidden), in: text) else { return nil }
            return DateDetection(date: found.date, range: range, display: found.display)
        }
        let today = calendar.startOfDay(for: now)
        var candidates: [(start: Int, order: Int, detection: DateDetection)] = []

        // --- Keyword candidates (order mirrors the web `detectTokens`: multi-word first) ---
        // (keyword, NSRegularExpression pattern, resolver, display, list-order index)
        for (idx, kw) in keywordTable.enumerated() {
            let found = matches(of: "\\b\(kw.pattern)\\b", in: text)
            guard let match = found.first(where: { !kw.isWeekday || readsAsDay($0.range, in: text) }) else { continue }
            guard let resolved = kw.resolve(today, calendar) else { continue }
            guard let range = Range(match.range, in: text) else { continue }
            let start = text.distance(from: text.startIndex, to: range.lowerBound)
            candidates.append((start, idx, DateDetection(date: resolved, range: range, display: kw.display)))
        }

        // --- Day-of-month candidate (`the Nth` / `on the Nth`) ---
        if let match = firstMatch(of: dayOfMonthPattern, in: text),
           let range = Range(match.range, in: text),
           let nRange = Range(match.range(at: 1), in: text),
           let n = Int(text[nRange]),
           n >= 1, n <= 31,
           let resolved = dayOfMonthDate(n, today: today, calendar) {
            let start = text.distance(from: text.startIndex, to: range.lowerBound)
            let phrase = String(text[range]).trimmingCharacters(in: .whitespaces)
            // day-of-month sorts AFTER keywords on a start-index tie (larger order index).
            candidates.append((start, keywordTable.count, DateDetection(date: resolved, range: range, display: titleCased(phrase))))
        }

        // Earliest start wins; tie → lower list-order index (keyword over day-of-month).
        return candidates
            .sorted { ($0.start, $0.order) < ($1.start, $1.order) }
            .first?
            .detection
    }

    /// Title with the matched phrase removed + whitespace collapsed + trimmed.
    /// Mirrors the web `title.replace(/\s+/g,' ').trim()`.
    static func strip(_ text: String, range: Range<String.Index>) -> String {
        var result = text
        result.removeSubrange(range)
        let collapsed = result.replacingOccurrences(
            of: "\\s+", with: " ", options: .regularExpression
        )
        return collapsed.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// Strips a leading Todoist-style "remind me to" capture phrase, leaving the task
    /// title. Leading-only by design: mid-title occurrences are task content, not a
    /// capture verb. Web parity: `quickAddParser.ts` step 0 (same day, same contract).
    static func stripReminderPhrase(_ text: String) -> String {
        guard let range = text.range(
            of: #"^\s*remind me to\s+"#,
            options: [.regularExpression, .caseInsensitive]
        ) else { return text }
        return String(text[range.upperBound...]).trimmingCharacters(in: .whitespaces)
    }

    // MARK: - Keyword table (§0.1 / §0.2 / §0.3)

    private struct Keyword {
        let pattern: String                                   // regex body (no \b)
        let display: String
        let resolve: (_ today: Date, _ cal: Calendar) -> Date?
        var isWeekday: Bool { pattern.hasSuffix("day") && pattern != "today" }
    }

    /// A weekday name is also part of many titles ("Friday Night Lights"). It is a date only after
    /// "on"/"by"/"due", before a time, or at the end of the text. Web parity: `readsAsDay`.
    private static func readsAsDay(_ match: NSRange, in text: String) -> Bool {
        guard let range = Range(match, in: text) else { return false }
        let before = String(text[..<range.lowerBound])
        let after = String(text[range.upperBound...])
        let time = #"^,?\s+(?:at\s+)?(?:(?:1[0-2]|0?[1-9])(?::[0-5]\d)?\s?(?:am|pm)|(?:[01]\d|2[0-3]):[0-5]\d)(?![\w:]|\s?[-–]\s?\d)"#
        return !matches(of: #"\b(?:on|by|due)\s+$"#, in: before).isEmpty
            || !matches(of: time, in: after).isEmpty
            || !matches(of: #"^[\s.,;!?]*$"#, in: after).isEmpty
    }

    /// Multi-word keywords come first so they win the start-index tie-break and so a
    /// substring like "next" in "next week" never short-circuits a single-word match.
    private static let keywordTable: [Keyword] = [
        Keyword(pattern: "next month", display: "Next Month") { today, cal in nextMonth(today, cal) },
        Keyword(pattern: "next week",  display: "Next Week")  { today, cal in nextWeekday(2, after: today, cal) },
        Keyword(pattern: "tomorrow",   display: "Tomorrow")   { today, cal in cal.date(byAdding: .day, value: 1, to: today) },
        Keyword(pattern: "today",      display: "Today")      { today, _ in today },
        Keyword(pattern: "sunday",     display: "Sunday")     { today, cal in nextWeekday(1, after: today, cal) },
        Keyword(pattern: "monday",     display: "Monday")     { today, cal in nextWeekday(2, after: today, cal) },
        Keyword(pattern: "tuesday",    display: "Tuesday")    { today, cal in nextWeekday(3, after: today, cal) },
        Keyword(pattern: "wednesday",  display: "Wednesday")  { today, cal in nextWeekday(4, after: today, cal) },
        Keyword(pattern: "thursday",   display: "Thursday")   { today, cal in nextWeekday(5, after: today, cal) },
        Keyword(pattern: "friday",     display: "Friday")     { today, cal in nextWeekday(6, after: today, cal) },
        Keyword(pattern: "saturday",   display: "Saturday")   { today, cal in nextWeekday(7, after: today, cal) },
    ]

    // MARK: - §0.2 nextWeekday (STRICT-after: same weekday → +7)

    /// targetWeekday: 1=Sun … 7=Sat (Calendar convention). `today` must be start-of-day.
    static func nextWeekday(_ targetWeekday: Int, after today: Date, _ cal: Calendar) -> Date? {
        let cur = cal.component(.weekday, from: today)
        var delta = (targetWeekday - cur + 7) % 7
        if delta == 0 { delta = 7 } // strict-after: same weekday = +7
        return cal.date(byAdding: .day, value: delta, to: today)
    }

    // MARK: - §0.3 next month (first day of next month)

    static func nextMonth(_ today: Date, _ cal: Calendar) -> Date? {
        guard let plusMonth = cal.date(byAdding: .month, value: 1, to: today) else { return nil }
        let comps = cal.dateComponents([.year, .month], from: plusMonth)
        return cal.date(from: comps)
    }

    // MARK: - §0.4 day-of-month (soonest future date whose day == N, short-month clamp)

    static func dayOfMonthDate(_ n: Int, today: Date, _ cal: Calendar) -> Date? {
        let todayDom = cal.component(.day, from: today)
        if n == todayDom { return today }
        guard var monthAnchor = (n > todayDom) ? today : cal.date(byAdding: .month, value: 1, to: today) else {
            return nil
        }
        for _ in 0..<12 {
            var comps = cal.dateComponents([.year, .month], from: monthAnchor)
            comps.day = n
            if let d = cal.date(from: comps),
               cal.component(.day, from: d) == n,        // rejects clamped/rolled short-month dates
               cal.startOfDay(for: d) >= today {
                return cal.startOfDay(for: d)
            }
            guard let advanced = cal.date(byAdding: .month, value: 1, to: monthAnchor) else { return nil }
            monthAnchor = advanced
        }
        return nil
    }

    // MARK: - §0.5 Day-of-month regex

    /// `\b(?:on\s+)?the\s+(\d{1,2})(?:st|nd|rd|th)?\b`, case-insensitive. Group 1 = digits.
    private static let dayOfMonthPattern = "\\b(?:on\\s+)?the\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b"

    // MARK: - Regex helpers

    private static func firstMatch(of pattern: String, in text: String) -> NSTextCheckingResult? {
        guard let regex = try? NSRegularExpression(pattern: pattern, options: [.caseInsensitive]) else {
            return nil
        }
        let nsRange = NSRange(text.startIndex..<text.endIndex, in: text)
        return regex.firstMatch(in: text, options: [], range: nsRange)
    }

    private static func matches(of pattern: String, in text: String) -> [NSTextCheckingResult] {
        guard let regex = try? NSRegularExpression(pattern: pattern, options: [.caseInsensitive]) else {
            return []
        }
        return regex.matches(in: text, options: [], range: NSRange(text.startIndex..<text.endIndex, in: text))
    }

    private static func titleCased(_ s: String) -> String {
        s.split(separator: " ")
            .map { word -> String in
                guard let first = word.first else { return String(word) }
                return first.uppercased() + word.dropFirst()
            }
            .joined(separator: " ")
    }
}
