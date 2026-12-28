import XCTest

/// App Store screenshots, on example tasks only. Not a test of behaviour: run through
/// `scripts/ios-screenshots.sh`, which sets `TALLYX_UI_SHOTS`. Skipped everywhere else.
@MainActor
final class StoreScreenshots: UITestCase {
    private var addButton: XCUIElement { app.buttons.matching(NSPredicate(format: "label == 'Add task'")).firstMatch }

    private func allowNotifications() async {
        let allow = XCUIApplication(bundleIdentifier: "com.apple.springboard").alerts.buttons["Allow"]
        if allow.waitForExistence(timeout: 5) { allow.tap() }
    }

    private func add(_ text: String, important: Bool = false) async {
        let field = app.textFields["Task name"]
        addButton.tap()
        XCTAssertTrue(field.waitForExistence(timeout: 30))
        field.tap()
        field.typeText(text)
        if important { app.buttons.matching(NSPredicate(format: "label == 'Favorite' OR identifier == 'star'")).firstMatch.tap() }
        field.typeText("\n")
        await allowNotifications()
        XCTAssertTrue(field.waitForNonExistence(timeout: 30))
    }

    func testStoreScreenshots() async throws {
        try XCTSkipIf(ProcessInfo.processInfo.environment["TALLYX_STORE_SHOTS"] == nil,
                      "run with scripts/ios-screenshots.sh")
        app.launchArguments = ["-txDisclaimerAccepted", "YES"]
        app.launch()
        XCTAssertTrue(addButton.waitForExistence(timeout: 60))

        await add("Call mum today", important: true)
        await add("Send the invoice today")
        await add("Water the plants today")
        await add("Buy coffee beans today")
        await add("Book the dentist tomorrow", important: true)
        await add("Renew passport friday")
        await add("Plan the weekend trip saturday")
        try await Task.sleep(nanoseconds: 3_000_000_000)

        app.buttons["Today"].firstMatch.tap()
        try await Task.sleep(nanoseconds: 1_000_000_000)
        shot("01-today")

        addButton.tap()
        let field = app.textFields["Task name"]
        XCTAssertTrue(field.waitForExistence(timeout: 30))
        field.tap()
        field.typeText("Pick up the parcel tomorrow")
        try await Task.sleep(nanoseconds: 1_000_000_000)
        shot("02-quick-add")
        app.buttons["Cancel"].firstMatch.tap()

        app.buttons["Tasks"].firstMatch.tap()
        try await Task.sleep(nanoseconds: 4_000_000_000)
        shot("03-tasks")

        app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Book the dentist'")).firstMatch.tap()
        XCTAssertTrue(app.navigationBars["Task Details"].waitForExistence(timeout: 30))
        try await Task.sleep(nanoseconds: 1_000_000_000)
        shot("04-details")
        try launchAgain()

        app.buttons["Browse"].firstMatch.tap()
        try await Task.sleep(nanoseconds: 1_000_000_000)
        app.buttons.matching(NSPredicate(format: "label CONTAINS 'Important'")).firstMatch.tap()
        try await Task.sleep(nanoseconds: 3_000_000_000)
        shot("05-important")

        app.buttons["Search"].firstMatch.tap()
        let search = app.textFields["Tasks, lists, and more..."].exists
            ? app.textFields["Tasks, lists, and more..."] : app.searchFields.firstMatch
        XCTAssertTrue(search.waitForExistence(timeout: 10))
        search.tap()
        search.typeText("the")
        try await Task.sleep(nanoseconds: 2_000_000_000)
        shot("06-search")
    }

    private func launchAgain() throws {
        app.terminate()
        app.launch()
        XCTAssertTrue(addButton.waitForExistence(timeout: 60))
    }
}
