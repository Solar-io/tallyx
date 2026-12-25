import Foundation
import SwiftData
import DevsyncCore
import DevsyncClient

// MARK: - Session

/// The live library: the active mode, its container and its writer. The app root observes
/// it, so switching modes swaps the container and rebuilds every `@Query`. In a device library it also holds
/// the `DeviceLibraryRuntime` (engine, transports, LAN host); in server mode `runtime` is nil and nothing of
/// devsync is constructed.
@MainActor
public final class LibrarySession: ObservableObject {
    @Published public private(set) var mode: LibraryMode
    @Published public private(set) var container: ModelContainer
    @Published public private(set) var writer: LibraryWriter
    @Published public private(set) var runtime: DeviceLibraryRuntime?
    /// A library that is still arriving from another device; nil when no join is under way.
    @Published public private(set) var joining: JoinProgress?
    /// Something to tell the person after a join opened another library. That switch rebuilds every screen, so
    /// the screen that started the join cannot show it; the app root does.
    @Published public var notice: String?
    private var joinTask: Task<JoinOutcome, Error>?
    private var joiningRuntime: DeviceLibraryRuntime?
    /// Tests shorten the wait between two looks at the relay.
    public var joinPollNanos: UInt64 = 2_000_000_000

    public let registry: LibraryRegistry
    private let server: ServerHooks
    private let onActivate: (LibraryMode, ModelContext) -> Void
    private let reminders: (@MainActor () -> ReminderScheduling?)?

    /// - Parameters:
    ///   - onActivate: called for the initial mode and after every switch; the app
    ///     points the sync layer at the server context, or turns it off for a device library.
    ///   - reminders: the notification layer a device library keeps in step with synced reminders.
    public init(
        registry: LibraryRegistry,
        server: ServerHooks,
        reminders: (@MainActor () -> ReminderScheduling?)? = nil,
        onActivate: @escaping (LibraryMode, ModelContext) -> Void
    ) {
        self.registry = registry
        self.server = server
        self.onActivate = onActivate
        self.reminders = reminders
        let mode = registry.resolveMode()
        do {
            let container = try registry.makeContainer(for: mode)
            let built = Self.build(registry, mode, container, server, reminders)
            self.mode = mode
            self.container = container
            self.writer = built.writer
            self.runtime = built.runtime
            onActivate(mode, container.mainContext)
        } catch {
            fatalError("Could not create ModelContainer: \(error)")
        }
    }

    private static func build(
        _ registry: LibraryRegistry, _ mode: LibraryMode, _ container: ModelContainer, _ server: ServerHooks,
        _ reminders: (@MainActor () -> ReminderScheduling?)?
    ) -> (writer: LibraryWriter, runtime: DeviceLibraryRuntime?) {
        switch mode {
        case .server:
            return (registry.makeWriter(for: mode, context: container.mainContext, server: server), nil)
        case .device(let id):
            let rt = registry.makeRuntime(libraryId: id, context: container.mainContext, reminders: reminders?())
            return (rt.writer, rt)
        }
    }

    public func switchTo(_ newMode: LibraryMode) throws {
        guard newMode != mode else { return }
        let container = try registry.makeContainer(for: newMode)
        registry.setMode(newMode)
        let old = runtime
        let built = Self.build(registry, newMode, container, server, reminders)
        self.container = container
        self.writer = built.writer
        self.runtime = built.runtime
        self.mode = newMode
        if let old { Task { await old.shutDown() } }
        onActivate(newMode, container.mainContext)
    }

    /// Opens the first device library, creating "My tasks" if there is none.
    public func switchToDevice() throws {
        let info = registry.deviceLibraries.first { $0.id != registry.pendingJoin?.libraryId }
            ?? registry.createDeviceLibrary(name: LibraryRegistry.defaultLibraryName)
        try switchTo(.device(libraryId: info.id))
    }

    // MARK: Join

