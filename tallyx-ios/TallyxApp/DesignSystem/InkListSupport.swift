import SwiftUI

// MARK: - Ink List Support (Chunk D — styled-List card grouping)
//
// The Ink card-on-canvas aesthetic is achieved by STYLING a SwiftUI `List`
// in place (plan §7 R2 preferred path) rather than rewriting to ScrollView.
// This preserves `.onDelete` swipe-to-archive, `.refreshable` pull-to-refresh,
// `onTapGesture`→detail, and cell recycling — and avoids the R8 tap/swipe
// gesture conflict entirely.
//
// A "card" is a `List` Section whose rows share `InkColor.cardSurface`. The
// rounded-16 corners come from per-row backgrounds that round only the first
// row's top corners and the last row's bottom corners. A 6%-white hairline is
// drawn at the bottom of every row except the last.

/// Position of a row within its card/section. Drives corner rounding + hairline.
enum InkRowPosition {
    case single   // only row in the card
    case first    // top row
    case middle   // interior row
    case last     // bottom row

    /// Compute position from an index + total count.
    static func at(_ index: Int, count: Int) -> InkRowPosition {
        if count <= 1 { return .single }
        if index == 0 { return .first }
        if index == count - 1 { return .last }
        return .middle
    }

    var roundsTop: Bool { self == .first || self == .single }
    var roundsBottom: Bool { self == .last || self == .single }
    var drawsHairline: Bool { self == .first || self == .middle }
}

// MARK: - Ink card row background (use as `.listRowBackground`)

/// The card-surface background for a single `List` row, with rounded corners on
/// the appropriate edges and a trailing hairline. Place via `.listRowBackground`.
struct InkCardRowBackground: View {
    let position: InkRowPosition

    var body: some View {
        ZStack(alignment: .bottom) {
            UnevenRoundedRectangle(
                topLeadingRadius: position.roundsTop ? InkMetrics.cardCornerRadius : 0,
                bottomLeadingRadius: position.roundsBottom ? InkMetrics.cardCornerRadius : 0,
                bottomTrailingRadius: position.roundsBottom ? InkMetrics.cardCornerRadius : 0,
                topTrailingRadius: position.roundsTop ? InkMetrics.cardCornerRadius : 0
            )
            .fill(InkColor.cardSurface)

            if position.drawsHairline {
                Rectangle()
                    .fill(InkColor.hairline)
                    .frame(height: InkMetrics.hairlineWidthVisible)
                    .padding(.leading, InkMetrics.cardInnerHPadding)
            }
        }
    }
}

// MARK: - Row modifier bundling the Ink card chrome

extension View {
    /// Apply the Ink card-row chrome to a `List` row: card-surface background
    /// (rounded per position + hairline), hidden default separator, and edge
    /// insets that inset the card from the canvas horizontally while keeping
    /// rows flush vertically so the card reads as one block.
    func inkCardRow(position: InkRowPosition,
                    horizontalCardInset: CGFloat = InkMetrics.screenHeaderHPadding) -> some View {
        self
            .listRowBackground(InkCardRowBackground(position: position))
            .listRowSeparator(.hidden)
            .listRowInsets(EdgeInsets(
                top: 0,
                leading: horizontalCardInset,
                bottom: 0,
                trailing: horizontalCardInset
            ))
    }
}

// MARK: - Empty-state view (Ink replacement for ContentUnavailableView)

/// Ink-styled empty state: large muted SF symbol, Space Grotesk title, Hanken
/// message, optional action. Used everywhere `ContentUnavailableView` was.
struct InkEmptyState<Actions: View>: View {
    let icon: String
    let title: String
    let message: String?
    @ViewBuilder var actions: Actions

    var body: some View {
        VStack(spacing: 16) {
            Spacer()

            Image(systemName: icon)
                .font(.system(size: 56))
                .foregroundStyle(InkColor.textMuted.opacity(0.6))

            VStack(spacing: 8) {
                Text(title)
                    .font(InkFont.rowTitle())
                    .foregroundStyle(InkColor.textPrimary)
                    .multilineTextAlignment(.center)

                if let message {
                    Text(message)
                        .font(InkFont.body(15))
                        .foregroundStyle(InkColor.textSecondary)
                        .multilineTextAlignment(.center)
                        .padding(.horizontal, 40)
                }
            }

            actions
                .padding(.top, 4)

            Spacer()
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .inkCanvas()
    }
}

extension InkEmptyState where Actions == EmptyView {
    init(icon: String, title: String, message: String? = nil) {
        self.init(icon: icon, title: title, message: message) { EmptyView() }
    }
}
