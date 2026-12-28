import UIKit
import XCTest

/// Page titles, and what the task page can do: repeats, subtasks and reminders.
@MainActor
final class TaskScreenTests: UITestCase {
    // MARK: - Titles

    func testLargeTitlesAreVisibleInLightAndDark() async throws {
        try launch()
        // a starred task, for something on every page: one with nothing on it is laid out differently
        await addTask("Water the plants")
        await open("Water the plants")
        let important = app.switches["Mark as Important"].firstMatch
        await reveal(important)
        important.coordinate(withNormalizedOffset: CGVector(dx: 0.92, dy: 0.5)).tap()
        await waitUntil("the star") { important.value as? String == "1" }
        await save()
        for name in ["light", "dark"] {
            try launch(theme: name)
            await tap(app.buttons["Tasks"])
            await assertTitleVisible("Scheduled", "title-tasks-\(name)")
            await tap(app.buttons["Browse"])
            await assertTitleVisible("Browse", "title-browse-\(name)")
            await tap(app.buttons["All Lists"])
            await assertTitleVisible("Lists", "title-lists-\(name)")
            await back()
            await tap(app.buttons["Important"])
            await appears(app.staticTexts["Water the plants"])
            await assertTitleVisible("Important", "title-important-\(name)")
            await back()
            await tap(app.buttons["Completed"])
            await assertTitleVisible("Completed", "title-completed-\(name)")
            await back()
            await tap(app.buttons["Settings"])
            await assertTitleVisible("Settings", "title-settings-\(name)")
        }
    }

    /// The title is read out even when it is painted over, so look at the pixels: text on a plain page has both
    /// light and dark ones.
    private func assertTitleVisible(_ title: String, _ picture: String, line: UInt = #line) async {
        let text = app.navigationBars[title].staticTexts[title].firstMatch
        await appears(text, line: line)
        var shades: (page: Int, contrast: Int) = (0, 0)
        let deadline = Date().addingTimeInterval(10) // the push animation
        repeat {
            shades = Self.shades(text.screenshot().image)
            if shades.contrast > 120 { break }
            try? await Task.sleep(nanoseconds: 500_000_000)
        } while Date() < deadline
        shot(picture)
        XCTAssertGreaterThan(shades.contrast, 120, "\(picture): the title cannot be seen", line: line)
        XCTAssertEqual(shades.page < 100, picture.hasSuffix("dark"), "\(picture): the page is not in that theme, \(shades.page)", line: line)
    }

    /// Gray levels, 0 to 255: the corner of the picture, and its lightest pixel minus its darkest.
    private static func shades(_ image: UIImage) -> (page: Int, contrast: Int) {
        guard let cg = image.cgImage else { return (0, 0) }
        var pixels = [UInt8](repeating: 0, count: cg.width * cg.height)
        let drawn = pixels.withUnsafeMutableBytes { p -> Bool in
            guard let c = CGContext(data: p.baseAddress, width: cg.width, height: cg.height, bitsPerComponent: 8, bytesPerRow: cg.width,
                                    space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue) else { return false }
            c.draw(cg, in: CGRect(x: 0, y: 0, width: cg.width, height: cg.height))
            return true
        }
        guard drawn, let low = pixels.min(), let high = pixels.max() else { return (0, 0) }
        return (Int(pixels[0]), Int(high) - Int(low))
    }

    private func back() async {
        await tap(app.navigationBars.buttons.element(boundBy: 0))
    }

    // MARK: - Order

    func testTodayListsInTheOrderAddedAndCompletedTheNewestFinishedFirst() async throws {
        try launch()
        for title in ["Alpha", "Bravo", "Charlie"] { await addTask(title) }
        await tap(app.buttons["Today"])
        await assertTopToBottom(["Alpha", "Bravo", "Charlie"], "order-today")

        // finish Bravo, then Charlie, then Alpha
        let boxes = app.buttons.matching(identifier: "Mark complete")
        for (n, row) in [1, 1, 0].enumerated() {
            boxes.element(boundBy: row).tap()
            await waitUntil("a row to leave") { boxes.count == 2 - n }
        }
        await tap(app.buttons["Browse"])
        await tap(app.buttons["Completed"])
        await assertTopToBottom(["Alpha", "Charlie", "Bravo"], "order-completed")
    }

