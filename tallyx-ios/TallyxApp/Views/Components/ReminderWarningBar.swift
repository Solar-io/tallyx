import SwiftUI
import SwiftData
import UserNotifications
import TallyxCore

/// Why a reminder that is set would stay silent, if it would.
enum ReminderWarning: Equatable {
    /// iOS notifications are refused. Not asked yet is not refused.
    case refused
    /// "Task Reminders" is off in Tallyx's own settings.
    case switchedOff

    static func current(hasFutureReminder: Bool, status: UNAuthorizationStatus, remindersOn: Bool) -> ReminderWarning? {
        guard hasFutureReminder else { return nil }
        if status == .denied { return .refused }
        return remindersOn ? nil : .switchedOff
    }

    var message: String {
        switch self {
        case .refused: return "Notifications are off, so reminders will not ring."
        case .switchedOff: return "Task reminders are turned off in Tallyx."
        }
    }

    var action: String {
        switch self {
        case .refused: return "Open Settings"
        case .switchedOff: return "Turn on"
        }
    }
}

/// A line above the lists (it takes its own room, so it never covers a button) while a coming reminder
/// would stay silent.
struct ReminderWarningBar: View {
    @EnvironmentObject var notificationManager: NotificationManager
    @Environment(\.inkAccent) private var accent
    @Environment(\.scenePhase) private var scenePhase
    @Query private var tasks: [TaskEntity]
    @AppStorage("notifications.reminders") private var remindersOn = true
    @State private var status = UNAuthorizationStatus.notDetermined

    private var warning: ReminderWarning? {
        let now = Date()
        let coming = tasks.contains { !$0.isCompleted && !$0.isArchived && ($0.reminderAt ?? .distantPast) > now }
        return ReminderWarning.current(hasFutureReminder: coming, status: status, remindersOn: remindersOn)
    }

    var body: some View {
        VStack(spacing: 0) {
            if let warning {
                HStack(spacing: 10) {
                    Image(systemName: "bell.slash").foregroundStyle(InkColor.priorityHigh)
                    Text(warning.message)
                        .font(InkFont.body(13))
                        .foregroundStyle(InkColor.textPrimary)
                        .accessibilityIdentifier("reminderWarning")
                    Spacer(minLength: 0)
                    Button(warning.action) { act(warning) }
                        .font(InkFont.bodyMedium(13))
                        .foregroundStyle(accent)
                        .accessibilityIdentifier("reminderWarning.action")
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 8)
                .background(InkColor.cardSurface)
            }
        }
        // the permission can change in iOS Settings, or by the answer to the question a new reminder asks
        .task(id: Refresh(active: scenePhase == .active, reminders: tasks.filter { $0.reminderAt != nil }.count,
                          authorized: notificationManager.isAuthorized)) { await refresh() }
        .onReceive(NotificationCenter.default.publisher(for: NotificationManager.authorizationAnswered)) { _ in
            Task { await refresh() }
        }
    }

    private struct Refresh: Equatable {
        let active: Bool
        let reminders: Int
        let authorized: Bool
    }

    private func refresh() async {
        status = await UNUserNotificationCenter.current().notificationSettings().authorizationStatus
    }

    private func act(_ warning: ReminderWarning) {
        switch warning {
        case .refused:
            if let url = URL(string: UIApplication.openNotificationSettingsURLString) { UIApplication.shared.open(url) }
        case .switchedOff:
            remindersOn = true
            Task { await notificationManager.syncAllNotifications(tasks: tasks) }
        }
    }
}
