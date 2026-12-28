import XCTest
import SwiftData
import TallyxCore
import DevsyncCore
import DevsyncClient
import DevsyncHost

/// Test-only: lets a fixture read `"title": "x"` instead of `.string("x")`.
extension JSON: @retroactive ExpressibleByStringLiteral {
    public init(stringLiteral value: String) { self = .string(value) }
}

/// A manual clock shared by a test library's engine (wall time) and writer (`now`).
final class TestClock {
    var date: Date
    init(_ date: Date) { self.date = date }
    var ms: Int { Int(date.timeIntervalSince1970 * 1000) }
    func advance(_ seconds: TimeInterval) { date = date.addingTimeInterval(seconds) }
}

func torontoCalendar() -> Calendar {
    var c = Calendar(identifier: .gregorian)
    c.timeZone = TimeZone(identifier: "America/Toronto")!
    return c
}

/// A local wall-clock instant in Toronto.
func toronto(_ y: Int, _ m: Int, _ d: Int, _ h: Int = 12, _ mi: Int = 0) -> Date {
    torontoCalendar().date(from: DateComponents(year: y, month: m, day: d, hour: h, minute: mi))!
}

/// An in-process LAN host (a real `RelayEngine` over memory storage, no socket) that test libraries sync
/// through with the real `Engine` and the real wire protocol.
@MainActor
final class TestHub {
    let server: DevsyncHostServer
    let keys: Keys
    init(key: Data = Data(repeating: 7, count: 32)) throws {
        keys = try deriveKeys(key)
        var cfg = RelayConfig()
        cfg.registerLocalOnly = true
        server = DevsyncHostServer(engine: RelayEngine(storage: MemoryStorage(), config: cfg))
        _ = try server.registerLocal(mailboxId: keys.mailboxId, authKey: keys.authKeyBytes)
    }
}

/// `DeviceEngine` over the real `Engine`, with a snapshot of the persisted value after every write so a
/// test can read the outbox synchronously.
@MainActor
final class TestEngine: DeviceEngine {
    let holder: EngineHolder
    private(set) var snapshot: Persisted?
    init(holder: EngineHolder) { self.holder = holder }
    func currentState() async throws -> State { try await holder.get().state }
    func currentDevice() async throws -> String { try await holder.get().device }
    @discardableResult
    func write(_ ops: [Op]) async throws -> [Change] {
        let e = try await holder.get()
        let out = try await e.write(ops)
        snapshot = await e.persisted
        return out
    }
    @discardableResult
    func merge(_ changes: [Change]) async throws -> [Change] {
        let e = try await holder.get()
        let out = try await e.merge(stamped: changes)
        snapshot = await e.persisted
        return out
    }
    var pendingChanges: Int { snapshot?.outboxChanges.count ?? 0 }
    var outbox: [Change] { snapshot?.outboxChanges ?? [] }
    func refresh() async throws { let e = try await holder.get(); snapshot = await e.persisted }
}

/// One device library: its own SwiftData store file, the real `SwiftDataDevsyncStore`, the real devsync
/// `Engine` (offline until a test syncs it through a `TestHub`) and the real `DeviceWriter`.
@MainActor
final class DeviceLib {
    let device: String
    let clock: TestClock
    let container: ModelContainer
    let ctx: ModelContext
    let store: SwiftDataDevsyncStore
    let engine: TestEngine
    let writer: DeviceWriter
    let calendar = torontoCalendar()
    private var counter = 0

    let hub: TestHub

    init(dir: URL, device: String, clock: TestClock, hub: TestHub? = nil) throws {
        self.hub = try hub ?? TestHub()
        self.device = device
        self.clock = clock
        let registry = LibraryRegistry(supportDirectory: dir.appendingPathComponent(device))
        container = try registry.makeContainer(for: .device(libraryId: device))
        ctx = container.mainContext
        let cal = torontoCalendar()
        store = SwiftDataDevsyncStore(context: ctx, calendar: cal)
        let clk = clock
        let holder = EngineHolder { [store] in
            try await Engine(store: store, schema: TallyxSchema.schema, device: device, debounceMs: 3_600_000, pollMs: 3_600_000,
                             now: { clk.ms }, onEvent: { _ in })
        }
        engine = TestEngine(holder: holder)
        let prefix = device.lowercased()
        var n = 0
        writer = DeviceWriter(
            engine: engine, wipe: { [store, holder] in await holder.reset(); try store.wipe() },
            calendar: cal, now: { clk.date }, newId: { n += 1; return "\(prefix)\(n)" })
        _ = counter
    }

    var tasks: [TaskEntity] { (try? ctx.fetch(FetchDescriptor<TaskEntity>())) ?? [] }
    var categories: [CategoryEntity] { (try? ctx.fetch(FetchDescriptor<CategoryEntity>())) ?? [] }
    var tags: [TagEntity] { (try? ctx.fetch(FetchDescriptor<TagEntity>())) ?? [] }
    func task(_ id: String) -> TaskEntity? { tasks.first { $0.id == id } }

    func state() async throws -> State { try await engine.currentState() }
    func canon() async throws -> String { canonicalState(try await engine.currentState()) }

