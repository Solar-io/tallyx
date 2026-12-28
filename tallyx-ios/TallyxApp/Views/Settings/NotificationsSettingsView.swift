import SwiftUI
import SwiftData
import UserNotifications
import TallyxCore

struct NotificationsSettingsView: View {
    @EnvironmentObject var notificationManager: NotificationManager
    @Environment(\.inkAccent) private var accent
    @State private var notificationsEnabled = false
    @State private var permissionStatus: UNAuthorizationStatus = .notDetermined
    @State private var isLoading = true
    @State private var pendingNotificationCount = 0

    @Query private var tasks: [TaskEntity]

    // Notification preferences (stored in UserDefaults)
    @AppStorage("notifications.reminders") private var remindersEnabled = true
    @AppStorage("notifications.dueTasks") private var dueTasksEnabled = true
    @AppStorage("notifications.dailySummary") private var dailySummaryEnabled = false
    @AppStorage("notifications.dailySummaryTime") private var dailySummaryHour = 9 // 9 AM

    var body: some View {
        List {
            // Permission Section
            Section {
                HStack {
                    Label {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("Notifications")
                                .font(InkFont.body(15))
                                .foregroundStyle(InkColor.textPrimary)
                            Text(permissionStatusText)
                                .font(InkFont.meta())
                                .foregroundStyle(InkColor.textSecondary)
                        }
                    } icon: {
                        Image(systemName: "bell.badge")
                            .foregroundStyle(notificationsEnabled ? accent : InkColor.textMuted)
                    }

                    Spacer()

                    if isLoading {
                        ProgressView()
                            .tint(accent)
                    } else if permissionStatus == .notDetermined {
                        Button("Enable") {
                            requestPermission()
                        }
                        .font(InkFont.label())
                        .tint(accent)
                        .buttonStyle(.borderedProminent)
                        .controlSize(.small)
                    } else if permissionStatus == .denied {
                        Button("Settings") {
                            openSettings()
                        }
                        .font(InkFont.label())
                        .tint(accent)
                        .buttonStyle(.bordered)
                        .controlSize(.small)
                    } else {
                        Image(systemName: "checkmark.circle.fill")
                            .foregroundStyle(InkColor.groupToday)
                    }
                }
            } footer: {
                if permissionStatus == .denied {
                    Text("Notifications are disabled. Open Settings to enable them.")
                        .font(InkFont.meta())
                        .foregroundStyle(InkColor.textMuted)
                }
            }
            .listRowBackground(InkColor.cardSurface)

            // Notification Types
            Section {
                Toggle(isOn: $remindersEnabled) {
                    notificationToggleLabel(
                        "Task Reminders",
                        subtitle: "Get notified at your set reminder times",
                        icon: "alarm"
                    )
                }
                .tint(accent)
                .disabled(!notificationsEnabled)

                Toggle(isOn: $dueTasksEnabled) {
                    notificationToggleLabel(
                        "Due Tasks",
                        subtitle: "Get notified when tasks are due",
                        icon: "calendar.badge.exclamationmark"
                    )
                }
                .tint(accent)
                .disabled(!notificationsEnabled)

                Toggle(isOn: $dailySummaryEnabled) {
                    notificationToggleLabel(
                        "Daily Summary",
                        subtitle: "Get a summary of your tasks for the day",
                        icon: "list.bullet.clipboard"
                    )
                }
                .tint(accent)
                .disabled(!notificationsEnabled)
            } header: {
                Text("Notification Types").inkGroupHeader()
            }
            .listRowBackground(InkColor.cardSurface)

            // Daily Summary Time
            if dailySummaryEnabled && notificationsEnabled {
                Section {
                    Picker("Time", selection: $dailySummaryHour) {
                        ForEach(5..<22) { hour in
                            Text(formatHour(hour)).tag(hour)
                        }
                    }
                    .pickerStyle(.wheel)
                    .frame(height: 120)
                } header: {
                    Text("Daily Summary Time").inkGroupHeader()
                }
                .listRowBackground(InkColor.cardSurface)
            }

            #if DEBUG
            // Debug/Status Section
            Section {
                statusRow("Pending Notifications", icon: "bell.badge", value: "\(pendingNotificationCount)")

                let tasksWithReminders = tasks.filter { $0.reminderAt != nil && !$0.isCompleted && !$0.isArchived }
                let tasksWithDueDates = tasks.filter { $0.dueDate != nil && !$0.isCompleted && !$0.isArchived }

                statusRow("Tasks with Reminders", icon: "alarm", value: "\(tasksWithReminders.count)")
                statusRow("Tasks with Due Dates", icon: "calendar", value: "\(tasksWithDueDates.count)")

                Button {
                    Task {
                        await notificationManager.syncAllNotifications(tasks: tasks)
                        pendingNotificationCount = await notificationManager.getPendingNotificationsCount()
                    }
                } label: {
                    actionRowLabel("Refresh Notifications", icon: "arrow.clockwise")
                }

                Button {
                    sendTestNotification()
                } label: {
                    actionRowLabel("Send Test Notification", icon: "bell.badge.waveform.fill")
                }
                .disabled(!notificationsEnabled)
            } header: {
                Text("Scheduled Notifications").inkGroupHeader()
            }
            .listRowBackground(InkColor.cardSurface)
            #endif

            // Info Section
            Section {
                HStack {
                    Image(systemName: "info.circle")
                        .foregroundStyle(InkColor.textSecondary)
                    Text("Notifications help you stay on top of your tasks and never miss important deadlines.")
                        .font(InkFont.meta())
                        .foregroundStyle(InkColor.textSecondary)
                }
            }
            .listRowBackground(InkColor.cardSurface)
        }
        .scrollContentBackground(.hidden)
        .background(InkColor.canvas.ignoresSafeArea())
        .navigationTitle("Notifications")
        .navigationBarTitleDisplayMode(.inline)
        .onAppear {
            checkPermissionStatus()
            Task {
                pendingNotificationCount = await notificationManager.getPendingNotificationsCount()
            }
        }
    }

    // MARK: - Ink Row Builders

    private func notificationToggleLabel(_ title: String, subtitle: String, icon: String) -> some View {
        Label {
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                    .font(InkFont.body(15))
                    .foregroundStyle(InkColor.textPrimary)
                Text(subtitle)
                    .font(InkFont.meta())
                    .foregroundStyle(InkColor.textSecondary)
            }
        } icon: {
            Image(systemName: icon)
                .foregroundStyle(InkColor.textSecondary)
        }
    }

    private func statusRow(_ title: String, icon: String, value: String) -> some View {
        HStack {
            Label {
                Text(title)
                    .font(InkFont.body(15))
                    .foregroundStyle(InkColor.textPrimary)
            } icon: {
                Image(systemName: icon)
                    .foregroundStyle(InkColor.textSecondary)
            }
            Spacer()
            Text(value)
                .inkMono(size: 12, color: InkColor.textMuted)
        }
    }

    private func actionRowLabel(_ title: String, icon: String) -> some View {
        HStack {
            Spacer()
            Label {
                Text(title).font(InkFont.label())
            } icon: {
                Image(systemName: icon)
            }
            .foregroundStyle(accent)
            Spacer()
        }
    }

    // MARK: - Computed Properties

    private var permissionStatusText: String {
        switch permissionStatus {
        case .notDetermined:
            return "Not configured"
        case .denied:
            return "Disabled in Settings"
        case .authorized:
            return "Enabled"
        case .provisional:
            return "Provisional"
        case .ephemeral:
            return "Temporary"
        @unknown default:
            return "Unknown"
        }
    }

    // MARK: - Methods

    private func checkPermissionStatus() {
        UNUserNotificationCenter.current().getNotificationSettings { settings in
            DispatchQueue.main.async {
                self.permissionStatus = settings.authorizationStatus
                self.notificationsEnabled = settings.authorizationStatus == .authorized
                self.isLoading = false
            }
        }
    }

    private func requestPermission() {
        Task {
            let granted = await notificationManager.requestAuthorization()
            notificationsEnabled = granted
            permissionStatus = granted ? .authorized : .denied
            if granted { await notificationManager.syncAllNotifications(tasks: tasks) }
        }
    }

    private func openSettings() {
        if let url = URL(string: UIApplication.openSettingsURLString) {
            UIApplication.shared.open(url)
        }
    }

    private func formatHour(_ hour: Int) -> String {
        let formatter = DateFormatter()
        formatter.dateFormat = "h:mm a"
        var components = DateComponents()
        components.hour = hour
        components.minute = 0
        if let date = Calendar.current.date(from: components) {
            return formatter.string(from: date)
        }
        return "\(hour):00"
    }

    private func sendTestNotification() {
        let content = UNMutableNotificationContent()
        content.title = "Test Notification"
        content.body = "Notifications are working! This is a test from Tallyx."
        content.sound = .default

        // Trigger after 1 second
        let trigger = UNTimeIntervalNotificationTrigger(timeInterval: 1, repeats: false)

        let request = UNNotificationRequest(
            identifier: "test-notification-\(UUID().uuidString)",
            content: content,
            trigger: trigger
        )

        UNUserNotificationCenter.current().add(request) { error in
            if let error = error {
                print("Failed to schedule test notification: \(error)")
            } else {
                print("Test notification scheduled!")
            }
        }
    }
}

#Preview {
    NavigationStack {
        NotificationsSettingsView()
    }
}
