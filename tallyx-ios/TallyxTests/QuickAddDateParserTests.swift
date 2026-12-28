import XCTest
import TallyxCore

/// Quick add on the phone reads text as the web does (`src/lib/quickAddParser.ts`, the reference).
/// The shared cases are in Fixtures/quick-add-parity.json, which tests/unit/quickAddParity.test.ts
/// runs against the web parser.
final class QuickAddParserTests: XCTestCase {

    private var cal: Calendar = {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = TimeZone(identifier: "America/Toronto")!
        return c
    }()

    private func date(_ y: Int, _ m: Int, _ d: Int, _ h: Int = 0, _ mi: Int = 0) -> Date {
        cal.date(from: DateComponents(year: y, month: m, day: d, hour: h, minute: mi))!
    }

    private func text(_ d: Date?, _ format: String) -> String? {
        guard let d else { return nil }
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.calendar = cal
        f.timeZone = cal.timeZone
        f.dateFormat = format
        return f.string(from: d)
    }

    private func parse(_ input: String, _ now: Date, ignoring: Set<String> = []) -> ParsedQuickAdd {
        QuickAddParser.parse(input, ignoring: ignoring, now: now, calendar: cal)
    }

    // MARK: web parity

    private struct Fixture: Decodable {
        struct List: Decodable { let id: String; let name: String }
        struct Repeat: Decodable, Equatable {
            let pattern: String
            let interval: Int
            let weekDays: [Int]?
            let monthDay: Int?
        }
        struct Case: Decodable {
            let `in`: String
            let ignore: [String]?
            let title: String
            let due, remind, dueTime, priority, difficulty, list: String?
            let tags: [String]?
            let duration: Int?
            let `repeat`: Repeat?
        }
        let lists: [List]
        let tags: [List]
        let cases: [Case]
    }

    func testTheSharedCasesReadAsOnTheWeb() throws {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("Fixtures/quick-add-parity.json")
        let fixture = try JSONDecoder().decode(Fixture.self, from: Data(contentsOf: url))
        XCTAssertEqual(fixture.cases.count, 54)
        let now = date(2026, 12, 23, 10, 0)
        for c in fixture.cases {
            let r = QuickAddParser.parse(c.in, lists: fixture.lists.map { (id: $0.id, name: $0.name) },
                                         tags: fixture.tags.map { (id: $0.id, name: $0.name) },
                                         ignoring: Set(c.ignore ?? []), now: now, calendar: cal)
            XCTAssertEqual(r.title, c.title, c.in)
            XCTAssertEqual(text(r.dueDate, "yyyy-MM-dd"), c.due, c.in)
            XCTAssertEqual(text(r.reminderAt, "yyyy-MM-dd HH:mm"), c.remind, c.in)
            XCTAssertEqual(r.dueTime, c.dueTime, c.in)
            XCTAssertEqual(r.priority?.rawValue, c.priority, c.in)
            XCTAssertEqual(r.difficulty?.rawValue, c.difficulty, c.in)
            XCTAssertEqual(r.categoryId, c.list, c.in)
            XCTAssertEqual(r.tagIds, c.tags ?? [], c.in)
            XCTAssertEqual(r.duration, c.duration, c.in)
            let day: Int? = r.recurrence?.monthDay.flatMap { if case .day(let d) = $0 { return d } else { return nil } }
            let rule = r.recurrence.map { Fixture.Repeat(pattern: $0.pattern, interval: $0.interval, weekDays: $0.weekDays, monthDay: day) }
            XCTAssertEqual(rule, c.repeat, c.in)
        }
    }

    // MARK: dates

    func testWeekdaysAreTheNextOneAfterToday() {
        let now = date(2026, 6, 29, 12) // a Monday
        let cases = [("monday", "2026-07-06"), ("tuesday", "2026-06-30"), ("wednesday", "2026-07-01"), ("thursday", "2026-07-02"),
                     ("friday", "2026-07-03"), ("saturday", "2026-07-04"), ("sunday", "2026-07-05")]
        for (word, want) in cases {
            XCTAssertEqual(text(parse("Do it \(word)", now).dueDate, "yyyy-MM-dd"), want, word)
        }
    }

    func testDayOfTheMonth() {
        let cases = [("Pay on the 20th", date(2026, 6, 10), "2026-06-20"), ("Bill the 10th", date(2026, 6, 20), "2026-07-10"),
                     ("Do it the 15th", date(2026, 6, 15), "2026-06-15"), ("Deadline the 31st", date(2026, 9, 15), "2026-10-31")]
        for (input, now, want) in cases {
            XCTAssertEqual(text(parse(input, now).dueDate, "yyyy-MM-dd"), want, input)
        }
        XCTAssertNil(parse("Nope the 32nd", date(2026, 6, 10)).dueDate)
    }