    /// The visible task records' plain values, by id: what a web device would read.
    func taskValues() async throws -> [String: [Key: JSON]] {
        var out: [String: [Key: JSON]] = [:]
        for (id, rec) in try await state().colls[TallyxSchema.tasks] ?? [:] where isVisible(rec) { out[id.value] = recordValues(rec) }
        return out
    }

    /// One sync round through the hub (push, then pull), then offline again.
    func syncThroughHub() async throws {
        let e = try await engine.holder.get()
        await e.configure(keys: hub.keys, transports: [HostTransport(id: "lan", server: hub.server, keys: hub.keys)])
        await e.kick()
        await e.whenIdle()
        await e.configure(keys: nil, transports: [])
        try await engine.refresh()
    }

    /// Deliver what `other` has written (and take what this device has pushed): idempotent, merging is a join.
    func receive(from other: DeviceLib) async throws {
        try await other.syncThroughHub()
        try await syncThroughHub()
    }

    static func sync(_ a: DeviceLib, _ b: DeviceLib) async throws {
        try await a.syncThroughHub()
        try await b.syncThroughHub()
        try await a.syncThroughHub()
    }

    /// The projection check: after any write, the stored records equal the engine's state and the three
    /// entity tables equal `project(state)`. Run after every D2 test.
    func assertProjection(file: StaticString = #filePath, line: UInt = #line) async throws {
        let st = try await state()
        let repeats = Dictionary(tasks.map { ($0.id, $0.recurrence) }) { a, _ in a } // before `load`, which fills in a missing one
        let loaded = try await store.load()
        XCTAssertEqual(loaded.map { canonicalState($0.state) }, canonicalState(st), "DSRecordEntity rows equal the state", file: file, line: line)

        let want = TaskRegisters.project(st)
        let wantTasks = want[TallyxSchema.tasks] ?? [:], wantCats = want[TallyxSchema.categories] ?? [:], wantTags = want[TallyxSchema.tags] ?? [:]
        XCTAssertEqual(Set(tasks.map(\.id)), Set(wantTasks.keys), "task entities", file: file, line: line)
        XCTAssertEqual(Set(categories.map(\.id)), Set(wantCats.keys), "category entities", file: file, line: line)
        XCTAssertEqual(Set(tags.map(\.id)), Set(wantTags.keys), "tag entities", file: file, line: line)

        for t in tasks {
            guard let r = wantTasks[t.id] else { continue }
            XCTAssertEqual(t.title, r["title"]?.stringValue, "title \(t.id)", file: file, line: line)
            XCTAssertEqual(t.notes, r["notes"]?.stringValue, "notes \(t.id)", file: file, line: line)
            XCTAssertEqual(t.isCompleted, r["isCompleted"]?.boolValue, "isCompleted \(t.id)", file: file, line: line)
            XCTAssertEqual(t.isArchived, r["isArchived"]?.boolValue, "isArchived \(t.id)", file: file, line: line)
            XCTAssertEqual(t.priority.rawValue, r["priority"]?.stringValue, "priority \(t.id)", file: file, line: line)
            XCTAssertEqual(t.isImportant, r["isImportant"]?.boolValue, "isImportant \(t.id)", file: file, line: line)
            XCTAssertEqual(t.duration, r["duration"]?.safeInt, "duration \(t.id)", file: file, line: line)
            XCTAssertEqual(t.sortOrder, r["sortOrder"]?.numberValue, "sortOrder \(t.id)", file: file, line: line)
            XCTAssertEqual(t.parentTaskId, r["parentTaskId"]?.stringValue, "parent \(t.id)", file: file, line: line)
            XCTAssertEqual(try repeats[t.id]?.map(JSON.parse) ?? .null, r["recurrence"] ?? .null, "recurrence \(t.id)", file: file, line: line)
            XCTAssertEqual(t.category?.id, r["categoryId"]?.stringValue, "category \(t.id)", file: file, line: line)
            XCTAssertEqual(Set(t.tags.map(\.id)), Set((r["tagIds"]?.arrayValue ?? []).compactMap(\.stringValue)), "tags \(t.id)", file: file, line: line)
            XCTAssertEqual(t.dueDate.map(dayString), r["dueDate"]?.stringValue, "dueDate \(t.id)", file: file, line: line)
            XCTAssertEqual(t.syncStatus, .synced, file: file, line: line)
        }
        for c in categories {
            guard let r = wantCats[c.id] else { continue }
            XCTAssertEqual(c.name, r["name"]?.stringValue, file: file, line: line)
            XCTAssertEqual(c.parentId, r["parentId"]?.stringValue, "category parent \(c.id)", file: file, line: line)
        }
        for t in tags {
            guard let r = wantTags[t.id] else { continue }
            XCTAssertEqual(t.name, r["name"]?.stringValue, file: file, line: line)
        }
    }

    func dayString(_ d: Date) -> String {
        let c = calendar.dateComponents([.year, .month, .day], from: d)
        return String(format: "%04d-%02d-%02d", c.year!, c.month!, c.day!)
    }
}

/// A temp directory per test.
func makeTempDir(_ tag: String) throws -> URL {
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent("tallyx-d2-\(tag)-\(UUID().uuidString)", isDirectory: true)
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    return dir
}
