import XCTest

/// (4) Upgrade: `scripts/ios-ui-tests.sh upgrade` runs `testSeed` against an older build, installs the new build
/// over it, then runs `testVerify`. Neither means anything on its own, so both are skipped outside that script.
final class UpgradeTests: UITestCase {
    private let titles = ["Upgrade alpha", "Upgrade bravo", "Upgrade charlie"]
    /// Position of blue (#3B82F6) in the accent grid.
    private let accent = 8

    override func setUp() async throws {
        try await super.setUp()
        try XCTSkipUnless(ProcessInfo.processInfo.environment["TALLYX_UI_UPGRADE"] == "1", "run by scripts/ios-ui-tests.sh upgrade")
    }

    private func openAppearance() async {
        await openSettings()
        await tap(app.buttons["Appearance"])
    }

    func testSeed() async throws {
        try launch()
        for t in titles { await addTask(t) }
        // rows carry no identifier of their own, so take the circle on bravo's row
        let bravo = app.staticTexts["Upgrade bravo"]
        let circles = app.buttons.matching(identifier: "Mark complete")
        let circle = circles.allElementsBoundByIndex.first { abs($0.frame.midY - bravo.frame.midY) < 30 }
        try XCTUnwrap(circle, "no completion circle beside bravo").tap()
        await waitUntil("bravo to be completed") { circles.count == 2 }
        shot("4-old-tasks")

        await openAppearance()
        await tap(app.buttons["Dark"])
        await tap(app.buttons.matching(identifier: "Accent color").element(boundBy: accent))
        await waitUntil("blue to be selected") { app.buttons.matching(identifier: "Accent color").element(boundBy: accent).isSelected }
        shot("4-old-appearance")
        // leaving the foreground writes UserDefaults out before the next install replaces the process
        XCUIDevice.shared.press(.home)
        try await Task.sleep(nanoseconds: 5_000_000_000)
    }

    func testVerify() async throws {
        try launch()
        await assertTasksShown(["Upgrade alpha", "Upgrade charlie"])
        shot("4-new-tasks")
        await tap(app.buttons["Browse"])
        await tap(app.buttons["Completed"])
        await appears(app.staticTexts["Upgrade bravo"])
        XCTAssertFalse(app.staticTexts["Upgrade alpha"].exists, "only bravo was completed")
        shot("4-new-completed")

        try launch()
        await openAppearance()
        await reveal(app.buttons.matching(identifier: "Accent color").element(boundBy: accent))
        XCTAssertTrue(app.buttons.matching(identifier: "Accent color").element(boundBy: accent).isSelected, "accent survived")
        shot("4-new-appearance")
    }
}
