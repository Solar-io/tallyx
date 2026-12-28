import XCTest
import CryptoKit
import SwiftData
import TallyxCore
@testable import Tallyx
import DevsyncCore
import DevsyncClient
import DevsyncHost

// MARK: - Rig

/// A relay on 127.0.0.1 (a real `RelayEngine` over memory storage behind a real HTTP listener).
@MainActor
final class LoopbackRelay {
    private(set) var server: DevsyncHostServer
    private let engine: RelayEngine
    private(set) var port = 0
    var url: String { "http://127.0.0.1:\(port)" }

    init() {
        var cfg = RelayConfig()
        cfg.rateWritesPerMinute = 1_000_000
        cfg.rateReadsPerMinute = 1_000_000
        cfg.rateCreatesPerHour = 1_000_000
        engine = RelayEngine(storage: MemoryStorage(), config: cfg)
        server = DevsyncHostServer(engine: engine, bind: "127.0.0.1", port: 0)
    }

    /// The same relay, mailboxes and port, after `server.stop()`.
    func restart() async throws {
        server = DevsyncHostServer(engine: engine, bind: "127.0.0.1", port: UInt16(port))
        _ = try await server.start()
    }

    static func started() async throws -> LoopbackRelay {
        let r = LoopbackRelay()
        r.port = Int(try await r.server.start())
        return r
    }

    /// The status a signed read of a mailbox gets: 200 when it exists, 404 when it is gone.
    func status(of keys: Keys) async throws -> Int {
        try await RelayClient(id: "relay", baseURL: URL(string: url)!, keys: keys).getPage(after: nil, limit: 1).status
    }
}

@MainActor
final class FakeScheduler: ReminderScheduling {
    private(set) var rescheduled: [(id: String, reminderAt: Date?)] = []
    private(set) var cancelled: [String] = []
    func reschedule(_ task: TaskEntity) async { rescheduled.append((task.id, task.reminderAt)) }
    func cancel(taskId: String) { cancelled.append(taskId) }
}

/// One "iPhone": its own registry (support directory, defaults, key store), store file and runtime.
@MainActor
struct Phone {
    let reg: LibraryRegistry
    let rt: DeviceLibraryRuntime
    let ctx: ModelContext
    let keys: MemoryLibraryKeyStore

    var titles: [String: String] {
        Dictionary(uniqueKeysWithValues: ((try? ctx.fetch(FetchDescriptor<TaskEntity>())) ?? []).map { ($0.id, $0.title) })
    }
    func task(_ id: String) -> TaskEntity? { (try? ctx.fetch(FetchDescriptor<TaskEntity>()))?.first { $0.id == id } }
    var libraryKey: Data? { keys.key(for: "lib") }
    var derived: Keys? { libraryKey.flatMap { try? deriveKeys($0) } }
}

@MainActor
final class SyncRig {
    let dir: URL
    private var containers: [ModelContainer] = []
    private var runtimes: [DeviceLibraryRuntime] = []

    init(_ tag: String) throws { dir = try makeTempDir(tag) }

    func registry(_ name: String, keyStore: LibraryKeyStore, defaultRelay: String? = nil) -> LibraryRegistry {
        LibraryRegistry(
            defaults: UserDefaults(suiteName: "tallyx-d3-\(UUID().uuidString)")!,
            supportDirectory: dir.appendingPathComponent(name),
            hasServerSession: { false }, serverStoreHasRows: { _ in false },
            keyStore: keyStore, defaultRelayURL: defaultRelay, engineTuning: (30, 120))
    }

    func phone(_ name: String, reminders: ReminderScheduling? = nil, keys: MemoryLibraryKeyStore = MemoryLibraryKeyStore()) throws -> Phone {
        let reg = registry(name, keyStore: keys)
        let c = try reg.makeContainer(for: .device(libraryId: "lib"))
        containers.append(c)
        let rt = reg.makeRuntime(libraryId: "lib", context: c.mainContext, reminders: reminders)
        runtimes.append(rt)
        return Phone(reg: reg, rt: rt, ctx: c.mainContext, keys: keys)
    }

    func shutDown() async {
        for r in runtimes { await r.shutDown() }
        try? FileManager.default.removeItem(at: dir)
    }
}

@MainActor
func eventually(_ timeout: TimeInterval = 15, _ cond: () async -> Bool) async -> Bool {
    let end = Date().addingTimeInterval(timeout)
    while Date() < end {
        if await cond() { return true }
        try? await Task.sleep(nanoseconds: 60_000_000)
    }
    return await cond()
}

// MARK: - Tests

@MainActor
final class DeviceSyncTests: XCTestCase {
    private var rig: SyncRig!
    private var relay: LoopbackRelay!

    override func setUp() async throws {
        rig = try SyncRig("sync")
        relay = try await LoopbackRelay.started()
    }

    override func tearDown() async throws {
        relay.server.stop()
        await rig.shutDown()
    }

    /// `a` minted K and turned the relay on; `b` entered its code.
    private func relayPair(reminders: ReminderScheduling? = nil, host: Bool = false) async throws -> (a: Phone, b: Phone) {
        let a = try rig.phone("A", reminders: reminders), b = try rig.phone("B")
        await a.rt.start()
        try await a.rt.turnOnRelay(url: relay.url)
        if host { try await a.rt.setLanHosting(true) }
        try join(b, to: a)
        await b.rt.start()
        return (a, b)
    }

    /// What typing A's code on B does for a library that has not paired yet.
    private func join(_ b: Phone, to a: Phone, lanPeer: String? = nil) throws {
        let payload = try decodePairing(try a.rt.pairingCode())
        try b.keys.setKey(payload.key, for: "lib")
        b.reg.configStore.save(LibrarySyncConfig(relayURL: try SyncAddress.relay(relay.url), lanPeer: lanPeer), "lib")
    }

    // MARK: relay

    func testRelaySyncBothWaysFromTheIPhone() async throws {
        let (a, b) = try await relayPair()
        let id = try await a.rt.writer.createTask(TaskDraft(title: "from A"))
        let arrived = await eventually { b.titles[id] == "from A" }
        XCTAssertTrue(arrived, "A's task reaches B through the relay")

        try await b.rt.writer.updateTask(id: id, TaskPatch(title: "edited on B"))
        let back = await eventually { a.titles[id] == "edited on B" }
        XCTAssertTrue(back, "B's edit reaches A")
    }

    func testTheSameNotesChangedOnTwoPhonesApartAreBothKept() async throws {
        let (a, b) = try await relayPair()
        let id = try await a.rt.writer.createTask(TaskDraft(title: "Shopping", notes: "start"))
        let arrived = await eventually { b.titles[id] == "Shopping" }
        XCTAssertTrue(arrived)

        relay.server.stop()
        try await Task.sleep(nanoseconds: 500_000_000)
        try await a.rt.writer.updateTask(id: id, TaskPatch(notes: "from A"))
        try await Task.sleep(nanoseconds: 10_000_000)
        try await b.rt.writer.updateTask(id: id, TaskPatch(notes: "from B"))
        try await relay.restart()
        await a.rt.becameActive()
        await b.rt.becameActive()

        func listing(_ p: Phone) -> [String] {
            ((try? p.ctx.fetch(FetchDescriptor<TaskEntity>())) ?? []).map { "\($0.title) | \($0.notes ?? "")" }.sorted()
        }
        let want = ["Shopping (conflict copy) | from A", "Shopping | from B"]
        let both = await eventually(30) { listing(a) == want && listing(b) == want }
        XCTAssertTrue(both, "A: \(listing(a)) B: \(listing(b))")
    }

    // MARK: LAN

