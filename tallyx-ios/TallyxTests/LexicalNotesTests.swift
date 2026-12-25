import XCTest
import TallyxCore
@testable import Tallyx

/// Unit tests for `plainTextFromLexical` — the SYNC-001 iOS pull-side fix that
/// turns the server's Lexical notes object (`{ root: ... }`) into clean display
/// text instead of dumping raw JSON. Mirrors the web `extractPlainText`
/// traversal (`src/components/layout/RightPanel.tsx:74-100`) and its
/// inverse `buildLexicalStateFromText` (`:102-133`).
///
/// The core safety guarantee under test: extraction NEVER crashes on malformed
/// or unexpected shapes — it degrades to `nil` / partial text.
final class LexicalNotesTests: XCTestCase {

    // MARK: - Fixtures (exact canonical shape from SYNC-001_FIX_PLAN.md §1)

    /// A single text node.
    private func textNode(_ text: String) -> [String: Any] {
        [
            "type": "text",
            "text": text,
            "detail": 0,
            "format": 0,
            "mode": "normal",
            "style": "",
            "version": 1
        ]
    }

    /// A paragraph block. Empty line -> `children: []` (mirrors the web rule).
    private func paragraph(_ text: String?) -> [String: Any] {
        [
            "type": "paragraph",
            "format": "",
            "indent": 0,
            "version": 1,
            "direction": "ltr",
            "children": text.map { [textNode($0)] } ?? []
        ]
    }

    /// Build the canonical `{ root: ... }` object for the given lines, exactly as
    /// the server's `buildLexicalStateFromText` would (one paragraph per line).
    private func lexical(lines: [String?]) -> [String: Any] {
        [
            "root": [
                "type": "root",
                "format": "",
                "indent": 0,
                "version": 1,
                "direction": "ltr",
                "children": lines.map { paragraph($0) }
            ]
        ]
    }

    /// The exact canonical single-paragraph object from the fix plan for "buy milk".
    private var buyMilkCanonical: [String: Any] { lexical(lines: ["buy milk"]) }

    // MARK: - Happy path

    func testSingleParagraphExtraction() {
        XCTAssertEqual(plainTextFromLexical(buyMilkCanonical), "buy milk")
    }

    func testMultiParagraphJoinedWithNewline() {
        let obj = lexical(lines: ["first line", "second line"])
        XCTAssertEqual(plainTextFromLexical(obj), "first line\nsecond line")
    }

    func testEmptyParagraphInMiddlePreservedAsBlankLine() {
        // "a\n\nb" round-trips: 3 paragraphs, middle one empty.
        let obj = lexical(lines: ["a", nil, "b"])
        XCTAssertEqual(plainTextFromLexical(obj), "a\n\nb")
    }

    // MARK: - Linebreak nodes

    func testLinebreakNodeEmitsNewline() {
        let root: [String: Any] = [
            "root": [
                "type": "root",
                "children": [
                    [
                        "type": "paragraph",
                        "children": [
                            textNode("line one"),
                            ["type": "linebreak", "version": 1],
                            textNode("line two")
                        ]
                    ]
                ]
            ]
        ]
        XCTAssertEqual(plainTextFromLexical(root), "line one\nline two")
    }

    // MARK: - String passthrough (back-compat branch)

    func testPlainStringPassesThrough() {
        XCTAssertEqual(plainTextFromLexical("just a plain note"), "just a plain note")
    }

    func testSerializedLexicalStringIsExtracted() {
        // A pre-fix iOS build stored the notes as a serialized Lexical JSON string.
        let data = try! JSONSerialization.data(withJSONObject: buyMilkCanonical)
        let jsonString = String(data: data, encoding: .utf8)!
        XCTAssertEqual(plainTextFromLexical(jsonString), "buy milk")
    }

    // MARK: - nil / empty -> nil

    func testNilReturnsNil() {
        XCTAssertNil(plainTextFromLexical(nil))
    }

    func testNSNullReturnsNil() {
        XCTAssertNil(plainTextFromLexical(NSNull()))
    }

    func testEmptyStringReturnsNil() {
        XCTAssertNil(plainTextFromLexical(""))
    }

    func testWhitespaceOnlyStringReturnsNil() {
        XCTAssertNil(plainTextFromLexical("   \n  "))
    }

    func testEmptyRootReturnsNil() {
        let obj = lexical(lines: [nil]) // single empty paragraph
        XCTAssertNil(plainTextFromLexical(obj))
    }

    func testRootWithNoChildrenKeyReturnsNil() {
        let obj: [String: Any] = ["root": ["type": "root"]]
        XCTAssertNil(plainTextFromLexical(obj))
    }

    // MARK: - Malformed / unexpected shapes must NOT crash

    func testMissingRootKeyReturnsNil() {
        XCTAssertNil(plainTextFromLexical(["notRoot": 123]))
    }

    func testChildrenNotAnArrayReturnsNil() {
        let obj: [String: Any] = ["root": ["children": "not an array"]]
        XCTAssertNil(plainTextFromLexical(obj))
    }

