import Foundation
import SwiftData
import DevsyncCore
import DevsyncClient
import DevsyncHost

public enum LibrarySyncError: Error, Equatable, LocalizedError {
    case noKey
    case halted
    case notAllowed(String)
    case pairing(PairingReason)
    case joinFailed(String)
    case keychain
    /// The sync service wants an emailed code first. Nothing has been changed.
    case signInNeeded
    /// An address the person must confirm (a code's other relay or local network host), or one about to be
    /// sent their email. Nothing has been changed.
    case unfamiliarAddress(String)

    public var errorDescription: String? {
        switch self {
        case .noKey: return "This library is not synced yet."
        case .halted: return "Sync stopped after a key change that did not finish. Close and reopen Tallyx."
        case .notAllowed(let m): return m
        case .pairing(let r): return PairingMessage.text(for: r)
        case .joinFailed(let m): return m
        case .keychain: return "Tallyx could not save the library key on this iPhone."
        case .signInNeeded: return "Sign in with your email first."
        case .unfamiliarAddress(let address): return "Confirm \(address) first."
        }
    }
}

/// One message per `PairingReason`, for the join field.
public enum PairingMessage {
    public static func text(for r: PairingReason) -> String {
        switch r {
        case .alphabet: return "The code has a character that is not allowed. Codes use the letters A to Z and the digits 0 to 9."
        case .length: return "The code is too short or too long. Check that you typed all of it."
        case .checksum: return "The code does not check out. One character is probably wrong."
        case .format: return "This is not a Tallyx pairing code, or it asks for an address Tallyx will not use."
        }
    }
}

public enum JoinOutcome: Equatable, Sendable {
    /// The code is for a library already on this iPhone; its transports were updated.
    case updated(libraryId: String)
    /// A new library was created and has made its first pull.
    case created(libraryId: String)
    /// This library switched to the new key and kept its tasks.
    case repaired
}

/// One device of the library, as the relay lists it, with the name that device wrote (encrypted like a task).
public struct SyncedDevice: Equatable, Identifiable, Sendable {
    public let id: String
    public var name: String?
    public var seenAt: Date
    /// Changes it has not saved yet.
    public var pending: Int
    public var isSelf: Bool
    public var displayName: String { name ?? "A device (\(id.prefix(4)))" }
}

/// Everything that syncs one device library (D_DESIGN 4.4-4.9): the engine, its transports (relay and LAN),
/// the LAN host, the key in the Keychain, reminders, and the operations the settings screens call. Nothing
/// here is reachable in server mode. It touches no network, Keychain item or listener until `start()`.
@MainActor
public final class DeviceLibraryRuntime: ObservableObject {
    public let libraryId: String
    public private(set) var writer: DeviceWriter!

    @Published public private(set) var config: LibrarySyncConfig
    /// Per transport (`relay`, `lan`): the engine's latest state.
    @Published public private(set) var statuses: [String: SyncState] = [:]
    @Published public private(set) var lastError: String?
    @Published public private(set) var hasKey = false
    @Published public private(set) var hostPort: Int?
    /// The host listens on a different port than the one in codes shown earlier.
    @Published public private(set) var portChanged = false
    /// A rotation whose outcome is unknown: the engine does nothing until the app restarts.
    @Published public private(set) var halted = false
    /// The relay's device list (delete-once-synced relays only).
    @Published public private(set) var devices: [SyncedDevice] = []
    /// The relay is full: uploads are paused and resume by themselves.
    @Published public private(set) var relayFull = false
    /// The words to show when the relay refused to store this library because of a library cap.
    @Published public private(set) var libraryCapMessage: String?
    @Published public private(set) var signInNeeded = false
    @Published public private(set) var deviceLimit = false
    /// What this iPhone calls itself in the device list.
    public var deviceName = "iPhone"

