import AppIntents
import SwiftData
import TallyxCore

// MARK: - Siri / Shortcuts capture ("Remind to … in Tallyx")
//
// App Shortcuts are the one way a third-party app can own a "Remind…" phrase: Apple
// reserves the bare "remind me to…" for Reminders, but "Remind to buy milk in Tallyx"
// routes here. Runs in-process (no extension target); the shared container's context
// is the one `LibrarySession` in `TallyxApp.swift`.
//
// Capture semantics are Quick Add's (QuickAddParser), and — per the 2026-08-25
// default — tasks land due TODAY unless the words said otherwise.

struct AddTaskIntent: AppIntent {
    static let title: LocalizedStringResource = "Add Task"
    static let description = IntentDescription(
        "Adds a task to tallyx, due today by default. Dates, times and repeats (tomorrow 5pm, every monday) are read as in quick add."
    )

    @Parameter(title: "Task", requestValueDialog: "What's the task?")
    var taskTitle: String

    static var parameterSummary: some ParameterSummary {
        Summary("Adding \(\.$taskTitle) to Tallyx")
    }

    @MainActor
    func perform() async throws -> some IntentResult & ProvidesDialog {
        guard !librarySession.openFailed else {
            return .result(dialog: "Tallyx could not open your tasks, so nothing was added. Open Tallyx to fix it.")
        }

        let context = librarySession.container.mainContext
        let lists = (try? context.fetch(FetchDescriptor<CategoryEntity>())) ?? []
        let tags = (try? context.fetch(FetchDescriptor<TagEntity>())) ?? []
        let draft = Self.resolve(taskTitle, lists: lists.map { (id: $0.id, name: $0.name) },
                                 tags: tags.map { (id: $0.id, name: $0.name) },
                                 readsRepeats: !librarySession.mode.isServer)
        guard !draft.title.isEmpty else {
            return .result(dialog: "That came through empty — nothing was added to Tallyx.")
        }

        // Through the active library's writer: pending flag + push in server mode, the
        // device library otherwise.
        let id = try await librarySession.writer.createTask(draft)
        // A time that was taken out of the name has to ring.
        var created = FetchDescriptor<TaskEntity>(predicate: #Predicate { $0.id == id })
        created.fetchLimit = 1
        if draft.reminderAt != nil, let task = try? context.fetch(created).first {
            await NotificationManager.shared.updateNotificationsForTask(task)
        }

        let formatter = DateFormatter()
        formatter.dateStyle = .medium
        let when = formatter.string(from: draft.dueDate ?? Date())
        return .result(dialog: "Added “\(draft.title)” for \(when)")
    }

    /// Pure spoken words → task, as Quick Add saves them when nothing is picked by hand.
    static func resolve(_ raw: String, lists: [(id: String, name: String)] = [], tags: [(id: String, name: String)] = [],
                        readsRepeats: Bool = true, now: Date = Date(), calendar: Calendar = .current) -> TaskDraft {
        let parsed = QuickAddParser.parse(raw, lists: lists, tags: tags, readsRepeats: readsRepeats, now: now, calendar: calendar)
        return QuickAddChoices().draft(typed: raw, parsed: parsed, now: now, calendar: calendar)
    }
}

struct TallyxShortcuts: AppShortcutsProvider {
    // NOTE ON PHRASE SHAPE: App Shortcut phrase tokens may only be AppEntity/AppEnum
    // parameters — a free-text String cannot occupy a phrase slot (the metadata
    // processor rejects it). So the shipped phrase is parameterless and Siri asks
    // for the task via `requestValueDialog` ("What's the task?"); the spoken answer
    // lands in `taskTitle` and gets full Quick Add parsing ("buy milk tomorrow").
    //
    // For ONE-SHOT capture, the intent is also exposed to the Shortcuts app: a
    // personal shortcut [Dictate text → Add Task] with any trigger word ("tally")
    // gives single-beat voice capture and sidesteps app-name speech recognition.
    @AppShortcutsBuilder
    static var appShortcuts: [AppShortcut] {
        AppShortcut(
            intent: AddTaskIntent(),
            phrases: [
                "Remind in \(AppShortcutPhraseToken.applicationName)",
                "New task in \(AppShortcutPhraseToken.applicationName)",
                "Add a task in \(AppShortcutPhraseToken.applicationName)",
            ],
            shortTitle: "Add Task",
            systemImageName: "checklist"
        )
    }
}
