import Foundation
import os.log
import SwiftData

// MARK: - Task Logger

private let taskLog = Logger(subsystem: "io.tallyx.app", category: "TaskRepository")

// MARK: - Task Repository

@MainActor
public final class TaskRepository: ObservableObject {
    // Lazy: device mode never touches the server stack (no AuthManager, no APIClient).
    private lazy var apiClient: APIClient = APIClient(configuration: Configuration.apiConfiguration)
    private var authManager: AuthManager { AuthManager.shared }
    private var modelContext: ModelContext?
    private var lastConfiguredEnvironment: Configuration.Environment

    public static let shared = TaskRepository()

    private init() {
        self.lastConfiguredEnvironment = Configuration.Environment.current
    }

    /// Recreate API client if environment changed
    private func ensureCorrectEnvironment() {
        if Configuration.Environment.current != lastConfiguredEnvironment {
            taskLog.info("Environment changed from \(self.lastConfiguredEnvironment.displayName) to \(Configuration.Environment.current.displayName), recreating API client")
            self.apiClient = APIClient(configuration: Configuration.apiConfiguration)
            self.lastConfiguredEnvironment = Configuration.Environment.current
        }
    }

    public func setModelContext(_ context: ModelContext) {
        self.modelContext = context
        taskLog.info("ModelContext set")
    }

    // MARK: - Fetch from API

    public func fetchTasks(view: String? = nil, categoryId: String? = nil) async throws -> [TaskDTO] {
        print("[TaskRepository] fetchTasks starting...")
        ensureCorrectEnvironment()

        print("[TaskRepository] isAuthenticated=\(self.authManager.isAuthenticated)")
        print("[TaskRepository] API URL: \(Configuration.apiBaseURL.absoluteString)")
        taskLog.info("fetchTasks called, isAuthenticated=\(self.authManager.isAuthenticated), API: \(Configuration.apiBaseURL.absoluteString)")

        print("[TaskRepository] Getting access token...")
        let token = try await authManager.getAccessToken()
        print("[TaskRepository] Got token: \(token.prefix(20))...")

        print("[TaskRepository] Setting token on apiClient...")
        await apiClient.setAccessToken(token)

        // Fetch all tasks using pagination (API caps at 100 per request)
        var allTasks: [TaskDTO] = []
        var offset = 0
        let limit = 100  // Max allowed by API
        var hasMore = true

        while hasMore {
            var queryItems: [URLQueryItem] = [
                URLQueryItem(name: "limit", value: String(limit)),
                URLQueryItem(name: "offset", value: String(offset))
            ]
            if let view = view {
                queryItems.append(URLQueryItem(name: "view", value: view))
            }
            if let categoryId = categoryId {
                queryItems.append(URLQueryItem(name: "categoryId", value: categoryId))
            }

            print("[TaskRepository] Calling GET /tasks (offset=\(offset), limit=\(limit))...")
            let response: TaskListResponse = try await apiClient.get("/tasks", queryItems: queryItems)
            allTasks.append(contentsOf: response.tasks)
            hasMore = response.pagination.hasMore
            offset += limit
            print("[TaskRepository] Fetched \(response.tasks.count) tasks (total so far: \(allTasks.count), hasMore: \(hasMore))")
        }

        print("[TaskRepository] fetchTasks returned \(allTasks.count) tasks total")
        taskLog.info("fetchTasks returned \(allTasks.count) tasks total")
        return allTasks
    }

    public func fetchTask(id: String) async throws -> TaskDTO {
        let token = try await authManager.getAccessToken()
        await apiClient.setAccessToken(token)

        // API returns { "task": {...} } wrapper
        let response: TaskResponse = try await apiClient.get("/tasks/\(APIPath.component(id))")
        return response.task
    }

    // MARK: - Sync to Local Storage

