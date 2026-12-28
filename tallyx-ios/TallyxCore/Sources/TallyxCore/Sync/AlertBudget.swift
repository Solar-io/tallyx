import Foundation

/// iOS keeps at most 64 waiting notifications for an app. Reminders, which the person asked for, are kept
/// before the automatic "due today" notices, and among each kind the soonest first.
public enum AlertBudget {
    public static let limit = 64

    public struct Alert: Equatable, Sendable {
        public let id: String
        public let fires: Date
        public init(id: String, fires: Date) {
            self.id = id
            self.fires = fires
        }
    }

    /// What to do to add `new` to what is waiting: `add` it or not, and the alerts to remove first.
    public static func admit(_ new: Alert, to waiting: [Alert], limit: Int = AlertBudget.limit) -> (add: Bool, remove: [String]) {
        let others = waiting.filter { $0.id != new.id }
        guard others.count >= limit else { return (true, []) }
        let ranked = (others + [new]).sorted { (rank($0), $0.fires, $0.id) < (rank($1), $1.fires, $1.id) }
        let out = ranked.dropFirst(limit).map(\.id)
        return (!out.contains(new.id), out.filter { $0 != new.id })
    }

    private static func rank(_ alert: Alert) -> Int {
        alert.id.hasPrefix("due-") ? 1 : 0
    }
}
