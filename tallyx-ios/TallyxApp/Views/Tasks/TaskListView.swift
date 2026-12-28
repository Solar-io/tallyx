import SwiftUI
import SwiftData
import TallyxCore

// MARK: - View Type

enum TaskViewType {
    case all
    case important
    case planned
    case completed
    case today

    var title: String {
        switch self {
        case .all: return "Inbox"
        case .important: return "Important"
        case .planned: return "Scheduled"
        case .completed: return "Completed"
        case .today: return "Today"
        }
    }

    var emptyIcon: String {
        switch self {
        case .all: return "tray"
        case .important: return "star"
        case .planned: return "calendar"
        case .completed: return "checkmark.circle"
        case .today: return "sun.max"
        }
    }

    var emptyTitle: String {
        switch self {
        case .all: return "All clear"
        case .important: return "Focus on what matters"
        case .planned: return "Plan your time"
        case .completed: return "Nothing completed yet"
        case .today: return "What do you need to get done today?"
        }
    }

    var emptyMessage: String {
        switch self {
        case .all: return "Looks like everything's organized in projects."
        case .important: return "Star tasks to add them here."
        case .planned: return "Schedule tasks to see them here."
        case .completed: return "Completed tasks will appear here."
        case .today: return "Press the + button to add a task."
        }
    }

    /// The view's own order, used until another sort is picked. Lists without one are in Manual order.
    var defaultOrder: TaskOrder.Field {
        switch self {
        case .completed: return .finished
        case .today: return .today
        case .all, .important, .planned: return .manual
        }
    }

    /// What the sort menu calls that order.
    var defaultOrderName: String {
        switch self {
        case .completed: return "Finished"
        case .today: return "Important first"
        case .all, .important, .planned: return TaskSortOption.manual.rawValue
        }
    }

    var supportsGrouping: Bool {
        self == .planned || self == .all
    }
}

// MARK: - Sort Options

enum TaskSortOption: String, CaseIterable {
    case manual = "Manual"
    case priority = "Priority"
    case dueDate = "Date"
    case title = "Name"
    case createdAt = "Added"

    var icon: String {
        switch self {
        case .manual: return "line.3.horizontal"
        case .priority: return "flag"
        case .dueDate: return "calendar"
        case .title: return "textformat"
        case .createdAt: return "clock"
        }
    }
}

// MARK: - Group Options

enum TaskGroupOption: String, CaseIterable {
    case none = "None"
    case dueDate = "Date"
    case category = "Project"
    case priority = "Priority"

    var icon: String {
        switch self {
        case .none: return "list.bullet"
        case .dueDate: return "calendar"
        case .category: return "folder"
        case .priority: return "flag"
        }
    }
}

// MARK: - Date Group

enum DateGroup: String, CaseIterable {
    case overdue = "Overdue"
    case today = "Today"
    case thisWeek = "This Week"
    case nextWeek = "Next Week"
    case later = "Later"
    case noDueDate = "No Date"

    var sortOrder: Int {
        switch self {
        case .overdue: return 0
        case .today: return 1
        case .thisWeek: return 2
        case .nextWeek: return 3
        case .later: return 4
        case .noDueDate: return 5
        }
    }

    var headerColor: Color {
        switch self {
        case .overdue: return InkColor.groupOverdue
        case .today: return InkColor.groupToday
        case .thisWeek: return InkColor.groupLater
        case .nextWeek: return InkColor.groupLater
        case .later: return InkColor.groupLater
        case .noDueDate: return InkColor.groupLater
        }
    }
}

// MARK: - Task List View

struct TaskListView: View {
    let viewType: TaskViewType

    @Environment(\.modelContext) private var modelContext
    @EnvironmentObject var syncManager: SyncManager
    @Environment(\.libraryWriter) private var writer
    @EnvironmentObject private var session: LibrarySession
    // PERF-001 Fix D: batch-fault the `category`/`tags` relationships with the parent
    // fetch (instead of a lazy N+1 relationship fault per row during scroll). Prefetch
    // only changes HOW relationships are loaded, not WHICH rows are returned — results
    // are identical to a plain `@Query`.
    @Query(TaskListView.tasksFetchDescriptor) private var allTasks: [TaskEntity]