    func testLanHostAndPeerSyncBothWaysWithNoRelay() async throws {
        let a = try rig.phone("A"), b = try rig.phone("B")
        await a.rt.start()
        try await a.rt.setLanHosting(true)
        let port = try XCTUnwrap(a.rt.hostPort, "the host is listening")
        XCTAssertNil(a.rt.config.relayURL, "no relay is configured in this test")

        let payload = try decodePairing(try a.rt.pairingCode())
        try b.keys.setKey(payload.key, for: "lib")
        b.reg.configStore.save(LibrarySyncConfig(lanPeer: "127.0.0.1:\(port)"), "lib")
        await b.rt.start()

        let id = try await a.rt.writer.createTask(TaskDraft(title: "host edit"))
        let arrived = await eventually { b.titles[id] == "host edit" }
        XCTAssertTrue(arrived, "the host's edit reaches the Wi-Fi peer")
        try await b.rt.writer.updateTask(id: id, TaskPatch(title: "peer edit"))
        let back = await eventually { a.titles[id] == "peer edit" }
        XCTAssertTrue(back, "the peer's edit reaches the host")
        XCTAssertEqual(a.rt.statusLine("lan"), "Up to date")
    }

    func testHostKeepsItsStoredPortAndReportsAChange() async throws {
        let a = try rig.phone("A")
        await a.rt.start()
        try await a.rt.setLanHosting(true)
        let first = try XCTUnwrap(a.rt.hostPort)
        XCTAssertEqual(a.rt.config.lanPort, first, "the first port is stored")
        await a.rt.enteredBackground()
        XCTAssertNil(a.rt.hostPort, "the listener stops in the background")
        await a.rt.becameActive()
        XCTAssertEqual(a.rt.hostPort, first, "and comes back on the same port: \(a.rt.lastError ?? "no error")")
        XCTAssertFalse(a.rt.portChanged)
    }

    /// True when something answers on 127.0.0.1:port.
    private func listening(_ port: Int) async -> Bool {
        var req = URLRequest(url: URL(string: "http://127.0.0.1:\(port)/v1/info")!)
        req.timeoutInterval = 2
        return (try? await URLSession(configuration: .ephemeral).data(for: req)) != nil
    }

    /// The Mac app is a web page: the host must answer its origin with no setting, and still refuse others.
    func testLanHostAnswersTheMacAppOriginAndRefusesOthers() async throws {
        let host = try lanHost(port: 0)
        try await host.start()
        defer { host.stop() }
        let url = URL(string: "http://127.0.0.1:\(try XCTUnwrap(host.port))/v1/info")!
        func ask(_ origin: String) async throws -> (Int, String?) {
            var request = URLRequest(url: url)
            request.setValue(origin, forHTTPHeaderField: "Origin")
            let (_, response) = try await URLSession.shared.data(for: request)
            let http = try XCTUnwrap(response as? HTTPURLResponse)
            return (http.statusCode, http.value(forHTTPHeaderField: "Access-Control-Allow-Origin"))
        }
        let mac = try await ask("tauri://localhost")
        XCTAssertEqual(mac.0, 200)
        XCTAssertEqual(mac.1, "tauri://localhost")
        let other = try await ask("https://elsewhere.example")
        XCTAssertEqual(other.0, 403)
    }

    private func lanHost(port: Int) throws -> LanHost {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("lanhost-\(UUID().uuidString)")
        return try LanHost(directory: dir, port: port, bonjourName: nil, origins: [])
    }

    func testStopDuringASlowBindLeavesNothingListening() async throws {
        // Learn a free port, then release it.
        let probe = try lanHost(port: 0)
        let port = try await probe.start().port
        let alive = await listening(port)
        XCTAssertTrue(alive, "the probe sees a running host")
        probe.stop()
        let freed = await eventually { await !listening(port) }
        XCTAssertTrue(freed)

        let host = try lanHost(port: port)
        host.bindDelayNanos = 800_000_000
        let starting = Task { @MainActor in try await host.start() }
        try await Task.sleep(nanoseconds: 300_000_000)          // the listener is bound, start() is still awaiting
        host.stop()
        do { _ = try await starting.value; XCTFail("start() must stand down after stop()") }
        catch is LanHost.Superseded {}
        XCTAssertFalse(host.isRunning)
        XCTAssertNil(host.port)
        let quiet = await eventually { await !listening(port) }
        XCTAssertTrue(quiet, "nothing listens after the stop")
    }

    func testTurningHostingOffDuringAStartLeavesNoHost() async throws {
        let a = try rig.phone("A")
        await a.rt.start()
        try await a.rt.setLanHosting(true)
        let port = try XCTUnwrap(a.rt.hostPort)
        try await a.rt.setLanHosting(false)
        let freed = await eventually { await !listening(port) }
        XCTAssertTrue(freed)
        a.rt.hostBindDelayNanos = 800_000_000
        let on = Task { @MainActor in try await a.rt.setLanHosting(true) }
        try await Task.sleep(nanoseconds: 300_000_000)
        try await a.rt.setLanHosting(false)
        try? await on.value
        XCTAssertNil(a.rt.hostPort)
        XCTAssertNil(a.rt.host)
        let quiet = await eventually { await !listening(port) }
        XCTAssertTrue(quiet, "nothing listens after hosting is turned off")
    }

    func testHostingOffThenOnKeepsAJoinedPhoneSyncingBothWays() async throws {
        let a = try rig.phone("A"), b = try rig.phone("B")
        await a.rt.start()
        try await a.rt.setLanHosting(true)
        let port = try XCTUnwrap(a.rt.hostPort)
        let key = try XCTUnwrap(a.libraryKey)
        try b.keys.setKey(key, for: "lib")
        b.reg.configStore.save(LibrarySyncConfig(lanPeer: "127.0.0.1:\(port)"), "lib")
        await b.rt.start()
        let first = try await a.rt.writer.createTask(TaskDraft(title: "before"))
        let arrived = await eventually { b.titles[first] == "before" }
        XCTAssertTrue(arrived)

        try await a.rt.setLanHosting(false)
        // written while hosting is off: it must not be lost
        let offline = try await a.rt.writer.createTask(TaskDraft(title: "while off"))
        try await a.rt.setLanHosting(true)
        XCTAssertEqual(a.rt.hostPort, port, "same port: \(a.rt.lastError ?? "no error")")
        XCTAssertEqual(a.libraryKey, key, "the joined phone's key still works")

        let later = try await a.rt.writer.createTask(TaskDraft(title: "after"))
        await b.rt.retry()
        let got = await eventually(40) { b.titles[later] == "after" && b.titles[offline] == "while off" }
        XCTAssertTrue(got, "the joined phone has \(b.titles.values.sorted()), status \(b.rt.statusLine("lan"))")
        let back = try await b.rt.writer.createTask(TaskDraft(title: "from the joined phone"))
        let returned = await eventually(40) { a.titles[back] == "from the joined phone" }
        XCTAssertTrue(returned)
    }

    /// The stored port can still be held when hosting is turned on again. The host must start regardless.
    func testHostingStartsAgainWhenTheStoredPortIsStillHeld() async throws {
        let a = try rig.phone("A")
        await a.rt.start()
        try await a.rt.setLanHosting(true)
        let port = try XCTUnwrap(a.rt.hostPort)
        try await a.rt.setLanHosting(false)
        let freed = await eventually { await !listening(port) }
        XCTAssertTrue(freed)
        let occupant = try lanHost(port: port)
        let held = try await occupant.start().port
        XCTAssertEqual(held, port)
        defer { occupant.stop() }

        try await a.rt.setLanHosting(true)
        XCTAssertNotNil(a.rt.hostPort, a.rt.lastError ?? "no error")
        XCTAssertNotEqual(a.rt.hostPort, port)
        XCTAssertTrue(a.rt.portChanged, "codes shown earlier have to be shown again")
    }

    /// After a restart of the app the host is new, and only the stored port says where it listened.
    func testANewHostWhoseStoredPortIsHeldListensOnAnother() async throws {
        let occupant = try lanHost(port: 0)
        let port = try await occupant.start().port
        defer { occupant.stop() }
        let host = try lanHost(port: port)
        defer { host.stop() }
        let started = try await host.start()
        XCTAssertNotEqual(started.port, port)
        XCTAssertTrue(started.changed)
    }

