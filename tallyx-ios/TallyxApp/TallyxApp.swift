import SwiftUI
import SwiftData
import TallyxCore

// The live library (mode, store, writer) - file-level to ensure a single instance across
// App struct recreations. Internal (not private) so App Intents, which run in-process,
// write through the same writer the UI uses.
//
// First launch with no recorded mode: a signed-in or populated install stays in server
// mode on its existing store; a fresh install opens a device library. See LibraryRegistry.
@MainActor
let librarySession = LibrarySession(
    registry: launchRegistry(),
    server: ServerHooks(
        push: { await SyncManager.shared.pushPendingChanges() },
        fullSync: { await SyncManager.shared.performFullSync() }
    ),
    // A device library keeps local notifications in step with synced reminders; server mode never asks.
    reminders: { NotificationManager.shared },
    onActivate: { mode, context in
        // Device mode never syncs; server mode points the sync layer at the server store.
        SyncManager.shared.isEnabled = mode.isServer
        if mode.isServer {
            SyncManager.shared.setModelContext(context)
        }
    }
)

@MainActor
private func launchRegistry() -> LibraryRegistry {
    let registry = LibraryRegistry(defaultRelayURL: SharedRelay.resolve(configuredRelayURL()))
    #if DEBUG
    SimHarness.damageStoreIfRequested(registry)
    #endif
    return registry
}

/// Info.plist `TallyxRelayURL`; a DEBUG build also takes the launch argument `-TallyxRelayURL` (simulator tests
/// point it at a relay on this machine).
private func configuredRelayURL() -> String? {
    #if DEBUG
    if let v = UserDefaults.standard.string(forKey: "TallyxRelayURL") { return v }
    #endif
    return Bundle.main.object(forInfoDictionaryKey: "TallyxRelayURL") as? String
}

@main
struct TallyxApp: App {
    @StateObject private var session = librarySession
    @StateObject private var syncManager = SyncManager.shared
    @StateObject private var notificationManager = NotificationManager.shared

    // Appearance settings
    @AppStorage("appearance.theme") private var selectedTheme = "system"

    init() {
        // Apply the Ink UIKit appearance proxies (nav/tab bars, refresh, tint).
        InkAppearance.configure()
        AppLog.shared.log(.appStarted)
        // A tap on a reminder that starts the app is delivered only to a delegate set this early.
        _ = NotificationManager.shared
    }

    private var colorScheme: ColorScheme? {
        switch selectedTheme {
        case "light": return .light
        case "dark": return .dark
        default: return nil
        }
    }

    var body: some Scene {
        WindowGroup {
            Group {
                // Nothing else may run over a store that did not open: no lists, no reminders, no sync.
                if session.openFailed {
                    RecoveryScreen()
                } else {
                    ContentView()
                        .deviceSyncLifecycle()
                        .backupWatch()
                }
            }
                // A problem report written offline goes out at the next launch.
                .task {
                    if let settings = ReportSettings.current() { await ProblemReporter(settings: settings).flush() }
                }
                .environmentObject(session)
                .environmentObject(syncManager)
                .environmentObject(notificationManager)
                .environment(\.libraryWriter, session.writer)
                .preferredColorScheme(colorScheme)
                .onAppear {
                    // Setup notification categories
                    notificationManager.setupNotificationCategories()
                }
                // Switching modes swaps the container and rebuilds every @Query.
                .modelContainer(session.container)
                .id(session.mode)
                // Outside `.id`, so it outlives the rebuild that a change of library causes.
                .alert(session.notice ?? "", isPresented: Binding(get: { session.notice != nil }, set: { if !$0 { session.notice = nil } })) {
                    Button("OK", role: .cancel) {}
                }
        }
    }
}
