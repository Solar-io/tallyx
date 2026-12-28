import SwiftUI
import UniformTypeIdentifiers
import TallyxCore

/// Shown instead of the app when the task store cannot be opened (the web's RecoveryScreen). Nothing here
/// deletes anything.
struct RecoveryScreen: View {
    @EnvironmentObject var session: LibrarySession
    @Environment(\.inkAccent) private var accent
    @State private var damaged: URL?
    @State private var choosing = false
    @State private var backup: Data?
    @State private var confirmingClean = false
    @State private var confirmingRestore = false
    @State private var working = false
    @State private var message: String?
    @State private var newest: BackupKeeper.Copy?
    @State private var hasOlder = false

    var body: some View {
        NavigationStack {
            List {
                Section {
                    Text("The file that holds your tasks on this iPhone could not be opened. This can happen when storage is full or the file is damaged. Nothing has been deleted.")
                        .font(InkFont.body(15)).foregroundStyle(InkColor.textPrimary)
                }
                .listRowBackground(InkColor.cardSurface)

                if let newest {
                    Section {
                        Button("Restore the copy from \(newest.date.formatted(date: .abbreviated, time: .shortened))") { choose(newest) }
                            .foregroundStyle(accent).accessibilityIdentifier("recovery.restoreCopy")
                        if hasOlder {
                            NavigationLink("Older copies on this iPhone") {
                                BackupCopiesView { copy in
                                    read(copy.url)
                                    restore()
                                }
                            }
                            .accessibilityIdentifier("recovery.copies")
                        }
                    } footer: {
                        Text("Tallyx saved this copy by itself, on this iPhone. Changes made after that time are not in it.")
                            .font(InkFont.body(12)).foregroundStyle(InkColor.textMuted)
                    }
                    .listRowBackground(InkColor.cardSurface)
                    .disabled(working)
                }

                Section {
                    Button("Try again") {
                        if !session.retryOpen() {
                            message = "It still cannot be opened. Free some space, restart the iPhone and try again, or use one of the ways above."
                        }
                    }
                    .foregroundStyle(accent).accessibilityIdentifier("recovery.retry")
                    if let damaged {
                        ShareLink("Save a copy of the damaged files", item: damaged)
                            .foregroundStyle(accent).accessibilityIdentifier("recovery.export")
                    }
                    if !session.mode.isServer {
                        Button("Restore from a backup") { choosing = true }
                            .foregroundStyle(accent).accessibilityIdentifier("recovery.restore")
                    }
                    Button("Start clean…", role: .destructive) { confirmingClean = true }
                        .accessibilityIdentifier("recovery.startClean")
                } footer: {
                    Text(session.mode.isServer
                        ? "Start clean moves the damaged files aside and downloads your tasks from the server again."
                        : "Restoring a backup and starting clean both move the damaged files aside and keep them.")
                        .font(InkFont.body(12)).foregroundStyle(InkColor.textMuted)
                }
                .listRowBackground(InkColor.cardSurface)
                .disabled(working)

                if let message {
                    Section {
                        Text(message).font(InkFont.body(14)).foregroundStyle(InkColor.textPrimary)
                            .accessibilityIdentifier("recovery.message")
                    }
                    .listRowBackground(InkColor.cardSurface)
                }

                Section {
                    NavigationLink("Error log") { ErrorLogView() }.accessibilityIdentifier("recovery.log")
                    NavigationLink("Report a problem") { ReportProblemView() }
                }
                .listRowBackground(InkColor.cardSurface)
            }
            .scrollContentBackground(.hidden)
            .background(InkColor.canvas.ignoresSafeArea())
            .navigationTitle("Tallyx could not open your tasks")
            .navigationBarTitleDisplayMode(.inline)
        }
        .tint(accent)
        .task {
            damaged = try? session.registry.copyOfStore(for: session.mode)
            if case .device(let id) = session.mode {
                newest = BackupKeeper.shared.newest(preferring: id)
                hasOlder = BackupKeeper.shared.allCopies().count > 1
            }
        }
        .fileImporter(isPresented: $choosing, allowedContentTypes: [.json]) { result in
            do {
                let url = try result.get()
                let scoped = url.startAccessingSecurityScopedResource()
                defer { if scoped { url.stopAccessingSecurityScopedResource() } }
                backup = try Data(contentsOf: url)
                confirmingRestore = true
            } catch {
                message = "Could not read that file. \(error.localizedDescription)"
            }
        }
        .alert("Start clean?", isPresented: $confirmingClean) {
            Button("Cancel", role: .cancel) {}
            Button("Start clean", role: .destructive) { startClean() }
        } message: {
            Text("Tallyx opens empty. The damaged files are moved aside, not deleted: Settings, Start clean, to save them.")
        }
        .alert("Restore this backup?", isPresented: $confirmingRestore) {
            Button("Cancel", role: .cancel) { backup = nil }
            Button("Restore") { restore() }
        } message: {
            Text("The damaged files are moved aside, not deleted, and the backup is loaded in their place.")
        }
    }

    private func read(_ url: URL) {
        do {
            backup = try Data(contentsOf: url)
        } catch {
            backup = nil
            message = "Could not read that copy. \(error.localizedDescription)"
        }
    }

    private func choose(_ copy: BackupKeeper.Copy) {
        read(copy.url)
        confirmingRestore = backup != nil
    }

    private func startClean() {
        working = true
        Task {
            do {
                try await session.startClean()
            } catch {
                AppLog.shared.log(.openFailed, error: error)
                message = "Could not start clean. \(error.localizedDescription) Free some space on this iPhone and try again."
            }
            working = false
        }
    }

    private func restore() {
        guard let data = backup else { return }
        working = true
        Task {
            do {
                // this screen goes away once the store opens: the summary shows over the app
                let summary = try await session.restoreAfterDamage(data)
                AppLog.shared.log(.restoreDone)
                session.notice = summary.text
            } catch {
                AppLog.shared.log(.restoreFailed, error: error)
                message = "Nothing was restored. \(error.localizedDescription)"
                if !session.openFailed { session.notice = message }
            }
            working = false
        }
    }
}
