import CryptoKit
import XCTest
@testable import TallyxCore

/// "Report a problem". The expected bytes are hardcoded: the sealed box vectors were produced by
/// libsodium (the receiving side's library) and the signature by openssl, not by the code under test.
/// The sealed box recipient pair is sk = 0x01..0x20, the ephemeral secret 0x41..0x60.
final class ProblemReportTests: XCTestCase {
    private static func hex(_ s: String) -> Data { ReportSignature.bytes(fromHex: s)! }
    private static let sk = hex("0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20")
    private static let pk = hex("07a37cbc142093c8b755dc1b10e86cb426374ad16aa853ed0bdfc0b2b86d1c7c")
    private static let esk = hex("4142434445464748494a4b4c4d4e4f505152535455565758595a5b5c5d5e5f60")
    private static let signingKey = "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f"
    private static let t0 = Date(timeIntervalSince1970: 1_700_000_000) // 2023-11-14T22:13:20Z
    private static let facts = ReportFacts(version: "1.0.2", platform: "iPhone app; iOS 27.0.0; iPhone18,1")

    private var directory: URL!

    override func setUp() {
        directory = FileManager.default.temporaryDirectory.appendingPathComponent("report-test-\(UUID().uuidString)")
    }

    override func tearDown() {
        try? FileManager.default.removeItem(at: directory)
    }

    func testSealedBoxMatchesLibsodium() throws {
        let message = Data("hello report".utf8)
        XCTAssertEqual(
            ReportSignature.hex(try ReportSeal.sealedBox(message, publicKey: Self.pk, ephemeralSecret: Self.esk)),
            "64b101b1d0be5a8704bd078f9895001fc03e8e9f9522f188dd128d9846d48466a92eb158b9cf7a6152402357f2cf13e39742643b781d5d591c0c90c5")
        let fromLibsodium = Self.hex("85e494cb5ae0cf3fe8aadcfe730c0a154fee73020dd970866fb7e2d6154d2f4d6ca12c8f9408797b3f879ea040861107c32c146735ca79426e81ada1")
        XCTAssertEqual(ReportSeal.openSealedBox(fromLibsodium, publicKey: Self.pk, secretKey: Self.sk), message)
    }

    func testSignatureIsTheKnownAnswer() {
        XCTAssertEqual(
            ReportSignature.sign(signingKeyHex: Self.signingKey, app: "sample", timestamp: 1_700_000_000, body: Data("hello report".utf8)),
            "81f49b14ab7a50f92f1ac8486fddb57916f0a10d474a9db991e39cf341026b3c")
    }

    func testSettingsNeedAllFourValues() {
        let pk = "B6N8vBQgk8i3VdwbEOhstCY3StFqqFPtC9/AsrhtHHw="
        func make(_ endpoint: String?, _ key: String?, _ id: String?, _ hmac: String?) -> ReportSettings? {
            ReportSettings(endpoint: endpoint, publicKeyBase64: key, keyID: id, signingKeyHex: hmac)
        }
        let url = "https://reports.example.test/v1/reports"
        XCTAssertEqual(make(url, pk, "1", Self.signingKey)?.publicKey, Self.pk)
        // What an unset build setting leaves in Info.plist.
        XCTAssertNil(make("", "", "", ""))
        XCTAssertNil(make("", pk, "1", Self.signingKey))
        XCTAssertNil(make(url, "", "1", Self.signingKey))
        XCTAssertNil(make(url, pk, "", Self.signingKey))
        XCTAssertNil(make(url, pk, "1", ""))
        XCTAssertNil(make("http://reports.example.test/v1/reports", pk, "1", Self.signingKey))
    }

    /// The whole privacy claim: the report holds what was typed, the version and the platform.
    func testReportHoldsOnlyWhatTheFormShows() throws {
        let report = ProblemReport(kind: .bug, notes: "It broke", email: " me@example.com ", facts: Self.facts)
        let files = try Self.unzip(report.zip(now: Self.t0))
        XCTAssertEqual(files.keys.sorted(), ["context.json", "notes.md", "report.json"])
        XCTAssertEqual(files["notes.md"], Data("It broke".utf8))
        XCTAssertEqual(try Self.json(files["report.json"]), [
            "schema": "report/2", "app": "tallyx", "appVersion": "1.0.2", "commit": "unknown", "kind": "bug",
            "category": "general", "createdAt": "2023-11-14T22:13:20.000Z", "platform": "iPhone app; iOS 27.0.0; iPhone18,1",
            "email": "me@example.com",
        ] as NSDictionary)
        XCTAssertEqual(try Self.json(files["context.json"]), [
            "version": "1.0.2", "platform": "iPhone app; iOS 27.0.0; iPhone18,1", "recentErrors": [String](),
        ] as NSDictionary)

        let idea = ProblemReport(kind: .feature, notes: "An idea", email: "", facts: Self.facts)
        XCTAssertNil(try Self.json(try Self.unzip(idea.zip(now: Self.t0))["report.json"])["email"])
        XCTAssertEqual(idea.text, "Tallyx idea\nVersion: 1.0.2\nPlatform: iPhone app; iOS 27.0.0; iPhone18,1\n\nAn idea")
    }

