// The LAN host's transport (spec 8.12): a Network.framework NWListener that speaks HTTP/1.1 to RelayEngine, and
// advertises `_devsync._tcp` over Bonjour. Every engine call runs on one serial queue.
import Foundation
import Network

public struct BonjourAdvertisement {
    public static let serviceType = "_devsync._tcp"
    /// nil lets the system use the device name.
    public var name: String?
    /// Optional short app identifier (TXT `app`).
    public var app: String?

    public init(name: String? = nil, app: String? = nil) {
        self.name = name
        self.app = app
    }

    /// TXT keys (spec 8.12): protocol version and API path, plus the optional app id. Nothing derived from K.
    public var txt: [String: String] {
        var t = ["v": "1", "path": "/v1"]
        if let app { t["app"] = app }
        return t
    }
}

private final class Once {
    private let lock = NSLock()
    private var done = false
    func first() -> Bool { lock.lock(); defer { lock.unlock() }; if done { return false }; done = true; return true }
}

public enum HostError: Error, CustomStringConvertible {
    case badAddress(String)
    case listenerFailed(String)
    case alreadyStarted

    public var description: String {
        switch self {
        case .badAddress(let a): return "bad bind address: \(a)"
        case .listenerFailed(let m): return "listener failed: \(m)"
        case .alreadyStarted: return "host already started"
        }
    }
}

public final class DevsyncHostServer {
    public static let idleTimeout: TimeInterval = 30
    public static let maxConnections = 64

    let engine: RelayEngine
    private let bind: String?
    private let requestedPort: UInt16
    private let bonjour: BonjourAdvertisement?
    let engineQueue: DispatchQueue
    private let netQueue = DispatchQueue(label: "devsync.host.net")
    private var listener: NWListener?
    private var connections = [ObjectIdentifier: HostConnection]()

    /// - Parameters:
    ///   - bind: a local IP address to bind (e.g. the Wi-Fi address), or nil for every interface.
    ///   - port: 0 picks a free port; `start()` returns the one chosen.
    public init(engine: RelayEngine, bind: String? = nil, port: UInt16 = 0, bonjour: BonjourAdvertisement? = nil) {
        self.engine = engine
        self.bind = bind
        self.requestedPort = port
        self.bonjour = bonjour
        self.engineQueue = DispatchQueue(label: "devsync.host.engine")
    }

    /// A second listener on 127.0.0.1 for the same engine and the same serial queue: same-device tools, and the only
    /// address from which `POST register` is accepted on a local-only host (8.12). No Bonjour.
    public init(loopbackCompanionOf other: DevsyncHostServer, port: UInt16 = 0) {
        self.engine = other.engine
        self.bind = "127.0.0.1"
        self.requestedPort = port
        self.bonjour = nil
        self.engineQueue = other.engineQueue
    }

    /// Registers a mailbox from this device's own copy of the library key (8.12); the authKey never crosses the
    /// network. Idempotent; runs on the engine queue, so it is safe while the host is serving.
    public func registerLocal(mailboxId: String, authKey: Data) throws -> RelayEngine.LocalRegistration {
        try engineQueue.sync { try engine.registerLocal(mailboxId: mailboxId, authKey: authKey) }
    }

    /// Rotation step 4 on the host (spec 3.2): delete a mailbox from this host's own storage. Runs on the engine queue.
    /// Returns whether it existed.
    @discardableResult
    public func deleteLocal(mailboxId: String) throws -> Bool {
        try engineQueue.sync { try engine.deleteLocal(mailboxId: mailboxId) }
    }

    /// Web app origins allowed to sync with this host (CORS). Takes effect for the next request.
    public func setCorsOrigins(_ origins: [String]) {
        engineQueue.sync { engine.setCorsOrigins(origins) }
    }

    /// One request, in process, on the host's serial queue (what `HostTransport` uses). No sockets.
    func processInProcess(_ head: HTTPHead, body: Data) async -> HTTPResponse {
        await withCheckedContinuation { c in
            engineQueue.async { c.resume(returning: self.engine.process(head, body: body)) }
        }
    }

    /// Starts listening; returns the bound port once the listener is ready.
    public func start() async throws -> UInt16 {
        if listener != nil { throw HostError.alreadyStarted }
        let params = NWParameters.tcp
        params.allowLocalEndpointReuse = true
        let port = NWEndpoint.Port(rawValue: requestedPort) ?? .any
        if let bind {
            let host: NWEndpoint.Host
            if let v4 = IPv4Address(bind) { host = .ipv4(v4) } else if let v6 = IPv6Address(bind) { host = .ipv6(v6) } else { throw HostError.badAddress(bind) }
            params.requiredLocalEndpoint = .hostPort(host: host, port: port)
        }
        let l: NWListener
        do {
            l = bind == nil ? try NWListener(using: params, on: port) : try NWListener(using: params)
        } catch { throw HostError.listenerFailed("\(error)") }
        if let bonjour {
            var rec = NWTXTRecord()
            for (k, v) in bonjour.txt { rec[k] = v }
            l.service = NWListener.Service(name: bonjour.name, type: BonjourAdvertisement.serviceType, domain: nil, txtRecord: rec)
        }
        l.newConnectionHandler = { [weak self] c in self?.accept(c) }
        listener = l
        return try await withCheckedThrowingContinuation { (cont: CheckedContinuation<UInt16, Error>) in
            let once = Once()
            l.stateUpdateHandler = { [weak self] state in
                switch state {
                case .ready:
                    if once.first() { cont.resume(returning: l.port?.rawValue ?? 0) }
                case .failed(let e):
                    if once.first() { cont.resume(throwing: HostError.listenerFailed("\(e)")) }
                    self?.stop()
                case .waiting(let e):
                    if once.first() { cont.resume(throwing: HostError.listenerFailed("waiting: \(e)")) }
                    self?.stop()
                default: break
                }
            }
            l.start(queue: netQueue)
        }
    }

