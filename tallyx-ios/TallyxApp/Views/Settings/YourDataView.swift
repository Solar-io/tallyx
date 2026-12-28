import SwiftUI
import SwiftData
import UniformTypeIdentifiers
import TallyxCore

/// Settings > Back up and export (device library only): the backup file, restoring one, and the CSV.
struct YourDataView: View {
    @EnvironmentObject var session: LibrarySession
    @EnvironmentObject var notificationManager: NotificationManager
    @Environment(\.inkAccent) private var accent
    @State private var backup: URL?
    @State private var csv: URL?
    @State private var choosing = false
    @State private var restoring = false
    @State private var message: String?
    @ObservedObject private var keeper = BackupKeeper.shared

    var body: some View {
        List {
            Section {
                if let backup {
                    ShareLink("Save a backup file", item: backup).foregroundStyle(accent).accessibilityIdentifier("data.backup")
                }
                Button("Restore from a backup") { choosing = true }
                    .foregroundStyle(accent).disabled(restoring).accessibilityIdentifier("data.restore")
                Button("Back up now") {
                    Task {
                        await keeper.backUp(session)
                        message = keeper.failure
                    }
                }
                    .foregroundStyle(accent).accessibilityIdentifier("data.backupNow")
                if let library = session.runtime?.libraryId, keeper.hasCopy(preferring: library) {
                    Button("Restore from the copy on this iPhone") { Task { await restoreOwnCopy() } }
                        .foregroundStyle(accent).disabled(restoring).accessibilityIdentifier("data.restoreOwn")
                }
                if keeper.allCopies().count > 1 {
                    NavigationLink("Older copies on this iPhone") {
                        BackupCopiesView { copy in Task { await restore { try Data(contentsOf: copy.url) } } }
                    }
                    .disabled(restoring).accessibilityIdentifier("data.copies")
                }
            } header: { Text("Backup").inkGroupHeader() } footer: {
                footer("Tallyx keeps a copy of your tasks inside the app by itself\(keeper.lastOkAt.map { ", last confirmed \($0.formatted(date: .abbreviated, time: .shortened))" } ?? ""). Deleting the app deletes it, so save a file now and then, to Files or another safe place. Restoring adds what is missing and deletes nothing. Backup files are not encrypted.")
            }
            .listRowBackground(InkColor.cardSurface)

            Section {
                if let csv {
                    ShareLink("Export CSV", item: csv).foregroundStyle(accent).accessibilityIdentifier("data.csv")
                }
            } header: { Text("For other apps").inkGroupHeader() } footer: {
                footer("One row per task, for a spreadsheet or another task app.")
            }
            .listRowBackground(InkColor.cardSurface)

            if let message {
                Section {
                    Text(message).font(InkFont.body(14)).foregroundStyle(InkColor.textPrimary).accessibilityIdentifier("data.message")
                }
                .listRowBackground(InkColor.cardSurface)
            }
        }
        .scrollContentBackground(.hidden)
        .background(InkColor.canvas.ignoresSafeArea())
        .navigationTitle("Back up and export")
        .navigationBarTitleDisplayMode(.inline)
        .task { await prepare() }
        .fileImporter(isPresented: $choosing, allowedContentTypes: [.json]) { result in
            Task { await restore(result) }
        }
    }

    private func footer(_ text: String) -> some View {
        Text(text).font(InkFont.body(12)).foregroundStyle(InkColor.textMuted)
    }

    /// Write both files, as the library is now, for the share sheet.
    private func prepare() async {
        guard let runtime = session.runtime else { return }
        do {
            let state = await (try await runtime.engine()).state
            let day = ISO8601DateFormatter.string(from: Date(), timeZone: .current, formatOptions: [.withFullDate])
            let tmp = FileManager.default.temporaryDirectory
            let json = tmp.appendingPathComponent("tallyx-backup-\(day).json")
            try DeviceBackup.json(state).write(to: json, options: [.atomic, .completeFileProtection])
            let sheet = tmp.appendingPathComponent("tallyx-tasks-\(day).csv")
            try Data(TaskCSV.build(state).utf8).write(to: sheet, options: [.atomic, .completeFileProtection])
            backup = json
            csv = sheet
        } catch {
            AppLog.shared.log(.backupFailed, error: error)
            message = "Could not prepare the files: \(error.localizedDescription) Free some space on this iPhone and open this screen again."
        }
    }

    private func restore(_ result: Result<URL, Error>) async {
        await restore {
            let url = try result.get()
            let scoped = url.startAccessingSecurityScopedResource()
            defer { if scoped { url.stopAccessingSecurityScopedResource() } }
            return try Data(contentsOf: url)
        }
    }

    private func restoreOwnCopy() async {
        guard let library = session.runtime?.libraryId else { return }
        guard let data = keeper.newestCopy(preferring: library) else {
            message = "There is no copy on this iPhone yet."
            return
        }
        await restore { data }
    }

    private func restore(_ read: () throws -> Data) async {
        guard let writer = session.writer as? DeviceWriter else { return }
        restoring = true
        defer { restoring = false }
        do {
            let summary = try await writer.restore(backup: read())
            let tasks = (try? session.container.mainContext.fetch(FetchDescriptor<TaskEntity>())) ?? []
            await notificationManager.syncAllNotifications(tasks: tasks)
            AppLog.shared.log(.restoreDone)
            message = summary.text
            await prepare()
        } catch {
            AppLog.shared.log(.restoreFailed, error: error)
            message = "Nothing was restored. \(error.localizedDescription)"
        }
    }
}