    public func syncTasksToLocal(_ dtos: [TaskDTO]) async throws {
        print("[TaskRepository] syncTasksToLocal called with \(dtos.count) DTOs")
        guard let context = modelContext else {
            print("[TaskRepository] ERROR: modelContext is nil!")
            taskLog.error("syncTasksToLocal called but modelContext is nil!")
            throw RepositoryError.noContext
        }
        print("[TaskRepository] ModelContext is set")
        taskLog.info("syncTasksToLocal: Starting sync of \(dtos.count) tasks")

        // Pre-fetch all categories for efficient lookup
        let allCategories = try context.fetch(FetchDescriptor<CategoryEntity>())
        let categoryMap = Dictionary(uniqueKeysWithValues: allCategories.map { ($0.id, $0) })
        taskLog.info("syncTasksToLocal: Loaded \(allCategories.count) categories")

        // Pre-fetch all tags for efficient lookup
        let allTags = try context.fetch(FetchDescriptor<TagEntity>())
        let tagMap = Dictionary(uniqueKeysWithValues: allTags.map { ($0.id, $0) })
        taskLog.info("syncTasksToLocal: Loaded \(allTags.count) tags")

        var created = 0
        var updated = 0
        var skipped = 0

        // Debug: Count tasks with due dates from API
        let tasksWithDueDates = dtos.filter { $0.dueDate != nil }
        print("[TaskRepository] DEBUG: \(tasksWithDueDates.count) of \(dtos.count) tasks have dueDates from API")
        if let sample = tasksWithDueDates.first {
            print("[TaskRepository] DEBUG: Sample task with dueDate: '\(sample.title)' dueDate='\(sample.dueDate ?? "nil")'")
        }

        for dto in dtos {
            // Debug: Log "Wash face" tasks specifically
            if dto.title.lowercased().contains("wash face") {
                print("[TaskRepository] DEBUG 'Wash face' from API: id=\(dto.id) dueDate=\(dto.dueDate ?? "nil") isCompleted=\(dto.isCompleted)")
            }

            // Check if task exists locally
            let descriptor = FetchDescriptor<TaskEntity>(
                predicate: #Predicate { $0.id == dto.id }
            )
            let existing = try context.fetch(descriptor).first

            if let entity = existing {
                // Debug: Log "Wash face" tasks specifically
                if dto.title.lowercased().contains("wash face") {
                    print("[TaskRepository] DEBUG 'Wash face' LOCAL: id=\(entity.id) dueDate=\(String(describing: entity.dueDate)) isCompleted=\(entity.isCompleted) syncStatus=\(entity.syncStatusRaw)")
                }
                // Timestamp-based conflict resolution:
                // Compare server's updatedAt with local updatedAt
                // Server wins if it has newer data (source of truth)
                // An unparseable server timestamp counts as "not newer" so a pending local
                // edit is kept (it used to be stamped "now", making the server always win).
                let serverUpdatedAt = ServerDate.parse(dto.updatedAt) ?? .distantPast
                let localUpdatedAt = entity.updatedAt
                let serverIsNewer = serverUpdatedAt > localUpdatedAt

                // Debug: Log completion status changes
                if entity.isCompleted != dto.isCompleted {
                    print("[TaskRepository] COMPLETION CHANGE: '\(dto.title)' local=\(entity.isCompleted) server=\(dto.isCompleted) syncStatus=\(entity.syncStatusRaw) serverIsNewer=\(serverIsNewer)")
                }

                // Update if: already synced OR server has newer data
                if entity.syncStatus == .synced || serverIsNewer {
                    if serverIsNewer && entity.syncStatus != .synced {
                        taskLog.info("syncTasksToLocal: Server has newer data for task \(dto.id) (server: \(serverUpdatedAt), local: \(localUpdatedAt)) - overwriting local changes")
                        print("[TaskRepository] Server wins conflict for '\(dto.title)': server=\(serverUpdatedAt) > local=\(localUpdatedAt)")
                    }
                    // Log before update
                    let oldCompleted = entity.isCompleted
                    updateEntity(entity, from: dto)
                    if oldCompleted != entity.isCompleted {
                        print("[TaskRepository] UPDATED '\(dto.title)' isCompleted: \(oldCompleted) -> \(entity.isCompleted)")
                    }
                    // Clear any pending status since server data is now applied.
                    // Guarded so an already-synced row is not needlessly re-dirtied (UX-002).
                    if entity.syncStatus != .synced {
                        entity.syncStatus = .synced
                    }
                    // Update category relationship — only reassign when the linked id
                    // actually changed (avoids dirtying the row on every idempotent pull).
                    let newCategory = dto.categoryId.flatMap { categoryMap[$0] }
                    if entity.category?.id != newCategory?.id {
                        entity.category = newCategory
                    }
                    // Update tags relationship — compare the id sets before reassigning.
                    if let tagDTOs = dto.tags {
                        let newTagIds = tagDTOs.map { $0.id }.sorted()
                        if entity.tags.map({ $0.id }).sorted() != newTagIds {
                            entity.tags = tagDTOs.compactMap { tagMap[$0.id] }
                        }
                    }
                    // Debug: Log if dueDate was set
                    if dto.dueDate != nil && entity.dueDate == nil {
                        print("[TaskRepository] WARNING: Task '\(dto.title)' had dueDate '\(dto.dueDate!)' but entity.dueDate is nil after update!")
                    }
                    updated += 1
                } else {
                    // Local has newer changes - keep them and they'll be pushed on next sync
                    taskLog.info("syncTasksToLocal: Keeping local changes for task \(dto.id) (local: \(localUpdatedAt) > server: \(serverUpdatedAt))")
                    print("[TaskRepository] Local wins conflict for '\(dto.title)': local=\(localUpdatedAt) > server=\(serverUpdatedAt)")
                    if entity.isCompleted != dto.isCompleted {
                        print("[TaskRepository] WARNING: SKIPPING completion update for '\(dto.title)' - local=\(entity.isCompleted) but server=\(dto.isCompleted)")
                    }
                    skipped += 1
                }
            } else {
                // Create new local entity
                taskLog.info("syncTasksToLocal: Creating new local task: \(dto.title) (id: \(dto.id))")
                let entity = createEntity(from: dto)
                // Link category
                if let categoryId = dto.categoryId {
                    entity.category = categoryMap[categoryId]
                }
                // Link tags
                if let tagDTOs = dto.tags {
                    entity.tags = tagDTOs.compactMap { tagMap[$0.id] }
                }
                // Debug: Log if dueDate was set
                if dto.dueDate != nil && entity.dueDate == nil {
                    print("[TaskRepository] WARNING: Task '\(dto.title)' had dueDate '\(dto.dueDate!)' but entity.dueDate is nil after create!")
                }
                context.insert(entity)
                created += 1
            }
        }

        // MARK: - Remove Orphaned Tasks
        // Tasks that exist locally but NOT on the server (and are synced) should be deleted
        // This handles cases where tasks were deleted on web or recurrence patterns changed
        let serverTaskIds = Set(dtos.map { $0.id })
        let allLocalTasks = try context.fetch(FetchDescriptor<TaskEntity>())
        var deleted = 0

        for localTask in allLocalTasks {
            // Only delete if:
            // 1. Task is marked as synced (not pending local changes)
            // 2. Task ID is not in the server response
            if localTask.syncStatus == .synced && !serverTaskIds.contains(localTask.id) {
                print("[TaskRepository] DELETING orphaned task: '\(localTask.title)' id=\(localTask.id) dueDate=\(String(describing: localTask.dueDate))")
                taskLog.info("Deleting orphaned task: \(localTask.id) - \(localTask.title)")
                context.delete(localTask)
                deleted += 1
            }
        }

        if deleted > 0 {
            print("[TaskRepository] Deleted \(deleted) orphaned tasks that no longer exist on server")
        }

        print("[TaskRepository] Saving context...")
        try context.save()
        print("[TaskRepository] Context saved!")
        taskLog.info("syncTasksToLocal: Done - created: \(created), updated: \(updated), skipped: \(skipped), deleted: \(deleted)")

        // Verify save worked
        let allTasks = try context.fetch(FetchDescriptor<TaskEntity>())
        print("[TaskRepository] Verification: Total tasks in local DB: \(allTasks.count)")
        print("[TaskRepository] syncTasksToLocal DONE: created=\(created), updated=\(updated), skipped=\(skipped), deleted=\(deleted)")
    }

