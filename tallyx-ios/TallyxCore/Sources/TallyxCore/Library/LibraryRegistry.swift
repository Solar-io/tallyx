import Foundation
import Security
import SwiftData

// MARK: - Mode

/// Where the user's tasks live. Exactly one mode is active at a time.
public enum LibraryMode: Hashable, Sendable {
    /// A Tallyx server account: the existing store, Supabase sign-in, push/pull sync.
    case server
    /// A library stored on this device. No account, no server.
    case device(libraryId: String)

    public var isServer: Bool { self == .server }

    var storageValue: String {
        switch self {
        case .server: return "server"
        case .device(let id): return "device:\(id)"
        }
    }

    init?(storageValue: String) {
        if storageValue == "server" { self = .server; return }
        if storageValue.hasPrefix("device:"), storageValue.count > "device:".count {
            self = .device(libraryId: String(storageValue.dropFirst("device:".count)))
            return
        }
        return nil
    }
}

public struct DeviceLibraryInfo: Codable, Equatable, Identifiable, Sendable {
    public let id: String
    public var name: String
    /// Put away by Start clean: still on this iPhone, never opened or joined on its own until the person opens it.
    public var setAside: Bool?

    public init(id: String, name: String) {
        self.id = id
        self.name = name
    }
}

/// What a server-mode writer needs from the sync layer.
public struct ServerHooks {
    public var push: @MainActor () async -> Void
    public var fullSync: @MainActor () async -> Void

    public init(push: @escaping @MainActor () async -> Void, fullSync: @escaping @MainActor () async -> Void) {
        self.push = push
        self.fullSync = fullSync
    }
}

// MARK: - Registry

/// Chooses the mode on first launch, remembers it, and builds the store and the one
/// writer for a mode. No secret is kept here: `UserDefaults` holds the mode and the
/// library list only.
@MainActor
public final class LibraryRegistry {
    public static let activeModeKey = "tallyx.activeMode"
    public static let librariesKey = "tallyx.deviceLibraries"
    public static let defaultLibraryName = "My tasks"

    private let defaults: UserDefaults
    private let supportDirectory: URL
    private let hasServerSession: () -> Bool
    private let serverStoreHasRows: (URL) -> Bool
    private let serverStoreOverride: URL?
    private let newId: () -> String
    /// Where each device library keeps K and its device id (the Keychain), and its non-secret sync settings.
    public let keyStore: LibraryKeyStore
    public let configStore: LibrarySyncConfigStore
    /// The relay this build offers (`SharedRelay.resolve`). Never applied to a library by itself.
    public let defaultRelayURL: String?
    /// Engine timing: debounce after a local write and the poll interval. Tests shorten both.
    private let engineTuning: (debounceMs: Int, pollMs: Int)

    /// - Parameters:
    ///   - supportDirectory: Application Support (injected by tests).
    ///   - hasServerSession: true when a Supabase session is in the keychain.
    ///   - serverStoreHasRows: true when the server store file at the URL holds any row.
    ///   - serverStoreOverride: tests only; production uses SwiftData's default store, as before.
    public init(
        defaults: UserDefaults = .standard,
        supportDirectory: URL = URL.applicationSupportDirectory,
        hasServerSession: @escaping () -> Bool = LibraryRegistry.keychainHasSupabaseSession,
        serverStoreHasRows: @escaping (URL) -> Bool = LibraryRegistry.storeHoldsRows,
        serverStoreOverride: URL? = nil,
        newId: @escaping () -> String = { UUID().uuidString.lowercased() },
        keyStore: LibraryKeyStore = KeychainLibraryKeyStore(),
        defaultRelayURL: String? = nil,
        engineTuning: (debounceMs: Int, pollMs: Int) = (1200, 10_000)
    ) {
        self.defaults = defaults
        self.supportDirectory = supportDirectory
        self.hasServerSession = hasServerSession
        self.serverStoreHasRows = serverStoreHasRows
        self.serverStoreOverride = serverStoreOverride
        self.newId = newId
        self.keyStore = keyStore
        self.configStore = LibrarySyncConfigStore(defaults: defaults)
        self.defaultRelayURL = defaultRelayURL
        self.engineTuning = engineTuning
    }

