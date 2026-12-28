import SwiftUI
import SwiftData
import TallyxCore

// MARK: - Task Filter Options

enum TaskFilterOption: String, CaseIterable {
    case scheduled = "scheduled"
    case important = "important"
    case reminders = "reminders"
    case all = "all"

    var title: String {
        switch self {
        case .scheduled: return "Scheduled"
        case .important: return "Important"
        case .reminders: return "Reminders"
        case .all: return "All Tasks"
        }
    }

    var icon: String {
        switch self {
        case .scheduled: return "calendar"
        case .important: return "star.fill"
        case .reminders: return "bell.fill"
        case .all: return "checklist"
        }
    }

    var iconColor: Color {
        switch self {
        case .scheduled: return InkColor.groupLater
        case .important: return InkColor.flagActive
        case .reminders: return InkColor.groupLater
        case .all: return InkColor.textPrimary
        }
    }
}

// MARK: - Main Tab View

// MARK: - Undo

/// The one pending "that was deleted, undo?" offer. A newer one replaces it.
@MainActor
final class UndoCenter: ObservableObject {
    static let shared = UndoCenter()

    struct Offer: Identifiable {
        let id = UUID()
        let message: String
        let undo: () async throws -> Void
    }

    @Published var pending: Offer?

    func offer(_ message: String, seconds: Double = 8, undo: @escaping () async throws -> Void) {
        let next = Offer(message: message, undo: undo)
        withAnimation { pending = next }
        Task {
            try? await Task.sleep(for: .seconds(seconds))
            dismiss(next.id)
        }
    }

    func take() {
        guard let current = pending else { return }
        dismiss(current.id)
        Task { try? await current.undo() }
    }

    private func dismiss(_ id: UUID) {
        if pending?.id == id { withAnimation { pending = nil } }
    }
}

struct UndoBanner: View {
    @ObservedObject private var center = UndoCenter.shared
    @Environment(\.inkAccent) private var accent

    var body: some View {
        if let offer = center.pending {
            HStack(spacing: 12) {
                Text(offer.message)
                    .font(InkFont.body(14))
                    .foregroundStyle(InkColor.textPrimary)
                    .lineLimit(1)
                Spacer(minLength: 0)
                Button("Undo") { center.take() }
                    .font(InkFont.bodyMedium(14))
                    .foregroundStyle(accent)
                    .accessibilityIdentifier("undo")
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 12)
            .background(InkColor.cardSurface, in: RoundedRectangle(cornerRadius: 12))
            .shadow(color: .black.opacity(0.18), radius: 8, y: 2)
            .padding(.horizontal, 16)
            .padding(.top, 4)
            .transition(.move(edge: .top).combined(with: .opacity))
        }
    }
}

struct MainTabView: View {
    @EnvironmentObject var syncManager: SyncManager
    @State private var selectedTab = MainTabView.launchTab
    /// What the add sheet starts from, read when + is tapped. A `.sheet(isPresented:)` closure reads the state
    /// as it was when the body last looked, so a task added on the Important page came out unstarred.
    private struct AddContext: Identifiable {
        let id = UUID()
        let categoryId: String?
        let important: Bool
    }
    @State private var adding: AddContext?
    @State private var taskPage = OpenTaskPage()
    @Environment(\.modelContext) private var modelContext
    @State private var showingSyncError = false

    // Persisted filter selections
    @AppStorage("tasks.selectedFilter") private var selectedTaskFilter = TaskFilterOption.scheduled.rawValue
    @AppStorage("browse.selectedListId") private var selectedListId: String?

    // Browse quick navigation
    @State private var showBrowseImportant = false
    @State private var showBrowseReminders = false
    @State private var showBrowseCompleted = false
    @State private var showBrowseSettings = MainTabView.launchTab == Tab.browse.rawValue

    /// DEBUG only (`-TallyxSimOpen settings|sync`): start on Browse, where Settings opens. Release: Today.
    private static var launchTab: Int {
        #if DEBUG
        return SimHarness.launchOpen != nil ? Tab.browse.rawValue : Tab.today.rawValue
        #else
        return Tab.today.rawValue
        #endif
    }

