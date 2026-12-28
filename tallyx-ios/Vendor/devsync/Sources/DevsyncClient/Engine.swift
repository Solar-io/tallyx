// Cursor and outbox engine (spec section 9), multi-transport (9.7) and key rotation (3.2).
// Port of ts/src/engine.ts. Everything the store commits happens on this actor, one transaction at a time.
import CryptoKit
import DevsyncCore
import Foundation

public enum SyncState: Equatable {
    case idle, syncing
    case backoff(failures: Int, delayMs: Int)
    case stopped(failures: Int?)
}

public enum EngineEvent: Equatable {
    case status(transport: String, SyncState)
    case error(transport: String, status: Int, error: String)
    case mailboxGone(transport: String)
    case skew(device: String, aheadMs: Int)
    case clock(offsetMs: Int)
    case badChange(coll: String?, id: String?)
    case undecryptable(device: String?, dseq: Int?, snapshot: Bool)
    case tooLarge(coll: String, id: String)
    case applied(records: [(coll: Key, id: Key)], source: Delta.Source)  // after commit only
    /// `persistKeys` threw during a rotation: K2 may or may not be stored. The engine is halted until the app restarts
    /// and loads whichever key is persisted (added to the design section 3 sketch).
    case rotationUnknown
    /// The relay's device list (until-synced). `pending` > 0: that device has not saved everything yet.
    case devices(transport: String, devices: [DeviceStatus], catchingUp: Bool)

    public static func == (a: EngineEvent, b: EngineEvent) -> Bool {
        switch (a, b) {
        case let (.status(t1, s1), .status(t2, s2)): return t1 == t2 && s1 == s2
        case let (.error(t1, s1, e1), .error(t2, s2, e2)): return t1 == t2 && s1 == s2 && e1 == e2
        case let (.mailboxGone(t1), .mailboxGone(t2)): return t1 == t2
        case let (.skew(d1, a1), .skew(d2, a2)): return d1 == d2 && a1 == a2
        case let (.clock(o1), .clock(o2)): return o1 == o2
        case let (.badChange(c1, i1), .badChange(c2, i2)): return c1 == c2 && i1 == i2
        case let (.undecryptable(d1, q1, s1), .undecryptable(d2, q2, s2)): return d1 == d2 && q1 == q2 && s1 == s2
        case let (.tooLarge(c1, i1), .tooLarge(c2, i2)): return c1 == c2 && i1 == i2
        case let (.applied(r1, s1), .applied(r2, s2)): return recordsEqual(r1, r2) && s1 == s2
        case (.rotationUnknown, .rotationUnknown): return true
        case let (.devices(t1, d1, c1), .devices(t2, d2, c2)): return t1 == t2 && d1 == d2 && c1 == c2
        default: return false
        }
    }
}

/// One entry of the relay's device list (spec 12.3).
public struct DeviceStatus: Equatable, Sendable {
    public var device: String
    public var seenAt: Int
    /// Envelopes and files it has not confirmed.
    public var pending: Int
    public init(device: String, seenAt: Int, pending: Int) { self.device = device; self.seenAt = seenAt; self.pending = pending }

    /// The `devices` array of a page or of GET /d.
    public static func list(_ j: JSON?) -> [DeviceStatus]? {
        j?.arrayValue?.compactMap { d in
            guard let id = d["device"]?.stringValue, isDeviceId(id) else { return nil }
            return DeviceStatus(device: id, seenAt: d["seenAt"]?.safeInt ?? 0, pending: d["pending"]?.safeInt ?? 0)
        }
    }
}

/// What the current run knows about one server, for an app that has to decide whether a join is complete.
public struct ServerView: Equatable, Sendable {
    /// nil until the server has answered /v1/info.
    public var untilSynced: Bool?
    /// A page of the latest cycle listed the devices (until-synced only).
    public var heard: Bool
    public var devices: [DeviceStatus]
    public var catchingUp: Bool
    /// The request for the whole library still has to be made (nobody else was there).
    public var unasked: Bool
    /// The last cycle finished cleanly.
    public var clean: Bool
    public var stopped: Bool
    /// Uploads are paused because the relay is full (spec 12.7).
    public var full: Bool
}

public let maxFailures = 10
private let backoffStart = 2000
private let backoffMax = 300_000
/// A LAN transport never stops on network failures; it backs off to this and keeps trying (spec 9.7).
private let backoffMaxLAN = 60000
private let pageLimit = 100
private let snapshotAgeMs = 86_400_000
private let snapshotSince = 500

private struct Retryable: Error { var retryAfter: Int? }
private struct Fatal: Error { var events: [EngineEvent] }

/// What a transaction body may do: name the records it changes, and queue events to emit once it has committed.
private final class TxCtx {
    var order: [(coll: Key, id: Key)] = []
    var seen = Set<String>()
    var events: [EngineEvent] = []
    func touch(_ coll: Key, _ id: Key) {
        if seen.insert(coll.value + "\u{0}" + id.value).inserted { order.append((coll, id)) }
    }
    func event(_ e: EngineEvent) { events.append(e) }
}

/// Runtime state of one transport (not persisted, except through `Persisted.transports`).
private final class Run {
    let id: String
    let transport: Transport
    var registered = false
    var failures = 0
    var stopped = false
    /// When this transport is next due (poll or backoff), in engine wall ms. 0 = now.
    var nextAt = 0
    var snapshotBlockedUntil = 0
    // section 12; all runtime only
    var untilSynced: Bool?
    /// until-synced: this run has joined the mailbox.
    var joined = false
    /// until-synced: devices listed, as last heard. Below 2 nothing is uploaded.
    var peers = 0
    var devices: [DeviceStatus] = []
    var catchingUp = false
    var heard = false
    var clean = false
    /// Uploads refused because the relay is full (spec 12.7).
    var full: (delay: Int, until: Int)?
    init(id: String, transport: Transport) { self.id = id; self.transport = transport }
}