    /// Switching to another library and back opens the same host files while the old runtime may still be alive.
    func testAShutDownRuntimeLetsGoOfTheHostFiles() async throws {
        let keys = MemoryLibraryKeyStore()
        let a = try rig.phone("A", keys: keys)
        await a.rt.start()
        try await a.rt.setLanHosting(true)
        await a.rt.shutDown()
        let again = a.reg.makeRuntime(libraryId: "lib", context: a.ctx, reminders: nil)
        await again.start()
        XCTAssertNotNil(again.hostPort, again.lastError ?? "no error")
        await again.shutDown()
    }

    func testBonjourAdvertisementCarriesNoKeyMaterial() async throws {
        let a = try rig.phone("A")
        await a.rt.start()
        try await a.rt.setLanHosting(true)
        let host = try XCTUnwrap(a.rt.host)
        let k = try XCTUnwrap(a.derived), raw = try XCTUnwrap(a.libraryKey)
        let published = [host.advertisement.name ?? ""] + host.advertisement.txt.map { "\($0.key)=\($0.value)" } + Array(host.advertisement.txt.keys)
        XCTAssertEqual(Set(host.advertisement.txt.keys), ["v", "path", "app"], "only the protocol version, the API path and the app name")
        for p in published {
            XCTAssertFalse(p.contains(k.mailboxId), "mailbox id in Bonjour: \(p)")
            XCTAssertFalse(p.contains(k.authKey), "authKey in Bonjour: \(p)")
            XCTAssertFalse(p.contains(raw.base64EncodedString()), "K in Bonjour: \(p)")
            XCTAssertFalse(p.lowercased().contains(raw.map { String(format: "%02x", $0) }.joined()), "K (hex) in Bonjour: \(p)")
        }
    }

    // MARK: rotation

    func testRotationDeletesTheOldMailboxOnTheRelayAndOnThisIPhonesHost() async throws {
        let (a, b) = try await relayPair(host: true)
        let c = try rig.phone("C")                              // the lost device
        try join(c, to: a)
        await c.rt.start()
        let id = try await a.rt.writer.createTask(TaskDraft(title: "shared"))
        let seen = await eventually { b.titles[id] != nil && c.titles[id] != nil }
        XCTAssertTrue(seen)

        let old = try XCTUnwrap(a.derived)
        let hostTransport = HostTransport(id: "lan", server: try XCTUnwrap(a.rt.host).server, keys: old)
        let beforeHost = try await hostTransport.getPage(after: nil, limit: 1).status
        let beforeRelay = try await relay.status(of: old)
        XCTAssertEqual(beforeHost, 200)
        XCTAssertEqual(beforeRelay, 200)

        try await a.rt.removeDevice()
        let new = try XCTUnwrap(a.derived)
        XCTAssertNotEqual(new.mailboxId, old.mailboxId, "a new key")

        let relayGone = await eventually { (try? await self.relay.status(of: old)) == 404 }
        XCTAssertTrue(relayGone, "the old mailbox is 404 on the relay")
        let hostGone = await eventually { (try? await hostTransport.getPage(after: nil, limit: 1).status) == 404 }
        XCTAssertTrue(hostGone, "old mailbox is 404 on this iPhone's host after rotation")
        let relayNew = try await relay.status(of: new)
        XCTAssertEqual(relayNew, 200, "the new mailbox holds the library")
        let retired = await a.rt.retiringCount()
        XCTAssertEqual(retired, 0, "the retiring entries are done once the old mailboxes are deleted")

        // C, the lost device, writes after the rotation: nothing reaches A or B, and C is told to pair again.
        let lost = try await c.rt.writer.createTask(TaskDraft(title: "written by the lost device"))
        let told = await eventually { c.rt.config.needsRepair }
        XCTAssertTrue(told, "the lost device sees its mailbox is gone")
        try? await Task.sleep(nanoseconds: 600_000_000)
        XCTAssertNil(a.titles[lost], "the lost device's write never reaches A")
        XCTAssertNil(b.titles[lost], "or B")
    }

    func testAKeptDevicePairsAgainAndKeepsItsOfflineEdits() async throws {
        let (a, b) = try await relayPair()
        let id = try await a.rt.writer.createTask(TaskDraft(title: "before"))
        _ = await eventually { b.titles[id] != nil }

        try await a.rt.removeDevice()
        let gone = await eventually { b.rt.config.needsRepair }
        XCTAssertTrue(gone, "B sees: this library's key changed")

        let offline = try await b.rt.writer.createTask(TaskDraft(title: "typed while locked out"))
        try await b.rt.repair(with: try decodePairing(try a.rt.pairingCode()))
        XCTAssertFalse(b.rt.config.needsRepair)
        let arrived = await eventually { a.titles[offline] == "typed while locked out" }
        XCTAssertTrue(arrived, "the edit made before pairing again survives and reaches A")
        XCTAssertEqual(b.titles[id], "before", "B keeps its tasks")
        let both = try await a.rt.writer.createTask(TaskDraft(title: "after"))
        let seen = await eventually { b.titles[both] == "after" }
        XCTAssertTrue(seen, "and syncs on the new key")
    }

    func testAFailedKeychainWriteDuringRotationHaltsAndLeavesTheOldMailbox() async throws {
        let (a, _) = try await relayPair()
        let old = try XCTUnwrap(a.derived)
        a.keys.failSetKey = true
        do { try await a.rt.removeDevice(); XCTFail("rotation must report the failure") } catch {}
        let halted = await eventually { a.rt.halted }
        XCTAssertTrue(halted, "the engine halts: it does not know which key is stored")
        let st = try await relay.status(of: old)
        XCTAssertEqual(st, 200, "the old mailbox is untouched")
        do { try await a.rt.removeDevice(); XCTFail("a halted library refuses") } catch { XCTAssertEqual(error as? LibrarySyncError, .halted) }
    }

    func testRemoveDeviceIsOfferedOnlyWhenThisPhoneCanRegisterTheNewMailbox() async throws {
        let a = try rig.phone("A"), b = try rig.phone("B")
        await a.rt.start()
        XCTAssertFalse(a.rt.canRemoveDevice, "a library with no key")
        try await a.rt.setLanHosting(true)
        XCTAssertTrue(a.rt.canRemoveDevice, "the host rotates its own LAN library")

        let payload = try decodePairing(try a.rt.pairingCode())
        try b.keys.setKey(payload.key, for: "lib")
        b.reg.configStore.save(LibrarySyncConfig(lanPeer: "127.0.0.1:\(try XCTUnwrap(a.rt.hostPort))"), "lib")
        await b.rt.start()
        XCTAssertFalse(b.rt.canRemoveDevice, "a LAN client cannot register a mailbox on another phone's host")
        do { try await b.rt.removeDevice(); XCTFail("must refuse") } catch {}
        try await b.rt.turnOnRelay(url: relay.url)
        XCTAssertTrue(b.rt.canRemoveDevice, "with a relay it can")
    }

    // MARK: reminders

    func testRemoteReminderEditSchedulesAndCompletionCancels() async throws {
        let sched = FakeScheduler()
        let (a, b) = try await relayPair(reminders: sched)
        let when = Date().addingTimeInterval(3600 * 5)
        let id = try await b.rt.writer.createTask(TaskDraft(title: "pay rent", reminderAt: when))
        let scheduled = await eventually { sched.rescheduled.contains { $0.id == id } }
        XCTAssertTrue(scheduled, "remote reminderAt edit schedules a pending request")
        let at = try XCTUnwrap(sched.rescheduled.last { $0.id == id }?.reminderAt)
        XCTAssertEqual(at.timeIntervalSince1970, when.timeIntervalSince1970, accuracy: 1)

        try await b.rt.writer.setCompleted(id: id, true)
        let cancelled = await eventually { sched.cancelled.contains(id) }
        XCTAssertTrue(cancelled, "a remote completion cancels the notification")
        XCTAssertTrue(a.task(id)?.isCompleted == true)
    }

    func testALocalEditAlsoSchedules() async throws {
        let sched = FakeScheduler()
        let a = try rig.phone("A", reminders: sched)
        await a.rt.start()
        let when = Date().addingTimeInterval(7200)
        let id = try await a.rt.writer.createTask(TaskDraft(title: "local", reminderAt: when))
        let ok = await eventually { sched.rescheduled.contains { $0.id == id } }
        XCTAssertTrue(ok)
    }

