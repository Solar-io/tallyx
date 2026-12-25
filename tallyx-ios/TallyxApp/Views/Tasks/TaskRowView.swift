import SwiftUI
import AVFoundation
import TallyxCore

// MARK: - Detached-object filtering helper
//
// Defense in depth for the SwiftData detached-object crash: drop any TaskEntity that
// has been detached from its context (modelContext == nil) or is pending deletion
// (isDeleted) before building rows, so the list never tries to render a ghost row.
extension Sequence where Element == TaskEntity {
    /// Tasks that are still safely backed by a model context (not detached/deleted).
    func liveTasks() -> [TaskEntity] {
        filter { $0.modelContext != nil && !$0.isDeleted }
    }
}

// MARK: - Shared row date formatters (PERF-001 Fix B)
//
// `DateFormatter` construction is one of the most expensive routine Cocoa allocations
// (it spins up ICU/CFDateFormatter state). Previously `formatDueDate`/`formatTimeString`
// allocated a fresh formatter on every row render, paying that cost on the first
// realization of each due-date row while scrolling. These cached, read-only formatters
// keep the EXACT same format strings and the default (current) locale/timezone — output
// is unchanged; only the per-row allocation is removed.
private enum RowFormatters {
    /// "MMM d" — same-year due dates (e.g. "Jul 2").
    static let monthDay: DateFormatter = {
        let f = DateFormatter()
        f.dateFormat = "MMM d"
        return f
    }()
    /// "MMM d, yyyy" — due dates in a different year (e.g. "Jul 2, 2027").
    static let monthDayYear: DateFormatter = {
        let f = DateFormatter()
        f.dateFormat = "MMM d, yyyy"
        return f
    }()
    /// "HH:mm" — parses the stored 24-hour `dueTime` string.
    static let time24: DateFormatter = {
        let f = DateFormatter()
        f.dateFormat = "HH:mm"
        return f
    }()
    /// "h:mm a" — 12-hour display time (e.g. "3:05 PM").
    static let time12: DateFormatter = {
        let f = DateFormatter()
        f.dateFormat = "h:mm a"
        return f
    }()
}

struct TaskRowView: View {
    @Bindable var task: TaskEntity
    @State private var showingDetail = false
    @Environment(\.libraryWriter) private var writer

    // Appearance settings
    @AppStorage("appearance.compactMode") private var compactMode = false
    @AppStorage("appearance.showDueDates") private var showDueDates = true
    @AppStorage("appearance.showPriorityIndicators") private var showPriorityIndicators = true
    @AppStorage("appearance.completionSound") private var completionSound = "pop"

    @ViewBuilder
    var body: some View {
        // SwiftData detached-object guard (see TaskRowView.swift detached-crash fix).
        //
        // During a full sync, TaskRepository.syncTasksToLocal() deletes TaskEntity
        // objects that no longer exist on the server and saves the main view context.
        // SwiftUI re-renders the @Query-backed list for one pass with the now-detached
        // model object. Reading ANY @Persisted attribute (task.priority, task.title, …)
        // on a detached backing data faults and crashes with:
        //   "This backing data was detached from a context without resolving attribute faults"
        //
        // `modelContext` is NOT a persisted attribute, so reading it does not fault.
        // A deleted/detached PersistentModel reports `modelContext == nil` (and, when
        // still in-context but pending deletion, `isDeleted == true`). Bail out BEFORE
        // touching any persisted property if either signal indicates the object is gone.
        //
        // This is a `@ViewBuilder` if/else (not `AnyView`): the guard is still the FIRST
        // thing evaluated and short-circuits identically to the old `if … return AnyView`,
        // but SwiftUI keeps the row's static view type for efficient diffing (PERF-001 Fix C).
        if task.modelContext == nil || task.isDeleted {
            Color.clear.frame(height: 0)
        } else {
            rowContent
        }
    }

    @ViewBuilder
    private var rowContent: some View {
        HStack(spacing: InkMetrics.rowContentSpacing) {
            // Priority left-rule (faint for .none; gated by showPriorityIndicators)
            if showPriorityIndicators {
                PriorityRule(priority: task.priority, completed: task.isCompleted)
            }

            // Circular checkbox (action body preserved exactly)
            completionButton

            // Title + meta line
            VStack(alignment: .leading,
                   spacing: compactMode ? InkMetrics.titleMetaSpacingCompact : InkMetrics.titleMetaSpacing) {
                Text(task.title)
                    .inkRowTitle(compact: compactMode, completed: task.isCompleted)
                    .lineLimit(compactMode ? 1 : 2)

                if hasVisibleMetadata && !compactMode {
                    metadataRow
                } else if compactMode && hasMinimalMetadata {
                    minimalMetadataRow
                }
            }

            Spacer(minLength: 0)

            // Trailing cluster: effort bars, duration pill, flag star
            HStack(spacing: 10) {
                EffortBars(difficulty: task.difficulty)

                if let duration = task.duration, duration > 0 {
                    DurationPill(text: formatDuration(duration))
                }

                if task.isImportant {
                    FlagStar(isActive: true)
                }
            }
        }
        .padding(.vertical, compactMode ? InkMetrics.rowVPaddingCompact : InkMetrics.rowVPadding)
        .frame(minHeight: compactMode ? nil : InkMetrics.rowMinHeight)
        .opacity(task.isCompleted ? InkMetrics.completedRowOpacity : 1.0)
        .contentShape(Rectangle())
        .onTapGesture {
            showingDetail = true
        }
        .sheet(isPresented: $showingDetail) {
            TaskDetailView(task: task)
        }
    }

