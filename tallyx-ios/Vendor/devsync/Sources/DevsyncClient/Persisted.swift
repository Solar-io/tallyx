// The engine's persisted value (spec 9.7, version 2), the commit delta (9.6), the store port and the pure write path (9.1, 3.2).
// Port of the Persisted/Delta/Store parts of ts/src/engine.ts.
import DevsyncCore
import Foundation

/// Per-transport sync position (spec 9.7).
public struct TransportState: Codable, Equatable {
    /// The transport's cursor, stored verbatim and never parsed.
    public var cursor: String?
    /// The transport lost history that no snapshot covers (or is new to this store): push the whole state again.
    public var repush: Bool
    /// until-synced (spec 12.5): the request for the whole library was made while no other device was listed.
    public var unasked: Bool
    /// until-synced: re-send requests assigned to this device and not yet reported served.
    public var requests: [ResendRequest]
    public init(cursor: String? = nil, repush: Bool = false, unasked: Bool = false, requests: [ResendRequest] = []) {
        self.cursor = cursor; self.repush = repush; self.unasked = unasked; self.requests = requests
    }

    /// The stored form, shared by every store so none of the fields is dropped.
    public var json: JSON {
        var o: [Key: JSON] = ["cursor": cursor.map { .string($0) } ?? .null, "repush": .bool(repush)]
        if unasked { o["unasked"] = .bool(true) }
        if !requests.isEmpty {
            o["requests"] = .array(requests.map { .object(["for": .string($0.device), "id": .number(Double($0.id)), "packed": .bool($0.packed)]) })
        }
        return .object(o)
    }
    public init(json t: JSON) {
        self.init(cursor: t["cursor"]?.stringValue, repush: t["repush"]?.boolValue == true, unasked: t["unasked"]?.boolValue == true,
                  requests: (t["requests"]?.arrayValue ?? []).compactMap { r in
                      guard let d = r["for"]?.stringValue, let id = r["id"]?.safeInt else { return nil }
                      return ResendRequest(device: d, id: id, packed: r["packed"]?.boolValue == true)
                  })
    }
}

/// "Send your library again" (spec 12.5): for which device, and whether the re-push has been packed.
public struct ResendRequest: Codable, Equatable {
    public var device: String
    public var id: Int
    public var packed: Bool
    public init(device: String, id: Int, packed: Bool = false) { self.device = device; self.id = id; self.packed = packed }
}

/// An envelope's exact bytes and the transports that have not acknowledged it yet (spec 9.7).
public struct PendingEnvelope: Codable, Equatable {
    public var dseq: Int
    public var body: String
    public var pending: Set<String>
    public init(dseq: Int, body: String, pending: Set<String>) { self.dseq = dseq; self.body = body; self.pending = pending }
}

/// An old mailbox that a rotation still has to delete (spec 3.2). The authKey cannot decrypt anything.
public struct RetiringMailbox: Codable, Equatable {
    public var transport: String
    public var mailboxId: String
    public var authKey: String
    /// The transport's normalised base URL when the entry was made. The engine deletes only through a transport with the
    /// same endpoint, so an old authKey never goes to another host or another relay path. Missing or empty never matches.
    public var endpoint: String?
    public init(transport: String, mailboxId: String, authKey: String, endpoint: String? = nil) {
        self.transport = transport; self.mailboxId = mailboxId; self.authKey = authKey; self.endpoint = endpoint
    }
}

public struct Persisted: Equatable {
    public var device: String
    public var state: State
    /// Last issued HLC. Persisted in the same commit as the change that used it.
    public var hlc: Clock
    /// Last allocated envelope number for this device.
    public var dseq: Int
    /// The largest own vv entry this device has issued for a fork write (spec 5.3). Persisted in the same commit.
    public var vvSelf: Int
    /// Local changes not yet packed into an envelope.
    public var outboxChanges: [Change]
    public var outboxEnvelopes: [PendingEnvelope]
    public var transports: [String: TransportState]
    public var retiring: [RetiringMailbox]