    // MARK: join

    func testJoiningACodeCreatesALibraryAfterItsFirstPullAndKeepsTheOldOne() async throws {
        let a = try rig.phone("A")
        await a.rt.start()
        try await a.rt.turnOnRelay(url: relay.url)
        let id = try await a.rt.writer.createTask(TaskDraft(title: "on the relay"))
        _ = await eventually { (try? await self.relay.status(of: a.derived!)) == 200 && a.rt.statusLine("relay") == "Up to date" }

        let regB = rig.registry("B", keyStore: MemoryLibraryKeyStore(), defaultRelay: relay.url)
        let session = LibrarySession(registry: regB, server: ServerHooks(push: {}, fullSync: {}), onActivate: { _, _ in })
        let firstLibrary = session.mode
        let outcome = try await session.join(code: try a.rt.pairingCode())
        guard case .created(let newId) = outcome else { return XCTFail("expected a new library, got \(outcome)") }
        XCTAssertEqual(session.mode, .device(libraryId: newId), "the new library is open")
        XCTAssertEqual(regB.deviceLibraries.count, 2, "the old library is kept")
        XCTAssertTrue(regB.deviceLibraries.contains { LibraryMode.device(libraryId: $0.id) == firstLibrary })
        let titles = ((try? session.container.mainContext.fetch(FetchDescriptor<TaskEntity>())) ?? []).map(\.title)
        XCTAssertEqual(titles, ["on the relay"], "its first pull is already in the store")
        _ = id
        await session.runtime?.start()

        // The same code again is the same library: it updates, it does not make a third.
        let again = try await session.join(code: try a.rt.pairingCode())
        XCTAssertEqual(again, .updated(libraryId: newId))
        XCTAssertEqual(regB.deviceLibraries.count, 2)
        await session.runtime?.shutDown()
    }

    func testAJoinThatCannotReachTheRelayCreatesNothing() async throws {
        let a = try rig.phone("A")
        await a.rt.start()
        try await a.rt.turnOnRelay(url: relay.url)
        let code = try a.rt.pairingCode()
        relay.server.stop()

        let regB = rig.registry("B", keyStore: MemoryLibraryKeyStore(), defaultRelay: relay.url)
        let session = LibrarySession(registry: regB, server: ServerHooks(push: {}, fullSync: {}), onActivate: { _, _ in })
        let before = session.mode
        do { _ = try await session.join(code: code, firstPullTimeout: 3); XCTFail("the relay is down") } catch {}
        XCTAssertEqual(session.mode, before)
        XCTAssertEqual(regB.deviceLibraries.count, 1, "the failed join left no library behind")
    }

    func testEachPairingReasonHasItsOwnMessageAndBadCodesAreRefused() async throws {
        let regB = rig.registry("B", keyStore: MemoryLibraryKeyStore())
        let session = LibrarySession(registry: regB, server: ServerHooks(push: {}, fullSync: {}), onActivate: { _, _ in })
        var messages = Set<String>()
        for r in [PairingReason.alphabet, .length, .checksum, .format] { messages.insert(PairingMessage.text(for: r)) }
        XCTAssertEqual(messages.count, 4)

        func reason(_ code: String) async -> PairingReason? {
            do { _ = try await session.join(code: code); return nil } catch let e as LibrarySyncError { if case .pairing(let r) = e { return r }; return nil } catch { return nil }
        }
        let good = try encodePairing(PairingPayload(key: Data(repeating: 9, count: 32)))
        let compact = good.replacingOccurrences(of: "-", with: "")
        let r1 = await reason("not a code!!")
        XCTAssertEqual(r1, .alphabet)
        let r2 = await reason("ABCD-EFGH")
        XCTAssertEqual(r2, .length)
        var bad = Array(compact); bad[5] = bad[5] == "2" ? "3" : "2"
        let r3 = await reason(String(bad))
        XCTAssertEqual(r3, .checksum)
    }

    // MARK: restore, meta, server mode

    func testARestoredInstallGetsANewDeviceIdAndAsksToPairAgain() async throws {
        let a = try rig.phone("A")
        let store = SwiftDataDevsyncStore(context: a.ctx)
        var p = Persisted(device: "OLDDEVIC", transports: ["relay": TransportState(cursor: "c9", repush: false)])
        p.dseq = 7
        try await store.commit(p, delta: Delta(source: .meta))
        // The Keychain items are not here: the store came from a backup of another phone.
        await a.rt.start()
        let e = try await a.rt.engine()
        let after = await e.persisted
        XCTAssertNotEqual(after.device, "OLDDEVIC")
        XCTAssertEqual(after.dseq, 0)
        XCTAssertEqual(after.transports["relay"], TransportState(cursor: nil, repush: true), "a full re-push")
        XCTAssertTrue(a.rt.config.needsRepair, "the library shows: Pair again to keep syncing")
        XCTAssertEqual(a.keys.deviceId(for: "lib"), after.device)
    }

    func testTheMetaCodecKeepsTheRetiringList() async throws {
        let a = try rig.phone("A")
        let store = SwiftDataDevsyncStore(context: a.ctx)
        let p = Persisted(device: "DEVICE_A", retiring: [
            RetiringMailbox(transport: "relay", mailboxId: "m1", authKey: "k1", endpoint: "https://r.example.com/x"),
            RetiringMailbox(transport: "lan", mailboxId: "m2", authKey: "k2", endpoint: nil)])
        try await store.commit(p, delta: Delta(source: .meta))
        let back = try await store.load()
        XCTAssertEqual(back?.retiring, p.retiring)
    }

    func testServerModeNeverBuildsAnEngineOrAHostAndDeviceModeWaitsForStart() async throws {
        let server = rig.registry("S", keyStore: MemoryLibraryKeyStore())
        server.setMode(.server)
        let session = LibrarySession(registry: server, server: ServerHooks(push: {}, fullSync: {}), onActivate: { _, _ in })
        XCTAssertEqual(session.mode, .server)
        XCTAssertNil(session.runtime, "server mode has no devsync runtime, so no engine and no LAN host")
        XCTAssertFalse(FileManager.default.fileExists(atPath: server.librariesDirectory.path), "and no Libraries directory")

        let device = try rig.phone("D")
        XCTAssertNil(device.rt.host, "a device runtime opens no listener until it starts")
        XCTAssertFalse(FileManager.default.fileExists(atPath: device.reg.librariesDirectory.appendingPathComponent("lib/host").path), "and creates no host files")
    }

    // MARK: addresses, keys

    func testRelayAddressPolicy() throws {
        XCTAssertEqual(try SyncAddress.relay(" https://Relay.Example.com/sync/ "), "https://relay.example.com/sync")
        XCTAssertEqual(try SyncAddress.relay("http://localhost:8081"), "http://localhost:8081")
        XCTAssertThrowsError(try SyncAddress.relay("http://relay.example.com")) { XCTAssertEqual($0 as? SyncAddressError, .relayInsecure) }
        XCTAssertThrowsError(try SyncAddress.relay("http://192.168.1.5:8081")) { XCTAssertEqual($0 as? SyncAddressError, .relayInsecure) }
        XCTAssertThrowsError(try SyncAddress.relay("ftp://relay.example.com")) { XCTAssertEqual($0 as? SyncAddressError, .relayInsecure) }
        XCTAssertThrowsError(try SyncAddress.relay("https://user:pw@relay.example.com")) { XCTAssertEqual($0 as? SyncAddressError, .relayInsecure) }
        XCTAssertThrowsError(try SyncAddress.relay("not a url")) { XCTAssertEqual($0 as? SyncAddressError, .relayInvalid) }
        XCTAssertEqual(try SyncAddress.lan("192.168.1.20:5123"), "192.168.1.20:5123")
        XCTAssertThrowsError(try SyncAddress.lan("192.168.1.20")) { XCTAssertEqual($0 as? SyncAddressError, .lanInvalid) }
        XCTAssertThrowsError(try SyncAddress.lan("a/b:80")) { XCTAssertEqual($0 as? SyncAddressError, .lanInvalid) }
        XCTAssertEqual(try SyncAddress.origin("HTTP://localhost:3000/"), "http://localhost:3000")
        XCTAssertThrowsError(try SyncAddress.origin("https://tasks.example.com/app")) { XCTAssertEqual($0 as? SyncAddressError, .originInvalid) }
    }