    /// The join that has not finished, so a restart carries on with it.
    public var pendingJoin: PendingJoin? {
        get { defaults.data(forKey: "tallyx.pendingJoin").flatMap { try? JSONDecoder().decode(PendingJoin.self, from: $0) } }
        set {
            if let v = newValue { defaults.set(try? JSONEncoder().encode(v), forKey: "tallyx.pendingJoin") }
            else { defaults.removeObject(forKey: "tallyx.pendingJoin") }
        }
    }

    /// Whether Settings offers to sign in to a server: only to an install that already has an account or its
    /// data on this phone, or in a build made with `TALLYX_SERVER_SIGN_IN = YES`.
    public func offersServerSignIn(buildSwitch: Bool) -> Bool {
        buildSwitch || hasServerSession() || serverStoreHasRows(serverStoreURL)
    }

    // MARK: Locations

    /// SwiftData's default store, the file the app has always used for server mode.
    public var serverStoreURL: URL {
        serverStoreOverride ?? supportDirectory.appendingPathComponent("default.store")
    }

    public var librariesDirectory: URL {
        supportDirectory.appendingPathComponent("Libraries", isDirectory: true)
    }

    public func deviceStoreURL(libraryId: String) -> URL {
        librariesDirectory
            .appendingPathComponent(libraryId, isDirectory: true)
            .appendingPathComponent("Library.store")
    }

    // MARK: Mode

    public var recordedMode: LibraryMode? {
        defaults.string(forKey: Self.activeModeKey).flatMap(LibraryMode.init(storageValue:))
    }

    public var deviceLibraries: [DeviceLibraryInfo] {
        guard let data = defaults.data(forKey: Self.librariesKey),
              let list = try? JSONDecoder().decode([DeviceLibraryInfo].self, from: data) else { return [] }
        return list
    }

    /// The recorded mode always wins. With none recorded (first launch of this build):
    /// server mode if a Supabase session is in the keychain or the server store already
    /// holds a row, otherwise a new device library. The decision is written once.
    public func resolveMode() -> LibraryMode {
        if let recorded = recordedMode { return recorded }
        let mode: LibraryMode
        if hasServerSession() || serverStoreHasRows(serverStoreURL) {
            mode = .server
        } else {
            mode = .device(libraryId: createDeviceLibrary(name: Self.defaultLibraryName).id)
        }
        setMode(mode)
        return mode
    }

    public func setMode(_ mode: LibraryMode) {
        defaults.set(mode.storageValue, forKey: Self.activeModeKey)
    }

    @discardableResult
    public func createDeviceLibrary(name: String) -> DeviceLibraryInfo {
        let info = DeviceLibraryInfo(id: newId(), name: name)
        let data = try? JSONEncoder().encode(deviceLibraries + [info])
        defaults.set(data, forKey: Self.librariesKey)
        return info
    }

    public func libraryName(for mode: LibraryMode) -> String? {
        guard case .device(let id) = mode else { return nil }
        return deviceLibraries.first { $0.id == id }?.name
    }

    // MARK: Stores and writers

    static let schema = Schema([TaskEntity.self, CategoryEntity.self, TagEntity.self])
    /// A device library adds the two devsync entities; the server schema is untouched.
    static let deviceSchema = Schema([TaskEntity.self, CategoryEntity.self, TagEntity.self, DSRecordEntity.self, DSMetaEntity.self])

