// The section 8 relay API as a pure request -> response engine, a port of php/relay.php (same check order, same
// error bodies, same stored state). It is NOT thread-safe: the server calls it on one serial queue, which is what
// gives the no-skip, no-duplicate guarantee of 8.3 (relay.php takes it from flock).
import DevsyncCore
import Foundation

public struct RelayConfig: Equatable {
    public var requireGate = false
    public var gateSecret = ""
    public var gateEpoch = "1"
    public var corsOrigins: [String] = []
    public var retentionDays = 30
    public var mailboxMaxBytes = 52_428_800
    public var mailboxMaxEnvelopes = 20_000
    public var maxMailboxes = 10_000
    public var snapshotMaxBytes = 16_777_216
    public var rateWritesPerMinute = 300
    public var rateReadsPerMinute = 600
    public var rateCreatesPerHour = 10
    /// Off unless explicitly enabled (8.12): turns on `PUT /v1/_test/clock`.
    public var testClock = false
    /// LAN host (8.12): `POST /v1/m/{mailbox}` from a non-loopback connection is 403 `register_local_only`, so the
    /// authKey never crosses the network; the app registers through `registerLocal` instead. Off by default.
    public var registerLocalOnly = false

    public init() {}

    /// Reads the same keys relay.php's config uses (camelCase). Unknown keys are ignored.
    public static func load(json data: Data) throws -> RelayConfig {
        guard let o = MiniJSON.parseObject(data) else { throw StorageError.io("config is not a JSON object") }
        var c = RelayConfig()
        func int(_ k: String, _ set: (Int) -> Void) { if let v = o[k]?.int { set(v) } }
        if case .bool(let b)? = o["requireGate"] { c.requireGate = b }
        if case .bool(let b)? = o["testClock"] { c.testClock = b }
        if case .bool(let b)? = o["registerLocalOnly"] { c.registerLocalOnly = b }
        if let s = o["gateSecret"]?.string { c.gateSecret = s }
        if let s = o["gateEpoch"]?.string { c.gateEpoch = s }
        if case .array(let a)? = o["corsOrigins"] { c.corsOrigins = a.compactMap { $0.string } }
        int("retentionDays") { c.retentionDays = $0 }
        int("mailboxMaxBytes") { c.mailboxMaxBytes = $0 }
        int("mailboxMaxEnvelopes") { c.mailboxMaxEnvelopes = $0 }
        int("maxMailboxes") { c.maxMailboxes = $0 }
        int("snapshotMaxBytes") { c.snapshotMaxBytes = $0 }
        int("rateWritesPerMinute") { c.rateWritesPerMinute = $0 }
        int("rateReadsPerMinute") { c.rateReadsPerMinute = $0 }
        int("rateCreatesPerHour") { c.rateCreatesPerHour = $0 }
        return c
    }
}

// ---- protocol constants (not configurable) ----
let dsEnvelopeMax = 524_288
let dsPageBytes = 4_194_304
let dsSkewMs = 300_000
let dsReplayMs = 600_000
let dsSweepMs = 3_600_000
let dsMaxDseq = 9_007_199_254_740_991
let dsMaxClockMs = 315_360_000_000

struct SnapMeta: Codable, Equatable {
    var seq: Int
    var size: Int
    var writtenAt: Int
    var expiresAt: Int
}

struct Meta: Codable, Equatable {
    var gen: String
    var authKey: String
    var lastSeq: Int
    var lo: Int
    var lastWrittenAt: Int
    var lastAuthAt: Int
    var bytes: Int
    var count: Int
    var snapshot: SnapMeta?
}

struct EnvRec: Codable {
    var seq: Int
    var writtenAt: Int
    var device: String
    var dseq: Int
    var env: String
}

private enum Prep { case reply(HTTPResponse), ctx(Ctx) }

private enum Route {
    case info, register(String), delete(String), page(String), append(String, String, Int)
    case snapPut(String), snapGet(String), clock, options
}

private struct Ctx {
    var method: String
    var path: String
    var query: String
    var target: String
    var origin: String?
    var cors: [(String, String)]
    var route: Route
}

public final class RelayEngine {
    private let storage: RelayStorage
    public private(set) var config: RelayConfig
    private let wallMs: () -> Int
    private var clockOffset = 0
    /// `end` is the relay-time ms at which the counter's fixed window closes (minute and hour buckets share the map).
    private var rates = [String: (end: Int, n: Int)]()
    private let rateSalt: String
    private var lastSweep: Int?
    private let log: (String) -> Void

