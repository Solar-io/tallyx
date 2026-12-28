import XCTest

/// A damaged store shows the recovery screen; Start clean works from there and from Settings.
@MainActor
final class RecoveryScreenTests: UITestCase {
    private func confirmStartClean() async {
        let button = app.alerts["Start clean?"].buttons["Start clean"]
        await appears(button)
        button.tap()
    }

    /// The app says what happened in an alert after Start clean.
    private func dismissNotice() async {
        let ok = app.alerts.buttons["OK"]
        await appears(ok)
        ok.tap()
    }

    func testTheRecoveryScreenOffersTheAutomaticCopyAndItWorks() async throws {
        try launch()
        await addTask("In the copy")
        // leaving the app takes the copy
        XCUIDevice.shared.press(.home)
        try await Task.sleep(for: .seconds(5))

        try launch(damageStore: true)
        let offer = app.buttons["recovery.restoreCopy"]
        await appears(offer)
        XCTAssertTrue(offer.label.hasPrefix("Restore the copy from "), offer.label)
        shot("recovery-copy")
        await tap(offer)
        let restore = app.alerts["Restore this backup?"].buttons["Restore"]
        await appears(restore)
        restore.tap()
        await dismissNotice()
        await appears(app.staticTexts["In the copy"])
    }

    func testADamagedStoreShowsRecoveryAndStartCleanAndTheErrorLogWork() async throws {
        try launch()
        await addTask("Before the damage")

        try launch(damageStore: true)
        await appears(app.buttons["recovery.retry"])
        XCTAssertTrue(app.buttons["recovery.restore"].exists)
        await appears(app.buttons["recovery.export"])
        XCTAssertFalse(app.buttons["Add task"].exists, "no lists over a store that did not open")
        shot("recovery")

        await tap(app.buttons["recovery.retry"])
        await appears(app.staticTexts["recovery.message"])
        XCTAssertTrue(app.staticTexts["recovery.message"].label.hasSuffix("use one of the ways above."), "the ways are above the message")

        await tap(app.buttons["recovery.log"])
        let text = app.staticTexts["log.text"]
        await appears(text)
        XCTAssertTrue(text.label.contains("could not be opened"), text.label)
        await tap(app.buttons["log.copy"])
        await appears(app.staticTexts["log.copied"])
        shot("recovery-log")
        app.navigationBars["Error log"].buttons.firstMatch.tap()

        await tap(app.buttons["recovery.startClean"])
        await confirmStartClean()
        await addTask("After start clean")
        XCTAssertFalse(app.staticTexts["Before the damage"].exists)

        // and from Settings, where the set-aside files are offered
        await openSettings()
        await tap(app.buttons["settings.log"])
        await appears(app.staticTexts["log.text"])
        app.navigationBars["Error log"].buttons.firstMatch.tap()
        await tap(app.buttons["settings.startClean"])
        await appears(app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Save tallyx-set-aside-'")).firstMatch)
        await tap(app.buttons["startClean.button"])
        await confirmStartClean()
        await dismissNotice()
        await tap(app.buttons["Today"])
        await appears(app.buttons["Add task"])
        XCTAssertFalse(app.staticTexts["After start clean"].exists)

        // the library put away is still there
        await openSettings()
        await tap(app.buttons["settings.startClean"])
        await tap(app.buttons["startClean.switchBack"])
        await tap(app.buttons["Today"])
        await appears(app.staticTexts["After start clean"])
        shot("recovery-switched-back")
    }
}
