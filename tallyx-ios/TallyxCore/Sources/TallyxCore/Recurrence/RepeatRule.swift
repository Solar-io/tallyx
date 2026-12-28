import Foundation

// The repeat rule outside the date arithmetic: what the phone's picker saves and its words, both the web's.

extension RecurrencePattern {
    /// What the web's repeat picker saves (`RecurrencePicker`): days only on a weekly rule, a day of the month only
    /// on a monthly one, and nothing for a part left alone.
    public var asPicked: RecurrencePattern {
        RecurrencePattern(pattern: pattern, interval: interval, endDate: endDate,
                          weekDays: pattern == "weekly" && weekDays?.isEmpty == false ? weekDays : nil,
                          monthDay: pattern == "monthly" ? monthDay : nil,
                          baseOnCompletion: baseOnCompletion == true ? true : nil)
    }

    /// The web's `describeRecurrence`, with the weekdays in the order of the week.
    public var words: String {
        func every(_ unit: String) -> String { interval == 1 ? "Every \(unit)" : "Every \(interval) \(unit)s" }
        switch pattern {
        case "daily": return every("day")
        case "weekly":
            let names = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]
            let days = (weekDays ?? []).filter(names.indices.contains).sorted().map { names[$0] }
            return days.isEmpty ? every("week") : "\(every("week")) on \(days.joined(separator: ", "))"
        case "monthly":
            switch monthDay {
            case .last: return "\(every("month")) on the last day"
            case .day(let n): return "\(every("month")) on the \(Self.ordinal(n))"
            case nil: return every("month")
            }
        case "yearly": return every("year")
        default: return "Repeats"
        }
    }

    public static func ordinal(_ n: Int) -> String {
        let suffix = (11...13).contains(n % 100) ? "th" : [1: "st", 2: "nd", 3: "rd"][n % 10] ?? "th"
        return "\(n)\(suffix)"
    }

    /// The day the next copy would be due if the task were completed at `completed`; nil when the end date
    /// comes first.
    public func next(due: Date?, completed: Date, calendar: Calendar = .current) -> Date? {
        let calc = RecurrenceCalc(calendar: calendar, now: completed)
        return calc.nextDueDate(currentDueDate: due.map(calc.formatLocalDate), completionDate: completed, pattern: self)
            .flatMap(calc.parseDateString)
    }

    /// `endDate` as a day in `calendar`.
    public func endDay(calendar: Calendar = .current) -> Date? {
        endDate.flatMap(RecurrenceCalc(calendar: calendar, now: Date()).parseDateString)
    }

    public mutating func end(on day: Date?, calendar: Calendar = .current) {
        endDate = day.map(RecurrenceCalc(calendar: calendar, now: Date()).formatLocalDate)
    }
}

extension TaskEntity {
    /// How the task repeats; nil when it does not.
    public var repeatPattern: RecurrencePattern? {
        recurrence.flatMap { try? JSON.parse($0) }.flatMap(RecurrencePattern.init(json:))
    }
}
