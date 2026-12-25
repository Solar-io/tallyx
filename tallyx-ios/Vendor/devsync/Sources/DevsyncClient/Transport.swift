// Transports (spec sections 7 and 8) and the URLSession relay client. Port of ts/src/client.ts.
import DevsyncCore
import Foundation

/// Wall clock in ms.
public func wallMs() -> Int { Int((Date().timeIntervalSince1970 * 1000).rounded(.down)) }

public struct Resp: Sendable {
    public var status: Int
    public var body: JSON?
    /// Seconds, from a Retry-After header.
    public var retryAfter: Int?
    public init(status: Int, body: JSON? = nil, retryAfter: Int? = nil) { self.status = status; self.body = body; self.retryAfter = retryAfter }
    /// The `error` string of a JSON error body, if any.
    public var error: String? { body?["error"]?.stringValue }
}

/// What the engine needs from a server. `RelayClient` is the HTTP implementation, `HostTransport` the in-process one.
public protocol Transport: AnyObject, Sendable {
    var id: String { get }
    /// A LAN host (spec 8.12): registration is local to that host and never crosses the network, so the engine never
    /// calls `register()` and treats the mailbox as registered.
    var isLAN: Bool { get }
    func register() async throws -> Resp
    func putEnvelope(device: String, dseq: Int, body: String) async throws -> Resp
    func getPage(after: String?, limit: Int) async throws -> Resp
    func getSnapshot() async throws -> Resp
    func putSnapshot(_ body: String) async throws -> Resp
    func deleteMailbox() async throws -> Resp
    /// DELETE another mailbox on the same server with its authKey (b64url): the old one after a key rotation (spec 3.2).
    /// nil means this transport cannot do it (the retiring entry then stays). Added to the sketch in design section 3.
    func deleteOldMailbox(mailboxId: String, authKey: String) async throws -> Resp?
    /// The full base URL this transport talks to, normalised (scheme, host, port, path, no trailing slash, no query). A
    /// retiring entry remembers it, and the engine sends an old authKey only to a transport with the same endpoint. nil
    /// (the default) means unknown: such a transport is never used to delete an old mailbox. Added to design section 3.
    var endpoint: String? { get }
    /// A server expected to be away (spec 12.10): network failures, 429 and 5xx never stop the transport.
    var mayBeAway: Bool { get }

    // Section 12 (hosted relay). A transport whose `info()` answers nil is an older relay or LAN host: `retain`.
    /// GET /v1/info.
    func info() async throws -> Resp?
    /// `device` (spec 12.3) is passed only to a relay that does until-synced delivery.
    func getPage(after: String?, limit: Int, device: String?) async throws -> Resp
    // Devices: required when info() says delivery is `until-synced`.
    func joinDevice(_ device: String, resend: Bool) async throws -> Resp
    func listDevices() async throws -> Resp
    func removeDevice(_ device: String) async throws -> Resp
    func served(_ device: String, for other: String, id: Int) async throws -> Resp
}

extension Transport {
    public func deleteOldMailbox(mailboxId: String, authKey: String) async throws -> Resp? { nil }
    public var endpoint: String? { nil }
    public var mayBeAway: Bool { false }
    public func info() async throws -> Resp? { nil }
    public func getPage(after: String?, limit: Int, device: String?) async throws -> Resp {
        try await getPage(after: after, limit: limit)
    }
    public func joinDevice(_ device: String, resend: Bool) async throws -> Resp { throw DevsyncError("unsupported_delivery") }
    public func listDevices() async throws -> Resp { throw DevsyncError("unsupported_delivery") }
    public func removeDevice(_ device: String) async throws -> Resp { throw DevsyncError("unsupported_delivery") }
    public func served(_ device: String, for other: String, id: Int) async throws -> Resp { throw DevsyncError("unsupported_delivery") }
}

/// Longest Retry-After the client honours: a server cannot park a transport for longer than a day.
public let maxRetryAfterSeconds = 86_400

