import Foundation

// Port of the web quick add parser (src/lib/quickAddParser.ts and quickAddSchedule.ts), which is the
// reference: the same text gives the same task on both. The shared cases are in
// TallyxTests/Fixtures/quick-add-parity.json. Change the two together.
//
// The rule throughout: text which is not clearly a token or a date stays in the title, and words
// leave the title only when what they say is used.
//
// Patterns spell out `[A-Za-z0-9_]` and `[0-9]` where the web has `\w` and `\d`: ICU's are Unicode.

public struct ParsedQuickAdd: Equatable, Sendable {
    public var title = ""
    public var priority: Priority?
    public var categoryId: String?
    /// From `#name` that is a tag and not a list.
    public var tagIds: [String] = []
    public var dueDate: Date?
    public var reminderAt: Date?
    /// HH:mm, from a time after a date or repeat.
    public var dueTime: String?
    public var recurrence: RecurrencePattern?
    public var duration: Int?
    public var difficulty: Difficulty?
    /// What was read as a date, a reminder or a repeat, so the user can say it is not one.
    public var dueDatePhrase: Phrase?
    public var reminderPhrase: Phrase?
    public var recurrencePhrase: Phrase?

    public struct Phrase: Equatable, Sendable {
        /// The typed words.
        public var source: String
        /// How to name them: "Friday", "every monday", "6pm".
        public var label: String
    }
}

public enum QuickAddParser {

