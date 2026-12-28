import SwiftUI
import TallyxCore

/// Settings > Start clean: a way out when the app is in a bad state, and the way back to what was set aside.
struct StartCleanView: View {
    @EnvironmentObject var session: LibrarySession
    @EnvironmentObject var syncManager: SyncManager
    @Environment(\.inkAccent) private var accent
    @State private var confirming = false
    @State private var copies: [URL] = []

    @State private var others: [LibraryRegistry.OtherLibrary] = []
    @State private var unconfirmed: [URL] = []
    @State private var choosing: URL?

    var body: some View {
        List {
            Section {
                if !session.mode.isServer {
                    NavigationLink("Save a backup first") { YourDataView() }
                }
                Button("Start clean…", role: .destructive) { confirming = true }
                    .accessibilityIdentifier("startClean.button")
            } footer: {
                footer(session.mode.isServer
                    ? "Tallyx downloads your tasks from the server again. The copy on this iPhone is moved aside, not deleted. Changes that have not reached the server stay only in that copy."
                    : "Tallyx opens empty. Your tasks are set aside on this iPhone, not deleted, and you can switch back here. Your other devices keep theirs. To sync here again, join with a code from one of them.")
            }
            .listRowBackground(InkColor.cardSurface)

            if !others.isEmpty || !copies.isEmpty || (session.mode.isServer && !unconfirmed.isEmpty) {
                Section {
                    ForEach(others) { other in
                        Button {
                            Task { await session.attempt("open \(other.library.name)") { try session.switchTo(.device(libraryId: other.id)) } }
                        } label: {
                            VStack(alignment: .leading) {
                                Text(LibraryRegistry.switchBackTitle(other.library.name))
                                if let n = other.tasks {
                                    Text("\(n) \(n == 1 ? "task" : "tasks")").font(InkFont.body(12)).foregroundStyle(InkColor.textMuted)
                                }
                            }
                        }
                        .foregroundStyle(accent)
                        .accessibilityIdentifier("startClean.switchBack")
                    }
                    if session.mode.isServer {
                        ForEach(unconfirmed, id: \.self) { folder in
                            Button("Use the tasks set aside on \(String(folder.lastPathComponent.prefix(10)))") { choosing = folder }
                                .foregroundStyle(accent)
                        }
                    }
                    ForEach(copies, id: \.self) { copy in
                        ShareLink("Save \(copy.lastPathComponent)", item: copy).foregroundStyle(accent)
                    }
                } header: { Text("Set aside").inkGroupHeader() }
                .listRowBackground(InkColor.cardSurface)
            }
        }
        .scrollContentBackground(.hidden)
        .background(InkColor.canvas.ignoresSafeArea())
        .navigationTitle("Start clean")
        .navigationBarTitleDisplayMode(.inline)
        .task(id: session.mode) {
            others = session.registry.librariesToOpen(besides: session.mode)
            copies = session.registry.setAsideFolders.compactMap { try? session.registry.copyOfSetAside($0) }
            unconfirmed = session.registry.unconfirmedServerCopies
        }
        .alert("Are these your tasks?", isPresented: Binding(get: { choosing != nil }, set: { if !$0 { choosing = nil } }), presenting: choosing) { folder in
            Button("Cancel", role: .cancel) {}
            Button("They are mine") { use(folder) }
        } message: { _ in
            Text("Changes in them that were never sent will be sent to the account signed in now. Only continue if the tasks are yours.")
        }
        .alert("Start clean?", isPresented: $confirming) {
            Button("Cancel", role: .cancel) {}
            Button("Start clean", role: .destructive) {
                Task {
                    let server = session.mode.isServer
                    if await session.attempt("start clean", { try await session.startClean() }) {
                        session.notice = server ? "Started clean. Your tasks are downloading again."
                            : "Started clean. Your old tasks are set aside: Settings, Start clean, to switch back."
                    }
                }
            }
        } message: {
            Text("Nothing is deleted.")
        }
    }

    /// What is open now is sent first, so that setting it aside strands nothing.
    private func use(_ folder: URL) {
        Task {
            await syncManager.pushPendingChanges()
            guard syncManager.getPendingChangesCount(context: session.container.mainContext) == 0 else {
                session.notice = "Some changes have not reached the server yet. Connect to it and try again."
                return
            }
            await session.attempt("open those tasks") { try session.useUnconfirmedCopy(folder) }
            unconfirmed = session.registry.unconfirmedServerCopies
        }
    }

    private func footer(_ text: String) -> some View {
        Text(text).font(InkFont.body(12)).foregroundStyle(InkColor.textMuted)
    }
}