    private let context: ModelContext
    /// `mainContext` does not keep its container alive, and SwiftData traps on a fetch without one.
    private let container: ModelContainer
    /// Set by `shutDown`: a late engine event must not build a new engine.
    private var closed = false
    private let keyStore: LibraryKeyStore
    private let configStore: LibrarySyncConfigStore
    private let hostDirectory: URL
    private let defaultRelayURL: String?
    private let session: URLSession
    private let debounceMs: Int
    private let pollMs: Int
    private let bonjourName: String?
    private let store: SwiftDataDevsyncStore
    private var holder: EngineHolder!
    private var reminders: ReminderSync?
    public private(set) var host: LanHost?
    /// The host while hosting is switched off. Kept because it holds the lock on the host's files until it is
    /// released, so a second one on the same directory would be refused.
    private var idleHost: LanHost?
    private var keys: Keys?
    private var foreground = true
    /// Bumped whenever hosting is turned off, the app backgrounds or the library shuts down, so a host start that
    /// was awaiting can tell and stand down.
    private var hostEpoch = 0
    /// Tests only: forwarded to the host so a bind takes a while.
    public var hostBindDelayNanos: UInt64 = 0
    private var started = false
    private var cache: [String: (sig: String, transport: Transport)] = [:]

    public init(libraryId: String, context: ModelContext, keyStore: LibraryKeyStore, configStore: LibrarySyncConfigStore,
                hostDirectory: URL, calendar: Calendar = .current, reminders: ReminderScheduling? = nil,
                defaultRelayURL: String? = nil, session: URLSession = .shared, debounceMs: Int = 1200, pollMs: Int = 10_000,
                bonjourName: String? = nil) {
        self.libraryId = libraryId
        self.context = context
        self.container = context.container
        self.keyStore = keyStore
        self.configStore = configStore
        self.hostDirectory = hostDirectory
        self.defaultRelayURL = defaultRelayURL.flatMap { try? SyncAddress.relay($0) }
        self.session = session
        self.debounceMs = debounceMs
        self.pollMs = pollMs
        self.bonjourName = bonjourName
        self.config = configStore.load(libraryId)
        self.store = SwiftDataDevsyncStore(context: context, calendar: calendar)
        if let reminders { self.reminders = ReminderSync(context: context, scheduler: reminders) }
        self.holder = EngineHolder { [weak self] in
            guard let self else { throw LibrarySyncError.halted }
            return try await self.makeEngine()
        }
        let holder = self.holder!
        let store = self.store
        self.writer = DeviceWriter(engine: EngineAdapter(holder), wipe: { await holder.reset(); try store.wipe() }, calendar: calendar)
    }

    // MARK: - Engine

    private func makeEngine() async throws -> Engine {
        var device = keyStore.deviceId(for: libraryId)
        if let existing = try await store.load() {
            if device == nil && existing.transports.isEmpty {
                // A library that never synced: adopt its id.
                device = existing.device
            } else if device != existing.device {
                // The store came from another install (a backup restored onto this phone): the Keychain items are
                // not here. A new device id, a full re-push, and the user pairs again (D_DESIGN 4.8).
                var p = existing
                let fresh = generateDeviceId()
                reset(&p, newDevice: fresh)
                p.retiring = []
                try await store.commit(p, delta: Delta(source: .meta))
                device = fresh
                config.needsRepair = true
                configStore.save(config, libraryId)
            }
        } else if device == nil {
            device = generateDeviceId()
        }
        guard let device else { throw LibrarySyncError.keychain }
        do { try keyStore.setDeviceId(device, for: libraryId) } catch { throw LibrarySyncError.keychain }
        return try await Engine(store: store, schema: TallyxSchema.schema, device: device, debounceMs: debounceMs, pollMs: pollMs,
                                onEvent: { [weak self] e in Task { @MainActor in await self?.handle(e) } })
    }

