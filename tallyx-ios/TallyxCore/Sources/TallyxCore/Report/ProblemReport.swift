// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 solar.io
//
// "Report a problem" on the iPhone, the same report the web app sends (src/lib/report/report.ts):
// what the person types, the app version, the platform and, unless unticked, the recent entries of the
// error log (AppLog.swift): error types and code positions. No tasks, no screenshot, no error text. A stored zip of report.json, notes.md and
// context.json, sealed to the app's public key (ReportSeal.swift), signed and uploaded
// (ReportUpload.swift), or kept sealed on disk until the server answers.

import Foundation

public enum ReportKind: String, CaseIterable, Sendable {
    case bug
    case feature
}

/// The build's report settings, from the built Info.plist. A build missing any of them sends
/// nothing and only offers "Copy report text".
public struct ReportSettings: Equatable, Sendable {
    public let endpoint: URL
    public let publicKey: Data
    public let keyID: Int
    public let signingKeyHex: String

    public init?(endpoint: String?, publicKeyBase64: String?, keyID: String?, signingKeyHex: String?) {
        func trimmed(_ s: String?) -> String { s?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "" }
        let hex = trimmed(signingKeyHex)
        guard let url = URL(string: trimmed(endpoint)), url.scheme == "https", url.host?.isEmpty == false,
              let key = Data(base64Encoded: trimmed(publicKeyBase64)), key.count == 32,
              let id = Int(trimmed(keyID)), (1...255).contains(id),
              hex.count == 64, ReportSignature.bytes(fromHex: hex) != nil else { return nil }
        self.endpoint = url
        self.publicKey = key
        self.keyID = id
        self.signingKeyHex = hex.lowercased()
    }

    public static func current(bundle: Bundle = .main) -> ReportSettings? {
        func string(_ key: String) -> String? { bundle.object(forInfoDictionaryKey: key) as? String }
        return ReportSettings(endpoint: string("TallyxReportEndpoint"), publicKeyBase64: string("TallyxReportPublicKey"),
                              keyID: string("TallyxReportKeyID"), signingKeyHex: string("TallyxReportSigningKey"))
    }
}

/// The facts attached to every report, shown to the person before anything is sent.
public struct ReportFacts: Equatable, Sendable {
    public var version: String
    public var platform: String

    /// Recent problems from the error log, when the person leaves the box ticked.
    public var errors: [LogEntry]

    public init(version: String, platform: String, errors: [LogEntry] = []) {
        self.version = version
        self.platform = platform
        self.errors = errors
    }

    public static func current(bundle: Bundle = .main) -> ReportFacts {
        var system = utsname()
        uname(&system)
        let machine = withUnsafeBytes(of: &system.machine) { String(decoding: $0.prefix { $0 != 0 }, as: UTF8.self) }
        // In the simulator `machine` is the Mac's; the simulated model is in the environment.
        let model = ProcessInfo.processInfo.environment["SIMULATOR_MODEL_IDENTIFIER"].map { "\($0) simulator" } ?? machine
        let os = ProcessInfo.processInfo.operatingSystemVersion
        return ReportFacts(
            version: bundle.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "unknown",
            platform: "iPhone app; iOS \(os.majorVersion).\(os.minorVersion).\(os.patchVersion); \(model)")
    }

    /// context.json: the same keys the web app sends.
    var context: [String: Any] {
        let recent = errors.map { e -> [String: String] in
            var row = ["at": e.at, "source": e.event.rawValue, "name": e.name ?? e.status.map { "status \($0)" } ?? "Error"]
            row["location"] = e.location
            return row
        }
        return ["version": version, "platform": platform, "recentErrors": recent]
    }

    /// The same, as the form shows it.
    public var preview: String {
        let data = try? JSONSerialization.data(withJSONObject: context, options: [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes])
        return String(decoding: data ?? Data(), as: UTF8.self)
    }
}

public struct ProblemReport: Sendable {
    public var kind: ReportKind
    public var notes: String
    /// Typed by the person, optional. Travels only inside the sealed report.
    public var email: String
    public var facts: ReportFacts

    public init(kind: ReportKind, notes: String, email: String, facts: ReportFacts) {
        self.kind = kind
        self.notes = notes
        self.email = email
        self.facts = facts
    }

    private var trimmedEmail: String { email.trimmingCharacters(in: .whitespacesAndNewlines) }

    /// The text "Copy report text" puts on the clipboard: the same facts a sent report holds.
    public var text: String {
        var lines = ["Tallyx \(kind == .bug ? "problem report" : "idea")", "Version: \(facts.version)", "Platform: \(facts.platform)"]
        if !trimmedEmail.isEmpty { lines.append("Email: \(trimmedEmail)") }
        lines += ["", notes.trimmingCharacters(in: .whitespacesAndNewlines)]
        if !facts.errors.isEmpty { lines += ["", "Recent errors:"] + facts.errors.map { "- \($0.line)" } }
        return lines.joined(separator: "\n")
    }