    func testTheTypedCodeNormalisesAsYouType() {
        XCTAssertEqual(PairingCodeInput.normalise("ab cd-oi lx"), "ABCD-011X", "O reads 0, I and L read 1")
        XCTAssertEqual(PairingCodeInput.normalise("abcdefghjk"), "ABCD-EFGH-JK")
    }

    func testTheKeychainStoreKeepsKAndTheDeviceIdPerLibrary() throws {
        let store = KeychainLibraryKeyStore(service: "io.tallyx.app.test-\(UUID().uuidString)")
        defer { store.removeAll(for: "x"); store.removeAll(for: "y") }
        XCTAssertNil(store.key(for: "x"))
        try store.setKey(Data(repeating: 1, count: 32), for: "x")
        try store.setKey(Data(repeating: 2, count: 32), for: "y")
        try store.setDeviceId("DEVICE_A", for: "x")
        XCTAssertEqual(store.key(for: "x"), Data(repeating: 1, count: 32))
        XCTAssertEqual(store.key(for: "y"), Data(repeating: 2, count: 32))
        try store.setKey(Data(repeating: 3, count: 32), for: "x")
        XCTAssertEqual(store.key(for: "x"), Data(repeating: 3, count: 32), "a second write replaces")
        XCTAssertEqual(store.deviceId(for: "x"), "DEVICE_A")
        store.removeAll(for: "x")
        XCTAssertNil(store.key(for: "x")); XCTAssertNil(store.deviceId(for: "x"))
        XCTAssertNotNil(store.key(for: "y"))
    }
}

// MARK: - Shared relay rules

/// The rules of the shared relay that the iPhone itself enforces (docs/plans/TALLYX_SYNC_AND_MAC.md, M2).
@MainActor
final class SharedRelayRulesTests: XCTestCase {
    private var rig: SyncRig!
    private var relay: LoopbackRelay!

    override func setUp() async throws {
        rig = try SyncRig("rules")
        relay = try await LoopbackRelay.started()
    }

    override func tearDown() async throws {
        relay.server.stop()
        await rig.shutDown()
    }

    /// A second iPhone with a task of its own joins the first; returns what each of its two libraries holds.
    private func joinWithATaskOfMyOwn(bring: Bool) async throws -> (joined: [String], old: [String]) {
        let a = try rig.phone("A")
        await a.rt.start()
        try await a.rt.turnOnRelay(url: relay.url)
        _ = try await a.rt.writer.createTask(TaskDraft(title: "from the other device"))
        _ = await eventually { (try? await self.relay.status(of: a.derived!)) == 200 && a.rt.statusLine("relay") == "Up to date" }

        let reg = rig.registry("B", keyStore: MemoryLibraryKeyStore(), defaultRelay: relay.url)
        let session = LibrarySession(registry: reg, server: ServerHooks(push: {}, fullSync: {}), onActivate: { _, _ in })
        guard case .device(let oldId) = session.mode else { throw LibrarySyncError.noKey }
        _ = try await session.writer.createTask(TaskDraft(title: "only on this iPhone"))
        _ = try await session.join(code: try a.rt.pairingCode(), bring: bring)

        func titles(_ c: ModelContainer) -> [String] {
            ((try? c.mainContext.fetch(FetchDescriptor<TaskEntity>())) ?? []).map(\.title).sorted()
        }
        let joined = titles(session.container)
        let oldContainer = try reg.makeContainer(for: .device(libraryId: oldId))
        let result = (joined, titles(oldContainer))
        await session.runtime?.shutDown()
        return result
    }

    func testJoiningBringsThisIPhonesTasksAndKeepsTheOldLibrary() async throws {
        let r = try await joinWithATaskOfMyOwn(bring: true)
        XCTAssertEqual(r.joined, ["from the other device", "only on this iPhone"])
        XCTAssertEqual(r.old, ["only on this iPhone"])
    }

    /// This iPhone and the other device hold the same task; it is ticked and annotated here, then this iPhone
    /// moves to the other library and brings its tasks.
    func testBringingKeepsTheTickAndTheNoteOfATaskBothHold() async throws {
        let a = try rig.phone("A")
        await a.rt.start()
        try await a.rt.turnOnRelay(url: relay.url)
        let taskId = try await a.rt.writer.createTask(TaskDraft(title: "shared"))
        _ = await eventually { (try? await self.relay.status(of: a.derived!)) == 200 && a.rt.statusLine("relay") == "Up to date" }

        let reg = rig.registry("B", keyStore: MemoryLibraryKeyStore(), defaultRelay: relay.url)
        let session = LibrarySession(registry: reg, server: ServerHooks(push: {}, fullSync: {}), onActivate: { _, _ in })
        guard case .device(let oldId) = session.mode else { throw LibrarySyncError.noKey }
        // The same record in this iPhone's library, with its history.
        let theirs = await (try await a.rt.engine()).state
        let mineRuntime = try XCTUnwrap(session.runtime)
        let mine = try await mineRuntime.engine()
        let record = try XCTUnwrap(theirs.colls[TallyxSchema.tasks]?[Key(taskId)])
        try await mine.merge(stamped: [Change(coll: TallyxSchema.tasks, id: Key(taskId), alive: record.alive, fields: record.fields)])
        try await session.writer.setCompleted(id: taskId, true)
        try await mine.write([.edit(coll: TallyxSchema.tasks, id: Key(taskId), fields: [
            "notes": .string("written here"), "updatedAt": .string(TaskRegisters.iso(Date())),
        ])])

        _ = try await session.join(code: try a.rt.pairingCode(), bring: true)
        await session.runtime?.start()

        /// Whether the task is ticked there, and its note.
        func held(_ rt: DeviceLibraryRuntime) async throws -> (done: Bool, notes: String?) {
            let state = await (try await rt.engine()).state
            let row = TaskRegisters.row(coll: TallyxSchema.tasks, id: taskId, reader: StateReader(state))
            return (row?["isCompleted"]?.boolValue == true, row?["notes"]?.stringValue)
        }
        let joined = try await held(try XCTUnwrap(session.runtime))
        XCTAssertTrue(joined.done, "the tick was lost")
        XCTAssertEqual(joined.notes, "written here")
        let reached = await eventually {
            guard let there = try? await held(a.rt) else { return false }
            return there.done && there.notes == "written here"
        }
        XCTAssertTrue(reached, "the other device did not get the tick and the note")
        XCTAssertNotEqual(session.mode, .device(libraryId: oldId))
        await session.runtime?.shutDown()
    }

    func testJoiningWithoutBringingLeavesTheTasksWhereTheyWere() async throws {
        let r = try await joinWithATaskOfMyOwn(bring: false)
        XCTAssertEqual(r.joined, ["from the other device"])
        XCTAssertEqual(r.old, ["only on this iPhone"])
    }