    // Tab configuration
    // Internal (not private) so the pure `QuickAddContext` helpers can reference the raw
    // values instead of hard-coding tab indices.
    enum Tab: Int, CaseIterable {
        case today = 0
        case tasks = 1
        case browse = 2
        case search = 3

        var title: String {
            switch self {
            case .today: return "Today"
            case .tasks: return "Tasks"
            case .browse: return "Browse"
            case .search: return "Search"
            }
        }

        var icon: String {
            switch self {
            case .today: return "calendar"
            case .tasks: return "checklist"
            case .browse: return "square.grid.2x2"
            case .search: return "magnifyingglass"
            }
        }

        var selectedIcon: String {
            switch self {
            case .today: return "calendar"
            case .tasks: return "checklist"
            case .browse: return "square.grid.2x2.fill"
            case .search: return "magnifyingglass"
            }
        }
    }

    // MARK: - Active-list QuickAdd defaults (UX-001)

    /// The category id of the list the user is currently viewing (Browse → a category),
    /// or nil for every other surface. Fed to QuickAdd so new tasks inherit that list.
    private var activeListCategoryId: String? {
        QuickAddContext.activeListCategoryId(
            selectedTab: selectedTab,
            showImportant: showBrowseImportant,
            showReminders: showBrowseReminders,
            showSettings: showBrowseSettings,
            selectedListId: selectedListId
        )
    }

    /// Whether the currently-viewed surface implies the "important" default (Browse →
    /// Important, or Tasks tab → Important filter). Fed to QuickAdd's star toggle.
    private var activeImportantDefault: Bool {
        QuickAddContext.activeImportantDefault(
            selectedTab: selectedTab,
            showImportant: showBrowseImportant,
            selectedFilter: selectedTaskFilter
        )
    }

    var body: some View {
        ZStack(alignment: .bottom) {
            // Main content
            VStack(spacing: 0) {
            ReminderWarningBar()
            TabView(selection: $selectedTab) {
                // Today view
                TodayView()
                    .tag(Tab.today.rawValue)

                // Tasks (filtered view)
                TasksTabView(selectedFilter: $selectedTaskFilter)
                    .tag(Tab.tasks.rawValue)

                // Browse (lists)
                BrowseView(
                    selectedListId: $selectedListId,
                    showImportant: $showBrowseImportant,
                    showReminders: $showBrowseReminders,
                    showCompleted: $showBrowseCompleted,
                    showSettings: $showBrowseSettings
                )
                    .tag(Tab.browse.rawValue)

                // Search
                SearchView()
                    .tag(Tab.search.rawValue)
            }
            }

            // Custom tab bar with FAB
            VStack(spacing: 0) {
                // Top hairline
                Rectangle()
                    .fill(InkColor.hairline)
                    .frame(height: InkMetrics.hairlineWidthVisible)

                HStack(spacing: 0) {
                    // Today tab
                    tabButton(for: .today)

                    // Tasks tab
                    tabButton(for: .tasks)

                    // Center FAB space
                    Spacer()
                        .frame(width: 70)

                    // Browse tab with long-press menu
                    browseTabButton

                    // Search tab
                    tabButton(for: .search)
                }
                .padding(.horizontal, 8)
                .padding(.top, 8)
                .padding(.bottom, 4)
                .background(InkColor.cardSurface)
                // a tab bar has no room to grow: its labels stop short of the largest sizes
                .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
            }

            // Floating Action Button (centered above tab bar)
            FloatingActionButton {
                adding = AddContext(categoryId: activeListCategoryId, important: activeImportantDefault)
            }
            .offset(y: -28)
        }
        .ignoresSafeArea(.keyboard, edges: .bottom)
        .overlay(alignment: .top) { UndoBanner() }
        .sheet(item: $adding) { context in
            QuickAddTaskView(
                // Due-today is now the global default (2026-08-25) — was Today-tab-only.
                defaultDueToday: true,
                defaultCategoryId: context.categoryId,
                defaultImportant: context.important
            )
        }
        .sheet(item: $taskPage.task) { TaskPage(id: $0.id) }
        .environment(taskPage)
        .onChange(of: NotificationTap.shared.taskId, initial: true) { openTappedTask() }
        .alert("Sync Error", isPresented: $showingSyncError, presenting: syncManager.syncError) { error in
            Button("OK") {
                showingSyncError = false
            }
        } message: { error in
            Text(error.localizedDescription)
        }
        .onReceive(syncManager.$syncError) { newValue in
            if newValue != nil {
                showingSyncError = true
            }
        }
    }