    func handle(_ e: EngineEvent) async {
        guard !closed else { return }
        switch e {
        case .status(let t, let s):
            statuses[t] = s
            // after a whole pull, not per page: a copy another device already made (or deleted) has arrived by now
            if s == .idle { await keepBothTexts() }
            if t == "relay", s == .idle {
                signInNeeded = false
                deviceLimit = false
                libraryCapMessage = nil
                lastError = nil
                if let e = try? await holder.get() { relayFull = await e.serverView("relay")?.full == true }
            }
        case .error(let t, let status, let err):
            if t == "relay" {
                if status == 507, let cap = SharedRelay.LibraryCap(rawValue: err) { await showLibraryCap(cap); return }
                if status == 507 { relayFull = true; return }
                if status == 403 && err == "gate" { signInNeeded = true }
                if err == "device_limit" { deviceLimit = true; Task { await refreshDevices() } }
            }
            AppLog.shared.log(.syncFailed, status: status)
            lastError = status == 0 ? "\(t): \(err)" : "\(t): \(err) (\(status))"
        case .mailboxGone:
            config.needsRepair = true
            configStore.save(config, libraryId)
        case .rotationUnknown:
            halted = true
        case .applied(let records, _):
            await reminders?.handleApplied(records: records)
            if !devices.isEmpty, records.contains(where: { $0.coll == TallyxSchema.devices }) {
                await name(devices.map { DeviceStatus(device: $0.id, seenAt: Int($0.seenAt.timeIntervalSince1970 * 1000), pending: $0.pending) })
            }
        case .devices(_, let list, _):
            await name(list)
        default:
            break
        }
    }

    private var keepingBoth = false
    private func keepBothTexts() async {
        guard !keepingBoth else { return }
        keepingBoth = true
        defer { keepingBoth = false }
        do { try await writer.keepBothTexts() } catch {
            AppLog.shared.log(.syncFailed, error: error)
            lastError = error.localizedDescription
        }
    }

    /// Say so at once, then add the relay's number.
    private func showLibraryCap(_ cap: SharedRelay.LibraryCap) async {
        libraryCapMessage = cap.message(max: nil)
        guard let r = config.relayURL else { return }
        let message = await SharedRelay.message(for: cap, relay: r, session: session)
        // a later cycle or a turn-off may have cleared it while /v1/info was read
        if libraryCapMessage != nil { libraryCapMessage = message }
    }

    /// The device's own engine, built on first use.
    public func engine() async throws -> Engine { try await holder.get() }

    // MARK: - Lifecycle

    /// Builds the engine, loads K and starts syncing the transports that are configured.
    public func start() async {
        guard !started else { return }
        started = true
        closed = false
        config = configStore.load(libraryId)
        do { _ = try await holder.get() } catch {
            AppLog.shared.log(.syncFailed, error: error)
            lastError = error.localizedDescription
            return
        }
        hasKey = keyStore.key(for: libraryId) != nil
        if config.lanHosting, hasKey { await startHost() }
        await ensureDeviceName()
        await applyConfiguration()
    }

    /// `scenePhase == .active`: the host listens again and the engine syncs now.
    public func becameActive() async {
        foreground = true
        guard started else { return }
        if config.lanHosting, hasKey { await startHost() }
        guard let e = try? await holder.get() else { return }
        await e.setVisible(true)
        await e.kick()
    }

    /// `scenePhase == .background`: let an in-flight cycle finish, then stop listening. The app wraps this in a
    /// background task.
    public func enteredBackground() async {
        foreground = false
        hostEpoch += 1
        guard started, let e = try? await holder.get() else { return }
        await e.setVisible(false)
        await e.whenIdle()
        host?.stop()
        hostPort = nil
    }

    /// Stops the engine and the host, for a library switch or a discarded join.
    public func shutDown() async {
        started = false
        closed = true
        hostEpoch += 1
        host?.stop()
        host = nil
        idleHost = nil
        cache = [:]      // a transport to the host holds its files too
        hostPort = nil
        await holder.reset()
    }

    // MARK: - Configuration

    private func loadKeys() -> Keys? {
        guard let k = keyStore.key(for: libraryId), let d = try? deriveKeys(k) else { return nil }
        return d
    }

    private func transport(id: String, sig: String, make: () -> Transport) -> Transport {
        if let c = cache[id], c.sig == sig { return c.transport }
        let t = make()
        cache[id] = (sig, t)
        return t
    }

