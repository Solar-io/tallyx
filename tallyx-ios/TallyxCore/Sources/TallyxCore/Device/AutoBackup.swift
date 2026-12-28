import Foundation
import DevsyncCore

/// The automatic copy of a device library, kept inside the app, and the record of when it last succeeded.
/// The copies are in the backup file format (`DeviceBackup`). They are lost with the app; a file saved from
/// Settings is the copy that leaves the phone.
///
/// A run succeeds when the newest copy holds what the library holds now, whether this run wrote it or found it
/// there. `overdue` is only judged at the end of a run, so an app that was closed for days tries first.
@MainActor
public final class BackupKeeper: ObservableObject {
    public struct Overdue: Equatable {
        /// Nil when this library was never backed up.
        public let lastOkAt: Date?
        public init(lastOkAt: Date?) { self.lastOkAt = lastOkAt }
    }

    private struct Health: Codable {
        var okAt: Date?
        /// With no success yet, when there was first something to back up.
        var since: Date?
    }

    public static let shared = BackupKeeper(
        root: FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("Backups", isDirectory: true))

    public static let overdueAfter: TimeInterval = 24 * 3600
    public static let keep = 30

    @Published public private(set) var overdue: Overdue?
    @Published public private(set) var lastOkAt: Date?
    /// Why the last run failed; nil after a success.
    @Published public private(set) var failure: String?

    private let root: URL
    private let defaults: UserDefaults
    private let clock: () -> Date

    public init(root: URL, defaults: UserDefaults = .standard, clock: @escaping () -> Date = Date.init) {
        self.root = root
        self.defaults = defaults
        self.clock = clock
    }

    /// No device library is open (server mode): the server keeps the tasks, so there is nothing to say.
    public func clear() {
        overdue = nil
        lastOkAt = nil
        failure = nil
    }

    /// Copy the library `state` returns, unless the newest copy already holds it.
    public func run(libraryId: String, state: () async throws -> State) async {
        let key = "txBackupHealth.\(libraryId)"
        var health = defaults.data(forKey: key).flatMap { try? JSONDecoder().decode(Health.self, from: $0) } ?? Health()
        var toBackUp = false
        do {
            let current = try await state()
            guard Self.hasUserData(current) else {
                defaults.removeObject(forKey: key)
                return clear()
            }
            toBackUp = true
            try write(current, libraryId: libraryId)
            health = Health(okAt: clock())
            failure = nil
        } catch {
            // If the library could not even be read, go by what an earlier run found to be at stake.
            guard toBackUp || health.okAt != nil || health.since != nil else { return }
            AppLog.shared.log(.backupFailed, error: error)
            // the system's words name the file and an internal folder; the log keeps the error
            failure = "Tallyx could not save the copy on this iPhone. Free some space and try again."
            if health.okAt == nil { health.since = health.since ?? clock() }
        }
        defaults.set(try? JSONEncoder().encode(health), forKey: key)
        lastOkAt = health.okAt
        let late = (health.okAt ?? health.since).map { clock().timeIntervalSince($0) > Self.overdueAfter } ?? false
        overdue = late ? Overdue(lastOkAt: health.okAt) : nil
    }

    /// The newest copy of this library, or of any other on this phone when it has none: after Start clean or a
    /// recovery the copies of the library before are the ones wanted.
    public func newestCopy(preferring libraryId: String) -> Data? {
        newest(preferring: libraryId).flatMap { try? Data(contentsOf: $0.url) }
    }

    public func hasCopy(preferring libraryId: String) -> Bool { newest(preferring: libraryId) != nil }

    public struct Copy: Identifiable, Equatable {
        public let url: URL
        /// When it was taken.
        public let date: Date
        public var id: URL { url }
    }

