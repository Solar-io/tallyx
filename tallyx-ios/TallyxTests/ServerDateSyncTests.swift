import XCTest
import SwiftData
import TallyxCore
@testable import Tallyx

/// Server dates arrive as ISO8601 WITH fractional seconds ("...05.000Z"). A bare
/// `ISO8601DateFormatter()` rejects those, which stamped every synced record "now" and made the
/// server win every conflict. These tests pin the parser and the sync behaviour that follows.
@MainActor
final class ServerDateSyncTests: XCTestCase {

    // Hardcoded epochs (UTC): 2026-11-16T18:36:05Z, 2026-01-01T00:00:00Z, 2026-06-01T00:00:00Z.
    private let nov16: TimeInterval = 1794854165
    private let jan1: TimeInterval = 1767225600
    private let jun1: TimeInterval = 1780272000

    // MARK: - Parser

    func testParsesFractionalSecondsZ() {
        XCTAssertEqual(ServerDate.parse("2026-11-16T18:36:05.000Z")?.timeIntervalSince1970, nov16)
    }

    func testParsesWithoutFraction() {
        XCTAssertEqual(ServerDate.parse("2026-11-16T18:36:05Z")?.timeIntervalSince1970, nov16)
    }

    func testParsesIntTimestampAndDouble() {
        XCTAssertEqual(ServerDate.parse(AnyCodable(1794854165))?.timeIntervalSince1970, nov16)
        XCTAssertEqual(ServerDate.parse(AnyCodable(1794854165.0))?.timeIntervalSince1970, nov16)
    }

    func testParsesStringAnyCodableAndRejectsGarbage() {
        XCTAssertEqual(ServerDate.parse(AnyCodable("2026-11-16T18:36:05.000Z"))?.timeIntervalSince1970, nov16)
        XCTAssertNil(ServerDate.parse("not a date"))
        XCTAssertNil(ServerDate.parse(nil))
    }

    // MARK: - Helpers

    private func makeContext() throws -> ModelContext {
        let schema = Schema([TaskEntity.self, CategoryEntity.self, TagEntity.self])
        let config = ModelConfiguration(schema: schema, isStoredInMemoryOnly: true)
        return ModelContext(try ModelContainer(for: schema, configurations: [config]))
    }

    private func decode<T: Decodable>(_ type: T.Type, _ dict: [String: Any]) -> T {
        try! JSONDecoder().decode(T.self, from: JSONSerialization.data(withJSONObject: dict))
    }

    private func taskDTO(id: String = "t1", title: String = "Server title",
                         updatedAt: String, completedAt: String? = nil, reminderAt: String? = nil) -> TaskDTO {
        var d: [String: Any] = [
            "id": id, "title": title, "priority": "none", "isImportant": false,
            "isCompleted": completedAt != nil, "isArchived": false, "sortOrder": 0,
            "userId": "u", "createdAt": updatedAt, "updatedAt": updatedAt
        ]
        if let completedAt { d["completedAt"] = completedAt }
        if let reminderAt { d["reminderAt"] = reminderAt }
        return decode(TaskDTO.self, d)
    }

    private func fetchTask(_ context: ModelContext, _ id: String = "t1") throws -> TaskEntity? {
        try context.fetch(FetchDescriptor<TaskEntity>()).first { $0.id == id }
    }

    // MARK: - Task pull keeps the server's timestamps

    func testPulledTaskKeepsServerDates() async throws {
        let context = try makeContext()
        let repo = TaskRepository.shared
        repo.setModelContext(context)

        try await repo.syncTasksToLocal([taskDTO(updatedAt: "2026-11-16T18:36:05.000Z",
                                                 completedAt: "2026-11-16T18:36:05.000Z",
                                                 reminderAt: "2026-11-16T18:36:05.000Z")])
        let t = try XCTUnwrap(try fetchTask(context))
        XCTAssertEqual(t.updatedAt.timeIntervalSince1970, nov16)
        XCTAssertEqual(t.createdAt.timeIntervalSince1970, nov16)
        XCTAssertEqual(t.completedAt?.timeIntervalSince1970, nov16)
        XCTAssertEqual(t.reminderAt?.timeIntervalSince1970, nov16)

        // Update path (existing synced row) also takes the server's value.
        try await repo.syncTasksToLocal([taskDTO(updatedAt: "2026-11-16T18:36:06.000Z")])
        XCTAssertEqual(try XCTUnwrap(try fetchTask(context)).updatedAt.timeIntervalSince1970, nov16 + 1)
    }

    func testUnchangedTaskPullDoesNotRewrite() async throws {
        let context = try makeContext()
        let repo = TaskRepository.shared
        repo.setModelContext(context)
        let dto = taskDTO(updatedAt: "2026-01-01T00:00:00.000Z")
        try await repo.syncTasksToLocal([dto])
        let t = try XCTUnwrap(try fetchTask(context))
        let stamp = Date(timeIntervalSince1970: 1)
        t.lastSyncedAt = stamp
        try await repo.syncTasksToLocal([dto])
        XCTAssertEqual(t.lastSyncedAt, stamp, "An identical pull must not touch lastSyncedAt")
        XCTAssertEqual(t.updatedAt.timeIntervalSince1970, jan1)
    }

    // MARK: - Conflict resolution

