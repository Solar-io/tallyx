import Foundation
import SwiftData
import TallyxCore

/// A second device of a library, built from the app's own `LibrarySession` and runtime, with a throwaway store and
/// an in-memory Keychain. It syncs through the local relay while the UI tests drive the app.
@MainActor
final class Peer {
    static let name = "Peer Mac"

    let session: LibrarySession
    private let relay: String

    init(relay: String) async throws {
        self.relay = relay
        let id = UUID().uuidString
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("peer-\(id)", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let registry = LibraryRegistry(
            defaults: UserDefaults(suiteName: "peer-\(id)")!, supportDirectory: dir,
            hasServerSession: { false }, serverStoreHasRows: { _ in false },
            serverStoreOverride: dir.appendingPathComponent("server.store"),
            keyStore: MemoryLibraryKeyStore(), defaultRelayURL: relay, engineTuning: (300, 1000))
        session = LibrarySession(registry: registry, server: ServerHooks(push: {}, fullSync: {}), onActivate: { _, _ in })
        try await start()
    }

    private func start() async throws {
        guard let rt = session.runtime else { throw LibrarySyncError.noKey }
        rt.deviceName = Self.name
        await rt.start()
    }

    var titles: Set<String> {
        Set(((try? session.container.mainContext.fetch(FetchDescriptor<TaskEntity>())) ?? []).map(\.title))
    }

    /// Due today, like a task from the app's quick add, so it is listed on the Today tab.
    func addTask(_ title: String) async throws {
        _ = try await session.writer.createTask(TaskDraft(title: title, dueDate: Calendar.current.startOfDay(for: Date())))
    }

    /// Start a synced library of its own, signing in as `email` with the code `mailed` reads from the sink.
    func turnOnSync(email: String, mailed: (String) async throws -> String) async throws -> String {
        guard let rt = session.runtime else { throw LibrarySyncError.noKey }
        try await rt.requestCode(email: email)
        try await rt.signIn(email: email, code: try await mailed(email))
        try await rt.turnOnRelay()
        return try rt.pairingCode()
    }

    func join(_ code: String) async throws {
        _ = try await session.join(code: code, bring: false, firstPullTimeout: 120)
        try await start()
    }

    func stop() async {
        await session.runtime?.shutDown()
    }
}
