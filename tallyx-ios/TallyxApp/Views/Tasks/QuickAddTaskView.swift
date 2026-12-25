import SwiftUI
import SwiftData
import TallyxCore

struct QuickAddTaskView: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.modelContext) private var modelContext
    @Environment(\.inkAccent) private var accent
    @Environment(\.libraryWriter) private var writer
    @EnvironmentObject var notificationManager: NotificationManager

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
    @State private var autoDetection: DateDetection?     // current live detection (nil = none)
    @State private var userTouchedDate = false           // true once the user manually edits the Date pill/picker
    @State private var notDates: Set<String> = []        // phrases the user said are not dates

    // MARK: - Active-list default state (UX-001)
    // `@Query categories` is not populated during init, so the category id is resolved to a
    // CategoryEntity once on appear. The guard flag keeps it "apply once, then user-overridable".
    @State private var didApplyListDefault = false

    @Query private var categories: [CategoryEntity]
    @Query private var tags: [TagEntity]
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
                                let detection = QuickAddDateParser.detect(in: newValue, ignoring: notDates)
                                applyDateDetection(detection)
                            }

                        // Live affordance: detected date hint (Enhancement C)
                        if let detection = autoDetection {
                            // Tap to say "that's not a date": the words stay in the title.
                            Button {
                                // A range belongs to the string it was found in, so detect again.
                                guard let current = QuickAddDateParser.detect(in: title, ignoring: notDates) else { return }
                                notDates.insert(String(title[current.range]))
                                applyDateDetection(QuickAddDateParser.detect(in: title, ignoring: notDates))
                            } label: {
                                HStack(spacing: 4) {
                                    Image(systemName: "calendar")
                                    Text(detection.display)
                                    Image(systemName: "xmark")
                                }
                                .font(InkFont.body(13))
                                .foregroundStyle(InkColor.textSecondary)
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel("Remove date: \(detection.display)")
                            .accessibilityIdentifier("removeDate")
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
                    .disabled(title.isEmpty)
                }
            }
            .onAppear {
                isTitleFocused = true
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
                Text(priority == .none ? "Priority" : priority.displayName)
            } icon: {
                Image(systemName: priority == .none ? "flag" : "flag.fill")
            }
            .font(InkFont.label())
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .background(priority == .none ? InkColor.durationPillBg : priorityColor(priority).opacity(0.15))
            .foregroundStyle(priority == .none ? InkColor.textSecondary : priorityColor(priority))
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
                Text(selectedCategory?.name ?? "List")
            } icon: {
                if let category = selectedCategory {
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
            .background(selectedCategory != nil ? accent.opacity(0.15) : InkColor.durationPillBg)
            .foregroundStyle(selectedCategory != nil ? accent : InkColor.textSecondary)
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
                Text(duration != nil ? formatDuration(duration!) : "Duration")
            } icon: {
                Image(systemName: "clock")
            }
            .font(InkFont.label())
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .background(duration != nil ? InkColor.groupToday.opacity(0.15) : InkColor.durationPillBg)
            .foregroundStyle(duration != nil ? InkColor.groupToday : InkColor.textSecondary)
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
                Text(difficulty?.displayName ?? "Difficulty")
            } icon: {
                EffortBars(difficulty: difficulty)
            }
            .font(InkFont.label())
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .background(difficulty != nil ? accent.opacity(0.15) : InkColor.durationPillBg)
            .foregroundStyle(difficulty != nil ? accent : InkColor.textSecondary)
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
                if selectedTagIds.isEmpty {
                    Text("Tags")
                } else {
                    Text("\(selectedTagIds.count) tag\(selectedTagIds.count == 1 ? "" : "s")")
                }
            } icon: {
                Image(systemName: selectedTagIds.isEmpty ? "tag" : "tag.fill")
            }
            .font(InkFont.label())
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .background(selectedTagIds.isEmpty ? InkColor.durationPillBg : InkColor.groupLater.opacity(0.15))
            .foregroundStyle(selectedTagIds.isEmpty ? InkColor.textSecondary : InkColor.groupLater)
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
                reminderDate = Date().addingTimeInterval(3600) // Default to 1 hour from now
            }
        } label: {
            Label {
                Text(hasReminder ? formatDateTime(reminderDate) : "Reminder")
            } icon: {
                Image(systemName: hasReminder ? "bell.fill" : "bell")
            }
            .font(InkFont.label())
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .background(hasReminder ? InkColor.groupLater.opacity(0.15) : InkColor.durationPillBg)
            .foregroundStyle(hasReminder ? InkColor.groupLater : InkColor.textSecondary)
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
                    autoDetection = nil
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

            if tags.isEmpty {
                Text("No tags available")
                    .font(InkFont.body(15))
                    .foregroundStyle(InkColor.textSecondary)
                    .padding()
            } else {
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
                                if selectedTagIds.contains(tag.id) {
                                    Image(systemName: "checkmark.circle.fill")
                                        .foregroundStyle(Color(hex: tag.color ?? "#10b981"))
                                } else {
                                    Image(systemName: "circle")
                                        .foregroundStyle(InkColor.textSecondary)
                                }
                            }
                            .padding(.horizontal)
                            .padding(.vertical, 12)
                            .background(selectedTagIds.contains(tag.id) ? Color(hex: tag.color ?? "#10b981").opacity(0.1) : Color.clear)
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

    // MARK: - Live Date Detection (Enhancement C)

    /// Apply the parser result to the Date chip, honoring manual-override precedence (§C.3).
    private func applyDateDetection(_ detection: DateDetection?) {
        if let detection {
            // Always record for the live affordance + submit-strip.
            autoDetection = detection
            // Parsed wins until the user manually touches the date.
            if !userTouchedDate {
                hasDueDate = true
                dueDate = detection.date
            }
        } else {
            // Keyword was deleted. If the user hasn't manually overridden, revert to baseline.
            if autoDetection != nil && !userTouchedDate {
                if defaultDueToday {
                    hasDueDate = true
                    dueDate = Calendar.current.startOfDay(for: Date())
                } else {
                    hasDueDate = false
                }
            }
            autoDetection = nil
        }
    }

    // MARK: - Add Task

    private func addTask() {
        // Re-detect against the CURRENT title — a stored String.Index range from an
        // earlier keystroke may be invalidated by later edits (§C.3 IMPORTANT).
        let detection = QuickAddDateParser.detect(in: title, ignoring: notDates)
        let dateStripped = detection.map { QuickAddDateParser.strip(title, range: $0.range) } ?? title
        // Leading "remind me to" capture phrase → clean title (web parity, step 0).
        let strippedTitle = QuickAddDateParser.stripReminderPhrase(dateStripped)

        let draft = TaskDraft(
            title: strippedTitle.trimmingCharacters(in: .whitespacesAndNewlines),
            notes: notes.isEmpty ? nil : notes,
            dueDate: hasDueDate ? dueDate : nil,
            reminderAt: hasReminder ? reminderDate : nil,
            duration: duration,
            priority: priority,
            difficulty: difficulty,
            isImportant: isImportant,
            categoryId: selectedCategory?.id,
            tagIds: tags.filter { selectedTagIds.contains($0.id) }.map(\.id)
        )

        // Saved through the LibraryWriter (server mode: pendingCreate, save, push).
        Task {
            do {
                let id = try await writer.createTask(draft)
                print("[QuickAddTaskView] Task \(id) saved")
                // Schedule notifications
                var d = FetchDescriptor<TaskEntity>(predicate: #Predicate { $0.id == id })
                d.fetchLimit = 1
                if let task = try? modelContext.fetch(d).first {
                    await notificationManager.updateNotificationsForTask(task)
                }
            } catch {
                print("[QuickAddTaskView] ERROR: Failed to save task: \(error)")
            }
        }

        dismiss()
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
