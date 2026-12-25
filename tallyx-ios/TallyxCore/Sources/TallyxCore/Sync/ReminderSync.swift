import Foundation
import SwiftData

/// What the app's notification layer offers `ReminderSync` (D_DESIGN 4.6). `NotificationManager` conforms.
@MainActor
public protocol ReminderScheduling: AnyObject {
    /// Cancel and re-schedule the reminder and the due-date notification of a live task.
    func reschedule(_ task: TaskEntity) async
    func cancel(taskId: String)
}

/// Keeps local notifications in step with synced data. After the engine commits a change (local or remote), the
/// projection is already in the store, so for each task that changed: a task that is visible, open and not
/// archived is rescheduled; anything else (completed, archived, deleted, hidden by a deleted ancestor) is cancelled.
/// Server mode never builds one.
@MainActor
public final class ReminderSync {
    private let context: ModelContext
    private let scheduler: ReminderScheduling

    public init(context: ModelContext, scheduler: ReminderScheduling) {
        self.context = context
        self.scheduler = scheduler
    }

    /// `records`: every record whose canonical form changed in one commit (`EngineEvent.applied`).
    public func handleApplied(records: [(coll: Key, id: Key)]) async {
        for (coll, id) in records where coll == TallyxSchema.tasks {
            await reconcile(taskId: id.value)
        }
    }

    public func reconcile(taskId: String) async {
        var d = FetchDescriptor<TaskEntity>(predicate: #Predicate { $0.id == taskId })
        d.fetchLimit = 1
        guard let task = try? context.fetch(d).first, !task.isCompleted, !task.isArchived else {
            scheduler.cancel(taskId: taskId)
            return
        }
        await scheduler.reschedule(task)
    }
}
