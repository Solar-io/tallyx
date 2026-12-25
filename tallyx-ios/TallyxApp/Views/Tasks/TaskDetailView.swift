import SwiftUI
import SwiftData
import TallyxCore

struct TaskDetailView: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.modelContext) private var modelContext
    @Environment(\.inkAccent) private var accent
    @Environment(\.libraryWriter) private var writer
    @EnvironmentObject var notificationManager: NotificationManager
    @Bindable var task: TaskEntity

    // Basic info
    @State private var title: String = ""
    @State private var notes: String = ""
    /// What the form held when it opened, to save only what the user changed since.
    @State private var opened = TaskPatch()

    // Due date & time
    @State private var hasDueDate = false
    @State private var dueDate: Date = Date()
    @State private var hasDueTime = false
    @State private var dueTime: Date = Date()

    // Reminder
    @State private var hasReminder = false
    @State private var reminderDate: Date = Date()

    // Duration
    @State private var hasDuration = false
    @State private var durationHours: Int = 0
    @State private var durationMinutes: Int = 15

    // Priority & Difficulty
    @State private var priority: Priority = .none
    @State private var difficulty: Difficulty? = nil

    // Flags
    @State private var isImportant = false
    @State private var isCompleted = false

    // Category - use ID for picker binding, then look up entity
    @State private var selectedCategoryId: String = ""
    @Query private var categories: [CategoryEntity]

    private var selectedCategory: CategoryEntity? {
        categories.first { $0.id == selectedCategoryId }
    }

    // Tags
    @State private var selectedTagIds: Set<String> = []
    @Query private var tags: [TagEntity]

    // UI State
    @State private var hasLoadedInitialData = false

    var body: some View {
        NavigationStack {
            Form {
                // Title Section
                titleSection

                // Notes Section
                notesSection

                // Category & Tags Section
                organizationSection

                // Due Date & Time Section
                schedulingSection

                // Duration Section
                durationSection

                // Priority & Difficulty Section
                prioritySection

                // Flags Section
                flagsSection

                // Status Section
                if task.isCompleted {
                    statusSection
                }

                // Danger Zone
                dangerZoneSection
            }
            .scrollContentBackground(.hidden)
            .background(InkColor.canvas.ignoresSafeArea())
            .navigationTitle("Task Details")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") {
                        dismiss()
                    }
                    .foregroundStyle(InkColor.textSecondary)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") {
                        saveChanges()
                        dismiss()
                    }
                    .foregroundStyle(accent)
                    .disabled(title.trimmingCharacters(in: .whitespaces).isEmpty)
                }
            }
            .onAppear {
                // Only load task data once - not when returning from child views like CategoryPicker
                if !hasLoadedInitialData {
                    loadTaskData()
                    hasLoadedInitialData = true
                }
            }
        }
    }

    // MARK: - Title Section

    private var titleSection: some View {
        Section {
            TextField("Task title", text: $title, axis: .vertical)
                .font(InkFont.bodyMedium(17))
                .foregroundStyle(InkColor.textPrimary)
                .lineLimit(1...3)
                .listRowBackground(InkColor.cardSurface)
        }
    }

    // MARK: - Notes Section

    private var notesSection: some View {
        Section {
            TextEditor(text: $notes)
                .font(InkFont.body(15))
                .foregroundStyle(InkColor.textPrimary)
                .scrollContentBackground(.hidden)
                .frame(minHeight: 80)
                .listRowBackground(InkColor.cardSurface)
        } header: {
            Text("Notes").inkGroupHeader()
        }
    }

    // MARK: - Organization Section (Category & Tags)

    private var organizationSection: some View {
        Section {
            // Category Picker - NavigationLink style like tags
            NavigationLink {
                CategoryPickerView(selectedCategoryId: $selectedCategoryId)
            } label: {
                HStack {
                    Label("Category", systemImage: "folder")
                        .font(InkFont.body(15))
                        .foregroundStyle(InkColor.textPrimary)
                    Spacer()
                    if let category = categories.first(where: { $0.id == selectedCategoryId }) {
                        HStack(spacing: 6) {
                            ProjectDot(hex: category.color, size: 12)
                            Text(category.name)
                                .font(InkFont.body(15))
                                .foregroundStyle(InkColor.textSecondary)
                        }
                    } else {
                        Text("None")
                            .font(InkFont.body(15))
                            .foregroundStyle(InkColor.textSecondary)
                    }
                }
            }
            .listRowBackground(InkColor.cardSurface)

            // Tags Picker - NavigationLink with multi-select
            NavigationLink {
                TagsPickerView(selectedTagIds: $selectedTagIds)
            } label: {
                HStack {
                    Label("Tags", systemImage: "tag")
                        .font(InkFont.body(15))
                        .foregroundStyle(InkColor.textPrimary)
                    Spacer()
                    if selectedTagIds.isEmpty {
                        Text("None")
                            .font(InkFont.body(15))
                            .foregroundStyle(InkColor.textSecondary)
                    } else {
                        Text("\(selectedTagIds.count) selected")
                            .inkMono(size: 13, color: InkColor.textSecondary)
                    }
                }
            }
            .listRowBackground(InkColor.cardSurface)
        } header: {
            Text("Organization").inkGroupHeader()
        }
    }

    // MARK: - Scheduling Section

    private var schedulingSection: some View {
        Section {
            // Due Date Toggle & Picker
            Toggle(isOn: $hasDueDate.animation()) {
                Label("Due Date", systemImage: "calendar")
                    .font(InkFont.body(15))
                    .foregroundStyle(InkColor.textPrimary)
            }
            .tint(accent)
            .listRowBackground(InkColor.cardSurface)

            if hasDueDate {
                DatePicker(
                    "Date",
                    selection: $dueDate,
                    displayedComponents: [.date]
                )
                .datePickerStyle(.graphical)
                .tint(accent)
                .listRowBackground(InkColor.cardSurface)

                // Due Time Toggle & Picker
                Toggle(isOn: $hasDueTime.animation()) {
                    Label("Due Time", systemImage: "clock")
                        .font(InkFont.body(15))
                        .foregroundStyle(InkColor.textPrimary)
                }
                .tint(accent)
                .listRowBackground(InkColor.cardSurface)

                if hasDueTime {
                    DatePicker(
                        "Time",
                        selection: $dueTime,
                        displayedComponents: [.hourAndMinute]
                    )
                    .tint(accent)
                    .listRowBackground(InkColor.cardSurface)
                }
            }

            // Reminder Toggle & Picker
            Toggle(isOn: $hasReminder.animation()) {
                Label("Reminder", systemImage: "bell")
                    .font(InkFont.body(15))
                    .foregroundStyle(InkColor.textPrimary)
            }
            .tint(accent)
            .listRowBackground(InkColor.cardSurface)

            if hasReminder {
                DatePicker(
                    "Remind at",
                    selection: $reminderDate,
                    displayedComponents: [.date, .hourAndMinute]
                )
                .tint(accent)
                .listRowBackground(InkColor.cardSurface)
            }
        } header: {
            Text("Schedule").inkGroupHeader()
        }
    }

    // MARK: - Duration Section

    private var durationSection: some View {
        Section {
            Toggle(isOn: $hasDuration.animation()) {
                Label("Estimated Duration", systemImage: "timer")
                    .font(InkFont.body(15))
                    .foregroundStyle(InkColor.textPrimary)
            }
            .tint(accent)
            .listRowBackground(InkColor.cardSurface)

            if hasDuration {
                HStack {
                    Picker("Hours", selection: $durationHours) {
                        ForEach(0..<24, id: \.self) { hour in
                            Text("\(hour)h")
                                .font(InkFont.mono(15))
                                .tag(hour)
                        }
                    }
                    .pickerStyle(.wheel)
                    .frame(width: 100)

                    Picker("Minutes", selection: $durationMinutes) {
                        ForEach([0, 5, 10, 15, 20, 30, 45], id: \.self) { minute in
                            Text("\(minute)m")
                                .font(InkFont.mono(15))
                                .tag(minute)
                        }
                    }
                    .pickerStyle(.wheel)
                    .frame(width: 100)
                }
                .frame(height: 120)
                .listRowBackground(InkColor.cardSurface)
            }
        } header: {
            Text("Duration").inkGroupHeader()
        }
    }

    // MARK: - Priority Section

    private var prioritySection: some View {
        Section {
            // Priority
            VStack(alignment: .leading, spacing: 8) {
                Text("Priority")
                    .inkGroupHeader(color: InkColor.textSecondary)

                HStack(spacing: 8) {
                    ForEach(Priority.allCases, id: \.self) { p in
                        Button {
                            priority = p
                        } label: {
                            HStack(spacing: 4) {
                                if p != .none {
                                    Image(systemName: "flag.fill")
                                        .font(.system(size: 11))
                                        .foregroundStyle(priority == p ? Color.white : priorityColor(p))
                                }
                                Text(p.displayName)
                                    .font(InkFont.label())
                                    .foregroundStyle(priority == p ? Color.white : InkColor.textPrimary)
                            }
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 8)
                            .background(priority == p ? priorityColor(p) : InkColor.durationPillBg)
                            .clipShape(RoundedRectangle(cornerRadius: 6))
                        }
                        .buttonStyle(.plain)
                    }
                }
            }
            .padding(.vertical, 4)
            .listRowBackground(InkColor.cardSurface)

            // Difficulty (with EffortBars preview)
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 8) {
                    Text("Difficulty")
                        .inkGroupHeader(color: InkColor.textSecondary)
                    Spacer()
                    EffortBars(difficulty: difficulty)
                }

                HStack(spacing: 8) {
                    // None option
                    Button {
                        difficulty = nil
                    } label: {
                        HStack(spacing: 4) {
                            EffortBars(difficulty: nil)
                            Text("None")
                                .font(InkFont.label())
                                .foregroundStyle(InkColor.textPrimary)
                        }
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 8)
                        .background(difficulty == nil ? accent.opacity(0.2) : InkColor.durationPillBg)
                        .clipShape(RoundedRectangle(cornerRadius: 6))
                    }
                    .buttonStyle(.plain)

                    ForEach(Difficulty.allCases, id: \.self) { d in
                        Button {
                            difficulty = d
                        } label: {
                            HStack(spacing: 4) {
                                EffortBars(difficulty: d)
                                Text(d.displayName)
                                    .font(InkFont.label())
                                    .foregroundStyle(InkColor.textPrimary)
                            }
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 8)
                            .background(difficulty == d ? accent.opacity(0.2) : InkColor.durationPillBg)
                            .clipShape(RoundedRectangle(cornerRadius: 6))
                        }
                        .buttonStyle(.plain)
                    }
                }
            }
            .padding(.vertical, 4)
            .listRowBackground(InkColor.cardSurface)
        } header: {
            Text("Priority & Difficulty").inkGroupHeader()
        }
    }

    // MARK: - Flags Section

    private var flagsSection: some View {
        Section {
            Toggle(isOn: $isImportant) {
                Label("Mark as Important", systemImage: "star")
                    .font(InkFont.body(15))
                    .foregroundStyle(InkColor.textPrimary)
            }
            .tint(InkColor.flagActive)
            .listRowBackground(InkColor.cardSurface)

            Toggle(isOn: $isCompleted) {
                Label("Mark as Completed", systemImage: "checkmark.circle")
                    .font(InkFont.body(15))
                    .foregroundStyle(InkColor.textPrimary)
            }
            .tint(InkColor.groupToday)
            .listRowBackground(InkColor.cardSurface)
        } header: {
            Text("Status").inkGroupHeader()
        }
    }

    // MARK: - Status Section

    private var statusSection: some View {
        Section {
            HStack {
                Image(systemName: "checkmark.circle.fill")
                    .foregroundStyle(InkColor.groupToday)
                Text("Completed")
                    .font(InkFont.body(15))
                    .foregroundStyle(InkColor.textPrimary)
                Spacer()
                if let completedAt = task.completedAt {
                    Text(completedAt, style: .date)
                        .inkMono(size: 13, color: InkColor.textSecondary)
                }
            }
            .listRowBackground(InkColor.cardSurface)
        }
    }

    // MARK: - Danger Zone Section

    private var dangerZoneSection: some View {
        Section {
            Button(role: .destructive) {
                deleteTask()
            } label: {
                Label("Delete Task", systemImage: "trash")
                    .font(InkFont.body(15))
                    .foregroundStyle(InkColor.priorityHigh)
            }
            .listRowBackground(InkColor.cardSurface)
        }
    }

    // MARK: - Helper Functions

    private func priorityColor(_ priority: Priority) -> Color {
        switch priority {
        case .high: return InkColor.priorityHigh
        case .medium: return InkColor.priorityMedium
        case .low: return InkColor.priorityLow
        case .none: return InkColor.textMuted
        }
    }

    // MARK: - Data Loading

    private func loadTaskData() {
        title = task.title
        notes = task.notes ?? ""

        // Due date
        if let date = task.dueDate {
            hasDueDate = true
            dueDate = date
        }

        // Due time
        if let timeString = task.dueTime {
            hasDueTime = true
            // Parse time string (HH:mm format)
            let formatter = DateFormatter()
            formatter.dateFormat = "HH:mm"
            if let time = formatter.date(from: timeString) {
                dueTime = time
            }
        }

        // Reminder
        if let reminder = task.reminderAt {
            hasReminder = true
            reminderDate = reminder
        }

        // Duration
        if let duration = task.duration, duration > 0 {
            hasDuration = true
            durationHours = duration / 60
            durationMinutes = duration % 60
        }

        priority = task.priority
        difficulty = task.difficulty
        isImportant = task.isImportant
        isCompleted = task.isCompleted

        // Category - use ID for binding
        selectedCategoryId = task.category?.id ?? ""

        // Tags
        selectedTagIds = Set(task.tags.map { $0.id })

        opened = formPatch()
    }

    // MARK: - Save Changes

    /// Everything the form holds, as a patch.
    private func formPatch() -> TaskPatch {
        // Due time
        var dueTimeValue: String?
        if hasDueDate && hasDueTime {
            let formatter = DateFormatter()
            formatter.dateFormat = "HH:mm"
            dueTimeValue = formatter.string(from: dueTime)
        }

        // Duration
        var durationValue: Int?
        if hasDuration {
            let totalMinutes = (durationHours * 60) + durationMinutes
            durationValue = totalMinutes > 0 ? totalMinutes : nil
        }

        return TaskPatch(
            title: title.trimmingCharacters(in: .whitespaces),
            notes: .some(notes.isEmpty ? nil : notes),
            dueDate: .some(hasDueDate ? dueDate : nil),
            dueTime: .some(dueTimeValue),
            reminderAt: .some(hasReminder ? reminderDate : nil),
            duration: .some(durationValue),
            priority: priority,
            difficulty: .some(difficulty),
            isImportant: isImportant,
            isCompleted: isCompleted,
            categoryId: .some(selectedCategoryId.isEmpty ? nil : selectedCategoryId),
            tagIds: Array(selectedTagIds)
        )
    }

    private func saveChanges() {
        let id = task.id
        var patch = formPatch()
        patch.keepChanges(since: opened, tagsNow: task.tags.map(\.id))
        // A tag or list deleted on another device while the form was open cannot be written.
        patch.tagIds = patch.tagIds.map { ids in ids.filter { id in tags.contains { $0.id == id } } }
        if let c = patch.categoryId, c != nil, selectedCategory == nil { patch.categoryId = nil }

        // Saved through the LibraryWriter (server mode: pending flag, save, push).
        Task {
            try? await writer.updateTask(id: id, patch)
            // Update notifications
            await notificationManager.updateNotificationsForTask(task)
        }
    }

    // MARK: - Delete Task

    private func deleteTask() {
        // Cancel notifications for this task
        notificationManager.cancelTaskNotifications(taskId: task.id)

        let id = task.id
        let title = task.title
        let writer = writer
        let reminders = notificationManager
        let entity = task
        Task {
            guard (try? await writer.archiveTask(id: id)) != nil else { return }
            UndoCenter.shared.offer("Deleted “\(title)”") {
                try await writer.unarchiveTask(id: id)
                await reminders.updateNotificationsForTask(entity)
            }
        }

        dismiss()
    }
}