    // MARK: - Create Task

    public func createTask(_ create: TaskCreateDTO) async throws -> TaskDTO {
        let token = try await authManager.getAccessToken()
        await apiClient.setAccessToken(token)

        // API returns { "task": {...} } wrapper
        let response: TaskResponse = try await apiClient.post("/tasks", body: create)
        return response.task
    }

    public func createTaskLocally(title: String, notes: String? = nil, dueDate: Date? = nil, isImportant: Bool = false, categoryId: String? = nil) throws -> TaskEntity {
        guard let context = modelContext else {
            throw RepositoryError.noContext
        }

        let entity = TaskEntity(
            title: title,
            notes: notes,
            dueDate: dueDate,
            isImportant: isImportant,
            syncStatus: .pendingCreate
        )

        if let categoryId = categoryId {
            let descriptor = FetchDescriptor<CategoryEntity>(
                predicate: #Predicate { $0.id == categoryId }
            )
            entity.category = try context.fetch(descriptor).first
        }

        context.insert(entity)
        try context.save()

        return entity
    }

    // MARK: - Update Task

    public func updateTask(id: String, update: TaskUpdateDTO) async throws -> TaskDTO {
        let token = try await authManager.getAccessToken()
        await apiClient.setAccessToken(token)

        // API returns { "task": {...} } wrapper
        let response: TaskResponse = try await apiClient.patch("/tasks/\(APIPath.component(id))", body: update)
        return response.task
    }

