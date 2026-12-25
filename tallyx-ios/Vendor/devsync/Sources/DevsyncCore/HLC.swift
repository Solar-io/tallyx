// Hybrid logical clock (spec section 4). HLCs compare as plain strings (UTF-16 order). Port of ts/src/hlc.ts.
import Foundation

public let skewMs = 300000

public struct Clock: Equatable, Sendable {
    public var l: Int
    public var c: Int
    public init(l: Int, c: Int) { self.l = l; self.c = c }
}

private func isDeviceChar(_ x: UInt8) -> Bool {
    (x >= 48 && x <= 57) || (x >= 65 && x <= 90) || (x >= 97 && x <= 122) || x == 45 || x == 95
}
private func isLowerHex(_ x: UInt8) -> Bool { (x >= 48 && x <= 57) || (x >= 97 && x <= 102) }

/// ^[A-Za-z0-9_-]{8}$
public func isDeviceId(_ s: String) -> Bool {
    let u = Array(s.utf8)
    return u.count == 8 && u.allSatisfy(isDeviceChar)
}

/// ^[0-9a-f]{16}-[A-Za-z0-9_-]{8}$
public func isHlc(_ s: String) -> Bool {
    let u = Array(s.utf8)
    return u.count == 25 && u[0..<16].allSatisfy(isLowerHex) && u[16] == 45 && u[17...].allSatisfy(isDeviceChar)
}

private func padHex(_ n: Int, _ width: Int) -> String {
    let h = String(n, radix: 16)
    return String(repeating: "0", count: max(0, width - h.count)) + h
}

public func encodeHlc(l: Int, c: Int, device: String) -> String {
    padHex(l, 12) + padHex(c, 4) + "-" + device
}
public func hlcPhysical(_ h: String) -> Int { Int(h.prefix(12), radix: 16) ?? 0 }
public func hlcCounter(_ h: String) -> Int { Int(h.dropFirst(12).prefix(4), radix: 16) ?? 0 }
public func hlcDevice(_ h: String) -> String { String(h.dropFirst(17)) }

/// Send rule: tick for a local change.
public func tick(_ clock: Clock, wall: Int) -> Clock {
    var l = max(clock.l, wall)
    var c = l == clock.l ? clock.c + 1 : 0
    if c > 0xffff { l += 1; c = 0 }
    return Clock(l: l, c: c)
}

public struct SkewWarning: Equatable, Sendable {
    public let device: String
    public let aheadMs: Int
}

/// Receive rule with the 5-minute skew guard. `batch` is every HLC in the applied batch.
public func receive(_ clock: Clock, wall: Int, batch: [String]) -> (clock: Clock, skew: SkewWarning?) {
    let cap = wall + skewMs
    var m: String? = nil
    var over: String? = nil
    for h in batch {
        if hlcPhysical(h) > cap {
            if over == nil || utf16Less(over!, h) { over = h }
        } else if m == nil || utf16Less(m!, h) { m = h }
    }
    let skew = over.map { SkewWarning(device: hlcDevice($0), aheadMs: hlcPhysical($0) - wall) }
    guard let m = m else { return (clock, skew) }
    let lm = hlcPhysical(m)
    let cm = hlcCounter(m)
    var l = max(clock.l, lm, wall)
    var c: Int
    if l == clock.l && l == lm { c = max(clock.c, cm) + 1 }
    else if l == clock.l { c = clock.c + 1 }
    else if l == lm { c = cm + 1 }
    else { c = 0 }
    if c > 0xffff { l += 1; c = 0 }
    return (Clock(l: l, c: c), skew)
}