    /// Enter a pairing code (typed or scanned), D_DESIGN 4.9.
    /// - A code for a library already on this iPhone updates that library's transports.
    /// - `sameLibrary`: the user confirmed "this is the same library" for the open library, which switches to
    ///   the key in the code and keeps its tasks (re-pair in place).
    /// - Otherwise a new library is created, becomes the open one once the whole library has arrived, and the old
    ///   one is kept. With `bring`, the tasks of the open library are copied into it too.
    ///   Through a delete-once-synced relay the library comes from another device, so this waits for it however
    ///   long that takes; `resumeJoin` carries on after a restart.
    @discardableResult
    public func join(code: String, sameLibrary: Bool = false, bring: Bool? = nil, confirmedAddress: String? = nil, firstPullTimeout: TimeInterval = 25) async throws -> JoinOutcome {
        let payload: PairingPayload
        do { payload = try decodePairing(code) } catch let e as PairingError { throw LibrarySyncError.pairing(e.reason) }
        guard case .device(let openId) = mode, let open = runtime else {
            throw LibrarySyncError.notAllowed("Switch to a device library to join another device.")
        }
        // Before anything is written or sent: a code must not move tasks to another relay or a host unasked.
        let asked = addressToConfirm(payload)
        if let u = asked, confirmedAddress != u { throw LibrarySyncError.unfamiliarAddress(u) }
        let bringing = bring ?? (asked == nil)
        // Every address is validated before anything is recorded.
        var named = LibrarySyncConfig()
        if let r = payload.relayURL { named.relayURL = try SyncAddress.relay(r) }
        else if payload.lan == nil, let d = registry.defaultRelayURL { named.relayURL = d }
        if let l = payload.lan { named.lanPeer = try SyncAddress.lan(l) }

        // The same key as a library on this iPhone.
        for lib in registry.deviceLibraries where lib.id != registry.pendingJoin?.libraryId && registry.keyStore.key(for: lib.id) == payload.key {
            if lib.id == openId {
                try await open.adopt(payload)
                return .updated(libraryId: lib.id)
            }
            var c = registry.configStore.load(lib.id)
            if payload.relayURL != nil { c.relayURL = named.relayURL }
            if !c.lanHosting, let l = named.lanPeer { c.lanPeer = l }
            registry.configStore.save(c, lib.id)
            try switchTo(.device(libraryId: lib.id))
            return .updated(libraryId: lib.id)
        }

        if sameLibrary {
            try await open.repair(with: payload)
            return .repaired
        }

        if let p = registry.pendingJoin {
            // the same code again carries on; another code gives up the unfinished one
            if registry.keyStore.key(for: p.libraryId) == payload.key {
                var c = registry.configStore.load(p.libraryId)
                if c.relayURL != named.relayURL || c.lanPeer != named.lanPeer {
                    // a download under way still talks to the old address: stop it before writing the new one
                    if let t = joinTask {
                        t.cancel()
                        _ = try? await t.value
                        joinTask = nil
                        // it may have finished while we were stopping it: then this is a library we hold
                        guard registry.pendingJoin?.libraryId == p.libraryId else {
                            return try await join(code: code, sameLibrary: sameLibrary, bring: bring, confirmedAddress: confirmedAddress, firstPullTimeout: firstPullTimeout)
                        }
                        c = registry.configStore.load(p.libraryId)
                    }
                    c.relayURL = named.relayURL
                    c.lanPeer = named.lanPeer
                    registry.configStore.save(c, p.libraryId)
                }
                // the latest choice wins, also over a join that is already running
                registry.pendingJoin = PendingJoin(libraryId: p.libraryId, bringFrom: bringing ? openId : nil)
                return try await resumeJoin(firstPullTimeout: firstPullTimeout)
            }
            await cancelJoin()
        }

        guard named.relayURL != nil || named.lanPeer != nil else {
            throw LibrarySyncError.joinFailed("This code has no address to sync with. Show the code again from a device that has sync on.")
        }
        let info = registry.createDeviceLibrary(name: "Joined library")
        do { try registry.keyStore.setKey(payload.key, for: info.id) } catch {
            registry.removeDeviceLibrary(id: info.id)
            throw LibrarySyncError.keychain
        }
        registry.configStore.save(named, info.id)
        registry.pendingJoin = PendingJoin(libraryId: info.id, bringFrom: bringing ? openId : nil)
        return try await resumeJoin(firstPullTimeout: firstPullTimeout)
    }

    /// What the person must confirm before this code is used, every time: a relay other than the build's own,
    /// and any local network host. Nothing about an earlier join is remembered. nil = nothing to ask about.
    public func unfamiliarAddress(code: String) -> String? {
        (try? decodePairing(code)).flatMap { addressToConfirm($0) }
    }

    private func addressToConfirm(_ p: PairingPayload) -> String? {
        let own = registry.defaultRelayURL.map(SharedRelay.current)
        let relay = p.relayURL.flatMap { r -> String? in
            let n = normaliseEndpoint(r) ?? r
            return SharedRelay.current(n) == own ? nil : n
        }
        let host = p.lan.map { (try? SyncAddress.lan($0)) ?? $0 }
        let out = [relay, host].compactMap { $0 }
        return out.isEmpty ? nil : out.joined(separator: " and ")
    }

    /// Finish the join that is under way (one at a time). Called again at launch.
    @discardableResult
    public func resumeJoin(firstPullTimeout: TimeInterval = 25) async throws -> JoinOutcome {
        if let t = joinTask { return try await t.value }
        guard let p = registry.pendingJoin else { throw LibrarySyncError.notAllowed("There is nothing to join.") }
        let t = Task { @MainActor in try await finish(p, firstPullTimeout: firstPullTimeout) }
        joinTask = t
        // a newer join may have replaced this one while it was being stopped
        defer { if joinTask == t { joinTask = nil } }
        return try await t.value
    }

    /// Give up the unfinished join. Only the half-arrived library goes; every other library stays as it is.
    public func cancelJoin() async {
        guard let p = registry.pendingJoin else { return }
        if let t = joinTask {
            t.cancel()
            _ = try? await t.value
        }
        joinTask = nil
        // it may have finished while we were cancelling
        guard registry.pendingJoin == p else { return }
        registry.pendingJoin = nil
        registry.removeDeviceLibrary(id: p.libraryId)
        joining = nil
    }

