// Canonical JSON (RFC 8785 as realised by JavaScript, spec section 1) and the JSON value model.
// Port of ts/src/canon.ts. Object keys sort in UTF-16 code unit order; numbers use ES Number::toString.
import Foundation

/// A string compared and hashed by its exact UTF-8 bytes. Swift's `String ==` treats canonically equivalent
/// strings ("e" + U+0301 and U+00E9) as equal; the protocol forbids normalisation, so every wire name
/// (collection, record id, register, device id) is keyed by `Key`. Ordering is UTF-16 code unit order.
public struct Key: Hashable, Comparable, ExpressibleByStringLiteral, CustomStringConvertible, Sendable {
    public let value: String
    public init(_ v: String) { value = v }
    public init(stringLiteral v: String) { value = v }
    public var description: String { value }
    public static func == (a: Key, b: Key) -> Bool { a.value.utf8.elementsEqual(b.value.utf8) }
    public func hash(into h: inout Hasher) { for b in value.utf8 { h.combine(b) } }
    public static func < (a: Key, b: Key) -> Bool { utf16Less(a.value, b.value) }
}

/// String order of spec section 1: UTF-16 code unit order (JavaScript `<`).
public func utf16Less(_ a: String, _ b: String) -> Bool { a.utf16.lexicographicallyPrecedes(b.utf16) }
/// Exact (non-normalising) string equality.
public func exactEqual(_ a: String, _ b: String) -> Bool { a.utf8.elementsEqual(b.utf8) }

public enum JSON: Equatable, Sendable {
    case null
    case bool(Bool)
    case number(Double)
    case string(String)
    case array([JSON])
    case object([Key: JSON])

    public subscript(key: Key) -> JSON? {
        if case .object(let o) = self { return o[key] }
        return nil
    }
    public var stringValue: String? { if case .string(let s) = self { return s }; return nil }
    public var boolValue: Bool? { if case .bool(let b) = self { return b }; return nil }
    public var numberValue: Double? { if case .number(let n) = self { return n }; return nil }
    public var arrayValue: [JSON]? { if case .array(let a) = self { return a }; return nil }
    public var objectValue: [Key: JSON]? { if case .object(let o) = self { return o }; return nil }
    /// Number as Int when it is a safe integer (|n| <= 2^53 - 1).
    public var safeInt: Int? {
        guard case .number(let n) = self, n == n.rounded(), abs(n) <= 9007199254740991 else { return nil }
        return Int(n)
    }

    public static func parse(_ text: String) throws -> JSON {
        var p = JSONParser(Array(text.utf8))
        return try p.parseDocument()
    }
    /// Parse UTF-8 bytes; invalid UTF-8 is an error.
    public static func parse(_ data: Data) throws -> JSON {
        guard let s = String(data: data, encoding: .utf8) else { throw DevsyncError("invalid utf-8") }
        return try parse(s)
    }
}

// ---- parser (RFC 8259; JS JSON.parse semantics: duplicate keys keep the last) ----
struct JSONParser {
    let b: [UInt8]
    var i = 0
    init(_ bytes: [UInt8]) { b = bytes }

    mutating func parseDocument() throws -> JSON {
        ws()
        let v = try value(depth: 0)
        ws()
        if i != b.count { throw DevsyncError("trailing characters") }
        return v
    }

    mutating func ws() { while i < b.count, b[i] == 0x20 || b[i] == 0x0a || b[i] == 0x0d || b[i] == 0x09 { i += 1 } }

