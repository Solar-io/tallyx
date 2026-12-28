import SwiftUI
import TallyxCore

struct SettingsView: View {
    @EnvironmentObject var session: LibrarySession
    @Environment(\.inkAccent) private var accent
    /// The pushed screens by route. Empty except in a DEBUG launch with `-TallyxSimOpen sync`.
    @State private var path: [String] = SettingsView.launchPath

    /// Route for "Sync and devices" in the device library's "Where your tasks live" section.
    private static let syncRoute = "sync"

    private static var launchPath: [String] {
        #if DEBUG
        return SimHarness.launchOpen == "sync" ? [syncRoute] : []
        #else
        return []
        #endif
    }

    /// Off for a new install: there is no server to run. See `LibraryRegistry.offersServerSignIn`.
    @State private var offersServerSignIn = false

    var body: some View {
        NavigationStack(path: $path) {
            List {
                if session.mode.isServer {
                    ServerAccountSection()
                }

                whereYourTasksLive

                // App Section
                Section {
                    NavigationLink {
                        NotificationsSettingsView()
                    } label: {
                        settingsLabel("Notifications", icon: "bell")
                    }

                    NavigationLink {
                        AppearanceSettingsView()
                    } label: {
                        settingsLabel("Appearance", icon: "paintbrush")
                    }
                } header: {
                    Text("App").inkGroupHeader()
                }
                .listRowBackground(InkColor.cardSurface)

                if session.mode.isServer {
                    // Data Section
                    Section {
                        NavigationLink {
                            SyncSettingsView()
                        } label: {
                            settingsLabel("Sync", icon: "arrow.triangle.2.circlepath")
                        }
                    } header: {
                        Text("Data").inkGroupHeader()
                    }
                    .listRowBackground(InkColor.cardSurface)

                    // Developer Section
                    Section {
                        NavigationLink {
                            DeveloperSettingsView()
                        } label: {
                            HStack {
                                settingsLabel("Server", icon: "server.rack")
                                Spacer()
                                EnvironmentBadge(accent: accent)
                            }
                        }
                    } header: {
                        Text("Developer").inkGroupHeader()
                    }
                    .listRowBackground(InkColor.cardSurface)

                }

                if !session.mode.isServer {
                    Section {
                        NavigationLink {
                            YourDataView()
                        } label: {
                            settingsLabel("Back up and export", icon: "externaldrive")
                        }
                        .accessibilityIdentifier("settings.data")
                    } header: {
                        Text("Your data").inkGroupHeader()
                    }
                    .listRowBackground(InkColor.cardSurface)
                }

                Section {
                    NavigationLink {
                        ErrorLogView()
                    } label: {
                        settingsLabel("Error log", icon: "list.bullet.rectangle")
                    }
                    .accessibilityIdentifier("settings.log")

                    NavigationLink {
                        StartCleanView()
                    } label: {
                        settingsLabel("Start clean", icon: "arrow.counterclockwise")
                    }
                    .accessibilityIdentifier("settings.startClean")
                } header: {
                    Text("If something is wrong").inkGroupHeader()
                }
                .listRowBackground(InkColor.cardSurface)

                // About Section
                Section {
                    HStack {
                        Text("Version")
                            .font(InkFont.body(15))
                            .foregroundStyle(InkColor.textPrimary)
                        Spacer()
                        Text(appVersionString)
                            .inkMono(size: 12, color: InkColor.textMuted)
                    }

                    NavigationLink {
                        DisclaimerView()
                    } label: {
                        settingsLabel("Disclaimer", icon: "doc.text")
                    }

                    NavigationLink {
                        ReportProblemView()
                    } label: {
                        settingsLabel("Report a problem", icon: "exclamationmark.bubble")
                    }
                    .accessibilityIdentifier("settings.report")

                    NavigationLink {
                        ThirdPartyLicencesView()
                    } label: {
                        settingsLabel("Third-party licences", icon: "doc.plaintext")
                    }
                    .accessibilityIdentifier("settings.licences")

                    Link(destination: Configuration.websiteURL) {
                        settingsLabel("Website", icon: "globe")
                    }

                    Link(destination: Configuration.privacyPolicyURL) {
                        settingsLabel("Privacy Policy", icon: "hand.raised")
                    }
                } header: {
                    Text("About").inkGroupHeader()
                }
                .listRowBackground(InkColor.cardSurface)

                if session.mode.isServer {
                    ServerSignOutSection()
                }
            }
            .scrollContentBackground(.hidden)
            .background(InkColor.canvas.ignoresSafeArea())
            .navigationTitle("Settings")
            .onAppear { offersServerSignIn = session.registry.offersServerSignIn(buildSwitch: Configuration.serverSignIn) }
            .navigationDestination(for: String.self) { route in
                if route == SettingsView.syncRoute, let runtime = session.runtime {
                    DeviceSyncSettingsView(runtime: runtime, session: session)
                }
            }
        }
    }

    // MARK: - Where your tasks live

