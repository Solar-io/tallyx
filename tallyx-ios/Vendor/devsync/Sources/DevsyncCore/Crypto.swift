// Keys, envelopes, snapshots, request signing and the gate token (spec sections 3, 6, 7, 8.9).
// Port of ts/src/crypto.ts. Foundation + CryptoKit only.
import CryptoKit
import Foundation

public let envelopeMaxBytes = 524288

/// ^[A-Za-z0-9._-]{1,64}$
public func isCursor(_ s: String) -> Bool { isName(s) }

public struct Keys {
    public let mailboxId: String
    /// b64url of the 32-byte authKey; sent to the relay at registration.
    public let authKey: String
    public let authKeyBytes: Data
    public let encKey: SymmetricKey
    public var hmacKey: SymmetricKey { SymmetricKey(data: authKeyBytes) }

    public init(mailboxId: String, authKey: String, authKeyBytes: Data, encKey: SymmetricKey) {
        self.mailboxId = mailboxId; self.authKey = authKey; self.authKeyBytes = authKeyBytes; self.encKey = encKey
    }
}

public func randomBytes(_ n: Int) -> Data {
    var g = SystemRandomNumberGenerator()
    return Data((0..<n).map { _ in UInt8.random(in: 0...255, using: &g) })
}
public func generateLibraryKey() -> Data { randomBytes(32) }
/// Device id: base64url of 6 random bytes (8 chars). Generate once per install and store it.
public func generateDeviceId() -> String { b64urlEncode(randomBytes(6)) }

/// One HKDF-SHA-256 call, empty salt (spec section 3).
private func hkdf(_ k: Data, _ info: String, _ bytes: Int) -> Data {
    let out = HKDF<SHA256>.deriveKey(inputKeyMaterial: SymmetricKey(data: k), salt: Data(), info: Data(info.utf8), outputByteCount: bytes)
    return out.withUnsafeBytes { Data($0) }
}

/// Derive mailboxId, authKey and encKey from the library key K (section 3).
public func deriveKeys(_ K: Data) throws -> Keys {
    if K.count != 32 { throw DevsyncError("library key must be 32 bytes") }
    let mailbox = hkdf(K, "devsync/mailbox", 16)
    let auth = hkdf(K, "devsync/auth", 32)
    let enc = hkdf(K, "devsync/enc", 32)
    return Keys(mailboxId: b64urlEncode(mailbox), authKey: b64urlEncode(auth), authKeyBytes: auth, encKey: SymmetricKey(data: enc))
}

// ---- AES-GCM core: 12-byte IV, 128-bit tag appended to the ciphertext ----
public func seal(_ key: SymmetricKey, iv: Data, aad: String, plaintext: String) throws -> Data {
    let box = try AES.GCM.seal(Data(plaintext.utf8), using: key, nonce: AES.GCM.Nonce(data: iv), authenticating: Data(aad.utf8))
    return box.ciphertext + box.tag
}

public func open(_ key: SymmetricKey, iv: Data, aad: String, ct: Data) throws -> String {
    if ct.count < 16 { throw DevsyncError("bad ciphertext") }
    let body = ct.prefix(ct.count - 16)
    let tag = ct.suffix(16)
    let box = try AES.GCM.SealedBox(nonce: AES.GCM.Nonce(data: iv), ciphertext: body, tag: tag)
    let pt = try AES.GCM.open(box, using: key, authenticating: Data(aad.utf8))
    guard let s = String(data: pt, encoding: .utf8) else { throw DevsyncError("plaintext is not utf-8") }
    return s
}

private func decodeIvCt(_ o: JSON) throws -> (iv: Data, ct: Data) {
    guard let ivS = o["iv"]?.stringValue, let ctS = o["ct"]?.stringValue else { throw DevsyncError("bad envelope") }
    let iv = try b64urlDecode(ivS)
    let ct = try b64urlDecode(ctS)
    if iv.count != 12 || ct.count < 16 { throw DevsyncError("bad envelope") }
    return (iv, ct)
}

// ---- envelopes (section 6.2) ----
public func envelopeAad(mailboxId: String, device: String, dseq: Int) -> String { "\(mailboxId)|\(device)|\(dseq)" }