    mutating func value(depth: Int) throws -> JSON {
        if depth > 512 { throw DevsyncError("too deep") }
        guard i < b.count else { throw DevsyncError("unexpected end") }
        switch b[i] {
        case UInt8(ascii: "{"):
            i += 1
            var o = [Key: JSON]()
            ws()
            if i < b.count, b[i] == UInt8(ascii: "}") { i += 1; return .object(o) }
            while true {
                ws()
                guard i < b.count, b[i] == UInt8(ascii: "\"") else { throw DevsyncError("expected key") }
                let k = try string()
                ws()
                guard i < b.count, b[i] == UInt8(ascii: ":") else { throw DevsyncError("expected :") }
                i += 1
                ws()
                o[Key(k)] = try value(depth: depth + 1)
                ws()
                guard i < b.count else { throw DevsyncError("unexpected end") }
                if b[i] == UInt8(ascii: ",") { i += 1; continue }
                if b[i] == UInt8(ascii: "}") { i += 1; return .object(o) }
                throw DevsyncError("expected , or }")
            }
        case UInt8(ascii: "["):
            i += 1
            var a = [JSON]()
            ws()
            if i < b.count, b[i] == UInt8(ascii: "]") { i += 1; return .array(a) }
            while true {
                ws()
                a.append(try value(depth: depth + 1))
                ws()
                guard i < b.count else { throw DevsyncError("unexpected end") }
                if b[i] == UInt8(ascii: ",") { i += 1; continue }
                if b[i] == UInt8(ascii: "]") { i += 1; return .array(a) }
                throw DevsyncError("expected , or ]")
            }
        case UInt8(ascii: "\""):
            return .string(try string())
        case UInt8(ascii: "t"): try lit("true"); return .bool(true)
        case UInt8(ascii: "f"): try lit("false"); return .bool(false)
        case UInt8(ascii: "n"): try lit("null"); return .null
        default: return try number()
        }
    }

    mutating func lit(_ s: String) throws {
        let u = Array(s.utf8)
        guard i + u.count <= b.count, Array(b[i..<i + u.count]) == u else { throw DevsyncError("bad literal") }
        i += u.count
    }

    mutating func number() throws -> JSON {
        let start = i
        func digit(_ x: UInt8) -> Bool { x >= 48 && x <= 57 }
        if i < b.count, b[i] == UInt8(ascii: "-") { i += 1 }
        guard i < b.count, digit(b[i]) else { throw DevsyncError("bad number") }
        if b[i] == 48 { i += 1 } else { while i < b.count, digit(b[i]) { i += 1 } }
        if i < b.count, b[i] == UInt8(ascii: ".") {
            i += 1
            guard i < b.count, digit(b[i]) else { throw DevsyncError("bad number") }
            while i < b.count, digit(b[i]) { i += 1 }
        }
        if i < b.count, b[i] == UInt8(ascii: "e") || b[i] == UInt8(ascii: "E") {
            i += 1
            if i < b.count, b[i] == UInt8(ascii: "+") || b[i] == UInt8(ascii: "-") { i += 1 }
            guard i < b.count, digit(b[i]) else { throw DevsyncError("bad number") }
            while i < b.count, digit(b[i]) { i += 1 }
        }
        guard let d = Double(String(decoding: b[start..<i], as: UTF8.self)), d.isFinite else { throw DevsyncError("bad number") }
        return .number(d)
    }

    mutating func hex4() throws -> UInt32 {
        guard i + 4 <= b.count else { throw DevsyncError("bad escape") }
        var v: UInt32 = 0
        for _ in 0..<4 {
            let c = b[i]
            let n: UInt32
            switch c {
            case 48...57: n = UInt32(c) - 48
            case 97...102: n = UInt32(c) - 87
            case 65...70: n = UInt32(c) - 55
            default: throw DevsyncError("bad escape")
            }
            v = v << 4 | n
            i += 1
        }
        return v
    }

