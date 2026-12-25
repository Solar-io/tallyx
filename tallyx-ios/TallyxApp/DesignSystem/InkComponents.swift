import SwiftUI
import TallyxCore

// MARK: - PriorityRule
//
// The vertical left-edge rule. `.none` renders a faint neutral rule (plan §3).
// `completed` drops the rule to 0.4 opacity.

struct PriorityRule: View {
    let priority: Priority
    var completed: Bool = false

    var body: some View {
        RoundedRectangle(cornerRadius: InkMetrics.priorityRuleCornerRadius)
            .fill(InkColor.priorityRuleColor(for: priority))
            .frame(width: InkMetrics.priorityRuleWidth)
            .opacity(opacity)
    }

    private var opacity: Double {
        let base = InkColor.priorityRuleBaseOpacity(for: priority)
        return completed ? min(base, InkMetrics.completedRuleOpacity) : base
    }
}

// MARK: - InkCheckbox
//
// 18px circular checkbox, 1.5 stroke. Filled (neutral) when completed with a
// dark check glyph. This is a pure presentational view — the tap action lives
// in the owning row's completion Button (TaskRowView).

struct InkCheckbox: View {
    let isCompleted: Bool

    var body: some View {
        ZStack {
            Circle()
                .stroke(InkColor.checkboxStroke, lineWidth: InkMetrics.checkboxStrokeWidth)
                .frame(width: InkMetrics.checkboxSize, height: InkMetrics.checkboxSize)

            if isCompleted {
                Circle()
                    .fill(InkColor.checkboxFilled)
                    .frame(width: InkMetrics.checkboxSize, height: InkMetrics.checkboxSize)

                Image(systemName: "checkmark")
                    .font(.system(size: InkMetrics.checkboxCheckPointSize, weight: .bold))
                    .foregroundStyle(InkColor.checkboxCheck)
            }
        }
        .accessibilityHidden(true)
    }
}

// MARK: - ProjectDot
//
// Small dot for a category/tag, dark-brightened via `InkColor.projectDot`.

struct ProjectDot: View {
    let hex: String?
    var size: CGFloat = InkMetrics.projectDotSize

    var body: some View {
        Circle()
            .fill(InkColor.projectDot(forHex: hex))
            .frame(width: size, height: size)
    }
}

// MARK: - EffortBars
//
// Three rising bars. Filled count maps difficulty: Easy=1, Medium=2, Hard=3.
// `nil` difficulty -> all empty (0 filled). Used in place of DifficultyIndicator.

struct EffortBars: View {
    let difficulty: Difficulty?

    private var filledCount: Int {
        switch difficulty {
        case .easy:   return 1
        case .medium: return 2
        case .hard:   return 3
        case .none:   return 0
        }
    }

    var body: some View {
        HStack(alignment: .bottom, spacing: InkMetrics.effortBarSpacing) {
            ForEach(0..<InkMetrics.effortBarCount, id: \.self) { i in
                RoundedRectangle(cornerRadius: InkMetrics.effortBarCornerRadius)
                    .fill(i < filledCount ? InkColor.effortBarFilled : InkColor.effortBarEmpty)
                    .frame(width: InkMetrics.effortBarWidth,
                           height: InkMetrics.effortBarHeights[i])
            }
        }
        .accessibilityElement()
        .accessibilityLabel(accessibilityLabel)
    }

    private var accessibilityLabel: String {
        switch difficulty {
        case .easy:   return "Effort: easy"
        case .medium: return "Effort: medium"
        case .hard:   return "Effort: hard"
        case .none:   return "Effort: none"
        }
    }
}

// MARK: - DurationPill
//
// Mono duration pill. Rendered only when a duration is present (caller guards).

struct DurationPill: View {
    /// Pre-formatted duration text (e.g. "45m", "1h 30m").
    let text: String

    var body: some View {
        Text(text)
            .inkMono(size: InkMetrics.durationPillFontSize,
                     weight: .medium,
                     color: InkColor.durationPillText)
            .padding(.horizontal, InkMetrics.durationPillHPadding)
            .padding(.vertical, InkMetrics.durationPillVPadding)
            .background(
                RoundedRectangle(cornerRadius: InkMetrics.durationPillCornerRadius)
                    .fill(InkColor.durationPillBg)
            )
            .accessibilityLabel("Duration \(text)")
    }
}

// MARK: - FlagStar
//
// Gold filled star when important, hairline outline star otherwise.

struct FlagStar: View {
    let isActive: Bool

    var body: some View {
        Image(systemName: isActive ? "star.fill" : "star")
            .font(.system(size: InkMetrics.flagStarSize, weight: .medium))
            .foregroundStyle(isActive ? InkColor.flagActive : InkColor.flagInactiveOutline)
            .accessibilityLabel(isActive ? "Flagged" : "Not flagged")
    }
}

// MARK: - InkTag
//
// A `#name` tag rendered in the tag's brightened color.

struct InkTag: View {
    let name: String
    let hex: String?

    var body: some View {
        Text("#\(name)")
            .font(InkFont.mono(InkMetrics.tagFontSize, weight: .regular))
            .foregroundStyle(InkColor.projectDot(forHex: hex))
            .lineLimit(1)
    }
}

