import SwiftUI
import TallyxCore

struct DeveloperSettingsView: View {
    @EnvironmentObject var authManager: AuthManager
    @EnvironmentObject var syncManager: SyncManager
    @Environment(\.inkAccent) private var accent
    @State private var selectedEnvironment: Configuration.Environment = Configuration.Environment.current
    @State private var showingRestartAlert = false

    var body: some View {
        List {
            // Environment Section
            Section {
                Picker("Server", selection: $selectedEnvironment) {
                    ForEach(Configuration.Environment.allCases, id: \.self) { env in
                        HStack {
                            Circle()
                                .fill(env == .production ? InkColor.groupToday : InkColor.flagActive)
                                .frame(width: 8, height: 8)
                            Text(env.displayName)
                        }
                        .tag(env)
                    }
                }
                .tint(accent)
                .onChange(of: selectedEnvironment) { _, newValue in
                    if newValue != Configuration.Environment.current {
                        showingRestartAlert = true
                    }
                }
            } header: {
                Text("Environment").inkGroupHeader()
            } footer: {
                VStack(alignment: .leading, spacing: 4) {
                    Text("Current: \(Configuration.Environment.current.displayName)")
                        .font(InkFont.meta())
                    Text("API: \(Configuration.apiBaseURL.absoluteString)")
                        .font(InkFont.mono(11))
                }
                .foregroundStyle(InkColor.textMuted)
            }
            .listRowBackground(InkColor.cardSurface)

            // Server Info Section
            Section {
                HStack {
                    devLabel("Production", icon: "server.rack")
                    Spacer()
                    Text(Self.hostLabel(Configuration.productionServerURL))
                        .inkMono(size: 11, color: InkColor.textMuted)
                }

                HStack {
                    devLabel("Development", icon: "wrench.and.screwdriver")
                    Spacer()
                    Text(Self.hostLabel(Configuration.developmentServerURL))
                        .inkMono(size: 11, color: InkColor.textMuted)
                }
            } header: {
                Text("Server Details").inkGroupHeader()
            }
            .listRowBackground(InkColor.cardSurface)

            // Debug Info
            Section {
                HStack {
                    devLabel("Build", icon: "hammer")
                    Spacer()
                    #if DEBUG
                    Text("Debug")
                        .inkMono(size: 12, color: InkColor.flagActive)
                    #else
                    Text("Release")
                        .inkMono(size: 12, color: InkColor.groupToday)
                    #endif
                }

                HStack {
                    devLabel("Default Environment", icon: "gearshape.2")
                    Spacer()
                    Text(Configuration.Environment.defaultEnvironment.displayName)
                        .inkMono(size: 12, color: InkColor.textMuted)
                }
            } header: {
                Text("Debug Info").inkGroupHeader()
            }
            .listRowBackground(InkColor.cardSurface)
        }
        .scrollContentBackground(.hidden)
        .background(InkColor.canvas.ignoresSafeArea())
        .navigationTitle("Developer")
        .navigationBarTitleDisplayMode(.inline)
        .alert("Restart Required", isPresented: $showingRestartAlert) {
            Button("Cancel", role: .cancel) {
                selectedEnvironment = Configuration.Environment.current
            }
            Button("Switch & Sign Out") {
                Configuration.Environment.current = selectedEnvironment
                Task {
                    try? await authManager.signOut()
                }
            }
        } message: {
            Text("Switching servers requires signing out. You'll need to sign in again with the \(selectedEnvironment.displayName) server.")
        }
    }

    /// "host:port" of a configured server URL, for display.
    private static func hostLabel(_ url: URL) -> String {
        guard let host = url.host else { return url.absoluteString }
        if let port = url.port { return "\(host):\(port)" }
        return host
    }

    private func devLabel(_ title: String, icon: String) -> some View {
        Label {
            Text(title)
                .font(InkFont.body(15))
                .foregroundStyle(InkColor.textPrimary)
        } icon: {
            Image(systemName: icon)
                .foregroundStyle(InkColor.textSecondary)
        }
    }
}

#Preview {
    NavigationStack {
        DeveloperSettingsView()
    }
    .environmentObject(AuthManager.shared)
    .environmentObject(SyncManager.shared)
}