    /// An unpaired surrogate escape is malformed (spec 1): it throws, and is never replaced with U+FFFD.
    mutating func string() throws -> String {
        i += 1  // opening quote
        var out = [UInt8]()
        func put(_ s: UInt32) {
            out.append(contentsOf: Array(String(Unicode.Scalar(s) ?? "\u{FFFD}").utf8))
        }
        while true {
            guard i < b.count else { throw DevsyncError("unterminated string") }
            let c = b[i]
            if c == UInt8(ascii: "\"") { i += 1; break }
            if c < 0x20 { throw DevsyncError("control char in string") }
            if c != UInt8(ascii: "\\") { out.append(c); i += 1; continue }
            i += 1
            guard i < b.count else { throw DevsyncError("bad escape") }
            let e = b[i]
            i += 1
            switch e {
            case UInt8(ascii: "\""): out.append(0x22)
            case UInt8(ascii: "\\"): out.append(0x5c)
            case UInt8(ascii: "/"): out.append(0x2f)
            case UInt8(ascii: "b"): out.append(0x08)
            case UInt8(ascii: "f"): out.append(0x0c)
            case UInt8(ascii: "n"): out.append(0x0a)
            case UInt8(ascii: "r"): out.append(0x0d)
            case UInt8(ascii: "t"): out.append(0x09)
            case UInt8(ascii: "u"):
                let u = try hex4()
                if u >= 0xD800 && u <= 0xDBFF {
                    guard i + 6 <= b.count, b[i] == UInt8(ascii: "\\"), b[i + 1] == UInt8(ascii: "u") else {
                        throw DevsyncError("lone surrogate")
                    }
                    i += 2
                    let lo = try hex4()
                    guard lo >= 0xDC00 && lo <= 0xDFFF else { throw DevsyncError("lone surrogate") }
                    put(0x10000 + ((u - 0xD800) << 10) + (lo - 0xDC00))
                } else if u >= 0xDC00 && u <= 0xDFFF {
                    throw DevsyncError("lone surrogate")
                } else { put(u) }
            default: throw DevsyncError("bad escape")
            }
        }
        return String(decoding: out, as: UTF8.self)
    }
}

// ---- canonical serialisation ----

/// JSON.stringify string quoting: escape ", \, the C0 controls (short forms for \b \f \n \r \t, otherwise \u00xx lowercase).
func quoteJSON(_ s: String) -> String {
    var out = "\""
    for u in s.unicodeScalars {
        switch u {
        case "\"": out += "\\\""
        case "\\": out += "\\\\"
        case "\u{08}": out += "\\b"
        case "\u{0C}": out += "\\f"
        case "\n": out += "\\n"
        case "\r": out += "\\r"
        case "\t": out += "\\t"
        default:
            if u.value < 0x20 {
                let h = String(u.value, radix: 16)
                out += "\\u" + String(repeating: "0", count: 4 - h.count) + h
            } else { out.unicodeScalars.append(u) }
        }
    }
    return out + "\""
}

/// ECMAScript Number::toString(10) for a finite double (-0 prints "0").
public func esNumber(_ v: Double) -> String {
    if v == 0 { return "0" }
    if !v.isFinite { return "null" }  // JSON.stringify; unreachable through JSON.parse
    let neg = v < 0
    // Swift's description yields the shortest round-trip digits; re-lay them out by the ES rules.
    let desc = "\(abs(v))"
    var mant = desc
    var exp = 0
    if let ei = desc.firstIndex(where: { $0 == "e" || $0 == "E" }) {
        mant = String(desc[desc.startIndex..<ei])
        exp = Int(desc[desc.index(after: ei)...])!
    }
    var intPart = mant
    var frac = ""
    if let di = mant.firstIndex(of: ".") {
        intPart = String(mant[mant.startIndex..<di])
        frac = String(mant[mant.index(after: di)...])
    }
    var digits = Array(intPart + frac)
    var n = intPart.count + exp  // value = 0.digits x 10^n
    while let f = digits.first, f == "0" { digits.removeFirst(); n -= 1 }
    while let l = digits.last, l == "0" { digits.removeLast() }
    let k = digits.count
    let s = String(digits)
    var out: String
    if k <= n && n <= 21 {
        out = s + String(repeating: "0", count: n - k)
    } else if 0 < n && n <= 21 {
        out = String(digits[0..<n]) + "." + String(digits[n...])
    } else if -6 < n && n <= 0 {
        out = "0." + String(repeating: "0", count: -n) + s
    } else {
        let e = n - 1
        let es = (e < 0 ? "-" : "+") + String(abs(e))
        out = k == 1 ? s + "e" + es : String(digits[0]) + "." + String(digits[1...]) + "e" + es
    }
    return neg ? "-" + out : out
}

public func canonicalJson(_ v: JSON) -> String {
    switch v {
    case .null: return "null"
    case .bool(let b): return b ? "true" : "false"
    case .number(let n): return esNumber(n)
    case .string(let s): return quoteJSON(s)
    case .array(let a): return "[" + a.map(canonicalJson).joined(separator: ",") + "]"
    case .object(let o):
        return "{" + o.keys.sorted().map { quoteJSON($0.value) + ":" + canonicalJson(o[$0]!) }.joined(separator: ",") + "}"
    }
}