    private func makeTransports(_ k: Keys, _ cfg: LibrarySyncConfig) -> [Transport] {
        var out: [Transport] = []
        if let r = cfg.relayURL, let url = URL(string: r) {
            let token = gateToken(for: r)
            out.append(transport(id: "relay", sig: "\(k.mailboxId)|\(r)|\(token ?? "")") {
                RelayClient(id: "relay", baseURL: url, keys: k, session: session, gateToken: { token })
            })
        }
        if cfg.lanHosting, let host {
            out.append(transport(id: "lan", sig: "\(k.mailboxId)|host|\(ObjectIdentifier(host.server).hashValue)") {
                HostTransport(id: "lan", server: host.server, keys: k)
            })
        } else if !cfg.lanHosting, let peer = cfg.lanPeer, let url = URL(string: "http://\(peer)") {
            out.append(transport(id: "lan", sig: "\(k.mailboxId)|peer|\(peer)") { RelayClient(id: "lan", baseURL: url, keys: k, lan: true, session: session) })
        }
        return out
    }

    /// Points the engine at the current key and transports. With no key or no transport it is local only.
    private func applyConfiguration(freshKey: Bool = false) async {
        guard let e = try? await holder.get(), !halted else { return }
        keys = loadKeys()
        hasKey = keys != nil
        guard let k = keys else {
            await e.configure(keys: nil, transports: [])
            statuses = [:]
            return
        }
        let ts = makeTransports(k, config)
        if freshKey {
            do { try await e.repairInPlace(keys: k, transports: ts, persistKeys: nil, registerLocal: { [host] in try host?.registerLocal(k) }) }
            catch {
                AppLog.shared.log(.syncFailed, error: error)
                lastError = error.localizedDescription
            }
        } else {
            await e.configure(keys: k, transports: ts)
            await e.kick()
        }
        statuses = statuses.filter { ts.map(\.id).contains($0.key) }
    }

    private func save() { configStore.save(config, libraryId) }

    // MARK: - Keys

    /// The library key, minted on first use. Returns whether it is new.
    @discardableResult
    private func ensureKey() throws -> Bool {
        if keyStore.key(for: libraryId) != nil { return false }
        do { try keyStore.setKey(generateLibraryKey(), for: libraryId) } catch { throw LibrarySyncError.keychain }
        return true
    }

    // MARK: - Relay

    /// The relay sync uses: the library's own, else the one this build offers.
    public var offeredRelayURL: String? { config.relayURL ?? signInRelayURL }

    /// Where an email address and its code may be sent.
    public var signInRelayURL: String? { config.chosenRelayURL.map(SharedRelay.current) ?? defaultRelayURL }

    /// The address to show beside the email field when it is not the build's own service.
    public var unusualSignInAddress: String? {
        guard let r = signInRelayURL, SharedRelay.current(r) != defaultRelayURL.map(SharedRelay.current) else { return nil }
        return r
    }

    /// The library's relay when a sign-in would not reach it (it came from a code): choose it under Advanced first.
    public var signInBlockedAddress: String? {
        guard let r = config.relayURL, SharedRelay.current(r) != signInRelayURL.map(SharedRelay.current) else { return nil }
        return r
    }

    /// Advanced: the person chooses this library's relay as the one to sign in to. It may have come from a code, so
    /// `confirmed` is the address they were shown and said their email may be sent to.
    public func chooseCurrentRelayForSignIn(confirmed: String? = nil) throws {
        guard let r = config.relayURL else { throw LibrarySyncError.noKey }
        guard confirmed == r else { throw LibrarySyncError.unfamiliarAddress(r) }
        config.chosenRelayURL = r
        save()
    }

    public func requestCode(email: String) async throws {
        guard let r = signInRelayURL else { throw LibrarySyncError.notAllowed("This build offers no sync service.") }
        try await SharedRelay.requestCode(r, email: email, session: session)
    }

    private func gateToken(for relay: String) -> String? {
        guard let d = keyStore.gate(for: libraryId), let t = try? JSONDecoder().decode(GateToken.self, from: d),
              t.relay == normaliseEndpoint(relay) else { return nil }
        return t.token
    }

