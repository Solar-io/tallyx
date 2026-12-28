import XCTest
import Network
import DevsyncClient

/// A TCP listener on loopback standing for an address a pairing code names. It counts who connects.
final class Sentinel: @unchecked Sendable {
    private let listener: NWListener
    private let lock = NSLock()
    private var count = 0

    var connections: Int { lock.withLock { count } }
    var port: Int { Int(listener.port?.rawValue ?? 0) }

    init() throws {
        listener = try NWListener(using: .tcp, on: .any)
        listener.newConnectionHandler = { [weak self] c in
            self?.lock.withLock { self?.count += 1 }
            c.cancel()
        }
        listener.start(queue: DispatchQueue(label: "sentinel"))
    }

    deinit { listener.cancel() }
}

/// Sync and devices on the iPhone. Each test expects a freshly installed app.
final class SyncScreenTests: UITestCase {

    private func requireFreshApp() async {
        await waitUntil("a fresh install (\"Sync my devices\")") { app.buttons["sync.start"].exists }
    }

    /// Sync my devices → email → code. Returns the pairing code the app then shows.
    private func turnOnSync(email: String) async throws -> String {
        await tap(app.buttons["sync.start"])
        await type(email + "\n", into: app.textFields["sync.email"])
        await tap(app.buttons["sync.sendCode"])
        let pin = try await mailedCode(to: email)
        await type(pin, into: app.textFields["sync.emailCode"])
        await tap(app.buttons["sync.confirmCode"])
        let code = app.staticTexts["sync.code"]
        await reveal(code)
        return code.label
    }

    private func enterJoinCode(_ code: String) async {
        let field = app.textFields["sync.joinField"]
        // the return key closes the keyboard, so the buttons under the field can be reached
        await type(code + "\n", into: field)
        XCTAssertEqual((field.value as? String)?.replacingOccurrences(of: "-", with: ""),
                       code.replacingOccurrences(of: "-", with: ""), "the field holds the code as entered")
    }

    private func confirmFreshAfterCancel() async throws {
        XCTAssertFalse(app.staticTexts["sync.confirmAddress"].exists)
        XCTAssertFalse(app.staticTexts["A join did not finish."].exists)
        XCTAssertFalse(app.otherElements["sync.joining"].exists)
    }

    /// (1) A code naming an unknown relay or local network host asks first, with "bring" as chosen beside the code;
    /// Cancel changes nothing.
    func testUnfamiliarAddressAsksAndCancelChangesNothing() async throws {
        try launch()
        await addTask("Keep me here")
        try launch(syncScreen: true)
        await requireFreshApp()

        let relay = try Sentinel(), host = try Sentinel()
        await waitUntil("the sentinels to listen") { relay.port > 0 && host.port > 0 }
        let key = Data(repeating: 7, count: 32)
        let cases: [(name: String, code: String, address: String)] = [
            ("relay", try encodePairing(PairingPayload(key: key, relayURL: "http://127.0.0.1:\(relay.port)")), "http://127.0.0.1:\(relay.port)"),
            ("lan", try encodePairing(PairingPayload(key: key, lan: "127.0.0.1:\(host.port)")), "127.0.0.1:\(host.port)"),
        ]
        for c in cases {
            // a relaunch empties the field
            try launch(syncScreen: true)
            await requireFreshApp()
            await enterJoinCode(c.code)
            await tap(app.buttons["sync.join"])
            let address = app.staticTexts["sync.confirmAddress"]
            await appears(address)
            XCTAssertEqual(address.label, c.address, c.name)
            let bring = app.switches["sync.confirmBring"]
            await reveal(bring)
            XCTAssertEqual(bring.value as? String, "1", "bring stays as chosen beside the code for an unfamiliar \(c.name)")
            XCTAssertEqual(bring.label, "Bring the 1 task on this device too")
            shot("1-confirm-\(c.name)")

            await tap(app.buttons["Cancel"])
            await reveal(app.textFields["sync.joinField"])
            try await confirmFreshAfterCancel()
            shot("1-cancelled-\(c.name)")
        }

        // Nothing was sent to either address, and nothing is waiting to happen at the next launch.
        try launch(syncScreen: true)
        await requireFreshApp()
        try await confirmFreshAfterCancel()
        XCTAssertFalse(app.staticTexts["sync.status"].exists, "sync is still off")
        XCTAssertEqual(relay.connections, 0, "nothing connected to the unknown relay")
        XCTAssertEqual(host.connections, 0, "nothing connected to the unknown host")
        await assertTasksShown(["Keep me here"])
        await openSettings()
        await appears(app.staticTexts["My tasks"])
        shot("1-after-relaunch")
    }

