import SwiftUI
import SwiftData
import TallyxCore

struct QuickAddTaskView: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.modelContext) private var modelContext
    @Environment(\.inkAccent) private var accent
    @Environment(\.libraryWriter) private var writer
    @EnvironmentObject var notificationManager: NotificationManager
    @EnvironmentObject private var session: LibrarySession

    @State private var saving = false
    @State private var failure: String?
    @State private var passedReminder: Date?
    @State private var restoredDraft = false
    @State private var title = ""
    @State private var notes = ""
    @State private var dueDate: Date
    @State private var hasDueDate: Bool
    @State private var isImportant: Bool
    @State private var selectedCategory: CategoryEntity?
    @State private var priority: Priority = .none
    @State private var difficulty: Difficulty?
    @State private var duration: Int?
    @State private var selectedTagIds: Set<String> = []
    @State private var hasReminder = false
    @State private var reminderDate: Date = Date()

    // Expanded sections
    @State private var showDatePicker = false
    @State private var showDurationPicker = false
    @State private var showReminderPicker = false
    @State private var showPriorityPicker = false
    @State private var showDifficultyPicker = false
    @State private var showListPicker = false
    @State private var showTagsPicker = false
    @State private var showNotes = false

    // MARK: - Live NL date parsing state (Enhancement C)
    @State private var userTouchedDate = false           // true once the user manually edits the Date pill/picker
    @State private var notDates: Set<String> = []        // phrases the user said are not dates

    // MARK: - Active-list default state (UX-001)
    // `@Query categories` is not populated during init, so the category id is resolved to a
    // CategoryEntity once on appear. The guard flag keeps it "apply once, then user-overridable".
    @State private var didApplyListDefault = false
    @State private var userPickedList = false

    @Query(sort: [SortDescriptor(\CategoryEntity.sortOrder), SortDescriptor(\CategoryEntity.id)])
    private var categories: [CategoryEntity]
    @Query(sort: \TagEntity.id) private var tags: [TagEntity]
    @FocusState private var isTitleFocused: Bool

    // Default-due-today baseline (Enhancement B). When the keyword that drove an
    // auto-detection is deleted, the date reverts to this baseline.
    private let defaultDueToday: Bool

    // Active list's category id (UX-001). Resolved to a CategoryEntity on appear, applied
    // once, and always user-overridable (never stomps an explicit selection).
    private let defaultCategoryId: String?

    // Accent color (Ink accent — gold by default, user-tunable)
    private var accentOrange: Color { accent }

    // MARK: - Init

    /// `defaultDueToday` defaults to true (2026-08-25): every new task defaults
    /// to due-today on iOS, matching the web quick add. Enhancement B originally
    /// scoped this to the Today tab only; the default is now global.
    init(defaultDueToday: Bool = true,
         defaultCategoryId: String? = nil,
         defaultImportant: Bool = false) {
        self.defaultDueToday = defaultDueToday
        self.defaultCategoryId = defaultCategoryId
        let cal = Calendar.current
        let today = cal.startOfDay(for: Date())
        _dueDate = State(initialValue: today)
        _hasDueDate = State(initialValue: defaultDueToday)
        _isImportant = State(initialValue: defaultImportant)
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 0) {
                    // Task input area
                    VStack(alignment: .leading, spacing: 12) {
                        TextField("Task name", text: $title)
                            .font(InkFont.bodyMedium(17))
                            .foregroundStyle(InkColor.textPrimary)
                            .focused($isTitleFocused)
                            .submitLabel(.done)
                            .onSubmit {
                                if !title.isEmpty {
                                    addTask()
                                }
                            }
                            .onChange(of: title) { _, newValue in
                                if newValue.isEmpty { notDates = [] }
                                applyTypedDate()
                            }

                        // What was read from the text. Tap one to say "that's not a date": the
                        // words stay in the title.
                        let read = parsed
                        if read.dueDatePhrase != nil || read.reminderPhrase != nil || read.recurrencePhrase != nil {
                            FlowLayout(spacing: 12) {
                                readChip(read.dueDatePhrase, "calendar", "Remove date", "removeDate")
                                readChip(read.recurrencePhrase, "repeat", "Remove repeat", "removeRepeat")
                                readChip(read.reminderPhrase, "bell", "Remove reminder", "removeReminder")
                            }
                        }

                        // Notes field (expandable)
                        if showNotes {
                            TextField("Add notes...", text: $notes, axis: .vertical)
                                .font(InkFont.body(15))
                                .foregroundStyle(InkColor.textSecondary)
                                .lineLimit(3...6)
                        }

                        // Quick options - wrapping flow layout
                        FlowLayout(spacing: 8) {
                            dueDateButton
                            priorityButton
                            listButton
                            durationButton
                            difficultyButton
                            tagsButton
                            reminderButton
                            importantButton
                            notesButton
                        }
                    }
                    .padding()

                    Divider()

                    // Expandable pickers
                    if showDatePicker {
                        datePickerSection
                    }

                    if showDurationPicker {
                        durationPickerSection
                    }

                    if showReminderPicker {
                        reminderPickerSection
                    }

                    if showPriorityPicker {
                        priorityPickerSection
                    }

                    if showDifficultyPicker {
                        difficultyPickerSection
                    }

                    if showListPicker {
                        listPickerSection
                    }

                    if showTagsPicker {
                        tagsPickerSection
                    }
                }
            }
            .scrollContentBackground(.hidden)
            .background(InkColor.canvas.ignoresSafeArea())
            .navigationTitle("Add task")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") {
                        QuickAddDraft().store(draftKey)
                        dismiss()
                    }
                    .foregroundStyle(InkColor.textSecondary)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button {
                        addTask()
                    } label: {
                        Image(systemName: "arrow.up.circle.fill")
                            .font(.title2)
                            .foregroundStyle(title.isEmpty ? InkColor.textMuted : accentOrange)
                    }
                    .disabled(title.isEmpty || saving)
                    .accessibilityIdentifier("addTask.save")
                }
            }
            .onAppear {
                isTitleFocused = true
                if !restoredDraft {
                    restoredDraft = true
                    let draft = QuickAddDraft.load(draftKey)
                    if title.isEmpty { title = draft.title }
                    if notes.isEmpty && !draft.notes.isEmpty { notes = draft.notes; showNotes = true }
                }
                // Apply the active list's category as an overridable default (UX-001).
                // Runs once (guarded) and never stomps a selection the user already made.
                if !didApplyListDefault {
                    selectedCategory = resolveDefaultCategory(
                        currentSelection: selectedCategory,
                        defaultId: defaultCategoryId,
                        categories: categories
                    )
                    didApplyListDefault = true
                }
            }
        }
        .onChange(of: title) { _, _ in storeDraft() }
        .onChange(of: notes) { _, _ in storeDraft() }
        .alert("That reminder would never ring", isPresented: Binding(get: { passedReminder != nil }, set: { if !$0 { passedReminder = nil } })) {
            Button("OK", role: .cancel) {}
        } message: {
            Text("\(passedReminder?.formatted(date: .abbreviated, time: .shortened) ?? "That time") has already passed. Pick a later time, or remove the reminder.")
        }
        .alert("Not added", isPresented: Binding(get: { failure != nil }, set: { if !$0 { failure = nil } })) {
            Button("OK", role: .cancel) {}
        } message: { Text(failure ?? "") }
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
    }

    // MARK: - Quick Option Buttons

    private var dueDateButton: some View {
        Button {
            withAnimation {
                showDatePicker.toggle()
                showDurationPicker = false
                showReminderPicker = false
            }
            userTouchedDate = true
            if !hasDueDate {
                hasDueDate = true
                dueDate = Calendar.current.startOfDay(for: Date())
            }
        } label: {
            Label {
                Text(hasDueDate ? formatDate(dueDate) : "Date")
            } icon: {
                Image(systemName: hasDueDate ? "calendar.badge.checkmark" : "calendar")
            }
            .font(InkFont.label())
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .background(hasDueDate ? dueDateColor.opacity(0.15) : InkColor.durationPillBg)
            .foregroundStyle(hasDueDate ? dueDateColor : InkColor.textSecondary)
            .clipShape(Capsule())
        }
        .buttonStyle(.plain)
    }

    private var dueDateColor: Color {
        let calendar = Calendar.current
        if calendar.isDateInToday(dueDate) {
            return InkColor.groupToday
        } else if calendar.isDateInTomorrow(dueDate) {
            return InkColor.priorityMedium
        }
        return InkColor.groupLater
    }

    private var priorityButton: some View {
        Button {
            withAnimation {
                showPriorityPicker.toggle()
                showDatePicker = false
                showDurationPicker = false
                showReminderPicker = false
                showDifficultyPicker = false
                showListPicker = false
                showTagsPicker = false
            }
        } label: {
            Label {
                Text(shownPriority == .none ? "Priority" : shownPriority.displayName)
            } icon: {
                Image(systemName: shownPriority == .none ? "flag" : "flag.fill")
            }
            .font(InkFont.label())
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .background(shownPriority == .none ? InkColor.durationPillBg : priorityColor(shownPriority).opacity(0.15))
            .foregroundStyle(shownPriority == .none ? InkColor.textSecondary : priorityColor(shownPriority))
            .clipShape(Capsule())
        }
        .buttonStyle(.plain)
    }

    private func priorityColor(_ p: Priority) -> Color {
        switch p {
        case .high: return InkColor.priorityHigh
        case .medium: return InkColor.priorityMedium
        case .low: return InkColor.priorityLow
        case .none: return InkColor.textMuted
        }
    }

    private var listButton: some View {
        Button {
            withAnimation {
                showListPicker.toggle()
                showDatePicker = false
                showDurationPicker = false
                showReminderPicker = false
                showPriorityPicker = false
                showDifficultyPicker = false
                showTagsPicker = false
            }
        } label: {
            Label {
                Text(shownCategory?.name ?? "List")
            } icon: {
                if let category = shownCategory {
                    Circle()
                        .fill(Color(hex: category.color ?? "#808080"))
                        .frame(width: 12, height: 12)
                } else {
                    Image(systemName: "folder")
                }
            }
            .font(InkFont.label())
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .background(shownCategory != nil ? accent.opacity(0.15) : InkColor.durationPillBg)
            .foregroundStyle(shownCategory != nil ? accent : InkColor.textSecondary)
            .clipShape(Capsule())
        }
        .buttonStyle(.plain)
    }

    private var durationButton: some View {
        Button {
            withAnimation {
                showDurationPicker.toggle()
                showDatePicker = false
                showReminderPicker = false
            }
        } label: {
            Label {
                Text(shownDuration != nil ? formatDuration(shownDuration!) : "Duration")
            } icon: {
                Image(systemName: "clock")
            }
            .font(InkFont.label())
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .background(shownDuration != nil ? InkColor.groupToday.opacity(0.15) : InkColor.durationPillBg)
            .foregroundStyle(shownDuration != nil ? InkColor.groupToday : InkColor.textSecondary)
            .clipShape(Capsule())
        }
        .buttonStyle(.plain)
    }

    private var difficultyButton: some View {
        Button {
            withAnimation {
                showDifficultyPicker.toggle()
                showDatePicker = false
                showDurationPicker = false
                showReminderPicker = false
                showPriorityPicker = false
                showListPicker = false
                showTagsPicker = false
            }
        } label: {
            Label {
                Text(shownDifficulty?.displayName ?? "Difficulty")
            } icon: {
                EffortBars(difficulty: shownDifficulty)
            }
            .font(InkFont.label())
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .background(shownDifficulty != nil ? accent.opacity(0.15) : InkColor.durationPillBg)
            .foregroundStyle(shownDifficulty != nil ? accent : InkColor.textSecondary)
            .clipShape(Capsule())
        }
        .buttonStyle(.plain)
    }

    private var tagsButton: some View {
        Button {
            withAnimation {
                showTagsPicker.toggle()
                showDatePicker = false
                showDurationPicker = false
                showReminderPicker = false
                showPriorityPicker = false
                showDifficultyPicker = false
                showListPicker = false
            }
        } label: {
            Label {
                if shownTagIds.isEmpty {
                    Text("Tags")
                } else {
                    Text("\(shownTagIds.count) tag\(shownTagIds.count == 1 ? "" : "s")")
                }
            } icon: {
                Image(systemName: shownTagIds.isEmpty ? "tag" : "tag.fill")
            }
            .font(InkFont.label())
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .background(shownTagIds.isEmpty ? InkColor.durationPillBg : InkColor.groupLater.opacity(0.15))
            .foregroundStyle(shownTagIds.isEmpty ? InkColor.textSecondary : InkColor.groupLater)
            .clipShape(Capsule())
        }
        .buttonStyle(.plain)
    }

    private var reminderButton: some View {
        Button {
            withAnimation {
                showReminderPicker.toggle()
                showDatePicker = false
                showDurationPicker = false
            }
            if !hasReminder {
                hasReminder = true
                reminderDate = parsed.reminderAt ?? Date().addingTimeInterval(3600) // typed, else in 1 hour
            }
        } label: {
            Label {
                Text(shownReminder.map(formatDateTime) ?? "Reminder")
            } icon: {
                Image(systemName: shownReminder != nil ? "bell.fill" : "bell")
            }
            .font(InkFont.label())
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .background(shownReminder != nil ? InkColor.groupLater.opacity(0.15) : InkColor.durationPillBg)
            .foregroundStyle(shownReminder != nil ? InkColor.groupLater : InkColor.textSecondary)
            .clipShape(Capsule())
        }
        .buttonStyle(.plain)
    }

    private var importantButton: some View {
        Button {
            isImportant.toggle()
        } label: {
            Image(systemName: isImportant ? "star.fill" : "star")
                .font(InkFont.label())
                .padding(.horizontal, 12)
                .padding(.vertical, 8)
                .background(isImportant ? InkColor.flagActive.opacity(0.15) : InkColor.durationPillBg)
                .foregroundStyle(isImportant ? InkColor.flagActive : InkColor.textSecondary)
                .clipShape(Capsule())
        }
        .buttonStyle(.plain)
    }

    private var notesButton: some View {
        Button {
            withAnimation {
                showNotes.toggle()
            }
        } label: {
            Image(systemName: showNotes || !notes.isEmpty ? "note.text" : "note")
                .font(InkFont.label())
                .padding(.horizontal, 12)
                .padding(.vertical, 8)
                .background(!notes.isEmpty ? accent.opacity(0.15) : InkColor.durationPillBg)
                .foregroundStyle(!notes.isEmpty ? accent : InkColor.textSecondary)
                .clipShape(Capsule())
        }
        .buttonStyle(.plain)
    }

    // MARK: - Expandable Picker Sections

    private var datePickerSection: some View {
        VStack(spacing: 0) {
            HStack {
                Text("Due Date")
                    .font(InkFont.bodyMedium(15))
                    .foregroundStyle(InkColor.textPrimary)
                Spacer()
                Button("Clear") {
                    userTouchedDate = true
                    hasDueDate = false
                    keepInTitle([parsed.dueDatePhrase, parsed.recurrencePhrase])
                    showDatePicker = false
                }
                .font(InkFont.body(15))
                .foregroundStyle(InkColor.priorityHigh)
            }
            .padding(.horizontal)
            .padding(.top, 12)

            DatePicker(
                "Due date",
                selection: $dueDate,
                displayedComponents: [.date]
            )
            .datePickerStyle(.graphical)
            .padding(.horizontal)
            .onChange(of: dueDate) { _, _ in
                userTouchedDate = true
            }

            Divider()
        }
    }

    private var durationPickerSection: some View {
        VStack(spacing: 12) {
            HStack {
                Text("Estimated Duration")
                    .font(InkFont.bodyMedium(15))
                    .foregroundStyle(InkColor.textPrimary)
                Spacer()
                Button("Clear") {
                    duration = nil
                    showDurationPicker = false
                }
                .font(InkFont.body(15))
                .foregroundStyle(InkColor.priorityHigh)
            }
            .padding(.horizontal)
            .padding(.top, 12)

            // Quick duration options
            LazyVGrid(columns: Array(repeating: GridItem(.flexible()), count: 4), spacing: 12) {
                ForEach([15, 30, 45, 60, 90, 120, 180, 240], id: \.self) { mins in
                    Button {
                        duration = mins
                    } label: {
                        Text(formatDuration(mins))
                            .font(InkFont.mono(14, weight: .medium))
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 10)
                            .background(duration == mins ? InkColor.groupToday.opacity(0.2) : InkColor.durationPillBg)
                            .foregroundStyle(duration == mins ? InkColor.groupToday : InkColor.textPrimary)
                            .clipShape(RoundedRectangle(cornerRadius: 8))
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(.horizontal)
            .padding(.bottom, 12)

            Divider()
        }
    }

    private var reminderPickerSection: some View {
        VStack(spacing: 0) {
            HStack {
                Text("Reminder")
                    .font(InkFont.bodyMedium(15))
                    .foregroundStyle(InkColor.textPrimary)
                Spacer()
                Button("Clear") {
                    hasReminder = false
                    keepInTitle([parsed.reminderPhrase])
                    showReminderPicker = false
                }
                .font(InkFont.body(15))
                .foregroundStyle(InkColor.priorityHigh)
            }
            .padding(.horizontal)
            .padding(.top, 12)

            DatePicker(
                "Reminder",
                selection: $reminderDate,
                displayedComponents: [.date, .hourAndMinute]
            )
            .datePickerStyle(.graphical)
            .padding(.horizontal)

            Divider()
        }
    }

    // MARK: - Priority Picker Section

    private var priorityPickerSection: some View {
        VStack(spacing: 12) {
            HStack {
                Text("Priority")
                    .font(InkFont.bodyMedium(15))
                    .foregroundStyle(InkColor.textPrimary)
                Spacer()
                Button("Done") {
                    withAnimation {
                        showPriorityPicker = false
                    }
                }
                .font(InkFont.body(15))
            }
            .padding(.horizontal)
            .padding(.top, 12)

            VStack(spacing: 0) {
                ForEach([Priority.none, Priority.low, Priority.medium, Priority.high], id: \.self) { p in
                    Button {
                        priority = p
                    } label: {
                        HStack(spacing: 12) {
                            Image(systemName: "flag.fill")
                                .foregroundStyle(priorityColor(p))
                                .frame(width: 20)
                            Text(p.displayName)
                                .foregroundStyle(InkColor.textPrimary)
                            Spacer()
                            if priority == p {
                                Image(systemName: "checkmark")
                                    .foregroundStyle(accent)
                            }
                        }
                        .padding(.horizontal)
                        .padding(.vertical, 12)
                        .background(priority == p ? priorityColor(p).opacity(0.1) : Color.clear)
                    }
                    .buttonStyle(.plain)

                    if p != .high {
                        Divider().padding(.leading, 44)
                    }
                }
            }
            .background(InkColor.durationPillBg)
            .clipShape(RoundedRectangle(cornerRadius: 10))
            .padding(.horizontal)
            .padding(.bottom, 12)

            Divider()
        }
    }

    // MARK: - Difficulty Picker Section

    private var difficultyPickerSection: some View {
        VStack(spacing: 12) {
            HStack {
                Text("Difficulty")
                    .font(InkFont.bodyMedium(15))
                    .foregroundStyle(InkColor.textPrimary)
                Spacer()
                Button("Done") {
                    withAnimation {
                        showDifficultyPicker = false
                    }
                }
                .font(InkFont.body(15))
            }
            .padding(.horizontal)
            .padding(.top, 12)

            VStack(spacing: 0) {
                // None option
                Button {
                    difficulty = nil
                } label: {
                    HStack(spacing: 12) {
                        EffortBars(difficulty: nil)
                            .frame(width: 20, alignment: .leading)
                        Text("None")
                            .foregroundStyle(InkColor.textPrimary)
                        Spacer()
                        if difficulty == nil {
                            Image(systemName: "checkmark")
                                .foregroundStyle(accent)
                        }
                    }
                    .padding(.horizontal)
                    .padding(.vertical, 12)
                    .background(difficulty == nil ? accent.opacity(0.1) : Color.clear)
                }
                .buttonStyle(.plain)

                Divider().padding(.leading, 44)

                ForEach(Difficulty.allCases, id: \.self) { d in
                    Button {
                        difficulty = d
                    } label: {
                        HStack(spacing: 12) {
                            EffortBars(difficulty: d)
                                .frame(width: 20, alignment: .leading)
                            Text(d.displayName)
                                .foregroundStyle(InkColor.textPrimary)
                            Spacer()
                            if difficulty == d {
                                Image(systemName: "checkmark")
                                    .foregroundStyle(accent)
                            }
                        }
                        .padding(.horizontal)
                        .padding(.vertical, 12)
                        .background(difficulty == d ? accent.opacity(0.1) : Color.clear)
                    }
                    .buttonStyle(.plain)

                    if d != .hard {
                        Divider().padding(.leading, 44)
                    }
                }
            }
            .background(InkColor.durationPillBg)
            .clipShape(RoundedRectangle(cornerRadius: 10))
            .padding(.horizontal)
            .padding(.bottom, 12)

            Divider()
        }
    }

    // MARK: - List Picker Section

    private var listPickerSection: some View {
        VStack(spacing: 12) {
            HStack {
                Text("List")
                    .font(InkFont.bodyMedium(15))
                    .foregroundStyle(InkColor.textPrimary)
                Spacer()
                Button("Done") {
                    withAnimation {
                        showListPicker = false
                    }
                }
                .font(InkFont.body(15))
            }
            .padding(.horizontal)
            .padding(.top, 12)

            VStack(spacing: 0) {
                // No list option
                Button {
                    selectedCategory = nil
                    userPickedList = true
                } label: {
                    HStack(spacing: 12) {
                        Image(systemName: "folder")
                            .foregroundStyle(InkColor.textMuted)
                            .frame(width: 20)
                        Text("No List")
                            .foregroundStyle(InkColor.textPrimary)
                        Spacer()
                        if selectedCategory == nil {
                            Image(systemName: "checkmark")
                                .foregroundStyle(accent)
                        }
                    }
                    .padding(.horizontal)
                    .padding(.vertical, 12)
                    .background(selectedCategory == nil ? InkColor.textMuted.opacity(0.1) : Color.clear)
                }
                .buttonStyle(.plain)

                if !categories.isEmpty {
                    Divider().padding(.leading, 44)
                }

                ForEach(categories) { category in
                    Button {
                        selectedCategory = category
                        userPickedList = true
                    } label: {
                        HStack(spacing: 12) {
                            Circle()
                                .fill(Color(hex: category.color ?? "#808080"))
                                .frame(width: 16, height: 16)
                                .padding(.leading, 2)
                            Text(category.name)
                                .foregroundStyle(InkColor.textPrimary)
                            Spacer()
                            if selectedCategory?.id == category.id {
                                Image(systemName: "checkmark")
                                    .foregroundStyle(accent)
                            }
                        }
                        .padding(.horizontal)
                        .padding(.vertical, 12)
                        .background(selectedCategory?.id == category.id ? Color(hex: category.color ?? "#808080").opacity(0.1) : Color.clear)
                    }
                    .buttonStyle(.plain)

                    if category.id != categories.last?.id {
                        Divider().padding(.leading, 44)
                    }
                }
            }
            .background(InkColor.durationPillBg)
            .clipShape(RoundedRectangle(cornerRadius: 10))
            .padding(.horizontal)
            .padding(.bottom, 12)

            Divider()
        }
    }

    // MARK: - Tags Picker Section

    private var tagsPickerSection: some View {
        VStack(spacing: 12) {
            HStack {
                Text("Tags")
                    .font(InkFont.bodyMedium(15))
                    .foregroundStyle(InkColor.textPrimary)
                Spacer()
                if !selectedTagIds.isEmpty {
                    Button("Clear All") {
                        selectedTagIds.removeAll()
                    }
                    .font(InkFont.body(15))
                    .foregroundStyle(InkColor.priorityHigh)
                }
                Button("Done") {
                    withAnimation {
                        showTagsPicker = false
                    }
                }
                .font(InkFont.body(15))
                .padding(.leading, 12)
            }
            .padding(.horizontal)
            .padding(.top, 12)

            NewTagRow(selected: $selectedTagIds)
                .padding(.horizontal)

            if !tags.isEmpty {
                VStack(spacing: 0) {
                    ForEach(tags) { tag in
                        Button {
                            if selectedTagIds.contains(tag.id) {
                                selectedTagIds.remove(tag.id)
                            } else {
                                selectedTagIds.insert(tag.id)
                            }
                        } label: {
                            HStack(spacing: 12) {
                                Circle()
                                    .fill(Color(hex: tag.color ?? "#10b981"))
                                    .frame(width: 16, height: 16)
                                    .padding(.leading, 2)
                                Text(tag.name)
                                    .foregroundStyle(InkColor.textPrimary)
                                Spacer()
                                if shownTagIds.contains(tag.id) {
                                    Image(systemName: "checkmark.circle.fill")
                                        .foregroundStyle(Color(hex: tag.color ?? "#10b981"))
                                } else {
                                    Image(systemName: "circle")
                                        .foregroundStyle(InkColor.textSecondary)
                                }
                            }
                            .padding(.horizontal)
                            .padding(.vertical, 12)
                            .background(shownTagIds.contains(tag.id) ? Color(hex: tag.color ?? "#10b981").opacity(0.1) : Color.clear)
                        }
                        .buttonStyle(.plain)

                        if tag.id != tags.last?.id {
                            Divider().padding(.leading, 44)
                        }
                    }
                }
                .background(InkColor.durationPillBg)
                .clipShape(RoundedRectangle(cornerRadius: 10))
                .padding(.horizontal)
            }

            Divider()
                .padding(.top, 12)
        }
    }

    // MARK: - Helpers

    private func formatDate(_ date: Date) -> String {
        let calendar = Calendar.current
        if calendar.isDateInToday(date) {
            return "Today"
        } else if calendar.isDateInTomorrow(date) {
            return "Tomorrow"
        }

        let formatter = DateFormatter()
        formatter.dateFormat = "MMM d"
        return formatter.string(from: date)
    }

    private func formatDateTime(_ date: Date) -> String {
        let formatter = DateFormatter()
        formatter.dateFormat = "MMM d, h:mm a"
        return formatter.string(from: date)
    }

    private func formatDuration(_ minutes: Int) -> String {
        if minutes >= 60 {
            let hours = minutes / 60
            let mins = minutes % 60
            if mins > 0 {
                return "\(hours)h \(mins)m"
            }
            return "\(hours)h"
        }
        return "\(minutes)m"
    }

    // MARK: - What the typed text says

    private var parsed: ParsedQuickAdd {
        QuickAddParser.parse(title, lists: categories.map { (id: $0.id, name: $0.name) },
                             tags: tags.map { (id: $0.id, name: $0.name) }, ignoring: notDates,
                             readsRepeats: !session.mode.isServer)
    }

    private var shownPriority: Priority { priority != .none ? priority : parsed.priority ?? .none }
    private var shownDifficulty: Difficulty? { difficulty ?? parsed.difficulty }
    private var shownDuration: Int? { duration ?? parsed.duration }
    private var shownReminder: Date? { hasReminder ? reminderDate : parsed.reminderAt }
    /// Picked by hand, or typed as #name.
    private var shownTagIds: Set<String> { selectedTagIds.union(parsed.tagIds) }
    private var shownCategory: CategoryEntity? {
        if userPickedList { return selectedCategory }
        return parsed.categoryId.flatMap { id in categories.first { $0.id == id } } ?? selectedCategory
    }

    /// The date chip follows the text until the date is set by hand (§C.3).
    private func applyTypedDate() {
        guard !userTouchedDate else { return }
        let typed = parsed.dueDate
        hasDueDate = typed != nil || defaultDueToday
        dueDate = typed ?? Calendar.current.startOfDay(for: Date())
    }

    private func keepInTitle(_ phrases: [ParsedQuickAdd.Phrase?]) {
        notDates.formUnion(phrases.compactMap { $0?.source })
    }

    @ViewBuilder
    private func readChip(_ phrase: ParsedQuickAdd.Phrase?, _ icon: String, _ action: String, _ identifier: String) -> some View {
        if let phrase {
            Button {
                keepInTitle([phrase])
                applyTypedDate()
            } label: {
                HStack(spacing: 4) {
                    Image(systemName: icon)
                    Text(phrase.label)
                    Image(systemName: "xmark")
                }
                .font(InkFont.body(13))
                .foregroundStyle(InkColor.textSecondary)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("\(action): \(phrase.label)")
            .accessibilityIdentifier(identifier)
        }
    }

    // MARK: - Add Task

    private var draftKey: String { "\(session.mode)" }

    private func storeDraft() {
        if restoredDraft { QuickAddDraft(title: title, notes: notes).store(draftKey) }
    }

    private func addTask() {
        guard !saving else { return }
        var choices = QuickAddChoices()
        choices.dueDate = userTouchedDate ? .some(hasDueDate ? dueDate : nil) : nil
        choices.reminderAt = hasReminder ? reminderDate : nil
        choices.priority = priority == .none ? nil : priority
        choices.difficulty = difficulty
        choices.duration = duration
        choices.categoryId = userPickedList ? .some(selectedCategory?.id) : nil
        choices.defaultCategoryId = selectedCategory?.id
        choices.defaultDueToday = defaultDueToday
        choices.isImportant = isImportant
        choices.notes = notes.isEmpty ? nil : notes
        choices.tagIds = tags.filter { selectedTagIds.contains($0.id) }.map(\.id)
        let draft = choices.draft(typed: title, parsed: parsed)

        // as on the task page: a reminder for a time gone by is not saved as if it would ring
        if let when = draft.reminderAt, ReminderTime.hasPassed(when) {
            passedReminder = when
            return
        }

        // Saved through the LibraryWriter (server mode: pendingCreate, save, push).
        saving = true
        let draftKey = draftKey
        Task {
            do {
                let id = try await writer.createTask(draft)
                QuickAddDraft().store(draftKey)
                restoredDraft = false
                dismiss()
                // Schedule notifications
                var d = FetchDescriptor<TaskEntity>(predicate: #Predicate { $0.id == id })
                d.fetchLimit = 1
                if let task = try? modelContext.fetch(d).first {
                    await notificationManager.updateNotificationsForTask(task)
                }
            } catch {
                // the sheet stays open with everything typed
                saving = false
                AppLog.shared.log(.saveFailed, error: error)
                failure = LibrarySession.failure("add the task", error) + " What you typed is kept."
            }
        }
    }
}

// MARK: - Active-list default resolution (UX-001)

/// Pure resolver for the "apply the active list's category as a default, once, without
/// stomping the user's choice" rule (UX-001). Extracted so it is unit-testable without SwiftUI.
///
/// - Returns the current selection unchanged if the user already picked a category (never stomp).
/// - Otherwise returns the category matching `defaultId`, or nil when `defaultId` is nil or unmatched.
func resolveDefaultCategory(currentSelection: CategoryEntity?,
                            defaultId: String?,
                            categories: [CategoryEntity]) -> CategoryEntity? {
    if let currentSelection { return currentSelection }
    guard let defaultId else { return nil }
    return categories.first(where: { $0.id == defaultId })
}

// MARK: - Flow Layout

struct FlowLayout: Layout {
    var spacing: CGFloat = 8

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let result = FlowResult(in: proposal.width ?? 0, subviews: subviews, spacing: spacing)
        return result.size
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let result = FlowResult(in: bounds.width, subviews: subviews, spacing: spacing)
        for (index, subview) in subviews.enumerated() {
            subview.place(at: CGPoint(x: bounds.minX + result.positions[index].x,
                                       y: bounds.minY + result.positions[index].y),
                          proposal: .unspecified)
        }
    }

    struct FlowResult {
        var positions: [CGPoint] = []
        var size: CGSize = .zero

        init(in maxWidth: CGFloat, subviews: Subviews, spacing: CGFloat) {
            var x: CGFloat = 0
            var y: CGFloat = 0
            var rowHeight: CGFloat = 0

            for subview in subviews {
                let size = subview.sizeThatFits(.unspecified)

                if x + size.width > maxWidth && x > 0 {
                    x = 0
                    y += rowHeight + spacing
                    rowHeight = 0
                }

                positions.append(CGPoint(x: x, y: y))
                rowHeight = max(rowHeight, size.height)
                x += size.width + spacing
            }

            size = CGSize(width: maxWidth, height: y + rowHeight)
        }
    }
}

#Preview {
    QuickAddTaskView()
        .modelContainer(for: [TaskEntity.self, CategoryEntity.self, TagEntity.self], inMemory: true)
        .environmentObject(SyncManager.shared)
}