    func testWordsThatOnlyLookLikeDatesStay() {
        let now = date(2026, 6, 29)
        for input in ["I love fridays", "Read Friday Night Lights", "Watch Black Friday documentary", ""] {
            XCTAssertNil(parse(input, now).dueDate, input)
            XCTAssertEqual(parse(input, now).title, input)
        }
    }

    func testARejectedPhraseStaysInTheName() {
        let now = date(2026, 6, 29, 12)
        let r = parse("Water plants every monday", now, ignoring: ["every monday"])
        XCTAssertEqual(r.title, "Water plants every monday")
        XCTAssertNil(r.dueDate)
        XCTAssertNil(r.recurrence)
        let at = parse("Call mum 6pm", now, ignoring: ["6pm"])
        XCTAssertEqual(at.title, "Call mum 6pm")
        XCTAssertNil(at.reminderAt)
    }

    /// The server store cannot save a repeat, so the words are not used and stay.
    func testWhereRepeatsAreNotReadTheWordsStay() {
        for input in ["Water plants every monday", "Gym every day", "Standup every monday 9am"] {
            let r = QuickAddParser.parse(input, readsRepeats: false, now: date(2026, 12, 23, 10), calendar: cal)
            XCTAssertEqual(r.title, input)
            XCTAssertNil(r.dueDate, input)
            XCTAssertNil(r.reminderAt, input)
            XCTAssertNil(r.recurrence, input)
        }
    }

    // MARK: what is saved

    func testATypedTagIsSavedWithThePickedOnes() {
        let tags = [(id: "g", name: "green"), (id: "h", name: "home")]
        let parsed = QuickAddParser.parse("Mow #green #home", tags: tags, now: date(2026, 12, 23, 10), calendar: cal)
        var choices = QuickAddChoices()
        choices.tagIds = ["h"]
        XCTAssertEqual(choices.draft(typed: "Mow #green #home", parsed: parsed).tagIds, ["h", "g"])
    }

    func testPicksByHandBeatTheTypedWords() {
        let now = date(2026, 12, 23, 10)
        let typed = "call mum tomorrow 5pm !high #family"
        let parsed = QuickAddParser.parse(typed, lists: [(id: "f", name: "family")], now: now, calendar: cal)

        var plain = QuickAddChoices()
        plain.defaultCategoryId = "viewing"
        let asTyped = plain.draft(typed: typed, parsed: parsed, now: now, calendar: cal)
        XCTAssertEqual(asTyped.title, "call mum")
        XCTAssertEqual(text(asTyped.dueDate, "yyyy-MM-dd"), "2026-12-24")
        XCTAssertEqual(asTyped.dueTime, "17:00")
        XCTAssertEqual(text(asTyped.reminderAt, "yyyy-MM-dd HH:mm"), "2026-12-24 17:00")
        XCTAssertEqual(asTyped.priority, .high)
        XCTAssertEqual(asTyped.categoryId, "f")

        var picked = plain
        picked.dueDate = .some(date(2026, 12, 30))
        picked.priority = .low
        picked.categoryId = .some(nil)
        let d = picked.draft(typed: typed, parsed: parsed, now: now, calendar: cal)
        XCTAssertEqual(text(d.dueDate, "yyyy-MM-dd"), "2026-12-30")
        XCTAssertNil(d.dueTime)
        XCTAssertEqual(d.priority, .low)
        XCTAssertNil(d.categoryId)
    }

    func testANameIsNeverEmptiedAndARepeatAlwaysHasADate() {
        let now = date(2026, 12, 23, 10)
        let only = QuickAddChoices().draft(typed: "tomorrow", parsed: parse("tomorrow", now), now: now, calendar: cal)
        XCTAssertEqual(only.title, "tomorrow")
        var noDefault = QuickAddChoices()
        noDefault.defaultDueToday = false
        noDefault.dueDate = .some(nil)
        let d = noDefault.draft(typed: "Gym every day", parsed: parse("Gym every day", now), now: now, calendar: cal)
        XCTAssertEqual(text(d.dueDate, "yyyy-MM-dd"), "2026-12-23")
        XCTAssertEqual(d.recurrence?.pattern, "daily")
    }
}