/// Encrypt a batch plaintext into the exact envelope bytes (key order v, device, dseq, iv, ct).
public func encryptEnvelope(mailboxId: String, encKey: SymmetricKey, device: String, dseq: Int, plaintext: String,
                            iv: Data = randomBytes(12)) throws -> String {
    if !isDeviceId(device) || dseq < 1 || dseq > 9007199254740991 { throw DevsyncError("bad device or dseq") }
    let ct = try seal(encKey, iv: iv, aad: envelopeAad(mailboxId: mailboxId, device: device, dseq: dseq), plaintext: plaintext)
    return "{\"v\":1,\"device\":\(quoteJSON(device)),\"dseq\":\(dseq),\"iv\":\"\(b64urlEncode(iv))\",\"ct\":\"\(b64urlEncode(ct))\"}"
}

/// Decrypt an envelope with the AAD computed from OUR mailboxId and the envelope's device and dseq. Throws on any failure.
public func decryptEnvelope(mailboxId: String, encKey: SymmetricKey, envelope: JSON) throws -> String {
    guard envelope.objectValue != nil, envelope["v"]?.safeInt == 1,
          let device = envelope["device"]?.stringValue, isDeviceId(device),
          let dseq = envelope["dseq"]?.safeInt, dseq >= 1 else { throw DevsyncError("bad envelope") }
    let (iv, ct) = try decodeIvCt(envelope)
    return try open(encKey, iv: iv, aad: envelopeAad(mailboxId: mailboxId, device: device, dseq: dseq), ct: ct)
}
public func decryptEnvelope(mailboxId: String, encKey: SymmetricKey, envelope: String) throws -> String {
    try decryptEnvelope(mailboxId: mailboxId, encKey: encKey, envelope: JSON.parse(envelope))
}

// ---- snapshots (section 6.3) ----
public func snapshotAad(mailboxId: String, cursor: String) -> String { "\(mailboxId)|~snapshot|\(cursor)" }

public func encryptSnapshot(mailboxId: String, encKey: SymmetricKey, cursor: String, plaintext: String,
                            iv: Data = randomBytes(12)) throws -> String {
    if !isCursor(cursor) { throw DevsyncError("bad cursor") }
    let ct = try seal(encKey, iv: iv, aad: snapshotAad(mailboxId: mailboxId, cursor: cursor), plaintext: plaintext)
    return "{\"v\":1,\"cursor\":\(quoteJSON(cursor)),\"iv\":\"\(b64urlEncode(iv))\",\"ct\":\"\(b64urlEncode(ct))\"}"
}

public func decryptSnapshot(mailboxId: String, encKey: SymmetricKey, body: JSON) throws -> (cursor: String, plaintext: String) {
    guard body.objectValue != nil, body["v"]?.safeInt == 1, let cursor = body["cursor"]?.stringValue, isCursor(cursor) else {
        throw DevsyncError("bad snapshot")
    }
    let (iv, ct) = try decodeIvCt(body)
    return (cursor, try open(encKey, iv: iv, aad: snapshotAad(mailboxId: mailboxId, cursor: cursor), ct: ct))
}
public func decryptSnapshot(mailboxId: String, encKey: SymmetricKey, body: String) throws -> (cursor: String, plaintext: String) {
    try decryptSnapshot(mailboxId: mailboxId, encKey: encKey, body: JSON.parse(body))
}

// ---- request authentication (section 7.1): signing AND verifying, for clients and for a LAN host ----
public func sha256b64(_ data: Data) -> String { b64urlEncode(Data(SHA256.hash(data: data))) }
public func sha256b64(_ s: String) -> String { sha256b64(Data(s.utf8)) }

/// Body hash of a request: b64url(SHA-256(raw body bytes)); empty body gives 47DEQpj8HBSa-_TImW-5JCeuQeRkm5NMpJWZG3hSuFU.
public func bodyHash(_ body: Data) -> String { sha256b64(body) }

public func canonicalRequest(method: String, target: String, time: String, bodyHash: String) -> String {
    "\(method)|\(target)|\(time)|\(bodyHash)"
}

/// HMAC-SHA256 over METHOD|target|time|bodyHash, base64url (43 chars).
public func signRequest(authKey: Data, method: String, target: String, time: String, body: Data = Data()) -> String {
    let canonical = canonicalRequest(method: method.uppercased(), target: target, time: time, bodyHash: bodyHash(body))
    return b64urlEncode(Data(HMAC<SHA256>.authenticationCode(for: Data(canonical.utf8), using: SymmetricKey(data: authKey))))
}

