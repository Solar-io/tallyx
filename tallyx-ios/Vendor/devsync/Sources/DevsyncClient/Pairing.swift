// Pairing payload and recovery code (spec section 3.1). Port of ts/src/pairing.ts.
// The payload carries the library key K, so a code is as secret as K. The check is unkeyed and detects
// transcription errors only; a code is trusted only because it arrives over the user's own channel.
import CryptoKit
import DevsyncCore
import Foundation

public struct PairingPayload: Equatable {
    /// The library key K, 32 bytes.
    public var key: Data
    /// Relay base URL, when the code carries one. 1 to 255 UTF-8 bytes.
    public var relayURL: String?
    /// LAN address `host:port`, when the code carries one. 1 to 255 UTF-8 bytes.
    public var lan: String?
    public init(key: Data, relayURL: String? = nil, lan: String? = nil) {
        self.key = key; self.relayURL = relayURL; self.lan = lan
    }
}

public enum PairingReason: String { case alphabet, length, checksum, format }

public struct PairingError: Error, Equatable {
    public let reason: PairingReason
    public init(_ reason: PairingReason) { self.reason = reason }
}

private let alphabet = Array("0123456789ABCDEFGHJKMNPQRSTVWXYZ".utf8)
private let version: UInt8 = 1
private let flagRelay: UInt8 = 0x01
private let flagLan: UInt8 = 0x02
private let keyBytes = 32
private let checkBytes = 4
/// version + key + flags + check: the shortest payload (no optional fields) is 38 bytes.
private let minCodeChars = 61
private let label = Data("devsync/pair".utf8)

private func checkOf(_ payload: Data) -> Data {
    Data(SHA256.hash(data: label + payload)).prefix(checkBytes)
}

private func lengthPrefixed(_ s: String) throws -> Data {
    let b = Data(s.utf8)
    if b.count < 1 || b.count > 255 { throw PairingError(.format) }
    return Data([UInt8(b.count)]) + b
}

/// Crockford base32, 5 bits per character, most significant bit first, last character zero-padded.
private func base32Encode(_ bytes: Data) -> String {
    var out: [UInt8] = []
    var acc: UInt32 = 0
    var bits = 0
    for b in bytes {
        acc = ((acc << 8) | UInt32(b)) & 0xffff
        bits += 8
        while bits >= 5 {
            bits -= 5
            out.append(alphabet[Int((acc >> UInt32(bits)) & 31)])
        }
    }
    if bits > 0 { out.append(alphabet[Int((acc << UInt32(5 - bits)) & 31)]) }
    return String(decoding: out, as: UTF8.self)
}

/// `s` must be checked against the alphabet already. Yields floor(5 * length / 8) bytes.
private func base32Decode(_ s: [UInt8]) -> Data {
    var rev = [UInt8: UInt32]()
    for (i, c) in alphabet.enumerated() { rev[c] = UInt32(i) }
    var out = Data()
    var acc: UInt32 = 0
    var bits = 0
    for ch in s {
        acc = ((acc << 5) | rev[ch]!) & 0xffff
        bits += 5
        if bits >= 8 {
            bits -= 8
            out.append(UInt8((acc >> UInt32(bits)) & 0xff))
        }
    }
    return out
}

/// Uppercase Crockford base32 in groups of four joined by `-`. The same string is the QR content.
public func encodePairing(_ p: PairingPayload) throws -> String {
    if p.key.count != keyBytes { throw PairingError(.format) }
    var flags: UInt8 = 0
    if p.relayURL != nil { flags |= flagRelay }
    if p.lan != nil { flags |= flagLan }
    var payload = Data([version]) + p.key + Data([flags])
    if let r = p.relayURL { payload += try lengthPrefixed(r) }
    if let l = p.lan { payload += try lengthPrefixed(l) }
    let code = Array(base32Encode(payload + checkOf(payload)))
    return stride(from: 0, to: code.count, by: 4).map { String(code[$0..<min($0 + 4, code.count)]) }.joined(separator: "-")
}

/// Ignores whitespace, `-` and case; maps O to 0 and I or L to 1. Throws PairingError for anything else.
public func decodePairing(_ code: String) throws -> PairingPayload {
    var s: [UInt8] = []
    var bad = false
    for u in code.unicodeScalars {
        if u == "-" || CharacterSet.whitespacesAndNewlines.contains(u) { continue }
        var t = String(u).uppercased()
        if t == "O" { t = "0" } else if t == "I" || t == "L" { t = "1" }
        if t.utf8.count == 1, let b = t.utf8.first, alphabet.contains(b) { s.append(b) } else { bad = true }
    }
    if bad { throw PairingError(.alphabet) }
    if s.count < minCodeChars { throw PairingError(.length) }
    let bytes = base32Decode(s)
    if Array(base32Encode(bytes).utf8) != s { throw PairingError(.length) }
    let payload = bytes.prefix(bytes.count - checkBytes)
    let got = bytes.suffix(checkBytes)
    if Data(got) != checkOf(Data(payload)) { throw PairingError(.checksum) }
    return try parsePayload(Data(payload))
}

private func parsePayload(_ p: Data) throws -> PairingPayload {
    let b = [UInt8](p)
    let fail = PairingError(.format)
    if b.count < 2 + keyBytes || b[0] != version { throw fail }
    let key = Data(b[1..<(1 + keyBytes)])
    let flags = b[1 + keyBytes]
    if flags & 0xfc != 0 { throw fail }
    var pos = 2 + keyBytes
    func field() throws -> String {
        guard pos < b.count else { throw fail }
        let len = Int(b[pos])
        if len == 0 || pos + 1 + len > b.count { throw fail }
        let bytes = Data(b[(pos + 1)..<(pos + 1 + len)])
        pos += 1 + len
        guard let s = String(data: bytes, encoding: .utf8) else { throw fail }
        return s
    }
    var out = PairingPayload(key: key)
    if flags & flagRelay != 0 {
        let url = try field()
        // the authKey will be sent there: https or loopback only, no userinfo (same rule as RelayClient)
        guard isSecureBase(url) else { throw fail }
        out.relayURL = url
    }
    if flags & flagLan != 0 { out.lan = try field() }
    if pos != b.count { throw fail }
    return out
}
