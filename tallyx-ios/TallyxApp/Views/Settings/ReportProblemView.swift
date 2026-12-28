import SwiftUI
import TallyxCore

/// "Report a problem" (Settings, About). The same form as the web app: nothing from the person's
/// tasks is attached. A build without report settings has no Send button, only "Copy report text".
struct ReportProblemView: View {
    var settings: ReportSettings? = ReportSettings.current()

    @State private var kind = ReportKind.bug
    /// Kept until it is sent, so leaving the screen does not lose what was written.
    @AppStorage("report.draft") private var notes = ""
    @State private var email = ""
    @State private var status = ""
    @State private var sending = false
    @State private var sent = false

    @State private var attachErrors = true
    private let recent = AppLog.shared.recentErrors()

    private var facts: ReportFacts {
        var f = ReportFacts.current()
        if attachErrors { f.errors = recent }
        return f
    }

    private var report: ProblemReport {
        ProblemReport(kind: kind, notes: notes, email: settings == nil ? "" : email, facts: facts)
    }

    var body: some View {
        Form {
            Section {
                Picker("Type", selection: $kind) {
                    Text("A problem").tag(ReportKind.bug)
                    Text("An idea").tag(ReportKind.feature)
                }
                TextField("What happened?", text: $notes, axis: .vertical)
                    .lineLimit(4...10)
                    .accessibilityIdentifier("report.notes")
            }
            .listRowBackground(InkColor.cardSurface)

            if settings != nil {
                Section {
                    TextField("Email (optional)", text: $email)
                        .keyboardType(.emailAddress)
                        .textContentType(.emailAddress)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                } footer: {
                    Text("Only used to follow up on this report.")
                }
                .listRowBackground(InkColor.cardSurface)
            }

            Section {
                if !recent.isEmpty {
                    Toggle("Attach recent errors (\(recent.count))", isOn: $attachErrors)
                        .accessibilityIdentifier("report.errors")
                }
                Text(facts.preview)
                    .inkMono(size: 11, color: InkColor.textMuted)
            } header: {
                Text(settings == nil ? "Copied with what you write above" : "Sent with what you write above").inkGroupHeader()
            } footer: {
                Text("Your tasks are not attached and no screenshot is taken."
                     + (settings == nil ? " This copy of Tallyx cannot send reports, so nothing leaves your device." : ""))
            }
            .listRowBackground(InkColor.cardSurface)

            Section {
                if let settings, !sent {
                    Button(sending ? "Sending..." : "Send") { send(settings) }
                        .disabled(sending)
                        .accessibilityIdentifier("report.send")
                }
                Button("Copy report text") {
                    UIPasteboard.general.string = report.text
                    status = "Copied."
                }
                if !status.isEmpty {
                    Text(status)
                        .font(InkFont.body(14))
                        .foregroundStyle(InkColor.textPrimary)
                        .accessibilityIdentifier("report.status")
                }
            }
            .listRowBackground(InkColor.cardSurface)
        }
        .scrollContentBackground(.hidden)
        .background(InkColor.canvas.ignoresSafeArea())
        .navigationTitle("Report a problem")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func send(_ settings: ReportSettings) {
        guard !notes.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            status = "Say what happened first."
            return
        }
        let report = report
        sending = true
        status = ""
        Task { @MainActor in
            let result = await ProblemReporter(settings: settings).send(report)
            status = result.message
            sent = result.ok
            if result.ok { UserDefaults.standard.removeObject(forKey: "report.draft") }
            sending = false
        }
    }
}