    /// Exchange the emailed code for a token and keep it, for the relay that issued it only.
    public func signIn(email: String, code: String) async throws {
        guard let r = signInRelayURL else { throw LibrarySyncError.notAllowed("This build offers no sync service.") }
        let token = try await SharedRelay.verifyCode(r, email: email, code: code, session: session)
        guard let e = normaliseEndpoint(r), let data = try? JSONEncoder().encode(GateToken(token: token, relay: e)) else { throw LibrarySyncError.keychain }
        do { try keyStore.setGate(data, for: libraryId) } catch { throw LibrarySyncError.keychain }
        signInNeeded = false
        if config.relayURL != nil { await applyConfiguration(); await retry() }
    }

    /// Make room on the relay for the mailbox of `key` before anything here depends on it, so that a missing or
    /// refused token is found while the old key is still the only one.
    private func register(_ key: Data, on relay: String, replacing old: Keys? = nil) async throws {
        guard let url = URL(string: relay) else { throw LibrarySyncError.notAllowed("That address is not usable.") }
        let token = gateToken(for: relay)
        let client = RelayClient(id: "relay", baseURL: url, keys: try deriveKeys(key), session: session, gateToken: { token })
        var r: Resp
        do {
            r = try await client.register()
            // A key change makes the new mailbox before the old one is deleted, so at the library limit the
            // relay needs proof of the old one.
            if r.status == 507, let old {
                r = try await SharedRelay.register(try deriveKeys(key), replacing: old, on: url, token: token, session: session)
            }
        } catch { throw LibrarySyncError.joinFailed("Could not reach the sync service. Check your connection and try again.") }
        if r.status == 200 || r.status == 201 { return }
        if r.status == 403 && r.error == "gate" { throw LibrarySyncError.signInNeeded }
        if r.status == 507, let cap = r.error.flatMap(SharedRelay.LibraryCap.init(rawValue:)) {
            throw LibrarySyncError.joinFailed(await SharedRelay.message(for: cap, relay: relay, session: session))
        }
        if r.status == 507 { throw LibrarySyncError.joinFailed("The sync service has no room for another library under this email. Try again later.") }
        throw LibrarySyncError.joinFailed("The sync service refused the request (\(r.status)).")
    }

    /// Turn the relay on: the mailbox is registered first (`signInNeeded` leaves this library as it was), then K,
    /// minted if the library has none, and the address are saved and syncing starts. nil = the offered relay.
    public func turnOnRelay(url raw: String? = nil) async throws {
        guard !halted else { throw LibrarySyncError.halted }
        guard let chosen = raw ?? offeredRelayURL else { throw LibrarySyncError.notAllowed("This build offers no sync service.") }
        let url = try SyncAddress.relay(chosen)
        // an address given here was typed under Advanced; kept even when it then asks for an emailed code
        if raw != nil { config.chosenRelayURL = url; save() }
        let existing = keyStore.key(for: libraryId)
        let key = existing ?? generateLibraryKey()
        try await register(key, on: url)
        if existing == nil { do { try keyStore.setKey(key, for: libraryId) } catch { throw LibrarySyncError.keychain } }
        config.relayURL = url
        config.needsRepair = false
        save()
        await ensureDeviceName()
        await applyConfiguration(freshKey: existing == nil)
    }

    /// The relay forgot this library (every device away for its retention time): a new key and a fresh copy from
    /// this iPhone's tasks. The other devices pair with the new code.
    public func turnOnAgain() async throws {
        guard !halted else { throw LibrarySyncError.halted }
        guard let url = config.relayURL else { throw LibrarySyncError.noKey }
        let key = generateLibraryKey()
        try await register(key, on: url)
        try await repair(with: PairingPayload(key: key, relayURL: url))
    }

    /// Turn the relay off. This device leaves the relay's list (best effort). With no transport left, K and the
    /// sync bookkeeping go and the tasks stay.
    public func turnOffRelay() async {
        if let me = devices.first(where: { $0.isSelf }) { _ = try? await relayClient()?.removeDevice(me.id) }
        config.relayURL = nil
        config.chosenRelayURL = nil
        devices = []
        relayFull = false
        libraryCapMessage = nil
        signInNeeded = false
        deviceLimit = false
        save()
        await dropTransportsIfNone()
    }

