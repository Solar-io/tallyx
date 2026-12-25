import Foundation

// MARK: - Lexical notes plain-text extraction (SYNC-001, iOS pull side)
//
// The Tallyx server stores task `notes` as a Lexical rich-text state object
// (`{ root: { children: [...] } }`) — the exact shape the web app writes via
// `buildLexicalStateFromText` and reads via `extractPlainText`
// (`src/components/layout/RightPanel.tsx`). On the iOS pull path the
// previous implementation flattened that object into a raw JSON *string*, so
// web-authored notes displayed as raw JSON on device.
//
// `plainTextFromLexical` mirrors the web `extractPlainText` traversal (hardened
// with a recursion-depth guard and linebreak handling) and returns clean,
// readable text. It is a free function so it can be unit-tested without
// SwiftData. The push side is unchanged: iOS keeps sending a plain string and
// the server normalizes it into this same Lexical shape.

/// Maximum recursion depth when walking inline nodes. Defends against
/// pathological / cyclic-looking nesting in untrusted server payloads. On
/// overflow we stop descending and return the text accumulated so far
/// (never crash).
private let lexicalMaxDepth = 100

/// Extract readable plain text from a decoded Lexical notes value.
///
/// - Parameter value: the `AnyCodable.value` for a task's `notes`. This is one
///   of: `nil`/`NSNull` (no note), a `String` (already plain, or — for
///   back-compat — a serialized Lexical JSON string), or a `[String: Any]`
///   Lexical tree with a `root` key.
/// - Returns: the concatenated readable text, or `nil` when the input is
///   null/empty or produces only whitespace. Never throws, never crashes.
public func plainTextFromLexical(_ value: Any?) -> String? {
    // nil / NSNull -> no note.
    guard let value = value, !(value is NSNull) else { return nil }

    // Already a string: could be plain text, or (back-compat) a serialized
    // Lexical JSON string from a pre-fix iOS build / bare-string server value.
    if let str = value as? String {
        let trimmed = str.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.hasPrefix("{"),
           let data = trimmed.data(using: .utf8),
           let parsed = try? JSONSerialization.jsonObject(with: data),
           let dict = parsed as? [String: Any],
           dict["root"] != nil {
            return extractFromRootDict(dict)
        }
        // Plain string: empty/whitespace -> nil, else pass through as-is.
        return trimmed.isEmpty ? nil : str
    }

    // Main path: a Lexical tree dictionary with a `root` key.
    if let dict = value as? [String: Any] {
        return extractFromRootDict(dict)
    }

    // Anything else (number, bool, array, ...) is not a note.
    return nil
}

/// Walk a `{ root: { children: [...] } }` dictionary into plain text.
/// Returns `nil` when the shape is unusable or the result is empty/whitespace.
private func extractFromRootDict(_ dict: [String: Any]) -> String? {
    guard let root = dict["root"] as? [String: Any],
          let children = root["children"] as? [Any] else {
        return nil
    }

    // One paragraph per top-level block; join with "\n" (mirrors web).
    var paragraphs: [String] = []
    for block in children {
        guard let blockDict = block as? [String: Any] else {
            // NSNull / unexpected block -> empty paragraph (preserves spacing,
            // matching the web `extractPlainText` else-branch).
            paragraphs.append("")
            continue
        }
        if let inline = blockDict["children"] as? [Any] {
            paragraphs.append(walkInline(inline, depth: 0))
        } else if let text = blockDict["text"] as? String {
            paragraphs.append(text)
        } else {
            paragraphs.append("")
        }
    }

    let result = paragraphs.joined(separator: "\n")
    // Empty note == no note (mirrors QuickAddTaskView empty->nil and avoids
    // re-pushing an empty string on the next sync).
    return result.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : result
}

/// Concatenate the text of a list of inline nodes.
/// - `linebreak` nodes emit `"\n"` (a hardened superset of the web behaviour,
///   which returns `""`).
/// - text nodes emit their `text`.
/// - element nodes with `children` recurse (depth-guarded).
/// - everything else emits `""`.
private func walkInline(_ nodes: [Any], depth: Int) -> String {
    if depth >= lexicalMaxDepth { return "" }
    var parts: [String] = []
    for node in nodes {
        guard let nodeDict = node as? [String: Any] else {
            parts.append("")
            continue
        }
        if let type = nodeDict["type"] as? String, type == "linebreak" {
            parts.append("\n")
        } else if let text = nodeDict["text"] as? String {
            parts.append(text)
        } else if let inner = nodeDict["children"] as? [Any] {
            parts.append(walkInline(inner, depth: depth + 1))
        } else {
            parts.append("")
        }
    }
    return parts.joined()
}
