import Foundation
import UserNotifications
import SwiftData
import os.log
import TallyxCore

// MARK: - Notification Logger

private let notifLog = Logger(subsystem: "io.tallyx.app", category: "Notifications")

// MARK: - A tapped reminder

/// The task a tapped notification asks for. The tab view shows it, also when the tap started the app.
@MainActor @Observable
final class NotificationTap {
    static let shared = NotificationTap()
    var taskId: String?
}

// MARK: - Notification Delegate

class NotificationDelegate: NSObject, UNUserNotificationCenterDelegate {
    // Show notifications even when app is in foreground
    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification, withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        completionHandler([.banner, .sound, .badge])
    }

    // Handle notification tap
    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse, withCompletionHandler completionHandler: @escaping () -> Void) {
        let userInfo = response.notification.request.content.userInfo
        let opens = [UNNotificationDefaultActionIdentifier, "COMPLETE_TASK"].contains(response.actionIdentifier)
        if opens, let taskId = userInfo["taskId"] as? String {
            notifLog.info("User interacted with notification for task: \(taskId)")
            Task { @MainActor in NotificationTap.shared.taskId = taskId }
        }
        completionHandler()
    }
}

// MARK: - Notification Manager

@MainActor
final class NotificationManager: ObservableObject {
    static let shared = NotificationManager()
    /// Posted when the person has answered iOS's permission question.
    static let authorizationAnswered = Notification.Name("tallyx.notificationsAnswered")

    @Published var isAuthorized = false

    private let center = UNUserNotificationCenter.current()
    private let delegate = NotificationDelegate()

    private init() {
        // Register default values for notification settings
        UserDefaults.standard.register(defaults: [
            "notifications.reminders": true,
            "notifications.dueTasks": true,
            "notifications.dailySummary": false,
            "notifications.dailySummaryTime": 9
        ])

        // Set delegate to handle foreground notifications
        center.delegate = delegate

        Task {
            await checkAuthorization()
        }
    }

    // MARK: - Authorization

    func checkAuthorization() async {
        let settings = await center.notificationSettings()
        isAuthorized = settings.authorizationStatus == .authorized
        notifLog.info("Notification authorization status: \(self.isAuthorized)")
    }

    func requestAuthorization() async -> Bool {
        do {
            let granted = try await center.requestAuthorization(options: [.alert, .badge, .sound])
            isAuthorized = granted
            NotificationCenter.default.post(name: Self.authorizationAnswered, object: nil)
            notifLog.info("Requested notification authorization: \(granted)")
            return granted
        } catch {
            AppLog.shared.log(.reminderFailed, error: error)
            notifLog.error("Failed to request notification authorization: \(error.localizedDescription)")
            return false
        }
    }

    /// Ensure we have notification authorization, requesting if needed. Only for something the person wants to
    /// ring, and never over the first-run notice: accepting it schedules again, which asks then.
    private func ensureAuthorization() async -> Bool {
        await checkAuthorization()
        if !isAuthorized, UserDefaults.standard.bool(forKey: Disclaimer.acceptedKey) {
            // Check if we can request
            let settings = await center.notificationSettings()
            if settings.authorizationStatus == .notDetermined {
                notifLog.info("Authorization not determined, requesting...")
                return await requestAuthorization()
            }
        }
        return isAuthorized
    }

    // MARK: - Schedule Task Reminder

    func scheduleTaskReminder(taskId: String, title: String, reminderAt: Date) async {
        notifLog.info("scheduleTaskReminder called for task \(taskId) at \(reminderAt)")

        // Don't schedule if reminder is in the past
        guard reminderAt > Date() else {
            notifLog.info("Reminder date is in the past, not scheduling")
            return
        }

        // Check if reminders are enabled
        let remindersEnabled = UserDefaults.standard.bool(forKey: "notifications.reminders")
        notifLog.info("Reminders enabled in settings: \(remindersEnabled)")
        guard remindersEnabled else {
            notifLog.info("Reminders are disabled in settings")
            return
        }

        // A coming reminder that is wanted: the moment to ask
        guard await ensureAuthorization() else {
            notifLog.warning("Notifications not authorized, cannot schedule reminder")
            return
        }

        let content = UNMutableNotificationContent()
        content.title = "Reminder"
        content.body = title
        content.sound = .default
        content.categoryIdentifier = "TASK_REMINDER"
        content.userInfo = ["taskId": taskId]

        let trigger = UNCalendarNotificationTrigger(
            dateMatching: Calendar.current.dateComponents([.year, .month, .day, .hour, .minute], from: reminderAt),
            repeats: false
        )

        let request = UNNotificationRequest(
            identifier: "reminder-\(taskId)",
            content: content,
            trigger: trigger
        )

        do {
            try await add(request)
            notifLog.info("Successfully scheduled reminder for task \(taskId) at \(reminderAt)")
        } catch {
            AppLog.shared.log(.reminderFailed, error: error)
            notifLog.error("Failed to schedule reminder: \(error.localizedDescription)")
        }
    }