    /// Show the task of a tapped reminder. One deleted since then opens nothing.
    private func openTappedTask() {
        guard let id = NotificationTap.shared.taskId else { return }
        NotificationTap.shared.taskId = nil
        let found = FetchDescriptor<TaskEntity>(predicate: #Predicate { $0.id == id && !$0.isArchived })
        guard let task = try? modelContext.fetch(found).first else { return }
        adding = nil
        taskPage.task = task
    }

    // MARK: - Tab Buttons

    private func tabButton(for tab: Tab) -> some View {
        Button {
            selectedTab = tab.rawValue
        } label: {
            VStack(spacing: 4) {
                Image(systemName: selectedTab == tab.rawValue ? tab.selectedIcon : tab.icon)
                    .font(.system(size: 22))
                    .symbolRenderingMode(.hierarchical)

                Text(tab.title)
                    .font(.custom(InkFontFamily.spaceGroteskMedium, size: 10, relativeTo: .caption2))
                    .lineLimit(1)
                    .minimumScaleFactor(0.7)
            }
            .frame(maxWidth: .infinity)
            .foregroundStyle(selectedTab == tab.rawValue ? InkColor.textPrimary : InkColor.textSecondary)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(tab.title)
        .accessibilityAddTraits(selectedTab == tab.rawValue ? .isSelected : [])
    }

    // Browse tab with long-press context menu for lists
    private var browseTabButton: some View {
        BrowseTabButton(
            isSelected: selectedTab == Tab.browse.rawValue,
            selectedListId: $selectedListId,
            showImportant: $showBrowseImportant,
            showReminders: $showBrowseReminders,
            showCompleted: $showBrowseCompleted,
            showSettings: $showBrowseSettings
        ) {
            selectedTab = Tab.browse.rawValue
        }
    }
}

// MARK: - QuickAdd active-context resolution (UX-001)

/// Pure helpers deriving the QuickAdd defaults from `MainTabView`'s navigation state.
/// Extracted from the view so the truth table is unit-testable without SwiftUI.
enum QuickAddContext {
    /// The active list's category id — only when the user is on the Browse tab viewing a
    /// specific category (not the Important / Reminders / Settings sub-surfaces).
    static func activeListCategoryId(selectedTab: Int,
                                     showImportant: Bool,
                                     showReminders: Bool,
                                     showSettings: Bool,
                                     selectedListId: String?) -> String? {
        guard selectedTab == MainTabView.Tab.browse.rawValue,
              !showImportant, !showReminders, !showSettings
        else { return nil }
        return selectedListId
    }

    /// True when the active surface is an "Important" view (Browse → Important, or the
    /// Tasks tab with the Important filter selected).
    static func activeImportantDefault(selectedTab: Int,
                                       showImportant: Bool,
                                       selectedFilter: String) -> Bool {
        (selectedTab == MainTabView.Tab.browse.rawValue && showImportant) ||
        (selectedTab == MainTabView.Tab.tasks.rawValue &&
         TaskFilterOption(rawValue: selectedFilter) == .important)
    }
}

// MARK: - Browse Tab Button (needs Query access)

struct BrowseTabButton: View {
    let isSelected: Bool
    @Binding var selectedListId: String?
    @Binding var showImportant: Bool
    @Binding var showReminders: Bool
    @Binding var showCompleted: Bool
    @Binding var showSettings: Bool
    let onTap: () -> Void

    @Query(sort: [SortDescriptor(\CategoryEntity.sortOrder), SortDescriptor(\CategoryEntity.id)])
    private var categories: [CategoryEntity]
    @Query private var allTasks: [TaskEntity]
    @State private var showPopover = false

    private func taskCount(for category: CategoryEntity) -> Int {
        allTasks.liveTasks().filter { $0.category?.id == category.id && !$0.isCompleted && !$0.isArchived }.count
    }

    var body: some View {
        Button {
            onTap()
        } label: {
            VStack(spacing: 4) {
                Image(systemName: isSelected ? "square.grid.2x2.fill" : "square.grid.2x2")
                    .font(.system(size: 22))
                    .symbolRenderingMode(.hierarchical)

                Text("Browse")
                    .font(.custom(InkFontFamily.spaceGroteskMedium, size: 10, relativeTo: .caption2))
                    .lineLimit(1)
                    .minimumScaleFactor(0.7)
            }
            .frame(maxWidth: .infinity)
            .foregroundStyle(isSelected ? InkColor.textPrimary : InkColor.textSecondary)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Browse")
        .accessibilityAddTraits(isSelected ? .isSelected : [])
        .simultaneousGesture(
            LongPressGesture(minimumDuration: 0.3)
                .onEnded { _ in
                    showPopover = true
                }
        )
        .popover(isPresented: $showPopover, attachmentAnchor: .point(.top), arrowEdge: .bottom) {
            BrowsePopoverContent(
                categories: categories,
                taskCount: taskCount,
                selectedListId: $selectedListId,
                showImportant: $showImportant,
                showReminders: $showReminders,
                showCompleted: $showCompleted,
                showSettings: $showSettings,
                showPopover: $showPopover,
                onTap: onTap
            )
            .presentationCompactAdaptation(.popover)
        }
    }
}

// MARK: - Browse Popover Content

struct BrowsePopoverContent: View {
    @Environment(\.inkAccent) private var accent
    let categories: [CategoryEntity]
    let taskCount: (CategoryEntity) -> Int
    @Binding var selectedListId: String?
    @Binding var showImportant: Bool
    @Binding var showReminders: Bool
    @Binding var showCompleted: Bool
    @Binding var showSettings: Bool
    @Binding var showPopover: Bool
    let onTap: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            // Filters section
            Text("Filters")
                .inkGroupHeader()
                .padding(.horizontal, 16)
                .padding(.top, 12)
                .padding(.bottom, 4)

            popoverButton(icon: "star.fill", color: InkColor.flagActive, title: "Important") {
                showImportant = true
                showReminders = false
                showSettings = false
                showCompleted = false
                selectedListId = nil
                showPopover = false
                onTap()
            }

            popoverButton(icon: "bell.fill", color: InkColor.groupLater, title: "Reminders") {
                showReminders = true
                showImportant = false
                showSettings = false
                showCompleted = false
                selectedListId = nil
                showPopover = false
                onTap()
            }

            popoverButton(icon: "checkmark.circle.fill", color: InkColor.groupToday, title: "Completed") {
                selectedListId = nil
                showImportant = false
                showReminders = false
                showSettings = false
                showCompleted = true
                showPopover = false
                onTap()
            }

            Divider()
                .padding(.vertical, 8)

            // Lists section
            Text("Lists")
                .inkGroupHeader()
                .padding(.horizontal, 16)
                .padding(.bottom, 4)

            popoverButton(icon: "folder.fill", color: accent, title: "All Lists") {
                selectedListId = nil
                showImportant = false
                showReminders = false
                showSettings = false
                showCompleted = false
                showPopover = false
                onTap()
            }

            ForEach(categories) { category in
                popoverCategoryButton(category: category)
            }

            Divider()
                .padding(.vertical, 8)

            // Settings
            popoverButton(icon: "gearshape", color: InkColor.textSecondary, title: "Settings") {
                showSettings = true
                showCompleted = false
                showImportant = false
                showReminders = false
                selectedListId = nil
                showPopover = false
                onTap()
            }
        }
        .padding(.vertical, 8)
        .frame(minWidth: 220)
        .background(InkColor.cardSurfaceElevated)
    }

    private func popoverButton(icon: String, color: Color, title: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 12) {
                Image(systemName: icon)
                    .foregroundStyle(color)
                    .frame(width: 20)
                Text(title)
                    .font(InkFont.body(15))
                    .foregroundStyle(InkColor.textPrimary)
                Spacer()
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 10)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    private func popoverCategoryButton(category: CategoryEntity) -> some View {
        Button {
            selectedListId = category.id
            showImportant = false
            showReminders = false
            showSettings = false
            showCompleted = false
            showPopover = false
            onTap()
        } label: {
            HStack(spacing: 12) {
                ProjectDot(hex: category.color, size: 12)
                    .padding(.leading, 4)
                Text(category.name)
                    .font(InkFont.body(15))
                    .foregroundStyle(InkColor.textPrimary)
                Spacer()
                Text("\(taskCount(category))")
                    .inkMono(size: 11, color: InkColor.textMuted)
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 10)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

// MARK: - Today View

struct TodayView: View {
    @Environment(\.modelContext) private var modelContext
    @EnvironmentObject var syncManager: SyncManager

    /// Mono date eyebrow, e.g. "TUESDAY · JUN 30".
    private var dateEyebrow: String {
        let formatter = DateFormatter()
        formatter.dateFormat = "EEEE '· 'MMM d"
        return formatter.string(from: Date()).uppercased()
    }

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                InkScreenHeader(title: "Today") {
                    Text(dateEyebrow)
                        .inkMono(size: 11, weight: .medium, color: InkColor.textSecondary)
                }

                TaskListView(viewType: .today)
            }
            .inkCanvas()
            .navigationBarHidden(true)
        }
    }
}

// MARK: - Tasks Tab View

struct TasksTabView: View {
    @Binding var selectedFilter: String

