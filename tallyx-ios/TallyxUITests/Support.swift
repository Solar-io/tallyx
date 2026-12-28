import XCTest

/// Shared plumbing for the iPhone UI tests. They need the local hosted relay that `scripts/ios-ui-tests.sh` starts
/// (never the shared service) and a freshly installed app: run them through that script.
///
/// Waits are async on purpose: the second device (`Peer`) syncs on the main actor of this process, and a blocking
/// `waitForExistence` would stall it. Timeouts are generous because build machines can be heavily loaded.
@MainActor
class UITestCase: XCTestCase {
    static let patience: TimeInterval = 120

    let app = XCUIApplication()

    override func setUp() async throws {
        continueAfterFailure = false
    }

    // MARK: - Environment

    /// Set by the script as `TEST_RUNNER_<name>`.
    static func setting(_ name: String) throws -> String {
        guard let v = ProcessInfo.processInfo.environment[name], !v.isEmpty else {
            XCTFail("\(name) is not set: run these tests with scripts/ios-ui-tests.sh")
            throw CancellationError()
        }
        return v
    }

    static func relayURL() throws -> String { try setting("TALLYX_UI_RELAY") }

    /// The 6-digit code the relay's sign-in page "mailed" to `email`.
    func mailedCode(to email: String) async throws -> String {
        let sink = try Self.setting("TALLYX_UI_MAIL")
        var pin: String?
        await waitUntil("a code mailed to \(email)") {
            let text = (try? String(contentsOfFile: sink, encoding: .utf8)) ?? ""
            for line in text.split(separator: "\n") {
                guard let o = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any],
                      (o["to"] as? String)?.lowercased() == email.lowercased() else { continue }
                pin = o["pin"] as? String
            }
            return pin != nil
        }
        return try XCTUnwrap(pin)
    }

    // MARK: - Waiting

    func waitUntil(_ what: String, timeout: TimeInterval = UITestCase.patience, file: StaticString = #filePath, line: UInt = #line,
                   _ condition: () async -> Bool) async {
        let deadline = Date().addingTimeInterval(timeout)
        repeat {
            await dismissSystemAlert()
            if await condition() { return }
            try? await Task.sleep(nanoseconds: 300_000_000)
        } while Date() < deadline
        shot("timeout")
        XCTFail("timed out waiting for \(what)\n\(app.debugDescription)", file: file, line: line)
    }

    @discardableResult
    func appears(_ element: XCUIElement, file: StaticString = #filePath, line: UInt = #line) async -> XCUIElement {
        await waitUntil("\(element)", file: file, line: line) { element.exists }
        return element
    }

    /// The notification permission prompt belongs to SpringBoard and may arrive at any moment.
    private func dismissSystemAlert() async {
        let alert = XCUIApplication(bundleIdentifier: "com.apple.springboard").alerts.firstMatch
        guard alert.exists else { return }
        for label in ["Don\u{2019}t Allow", "Don't Allow"] where alert.buttons[label].exists {
            alert.buttons[label].tap()
            return
        }
    }

    // MARK: - Driving

    /// Launch (or relaunch). With `syncScreen`, a DEBUG build opens straight on Sync and devices.
    func launch(syncScreen: Bool = false, damageStore: Bool = false, theme: String? = nil, accepted: Bool = true) throws {
        app.terminate()
        app.launchArguments = ["-TallyxRelayURL", try Self.relayURL()]
        // past the first-run disclaimer, which would cover the screens under test
        if accepted { app.launchArguments += ["-txDisclaimerAccepted", "YES"] }
        if syncScreen { app.launchArguments += ["-TallyxSimOpen", "sync"] }
        if damageStore { app.launchArguments += ["-TallyxSimDamageStore", "YES"] }
        if let theme { app.launchArguments += ["-appearance.theme", theme] }
        app.launch()
    }

    /// Scroll the list until `element` can be tapped. A List only builds the rows near the screen.
    @discardableResult
    func reveal(_ element: XCUIElement, file: StaticString = #filePath, line: UInt = #line) async -> XCUIElement {
        var swipes = 0
        await waitUntil("\(element) on screen", file: file, line: line) {
            if element.exists && element.isHittable { return true }
            // down the list first, then back up
            if swipes % 16 < 8 { app.swipeUp(velocity: .slow) } else { app.swipeDown(velocity: .slow) }
            swipes += 1
            return false
        }
        return element
    }

    func tap(_ element: XCUIElement, file: StaticString = #filePath, line: UInt = #line) async {
        await reveal(element, file: file, line: line).tap()
    }

    func type(_ text: String, into element: XCUIElement, file: StaticString = #filePath, line: UInt = #line) async {
        await tap(element, file: file, line: line)
        await waitUntil("the keyboard", file: file, line: line) { app.keyboards.firstMatch.exists }
        element.typeText(text)
    }

    /// Drag the sheet down from its navigation bar, as a person throws it away by accident.
    func swipeSheetAway(_ title: String) async {
        let bar = app.navigationBars[title]
        await appears(bar)
        let from = bar.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.2))
        from.press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.99)),
                   withVelocity: .fast, thenHoldForDuration: 0)
        await waitUntil("\(title) closed") { !bar.exists }
    }

    func addTask(_ title: String) async {
        await tap(app.buttons["Add task"])
        let field = app.textFields["Task name"]
        await appears(field)
        await type(title + "\n", into: field)
        await waitUntil("the add sheet to close") { !field.exists }
        await appears(app.staticTexts[title])
    }

    /// Every title must be listed on the Today tab (quick add dates a task today).
    func assertTasksShown(_ titles: [String], file: StaticString = #filePath, line: UInt = #line) async {
        await tap(app.buttons["Today"], file: file, line: line)
        for t in titles { await reveal(app.staticTexts[t], file: file, line: line) }
    }

    /// Browse › Settings, without the DEBUG launch argument.
    func openSettings() async {
        await tap(app.buttons["Browse"])
        await tap(app.buttons["Settings"])
        await appears(app.navigationBars["Settings"])
    }

    /// Keep a picture in the result bundle and, when the script asks, as a PNG.
    func shot(_ name: String) {
        let image = XCUIScreen.main.screenshot()
        let attachment = XCTAttachment(screenshot: image)
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
        if let dir = ProcessInfo.processInfo.environment["TALLYX_UI_SHOTS"] {
            try? image.pngRepresentation.write(to: URL(fileURLWithPath: dir).appendingPathComponent(name + ".png"))
        }
    }
}
