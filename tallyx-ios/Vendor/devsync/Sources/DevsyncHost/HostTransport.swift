// The hosting device's own transport, in process (design section 3): signed requests go straight into the host's
// `RelayEngine` on its serial queue, with no socket. It is a LAN transport (never POSTs register, spec 8.12).
import DevsyncClient
import DevsyncCore
import Foundation

public final class HostTransport: Transport, @unchecked Sendable {
    public let id: String
    public var isLAN: Bool { true }
    public var endpoint: String? { "in-process://\(id)" }
    private let server: DevsyncHostServer
    private let keys: Keys
    private let now: @Sendable () -> Int
    private let lock = NSLock()
    private var offsetMs = 0

    public init(id: String = "lan", server: DevsyncHostServer, keys: Keys, now: @escaping @Sendable () -> Int = wallMs) {
        self.id = id; self.server = server; self.keys = keys; self.now = now
    }

    private func offset() -> Int { lock.withLock { offsetMs } }
    private func setOffset(_ v: Int) { lock.withLock { offsetMs = v } }

    private func once(_ method: String, _ target: String, _ body: String?, _ authKey: Data) async -> Resp {
        let data = body.map { Data($0.utf8) }
        let time = String(now() + offset())
        var headers = ["x-devsync-time": time,
                       "x-devsync-sig": signRequest(authKey: authKey, method: method, target: target, time: time, body: data ?? Data())]
        if data != nil { headers["content-type"] = "application/json" }
        let head = HTTPHead(method: method, target: target, headers: headers, contentLength: data?.count ?? 0, remote: "in-process")
        let r = await server.processInProcess(head, body: data ?? Data())
        var out = Resp(status: r.status, body: r.body.isEmpty ? nil : try? JSON.parse(r.body))
        if let ra = r.header("Retry-After"), let n = Int(ra) { out.retryAfter = min(max(n, 0), maxRetryAfterSeconds) }
        return out
    }

    private func signed(_ method: String, _ target: String, _ body: String? = nil) async -> Resp {
        let key = keys.authKeyBytes
        var r = await once(method, target, body, key)
        if r.status == 401, r.error == "time", let n = r.body?["now"]?.safeInt {
            setOffset(n - now())
            r = await once(method, target, body, key)
        }
        return r
    }

    private var mailbox: String { "/v1/m/\(keys.mailboxId)" }

    public func register() async throws -> Resp {
        throw DevsyncError("LAN transport: registration is local to the host (DevsyncHostServer.registerLocal)")
    }
    public func putEnvelope(device: String, dseq: Int, body: String) async throws -> Resp {
        await signed("PUT", "\(mailbox)/e/\(device)/\(dseq)", body)
    }
    public func getPage(after: String?, limit: Int) async throws -> Resp {
        await signed("GET", "\(mailbox)/e?" + (after.map { "after=\($0)&" } ?? "") + "limit=\(limit)")
    }
    public func getSnapshot() async throws -> Resp { await signed("GET", "\(mailbox)/snapshot") }
    public func putSnapshot(_ body: String) async throws -> Resp { await signed("PUT", "\(mailbox)/snapshot", body) }
    public func deleteMailbox() async throws -> Resp { await signed("DELETE", mailbox) }
    /// The host deletes the old mailbox from its own storage (spec 3.2 step 4): 200 when it existed, else 404 no_mailbox.
    public func deleteOldMailbox(mailboxId: String, authKey: String) async throws -> Resp? {
        try server.deleteLocal(mailboxId: mailboxId)
            ? Resp(status: 200, body: .object(["ok": .bool(true)]))
            : Resp(status: 404, body: .object(["error": .string("no_mailbox")]))
    }
}
