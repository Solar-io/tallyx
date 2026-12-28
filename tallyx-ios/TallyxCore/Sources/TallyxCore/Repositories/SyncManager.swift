import Foundation
import os.log
import SwiftData

// MARK: - Sync Logger

private let syncLog = Logger(subsystem: "io.tallyx.app", category: "Sync")

// MARK: - Sync Manager

@MainActor
public final class SyncManager: ObservableObject {
    @Published public private(set) var isSyncing = false
    @Published public private(set) var lastSyncedAt: Date?
    @Published public private(set) var syncError: Error?

    private let taskRepository: TaskRepository
    private let categoryRepository: CategoryRepository
    private let tagRepository: TagRepository
    private var hasModelContext = false

    /// False in device mode: every sync entry point returns without touching the server stack.
    public var isEnabled = true

    public static let shared = SyncManager()

    private init() {
        self.taskRepository = TaskRepository.shared
        self.categoryRepository = CategoryRepository.shared
        self.tagRepository = TagRepository.shared
        syncLog.info("SyncManager initialized")
    }

    private var storedContextDescription: String?

    public func setModelContext(_ context: ModelContext) {
        print("[SyncManager] setModelContext called")
        storedContextDescription = String(describing: ObjectIdentifier(context))
        print("[SyncManager] Context identity: \(storedContextDescription ?? "nil")")
        taskRepository.setModelContext(context)
        categoryRepository.setModelContext(context)
        tagRepository.setModelContext(context)
        hasModelContext = true
        print("[SyncManager] ModelContext set for all repositories - hasModelContext=true")
        syncLog.info("ModelContext set for all repositories")
    }

    public func verifyContext(_ viewContext: ModelContext, caller: String) {
        let viewContextId = String(describing: ObjectIdentifier(viewContext))
        let match = viewContextId == storedContextDescription
        print("[SyncManager] Context verification from \(caller): view=\(viewContextId) stored=\(storedContextDescription ?? "nil") match=\(match)")
    }

    // MARK: - Full Sync

    public func performFullSync() async {
        guard isEnabled else { return }
        print("\n========== FULL SYNC START ==========")
        print("Time: \(Date())")
        print("isSyncing: \(isSyncing)")
        print("hasModelContext: \(hasModelContext)")

        guard !isSyncing else {
            syncLog.warning("performFullSync called but already syncing - skipping")
            print("ABORT: Already syncing")
            print("========== FULL SYNC END ==========\n")
            return
        }

        guard hasModelContext else {
            syncLog.error("performFullSync called but ModelContext not set!")
            print("ABORT: No ModelContext!")
            print("========== FULL SYNC END ==========\n")
            return
        }

        isSyncing = true
        syncError = nil
        syncLog.info("Starting full sync...")

        defer {
            isSyncing = false
            syncLog.info("Full sync completed, isSyncing=false")
            print("========== FULL SYNC END ==========\n")
        }

        do {
            // Sync in order: tags, categories, then tasks (due to dependencies)
            print("[1/3] Syncing tags...")
            syncLog.info("Syncing tags...")
            try await tagRepository.performFullSync()
            print("[1/3] Tags DONE")

            print("[2/3] Syncing categories...")
            syncLog.info("Syncing categories...")
            try await categoryRepository.performFullSync()
            print("[2/3] Categories DONE")

            print("[3/3] Syncing tasks...")
            syncLog.info("Syncing tasks...")
            try await taskRepository.performFullSync()
            print("[3/3] Tasks DONE")

            lastSyncedAt = Date()
            print("SUCCESS: Full sync completed at \(lastSyncedAt!)")
            syncLog.info("Full sync completed successfully")
        } catch {
            AppLog.shared.log(.syncFailed, error: error)
            syncError = error
            print("FAILURE: \(error)")
            print("Error type: \(type(of: error))")
            if let localizedError = error as? LocalizedError {
                print("Error description: \(localizedError.errorDescription ?? "none")")
            }
            syncLog.error("Sync failed: \(error.localizedDescription)")
        }
    }

    // MARK: - Sync Individual Repositories

    public func syncTasks() async {
        guard isEnabled else { return }
        guard !isSyncing else { return }

        isSyncing = true
        syncError = nil

        defer {
            isSyncing = false
        }

        do {
            // Sync dependencies first (categories and tags) so tasks can link to them
            try await tagRepository.performFullSync()
            try await categoryRepository.performFullSync()
            try await taskRepository.performFullSync()
            lastSyncedAt = Date()
        } catch {
            AppLog.shared.log(.syncFailed, error: error)
            syncError = error
            print("Sync tasks failed: \(error)")
        }
    }

    public func syncCategories() async {
        guard isEnabled else { return }
        guard !isSyncing else { return }

        isSyncing = true
        syncError = nil
        defer { isSyncing = false }

        do {
            try await categoryRepository.performFullSync()
            lastSyncedAt = Date()
        } catch {
            AppLog.shared.log(.syncFailed, error: error)
            syncError = error
        }
    }

    public func syncTags() async {
        guard isEnabled else { return }
        guard !isSyncing else { return }

        isSyncing = true
        syncError = nil
        defer { isSyncing = false }

        do {
            try await tagRepository.performFullSync()
            lastSyncedAt = Date()
        } catch {
            AppLog.shared.log(.syncFailed, error: error)
            syncError = error
        }
    }

    // MARK: - Push Only (for optimistic updates)

    public func pushPendingChanges() async {
        guard isEnabled else { return }
        syncLog.info("pushPendingChanges starting...")
        do {
            syncLog.info("Syncing pending task changes...")
            try await taskRepository.syncPendingChanges()
            syncLog.info("Syncing pending category changes...")
            try await categoryRepository.syncPendingChanges()
            syncLog.info("Syncing pending tag changes...")
            try await tagRepository.syncPendingChanges()
            syncLog.info("pushPendingChanges completed successfully")
        } catch {
            AppLog.shared.log(.syncFailed, error: error)
            syncLog.error("Failed to push pending changes: \(error.localizedDescription)")
            syncError = error
        }
    }

    // MARK: - Pending Count

    public func getPendingChangesCount(context: ModelContext) -> Int {
        let pendingCreateValue = SyncStatus.pendingCreateValue
        let pendingUpdateValue = SyncStatus.pendingUpdateValue
        let pendingDeleteValue = SyncStatus.pendingDeleteValue

        do {
            let tasksCreate = try context.fetch(FetchDescriptor<TaskEntity>(
                predicate: #Predicate { $0.syncStatusRaw == pendingCreateValue }
            ))
            let tasksUpdate = try context.fetch(FetchDescriptor<TaskEntity>(
                predicate: #Predicate { $0.syncStatusRaw == pendingUpdateValue }
            ))
            let tasksDelete = try context.fetch(FetchDescriptor<TaskEntity>(
                predicate: #Predicate { $0.syncStatusRaw == pendingDeleteValue }
            ))
            return tasksCreate.count + tasksUpdate.count + tasksDelete.count
        } catch {
            AppLog.shared.log(.syncFailed, error: error)
            syncLog.error("Failed to count pending changes: \(error.localizedDescription)")
            return 0
        }
    }
}