/// May secrets (the authKey in a register body, the gate token) travel to this base URL? Only over https, or plain http
/// to a loopback host, and never when the URL carries userinfo (`http://localhost@evil.test` has host evil.test).
/// Parsed with URLComponents, not pattern-matched.
public func isSecureBase(_ url: String) -> Bool {
    guard let c = URLComponents(string: url), c.user == nil, c.password == nil, let scheme = c.scheme?.lowercased(),
          let host = c.host?.lowercased(), !host.isEmpty else { return false }
    if scheme == "https" { return true }
    return scheme == "http" && ["localhost", "127.0.0.1", "::1", "[::1]"].contains(host)
}

/// `scheme://host[:port]/path` with no trailing slash, query or fragment, scheme and host lower-cased and a default port
/// dropped; nil when the URL does not parse or has no host.
public func normaliseEndpoint(_ url: String) -> String? {
    guard let c = URLComponents(string: url), let scheme = c.scheme?.lowercased(), let host = c.host?.lowercased(), !host.isEmpty else { return nil }
    var out = "\(scheme)://" + (host.contains(":") && !host.hasPrefix("[") ? "[\(host)]" : host)
    if let port = c.port, !(scheme == "https" && port == 443), !(scheme == "http" && port == 80) { out += ":\(port)" }
    var path = c.path
    while path.hasSuffix("/") { path.removeLast() }
    return out + path
}

public final class RelayClient: Transport, @unchecked Sendable {
    public let id: String
    public let isLAN: Bool
    private let base: String
    private let mailbox: String
    private let keys: Keys
    private let session: URLSession
    private let gateToken: (@Sendable () -> String?)?
    private let now: @Sendable () -> Int
    private let timeout: TimeInterval
    private let onClock: (@Sendable (Int) -> Void)?
    /// The gate token is a bearer credential: only over https, or plain http to loopback (php -S tests).
    private let gateOK: Bool
    private let lock = NSLock()
    private var offsetMs = 0

    public init(id: String, baseURL: URL, keys: Keys, lan: Bool = false, session: URLSession = .shared,
                gateToken: (@Sendable () -> String?)? = nil, now: @escaping @Sendable () -> Int = wallMs,
                timeout: TimeInterval = 30, onClock: (@Sendable (Int) -> Void)? = nil) {
        self.id = id
        self.isLAN = lan
        var b = baseURL.absoluteString
        while b.hasSuffix("/") { b.removeLast() }
        self.base = b
        self.mailbox = "/v1/m/\(keys.mailboxId)"
        self.keys = keys
        self.session = session
        self.gateToken = gateToken
        self.now = now
        self.timeout = timeout
        self.onClock = onClock
        self.gateOK = isSecureBase(b)
    }

    public var endpoint: String? { normaliseEndpoint(base) }

    /// relay now minus local wall, learned from a 401 "time" response (section 7.3).
    public var clockOffsetMs: Int { lock.withLock { offsetMs } }