    func testTextNodeWithoutTextKeyDegradesGracefully() {
        let obj: [String: Any] = [
            "root": [
                "children": [
                    ["type": "paragraph", "children": [["type": "text", "version": 1]]]
                ]
            ]
        ]
        // No text -> empty paragraph -> empty result -> nil (never crashes).
        XCTAssertNil(plainTextFromLexical(obj))
    }

    func testNSNullBlockIsTreatedAsEmptyParagraph() {
        let obj: [String: Any] = [
            "root": [
                "children": [
                    NSNull(),
                    ["type": "paragraph", "children": [textNode("after null")]]
                ]
            ]
        ]
        XCTAssertEqual(plainTextFromLexical(obj), "\nafter null")
    }

    func testNonDictValueReturnsNil() {
        XCTAssertNil(plainTextFromLexical(42))
        XCTAssertNil(plainTextFromLexical(true))
        XCTAssertNil(plainTextFromLexical([1, 2, 3]))
    }

    func testDeeplyNestedChildrenDoNotCrash() {
        // Build ~500 levels of nested `children` — exceeds the depth guard (100)
        // without crashing; extraction just stops descending.
        var node: [String: Any] = ["type": "text", "text": "deep"]
        for _ in 0..<500 {
            node = ["type": "element", "children": [node]]
        }
        let obj: [String: Any] = [
            "root": ["children": [["type": "paragraph", "children": [node]]]]
        ]
        // Must return without crashing (value is irrelevant — depth-capped).
        _ = plainTextFromLexical(obj)
    }

    // MARK: - Round-trip coherence (SYNC-001 core guarantee)

    /// A note typed on iOS -> pushed as a string -> server wraps to canonical
    /// Lexical -> pulled back -> extraction returns the original text.
    func testRoundTripStringThroughCanonicalLexical() {
        let original = "remember to water the plants"
        // Server normalization: one paragraph per \n-split line.
        let lines = original.components(separatedBy: "\n").map { Optional($0) }
        let serverObject = lexical(lines: lines)
        XCTAssertEqual(plainTextFromLexical(serverObject), original)
    }

    func testMultiLineRoundTrip() {
        let original = "line 1\nline 2\nline 3"
        let lines = original.components(separatedBy: "\n").map { Optional($0) }
        let serverObject = lexical(lines: lines)
        XCTAssertEqual(plainTextFromLexical(serverObject), original)
    }
}

/// Verifies the fix flows through the sync pull path: a `TaskDTO` carrying a
/// canonical Lexical `notes` object lands on `entity.notes` as clean text, and
/// that a second identical pull is idempotent (UX-002 regression guard).
@MainActor
final class LexicalNotesSyncTests: XCTestCase {

    private func makeTaskDTO(notes: Any) -> TaskDTO {
        let dict: [String: Any] = [
            "id": "t1",
            "title": "Task",
            "notes": notes,
            "priority": "none",
            "isImportant": false,
            "isCompleted": false,
            "isArchived": false,
            "sortOrder": 0,
            "userId": "user-1",
            "createdAt": "2026-01-01T00:00:00Z",
            "updatedAt": "2026-01-01T00:00:00Z"
        ]
        let data = try! JSONSerialization.data(withJSONObject: dict)
        return try! JSONDecoder().decode(TaskDTO.self, from: data)
    }

    private func canonicalLexical(_ text: String) -> [String: Any] {
        [
            "root": [
                "type": "root", "format": "", "indent": 0, "version": 1, "direction": "ltr",
                "children": [[
                    "type": "paragraph", "format": "", "indent": 0, "version": 1, "direction": "ltr",
                    "children": [[
                        "type": "text", "text": text, "detail": 0, "format": 0,
                        "mode": "normal", "style": "", "version": 1
                    ]]
                ]]
            ]
        ]
    }

    func testUpdateEntitySetsCleanNotesFromLexicalObject() {
        let repo = TaskRepository.shared
        let dto = makeTaskDTO(notes: canonicalLexical("buy milk"))
        let entity = TaskEntity(title: "placeholder")

        let changed = repo.updateEntity(entity, from: dto)
        XCTAssertTrue(changed)
        XCTAssertEqual(entity.notes, "buy milk",
                       "Pulled Lexical notes must become clean display text, not raw JSON")
    }

    func testSecondIdenticalPullIsNoOp() {
        let repo = TaskRepository.shared
        let dto = makeTaskDTO(notes: canonicalLexical("buy milk"))
        let entity = TaskEntity(title: "placeholder")

        repo.updateEntity(entity, from: dto)
        let stamp = entity.lastSyncedAt

        let changed = repo.updateEntity(entity, from: dto)
        XCTAssertFalse(changed, "Deterministic extraction -> second identical pull must be a no-op")
        XCTAssertEqual(entity.lastSyncedAt, stamp, "lastSyncedAt must not be re-stamped (UX-002)")
    }
}
