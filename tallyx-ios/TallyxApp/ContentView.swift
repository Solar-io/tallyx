import SwiftUI
import SwiftData
import TallyxCore

struct ContentView: View {
    @EnvironmentObject var session: LibrarySession

    /// Reactive accent source: mirrors the swatch picker's AppStorage key so this
    /// view re-renders (and re-propagates `.tint` / `\.inkAccent`) the instant the
    /// user changes the accent. Replaces the non-observable static `InkColor.accent`.
    @AppStorage("appearance.accentColor") private var accentHex = InkColor.accentGoldHex

    var body: some View {
        let accent = Color(hex: accentHex.isEmpty ? InkColor.accentGoldHex : accentHex)
        return Group {
            switch session.mode {
            case .server:
                ServerRootView()
            case .device:
                // A device library needs no account: straight into the app. AuthManager,
                // SupabaseClient and APIClient are never constructed on this path.
                MainTabView()
            }
        }
        .modifier(FirstRunDisclaimer())
        .tint(accent)
        .environment(\.inkAccent, accent)
        .background(InkColor.canvas.ignoresSafeArea())
    }
}

/// Server mode: the sign-in gate and the push/pull sync driver, unchanged from before
/// the modes existed. `AuthManager` is first touched here, so device mode never builds it.
struct ServerRootView: View {
    @StateObject private var authManager = AuthManager.shared
    @EnvironmentObject private var library: LibrarySession
    /// The account the store on this iPhone has been checked against.
    @State private var checked: String?

    var body: some View {
        Group {
            if authManager.isLoading {
                SplashView()
            } else if authManager.isAuthenticated {
                // nothing is shown, read or sent until the store is known to be this account's
                if let user = authManager.user?.id, user == checked {
                    MainTabView()
                        .modifier(ServerSyncDriver())
                } else {
                    SplashView()
                        .task(id: authManager.user?.id) { await check(authManager.user?.id) }
                }
            } else {
                LoginView()
            }
        }
        .environmentObject(authManager)
        .onAppear { library.registry.claimServerStore(restoredUserId: authManager.restoredUserId) }
        .onChange(of: authManager.isAuthenticated) { _, signedIn in
            if !signedIn { checked = nil }
        }
        .onOpenURL { url in
            Task {
                try? await authManager.handleCallbackURL(url)
            }
        }
    }

    private func check(_ user: String?) async {
        guard let user else { return }
        guard await library.attempt("open your tasks", {
            library.registry.claimServerStore(restoredUserId: authManager.restoredUserId)
            // the reminders waiting on this iPhone were the other store's
            if try library.adoptServerAccount(user) {
                NotificationManager.shared.cancelAllNotifications()
                let tasks = try library.container.mainContext.fetch(FetchDescriptor<TaskEntity>())
                await NotificationManager.shared.syncAllNotifications(tasks: tasks)
            }
        }) else { return }
        checked = user
    }
}

/// The server-mode sync loop that used to live in `MainTabView`, moved verbatim.
struct ServerSyncDriver: ViewModifier {
    @EnvironmentObject var authManager: AuthManager
    @EnvironmentObject var syncManager: SyncManager
    @Environment(\.scenePhase) private var scenePhase

    func body(content: Content) -> some View {
        content
        .task {
            print("[MainTabView] .task started")

            // Wait for auth state to be ready before attempting sync
            print("[MainTabView] Waiting for auth state...")
            var waitCount = 0
            while authManager.isLoading {
                try? await Task.sleep(nanoseconds: 100_000_000) // 100ms
                waitCount += 1
                if waitCount % 10 == 0 {
                    print("[MainTabView] Still waiting for auth... (\(waitCount * 100)ms)")
                }
            }
            print("[MainTabView] Auth state ready after \(waitCount * 100)ms")

            // DEBUG: Auth state
            print("[MainTabView] Auth state:")
            print("  isAuthenticated: \(authManager.isAuthenticated)")
            print("  isLoading: \(authManager.isLoading)")
            print("  session: \(authManager.session != nil ? "present" : "nil")")
            if let session = authManager.session {
                print("  token prefix: \(session.accessToken.prefix(20))...")
                print("  expiresAt: \(session.expiresAt)")
            }

            // Only sync if authenticated
            guard authManager.isAuthenticated else {
                print("[MainTabView] NOT authenticated - skipping sync")
                return
            }

            print("[MainTabView] Authenticated - calling performFullSync")
            // Perform initial sync
            await syncManager.performFullSync()
            print("[MainTabView] performFullSync returned")

            // Periodic sync loop - runs every 30 seconds while task is active
            print("[MainTabView] Starting periodic sync loop (30s interval)")
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(30))
                guard !Task.isCancelled else { break }

                if authManager.isAuthenticated && scenePhase == .active {
                    print("[MainTabView] Periodic sync triggered")
                    await syncManager.performFullSync()
                } else {
                    print("[MainTabView] Skipping periodic sync - auth:\(authManager.isAuthenticated) scene:\(scenePhase)")
                }
            }
            print("[MainTabView] Periodic sync loop ended")
        }
        .onChange(of: scenePhase) { oldPhase, newPhase in
            if newPhase == .active && authManager.isAuthenticated {
                print("[MainTabView] App became active - syncing")
                Task {
                    await syncManager.performFullSync()
                }
            }
        }
    }
}
