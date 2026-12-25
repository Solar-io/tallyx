import XCTest
@testable import Tallyx

/// Contract tests for `AddTaskIntent.resolveTitle` — the Siri/Shortcuts capture path.
/// Siri fills `taskTitle` either from the requestValueDialog answer or from a
/// Shortcuts dictation step, so the resolver must handle raw spoken lines: plain
/// text, trailing date keywords, and a possible leading "remind me to" that dictation
/// may include. Due-today defaulting is the caller's job (verified by construction
/// in `perform`); these tests pin the pure half.
final class AddTaskIntentTests: XCTestCase {

    private var cal: Calendar = {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = TimeZone(identifier: "UTC")!
        return c
    }()

    private func date(_ y: Int, _ m: Int, _ d: Int) -> Date {
        var comps = DateComponents()
        comps.year = y; comps.month = m; comps.day = d; comps.hour = 12
        return cal.date(from: comps)!
    }

    // MARK: - plain capture (no date)

    func testPlainTitleNoDate() {
        let r = AddTaskIntent.resolveTitle("buy milk")
        XCTAssertEqual(r.title, "buy milk")
        XCTAssertNil(r.due)
    }

    // MARK: - trailing date keyword

    func testTomorrowKeywordParsedAndStripped() {
        // resolveTitle uses the live clock (as Siri will); assert relative day.
        let r = AddTaskIntent.resolveTitle("buy milk tomorrow")
        XCTAssertEqual(r.title, "buy milk")
        let tomorrow = Calendar.current.date(byAdding: .day, value: 1, to: Date())!
        XCTAssertEqual(r.due.map { Calendar.current.startOfDay(for: $0) },
                       Calendar.current.startOfDay(for: tomorrow))
    }

    func testWeekdayKeywordFromSiriAnswer() {
        // 2026-06-29 is a Monday; next Friday strictly after = 2026-07-03.
        let r = AddTaskIntent.resolveTitle("pay rent friday")
        XCTAssertEqual(r.title, "pay rent")
        // (detect uses Date() internally for weekday math; assert title shape only,
        // the date path is pinned by QuickAddDateParserTests)
        XCTAssertNotNil(r.due)
    }

    // MARK: - dictation including the capture phrase

    func testDictatedRemindMeToIsStripped() {
        // A Shortcuts dictation step may capture "remind me to buy milk tomorrow".
        let r = AddTaskIntent.resolveTitle("remind me to buy milk tomorrow")
        XCTAssertEqual(r.title, "buy milk")
        XCTAssertNotNil(r.due)
    }

    func testDayOfMonthPhrase() {
        let r = AddTaskIntent.resolveTitle("pay rent on the 1st")
        XCTAssertEqual(r.title, "pay rent")
        XCTAssertNotNil(r.due)
    }

    // MARK: - degenerate input

    func testEmptyAfterStrippingYieldsEmptyTitle() {
        let r = AddTaskIntent.resolveTitle("   ")
        XCTAssertEqual(r.title, "")
        XCTAssertNil(r.due)
    }
}
