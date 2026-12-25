import XCTest
import SwiftData
import TallyxCore
@testable import Tallyx

/// Unit tests for the UX-002 idempotent upsert. The fix makes `TaskRepository`'s sync
/// write ONLY the fields/relationships that actually changed, so a background sync no
/// longer dirties unchanged `@Query` rows (which was compounding the `.id(refreshTrigger)`
/// teardown that reset scroll and dismissed the open detail sheet).
///
/// The orphan-deletion assertion also guards the CRASH-001 data-layer contract: a synced
/// local task absent from the server DTO set is still deleted.
@MainActor
final class SyncUpsertTests: XCTestCase {

    // MARK: - JSON DTO builder

    /// Decodes a `TaskDTO` from a minimal JSON dictionary so tests don't depend on the
    /// (internal) memberwise initializer. Absent optional keys decode to nil.
    private func makeTaskDTO(
        id: String,
        title: String,
        priority: String = "none",
        isImportant: Bool = false,
        isCompleted: Bool = false,
        isArchived: Bool = false,
        sortOrder: Double = 0,
        categoryId: String? = nil,
        tagIds: [String] = [],
        updatedAt: String = "2026-01-01T00:00:00Z"
    ) -> TaskDTO {
        var dict: [String: Any] = [
            "id": id,
            "title": title,
            "priority": priority,
            "isImportant": isImportant,
            "isCompleted": isCompleted,
            "isArchived": isArchived,
            "sortOrder": sortOrder,
            "userId": "user-1",
            "createdAt": "2026-01-01T00:00:00Z",
            "updatedAt": updatedAt
        ]
        if let categoryId { dict["categoryId"] = categoryId }
        if !tagIds.isEmpty {
            dict["tags"] = tagIds.map { tid -> [String: Any] in
                ["id": tid, "name": tid, "userId": "user-1",
                 "createdAt": "2026-01-01T00:00:00Z", "updatedAt": "2026-01-01T00:00:00Z"]
            }
        }
        let data = try! JSONSerialization.data(withJSONObject: dict)
        return try! JSONDecoder().decode(TaskDTO.self, from: data)
    }

    private func makeInMemoryContext() throws -> ModelContext {
        let schema = Schema([TaskEntity.self, CategoryEntity.self, TagEntity.self])
        let config = ModelConfiguration(schema: schema, isStoredInMemoryOnly: true)
        let container = try ModelContainer(for: schema, configurations: [config])
        return ModelContext(container)
    }

    // MARK: - updateEntity idempotency (field-level)

    func testUpdateEntityNoChangeOnEqualDTO() {
        let repo = TaskRepository.shared
        let dto = makeTaskDTO(id: "t1", title: "Buy milk", priority: "high", isImportant: true)
        let entity = TaskEntity(title: "placeholder")

        // First application lands all fields.
        let firstChanged = repo.updateEntity(entity, from: dto)
        XCTAssertTrue(firstChanged, "First application of a fresh DTO must report changes")
        let syncedStamp = entity.lastSyncedAt
        XCTAssertNotNil(syncedStamp)

        // Second application of the identical DTO must be a no-op.
        let secondChanged = repo.updateEntity(entity, from: dto)
        XCTAssertFalse(secondChanged, "Applying an identical DTO must not report any change")
        XCTAssertEqual(entity.lastSyncedAt, syncedStamp,
                       "lastSyncedAt must not be re-stamped when nothing changed")
    }

    func testUpdateEntityChangesOnlyDifferingField() {
        let repo = TaskRepository.shared
        let dto = makeTaskDTO(id: "t1", title: "Buy milk", priority: "high")
        let entity = TaskEntity(title: "placeholder")
        repo.updateEntity(entity, from: dto) // seed

        // Change only the title; everything else identical.
        let dto2 = makeTaskDTO(id: "t1", title: "Buy oat milk", priority: "high")
        let changed = repo.updateEntity(entity, from: dto2)
        XCTAssertTrue(changed)
        XCTAssertEqual(entity.title, "Buy oat milk")
        XCTAssertEqual(entity.priority, .high, "Unchanged fields must keep their value")
    }

    // MARK: - syncTasksToLocal relationships + orphan deletion (full path)

    func testCategoryRelationshipPreservedWhenIdUnchanged() async throws {
        let context = try makeInMemoryContext()
        let repo = TaskRepository.shared
        repo.setModelContext(context)

        let cat = CategoryEntity(id: "c1", name: "Work")
        context.insert(cat)
        try context.save()

        // First sync: create the task linked to c1.
        try await repo.syncTasksToLocal([makeTaskDTO(id: "t1", title: "Task", categoryId: "c1")])
        let task1 = try context.fetch(FetchDescriptor<TaskEntity>()).first { $0.id == "t1" }
        XCTAssertEqual(task1?.category?.id, "c1")
        let originalCategory = task1?.category

        // Second sync with the same category id: relationship object identity preserved.
        try await repo.syncTasksToLocal([makeTaskDTO(id: "t1", title: "Task", categoryId: "c1")])
        let task2 = try context.fetch(FetchDescriptor<TaskEntity>()).first { $0.id == "t1" }
        XCTAssertEqual(task2?.category?.id, "c1")
        XCTAssertTrue(originalCategory === task2?.category,
                      "Same category id must not trigger a relationship reassignment")
    }

    func testCategoryRelationshipUpdatedWhenIdChanges() async throws {
        let context = try makeInMemoryContext()
        let repo = TaskRepository.shared
        repo.setModelContext(context)

        context.insert(CategoryEntity(id: "c1", name: "Work"))
        context.insert(CategoryEntity(id: "c2", name: "Home"))
        try context.save()

        try await repo.syncTasksToLocal([makeTaskDTO(id: "t1", title: "Task", categoryId: "c1")])
        try await repo.syncTasksToLocal([makeTaskDTO(id: "t1", title: "Task", categoryId: "c2")])

        let task = try context.fetch(FetchDescriptor<TaskEntity>()).first { $0.id == "t1" }
        XCTAssertEqual(task?.category?.id, "c2", "A changed category id must be reassigned")
    }

    func testOrphanedSyncedTaskIsDeleted() async throws {
        let context = try makeInMemoryContext()
        let repo = TaskRepository.shared
        repo.setModelContext(context)

        // Seed a synced task, then run a sync whose DTO set no longer contains it.
        try await repo.syncTasksToLocal([makeTaskDTO(id: "keep", title: "Keep"),
                                         makeTaskDTO(id: "orphan", title: "Orphan")])
        XCTAssertEqual(try context.fetch(FetchDescriptor<TaskEntity>()).count, 2)

        try await repo.syncTasksToLocal([makeTaskDTO(id: "keep", title: "Keep")])
        let remaining = try context.fetch(FetchDescriptor<TaskEntity>())
        XCTAssertEqual(remaining.count, 1)
        XCTAssertEqual(remaining.first?.id, "keep",
                       "The server-absent synced task must be deleted (CRASH-001 contract)")
    }
}
