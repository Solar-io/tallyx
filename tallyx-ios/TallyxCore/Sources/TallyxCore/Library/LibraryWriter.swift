import Foundation

// MARK: - The write seam
//
// Every user-initiated change to tasks, categories and tags goes through a
// `LibraryWriter`. The registry builds exactly one writer per mode, so a view cannot
// reach the device backend while the app is in server mode (a structural rule, not a flag).
//
//   ServerWriter  - today's behaviour, moved behind the seam: mutate the entity, mark it
//                   pending, save, push to the server.
//   DeviceWriter  - the device library. D1 writes the local store only; D2 replaces the
//                   body with devsync ops (changed registers only).

@MainActor
public protocol LibraryWriter {
    func createTask(_ draft: TaskDraft) async throws -> String
    /// `patch` carries only the fields the user changed.
    func updateTask(id: String, _ patch: TaskPatch) async throws
    func setCompleted(id: String, _ done: Bool) async throws
    /// iOS "delete" stays archive.
    func archiveTask(id: String) async throws
    /// Undo of that "delete".
    func unarchiveTask(id: String) async throws
    func createCategory(_ draft: CategoryDraft) async throws -> String
    func updateCategory(id: String, _ patch: CategoryPatch) async throws
    func deleteCategory(id: String) async throws
    func createTag(_ draft: TagDraft) async throws -> String
    func wipeLocal() async throws
}

public enum LibraryWriterError: Error, Equatable, LocalizedError {
    case notFound(String)
    case unavailable

    public var errorDescription: String? {
        switch self {
        case .notFound(let id): return "No record with id \(id)."
        case .unavailable: return "No task library is available."
        }
    }
}

// MARK: - Drafts and patches
//
// In a patch, `nil` means "not changed". A nullable field is double-optional:
// `.some(nil)` clears it, `.some(value)` sets it.

public struct TaskDraft: Sendable {
    public var title: String
    public var notes: String?
    public var dueDate: Date?
    public var reminderAt: Date?
    public var duration: Int?
    public var priority: Priority
    public var difficulty: Difficulty?
    public var isImportant: Bool
    public var categoryId: String?
    public var tagIds: [String]
    public var dueTime: String?
    /// Saved by a device library only: quick add reads no repeat on a server account.
    public var recurrence: RecurrencePattern?
    /// Set for a subtask.
    public var parentTaskId: String?

    public init(
        title: String,
        notes: String? = nil,
        dueDate: Date? = nil,
        reminderAt: Date? = nil,
        duration: Int? = nil,
        priority: Priority = .none,
        difficulty: Difficulty? = nil,
        isImportant: Bool = false,
        categoryId: String? = nil,
        tagIds: [String] = [],
        dueTime: String? = nil,
        recurrence: RecurrencePattern? = nil,
        parentTaskId: String? = nil
    ) {
        self.title = title
        self.notes = notes
        self.dueDate = dueDate
        self.reminderAt = reminderAt
        self.duration = duration
        self.priority = priority
        self.difficulty = difficulty
        self.isImportant = isImportant
        self.categoryId = categoryId
        self.tagIds = tagIds
        self.dueTime = dueTime
        self.recurrence = recurrence
        self.parentTaskId = parentTaskId
    }
}

public struct TaskPatch: Sendable, Equatable {
    public var title: String?
    public var notes: String??
    public var dueDate: Date??
    public var dueTime: String??
    public var reminderAt: Date??
    public var duration: Int??
    public var priority: Priority?
    public var difficulty: Difficulty??
    public var isImportant: Bool?
    public var isCompleted: Bool?
    public var categoryId: String??
    public var tagIds: [String]?
    /// `.some(nil)` switches the repeat off.
    public var recurrence: RecurrencePattern??
    /// The title and notes an editor's new values were typed over (`keepChanges` fills them in).
    public private(set) var titleOver: String?
    public private(set) var notesOver: String?

    public init(
        title: String? = nil,
        notes: String?? = nil,
        dueDate: Date?? = nil,
        dueTime: String?? = nil,
        reminderAt: Date?? = nil,
        duration: Int?? = nil,
        priority: Priority? = nil,
        difficulty: Difficulty?? = nil,
        isImportant: Bool? = nil,
        isCompleted: Bool? = nil,
        categoryId: String?? = nil,
        tagIds: [String]? = nil,
        recurrence: RecurrencePattern?? = nil
    ) {
        self.title = title
        self.notes = notes
        self.dueDate = dueDate
        self.dueTime = dueTime
        self.reminderAt = reminderAt
        self.duration = duration
        self.priority = priority
        self.difficulty = difficulty
        self.isImportant = isImportant
        self.isCompleted = isCompleted
        self.categoryId = categoryId
        self.tagIds = tagIds
        self.recurrence = recurrence
    }
}

