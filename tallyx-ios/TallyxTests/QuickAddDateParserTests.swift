import XCTest
@testable import Tallyx

/// Contract tests for `QuickAddDateParser` (§0 of QUICKADD_ENHANCEMENTS_PLAN.md).
/// These assertions are the cross-platform parity contract — they must match the
/// web parser's results for the same input on the same day.
///
/// All tests inject a FIXED `now` and a deterministic `Calendar` (current calendar
/// pinned to UTC) so weekday/day-of-month math is reproducible regardless of where
/// the suite runs.
final class QuickAddDateParserTests: XCTestCase {

    // A calendar whose startOfDay math is stable in the test environment.
    private var cal: Calendar = {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = TimeZone(identifier: "UTC")!
        return c
    }()

    /// Build a UTC date at noon (so startOfDay is unambiguous) for the given Y/M/D.
    private func date(_ y: Int, _ m: Int, _ d: Int) -> Date {
        var comps = DateComponents()
        comps.year = y; comps.month = m; comps.day = d; comps.hour = 12
        return cal.date(from: comps)!
    }

    /// startOfDay for the given Y/M/D in the test calendar.
    private func day(_ y: Int, _ m: Int, _ d: Int) -> Date {
        cal.startOfDay(for: date(y, m, d))
    }

    private func detect(_ text: String, now: Date) -> DateDetection? {
        QuickAddDateParser.detect(in: text, now: now, calendar: cal)
    }

    // MARK: - today / tomorrow

    func testToday() {
        // 2026-06-29 is a Monday.
        let now = date(2026, 6, 29)
        let d = detect("Call mom today", now: now)
        XCTAssertEqual(d?.date, day(2026, 6, 29))
        XCTAssertEqual(d?.display, "Today")
    }

    func testTomorrow() {
        let now = date(2026, 6, 29)
        let d = detect("Call mom tomorrow", now: now)
        XCTAssertEqual(d?.date, day(2026, 6, 30))
        XCTAssertEqual(d?.display, "Tomorrow")
    }

    // MARK: - weekdays (strict-after)

    /// 2026-06-29 is a Monday. Each weekday resolves to its next strict-after occurrence.
    func testEachWeekday() {
        let now = date(2026, 6, 29) // Monday
        let cases: [(String, Date)] = [
            ("tuesday",   day(2026, 6, 30)),
            ("wednesday", day(2026, 7, 1)),
            ("thursday",  day(2026, 7, 2)),
            ("friday",    day(2026, 7, 3)),
            ("saturday",  day(2026, 7, 4)),
            ("sunday",    day(2026, 7, 5)),
        ]
        for (kw, expected) in cases {
            XCTAssertEqual(detect("Do it \(kw)", now: now)?.date, expected, "weekday \(kw)")
        }
    }

    /// CRITICAL parity case: today is Monday, "monday" → +7 (NOT today).
    func testMondayOnMondayIsPlus7() {
        let now = date(2026, 6, 29) // Monday
        let d = detect("Standup monday", now: now)
        XCTAssertEqual(d?.date, day(2026, 7, 6)) // next Monday, +7
        XCTAssertEqual(d?.display, "Monday")
    }

    // MARK: - next week / next month

    func testNextWeek() {
        // next week == nextMonday(today); today is Monday → +7.
        let now = date(2026, 6, 29) // Monday
        let d = detect("Plan next week", now: now)
        XCTAssertEqual(d?.date, day(2026, 7, 6))
        XCTAssertEqual(d?.display, "Next Week")
    }

    func testNextMonth() {
        let now = date(2026, 6, 29)
        let d = detect("Rent next month", now: now)
        XCTAssertEqual(d?.date, day(2026, 7, 1)) // first day of next month
        XCTAssertEqual(d?.display, "Next Month")
    }

    // MARK: - day-of-month (§0.4)

    func testDayOfMonthAfterToday() {
        // today = the 10th; "the 20th" → this month, day 20.
        let now = date(2026, 6, 10)
        let d = detect("Pay on the 20th", now: now)
        XCTAssertEqual(d?.date, day(2026, 6, 20))
    }

    func testDayOfMonthBeforeToday() {
        // today = the 20th; "the 10th" → next month, day 10.
        let now = date(2026, 6, 20)
        let d = detect("Bill the 10th", now: now)
        XCTAssertEqual(d?.date, day(2026, 7, 10))
    }

    func testDayOfMonthEqualsToday() {
        let now = date(2026, 6, 15)
        let d = detect("Do it the 15th", now: now)
        XCTAssertEqual(d?.date, day(2026, 6, 15))
    }

    func testDayOfMonthShortMonthClamp() {
        // today = 2026-09-15. "the 31st": Sept has 30 days → skip to next month with a
        // 31st. Oct has 31 → 2026-10-31.
        let now = date(2026, 9, 15)
        let d = detect("Deadline the 31st", now: now)
        XCTAssertEqual(d?.date, day(2026, 10, 31))
    }

    func testDayOfMonthOutOfRangeRejected() {
        let now = date(2026, 6, 10)
        XCTAssertNil(detect("Nope the 32nd", now: now))
    }

    func testDayOfMonthOnThePrefix() {
        let now = date(2026, 6, 10)
        let d = detect("Renew on the 21st", now: now)
        XCTAssertEqual(d?.date, day(2026, 6, 21))
    }