    private var currentFilter: TaskFilterOption {
        TaskFilterOption(rawValue: selectedFilter) ?? .scheduled
    }

    var body: some View {
        NavigationStack {
            Group {
                switch currentFilter {
                case .scheduled:
                    ScheduledTasksView()
                case .important:
                    TaskListView(viewType: .important)
                case .reminders:
                    RemindersTasksView()
                case .all:
                    TaskListView(viewType: .all)
                }
            }
            .navigationTitle(currentFilter.title)
            .toolbar {
                ToolbarItem(placement: .primaryAction) {
                    Menu {
                        ForEach(TaskFilterOption.allCases, id: \.self) { filter in
                            Button {
                                selectedFilter = filter.rawValue
                            } label: {
                                Label {
                                    HStack {
                                        Text(filter.title)
                                        if currentFilter == filter {
                                            Image(systemName: "checkmark")
                                        }
                                    }
                                } icon: {
                                    Image(systemName: filter.icon)
                                }
                            }
                        }
                    } label: {
                        Image(systemName: "line.3.horizontal.decrease.circle")
                    }
                }
            }
        }
    }
}

// MARK: - Scheduled Tasks View (grouped by due date, in manual order)

struct ScheduledTasksView: View {
    @Environment(\.modelContext) private var modelContext
    @Environment(\.libraryWriter) private var writer
    @EnvironmentObject private var session: LibrarySession
    @EnvironmentObject var syncManager: SyncManager
    @Query private var allTasks: [TaskEntity]