    // MARK: - Devices

    private func relayClient() -> RelayClient? {
        guard let r = config.relayURL, let url = URL(string: r), let k = loadKeys() else { return nil }
        return RelayClient(id: "relay", baseURL: url, keys: k, session: session)
    }

    /// The relay's list, also for a device refused for being one too many.
    public func refreshDevices() async {
        guard let client = relayClient(), let resp = try? await client.listDevices(), resp.status == 200,
              let list = DeviceStatus.list(resp.body?["devices"]) else { return }
        await name(list)
    }

    private func name(_ list: [DeviceStatus]) async {
        guard let e = try? await holder.get() else { return }
        let state = await e.state
        let me = await e.device
        let reader = StateReader(state)
        devices = list.map {
            SyncedDevice(id: $0.device, name: recordValues(reader.rec(TallyxSchema.devices, $0.device))[Key("name")]?.stringValue,
                         seenAt: Date(timeIntervalSince1970: Double($0.seenAt) / 1000), pending: $0.pending, isSelf: $0.device == me)
        }
    }

    /// Free a place on the relay's list. Not revocation: a device that still has the key can come back.
    public func removeListedDevice(_ id: String) async throws {
        guard let client = relayClient() else { throw LibrarySyncError.noKey }
        let resp = try await client.removeDevice(id)
        guard resp.status == 200 else { throw LibrarySyncError.joinFailed("The sync service did not remove the device (\(resp.status)).") }
        devices.removeAll { $0.id == id }
        deviceLimit = false
        await retry()
    }

    /// This device's name record, written once. A library that does not sync by relay is left alone.
    private func ensureDeviceName() async {
        guard config.relayURL != nil, keyStore.key(for: libraryId) != nil, let e = try? await holder.get() else { return }
        let id = await e.device
        if await e.state.colls[TallyxSchema.devices]?[Key(id)] != nil { return }
        _ = try? await e.write([.create(coll: TallyxSchema.devices, id: Key(id), fields: [Key("name"): .string(deviceName)])])
    }

    /// Run one cycle and say what the relay answered (a join waits on this).
    public func syncOnce() async -> ServerView? {
        guard let e = try? await holder.get() else { return nil }
        await e.kick()
        await e.whenIdle()
        return await e.serverView("relay")
    }

    /// Delete this library's copy on the relay (DELETE, after the user confirms), then turn the relay off.
    public func deleteRelayCopy() async throws {
        guard let r = config.relayURL, let url = URL(string: r), let k = loadKeys() else { throw LibrarySyncError.noKey }
        let resp = try await RelayClient(id: "relay", baseURL: url, keys: k, session: session).deleteMailbox()
        guard resp.status == 200 || resp.status == 404 else { throw LibrarySyncError.joinFailed("The relay answered \(resp.status).") }
        await turnOffRelay()
    }

    // MARK: - LAN host

    public func setLanHosting(_ on: Bool) async throws {
        guard !halted else { throw LibrarySyncError.halted }
        if on {
            let fresh = try ensureKey()
            config.lanHosting = true
            config.lanPeer = nil
            config.needsRepair = false
            save()
            hasKey = true
            await startHost(force: true)
            await applyConfiguration(freshKey: fresh)
        } else {
            config.lanHosting = false
            hostEpoch += 1
            save()
            host?.stop()
            idleHost = host ?? idleHost
            host = nil
            hostPort = nil
            // K and the port stay, so switching hosting on again brings joined devices back with no new code
            await applyConfiguration()
        }
    }

    /// Web app origins the host answers (CORS). Takes effect on the next request.
    public func setWebOrigins(_ origins: [String]) throws {
        var out: [String] = []
        for o in origins {
            let v = try SyncAddress.origin(o)
            if !out.contains(v) { out.append(v) }
        }
        config.webOrigins = out
        save()
        host?.applyOrigins(out)
    }