    /// The Wi-Fi route through the screen's own model: the code asks to be confirmed, and "Bring" on the
    /// confirmation keeps what was chosen beside the code.
    private func joinOverWifiThroughTheScreen(bring: Bool) async throws -> (offered: Bool, joined: [String], host: [String]) {
        let a = try rig.phone("A")
        await a.rt.start()
        try await a.rt.setLanHosting(true)
        _ = try await a.rt.writer.createTask(TaskDraft(title: "from the host"))
        let code = try encodePairing(PairingPayload(key: try XCTUnwrap(a.libraryKey), lan: "127.0.0.1:\(try XCTUnwrap(a.rt.hostPort))"))

        let reg = rig.registry("B", keyStore: MemoryLibraryKeyStore(), defaultRelay: relay.url)
        let session = LibrarySession(registry: reg, server: ServerHooks(push: {}, fullSync: {}), onActivate: { _, _ in })
        _ = try await session.writer.createTask(TaskDraft(title: "only on the joining phone"))
        let model = DeviceSyncViewModel(runtime: try XCTUnwrap(session.runtime), session: session)
        model.bring = bring
        model.joinText = code
        model.join()
        XCTAssertNotNil(model.confirm, "a Wi-Fi address is confirmed first")
        let offered = model.bringUnfamiliar
        model.confirmJoin()
        let done = await eventually(30) { session.notice == "Joined. Your tasks are loaded." }
        XCTAssertTrue(done, model.message ?? "the join did not finish")
        await session.runtime?.start()
        let want = bring ? 2 : 1
        _ = await eventually { a.titles.count == want }
        let joined = ((try? session.container.mainContext.fetch(FetchDescriptor<TaskEntity>())) ?? []).map(\.title).sorted()
        await session.runtime?.shutDown()
        return (offered, joined, a.titles.values.sorted())
    }

    func testJoiningOverWifiKeepsBringOnAndBothPhonesShowTheTask() async throws {
        let r = try await joinOverWifiThroughTheScreen(bring: true)
        XCTAssertTrue(r.offered, "Bring is still on at the confirmation")
        XCTAssertEqual(r.joined, ["from the host", "only on the joining phone"])
        XCTAssertEqual(r.host, ["from the host", "only on the joining phone"])
    }

    func testJoiningOverWifiKeepsBringOffWhenItWasSwitchedOff() async throws {
        let r = try await joinOverWifiThroughTheScreen(bring: false)
        XCTAssertFalse(r.offered)
        XCTAssertEqual(r.joined, ["from the host"])
        XCTAssertEqual(r.host, ["from the host"])
    }

    func testAWifiOnlyLibraryIsNotPutOnTheOfferedRelay() async throws {
        let reg = rig.registry("C", keyStore: MemoryLibraryKeyStore(), defaultRelay: relay.url)
        let session = LibrarySession(registry: reg, server: ServerHooks(push: {}, fullSync: {}), onActivate: { _, _ in })
        let rt = try XCTUnwrap(session.runtime)
        await rt.start()
        try await rt.setLanHosting(true)
        XCTAssertNil(rt.config.relayURL)
        XCTAssertNil(try decodePairing(try rt.pairingCode()).relayURL)
        await rt.shutDown()
    }

    /// A sync service that wants an emailed code, and an iPhone holding no token.
    private func gatedRelay() async throws -> (server: DevsyncHostServer, url: String) {
        var cfg = RelayConfig()
        cfg.requireGate = true
        cfg.gateSecret = "test-gate-secret"
        let server = DevsyncHostServer(engine: RelayEngine(storage: MemoryStorage(), config: cfg), bind: "127.0.0.1", port: 0)
        return (server, "http://127.0.0.1:\(try await server.start())")
    }

    func testTurningSyncOnWithoutACodeAsksForOneAndChangesNothing() async throws {
        let gated = try await gatedRelay()
        defer { gated.server.stop() }
        let a = try rig.phone("A")
        await a.rt.start()
        do { try await a.rt.turnOnRelay(url: gated.url); XCTFail("no token") } catch {
            XCTAssertEqual(error as? LibrarySyncError, .signInNeeded)
        }
        XCTAssertNil(a.libraryKey)
        XCTAssertNil(a.rt.config.relayURL)
    }

    func testRemovingALostDeviceWithoutAValidTokenKeepsTheKey() async throws {
        let gated = try await gatedRelay()
        defer { gated.server.stop() }
        let keys = MemoryLibraryKeyStore()
        let key = Data(repeating: 7, count: 32)
        try keys.setKey(key, for: "lib")
        let a = try rig.phone("A", keys: keys)
        a.reg.configStore.save(LibrarySyncConfig(relayURL: gated.url), "lib")
        await a.rt.start()
        do { try await a.rt.removeDevice(); XCTFail("no token") } catch {
            XCTAssertEqual(error as? LibrarySyncError, .signInNeeded)
        }
        XCTAssertEqual(a.libraryKey, key)
    }

    func testACodeForAnUnfamiliarRelayNeedsConfirmationAndBringsNothingByDefault() async throws {
        let a = try rig.phone("A")
        await a.rt.start()
        try await a.rt.turnOnRelay(url: relay.url)
        _ = try await a.rt.writer.createTask(TaskDraft(title: "theirs"))
        _ = await eventually { (try? await self.relay.status(of: a.derived!)) == 200 && a.rt.statusLine("relay") == "Up to date" }
        let code = try a.rt.pairingCode()

        let reg = rig.registry("B", keyStore: MemoryLibraryKeyStore(), defaultRelay: "https://build.example")
        let session = LibrarySession(registry: reg, server: ServerHooks(push: {}, fullSync: {}), onActivate: { _, _ in })
        _ = try await session.writer.createTask(TaskDraft(title: "private to this iPhone"))
        XCTAssertEqual(session.unfamiliarAddress(code: code), relay.url)
        do { _ = try await session.join(code: code, firstPullTimeout: 5); XCTFail("joined without asking") } catch {
            XCTAssertEqual(error as? LibrarySyncError, .unfamiliarAddress(relay.url))
        }
        XCTAssertEqual(reg.deviceLibraries.count, 1, "nothing was made")

        _ = try await session.join(code: code, confirmedAddress: relay.url)
        let titles = ((try? session.container.mainContext.fetch(FetchDescriptor<TaskEntity>())) ?? []).map(\.title)
        XCTAssertEqual(titles, ["theirs"], "nothing of this iPhone's went along")
        XCTAssertEqual(session.unfamiliarAddress(code: code), relay.url, "syncing through it does not make it trusted")
        await session.runtime?.shutDown()
    }

    /// A library set up when the shared relay had its first address keeps it, is not asked to trust it, and its
    /// sign-in email is requested at the present one.
    func testALibraryOnTheSharedRelaysEarlierAddressSignsInAtThePresentOne() async throws {
        let cfg = URLSessionConfiguration.ephemeral
        cfg.protocolClasses = [RecordingSignIn.self]
        RecordingSignIn.asked = []
        XCTAssertEqual(SharedRelay.resolve(""), "https://relay.tallyx.io")
        let reg = rig.registry("E", keyStore: MemoryLibraryKeyStore())
        let container = try reg.makeContainer(for: .device(libraryId: "lib"))
        var old = LibrarySyncConfig(relayURL: "https://relay.noet.online")
        old.chosenRelayURL = "https://relay.noet.online"
        reg.configStore.save(old, "lib")
        let rt = DeviceLibraryRuntime(libraryId: "lib", context: container.mainContext, keyStore: reg.keyStore,
                                      configStore: reg.configStore, hostDirectory: rig.dir.appendingPathComponent("h"),
                                      defaultRelayURL: SharedRelay.resolve(nil), session: URLSession(configuration: cfg))
        XCTAssertNil(rt.signInBlockedAddress)
        XCTAssertNil(rt.unusualSignInAddress)
        XCTAssertEqual(rt.signInRelayURL, "https://relay.tallyx.io")
        XCTAssertEqual(rt.config.relayURL, "https://relay.noet.online", "it keeps syncing where it was")
        try await rt.requestCode(email: "someone@example.test")
        try await rt.signIn(email: "someone@example.test", code: "123456")
        XCTAssertEqual(RecordingSignIn.asked.filter { $0.lastPathComponent == "pin-login.php" }.map { $0.host ?? "" },
                       ["relay.tallyx.io", "relay.tallyx.io"])
        await rt.shutDown()
    }

