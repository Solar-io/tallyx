import Foundation

/// Parses server date values. The Next.js/drizzle server serialises timestamps as
/// ISO8601 WITH fractional seconds ("2026-11-16T18:36:05.000Z"), which a bare
/// `ISO8601DateFormatter()` rejects. This accepts fractional and non-fractional ISO8601
/// strings and integer/double epoch seconds. Returns nil when nothing parses, so callers
/// choose their own fallback instead of silently substituting "now".
public enum ServerDate {
    private static let fractional: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f
    }()

    private static let plain: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime]
        return f
    }()

    public static func parse(_ string: String) -> Date? {
        fractional.date(from: string) ?? plain.date(from: string)
    }

    public static func parse(_ value: AnyCodable?) -> Date? {
        guard let value else { return nil }
        if let int = value.value as? Int {
            return Date(timeIntervalSince1970: TimeInterval(int))
        }
        if let double = value.value as? Double {
            return Date(timeIntervalSince1970: double)
        }
        if let str = value.value as? String {
            return parse(str)
        }
        return nil
    }
}