    /// Plain fetch (no predicate/sort — filtering & sorting stay in `filteredTasks`) with
    /// `category`/`tags` prefetched to avoid per-row relationship faults while scrolling.
    private static var tasksFetchDescriptor: FetchDescriptor<TaskEntity> {
        var descriptor = FetchDescriptor<TaskEntity>()
        descriptor.relationshipKeyPathsForPrefetching = [\.category, \.tags]
        return descriptor
    }

    @State private var searchText = ""
    @State private var sortOption: TaskSortOption = .manual
    @State private var sortAscending = false
    @State private var groupOption: TaskGroupOption = .none
    @State private var collapsedSections: Set<String> = []

    init(viewType: TaskViewType) {
        self.viewType = viewType
    }

    // MARK: - Filtered Tasks

    private var filteredTasks: [TaskEntity] {
        // Drop detached/deleted objects first (defense in depth for the SwiftData
        // detached-object crash), then apply the normal archived filter.
        var tasks = allTasks.liveTasks().filter { !$0.isArchived }

        switch viewType {
        case .all:
            tasks = tasks.filter { !$0.isCompleted }
        case .important:
            tasks = tasks.filter { $0.isImportant && !$0.isCompleted }
        case .planned:
            tasks = tasks.filter { $0.dueDate != nil && !$0.isCompleted }
        case .completed:
            tasks = tasks.filter { $0.isCompleted }
        case .today:
            let tomorrow = Calendar.current.date(byAdding: .day, value: 1, to: Calendar.current.startOfDay(for: Date()))!
            tasks = tasks.filter { task in
                guard let dueDate = task.dueDate else { return false }
                // Show tasks due today OR overdue (not completed)
                return dueDate < tomorrow && !task.isCompleted
            }
        }

        if !searchText.isEmpty {
            tasks = tasks.filter { $0.title.localizedCaseInsensitiveContains(searchText) }
        }

        return sortTasks(tasks)
    }

    private func sortTasks(_ tasks: [TaskEntity]) -> [TaskEntity] {
        let field: TaskOrder.Field
        switch sortOption {
        case .manual: field = viewType.defaultOrder
        case .priority: field = .priority
        case .dueDate: field = .dueDate
        case .title: field = .title
        case .createdAt: field = .createdAt
        }
        return TaskOrder.sorted(tasks, by: field, reversed: sortAscending)
    }

    // MARK: - Grouped Tasks

    private var groupedTasks: [(key: String, tasks: [TaskEntity], color: Color, duration: Int)] {
        guard groupOption != .none else {
            let totalDuration = filteredTasks.compactMap { $0.duration }.reduce(0, +)
            return [("All Tasks", filteredTasks, InkColor.textSecondary, totalDuration)]
        }

        var groups: [String: [TaskEntity]] = [:]

        for task in filteredTasks {
            let key: String
            switch groupOption {
            case .none:
                key = "All"
            case .dueDate:
                key = dateGroup(for: task.dueDate).rawValue
            case .category:
                key = task.category?.name ?? "No Project"
            case .priority:
                key = task.priority.displayName
            }

            if groups[key] == nil {
                groups[key] = []
            }
            groups[key]?.append(task)
        }

        return groups.map { key, tasks in
            let duration = tasks.compactMap { $0.duration }.reduce(0, +)
            let color: Color
            if groupOption == .dueDate, let dateGroup = DateGroup(rawValue: key) {
                color = dateGroup.headerColor
            } else {
                color = InkColor.textSecondary
            }
            return (key, tasks, color, duration)
        }.sorted { a, b in
            if groupOption == .dueDate {
                let orderA = DateGroup(rawValue: a.key)?.sortOrder ?? 99
                let orderB = DateGroup(rawValue: b.key)?.sortOrder ?? 99
                return orderA < orderB
            } else if groupOption == .priority {
                let priorities = ["High", "Medium", "Low", "None"]
                let indexA = priorities.firstIndex(of: a.key) ?? 99
                let indexB = priorities.firstIndex(of: b.key) ?? 99
                return indexA < indexB
            }
            return a.key < b.key
        }
    }