    private func assertTopToBottom(_ titles: [String], _ picture: String, line: UInt = #line) async {
        for t in titles { await appears(app.staticTexts[t], line: line) }
        shot(picture)
        let shown = titles.sorted { app.staticTexts[$0].frame.minY < app.staticTexts[$1].frame.minY }
        XCTAssertEqual(shown, titles, line: line)
    }

    // MARK: - Repeats

    func testARepeatIsSetSeenAndSwitchedOff() async throws {
        try launch()
        await addTask("Water the plants")
        await open("Water the plants")

        await tap(repeatRow)
        await tap(app.buttons["repeat.weekly"])
        await appears(app.staticTexts["repeat.next"])
        shot("repeat-weekly")
        await tap(app.navigationBars["Repeat"].buttons["Done"])
        await reveal(repeatRow)
        XCTAssertTrue(repeatRow.label.contains("Every week"), repeatRow.label)
        shot("detail-repeat")
        await save()

        let mark = app.images["Repeats: Every week"]
        await appears(mark)
        shot("list-repeat")

        // completing it brings the next one, a week on
        await tap(app.buttons["Mark complete"])
        await tap(app.buttons["Tasks"])
        await appears(app.staticTexts["Water the plants"])
        XCTAssertEqual(app.staticTexts.matching(identifier: "Water the plants").count, 1)
        XCTAssertTrue(mark.exists)
        shot("list-repeat-next")

        // off on the task page, and the last one stays the last
        await open("Water the plants")
        await tap(repeatRow)
        await tap(app.buttons["repeat.never"])
        await tap(app.navigationBars["Repeat"].buttons["Done"])
        await reveal(repeatRow)
        XCTAssertTrue(repeatRow.label.contains("Never"), repeatRow.label)
        await save()
        await waitUntil("the repeat mark to go") { !mark.exists }
        await tap(app.buttons["Mark complete"])
        await waitUntil("no copy after it") { !self.app.staticTexts["Water the plants"].exists }
        try launch()
        await tap(app.buttons["Tasks"])
        await appears(app.navigationBars["Scheduled"])
        try await Task.sleep(nanoseconds: 2_000_000_000)
        XCTAssertFalse(app.staticTexts["Water the plants"].exists, "a task that stopped repeating came back")
    }

    private var repeatRow: XCUIElement { app.buttons["detail.repeat"] }

    // MARK: - Subtasks

    func testASubtaskIsAddedShowsItsParentAndOpensIt() async throws {
        try launch()
        await addTask("Plan the trip")
        await open("Plan the trip")

        let box = app.textFields["detail.addSubtask"]
        await type("Book the hotel\n", into: box)
        await appears(app.staticTexts["Book the hotel"])
        box.typeText("Renew the passport\n") // the box stays open for the next one
        await appears(app.staticTexts["Renew the passport"])
        await waitUntil("the box above the keyboard") { box.frame.maxY <= self.app.keyboards.firstMatch.frame.minY }
        shot("detail-subtasks")
        await save()

        // the Tasks tab lists the parent, not its undated subtasks a second time
        await tap(app.buttons["Tasks"])
        await appears(app.staticTexts["Plan the trip"])
        XCTAssertFalse(app.staticTexts["Book the hotel"].exists)
        shot("tasks-no-repeats")

        await tap(app.buttons["Search"])
        await type("the\n", into: app.searchFields.firstMatch)
        await reveal(app.staticTexts["Book the hotel"])
        XCTAssertEqual(app.staticTexts.matching(identifier: "Subtask of Plan the trip").count, 2)
        shot("list-subtasks")

        await open("Book the hotel")
        let parent = app.buttons["detail.parent"]
        await appears(parent)
        XCTAssertEqual(parent.label, "Subtask of Plan the trip")
        XCTAssertFalse(box.exists, "one level of subtasks, as on the web")
        shot("detail-parent")
        await tap(parent)
        await appears(box) // the parent's page
        shot("detail-parent-opened")
        // back to the subtask from its parent's list, not a third page on top
        await tap(app.buttons["Book the hotel"])
        await appears(parent)
        await waitUntil("only the subtask's page left") { self.app.navigationBars.matching(identifier: "Task Details").count == 1 }
    }

    // MARK: - The list