    /// (2) The device list names both devices, and Remove takes the other one off it.
    func testDeviceListAndRemove() async throws {
        try launch(syncScreen: true)
        await requireFreshApp()
        let code = try await turnOnSync(email: "list-\(UUID().uuidString.prefix(8))@example.test")

        let peer = try await Peer(relay: try Self.relayURL())
        try await peer.join(code)

        // the list is read when the screen opens
        try launch(syncScreen: true)
        let mine = app.staticTexts["iPhone (this device)"]
        let other = app.staticTexts[Peer.name]
        await reveal(other)
        await reveal(mine)
        let remove = app.buttons["Remove"]
        await reveal(remove)
        XCTAssertEqual(app.buttons.matching(identifier: "Remove").count, 1, "only the other device can be removed")
        shot("2-two-devices")

        // a device that still runs would put itself back on the list
        await peer.stop()
        await tap(remove)
        await waitUntil("the other device to leave the list") { !other.exists && !remove.exists }
        await reveal(mine)
        shot("2-removed")

        try launch(syncScreen: true)
        await reveal(mine)
        await reveal(app.staticTexts["Add another device to start syncing"])
        XCTAssertFalse(other.exists, "still gone when the relay is asked again")
        XCTAssertFalse(app.buttons["Remove"].exists)
    }

    /// (3) Local tasks survive turning sync on, and survive joining another library with "bring" on.
    func testLocalTasksSurviveSyncOnAndJoinWithBring() async throws {
        let local = ["Local alpha", "Local bravo"]
        try launch()
        for t in local { await addTask(t) }

        try launch(syncScreen: true)
        await requireFreshApp()
        _ = try await turnOnSync(email: "own-\(UUID().uuidString.prefix(8))@example.test")
        shot("3-sync-on")
        try launch()
        await assertTasksShown(local)
        shot("3-tasks-after-sync-on")

        let peer = try await Peer(relay: try Self.relayURL())
        try await peer.addTask("Peer charlie")
        let code = try await peer.turnOnSync(email: "peer-\(UUID().uuidString.prefix(8))@example.test") { try await self.mailedCode(to: $0) }

        try launch(syncScreen: true)
        await enterJoinCode(code)
        let bring = app.switches["sync.bring"]
        await reveal(bring)
        XCTAssertEqual(bring.value as? String, "1", "bring is on for this app's own relay")
        XCTAssertEqual(bring.label, "Bring the 2 tasks on this device too")
        shot("3-before-join")
        await tap(app.buttons["sync.join"])
        XCTAssertFalse(app.staticTexts["sync.confirmAddress"].exists, "this app's own relay needs no confirmation")
        // joining opens another library, which rebuilds every screen: the confirmation has to survive that
        await waitUntil("the join to finish") { app.staticTexts["Joined. Your tasks are loaded."].exists }
        shot("3-joined")
        // it stays until it is answered
        try await Task.sleep(nanoseconds: 5_000_000_000)
        XCTAssertTrue(app.alerts.buttons["OK"].exists, "the confirmation is still there")
        await tap(app.alerts.buttons["OK"])

        let all = local + ["Peer charlie"]
        await assertTasksShown(all)
        shot("3-tasks-after-join")
        await waitUntil("the brought tasks to reach the other device") { peer.titles == Set(all) }
        try launch()
        await assertTasksShown(all)
        await peer.stop()
    }
}
