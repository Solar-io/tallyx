import Foundation
import Testing
@testable import TallyxCore

@Test func everyOtherSaturdaySkipsAWeek() {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = TimeZone(identifier: "UTC")!
    let now = calendar.date(from: DateComponents(year: 2026, month: 12, day: 23))!
    let pattern = RecurrencePattern(pattern: "weekly", interval: 2, weekDays: [6])
    let next = RecurrenceCalc(calendar: calendar, now: now)
        .nextDueDate(currentDueDate: "2026-12-26", completionDate: now, pattern: pattern)
    #expect(next == "2027-01-09")
}
