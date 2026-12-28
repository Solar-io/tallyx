import SwiftUI

// MARK: - Ink View Modifiers
//
// Chunk A provides the canvas + list-container modifiers used by later chunks.
// Navigation/tab-bar UIKit appearance proxies (`inkNavigationChrome`) land in
// Chunk H; a no-op-safe stub is provided here so callers compile.

extension View {
    /// Sets the Ink canvas background behind a screen and ignores safe area
    /// appropriately.
    func inkCanvas() -> some View {
        self.background(InkColor.canvas.ignoresSafeArea())
    }

    /// Wraps content as an Ink list container (canvas bg, hides default
    /// scroll/list background so Ink cards sit on the canvas).
    func inkListContainer() -> some View {
        self
            // the + button stands over the bottom of the list: the last row scrolls clear of it
            .contentMargins(.bottom, 56, for: .scrollContent)
            .scrollContentBackground(.hidden)
            .background(InkColor.canvas.ignoresSafeArea())
    }
}