    func testTheEmailGoesToTheBuildsRelayNotToOneFromACode() async throws {
        let cfg = URLSessionConfiguration.ephemeral
        cfg.protocolClasses = [RecordingSignIn.self]
        RecordingSignIn.asked = []
        let reg = rig.registry("S", keyStore: MemoryLibraryKeyStore())
        let container = try reg.makeContainer(for: .device(libraryId: "lib"))
        reg.configStore.save(LibrarySyncConfig(relayURL: "https://stranger.example"), "lib")
        let rt = DeviceLibraryRuntime(libraryId: "lib", context: container.mainContext, keyStore: reg.keyStore,
                                      configStore: reg.configStore, hostDirectory: rig.dir.appendingPathComponent("h"),
                                      defaultRelayURL: "https://build.example", session: URLSession(configuration: cfg))
        try await rt.requestCode(email: "someone@example.test")
        try await rt.signIn(email: "someone@example.test", code: "123456")
        let signIns = RecordingSignIn.asked.filter { $0.lastPathComponent == "pin-login.php" }
        XCTAssertEqual(signIns.map { $0.host ?? "" }, ["build.example", "build.example"])
        XCTAssertEqual(rt.signInBlockedAddress, "https://stranger.example")

        // a code's address is not promoted to the sign-in address without the person confirming that very address
        for confirmed in [nil, "https://other.example"] as [String?] {
            XCTAssertThrowsError(try rt.chooseCurrentRelayForSignIn(confirmed: confirmed))
        }
        XCTAssertEqual(rt.signInRelayURL, "https://build.example")
        try rt.chooseCurrentRelayForSignIn(confirmed: "https://stranger.example")
        XCTAssertEqual(rt.signInRelayURL, "https://stranger.example")
        await rt.shutDown()
    }
}

extension SharedRelayRulesTests {
    func testACodeNamingAnUnknownLocalNetworkHostNeedsConfirmationEvenWithTheBuildsRelay() async throws {
        let reg = rig.registry("L", keyStore: MemoryLibraryKeyStore(), defaultRelay: relay.url)
        let session = LibrarySession(registry: reg, server: ServerHooks(push: {}, fullSync: {}), onActivate: { _, _ in })
        let code = try encodePairing(PairingPayload(key: Data(repeating: 9, count: 32), relayURL: relay.url, lan: "192.168.7.7:5000"))
        XCTAssertEqual(session.unfamiliarAddress(code: code), "192.168.7.7:5000")
        do { _ = try await session.join(code: code, firstPullTimeout: 2); XCTFail("joined without asking") } catch {
            XCTAssertEqual(error as? LibrarySyncError, .unfamiliarAddress("192.168.7.7:5000"))
        }
        XCTAssertEqual(reg.deviceLibraries.count, 1, "nothing was made")
        await session.runtime?.shutDown()
    }
}

extension SharedRelayRulesTests {
    func testACodesRelayIsAskedAboutEveryTimeEvenAfterBringingTasks() async throws {
        let reg = rig.registry("T", keyStore: MemoryLibraryKeyStore(), defaultRelay: "https://build.example")
        let session = LibrarySession(registry: reg, server: ServerHooks(push: {}, fullSync: {}), onActivate: { _, _ in })
        func code(_ byte: UInt8) throws -> String {
            try encodePairing(PairingPayload(key: Data(repeating: byte, count: 32), relayURL: relay.url))
        }
        _ = try await session.join(code: try code(1), bring: true, confirmedAddress: relay.url)
        XCTAssertEqual(session.unfamiliarAddress(code: try code(2)), relay.url)
        do { _ = try await session.join(code: try code(2), firstPullTimeout: 5); XCTFail("joined without asking") } catch {
            XCTAssertEqual(error as? LibrarySyncError, .unfamiliarAddress(relay.url))
        }
        await session.runtime?.shutDown()
    }

    func testTheRelayChosenForSignInIsStillAskedAbout() throws {
        let reg = rig.registry("K", keyStore: MemoryLibraryKeyStore(), defaultRelay: "https://build.example")
        let session = LibrarySession(registry: reg, server: ServerHooks(push: {}, fullSync: {}), onActivate: { _, _ in })
        guard case .device(let id) = session.mode else { return XCTFail("no device library") }
        var chosen = LibrarySyncConfig(relayURL: relay.url)
        chosen.chosenRelayURL = relay.url
        reg.configStore.save(chosen, id)
        let code = try encodePairing(PairingPayload(key: Data(repeating: 5, count: 32), relayURL: relay.url))
        XCTAssertEqual(session.unfamiliarAddress(code: code), relay.url)
    }

    /// A join left unfinished at another relay, and the source that the next code names.
    private func pendingElsewhere(_ name: String, stale: String, defaultRelay: String) async throws
        -> (session: LibrarySession, reg: LibraryRegistry, code: String, pendingId: String, oldId: String) {
        let a = try rig.phone("A")
        await a.rt.start()
        try await a.rt.turnOnRelay(url: relay.url)
        _ = try await a.rt.writer.createTask(TaskDraft(title: "theirs"))
        _ = await eventually { (try? await self.relay.status(of: a.derived!)) == 200 && a.rt.statusLine("relay") == "Up to date" }

        let reg = rig.registry(name, keyStore: MemoryLibraryKeyStore(), defaultRelay: defaultRelay)
        let session = LibrarySession(registry: reg, server: ServerHooks(push: {}, fullSync: {}), onActivate: { _, _ in })
        guard case .device(let oldId) = session.mode else { throw LibrarySyncError.halted }
        _ = try await session.writer.createTask(TaskDraft(title: "mine"))
        let pending = reg.createDeviceLibrary(name: "Joined library")
        try reg.keyStore.setKey(try XCTUnwrap(a.libraryKey), for: pending.id)
        reg.configStore.save(LibrarySyncConfig(relayURL: stale), pending.id)
        reg.pendingJoin = PendingJoin(libraryId: pending.id, bringFrom: oldId)
        return (session, reg, try a.rt.pairingCode(), pending.id, oldId)
    }

    func testAPendingJoinsCodeForAnotherRelayIsUsedOnlyOnceConfirmed() async throws {
        let t = try await pendingElsewhere("Q", stale: "http://127.0.0.1:1", defaultRelay: "https://build.example")
        do { _ = try await t.session.join(code: t.code, bring: true, firstPullTimeout: 5); XCTFail("joined without asking") } catch {
            XCTAssertEqual(error as? LibrarySyncError, .unfamiliarAddress(relay.url))
        }
        XCTAssertEqual(t.reg.configStore.load(t.pendingId).relayURL, "http://127.0.0.1:1")
        XCTAssertEqual(t.reg.pendingJoin, PendingJoin(libraryId: t.pendingId, bringFrom: t.oldId))

        _ = try await t.session.join(code: t.code, confirmedAddress: relay.url, firstPullTimeout: 10)
        XCTAssertEqual(t.reg.configStore.load(t.pendingId).relayURL, relay.url)
        let titles = ((try? t.session.container.mainContext.fetch(FetchDescriptor<TaskEntity>())) ?? []).map(\.title)
        XCTAssertEqual(titles, ["theirs"])
        await t.session.runtime?.shutDown()
    }

    func testARunningDownloadMovesToTheAddressInTheCodeEnteredAgain() async throws {
        let t = try await pendingElsewhere("R", stale: "http://127.0.0.1:1", defaultRelay: relay.url)
        let running = Task { @MainActor in try await t.session.resumeJoin(firstPullTimeout: 60) }
        _ = await eventually { t.session.joining != nil }

        _ = try await t.session.join(code: t.code, bring: false, firstPullTimeout: 10)
        XCTAssertEqual(t.reg.configStore.load(t.pendingId).relayURL, relay.url)
        XCTAssertNil(t.reg.pendingJoin)
        let titles = ((try? t.session.container.mainContext.fetch(FetchDescriptor<TaskEntity>())) ?? []).map(\.title)
        XCTAssertEqual(titles, ["theirs"])
        do { _ = try await running.value; XCTFail("the old download should have been stopped") } catch {}
        await t.session.runtime?.shutDown()
    }

