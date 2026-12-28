import XCTest
import SwiftData
import TallyxCore

/// A store that cannot be opened: no crash, nothing deleted, and three ways out. And the error log.
@MainActor
final class RecoveryTests: XCTestCase {
    private var dir: URL!
    private var suite: String!
    private var defaults: UserDefaults!
    private let garbage = Data(String(repeating: "not a database ", count: 500).utf8)

    override func setUp() async throws {
        dir = try makeTempDir("recovery")
        suite = "recovery-\(UUID().uuidString)"
        defaults = UserDefaults(suiteName: suite)
    }

    override func tearDown() {
        defaults.removePersistentDomain(forName: suite)
        try? FileManager.default.removeItem(at: dir)
    }

    private func registry() -> LibraryRegistry {
        LibraryRegistry(defaults: defaults, supportDirectory: dir, hasServerSession: { false },
                        serverStoreOverride: dir.appendingPathComponent("default.store"), keyStore: MemoryLibraryKeyStore())
    }

    private func session(_ registry: LibraryRegistry) -> LibrarySession {
        LibrarySession(registry: registry, server: ServerHooks(push: {}, fullSync: {}), log: AppLog(defaults: defaults),
                       onActivate: { _, _ in })
    }

    private func titles(_ s: LibrarySession) throws -> [String] {
        try s.container.mainContext.fetch(FetchDescriptor<TaskEntity>()).map(\.title).sorted()
    }

    /// A device library whose store file is rubbish.
    private func damaged() throws -> (LibraryRegistry, URL, String) {
        let r = registry()
        let info = r.createDeviceLibrary(name: "My tasks")
        r.setMode(.device(libraryId: info.id))
        let store = r.deviceStoreURL(libraryId: info.id)
        try FileManager.default.createDirectory(at: store.deletingLastPathComponent(), withIntermediateDirectories: true)
        try garbage.write(to: store)
        return (r, store, info.id)
    }

    private func setAsideStore(_ r: LibraryRegistry) throws -> Data {
        let folder = try XCTUnwrap(r.setAsideFolders.first)
        return try Data(contentsOf: folder.appendingPathComponent("Library.store"))
    }

    func testAStoreThatCannotBeOpenedIsReportedNotFatalAndIsLeftAsItWas() throws {
        let (r, store, _) = try damaged()
        let s = session(r)
        XCTAssertTrue(s.openFailed)
        XCTAssertNil(s.runtime, "nothing syncs over a store that did not open")
        XCTAssertEqual(try Data(contentsOf: store), garbage)
        XCTAssertEqual(AppLog(defaults: defaults).entries().map(\.event), [.openFailed])

        XCTAssertFalse(s.retryOpen())
        XCTAssertTrue(s.openFailed)
        try FileManager.default.removeItem(at: store) // the cause goes away
        XCTAssertTrue(s.retryOpen())
        XCTAssertFalse(s.openFailed)
        XCTAssertNotNil(s.runtime)
    }

    func testTheAutomaticCopyOfADamagedLibraryIsOfferedAndRestores() async throws {
        let r = registry()
        let keeper = BackupKeeper(root: dir.appendingPathComponent("Backups"), defaults: defaults)
        let healthy = session(r)
        guard case .device(let id) = healthy.mode else { return XCTFail("expected a device library") }
        _ = try await healthy.writer.createTask(TaskDraft(title: "In the copy"))
        let runtime = try XCTUnwrap(healthy.runtime)
        await keeper.run(libraryId: id) { try await runtime.engine().state }

        // another launch, and the file is rubbish now
        let store = r.deviceStoreURL(libraryId: id)
        for suffix in ["-wal", "-shm"] { try? FileManager.default.removeItem(atPath: store.path + suffix) }
        try FileManager.default.removeItem(at: store)
        try garbage.write(to: store)
        let s = session(r)
        XCTAssertTrue(s.openFailed)

        let copy = try XCTUnwrap(keeper.newest(preferring: id))
        _ = try await s.restoreAfterDamage(Data(contentsOf: copy.url))
        XCTAssertFalse(s.openFailed)
        XCTAssertEqual(try titles(s), ["In the copy"])
        XCTAssertEqual(try setAsideStore(r), garbage)
    }