    public func updateTaskLocally(_ entity: TaskEntity) throws {
        guard let context = modelContext else {
            throw RepositoryError.noContext
        }

        entity.updatedAt = Date()
        if entity.syncStatus == .synced {
            entity.syncStatus = .pendingUpdate
        }

        try context.save()
    }

    // MARK: - Delete Task

    public func deleteTask(id: String) async throws {
        let token = try await authManager.getAccessToken()
        await apiClient.setAccessToken(token)

        try await apiClient.deleteNoContent("/tasks/\(APIPath.component(id))")
    }

    public func deleteTaskLocally(_ entity: TaskEntity) throws {
        guard let context = modelContext else {
            throw RepositoryError.noContext
        }

        if entity.syncStatus == .pendingCreate {
            // Never synced, just delete
            context.delete(entity)
        } else {
            // Mark for deletion on next sync
            entity.syncStatus = .pendingDelete
            entity.isArchived = true
            entity.archivedAt = Date()
            // Stamp the delete so a pull can't treat the server copy as newer and revert it.
            entity.updatedAt = Date()
        }

        try context.save()
    }

    // MARK: - Toggle Completion

    public func toggleComplete(id: String) async throws -> TaskDTO {
        let token = try await authManager.getAccessToken()
        await apiClient.setAccessToken(token)

        // API returns { "task": {...} } wrapper
        let response: TaskResponse = try await apiClient.patch("/tasks/\(APIPath.component(id))/complete", body: EmptyBody())
        return response.task
    }

    // MARK: - Toggle Important

    public func toggleImportant(id: String) async throws -> TaskDTO {
        let token = try await authManager.getAccessToken()
        await apiClient.setAccessToken(token)

        // API returns { "task": {...} } wrapper
        let response: TaskResponse = try await apiClient.patch("/tasks/\(APIPath.component(id))/important", body: EmptyBody())
        return response.task
    }

    // MARK: - Sync Pending Changes