    // MARK: - Has Metadata

    private var hasVisibleMetadata: Bool {
        task.category != nil ||
        (task.dueDate != nil && showDueDates) ||
        !task.tags.isEmpty ||
        task.reminderAt != nil
    }

    private var hasMinimalMetadata: Bool {
        (task.dueDate != nil && showDueDates) || task.category != nil
    }

    // MARK: - Completion Button
    //
    // The toggle goes through the LibraryWriter; haptic, sound and spring stay here.
    // Only the label visuals change to the Ink checkbox.

    private var completionButton: some View {
        Button {
            let wasCompleted = task.isCompleted
            let id = task.id
            Task { try? await writer.setCompleted(id: id, !wasCompleted) }
            // Haptic feedback
            let impactFeedback = UIImpactFeedbackGenerator(style: .light)
            impactFeedback.impactOccurred()

            // Play completion sound if task was just completed
            if !wasCompleted {
                playCompletionSound()
            }
        } label: {
            InkCheckbox(isCompleted: task.isCompleted)
                .animation(.spring(response: 0.3, dampingFraction: 0.6), value: task.isCompleted)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(task.isCompleted ? "Mark incomplete" : "Mark complete")
    }

    // MARK: - Minimal Metadata Row (compact mode)

    private var minimalMetadataRow: some View {
        HStack(spacing: 6) {
            if let category = task.category {
                HStack(spacing: 4) {
                    ProjectDot(hex: category.color)
                    Text(category.name)
                        .inkMeta()
                        .lineLimit(1)
                }
            }
            if let dueDate = task.dueDate, showDueDates {
                Text(formatDueDate(dueDate))
                    .inkMono(size: 11, color: dueDateColor(dueDate))
            }
        }
    }

    // MARK: - Metadata Row

    private var metadataRow: some View {
        HStack(spacing: InkMetrics.metaItemSpacing) {
            // Category (project dot + name)
            if let category = task.category {
                HStack(spacing: 4) {
                    ProjectDot(hex: category.color)
                    Text(category.name)
                        .inkMeta()
                        .lineLimit(1)
                }
            }

            // Due date (mono, colored by urgency)
            if let dueDate = task.dueDate, showDueDates {
                Text(formatDueDate(dueDate))
                    .inkMono(size: 11, color: dueDateColor(dueDate))
            }

            // Reminder indicator
            if task.reminderAt != nil {
                Image(systemName: "bell.fill")
                    .font(.system(size: 10))
                    .foregroundStyle(InkColor.textMuted)
            }

            // Tags (#name)
            if !task.tags.isEmpty {
                ForEach(task.tags.prefix(2)) { tag in
                    InkTag(name: tag.name, hex: tag.color)
                }
                if task.tags.count > 2 {
                    Text("+\(task.tags.count - 2)")
                        .inkMono(size: 11, color: InkColor.textMuted)
                }
            }
        }
    }

    // MARK: - Format Duration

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

    // MARK: - Due Date Helpers

    private func dueDateColor(_ date: Date) -> Color {
        if task.isCompleted { return InkColor.textMuted }

        let calendar = Calendar.current
        let today = calendar.startOfDay(for: Date())
        let taskDate = calendar.startOfDay(for: date)

        if taskDate < today {
            return InkColor.groupOverdue
        } else if calendar.isDateInToday(date) {
            return InkColor.groupToday
        } else {
            return InkColor.groupLater
        }
    }

    private func formatDueDate(_ date: Date) -> String {
        let calendar = Calendar.current

        if calendar.isDateInToday(date) {
            if let dueTime = task.dueTime, !dueTime.isEmpty {
                return "Today \(formatTimeString(dueTime))"
            }
            return "Today"
        } else if calendar.isDateInTomorrow(date) {
            return "Tomorrow"
        } else if calendar.isDateInYesterday(date) {
            return "Yesterday"
        }

        let formatter: DateFormatter
        if calendar.component(.year, from: date) == calendar.component(.year, from: Date()) {
            formatter = RowFormatters.monthDay
        } else {
            formatter = RowFormatters.monthDayYear
        }
        return formatter.string(from: date)
    }

    private func formatTimeString(_ timeString: String) -> String {
        if let date = RowFormatters.time24.date(from: timeString) {
            return RowFormatters.time12.string(from: date)
        }
        return timeString
    }

    private func playCompletionSound() {
        let soundID: SystemSoundID? = {
            switch completionSound {
            case "pop": return 1104
            case "ding": return 1057
            case "chime": return 1025
            case "success": return 1001
            case "whoosh": return 1001
            default: return nil
            }
        }()
        if let soundID = soundID {
            AudioServicesPlaySystemSound(soundID)
        }
    }
}

// MARK: - Preview

#Preview {
    let task = TaskEntity(
        title: "Sample Task with emoji",
        dueDate: Date(),
        duration: 45,
        priority: .high,
        difficulty: .medium,
        isImportant: true
    )
    return TaskRowView(task: task)
        .environmentObject(SyncManager.shared)
        .padding()
        .background(InkColor.canvas)
}
