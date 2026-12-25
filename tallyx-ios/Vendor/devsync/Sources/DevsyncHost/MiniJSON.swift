// A strict JSON reader for request bodies, shaped like PHP's `json_decode($body, true, 16)` as relay.php uses it:
// integers stay integers (so `"dseq":1.0` is not an int), nesting deeper than 16 is an error, invalid UTF-8 and lone
// surrogate escapes are errors, duplicate keys keep the last. DevsyncCore's JSON model collapses ints into doubles,
// so the host keeps its own small reader.
import Foundation

enum JV: Equatable {
    case null
    case bool(Bool)
    case int(Int)
    case double(Double)
    case string(String)
    case array([JV])
    case object([String: JV])

    var string: String? { if case .string(let s) = self { return s }; return nil }
    var int: Int? { if case .int(let i) = self { return i }; return nil }
    var object: [String: JV]? { if case .object(let o) = self { return o }; return nil }
}

struct MiniJSON {
    static let maxDepth = 16

    /// The top-level value, or nil on any syntax error.
    static func parse(_ data: Data) -> JV? {
        var p = MiniJSON(Array(data))
        guard let v = p.value(depth: 1) else { return nil }
        p.ws()
        return p.i == p.b.count ? v : nil
    }

    /// The body as a JSON object (what relay.php calls `ds_body_json`), or nil.
    static func parseObject(_ data: Data) -> [String: JV]? { parse(data)?.object }

    private let b: [UInt8]
    private var i = 0
    private init(_ bytes: [UInt8]) { b = bytes }

    private mutating func ws() { while i < b.count, b[i] == 0x20 || b[i] == 0x0a || b[i] == 0x0d || b[i] == 0x09 { i += 1 } }

    private mutating func value(depth: Int) -> JV? {
        ws()
        guard i < b.count else { return nil }
        switch b[i] {
        case UInt8(ascii: "{"):
            if depth > MiniJSON.maxDepth { return nil }
            i += 1
            var o = [String: JV]()
            ws()
            if i < b.count, b[i] == UInt8(ascii: "}") { i += 1; return .object(o) }
            while true {
                ws()
                guard i < b.count, b[i] == UInt8(ascii: "\""), let k = string() else { return nil }
                ws()
                guard i < b.count, b[i] == UInt8(ascii: ":") else { return nil }
                i += 1
                guard let v = value(depth: depth + 1) else { return nil }
                o[k] = v
                ws()
                guard i < b.count else { return nil }
                if b[i] == UInt8(ascii: ",") { i += 1; continue }
                if b[i] == UInt8(ascii: "}") { i += 1; return .object(o) }
                return nil
            }
        case UInt8(ascii: "["):
            if depth > MiniJSON.maxDepth { return nil }
            i += 1
            var a = [JV]()
            ws()
            if i < b.count, b[i] == UInt8(ascii: "]") { i += 1; return .array(a) }
            while true {
                guard let v = value(depth: depth + 1) else { return nil }
                a.append(v)
                ws()
                guard i < b.count else { return nil }
                if b[i] == UInt8(ascii: ",") { i += 1; continue }
                if b[i] == UInt8(ascii: "]") { i += 1; return .array(a) }
                return nil
            }
        case UInt8(ascii: "\""):
            return string().map { .string($0) }
        case UInt8(ascii: "t"): return lit("true") ? .bool(true) : nil
        case UInt8(ascii: "f"): return lit("false") ? .bool(false) : nil
        case UInt8(ascii: "n"): return lit("null") ? .null : nil
        default: return number()
        }
    }

    private mutating func lit(_ s: String) -> Bool {
        let u = Array(s.utf8)
        guard i + u.count <= b.count, Array(b[i..<i + u.count]) == u else { return false }
        i += u.count
        return true
    }

    private mutating func number() -> JV? {
        let start = i
        func digit(_ x: UInt8) -> Bool { x >= 48 && x <= 57 }
        var isInt = true
        if i < b.count, b[i] == UInt8(ascii: "-") { i += 1 }
        guard i < b.count, digit(b[i]) else { return nil }
        if b[i] == 48 { i += 1 } else { while i < b.count, digit(b[i]) { i += 1 } }
        if i < b.count, b[i] == UInt8(ascii: ".") {
            isInt = false
            i += 1
            guard i < b.count, digit(b[i]) else { return nil }
            while i < b.count, digit(b[i]) { i += 1 }
        }
        if i < b.count, b[i] == UInt8(ascii: "e") || b[i] == UInt8(ascii: "E") {
            isInt = false
            i += 1
            if i < b.count, b[i] == UInt8(ascii: "+") || b[i] == UInt8(ascii: "-") { i += 1 }
            guard i < b.count, digit(b[i]) else { return nil }
            while i < b.count, digit(b[i]) { i += 1 }
        }
        let text = String(decoding: b[start..<i], as: UTF8.self)
        if isInt, let n = Int(text) { return .int(n) }
        guard let d = Double(text), d.isFinite else { return nil }
        return .double(d)
    }

    private mutating func hex4() -> UInt32? {
        guard i + 4 <= b.count else { return nil }
        var v: UInt32 = 0
        for _ in 0..<4 {
            let c = b[i]
            let n: UInt32
            switch c {
            case 48...57: n = UInt32(c) - 48
            case 97...102: n = UInt32(c) - 87
            case 65...70: n = UInt32(c) - 55
            default: return nil
            }
            v = v << 4 | n
            i += 1
        }
        return v
    }

    private mutating func string() -> String? {
        i += 1
        var out = [UInt8]()
        while true {
            guard i < b.count else { return nil }
            let c = b[i]
            if c == UInt8(ascii: "\"") { i += 1; break }
            if c < 0x20 { return nil }
            if c != UInt8(ascii: "\\") { out.append(c); i += 1; continue }
            i += 1
            guard i < b.count else { return nil }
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
                guard let u = hex4() else { return nil }
                var scalar = u
                if u >= 0xD800 && u <= 0xDBFF {
                    guard i + 6 <= b.count, b[i] == UInt8(ascii: "\\"), b[i + 1] == UInt8(ascii: "u") else { return nil }
                    i += 2
                    guard let lo = hex4(), lo >= 0xDC00 && lo <= 0xDFFF else { return nil }
                    scalar = 0x10000 + ((u - 0xD800) << 10) + (lo - 0xDC00)
                } else if u >= 0xDC00 && u <= 0xDFFF {
                    return nil
                }
                guard let sc = Unicode.Scalar(scalar) else { return nil }
                out.append(contentsOf: Array(String(sc).utf8))
            default: return nil
            }
        }
        return String(bytes: out, encoding: .utf8)
    }
}