    public func syncPendingChanges() async throws {
        guard let context = modelContext else {
            taskLog.error("syncPendingChanges: No modelContext!")
            throw RepositoryError.noContext
        }

        // Ensure we're using the correct environment
        ensureCorrectEnvironment()

        // Ensure we have a fresh token
        let token = try await authManager.getAccessToken()
        await apiClient.setAccessToken(token)
        taskLog.info("syncPendingChanges: Token refreshed, API URL: \(Configuration.apiBaseURL.absoluteString)")

        // Debug: Check total tasks and their sync statuses
        let allTasksDescriptor = FetchDescriptor<TaskEntity>()
        let allTasks = try context.fetch(allTasksDescriptor)
        print("[TaskRepository] DEBUG: Total tasks in context: \(allTasks.count)")

        // Group by sync status for debugging
        var statusCounts: [String: Int] = [:]
        for task in allTasks {
            statusCounts[task.syncStatusRaw, default: 0] += 1
        }
        print("[TaskRepository] DEBUG: Tasks by syncStatus: \(statusCounts)")

        // Log any recent tasks (created in last 5 minutes)
        let fiveMinutesAgo = Date().addingTimeInterval(-300)
        let recentTasks = allTasks.filter { $0.createdAt > fiveMinutesAgo }
        if !recentTasks.isEmpty {
            print("[TaskRepository] DEBUG: Recent tasks (last 5 min):")
            for task in recentTasks {
                print("  - '\(task.title)' id=\(task.id) syncStatus=\(task.syncStatusRaw)")
            }
        }

        // Get all pending entities using raw string values for predicates
        let pendingCreateValue = SyncStatus.pendingCreateValue
        let pendingUpdateValue = SyncStatus.pendingUpdateValue
        let pendingDeleteValue = SyncStatus.pendingDeleteValue

        let pendingCreate = FetchDescriptor<TaskEntity>(
            predicate: #Predicate { $0.syncStatusRaw == pendingCreateValue }
        )
        let pendingUpdate = FetchDescriptor<TaskEntity>(
            predicate: #Predicate { $0.syncStatusRaw == pendingUpdateValue }
        )
        let pendingDelete = FetchDescriptor<TaskEntity>(
            predicate: #Predicate { $0.syncStatusRaw == pendingDeleteValue }
        )

        let createList = try context.fetch(pendingCreate)
        let updateList = try context.fetch(pendingUpdate)
        let deleteList = try context.fetch(pendingDelete)

        print("[TaskRepository] syncPendingChanges: \(createList.count) creates, \(updateList.count) updates, \(deleteList.count) deletes")
        taskLog.info("syncPendingChanges: \(createList.count) creates, \(updateList.count) updates, \(deleteList.count) deletes")

        var failedCount = 0
        var lastError: Error?

        // Sync creates, parents first: the server gives a new task its own id, and a subtask has to name that one.
        for entity in createList.filter({ $0.parentTaskId == nil }) + createList.filter({ $0.parentTaskId != nil }) {
            do {
                taskLog.info("Creating task: \(entity.title)")
                let dto = try await createTask(createDTOFrom(entity))
                let localId = entity.id
                for child in createList where child.parentTaskId == localId { child.parentTaskId = dto.id }
                entity.id = dto.id
                entity.syncStatus = .synced
                entity.lastSyncedAt = Date()
                taskLog.info("Created task successfully: \(dto.id)")
            } catch {
                taskLog.error("Failed to sync create for task '\(entity.title)': \(error.localizedDescription)")
                failedCount += 1
                lastError = error
            }
        }

        // Sync updates
        for entity in updateList {
            do {
                taskLog.info("Updating task: \(entity.id) - \(entity.title)")
                let updateDTO = updateDTOFrom(entity)
                taskLog.info("Update DTO: title=\(updateDTO.title ?? "nil"), isCompleted=\(updateDTO.isCompleted?.description ?? "nil")")
                _ = try await updateTask(id: entity.id, update: updateDTO)
                entity.syncStatus = .synced
                entity.lastSyncedAt = Date()
                taskLog.info("Updated task successfully: \(entity.id)")
            } catch let error as APIError where error == .notFound {
                // Task doesn't exist on server - create it instead
                taskLog.warning("Task \(entity.id) not found on server, creating new...")
                do {
                    let dto = try await createTask(createDTOFrom(entity))
                    entity.id = dto.id
                    entity.syncStatus = .synced
                    entity.lastSyncedAt = Date()
                    taskLog.info("Created task as new: \(dto.id)")
                } catch {
                    taskLog.error("Failed to create task after 404: \(error.localizedDescription)")
                    failedCount += 1
                    lastError = error
                }
            } catch {
                taskLog.error("Failed to sync update for task \(entity.id): \(error.localizedDescription)")
                if let apiError = error as? APIError {
                    taskLog.error("API Error details: \(apiError.errorDescription ?? "unknown")")
                }
                failedCount += 1
                lastError = error
            }
        }

        // Sync deletes
        for entity in deleteList {
            do {
                taskLog.info("Deleting task: \(entity.id)")
                try await deleteTask(id: entity.id)
                context.delete(entity)
                taskLog.info("Deleted task successfully: \(entity.id)")
            } catch let error as APIError where error == .notFound {
                // Task doesn't exist on server - just delete locally
                taskLog.warning("Task \(entity.id) not found on server, deleting locally only")
                context.delete(entity)
            } catch {
                taskLog.error("Failed to sync delete for task \(entity.id): \(error.localizedDescription)")
                failedCount += 1
                lastError = error
            }
        }

        try context.save()
        taskLog.info("syncPendingChanges: context saved, \(failedCount) failures")

        // If any operations failed, throw an error so the user knows
        if let error = lastError {
            throw RepositoryError.syncFailed("\(failedCount) operation(s) failed. Last error: \(error.localizedDescription)")
        }
    }