    public init(storage: RelayStorage, config: RelayConfig = RelayConfig(),
                clock: @escaping () -> Int = { Int((Date().timeIntervalSince1970 * 1000).rounded(.down)) },
                log: @escaping (String) -> Void = { _ in }) {
        self.storage = storage
        self.config = config
        self.wallMs = clock
        self.log = log
        self.rateSalt = hex(randomBytes(16))
    }

    /// Relay time (8.7): wall ms, plus the test-clock offset when the test clock is enabled.
    public func now() -> Int { wallMs() + (config.testClock ? clockOffset : 0) }

    // MARK: entry points

    /// Everything up to and including the size check on `Content-Length` (steps 1 to 4 of 8.1). A non-nil reply is
    /// the answer; the server then drops the body unread. nil means: read the body and call `handle`.
    public func precheck(_ head: HTTPHead) -> HTTPResponse? {
        switch prepare(head) {
        case .reply(let r): return r
        case .ctx(let ctx):
            if case .options = ctx.route { return preflight(ctx, head) }
            do {
                let t = now()
                try maybeSweep(t)
                if let r = try rateLimit(ctx, head, t) { return r }
            } catch { return unavailable(ctx, error) }
            if head.contentLength > cap(ctx.route) { return err(ctx, 413, "too_large") }
            return nil
        }
    }

    /// The rest of the request, once the body is in. Assumes `precheck` returned nil.
    public func handle(_ head: HTTPHead, body: Data) -> HTTPResponse {
        switch prepare(head) {
        case .reply(let r): return r
        case .ctx(let ctx):
            if case .options = ctx.route { return preflight(ctx, head) }
            if body.count > cap(ctx.route) { return err(ctx, 413, "too_large") }
            do { return try dispatch(ctx, head, body) } catch { return unavailable(ctx, error) }
        }
    }

    /// `precheck`, then `handle`: the whole request when the body is already in memory (tests, in-process hosts).
    public func process(_ head: HTTPHead, body: Data = Data()) -> HTTPResponse {
        var h = head
        h.contentLength = body.count
        return precheck(h) ?? handle(h, body: body)
    }

    // MARK: 1 CORS, 2 route

    private func prepare(_ head: HTTPHead) -> Prep {
        let q = head.target.firstIndex(of: "?")
        let path = q.map { String(head.target[..<$0]) } ?? head.target
        let query = q.map { String(head.target[head.target.index(after: $0)...]) } ?? ""
        let target = path + (query.isEmpty ? "" : "?" + query)
        var ctx = Ctx(method: head.method, path: path, query: query, target: target, origin: head.headers["origin"],
                      cors: [], route: .info)
        if let o = ctx.origin {
            guard config.corsOrigins.contains(where: { exactEqual($0, o) }) else { return .reply(err(ctx, 403, "origin")) }
            ctx.cors = [("Access-Control-Allow-Origin", o), ("Vary", "Origin"), ("Access-Control-Allow-Credentials", "true"),
                        ("Access-Control-Expose-Headers", "Retry-After")]
        }
        switch route(path, head.method) {
        case .notFound: return .reply(err(ctx, 404, "not_found"))
        case .badMethod: return .reply(err(ctx, 405, "method"))
        case .ok(let r):
            ctx.route = r
            return .ctx(ctx)
        }
    }

    private enum Routed { case ok(Route), notFound, badMethod }