    private func send(_ method: String, _ target: String, body: String?, signed: Bool, authKey: Data) async throws -> Resp {
        guard let url = URL(string: base + target) else { throw DevsyncError("bad url") }
        var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: timeout)
        req.httpMethod = method
        let bodyData = body.map { Data($0.utf8) }
        if let b = bodyData { req.httpBody = b; req.setValue("application/json", forHTTPHeaderField: "Content-Type") }
        if gateOK, method == "POST" || method == "PUT", let g = gateToken?(), !g.isEmpty { req.setValue(g, forHTTPHeaderField: "X-Devsync-Gate") }
        if signed {
            let time = String(now() + clockOffsetMs)
            req.setValue(time, forHTTPHeaderField: "X-Devsync-Time")
            req.setValue(signRequest(authKey: authKey, method: method, target: target, time: time, body: bodyData ?? Data()),
                         forHTTPHeaderField: "X-Devsync-Sig")
        }
        let (data, res) = try await session.data(for: req)
        guard let http = res as? HTTPURLResponse else { throw DevsyncError("not an HTTP response") }
        var out = Resp(status: http.statusCode, body: data.isEmpty ? nil : try? JSON.parse(data))
        if let ra = http.value(forHTTPHeaderField: "Retry-After"), !ra.isEmpty, ra.allSatisfy({ $0.isASCII && $0.isNumber }) {
            out.retryAfter = min(Int(ra) ?? maxRetryAfterSeconds, maxRetryAfterSeconds)   // overflow-safe: a huge number clamps
        }
        return out
    }

    /// Signed request with the section 7.3 clock-offset retry.
    private func signed(_ method: String, _ target: String, body: String? = nil, authKey: Data? = nil) async throws -> Resp {
        let key = authKey ?? keys.authKeyBytes
        var r = try await send(method, target, body: body, signed: true, authKey: key)
        if r.status == 401, r.error == "time", let n = r.body?["now"]?.safeInt {
            let off = n - now()
            setOffset(off)
            if abs(off) > skewMs { onClock?(off) }
            r = try await send(method, target, body: body, signed: true, authKey: key)
        }
        return r
    }

    public func register() async throws -> Resp {
        // The authKey travels only in the body of a relay POST (https). A LAN host registers locally.
        if isLAN { throw DevsyncError("LAN transport: registration is local to the host and never sent over the network") }
        if !gateOK { throw DevsyncError("refusing to send the authKey over plain http to a non-loopback relay") }
        return try await signed("POST", mailbox, body: "{\"authKey\":\(quoted(keys.authKey))}")
    }
    public func putEnvelope(device: String, dseq: Int, body: String) async throws -> Resp {
        try await signed("PUT", "\(mailbox)/e/\(device)/\(dseq)", body: body)
    }
    public func getPage(after: String?, limit: Int) async throws -> Resp {
        try await getPage(after: after, limit: limit, device: nil)
    }
    public func getPage(after: String?, limit: Int, device: String?) async throws -> Resp {
        if let d = device, !isDeviceId(d) { throw DevsyncError("bad device id") }
        let q = (after.map { "after=\($0)&" } ?? "") + "limit=\(limit)" + (device.map { "&device=\($0)" } ?? "")
        return try await signed("GET", "\(mailbox)/e?\(q)")
    }

    // MARK: section 12

    public func info() async throws -> Resp? { try await send("GET", "/v1/info", body: nil, signed: false, authKey: Data()) }

    private func devicePath(_ device: String) throws -> String {
        if !isDeviceId(device) { throw DevsyncError("bad device id") }
        return "\(mailbox)/d/\(device)"
    }
    public func joinDevice(_ device: String, resend: Bool) async throws -> Resp {
        try await signed("PUT", try devicePath(device), body: "{\"resend\":\(resend)}")
    }
    public func listDevices() async throws -> Resp { try await signed("GET", "\(mailbox)/d") }
    public func removeDevice(_ device: String) async throws -> Resp { try await signed("DELETE", try devicePath(device)) }
    public func served(_ device: String, for other: String, id: Int) async throws -> Resp {
        if !isDeviceId(other) { throw DevsyncError("bad device id") }
        return try await signed("PUT", "\(try devicePath(device))/served", body: "{\"for\":\"\(other)\",\"id\":\(id)}")
    }
    public func getSnapshot() async throws -> Resp { try await signed("GET", "\(mailbox)/snapshot") }
    public func putSnapshot(_ body: String) async throws -> Resp { try await signed("PUT", "\(mailbox)/snapshot", body: body) }
    public func deleteMailbox() async throws -> Resp { try await signed("DELETE", mailbox) }
    public func deleteOldMailbox(mailboxId: String, authKey: String) async throws -> Resp? {
        guard mailboxId.utf8.count == 22, isName(mailboxId), !mailboxId.contains(".") else { throw DevsyncError("bad mailboxId") }
        return try await signed("DELETE", "/v1/m/\(mailboxId)", authKey: try b64urlDecode(authKey))
    }

    private func setOffset(_ v: Int) { lock.withLock { offsetMs = v } }

    private func quoted(_ s: String) -> String { "\"\(s)\"" }
}