    private var activeTasks: [TaskEntity] {
        Self.listed(allTasks.liveTasks().filter { task in
            !task.isCompleted && !task.isArchived
        })
    }

    /// An undated subtask of a task listed here is on its parent's page, and counted on its parent's row:
    /// not listed again under No Date.
    static func listed(_ open: [TaskEntity]) -> [TaskEntity] {
        let ids = Set(open.map(\.id))
        return open.filter { task in
            task.dueDate != nil || !(task.parentTaskId.map(ids.contains) ?? false)
        }
    }

    private var groupedTasks: [(key: String, tasks: [TaskEntity], color: Color, sortDate: Date)] {
        // Group by date key, but also track the earliest actual date in each group for proper sorting
        var groups: [String: (tasks: [TaskEntity], earliestDate: Date?)] = [:]

        for task in activeTasks {
            let groupKey: String
            if let dueDate = task.dueDate {
                groupKey = dateGroupKey(for: dueDate)
            } else {
                groupKey = "No Date"
            }

            if groups[groupKey] == nil {
                groups[groupKey] = (tasks: [], earliestDate: task.dueDate)
            }
            groups[groupKey]?.tasks.append(task)
            // Track the earliest date in this group for sorting
            if let taskDate = task.dueDate, let currentEarliest = groups[groupKey]?.earliestDate {
                if taskDate < currentEarliest {
                    groups[groupKey]?.earliestDate = taskDate
                }
            }
        }

        return groups.map { key, value in
            let sortedTasks = TaskOrder.sorted(value.tasks)
            let color = dateGroupColor(for: key)
            // Use the earliest date in the group for sorting, or distant future for "No Date"
            let sortDate = value.earliestDate ?? Date.distantFuture
            return (key, sortedTasks, color, sortDate)
        }.sorted { $0.sortDate < $1.sortDate }
    }

