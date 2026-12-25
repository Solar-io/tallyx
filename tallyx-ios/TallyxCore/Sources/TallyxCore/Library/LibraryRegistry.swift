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