    private func route(_ path: String, _ method: String) -> Routed {
        // "/v1/info" splits to ["", "v1", "info"]; empty segments (a trailing slash) match nothing.
        let seg = path.split(separator: "/", omittingEmptySubsequences: false).map(String.init)
        guard seg.count >= 3, seg[0] == "", seg[1] == "v1" else { return .notFound }
        func isMb(_ s: String) -> Bool { s.utf8.count == 22 && isName(s) }
        func isDev(_ s: String) -> Bool { s.utf8.count == 8 && isName(s) }
        func isDseq(_ s: String) -> Bool {
            let u = Array(s.utf8)
            return u.count >= 1 && u.count <= 16 && u[0] >= 49 && u.allSatisfy { $0 >= 48 && $0 <= 57 }
        }
        let r = Array(seg[2...])
        var table: [(String, Route)] = []   // method -> route, for the path that matched
        var dseqTooBig = false
        if r == ["info"] {
            table = [("GET", .info)]
        } else if config.testClock && r == ["_test", "clock"] {
            table = [("PUT", .clock)]
        } else if r.count >= 2, r[0] == "m", isMb(r[1]) {
            let mb = r[1]
            if r.count == 2 {
                table = [("POST", .register(mb)), ("DELETE", .delete(mb))]
            } else if r.count == 3, r[2] == "e" {
                table = [("GET", .page(mb))]
            } else if r.count == 3, r[2] == "snapshot" {
                table = [("PUT", .snapPut(mb)), ("GET", .snapGet(mb))]
            } else if r.count == 5, r[2] == "e", isDev(r[3]), isDseq(r[4]) {
                if let n = Int(r[4]), n <= dsMaxDseq { table = [("PUT", .append(mb, r[3], n))] } else { dseqTooBig = true }
            }
        }
        if table.isEmpty && !dseqTooBig { return .notFound }
        if method == "OPTIONS" { return .ok(.options) }   // relay.php answers the preflight before the dseq bound
        if dseqTooBig { return .notFound }
        guard let hit = table.first(where: { $0.0 == method }) else { return .badMethod }
        return .ok(hit.1)
    }

    private func cap(_ r: Route) -> Int {
        switch r {
        case .append: return dsEnvelopeMax
        case .snapPut: return config.snapshotMaxBytes
        default: return 4096
        }
    }

    private func preflight(_ ctx: Ctx, _ head: HTTPHead) -> HTTPResponse {
        var extra = [(String, String)]()
        if ctx.origin != nil {
            extra = [("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS"),
                     ("Access-Control-Allow-Headers", "content-type, x-devsync-time, x-devsync-sig, x-devsync-gate"),
                     ("Access-Control-Max-Age", "86400")]
            if (head.headers["access-control-request-private-network"] ?? "").lowercased() == "true" {
                extra.append(("Access-Control-Allow-Private-Network", "true"))
            }
        }
        return out(ctx, 204, "", extra)
    }

    // MARK: output

    private func out(_ ctx: Ctx, _ status: Int, _ body: String, _ extra: [(String, String)] = []) -> HTTPResponse {
        var h: [(String, String)] = [("Cache-Control", "no-store")]
        if status != 204 { h.append(("Content-Type", "application/json; charset=utf-8")) }
        h += ctx.cors
        h += extra
        return HTTPResponse(status: status, headers: h, body: Data(body.utf8))
    }

    private func err(_ ctx: Ctx, _ status: Int, _ code: String, now: Int? = nil, extra: [(String, String)] = []) -> HTTPResponse {
        out(ctx, status, "{\"error\":\"\(code)\"" + (now.map { ",\"now\":\($0)" } ?? "") + "}", extra)
    }

    private func unavailable(_ ctx: Ctx, _ error: Error) -> HTTPResponse {
        log("devsync: \(error)")
        return err(ctx, 503, "unavailable")
    }

    // MARK: 3 rate limit

    private func rateLimit(_ ctx: Ctx, _ head: HTTPHead, _ t: Int) throws -> HTTPResponse? {
        switch ctx.route {
        case .info, .page, .snapGet: return countRate("reads", config.rateReadsPerMinute, 60_000, t, head.remote, ctx)
        default: return countRate("writes", config.rateWritesPerMinute, 60_000, t, head.remote, ctx)
        }
    }

    /// Fixed window on relay time, keyed by SHA-256(salt | remote address). Kept in memory (8.12).
    private func countRate(_ bucket: String, _ limit: Int, _ windowMs: Int, _ t: Int, _ remote: String, _ ctx: Ctx) -> HTTPResponse? {
        let key = bucket + "|" + sha256b64(rateSalt + "|" + remote)
        let win = t / windowMs
        let end = (win + 1) * windowMs
        var cur = rates[key] ?? (end: end, n: 0)
        if cur.end != end { cur = (end: end, n: 0) }
        cur.n += 1
        rates[key] = cur
        // Prune only windows that have closed, compared in ms: a closed window of any bucket is worth nothing.
        if rates.count > 4096 { rates = rates.filter { $0.value.end > t } }
        if cur.n > limit {
            let retry = max(1, Int((Double((win + 1) * windowMs - t) / 1000).rounded(.up)))
            return err(ctx, 429, "rate", extra: [("Retry-After", String(retry))])
        }
        return nil
    }