    var body: some View {
        Group {
            if activeTasks.isEmpty {
                InkEmptyState(
                    icon: "checklist",
                    title: "No Tasks",
                    message: "Add a task to get started."
                )
            } else {
                List {
                    ForEach(groupedTasks, id: \.key) { group in
                        // `group.tasks` is materialized on the loop value; hoist count once
                        // for clarity/safety (PERF-001 Fix A).
                        let count = group.tasks.count
                        Section {
                            ForEach(Array(group.tasks.enumerated()), id: \.element.id) { index, task in
                                TaskRowView(task: task)
                                    .inkCardRow(position: .at(index, count: count))
                            }
                            .onDelete { offsets in offsets.forEach { delete(group.tasks[$0]) } }
                        } header: {
                            InkGroupHeader(
                                title: group.key,
                                color: group.color,
                                count: group.tasks.count
                            )
                            .inkGroupHeaderRow()
                        }
                    }
                }
                .listStyle(.plain)
                .listSectionSpacing(InkMetrics.groupBlockGap)
                .inkListContainer()
            }
        }
        .refreshable {
            await syncManager.syncTasks()
        }
    }

    /// Swipe to delete, as on Today: archived, with Undo.
    private func delete(_ task: TaskEntity) {
        let id = task.id
        let title = task.title
        let writer = writer
        Task {
            guard await session.attempt("delete the task", { try await writer.archiveTask(id: id) }) else { return }
            UndoCenter.shared.offer("Deleted \u{201C}\(title)\u{201D}") { try await writer.unarchiveTask(id: id) }
        }
    }

    private func dateGroupKey(for date: Date) -> String {
        let calendar = Calendar.current
        let today = calendar.startOfDay(for: Date())
        let taskDate = calendar.startOfDay(for: date)

        if taskDate < today {
            return "Overdue"
        } else if calendar.isDateInToday(date) {
            return "Today"
        } else if calendar.isDateInTomorrow(date) {
            return "Tomorrow"
        } else if let endOfWeek = calendar.date(byAdding: .day, value: 7, to: today),
                  taskDate < endOfWeek {
            let formatter = DateFormatter()
            formatter.dateFormat = "EEEE"
            return formatter.string(from: date)
        } else {
            let formatter = DateFormatter()
            formatter.dateFormat = "MMMM d"
            return formatter.string(from: date)
        }
    }

    private func dateGroupColor(for key: String) -> Color {
        switch key {
        case "Overdue": return InkColor.groupOverdue
        case "Today": return InkColor.groupToday
        case "Tomorrow": return InkColor.groupLater
        case "No Date": return InkColor.groupLater
        default:
            return InkColor.groupLater
        }
    }
}

// MARK: - Reminders Tasks View

struct RemindersTasksView: View {
    @Environment(\.modelContext) private var modelContext
    @EnvironmentObject var syncManager: SyncManager
    @Query private var allTasks: [TaskEntity]

    private var tasksWithReminders: [TaskEntity] {
        TaskOrder.sorted(allTasks.liveTasks().filter { task in
            !task.isCompleted && !task.isArchived && task.reminderAt != nil
        }, by: .reminder)
    }