    private func makeHost(port: Int) throws -> LanHost {
        try LanHost(directory: hostDirectory, port: port, bonjourName: bonjourName, origins: config.webOrigins)
    }

    private func startHost(force: Bool = false) async {
        guard config.lanHosting, force || foreground else { return }
        let epoch = hostEpoch
        let current = { [self] in epoch == hostEpoch && config.lanHosting && (force || foreground) }
        let k = loadKeys()
        let before = host.map { ObjectIdentifier($0.server) }
        do {
            if host == nil {
                host = try idleHost ?? makeHost(port: config.lanPort ?? 0)
                idleHost = nil
                host?.applyOrigins(config.webOrigins)
            }
            host?.bindDelayNanos = hostBindDelayNanos
            if let k { try host?.registerLocal(k) }
            let started = try await host?.start()
            guard current() else { host?.stop(); hostPort = nil; return }     // turned off or backgrounded meanwhile
            if let started {
                hostPort = started.port
                if started.changed { portChanged = true }
            }
            if let h = host, ObjectIdentifier(h.server) != before { await applyConfiguration() }
        } catch is LanHost.Superseded {
            return
        } catch {
            AppLog.shared.log(.syncFailed, error: error)
            lastError = "The local network host did not start: \(error.localizedDescription)"
            return
        }
        if let p = hostPort, config.lanPort != p { config.lanPort = p; save() }
    }

    private func dropTransportsIfNone() async {
        if config.relayURL == nil, !config.lanHosting, config.lanPeer == nil {
            keyStore.removeKey(for: libraryId)
            keyStore.removeKey(for: libraryId + ".next")
            try? keyStore.setGate(nil, for: libraryId)
            config.needsRepair = false
            save()
        }
        await applyConfiguration()
    }

    // MARK: - Pairing

    /// The code another device enters or scans (D_DESIGN 4.9). It carries K, so it is as secret as K.
    public func pairingCode() throws -> String {
        guard let k = keyStore.key(for: libraryId) else { throw LibrarySyncError.noKey }
        // a code always carries the relay, so the joining device needs no setup
        let relay = config.relayURL
        var lan: String?
        if config.lanHosting, let port = hostPort, let ip = WifiAddress.current() { lan = "\(ip):\(port)" }
        return try encodePairing(PairingPayload(key: k, relayURL: relay, lan: lan))
    }

    /// True when hosting is on but the code cannot carry a LAN address (no Wi-Fi, or the host is not listening).
    public var lanAddressMissing: Bool { config.lanHosting && (hostPort == nil || WifiAddress.current() == nil) }

    /// The code is for this library: take its relay address and LAN peer.
    func adopt(_ p: PairingPayload) async throws {
        if let r = p.relayURL { config.relayURL = try SyncAddress.relay(r) }
        else if config.relayURL == nil, p.lan == nil, let d = defaultRelayURL { config.relayURL = d }
        if !config.lanHosting, let l = p.lan { config.lanPeer = try SyncAddress.lan(l) }
        save()
        await applyConfiguration()
    }

    /// "This is the same library": switch this device to the key in the code, keeping its tasks and any edit it
    /// has not pushed (spec 3.2 re-pair in place).
    public func repair(with p: PairingPayload) async throws {
        guard !halted else { throw LibrarySyncError.halted }
        let nk = try deriveKeys(p.key)
        let libraryKey = p.key
        if let r = p.relayURL { config.relayURL = try SyncAddress.relay(r) }
        else if config.relayURL == nil, p.lan == nil, let d = defaultRelayURL { config.relayURL = d }
        if let l = p.lan, !config.lanHosting { config.lanPeer = try SyncAddress.lan(l) } else if !config.lanHosting { config.lanPeer = nil }
        // Hosting devices keep hosting: they would have to register the new mailbox, which they can (own K).
        guard let e = try? await holder.get() else { throw LibrarySyncError.keychain }
        let ts = makeTransports(nk, config)
        do {
            try await e.repairInPlace(
                keys: nk, transports: ts,
                persistKeys: { [keyStore, libraryId] in try keyStore.setKey(libraryKey, for: libraryId) },
                registerLocal: { [host] in try host?.registerLocal(nk) })
        } catch {
            if halted { throw LibrarySyncError.halted }
            throw LibrarySyncError.keychain
        }
        keys = nk
        hasKey = true
        config.needsRepair = false
        save()
        await applyConfiguration()
    }