    // MARK: dispatch (steps 5 to 10)

    private func dispatch(_ ctx: Ctx, _ head: HTTPHead, _ body: Data) throws -> HTTPResponse {
        let t = now()
        // 5. LAN registration: the authKey never crosses the network (8.12)
        if config.registerLocalOnly, case .register = ctx.route, !isLoopback(head.remote) {
            return err(ctx, 403, "register_local_only")
        }
        // 6. Gate
        if config.requireGate {
            switch ctx.route {
            case .register, .append, .snapPut:
                if config.gateSecret.isEmpty { return err(ctx, 503, "misconfigured") }
                if !gateOK(head) { return err(ctx, 403, "gate") }
            default: break
            }
        }
        switch ctx.route {
        case .info:
            return out(ctx, 200, "{\"v\":1,\"requireGate\":\(config.requireGate),\"retentionDays\":\(config.retentionDays),"
                + "\"envelopeMaxBytes\":\(dsEnvelopeMax),\"snapshotMaxBytes\":\(config.snapshotMaxBytes)}")
        case .clock:
            guard let b = MiniJSON.parseObject(body), let off = b["offsetMs"]?.int, abs(off) <= dsMaxClockMs else {
                return err(ctx, 400, "bad_request")
            }
            clockOffset = off
            return out(ctx, 200, "{\"ok\":true}")
        case .register(let mb):
            return try register(ctx, head, mb, t, body)
        case .options:
            return err(ctx, 500, "internal")
        case .delete(let mb), .page(let mb), .snapGet(let mb), .snapPut(let mb), .append(let mb, _, _):
            return try mailboxRoute(ctx, head, mb, t, body)
        }
    }

    private func mailboxRoute(_ ctx: Ctx, _ head: HTTPHead, _ mb: String, _ t: Int, _ body: Data) throws -> HTTPResponse {
        let R = config.retentionDays * 86_400_000
        guard var m = try loadMeta(mb), try expire(mb, &m, t, R) else { return err(ctx, 404, "no_mailbox") }
        guard let key = try? b64urlDecode(m.authKey) else { throw StorageError.io("stored authKey is corrupt") }
        if let r = try checkSig(ctx, head, key, ctx.method, ctx.target, body, t, isDelete: { if case .delete = ctx.route { return true }; return false }()) {
            return r
        }
        m.lastAuthAt = t
        try saveMeta(mb, m)

        switch ctx.route {
        case .delete:
            try storage.remove("mb/\(mb)")
            return out(ctx, 200, "{\"ok\":true}")
        case .append(_, let dev, let dseq):
            return try append(ctx, mb, &m, dev, dseq, body, t)
        case .page:
            return try page(ctx, mb, m, t)
        case .snapPut:
            return try snapPut(ctx, mb, &m, body, t, R)
        case .snapGet:
            guard m.snapshot != nil else { return err(ctx, 404, "no_snapshot") }
            guard let d = try storage.read("mb/\(mb)/snapshot.json") else { throw StorageError.io("missing snapshot") }
            return out(ctx, 200, String(decoding: d, as: UTF8.self))
        default:
            return err(ctx, 500, "internal")
        }
    }

    // MARK: register

    public enum LocalRegistration: Equatable { case created, existing }
    public enum RegisterError: Error, Equatable { case badMailboxId, badAuthKey, authKeyConflict, quota }

    /// Registers a mailbox without any request (8.12): the LAN host holds K, so the app derives mailboxId and authKey
    /// and calls this. Same rules as POST: new -> `.created`, same key -> `.existing`, another key -> `authKeyConflict`,
    /// `maxMailboxes` -> `quota`. No gate and no per-IP rate. Not thread-safe, like the rest of the engine; use
    /// `DevsyncHostServer.registerLocal` while the server is running.
    public func registerLocal(mailboxId mb: String, authKey: Data) throws -> LocalRegistration {
        guard mb.utf8.count == 22, isName(mb) else { throw RegisterError.badMailboxId }
        guard authKey.count == 32 else { throw RegisterError.badAuthKey }
        let keyStr = b64urlEncode(authKey)
        let t = now()
        let R = config.retentionDays * 86_400_000
        if var m = try loadMeta(mb), try expire(mb, &m, t, R) {
            if !exactEqual(keyStr, m.authKey) { throw RegisterError.authKeyConflict }
            m.lastAuthAt = t
            try saveMeta(mb, m)
            return .existing
        }
        try createMailbox(mb, keyStr, t)
        return .created
    }

