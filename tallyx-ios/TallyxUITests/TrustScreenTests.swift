import XCTest

/// Typed text is never lost, a silent reminder is warned about, and the data screen is there.
@MainActor
final class TrustScreenTests: UITestCase {
    private var addButton: XCUIElement { app.buttons.matching(NSPredicate(format: "label == 'Add task'")).firstMatch }

    private func value(_ element: XCUIElement) -> String { element.value as? String ?? "" }

    func testTypedTextSurvivesASheetSwipedAway() async throws {
        try launch()
        let field = app.textFields["Task name"]

        await tap(addButton)
        await appears(field)
        field.typeText("Call the plumber")
        await swipeSheetAway("Add task")
        try launch() // and the app being ended
        await tap(addButton)
        await appears(field)
        await waitUntil("the draft back in the box") { self.value(field) == "Call the plumber" }
        shot("trust-draft-restored")

        // Cancel throws it away
        await tap(app.buttons["Cancel"])
        await tap(addButton)
        await appears(field)
        XCTAssertNotEqual(value(field), "Call the plumber")
        field.typeText("Water plants\n")
        await waitUntil("added") { !field.exists }

        // Details swiped away keep the edit
        await tap(app.staticTexts["Water plants"])
        await appears(app.navigationBars["Task Details"])
        // a growing text field: found by what it holds, whichever element type iOS gives it
        let title = app.descendants(matching: .any).matching(NSPredicate(format: "value == 'Water plants' AND (elementType == %d OR elementType == %d)",
                                                                        XCUIElement.ElementType.textField.rawValue,
                                                                        XCUIElement.ElementType.textView.rawValue)).firstMatch
        await appears(title)
        title.coordinate(withNormalizedOffset: CGVector(dx: 0.98, dy: 0.5)).tap()
        app.typeText(" and ferns")
        await swipeSheetAway("Task Details")
        await appears(app.staticTexts["Water plants and ferns"])
        shot("trust-detail-kept")
    }

    func testARefusedReminderIsWarnedAboutAndTheDataScreenOffersBackupAndCSV() async throws {
        try launch()
        await tap(addButton)
        let field = app.textFields["Task name"]
        await appears(field)
        field.typeText("Ring me")
        await tap(app.buttons["Reminder"])
        // iOS asks as the task is saved; the test's waits answer "Don't Allow"
        field.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        field.typeText("\n")
        await appears(app.staticTexts["reminderWarning"])
        XCTAssertTrue(app.buttons["reminderWarning.action"].exists)
        shot("trust-reminders-off")

        await openSettings()
        XCTAssertFalse(app.buttons["Sign in to a Tallyx server"].exists, "a new install offers no server")
        await reveal(app.buttons["settings.data"])
        await tap(app.buttons["settings.data"])
        await appears(app.buttons["data.backup"])
        await appears(app.buttons["data.restore"])
        await appears(app.buttons["data.csv"])
        shot("trust-your-data")
    }
}