    /// Server mode opens the same store, with the same three-entity schema, as before.
    /// A device library gets its own store file under `Libraries/<id>/`, with autosave
    /// off so a write is one explicit save.
    public func makeContainer(for mode: LibraryMode) throws -> ModelContainer {
        switch mode {
        case .server:
            let configuration: ModelConfiguration
            if let override = serverStoreOverride {
                configuration = ModelConfiguration(schema: Self.schema, url: override)
            } else {
                configuration = ModelConfiguration(schema: Self.schema, isStoredInMemoryOnly: false)
            }
            return try ModelContainer(for: Self.schema, configurations: [configuration])
        case .device(let id):
            let url = deviceStoreURL(libraryId: id)
            try FileManager.default.createDirectory(
                at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            let container = try ModelContainer(
                for: Self.deviceSchema, configurations: [ModelConfiguration(schema: Self.deviceSchema, url: url)])
            container.mainContext.autosaveEnabled = false
            return container
        }
    }

    /// Exactly one writer per mode: the device backend cannot be built for `.server`.
    public func makeWriter(for mode: LibraryMode, context: ModelContext, server: ServerHooks) -> LibraryWriter {
        switch mode {
        case .server:
            return ServerWriter(context: context, push: server.push, fullSync: server.fullSync)
        case .device:
            return DeviceWriter(context: context)
        }
    }

    /// The syncing side of a device library: engine, transports, LAN host, reminders. Nothing starts until
    /// `start()`; server mode never builds one.
    public func makeRuntime(libraryId: String, context: ModelContext, reminders: ReminderScheduling?) -> DeviceLibraryRuntime {
        DeviceLibraryRuntime(
            libraryId: libraryId, context: context, keyStore: keyStore, configStore: configStore,
            hostDirectory: deviceStoreURL(libraryId: libraryId).deletingLastPathComponent().appendingPathComponent("host", isDirectory: true),
            reminders: reminders, defaultRelayURL: defaultRelayURL,
            debounceMs: engineTuning.debounceMs, pollMs: engineTuning.pollMs)
    }

    /// Forget a device library that was created for a join that did not finish: its list entry, key, settings and files.
    public func removeDeviceLibrary(id: String) {
        let data = try? JSONEncoder().encode(deviceLibraries.filter { $0.id != id })
        defaults.set(data, forKey: Self.librariesKey)
        keyStore.removeAll(for: id)
        keyStore.removeKey(for: id + ".next")
        configStore.remove(id)
        try? FileManager.default.removeItem(at: librariesDirectory.appendingPathComponent(id, isDirectory: true))
    }

    // MARK: Start clean

    /// Keep a library that opens, out of the way. Nothing in it is written, so no delete can sync anywhere.
    /// The button that opens another library. A set-aside one is named for when it was set aside, which does
    /// not read after "to" on its own.
    public static func switchBackTitle(_ name: String) -> String {
        name.hasPrefix(setAsideNamePrefix)
            ? "Switch back to the tasks set aside on \(name.dropFirst(setAsideNamePrefix.count))"
            : "Switch back to \(name)"
    }

    static let setAsideNamePrefix = "Set aside "

    /// The account whose tasks are in the server store. Kept through a sign-out.
    public var serverStoreOwner: String? {
        get { defaults.string(forKey: "tallyx.serverStoreOwner") }
        set { defaults.set(newValue, forKey: "tallyx.serverStoreOwner") }
    }

    /// The one proof of who owns a store written before owners were recorded: an account still signed in the
    /// first time this build looks, before anyone can sign in or out in it. Only that first look counts.
    public func claimServerStore(restoredUserId: String?) {
        let looked = "tallyx.serverStoreClaimed"
        guard !defaults.bool(forKey: looked) else { return }
        defaults.set(true, forKey: looked)
        if serverStoreOwner == nil { serverStoreOwner = restoredUserId }
    }

    /// Server copies set aside at a sign-in: folder name to the account it came from, "" when unknown.
    private var setAsideOwners: [String: String] {
        get { defaults.dictionary(forKey: "tallyx.setAsideOwners") as? [String: String] ?? [:] }
        set { defaults.set(newValue, forKey: "tallyx.setAsideOwners") }
    }

    func recordSetAside(_ folder: URL, owner: String?) {
        setAsideOwners[folder.lastPathComponent] = owner ?? ""
    }

    /// The newest copy set aside from this account.
    func setAsideCopy(of userId: String) -> URL? {
        setAsideFolders.first { setAsideOwners[$0.lastPathComponent] == userId }
    }

    /// Copies whose account could not be told: only the person can say they are theirs.
    public var unconfirmedServerCopies: [URL] {
        setAsideFolders.filter { setAsideOwners[$0.lastPathComponent] == "" }
    }

    /// Move a set-aside server copy back. The place must be free (`moveStoreAside` first).
    func restoreServerStore(from folder: URL) throws {
        let fm = FileManager.default
        let into = serverStoreURL.deletingLastPathComponent()
        for item in try fm.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil) {
            try fm.moveItem(at: item, to: into.appendingPathComponent(item.lastPathComponent))
        }
        try fm.removeItem(at: folder)
        setAsideOwners[folder.lastPathComponent] = nil
    }