    /// Deletes a mailbox from this host's own storage without a request (rotation step 4 on the host, spec 3.2).
    /// Returns whether it existed. Not thread-safe; use `DevsyncHostServer.deleteLocal` while the server is running.
    @discardableResult
    public func deleteLocal(mailboxId mb: String) throws -> Bool {
        guard mb.utf8.count == 22, isName(mb) else { throw RegisterError.badMailboxId }
        let existed = try loadMeta(mb) != nil
        try storage.remove("mb/\(mb)")
        return existed
    }

    /// Web app origins allowed to sync (CORS, 8.1). Not thread-safe; use `DevsyncHostServer.setCorsOrigins`.
    public func setCorsOrigins(_ origins: [String]) { config.corsOrigins = origins }

    private func createMailbox(_ mb: String, _ keyStr: String, _ t: Int) throws {
        if try storage.list("mb").count >= config.maxMailboxes { throw RegisterError.quota }
        try storage.remove("mb/\(mb)")   // leftovers without meta from a crash
        try saveMeta(mb, Meta(gen: hex(randomBytes(4)), authKey: keyStr, lastSeq: 0, lo: 1, lastWrittenAt: 0, lastAuthAt: t,
                              bytes: 0, count: 0, snapshot: nil))
    }

    private func register(_ ctx: Ctx, _ head: HTTPHead, _ mb: String, _ t: Int, _ body: Data) throws -> HTTPResponse {
        guard let b = MiniJSON.parseObject(body), let keyStr = b["authKey"]?.string,
              let key = try? b64urlDecode(keyStr), key.count == 32 else { return err(ctx, 400, "bad_request") }
        // Proof of possession: the signature is checked with the key in the body.
        if let r = try checkSig(ctx, head, key, "POST", ctx.target, body, t, isDelete: false) { return r }

        let R = config.retentionDays * 86_400_000
        if var m = try loadMeta(mb), try expire(mb, &m, t, R) {
            if !exactEqual(keyStr, m.authKey) { return err(ctx, 409, "auth_key_conflict") }
            m.lastAuthAt = t
            try saveMeta(mb, m)
            return out(ctx, 200, "{\"ok\":true,\"created\":false}")
        }
        if let r = countRate("creates", config.rateCreatesPerHour, 3_600_000, t, head.remote, ctx) { return r }
        do { try createMailbox(mb, keyStr, t) } catch RegisterError.quota { return err(ctx, 507, "quota") }
        return out(ctx, 201, "{\"ok\":true,\"created\":true}")
    }

    // MARK: append

    private func append(_ ctx: Ctx, _ mb: String, _ m: inout Meta, _ dev: String, _ dseq: Int, _ body: Data, _ t: Int) throws -> HTTPResponse {
        guard let b = MiniJSON.parseObject(body),
              b["v"]?.int == 1, b["device"]?.string == dev, let bd = b["dseq"]?.int, bd == dseq,
              let ivS = b["iv"]?.string, let iv = try? b64urlDecode(ivS), iv.count == 12,
              let ctS = b["ct"]?.string, let ct = try? b64urlDecode(ctS), ct.count >= 16
        else { return err(ctx, 400, "bad_request") }
        let canon = "{\"v\":1,\"device\":\"\(dev)\",\"dseq\":\(dseq),\"iv\":\"\(ivS)\",\"ct\":\"\(ctS)\"}"

        // Same slot: identical iv and ct is a duplicate (no quota check); anything else is a conflict.
        let slotKey = "mb/\(mb)/s/\(dev).\(dseq)"
        if let sd = try storage.read(slotKey), let seq = Int(String(decoding: sd, as: UTF8.self)), seq >= m.lo, seq <= m.lastSeq {
            let old = try readEnv(mb, seq)
            if let o = MiniJSON.parseObject(Data(old.env.utf8)), o["iv"]?.string == ivS, o["ct"]?.string == ctS {
                return out(ctx, 200, "{\"ok\":true,\"dup\":true}")
            }
            return err(ctx, 409, "slot_taken")
        }

        let size = canon.utf8.count
        if m.count + 1 > config.mailboxMaxEnvelopes || m.bytes + size > config.mailboxMaxBytes { return err(ctx, 507, "quota") }

        // Envelope file, slot index, then meta (the commit point).
        let seq = m.lastSeq + 1
        let writtenAt = max(t, m.lastWrittenAt)
        try writeEnv(mb, EnvRec(seq: seq, writtenAt: writtenAt, device: dev, dseq: dseq, env: canon))
        try storage.write(slotKey, Data(String(seq).utf8))
        m.lastSeq = seq
        m.lastWrittenAt = writtenAt
        m.bytes += size
        m.count += 1
        try saveMeta(mb, m)
        return out(ctx, 201, "{\"ok\":true}")
    }

