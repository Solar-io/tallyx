import XCTest
@testable import Tallyx

final class ThirdPartyLicencesTests: XCTestCase {
    func testTheAppBundleCarriesTheLicenceTexts() {
        let text = ThirdPartyLicencesView.paragraphs().joined(separator: "\n\n")
        XCTAssertTrue(text.contains("swift: supabase-swift "))
        XCTAssertTrue(text.contains("font: Space Grotesk (SIL OFL 1.1)"))
        XCTAssertTrue(text.contains("Permission is hereby granted"))
    }
}
