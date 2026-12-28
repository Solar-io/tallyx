import SwiftUI
import SwiftData
import TallyxCore

/// The task whose page is open. A row sets it and the tab view shows the page. The page used to hang on the row itself,
/// but a List rebuilds its rows at will, and drops the row of a task that has left the list: either one reset or closed
/// the page while it was being filled in.
@MainActor @Observable
final class OpenTaskPage {
    var task: TaskEntity?
}

/// A task's page, which closes when the task is deleted, here or on another device.
struct TaskPage: View {
    @Environment(\.dismiss) private var dismiss
    @Query private var found: [TaskEntity]
    private let cameFrom: String?

    init(id: String, cameFrom: String? = nil) {
        _found = Query(filter: #Predicate<TaskEntity> { $0.id == id && !$0.isArchived })
        self.cameFrom = cameFrom
    }

    var body: some View {
        if let task = found.liveTasks().first {
            TaskDetailView(task: task, cameFrom: cameFrom)
        } else {
            InkColor.canvas.ignoresSafeArea().onAppear { dismiss() }
        }
    }
}