/// Constant-time check of an `X-Devsync-Sig` header value. Malformed signatures (not 43 strict base64url chars) fail.
public func verifyRequest(authKey: Data, method: String, target: String, time: String, body: Data, signature: String) -> Bool {
    guard signature.utf8.count == 43, let sig = try? b64urlDecode(signature) else { return false }
    let canonical = canonicalRequest(method: method.uppercased(), target: target, time: time, bodyHash: bodyHash(body))
    return HMAC<SHA256>.isValidAuthenticationCode(sig, authenticating: Data(canonical.utf8), using: SymmetricKey(data: authKey))
}

/// `X-Devsync-Time` must match ^[0-9]{1,16}$.
public func isTimeHeader(_ s: String) -> Bool {
    let u = Array(s.utf8)
    return u.count >= 1 && u.count <= 16 && u.allSatisfy { $0 >= 48 && $0 <= 57 }
}

/// Step 2 of section 7.2: |relayNow - time| must be within 300000 ms.
public func timeWithinWindow(_ time: String, now: Int) -> Bool {
    guard isTimeHeader(time), let t = Int(time) else { return false }
    return abs(now - t) <= 300000
}

// ---- gate token (section 8.9) ----
private func gateMac(secret: String, epoch: String, email: String) -> String {
    hex(Data(HMAC<SHA256>.authenticationCode(for: Data(("pin-token|" + epoch + "|" + email).utf8), using: SymmetricKey(data: Data(secret.utf8)))))
}

/// token = b64url(email) + "." + hex(HMAC-SHA256(gateSecret, "pin-token|" + epoch + "|" + email))
public func gateToken(email: String, secret: String, epoch: String = "1") -> String {
    b64urlEncode(Data(email.utf8)) + "." + gateMac(secret: secret, epoch: epoch, email: email)
}

/// PHP FILTER_VALIDATE_EMAIL approximation for the ASCII emails pin-lib mints: one "@", a dot-atom local part
/// of RFC 5322 atext, a domain of 2+ dot-separated LDH labels. Stricter than PHP in places; see the report.
func looksLikeEmail(_ e: String) -> Bool {
    let parts = e.split(separator: "@", omittingEmptySubsequences: false)
    guard parts.count == 2 else { return false }
    let local = Array(parts[0].utf8), domain = parts[1]
    let atext = Set("!#$%&'*+-/=?^_`{|}~.".utf8)
    func isAlnum(_ x: UInt8) -> Bool { (x >= 48 && x <= 57) || (x >= 65 && x <= 90) || (x >= 97 && x <= 122) }
    guard !local.isEmpty, local.count <= 64, local.first != 46, local.last != 46,
          local.allSatisfy({ isAlnum($0) || atext.contains($0) }),
          !String(parts[0]).contains("..") else { return false }
    let labels = domain.split(separator: ".", omittingEmptySubsequences: false)
    guard labels.count >= 2 else { return false }
    for l in labels {
        let u = Array(l.utf8)
        guard !u.isEmpty, u.count <= 63, u.first != 45, u.last != 45, u.allSatisfy({ isAlnum($0) || $0 == 45 }) else { return false }
    }
    return true
}

/// Valid iff len <= 400, splits on the first ".", email decodes strictly, email == lowercased+trimmed, <= 254 bytes,
/// looks like an email, and the MAC matches (constant time).
public func gateTokenValid(_ token: String, secret: String, epoch: String = "1") -> Bool {
    if token.utf8.count > 400 { return false }
    guard let dot = token.firstIndex(of: ".") else { return false }
    let emailPart = String(token[token.startIndex..<dot])
    let macPart = String(token[token.index(after: dot)...])
    guard let raw = try? b64urlDecode(emailPart), let email = String(data: raw, encoding: .utf8) else { return false }
    if email.utf8.count > 254 { return false }
    if !exactEqual(email, email.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()) { return false }
    if !looksLikeEmail(email) { return false }
    let want = Array(gateMac(secret: secret, epoch: epoch, email: email).utf8)
    let got = Array(macPart.utf8)
    guard want.count == got.count else { return false }
    var diff: UInt8 = 0
    for i in 0..<want.count { diff |= want[i] ^ got[i] }
    return diff == 0
}