    /// The newest copy that can be read, of this library before any other.
    public func newest(preferring libraryId: String) -> Copy? {
        let all = allCopies()
        let own = all.filter { $0.url.deletingLastPathComponent().lastPathComponent == libraryId }
        return (own + all).first { Self.taskCount(of: $0) != nil }
    }

    /// Every copy on this phone, of every library it has had, newest first.
    public func allCopies() -> [Copy] {
        let stamp = Self.stampFormat()
        let libraries = (try? FileManager.default.contentsOfDirectory(atPath: root.path)) ?? []
        return libraries.flatMap { copies(of: $0) }.compactMap { url in
            stamp.date(from: String(url.deletingPathExtension().lastPathComponent.dropFirst("tallyx-backup-".count)))
                .map { Copy(url: url, date: $0) }
        }.sorted { $0.date > $1.date }
    }

    /// How many tasks a copy holds, deleted and archived ones aside. Nil when it cannot be read.
    public static func taskCount(of copy: Copy) -> Int? {
        guard let data = try? Data(contentsOf: copy.url), let file = try? JSON.parse(data),
              let tasks = file[Key("tasks")]?.arrayValue else { return nil }
        return tasks.filter { $0[Key("isArchived")] != .bool(true) }.count
    }

    private static func stampFormat() -> DateFormatter {
        let stamp = DateFormatter()
        stamp.locale = Locale(identifier: "en_US_POSIX")
        stamp.dateFormat = "yyyy-MM-dd-HHmmss"
        return stamp
    }

    /// Oldest first.
    public func copies(of libraryId: String) -> [URL] {
        let dir = root.appendingPathComponent(libraryId, isDirectory: true)
        let names = (try? FileManager.default.contentsOfDirectory(atPath: dir.path)) ?? []
        return names.filter { $0.hasPrefix("tallyx-backup-") && $0.hasSuffix(".json") }.sorted()
            .map { dir.appendingPathComponent($0) }
    }

    /// The untouched example tasks of a web library do not count, as in `hasUserData` on the web.
    private static func hasUserData(_ state: State) -> Bool {
        guard let file = try? JSON.parse(DeviceBackup.json(state)) else { return true }
        func rows(_ name: String) -> [JSON] { file[Key(name)]?.arrayValue ?? [] }
        return !rows("categories").isEmpty || !rows("tags").isEmpty || rows("tasks").contains { row in
            let untouched = row[Key("createdAt")]?.stringValue == row[Key("updatedAt")]?.stringValue
            return !(row[Key("id")]?.stringValue?.hasPrefix("sample_") == true && untouched)
        }
    }

    private func write(_ state: State, libraryId: String) throws {
        let now = clock()
        let data = DeviceBackup.json(state, now: now)
        if let last = copies(of: libraryId).last, let held = try? Data(contentsOf: last),
           Self.content(held) == Self.content(data) { return }
        let dir = root.appendingPathComponent(libraryId, isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let stamp = Self.stampFormat()
        let url = dir.appendingPathComponent("tallyx-backup-\(stamp.string(from: now)).json")
        try data.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        prune(libraryId)
    }

    /// Keep the newest copies, and the most complete one, so a mass delete cannot age the full one out.
    private func prune(_ libraryId: String) {
        let all = copies(of: libraryId)
        guard all.count > Self.keep else { return }
        let fullest = all.max { Self.taskCount($0) < Self.taskCount($1) }
        for url in all.dropLast(Self.keep) where url != fullest { try? FileManager.default.removeItem(at: url) }
    }

    private static func taskCount(_ url: URL) -> Int {
        guard let data = try? Data(contentsOf: url), let file = try? JSON.parse(data) else { return 0 }
        return file[Key("tasks")]?.arrayValue?.count ?? 0
    }

    /// A copy without the time it was taken.
    private static func content(_ data: Data) -> String? {
        guard let fields = (try? JSON.parse(data))?.objectValue else { return nil }
        return canonicalJson(.object(fields.filter { $0.key != Key("capturedAt") }))
    }
}