    func testTheListShowsSubtasksKeepsTheDateOnOneLineAndCanUndoACompletion() async throws {
        let harness = try launchWithHarness()
        try harness.send([
            "op": "createTask", "title": "Plan the summer trip", "list": "Holiday preparations",
            "tags": ["travel", "family"], "dueInDays": 400,
        ])
        try harness.send(["op": "createTask", "title": "Book the hotel", "parent": "Plan the summer trip"])
        await tap(app.buttons["Tasks"])

        let mark = app.descendants(matching: .any).matching(identifier: "row.subtasks").firstMatch
        await appears(mark)
        XCTAssertEqual(mark.label, "0 of 1 subtasks done")
        let due = Calendar.current.date(byAdding: .day, value: 400, to: Date())!
        let words = DateFormatter()
        words.dateFormat = "MMM d, yyyy"
        let date = app.staticTexts[words.string(from: due)]
        await appears(date)
        shot("list-metadata")
        XCTAssertLessThan(date.frame.height, 24, "the date is on one line: \(date.frame)")

        let row = app.staticTexts["Plan the summer trip"].firstMatch
        let boxes = app.buttons.matching(identifier: "Mark complete").allElementsBoundByIndex
        let box = try XCTUnwrap(boxes.min { abs($0.frame.midY - row.frame.midY) < abs($1.frame.midY - row.frame.midY) })
        box.tap()
        let undo = app.buttons["undo"]
        await appears(undo)
        shot("list-undo")
        undo.tap()
        await appears(app.staticTexts["Plan the summer trip"])
    }

    // MARK: - Browse and the add sheet

    func testLongPressBrowseThenCompletedOpensCompleted() async throws {
        try launch()
        await appears(app.buttons["Browse"])
        app.buttons["Browse"].press(forDuration: 1)
        // the pop-up's own row: the Browse list behind it has a "Completed" too
        let popup = app.popovers.firstMatch
        await appears(popup)
        shot("longpress-popup")
        await tap(popup.buttons["Completed"])
        await appears(app.navigationBars["Completed"])
        shot("longpress-completed")
        await back()
        await appears(app.navigationBars["Browse"])
    }

    func testATaskAddedOnTheImportantPageIsStarred() async throws {
        try launch()
        await tap(app.buttons["Browse"])
        await tap(app.buttons["Important"])
        await appears(app.navigationBars["Important"])
        await tap(app.buttons["Add task"])
        let field = app.textFields["Task name"]
        await appears(field)
        await type("Renew the passport\n", into: field)
        await waitUntil("the add sheet to close") { !field.exists }
        // only starred tasks are listed here
        await appears(app.staticTexts["Renew the passport"])
    }

    func testTheAddSheetRefusesAReminderThatHasPassed() async throws {
        try launch()
        await tap(app.buttons["Add task"])
        let field = app.textFields["Task name"]
        await appears(field)
        await type("Ring the vet", into: field)
        await tap(app.buttons["Reminder"].firstMatch)
        await tap(app.buttons["DatePicker.PreviousMonth"])
        let month = Self.monthName(Date())
        await tap(app.buttons.matching(NSPredicate(format: "label CONTAINS ' 15' AND NOT label CONTAINS %@", month)).firstMatch)
        app.buttons["addTask.save"].tap()
        let refusal = app.alerts["That reminder would never ring"]
        await appears(refusal)
        shot("add-reminder-refused")
        refusal.buttons["OK"].tap()
        XCTAssertTrue(field.exists, "what was typed is still there")
    }

    // MARK: - Order, and the Browse rows

    func testTodayPutsUrgentFirstRemindersSoonestFirstAndTheMiddleOfAListRowOpensIt() async throws {
        let harness = try launchWithHarness()
        // each made in the wrong order, so manual order would fail
        try harness.send(["op": "createTask", "title": "Ordinary errand", "dueInDays": 0])
        try harness.send(["op": "createTask", "title": "Urgent errand", "dueInDays": 0, "priority": "high"])
        try harness.send(["op": "createTask", "title": "Ring in three days", "reminderInSeconds": 259_200])
        try harness.send(["op": "createTask", "title": "Ring in an hour", "list": "Home", "reminderInSeconds": 3600])

        await assertAbove("Urgent errand", "Ordinary errand")
        shot("order-today")

        await tap(app.buttons["Browse"])
        await tap(app.buttons["Reminders"])
        await assertAbove("Ring in an hour", "Ring in three days")
        shot("order-reminders")
        await back()

        let row = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Home'")).firstMatch
        await reveal(row)
        shot("browse-rows")
        row.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        await appears(app.navigationBars["Home"])
        shot("browse-row-opened")
    }

