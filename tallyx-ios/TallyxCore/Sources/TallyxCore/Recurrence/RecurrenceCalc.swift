import Foundation
@_exported import DevsyncCore

// Port of `calculateNextDueDate` (src/lib/recurrence.ts) as pure Swift. The web version runs in the
// process's local time zone and reads the wall clock; here both are injected so the port is testable
// and the parity fixtures can pin them. Every quirk of the original is kept on purpose (the end-date
// comparison is between instants, a completion-relative base keeps its time of day, ...), because the
// device that completes a task must pick the same next date as the web.

public struct RecurrencePattern: Equatable, Sendable {
    public enum MonthDay: Equatable, Sendable { case day(Int), last }

    public var pattern: String          // daily | weekly | monthly | yearly
    public var interval: Int
    public var endDate: String?         // YYYY-MM-DD
    public var weekDays: [Int]?         // 0-6, Sunday = 0
    public var monthDay: MonthDay?
    public var baseOnCompletion: Bool?

    public init(pattern: String, interval: Int, endDate: String? = nil, weekDays: [Int]? = nil,
                monthDay: MonthDay? = nil, baseOnCompletion: Bool? = nil) {
        self.pattern = pattern
        self.interval = interval
        self.endDate = endDate
        self.weekDays = weekDays
        self.monthDay = monthDay
        self.baseOnCompletion = baseOnCompletion
    }

    /// The web's JSON form: absent parts are left out.
    public var json: JSON {
        var o: [Key: JSON] = ["pattern": .string(pattern), "interval": .number(Double(interval))]
        if let endDate { o["endDate"] = .string(endDate) }
        if let weekDays { o["weekDays"] = .array(weekDays.map { .number(Double($0)) }) }
        switch monthDay {
        case .day(let d): o["monthDay"] = .number(Double(d))
        case .last: o["monthDay"] = .string("last")
        case nil: break
        }
        if let baseOnCompletion { o["baseOnCompletion"] = .bool(baseOnCompletion) }
        return .object(o)
    }

    /// Reads the web's JSON form. nil when it is not an object with a pattern and an interval.
    public init?(json: JSON) {
        guard let o = json.objectValue, let p = o["pattern"]?.stringValue, let i = o["interval"]?.safeInt else { return nil }
        pattern = p
        interval = i
        endDate = o["endDate"]?.stringValue
        weekDays = o["weekDays"]?.arrayValue?.compactMap { $0.safeInt }
        if let m = o["monthDay"] {
            if m.stringValue == "last" { monthDay = .last } else if let d = m.safeInt { monthDay = .day(d) }
        }
        baseOnCompletion = o["baseOnCompletion"]?.boolValue
    }
}

public struct RecurrenceCalc {
    public let calendar: Calendar
    /// Stands in for `new Date()`; its calendar day is the earliest a next date may fall on.
    public let now: Date

    public init(calendar: Calendar, now: Date) {
        self.calendar = calendar
        self.now = now
    }

    // MARK: date-fns equivalents

    func parseDateString(_ s: String) -> Date? {
        let p = s.split(separator: "-", omittingEmptySubsequences: false).compactMap { Int($0) }
        guard p.count == 3 else { return nil }
        return calendar.date(from: DateComponents(year: p[0], month: p[1], day: p[2]))
    }

    func formatLocalDate(_ d: Date) -> String {
        let c = calendar.dateComponents([.year, .month, .day], from: d)
        return String(format: "%04d-%02d-%02d", c.year!, c.month!, c.day!)
    }

    func addDays(_ d: Date, _ n: Int) -> Date { calendar.date(byAdding: .day, value: n, to: d)! }
    func addWeeks(_ d: Date, _ n: Int) -> Date { addDays(d, 7 * n) }
    /// Clamps to the last day of a shorter month, as date-fns does.
    func addMonths(_ d: Date, _ n: Int) -> Date { calendar.date(byAdding: .month, value: n, to: d)! }
    func addYears(_ d: Date, _ n: Int) -> Date { addMonths(d, 12 * n) }

    func setDate(_ d: Date, _ day: Int) -> Date {
        var c = calendar.dateComponents([.year, .month, .hour, .minute, .second, .nanosecond], from: d)
        c.day = day
        return calendar.date(from: c)!
    }

    func lastDayOfMonth(_ d: Date) -> Date {
        let first = calendar.date(from: calendar.dateComponents([.year, .month], from: d))!
        let nextFirst = calendar.date(byAdding: .month, value: 1, to: first)!
        return calendar.date(byAdding: .day, value: -1, to: nextFirst)!   // midnight, like setHours(0,0,0,0)
    }

    func dayOfMonthCount(_ d: Date) -> Int { calendar.range(of: .day, in: .month, for: d)!.count }
    func getDay(_ d: Date) -> Int { calendar.component(.weekday, from: d) - 1 }

    // MARK: the port

    public func nextDueDate(currentDueDate: String?, completionDate: Date, pattern: RecurrencePattern) -> String? {
        if let end = pattern.endDate, let endDate = parseDateString(end) {
            if completionDate > endDate { return nil }
        }
        let baseDate: Date
        if pattern.baseOnCompletion == true || currentDueDate == nil {
            baseDate = completionDate
        } else {
            guard let d = parseDateString(currentDueDate!) else { return nil }
            baseDate = d
        }

        func step(_ from: Date) -> Date? {
            switch pattern.pattern {
            case "daily": return addDays(from, pattern.interval)
            case "weekly":
                if let wd = pattern.weekDays, !wd.isEmpty { return findNextWeekday(from, wd, pattern.interval) }
                return addWeeks(from, pattern.interval)
            case "monthly":
                switch pattern.monthDay {
                case .last: return lastDayOfMonth(addMonths(from, pattern.interval))
                case .day(let day) where day != 0:
                    let temp = addMonths(from, pattern.interval)
                    let target = min(day, dayOfMonthCount(temp))
                    return setDate(setDate(temp, 1), target)
                default: return addMonths(from, pattern.interval)
                }
            case "yearly": return addYears(from, pattern.interval)
            default: return nil
            }
        }

        guard var next = step(baseDate) else { return nil }
        let today = calendar.startOfDay(for: now)
        var guardCount = 0
        while next < today && guardCount < 1000 {
            guardCount += 1
            guard let n = step(next) else { break }
            next = n
        }
        if let end = pattern.endDate, let endDate = parseDateString(end), next > endDate { return nil }
        return formatLocalDate(next)
    }

    func findNextWeekday(_ base: Date, _ weekDays: [Int], _ interval: Int) -> Date {
        let sorted = weekDays.sorted()
        // Later in the same Sunday-to-Saturday week, else `interval` weeks on from this week.
        // (Measured from the base date: from a Saturday, "tomorrow" is already next week.)
        let day = getDay(base)
        for target in sorted where target > day {
            return addDays(base, target - day)
        }
        return addDays(addWeeks(addDays(base, -day), interval), sorted[0])
    }
}