    func testStartCleanMovesADamagedStoreAsideWholeAndOpensAnEmptyLibrary() async throws {
        let (r, store, old) = try damaged()
        let s = session(r)
        try await s.startClean()
        XCTAssertFalse(s.openFailed)
        XCTAssertNotEqual(s.mode, .device(libraryId: old))
        XCTAssertEqual(try titles(s), [])
        _ = try await s.writer.createTask(TaskDraft(title: "New start"))
        XCTAssertEqual(try titles(s), ["New start"])
        XCTAssertFalse(FileManager.default.fileExists(atPath: store.path))
        XCTAssertEqual(try setAsideStore(r), garbage)
        XCTAssertEqual(r.deviceLibraries.map(\.id).contains(old), false)
        // and a copy of it can be saved elsewhere
        let copy = try Data(contentsOf: r.copyOfSetAside(try XCTUnwrap(r.setAsideFolders.first)))
        XCTAssertNotNil(copy.range(of: garbage))
    }

    func testStartCleanKeepsAHealthyLibraryToSwitchBackTo() async throws {
        let r = registry()
        let s = session(r)
        let old = s.mode
        _ = try await s.writer.createTask(TaskDraft(title: "Kept"))
        try await s.startClean()
        XCTAssertEqual(try titles(s), [])
        let aside = try XCTUnwrap(r.deviceLibraries.first { $0.setAside == true })
        XCTAssertEqual(.device(libraryId: aside.id), old)
        XCTAssertTrue(aside.name.hasPrefix("Set aside"))
        try s.switchTo(old)
        XCTAssertEqual(try titles(s), ["Kept"])
    }

    func testSwitchingBackAfterStartCleanLeavesTheNewerListReachable() async throws {
        let r = registry()
        let s = session(r)
        let old = s.mode
        _ = try await s.writer.createTask(TaskDraft(title: "First life"))
        try await s.startClean()
        let newer = s.mode
        _ = try await s.writer.createTask(TaskDraft(title: "Second life"))
        try s.switchTo(old)

        let listed = r.librariesToOpen(besides: s.mode)
        XCTAssertEqual(listed.map { LibraryMode.device(libraryId: $0.library.id) }, [newer])
        XCTAssertEqual(listed.map(\.tasks), [1])
        try s.switchTo(newer)
        XCTAssertEqual(try titles(s), ["Second life"])
        // and the way back is still there
        XCTAssertEqual(r.librariesToOpen(besides: s.mode).map { LibraryMode.device(libraryId: $0.library.id) }, [old])
        XCTAssertEqual(r.deviceLibraries.filter { $0.setAside == true }, [], "a list the person opened is no longer put away")
    }

    /// A join without "Bring" leaves the old list behind without setting it aside. An empty list is not offered.
    func testEveryOtherListHoldingTasksIsOfferedAndAnEmptyOneIsNot() async throws {
        let r = registry()
        let s = session(r)
        let first = s.mode
        _ = try await s.writer.createTask(TaskDraft(title: "Left behind"))
        let joined = r.createDeviceLibrary(name: "Joined library")
        _ = r.createDeviceLibrary(name: "Never used")
        try s.switchTo(.device(libraryId: joined.id))
        XCTAssertEqual(r.librariesToOpen(besides: s.mode).map { LibraryMode.device(libraryId: $0.library.id) }, [first])
    }

    func testStartCleanOnAServerStoreMovesItAside() async throws {
        let r = registry()
        r.setMode(.server)
        try garbage.write(to: r.serverStoreURL)
        let s = session(r)
        XCTAssertTrue(s.openFailed)
        try await s.startClean()
        XCTAssertFalse(s.openFailed)
        XCTAssertEqual(s.mode, .server)
        let folder = try XCTUnwrap(r.setAsideFolders.first)
        XCTAssertEqual(try Data(contentsOf: folder.appendingPathComponent("default.store")), garbage)
    }

