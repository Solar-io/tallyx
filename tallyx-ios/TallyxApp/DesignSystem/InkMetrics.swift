import SwiftUI

// MARK: - Ink Metrics
//
// Numeric constants from the spec so coders never hardcode magic numbers.
// (plan §6 Chunk A, row anatomy + §3.)

enum InkMetrics {

    // Cards / containers
    static let cardCornerRadius: CGFloat = 16
    static let cardInnerHPadding: CGFloat = 14
    static let groupBlockGap: CGFloat = 18

    // Rows
    /// Target row height — treat as a MINIMUM so rows grow with Dynamic Type
    /// (plan R3). Never clip with a fixed `.frame(height:)`.
    static let rowMinHeight: CGFloat = 54
    static let rowVPadding: CGFloat = 8
    static let rowVPaddingCompact: CGFloat = 4
    static let rowContentSpacing: CGFloat = 12
    static let titleMetaSpacing: CGFloat = 4
    static let titleMetaSpacingCompact: CGFloat = 2
    static let metaItemSpacing: CGFloat = 8

    // Strokes / hairlines
    static let hairlineWidth: CGFloat = 1.0 / UIScreen.main.scale
    static let hairlineWidthVisible: CGFloat = 0.5

    // Priority left-rule
    static let priorityRuleWidth: CGFloat = 3
    static let priorityRuleCornerRadius: CGFloat = 1.5

    // Checkbox
    static let checkboxSize: CGFloat = 18
    static let checkboxStrokeWidth: CGFloat = 1.5
    static let checkboxCheckPointSize: CGFloat = 10

    // Project dot
    static let projectDotSize: CGFloat = 8

    // Effort bars
    static let effortBarCount: Int = 3
    static let effortBarWidth: CGFloat = 3
    static let effortBarSpacing: CGFloat = 2.5
    /// Rising heights for the three bars (left -> right).
    static let effortBarHeights: [CGFloat] = [6, 9, 12]
    static let effortBarCornerRadius: CGFloat = 1

    // Duration pill
    static let durationPillHPadding: CGFloat = 7
    static let durationPillVPadding: CGFloat = 3
    static let durationPillCornerRadius: CGFloat = 6
    static let durationPillFontSize: CGFloat = 11

    // Flag star
    static let flagStarSize: CGFloat = 14

    // Tag
    static let tagFontSize: CGFloat = 12

    // Headers
    static let screenHeaderHeight: CGFloat = 58
    static let screenHeaderHPadding: CGFloat = 16
    static let groupHeaderVPadding: CGFloat = 6

    // Completed-state
    static let completedRowOpacity: Double = 0.45
    static let completedRuleOpacity: Double = 0.4
}

// MARK: - Mono weight

enum InkMonoWeight {
    case regular
    case medium
    case semibold

    var psName: String {
        switch self {
        case .regular:  return "JetBrainsMono-Regular"
        case .medium:   return "JetBrainsMono-Medium"
        case .semibold: return "JetBrainsMono-SemiBold"
        }
    }
}