// MARK: - Category Picker View

struct CategoryPickerView: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.inkAccent) private var accent
    @Binding var selectedCategoryId: String
    @Query private var categories: [CategoryEntity]

    var body: some View {
        List {
            if categories.isEmpty {
                InkEmptyState(
                    icon: "folder",
                    title: "No Categories",
                    message: "Create categories in the web app to organize your tasks."
                )
                .listRowBackground(Color.clear)
            } else {
                // None option
                Button {
                    selectedCategoryId = ""
                } label: {
                    HStack {
                        Image(systemName: "circle.slash")
                            .foregroundStyle(InkColor.textSecondary)
                            .frame(width: 16, height: 16)
                        Text("None")
                            .font(InkFont.body(15))
                            .foregroundStyle(InkColor.textPrimary)
                        Spacer()
                        if selectedCategoryId.isEmpty {
                            Image(systemName: "checkmark")
                                .foregroundStyle(accent)
                        }
                    }
                }
                .listRowBackground(InkColor.cardSurface)

                // Category options
                ForEach(categories) { category in
                    Button {
                        selectedCategoryId = category.id
                    } label: {
                        HStack {
                            ProjectDot(hex: category.color, size: 16)
                            Text(category.name)
                                .font(InkFont.body(15))
                                .foregroundStyle(InkColor.textPrimary)
                            Spacer()
                            if selectedCategoryId == category.id {
                                Image(systemName: "checkmark")
                                    .foregroundStyle(accent)
                            }
                        }
                    }
                    .listRowBackground(InkColor.cardSurface)
                }
            }
        }
        .scrollContentBackground(.hidden)
        .background(InkColor.canvas.ignoresSafeArea())
        .navigationTitle("Select Category")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button("Done") {
                    dismiss()
                }
                .foregroundStyle(accent)
            }
        }
    }
}