    // MARK: - Schedule Due Date Notification

    func scheduleDueDateNotification(taskId: String, title: String, dueDate: Date) async {
        notifLog.info("scheduleDueDateNotification called for task \(taskId) due \(dueDate)")

        // Never asks: a new task is due today by default, which is not a request to be told
        await checkAuthorization()
        guard isAuthorized else {
            notifLog.warning("Notifications not authorized, cannot schedule due date notification")
            return
        }

        // Check if due task notifications are enabled
        let dueTasksEnabled = UserDefaults.standard.bool(forKey: "notifications.dueTasks")
        notifLog.info("Due tasks enabled in settings: \(dueTasksEnabled)")
        guard dueTasksEnabled else {
            notifLog.info("Due task notifications are disabled")
            return
        }

        // Schedule notification for the morning of the due date (9 AM)
        var dateComponents = Calendar.current.dateComponents([.year, .month, .day], from: dueDate)
        dateComponents.hour = 9
        dateComponents.minute = 0

        guard let notificationDate = Calendar.current.date(from: dateComponents),
              notificationDate > Date() else {
            notifLog.info("Due date notification time is in the past, not scheduling")
            return
        }

        let content = UNMutableNotificationContent()
        content.title = "Task Due Today"
        content.body = title
        content.sound = .default
        content.categoryIdentifier = "TASK_DUE"
        content.userInfo = ["taskId": taskId]

        let trigger = UNCalendarNotificationTrigger(
            dateMatching: dateComponents,
            repeats: false
        )

        let request = UNNotificationRequest(
            identifier: "due-\(taskId)",
            content: content,
            trigger: trigger
        )

        do {
            try await add(request)
            notifLog.info("Successfully scheduled due date notification for task \(taskId)")
        } catch {
            AppLog.shared.log(.reminderFailed, error: error)
            notifLog.error("Failed to schedule due date notification: \(error.localizedDescription)")
        }
    }

    /// Add within iOS's limit, making room by dropping what matters less (`AlertBudget`).
    private func add(_ request: UNNotificationRequest) async throws {
        func alert(_ r: UNNotificationRequest) -> AlertBudget.Alert {
            let next = (r.trigger as? UNCalendarNotificationTrigger)?.nextTriggerDate()
            return AlertBudget.Alert(id: r.identifier, fires: next ?? .distantFuture)
        }
        let verdict = AlertBudget.admit(alert(request), to: await center.pendingNotificationRequests().map(alert))
        center.removePendingNotificationRequests(withIdentifiers: verdict.remove)
        if verdict.add { try await center.add(request) }
    }

    // MARK: - Cancel Notifications

    func cancelTaskNotifications(taskId: String) {
        center.removePendingNotificationRequests(withIdentifiers: [
            "reminder-\(taskId)",
            "due-\(taskId)"
        ])
        notifLog.info("Cancelled notifications for task \(taskId)")
    }

    func cancelAllNotifications() {
        center.removeAllPendingNotificationRequests()
        notifLog.info("Cancelled all pending notifications")
    }

    // MARK: - Schedule Daily Summary

    func scheduleDailySummary() async {
        notifLog.info("scheduleDailySummary called")

        let dailySummaryEnabled = UserDefaults.standard.bool(forKey: "notifications.dailySummary")
        notifLog.info("Daily summary enabled: \(dailySummaryEnabled)")
        guard dailySummaryEnabled else {
            // Remove existing daily summary if disabled
            center.removePendingNotificationRequests(withIdentifiers: ["daily-summary"])
            notifLog.info("Daily summary disabled, removed existing")
            return
        }

        guard await ensureAuthorization() else {
            notifLog.warning("Notifications not authorized, cannot schedule daily summary")
            return
        }

        let hour = UserDefaults.standard.integer(forKey: "notifications.dailySummaryTime")

        var dateComponents = DateComponents()
        dateComponents.hour = hour > 0 ? hour : 9
        dateComponents.minute = 0

        let content = UNMutableNotificationContent()
        content.title = "Daily Summary"
        content.body = "Check your tasks for today"
        content.sound = .default
        content.categoryIdentifier = "DAILY_SUMMARY"

        let trigger = UNCalendarNotificationTrigger(
            dateMatching: dateComponents,
            repeats: true
        )

        let request = UNNotificationRequest(
            identifier: "daily-summary",
            content: content,
            trigger: trigger
        )

        do {
            try await add(request)
            notifLog.info("Successfully scheduled daily summary at \(hour):00")
        } catch {
            AppLog.shared.log(.reminderFailed, error: error)
            notifLog.error("Failed to schedule daily summary: \(error.localizedDescription)")
        }
    }

