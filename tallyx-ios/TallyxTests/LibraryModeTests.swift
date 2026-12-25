import XCTest
import SwiftData
import TallyxCore

/// D1: first-launch mode selection and the write seam. Every test runs in its own
/// temp Application Support directory and UserDefaults suite; none touches the real
/// store, the keychain or the network.
@MainActor
final class LibraryModeTests: XCTestCase {

    private var dir: URL!
    private var suite: String!
    private var defaults: UserDefaults!

    override func setUp() async throws {
        dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("tallyx-d1-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        suite = "tallyx.d1.\(UUID().uuidString)"
        defaults = UserDefaults(suiteName: suite)
    }

    override func tearDown() async throws {
        defaults.removePersistentDomain(forName: suite)
        try? FileManager.default.removeItem(at: dir)
    }

    private var librariesDir: URL { dir.appendingPathComponent("Libraries") }

    private func makeRegistry(session: Bool = false, serverStore: URL? = nil) -> LibraryRegistry {
        LibraryRegistry(
            defaults: defaults,
            supportDirectory: dir,
            hasServerSession: { session },
            serverStoreOverride: serverStore
        )
    }

    /// Writes a server-mode store holding 3 tasks, 2 categories and 1 tag, as an existing install would.
    @discardableResult
    private func seedServerStore() throws -> URL {
        let url = dir.appendingPathComponent("default.store")
        let schema = Schema([TaskEntity.self, CategoryEntity.self, TagEntity.self])
        let container = try ModelContainer(for: schema, configurations: [ModelConfiguration(schema: schema, url: url)])
        let ctx = container.mainContext
        let cat = CategoryEntity(name: "Work", syncStatus: .synced)
        ctx.insert(cat)
        ctx.insert(CategoryEntity(name: "Home", syncStatus: .synced))
        ctx.insert(TagEntity(name: "urgent", syncStatus: .synced))
        for n in 1...3 {
            let t = TaskEntity(title: "seed \(n)", syncStatus: .synced)
            t.category = cat
            ctx.insert(t)
        }
        try ctx.save()
        return url
    }

    private func counts(_ container: ModelContainer) throws -> (tasks: Int, categories: Int, tags: Int) {
        let ctx = container.mainContext
        return (
            try ctx.fetchCount(FetchDescriptor<TaskEntity>()),
            try ctx.fetchCount(FetchDescriptor<CategoryEntity>()),
            try ctx.fetchCount(FetchDescriptor<TagEntity>())
        )
    }

    private func hooks(_ pushes: @escaping () -> Void = {}) -> ServerHooks {
        ServerHooks(push: { pushes() }, fullSync: {})
    }

    // MARK: - Mode selection

    func testFreshInstallOpensDeviceLibraryWithNoSignIn() throws {
        let registry = makeRegistry()
        let mode = registry.resolveMode()

        guard case .device(let id) = mode else { return XCTFail("fresh install must be device mode, got \(mode)") }
        XCTAssertEqual(registry.deviceLibraries, [DeviceLibraryInfo(id: id, name: "My tasks")])
        XCTAssertEqual(registry.recordedMode, mode)
        // The server store is never created for a fresh install.
        XCTAssertFalse(FileManager.default.fileExists(atPath: dir.appendingPathComponent("default.store").path))

        let container = try registry.makeContainer(for: mode)
        XCTAssertEqual(try counts(container).tasks, 0)
        XCTAssertTrue(FileManager.default.fileExists(
            atPath: librariesDir.appendingPathComponent(id).appendingPathComponent("Library.store").path))
    }

    func testSeededServerInstallBootsServerModeWithSeedCounts() throws {
        let store = try seedServerStore()
        let registry = makeRegistry(serverStore: store)

        XCTAssertEqual(registry.resolveMode(), .server)
        XCTAssertTrue(registry.deviceLibraries.isEmpty)
        let c = try counts(try registry.makeContainer(for: .server))
        XCTAssertEqual(c.tasks, 3)
        XCTAssertEqual(c.categories, 2)
        XCTAssertEqual(c.tags, 1)
        XCTAssertFalse(FileManager.default.fileExists(atPath: librariesDir.path))
    }

    func testSessionMarkerAloneKeepsServerMode() {
        let registry = makeRegistry(session: true)
        XCTAssertEqual(registry.resolveMode(), .server)
        XCTAssertTrue(registry.deviceLibraries.isEmpty)
    }

    func testEmptyServerFileWithNoSessionOpensDeviceLibrary() throws {
        let url = dir.appendingPathComponent("default.store")
        let schema = Schema([TaskEntity.self, CategoryEntity.self, TagEntity.self])
        _ = try ModelContainer(for: schema, configurations: [ModelConfiguration(schema: schema, url: url)])
        guard case .device = makeRegistry().resolveMode() else { return XCTFail("an empty store holds nothing to keep") }
    }

    func testUnreadableServerStoreIsNeverAbandoned() throws {
        try Data("not a database".utf8).write(to: dir.appendingPathComponent("default.store"))
        XCTAssertEqual(makeRegistry().resolveMode(), .server)
    }

    func testRecordedModeAlwaysWins() throws {
        let store = try seedServerStore()
        // Recorded device mode beats a populated server store and a session.
        defaults.set("device:abc", forKey: LibraryRegistry.activeModeKey)
        XCTAssertEqual(makeRegistry(session: true, serverStore: store).resolveMode(), .device(libraryId: "abc"))
        // Recorded server mode beats an empty install.
        defaults.set("server", forKey: LibraryRegistry.activeModeKey)
        XCTAssertEqual(makeRegistry().resolveMode(), .server)
    }

    func testDecisionIsWrittenOnce() {
        let first = makeRegistry().resolveMode()
        // A session appearing later does not flip a recorded device install.
        XCTAssertEqual(makeRegistry(session: true).resolveMode(), first)
        XCTAssertEqual(makeRegistry().deviceLibraries.count, 1)
    }

    // MARK: - Writer per mode

    func testServerModeWriterIsServerWriterAndNeverDeviceWriter() throws {
        let store = try seedServerStore()
        let registry = makeRegistry(serverStore: store)
        let container = try registry.makeContainer(for: .server)
        let writer = registry.makeWriter(for: .server, context: container.mainContext, server: hooks())
        XCTAssertTrue(writer is ServerWriter)
        XCTAssertFalse(writer is DeviceWriter)
        let deviceWriter = registry.makeWriter(
            for: .device(libraryId: "x"), context: container.mainContext, server: hooks())
        XCTAssertTrue(deviceWriter is DeviceWriter)
    }

    func testServerModeCompletionWritesNoLocalSuccessorAndNoLibrariesDir() async throws {
        let store = try seedServerStore()
        let registry = makeRegistry(serverStore: store)
        XCTAssertEqual(registry.resolveMode(), .server)
        let container = try registry.makeContainer(for: .server)
        let pushed = expectation(description: "push after completion")
        let writer = registry.makeWriter(
            for: .server, context: container.mainContext, server: hooks { pushed.fulfill() })

        let ctx = container.mainContext
        var d = FetchDescriptor<TaskEntity>(predicate: #Predicate { $0.title == "seed 1" })
        d.fetchLimit = 1
        let task = try XCTUnwrap(try ctx.fetch(d).first)
        XCTAssertEqual(task.syncStatus, .synced)

        try await writer.setCompleted(id: task.id, true)
        await fulfillment(of: [pushed], timeout: 2)

        XCTAssertTrue(task.isCompleted)
        XCTAssertNotNil(task.completedAt)
        XCTAssertEqual(task.syncStatus, .pendingUpdate, "server mode flags the row for the push")
        XCTAssertEqual(try counts(container).tasks, 3, "no successor row is written")
        XCTAssertFalse(FileManager.default.fileExists(atPath: librariesDir.path), "no Libraries/ dir in server mode")
    }

    func testServerWriterSeamBehavesLikeTheOldViewBodies() async throws {
        let store = try seedServerStore()
        let registry = makeRegistry(serverStore: store)
        let container = try registry.makeContainer(for: .server)
        var pushes = 0
        let writer = registry.makeWriter(for: .server, context: container.mainContext, server: hooks { pushes += 1 })
        let ctx = container.mainContext

        let work = try XCTUnwrap(try ctx.fetch(FetchDescriptor<CategoryEntity>()).first { $0.name == "Work" })
        let tag = try XCTUnwrap(try ctx.fetch(FetchDescriptor<TagEntity>()).first)

        // create: pendingCreate, category and tags linked
        let id = try await writer.createTask(TaskDraft(
            title: "new", notes: "n", priority: .high, categoryId: work.id, tagIds: [tag.id]))
        var d = FetchDescriptor<TaskEntity>(predicate: #Predicate { $0.id == id })
        d.fetchLimit = 1
        let task = try XCTUnwrap(try ctx.fetch(d).first)
        XCTAssertEqual(task.syncStatus, .pendingCreate)
        XCTAssertEqual(task.category?.id, work.id)
        XCTAssertEqual(task.tags.map(\.id), [tag.id])
        XCTAssertEqual(task.priority, .high)

        // update: only patched fields change; nil-in-patch means untouched, .some(nil) clears
        try await writer.updateTask(id: id, TaskPatch(title: "renamed", notes: .some(nil), categoryId: .some(nil)))
        XCTAssertEqual(task.title, "renamed")
        XCTAssertNil(task.notes)
        XCTAssertNil(task.category)
        XCTAssertEqual(task.priority, .high, "unpatched field untouched")
        XCTAssertEqual(task.tags.count, 1, "unpatched tags untouched")
        XCTAssertEqual(task.syncStatus, .pendingUpdate, "as the pre-seam views did: every edit sets pendingUpdate")

        // archive
        try await writer.archiveTask(id: id)
        XCTAssertTrue(task.isArchived)
        XCTAssertNotNil(task.archivedAt)

        // category create / delete
        let cid = try await writer.createCategory(CategoryDraft(name: "Errands", color: "#112233"))
        let cat = try ctx.fetch(FetchDescriptor<CategoryEntity>()).first { $0.id == cid }
        XCTAssertEqual(cat?.syncStatus, .pendingCreate)
        try await writer.deleteCategory(id: work.id)
        XCTAssertEqual(work.syncStatus, .pendingDelete, "server delete is flagged, not removed")

        // wipe removes every local row
        try await writer.wipeLocal()
        let c = try counts(container)
        XCTAssertEqual(c.tasks + c.categories + c.tags, 0)

        try await Task.sleep(nanoseconds: 200_000_000)
        XCTAssertEqual(pushes, 5, "every write but the wipe schedules one push")
    }

    func testSettingStatusOnAnUnknownIdThrows() async throws {
        let registry = makeRegistry(serverStore: try seedServerStore())
        let container = try registry.makeContainer(for: .server)
        let writer = registry.makeWriter(for: .server, context: container.mainContext, server: hooks())
        do {
            try await writer.setCompleted(id: "nope", true)
            XCTFail("expected notFound")
        } catch {
            XCTAssertEqual(error as? LibraryWriterError, .notFound("nope"))
        }
    }

    func testDeviceWriterKeepsRowsSyncedAndNeverPushes() async throws {
        let registry = makeRegistry()
        guard case .device = registry.resolveMode() else { return XCTFail("device mode expected") }
        let session = LibrarySession(registry: registry, server: hooks { XCTFail("device mode must not push") },
                                     onActivate: { _, _ in })
        let id = try await session.writer.createTask(TaskDraft(title: "on device"))
        try await session.writer.setCompleted(id: id, true)
        let task = try XCTUnwrap(try session.container.mainContext.fetch(FetchDescriptor<TaskEntity>()).first)
        XCTAssertTrue(task.isCompleted)
        XCTAssertEqual(task.syncStatus, .synced)
        try await Task.sleep(nanoseconds: 100_000_000)
    }

    // MARK: - Switching

    func testSwitchingModesKeepsEachStoreSeparate() async throws {
        let store = try seedServerStore()
        // First launch, populated install: server mode on the seeded store.
        let session = LibrarySession(registry: makeRegistry(serverStore: store), server: hooks(), onActivate: { _, _ in })
        XCTAssertEqual(session.mode, .server)
        XCTAssertEqual(try counts(session.container).tasks, 3)

        try session.switchToDevice()
        guard case .device = session.mode else { return XCTFail("expected device mode") }
        _ = try await session.writer.createTask(TaskDraft(title: "device only"))
        XCTAssertEqual(try counts(session.container).tasks, 1)
        XCTAssertEqual(defaults.string(forKey: LibraryRegistry.activeModeKey)?.hasPrefix("device:"), true)

        try session.switchTo(.server)
        XCTAssertEqual(try counts(session.container).tasks, 3, "server store untouched by the device library")
        XCTAssertEqual(defaults.string(forKey: LibraryRegistry.activeModeKey), "server")
    }

    func testOnActivateSeesEveryModeChange() throws {
        var seen: [LibraryMode] = []
        let session = LibrarySession(registry: makeRegistry(), server: hooks(), onActivate: { m, _ in seen.append(m) })
        try session.switchTo(.server)
        XCTAssertEqual(seen.count, 2)
        XCTAssertEqual(seen.last, .server)
    }
}