    // MARK: - Full Sync

    public func performFullSync() async throws {
        print("[TaskRepository] performFullSync starting...")
        taskLog.info("performFullSync starting...")

        // First push local changes (don't fail the whole sync if push fails)
        var pushError: Error?
        do {
            print("[TaskRepository] Pushing pending changes...")
            try await syncPendingChanges()
            print("[TaskRepository] Pushed pending changes successfully")
            taskLog.info("Pushed pending changes successfully")
        } catch {
            print("[TaskRepository] Push failed: \(error)")
            taskLog.error("Push failed but continuing with pull: \(error.localizedDescription)")
            pushError = error
        }

        // Then pull remote changes
        print("[TaskRepository] Fetching tasks from API...")
        let remoteTasks = try await fetchTasks()
        print("[TaskRepository] Fetched \(remoteTasks.count) tasks from API")
        taskLog.info("Fetched \(remoteTasks.count) tasks from API")

        if remoteTasks.isEmpty {
            print("[TaskRepository] WARNING: API returned 0 tasks!")
            taskLog.warning("API returned 0 tasks - this may indicate an issue")
        } else {
            print("[TaskRepository] First few tasks:")
            for task in remoteTasks.prefix(3) {
                print("  - '\(task.title)' (id: \(task.id))")
            }
        }

        print("[TaskRepository] Syncing \(remoteTasks.count) tasks to local storage...")
        try await syncTasksToLocal(remoteTasks)
        print("[TaskRepository] Synced to local storage successfully")
        taskLog.info("Synced \(remoteTasks.count) tasks to local storage")

        // If push failed, throw the error now so user knows
        if let error = pushError {
            print("[TaskRepository] Throwing push error: \(error)")
            throw error
        }
        print("[TaskRepository] performFullSync complete")
    }

    // MARK: - Helper Methods

    private func dateFromAnyCodable(_ value: AnyCodable?) -> Date? {
        ServerDate.parse(value)
    }

    private func dateFromAnyCodableRequired(_ value: AnyCodable) -> Date {
        ServerDate.parse(value) ?? Date()
    }

    /// Extract readable plain text from the server's `notes` value (SYNC-001).
    ///
    /// The server stores notes as a Lexical rich-text object (`{ root: ... }`).
    /// This delegates to `plainTextFromLexical`, which walks that tree into clean
    /// text (and passes bare strings through), instead of the old behaviour that
    /// dumped the raw Lexical JSON as a String. Never crashes on malformed input.
    private func notesFromAnyCodable(_ value: AnyCodable?) -> String? {
        plainTextFromLexical(value?.value)
    }