private func validTransportId(_ s: String) -> Bool {
    let u = Array(s.utf8)
    return u.count >= 1 && u.count <= 32 && u.allSatisfy { ($0 >= 48 && $0 <= 57) || ($0 >= 65 && $0 <= 90) || ($0 >= 97 && $0 <= 122) || $0 == 45 || $0 == 95 }
}

/// One page of the envelope list, checked.
private struct Page {
    var raw: JSON
    var cursor: String
    var envelopes: [JSON]
    var more: Bool { raw["more"]?.boolValue == true }
    var gap: Bool { raw["gap"]?.boolValue == true }
    var now: Int? { raw["now"]?.safeInt }
    init?(_ j: JSON?) {
        guard let j = j, j.objectValue != nil, let e = j["envelopes"]?.arrayValue, let c = j["cursor"]?.stringValue, isCursor(c) else { return nil }
        raw = j; cursor = c; envelopes = e
    }
}

public actor Engine {
    private let store: DevsyncStore
    private let schema: Schema
    private let debounceMs: Int
    private let pollMs: Int
    private let nowFn: @Sendable () -> Int
    private let onEvent: @Sendable (EngineEvent) -> Void

    private var p: Persisted
    private var keys: Keys?
    private var runs: [Run] = []
    private var cur: Task<Void, Never>?
    private var timer: Task<Void, Never>?
    private var visible = true
    private var dirty = false
    private var swapping = false
    /// Set when a rotation's outcome is unknown (persistKeys threw): no cycle runs on this instance again.
    private var halted = false
    private var warned = Set<String>()
    private var txBusy = false
    private var txWaiters: [CheckedContinuation<Void, Never>] = []

    public init(store: DevsyncStore, schema: Schema, device: String? = nil, debounceMs: Int = 1200, pollMs: Int = 10_000,
                now: @escaping @Sendable () -> Int = wallMs, onEvent: @escaping @Sendable (EngineEvent) -> Void) async throws {
        self.store = store
        self.schema = schema
        self.debounceMs = debounceMs
        self.pollMs = pollMs
        self.nowFn = now
        self.onEvent = onEvent
        if let loaded = try await store.load() {
            if let d = device, d != loaded.device { throw DevsyncError("store belongs to another device id") }
            p = loaded
        } else {
            p = Persisted(device: device ?? generateDeviceId())
            try await store.commit(p, delta: Delta(source: .meta))
        }
    }

    // MARK: public API

    public var device: String { p.device }
    public var state: State { p.state }
    public var pending: (changes: Int, envelopes: Int) { (p.outboxChanges.count, p.outboxEnvelopes.count) }
    /// A copy of the persisted value.
    public var persisted: Persisted { p }
    public func cursor(of id: String) -> String? { p.transports[id]?.cursor }
    /// Envelopes this transport has not acknowledged yet.
    public func pending(for id: String) -> Int { p.outboxEnvelopes.filter { $0.pending.contains(id) }.count }
    /// Old mailboxes a rotation has not deleted yet.
    public var retiring: [RetiringMailbox] { p.retiring }
    /// Per transport: its id, whether it is stopped and its consecutive failures.
    public var transportStatus: [(id: String, stopped: Bool, failures: Int)] { runs.map { ($0.id, $0.stopped, $0.failures) } }
    /// What is known about one transport's server (section 12).
    public func serverView(_ id: String) -> ServerView? {
        guard let t = run(id) else { return nil }
        return ServerView(untilSynced: t.untilSynced, heard: t.heard, devices: t.devices, catchingUp: t.catchingUp,
                          unasked: p.transports[id]?.unasked == true, clean: t.clean, stopped: t.stopped, full: t.full != nil)
    }

    /// True when every transport is stopped (also when there are none).
    public var isStopped: Bool { runs.allSatisfy { $0.stopped } }
    /// True after a rotation whose outcome is unknown: restart the app.
    public var isHalted: Bool { halted }

    /// nil keys / [] = local only: no request is ever made. Replacing the list adds or removes transports. A transport
    /// whose id is invalid or repeated is refused with an `.error` event, and nothing changes.
    public func configure(keys newKeys: Keys?, transports: [Transport]) async {
        if halted { return }
        let ids = transports.map { $0.id }
        if let bad = ids.first(where: { !validTransportId($0) }) ?? Dictionary(grouping: ids, by: { $0 }).first(where: { $0.value.count > 1 })?.key {
            emit(.error(transport: bad, status: 0, error: "bad_transport_id"))
            return
        }
        swapping = true
        clearTimer()
        await whenIdle()
        defer { swapping = false }
        guard let k = newKeys, !transports.isEmpty else {
            keys = newKeys
            runs = []
            return
        }
        var next: [Run] = []
        for t in transports {
            if let old = runs.first(where: { $0.id == t.id && $0.transport === t }), keys?.mailboxId == k.mailboxId { next.append(old) } else { next.append(Run(id: t.id, transport: t)) }
        }
        keys = k
        runs = next
        do { try await tx(.meta) { q, _ in Engine.reconcile(&q, ids: ids) } } catch { emit(.error(transport: "", status: 0, error: "commit")) }
    }

    /// Apply local operations (section 9.1): tick, build, merge, persist HLC and outbox in one commit. Holds the actor
    /// across one store commit and no network await.
    @discardableResult
    public func write(_ ops: [Op]) async throws -> [Change] {
        var out: [Change] = []
        let wall = nowFn()
        try await tx(.local) { q, ctx in
            out = try applyLocalWrite(&q, schema: self.schema, ops: ops, wall: wall)
            for ch in out { ctx.touch(ch.coll, ch.id) }
        }
        notifyLocalWrite()
        return out
    }

    /// Merge changes the host stamped itself, and queue the ones that alter the state, in one commit. For records
    /// derived from the state (kept copies): a stamp that depends only on the data is the same on every device,
    /// and a low one loses to any real edit or delete. The clock is neither read nor advanced. A malformed change
    /// is refused and nothing is written. Returns the changes that altered the state.
    @discardableResult
    public func merge(stamped changes: [Change]) async throws -> [Change] {
        var out: [Change] = []
        try await tx(.local) { q, ctx in
            for ch in changes {
                guard validateChange(ch.json) != nil else { throw DevsyncError("invalid change") }
                let before = q.state.colls[ch.coll]?[ch.id]
                mergeChange(&q.state, ch, schema: self.schema)
                if q.state.colls[ch.coll]?[ch.id] == before { continue }
                q.outboxChanges.append(ch)
                ctx.touch(ch.coll, ch.id)
                out.append(ch)
            }
        }
        if !out.isEmpty { notifyLocalWrite() }
        return out
    }

    /// Arm the sync debounce after a local write made outside `write()`, in the host's own transaction (spec 9.1).
    /// Does nothing when the engine is stopped; marks a running cycle for another pass.
    public func notifyLocalWrite() {
        if isStopped || swapping || halted { return }
        if cur != nil { dirty = true } else { schedule(debounceMs) }
    }

    /// Start syncing: runs a cycle now, then polls.
    public func start() { kick() }

    /// Sync now. Re-arms transports that stopped after failures or an error: all of them, or just `transport` (the app
    /// calls this with "lan" when it sees the LAN host again, spec 9.7).
    public func kick(transport: String? = nil) {
        if halted { return }
        let targets = runs.filter { transport == nil || $0.id == transport }
        for t in targets where t.stopped {
            t.stopped = false
            t.failures = 0
        }
        runCycle(targets.map { $0.id })
    }

    public func retry(transport: String? = nil) { kick(transport: transport) }

    /// Returns when no cycle is running.
    public func whenIdle() async {
        while let c = cur { await c.value }
    }

    public func stop() {
        for t in runs { t.stopped = true }
        clearTimer()
        for t in runs { emit(.status(transport: t.id, .stopped(failures: nil))) }
    }

    public func setVisible(_ v: Bool) {
        let was = visible
        visible = v
        if !v { clearTimer() } else if !was && !isStopped && cur == nil { kick() }
    }

    /// Key rotation, initiating device (spec 3.2): the retiring entries and the reset are committed first, then
    /// `persistKeys` stores K2, then the engine switches to the new key and transports, runs `registerLocal` (a LAN host
    /// this device runs) and syncs. The old mailbox is deleted per transport once the new one holds the snapshot.
    /// Pass `persistKeys` so that K2 is stored after the retiring entries are committed (crash-safe order); a throw from
    /// it halts the engine (`.rotationUnknown`) because K2 may be stored.
    public func rotate(to newKeys: Keys, transports: [Transport], persistKeys: (() async throws -> Void)? = nil,
                       registerLocal: (() async throws -> Void)? = nil) async throws {
        try await swapKeys(newKeys, transports, retire: true, persistKeys, registerLocal)
    }

    /// Re-pair a kept device (spec 3.2): switch to the new key and transports, reset and sync, keeping records and
    /// unpushed edits. It never deletes the old mailbox and never registers it again.
    public func repairInPlace(keys newKeys: Keys, transports: [Transport], persistKeys: (() async throws -> Void)? = nil,
                              registerLocal: (() async throws -> Void)? = nil) async throws {
        try await swapKeys(newKeys, transports, retire: false, persistKeys, registerLocal)
    }

    private func swapKeys(_ newKeys: Keys, _ transports: [Transport], retire: Bool, _ persistKeys: (() async throws -> Void)?,
                          _ registerLocal: (() async throws -> Void)?) async throws {
        if halted { throw DevsyncError("rotation outcome unknown: restart the app") }
        var seen = Set<String>()
        for t in transports {
            if !validTransportId(t.id) { throw DevsyncError("bad transport id: \(t.id)") }
            if !seen.insert(t.id).inserted { throw DevsyncError("duplicate transport id: \(t.id)") }
        }
        var old: [RetiringMailbox] = []
        if retire {
            guard let k = keys else { throw DevsyncError("rotate needs the current keys") }
            if newKeys.mailboxId == k.mailboxId { throw DevsyncError("rotate needs a new key (same mailbox)") }
            old = runs.map { RetiringMailbox(transport: $0.id, mailboxId: k.mailboxId, authKey: k.authKey, endpoint: $0.transport.endpoint) }
        }
        let newRuns = transports.map { Run(id: $0.id, transport: $0) }
        swapping = true
        clearTimer()
        do {
            await whenIdle()
            // Crash-safe order (spec 3.2 step 1): the retiring entries and the reset are committed first, K2 is persisted
            // second. A crash between them with K1 still persisted leaves an entry that names the mailbox in use, which
            // `retire` drops at startup (nothing is deleted). With K2 persisted, the entry is finished at startup.
            let entries = old
            try await tx(.meta) { q, _ in
                q.retiring += entries
                reset(&q)
                for r in newRuns where q.transports[r.id] == nil { q.transports[r.id] = TransportState(cursor: nil, repush: true) }
            }
            do {
                try await persistKeys?()
            } catch {
                // Fail closed: either key may be the stored one. Touch neither mailbox until a restart loads it. The
                // retiring entries stay: `retire` skips an entry whose mailbox is the one in use.
                halted = true
                stop()
                emit(.rotationUnknown)
                throw error
            }
            keys = newKeys
            runs = newRuns
            try await registerLocal?()
        } catch {
            swapping = false
            throw error
        }
        swapping = false
        kick()
    }

    // MARK: scheduling

    private func emit(_ e: EngineEvent) { onEvent(e) }

    private func clearTimer() {
        timer?.cancel()
        timer = nil
    }

    /// Run a cycle after `ms`: for the transports in `ids`, or (omitted) every one that is healthy or due.
    private func schedule(_ ms: Int, _ ids: [String]? = nil) {
        clearTimer()
        timer = Task { [weak self] in
            if ms > 0 { try? await Task.sleep(nanoseconds: UInt64(ms) * 1_000_000) }
            if Task.isCancelled { return }
            await self?.timerFired(ids)
        }
    }

    private func timerFired(_ ids: [String]?) {
        timer = nil
        runCycle(ids)
    }

    /// After a cycle: arm one timer for the transport(s) due soonest (poll or backoff).
    private func armNext() {
        let wall = nowFn()
        var best = Int.max
        var due: [(String, Int)] = []
        for t in runs where !t.stopped && t.nextAt != Int.max {
            let d = max(0, t.nextAt - wall)
            due.append((t.id, d))
            best = min(best, d)
        }
        if best == Int.max { return }
        schedule(best, due.filter { $0.1 == best }.map { $0.0 })
    }

    private func runCycle(_ only: [String]?) {
        if swapping || halted { return }
        if cur != nil {
            dirty = true
            return
        }
        clearTimer()
        cur = Task { [self] in await self.cycle(only) }
    }

    private func cycle(_ only: [String]?) async {
        dirty = false
        let wall = nowFn()
        let targets = runs.filter { r in !r.stopped && (only.map { $0.contains(r.id) } ?? (r.failures == 0 || wall >= r.nextAt)) }.map { $0.id }
        for id in targets { emit(.status(transport: id, .syncing)) }
        await withTaskGroup(of: Void.self) { g in
            for id in targets { g.addTask { await self.syncOne(id) } }
        }
        cur = nil
        if dirty { schedule(debounceMs) } else { armNext() }
    }

    private func run(_ id: String) -> Run? { runs.first { $0.id == id } }

    /// One transport's cycle. Its failure is its own: it never reaches another transport's cycle.
    private func syncOne(_ id: String) async {
        guard let t = run(id) else { return }
        t.heard = false
        t.clean = false
        do {
            try await cycleBody(t)
            t.clean = true
            t.failures = 0
            t.nextAt = visible ? nowFn() + pollMs : Int.max
            // a full relay is tried again after its own backoff, which starts shorter than the poll
            if visible, let f = t.full, f.until > nowFn() { t.nextAt = min(t.nextAt, f.until) }
            emit(.status(transport: t.id, .idle))
        } catch {
            onFailure(t, error)
        }
    }

    private func onFailure(_ t: Run, _ e: Error) {
        if let f = e as? Fatal {
            t.stopped = true
            for ev in f.events { emit(ev) }
            emit(.status(transport: t.id, .stopped(failures: nil)))
            return
        }
        // network errors, 5xx, 429 and local faults (a failed commit) are retried with backoff
        t.failures += 1
        // a LAN host or a home server is expected to be away at times (spec 9.7, 12.10)
        let patient = t.transport.isLAN || t.transport.mayBeAway
        if !patient && t.failures >= maxFailures {
            t.stopped = true
            emit(.status(transport: t.id, .stopped(failures: t.failures)))
            return
        }
        var delay = min(backoffStart << min(t.failures - 1, 30), patient ? backoffMaxLAN : backoffMax)
        if let r = e as? Retryable, let ra = r.retryAfter { delay = max(delay, min(max(ra, 0), maxRetryAfterSeconds) * 1000) }
        t.nextAt = nowFn() + delay
        emit(.status(transport: t.id, .backoff(failures: t.failures, delayMs: delay)))
    }

    /// Classify a non-success response (section 9.2).
    private func failure(_ t: Run, _ r: Resp) -> Error {
        let err = r.error ?? "unknown"
        if r.status == 404 && err == "no_mailbox" { return Fatal(events: [.mailboxGone(transport: t.id)]) }
        if r.status == 507 { return Fatal(events: [.error(transport: t.id, status: 507, error: r.error ?? "quota")]) }
        if r.status == 429 || r.status >= 500 { return Retryable(retryAfter: r.retryAfter) }
        return Fatal(events: [.error(transport: t.id, status: r.status, error: err)])
    }

    // MARK: transactions

    private func txAcquire() async {
        if txBusy {
            await withCheckedContinuation { txWaiters.append($0) }
        } else {
            txBusy = true
        }
    }

    private func txRelease() {
        if txWaiters.isEmpty { txBusy = false } else { txWaiters.removeFirst().resume() }
    }

    /// Run `body` as one store commit on a copy of the persisted value. The copy replaces the live value only after the
    /// store has committed it, so a failure of any kind leaves memory and store as they were. Events and `.applied` are
    /// emitted only after the commit.
    @discardableResult
    private func tx<T>(_ source: Delta.Source, _ body: (inout Persisted, TxCtx) throws -> T) async throws -> T {
        await txAcquire()
        defer { txRelease() }
        let ctx = TxCtx()
        var q = p
        let r = try body(&q, ctx)
        try await store.commit(q, delta: Delta(source: source, records: ctx.order))
        p = q
        for e in ctx.events { emit(e) }
        if !ctx.order.isEmpty { emit(.applied(records: ctx.order, source: source)) }
        return r
    }

    /// Bring the persisted value in line with the configured transports (spec 9.7). Adds state for a transport id new to
    /// this store (full re-push when the store already holds history), marks a transport that is not configured for
    /// re-push (it misses writes meanwhile) and drops it from every envelope's `pending`.
    private static func reconcile(_ p: inout Persisted, ids: [String]) {
        let hasHistory = p.dseq > 0 || !p.outboxEnvelopes.isEmpty || p.state.colls.values.contains { !$0.isEmpty }
        for id in ids where p.transports[id] == nil { p.transports[id] = TransportState(cursor: nil, repush: hasHistory) }
        for id in p.transports.keys where !ids.contains(id) && p.transports[id]?.repush == false { p.transports[id]?.repush = true }
        p.outboxEnvelopes = p.outboxEnvelopes.compactMap { e in
            var e = e
            e.pending = e.pending.filter { ids.contains($0) }
            return e.pending.isEmpty ? nil : e
        }
    }

    // MARK: cycle

    private func cycleBody(_ t: Run) async throws {
        guard let k = keys else { return }
        let untilSynced = try await readInfo(t)
        // A LAN transport (8.12) is registered locally by its host: never POST the authKey to it.
        if !t.registered && !t.transport.isLAN {
            // until-synced: only before the first page. A mailbox that vanished later must not be recreated (spec 12.5).
            if !untilSynced || p.transports[t.id]?.cursor == nil {
                let r = try await t.transport.register()
                if r.status != 200 && r.status != 201 { throw failure(t, r) }
            }
            t.registered = true
        }
        if untilSynced {
            if !t.joined { try await join(t, resend: needsAll(t)) }
            try await retire(t, k)  // no snapshot and no second device to wait for (spec 12.5)
        }
        var alone: Bool { untilSynced && t.peers < 2 }
        if !alone { try await push(t, k) }
        var last = try await pullPages(t, k)
        if untilSynced && p.transports[t.id]?.unasked == true && !alone { try await join(t, resend: true) }
        if p.transports[t.id]?.repush == true && !alone {
            let changes = stateToChanges(p.state)
            try await tx(.meta) { q, ctx in
                let held = try self.packInto(&q, ctx, changes, targets: [t.id], k)
                let queued = Set(q.outboxChanges.map { canonicalJson($0.json) })
                q.outboxChanges += held.filter { !queued.contains(canonicalJson($0.json)) }
                var s = q.transports[t.id] ?? TransportState()
                s.repush = false
                for i in s.requests.indices { s.requests[i].packed = true }
                q.transports[t.id] = s
            }
            if !untilSynced { try await push(t, k) }
        }
        if untilSynced {
            // what the pull produced (conflict copies, a re-send, a peer that just joined) goes now, and is confirmed now
            if !alone, try await push(t, k) > 0 { last = try await pullPages(t, k) }
            try await serve(t)
        } else {
            let snapshot = try await refreshSnapshot(t, k, last, retried: false)
            if snapshot && p.transports[t.id]?.repush != true && pending(for: t.id) == 0 { try await retire(t, k) }
        }
    }

    // MARK: hosted relay (section 12)

    /// GET /v1/info, once per run (spec 12.1). A server that does not say is `retain`.
    private func readInfo(_ t: Run) async throws -> Bool {
        if let u = t.untilSynced { return u }
        guard let r = try await t.transport.info() else { t.untilSynced = false; return false }
        if r.status == 403 { throw failure(t, r) }
        guard r.status == 200, let body = r.body, body.objectValue != nil else { throw Retryable(retryAfter: r.retryAfter) }
        var u = false
        if let d = body["delivery"] {
            guard d.stringValue == "retain" || d.stringValue == "until-synced" else { throw Retryable() }
            u = d.stringValue == "until-synced"
        }
        t.untilSynced = u
        return u
    }

    private func join(_ t: Run, resend: Bool) async throws {
        let r = try await t.transport.joinDevice(p.device, resend: resend)
        if r.status != 200 && r.status != 201 { throw failure(t, r) }
        t.joined = true
        t.peers = r.body?["devices"]?.safeInt ?? 0
        // the relay ignores `resend` from a lone device (spec 12.3): remember that the request is still to be made
        let lone = t.peers < 2
        if resend && (p.transports[t.id]?.unasked == true) != lone {
            try await tx(.meta) { q, _ in q.transports[t.id, default: TransportState()].unasked = lone }
        }
    }

    /// A device that has pulled nothing, or whose earlier request nobody heard, asks for the whole library.
    private func needsAll(_ t: Run) -> Bool {
        p.transports[t.id]?.cursor == nil || p.transports[t.id]?.unasked == true
    }

    /// Run a request that names this device; dropped from the list meanwhile, it joins again and retries once.
    private func asMember(_ t: Run, _ fn: () async throws -> Resp) async throws -> Resp {
        var r = try await fn()
        if t.untilSynced == true && r.status == 409 && r.error == "not_joined" {
            try await join(t, resend: needsAll(t))
            r = try await fn()
        }
        return r
    }

    /// Tell the relay which re-send requests are answered: once the re-push is packed and nothing is left to send.
    private func serve(_ t: Run) async throws {
        if p.transports[t.id]?.repush == true || pending(for: t.id) > 0 { return }
        for q in (p.transports[t.id]?.requests ?? []).filter({ $0.packed }) {
            let device = p.device
            let r = try await asMember(t) { try await t.transport.served(device, for: q.device, id: q.id) }
            if r.status != 200 { throw failure(t, r) }
            try await tx(.meta) { s, _ in s.transports[t.id]?.requests.removeAll { $0.device == q.device && $0.id == q.id } }
        }
    }

    // MARK: push

    private func nextEnv(_ t: Run) -> PendingEnvelope? { p.outboxEnvelopes.first { $0.pending.contains(t.id) } }

    /// Returns the number of envelopes this transport accepted.
    @discardableResult
    private func push(_ t: Run, _ k: Keys) async throws -> Int {
        let untilSynced = t.untilSynced == true
        var sent = 0
        while true {
            if let f = t.full, nowFn() < f.until { return sent }
            var env = nextEnv(t)
            if env == nil {
                try await pack(k)
                env = nextEnv(t)
            }
            guard let e = env else { return sent }
            let device = p.device
            let r = try await asMember(t) { try await t.transport.putEnvelope(device: device, dseq: e.dseq, body: e.body) }
            if r.status == 200 || r.status == 201 {
                sent += 1
                t.full = nil
                try await tx(.meta) { q, _ in
                    // replaced meanwhile by a slot_taken re-encryption: this transport gets the new one too
                    guard let i = q.outboxEnvelopes.firstIndex(where: { $0.dseq == e.dseq }) else { return }
                    q.outboxEnvelopes[i].pending.remove(t.id)
                    if q.outboxEnvelopes[i].pending.isEmpty { q.outboxEnvelopes.remove(at: i) }
                }
            } else if r.status == 409 && r.error == "slot_taken" {
                try await redseq(e.dseq, k)
            } else if untilSynced && r.status == 409 && r.error == "no_peer" {
                t.peers = 1  // not a failure: the envelope waits for a second device
                return sent
            } else if untilSynced && r.status == 507 {
                // a full relay pauses uploads and nothing else (spec 12.7); said once, when it starts
                if t.full == nil { emit(.error(transport: t.id, status: 507, error: r.error ?? "quota")) }
                let delay = t.full.map { min($0.delay * 2, backoffMaxLAN) } ?? backoffStart
                t.full = (delay, nowFn() + delay)
                return sent
            } else {
                throw failure(t, r)
            }
        }
    }

    /// Pack pending changes into envelopes pending for every transport, allocate dseqs, encrypt and store the exact bytes: one commit.
    private func pack(_ k: Keys) async throws {
        let ids = runs.map { $0.id }
        try await tx(.meta) { q, ctx in
            let pending = q.outboxChanges
            if pending.isEmpty { return }
            q.outboxChanges = try self.packInto(&q, ctx, pending, targets: ids, k)
        }
    }

    /// Encrypt `pending` into envelopes pending for `targets`. Returns the changes too large for one envelope. Runs inside a tx.
    private func packInto(_ q: inout Persisted, _ ctx: TxCtx, _ pending: [Change], targets: [String], _ k: Keys) throws -> [Change] {
        var held: [Change] = []
        var batches: [[Change]] = []
        var batch: [Change] = []
        var size = 0
        let base = "{\"v\":1,\"changes\":[]}".utf8.count
        let device = q.device
        let dseq0 = q.dseq
        func fits(_ bytes: Int) -> Bool { envelopeSize(device: device, dseq: dseq0 + batches.count + 1, plainBytes: bytes) <= envelopeMaxBytes }
        for ch in pending {
            let cb = canonicalJson(ch.json).utf8.count
            if !fits(base + cb) {
                let wk = "\(ch.coll)|\(ch.id)|" + changeHlcs(ch).joined(separator: ",")
                if warned.insert(wk).inserted { ctx.event(.tooLarge(coll: ch.coll.value, id: ch.id.value)) }
                held.append(ch)
                continue
            }
            if !batch.isEmpty && !fits(size + cb + 1) {
                batches.append(batch)
                batch = []
            }
            size = batch.isEmpty ? base + cb : size + cb + 1
            batch.append(ch)
        }
        if !batch.isEmpty { batches.append(batch) }
        for b in batches {
            let dseq = q.dseq + 1
            let plain = canonicalJson(.object(["v": .number(1), "changes": .array(b.map { $0.json })]))
            let body = try encryptEnvelope(mailboxId: k.mailboxId, encKey: k.encKey, device: q.device, dseq: dseq, plaintext: plain)
            q.dseq = dseq
            q.outboxEnvelopes.append(PendingEnvelope(dseq: dseq, body: body, pending: Set(targets)))
        }
        return held
    }

    /// 409 slot_taken: re-encrypt the same batch under the next dseq. The new entry replaces the old one for every
    /// transport that has not acknowledged it; one that already holds the old dseq keeps it (spec 9.7).
    private func redseq(_ oldDseq: Int, _ k: Keys) async throws {
        try await tx(.meta) { q, _ in
            guard let i = q.outboxEnvelopes.firstIndex(where: { $0.dseq == oldDseq }) else { return }
            let old = q.outboxEnvelopes[i]
            let plain = try decryptEnvelope(mailboxId: k.mailboxId, encKey: k.encKey, envelope: old.body)
            let dseq = max(q.dseq, oldDseq) + 1
            let body = try encryptEnvelope(mailboxId: k.mailboxId, encKey: k.encKey, device: q.device, dseq: dseq, plaintext: plain)
            q.dseq = dseq
            q.outboxEnvelopes[i] = PendingEnvelope(dseq: dseq, body: body, pending: old.pending)
        }
    }

    // MARK: pull

    private func pullPages(_ t: Run, _ k: Keys) async throws -> Page? {
        var gaps = 0
        while true {
            let after = p.transports[t.id]?.cursor
            let untilSynced = t.untilSynced == true
            let device = untilSynced ? p.device : nil
            let r = try await asMember(t) { try await t.transport.getPage(after: after, limit: pageLimit, device: device) }
            if r.status != 200 { throw failure(t, r) }
            guard let page = Page(r.body) else { throw Retryable() }
            if let n = page.now {
                let off = n - nowFn()
                if abs(off) > 300_000 { emit(.clock(offsetMs: off)) }
            }
            if page.gap {
                gaps += 1
                if gaps > 2 { throw Retryable() }
                if untilSynced { try await skipGap(t, page, after: after) } else { try await catchUp(t, k, page) }
                continue
            }
            try await applyPage(t, k, page, after: after)
            heard(t, page)
            // until-synced: asking for what follows a page is what confirms it, so ask even when there is no more
            if !page.more && !(untilSynced && !page.envelopes.isEmpty) { return page }
            if page.cursor == after { throw Retryable() }
        }
    }

    /// What a page says about the relay: who else is there, and whether this device still waits for the library.
    private func heard(_ t: Run, _ page: Page) {
        guard t.untilSynced == true, let list = DeviceStatus.list(page.raw["devices"]) else { return }
        let catching = page.raw["catchingUp"]?.boolValue == true
        let changed = list.map { "\($0.device):\($0.pending)" } != t.devices.map { "\($0.device):\($0.pending)" } || catching != t.catchingUp
        t.devices = list
        t.catchingUp = catching
        t.peers = list.count
        t.heard = true
        if changed { emit(.devices(transport: t.id, devices: list, catchingUp: catching)) }
    }

    /// until-synced gap (spec 12.5): the relay holds no copy to fetch. Ask the other devices to send theirs, then pull on
    /// from the oldest envelope. Records and unsent changes stay. The request comes first, so a crash repeats it.
    private func skipGap(_ t: Run, _ page: Page, after: String?) async throws {
        guard let oldest = page.raw["oldest"]?.stringValue, isCursor(oldest), oldest != after else { throw Retryable() }
        if after != nil { try await join(t, resend: true) }
        try await tx(.meta) { q, _ in
            if q.transports[t.id]?.cursor != after { throw Retryable() }
            q.transports[t.id, default: TransportState()].cursor = oldest
        }
    }

    /// Re-send requests assigned to this device: each needs a re-push packed after it was first seen. Runs inside a tx.
    private func takeRequests(_ s: inout TransportState, _ resend: JSON?) {
        for q in resend?.arrayValue ?? [] {
            guard let device = q["for"]?.stringValue, isDeviceId(device), let id = q["id"]?.safeInt,
                  !s.requests.contains(where: { $0.device == device && $0.id == id }) else { continue }
            s.requests.append(ResendRequest(device: device, id: id))
            s.repush = true
        }
    }

    /// Merge a page and commit its cursor in the same transaction: a failed commit loses and duplicates nothing.
    private func applyPage(_ t: Run, _ k: Keys, _ page: Page, after: String?) async throws {
        try await tx(.remote(transport: t.id)) { q, ctx in
            if q.transports[t.id]?.cursor != after { throw Retryable() }
            var hlcs: [String] = []
            for env in page.envelopes {
                let parsed: JSON
                do {
                    let plain = try decryptEnvelope(mailboxId: k.mailboxId, encKey: k.encKey, envelope: env)
                    parsed = try JSON.parse(plain)
                    guard parsed.objectValue != nil, parsed["v"]?.safeInt == 1, parsed["changes"]?.arrayValue != nil else { throw DevsyncError("bad batch") }
                } catch {
                    ctx.event(.undecryptable(device: env["device"]?.stringValue, dseq: env["dseq"]?.safeInt, snapshot: false))
                    continue
                }
                for raw in parsed["changes"]!.arrayValue! {
                    guard let ch = mergeChange(&q.state, raw: raw, schema: self.schema) else {
                        ctx.event(.badChange(coll: raw["coll"]?.stringValue, id: raw["id"]?.stringValue))
                        continue
                    }
                    hlcs += changeHlcs(ch)
                    ctx.touch(ch.coll, ch.id)
                }
            }
            self.finishMerge(&q, hlcs, ctx)
            q.transports[t.id, default: TransportState()].cursor = page.cursor
            if t.untilSynced == true { self.takeRequests(&q.transports[t.id, default: TransportState()], page.raw["resend"]) }
        }
    }

    /// Receive-clock rule, detectForks and outbox queueing for a merged batch. Runs inside a tx. Each conflict copy
    /// it adds is reported as a changed record, so the commit delta covers it (spec 9.6).
    private func finishMerge(_ q: inout Persisted, _ hlcs: [String], _ ctx: TxCtx) {
        let rc = receive(q.hlc, wall: nowFn(), batch: hlcs)
        q.hlc = rc.clock
        if let s = rc.skew { ctx.event(.skew(device: s.device, aheadMs: s.aheadMs)) }
        for c in detectForks(q.state, schema: schema, only: ctx.order.map { ($0.coll, $0.id) }) {
            mergeChange(&q.state, c, schema: schema)
            q.outboxChanges.append(c)
            ctx.touch(c.coll, c.id)
        }
    }

    /// Section 9.4: the transport no longer has our cursor.
    private func catchUp(_ t: Run, _ k: Keys, _ gapPage: Page) async throws {
        let r = try await t.transport.getSnapshot()
        var before: [EngineEvent] = []
        var done = false
        if r.status == 200 {
            var snap: (cursor: String, json: JSON)?
            do {
                guard let body = r.body else { throw DevsyncError("no body") }
                let d = try decryptSnapshot(mailboxId: k.mailboxId, encKey: k.encKey, body: body)
                let json = try JSON.parse(d.plaintext)
                guard json.objectValue != nil, json["v"]?.safeInt == 1, json["colls"]?.objectValue != nil else { throw DevsyncError("bad snapshot") }
                snap = (d.cursor, json)
            } catch {
                before.append(.undecryptable(device: nil, dseq: nil, snapshot: true))
            }
            if let s = snap {
                try await tx(.remote(transport: t.id)) { q, ctx in
                    var hlcs: [String] = []
                    for ch in stateToChanges(reviveState(s.json)) {
                        mergeChange(&q.state, ch, schema: self.schema)
                        hlcs += changeHlcs(ch)
                        ctx.touch(ch.coll, ch.id)
                    }
                    self.finishMerge(&q, hlcs, ctx)
                    q.transports[t.id, default: TransportState()].cursor = s.cursor
                }
                done = true
            }
        } else if !(r.status == 404 && r.error == "no_snapshot") {
            throw failure(t, r)
        }
        if !done {
            guard let oldest = gapPage.raw["oldest"]?.stringValue, isCursor(oldest) else { throw Retryable() }
            try await tx(.meta) { q, _ in
                q.transports[t.id, default: TransportState()].cursor = oldest
                q.transports[t.id, default: TransportState()].repush = true
            }
        }
        for e in before { emit(e) }
    }

    // MARK: snapshot refresh (section 9.3)

    /// Returns true when this transport's mailbox holds a snapshot (already, or just put).
    private func refreshSnapshot(_ t: Run, _ k: Keys, _ last: Page?, retried: Bool) async throws -> Bool {
        guard let last = last, let cursor = p.transports[t.id]?.cursor, nowFn() >= t.snapshotBlockedUntil else { return false }
        let now = last.now ?? nowFn()
        let snapAt = last.raw["snapshotAt"]
        var needs = snapAt == nil || snapAt == .null
        if let at = snapAt?.safeInt, now - at >= snapshotAgeMs { needs = true }
        if let s = last.raw["sinceSnapshot"]?.numberValue, s > Double(snapshotSince) { needs = true }
        if !needs { return true }
        let body = try encryptSnapshot(mailboxId: k.mailboxId, encKey: k.encKey, cursor: cursor, plaintext: canonicalState(p.state))
        let r = try await t.transport.putSnapshot(body)
        if r.status == 200 { return true }
        let err = r.error
        if r.status == 409 && err == "snapshot_older" { return true }
        if r.status == 409 && err == "stale_snapshot" {
            if retried { return false }
            return try await refreshSnapshot(t, k, try await pullPages(t, k), retried: true)
        }
        if r.status == 400 || r.status == 409 || r.status == 413 {
            // a snapshot problem must not stop data sync: report it and try again in an hour
            t.snapshotBlockedUntil = nowFn() + 3_600_000
            emit(.error(transport: t.id, status: r.status, error: err ?? "snapshot"))
            return false
        }
        throw failure(t, r)
    }

    // MARK: retiring mailboxes (spec 3.2 step 4)

    /// The new mailbox on this transport holds the full push and the snapshot: DELETE the old mailbox. 200 or 404
    /// no_mailbox drops the entry. 401 means it still exists and the key was refused; it is reported and kept, like
    /// any other answer that proves nothing. A failed delete never fails the sync cycle.
    private func retire(_ t: Run, _ k: Keys) async throws {
        let mine = p.retiring.filter { $0.transport == t.id }
        if mine.isEmpty { return }
        var done: [RetiringMailbox] = []
        for r in mine {
            if r.mailboxId == k.mailboxId {
                done.append(r)  // never delete the mailbox in use
                continue
            }
            // never send an old authKey anywhere but the endpoint the entry was made for; a missing endpoint never matches
            guard let want = r.endpoint, !want.isEmpty, let have = t.transport.endpoint, !have.isEmpty, want == have else {
                if warned.insert("retire-endpoint|\(t.id)|\(r.mailboxId)").inserted { emit(.error(transport: t.id, status: 0, error: "retire_endpoint")) }
                continue
            }
            let resp: Resp?
            do { resp = try await t.transport.deleteOldMailbox(mailboxId: r.mailboxId, authKey: r.authKey) } catch { continue }
            guard let resp = resp else { continue }
            // Only 200, or 404 no_mailbox (the server says that mailbox is not there), prove the old mailbox is gone.
            if resp.status == 200 || (resp.status == 404 && resp.error == "no_mailbox") {
                done.append(r)
            } else if resp.status != 429 && resp.status < 500 {
                let err = resp.status == 401 ? "retire_auth" : (resp.error ?? "retire")
                if warned.insert("retire|\(t.id)|\(r.mailboxId)|\(resp.status)").inserted {
                    emit(.error(transport: t.id, status: resp.status, error: err))
                }
            }
        }
        if done.isEmpty { return }
        try await tx(.meta) { q, _ in q.retiring.removeAll { r in done.contains { $0.transport == r.transport && $0.mailboxId == r.mailboxId } } }
    }
}

/// Serialised size of an envelope for a plaintext of `plainBytes` bytes, without encrypting.
func envelopeSize(device: String, dseq: Int, plainBytes: Int) -> Int {
    let n = plainBytes + 16
    let ctChars = (n / 3) * 4 + (n % 3 == 0 ? 0 : (n % 3) + 1)
    return "{\"v\":1,\"device\":\"\(device)\",\"dseq\":\(dseq),\"iv\":\"\",\"ct\":\"\"}".utf8.count + 16 + ctChars
}