    /// The name for a library set aside now: two set aside in one minute must not read the same.
    func setAsideName(_ now: Date) -> String {
        let base = "\(Self.setAsideNamePrefix)\(now.formatted(date: .abbreviated, time: .shortened))"
        let taken = Set(deviceLibraries.map(\.name))
        var name = base, n = 2
        while taken.contains(name) {
            name = "\(base) (\(n))"
            n += 1
        }
        return name
    }

    public func setAside(id: String, name: String) {
        var list = deviceLibraries
        guard let i = list.firstIndex(where: { $0.id == id }) else { return }
        list[i].name = name
        list[i].setAside = true
        defaults.set(try? JSONEncoder().encode(list), forKey: Self.librariesKey)
    }

    public struct OtherLibrary: Identifiable {
        public let library: DeviceLibraryInfo
        /// nil when the store could not be read.
        public let tasks: Int?
        public var id: String { library.id }
    }

    /// Every device library on this iPhone, other than the open one, that holds anything, however it was left
    /// behind (Start clean, a join, switching back). One that cannot be read is offered too, never hidden.
    public func librariesToOpen(besides mode: LibraryMode) -> [OtherLibrary] {
        deviceLibraries.compactMap { library in
            guard .device(libraryId: library.id) != mode, library.id != pendingJoin?.libraryId,
                  FileManager.default.fileExists(atPath: deviceStoreURL(libraryId: library.id).path) else { return nil }
            do {
                let context = ModelContext(try makeContainer(for: .device(libraryId: library.id)))
                let tasks = try context.fetchCount(FetchDescriptor<TaskEntity>())
                let rows = try tasks + context.fetchCount(FetchDescriptor<CategoryEntity>())
                    + context.fetchCount(FetchDescriptor<TagEntity>())
                return rows > 0 ? OtherLibrary(library: library, tasks: tasks) : nil
            } catch {
                return OtherLibrary(library: library, tasks: nil)
            }
        }
    }

    /// The person opened a library that was set aside: it is an ordinary one again.
    public func bringBack(id: String) {
        var list = deviceLibraries
        guard let i = list.firstIndex(where: { $0.id == id }), list[i].setAside == true else { return }
        list[i].setAside = nil
        defaults.set(try? JSONEncoder().encode(list), forKey: Self.librariesKey)
    }

    /// Where stores that cannot be opened are moved to. Nothing in here is ever deleted by the app.
    public var setAsideDirectory: URL {
        supportDirectory.appendingPathComponent("Set aside", isDirectory: true)
    }

    public var setAsideFolders: [URL] {
        let all = (try? FileManager.default.contentsOfDirectory(at: setAsideDirectory, includingPropertiesForKeys: nil)) ?? []
        return all.sorted { $0.lastPathComponent > $1.lastPathComponent }
    }

