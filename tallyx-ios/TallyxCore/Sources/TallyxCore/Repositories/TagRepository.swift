import Foundation
import os.log
import SwiftData

// MARK: - Tag Logger

private let tagLog = Logger(subsystem: "io.tallyx.app", category: "TagRepository")

// MARK: - Tag Repository

@MainActor
public final class TagRepository: ObservableObject {
    // Lazy: device mode never touches the server stack (no AuthManager, no APIClient).
    private lazy var apiClient: APIClient = APIClient(configuration: Configuration.apiConfiguration)
    private var authManager: AuthManager { AuthManager.shared }
    private var modelContext: ModelContext?
    private var lastConfiguredEnvironment: Configuration.Environment

    public static let shared = TagRepository()

    private init() {
        self.lastConfiguredEnvironment = Configuration.Environment.current
    }

    private func ensureCorrectEnvironment() {
        if Configuration.Environment.current != lastConfiguredEnvironment {
            tagLog.info("Environment changed, recreating API client")
            self.apiClient = APIClient(configuration: Configuration.apiConfiguration)
            self.lastConfiguredEnvironment = Configuration.Environment.current
        }
    }

    public func setModelContext(_ context: ModelContext) {
        print("[TagRepository] setModelContext called")
        self.modelContext = context
        tagLog.info("ModelContext set")
        print("[TagRepository] ModelContext is now set")
    }

    // MARK: - Fetch from API

    public func fetchTags() async throws -> [TagDTO] {
        print("[TagRepository] fetchTags starting...")
        print("[TagRepository] isAuthenticated=\(self.authManager.isAuthenticated)")
        tagLog.info("fetchTags called, isAuthenticated=\(self.authManager.isAuthenticated)")

        print("[TagRepository] Getting access token...")
        let token = try await authManager.getAccessToken()
        print("[TagRepository] Got token: \(token.prefix(20))...")
        print("[TagRepository] Setting token on apiClient...")
        await apiClient.setAccessToken(token)

        print("[TagRepository] Calling GET /tags...")
        let response: TagListResponse = try await apiClient.get("/tags")
        print("[TagRepository] fetchTags returned \(response.tags.count) tags")
        tagLog.info("Fetched \(response.tags.count) tags from API")
        return response.tags
    }

    // MARK: - Sync to Local Storage

    public func syncTagsToLocal(_ dtos: [TagDTO]) async throws {
        print("[TagRepository] syncTagsToLocal called with \(dtos.count) DTOs")
        guard let context = modelContext else {
            print("[TagRepository] ERROR: modelContext is nil!")
            tagLog.error("syncTagsToLocal called but modelContext is nil!")
            throw RepositoryError.noContext
        }
        print("[TagRepository] ModelContext is set")
        tagLog.info("Syncing \(dtos.count) tags to local storage")

        var insertedCount = 0
        var updatedCount = 0
        var skippedCount = 0
        for dto in dtos {
            let descriptor = FetchDescriptor<TagEntity>(
                predicate: #Predicate { $0.id == dto.id }
            )
            let existing = try context.fetch(descriptor).first

            if let entity = existing {
                // Timestamp-based conflict resolution: server wins if newer
                let serverUpdatedAt = ServerDate.parse(dto.updatedAt) ?? .distantPast
                let localUpdatedAt = entity.updatedAt
                let serverIsNewer = serverUpdatedAt > localUpdatedAt

                if entity.syncStatus == .synced || serverIsNewer {
                    if serverIsNewer && entity.syncStatus != .synced {
                        print("[TagRepository] Server wins conflict for '\(dto.name)': server=\(serverUpdatedAt) > local=\(localUpdatedAt)")
                    }
                    updateEntity(entity, from: dto)
                    if entity.syncStatus != .synced { entity.syncStatus = .synced }
                    updatedCount += 1
                } else {
                    print("[TagRepository] Local wins conflict for '\(dto.name)': local=\(localUpdatedAt) > server=\(serverUpdatedAt)")
                    skippedCount += 1
                }
            } else {
                let entity = createEntity(from: dto)
                context.insert(entity)
                insertedCount += 1
            }
        }

        print("[TagRepository] Inserted: \(insertedCount), Updated: \(updatedCount), Skipped: \(skippedCount)")
        print("[TagRepository] Saving context...")
        try context.save()
        print("[TagRepository] Context saved!")

        let allTags = try context.fetch(FetchDescriptor<TagEntity>())
        print("[TagRepository] Verification: Total tags in local DB: \(allTags.count)")
    }

    // MARK: - Create Tag

    public func createTag(_ create: TagCreateDTO) async throws -> TagDTO {
        let token = try await authManager.getAccessToken()
        await apiClient.setAccessToken(token)

        let tag: TagDTO = try await apiClient.post("/tags", body: create)
        return tag
    }

    public func createTagLocally(name: String, color: String? = nil) throws -> TagEntity {
        guard let context = modelContext else {
            throw RepositoryError.noContext
        }

        let entity = TagEntity(
            name: name,
            color: color,
            syncStatus: .pendingCreate
        )

        context.insert(entity)
        try context.save()

        return entity
    }

    // MARK: - Update Tag