    func testNewerLocalPendingEditSurvivesPull() async throws {
        let context = try makeContext()
        let repo = TaskRepository.shared
        repo.setModelContext(context)
        try await repo.syncTasksToLocal([taskDTO(updatedAt: "2026-01-01T00:00:00.000Z")])
        let t = try XCTUnwrap(try fetchTask(context))

        t.title = "Local edit"
        t.updatedAt = Date(timeIntervalSince1970: jun1)
        t.syncStatus = .pendingUpdate

        try await repo.syncTasksToLocal([taskDTO(updatedAt: "2026-01-01T00:00:00.000Z")])
        let after = try XCTUnwrap(try fetchTask(context))
        XCTAssertEqual(after.title, "Local edit")
        XCTAssertEqual(after.syncStatus, .pendingUpdate, "Must stay queued for push")
        XCTAssertEqual(after.updatedAt.timeIntervalSince1970, jun1)
    }

    func testNewerServerBeatsOlderLocalPendingEdit() async throws {
        let context = try makeContext()
        let repo = TaskRepository.shared
        repo.setModelContext(context)
        try await repo.syncTasksToLocal([taskDTO(updatedAt: "2026-01-01T00:00:00.000Z")])
        let t = try XCTUnwrap(try fetchTask(context))
        t.title = "Stale local edit"
        t.syncStatus = .pendingUpdate   // updatedAt stays Jan 1

        try await repo.syncTasksToLocal([taskDTO(title: "Server wins", updatedAt: "2026-06-01T00:00:00.000Z")])
        let after = try XCTUnwrap(try fetchTask(context))
        XCTAssertEqual(after.title, "Server wins")
        XCTAssertEqual(after.syncStatus, .synced)
    }

    // MARK: - Categories and tags

    func testCategoryPullKeepsServerDateAndSkipsUnchangedWrite() async throws {
        let context = try makeContext()
        let repo = CategoryRepository.shared
        repo.setModelContext(context)
        let dto = decode(CategoryDTO.self, [
            "id": "c1", "name": "Work", "sortOrder": 0, "userId": "u",
            "createdAt": "2026-01-01T00:00:00.000Z", "updatedAt": "2026-11-16T18:36:05.000Z"])
        try await repo.syncCategoriesToLocal([dto])
        let c = try XCTUnwrap(try context.fetch(FetchDescriptor<CategoryEntity>()).first)
        XCTAssertEqual(c.createdAt.timeIntervalSince1970, jan1)
        XCTAssertEqual(c.updatedAt.timeIntervalSince1970, nov16)

        let stamp = Date(timeIntervalSince1970: 1)
        c.lastSyncedAt = stamp
        try await repo.syncCategoriesToLocal([dto])
        XCTAssertEqual(c.lastSyncedAt, stamp, "Unchanged category pull must not rewrite lastSyncedAt")
    }

    func testNewerLocalPendingCategorySurvivesPull() async throws {
        let context = try makeContext()
        let repo = CategoryRepository.shared
        repo.setModelContext(context)
        let dto = decode(CategoryDTO.self, [
            "id": "c1", "name": "Work", "sortOrder": 0, "userId": "u",
            "createdAt": "2026-01-01T00:00:00.000Z", "updatedAt": "2026-01-01T00:00:00.000Z"])
        try await repo.syncCategoriesToLocal([dto])
        let c = try XCTUnwrap(try context.fetch(FetchDescriptor<CategoryEntity>()).first)
        c.name = "Renamed locally"
        c.updatedAt = Date(timeIntervalSince1970: jun1)
        c.syncStatus = .pendingUpdate
        try await repo.syncCategoriesToLocal([dto])
        XCTAssertEqual(c.name, "Renamed locally")
        XCTAssertEqual(c.syncStatus, .pendingUpdate)
    }

    func testTagPullKeepsServerDateAndSkipsUnchangedWrite() async throws {
        let context = try makeContext()
        let repo = TagRepository.shared
        repo.setModelContext(context)
        let dto = decode(TagDTO.self, [
            "id": "g1", "name": "home", "userId": "u",
            "createdAt": "2026-01-01T00:00:00.000Z", "updatedAt": "2026-11-16T18:36:05.000Z"])
        try await repo.syncTagsToLocal([dto])
        let g = try XCTUnwrap(try context.fetch(FetchDescriptor<TagEntity>()).first)
        XCTAssertEqual(g.updatedAt.timeIntervalSince1970, nov16)

        let stamp = Date(timeIntervalSince1970: 1)
        g.lastSyncedAt = stamp
        try await repo.syncTagsToLocal([dto])
        XCTAssertEqual(g.lastSyncedAt, stamp)
    }

    func testNewerLocalPendingTagSurvivesPull() async throws {
        let context = try makeContext()
        let repo = TagRepository.shared
        repo.setModelContext(context)
        let dto = decode(TagDTO.self, [
            "id": "g1", "name": "home", "userId": "u",
            "createdAt": "2026-01-01T00:00:00.000Z", "updatedAt": "2026-01-01T00:00:00.000Z"])
        try await repo.syncTagsToLocal([dto])
        let g = try XCTUnwrap(try context.fetch(FetchDescriptor<TagEntity>()).first)
        g.name = "renamed"
        g.updatedAt = Date(timeIntervalSince1970: jun1)
        g.syncStatus = .pendingUpdate
        try await repo.syncTagsToLocal([dto])
        XCTAssertEqual(g.name, "renamed")
        XCTAssertEqual(g.syncStatus, .pendingUpdate)
    }
}