    // MARK: - Remove a lost device (key rotation)

    /// Rotation can start here when this phone hosts, or when the library uses a relay (a non-host cannot
    /// register a mailbox on someone else's LAN host).
    public var canRemoveDevice: Bool { hasKey && !halted && (config.lanHosting || config.relayURL != nil) }

    /// "This changes your library's key. Every device you keep has to pair again." (spec 3.2)
    public func removeDevice() async throws {
        guard !halted else { throw LibrarySyncError.halted }
        guard canRemoveDevice else { throw LibrarySyncError.notAllowed("Add a relay, or turn on this iPhone as the local network host, to remove a device.") }
        guard let e = try? await holder.get() else { throw LibrarySyncError.noKey }
        // The new key is kept until the change is made: if the relay created its mailbox but this iPhone never
        // heard back, the next try asks for that same mailbox. The relay allows only one over the library limit.
        let pendingId = libraryId + ".next"
        let pending = keyStore.key(for: pendingId)
        let newKey = pending.flatMap { $0 == keyStore.key(for: libraryId) ? nil : $0 } ?? generateLibraryKey()
        try? keyStore.setKey(newKey, for: pendingId)
        let nk = try deriveKeys(newKey)
        // the token is checked before the key changes: a removal must not strand this library
        if let r = config.relayURL { try await register(newKey, on: r, replacing: keys) }
        var next = config
        if !next.lanHosting { next.lanPeer = nil }
        let ts = makeTransports(nk, next)
        do {
            try await e.rotate(
                to: nk, transports: ts,
                persistKeys: { [keyStore, libraryId] in try keyStore.setKey(newKey, for: libraryId) },
                registerLocal: { [host] in try host?.registerLocal(nk) })
        } catch {
            if halted { throw LibrarySyncError.halted }
            throw error
        }
        keyStore.removeKey(for: pendingId)
        config = next
        save()
        keys = nk
    }

    /// True once a transport finished a whole cycle (the first pull ended with `more: false`); false on a stopped
    /// transport, a vanished mailbox or the timeout.
    public func waitForFirstPull(timeout: TimeInterval) async -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if statuses.values.contains(.idle) { return true }
            if config.needsRepair { return false }
            if !statuses.isEmpty, statuses.values.allSatisfy({ if case .stopped = $0 { return true } else { return false } }) { return false }
            try? await Task.sleep(nanoseconds: 150_000_000)
        }
        return false
    }

    // MARK: - Status text

    /// One line per transport for the settings screen, in B2's wording.
    public func statusLine(_ transport: String) -> String {
        if transport == "relay" {
            if signInNeeded { return "Sign in again with your email" }
            if deviceLimit { return "This library already has as many devices as it allows" }
            if let libraryCapMessage { return libraryCapMessage }
            if relayFull {
                let waiting = devices.filter { !$0.isSelf && $0.pending > 0 }.map(\.displayName)
                return "The sync service is full. Waiting for \(waiting.isEmpty ? "your other devices" : waiting.joined(separator: ", "))"
            }
            if devices.count == 1 { return "Add another device to start syncing" }
        }
        switch statuses[transport] {
        case .none: return "Not syncing"
        case .some(.idle): return "Up to date"
        case .some(.syncing): return "Syncing"
        case .some(.backoff(let n, let ms)): return "Trying again in \(max(1, ms / 1000)) s (\(n) failed)"
        case .some(.stopped): return "Stopped. Tap to try again"
        }
    }

    /// Old mailboxes a rotation has not finished deleting.
    public func retiringCount() async -> Int {
        guard let e = try? await holder.get() else { return 0 }
        return await e.retiring.count
    }

    public func retry() async {
        guard let e = try? await holder.get() else { return }
        await e.retry()
    }
}
