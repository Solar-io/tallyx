import Foundation

/// The typed-code field: normalises as you type (spec 3.1: case, `-` and spaces do not matter, O reads as 0, I and L
/// as 1) and shows the code in groups of four. A character outside the alphabet is dropped here, and a code that
/// still fails reaches `decodePairing`, which names the reason.
public enum PairingCodeInput {
    public static func normalise(_ raw: String) -> String {
        var chars: [Character] = []
        for c in raw.uppercased() {
            if c == "-" || c.isWhitespace { continue }
            let m: Character = c == "O" ? "0" : (c == "I" || c == "L" ? "1" : c)
            chars.append(m)    // a character outside the alphabet stays, so decodePairing names the reason (.alphabet)
        }
        return stride(from: 0, to: chars.count, by: 4).map { String(chars[$0..<min($0 + 4, chars.count)]) }.joined(separator: "-")
    }
}