    /// Parse dueDate from API (format: YYYY-MM-DD)
    /// Uses local timezone so the date displays correctly without shifting
    private func parseDueDate(_ dateString: String?) -> Date? {
        guard let dateString = dateString else { return nil }
        let formatter = DateFormatter()
        formatter.dateFormat = "yyyy-MM-dd"
        // Don't set timezone - use local time so "2026-01-17" stays January 17th
        // regardless of the user's timezone
        let result = formatter.date(from: dateString)
        if result == nil {
            print("[TaskRepository] WARNING: Failed to parse dueDate '\(dateString)'")
        }
        return result
    }

    /// nil when the task does not repeat.
    private func recurrenceText(_ value: AnyCodable?) -> String? {
        value?.value is [String: Any] ? value?.jsonText : nil
    }

    private func createEntity(from dto: TaskDTO) -> TaskEntity {
        let entity = TaskEntity(
            id: dto.id,
            title: dto.title,
            notes: notesFromAnyCodable(dto.notes),
            dueDate: parseDueDate(dto.dueDate),
            dueTime: dto.dueTime,
            reminderAt: dateFromAnyCodable(dto.reminderAt),
            duration: dto.duration,
            priority: Priority(rawValue: dto.priority) ?? .none,
            difficulty: dto.difficulty.flatMap { Difficulty(rawValue: $0) },
            isImportant: dto.isImportant,
            isCompleted: dto.isCompleted,
            completedAt: dateFromAnyCodable(dto.completedAt),
            isArchived: dto.isArchived,
            archivedAt: dateFromAnyCodable(dto.archivedAt),
            sortOrder: dto.sortOrder,
            parentTaskId: dto.parentTaskId,
            syncStatus: .synced,
            createdAt: dateFromAnyCodableRequired(dto.createdAt),
            updatedAt: dateFromAnyCodableRequired(dto.updatedAt)
        )
        entity.recurrence = recurrenceText(dto.recurrence)
        return entity
    }

    /// Applies server DTO scalar fields onto `entity`, writing ONLY the fields whose
    /// value actually differs (idempotent upsert — UX-002). Assigning to a SwiftData
    /// `@Model` property always dirties the object even when the value is unchanged, which
    /// notifies every `@Query` and forces avoidable list re-diffing on each 30s sync; the
    /// per-field guards below suppress that churn. `lastSyncedAt` is refreshed only when
    /// something else changed, so a no-op pull writes nothing at all.
    ///
    /// Relationship fields (`category`, `tags`) are handled by the caller
    /// (`syncTasksToLocal`) with their own id-compare guards. Returns whether any field
    /// was modified.
    @discardableResult
    public func updateEntity(_ entity: TaskEntity, from dto: TaskDTO) -> Bool {
        var changed = false

        let newTitle = dto.title
        if entity.title != newTitle { entity.title = newTitle; changed = true }

        let newNotes = notesFromAnyCodable(dto.notes)
        if entity.notes != newNotes { entity.notes = newNotes; changed = true }

        let newDueDate = parseDueDate(dto.dueDate)
        if entity.dueDate != newDueDate { entity.dueDate = newDueDate; changed = true }

        let newDueTime = dto.dueTime
        if entity.dueTime != newDueTime { entity.dueTime = newDueTime; changed = true }

        let newReminderAt = dateFromAnyCodable(dto.reminderAt)
        if entity.reminderAt != newReminderAt { entity.reminderAt = newReminderAt; changed = true }

        let newDuration = dto.duration
        if entity.duration != newDuration { entity.duration = newDuration; changed = true }

        let newPriority = Priority(rawValue: dto.priority) ?? .none
        if entity.priority != newPriority { entity.priority = newPriority; changed = true }

        let newDifficulty = dto.difficulty.flatMap { Difficulty(rawValue: $0) }
        if entity.difficulty != newDifficulty { entity.difficulty = newDifficulty; changed = true }

        let newIsImportant = dto.isImportant
        if entity.isImportant != newIsImportant { entity.isImportant = newIsImportant; changed = true }

        let newIsCompleted = dto.isCompleted
        if entity.isCompleted != newIsCompleted { entity.isCompleted = newIsCompleted; changed = true }

        let newCompletedAt = dateFromAnyCodable(dto.completedAt)
        if entity.completedAt != newCompletedAt { entity.completedAt = newCompletedAt; changed = true }

        let newIsArchived = dto.isArchived
        if entity.isArchived != newIsArchived { entity.isArchived = newIsArchived; changed = true }

        let newArchivedAt = dateFromAnyCodable(dto.archivedAt)
        if entity.archivedAt != newArchivedAt { entity.archivedAt = newArchivedAt; changed = true }

        let newSortOrder = dto.sortOrder
        if entity.sortOrder != newSortOrder { entity.sortOrder = newSortOrder; changed = true }

        let newParentTaskId = dto.parentTaskId
        if entity.parentTaskId != newParentTaskId { entity.parentTaskId = newParentTaskId; changed = true }

        let newRecurrence = recurrenceText(dto.recurrence)
        if entity.recurrence != newRecurrence { entity.recurrence = newRecurrence; changed = true }

        // Unparseable server updatedAt: leave the local value alone (never stamp "now").
        if let newUpdatedAt = ServerDate.parse(dto.updatedAt), entity.updatedAt != newUpdatedAt {
            entity.updatedAt = newUpdatedAt
            changed = true
        }

        // Only touch lastSyncedAt when a real change landed, otherwise an unchanged row
        // would still be dirtied on every pull and defeat the idempotency guarantee.
        if changed { entity.lastSyncedAt = Date() }

        return changed
    }

