import SwiftUI

// MARK: - Ink Font Helper
//
// Every font goes through `Font.custom(_:size:relativeTo:)` so it scales with
// Dynamic Type. PostScript names are the VERIFIED names of the bundled static
// .ttf files (plan §4). Tracking (-0.6 / +0.8) and `.textCase` have no Font API
// for custom fonts, so they are applied at the call site via the convenience
// `Text`/`View` modifiers below.

enum InkFontFamily {
    // Space Grotesk — titles, labels, group headers
    static let spaceGroteskMedium = "SpaceGrotesk-Medium"
    static let spaceGroteskBold   = "SpaceGrotesk-Bold"
    // JetBrains Mono — ALL numerals / durations / counts / dates
    static let monoRegular  = "JetBrainsMono-Regular"
    static let monoMedium   = "JetBrainsMono-Medium"
    static let monoSemibold = "JetBrainsMono-SemiBold"
    // Hanken Grotesk — body copy (note: "Grotesk", one e)
    static let hankenRegular = "HankenGrotesk-Regular"
    static let hankenMedium  = "HankenGrotesk-Medium"

    /// All PostScript names — used by the temporary registration check.
    static let allPostScriptNames = [
        spaceGroteskMedium, spaceGroteskBold,
        monoRegular, monoMedium, monoSemibold,
        hankenRegular, hankenMedium,
    ]
}

enum InkFont {

    // MARK: Space Grotesk

    static func screenTitle() -> Font {
        .custom(InkFontFamily.spaceGroteskBold, size: 27, relativeTo: .largeTitle)
    }

    static func groupHeader() -> Font {
        .custom(InkFontFamily.spaceGroteskBold, size: 11, relativeTo: .caption2)
    }

    static func rowTitle() -> Font {
        .custom(InkFontFamily.spaceGroteskMedium, size: 15, relativeTo: .subheadline)
    }

    static func rowTitleCompact() -> Font {
        .custom(InkFontFamily.spaceGroteskMedium, size: 14, relativeTo: .subheadline)
    }

    static func label() -> Font {
        .custom(InkFontFamily.spaceGroteskMedium, size: 13, relativeTo: .footnote)
    }

    // MARK: JetBrains Mono — all numerals / durations / counts / dates

    static func mono(_ size: CGFloat, weight: InkMonoWeight = .regular) -> Font {
        .custom(weight.psName, size: size, relativeTo: .footnote)
    }

    // MARK: Hanken Grotesk — body / meta copy

    static func meta(_ size: CGFloat = 13) -> Font {
        .custom(InkFontFamily.hankenRegular, size: size, relativeTo: .footnote)
    }

    static func body(_ size: CGFloat = 15) -> Font {
        .custom(InkFontFamily.hankenRegular, size: size, relativeTo: .body)
    }

    static func bodyMedium(_ size: CGFloat = 15) -> Font {
        .custom(InkFontFamily.hankenMedium, size: size, relativeTo: .body)
    }

    // MARK: Tracking constants
    static let screenTitleTracking: CGFloat = -0.6
    static let groupHeaderTracking: CGFloat = 0.8
}

// MARK: - Convenience Text modifiers (font + tracking + case + color)

extension Text {
    /// Space Grotesk Bold, -0.6 tracking, primary text color. Screen titles.
    func inkScreenTitle() -> some View {
        self.font(InkFont.screenTitle())
            .tracking(InkFont.screenTitleTracking)
            .foregroundStyle(InkColor.textPrimary)
    }

    /// Space Grotesk Bold caps, +0.8 tracking. Group headers.
    func inkGroupHeader(color: Color = InkColor.textSecondary) -> some View {
        self.font(InkFont.groupHeader())
            .tracking(InkFont.groupHeaderTracking)
            .textCase(.uppercase)
            .foregroundStyle(color)
    }

    /// Space Grotesk Medium 15. Row titles.
    func inkRowTitle(compact: Bool = false, completed: Bool = false) -> some View {
        self.font(compact ? InkFont.rowTitleCompact() : InkFont.rowTitle())
            .strikethrough(completed)
            .foregroundStyle(InkColor.textPrimary)
    }

    /// Hanken meta copy in secondary color.
    func inkMeta(color: Color = InkColor.textSecondary) -> some View {
        self.font(InkFont.meta())
            .foregroundStyle(color)
    }

    /// JetBrains Mono numerals / dates / counts.
    func inkMono(size: CGFloat = 12,
                 weight: InkMonoWeight = .regular,
                 color: Color = InkColor.textSecondary) -> some View {
        self.font(InkFont.mono(size, weight: weight))
            .foregroundStyle(color)
    }
}
