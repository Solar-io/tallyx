import SwiftData
import TallyxCore
import XCTest
@testable import Tallyx

/// Repeats and subtasks made on the phone are stored as the web app stores them.
@MainActor
final class TaskRepeatTests: XCTestCase {
    private var dir: URL!
    private var hub: TestHub!
    private let start = toronto(2099, 3, 8, 21, 0) // a Sunday

    override func setUp() async throws { dir = try makeTempDir("repeat"); hub = try TestHub() }
    override func tearDown() async throws { try? FileManager.default.removeItem(at: dir) }

    fileprivate func lib(_ device: String = "DEVICE_A") throws -> DeviceLib {
        try DeviceLib(dir: dir, device: device, clock: TestClock(start), hub: hub)
    }

    private func isNull(_ j: JSON?) -> Bool { j == nil || j == .null }

    // MARK: the rule

    /// `RecurrencePicker.handleSave` on the web: only the parts of the chosen pattern, and none left alone.
    func testARuleIsStoredAsTheWebStoresIt() {
        let end = "2099-12-31"
        let cases: [(RecurrencePattern, String)] = [
            (RecurrencePattern(pattern: "daily", interval: 1), #"{"interval":1,"pattern":"daily"}"#),
            (RecurrencePattern(pattern: "weekly", interval: 2, weekDays: [1, 3]), #"{"interval":2,"pattern":"weekly","weekDays":[1,3]}"#),
            // days and a month day picked before the pattern was changed are not part of it
            (RecurrencePattern(pattern: "daily", interval: 1, weekDays: [1], monthDay: .last), #"{"interval":1,"pattern":"daily"}"#),
            (RecurrencePattern(pattern: "monthly", interval: 1, monthDay: .last), #"{"interval":1,"monthDay":"last","pattern":"monthly"}"#),
            (RecurrencePattern(pattern: "monthly", interval: 3, endDate: end, monthDay: .day(15)),
             #"{"endDate":"2099-12-31","interval":3,"monthDay":15,"pattern":"monthly"}"#),
            (RecurrencePattern(pattern: "yearly", interval: 1, baseOnCompletion: true), #"{"baseOnCompletion":true,"interval":1,"pattern":"yearly"}"#),
            (RecurrencePattern(pattern: "yearly", interval: 1, baseOnCompletion: false), #"{"interval":1,"pattern":"yearly"}"#),
        ]
        XCTAssertEqual(cases.count, 7)
        for (rule, want) in cases { XCTAssertEqual(canonicalJson(rule.asPicked.json), want) }
    }

    /// `describeRecurrence` in src/lib/recurrence.ts.
    func testARuleReadsAsOnTheWeb() {
        let cases: [(RecurrencePattern, String)] = [
            (RecurrencePattern(pattern: "daily", interval: 1), "Every day"),
            (RecurrencePattern(pattern: "daily", interval: 3), "Every 3 days"),
            (RecurrencePattern(pattern: "weekly", interval: 1), "Every week"),
            (RecurrencePattern(pattern: "weekly", interval: 2, weekDays: [1, 3]), "Every 2 weeks on Mon, Wed"),
            (RecurrencePattern(pattern: "monthly", interval: 1), "Every month"),
            (RecurrencePattern(pattern: "monthly", interval: 1, monthDay: .last), "Every month on the last day"),
            (RecurrencePattern(pattern: "monthly", interval: 1, monthDay: .day(1)), "Every month on the 1st"),
            (RecurrencePattern(pattern: "monthly", interval: 1, monthDay: .day(12)), "Every month on the 12th"),
            (RecurrencePattern(pattern: "monthly", interval: 2, monthDay: .day(23)), "Every 2 months on the 23rd"),
            (RecurrencePattern(pattern: "yearly", interval: 1), "Every year"),
        ]
        XCTAssertEqual(cases.count, 10)
        for (rule, want) in cases { XCTAssertEqual(rule.words, want) }
    }

    func testTheNextDateShownIsTheOneTheNextCopyGets() throws {
        let cal = torontoCalendar()
        let due = toronto(2099, 3, 6, 0, 0) // Friday, two days late
        func next(_ rule: RecurrencePattern) -> Date? { rule.next(due: due, completed: start, calendar: cal) }
        XCTAssertEqual(next(RecurrencePattern(pattern: "weekly", interval: 1)), toronto(2099, 3, 13, 0, 0))
        XCTAssertEqual(next(RecurrencePattern(pattern: "weekly", interval: 1, baseOnCompletion: true)), toronto(2099, 3, 15, 0, 0))
        XCTAssertNil(next(RecurrencePattern(pattern: "weekly", interval: 1, endDate: "2099-03-10")))
    }

    // MARK: on, off and on again

    func testARepeatSetOnThePhoneMakesTheNextCopyAndReachesTheOtherDevice() async throws {
        let a = try lib(), b = try lib("DEVICE_B")
        let id = try await a.writer.createTask(TaskDraft(title: "Water plants", dueDate: toronto(2099, 3, 8, 0, 0)))
        XCTAssertNil(try XCTUnwrap(a.task(id)).repeatPattern)
        try await a.writer.updateTask(id: id, TaskPatch(recurrence: .some(RecurrencePattern(pattern: "weekly", interval: 1, weekDays: [1, 4]))))

        let stored = try await a.taskValues()[id]
        XCTAssertEqual(stored?["recurrence"], .object(["pattern": "weekly", "interval": .number(1), "weekDays": .array([.number(1), .number(4)])]))
        XCTAssertEqual(stored?["seriesId"]?.stringValue?.hasPrefix("ser_"), true)
        XCTAssertEqual(stored?["seriesEndedAt"], .null)
        XCTAssertEqual(a.task(id)?.repeatPattern?.words, "Every week on Mon, Thu")

        try await DeviceLib.sync(a, b)
        XCTAssertEqual(b.task(id)?.repeatPattern?.words, "Every week on Mon, Thu")
        try await b.writer.setCompleted(id: id, true)
        let next = try XCTUnwrap(b.tasks.first { !$0.isCompleted })
        XCTAssertEqual(next.dueDate.map(b.dayString), "2099-03-09")
        XCTAssertEqual(next.repeatPattern?.words, "Every week on Mon, Thu")
        for l in [a, b] { try await l.assertProjection() }
    }

    func testSwitchedOffItStopsAndOnAgainItGoesOn() async throws {
        let l = try lib()
        let weekly = RecurrencePattern(pattern: "weekly", interval: 1)
        let id = try await l.writer.createTask(TaskDraft(title: "Water plants", dueDate: toronto(2099, 3, 8, 0, 0)))
        try await l.writer.updateTask(id: id, TaskPatch(recurrence: .some(weekly)))
        let series = try await l.taskValues()[id]?["seriesId"]?.stringValue

        try await l.writer.updateTask(id: id, TaskPatch(recurrence: .some(nil)))
        var v = try await l.taskValues()[id]
        XCTAssertEqual(v?["recurrence"], .null)
        XCTAssertEqual(v?["seriesEndedAt"]?.stringValue, "2099-03-09T01:00:00.000Z")
        XCTAssertNil(l.task(id)?.repeatPattern)
        try await l.writer.setCompleted(id: id, true)
        XCTAssertEqual(l.tasks.count, 1, "a task that stopped repeating makes no next copy")
        try await l.writer.setCompleted(id: id, false)

        try await l.writer.updateTask(id: id, TaskPatch(recurrence: .some(weekly)))
        v = try await l.taskValues()[id]
        XCTAssertEqual(v?["seriesId"]?.stringValue, series, "the same series")
        XCTAssertTrue(isNull(v?["seriesEndedAt"]), "the series goes on")
        try await l.writer.setCompleted(id: id, true)
        XCTAssertEqual(l.tasks.filter { !$0.isCompleted }.compactMap { $0.dueDate.map(l.dayString) }, ["2099-03-15"])
        try await l.assertProjection()
    }

    /// The task page saves everything at once: the next copy follows what the page says, not what it said before.
    func testARepeatChangedInTheSaveThatCompletesTheTaskCounts() async throws {
        let l = try lib()
        let daily = RecurrencePattern(pattern: "daily", interval: 1)
        let on = try await l.writer.createTask(TaskDraft(title: "On", dueDate: toronto(2099, 3, 8, 0, 0)))
        try await l.writer.updateTask(id: on, TaskPatch(isCompleted: true, recurrence: .some(daily)))
        XCTAssertEqual(l.tasks.filter { $0.title == "On" && !$0.isCompleted }.compactMap { $0.dueDate.map(l.dayString) }, ["2099-03-09"])

        let off = try await l.writer.createTask(TaskDraft(title: "Off", dueDate: toronto(2099, 3, 8, 0, 0)))
        try await l.writer.updateTask(id: off, TaskPatch(recurrence: .some(daily)))
        try await l.writer.updateTask(id: off, TaskPatch(isCompleted: true, recurrence: .some(nil)))
        XCTAssertEqual(l.tasks.filter { $0.title == "Off" }.count, 1)
        try await l.assertProjection()
    }

    /// The form hands back every field; a repeat nobody touched is not written, whatever the web put in it.
    func testARepeatLeftAloneIsNotWritten() {
        let rule = RecurrencePattern(pattern: "weekly", interval: 1, weekDays: [1])
        let opened = TaskPatch(title: "Water plants", recurrence: .some(rule))
        var same = TaskPatch(title: "Water the plants", recurrence: .some(rule))
        same.keepChanges(since: opened, tagsNow: [])
        XCTAssertNil(same.recurrence)
        var off = TaskPatch(title: "Water plants", recurrence: .some(nil))
        off.keepChanges(since: opened, tagsNow: [])
        XCTAssertEqual(off.recurrence, .some(nil))
    }

    /// Older builds had no place for the rule in the task table, so an updated app finds it empty.
    func testRepeatsAnOlderBuildStoredAreShownAfterTheUpdate() async throws {
        let l = try lib()
        let id = try await l.writer.createTask(TaskDraft(title: "Water plants"))
        let plain = try await l.writer.createTask(TaskDraft(title: "Once"))
        try await l.writer.updateTask(id: id, TaskPatch(recurrence: .some(RecurrencePattern(pattern: "daily", interval: 2))))
        l.task(id)?.recurrence = nil
        try l.ctx.save()

        _ = try await l.store.load()
        XCTAssertEqual(l.task(id)?.repeatPattern?.words, "Every 2 days")
        XCTAssertNil(l.task(plain)?.recurrence)
    }

    // MARK: subtasks

    func testASubtaskGoesUnderItsParentAfterTheOthers() async throws {
        let a = try lib(), b = try lib("DEVICE_B")
        let list = try await a.writer.createCategory(CategoryDraft(name: "Trips"))
        let parent = try await a.writer.createTask(TaskDraft(title: "Plan the trip", categoryId: list))
        let first = try await a.writer.createTask(TaskDraft(title: "Book the hotel", parentTaskId: parent))
        let second = try await a.writer.createTask(TaskDraft(title: "Renew the passport", parentTaskId: parent))
        try await DeviceLib.sync(a, b)
        for l in [a, b] {
            XCTAssertNil(try XCTUnwrap(l.task(parent)).parentTaskId)
            XCTAssertEqual(l.tasks.filter { $0.parentTaskId == parent }.sorted { $0.sortOrder < $1.sortOrder }.map(\.id), [first, second])
            XCTAssertNil(l.task(first)?.category, "as on the web, a subtask starts with a title and nothing else")
            try await l.assertProjection()
        }
    }

    func testNoSubtaskIsMadeUnderATaskThatIsGone() async throws {
        let l = try lib()
        do {
            _ = try await l.writer.createTask(TaskDraft(title: "Orphan", parentTaskId: "nobody"))
            XCTFail("a subtask was made without its parent")
        } catch LibraryWriterError.notFound(let id) { XCTAssertEqual(id, "nobody") }
        XCTAssertEqual(l.tasks.count, 0)
    }

    // MARK: a library on a server

    func testAServerIsToldOfARepeatOnlyOnceItIsKnown() throws {
        func sent(_ recurrence: String?) throws -> [String: Any] {
            let t = TaskEntity(id: "t1", title: "Water plants")
            t.recurrence = recurrence
            let data = try JSONEncoder().encode(TaskRepository.shared.updateDTOFrom(t))
            return try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        }
        XCTAssertNil(try sent(nil)["recurrence"], "left out, so the server keeps what it has")
        XCTAssertTrue(try sent("null")["recurrence"] is NSNull, "switched off")
        let rule = try XCTUnwrap(sent(#"{"interval":2,"pattern":"daily"}"#)["recurrence"] as? [String: Any])
        XCTAssertEqual(rule["pattern"] as? String, "daily")
        XCTAssertEqual(rule["interval"] as? Int, 2)
    }

    // MARK: reminders

    func testAReminderStartsAnHourAheadAndTheCurrentMinuteIsTooLate() {
        let cal = torontoCalendar()
        let now = toronto(2099, 3, 8, 21, 0).addingTimeInterval(42)
        XCTAssertEqual(ReminderTime.start(now: now, calendar: cal), toronto(2099, 3, 8, 22, 0))
        XCTAssertFalse(ReminderTime.hasPassed(ReminderTime.start(now: now, calendar: cal), now: now, calendar: cal))
        XCTAssertFalse(ReminderTime.hasPassed(toronto(2099, 3, 8, 21, 1), now: now, calendar: cal))
        // iOS rings as the minute starts, so a time later in this same minute never rings
        XCTAssertTrue(ReminderTime.hasPassed(toronto(2099, 3, 8, 21, 0).addingTimeInterval(59), now: now, calendar: cal))
        XCTAssertTrue(ReminderTime.hasPassed(toronto(2099, 3, 7, 23, 0), now: now, calendar: cal))
    }
}

// MARK: - A task and what is under it

extension TaskRepeatTests {
    func testFinishingATaskFinishesItsSubtasksAndUndoReopensOnlyThose() async throws {
        let l = try lib()
        let parent = try await l.writer.createTask(TaskDraft(title: "Pack"))
        let open = try await l.writer.createTask(TaskDraft(title: "Passport", parentTaskId: parent))
        let before = try await l.writer.createTask(TaskDraft(title: "Charger", parentTaskId: parent))
        try await l.writer.setCompleted(id: before, true)
        l.clock.advance(60)

        try await l.writer.setCompleted(id: parent, true)
        XCTAssertEqual(l.task(open)?.isCompleted, true)

        try await l.writer.setCompleted(id: parent, false)
        XCTAssertEqual(l.task(open)?.isCompleted, false)
        XCTAssertEqual(l.task(before)?.isCompleted, true, "it was done before the parent was")
    }

    func testDeletingATaskTakesItsSubtasksAndRestoringBringsThoseBack() async throws {
        let l = try lib()
        let parent = try await l.writer.createTask(TaskDraft(title: "Pack"))
        let with = try await l.writer.createTask(TaskDraft(title: "Passport", parentTaskId: parent))
        let earlier = try await l.writer.createTask(TaskDraft(title: "Charger", parentTaskId: parent))
        try await l.writer.archiveTask(id: earlier)
        l.clock.advance(60)

        try await l.writer.archiveTask(id: parent)
        XCTAssertEqual(l.task(with)?.isArchived, true)

        try await l.writer.unarchiveTask(id: parent)
        XCTAssertEqual(l.task(with)?.isArchived, false)
        XCTAssertEqual(l.task(earlier)?.isArchived, true, "it was deleted on its own, before")
    }

    func testAnUndatedSubtaskIsNotListedAgainBesideItsParent() {
        let parent = TaskEntity(title: "Pack")
        let undated = TaskEntity(title: "Passport", parentTaskId: parent.id)
        let dated = TaskEntity(title: "Tickets", dueDate: Date(), parentTaskId: parent.id)
        let orphan = TaskEntity(title: "Charger", parentTaskId: "finished-parent")
        XCTAssertEqual(ScheduledTasksView.listed([parent, undated, dated, orphan]).map(\.title), ["Pack", "Tickets", "Charger"])
    }

    func testARowShowsTheTimeOfAnyDayStillToCome() {
        let now = Calendar.current.date(from: DateComponents(year: 2099, month: 3, day: 8, hour: 12))!
        func text(_ days: Int) -> String {
            TaskRowView.dueText(Calendar.current.date(byAdding: .day, value: days, to: now)!, time: "18:00", now: now)
        }
        XCTAssertEqual(text(0), "Today 6:00 PM")
        XCTAssertEqual(text(5), "Mar 13 6:00 PM")
        XCTAssertEqual(text(-5), "Mar 3")
    }

    func testRemindersKeepTheirPlaceAmongIOSsSixtyFourAlerts() {
        func alert(_ id: String, _ day: Double) -> AlertBudget.Alert {
            AlertBudget.Alert(id: id, fires: Date(timeIntervalSince1970: day * 86_400))
        }
        let full = (1...64).map { alert("due-\($0)", Double($0)) }
        var verdict = AlertBudget.admit(alert("reminder-x", 90), to: full)
        XCTAssertTrue(verdict.add, "a reminder far off still gets in")
        XCTAssertEqual(verdict.remove, ["due-64"])
        verdict = AlertBudget.admit(alert("due-new", 100), to: full)
        XCTAssertFalse(verdict.add)
        XCTAssertEqual(verdict.remove, [])
        verdict = AlertBudget.admit(alert("due-new", 0.5), to: full)
        XCTAssertTrue(verdict.add)
        XCTAssertEqual(verdict.remove, ["due-64"])
        XCTAssertTrue(AlertBudget.admit(alert("due-1", 1), to: full).add, "rescheduling one that is waiting")
    }
}