    // MARK: page

    private func page(_ ctx: Ctx, _ mb: String, _ m: Meta, _ t: Int) throws -> HTTPResponse {
        let qs = parseQuery(ctx.query)
        var limit = 100
        if let l = qs["limit"] {
            guard case .value(let s) = l, !s.isEmpty, s.utf8.allSatisfy({ $0 >= 48 && $0 <= 57 }), s.utf8.count <= 9,
                  let n = Int(s), n >= 1, n <= 500 else { return err(ctx, 400, "bad_request") }
            limit = n
        }
        var after: String?
        if let a = qs["after"] {
            guard case .value(let s) = a, s.utf8.count >= 1, s.utf8.count <= 64, isCursor(s) else { return err(ctx, 400, "bad_request") }
            after = s
        }

        let gen = m.gen, lo = m.lo, last = m.lastSeq
        let p: (String, Int)? = after.map(parseCursor) ?? (gen, 0)
        let valid = p != nil && p!.0 == gen
        let s = valid ? p!.1 : 0
        let gap = !valid || s > last || s + 1 < lo

        var envs = [String]()
        var cur = s
        if gap {
            cur = lo - 1
        } else {
            var bytes = 0
            var q = s + 1
            while q <= last && envs.count < limit {
                let env = try readEnv(mb, q).env
                let len = env.utf8.count
                if !envs.isEmpty && bytes + len > dsPageBytes { break }
                envs.append(env)
                bytes += len
                cur = q
                q += 1
            }
        }
        let more = gap ? last >= lo : cur < last
        let from = m.snapshot.map { max($0.seq, lo - 1) } ?? lo - 1
        let body = "{\"envelopes\":[" + envs.joined(separator: ",") + "],"
            + "\"cursor\":\"\(gen).\(cur)\","
            + "\"more\":\(more),"
            + "\"oldest\":\"\(gen).\(lo - 1)\","
            + "\"gap\":\(gap),"
            + "\"sinceSnapshot\":\(last - from),"
            + "\"snapshotAt\":\(m.snapshot.map { String($0.writtenAt) } ?? "null"),"
            + "\"now\":\(t)}"
        return out(ctx, 200, body)
    }

    // MARK: snapshot

    private func snapPut(_ ctx: Ctx, _ mb: String, _ m: inout Meta, _ body: Data, _ t: Int, _ R: Int) throws -> HTTPResponse {
        guard let b = MiniJSON.parseObject(body), b["v"]?.int == 1, let curS = b["cursor"]?.string, let cur = parseCursor(curS),
              let ivS = b["iv"]?.string, let iv = try? b64urlDecode(ivS), iv.count == 12,
              let ctS = b["ct"]?.string, let ct = try? b64urlDecode(ctS), ct.count >= 16
        else { return err(ctx, 400, "bad_request") }
        let (gen, seq) = cur
        if gen != m.gen { return err(ctx, 409, "cursor_gen") }
        if seq > m.lastSeq { return err(ctx, 400, "bad_request") }
        if seq + 1 < m.lo { return err(ctx, 409, "stale_snapshot") }
        if let s = m.snapshot, seq < s.seq { return err(ctx, 409, "snapshot_older") }

        let canon = "{\"v\":1,\"cursor\":\"\(curS)\",\"iv\":\"\(ivS)\",\"ct\":\"\(ctS)\"}"
        let size = canon.utf8.count
        let old = m.snapshot?.size ?? 0
        if m.bytes - old + size > config.mailboxMaxBytes { return err(ctx, 507, "quota") }
        // The snapshot lives until the envelope after its cursor expires (or until its own window if none).
        let next = seq + 1 <= m.lastSeq ? try readEnv(mb, seq + 1).writtenAt : t

        try storage.write("mb/\(mb)/snapshot.json", Data(canon.utf8))
        m.bytes += size - old
        m.snapshot = SnapMeta(seq: seq, size: size, writtenAt: t, expiresAt: next + R)
        try saveMeta(mb, m)
        return out(ctx, 200, "{\"ok\":true}")
    }

