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
    /// The task whose page is under this one, when it was opened from there: going to it again means going back.
    var cameFrom: String? = nil
    @EnvironmentObject private var session: LibrarySession
    @Environment(\.scenePhase) private var scenePhase
    /// Cancel and Delete close the sheet without keeping the form; every other way of leaving keeps it.
    @State private var discard = false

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
    @State private var refusedReminder = false

    // Repeat
    @State private var repeatPattern: RecurrencePattern?

    // Subtasks: typed but not added yet, and the parent or subtask whose page is open over this one
    @State private var newSubtask = ""
    @State private var openTask: TaskEntity?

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
    @Query(sort: [SortDescriptor(\CategoryEntity.sortOrder), SortDescriptor(\CategoryEntity.id)])
    private var categories: [CategoryEntity]

    private var selectedCategory: CategoryEntity? {
        categories.first { $0.id == selectedCategoryId }
    }

    // Tags
    @State private var selectedTagIds: Set<String> = []
    @Query(sort: \TagEntity.id) private var tags: [TagEntity]

    // UI State
    @State private var hasLoadedInitialData = false

    var body: some View {
        NavigationStack {
            ScrollViewReader { page in
                Form {
                    // Title Section
                    titleSection

                    // Notes Section
                    notesSection

                    SubtasksSection(of: task, newTitle: $newSubtask, page: page, add: addSubtask, open: show)

                    // List & Tags Section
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
            }
            .scrollContentBackground(.hidden)
            .background(InkColor.canvas.ignoresSafeArea())
            .navigationTitle("Task Details")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") {
                        discard = true
                        dismiss()
                    }
                    .foregroundStyle(InkColor.textSecondary)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") {
                        if reminderIsTooLate { refusedReminder = true } else { dismiss() }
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
            .alert("That reminder would never ring", isPresented: $refusedReminder) {
                Button("OK", role: .cancel) {}
            } message: {
                Text("\(reminderText) has already passed. Pick a later time, or turn the reminder off.")
            }
            .sheet(item: $openTask) { TaskPage(id: $0.id, cameFrom: task.id) }
        }
        // Swiping the sheet down, or the app leaving the screen, keeps what was typed.
        .onDisappear {
            keepEdits()
            guard !discard, task.modelContext != nil, !task.isDeleted else { return }
            addSubtask()
            if reminderIsTooLate {
                session.notice = "The reminder for \u{201C}\(title)\u{201D} was not saved, because \(reminderText) has already passed. Everything else was."
            }
        }
        .onChange(of: scenePhase) { _, phase in
            if phase != .active { keepEdits() }
        }
    }

    // MARK: - Title Section

    private var titleSection: some View {
        Section {
            if let parentId = task.parentTaskId {
                ParentTask(id: parentId) { parent in
                    Button {
                        show(parent)
                    } label: {
                        HStack(spacing: 6) {
                            Image(systemName: "arrow.turn.left.up")
                                .font(.system(size: 11, weight: .semibold))
                                .accessibilityHidden(true)
                            Text("Subtask of \(parent.title)")
                                .font(InkFont.body(14))
                                .multilineTextAlignment(.leading)
                            Spacer(minLength: 0)
                            Image(systemName: "chevron.right")
                                .font(.system(size: 11, weight: .semibold))
                                .foregroundStyle(InkColor.textMuted)
                                .accessibilityHidden(true)
                        }
                        .foregroundStyle(InkColor.textSecondary)
                        .contentShape(Rectangle())
                    }
                    .accessibilityIdentifier("detail.parent")
                    .alignmentGuide(.listRowSeparatorLeading) { _ in 0 }
                    .listRowBackground(InkColor.cardSurface)
                }
            }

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

    // MARK: - Organization Section (List & Tags)

    private var organizationSection: some View {
        Section {
            // List Picker - NavigationLink style like tags
            NavigationLink {
                CategoryPickerView(selectedCategoryId: $selectedCategoryId)
            } label: {
                HStack {
                    Label("List", systemImage: "folder")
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

            // Repeat
            NavigationLink {
                RepeatPickerView(pattern: $repeatPattern, dueDate: hasDueDate ? dueDate : nil)
            } label: {
                HStack {
                    Label("Repeat", systemImage: "repeat")
                        .font(InkFont.body(15))
                        .foregroundStyle(InkColor.textPrimary)
                    Spacer()
                    Text(repeatPattern?.words ?? "Never")
                        .font(InkFont.body(15))
                        .foregroundStyle(InkColor.textSecondary)
                        .multilineTextAlignment(.trailing)
                }
            }
            .accessibilityIdentifier("detail.repeat")
            .listRowBackground(InkColor.cardSurface)

            // Reminder Toggle & Picker
            Toggle(isOn: Binding(
                get: { hasReminder },
                set: { on in
                    withAnimation {
                        // a time still to come is kept, so off and on again changes nothing
                        if on, ReminderTime.hasPassed(reminderDate) { reminderDate = ReminderTime.start() }
                        hasReminder = on
                    }
                }
            )) {
                Label("Reminder", systemImage: "bell")
                    .font(InkFont.body(15))
                    .foregroundStyle(InkColor.textPrimary)
            }
            .tint(accent)
            .accessibilityIdentifier("detail.reminder")
            .listRowBackground(InkColor.cardSurface)

            if hasReminder {
                DatePicker(
                    "Remind at",
                    selection: $reminderDate,
                    displayedComponents: [.date, .hourAndMinute]
                )
                .tint(accent)
                .listRowBackground(InkColor.cardSurface)

                if ReminderTime.hasPassed(reminderDate) {
                    // quiet for a reminder that rang long ago, loud for one just picked
                    Text("This time has passed, so it will not ring.")
                        .font(InkFont.body(13))
                        .foregroundStyle(reminderIsTooLate ? InkColor.priorityHigh : InkColor.textSecondary)
                        .accessibilityIdentifier("detail.reminderPassed")
                        .listRowBackground(InkColor.cardSurface)
                }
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

        repeatPattern = task.repeatPattern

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
            tagIds: selectedTagIds.sorted(),
            recurrence: .some(repeatPattern)
        )
    }

    /// A reminder picked here for a time that has gone by. It is never saved; one that was already on the task,
    /// and may have rung, is left as it is.
    private var reminderIsTooLate: Bool {
        hasLoadedInitialData && hasReminder && opened.reminderAt != .some(reminderDate) && ReminderTime.hasPassed(reminderDate)
    }

    private var reminderText: String { reminderDate.formatted(date: .abbreviated, time: .shortened) }

    // MARK: - Subtasks

    private func show(_ other: TaskEntity) {
        if other.id == cameFrom { dismiss() } else { openTask = other }
    }

    private func addSubtask() {
        let typed = newSubtask.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !typed.isEmpty else { return }
        newSubtask = ""
        let parent = task.id
        Task {
            let added = await session.attempt("add the subtask \u{201C}\(typed)\u{201D}") {
                _ = try await writer.createTask(TaskDraft(title: typed, parentTaskId: parent))
            }
            if !added, newSubtask.isEmpty { newSubtask = typed }
        }
    }

    /// Save what changed in the form since it opened or was last saved.
    private func keepEdits() {
        guard !discard, hasLoadedInitialData, task.modelContext != nil, !task.isDeleted, formPatch() != opened else { return }
        saveChanges()
    }

    private func saveChanges() {
        let id = task.id
        var form = formPatch()
        if reminderIsTooLate { form.reminderAt = opened.reminderAt }
        var patch = form
        patch.keepChanges(since: opened, tagsNow: task.tags.map(\.id))
        // A tag or list deleted on another device while the form was open cannot be written.
        patch.tagIds = patch.tagIds.map { ids in ids.filter { id in tags.contains { $0.id == id } } }
        if let c = patch.categoryId, c != nil, selectedCategory == nil { patch.categoryId = nil }

        // A title cleared and not retyped is not a change.
        if patch.title?.isEmpty == true { patch.title = nil }
        opened = form

        // Saved through the LibraryWriter (server mode: pending flag, save, push).
        Task {
            guard await session.attempt("save your changes to \u{201C}\(form.title ?? "")\u{201D}", {
                try await writer.updateTask(id: id, patch)
            }) else { return }
            // Update notifications
            await notificationManager.updateNotificationsForTask(task)
        }
    }

    // MARK: - Delete Task

    private func deleteTask() {
        discard = true
        // Cancel notifications for this task
        notificationManager.cancelTaskNotifications(taskId: task.id)

        let id = task.id
        let title = task.title
        let writer = writer
        let reminders = notificationManager
        let entity = task
        Task {
            guard await session.attempt("delete the task", { try await writer.archiveTask(id: id) }) else { return }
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
    @Query(sort: [SortDescriptor(\CategoryEntity.sortOrder), SortDescriptor(\CategoryEntity.id)])
    private var categories: [CategoryEntity]

    var body: some View {
        List {
            if categories.isEmpty {
                InkEmptyState(
                    icon: "folder",
                    title: "No Lists",
                    message: "Make a list under Browse to organise your tasks."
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
        .navigationTitle("Select List")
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
    @Query(sort: \TagEntity.id) private var tags: [TagEntity]

    var body: some View {
        List {
            NewTagRow(selected: $selectedTagIds)
                .listRowBackground(InkColor.cardSurface)

            if tags.isEmpty {
                InkEmptyState(
                    icon: "tag",
                    title: "No Tags",
                    message: "Name one above. Tags made on your other synced devices show up here too."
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

// MARK: - New tag

/// The box that makes a tag, in both tag pickers. A name that exists already picks that tag.
struct NewTagRow: View {
    @Binding var selected: Set<String>
    @Environment(\.inkAccent) private var accent
    @Environment(\.libraryWriter) private var writer
    @EnvironmentObject private var session: LibrarySession
    @Query(sort: \TagEntity.id) private var tags: [TagEntity]
    @State private var name = ""

    /// As the web saves it: trimmed, at most 50 characters. A typed "#" is the marker, not part of the name.
    static func clean(_ typed: String) -> String {
        let bare = typed.trimmingCharacters(in: .whitespacesAndNewlines).drop { $0 == "#" }
        return String(bare.prefix(50)).trimmingCharacters(in: .whitespaces)
    }

    var body: some View {
        HStack(spacing: 12) {
            TextField("New tag", text: $name)
                .font(InkFont.body(15))
                .foregroundStyle(InkColor.textPrimary)
                .submitLabel(.done)
                .onSubmit(add)
                .accessibilityIdentifier("tags.new")
            Button("Add", action: add)
                .font(InkFont.bodyMedium(15))
                .foregroundStyle(accent)
                .buttonStyle(.borderless)
                .disabled(Self.clean(name).isEmpty)
                .accessibilityIdentifier("tags.add")
        }
    }

    private func add() {
        let typed = Self.clean(name)
        guard !typed.isEmpty else { return }
        name = ""
        if let old = tags.first(where: { $0.name.caseInsensitiveCompare(typed) == .orderedSame }) {
            selected.insert(old.id)
            return
        }
        Task {
            let added = await session.attempt("add the tag \u{201C}\(typed)\u{201D}") {
                let id = try await writer.createTag(TagDraft(name: typed, color: "#10b981"))
                selected.insert(id)
            }
            if !added, name.isEmpty { name = typed }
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