    var body: some View {
        Group {
            if tasksWithReminders.isEmpty {
                InkEmptyState(
                    icon: "bell",
                    title: "No Reminders",
                    message: "Tasks with reminders will appear here."
                )
            } else {
                List {
                    // PERF-001 Fix A: run the liveTasks()+filter+sort pipeline ONCE and reuse
                    // the stored count, instead of reading `tasksWithReminders.count` per row.
                    let tasks = tasksWithReminders
                    let count = tasks.count
                    Section {
                        ForEach(Array(tasks.enumerated()), id: \.element.id) { index, task in
                            TaskRowView(task: task)
                                .inkCardRow(position: .at(index, count: count))
                        }
                    }
                }
                .listStyle(.plain)
                .listSectionSpacing(InkMetrics.groupBlockGap)
                .inkListContainer()
            }
        }
        .refreshable {
            await syncManager.syncTasks()
        }
    }
}

// MARK: - Browse View (Lists)

struct BrowseView: View {
    @Environment(\.inkAccent) private var accent
    @Binding var selectedListId: String?
    @Binding var showImportant: Bool
    @Binding var showReminders: Bool
    @Binding var showCompleted: Bool
    @Binding var showSettings: Bool
    @Query(sort: [SortDescriptor(\CategoryEntity.sortOrder), SortDescriptor(\CategoryEntity.id)])
    private var categories: [CategoryEntity]

    var body: some View {
        NavigationStack {
            Group {
                if showImportant {
                    TaskListView(viewType: .important)
                        .navigationTitle("Important")
                        .toolbar {
                            ToolbarItem(placement: .topBarLeading) {
                                Button {
                                    showImportant = false
                                } label: {
                                    Image(systemName: "chevron.left")
                                }
                            }
                        }
                } else if showReminders {
                    RemindersTasksView()
                        .navigationTitle("Reminders")
                        .toolbar {
                            ToolbarItem(placement: .topBarLeading) {
                                Button {
                                    showReminders = false
                                } label: {
                                    Image(systemName: "chevron.left")
                                }
                            }
                        }
                } else if showCompleted {
                    TaskListView(viewType: .completed)
                        .navigationTitle("Completed")
                        .toolbar {
                            ToolbarItem(placement: .topBarLeading) {
                                Button {
                                    showCompleted = false
                                } label: {
                                    Image(systemName: "chevron.left")
                                }
                            }
                        }
                } else if showSettings {
                    SettingsView()
                        .toolbar {
                            ToolbarItem(placement: .topBarLeading) {
                                Button {
                                    showSettings = false
                                } label: {
                                    Image(systemName: "chevron.left")
                                }
                            }
                        }
                } else if let listId = selectedListId,
                   let category = categories.first(where: { $0.id == listId }) {
                    CategoryDetailView(category: category)
                        .navigationTitle(category.name)
                        .toolbar {
                            ToolbarItem(placement: .topBarLeading) {
                                Button {
                                    selectedListId = nil
                                } label: {
                                    Image(systemName: "chevron.left")
                                }
                            }
                        }
                } else {
                    browseList
                }
            }
        }
    }