extension TaskPatch {
    /// For a form that was filled when it opened and saves everything at once: keeps only what the
    /// user changed since, so what another device changed meanwhile stays. `opened` is the patch the
    /// form would have saved as it opened; `tagsNow` are the task's tags as they are now. A typed
    /// title or note also remembers what it was typed over, so text that arrived is kept in a copy.
    public mutating func keepChanges(since opened: TaskPatch, tagsNow: [String], calendar: Calendar = .current) {
        if title == opened.title { title = nil } else { titleOver = opened.title }
        if notes == opened.notes { notes = nil } else { notesOver = (opened.notes ?? nil) ?? "" }

        // The form holds a date, not an instant: the same day is no change.
        let day = { (d: Date??) in (d ?? nil).map { calendar.startOfDay(for: $0) } }
        if day(dueDate) == day(opened.dueDate) {
            dueDate = nil
        } else if let d = dueDate, d == nil {
            dueTime = .some(nil)       // no date, so no time, whatever time arrived meanwhile
        }
        if dueTime == opened.dueTime, dueDate.map({ $0 != nil }) ?? true { dueTime = nil }
        if reminderAt == opened.reminderAt { reminderAt = nil }
        if duration == opened.duration { duration = nil }
        if priority == opened.priority { priority = nil }
        if difficulty == opened.difficulty { difficulty = nil }
        if isImportant == opened.isImportant { isImportant = nil }
        if isCompleted == opened.isCompleted { isCompleted = nil }
        if categoryId == opened.categoryId { categoryId = nil }
        if recurrence == opened.recurrence { recurrence = nil }

        // Tags are separate memberships: apply what was added and removed to what the task has now.
        let was = Set(opened.tagIds ?? []), want = Set(tagIds ?? [])
        tagIds = was == want ? nil : Set(tagsNow).union(want.subtracting(was)).subtracting(was.subtracting(want)).sorted()
    }

    /// The text that arrived under the editor and that saving this patch would replace, if any.
    func arrived(title here: String, notes hereNotes: String) -> (title: String?, notes: String?) {
        var out: (title: String?, notes: String?) = (nil, nil)
        if let new = title, let over = titleOver, !here.isEmpty, here != over, here != new { out.title = here }
        if let new = notes, let over = notesOver, !hereNotes.isEmpty, hereNotes != over, hereNotes != (new ?? "") { out.notes = hereNotes }
        return out
    }
}

public struct CategoryDraft: Sendable {
    public var name: String
    public var color: String?
    public var icon: String?
    public var parentId: String?

    public init(name: String, color: String? = nil, icon: String? = nil, parentId: String? = nil) {
        self.name = name
        self.color = color
        self.icon = icon
        self.parentId = parentId
    }
}

public struct CategoryPatch: Sendable {
    public var name: String?
    public var color: String??
    public var icon: String??
    public var parentId: String??

    public init(name: String? = nil, color: String?? = nil, icon: String?? = nil, parentId: String?? = nil) {
        self.name = name
        self.color = color
        self.icon = icon
        self.parentId = parentId
    }
}

public struct TagDraft: Sendable {
    public var name: String
    public var color: String?

    public init(name: String, color: String? = nil) {
        self.name = name
        self.color = color
    }
}

/// The writer an unconfigured environment (previews) gets: every call throws.
@MainActor
struct UnavailableWriter: LibraryWriter {
    func createTask(_ draft: TaskDraft) async throws -> String { throw LibraryWriterError.unavailable }
    func updateTask(id: String, _ patch: TaskPatch) async throws { throw LibraryWriterError.unavailable }
    func setCompleted(id: String, _ done: Bool) async throws { throw LibraryWriterError.unavailable }
    func archiveTask(id: String) async throws { throw LibraryWriterError.unavailable }
    func unarchiveTask(id: String) async throws { throw LibraryWriterError.unavailable }
    func createCategory(_ draft: CategoryDraft) async throws -> String { throw LibraryWriterError.unavailable }
    func updateCategory(id: String, _ patch: CategoryPatch) async throws { throw LibraryWriterError.unavailable }
    func deleteCategory(id: String) async throws { throw LibraryWriterError.unavailable }
    func createTag(_ draft: TagDraft) async throws -> String { throw LibraryWriterError.unavailable }
    func wipeLocal() async throws { throw LibraryWriterError.unavailable }
}