    public func updateTag(id: String, update: TagUpdateDTO) async throws -> TagDTO {
        let token = try await authManager.getAccessToken()
        await apiClient.setAccessToken(token)

        let tag: TagDTO = try await apiClient.patch("/tags/\(APIPath.component(id))", body: update)
        return tag
    }

    // MARK: - Delete Tag

    public func deleteTag(id: String) async throws {
        let token = try await authManager.getAccessToken()
        await apiClient.setAccessToken(token)

        try await apiClient.deleteNoContent("/tags/\(APIPath.component(id))")
    }

    public func deleteTagLocally(_ entity: TagEntity) throws {
        guard let context = modelContext else {
            throw RepositoryError.noContext
        }

        if entity.syncStatus == .pendingCreate {
            context.delete(entity)
        } else {
            entity.syncStatus = .pendingDelete
        }

        try context.save()
    }

    // MARK: - Sync Pending Changes

    public func syncPendingChanges() async throws {
        guard let context = modelContext else {
            throw RepositoryError.noContext
        }

        ensureCorrectEnvironment()

        let token = try await authManager.getAccessToken()
        await apiClient.setAccessToken(token)

        let pendingCreateValue = SyncStatus.pendingCreateValue
        let pendingUpdateValue = SyncStatus.pendingUpdateValue
        let pendingDeleteValue = SyncStatus.pendingDeleteValue

        let pendingCreate = FetchDescriptor<TagEntity>(
            predicate: #Predicate { $0.syncStatusRaw == pendingCreateValue }
        )
        let pendingUpdate = FetchDescriptor<TagEntity>(
            predicate: #Predicate { $0.syncStatusRaw == pendingUpdateValue }
        )
        let pendingDelete = FetchDescriptor<TagEntity>(
            predicate: #Predicate { $0.syncStatusRaw == pendingDeleteValue }
        )

        for entity in try context.fetch(pendingCreate) {
            do {
                let dto = try await createTag(TagCreateDTO(name: entity.name, color: entity.color))
                entity.id = dto.id
                entity.syncStatus = .synced
                entity.lastSyncedAt = Date()
            } catch {
                print("Failed to sync create for tag: \(entity.name)")
            }
        }

        for entity in try context.fetch(pendingUpdate) {
            do {
                _ = try await updateTag(id: entity.id, update: TagUpdateDTO(name: entity.name, color: entity.color))
                entity.syncStatus = .synced
                entity.lastSyncedAt = Date()
            } catch {
                print("Failed to sync update for tag: \(entity.id)")
            }
        }

        for entity in try context.fetch(pendingDelete) {
            do {
                try await deleteTag(id: entity.id)
                context.delete(entity)
            } catch {
                print("Failed to sync delete for tag: \(entity.id)")
            }
        }

        try context.save()
    }

    // MARK: - Full Sync

    public func performFullSync() async throws {
        print("[TagRepository] performFullSync starting...")
        tagLog.info("performFullSync starting...")

        print("[TagRepository] Step 1: syncPendingChanges...")
        try await syncPendingChanges()
        print("[TagRepository] Step 1 DONE")

        print("[TagRepository] Step 2: fetchTags...")
        let remoteTags = try await fetchTags()
        print("[TagRepository] Step 2 DONE - got \(remoteTags.count) tags")

        if remoteTags.isEmpty {
            print("[TagRepository] NOTE: API returned 0 tags (may be normal)")
            tagLog.warning("API returned 0 tags - this may be normal if no tags exist")
        }

        print("[TagRepository] Step 3: syncTagsToLocal...")
        try await syncTagsToLocal(remoteTags)
        print("[TagRepository] Step 3 DONE")
        tagLog.info("Synced \(remoteTags.count) tags to local storage")
        print("[TagRepository] performFullSync COMPLETE")
    }

    // MARK: - Helper Methods

    private func dateFromAnyCodable(_ value: AnyCodable) -> Date {
        ServerDate.parse(value) ?? Date()
    }

    private func dateFromAnyCodableOptional(_ value: AnyCodable?) -> Date {
        guard let value = value else { return Date() }
        return dateFromAnyCodable(value)
    }

    private func createEntity(from dto: TagDTO) -> TagEntity {
        TagEntity(
            id: dto.id,
            name: dto.name,
            color: dto.color,
            syncStatus: .synced,
            createdAt: dateFromAnyCodable(dto.createdAt),
            updatedAt: dateFromAnyCodableOptional(dto.updatedAt)
        )
    }

    /// Writes only fields that differ, so an unchanged pull does not dirty the row.
    /// `lastSyncedAt` is refreshed only when something else changed. A server tag with no
    /// (or unparseable) `updatedAt` leaves the local value alone instead of stamping "now".
    @discardableResult
    func updateEntity(_ entity: TagEntity, from dto: TagDTO) -> Bool {
        var changed = false
        if entity.name != dto.name { entity.name = dto.name; changed = true }
        if entity.color != dto.color { entity.color = dto.color; changed = true }
        if let newUpdatedAt = ServerDate.parse(dto.updatedAt), entity.updatedAt != newUpdatedAt {
            entity.updatedAt = newUpdatedAt
            changed = true
        }
        if changed { entity.lastSyncedAt = Date() }
        return changed
    }
}
