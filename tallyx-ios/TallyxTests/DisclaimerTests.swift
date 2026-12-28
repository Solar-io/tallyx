import XCTest
@testable import Tallyx

final class DisclaimerTests: XCTestCase {
    private var allText: String { Disclaimer.sections.map { $0.formal + " " + $0.light }.joined(separator: " ") }

    func testHasTheFiveTermsThatApplyToTheApp() {
        XCTAssertEqual(
            Disclaimer.sections.map(\.title),
            ["No warranty.", "No support.", "Your data and backups.", "Privacy.", "Limitation of liability."]
        )
        XCTAssertEqual(Disclaimer.acceptance, "By using Tallyx, you accept these terms.")
        XCTAssertEqual(Disclaimer.acceptedKey, "txDisclaimerAccepted")
    }

    /// The iPhone app has an in-app report, an automatic backup inside the app, and sends no usage information.
    func testClaimsMatchTheIPhoneApp() {
        XCTAssertTrue(allText.contains("The iPhone app keeps backup copies by itself inside the app"))
        XCTAssertTrue(allText.contains("Backup files are not encrypted."))
        XCTAssertTrue(allText.contains("Tallyx sends no usage information."))
        XCTAssertTrue(allText.contains("\"Report a problem\" (Settings, About) sends your report to us in official builds"))
        XCTAssertTrue(allText.contains("A report you choose to send carries what you write, your email address if you type one, the app version, your platform and, unless you untick them, the type and code location of recent errors, not their messages."))
        XCTAssertFalse(allText.contains("every night"))
    }
}