    func testSendsASealedSignedEnvelope() async throws {
        var seen: [(URLRequest, Data)] = []
        let reporter = makeReporter { request, body in
            seen.append((request, body))
            return Self.reply(request, 201, #"{"id":"tallyx-4"}"#)
        }
        let result = await reporter.send(ProblemReport(kind: .bug, notes: "It broke", email: "", facts: Self.facts))
        XCTAssertEqual(result, ReportResult(ok: true, message: "Sent. Your report ID is tallyx-4."))
        let (request, body) = try XCTUnwrap(seen.first)
        XCTAssertEqual(request.value(forHTTPHeaderField: "X-Report-App"), "tallyx")
        XCTAssertEqual(request.value(forHTTPHeaderField: "X-Report-Timestamp"), "1700000000")
        XCTAssertNil(body.range(of: Data("It broke".utf8)), "the notes left the phone in the clear")
        let opened = try XCTUnwrap(ReportSeal.openEnvelope(body, publicKey: Self.pk, secretKey: Self.sk))
        XCTAssertEqual(opened.keyID, 2)
        XCTAssertEqual(try Self.unzip(opened.zip)["notes.md"], Data("It broke".utf8))
    }

    func testOfflineReportWaitsSealedAndIsSentLater() async throws {
        let offline = makeReporter { _, _ in throw URLError(.notConnectedToInternet) }
        let result = await offline.send(ProblemReport(kind: .bug, notes: "Later", email: "", facts: Self.facts))
        XCTAssertEqual(result, ReportResult(ok: true, message: "Could not reach the report server. Your report is saved and will be sent later."))
        let names = try FileManager.default.contentsOfDirectory(atPath: directory.path)
        let stored = try Data(contentsOf: directory.appendingPathComponent(try XCTUnwrap(names.first { $0.hasSuffix(".bin") })))
        XCTAssertEqual(stored.prefix(4), Data("RPT1".utf8))
        XCTAssertNil(stored.range(of: Data("Later".utf8)))

        var bodies: [Data] = []
        let online = makeReporter(now: Self.t0.addingTimeInterval(3600)) { request, body in
            bodies.append(body)
            return Self.reply(request, 201, #"{"id":"tallyx-5"}"#)
        }
        await online.flush()
        XCTAssertEqual(bodies, [stored])
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: directory.path), [])
    }

    func testARefusedReportSaysSoAndIsNotKept() async {
        let reporter = makeReporter { request, _ in Self.reply(request, 413, "{}") }
        let result = await reporter.send(ProblemReport(kind: .bug, notes: "x", email: "", facts: Self.facts))
        XCTAssertFalse(result.ok)
        XCTAssertFalse(FileManager.default.fileExists(atPath: directory.path))

        let bad = await reporter.send(ProblemReport(kind: .bug, notes: "x", email: "nope", facts: Self.facts))
        XCTAssertEqual(bad, ReportResult(ok: false, message: "That email address does not look right."))
    }

    func testADailyLimitIsNotCalledAnUnreachableServer() async {
        let reporter = makeReporter { request, _ in Self.reply(request, 429, "{}") }
        let result = await reporter.send(ProblemReport(kind: .bug, notes: "x", email: "", facts: Self.facts))
        XCTAssertEqual(result, ReportResult(ok: true, message: "Too many reports right now. Your report is saved and will be sent later."))
    }

    // MARK: - Helpers

    private func makeReporter(now: Date = t0, transport: @escaping ReportTransport) -> ProblemReporter {
        let settings = ReportSettings(endpoint: "https://reports.example.test/v1/reports",
                                      publicKeyBase64: Self.pk.base64EncodedString(), keyID: "2", signingKeyHex: Self.signingKey)!
        return ProblemReporter(settings: settings, directory: directory, transport: transport, now: { now })
    }

    private static func reply(_ request: URLRequest, _ status: Int, _ body: String) -> (Data, HTTPURLResponse) {
        (Data(body.utf8), HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!)
    }

    private static func json(_ data: Data?) throws -> NSDictionary {
        try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap(data)) as? NSDictionary)
    }

    /// Reads the local headers of a stored zip.
    private static func unzip(_ zip: Data) throws -> [String: Data] {
        let b = [UInt8](zip)
        func u16(_ p: Int) -> Int { Int(b[p]) | Int(b[p + 1]) << 8 }
        var p = 0
        var out: [String: Data] = [:]
        while p + 30 <= b.count, u16(p) == 0x4B50, u16(p + 2) == 0x0403 {
            let size = u16(p + 18) | u16(p + 20) << 16
            let start = p + 30 + u16(p + 26) + u16(p + 28)
            let name = String(decoding: b[(p + 30)..<(p + 30 + u16(p + 26))], as: UTF8.self)
            out[name] = Data(b[start..<(start + size)])
            p = start + size
        }
        return out
    }
}