    /// Remove a device from the list while this one waits for a place.
    public func removeDeviceWhileJoining(_ id: String) async throws {
        try await joiningRuntime?.removeListedDevice(id)
    }

    private func finish(_ p: PendingJoin, firstPullTimeout: TimeInterval) async throws -> JoinOutcome {
        let container = try registry.makeContainer(for: .device(libraryId: p.libraryId))
        let rt = registry.makeRuntime(libraryId: p.libraryId, context: container.mainContext, reminders: nil)
        rt.deviceName = runtime?.deviceName ?? rt.deviceName
        joiningRuntime = rt
        joining = JoinProgress(libraryId: p.libraryId)
        do {
            try await download(rt, container, firstPullTimeout: firstPullTimeout)
            try Task.checkCancellation()
            if let from = registry.pendingJoin?.bringFrom, registry.deviceLibraries.contains(where: { $0.id == from }) { try await bringTasks(from: from, into: rt) }
            try Task.checkCancellation()
            await rt.shutDown()
        } catch {
            await rt.shutDown()
            joiningRuntime = nil
            // a cancelled wait keeps what has arrived; `cancelJoin` removes it
            if !Task.isCancelled {
                registry.pendingJoin = nil
                registry.removeDeviceLibrary(id: p.libraryId)
                joining = nil
            }
            throw error
        }
        joiningRuntime = nil
        registry.pendingJoin = nil
        joining = nil
        try switchTo(.device(libraryId: p.libraryId))
        return .created(libraryId: p.libraryId)
    }

    /// Returns when the whole library is here. A relay that keeps a copy (or a local network host) is done after one
    /// clean pull. A delete-once-synced relay holds no copy: finished only when another device is listed, the relay
    /// says this one has caught up and the request for the library was heard, twice running.
    private func download(_ rt: DeviceLibraryRuntime, _ container: ModelContainer, firstPullTimeout: TimeInterval) async throws {
        await rt.start()
        guard rt.config.relayURL != nil else {
            guard await rt.waitForFirstPull(timeout: firstPullTimeout) else { throw unreachable(rt) }
            return
        }
        let deadline = Date().addingTimeInterval(firstPullTimeout)
        var caughtUp = 0
        while true {
            try Task.checkCancellation()
            let v = await rt.syncOnce()
            if rt.config.needsRepair { throw LibrarySyncError.joinFailed("The sync service no longer has this library. Show a new code on a device that has your tasks.") }
            if rt.signInNeeded {
                throw LibrarySyncError.joinFailed("The sync service no longer has this library. On a device that has your tasks, turn sync on again and use the new code.")
            }
            if v?.untilSynced == false && v?.clean == true { return }
            let full = v?.untilSynced == true && v?.clean == true && v?.heard == true && (v?.devices.count ?? 0) > 1
                && v?.catchingUp == false && v?.unasked == false
            caughtUp = full ? caughtUp + 1 : 0
            if caughtUp == 2 { return }
            // an unreachable relay that is not known to be delete-once-synced is an error, not something to wait for
            if v?.untilSynced != true && Date() > deadline { throw unreachable(rt) }
            let tasks = (try? container.mainContext.fetchCount(FetchDescriptor<TaskEntity>())) ?? 0
            joining = JoinProgress(libraryId: rt.libraryId, waiting: v?.untilSynced == true && !full, tasks: tasks,
                                   devices: rt.deviceLimit ? rt.devices : [])
            try await Task.sleep(nanoseconds: joinPollNanos)
        }
    }

    private func unreachable(_ rt: DeviceLibraryRuntime) -> LibrarySyncError {
        .joinFailed(rt.lastError ?? "Could not reach the other device. Check that you are on the same Wi-Fi, or that the relay address is right.")
    }

    /// Insert-only: the visible tasks, categories and tags of `from` that the joined library has never had. The old
    /// library is left as it is.
    private func bringTasks(from: String, into rt: DeviceLibraryRuntime) async throws {
        let container = try registry.makeContainer(for: .device(libraryId: from))
        guard let source = try await SwiftDataDevsyncStore(context: container.mainContext).load()?.state else { return }
        let target = try await rt.engine()
        let have = await target.state
        var ops: [Op] = []
        for coll in [TallyxSchema.categories, TallyxSchema.tags, TallyxSchema.tasks] {
            for (id, rec) in source.colls[coll] ?? [:] where DevsyncCore.isVisible(rec) && have.colls[coll]?[id] == nil {
                ops.append(.create(coll: coll, id: id, fields: recordValues(rec)))
            }
        }
        if !ops.isEmpty { try await target.write(ops) }
    }
}

public struct JoinProgress: Equatable, Sendable {
    public var libraryId: String
    /// The relay holds no copy of the library yet: another device has to send it.
    public var waiting = false
    public var tasks = 0
    /// Filled when the library already has as many devices as it allows.
    public var devices: [SyncedDevice] = []
}

public struct PendingJoin: Codable, Equatable, Sendable {
    public var libraryId: String
    public var bringFrom: String?
    public init(libraryId: String, bringFrom: String?) { self.libraryId = libraryId; self.bringFrom = bringFrom }
}
