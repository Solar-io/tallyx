import XCTest
import CryptoKit
import TallyxCore

/// D2 parity: the Swift port gives the same answers as the web's real functions. Every expected value
/// comes from `TallyxTests/Fixtures/device-parity.json`, written by `scripts/gen-device-parity.ts`;
/// nothing is recomputed here.
final class DeviceParityTests: XCTestCase {

    static let fixtureURL = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("Fixtures/device-parity.json")

    private func fixture(_ key: String) throws -> [JSON] {
        let doc = try JSON.parse(try Data(contentsOf: Self.fixtureURL))
        return try XCTUnwrap(doc[Key(key)]?.arrayValue, "fixture section \(key)")
    }

    private func calendar(_ tz: String) throws -> Calendar {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = try XCTUnwrap(TimeZone(identifier: tz))
        return c
    }

    private let fallbackNow = ServerDate.parse("2026-11-19T15:00:00.000Z")!

    // MARK: calculateNextDueDate

    func testNextDueDateMatchesWeb() throws {
        let cases = try fixture("nextDueDate")
        XCTAssertEqual(cases.count, 52)
        var nulls = 0
        for c in cases {
            let name = c["name"]!.stringValue! + " [" + c["tz"]!.stringValue! + "]"
            let pattern = try XCTUnwrap(RecurrencePattern(json: c["pattern"]!), name)
            let now = c["now"]?.stringValue.flatMap(ServerDate.parse) ?? fallbackNow
            let calc = RecurrenceCalc(calendar: try calendar(c["tz"]!.stringValue!), now: now)
            let got = calc.nextDueDate(
                currentDueDate: c["due"]?.stringValue,
                completionDate: try XCTUnwrap(ServerDate.parse(c["completedAt"]!.stringValue!)),
                pattern: pattern)
            let want = c["expected"]!.stringValue
            if want == nil { nulls += 1 }
            XCTAssertEqual(got, want, name)
        }
        XCTAssertEqual(nulls, 10, "the fixture holds the null cases (end dates, unknown pattern)")
    }

    // MARK: successor id

    func testSuccessorIdMatchesWeb() throws {
        let cases = try fixture("successorId")
        XCTAssertEqual(cases.count, 6)
        for c in cases {
            let got = successorId(seriesId: c["seriesId"]!.stringValue!, nextDueDate: c["nextDueDate"]!.stringValue!)
            XCTAssertEqual(got, c["expected"]!.stringValue!, c["seriesId"]!.stringValue!)
        }
        XCTAssertEqual(successorId(seriesId: "ser_abc", nextDueDate: "2099-03-09"), "occ_fkyrgawp6pnpkzppu6y4f2mx")
    }

    func testBase32IsRfc4648LowercaseWithoutPadding() {
        XCTAssertEqual(base32(Array("foobar".utf8)), "mzxw6ytboi")
        XCTAssertEqual(base32(Array("fooba".utf8)), "mzxw6ytb")
        XCTAssertEqual(base32(Array("f".utf8)), "my")
        XCTAssertEqual(base32([]), "")
    }

    // MARK: decideSuccessor

    private func decisionJSON(_ d: SuccessorDecision) -> JSON {
        func s(_ v: String?) -> JSON { v.map { .string($0) } ?? .null }
        switch d {
        case .skip(let reason, let next):
            return .object(["spawn": .bool(false), "reason": .string(reason), "nextDueDate": s(next)])
        case .spawn(let next, let f, let id):
            return .object([
                "spawn": .bool(true), "nextDueDate": .string(next), "id": s(id),
                "fields": .object([
                    "title": .string(f.title), "notes": f.notes, "categoryId": s(f.categoryId), "parentTaskId": s(f.parentTaskId),
                    "dueDate": .string(f.dueDate), "dueTime": s(f.dueTime), "duration": f.duration.map { .number(Double($0)) } ?? .null,
                    "priority": s(f.priority), "difficulty": s(f.difficulty), "isImportant": .bool(f.isImportant),
                    "recurrence": f.recurrence, "seriesId": s(f.seriesId), "reminderAt": s(f.reminderAt),
                ]),
            ])
        }
    }

