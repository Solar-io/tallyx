import SwiftUI
import TallyxCore

/// Settings > Error log (also on the recovery screen): what went wrong lately, to read, copy or send with a
/// problem report. It holds no task content (see `AppLog`).
struct ErrorLogView: View {
    @Environment(\.inkAccent) private var accent
    @State private var copied = false

    /// The log as copied and shared.
    private let text = AppLog.shared.text(header: ["Tallyx error log", ReportFacts.current().version + ", " + ReportFacts.current().platform])

    var body: some View {
        List {
            Section {
                Button("Copy log") {
                    UIPasteboard.general.string = text
                    copied = true
                }
                .foregroundStyle(accent)
                .accessibilityIdentifier("log.copy")
                ShareLink("Share log", item: text).foregroundStyle(accent)
                NavigationLink("Report a problem") { ReportProblemView() }
                if copied {
                    Text("Copied.").font(InkFont.body(14)).foregroundStyle(InkColor.textPrimary).accessibilityIdentifier("log.copied")
                }
            } footer: {
                Text("It holds no task names, notes or anything you typed. A problem report attaches the recent errors unless you untick them.")
                    .font(InkFont.body(12)).foregroundStyle(InkColor.textMuted)
            }
            .listRowBackground(InkColor.cardSurface)

            Section {
                Text(text)
                    .inkMono(size: 11, color: InkColor.textMuted)
                    .textSelection(.enabled)
                    .accessibilityIdentifier("log.text")
            }
            .listRowBackground(InkColor.cardSurface)
        }
        .scrollContentBackground(.hidden)
        .background(InkColor.canvas.ignoresSafeArea())
        .navigationTitle("Error log")
        .navigationBarTitleDisplayMode(.inline)
    }
}