    func testRestoreAfterDamageLoadsTheBackupAndARubbishFileChangesNothing() async throws {
        let (r, store, _) = try damaged()
        let s = session(r)
        do {
            _ = try await s.restoreAfterDamage(Data("{}".utf8))
            XCTFail("that is not a backup")
        } catch {}
        XCTAssertTrue(s.openFailed)
        XCTAssertEqual(try Data(contentsOf: store), garbage)
        XCTAssertEqual(r.setAsideFolders.count, 0)

        let fixture = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appendingPathComponent("tests/fixtures/backup-export.json")
        let summary = try await s.restoreAfterDamage(Data(contentsOf: fixture))
        XCTAssertEqual(summary.tasks, 5)
        XCTAssertEqual(try titles(s).count, 5)
        XCTAssertEqual(try setAsideStore(r), garbage)
    }

    // MARK: Error log

    func testTheLogHoldsNoTextFromTheErrorOrTheTask() async throws {
        let log = AppLog(defaults: defaults)
        struct Leaky: LocalizedError { let title: String; var errorDescription: String? { "cannot save \(title)" } }
        let s = session(registry())
        await s.attempt("delete Buy a secret present") { throw Leaky(title: "Buy a secret present") }
        log.log(.syncFailed, error: NSError(domain: "Buy a secret present", code: 3,
                                            userInfo: [NSLocalizedDescriptionKey: "secret", NSFilePathErrorKey: "/secret"]))
        log.log(.backupFailed, error: NSError(domain: NSCocoaErrorDomain, code: 640))
        XCTAssertNotNil(s.notice)
        let text = log.text()
        XCTAssertFalse(text.lowercased().contains("secret"), text)
        XCTAssertTrue(text.contains("A change could not be saved"), text)
        XCTAssertTrue(text.contains("Leaky"), text)
        XCTAssertTrue(text.contains("RecoveryTests.swift:"), text)
        XCTAssertTrue(text.contains("NSCocoaErrorDomain 640"), text)
    }

    func testTheLogIsBoundedAndARepeatIsNotStored() {
        let log = AppLog(defaults: defaults)
        for _ in 0..<5 { log.log(.syncFailed, status: 503) }
        XCTAssertEqual(log.entries().count, 1)
        for i in 0..<400 { log.log(.syncFailed, status: 400 + i % 2) }
        XCTAssertEqual(log.entries().count, AppLog.max)
        XCTAssertEqual(log.recentErrors().count, 10)
    }

    func testAReportCarriesTheRecentErrorsOnlyWhenGiven() {
        let log = AppLog(defaults: defaults)
        log.log(.appStarted)
        log.log(.saveFailed, error: NSError(domain: NSCocoaErrorDomain, code: 4), at: Date(timeIntervalSince1970: 0), file: "A/B.swift", line: 7)
        var facts = ReportFacts(version: "1", platform: "p")
        XCTAssertTrue(facts.preview.contains("\"recentErrors\" : [\n\n  ]"), facts.preview)
        facts.errors = log.recentErrors()
        XCTAssertEqual(facts.errors.count, 1, "starting is not an error")
        for needle in ["\"at\" : \"1970-01-01T00:00:00Z\"", "\"source\" : \"save-failed\"", "\"name\" : \"NSCocoaErrorDomain 4\"", "\"location\" : \"B.swift:7\""] {
            XCTAssertTrue(facts.preview.contains(needle), facts.preview)
        }
        let text = ProblemReport(kind: .bug, notes: "n", email: "", facts: facts).text
        XCTAssertTrue(text.contains("Recent errors:\n- 1970-01-01T00:00:00Z  A change could not be saved (NSCocoaErrorDomain 4, B.swift:7)"), text)
    }
}