    private func dateGroup(for date: Date?) -> DateGroup {
        guard let date = date else { return .noDueDate }

        let calendar = Calendar.current
        let today = calendar.startOfDay(for: Date())
        let taskDate = calendar.startOfDay(for: date)

        if taskDate < today {
            return .overdue
        } else if calendar.isDateInToday(date) {
            return .today
        } else if let endOfWeek = calendar.date(byAdding: .day, value: 7, to: today),
                  taskDate < endOfWeek {
            return .thisWeek
        } else if let endOfNextWeek = calendar.date(byAdding: .day, value: 14, to: today),
                  taskDate < endOfNextWeek {
            return .nextWeek
        } else {
            return .later
        }
    }

    // MARK: - Body

    var body: some View {
        Group {
            if filteredTasks.isEmpty {
                emptyStateView
            } else {
                taskList
            }
        }
        .refreshable {
            await syncManager.syncTasks()
        }
        .toolbar {
            toolbarContent
        }
    }

    // MARK: - Task List

    private var taskList: some View {
        List {
            if groupOption == .none {
                flatTaskList
            } else {
                groupedTaskList
            }
        }
        .listStyle(.plain)
        .listSectionSpacing(InkMetrics.groupBlockGap)
        .inkListContainer()
    }

    // MARK: - Empty State