    // MARK: - Update All Task Notifications

    func updateNotificationsForTask(_ task: TaskEntity) async {
        notifLog.info("updateNotificationsForTask called for \(task.id) - \(task.title)")

        // Cancel existing notifications for this task
        cancelTaskNotifications(taskId: task.id)

        // Don't schedule if task is completed or archived
        guard !task.isCompleted && !task.isArchived else {
            notifLog.info("Task is completed or archived, not scheduling notifications")
            return
        }

        // Schedule reminder if set
        if let reminderAt = task.reminderAt {
            notifLog.info("Task has reminder at \(reminderAt)")
            await scheduleTaskReminder(taskId: task.id, title: task.title, reminderAt: reminderAt)
        } else {
            notifLog.info("Task has no reminder set")
        }

        // Schedule due date notification if set
        if let dueDate = task.dueDate {
            notifLog.info("Task has due date \(dueDate)")
            await scheduleDueDateNotification(taskId: task.id, title: task.title, dueDate: dueDate)
        } else {
            notifLog.info("Task has no due date set")
        }
    }

    // MARK: - Sync All Notifications

    func syncAllNotifications(tasks: [TaskEntity]) async {
        notifLog.info("syncAllNotifications called for \(tasks.count) tasks")

        // Cancel all existing task notifications
        let pending = await center.pendingNotificationRequests()
        let taskNotificationIds = pending
            .filter { $0.identifier.hasPrefix("reminder-") || $0.identifier.hasPrefix("due-") }
            .map { $0.identifier }

        center.removePendingNotificationRequests(withIdentifiers: taskNotificationIds)
        notifLog.info("Cancelled \(taskNotificationIds.count) existing task notifications")

        // Re-schedule notifications for all active tasks
        var scheduled = 0
        for task in tasks where !task.isCompleted && !task.isArchived {
            await updateNotificationsForTask(task)
            scheduled += 1
        }

        // Schedule daily summary if enabled
        await scheduleDailySummary()

        notifLog.info("Synced notifications for \(scheduled) active tasks")
    }

    // MARK: - Get Pending Notifications Count

    func getPendingNotificationsCount() async -> Int {
        let pending = await center.pendingNotificationRequests()
        notifLog.info("Pending notifications count: \(pending.count)")
        return pending.count
    }

    // MARK: - Debug: List all pending notifications

    func debugListPendingNotifications() async {
        let pending = await center.pendingNotificationRequests()
        notifLog.info("=== Pending Notifications (\(pending.count)) ===")
        for request in pending {
            notifLog.info("  - \(request.identifier): \(request.content.title) - \(request.content.body)")
        }
    }
}

// MARK: - Notification Categories Setup

extension NotificationManager {
    func setupNotificationCategories() {
        let completeAction = UNNotificationAction(
            identifier: "COMPLETE_TASK",
            title: "Complete",
            options: [.foreground]
        )

        let snoozeAction = UNNotificationAction(
            identifier: "SNOOZE_TASK",
            title: "Snooze 1 hour",
            options: []
        )

        let reminderCategory = UNNotificationCategory(
            identifier: "TASK_REMINDER",
            actions: [completeAction, snoozeAction],
            intentIdentifiers: [],
            options: []
        )

        let dueCategory = UNNotificationCategory(
            identifier: "TASK_DUE",
            actions: [completeAction],
            intentIdentifiers: [],
            options: []
        )

        let summaryCategory = UNNotificationCategory(
            identifier: "DAILY_SUMMARY",
            actions: [],
            intentIdentifiers: [],
            options: []
        )

        center.setNotificationCategories([reminderCategory, dueCategory, summaryCategory])
    }
}

// MARK: - Synced reminders (device library)

extension NotificationManager: ReminderScheduling {
    func reschedule(_ task: TaskEntity) async { await updateNotificationsForTask(task) }
    func cancel(taskId: String) { cancelTaskNotifications(taskId: taskId) }
}
