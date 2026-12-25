import Foundation
import os.log
import SwiftData

// MARK: - Category Logger

private let categoryLog = Logger(subsystem: "io.tallyx.app", category: "CategoryRepository")

// MARK: - Category Repository

@MainActor
public final class CategoryRepository: ObservableObject {
    // Lazy: device mode never touches the server stack (no AuthManager, no APIClient).
    private lazy var apiClient: APIClient = APIClient(configuration: Configuration.apiConfiguration)
    private var authManager: AuthManager { AuthManager.shared }
    private var modelContext: ModelContext?
    private var lastConfiguredEnvironment: Configuration.Environment

    public static let shared = CategoryRepository()

    private init() {
        self.lastConfiguredEnvironment = Configuration.Environment.current
    }

    private func ensureCorrectEnvironment() {
        if Configuration.Environment.current != lastConfiguredEnvironment {
            categoryLog.info("Environment changed, recreating API client")
            self.apiClient = APIClient(configuration: Configuration.apiConfiguration)
            self.lastConfiguredEnvironment = Configuration.Environment.current
        }
    }

    public func setModelContext(_ context: ModelContext) {
        print("[CategoryRepository] setModelContext called")
        self.modelContext = context
        categoryLog.info("ModelContext set")
        print("[CategoryRepository] ModelContext is now set")
    }

    // MARK: - Fetch from API

    public func fetchCategories() async throws -> [CategoryDTO] {
        print("[CategoryRepository] fetchCategories starting...")
        print("[CategoryRepository] isAuthenticated=\(self.authManager.isAuthenticated)")
        categoryLog.info("fetchCategories called, isAuthenticated=\(self.authManager.isAuthenticated)")

        print("[CategoryRepository] Getting access token...")
        let token = try await authManager.getAccessToken()
        print("[CategoryRepository] Got token: \(token.prefix(20))...")
        print("[CategoryRepository] Setting token on apiClient...")
        await apiClient.setAccessToken(token)

        print("[CategoryRepository] Calling GET /categories...")
        let response: CategoryListResponse = try await apiClient.get("/categories")
        print("[CategoryRepository] fetchCategories returned \(response.flat.count) categories")
        categoryLog.info("Fetched \(response.flat.count) categories from API")
        return response.flat
    }

    public func fetchCategory(id: String) async throws -> CategoryDTO {
        let token = try await authManager.getAccessToken()
        await apiClient.setAccessToken(token)

        return try await apiClient.get("/categories/\(APIPath.component(id))")
    }

    // MARK: - Sync to Local Storage