    private var whereYourTasksLive: some View {
        Section {
            HStack {
                settingsLabel(session.mode.isServer ? "Tallyx server" : "This device", icon: session.mode.isServer ? "server.rack" : "iphone")
                Spacer()
                if let name = session.registry.libraryName(for: session.mode) {
                    Text(name)
                        .inkMono(size: 12, color: InkColor.textMuted)
                }
            }

            if session.mode.isServer {
                if !session.registry.deviceLibraries.isEmpty {
                    Button("Use this device only") { try? session.switchToDevice() }
                        .foregroundStyle(accent)
                }
            } else {
                if session.runtime != nil {
                    NavigationLink(value: SettingsView.syncRoute) {
                        settingsLabel("Sync and devices", icon: "arrow.triangle.2.circlepath")
                    }
                    .accessibilityIdentifier("settings.syncAndDevices")
                }
                if offersServerSignIn {
                    Button("Sign in to a Tallyx server") { try? session.switchTo(.server) }
                        .foregroundStyle(accent)
                }
            }
        } header: {
            Text("Where your tasks live").inkGroupHeader()
        }
        .listRowBackground(InkColor.cardSurface)
    }

    /// The real installed app version, read from the bundle's Info.plist as
    /// `"<CFBundleShortVersionString> (<CFBundleVersion>)"` (e.g. `1.0.0 (2)`).
    /// Replaces the former hardcoded string so the About row reflects the
    /// actual build during release verification.
    private var appVersionString: String {
        let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String
        let build = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String
        return Self.formatVersion(version: version, build: build)
    }

    /// Pure formatter for the version string — kept free of `Bundle` access so
    /// it is unit-testable. Trims blanks, never force-unwraps, and falls back to
    /// `"—"` when the marketing version is missing. When the build is absent the
    /// bare version is returned without empty parentheses.
    static func formatVersion(version: String?, build: String?) -> String {
        func cleaned(_ value: String?) -> String? {
            guard let trimmed = value?.trimmingCharacters(in: .whitespacesAndNewlines),
                  !trimmed.isEmpty else { return nil }
            return trimmed
        }
        let versionText = cleaned(version) ?? "—"
        if let buildText = cleaned(build) {
            return "\(versionText) (\(buildText))"
        }
        return versionText
    }

    /// An Ink-styled settings row label: SF icon tinted secondary + Hanken title.
    private func settingsLabel(_ title: String, icon: String) -> some View {
        HStack(spacing: 12) {
            Image(systemName: icon)
                .foregroundStyle(InkColor.textSecondary)
                .frame(width: 24)
            Text(title)
                .font(InkFont.body(15))
                .foregroundStyle(InkColor.textPrimary)
        }
    }
}

// MARK: - Environment Badge

/// Server-environment pill rendered with Ink tokens (mono caps). The non-prod
/// (dev) tag follows the reactive app accent so it updates live with the swatch;
/// prod stays the fixed green token.
private struct EnvironmentBadge: View {
    /// Reactive accent passed from the parent's `\.inkAccent` environment.
    let accent: Color

    var body: some View {
        let isProd = Configuration.Environment.current == .production
        let color = isProd ? InkColor.groupToday : accent
        return Text(Configuration.Environment.current.shortName)
            .inkMono(size: 11, weight: .medium, color: color)
            .textCase(.uppercase)
            .padding(.horizontal, 8)
            .padding(.vertical, 2)
            .background(color.opacity(0.15))
            .clipShape(Capsule())
    }
}

// MARK: - Server-only sections (AuthManager is only touched in server mode)

private struct ServerAccountSection: View {
    @EnvironmentObject var authManager: AuthManager
    @Environment(\.inkAccent) private var accent

    var body: some View {
        Section {
            if let user = authManager.user {
                HStack(spacing: 12) {
                    Image(systemName: "person.circle.fill")
                        .font(.largeTitle)
                        .foregroundStyle(accent)

                    VStack(alignment: .leading, spacing: 2) {
                        Text(user.name ?? "User")
                            .font(InkFont.bodyMedium(16))
                            .foregroundStyle(InkColor.textPrimary)
                        Text(user.email)
                            .font(InkFont.meta())
                            .foregroundStyle(InkColor.textSecondary)
                    }
                }
                .padding(.vertical, 4)
            }
        } header: {
            Text("Account").inkGroupHeader()
        }
        .listRowBackground(InkColor.cardSurface)
    }
}

private struct ServerSignOutSection: View {
    @EnvironmentObject var authManager: AuthManager
    @State private var showingLogoutAlert = false

    var body: some View {
        Section {
            Button(role: .destructive) {
                showingLogoutAlert = true
            } label: {
                HStack {
                    Spacer()
                    Text("Sign Out")
                        .font(InkFont.label())
                        .foregroundStyle(InkColor.priorityHigh)
                    Spacer()
                }
            }
        }
        .listRowBackground(InkColor.cardSurface)
        .alert("Sign Out", isPresented: $showingLogoutAlert) {
        Button("Cancel", role: .cancel) {}
        Button("Sign Out", role: .destructive) {
            Task {
                try? await authManager.signOut()
            }
        }
        } message: {
        Text("Are you sure you want to sign out?")
        }
    }
}



#Preview {
    SettingsView()
        .environmentObject(AuthManager.shared)
        .environmentObject(SyncManager.shared)
}