    public init(device: String, state: State = State(), hlc: Clock = Clock(l: 0, c: 0), dseq: Int = 0, vvSelf: Int = 0,
                outboxChanges: [Change] = [], outboxEnvelopes: [PendingEnvelope] = [],
                transports: [String: TransportState] = [:], retiring: [RetiringMailbox] = []) {
        self.device = device; self.state = state; self.hlc = hlc; self.dseq = dseq; self.vvSelf = vvSelf
        self.outboxChanges = outboxChanges; self.outboxEnvelopes = outboxEnvelopes
        self.transports = transports; self.retiring = retiring
    }

    // MARK: JSON (same shape as the TS Persisted v2)

    public var json: JSON {
        var ts: [Key: JSON] = [:]
        for (id, t) in transports {
            ts[Key(id)] = t.json
        }
        let envs: [JSON] = outboxEnvelopes.map {
            .object(["dseq": .number(Double($0.dseq)), "body": .string($0.body), "pending": .array($0.pending.sorted().map { .string($0) })])
        }
        return .object([
            "v": .number(2), "device": .string(device), "state": state.json,
            "hlc": .object(["l": .number(Double(hlc.l)), "c": .number(Double(hlc.c))]),
            "dseq": .number(Double(dseq)), "vvSelf": .number(Double(vvSelf)),
            "outbox": .object(["changes": .array(outboxChanges.map { $0.json }), "envelopes": .array(envs)]),
            "transports": .object(ts),
            "retiring": .array(retiring.map { .object(["transport": .string($0.transport), "mailboxId": .string($0.mailboxId), "authKey": .string($0.authKey)].merging($0.endpoint.map { ["endpoint": JSON.string($0)] } ?? [:]) { a, _ in a }) }),
        ])
    }

    static func target(of op: Op) -> (Key, Key) {
        switch op {
        case .create(let c, let i, _), .edit(let c, let i, _), .delete(let c, let i), .restore(let c, let i): return (c, i)
        }
    }

    public init(json: JSON) throws { self = try Persisted.migrate(json) }

    /// Read a version 1 or version 2 value. Version 1 (one relay) becomes `transports.relay`, and its envelopes are
    /// pending for `relay` (spec 9.7). A value without `vvSelf` (a store written before it existed) gets `forkCounterSeed`,
    /// never a value taken from its heads (spec 5.3, 11.15).
    public static func migrate(_ json: JSON) throws -> Persisted {
        let bad = DevsyncError("bad persisted value")
        guard json.objectValue != nil, let v = json["v"]?.safeInt, v == 1 || v == 2,
              let device = json["device"]?.stringValue, isDeviceId(device),
              let hl = json["hlc"], let l = hl["l"]?.safeInt, let c = hl["c"]?.safeInt,
              let dseq = json["dseq"]?.safeInt, let ob = json["outbox"], ob.objectValue != nil,
              let chs = ob["changes"]?.arrayValue, let envs = ob["envelopes"]?.arrayValue else { throw bad }
        var p = Persisted(device: device, state: reviveState(json["state"] ?? .null), hlc: Clock(l: l, c: c), dseq: dseq,
                          vvSelf: json["vvSelf"]?.safeInt ?? forkCounterSeed)
        for raw in chs {
            guard let ch = validateChange(raw) else { throw bad }
            p.outboxChanges.append(ch)
        }
        for e in envs {
            guard let d = e["dseq"]?.safeInt, let body = e["body"]?.stringValue else { throw bad }
            var pending: Set<String> = ["relay"]
            if v == 2 {
                guard let a = e["pending"]?.arrayValue else { throw bad }
                pending = Set(a.compactMap { $0.stringValue })
            }
            p.outboxEnvelopes.append(PendingEnvelope(dseq: d, body: body, pending: pending))
        }
        if v == 1 {
            p.transports = ["relay": TransportState(cursor: json["cursor"]?.stringValue, repush: json["repush"]?.boolValue == true)]
        } else {
            guard let ts = json["transports"]?.objectValue else { throw bad }
            for (id, t) in ts { p.transports[id.value] = TransportState(json: t) }
            for r in json["retiring"]?.arrayValue ?? [] {
                guard let t = r["transport"]?.stringValue, let m = r["mailboxId"]?.stringValue, let a = r["authKey"]?.stringValue else { throw bad }
                p.retiring.append(RetiringMailbox(transport: t, mailboxId: m, authKey: a, endpoint: r["endpoint"]?.stringValue))
            }
        }
        return p
    }
}