    /// The files that make up the store of `mode`, those that exist.
    private func storeItems(for mode: LibraryMode) -> [URL] {
        let fm = FileManager.default
        switch mode {
        case .server:
            let path = serverStoreURL.path
            return [path, path + "-wal", path + "-shm"].filter { fm.fileExists(atPath: $0) }.map { URL(fileURLWithPath: $0) }
        case .device(let id):
            let dir = librariesDirectory.appendingPathComponent(id, isDirectory: true)
            return (try? fm.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil)) ?? []
        }
    }

    /// Move the store of `mode` into a new folder under `setAsideDirectory`, and forget a device library's entry.
    /// Its key and sync settings stay.
    @discardableResult
    public func moveStoreAside(for mode: LibraryMode, now: Date = Date()) throws -> URL {
        let stamp = DateFormatter()
        stamp.locale = Locale(identifier: "en_US_POSIX")
        stamp.dateFormat = "yyyy-MM-dd-HHmmss"
        let folder = setAsideDirectory.appendingPathComponent("\(stamp.string(from: now))-\(newId().prefix(8))", isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        for item in storeItems(for: mode) {
            try FileManager.default.moveItem(at: item, to: folder.appendingPathComponent(item.lastPathComponent))
        }
        if case .device(let id) = mode {
            let data = try? JSONEncoder().encode(deviceLibraries.filter { $0.id != id })
            defaults.set(data, forKey: Self.librariesKey)
        }
        return folder
    }

    /// One zip of the store of `mode` as it is on disk, to save somewhere else.
    public func copyOfStore(for mode: LibraryMode, now: Date = Date()) throws -> URL {
        try zip(storeItems(for: mode), name: "tallyx-damaged-files", now: now)
    }

    /// The same for a folder already set aside.
    public func copyOfSetAside(_ folder: URL, now: Date = Date()) throws -> URL {
        let items = try FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)
        return try zip(items, name: "tallyx-set-aside-\(folder.lastPathComponent)", now: now)
    }

    private func zip(_ items: [URL], name: String, now: Date) throws -> URL {
        var entries: [(name: String, data: Data)] = []
        func add(_ url: URL, _ path: String) throws {
            var isDirectory: ObjCBool = false
            guard FileManager.default.fileExists(atPath: url.path, isDirectory: &isDirectory) else { return }
            if isDirectory.boolValue {
                for child in try FileManager.default.contentsOfDirectory(at: url, includingPropertiesForKeys: nil) {
                    try add(child, path + "/" + child.lastPathComponent)
                }
            } else {
                entries.append((path, try Data(contentsOf: url)))
            }
        }
        for item in items.sorted(by: { $0.path < $1.path }) { try add(item, item.lastPathComponent) }
        let out = FileManager.default.temporaryDirectory.appendingPathComponent(name + ".zip")
        try ReportZip.make(entries, modified: now).write(to: out, options: [.atomic, .completeFileProtection])
        return out
    }

    // MARK: Default probes

    /// True when the keychain holds a Supabase auth session (supabase-swift's default
    /// storage: service `supabase.gotrue.swift`).
    public nonisolated static func keychainHasSupabaseSession() -> Bool {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "supabase.gotrue.swift",
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        return SecItemCopyMatching(query as CFDictionary, nil) == errSecSuccess
    }

    /// True when a store file exists at `url` and holds any task, category or tag.
    /// A file that cannot be opened counts as holding data, so it is never abandoned.
    /// A missing file is not created.
    public nonisolated static func storeHoldsRows(at url: URL) -> Bool {
        guard FileManager.default.fileExists(atPath: url.path) else { return false }
        return MainActor.assumeIsolated {
            do {
                let container = try ModelContainer(
                    for: schema, configurations: [ModelConfiguration(schema: schema, url: url)])
                let context = ModelContext(container)
                let tasks = try context.fetchCount(FetchDescriptor<TaskEntity>())
                let categories = try context.fetchCount(FetchDescriptor<CategoryEntity>())
                let tags = try context.fetchCount(FetchDescriptor<TagEntity>())
                return tasks + categories + tags > 0
            } catch {
                return true
            }
        }
    }
}
