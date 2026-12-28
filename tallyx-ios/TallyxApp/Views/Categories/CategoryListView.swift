import SwiftUI
import SwiftData
import TallyxCore

struct CategoryListView: View {
    @Environment(\.libraryWriter) private var writer
    @EnvironmentObject private var session: LibrarySession
    @Environment(\.inkAccent) private var accent
    @EnvironmentObject var syncManager: SyncManager
    @Query(sort: [SortDescriptor(\CategoryEntity.sortOrder), SortDescriptor(\CategoryEntity.id)])
    private var categories: [CategoryEntity]

    @State private var showingAddCategory = false
    /// Swiped, waiting for a yes: deleting a list has no Undo.
    @State private var deleting: [(id: String, name: String)] = []

    var body: some View {
        NavigationStack {
            List {
                if categories.isEmpty && !syncManager.isSyncing {
                    InkEmptyState(
                        icon: "folder",
                        title: "No Lists",
                        message: "Create lists to organize your tasks."
                    ) {
                        Button("Create List") {
                            showingAddCategory = true
                        }
                        .font(InkFont.label())
                        .foregroundStyle(accent)
                    }
                    .listRowBackground(Color.clear)
                } else {
                    ForEach(categories) { category in
                        NavigationLink {
                            CategoryDetailView(category: category)
                        } label: {
                            CategoryRowView(category: category)
                        }
                        .listRowBackground(InkColor.cardSurface)
                    }
                    .onDelete { offsets in deleting = offsets.map { (categories[$0].id, categories[$0].name) } }
                }
            }
            .scrollContentBackground(.hidden)
            .background(InkColor.canvas.ignoresSafeArea())
            .navigationTitle("Lists")
            .refreshable {
                await syncManager.syncCategories()
            }
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    if syncManager.isSyncing {
                        ProgressView()
                            .scaleEffect(0.8)
                    }
                }

                ToolbarItem(placement: .primaryAction) {
                    Button {
                        showingAddCategory = true
                    } label: {
                        Image(systemName: "plus")
                    }
                }
            }
            .sheet(isPresented: $showingAddCategory) {
                AddCategoryView()
            }
            .alert("Delete \u{201C}\(deleting.first?.name ?? "")\u{201D}?", isPresented: Binding(get: { !deleting.isEmpty }, set: { if !$0 { deleting = [] } })) {
                Button("Cancel", role: .cancel) {}
                Button("Delete list", role: .destructive) { deleteCategories(deleting.map(\.id)) }
            } message: {
                Text("Its tasks are kept, without a list. This cannot be undone.")
            }
        }
    }

    private func deleteCategories(_ ids: [String]) {
        Task {
            for id in ids {
                await session.attempt("delete the list") { try await writer.deleteCategory(id: id) }
            }
        }
    }
}

// MARK: - Category Row

struct CategoryRowView: View {
    let category: CategoryEntity
    @AppStorage("appearance.showTaskCounts") private var showTaskCounts = true

    private var activeTaskCount: Int {
        category.tasks.filter { !$0.isCompleted && !$0.isArchived }.count
    }

    var body: some View {
        HStack(spacing: 12) {
            ProjectDot(hex: category.color, size: 12)

            if let icon = category.icon {
                Image(systemName: icon)
                    .foregroundStyle(InkColor.textSecondary)
            }

            Text(category.name)
                .font(InkFont.body(15))
                .foregroundStyle(InkColor.textPrimary)

            Spacer()

            if showTaskCounts {
                Text("\(activeTaskCount)")
                    .inkMono(size: 12, color: InkColor.textMuted)
            }
        }
    }
}

// MARK: - Add Category View

struct AddCategoryView: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.libraryWriter) private var writer
    @EnvironmentObject private var session: LibrarySession
    @Environment(\.inkAccent) private var accent

    @State private var name = ""
    @State private var selectedColor = "#3B82F6"

    private let colors = [
        "#EF4444", "#F97316", "#F59E0B", "#84CC16",
        "#22C55E", "#14B8A6", "#06B6D4", "#3B82F6",
        "#8B5CF6", "#A855F7", "#EC4899", "#6B7280"
    ]

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("List name", text: $name)
                        .font(InkFont.body(15))
                        .foregroundStyle(InkColor.textPrimary)
                        .listRowBackground(InkColor.cardSurface)
                }

                Section {
                    LazyVGrid(columns: Array(repeating: GridItem(.flexible()), count: 6), spacing: 12) {
                        ForEach(colors, id: \.self) { color in
                            Circle()
                                .fill(Color(hex: color))
                                .frame(width: 40, height: 40)
                                .overlay {
                                    if selectedColor == color {
                                        Image(systemName: "checkmark")
                                            .foregroundStyle(.white)
                                            .fontWeight(.bold)
                                    }
                                }
                                .onTapGesture {
                                    selectedColor = color
                                }
                        }
                    }
                    .padding(.vertical, 8)
                    .listRowBackground(InkColor.cardSurface)
                } header: {
                    Text("Color").inkGroupHeader()
                }
            }
            .scrollContentBackground(.hidden)
            .background(InkColor.canvas.ignoresSafeArea())
            .navigationTitle("New List")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") {
                        dismiss()
                    }
                    .foregroundStyle(InkColor.textSecondary)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Create") {
                        createCategory()
                    }
                    .foregroundStyle(accent)
                    .disabled(name.isEmpty)
                }
            }
        }
    }

    private func createCategory() {
        let draft = CategoryDraft(name: name, color: selectedColor)
        dismiss()
        Task { await session.attempt("create the list \u{201C}\(draft.name)\u{201D}") { _ = try await writer.createCategory(draft) } }
    }
}

// MARK: - Category Detail View

struct CategoryDetailView: View {
    @EnvironmentObject var syncManager: SyncManager
    @Bindable var category: CategoryEntity

    var activeTasks: [TaskEntity] {
        TaskOrder.sorted(category.tasks.liveTasks().filter { !$0.isCompleted && !$0.isArchived })
    }

    var body: some View {
        // PERF-001 Fix A: run the liveTasks()+filter+sort pipeline ONCE per body pass and
        // reuse the stored array + count, instead of re-reading `activeTasks` (and
        // `activeTasks.count` per row) which re-ran the whole pipeline each time.
        let tasks = activeTasks
        let count = tasks.count
        return List {
            if tasks.isEmpty {
                InkEmptyState(
                    icon: "checklist",
                    title: "No Tasks",
                    message: "Tasks in this list will appear here."
                )
                .listRowBackground(Color.clear)
            } else {
                Section {
                    ForEach(Array(tasks.enumerated()), id: \.element.id) { index, task in
                        TaskRowView(task: task)
                            .inkCardRow(position: .at(index, count: count))
                    }
                }
            }
        }
        .listStyle(.plain)
        .listSectionSpacing(InkMetrics.groupBlockGap)
        .inkListContainer()
        .navigationTitle(category.name)
        .refreshable {
            await syncManager.syncTasks()
        }
    }
}

#Preview {
    CategoryListView()
        .modelContainer(for: [CategoryEntity.self, TaskEntity.self], inMemory: true)
        .environmentObject(SyncManager.shared)
}
