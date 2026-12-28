import Foundation
import SwiftData

/// The entity mutations behind both writers. The only difference between the two modes
/// is `markPending`: server mode flags rows for the push, device mode never does.
@MainActor
struct EntityWriter {
    let context: ModelContext
    /// Server mode: set `pendingCreate` / `pendingUpdate` / `pendingDelete`. Device mode: rows stay `synced`.
    let markPending: Bool

    private var createStatus: SyncStatus { markPending ? .pendingCreate : .synced }
    private func touch(_ task: TaskEntity) { if markPending { task.syncStatus = .pendingUpdate } }

    // MARK: Lookups

    func task(_ id: String) throws -> TaskEntity {
        var d = FetchDescriptor<TaskEntity>(predicate: #Predicate { $0.id == id })
        d.fetchLimit = 1
        guard let t = try context.fetch(d).first else { throw LibraryWriterError.notFound(id) }
        return t
    }

    func category(_ id: String) throws -> CategoryEntity {
        var d = FetchDescriptor<CategoryEntity>(predicate: #Predicate { $0.id == id })
        d.fetchLimit = 1
        guard let c = try context.fetch(d).first else { throw LibraryWriterError.notFound(id) }
        return c
    }

    private func optionalCategory(_ id: String?) throws -> CategoryEntity? {
        guard let id, !id.isEmpty else { return nil }
        return try category(id)
    }

    private func tags(_ ids: [String]) throws -> [TagEntity] {
        let wanted = Set(ids)
        return try context.fetch(FetchDescriptor<TagEntity>()).filter { wanted.contains($0.id) }
    }

    // MARK: Tasks

    func createTask(_ draft: TaskDraft) throws -> String {
        let task = TaskEntity(
            title: draft.title,
            notes: draft.notes,
            dueDate: draft.dueDate,
            dueTime: draft.dueTime,
            reminderAt: draft.reminderAt,
            duration: draft.duration,
            priority: draft.priority,
            difficulty: draft.difficulty,
            isImportant: draft.isImportant,
            parentTaskId: try draft.parentTaskId.map { try self.task($0).id },
            syncStatus: createStatus
        )
        task.category = try optionalCategory(draft.categoryId)
        task.tags = try tags(draft.tagIds)
        context.insert(task)
        try context.save()
        return task.id
    }

    func updateTask(id: String, _ p: TaskPatch) throws {
        let task = try self.task(id)
        let arrived = p.arrived(title: task.title, notes: task.notes ?? "")
        if arrived.title != nil || arrived.notes != nil {
            _ = try createTask(TaskDraft(
                title: (arrived.title ?? p.title ?? task.title) + KeepBoth.suffix,
                notes: arrived.notes ?? (p.notes ?? task.notes),
                dueDate: task.dueDate, duration: task.duration, priority: task.priority, difficulty: task.difficulty,
                isImportant: task.isImportant, categoryId: task.category?.id, tagIds: task.tags.map(\.id)))
        }
        if let v = p.title { task.title = v }
        if let v = p.notes { task.notes = v }
        if let v = p.dueDate { task.dueDate = v }
        if let v = p.dueTime { task.dueTime = v }
        if let v = p.reminderAt { task.reminderAt = v }
        if let v = p.duration { task.duration = v }
        if let v = p.priority { task.priority = v }
        if let v = p.difficulty { task.difficulty = v }
        if let v = p.isImportant { task.isImportant = v }
        if let done = p.isCompleted, done != task.isCompleted {
            task.isCompleted = done
            task.completedAt = done ? Date() : nil
        }
        if let v = p.categoryId { task.category = try optionalCategory(v) }
        // "null" and not nil: the push has to tell the server that the repeat was switched off
        if let v = p.recurrence { task.recurrence = canonicalJson(v?.asPicked.json ?? .null) }
        if let ids = p.tagIds { task.tags = try tags(ids) }
        task.updatedAt = Date()
        touch(task)
        try context.save()
    }

    func setCompleted(id: String, _ done: Bool) throws {
        let task = try self.task(id)
        task.isCompleted = done
        task.completedAt = done ? Date() : nil
        task.updatedAt = Date()
        touch(task)
        try context.save()
    }

    func archiveTask(id: String) throws {
        let task = try self.task(id)
        task.isArchived = true
        task.archivedAt = Date()
        task.updatedAt = Date()
        touch(task)
        try context.save()
    }

    func unarchiveTask(id: String) throws {
        let task = try self.task(id)
        task.isArchived = false
        task.archivedAt = nil
        task.updatedAt = Date()
        touch(task)
        try context.save()
    }

    // MARK: Categories and tags

    func createCategory(_ draft: CategoryDraft) throws -> String {
        let category = CategoryEntity(
            name: draft.name,
            color: draft.color,
            icon: draft.icon,
            parentId: draft.parentId,
            syncStatus: createStatus
        )
        context.insert(category)
        try context.save()
        return category.id
    }

    func updateCategory(id: String, _ p: CategoryPatch) throws {
        let category = try self.category(id)
        if let v = p.name { category.name = v }
        if let v = p.color { category.color = v }
        if let v = p.icon { category.icon = v }
        if let v = p.parentId { category.parentId = v }
        category.updatedAt = Date()
        if markPending { category.syncStatus = .pendingUpdate }
        try context.save()
    }

    func deleteCategory(id: String) throws {
        let category = try self.category(id)
        if markPending {
            category.syncStatus = .pendingDelete
        } else {
            context.delete(category)
        }
        try context.save()
    }

    func createTag(_ draft: TagDraft) throws -> String {
        let tag = TagEntity(name: draft.name, color: draft.color, syncStatus: createStatus)
        context.insert(tag)
        try context.save()
        return tag.id
    }

    func wipeLocal() throws {
        for task in try context.fetch(FetchDescriptor<TaskEntity>()) { context.delete(task) }
        for category in try context.fetch(FetchDescriptor<CategoryEntity>()) { context.delete(category) }
        for tag in try context.fetch(FetchDescriptor<TagEntity>()) { context.delete(tag) }
        try context.save()
    }
}
