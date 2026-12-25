import XCTest
@testable import Tallyx
import TallyxCore

/// Unit tests for `SettingsView.formatVersion(version:build:)` — the pure
/// formatter behind the About-row version label. Guarantees it renders
/// `"<version> (<build>)"` and degrades gracefully instead of force-unwrapping.
final class SettingsVersionTests: XCTestCase {

    func testAboutLinksOpenThePublicPages() {
        XCTAssertEqual(Configuration.websiteURL.absoluteString, "https://tallyx.io")
        XCTAssertEqual(Configuration.privacyPolicyURL.absoluteString, "https://tallyx.io/privacy/")
    }

    func testFormatsVersionAndBuild() {
        XCTAssertEqual(SettingsView.formatVersion(version: "1.0.0", build: "2"), "1.0.0 (2)")
    }

    func testMissingBuildReturnsBareVersion() {
        XCTAssertEqual(SettingsView.formatVersion(version: "1.2.3", build: nil), "1.2.3")
        XCTAssertEqual(SettingsView.formatVersion(version: "1.2.3", build: "  "), "1.2.3")
    }

    func testMissingVersionFallsBackToDash() {
        XCTAssertEqual(SettingsView.formatVersion(version: nil, build: nil), "—")
        XCTAssertEqual(SettingsView.formatVersion(version: "", build: nil), "—")
    }

    func testTrimsWhitespace() {
        XCTAssertEqual(SettingsView.formatVersion(version: " 1.0.0 ", build: " 2 "), "1.0.0 (2)")
    }
}