    // MARK: auth and gate

    /// Section 7.2. Returns a reply when the request is refused, nil when accepted.
    private func checkSig(_ ctx: Ctx, _ head: HTTPHead, _ key: Data, _ method: String, _ target: String, _ body: Data, _ t: Int,
                          isDelete: Bool) throws -> HTTPResponse? {
        let time = head.headers["x-devsync-time"] ?? ""
        let sig = head.headers["x-devsync-sig"] ?? ""
        guard isTimeHeader(time), sig.utf8.count == 43,
              verifyRequest(authKey: key, method: method, target: target, time: time, body: body, signature: sig)
        else { return err(ctx, 401, "bad_sig", now: t) }
        if !timeWithinWindow(time, now: t) { return err(ctx, 401, "time", now: t) }
        if isDelete {
            let k = "replay/\(sig)"
            if let d = try storage.read(k), let at = Int(String(decoding: d, as: UTF8.self)), t - at < dsReplayMs {
                return err(ctx, 401, "replay", now: t)
            }
            try storage.write(k, Data(String(t).utf8))
        }
        return nil
    }

    /// Section 8.9. Header X-Devsync-Gate, else the cookie noet_pin_v1.
    private func gateOK(_ head: HTTPHead) -> Bool {
        var tok = head.headers["x-devsync-gate"] ?? ""
        if tok.isEmpty {
            for part in (head.headers["cookie"] ?? "").split(separator: ";") {
                let kv = part.trimmingCharacters(in: .whitespaces)
                if kv.hasPrefix("noet_pin_v1=") { tok = String(kv.dropFirst("noet_pin_v1=".count)); break }
            }
        }
        return !tok.isEmpty && gateTokenValid(tok, secret: config.gateSecret, epoch: config.gateEpoch)
    }

    // MARK: mailbox state

    private func loadMeta(_ mb: String) throws -> Meta? {
        guard let d = try storage.read("mb/\(mb)/meta.json") else { return nil }
        do { return try JSONDecoder().decode(Meta.self, from: d) } catch { throw StorageError.io("corrupt meta \(mb)") }
    }

    private func saveMeta(_ mb: String, _ m: Meta) throws {
        let e = JSONEncoder()
        e.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        try storage.write("mb/\(mb)/meta.json", try e.encode(m))
    }

    private func envKey(_ mb: String, _ seq: Int) -> String {
        "mb/\(mb)/e/" + String(repeating: "0", count: max(0, 12 - String(seq).count)) + String(seq) + ".json"
    }

    private func readEnv(_ mb: String, _ seq: Int) throws -> EnvRec {
        guard let d = try storage.read(envKey(mb, seq)), let r = try? JSONDecoder().decode(EnvRec.self, from: d) else {
            throw StorageError.io("missing envelope \(seq)")
        }
        return r
    }

    private func writeEnv(_ mb: String, _ r: EnvRec) throws {
        let e = JSONEncoder()
        e.outputFormatting = [.withoutEscapingSlashes]
        try storage.write(envKey(mb, r.seq), try e.encode(r))
    }

    /// Section 8.5. False when the mailbox itself has lapsed (and is removed).
    private func expire(_ mb: String, _ m: inout Meta, _ t: Int, _ R: Int) throws -> Bool {
        if t - m.lastAuthAt >= R {
            try storage.remove("mb/\(mb)")
            return false
        }
        var dead = [EnvRec]()
        var changed = false
        while m.lo <= m.lastSeq {
            let e = try readEnv(mb, m.lo)
            if t - e.writtenAt < R { break }
            dead.append(e)
            m.bytes -= e.env.utf8.count
            m.count -= 1
            m.lo += 1
            changed = true
        }
        var dropSnapshot = false
        if let s = m.snapshot, t >= s.expiresAt {
            m.bytes -= s.size
            m.snapshot = nil
            dropSnapshot = true
            changed = true
        }
        if changed { try saveMeta(mb, m) }   // commit first; the files below are then garbage
        if dropSnapshot { try? storage.remove("mb/\(mb)/snapshot.json") }
        for e in dead {
            try? storage.remove(envKey(mb, e.seq))
            let slot = "mb/\(mb)/s/\(e.device).\(e.dseq)"
            if let d = try? storage.read(slot), Int(String(decoding: d, as: UTF8.self)) == e.seq { try? storage.remove(slot) }
        }
        return true
    }

