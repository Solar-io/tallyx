import SwiftUI
import SwiftData
import TallyxCore

// MARK: - The parent of a subtask

/// Hands over a subtask's parent while there is one to show; a deleted (archived) parent is not.
struct ParentTask<Content: View>: View {
    @Query private var found: [TaskEntity]
    private let content: (TaskEntity) -> Content

    init(id: String, @ViewBuilder content: @escaping (TaskEntity) -> Content) {
        var one = FetchDescriptor<TaskEntity>(predicate: #Predicate { $0.id == id && !$0.isArchived })
        one.fetchLimit = 1
        _found = Query(one)
        self.content = content
    }

    var body: some View {
        if let parent = found.liveTasks().first { content(parent) }
    }
}

// MARK: - How many subtasks a row has

/// Hands over how many of a task's subtasks are done, out of how many (none: 0 of 0).
struct SubtaskCount<Content: View>: View {
    @Query private var found: [TaskEntity]
    private let content: (Int, Int) -> Content

    init(of id: String, @ViewBuilder content: @escaping (Int, Int) -> Content) {
        let parent: String? = id
        _found = Query(filter: #Predicate<TaskEntity> { $0.parentTaskId == parent && !$0.isArchived })
        self.content = content
    }

    var body: some View {
        let subtasks = found.liveTasks()
        content(subtasks.filter(\.isCompleted).count, subtasks.count)
    }
}

/// The mark on a row whose task has subtasks: "1/3".
struct SubtaskMark: View {
    let done: Int
    let total: Int

    var body: some View {
        HStack(spacing: 3) {
            Image(systemName: "checklist")
                .font(.system(size: 10, weight: .semibold))
                .foregroundStyle(InkColor.textSecondary)
            Text("\(done)/\(total)")
                .inkMono(size: 11, color: InkColor.textSecondary)
        }
        .lineLimit(1)
        .fixedSize()
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(done) of \(total) subtasks done")
        .accessibilityIdentifier("row.subtasks")
    }
}

// MARK: - The subtasks on a task's page

struct SubtasksSection: View {
    @Environment(\.inkAccent) private var accent
    @Environment(\.libraryWriter) private var writer
    @EnvironmentObject private var session: LibrarySession
    @Query private var found: [TaskEntity]
    /// One level, as in the web's task panel: a subtask lists the subtasks it came with but takes no new ones.
    private let canAdd: Bool
    @Binding private var newTitle: String
    private let page: ScrollViewProxy
    private let add: () -> Void
    private let open: (TaskEntity) -> Void
    @FocusState private var typing: Bool

    init(of task: TaskEntity, newTitle: Binding<String>, page: ScrollViewProxy, add: @escaping () -> Void,
         open: @escaping (TaskEntity) -> Void) {
        let parent: String? = task.id
        _found = Query(filter: #Predicate<TaskEntity> { $0.parentTaskId == parent && !$0.isArchived },
                       sort: [SortDescriptor(\TaskEntity.sortOrder), SortDescriptor(\TaskEntity.createdAt),
                              SortDescriptor(\TaskEntity.id)])
        canAdd = task.parentTaskId == nil
        _newTitle = newTitle
        self.page = page
        self.add = add
        self.open = open
    }

    var body: some View {
        let subtasks = found.liveTasks()
        if canAdd || !subtasks.isEmpty {
            Section {
                ForEach(subtasks) { row($0) }
                if canAdd { addRow }
            } header: {
                HStack {
                    Text("Subtasks").inkGroupHeader()
                    Spacer()
                    if !subtasks.isEmpty {
                        Text("\(subtasks.filter(\.isCompleted).count)/\(subtasks.count)")
                            .inkMono(size: 11, weight: .medium, color: InkColor.textSecondary)
                            .accessibilityLabel("\(subtasks.filter(\.isCompleted).count) of \(subtasks.count) completed")
                    }
                }
            }
            .listRowBackground(InkColor.cardSurface)
            .onChange(of: subtasks.count) {
                // each one added pushes the box down, under the keyboard
                if typing { withAnimation { page.scrollTo(Self.addRowId, anchor: .bottom) } }
            }
        }
    }

    private static let addRowId = "addSubtask"

    private func row(_ subtask: TaskEntity) -> some View {
        HStack(spacing: InkMetrics.rowContentSpacing) {
            Button {
                let id = subtask.id, done = !subtask.isCompleted
                Task { await session.attempt("change the task") { try await writer.setCompleted(id: id, done) } }
            } label: {
                InkCheckbox(isCompleted: subtask.isCompleted)
                    .frame(minHeight: 28)
                    .contentShape(Rectangle().inset(by: -8)) // a finger's width, in the same row height
            }
            .buttonStyle(.plain)
            .accessibilityLabel(subtask.isCompleted ? "Mark incomplete" : "Mark complete")

            Button {
                open(subtask)
            } label: {
                HStack {
                    Text(subtask.title)
                        .inkRowTitle(completed: subtask.isCompleted)
                        .multilineTextAlignment(.leading)
                    Spacer(minLength: 0)
                    Image(systemName: "chevron.right")
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundStyle(InkColor.textMuted)
                        .accessibilityHidden(true)
                }
                .opacity(subtask.isCompleted ? InkMetrics.completedRowOpacity : 1)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
        }
    }

    private var addRow: some View {
        HStack(spacing: InkMetrics.rowContentSpacing) {
            Image(systemName: "plus")
                .font(.system(size: 14, weight: .medium))
                .foregroundStyle(accent)
                .frame(width: InkMetrics.checkboxSize)
                .accessibilityHidden(true)
            TextField("Add subtask", text: $newTitle)
                .font(InkFont.body(15))
                .foregroundStyle(InkColor.textPrimary)
                .focused($typing)
                .submitLabel(.done)
                .onSubmit {
                    // the box stays open for the next one; return on an empty box puts the keyboard away
                    typing = !newTitle.trimmingCharacters(in: .whitespaces).isEmpty
                    add()
                }
                .accessibilityIdentifier("detail.addSubtask")
        }
        .id(Self.addRowId)
    }
}
