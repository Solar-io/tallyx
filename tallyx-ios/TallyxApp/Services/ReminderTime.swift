import Foundation

/// When a reminder rings. iOS rings on the minute, so the seconds of a time do not count.
enum ReminderTime {
    /// Where the switch starts: an hour ahead, as in the add sheet.
    static func start(now: Date = Date(), calendar: Calendar = .current) -> Date {
        minute(now.addingTimeInterval(3600), calendar)
    }

    /// Too late to ring. The current minute counts: its start has gone by.
    static func hasPassed(_ time: Date, now: Date = Date(), calendar: Calendar = .current) -> Bool {
        minute(time, calendar) <= now
    }

    private static func minute(_ date: Date, _ calendar: Calendar) -> Date {
        calendar.dateInterval(of: .minute, for: date)?.start ?? date
    }
}