    func testDecideSuccessorMatchesWeb() throws {
        let cases = try fixture("decide")
        XCTAssertEqual(cases.count, 38)
        var spawns = 0
        var reasons = Set<String>()
        for c in cases {
            let name = c["name"]!.stringValue! + " [" + c["tz"]!.stringValue! + "]"
            let before = SuccessorSource(id: c["before"]!["id"]!.stringValue!, values: c["before"]!.objectValue!)
            let rows = c["rows"]!.arrayValue!.map {
                SeriesRow(id: $0["id"]!.stringValue!, dueDate: $0["dueDate"]?.stringValue,
                          isCompleted: $0["isCompleted"]!.boolValue!, isArchived: $0["isArchived"]!.boolValue!)
            }
            let calc = RecurrenceCalc(calendar: try calendar(c["tz"]!.stringValue!), now: fallbackNow)
            let got = decideSuccessor(before, completedAt: try XCTUnwrap(ServerDate.parse(c["completedAt"]!.stringValue!)), rows: rows, calc: calc)
            XCTAssertEqual(decisionJSON(got), c["expected"]!, name)
            if c["expected"]!["spawn"]!.boolValue! { spawns += 1 } else { reasons.insert(c["expected"]!["reason"]!.stringValue!) }
        }
        XCTAssertEqual(spawns, 24)
        XCTAssertEqual(reasons, ["no_recurrence", "series_ended", "end_date_passed", "no_next_date", "has_open_instance", "exists", "legacy_guard"])
    }

    func testIsPristineSuccessorMatchesWeb() throws {
        let cases = try fixture("pristine")
        XCTAssertEqual(cases.count, 14)
        let utc = try calendar("UTC")
        for c in cases {
            let before = SuccessorSource(id: "task_a", values: c["before"]!.objectValue!)
            let successor = SuccessorSource(id: "task_b", values: c["successor"]!.objectValue!)
            XCTAssertEqual(isPristineSuccessor(before, successor, tagsChangedOrAttached: c["hasTags"]!.boolValue!, calendar: utc),
                           c["expected"]!.boolValue!, c["name"]!.stringValue!)
        }
    }

    // MARK: register mapping and materialise normalisation

    func testRegisterMappingAndNormalisationMatchWeb() throws {
        let cases = try fixture("libraries")
        XCTAssertEqual(cases.count, 8)
        var rowCount = 0
        for c in cases {
            let name = c["name"]!.stringValue!
            let state = reviveState(c["state"]!)
            let projected = TaskRegisters.project(state)
            let expected = c["rows"]!.objectValue!
            for coll in ["tasks", "categories", "tags"] {
                let want = expected[Key(coll)]!.objectValue!
                let got = projected[Key(coll)] ?? [:]
                XCTAssertEqual(Set(got.keys), Set(want.keys.map(\.value)), "\(name): \(coll) ids")
                for (id, wantRow) in want {
                    rowCount += 1
                    XCTAssertEqual(got[id.value].map { JSON.object($0) }, wantRow, "\(name): \(coll)/\(id)")
                }
            }
            for pair in c["absent"]!.arrayValue! {
                let coll = pair.arrayValue![0].stringValue!, id = pair.arrayValue![1].stringValue!
                XCTAssertNil(projected[Key(coll)]?[id], "\(name): \(coll)/\(id) must not be materialised")
            }
        }
        XCTAssertEqual(rowCount, 28)
    }

    // MARK: vendored devsync

    /// The Vendor/devsync tree is exactly what scripts/vendor-devsync-swift.sh wrote.
    func testVendoredDevsyncMatchesSha256Sums() throws {
        let dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Vendor/devsync")
        let sums = try String(contentsOf: dir.appendingPathComponent("SHA256SUMS"), encoding: .utf8)
        var listed = Set<String>()
        for line in sums.split(separator: "\n") {
            let parts = line.components(separatedBy: "  ")
            XCTAssertEqual(parts.count, 2, "\(line)")
            let data = try Data(contentsOf: dir.appendingPathComponent(parts[1]))
            XCTAssertEqual(SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined(), parts[0], parts[1])
            listed.insert(parts[1])
        }
        let found = FileManager.default.enumerator(at: dir, includingPropertiesForKeys: [.isRegularFileKey])!
            .compactMap { $0 as? URL }.filter { (try? $0.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true }
            .map { String($0.path.dropFirst(dir.path.count + 1)) }.filter { $0 != "SHA256SUMS" }
        XCTAssertEqual(Set(found), listed, "every vendored file is listed")
        XCTAssertTrue(listed.contains("Sources/DevsyncCore/Merge.swift"))
        let version = try String(contentsOf: dir.appendingPathComponent("VERSION"), encoding: .utf8)
        XCTAssertTrue(version.hasPrefix("devsync f7c058258920ceaf3afa198217f4b4fdee6e6537"))
    }
}