    func testDayOfMonthOrdinals() {
        // today = the 5th; 6th/7th/8th are all ahead this month.
        let now = date(2026, 6, 5)
        XCTAssertEqual(detect("A the 6th", now: now)?.date, day(2026, 6, 6))
        XCTAssertEqual(detect("B the 7th", now: now)?.date, day(2026, 6, 7))
        XCTAssertEqual(detect("C the 8th", now: now)?.date, day(2026, 6, 8))
        // 1st/2nd/3rd ordinal suffixes (before today → next month).
        XCTAssertEqual(detect("D the 1st", now: now)?.date, day(2026, 7, 1))
        XCTAssertEqual(detect("E the 2nd", now: now)?.date, day(2026, 7, 2))
        XCTAssertEqual(detect("F the 3rd", now: now)?.date, day(2026, 7, 3))
    }

    // MARK: - precedence (§0.6) earliest-start wins

    func testKeywordWinsOverDayOfMonthWhenEarlier() {
        let now = date(2026, 6, 10)
        // "tomorrow" starts before "the 19th" → tomorrow wins.
        let d = detect("Do it tomorrow the 19th", now: now)
        XCTAssertEqual(d?.date, day(2026, 6, 11))
        XCTAssertEqual(d?.display, "Tomorrow")
    }

    // MARK: - word boundaries

    func testNoPartialWordMatch() {
        // "fridays" must NOT match "friday".
        let now = date(2026, 6, 29)
        XCTAssertNil(detect("I love fridays", now: now))
    }

    func testWeekdayInsideATitleIsNotADate() {
        let now = date(2026, 6, 29)
        for title in ["Read Friday Night Lights", "Watch Black Friday documentary", "Friday Night Lights rewatch"] {
            XCTAssertNil(detect(title, now: now), title)
        }
    }

    func testWeekdayStillADate() {
        let now = date(2026, 6, 29) // Monday
        for title in ["gym friday 7am", "gym friday", "gym on friday with Bo", "Read Friday Night Lights on friday"] {
            XCTAssertEqual(detect(title, now: now)?.date, day(2026, 7, 3), title)
        }
    }

    func testEmptyTitleNoDetection() {
        let now = date(2026, 6, 29)
        XCTAssertNil(detect("", now: now))
        XCTAssertNil(detect("   ", now: now))
    }

    // MARK: - strip

    func testStripRemovesPhraseAndCollapsesWhitespace() {
        let now = date(2026, 6, 29)
        let title = "Call mom tomorrow"
        guard let d = detect(title, now: now) else { return XCTFail("no detection") }
        XCTAssertEqual(QuickAddDateParser.strip(title, range: d.range), "Call mom")
    }

    func testStripDayOfMonthPhrase() {
        let now = date(2026, 6, 10)
        let title = "Pay rent on the 1st"
        guard let d = detect(title, now: now) else { return XCTFail("no detection") }
        XCTAssertEqual(QuickAddDateParser.strip(title, range: d.range), "Pay rent")
    }

    func testStripMidStringCollapsesSpaces() {
        let now = date(2026, 6, 29)
        let title = "Buy today milk"
        guard let d = detect(title, now: now) else { return XCTFail("no detection") }
        XCTAssertEqual(QuickAddDateParser.strip(title, range: d.range), "Buy milk")
    }

    // MARK: - stripReminderPhrase (web parity: quickAddParser.ts step 0)

    func testStripReminderPhraseLeading() {
        XCTAssertEqual(QuickAddDateParser.stripReminderPhrase("remind me to call the dentist"), "call the dentist")
    }

    func testStripReminderPhraseCaseInsensitive() {
        XCTAssertEqual(QuickAddDateParser.stripReminderPhrase("Remind Me To file expenses"), "file expenses")
    }

    func testStripReminderPhraseComposesWithDateKeyword() {
        let now = date(2026, 6, 29)
        let title = "remind me to call mom tomorrow"
        guard let d = detect(title, now: now) else { return XCTFail("no detection") }
        let stripped = QuickAddDateParser.strip(title, range: d.range)
        XCTAssertEqual(QuickAddDateParser.stripReminderPhrase(stripped), "call mom")
    }

    func testStripReminderPhraseMidTitleUntouched() {
        XCTAssertEqual(QuickAddDateParser.stripReminderPhrase("Email Alex to remind me to file"), "Email Alex to remind me to file")
    }

    func testStripReminderPhraseBareRemindMeUntouched() {
        XCTAssertEqual(QuickAddDateParser.stripReminderPhrase("remind me"), "remind me")
    }

    // MARK: - "That's not a date"

    func testARejectedPhraseIsNotADate() {
        XCTAssertNotNil(QuickAddDateParser.detect(in: "Shop Black Friday"))
        XCTAssertNil(QuickAddDateParser.detect(in: "Shop Black Friday", ignoring: ["Friday"]))
    }

    func testAnotherDateInTheSameTextIsStillRead() {
        let text = "Plan the Tomorrow show today"
        let found = QuickAddDateParser.detect(in: text, ignoring: ["Tomorrow"])
        XCTAssertEqual(found?.display, "Today")
        XCTAssertEqual(found.map { QuickAddDateParser.strip(text, range: $0.range) }, "Plan the Tomorrow show")
    }
}