/// What a commit changed (spec 9.6). `records` lists every record whose canonical form changed.
public struct Delta: Equatable {
    public enum Source: Equatable { case local, remote(transport: String), meta }
    public var source: Source
    public var records: [(coll: Key, id: Key)]
    public init(source: Source, records: [(coll: Key, id: Key)] = []) { self.source = source; self.records = records }
    public static func == (a: Delta, b: Delta) -> Bool {
        a.source == b.source && recordsEqual(a.records, b.records)
    }
}

func recordsEqual(_ a: [(coll: Key, id: Key)], _ b: [(coll: Key, id: Key)]) -> Bool {
    a.count == b.count && zip(a, b).allSatisfy { $0.coll == $1.coll && $0.id == $1.id }
}

/// Persistence port.
public protocol DevsyncStore: AnyObject {
    func load() async throws -> Persisted?
    /// Atomic: after a throw, load() returns the previous value. Called on the engine's executor, one at a time.
    func commit(_ p: Persisted, delta: Delta) async throws
}

/// In-memory store. It serialises on commit, so a throw leaves the previous value intact.
public final class MemoryStore: DevsyncStore {
    public private(set) var data: String?
    public private(set) var commits = 0
    /// The delta of every commit, in order.
    public private(set) var deltas: [Delta] = []
    /// Test hook: runs before each commit; throw to simulate a failed transaction.
    public var beforeCommit: ((Persisted) throws -> Void)?
    public init() {}
    public func load() async throws -> Persisted? {
        guard let d = data else { return nil }
        return try Persisted.migrate(JSON.parse(d))
    }
    public func commit(_ p: Persisted, delta: Delta) async throws {
        try beforeCommit?(p)
        data = canonicalJson(p.json)
        commits += 1
        deltas.append(delta)
    }
    /// Test helper: replace the stored value, as if a previous process had committed it.
    public func seed(_ json: String?) { data = json }
}

// MARK: pure write path

/// Local writes (spec 9.1) as a plain function: for each op, tick once, build the change, merge it into `p.state`, set
/// `p.hlc` and append the change to the outbox. No I/O. `p.state` may be partial, but it must hold every record the ops
/// touch. Throws on a malformed change or an exhausted vv counter, and then `p` must be discarded.
@discardableResult
public func applyLocalWrite(_ p: inout Persisted, schema: Schema, ops: [Op], wall: Int) throws -> [Change] {
    var out: [Change] = []
    for op in ops {
        let clk = tick(p.hlc, wall: wall)
        let h = encodeHlc(l: clk.l, c: clk.c, device: p.device)
        let ch = try buildChange(state: p.state, schema: schema, device: p.device, h: h, op: op, vvSelf: p.vvSelf)
        guard validateChange(ch.json) != nil else { throw DevsyncError("invalid change") }
        mergeChange(&p.state, ch, schema: schema)
        p.hlc = clk
        if let vv = ch.vv, let own = vv[Key(p.device)] { p.vvSelf = own }
        p.outboxChanges.append(ch)
        out.append(ch)
        // spec 5.3: if a head covers this fork write, the edit is kept as a conflict copy, so it is never lost
        let (coll, id) = Persisted.target(of: op)
        if let copy = supersededCopy(p.state, schema: schema, coll: coll, id: id, change: ch, h: h) {
            mergeChange(&p.state, copy, schema: schema)
            p.outboxChanges.append(copy)
            out.append(copy)
        }
    }
    return out
}

/// Key rotation reset (spec 3.2), pure: every transport starts again from no cursor with a full re-push, dseq restarts
/// at 0 and the outbox is emptied (every pending change is already merged into the state, and re-push sends the
/// state). The state, the HLC, `vvSelf` and the retiring list are kept. `newDevice` replaces the device id.
public func reset(_ p: inout Persisted, newDevice: String? = nil) {
    for id in p.transports.keys { p.transports[id] = TransportState(cursor: nil, repush: true) }
    p.dseq = 0
    p.outboxChanges = []
    p.outboxEnvelopes = []
    if let d = newDevice { p.device = d }
}