    private func createDTOFrom(_ entity: TaskEntity) -> TaskCreateDTO {
        // Server expects dueDate as YYYY-MM-DD, reminderAt as ISO8601 datetime
        let dateOnlyFormatter = DateFormatter()
        dateOnlyFormatter.dateFormat = "yyyy-MM-dd"
        let isoFormatter = ISO8601DateFormatter()

        return TaskCreateDTO(
            title: entity.title,
            notes: entity.notes,
            dueDate: entity.dueDate.map { dateOnlyFormatter.string(from: $0) },
            dueTime: entity.dueTime,
            reminderAt: entity.reminderAt.map { isoFormatter.string(from: $0) },
            duration: entity.duration,
            priority: entity.priority.rawValue,
            difficulty: entity.difficulty?.rawValue,
            isImportant: entity.isImportant,
            categoryId: entity.category?.id,
            parentTaskId: entity.parentTaskId,
            tagIds: entity.tags.map { $0.id },
            recurrence: entity.recurrence.flatMap(AnyCodable.init(jsonText:))
        )
    }

    /// Public for the tests, which check what a push sends.
    public func updateDTOFrom(_ entity: TaskEntity) -> TaskUpdateDTO {
        // Server expects dueDate as YYYY-MM-DD, reminderAt as ISO8601 datetime
        let dateOnlyFormatter = DateFormatter()
        dateOnlyFormatter.dateFormat = "yyyy-MM-dd"
        let isoFormatter = ISO8601DateFormatter()

        return TaskUpdateDTO(
            title: entity.title,
            notes: entity.notes,
            dueDate: entity.dueDate.map { dateOnlyFormatter.string(from: $0) },
            dueTime: entity.dueTime,
            reminderAt: entity.reminderAt.map { isoFormatter.string(from: $0) },
            duration: entity.duration,
            priority: entity.priority.rawValue,
            difficulty: entity.difficulty?.rawValue,
            isImportant: entity.isImportant,
            isCompleted: entity.isCompleted,
            isArchived: entity.isArchived,
            categoryId: entity.category?.id,
            parentTaskId: entity.parentTaskId,
            sortOrder: entity.sortOrder,
            recurrence: entity.recurrence.flatMap(AnyCodable.init(jsonText:))
        )
    }
}

// MARK: - Supporting Types

public enum RepositoryError: Error, LocalizedError {
    case noContext
    case notFound
    case syncFailed(String)

    public var errorDescription: String? {
        switch self {
        case .noContext:
            return "Model context not set"
        case .notFound:
            return "Item not found"
        case .syncFailed(let message):
            return "Sync failed: \(message)"
        }
    }
}

struct EmptyBody: Codable {}
