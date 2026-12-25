import SwiftUI
import SwiftData
import UIKit
import TallyxCore

/// Device library only (D_DESIGN 4.7): starts the library's sync when it opens, brings the LAN host up when the
/// app is active, and lets an in-flight cycle finish before the host stops in the background. In server mode
/// `session.runtime` is nil and this does nothing.
struct DeviceSyncLifecycle: ViewModifier {
    @EnvironmentObject var session: LibrarySession
    @EnvironmentObject var notificationManager: NotificationManager
    @Environment(\.scenePhase) private var scenePhase

    func body(content: Content) -> some View {
        content
            .task(id: session.runtime?.libraryId) {
                guard let rt = session.runtime else { return }
                rt.deviceName = UIDevice.current.userInterfaceIdiom == .pad ? "iPad" : "iPhone"
                await rt.start()
                #if DEBUG
                SimHarness.startIfRequested(session: session)
                #endif
                await reconcileNotifications()
                if session.registry.pendingJoin != nil { Task { try? await session.resumeJoin() } }
            }
            .onChange(of: scenePhase) { _, phase in
                guard let rt = session.runtime else { return }
                switch phase {
                case .active:
                    Task {
                        await rt.becameActive()
                        await reconcileNotifications()
                    }
                case .background:
                    var task = UIBackgroundTaskIdentifier.invalid
                    task = UIApplication.shared.beginBackgroundTask(withName: "devsync-finish-cycle") {
                        UIApplication.shared.endBackgroundTask(task)
                    }
                    Task {
                        await rt.enteredBackground()
                        UIApplication.shared.endBackgroundTask(task)
                    }
                default:
                    break
                }
            }
    }

    /// The reconciliation pass: notifications are rebuilt from the library on launch and on foreground.
    @MainActor private func reconcileNotifications() async {
        let tasks = (try? session.container.mainContext.fetch(FetchDescriptor<TaskEntity>())) ?? []
        await notificationManager.syncAllNotifications(tasks: tasks)
    }
}

extension View {
    func deviceSyncLifecycle() -> some View { modifier(DeviceSyncLifecycle()) }
}
