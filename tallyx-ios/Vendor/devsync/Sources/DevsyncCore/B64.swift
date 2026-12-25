// base64url without padding, strict decoder (spec section 1). Port of ts/src/b64.ts.
import Foundation

public struct DevsyncError: Error, Equatable, CustomStringConvertible {
    public let description: String
    public init(_ d: String) { description = d }
}

private let alpha = Array("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_".utf8)
private let rev: [Int] = {
    var t = [Int](repeating: -1, count: 256)
    for (i, c) in alpha.enumerated() { t[Int(c)] = i }
    return t
}()

public func b64urlEncode(_ bytes: Data) -> String {
    let b = [UInt8](bytes)
    var out = [UInt8]()
    out.reserveCapacity(b.count * 4 / 3 + 2)
    var i = 0
    while i + 2 < b.count {
        let n = (Int(b[i]) << 16) | (Int(b[i + 1]) << 8) | Int(b[i + 2])
        out.append(alpha[(n >> 18) & 63]); out.append(alpha[(n >> 12) & 63])
        out.append(alpha[(n >> 6) & 63]); out.append(alpha[n & 63])
        i += 3
    }
    let rest = b.count - i
    if rest == 1 {
        let n = Int(b[i]) << 16
        out.append(alpha[(n >> 18) & 63]); out.append(alpha[(n >> 12) & 63])
    } else if rest == 2 {
        let n = (Int(b[i]) << 16) | (Int(b[i + 1]) << 8)
        out.append(alpha[(n >> 18) & 63]); out.append(alpha[(n >> 12) & 63]); out.append(alpha[(n >> 6) & 63])
    }
    return String(decoding: out, as: UTF8.self)
}

/// Strict: alphabet only, and encode(decode(s)) == s. Throws on anything else.
public func b64urlDecode(_ s: String) throws -> Data {
    let chars = Array(s.utf8)
    if chars.count % 4 == 1 { throw DevsyncError("bad base64url") }
    var out = [UInt8]()
    out.reserveCapacity(chars.count * 3 / 4)
    var acc = 0
    var bits = 0
    for c in chars {
        let v = rev[Int(c)]
        if v < 0 { throw DevsyncError("bad base64url") }
        acc = ((acc << 6) | v) & 0xffff
        bits += 6
        if bits >= 8 {
            bits -= 8
            out.append(UInt8((acc >> bits) & 255))
        }
    }
    let d = Data(out)
    if b64urlEncode(d) != s { throw DevsyncError("bad base64url") }
    return d
}

public func hex(_ b: Data) -> String {
    let digits = Array("0123456789abcdef".utf8)
    var out = [UInt8]()
    for x in b { out.append(digits[Int(x >> 4)]); out.append(digits[Int(x & 15)]) }
    return String(decoding: out, as: UTF8.self)
}

public func unhex(_ h: String) throws -> Data {
    let c = Array(h.utf8)
    if c.count % 2 != 0 { throw DevsyncError("bad hex") }
    func nib(_ x: UInt8) throws -> UInt8 {
        switch x {
        case 48...57: return x - 48
        case 97...102: return x - 87
        default: throw DevsyncError("bad hex")
        }
    }
    var out = [UInt8]()
    var i = 0
    while i < c.count { out.append(try nib(c[i]) << 4 | nib(c[i + 1])); i += 2 }
    return Data(out)
}