    /// At most once an hour, any request: expire every mailbox and forget old replay entries.
    private func maybeSweep(_ t: Int) throws {
        if let last = lastSweep, t >= last, t - last < dsSweepMs { return }
        lastSweep = t
        let R = config.retentionDays * 86_400_000
        for mb in try storage.list("mb") {
            guard validStorageKey("mb/\(mb)") != nil, var m = try loadMeta(mb) else { continue }
            _ = try expire(mb, &m, t, R)
        }
        for sig in try storage.list("replay") {
            if let d = try storage.read("replay/\(sig)"), let at = Int(String(decoding: d, as: UTF8.self)), t - at >= dsReplayMs {
                try storage.remove("replay/\(sig)")
            }
        }
    }
}

// ---- helpers ----

/// `<8 hex>.<seq>` (section 8.3), the relay's cursor shape.
func parseCursor(_ c: String) -> (String, Int)? {
    let parts = c.split(separator: ".", omittingEmptySubsequences: false)
    guard parts.count == 2, parts[0].utf8.count == 8,
          parts[0].utf8.allSatisfy({ ($0 >= 48 && $0 <= 57) || ($0 >= 97 && $0 <= 102) }) else { return nil }
    let n = Array(parts[1].utf8)
    guard n.count >= 1, n.count <= 16, n.allSatisfy({ $0 >= 48 && $0 <= 57 }), n.count == 1 || n[0] != 48, let s = Int(parts[1]) else { return nil }
    return (String(parts[0]), s)
}

func isName(_ s: String) -> Bool {
    // Mailbox and device alphabet [A-Za-z0-9_-].
    s.utf8.allSatisfy { ($0 >= 48 && $0 <= 57) || ($0 >= 65 && $0 <= 90) || ($0 >= 97 && $0 <= 122) || $0 == 45 || $0 == 95 }
}

enum QueryValue: Equatable { case value(String), array }

/// PHP `parse_str` as relay.php uses it: `a=b&c=d`, percent-decoding with `+` as a space, last duplicate wins,
/// a `name[...]` key is an array (never a valid value for `limit` or `after`).
func parseQuery(_ q: String) -> [String: QueryValue] {
    var out = [String: QueryValue]()
    func nib(_ c: UInt8) -> UInt8? {
        switch c {
        case 48...57: return c - 48
        case 97...102: return c - 87
        case 65...70: return c - 55
        default: return nil
        }
    }
    func dec(_ s: Substring) -> String {
        var bytes = [UInt8]()
        let u = Array(s.utf8)
        var i = 0
        while i < u.count {
            if u[i] == 0x2b {
                bytes.append(0x20); i += 1
            } else if u[i] == 0x25, i + 2 < u.count, let a = nib(u[i + 1]), let b = nib(u[i + 2]) {
                bytes.append(a << 4 | b); i += 3
            } else {
                bytes.append(u[i]); i += 1
            }
        }
        return String(decoding: bytes, as: UTF8.self)
    }
    for pair in q.split(separator: "&", omittingEmptySubsequences: true) {
        let kv = pair.split(separator: "=", maxSplits: 1, omittingEmptySubsequences: false)
        let name = dec(kv[0])
        let value = kv.count > 1 ? dec(kv[1]) : ""
        if let br = name.firstIndex(of: "["), br != name.startIndex {
            out[String(name[..<br])] = .array
        } else {
            out[name] = .value(value)
        }
    }
    return out
}

/// 127.0.0.0/8, ::1 and IPv4-mapped 127/8 (a zone suffix such as `%lo0` is ignored). Anything else, including an
/// empty or unknown address, is not loopback: the check fails closed.
public func isLoopback(_ remote: String) -> Bool {
    var a = remote.lowercased()
    if let z = a.firstIndex(of: "%") { a = String(a[..<z]) }
    if a == "::1" || a == "0:0:0:0:0:0:0:1" { return true }
    if a.hasPrefix("::ffff:") { a = String(a.dropFirst(7)) }
    let p = a.split(separator: ".", omittingEmptySubsequences: false)
    guard p.count == 4, p.allSatisfy({ !$0.isEmpty && $0.utf8.allSatisfy { $0 >= 48 && $0 <= 57 } }) else { return false }
    return p[0] == "127"
}
