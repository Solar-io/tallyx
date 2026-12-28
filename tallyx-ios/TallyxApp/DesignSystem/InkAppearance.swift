import SwiftUI
import UIKit

// MARK: - Ink Appearance (Chunk H — global UIKit appearance proxies)
//
// Configures the process-wide `UINavigationBar` / `UITabBar` appearances and the
// global tint so every `NavigationStack` bar, refresh control, and system control
// adopts the Ink palette + typography. Called once from `TallyxApp.init()`.
//
// All colors use dynamic `UIColor` closures (adaptive light/dark), mirroring the
// `Color(inkDark:inkLight:)` pattern in InkColor.swift, so both schemes render
// Ink without re-running configure(). The bar over scrolled rows (standard + compact)
// is opaque; at rest (scrollEdge) it is clear, or it would cover the large title.

enum InkAppearance {

    // MARK: Dynamic UIColor helpers (adaptive, hex-driven)

    /// Adaptive `UIColor` resolving to `darkHex` in dark mode, `lightHex` in light.
    private static func ink(_ darkHex: String, _ lightHex: String) -> UIColor {
        UIColor { trait in
            UIColor(Color(hex: trait.userInterfaceStyle == .dark ? darkHex : lightHex))
        }
    }

    private static var canvas: UIColor        { ink("#14161D", "#F4F2EC") }
    private static var cardSurface: UIColor    { ink("#1E2129", "#FFFFFF") }
    private static var textPrimary: UIColor    { ink("#ECEEF2", "#1B1D24") }
    private static var textSecondary: UIColor  { ink("#8A909E", "#6A6F7B") }
    private static var hairline: UIColor       { ink("#3E4450", "#E2DED4") }

    /// The user-tunable app accent (gold default), read the same way as
    /// `InkColor.accent` so the tint stays in sync with the swatch picker.
    private static var accent: UIColor {
        let hex = UserDefaults.standard.string(forKey: "appearance.accentColor") ?? "#E8B43C"
        return UIColor(Color(hex: hex.isEmpty ? "#E8B43C" : hex))
    }

    // MARK: Fonts (custom Ink faces with system fallback)

    /// Space Grotesk Bold at `size`, falling back to a bold system font if the
    /// custom face is unavailable (defensive — fonts are bundled in Chunk A).
    private static func titleFont(_ size: CGFloat) -> UIFont {
        UIFont(name: "SpaceGrotesk-Bold", size: size)
            ?? .systemFont(ofSize: size, weight: .bold)
    }

    private static func labelFont(_ size: CGFloat) -> UIFont {
        UIFont(name: "SpaceGrotesk-Medium", size: size)
            ?? .systemFont(ofSize: size, weight: .medium)
    }

    // MARK: Configure

    /// Apply the Ink appearance to navigation bars, tab bars, refresh controls,
    /// and the global window tint. Idempotent; safe to call once at launch.
    static func configure() {
        configureNavigationBar()
        configureTabBar()
        configureRefreshControl()
    }

    private static func configureNavigationBar() {
        let appearance = UINavigationBarAppearance()
        appearance.configureWithOpaqueBackground()
        appearance.backgroundColor = canvas
        appearance.shadowColor = hairline

        let large: [NSAttributedString.Key: Any] = [
            .foregroundColor: textPrimary,
            .font: titleFont(27),
        ]
        let inline: [NSAttributedString.Key: Any] = [
            .foregroundColor: textPrimary,
            .font: titleFont(17),
        ]
        appearance.largeTitleTextAttributes = large
        appearance.titleTextAttributes = inline

        // NOTE: We intentionally do NOT set a bar-button `tintColor` or an accent
        // `buttonAppearance` here. The UIKit appearance proxy bakes its values once
        // at launch and FREEZES bar-button color until relaunch, which made the
        // toolbar filter icon ignore live accent changes. Instead, the bar-button
        // tint is governed reactively by SwiftUI's `.tint(accent)` applied at the
        // ContentView root, so the filter icon / back chevron update immediately.
        // We only restyle the bar-button FONT (not color) to keep Ink typography.
        let buttonAppearance = UIBarButtonItemAppearance()
        buttonAppearance.normal.titleTextAttributes = [
            .font: labelFont(16),
        ]
        appearance.buttonAppearance = buttonAppearance
        appearance.doneButtonAppearance = buttonAppearance

        // At rest the bar is clear. Since iOS 26 the large title of a page that scrolls is drawn beneath the
        // bar's background, so an opaque one leaves an empty gap where the title belongs. The page behind has
        // the same canvas colour, and the opaque bar takes over as soon as rows scroll under it.
        let atRest = appearance.copy()
        atRest.configureWithTransparentBackground()

        let proxy = UINavigationBar.appearance()
        proxy.standardAppearance = appearance
        proxy.scrollEdgeAppearance = atRest
        proxy.compactAppearance = appearance
        // Do NOT pin `proxy.tintColor` to the accent — that would override SwiftUI's
        // reactive `.tint`. Leaving it unset lets the live `.tint(accent)` win.
    }

    private static func configureTabBar() {
        // The app uses a custom VStack tab bar (MainTabView), but any system
        // UITabBar (and the bar metrics) should still read Ink, per plan R7.
        let appearance = UITabBarAppearance()
        appearance.configureWithOpaqueBackground()
        appearance.backgroundColor = cardSurface
        appearance.shadowColor = hairline

        let itemAppearance = UITabBarItemAppearance()
        itemAppearance.normal.iconColor = textSecondary
        itemAppearance.normal.titleTextAttributes = [
            .foregroundColor: textSecondary,
            .font: labelFont(11),
        ]
        itemAppearance.selected.iconColor = textPrimary
        itemAppearance.selected.titleTextAttributes = [
            .foregroundColor: textPrimary,
            .font: labelFont(11),
        ]
        appearance.stackedLayoutAppearance = itemAppearance
        appearance.inlineLayoutAppearance = itemAppearance
        appearance.compactInlineLayoutAppearance = itemAppearance

        let proxy = UITabBar.appearance()
        proxy.standardAppearance = appearance
        proxy.scrollEdgeAppearance = appearance
        proxy.tintColor = textPrimary
        proxy.unselectedItemTintColor = textSecondary
    }

    private static func configureRefreshControl() {
        UIRefreshControl.appearance().tintColor = accent
    }
}
