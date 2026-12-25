import SwiftUI
import TallyxCore

// MARK: - Adaptive Color Helper

extension Color {
    /// Build an adaptive `Color` that resolves to `inkDark` in dark mode and
    /// `inkLight` in light mode via a dynamic `UIColor` closure. Reuses the
    /// existing `Color(hex:)` init (see `Extensions/Color+Hex.swift`).
    init(inkDark: String, inkLight: String) {
        self = Color(UIColor { trait in
            UIColor(Color(hex: trait.userInterfaceStyle == .dark ? inkDark : inkLight))
        })
    }
}

// MARK: - Ink Semantic Color Tokens
//
// Single, diff-able source of truth for the Ink palette. Dark values are
// authoritative from the spec; light values are the derived warm-paper
// equivalents (plan §3). All tokens are adaptive `Color`s.

enum InkColor {

    // MARK: Surfaces
    static let canvas             = Color(inkDark: "#14161D", inkLight: "#F4F2EC")
    static let cardSurface        = Color(inkDark: "#1E2129", inkLight: "#FFFFFF")
    static let cardSurfaceElevated = Color(inkDark: "#262A34", inkLight: "#FBFAF6")
    static let hairline           = Color(inkDark: "#3E4450", inkLight: "#E2DED4")
    static let durationPillBg     = Color(inkDark: "#2A2E38", inkLight: "#ECE8DE")

    // MARK: Text
    static let textPrimary        = Color(inkDark: "#ECEEF2", inkLight: "#1B1D24")
    static let textSecondary      = Color(inkDark: "#8A909E", inkLight: "#6A6F7B")
    static let textMuted          = Color(inkDark: "#6E7585", inkLight: "#9A9FA9")

    // MARK: Priority left-rule
    static let priorityHigh       = Color(inkDark: "#E0594A", inkLight: "#C8432F")
    static let priorityMedium     = Color(inkDark: "#E0B23A", inkLight: "#C28A12")
    static let priorityLow        = Color(inkDark: "#5FB97E", inkLight: "#3E9A5E")
    /// Faint neutral rule for `.none` priority (plan §3 decision: render a faint
    /// rule, not nothing, to keep the row left-edge rhythm consistent). The
    /// per-mode opacity is baked into `priorityNone` itself.
    static let priorityNone       = Color(inkDark: "#3E4450", inkLight: "#E2DED4")
    static let priorityNoneOpacity: Double = 0.5

    // MARK: Accents
    static let flagInactiveOutline = Color(inkDark: "#3E4450", inkLight: "#CFC9BC")
    static let effortBarFilled     = Color(inkDark: "#D7DBE2", inkLight: "#3A3D45")
    static let effortBarEmpty      = Color(inkDark: "#363B45", inkLight: "#D9D4C8")
    static let durationPillText    = Color(inkDark: "#C3C8D2", inkLight: "#4A4E58")
    static let checkboxStroke      = Color(inkDark: "#3E4450", inkLight: "#CFC9BC")
    static let checkboxFilled      = Color(inkDark: "#3E4450", inkLight: "#CFC9BC")
    static let checkboxCheck       = Color(inkDark: "#14161D", inkLight: "#FFFFFF")

    /// Gold flag/accent. `flagActive` is the fixed gold; `accent` is read from
    /// the user-tunable `appearance.accentColor` AppStorage, defaulting to gold.
    static let flagActive          = Color(inkDark: "#E8B43C", inkLight: "#C8941E")

    // MARK: Group-header label colors
    static let groupOverdue        = Color(inkDark: "#E06A5A", inkLight: "#C8432F")
    static let groupToday          = Color(inkDark: "#5FB97E", inkLight: "#3E9A5E")
    static let groupLater          = Color(inkDark: "#9098A6", inkLight: "#6A6F7B")

    // MARK: App accent (FAB / submit / tints)
    /// Default gold. Reads `appearance.accentColor` from UserDefaults so non-View
    /// code can resolve it; falls back to Ink gold `#E8B43C` (plan §2 decision).
    static let accentGoldHex = "#E8B43C"
    static var accent: Color {
        let hex = UserDefaults.standard.string(forKey: "appearance.accentColor") ?? accentGoldHex
        return Color(hex: hex.isEmpty ? accentGoldHex : hex)
    }

    // MARK: Reactive accent (Environment)
    //
    // `accent` (static, above) reads UserDefaults directly and CANNOT be observed
    // by SwiftUI, so views using it don't re-render when the swatch changes. The
    // reactive path is `@Environment(\.inkAccent)`, driven from ContentView via an
    // `@AppStorage` binding. Views should read `inkAccent`; the static `accent`
    // remains only for non-View / launch-default contexts.

    // MARK: Priority -> rule color

    /// The priority left-rule color for a task priority. `.none` returns the
    /// faint neutral rule already pre-dimmed via `priorityNoneOpacity` at the
    /// call site (use `priorityRuleColor(_:)` + `priorityRuleOpacity(_:)`).
    static func priorityRuleColor(for priority: Priority) -> Color {
        switch priority {
        case .high:   return priorityHigh
        case .medium: return priorityMedium
        case .low:    return priorityLow
        case .none:   return priorityNone
        }
    }

    /// Base opacity for the priority rule (before any completed-state dimming).
    static func priorityRuleBaseOpacity(for priority: Priority) -> Double {
        priority == .none ? priorityNoneOpacity : 1.0
    }

    // MARK: Project / category / tag dots (dark-brightened)

    /// Adaptive dot color for a stored category/tag hex. In dark mode the hue is
    /// brightened (toward ~0.82 brightness, saturation clamped to ≤0.75) for
    /// legibility on the dark canvas; in light mode the stored hex is used as-is
    /// (deepened slightly only if very bright). Plan §3.
    static func projectDot(forHex hex: String?) -> Color {
        let safeHex = (hex?.isEmpty == false) ? hex! : "#808080"
        return Color(UIColor { trait in
            let base = UIColor(Color(hex: safeHex))
            if trait.userInterfaceStyle == .dark {
                return Self.brightenForDark(base)
            } else {
                return Self.deepenForLightIfNeeded(base)
            }
        })
    }

    private static func brightenForDark(_ color: UIColor) -> UIColor {
        var h: CGFloat = 0, s: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        guard color.getHue(&h, saturation: &s, brightness: &b, alpha: &a) else { return color }
        let newB = max(b, 0.82)
        let newS = min(s, 0.75)
        return UIColor(hue: h, saturation: newS, brightness: newB, alpha: a)
    }

    private static func deepenForLightIfNeeded(_ color: UIColor) -> UIColor {
        var h: CGFloat = 0, s: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        guard color.getHue(&h, saturation: &s, brightness: &b, alpha: &a) else { return color }
        guard b > 0.85 else { return color }
        return UIColor(hue: h, saturation: s, brightness: b * 0.90, alpha: a)
    }
}

// MARK: - Reactive accent EnvironmentValue

/// SwiftUI-observable app accent. Default is the Ink gold (`accentGoldHex`).
/// `ContentView` overrides this with the live `@AppStorage("appearance.accentColor")`
/// value so every view that reads `@Environment(\.inkAccent)` re-renders the moment
/// the user picks a new swatch in Appearance settings.
private struct InkAccentKey: EnvironmentKey {
    static let defaultValue: Color = Color(hex: InkColor.accentGoldHex)
}

extension EnvironmentValues {
    var inkAccent: Color {
        get { self[InkAccentKey.self] }
        set { self[InkAccentKey.self] = newValue }
    }
}