    var emailIsPlausible: Bool {
        let s = trimmedEmail
        if s.isEmpty { return true }
        return s.utf16.count <= 254 && s.range(of: #"^[^\s@]+@[^\s@]+\.[^\s@]+$"#, options: .regularExpression) != nil
    }

    /// report.json (schema report/2), notes.md and context.json as a stored zip.
    func zip(now: Date) -> Data {
        let date = ISO8601DateFormatter()
        date.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        var manifest: [String: String] = [
            "schema": "report/2", "app": ProblemReporter.app, "appVersion": facts.version, "commit": "unknown",
            "kind": kind.rawValue, "category": "general", "createdAt": date.string(from: now), "platform": facts.platform,
        ]
        if !trimmedEmail.isEmpty { manifest["email"] = trimmedEmail }
        func json(_ object: Any) -> Data {
            (try? JSONSerialization.data(withJSONObject: object, options: [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes])) ?? Data()
        }
        return ReportZip.make([("report.json", json(manifest)), ("notes.md", Data(notes.utf8)), ("context.json", json(facts.context))], modified: now)
    }
}

public struct ReportResult: Equatable, Sendable {
    public let ok: Bool
    public let message: String
}

public final class ProblemReporter {
    static let app = "tallyx"

    private let settings: ReportSettings
    private let outbox: ReportOutbox
    private let transport: ReportTransport
    private let now: () -> Date

    init(settings: ReportSettings, directory: URL, transport: @escaping ReportTransport = ReportUploader.urlSessionTransport,
         now: @escaping () -> Date = Date.init) {
        self.settings = settings
        self.outbox = ReportOutbox(directory: directory, now: now)
        self.transport = transport
        self.now = now
    }

    public convenience init(settings: ReportSettings) {
        let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        self.init(settings: settings, directory: support.appendingPathComponent("report-outbox", isDirectory: true))
    }

    private func attempt(_ envelope: Data) async -> ReportSendResult {
        let upload = ReportUploadConfig(endpoint: settings.endpoint, app: Self.app, signingKeyHex: settings.signingKeyHex)
        return await ReportUploader.send(upload, envelope: envelope, transport: transport, now: now)
    }

    public func send(_ report: ProblemReport) async -> ReportResult {
        guard report.emailIsPlausible else { return ReportResult(ok: false, message: "That email address does not look right.") }
        guard let sealed = try? ReportSeal.envelope(zip: report.zip(now: now()), publicKey: settings.publicKey, keyID: settings.keyID) else {
            return ReportResult(ok: false, message: "Could not prepare the report.")
        }
        switch await attempt(sealed) {
        case .sent(let id, _):
            return ReportResult(ok: true, message: "Sent. Your report ID is \(id).")
        case .rejected(_, _, let message):
            return ReportResult(ok: false, message: message)
        case .retry(let status, let after, let message):
            do {
                try outbox.enqueue(sealed, lastError: message, retryAfter: after)
            } catch {
                return ReportResult(ok: false, message: "Could not send it, or save it to send later. Use Copy report text to keep it.")
            }
            let why = status == nil ? "Could not reach the report server." : message
            return ReportResult(ok: true, message: "\(why) Your report is saved and will be sent later.")
        }
    }

    /// Sends any reports still waiting and due.
    public func flush() async {
        _ = await outbox.flush { await self.attempt($0) }
    }
}

/// A zip with stored (uncompressed) entries and UTF-8 names, laid out like the web reporter's.
enum ReportZip {
    private static let crcTable: [UInt32] = (0..<256).map { n -> UInt32 in
        var c = UInt32(n)
        for _ in 0..<8 { c = c & 1 != 0 ? 0xEDB8_8320 ^ (c >> 1) : c >> 1 }
        return c
    }

    static func crc32(_ data: Data) -> UInt32 {
        var c: UInt32 = 0xFFFF_FFFF
        for b in data { c = crcTable[Int((c ^ UInt32(b)) & 0xFF)] ^ (c >> 8) }
        return c ^ 0xFFFF_FFFF
    }

    private static func le16(_ v: UInt16) -> [UInt8] { [UInt8(v & 0xFF), UInt8(v >> 8)] }
    private static func le32(_ v: UInt32) -> [UInt8] { (0..<4).map { UInt8((v >> (8 * UInt32($0))) & 0xFF) } }

    static func make(_ entries: [(name: String, data: Data)], modified: Date) -> Data {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = TimeZone(identifier: "UTC")!
        let p = cal.dateComponents([.year, .month, .day, .hour, .minute, .second], from: modified)
        let time = UInt16((p.hour! << 11) | (p.minute! << 5) | (p.second! >> 1))
        let date = UInt16((max(0, p.year! - 1980) << 9) | (p.month! << 5) | p.day!)
        var out = Data()
        var central = Data()
        for e in entries {
            let name = Array(e.name.utf8)
            let size = UInt32(e.data.count)
            let crc = crc32(e.data)
            let offset = UInt32(out.count)
            out.append(contentsOf: le32(0x0403_4B50) + le16(20) + le16(0x0800) + le16(0) + le16(time) + le16(date))
            out.append(contentsOf: le32(crc) + le32(size) + le32(size))
            out.append(contentsOf: le16(UInt16(name.count)) + le16(0))
            out.append(contentsOf: name)
            out.append(e.data)
            central.append(contentsOf: le32(0x0201_4B50) + le16(20) + le16(20) + le16(0x0800) + le16(0))
            central.append(contentsOf: le16(time) + le16(date) + le32(crc) + le32(size) + le32(size))
            central.append(contentsOf: le16(UInt16(name.count)) + le16(0) + le16(0) + le16(0) + le16(0))
            central.append(contentsOf: le32(0) + le32(offset))
            central.append(contentsOf: name)
        }
        let start = UInt32(out.count)
        out.append(central)
        out.append(contentsOf: le32(0x0605_4B50) + le16(0) + le16(0) + le16(UInt16(entries.count)) + le16(UInt16(entries.count)))
        out.append(contentsOf: le32(UInt32(central.count)) + le32(start) + le16(0))
        return out
    }
}
