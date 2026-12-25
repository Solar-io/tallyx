import SwiftUI

/// The licence texts of the software in this app, from the file scripts/gen-licences.mjs writes.
struct ThirdPartyLicencesView: View {
    /// Split into paragraphs: one very long `Text` can render blank.
    static func paragraphs(bundle: Bundle = .main) -> [String] {
        guard let url = bundle.url(forResource: "ThirdPartyLicences", withExtension: "txt"),
              let text = try? String(contentsOf: url, encoding: .utf8) else { return [] }
        return text.components(separatedBy: "\n\n")
    }

    private let paragraphs = ThirdPartyLicencesView.paragraphs()

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 10) {
                ForEach(paragraphs.indices, id: \.self) { index in
                    Text(verbatim: paragraphs[index])
                        .inkMono(size: 11, color: InkColor.textSecondary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            .padding()
        }
        .background(InkColor.canvas.ignoresSafeArea())
        .navigationTitle("Third-party licences")
        .navigationBarTitleDisplayMode(.inline)
    }
}