    private var emptyStateView: some View {
        InkEmptyState(
            icon: viewType.emptyIcon,
            title: viewType.emptyTitle,
            message: viewType.emptyMessage
        ) {
            // The first screen of a new install: how an assistant's tasks get here.
            if viewType == .today && !session.mode.isServer {
                Text("Tasks from your AI: connect Claude to Tallyx for Mac, turn on sync there, then pair this iPhone in Browse, Settings, Sync and devices. They arrive when Tallyx is open here.")
                    .font(InkFont.body(13))
                    .foregroundStyle(InkColor.textSecondary)
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, 32)
                    .accessibilityIdentifier("today.aiTasks")
            }
        }
    }

    // MARK: - Flat List

    private var flatTaskList: some View {
        // PERF-001 Fix A: run the filter+sort pipeline ONCE per body pass and reuse the
        // stored array + count. Previously `filteredTasks.count` was read inside the row
        // closure, which in a lazy List re-ran the entire O(n log n) pipeline for every
        // row as it scrolled in (→ O(n² log n) on first descent through ~900 tasks).
        let tasks = filteredTasks
        let count = tasks.count
        return Section {
            ForEach(Array(tasks.enumerated()), id: \.element.id) { index, task in
                TaskRowView(task: task)
                    .inkCardRow(position: .at(index, count: count))
            }
            .onDelete(perform: deleteTasks)
        }
    }

    // MARK: - Grouped List

    private var groupedTaskList: some View {
        ForEach(groupedTasks, id: \.key) { group in
            // `group.tasks` is already a materialized array on the loop value, so its
            // count is O(1); hoist it once for clarity/safety (PERF-001 Fix A).
            let count = group.tasks.count
            Section {
                if !collapsedSections.contains(group.key) {
                    ForEach(Array(group.tasks.enumerated()), id: \.element.id) { index, task in
                        TaskRowView(task: task)
                            .inkCardRow(position: .at(index, count: count))
                    }
                    .onDelete { offsets in
                        deleteTasksInGroup(group.tasks, at: offsets)
                    }
                }
            } header: {
                SectionHeaderView(
                    title: group.key,
                    taskCount: group.tasks.count,
                    totalDuration: group.duration,
                    color: group.color,
                    isCollapsed: collapsedSections.contains(group.key)
                ) {
                    withAnimation(.easeInOut(duration: 0.2)) {
                        if collapsedSections.contains(group.key) {
                            collapsedSections.remove(group.key)
                        } else {
                            collapsedSections.insert(group.key)
                        }
                    }
                }
                .inkGroupHeaderRow()
            }
        }
    }

    // MARK: - Toolbar

    @ToolbarContentBuilder
    private var toolbarContent: some ToolbarContent {
        ToolbarItem(placement: .topBarLeading) {
            if syncManager.isSyncing {
                ProgressView()
                    .scaleEffect(0.8)
            }
        }

        ToolbarItem(placement: .primaryAction) {
            Menu {
                // Sort options
                Menu {
                    ForEach(TaskSortOption.allCases, id: \.self) { option in
                        Button {
                            if sortOption == option {
                                sortAscending.toggle()
                            } else {
                                sortOption = option
                                sortAscending = false
                            }
                        } label: {
                            HStack {
                                Label(option == .manual ? viewType.defaultOrderName : option.rawValue,
                                      systemImage: option.icon)
                                if sortOption == option {
                                    Image(systemName: sortAscending ? "chevron.up" : "chevron.down")
                                }
                            }
                        }
                    }
                } label: {
                    Label("Sort", systemImage: "arrow.up.arrow.down")
                }

                // Group options
                if viewType.supportsGrouping {
                    Menu {
                        ForEach(TaskGroupOption.allCases, id: \.self) { option in
                            Button {
                                groupOption = option
                            } label: {
                                HStack {
                                    Label(option.rawValue, systemImage: option.icon)
                                    if groupOption == option {
                                        Image(systemName: "checkmark")
                                    }
                                }
                            }
                        }
                    } label: {
                        Label("Group", systemImage: "rectangle.3.group")
                    }
                }
            } label: {
                Image(systemName: "slider.horizontal.3")
            }
        }
    }

    // MARK: - Actions

    private func deleteTasks(at offsets: IndexSet) {
        for index in offsets {
            let task = filteredTasks[index]
            markTaskAsArchived(task)
        }
    }

    private func deleteTasksInGroup(_ tasks: [TaskEntity], at offsets: IndexSet) {
        for index in offsets {
            let task = tasks[index]
            markTaskAsArchived(task)
        }
    }

    private func markTaskAsArchived(_ task: TaskEntity) {
        let id = task.id
        let title = task.title
        let writer = writer
        Task {
            guard await session.attempt("delete the task", { try await writer.archiveTask(id: id) }) else { return }
            UndoCenter.shared.offer("Deleted “\(title)”") { try await writer.unarchiveTask(id: id) }
        }
    }
}

// MARK: - Section Header View

struct SectionHeaderView: View {
    let title: String
    let taskCount: Int
    let totalDuration: Int
    let color: Color
    let isCollapsed: Bool
    let onToggle: () -> Void

    var body: some View {
        Button(action: onToggle) {
            HStack(spacing: 8) {
                Image(systemName: isCollapsed ? "chevron.right" : "chevron.down")
                    .font(.system(size: 10, weight: .semibold))
                    .foregroundStyle(InkColor.textMuted)
                    .frame(width: 12)

                Text(title)
                    .inkGroupHeader(color: color)

                Text("\(taskCount)")
                    .inkMono(size: 11, weight: .medium, color: InkColor.textMuted)

                Spacer()

                if let durationText = Self.formatTotalDuration(totalDuration) {
                    Text(durationText)
                        .inkMono(size: 11, weight: .regular, color: InkColor.textMuted)
                }
            }
            .padding(.vertical, InkMetrics.groupHeaderVPadding)
        }
        .buttonStyle(.plain)
    }

    /// Mono total-duration label for the group header (nil when zero).
    static func formatTotalDuration(_ minutes: Int) -> String? {
        guard minutes > 0 else { return nil }
        if minutes >= 60 {
            let hours = minutes / 60
            let mins = minutes % 60
            return mins > 0 ? "\(hours)h \(mins)m" : "\(hours)h"
        }
        return "\(minutes)m"
    }
}