    /// - Parameters:
    ///   - lists: `#name` picks the list of that name (any case).
    ///   - tags: `#name` adds the tag of that name when no list has it. Any other `#word` stays.
    ///   - ignoring: phrases the user said are not dates; they stay in the title.
    ///   - readsRepeats: false where a repeat cannot be saved; "every …" then stays in the title.
    public static func parse(_ input: String, lists: [(id: String, name: String)] = [], tags: [(id: String, name: String)] = [],
                             ignoring: Set<String> = [],
                             readsRepeats: Bool = true, now: Date = Date(), calendar: Calendar = .current) -> ParsedQuickAdd {
        var out = ParsedQuickAdd()
        let rejected = Set(ignoring.map { $0.lowercased() })
        let today = calendar.startOfDay(for: now)
        var title = replace(#"^\s*remind me to\s+"#, in: input) { _ in "" }

        // Priority: !h, !m, !l
        let priority = #"\s*!(high|medium|med|low|h|m|l)(?![A-Za-z0-9_])"#
        if let m = first(priority, title) {
            let code = m.group(1)!.lowercased()
            out.priority = code.hasPrefix("h") ? .high : code.hasPrefix("m") ? .medium : .low
            title = replace(priority, in: title) { _ in "" }
        }

        // #name: a list (the first named wins), else a tag
        title = replace(#"(?<!\S)#([\p{L}\p{M}\p{N}_\-]+)"#, in: title) { m in
            let name = m.group(1)!.lowercased()
            if let list = lists.first(where: { $0.name.lowercased() == name }) {
                if out.categoryId == nil { out.categoryId = list.id }
                return ""
            }
            guard let tag = tags.first(where: { $0.name.lowercased() == name }) else { return m.text }
            if !out.tagIds.contains(tag.id) { out.tagIds.append(tag.id) }
            return ""
        }

        // Difficulty: ^hard ^medium ^easy ^h ^m ^e
        let difficulty = #"\s*\^(hard|medium|easy|h|m|e)(?![A-Za-z0-9_])"#
        if let m = first(difficulty, title) {
            let code = m.group(1)!.lowercased()
            out.difficulty = code.hasPrefix("h") ? .hard : code.hasPrefix("m") ? .medium : .easy
            title = replace(difficulty, in: title) { _ in "" }
        }

        // Duration: *30m *2h *1h30m *1.5h *90
        if let m = first(#"(?<!\S)\*([0-9]+(?:\.[0-9]+)?)(h|m)?([0-9]+m)?(?![A-Za-z0-9_*])"#, title),
           let value = Double(m.group(1)!), value < 1_000_000 {
            if m.group(2)?.lowercased() == "h" {
                out.duration = Int((value * 60).rounded()) + (m.group(3).flatMap { Int($0.dropLast()) } ?? 0)
            } else {
                out.duration = Int(value.rounded())
            }
            title = replace(#"(?<!\S)\*[0-9]+(?:\.[0-9]+)?(?:h|m)?(?:[0-9]+m)?(?![A-Za-z0-9_*])"#, in: title) { _ in "" }
        }

        // Reminder: @day time
        var atSource: String?
        title = replace(#"\s*@([A-Za-z0-9_]+)\s+([0-9]{1,2}(?::[0-9]{2})?)\s*(am|pm)?"#, in: title) { m in
            let token = m.text.trimmingCharacters(in: .whitespacesAndNewlines)
            guard let base = atDay(m.group(1)!, today, calendar), !rejected.contains(token.lowercased()) else { return m.text }
            if out.reminderAt == nil {
                atSource = token
                let parts = m.group(2)!.split(separator: ":")
                var hours = Int(parts[0]) ?? 0
                let ampm = m.group(3)?.lowercased()
                if ampm == "pm" && hours < 12 { hours += 12 } else if ampm == "am" && hours == 12 { hours = 0 }
                out.reminderAt = at(base, hours, parts.count > 1 ? Int(parts[1]) ?? 0 : 0, calendar)
            }
            return ""
        }

        // Repeats, dates and a time after them. An @reminder keeps its own time.
        let schedule = findSchedule(hide(ignoring, in: title), readsRepeats: readsRepeats,
                                    bareTime: out.reminderAt == nil, now: now, calendar: calendar)
        let phrases = schedule.phrases.filter { !(out.reminderAt != nil && $0.kind == .reminder) }
        let ns = title as NSString
        for p in phrases {
            let found = ParsedQuickAdd.Phrase(source: ns.substring(with: p.range).trimmingCharacters(in: .whitespaces), label: p.label)
            switch p.kind {
            case .recurrence: out.recurrencePhrase = found
            case .dueDate: out.dueDatePhrase = found
            case .reminder: out.reminderPhrase = found
            }
        }
        if let atSource { out.reminderPhrase = .init(source: atSource, label: atSource) }
        for p in phrases.reversed() where !p.keep {
            title = (title as NSString).replacingCharacters(in: p.range, with: " ")
        }
        out.dueDate = schedule.dueDate
        if out.reminderAt == nil, let time = schedule.reminderAt {
            let c = calendar.dateComponents([.hour, .minute], from: time)
            out.dueTime = String(format: "%02d:%02d", c.hour!, c.minute!)
            out.reminderAt = time
        }
        out.recurrence = schedule.recurrence
        out.title = replace(#"\s+"#, in: title) { _ in " " }.trimmingCharacters(in: .whitespacesAndNewlines)
        return out
    }

    // MARK: - When (quickAddSchedule.ts)

    private struct Found {
        enum Kind { case recurrence, dueDate, reminder }
        var kind: Kind = .dueDate
        var range: NSRange
        var label: String
        var date: Date
        /// The words also belong to the title: they give the date and stay where they are.
        var keep = false
    }

    private struct Schedule {
        var dueDate: Date?
        var reminderAt: Date?
        var recurrence: RecurrencePattern?
        var phrases: [Found] = []
    }

    private static let weekdays = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"]
    private static let months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"]
    private static let weekday = "(?:" + weekdays.joined(separator: "|") + ")"
    private static let repeatDay = "(?:" + weekdays.joined(separator: "|") + "|mon|tues|tue|wed|thurs|thur|thu|fri|sat|sun)"
    private static let dayList = repeatDay + #"(?:(?:\s*,\s*(?:and\s+)?|\s+and\s+|\s*&\s*)"# + repeatDay + ")*"
    private static let month = "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)"
    private static let year = #"(?:,?\s+(20[0-9][0-9]))?"#
    /// Words allowed in front of a date; they are removed from the title with it.
    private static let lead = #"(?:(?<![A-Za-z0-9_])(on|by|due)\s+)?(?:(?<![A-Za-z0-9_])(?:next\s+)?"# + weekday + #",?\s+)?"#
    private static let notInsideBefore = #"(?<![A-Za-z0-9_/.\-])"#
    private static let notInsideAfter = #"(?![A-Za-z0-9_/%'’\-]|[.:,][0-9])"#
    private static let clock = #"(?:(1[0-2]|0?[1-9])(?::([0-5][0-9]))?\s?(am|pm)|([01][0-9]|2[0-3]):([0-5][0-9]))"#
    private static let time = #"^,?\s+(?:at\s+)?"# + clock + #"(?![A-Za-z0-9_:]|\s?[-–]\s?[0-9])"#
    /// A time with no date: only where it ends the text, apart from unused !, #, ^ and * words.
    private static let bareTime = #"(?<![-–]\s?)(?:,?\s+at|,)?\s+"# + clock + #"(?=(?:\s|[.,;!?]|[#!^*][A-Za-z0-9_]+)*$)"#

    private static func findSchedule(_ text: String, readsRepeats: Bool, bareTime readsBareTime: Bool,
                                     now: Date, calendar: Calendar) -> Schedule {
        let today = calendar.startOfDay(for: now)
        let repeated = findRepeat(text, today, calendar)
        // Hide the repeat from the date search, so its weekday is not read a second time. This also
        // holds where repeats are not read: "every monday" is then title, not a date.
        let rest = repeated.map { (text as NSString).replacingCharacters(in: $0.found.range, with: String(repeating: " ", count: $0.found.range.length)) } ?? text
        let repetition = readsRepeats ? repeated : nil
        let date = findMonthDay(rest, today, calendar)
            ?? findNumericDate(rest, today, calendar)
            ?? findOffset(rest, today, calendar)
            ?? findKeyword(rest, today, calendar)
            ?? findDayOfMonth(rest, today, calendar)

        var out = Schedule(dueDate: date?.date ?? repetition?.found.date)
        if let repetition { out.phrases.append(repetition.found) }
        if let date { out.phrases.append(date) }
        var timed: Found?
        if let due = out.dueDate {
            timed = date.flatMap { findTime(rest, NSMaxRange($0.range), due, calendar) }
                ?? repetition.flatMap { findTime(rest, NSMaxRange($0.found.range), due, calendar) }
        } else if readsBareTime && repeated == nil {
            timed = findBareTime(rest, now, calendar)
            if let timed { out.dueDate = calendar.startOfDay(for: timed.date) }
        }
        if let timed { out.phrases.append(timed); out.reminderAt = timed.date }
        out.recurrence = repetition?.recurrence
        // A typed date fixes the day of a monthly repeat, so the 31st does not drift after February.
        if out.recurrence?.pattern == "monthly", let date {
            out.recurrence?.monthDay = .day(calendar.component(.day, from: date.date))
        }
        out.phrases.sort { $0.range.location < $1.range.location }
        return out
    }

    /// "every day", "every 2 weeks", "every other month", "every week on monday", "every mon and thu".
    private static func findRepeat(_ text: String, _ today: Date, _ calendar: Calendar) -> (found: Found, recurrence: RecurrencePattern)? {
        let pattern = #"(?<![A-Za-z0-9_])every\s+(?:([0-9]{1,2}|other)\s+)?(?:(day|month|year)s?|weeks?(?:\s+on\s+("# + dayList + "))?|(" + dayList + #"))(?![A-Za-z0-9_'’\-])"#
        guard let m = first(pattern, text) else { return nil }
        let interval = m.group(1)?.lowercased() == "other" ? 2 : Int(m.group(1) ?? "1") ?? 1
        if interval < 1 { return nil }

        let weekDays = (m.group(3) ?? m.group(4)).map { list in
            Set(all(repeatDay, list.lowercased()).compactMap { d in weekdays.firstIndex { $0.hasPrefix(String(d.text.prefix(3))) } }).sorted()
        }
        let unit = m.group(2)?.lowercased()
        let kind = unit == "day" ? "daily" : unit == "month" ? "monthly" : unit == "year" ? "yearly" : "weekly"

        // The first occurrence: today, or for named weekdays the first one from today on.
        var date = today
        if let weekDays {
            while !weekDays.contains(calendar.component(.weekday, from: date) - 1) { date = add(.day, 1, to: date, calendar) }
        }
        return (Found(kind: .recurrence, range: m.range, label: m.text, date: date),
                RecurrencePattern(pattern: kind, interval: interval, weekDays: weekDays))
    }

    private static func add(_ component: Calendar.Component, _ value: Int, to date: Date, _ calendar: Calendar) -> Date {
        calendar.date(byAdding: component, value: value, to: date)!
    }

    private static func at(_ day: Date, _ hours: Int, _ minutes: Int, _ calendar: Calendar) -> Date {
        var c = calendar.dateComponents([.year, .month, .day], from: day)
        c.hour = hours
        c.minute = minutes
        return calendar.date(from: c)!
    }

    private static func exactDate(_ year: Int, _ month: Int, _ day: Int, _ calendar: Calendar) -> Date? {
        guard let date = calendar.date(from: DateComponents(year: year, month: month, day: day)) else { return nil }
        let c = calendar.dateComponents([.month, .day], from: date)
        return c.month == month && c.day == day ? date : nil
    }

    /// The soonest date with this month and day that is today or later (or in the year given).
    private static func calendarDate(_ month: Int, _ day: Int, _ year: Int?, _ today: Date, _ calendar: Calendar) -> Date? {
        // Eight years ahead covers the longest wait for a Feb 29.
        let now = calendar.component(.year, from: today)
        for y in year.map({ [$0] }) ?? Array(now..<now + 9) {
            if let date = exactDate(y, month, day, calendar), year != nil || date >= today { return date }
        }
        return nil
    }

    /// Nothing but punctuation follows the date (and its time, if it has one).
    private static func endsText(_ text: String, _ end: Int) -> Bool {
        var rest = (text as NSString).substring(from: end)
        if let m = first(time, rest) { rest = (rest as NSString).substring(from: NSMaxRange(m.range)) }
        return first(#"^[\s.,;!?]*$"#, rest) != nil
    }

    /// "dec 30", "30 dec", "December 30th, 2027".
    private static func findMonthDay(_ text: String, _ today: Date, _ calendar: Calendar) -> Found? {
        let monthFirst = month + #"\.?\s+([0-9]{1,2})(?:st|nd|rd|th)?"#
        let dayFirst = #"([0-9]{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?"# + month
        for m in all(lead + notInsideBefore + "(?:" + monthFirst + "|" + dayFirst + ")" + year + notInsideAfter, text) {
            let name = (m.group(2) ?? m.group(5))!.lowercased()
            // "may" and "march" are also verbs ("march 5 miles"): they need "on"/"by"/"due" or to end the text.
            if (name == "may" || name == "march") && m.group(1) == nil && !endsText(text, NSMaxRange(m.range)) { continue }
            guard let number = months.firstIndex(of: String(name.prefix(3))),
                  let date = calendarDate(number + 1, Int((m.group(3) ?? m.group(4))!)!, m.group(6).flatMap { Int($0) }, today, calendar)
            else { continue }
            return Found(range: m.range, label: m.text.trimmingCharacters(in: .whitespaces), date: date)
        }
        return nil
    }

    /// Fractions and sizes people type far more often than they type these dates.
    private static let commonFractions: Set<String> = ["1/2", "1/3", "2/3", "1/4", "3/4", "1/8", "3/8", "5/8", "7/8"]

    /// Month/day, US order. A date only after "on"/"by"/"due", or at the end of the text when it is
    /// not a common fraction.
    private static func findNumericDate(_ text: String, _ today: Date, _ calendar: Calendar) -> Found? {
        let pattern = lead + notInsideBefore + #"([0-9]{1,2})/([0-9]{1,2})(?:/(20[0-9][0-9]|[0-9][0-9]))?"# + notInsideAfter
        for m in all(pattern, text) {
            let monthText = m.group(2)!, dayText = m.group(3)!, yearText = m.group(4)
            if m.group(1) == nil && (!endsText(text, NSMaxRange(m.range))
                || (yearText == nil && commonFractions.contains("\(monthText)/\(dayText)"))) { continue }
            let number = Int(monthText)!
            if number < 1 || number > 12 { continue }
            let y = yearText.flatMap { Int($0.count == 2 ? "20" + $0 : $0) }
            guard let date = calendarDate(number, Int(dayText)!, y, today, calendar) else { continue }
            return Found(range: m.range, label: m.text.trimmingCharacters(in: .whitespaces), date: date)
        }
        return nil
    }

    /// "in 3 days", "in 2 weeks".
    private static func findOffset(_ text: String, _ today: Date, _ calendar: Calendar) -> Found? {
        guard let m = first(#"(?<![A-Za-z0-9_])in\s+([0-9]{1,3})\s+(day|week)s?(?![A-Za-z0-9_'’\-])"#, text) else { return nil }
        let days = Int(m.group(1)!)! * (m.group(2)!.lowercased() == "day" ? 1 : 7)
        return Found(range: m.range, label: m.text, date: add(.day, days, to: today, calendar))
    }

    /// today, tomorrow, weekday names, next week, next month. The first in this list wins.
    private static func findKeyword(_ text: String, _ today: Date, _ calendar: Calendar) -> Found? {
        let todayIndex = calendar.component(.weekday, from: today) - 1
        func upcoming(_ d: Int) -> Date { add(.day, (d - todayIndex + 6) % 7 + 1, to: today, calendar) }
        let nextMonth = add(.month, 1, to: today, calendar)
        var keywords: [(String, Date)] = [("today", today), ("tomorrow", add(.day, 1, to: today, calendar))]
        keywords += [1, 2, 3, 4, 5, 6, 0].map { (weekdays[$0], upcoming($0)) }
        keywords += [("next week", upcoming(1)),
                     ("next month", calendar.date(from: calendar.dateComponents([.year, .month], from: nextMonth))!)]

        let ns = text as NSString
        // "today"/"tomorrow" in the middle of a title, used only if nothing clearer is found.
        var inTitle: Found?
        for (keyword, date) in keywords {
            let isWeekday = weekdays.contains(keyword)
            // "next friday" is the coming Friday: "next" goes with it.
            let next = isWeekday ? #"(?:(?<![A-Za-z0-9_])next\s+)?"# : ""
            let pattern = #"(?:(?<![A-Za-z0-9_])on\s+)?"# + next + "(?<![A-Za-z0-9_])" + keyword + "(?![A-Za-z0-9_])"
            for m in all(pattern, text) {
                let end = NSMaxRange(m.range)
                if isWeekday && !readsAsDay(text, m, end) { continue }
                let label = keyword.split(separator: " ").map { $0.prefix(1).uppercased() + $0.dropFirst() }.joined(separator: " ")
                let found = Found(range: m.range, label: label, date: date)
                if keyword == "today" || keyword == "tomorrow" {
                    let after = ns.substring(from: end)
                    // "today's numbers" is about a day, not due on it.
                    if after.hasPrefix("'") || after.hasPrefix("’") { continue }
                    // "tomorrow call Bo" opens with a date; "Today Show tickets" opens with a name.
                    let opens = ns.substring(to: m.range.location).trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                        && after.range(of: #"^\s+\p{Lu}"#, options: .regularExpression) == nil
                    if !opens && !readsAsDay(text, m, end) {
                        if inTitle == nil { inTitle = found; inTitle?.keep = true }
                        continue
                    }
                }
                return found
            }
        }
        return inTitle
    }

    /// A weekday name is also part of many titles ("Friday Night Lights"). It is a date only after
    /// "on"/"by"/"due", before a time, or at the end of the text.
    private static func readsAsDay(_ text: String, _ m: Match, _ end: Int) -> Bool {
        let ns = text as NSString
        return first(#"^on\s"#, m.text) != nil
            || first(#"(?<![A-Za-z0-9_])(?:on|by|due)\s+$"#, ns.substring(to: m.range.location)) != nil
            || first(time, ns.substring(from: end)) != nil
            || endsText(text, end)
    }

    /// "the 19th", "on the 1st": the soonest date from today on with that day, skipping short months.
    private static func findDayOfMonth(_ text: String, _ today: Date, _ calendar: Calendar) -> Found? {
        let pattern = #"(?<![A-Za-z0-9_])(?:on\s+)?the\s+([0-9]{1,2})(st|nd|rd|th)?(?![A-Za-z0-9_])"# + notInsideAfter
        for m in all(pattern, text) {
            let n = Int(m.group(1)!)!
            if n < 1 || n > 31 { continue }
            var c = calendar.dateComponents([.year, .month], from: today)
            c.day = 1
            var anchor = calendar.date(from: c)!
            for _ in 0..<13 {
                let month = calendar.dateComponents([.year, .month], from: anchor)
                if let date = exactDate(month.year!, month.month!, n, calendar), date >= today {
                    return Found(range: m.range, label: "The \(n)\(m.group(2)?.lowercased() ?? "")", date: date)
                }
                anchor = add(.month, 1, to: anchor, calendar)
            }
        }
        return nil
    }

    private static func clockTime(_ m: Match, on day: Date, _ calendar: Calendar) -> Date {
        let hours = m.group(3).map { Int(m.group(1)!)! % 12 + ($0.lowercased() == "pm" ? 12 : 0) } ?? Int(m.group(4)!)!
        return at(day, hours, Int(m.group(2) ?? m.group(5) ?? "0")!, calendar)
    }

    private static func findTime(_ text: String, _ from: Int, _ day: Date, _ calendar: Calendar) -> Found? {
        guard let m = first(time, (text as NSString).substring(from: from)) else { return nil }
        return Found(kind: .reminder, range: NSRange(location: from, length: m.range.length),
                     label: m.text.trimmingCharacters(in: .whitespaces), date: clockTime(m, on: day, calendar))
    }

    /// The next time the clock reads this: today, or tomorrow once it has passed.
    private static func findBareTime(_ text: String, _ now: Date, _ calendar: Calendar) -> Found? {
        guard let m = first(bareTime, text) else { return nil }
        let today = calendar.startOfDay(for: now)
        var date = clockTime(m, on: today, calendar)
        if date <= now { date = clockTime(m, on: add(.day, 1, to: today, calendar), calendar) }
        let label = m.text.drop { $0 == "," }.trimmingCharacters(in: .whitespaces)
        return Found(kind: .reminder, range: m.range, label: label, date: date)
    }

    // MARK: - helpers

    private static func atDay(_ keyword: String, _ today: Date, _ calendar: Calendar) -> Date? {
        let word = keyword.lowercased()
        if word == "today" { return today }
        if word == "tomorrow" { return add(.day, 1, to: today, calendar) }
        guard let d = weekdays.firstIndex(of: word) else { return nil }
        return add(.day, (d - (calendar.component(.weekday, from: today) - 1) + 6) % 7 + 1, to: today, calendar)
    }

    /// Blank out phrases the user said are not dates, keeping positions.
    private static func hide(_ phrases: Set<String>, in text: String) -> String {
        phrases.reduce(text) { out, phrase in
            let pattern = "(?<![A-Za-z0-9_])" + NSRegularExpression.escapedPattern(for: phrase) + "(?![A-Za-z0-9_])"
            return replace(pattern, in: out) { String(repeating: "_", count: $0.range.length) }
        }
    }

    private struct Match {
        let result: NSTextCheckingResult
        let string: NSString
        var range: NSRange { result.range }
        var text: String { string.substring(with: result.range) }
        func group(_ i: Int) -> String? {
            let r = result.range(at: i)
            return r.location == NSNotFound ? nil : string.substring(with: r)
        }
    }

    /// Every match, ignoring case. The patterns are fixed or escaped, so they always compile.
    private static func all(_ pattern: String, _ text: String) -> [Match] {
        let regex = try! NSRegularExpression(pattern: pattern, options: [.caseInsensitive])
        let ns = text as NSString
        return regex.matches(in: text, range: NSRange(location: 0, length: ns.length)).map { Match(result: $0, string: ns) }
    }

    private static func first(_ pattern: String, _ text: String) -> Match? { all(pattern, text).first }

    private static func replace(_ pattern: String, in text: String, _ with: (Match) -> String) -> String {
        let found = all(pattern, text)
        var out = text as NSString
        // Right to left keeps the earlier ranges valid; `with` still sees the matches left to right.
        let replacements = found.map(with)
        for (m, new) in zip(found, replacements).reversed() { out = out.replacingCharacters(in: m.range, with: new) as NSString }
        return out as String
    }

}

/// What the person picked by hand, on top of what the typed text says. A pick wins (as on the web).
public struct QuickAddChoices: Sendable {
    /// nil: the date was not touched. `.some(nil)`: taken off.
    public var dueDate: Date??
    public var reminderAt: Date?
    public var priority: Priority?
    public var difficulty: Difficulty?
    public var duration: Int?
    /// nil: no list picked. `.some(nil)`: "No List".
    public var categoryId: String??
    /// The list being looked at; a typed #list beats it.
    public var defaultCategoryId: String?
    public var defaultDueToday = true
    public var isImportant = false
    public var notes: String?
    public var tagIds: [String] = []

    public init() {}

    public func draft(typed: String, parsed: ParsedQuickAdd, now: Date = Date(), calendar: Calendar = .current) -> TaskDraft {
        let today = calendar.startOfDay(for: now)
        var due = dueDate ?? parsed.dueDate ?? (defaultDueToday ? today : nil)
        if parsed.recurrence != nil && due == nil { due = today }
        // A picked date or reminder replaces what was typed, its time included.
        let typedTimeStands = dueDate == nil && (reminderAt == nil || reminderAt == parsed.reminderAt)
        // Text that is nothing but tokens and dates stays as the name: a task needs one.
        let title = parsed.title.isEmpty ? typed.trimmingCharacters(in: .whitespacesAndNewlines) : parsed.title
        return TaskDraft(
            title: title,
            notes: notes,
            dueDate: due,
            reminderAt: reminderAt ?? parsed.reminderAt,
            duration: duration ?? parsed.duration,
            priority: priority ?? parsed.priority ?? .none,
            difficulty: difficulty ?? parsed.difficulty,
            isImportant: isImportant,
            categoryId: categoryId ?? parsed.categoryId ?? defaultCategoryId,
            tagIds: tagIds + parsed.tagIds.filter { !tagIds.contains($0) },
            dueTime: typedTimeStands ? parsed.dueTime : nil,
            recurrence: parsed.recurrence
        )
    }
}