// MARK: - The copies on this iPhone

/// Every automatic copy, newest first, to restore one that is not the newest.
struct BackupCopiesView: View {
    let restore: (BackupKeeper.Copy) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var copies: [(copy: BackupKeeper.Copy, tasks: Int)] = []
    @State private var chosen: BackupKeeper.Copy?

    var body: some View {
        List {
            Section {
                ForEach(copies, id: \.copy.id) { item in
                    Button { chosen = item.copy } label: {
                        HStack {
                            Text(item.copy.date.formatted(date: .abbreviated, time: .shortened))
                                .foregroundStyle(InkColor.textPrimary)
                            Spacer()
                            Text("\(item.tasks) task\(item.tasks == 1 ? "" : "s")").foregroundStyle(InkColor.textMuted)
                        }
                        .font(InkFont.body(15))
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                }
            } footer: {
                Text("Restoring adds what is missing and deletes nothing.")
                    .font(InkFont.body(12)).foregroundStyle(InkColor.textMuted)
            }
            .listRowBackground(InkColor.cardSurface)
        }
        .scrollContentBackground(.hidden)
        .background(InkColor.canvas.ignoresSafeArea())
        .navigationTitle("Older copies")
        .navigationBarTitleDisplayMode(.inline)
        .task {
            copies = BackupKeeper.shared.allCopies().compactMap { copy in
                BackupKeeper.taskCount(of: copy).map { (copy, $0) }
            }
        }
        .alert("Restore this copy?", isPresented: Binding(get: { chosen != nil }, set: { if !$0 { chosen = nil } }), presenting: chosen) { copy in
            Button("Cancel", role: .cancel) {}
            Button("Restore") {
                restore(copy)
                dismiss()
            }
        } message: { copy in
            Text("The copy from \(copy.date.formatted(date: .abbreviated, time: .shortened)) is added to your tasks.")
        }
    }
}

// MARK: - Automatic backup

extension BackupKeeper {
    /// Copy the open device library. In server mode there is none, and nothing to warn about.
    func backUp(_ session: LibrarySession) async {
        guard let runtime = session.runtime else { return clear() }
        await run(libraryId: runtime.libraryId) { try await runtime.engine().state }
    }
}

/// Backs the device library up when the app opens, hourly while it is in front and as it leaves, and shows the
/// warning when that has not succeeded for a day.
struct BackupWatch: ViewModifier {
    @EnvironmentObject var session: LibrarySession
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.inkAccent) private var accent
    @ObservedObject private var keeper = BackupKeeper.shared
    @State private var dismissed = false
    @State private var showingSettings = false

    func body(content: Content) -> some View {
        VStack(spacing: 0) {
            if let overdue = keeper.overdue, !dismissed { warning(overdue) }
            content
        }
        .background(InkColor.canvas.ignoresSafeArea())
        .task(id: "\(session.runtime?.libraryId ?? "") \(scenePhase == .active)") {
            guard scenePhase == .active else { return }
            dismissed = false
            while !Task.isCancelled {
                await keeper.backUp(session)
                try? await Task.sleep(for: .seconds(3600))
            }
        }
        .onChange(of: scenePhase) { _, phase in
            guard phase == .background else { return }
            let task = UIApplication.shared.beginBackgroundTask(withName: "tallyx-backup")
            Task {
                await keeper.backUp(session)
                UIApplication.shared.endBackgroundTask(task)
            }
        }
        .sheet(isPresented: $showingSettings) {
            NavigationStack {
                YourDataView()
                    .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { showingSettings = false } } }
            }
        }
    }

    private func warning(_ overdue: BackupKeeper.Overdue) -> some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: "clock.badge.exclamationmark").foregroundStyle(InkColor.textSecondary)
            VStack(alignment: .leading, spacing: 6) {
                Text(BackupWatch.text(overdue, why: keeper.failure))
                    .font(InkFont.body(13)).foregroundStyle(InkColor.textPrimary)
                    .accessibilityIdentifier("backup.overdue")
                HStack(spacing: 16) {
                    Button("Back up now") { Task { await keeper.backUp(session) } }
                    Button("Backup settings") { showingSettings = true }
                }
                .font(InkFont.body(13)).foregroundStyle(accent)
            }
            Spacer(minLength: 0)
            Button { dismissed = true } label: { Image(systemName: "xmark") }
                .foregroundStyle(InkColor.textMuted)
                .accessibilityLabel("Dismiss backup warning")
        }
        .padding(12)
        .background(InkColor.cardSurface)
    }

    static func text(_ overdue: BackupKeeper.Overdue, why: String?) -> String {
        let head = overdue.lastOkAt.map {
            "No backup for over a day. The last good one was \($0.formatted(date: .abbreviated, time: .shortened))."
        } ?? "Your tasks have not been backed up yet."
        return why.map { "\(head) \($0)" } ?? head
    }
}

extension View {
    func backupWatch() -> some View { modifier(BackupWatch()) }
}