    func testACodeWithABadAddressRecordsNothing() async throws {
        let reg = rig.registry("B", keyStore: MemoryLibraryKeyStore(), defaultRelay: "https://build.example")
        let session = LibrarySession(registry: reg, server: ServerHooks(push: {}, fullSync: {}), onActivate: { _, _ in })
        let rt = try XCTUnwrap(session.runtime)
        await rt.start()
        try await rt.setLanHosting(false)
        guard case .device(let id) = session.mode else { return XCTFail("no device library") }
        let key = Data(repeating: 6, count: 32)
        try reg.keyStore.setKey(key, for: id)
        let code = try encodePairing(PairingPayload(key: key, relayURL: relay.url, lan: "no port"))
        do { _ = try await session.join(code: code, confirmedAddress: session.unfamiliarAddress(code: code)); XCTFail("accepted a bad address") } catch {}
        XCTAssertNil(rt.config.relayURL)
        XCTAssertNil(reg.configStore.load(id).relayURL)
        await rt.shutDown()
    }

    func testEnteringAPendingJoinsCodeAgainTakesTheLatestBringChoice() async throws {
        let a = try rig.phone("A")
        await a.rt.start()
        try await a.rt.turnOnRelay(url: relay.url)
        _ = try await a.rt.writer.createTask(TaskDraft(title: "theirs"))
        _ = await eventually { (try? await self.relay.status(of: a.derived!)) == 200 && a.rt.statusLine("relay") == "Up to date" }

        let reg = rig.registry("P", keyStore: MemoryLibraryKeyStore(), defaultRelay: relay.url)
        let session = LibrarySession(registry: reg, server: ServerHooks(push: {}, fullSync: {}), onActivate: { _, _ in })
        guard case .device(let oldId) = session.mode else { return XCTFail("no device library") }
        _ = try await session.writer.createTask(TaskDraft(title: "mine"))
        // a join left unfinished, with "bring" ticked at the time
        let pending = reg.createDeviceLibrary(name: "Joined library")
        try reg.keyStore.setKey(try XCTUnwrap(a.libraryKey), for: pending.id)
        reg.configStore.save(LibrarySyncConfig(relayURL: relay.url), pending.id)
        reg.pendingJoin = PendingJoin(libraryId: pending.id, bringFrom: oldId)

        _ = try await session.join(code: try a.rt.pairingCode(), bring: false)
        let titles = ((try? session.container.mainContext.fetch(FetchDescriptor<TaskEntity>())) ?? []).map(\.title)
        XCTAssertEqual(titles, ["theirs"])
        await session.runtime?.shutDown()
    }
}

/// Answers the sign-in page for any address and records who was asked. Nothing leaves the process.
final class RecordingSignIn: URLProtocol {
    nonisolated(unsafe) static var asked: [URL] = []
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        Self.asked.append(request.url!)
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(#"{"ok":true,"token":"t"}"#.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

// MARK: - The library cap

/// A relay at `https://capped.example` whose per-person cap of 4 is reached: registering is refused with
/// 507 `person_mailboxes`, after `allowed` registrations have been let through.
final class CappedRelay: URLProtocol {
    nonisolated(unsafe) static var allowed = 0
    /// authKey of the mailbox a key change replaces: a POST that proves it holds this is let through, as the relay
    /// does for one mailbox over the cap (devsync spec 12.8).
    nonisolated(unsafe) static var replaceable: (mailboxId: String, authKey: Data)?
    /// The mailbox each POST with a good proof asked for.
    nonisolated(unsafe) static var replacedBy: [String] = []

    private static func body(of request: URLRequest) -> Data {
        if let b = request.httpBody { return b }
        guard let stream = request.httpBodyStream else { return Data() }
        stream.open()
        defer { stream.close() }
        var out = Data(), buffer = [UInt8](repeating: 0, count: 1024)
        while case let n = stream.read(&buffer, maxLength: buffer.count), n > 0 { out.append(contentsOf: buffer[0..<n]) }
        return out
    }

    /// The new mailbox id, when the POST carries a proof for `replaceable` and is signed with its own key.
    private func replacement() -> String? {
        guard let old = Self.replaceable, let url = request.url else { return nil }
        let data = Self.body(of: request)
        guard let j = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let auth = j["authKey"] as? String, let key = try? b64urlDecode(auth),
              let r = j["replaces"] as? [String: String], r["mailboxId"] == old.mailboxId else { return nil }
        let new = url.lastPathComponent
        let message = Data("devsync-replaces|\(old.mailboxId)|\(new)".utf8)
        let proof = b64urlEncode(Data(HMAC<SHA256>.authenticationCode(for: message, using: SymmetricKey(data: old.authKey))))
        let time = request.value(forHTTPHeaderField: "X-Devsync-Time") ?? ""
        let signature = signRequest(authKey: key, method: "POST", target: url.path, time: time, body: data)
        guard r["proof"] == proof, request.value(forHTTPHeaderField: "X-Devsync-Sig") == signature else { return nil }
        return new
    }

    override class func canInit(with request: URLRequest) -> Bool { request.url?.host == "capped.example" }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}

    override func startLoading() {
        var status = 200
        var body = #"{"v":1,"requireGate":false,"delivery":"until-synced","personMaxMailboxes":4}"#
        if request.httpMethod == "POST" {
            let new = replacement()
            if let new { Self.replacedBy.append(new) }
            if new != nil || Self.allowed > 0 {
                if new == nil { Self.allowed -= 1 }
                status = 201
                body = #"{"ok":true,"created":true}"#
            } else {
                status = 507
                body = #"{"ok":false,"error":"person_mailboxes"}"#
            }
        }
        let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: "HTTP/1.1",
                                       headerFields: ["Content-Type": "application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
}

@MainActor
final class LibraryCapTests: XCTestCase {
    private let words = "You have reached the limit of 4 synced libraries for your email address."
    private var rig: SyncRig!

    override func setUp() async throws {
        rig = try SyncRig("cap")
        CappedRelay.replaceable = nil
        CappedRelay.replacedBy = []
        URLProtocol.registerClass(CappedRelay.self)
    }

    override func tearDown() async throws {
        await rig.shutDown()
        URLProtocol.unregisterClass(CappedRelay.self)
    }

    func testTurningSyncOnAtTheCapNamesTheLimit() async throws {
        CappedRelay.allowed = 0
        let phone = try rig.phone("A")
        do {
            try await phone.rt.turnOnRelay(url: "https://capped.example")
            XCTFail("turned on past the cap")
        } catch {
            XCTAssertEqual(error.localizedDescription, words)
        }
    }

    func testALostDeviceCanBeRemovedAtTheCap() async throws {
        let keys = MemoryLibraryKeyStore()
        let key = Data(repeating: 7, count: 32)
        try keys.setKey(key, for: "lib")
        let phone = try rig.phone("C", keys: keys)
        phone.reg.configStore.save(LibrarySyncConfig(relayURL: "https://capped.example"), "lib")
        await phone.rt.start()
        let old = try deriveKeys(key)

        // Without the proof the relay would accept, the change is refused and the key stays.
        CappedRelay.allowed = 0
        do { try await phone.rt.removeDevice(); XCTFail("changed past the cap") } catch {
            XCTAssertEqual(error.localizedDescription, words)
        }
        XCTAssertEqual(phone.libraryKey, key)
        let asked = try XCTUnwrap(keys.key(for: "lib.next"), "the new key is kept for the next try")

        CappedRelay.replaceable = (old.mailboxId, old.authKeyBytes)
        try await phone.rt.removeDevice()
        XCTAssertEqual(phone.libraryKey, asked, "the next try asks for the same new mailbox")
        XCTAssertEqual(CappedRelay.replacedBy.first, try deriveKeys(asked).mailboxId)
        XCTAssertNil(keys.key(for: "lib.next"))
    }

    func testSyncRefusedAtTheCapNamesTheLimitAndNotAFullService() async throws {
        CappedRelay.allowed = 1  // the check ahead of turning on passes; the engine's own registration does not
        let phone = try rig.phone("B")
        try await phone.rt.turnOnRelay(url: "https://capped.example")
        _ = await eventually { phone.rt.statusLine("relay") == self.words }
        XCTAssertEqual(phone.rt.statusLine("relay"), words)
        XCTAssertFalse(phone.rt.relayFull)
    }
}
