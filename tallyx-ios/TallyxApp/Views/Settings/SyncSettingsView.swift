import SwiftUI
import SwiftData
import TallyxCore

struct SyncSettingsView: View {
    @EnvironmentObject var syncManager: SyncManager
    @Environment(\.libraryWriter) private var writer
    @Environment(\.inkAccent) private var accent

    @Query private var tasks: [TaskEntity]
    @Query private var categories: [CategoryEntity]
    @Query private var tags: [TagEntity]

    @State private var showingClearDataAlert = false
    @State private var isSyncing = false

    var body: some View {
        List {
            // Sync Status Section
            Section {
                HStack {
                    Label {
                        Text("Status")
                            .font(InkFont.body(15))
                            .foregroundStyle(InkColor.textPrimary)
                    } icon: {
                        Image(systemName: syncManager.isSyncing ? "arrow.triangle.2.circlepath" : "checkmark.circle")
                            .foregroundStyle(syncManager.isSyncing ? InkColor.flagActive : InkColor.groupToday)
                    }

                    Spacer()

                    if syncManager.isSyncing {
                        ProgressView()
                            .tint(accent)
                            .scaleEffect(0.8)
                    } else {
                        Text("Synced")
                            .inkMeta(color: InkColor.textSecondary)
                    }
                }

                if let lastSync = syncManager.lastSyncedAt {
                    HStack {
                        syncLabel("Last Sync", icon: "clock")
                        Spacer()
                        Text(lastSync, style: .relative)
                            .inkMono(size: 12, color: InkColor.textMuted)
                    }
                }

                if let error = syncManager.syncError {
                    VStack(alignment: .leading, spacing: 4) {
                        Label {
                            Text("Error").font(InkFont.body(15))
                        } icon: {
                            Image(systemName: "exclamationmark.triangle")
                        }
                        .foregroundStyle(InkColor.priorityHigh)
                        Text(error.localizedDescription)
                            .font(InkFont.meta())
                            .foregroundStyle(InkColor.priorityHigh)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }

                Button {
                    Task {
                        await syncManager.performFullSync()
                    }
                } label: {
                    syncActionLabel("Sync Now", icon: "arrow.triangle.2.circlepath")
                }
                .disabled(syncManager.isSyncing)

                Button {
                    Task {
                        await syncManager.pushPendingChanges()
                    }
                } label: {
                    syncActionLabel("Push Pending Only", icon: "arrow.up.circle")
                }
                .disabled(syncManager.isSyncing)
            } header: {
                Text("Sync Status").inkGroupHeader()
            }
            .listRowBackground(InkColor.cardSurface)

            // Local Data Section
            Section {
                HStack {
                    syncLabel("Tasks", icon: "checklist")
                    Spacer()
                    Text("\(tasks.count)").inkMono(size: 12, color: InkColor.textMuted)
                }

                HStack {
                    syncLabel("Lists", icon: "folder")
                    Spacer()
                    Text("\(categories.count)").inkMono(size: 12, color: InkColor.textMuted)
                }

                HStack {
                    syncLabel("Tags", icon: "tag")
                    Spacer()
                    Text("\(tags.count)").inkMono(size: 12, color: InkColor.textMuted)
                }

                // Pending changes
                let pendingCreateTasks = tasks.filter { $0.syncStatus == .pendingCreate }
                let pendingUpdateTasks = tasks.filter { $0.syncStatus == .pendingUpdate }
                let pendingDeleteTasks = tasks.filter { $0.syncStatus == .pendingDelete }
                let pendingCategories = categories.filter { $0.syncStatus != .synced }
                let pendingTags = tags.filter { $0.syncStatus != .synced }
                let totalPending = pendingCreateTasks.count + pendingUpdateTasks.count + pendingDeleteTasks.count + pendingCategories.count + pendingTags.count

                if totalPending > 0 {
                    VStack(alignment: .leading, spacing: 4) {
                        HStack {
                            Label {
                                Text("Pending Changes").font(InkFont.body(15))
                            } icon: {
                                Image(systemName: "arrow.up.circle")
                            }
                            .foregroundStyle(InkColor.flagActive)
                            Spacer()
                            Text("\(totalPending)")
                                .inkMono(size: 12, weight: .medium, color: InkColor.flagActive)
                        }

                        if pendingCreateTasks.count > 0 {
                            pendingDetail("\(pendingCreateTasks.count) tasks to create")
                        }
                        if pendingUpdateTasks.count > 0 {
                            pendingDetail("\(pendingUpdateTasks.count) tasks to update")
                        }
                        if pendingDeleteTasks.count > 0 {
                            pendingDetail("\(pendingDeleteTasks.count) tasks to delete")
                        }
                        if pendingCategories.count > 0 {
                            pendingDetail("\(pendingCategories.count) categories pending")
                        }
                        if pendingTags.count > 0 {
                            pendingDetail("\(pendingTags.count) tags pending")
                        }
                    }
                }
            } header: {
                Text("Local Data").inkGroupHeader()
            }
            .listRowBackground(InkColor.cardSurface)

            // Debug Info
            Section {
                HStack {
                    syncLabel("API URL", icon: "link")
                    Spacer()
                    Text(Configuration.apiBaseURL.absoluteString)
                        .inkMono(size: 11, color: InkColor.textMuted)
                        .lineLimit(1)
                }

                HStack {
                    syncLabel("Environment", icon: "server.rack")
                    Spacer()
                    Text(Configuration.Environment.current.displayName)
                        .inkMono(size: 12, color: Configuration.Environment.current == .production ? InkColor.groupToday : InkColor.flagActive)
                }
            } header: {
                Text("Debug").inkGroupHeader()
            }
            .listRowBackground(InkColor.cardSurface)

            // Danger Zone
            Section {
                Button(role: .destructive) {
                    showingClearDataAlert = true
                } label: {
                    Label {
                        Text("Clear Local Data").font(InkFont.body(15))
                    } icon: {
                        Image(systemName: "trash")
                    }
                    .foregroundStyle(InkColor.priorityHigh)
                }
            } footer: {
                Text("This will delete all local data and re-download from the server on next sync. Your data on the server will not be affected.")
                    .font(InkFont.meta())
                    .foregroundStyle(InkColor.textMuted)
            }
            .listRowBackground(InkColor.cardSurface)
        }
        .scrollContentBackground(.hidden)
        .background(InkColor.canvas.ignoresSafeArea())
        .navigationTitle("Sync")
        .navigationBarTitleDisplayMode(.inline)
        .alert("Clear Local Data", isPresented: $showingClearDataAlert) {
            Button("Cancel", role: .cancel) {}
            Button("Clear", role: .destructive) {
                clearLocalData()
            }
        } message: {
            Text("Are you sure you want to clear all local data? This will delete \(tasks.count) tasks, \(categories.count) lists, and \(tags.count) tags from this device. Data will be re-downloaded on next sync.")
        }
    }

    // MARK: - Ink Row Builders

    private func syncLabel(_ title: String, icon: String) -> some View {
        Label {
            Text(title)
                .font(InkFont.body(15))
                .foregroundStyle(InkColor.textPrimary)
        } icon: {
            Image(systemName: icon)
                .foregroundStyle(InkColor.textSecondary)
        }
    }

    private func syncActionLabel(_ title: String, icon: String) -> some View {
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

    private func pendingDetail(_ text: String) -> some View {
        Text("  • \(text)")
            .font(InkFont.meta())
            .foregroundStyle(InkColor.textSecondary)
    }

    private func clearLocalData() {
        // Delete all local entities, then trigger a fresh sync (server mode).
        Task { try? await writer.wipeLocal() }
    }
}

#Preview {
    NavigationStack {
        SyncSettingsView()
    }
    .modelContainer(for: [TaskEntity.self, CategoryEntity.self, TagEntity.self], inMemory: true)
    .environmentObject(SyncManager.shared)
}
