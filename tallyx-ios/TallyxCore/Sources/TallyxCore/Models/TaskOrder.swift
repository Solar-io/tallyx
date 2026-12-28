import Foundation

/// The order of a list of tasks: the web's `buildComparator` (src/lib/localdb/views.ts), so that every
/// device shows the same tasks in the same order. Ties always end in manual order, created, id.
public enum TaskOrder {
    public enum Field: Sendable {
        /// The web's "Manual", its default.
        case manual
        /// The Completed list's default: the most recently finished first.
        case finished
        /// The Reminders list's default: the soonest reminder (date and time) first.
        case reminder
        /// Today's default: starred or high priority first, then by priority.
        case today
        case priority, dueDate, title, createdAt
    }

    /// `reversed` flips the chosen field only, never the tie-breaks.
    public static func sorted(_ tasks: [TaskEntity], by field: Field = .manual, reversed: Bool = false) -> [TaskEntity] {
        tasks.sorted { a, b in
            var first = compare(a, b, field)
            if reversed { first = -first }
            if first != 0 { return first < 0 }
            if a.sortOrder != b.sortOrder { return a.sortOrder < b.sortOrder }
            if a.createdAt != b.createdAt { return a.createdAt < b.createdAt }
            return a.id < b.id
        }
    }

    private static func compare(_ a: TaskEntity, _ b: TaskEntity, _ field: Field) -> Int {
        switch field {
        case .manual:
            return order(a.sortOrder, b.sortOrder)
        case .finished:
            // Newest first; a task with no finishing time goes after those that have one.
            return order(b.completedAt ?? .distantPast, a.completedAt ?? .distantPast)
        case .reminder:
            return order(a.reminderAt ?? .distantPast, b.reminderAt ?? .distantPast)
        case .today:
            let flagged = order(flaggedRank(a), flaggedRank(b))
            return flagged != 0 ? flagged : order(a.priority.sortOrder, b.priority.sortOrder)
        case .priority:
            return order(a.priority.sortOrder, b.priority.sortOrder)
        case .dueDate:
            // As the web: no date counts as earliest.
            return order(a.dueDate ?? .distantPast, b.dueDate ?? .distantPast)
        case .title:
            if a.title == b.title { return 0 }
            return a.title.utf16.lexicographicallyPrecedes(b.title.utf16) ? -1 : 1
        case .createdAt:
            return order(a.createdAt, b.createdAt)
        }
    }

    private static func flaggedRank(_ task: TaskEntity) -> Int {
        task.isImportant || task.priority == .high ? 0 : 1
    }

    private static func order<T: Comparable>(_ a: T, _ b: T) -> Int { a < b ? -1 : (a > b ? 1 : 0) }
}
