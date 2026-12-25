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
// Capture semantics mirror Quick Add exactly: trailing date keyword parsed and
// stripped (QuickAddDateParser), leading capture phrase stripped, and — per the
// 2026-08-25 default — tasks land due TODAY unless a keyword said otherwise.

struct AddTaskIntent: AppIntent {
    static let title: LocalizedStringResource = "Add Task"
    static let description = IntentDescription(
        "Adds a task to tallyx, due today by default. A trailing date keyword (tomorrow, friday, on the 3rd) sets the due date."
    )

    @Parameter(title: "Task", requestValueDialog: "What's the task?")
    var taskTitle: String

    static var parameterSummary: some ParameterSummary {
        Summary("Adding \(\.$taskTitle) to Tallyx")
    }

    @MainActor
    func perform() async throws -> some IntentResult & ProvidesDialog {
        let (cleanTitle, due) = Self.resolveTitle(taskTitle)
        guard !cleanTitle.isEmpty else {
            return .result(dialog: "That came through empty — nothing was added to Tallyx.")
        }

        // Through the active library's writer: pending flag + push in server mode, the
        // device library otherwise.
        _ = try await librarySession.writer.createTask(TaskDraft(
            title: cleanTitle,
            dueDate: due ?? Calendar.current.startOfDay(for: Date())
        ))

        let formatter = DateFormatter()
        formatter.dateStyle = .medium
        let when = due.map { formatter.string(from: $0) } ?? formatter.string(from: Date())
        return .result(dialog: "Added “\(cleanTitle)” for \(when)")
    }

    /// Pure title → (clean title, optional due) resolution, shared with the Quick Add
    /// flow: trailing date keyword parsed + stripped, leading capture phrase stripped.
    /// The due-today default is applied by the caller.
    static func resolveTitle(_ raw: String) -> (title: String, due: Date?) {
        let detection = QuickAddDateParser.detect(in: raw)
        let dateStripped = detection.map { QuickAddDateParser.strip(raw, range: $0.range) } ?? raw
        let clean = QuickAddDateParser.stripReminderPhrase(dateStripped)
            .trimmingCharacters(in: .whitespacesAndNewlines)
        return (clean, detection?.date)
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