// MARK: - Group header row styling (canvas-aligned, no card background)

extension View {
    /// Style a `List` section header row as an Ink group header sitting on the
    /// canvas: clear background, no default insets, aligned to the card inset.
    func inkGroupHeaderRow() -> some View {
        self
            .listRowInsets(EdgeInsets(
                top: 0,
                leading: InkMetrics.screenHeaderHPadding,
                bottom: 0,
                trailing: InkMetrics.screenHeaderHPadding
            ))
            .listRowBackground(Color.clear)
            .textCase(nil)
    }
}

// MARK: - Preview

#Preview {
    NavigationStack {
        TaskListView(viewType: .today)
    }
    .modelContainer(for: TaskEntity.self, inMemory: true)
    .environmentObject(SyncManager.shared)
}

// MARK: - Archived

/// The web's Archived view. On the phone "delete" is archive, so this is where a deleted task is brought back.
struct ArchivedTasksView: View {
    @EnvironmentObject var session: LibrarySession
    @EnvironmentObject var notificationManager: NotificationManager
    @Environment(\.libraryWriter) private var writer
    @Environment(\.inkAccent) private var accent
    @Environment(\.modelContext) private var modelContext
    @Query private var allTasks: [TaskEntity]

    /// Most recently deleted first; subtasks too, each needs its own way back.
    static func archived(_ tasks: [TaskEntity]) -> [TaskEntity] {
        tasks.liveTasks().filter(\.isArchived).sorted {
            ($0.archivedAt ?? .distantPast, $0.id) > ($1.archivedAt ?? .distantPast, $1.id)
        }
    }

    /// The task, and every archived task above it: a subtask restored under a deleted task would stay hidden.
    static func toRestore(_ id: String, in tasks: [TaskEntity]) -> [String] {
        let byId = Dictionary(tasks.liveTasks().map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        var ids: [String] = []
        var seen: Set<String> = []
        var next: String? = id
        while let current = next, seen.insert(current).inserted, let task = byId[current] {
            if task.isArchived { ids.append(current) }
            next = task.parentTaskId
        }
        return ids
    }

    var body: some View {
        let tasks = Self.archived(allTasks)
        Group {
            if tasks.isEmpty {
                ContentUnavailableView("No archived tasks", systemImage: "archivebox",
                                       description: Text("Tasks you delete are kept here."))
            } else {
                List {
                    Section {
                        ForEach(tasks, id: \.id) { task in row(task) }
                    } footer: {
                        Text("Tasks you delete are kept here. Restore puts one back where it was.")
                            .font(InkFont.body(12)).foregroundStyle(InkColor.textMuted)
                    }
                    .listRowBackground(InkColor.cardSurface)
                }
                .scrollContentBackground(.hidden)
            }
        }
        .background(InkColor.canvas.ignoresSafeArea())
    }

    private func row(_ task: TaskEntity) -> some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text(task.title).font(InkFont.body(15)).foregroundStyle(InkColor.textPrimary).modifier(TaskTitleLines(lines: 2))
                if let name = task.category?.name {
                    Text(name).font(InkFont.body(12)).foregroundStyle(InkColor.textMuted).lineLimit(1)
                }
            }
            Spacer(minLength: 0)
            Button("Restore") { restore(task.id) }
                .buttonStyle(.borderless)
                .foregroundStyle(accent)
                .accessibilityLabel("Restore \(task.title)")
        }
        .accessibilityIdentifier("archived.row")
    }

    private func restore(_ id: String) {
        let ids = Self.toRestore(id, in: allTasks)
        let writer = writer
        Task {
            guard await session.attempt("restore the task", { for id in ids { try await writer.unarchiveTask(id: id) } }) else { return }
            let tasks = (try? modelContext.fetch(FetchDescriptor<TaskEntity>())) ?? []
            await notificationManager.syncAllNotifications(tasks: tasks)
        }
    }
}
