import Foundation

/// Helpers for building request paths from record IDs.
public enum APIPath {
    private static let safe = CharacterSet(charactersIn:
        "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_")

    /// Percent-encodes an ID for use as ONE path segment. Everything except letters, digits,
    /// `-` and `_` is escaped (including `/` and `.`), so an ID such as `../x` can never
    /// change which endpoint is called. Real IDs (cuid2 or UUID) are unchanged.
    public static func component(_ id: String) -> String {
        id.addingPercentEncoding(withAllowedCharacters: safe) ?? ""
    }

    /// The shape of every ID the app stores: server cuid2 ids and locally generated UUIDs.
    public static func isValidID(_ id: String) -> Bool {
        id.range(of: #"^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$"#, options: .regularExpression) != nil
    }
}
