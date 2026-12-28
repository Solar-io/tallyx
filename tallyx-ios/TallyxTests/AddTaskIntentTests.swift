import XCTest
import TallyxCore
@testable import Tallyx

/// The Siri/Shortcuts capture path: spoken words are read as quick add reads typed ones.
final class AddTaskIntentTests: XCTestCase {

    private var cal: Calendar = {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = TimeZone(identifier: "UTC")!
        return c
    }()

    /// Monday 29 June 2026, noon.
    private var now: Date { cal.date(from: DateComponents(year: 2026, month: 6, day: 29, hour: 12))! }

    private func resolve(_ raw: String) -> TaskDraft {
        AddTaskIntent.resolve(raw, now: now, calendar: cal)
    }

    private func day(_ y: Int, _ m: Int, _ d: Int) -> Date {
        cal.date(from: DateComponents(year: y, month: m, day: d))!
    }

    func testPlainTitleIsDueToday() {
        let r = resolve("buy milk")
        XCTAssertEqual(r.title, "buy milk")
        XCTAssertEqual(r.dueDate, day(2026, 6, 29))
    }

    func testSpokenDateAndTime() {
        let r = resolve("remind me to call mom friday 5pm")
        XCTAssertEqual(r.title, "call mom")
        XCTAssertEqual(r.dueDate, day(2026, 7, 3))
        XCTAssertEqual(r.reminderAt, cal.date(from: DateComponents(year: 2026, month: 7, day: 3, hour: 17)))
    }

    func testSpokenTag() {
        XCTAssertEqual(AddTaskIntent.resolve("mow #green", tags: [(id: "g", name: "green")]).tagIds, ["g"])
    }

    func testSpokenRepeat() {
        let r = resolve("water plants every monday")
        XCTAssertEqual(r.title, "water plants")
        XCTAssertEqual(r.recurrence?.weekDays, [1])
    }
}
