import Foundation
import SwiftData

/// Server mode: today's behaviour behind the seam. Mutate the entity, set the pending
/// flag, save, then push. Built only by `LibraryRegistry` for `.server`.
@MainActor
public final class ServerWriter: LibraryWriter {
    private let entities: EntityWriter
    private let push: @MainActor () async -> Void
    private let fullSync: @MainActor () async -> Void

    public init(
        context: ModelContext,
        push: @escaping @MainActor () async -> Void,
        fullSync: @escaping @MainActor () async -> Void
    ) {
        self.entities = EntityWriter(context: context, markPending: true)
        self.push = push
        self.fullSync = fullSync
    }

    /// Every pre-seam call site pushed in a detached `Task` and carried on; so does this.
    /// The local save has already happened by the time the push is scheduled.
    private func schedulePush() {
        let push = self.push
        Task { await push() }
    }

    public func createTask(_ draft: TaskDraft) async throws -> String {
        let id = try entities.createTask(draft)
        schedulePush()
        return id
    }

    public func updateTask(id: String, _ patch: TaskPatch) async throws {
        try entities.updateTask(id: id, patch)
        schedulePush()
    }

    public func setCompleted(id: String, _ done: Bool) async throws {
        try entities.setCompleted(id: id, done)
        schedulePush()
    }

    public func archiveTask(id: String) async throws {
        try entities.archiveTask(id: id)
        schedulePush()
    }

    public func unarchiveTask(id: String) async throws {
        try entities.unarchiveTask(id: id)
        schedulePush()
    }

    public func createCategory(_ draft: CategoryDraft) async throws -> String {
        let id = try entities.createCategory(draft)
        schedulePush()
        return id
    }

    public func updateCategory(id: String, _ patch: CategoryPatch) async throws {
        try entities.updateCategory(id: id, patch)
        schedulePush()
    }

    public func deleteCategory(id: String) async throws {
        try entities.deleteCategory(id: id)
        schedulePush()
    }

    public func createTag(_ draft: TagDraft) async throws -> String {
        let id = try entities.createTag(draft)
        schedulePush()
        return id
    }

    public func wipeLocal() async throws {
        try entities.wipeLocal()
        await fullSync()
    }
}