// MARK: - Tags Picker View

struct TagsPickerView: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.inkAccent) private var accent
    @Binding var selectedTagIds: Set<String>
    @Query private var tags: [TagEntity]

    var body: some View {
        List {
            if tags.isEmpty {
                InkEmptyState(
                    icon: "tag",
                    title: "No Tags",
                    message: "Create tags in the web app to organize your tasks."
                )
                .listRowBackground(Color.clear)
            } else {
                ForEach(tags) { tag in
                    Button {
                        if selectedTagIds.contains(tag.id) {
                            selectedTagIds.remove(tag.id)
                        } else {
                            selectedTagIds.insert(tag.id)
                        }
                    } label: {
                        HStack {
                            ProjectDot(hex: tag.color ?? "#10b981", size: 16)
                            Text(tag.name)
                                .font(InkFont.body(15))
                                .foregroundStyle(InkColor.textPrimary)
                            Spacer()
                            if selectedTagIds.contains(tag.id) {
                                Image(systemName: "checkmark")
                                    .foregroundStyle(accent)
                            }
                        }
                    }
                    .listRowBackground(InkColor.cardSurface)
                }
            }
        }
        .scrollContentBackground(.hidden)
        .background(InkColor.canvas.ignoresSafeArea())
        .navigationTitle("Select Tags")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button("Done") {
                    dismiss()
                }
                .foregroundStyle(accent)
            }
        }
    }
}

// MARK: - Preview

#Preview {
    let task = TaskEntity(
        title: "Sample Task",
        dueDate: Date(),
        duration: 45,
        priority: .medium,
        difficulty: .easy,
        isImportant: true
    )
    return TaskDetailView(task: task)
        .modelContainer(for: [TaskEntity.self, CategoryEntity.self, TagEntity.self], inMemory: true)
        .environmentObject(SyncManager.shared)
}