    public func syncCategoriesToLocal(_ dtos: [CategoryDTO]) async throws {
        print("[CategoryRepository] syncCategoriesToLocal called with \(dtos.count) DTOs")
        guard let context = modelContext else {
            print("[CategoryRepository] ERROR: modelContext is nil!")
            categoryLog.error("syncCategoriesToLocal called but modelContext is nil!")
            throw RepositoryError.noContext
        }
        print("[CategoryRepository] ModelContext is set")

        categoryLog.info("Syncing \(dtos.count) categories to local storage")

        var insertedCount = 0
        var updatedCount = 0
        var skippedCount = 0
        for dto in dtos {
            let descriptor = FetchDescriptor<CategoryEntity>(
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
                        print("[CategoryRepository] Server wins conflict for '\(dto.name)': server=\(serverUpdatedAt) > local=\(localUpdatedAt)")
                    }
                    updateEntity(entity, from: dto)
                    if entity.syncStatus != .synced { entity.syncStatus = .synced }
                    updatedCount += 1
                } else {
                    print("[CategoryRepository] Local wins conflict for '\(dto.name)': local=\(localUpdatedAt) > server=\(serverUpdatedAt)")
                    skippedCount += 1
                }
            } else {
                let entity = createEntity(from: dto)
                context.insert(entity)
                insertedCount += 1
            }
        }

        print("[CategoryRepository] Inserted: \(insertedCount), Updated: \(updatedCount)")
        print("[CategoryRepository] Saving context...")
        try context.save()
        print("[CategoryRepository] Context saved!")

        let allCategories = try context.fetch(FetchDescriptor<CategoryEntity>())
        print("[CategoryRepository] Verification: Total categories in local DB: \(allCategories.count)")
    }

    // MARK: - Create Category

    public func createCategory(_ create: CategoryCreateDTO) async throws -> CategoryDTO {
        let token = try await authManager.getAccessToken()
        await apiClient.setAccessToken(token)

        let category: CategoryDTO = try await apiClient.post("/categories", body: create)
        return category
    }

    public func createCategoryLocally(name: String, color: String? = nil, icon: String? = nil, parentId: String? = nil) throws -> CategoryEntity {
        guard let context = modelContext else {
            throw RepositoryError.noContext
        }

        let entity = CategoryEntity(
            name: name,
            color: color,
            icon: icon,
            parentId: parentId,
            syncStatus: .pendingCreate
        )

        context.insert(entity)
        try context.save()

        return entity
    }

    // MARK: - Update Category

    public func updateCategory(id: String, update: CategoryUpdateDTO) async throws -> CategoryDTO {
        let token = try await authManager.getAccessToken()
        await apiClient.setAccessToken(token)

        let category: CategoryDTO = try await apiClient.patch("/categories/\(APIPath.component(id))", body: update)
        return category
    }

    public func updateCategoryLocally(_ entity: CategoryEntity) throws {
        guard let context = modelContext else {
            throw RepositoryError.noContext
        }

        entity.updatedAt = Date()
        if entity.syncStatus == .synced {
            entity.syncStatus = .pendingUpdate
        }

        try context.save()
    }

    // MARK: - Delete Category

    public func deleteCategory(id: String) async throws {
        let token = try await authManager.getAccessToken()
        await apiClient.setAccessToken(token)

        try await apiClient.deleteNoContent("/categories/\(APIPath.component(id))")
    }

    public func deleteCategoryLocally(_ entity: CategoryEntity) throws {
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

        let pendingCreate = FetchDescriptor<CategoryEntity>(
            predicate: #Predicate { $0.syncStatusRaw == pendingCreateValue }
        )
        let pendingUpdate = FetchDescriptor<CategoryEntity>(
            predicate: #Predicate { $0.syncStatusRaw == pendingUpdateValue }
        )
        let pendingDelete = FetchDescriptor<CategoryEntity>(
            predicate: #Predicate { $0.syncStatusRaw == pendingDeleteValue }
        )

        for entity in try context.fetch(pendingCreate) {
            do {
                let dto = try await createCategory(CategoryCreateDTO(
                    name: entity.name,
                    color: entity.color,
                    icon: entity.icon,
                    parentId: entity.parentId
                ))
                entity.id = dto.id
                entity.syncStatus = .synced
                entity.lastSyncedAt = Date()
            } catch {
                print("Failed to sync create for category: \(entity.name)")
            }
        }

        for entity in try context.fetch(pendingUpdate) {
            do {
                _ = try await updateCategory(id: entity.id, update: CategoryUpdateDTO(
                    name: entity.name,
                    color: entity.color,
                    icon: entity.icon,
                    parentId: entity.parentId,
                    sortOrder: entity.sortOrder
                ))
                entity.syncStatus = .synced
                entity.lastSyncedAt = Date()
            } catch {
                print("Failed to sync update for category: \(entity.id)")
            }
        }

        for entity in try context.fetch(pendingDelete) {
            do {
                try await deleteCategory(id: entity.id)
                context.delete(entity)
            } catch {
                print("Failed to sync delete for category: \(entity.id)")
            }
        }

        try context.save()
    }

    // MARK: - Full Sync

    public func performFullSync() async throws {
        print("[CategoryRepository] performFullSync starting...")
        categoryLog.info("performFullSync starting...")

        print("[CategoryRepository] Step 1: syncPendingChanges...")
        try await syncPendingChanges()
        print("[CategoryRepository] Step 1 DONE")

        print("[CategoryRepository] Step 2: fetchCategories...")
        let remoteCategories = try await fetchCategories()
        print("[CategoryRepository] Step 2 DONE - got \(remoteCategories.count) categories")

        if remoteCategories.isEmpty {
            print("[CategoryRepository] WARNING: API returned 0 categories")
            categoryLog.warning("API returned 0 categories - this may indicate an issue")
        }

        print("[CategoryRepository] Step 3: syncCategoriesToLocal...")
        try await syncCategoriesToLocal(remoteCategories)
        print("[CategoryRepository] Step 3 DONE")
        categoryLog.info("Synced \(remoteCategories.count) categories to local storage")
        print("[CategoryRepository] performFullSync COMPLETE")
    }

    // MARK: - Helper Methods

    private func dateFromAnyCodable(_ value: AnyCodable) -> Date {
        ServerDate.parse(value) ?? Date()
    }

    private func createEntity(from dto: CategoryDTO) -> CategoryEntity {
        CategoryEntity(
            id: dto.id,
            name: dto.name,
            color: dto.color,
            icon: dto.icon,
            sortOrder: dto.sortOrder,
            parentId: dto.parentId,
            syncStatus: .synced,
            createdAt: dateFromAnyCodable(dto.createdAt),
            updatedAt: dateFromAnyCodable(dto.updatedAt)
        )
    }

    /// Writes only fields that differ, so an unchanged pull does not dirty the row.
    /// `lastSyncedAt` is refreshed only when something else changed.
    @discardableResult
    func updateEntity(_ entity: CategoryEntity, from dto: CategoryDTO) -> Bool {
        var changed = false
        if entity.name != dto.name { entity.name = dto.name; changed = true }
        if entity.color != dto.color { entity.color = dto.color; changed = true }
        if entity.icon != dto.icon { entity.icon = dto.icon; changed = true }
        if entity.sortOrder != dto.sortOrder { entity.sortOrder = dto.sortOrder; changed = true }
        if entity.parentId != dto.parentId { entity.parentId = dto.parentId; changed = true }
        if let newUpdatedAt = ServerDate.parse(dto.updatedAt), entity.updatedAt != newUpdatedAt {
            entity.updatedAt = newUpdatedAt
            changed = true
        }
        if changed { entity.lastSyncedAt = Date() }
        return changed
    }
}
