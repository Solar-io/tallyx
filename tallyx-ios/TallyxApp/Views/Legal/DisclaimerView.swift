import SwiftUI
import SwiftData
import TallyxCore

/// The disclaimer as the iPhone app shows it: on first run, and from Settings, About.
/// The same terms as the web app's (src/lib/disclaimer.ts), worded for what this app does:
/// its automatic backup stays inside the app and its reports carry no errors. Every claim must stay true.
enum Disclaimer {
    struct Section: Identifiable {
        let title: String
        let formal: String
        let light: String
        var id: String { title }
    }

    /// UserDefaults key. Set once, so the notice is not shown again after it is accepted.
    static let acceptedKey = "txDisclaimerAccepted"

    static let sections: [Section] = [
        Section(
            title: "No warranty.",
            formal: "Tallyx is provided \"as is\", without warranty of any kind, express or implied, including fitness for a particular purpose. There is no guarantee that it works, keeps working, or meets your needs.",
            light: "In other words: it's a side project we're sharing because it might be useful to you too."
        ),
        Section(
            title: "No support.",
            formal: "No support, maintenance or updates are promised. \"Report a problem\" (Settings, About) sends your report to us in official builds; other builds only let you copy the text. There is no commitment to reply, fix or respond within any timeframe.",
            light: "We do read what reaches us. Good ideas have a way of showing up in the next version."
        ),
        Section(
            title: "Your data and backups.",
            formal: "Your tasks are stored on your own device and you are solely responsible for backing them up. Software can fail, and an update, a bug or a mistake could damage or delete your data. We do not keep backups of your data and cannot recover it. The iPhone app keeps backup copies by itself inside the app, which deleting the app removes; Settings, Back up and export, can also save a backup file and restore one. Backup files are not encrypted.",
            light: "Save a backup now and then, and keep it somewhere safe."
        ),
        Section(
            title: "Privacy.",
            formal: "We cannot see the content you create in Tallyx. Where Tallyx syncs between your devices, your tasks are encrypted before they leave your device, and the sync relay stores only data it cannot read; a relay that signs you in by email learns that address. A report you choose to send carries what you write, your email address if you type one, the app version, your platform and, unless you untick them, the type and code location of recent errors, not their messages. Tallyx sends no usage information.",
            light: "Your stuff is your stuff."
        ),
        Section(
            title: "Limitation of liability.",
            formal: "To the fullest extent permitted by law, the authors are not liable for any direct, indirect or consequential loss or damage, including loss of data, arising from your use of, or inability to use, Tallyx.",
            light: ""
        ),
    ]

    static let acceptance = "By using Tallyx, you accept these terms."
    static let signOff = "Thanks for trying it. We hope it makes your day a little easier."
}

struct DisclaimerView: View {
    /// Present on first run, where accepting closes the sheet; absent when read from Settings.
    var onAccept: (() -> Void)?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                ForEach(Disclaimer.sections) { section in
                    paragraph(title: section.title, formal: section.formal, light: section.light)
                }
                paragraph(title: "", formal: Disclaimer.acceptance, light: Disclaimer.signOff)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(20)
        }
        .background(InkColor.canvas.ignoresSafeArea())
        .safeAreaInset(edge: .bottom) {
            if let onAccept {
                Button("I understand", action: onAccept)
                    .buttonStyle(.borderedProminent)
                    .controlSize(.large)
                    .frame(maxWidth: .infinity)
                    .padding(12)
                    .background(InkColor.canvas)
                    .accessibilityIdentifier("disclaimer.accept")
            }
        }
        .navigationTitle("About using Tallyx")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func paragraph(title: String, formal: String, light: String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            if !title.isEmpty {
                Text(title)
                    .font(.custom(InkFontFamily.spaceGroteskBold, size: 14, relativeTo: .subheadline))
                    .foregroundStyle(InkColor.textPrimary)
            }
            Text(formal)
                .font(InkFont.body(14))
                .foregroundStyle(InkColor.textPrimary)
            if !light.isEmpty {
                Text(light)
                    .font(InkFont.body(13))
                    .italic()
                    .foregroundStyle(InkColor.textMuted)
            }
        }
    }
}

/// Shows the disclaimer over the app until it is accepted. A sheet: the tasks stay as they are.
struct FirstRunDisclaimer: ViewModifier {
    @AppStorage(Disclaimer.acceptedKey) private var accepted = false
    @State private var shown = false
    @Environment(\.modelContext) private var modelContext

    func body(content: Content) -> some View {
        content
            .onAppear { shown = !accepted }
            // Reminders held back while the notice was up are scheduled once it is gone, which asks iOS then.
            .sheet(isPresented: $shown, onDismiss: {
                let tasks = (try? modelContext.fetch(FetchDescriptor<TaskEntity>())) ?? []
                Task { await NotificationManager.shared.syncAllNotifications(tasks: tasks) }
            }) {
                NavigationStack {
                    DisclaimerView {
                        accepted = true
                        shown = false
                    }
                }
            }
    }
}
