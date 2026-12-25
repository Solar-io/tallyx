import Foundation
import DevsyncClient
import DevsyncCore
import CryptoKit

/// The shared relay and its emailed 6-digit code (the web's `gate.ts`). The code yields a token the relay asks
/// for only when a library is first stored there. The token is kept beside the library key, bound to the relay
/// that issued it, and is never put in a backup, a log or a web address.
public enum SharedRelay {
    public static let defaultURL = "https://relay.tallyx.io"

    /// The shared relay's first address, which libraries set up then still record: the same service and data.
    public static let earlierURL = "https://relay.noet.online"

    /// `url` in its normal form, with the shared relay's earlier address read as its present one.
    static func current(_ url: String) -> String {
        let n = normaliseEndpoint(url) ?? url
        return n == earlierURL ? defaultURL : n
    }

    /// The relay this build offers: the Info.plist value (or a DEBUG override), the shared relay when it is
    /// empty, none when it is "off". Nothing is sent to it until the person asks to sync.
    public static func resolve(_ configured: String?) -> String? {
        let v = (configured ?? "").trimmingCharacters(in: .whitespaces)
        if v.lowercased() == "off" { return nil }
        return v.isEmpty ? defaultURL : v
    }

    public struct Info: Equatable, Sendable {
        public var requireGate: Bool
        public var untilSynced: Bool
        public var maxDevices: Int?
        public var retentionDays: Int?
        public var personMaxBytes: Int?
        public var personMaxMailboxes: Int?
        public var domainMaxMailboxes: Int?
    }

    /// The relay refuses a new library past a cap with 507 `person_mailboxes` (per email address) or
    /// `domain_mailboxes` (per email domain).
    public enum LibraryCap: String, Sendable {
        case person = "person_mailboxes"
        case domain = "domain_mailboxes"

        public func message(max: Int?) -> String {
            let limit = max.map { "the limit of \($0)" } ?? "the limit of"
            switch self {
            case .person: return "You have reached \(limit) synced libraries for your email address."
            case .domain: return "Your email domain has reached \(limit) synced libraries."
            }
        }
    }

    /// The cap's message with the relay's announced number, or without one when /v1/info cannot be read.
    static func message(for cap: LibraryCap, relay: String, session: URLSession) async -> String {
        let i = try? await info(relay, session: session)
        return cap.message(max: cap == .person ? i?.personMaxMailboxes : i?.domainMaxMailboxes)
    }

    public struct Failure: Error, Equatable, LocalizedError {
        public let message: String
        public init(_ message: String) { self.message = message }
        public var errorDescription: String? { message }
    }

    public static func info(_ relay: String, session: URLSession = .shared) async throws -> Info {
        let base = try SyncAddress.relay(relay)
        guard let url = URL(string: base + "/v1/info") else { throw Failure("That address is not usable.") }
        let data: Data
        do { data = try await session.data(for: URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData)).0 }
        catch { throw Failure("Could not reach the sync service. Check your connection and try again.") }
        guard let j = try? JSON.parse(data), j["v"]?.safeInt == 1 else { throw Failure("That address is not a Tallyx sync service.") }
        func positive(_ k: String) -> Int? { j[Key(k)]?.safeInt.flatMap { $0 > 0 ? $0 : nil } }
        return Info(requireGate: j["requireGate"]?.boolValue == true, untilSynced: j["delivery"]?.stringValue == "until-synced",
                    maxDevices: positive("maxDevices"), retentionDays: positive("retentionDays"), personMaxBytes: positive("personMaxBytes"),
                    personMaxMailboxes: positive("personMaxMailboxes"), domainMaxMailboxes: positive("domainMaxMailboxes"))
    }

    /// Creates the mailbox of `keys` with proof that this iPhone holds `old` (devsync spec 12.8), which lets a
    /// key change go one over the library limit. The library's client has no field for that.
    static func register(_ keys: Keys, replacing old: Keys, on relay: URL, token: String?, session: URLSession) async throws -> Resp {
        var base = relay.absoluteString
        while base.hasSuffix("/") { base.removeLast() }
        let target = "/v1/m/\(keys.mailboxId)"
        guard isSecureBase(base), let url = URL(string: base + target) else { throw Failure("That address is not usable.") }
        let message = Data("devsync-replaces|\(old.mailboxId)|\(keys.mailboxId)".utf8)
        let proof = b64urlEncode(Data(HMAC<SHA256>.authenticationCode(for: message, using: old.hmacKey)))
        let body = Data(#"{"authKey":"\#(keys.authKey)","replaces":{"mailboxId":"\#(old.mailboxId)","proof":"\#(proof)"}}"#.utf8)
        var time = wallMs()
        var out = Resp(status: 0, body: nil)
        for _ in 0..<2 {
            var req = URLRequest(url: url)
            req.httpMethod = "POST"
            req.httpBody = body
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            if let token, !token.isEmpty { req.setValue(token, forHTTPHeaderField: "X-Devsync-Gate") }
            req.setValue(String(time), forHTTPHeaderField: "X-Devsync-Time")
            req.setValue(signRequest(authKey: keys.authKeyBytes, method: "POST", target: target, time: String(time), body: body),
                         forHTTPHeaderField: "X-Devsync-Sig")
            let (data, response) = try await session.data(for: req)
            out = Resp(status: (response as? HTTPURLResponse)?.statusCode ?? 0, body: try? JSON.parse(data))
            // Section 7.3: a phone with a wrong clock signs again with the relay's time.
            guard out.status == 401, out.error == "time", let now = out.body?["now"]?.safeInt else { break }
            time = now
        }
        return out
    }

    private static func signIn(_ relay: String, _ fields: [(String, String)], _ session: URLSession) async throws -> JSON {
        // The email is named after the address asked, so a library on the earlier one signs in at the present one.
        let base = current(try SyncAddress.relay(relay))
        guard let url = URL(string: base + "/pin-login.php") else { throw Failure("That address is not usable.") }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("1", forHTTPHeaderField: "X-Noet-Pin")
        req.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        var allowed = CharacterSet.alphanumerics
        allowed.insert(charactersIn: "-._~")
        req.httpBody = Data(fields.map { "\($0.0)=\($0.1.addingPercentEncoding(withAllowedCharacters: allowed) ?? "")" }.joined(separator: "&").utf8)
        let answer: JSON
        do { answer = try JSON.parse(try await session.data(for: req).0) }
        catch { throw Failure("Could not reach the sign-in service. Check your connection and try again.") }
        guard answer["ok"]?.boolValue == true else { throw Failure(answer["error"]?.stringValue ?? "That did not work.") }
        return answer
    }

    public static func requestCode(_ relay: String, email: String, session: URLSession = .shared) async throws {
        _ = try await signIn(relay, [("action", "request"), ("email", email.trimmingCharacters(in: .whitespacesAndNewlines))], session)
    }

    public static func verifyCode(_ relay: String, email: String, code: String, session: URLSession = .shared) async throws -> String {
        let a = try await signIn(relay, [("action", "verify"), ("email", email.trimmingCharacters(in: .whitespacesAndNewlines)),
                                         ("pin", code.trimmingCharacters(in: .whitespacesAndNewlines))], session)
        guard let t = a["token"]?.stringValue, !t.isEmpty else { throw Failure("That did not work.") }
        return t
    }
}

/// The token as stored: only ever handed back to `relay`.
struct GateToken: Codable {
    var token: String
    var relay: String
}
