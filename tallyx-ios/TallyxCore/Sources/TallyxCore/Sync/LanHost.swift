import Foundation
import Darwin
import DevsyncCore
import DevsyncClient
import DevsyncHost

/// The Wi-Fi IPv4 address (`en0`), or nil with no Wi-Fi. A pairing code carries it plus the host's port.
public enum WifiAddress {
    public static func current() -> String? {
        var head: UnsafeMutablePointer<ifaddrs>?
        guard getifaddrs(&head) == 0, let first = head else { return nil }
        defer { freeifaddrs(head) }
        var p: UnsafeMutablePointer<ifaddrs>? = first
        while let i = p {
            defer { p = i.pointee.ifa_next }
            guard let sa = i.pointee.ifa_addr, sa.pointee.sa_family == UInt8(AF_INET),
                  String(cString: i.pointee.ifa_name) == "en0",
                  (i.pointee.ifa_flags & UInt32(IFF_UP)) != 0 else { continue }
            var host = [CChar](repeating: 0, count: Int(NI_MAXHOST))
            if getnameinfo(sa, socklen_t(sa.pointee.sa_len), &host, socklen_t(host.count), nil, 0, NI_NUMERICHOST) == 0 {
                return String(cString: host)
            }
        }
        return nil
    }
}

/// The library's LAN host (D_DESIGN 4.7): a devsync `RelayEngine` over this library's own files, an HTTP
/// listener, and a Bonjour advertisement that carries no key material. The phone's own engine talks to the
/// engine through `HostTransport` (in process), so it keeps syncing with the listener stopped. One server
/// object serves both, so every engine call runs on the host's one serial queue.
@MainActor
public final class LanHost {
    public private(set) var server: DevsyncHostServer
    private let engine: RelayEngine
    /// What Bonjour publishes. Nothing in it derives from K.
    public let advertisement: BonjourAdvertisement
    public private(set) var port: Int?
    /// The port this host was asked for, so a new host also gives up on one that is taken.
    private let storedPort: Int?
    private var running = false

    /// - Parameters:
    ///   - directory: `Libraries/<id>/host/`; created if missing.
    ///   - port: the port bound last time (0 = let the system choose). A taken port makes `start()` throw.
    public init(directory: URL, port: Int, bonjourName: String?, origins: [String]) throws {
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let storage = try FileStorage(directory: directory)
        var cfg = RelayConfig()
        cfg.registerLocalOnly = true      // a mailbox is created only from this phone's own copy of K (spec 8.12)
        cfg.corsOrigins = Self.allowed(origins)
        advertisement = Self.advertisement(name: bonjourName)
        engine = RelayEngine(storage: storage, config: cfg)
        storedPort = port > 0 ? port : nil
        server = DevsyncHostServer(engine: engine, bind: nil, port: UInt16(clamping: port), bonjour: advertisement)
    }

    public func registerLocal(_ keys: Keys) throws {
        _ = try server.registerLocal(mailboxId: keys.mailboxId, authKey: keys.authKeyBytes)
    }

    public func applyOrigins(_ origins: [String]) { server.setCorsOrigins(Self.allowed(origins)) }

    /// The Mac app's page origin. It is the same on every Mac, so nobody has to type it in.
    nonisolated public static let macAppOrigin = "tauri://localhost"

    nonisolated private static func allowed(_ origins: [String]) -> [String] { origins + [macAppOrigin] }

    public var isRunning: Bool { running }

    /// The advertisement a started host publishes: protocol version, API path and the app name. Nothing in it
    /// derives from K (spec 8.12).
    nonisolated public static func advertisement(name: String?) -> BonjourAdvertisement {
        BonjourAdvertisement(name: name, app: "tallyx")
    }

    /// Thrown when `stop()` ran while `start()` was still binding; nothing is left listening.
    public struct Superseded: Error {}

    /// Bumped by every `stop()`. A `start()` in flight compares it after each await.
    private var generation = 0
    /// Tests only: how long a bind appears to take, so a stop can land in the middle of it.
    public var bindDelayNanos: UInt64 = 0

    /// Listens and returns the bound port, and whether it differs from the port bound before. A stopped listener
    /// can hold its port for a moment, so the same port is retried for about a second before a new one is taken.
    /// If `stop()` runs while this is awaiting, the server it just bound is stopped again and `Superseded` is thrown.
    @discardableResult
    public func start() async throws -> (port: Int, changed: Bool) {
        if running, let p = port { return (p, false) }
        let gen = generation
        let last = port ?? storedPort
        var lastError: Error?
        for attempt in 0..<6 {
            if let last { server = makeServer(port: last) }     // a server takes its port when it is built
            do {
                let bound = Int(try await server.start())
                if bindDelayNanos > 0 { try? await Task.sleep(nanoseconds: bindDelayNanos) }
                try ensureCurrent(gen)
                port = bound; running = true
                return (bound, false)
            } catch let e as Superseded {
                throw e
            } catch {
                lastError = error
                server.stop()
                if last == nil { throw error }
                if attempt < 5 {
                    try? await Task.sleep(nanoseconds: 200_000_000)
                    try ensureCurrent(gen, stopServer: false)
                }
            }
        }
        // The stored port stays taken: listen on a new one, and the caller tells the user to show the code again.
        server = makeServer(port: 0)
        do {
            let bound = Int(try await server.start())
            if bindDelayNanos > 0 { try? await Task.sleep(nanoseconds: bindDelayNanos) }
            try ensureCurrent(gen)
            port = bound; running = true
            return (bound, true)
        } catch let e as Superseded { throw e } catch { throw lastError ?? error }
    }

    private func ensureCurrent(_ gen: Int, stopServer: Bool = true) throws {
        guard gen == generation else {
            if stopServer { server.stop() }
            running = false
            throw Superseded()
        }
    }

    /// The old server is stopped and idle (the caller finished its cycle first), so two never touch the engine at once.
    private func makeServer(port: Int) -> DevsyncHostServer {
        DevsyncHostServer(engine: engine, bind: nil, port: UInt16(clamping: port), bonjour: advertisement)
    }

    public func stop() {
        generation += 1
        server.stop()
        running = false
    }
}