    private func assertAbove(_ upper: String, _ lower: String, line: UInt = #line) async {
        let a = app.staticTexts[upper].firstMatch, b = app.staticTexts[lower].firstMatch
        await appears(a, line: line)
        await appears(b, line: line)
        XCTAssertLessThan(a.frame.minY, b.frame.minY, "\(upper) is above \(lower)", line: line)
    }

    // MARK: - A tapped reminder

    func testTappingAReminderOpensItsTask() async throws {
        let harness = try launchWithHarness()
        try harness.send(["op": "authorize"])
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        // taken here: the shared waits answer the permission alert with "Don't Allow"
        let allow = springboard.alerts.buttons["Allow"]
        XCTAssertTrue(allow.waitForExistence(timeout: 30), "iOS asks to send notifications")
        allow.tap()
        for (title, closed) in [("Call the dentist", false), ("Water the ferns", true)] {
            // a reminder rings at the start of its minute: 70 s ahead is always still to come
            try harness.send(["op": "createTask", "title": title, "reminderInSeconds": 70])
            await appears(app.staticTexts["Today"].firstMatch)
            try await Task.sleep(nanoseconds: 2_000_000_000) // the permission alert, and the write
            XCUIDevice.shared.press(.home)
            app.activate() // coming back schedules what the library holds
            try await Task.sleep(nanoseconds: 2_000_000_000)
            let state = try String(contentsOf: harness.commands.deletingLastPathComponent().appendingPathComponent("state.json"), encoding: .utf8)
            print("HARNESS", state)
            XCTAssertTrue(state.contains("reminder-"), "the reminder is scheduled")
            if closed { app.terminate() } else { XCUIDevice.shared.press(.home) }

            let banner = springboard.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", title)).firstMatch
            XCTAssertTrue(banner.waitForExistence(timeout: 90), "the reminder rings")
            banner.tap()
            await appears(app.navigationBars["Task Details"])
            await appears(app.descendants(matching: .any).matching(NSPredicate(format: "value == %@ OR label == %@", title, title)).firstMatch)
            shot("reminder-opens-\(closed ? "closed" : "background")")
            if !closed {
                await swipeSheetAway("Task Details")
            }
        }
    }

    /// The DEBUG command file (`SimHarness`): sets up what the screens cannot make quickly.
    private struct Harness {
        let commands: URL
        func send(_ command: [String: Any]) throws {
            var text = (try? String(contentsOf: commands, encoding: .utf8)) ?? ""
            text += String(decoding: try JSONSerialization.data(withJSONObject: command), as: UTF8.self) + "\n"
            try text.write(to: commands, atomically: true, encoding: .utf8)
        }
    }