    /// Stops the listener and drops every connection. Safe to call twice; `start()` may be called again after.
    public func stop() {
        let l = listener
        listener = nil
        l?.stateUpdateHandler = nil
        l?.cancel()
        netQueue.async {
            for c in self.connections.values { c.close() }
            self.connections.removeAll()
        }
    }

    private func accept(_ nw: NWConnection) {
        if connections.count >= DevsyncHostServer.maxConnections {
            nw.cancel()
            return
        }
        let c = HostConnection(nw, engine: engine, engineQueue: engineQueue, netQueue: netQueue)
        let id = ObjectIdentifier(c)
        connections[id] = c
        c.onClosed = { [weak self] in self?.connections[id] = nil }
        c.start()
    }
}

/// One TCP connection: parse a request, ask the engine, write the reply, repeat while keep-alive.
final class HostConnection {
    private let nw: NWConnection
    private let engine: RelayEngine
    private let engineQueue: DispatchQueue
    private let netQueue: DispatchQueue
    private let parser: HTTPRequestParser
    private var idle: DispatchWorkItem?
    private var closed = false
    private var eof = false
    private var current: HTTPHead?
    /// After a body-less rejection (404, 429, 403) the connection stays open; after one with a body it closes.
    private var keepAfterDiscard = false
    var onClosed: (() -> Void)?

    init(_ nw: NWConnection, engine: RelayEngine, engineQueue: DispatchQueue, netQueue: DispatchQueue) {
        self.nw = nw
        self.engine = engine
        self.engineQueue = engineQueue
        self.netQueue = netQueue
        var remote = ""
        if case .hostPort(let h, _) = nw.endpoint { remote = "\(h)" }
        self.parser = HTTPRequestParser(remote: remote)
    }

    func start() {
        nw.stateUpdateHandler = { [weak self] s in
            switch s {
            case .failed, .cancelled: self?.close()
            default: break
            }
        }
        nw.start(queue: netQueue)
        armIdle()
        receive()
    }

    func close() {
        if closed { return }
        closed = true
        idle?.cancel()
        nw.stateUpdateHandler = nil
        nw.cancel()
        onClosed?()
    }

    private func armIdle() {
        idle?.cancel()
        let w = DispatchWorkItem { [weak self] in self?.close() }
        idle = w
        netQueue.asyncAfter(deadline: .now() + DevsyncHostServer.idleTimeout, execute: w)
    }

    private func receive() {
        if closed { return }
        nw.receive(minimumIncompleteLength: 1, maximumLength: 65536) { [weak self] data, _, isComplete, error in
            guard let self, !self.closed else { return }
            if let data, !data.isEmpty { self.parser.feed(data); self.armIdle() }
            if error != nil { self.close(); return }
            if isComplete { self.eof = true }
            self.pump()
        }
    }

    /// Drives the parser. `busy` states (waiting for the engine or a send) return without receiving again.
    private func pump() {
        if closed { return }
        switch parser.next() {
        case .needMore:
            if eof { close() } else { receive() }
        case .error(let status, let msg):
            let r = HTTPResponse(status: status, headers: [("Cache-Control", "no-store"), ("Content-Type", "application/json; charset=utf-8")],
                                 body: Data((status == 431 ? "{\"error\":\"too_large\"}" : "{\"error\":\"bad_request\"}").utf8))
            _ = msg
            send(r, keepAlive: false) { [weak self] in self?.close() }
        case .head(let head):
            current = head
            engineQueue.async { [weak self] in
                guard let self else { return }
                let early = self.engine.precheck(head)
                self.netQueue.async { self.afterPrecheck(head, early) }
            }
        case .body(let body):
            guard let head = current else { close(); return }
            engineQueue.async { [weak self] in
                guard let self else { return }
                let r = self.engine.handle(head, body: body)
                self.netQueue.async { self.finish(r, head) }
            }
        case .bodyDiscarded:
            // A rejection's body is drained. Body-less rejections keep the connection; the others close it.
            if keepAfterDiscard { keepAfterDiscard = false; pump() } else { close() }
        }
    }

    private func afterPrecheck(_ head: HTTPHead, _ early: HTTPResponse?) {
        if closed { return }
        if let early {
            // Refused without reading the body: reply now. With no body the connection can carry on; with one,
            // drain what the client still sends (so it can read the reply), then close.
            let bodyless = head.contentLength == 0
            let keep = bodyless && head.keepAlive && !eof
            parser.continueBody(keep: false)
            keepAfterDiscard = keep
            send(early, keepAlive: keep) { [weak self] in self?.pump() }
            return
        }
        if head.expectContinue && head.contentLength > 0 {
            nw.send(content: Data("HTTP/1.1 100 Continue\r\n\r\n".utf8), completion: .contentProcessed { _ in })
        }
        parser.continueBody(keep: true)
        pump()
    }

    private func finish(_ r: HTTPResponse, _ head: HTTPHead) {
        if closed { return }
        current = nil
        let keep = head.keepAlive && !eof
        send(r, keepAlive: keep) { [weak self] in
            guard let self else { return }
            if keep { self.pump() } else { self.close() }
        }
    }

    private func send(_ r: HTTPResponse, keepAlive: Bool, then: @escaping () -> Void) {
        nw.send(content: r.serialized(keepAlive: keepAlive), completion: .contentProcessed { [weak self] error in
            guard let self else { return }
            self.netQueue.async {
                if error != nil { self.close(); return }
                self.armIdle()
                then()
            }
        })
    }
}
