import Foundation

/// A library's sync settings. Nothing secret: K lives in the Keychain (`LibraryKeyStore`).
public struct LibrarySyncConfig: Codable, Equatable, Sendable {
    /// The relay base URL, normalised. nil = no relay transport.
    public var relayURL: String?
    /// This iPhone hosts the library on the local network.
    public var lanHosting: Bool
    /// The port the host bound the first time, reused so codes shown earlier stay valid.
    public var lanPort: Int?
    /// This iPhone is a client of another device's LAN host (`host:port` from a pairing code). Ignored while hosting.
    public var lanPeer: String?
    /// Web app origins the host answers (CORS). Empty by default.
    public var webOrigins: [String]
    /// The library key was changed elsewhere (`mailboxGone`), or this install was restored from a backup: pair again.
    public var needsRepair: Bool
    /// A relay the person chose under Advanced. A pairing code never sets it: the emailed code is signed in
    /// to this one or the build's own, never to whatever a scanned code names.
    public var chosenRelayURL: String?

    public init(relayURL: String? = nil, lanHosting: Bool = false, lanPort: Int? = nil, lanPeer: String? = nil,
                webOrigins: [String] = [], needsRepair: Bool = false) {
        self.relayURL = relayURL; self.lanHosting = lanHosting; self.lanPort = lanPort; self.lanPeer = lanPeer
        self.webOrigins = webOrigins; self.needsRepair = needsRepair
    }
}

public final class LibrarySyncConfigStore {
    private let defaults: UserDefaults
    public static let keyPrefix = "tallyx.sync."
    public init(defaults: UserDefaults = .standard) { self.defaults = defaults }

    public func load(_ libraryId: String) -> LibrarySyncConfig {
        defaults.data(forKey: Self.keyPrefix + libraryId).flatMap { try? JSONDecoder().decode(LibrarySyncConfig.self, from: $0) }
            ?? LibrarySyncConfig()
    }
    public func save(_ c: LibrarySyncConfig, _ libraryId: String) {
        defaults.set(try? JSONEncoder().encode(c), forKey: Self.keyPrefix + libraryId)
    }
    public func remove(_ libraryId: String) { defaults.removeObject(forKey: Self.keyPrefix + libraryId) }
}

// MARK: - Address policy

public enum SyncAddressError: Error, Equatable, LocalizedError {
    case relayInvalid, relayInsecure, lanInvalid, originInvalid

    public var errorDescription: String? {
        switch self {
        case .relayInvalid: return "That is not a valid relay address."
        case .relayInsecure: return "The relay address must start with https:// (http:// is only allowed for a relay on this iPhone)."
        case .lanInvalid: return "That is not a valid local network address."
        case .originInvalid: return "A web app address looks like https://tasks.example.com or http://localhost:3000."
        }
    }
}

public enum SyncAddress {
    /// The relay URL Tallyx will talk to, normalised: https, or http to a loopback host only (a relay is told
    /// the authKey when a mailbox is created), no user name or password.
    public static func relay(_ raw: String) throws -> String {
        let t = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let c = URLComponents(string: t), let scheme = c.scheme?.lowercased(), let host = c.host, !host.isEmpty else {
            throw SyncAddressError.relayInvalid
        }
        guard scheme == "http" || scheme == "https" else { throw SyncAddressError.relayInsecure }
        guard c.query == nil, c.fragment == nil else { throw SyncAddressError.relayInvalid }
        guard isSecureBase(t), let n = normaliseEndpoint(t) else { throw SyncAddressError.relayInsecure }
        return n
    }

    /// `host:port` as carried by a pairing code: an IPv4 address or a host name, and a port.
    public static func lan(_ raw: String) throws -> String {
        let t = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let i = t.lastIndex(of: ":") else { throw SyncAddressError.lanInvalid }
        let host = String(t[..<i]), port = String(t[t.index(after: i)...])
        guard !host.isEmpty, let p = Int(port), (1...65535).contains(p),
              host.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "." || $0 == "-") }) else { throw SyncAddressError.lanInvalid }
        return "\(host):\(p)"
    }

    /// A browser origin: scheme://host[:port], nothing else.
    public static func origin(_ raw: String) throws -> String {
        let t = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let c = URLComponents(string: t), let scheme = c.scheme?.lowercased(), scheme == "http" || scheme == "https",
              let host = c.host?.lowercased(), !host.isEmpty, c.user == nil, c.query == nil, c.fragment == nil,
              c.path.isEmpty || c.path == "/" else { throw SyncAddressError.originInvalid }
        var out = "\(scheme)://\(host.contains(":") ? "[\(host)]" : host)"
        if let port = c.port { out += ":\(port)" }
        return out
    }
}