    private func launchWithHarness() throws -> Harness {
        let dir = URL(fileURLWithPath: "/tmp/tallyx-ui-harness-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        addTeardownBlock { try? FileManager.default.removeItem(at: dir) }
        app.launchEnvironment["TALLYX_SIM_HARNESS"] = dir.path
        try launch()
        return Harness(commands: dir.appendingPathComponent("cmd.jsonl"))
    }

    // MARK: - Lists and tags

    func testTheTaskPageSaysListAndATagIsMadeThere() async throws {
        let harness = try launchWithHarness()
        try harness.send(["op": "createTask", "title": "Water the plants", "list": "Home"])
        await tap(app.buttons["Tasks"])
        await open("Water the plants")

        let list = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'List'")).firstMatch
        await tap(list)
        await appears(app.navigationBars["Select List"])
        await tap(app.navigationBars["Select List"].buttons["Done"])

        let tags = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Tags'")).firstMatch
        await tap(tags)
        await type("#garden\n", into: app.textFields["tags.new"])
        await appears(app.staticTexts["garden"])
        shot("tags-new")
        await tap(app.navigationBars["Select Tags"].buttons["Done"])
        await reveal(tags)
        XCTAssertTrue(tags.label.contains("1 selected"), tags.label)
        await save()
        // on the row, so the tag is in the library and on the task
        await appears(app.staticTexts["#garden"])

        // the add sheet's picker makes them too
        await tap(app.buttons["Add task"])
        await appears(app.textFields["Task name"])
        app.textFields["Task name"].typeText("Feed the cat")
        await tap(app.buttons["Tags"])
        await type("pets\n", into: app.textFields["tags.new"])
        await appears(app.buttons["1 tag"])
        shot("tags-new-quick-add")
    }

    func testADeletedTaskIsBroughtBackFromArchivedAfterUndoHasGone() async throws {
        try launch()
        await addTask("Gone by mistake")
        app.staticTexts["Gone by mistake"].swipeLeft()
        await tap(app.buttons["Delete"])
        await waitUntil("Undo to go") { !app.buttons["undo"].exists && !app.staticTexts["Gone by mistake"].exists }

        await tap(app.buttons["Browse"])
        await tap(app.buttons["Archived"])
        let restore = app.buttons["Restore Gone by mistake"]
        await appears(restore)
        shot("archived")
        restore.tap()
        await appears(app.staticTexts["No archived tasks"])
        await assertTasksShown(["Gone by mistake"])
    }

    func testTomorrowShowsItsTimeSwipeDeletesOnTasksAndDeletingAListAsks() async throws {
        let harness = try launchWithHarness()
        try harness.send(["op": "createTask", "title": "Pay the rent", "list": "Home", "dueInDays": 1, "dueTime": "21:00"])
        await tap(app.buttons["Tasks"])
        await appears(app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Tomorrow 9:00'")).firstMatch)
        shot("tomorrow-time")

        app.staticTexts["Pay the rent"].swipeLeft()
        await tap(app.buttons["Delete"])
        await tap(app.buttons["undo"])
        await appears(app.staticTexts["Pay the rent"])

        await tap(app.buttons["Browse"])
        await tap(app.buttons["All Lists"])
        let row = app.collectionViews.cells.containing(.staticText, identifier: "Home").firstMatch
        await appears(row)
        row.swipeLeft()
        await tap(app.buttons["Delete"])
        let question = app.alerts["Delete \u{201C}Home\u{201D}?"]
        await appears(question)
        shot("delete-list-asks")
        question.buttons["Cancel"].tap()
        await appears(app.staticTexts["Home"])
    }

    // MARK: - Notification permission

    /// Nothing asks before the person has seen the app, nor for a due date alone; the first reminder does.
    func testIOSAsksForNotificationsOnlyWhenAReminderIsSet() async throws {
        try launch(accepted: false)
        let alert = XCUIApplication(bundleIdentifier: "com.apple.springboard").alerts.firstMatch
        // not the shared waits until the last step: they answer the alert themselves
        let accept = app.buttons["disclaimer.accept"]
        XCTAssertTrue(accept.waitForExistence(timeout: 60))
        XCTAssertFalse(alert.waitForExistence(timeout: 15), "a system question over the first-run notice")
        shot("first-run")
        accept.tap()
        XCTAssertFalse(alert.waitForExistence(timeout: 10), "asked before anything needed it")

        // a new task is due today: still no question
        await addTask("Water the plants")
        XCTAssertFalse(alert.waitForExistence(timeout: 10), "asked for a due date")

        await tap(app.buttons["Add task"])
        let field = app.textFields["Task name"]
        await appears(field)
        field.typeText("Ring me")
        await tap(app.buttons["Reminder"])
        field.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        field.typeText("\n")
        XCTAssertTrue(alert.waitForExistence(timeout: 60), "a reminder was set and iOS was never asked")
        shot("first-reminder-asks")
    }

    // MARK: - The page itself

    func testTheTaskPageStaysOpenWhenItsTaskLeavesTheList() async throws {
        try launch()
        await addTask("Renew the passport")
        await tap(app.buttons["Today"])
        await open("Renew the passport")
        let due = app.switches["Due Date"].firstMatch
        await reveal(due)
        due.coordinate(withNormalizedOffset: CGVector(dx: 0.92, dy: 0.5)).tap()
        await waitUntil("no due date") { due.value as? String == "0" }

        // leaving the app saves the page, and the task is no longer one of today's
        XCUIDevice.shared.press(.home)
        await waitUntil("the app left the screen") { self.app.state != .runningForeground }
        app.activate()
        try await Task.sleep(for: .seconds(2))
        XCTAssertTrue(app.navigationBars["Task Details"].exists, "the page closed by itself")
        XCTAssertEqual(due.value as? String, "0")
        shot("page-stays")
        await save()
        XCTAssertFalse(app.staticTexts["Renew the passport"].exists, "still on Today, so this proved nothing")
        await tap(app.buttons["Tasks"])
        shot("page-stays-list")
    }

    // MARK: - Reminders

    func testAReminderStartsAheadAndAPastOneIsRefused() async throws {
        try launch()
        await addTask("Call the plumber")
        await open("Call the plumber")

        // it starts an hour ahead; the app may read the clock a minute or so before or after this does
        await reveal(reminderSwitch)
        let earliest = Date().addingTimeInterval(3600)
        reminderSwitch.coordinate(withNormalizedOffset: CGVector(dx: 0.92, dy: 0.5)).tap()
        await appears(reminderPart(0))
        let hourAhead = Set((0...3).map { Self.time(earliest.addingTimeInterval(Double($0) * 60)) })
        let start = reminderPart(1).label
        XCTAssertTrue(hourAhead.contains(Self.plain(start)), "\(start) is not an hour ahead: \(hourAhead)")
        XCTAssertFalse(tooLate.exists)
        shot("detail-reminder")

        await pickLastMonth()
        await appears(tooLate)
        if tooLate.frame.maxY > app.frame.maxY - 40 { app.swipeUp(velocity: .slow) }
        shot("detail-reminder-passed")

        // Save says so and stays
        await tap(app.navigationBars["Task Details"].buttons["Save"])
        let refusal = app.alerts["That reminder would never ring"]
        await appears(refusal)
        shot("detail-reminder-refused")
        refusal.buttons["OK"].tap()
        await waitUntil("the message closed") { !refusal.exists }
        XCTAssertTrue(app.navigationBars["Task Details"].exists)

        // swiped away, the rest is kept and the app says what was not
        await swipeSheetAway("Task Details")
        let notice = app.alerts.matching(NSPredicate(format: "label CONTAINS 'was not saved'")).firstMatch
        await appears(notice)
        shot("reminder-not-saved")
        notice.buttons.firstMatch.tap()
        await open("Call the plumber")
        await reveal(reminderSwitch)
        await reveal(app.switches["Estimated Duration"].firstMatch) // the row after it, so the message would be there
        XCTAssertFalse(tooLate.exists, "a reminder that cannot ring was saved")
    }

    /// Pick the 15th of last month in the reminder's pop-up calendar.
    private func pickLastMonth() async {
        let previous = app.buttons.matching(identifier: "DatePicker.PreviousMonth")
        await tap(reminderPart(0))
        // the due date's calendar is on the page as well, above the reminder and its pop-up
        await waitUntil("the reminder's calendar") { previous.count == 2 }
        previous.allElementsBoundByIndex.max { $0.frame.minY < $1.frame.minY }?.tap()
        let lastMonth = NSPredicate(format: "label CONTAINS ' 15' AND NOT label CONTAINS %@", Self.monthName(Date()))
        await appears(app.buttons.matching(lastMonth).firstMatch).tap()
        app.navigationBars["Task Details"].coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        await waitUntil("the calendar closed") { previous.count < 2 }
    }

    private var reminderSwitch: XCUIElement { app.switches["Reminder"].firstMatch }
    private var tooLate: XCUIElement { app.staticTexts["detail.reminderPassed"] }

    /// The day (0) or the time (1) of the "Remind at" row.
    private func reminderPart(_ i: Int) -> XCUIElement {
        app.datePickers.buttons["Date and Time Picker"].buttons.element(boundBy: i)
    }

    /// "10:28 PM", whichever space the system puts in it.
    private static func time(_ date: Date) -> String { plain(date.formatted(date: .omitted, time: .shortened)) }
    private static func plain(_ s: String) -> String { s.replacingOccurrences(of: "\u{202F}", with: " ") }
    private static func monthName(_ date: Date) -> String { date.formatted(.dateTime.month(.wide)) }

    // MARK: - The task page

    private func open(_ title: String) async {
        await tap(app.staticTexts[title])
        await appears(app.navigationBars["Task Details"])
    }

    private func save() async {
        await tap(app.navigationBars["Task Details"].buttons["Save"])
        await waitUntil("the task page to close") { !self.app.navigationBars["Task Details"].exists }
    }
}