// MARK: - InkGroupHeader
//
// Section/group header: Space Grotesk caps + tracking, optional mono count and
// mono duration, color-coded by group token.

struct InkGroupHeader: View {
    let title: String
    var color: Color = InkColor.textSecondary
    var count: Int? = nil
    var durationText: String? = nil

    var body: some View {
        HStack(spacing: 8) {
            Text(title)
                .inkGroupHeader(color: color)

            if let count {
                Text("\(count)")
                    .inkMono(size: 11, weight: .medium, color: InkColor.textMuted)
            }

            Spacer(minLength: 0)

            if let durationText {
                Text(durationText)
                    .inkMono(size: 11, weight: .regular, color: InkColor.textMuted)
            }
        }
        .padding(.vertical, InkMetrics.groupHeaderVPadding)
    }
}

// MARK: - InkCard
//
// Rounded-16 card container. Children supply hairline-divided rows; the card
// just provides the surface + clip.

struct InkCard<Content: View>: View {
    @ViewBuilder var content: Content

    var body: some View {
        VStack(spacing: 0) {
            content
        }
        .background(InkColor.cardSurface)
        .clipShape(RoundedRectangle(cornerRadius: InkMetrics.cardCornerRadius))
    }
}

// MARK: - InkScreenHeader
//
// 58/16 header with a Space Grotesk title and optional trailing accessory.

struct InkScreenHeader<Trailing: View>: View {
    let title: String
    @ViewBuilder var trailing: Trailing

    var body: some View {
        HStack {
            Text(title)
                .inkScreenTitle()
            Spacer(minLength: 0)
            trailing
        }
        .frame(minHeight: InkMetrics.screenHeaderHeight)
        .padding(.horizontal, InkMetrics.screenHeaderHPadding)
    }
}

extension InkScreenHeader where Trailing == EmptyView {
    init(title: String) {
        self.init(title: title) { EmptyView() }
    }
}

// MARK: - Previews

#Preview("PriorityRule") {
    HStack(spacing: 20) {
        PriorityRule(priority: .high).frame(height: 40)
        PriorityRule(priority: .medium).frame(height: 40)
        PriorityRule(priority: .low).frame(height: 40)
        PriorityRule(priority: .none).frame(height: 40)
        PriorityRule(priority: .high, completed: true).frame(height: 40)
    }
    .padding()
    .background(InkColor.canvas)
}

#Preview("InkCheckbox") {
    HStack(spacing: 20) {
        InkCheckbox(isCompleted: false)
        InkCheckbox(isCompleted: true)
    }
    .padding()
    .background(InkColor.canvas)
}

#Preview("ProjectDot") {
    HStack(spacing: 16) {
        ProjectDot(hex: "#7B7BE6")
        ProjectDot(hex: "#3FB0A6")
        ProjectDot(hex: "#D9A33A")
        ProjectDot(hex: "#5EB678")
        ProjectDot(hex: nil)
    }
    .padding()
    .background(InkColor.canvas)
}

#Preview("EffortBars") {
    HStack(spacing: 24) {
        EffortBars(difficulty: nil)
        EffortBars(difficulty: .easy)
        EffortBars(difficulty: .medium)
        EffortBars(difficulty: .hard)
    }
    .padding()
    .background(InkColor.canvas)
}

#Preview("DurationPill") {
    HStack(spacing: 12) {
        DurationPill(text: "15m")
        DurationPill(text: "45m")
        DurationPill(text: "1h 30m")
    }
    .padding()
    .background(InkColor.canvas)
}

#Preview("FlagStar") {
    HStack(spacing: 20) {
        FlagStar(isActive: true)
        FlagStar(isActive: false)
    }
    .padding()
    .background(InkColor.canvas)
}

#Preview("InkTag") {
    HStack(spacing: 12) {
        InkTag(name: "urgent", hex: "#E0594A")
        InkTag(name: "home", hex: "#5EB678")
        InkTag(name: "ideas", hex: nil)
    }
    .padding()
    .background(InkColor.canvas)
}

#Preview("InkGroupHeader") {
    VStack(alignment: .leading) {
        InkGroupHeader(title: "Overdue", color: InkColor.groupOverdue, count: 3, durationText: "2h 15m")
        InkGroupHeader(title: "Today", color: InkColor.groupToday, count: 5)
        InkGroupHeader(title: "Later", color: InkColor.groupLater)
    }
    .padding()
    .background(InkColor.canvas)
}

#Preview("InkCard") {
    InkCard {
        ForEach(0..<3) { i in
            HStack {
                Text("Row \(i)").inkRowTitle()
                Spacer()
            }
            .padding(InkMetrics.cardInnerHPadding)
            if i < 2 {
                Rectangle()
                    .fill(InkColor.hairline)
                    .frame(height: InkMetrics.hairlineWidthVisible)
            }
        }
    }
    .padding()
    .background(InkColor.canvas)
}

#Preview("InkScreenHeader") {
    VStack {
        InkScreenHeader(title: "Today")
        InkScreenHeader(title: "Tasks") {
            FlagStar(isActive: true)
        }
    }
    .background(InkColor.canvas)
}