    private var browseList: some View {
        List {
            // Filters section
            Section {
                Button {
                    showImportant = true
                } label: {
                    browseRow(icon: "star.fill", iconColor: InkColor.flagActive, title: "Important")
                }
                .buttonStyle(.plain)

                Button {
                    showReminders = true
                } label: {
                    browseRow(icon: "bell.fill", iconColor: InkColor.groupLater, title: "Reminders")
                }
                .buttonStyle(.plain)

                NavigationLink {
                    TaskListView(viewType: .completed)
                        .navigationTitle("Completed")
                } label: {
                    browseRow(icon: "checkmark.circle.fill", iconColor: InkColor.groupToday, title: "Completed")
                }

                NavigationLink {
                    ArchivedTasksView()
                        .navigationTitle("Archived")
                } label: {
                    browseRow(icon: "archivebox.fill", iconColor: InkColor.textSecondary, title: "Archived")
                }
            } header: {
                Text("Filters").inkGroupHeader()
            }
            .listRowBackground(InkColor.cardSurface)
            .listRowSeparatorTint(InkColor.hairline)

            // Lists section (categories)
            Section {
                NavigationLink {
                    CategoryListView()
                } label: {
                    browseRow(icon: "folder.fill", iconColor: accent, title: "All Lists")
                }

                ForEach(categories) { category in
                    Button {
                        selectedListId = category.id
                    } label: {
                        HStack(spacing: 12) {
                            ProjectDot(hex: category.color, size: 12)
                            Text(category.name)
                                .font(InkFont.body(15))
                                .foregroundStyle(InkColor.textPrimary)
                            Spacer()
                            Text("\(category.tasks.filter { !$0.isCompleted && !$0.isArchived }.count)")
                                .inkMono(size: 12, color: InkColor.textMuted)
                            Image(systemName: "chevron.right")
                                .font(.system(size: 11, weight: .semibold))
                                .foregroundStyle(InkColor.textMuted)
                        }
                        // without this only the name and the arrow take a tap
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                }
            } header: {
                Text("Lists").inkGroupHeader()
            }
            .listRowBackground(InkColor.cardSurface)
            .listRowSeparatorTint(InkColor.hairline)

            // Settings
            Section {
                Button {
                    showSettings = true
                } label: {
                    browseRow(icon: "gearshape", iconColor: InkColor.textSecondary, title: "Settings")
                }
                .buttonStyle(.plain)
            }
            .listRowBackground(InkColor.cardSurface)
        }
        .listStyle(.insetGrouped)
        .inkListContainer()
        .navigationTitle("Browse")
    }

    /// A single Ink-styled browse row (SF icon in Ink tint + Hanken label).
    private func browseRow(icon: String, iconColor: Color, title: String) -> some View {
        HStack(spacing: 12) {
            Image(systemName: icon)
                .foregroundStyle(iconColor)
                .frame(width: 22)
            Text(title)
                .font(InkFont.body(15))
                .foregroundStyle(InkColor.textPrimary)
            Spacer()
        }
        .contentShape(Rectangle())
    }
}

// MARK: - Search View

struct SearchView: View {
    @State private var searchText = ""
    @Query private var allTasks: [TaskEntity]
    @EnvironmentObject var syncManager: SyncManager

    private var filteredTasks: [TaskEntity] {
        guard !searchText.isEmpty else { return [] }
        return TaskOrder.sorted(allTasks.liveTasks().filter { task in
            !task.isArchived &&
            (task.title.localizedCaseInsensitiveContains(searchText) ||
             (task.notes?.localizedCaseInsensitiveContains(searchText) ?? false) ||
             (task.category?.name.localizedCaseInsensitiveContains(searchText) ?? false) ||
             task.tags.contains { $0.name.localizedCaseInsensitiveContains(searchText) })
        })
    }

    var body: some View {
        NavigationStack {
            Group {
                if searchText.isEmpty {
                    InkEmptyState(
                        icon: "magnifyingglass",
                        title: "Search Tasks",
                        message: "Enter a search term to find tasks, lists, or tags."
                    )
                } else if filteredTasks.isEmpty {
                    InkEmptyState(
                        icon: "magnifyingglass",
                        title: "No Results",
                        message: "No tasks match \"\(searchText)\"."
                    )
                } else {
                    List {
                        // PERF-001 Fix A: run the search filter pipeline ONCE and reuse the
                        // stored count, instead of reading `filteredTasks.count` per row.
                        let tasks = filteredTasks
                        let count = tasks.count
                        Section {
                            ForEach(Array(tasks.enumerated()), id: \.element.id) { index, task in
                                TaskRowView(task: task)
                                    .inkCardRow(position: .at(index, count: count))
                            }
                        }
                    }
                    .listStyle(.plain)
                    .listSectionSpacing(InkMetrics.groupBlockGap)
                    .inkListContainer()
                }
            }
            .searchable(text: $searchText, prompt: "Tasks, lists, and more...")
            .navigationTitle("Search")
        }
    }
}

#Preview {
    MainTabView()
        .modelContainer(for: [TaskEntity.self, CategoryEntity.self, TagEntity.self], inMemory: true)
        .environmentObject(AuthManager.shared)
        .environmentObject(SyncManager.shared)
}
