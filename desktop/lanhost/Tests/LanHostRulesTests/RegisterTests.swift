// A properly signed register for a library this host does not hold, coming from this Mac (which is how
// everything behind an https proxy looks). Two rules refuse it, and each is shown to do so alone.
//   swift test --package-path desktop/lanhost
import DevsyncCore
import DevsyncHost
import Foundation
import LanHostRules
import XCTest

final class RegisterTests: XCTestCase {
    private var directory: URL!

    override func setUpWithError() throws {
        directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    }

    override func tearDownWithError() throws {
        try FileManager.default.removeItem(at: directory)
    }

    private let owned = String(repeating: "A", count: 22)
    private let stranger = String(repeating: "S", count: 22)

    /// The library the app registered, and an engine with the host's rules.
    private func host(_ change: (inout RelayConfig) -> Void = { _ in }) throws -> RelayEngine {
        var config = lanHostConfig(origins: ["https://tasks.example.test"])
        change(&config)
        let engine = RelayEngine(storage: try FileStorage(directory: directory), config: config)
        _ = try engine.registerLocal(mailboxId: owned, authKey: Data(repeating: 1, count: 32))
        return engine
    }

    private func register(_ engine: RelayEngine, _ mailbox: String) -> (Int, String) {
        let key = Data(repeating: 9, count: 32)
        let body = Data("{\"authKey\":\"\(b64urlEncode(key))\"}".utf8)
        let target = "/v1/m/\(mailbox)"
        let time = String(Int(Date().timeIntervalSince1970 * 1000))
        let head = HTTPHead(method: "POST", target: target, headers: [
            "origin": "https://tasks.example.test", "x-devsync-time": time,
            "x-devsync-sig": signRequest(authKey: key, method: "POST", target: target, time: time, body: body),
        ], remote: "127.0.0.1")
        let response = engine.process(head, body: body)
        return (response.status, String(decoding: response.body, as: UTF8.self))
    }

    func testTheSecondLibraryIsRefusedByTheMailboxLimitWithoutTheRateRule() throws {
        let (status, body) = register(try host { $0.rateCreatesPerHour = 10 }, stranger)
        XCTAssertEqual(status, 507)
        XCTAssertEqual(body, "{\"error\":\"quota\"}")
    }

    func testTheHostsRulesRefuseItEvenWhenItsOwnLibraryIsGone() throws {
        let engine = try host()
        XCTAssertEqual(register(engine, stranger).0, 429)
        // deleted or lapsed: the mailbox limit no longer stands in the way, the creation rule still does
        XCTAssertTrue(try engine.deleteLocal(mailboxId: owned))
        XCTAssertEqual(register(engine, stranger).0, 429)
    }

    /// The control: the request above is good, and a host without either rule takes it.
    func testTheSameRequestIsAcceptedWhenNeitherRuleApplies() throws {
        let engine = try host { $0.maxMailboxes = 2; $0.rateCreatesPerHour = 10 }
        XCTAssertEqual(register(engine, stranger).0, 201)
    }
}
