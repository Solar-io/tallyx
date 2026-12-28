import SwiftUI
import XCTest
@testable import Tallyx

final class TallyxTests: XCTestCase {

    override func setUpWithError() throws {
        // Put setup code here
    }

    override func tearDownWithError() throws {
        // Put teardown code here
    }

    func testExample() throws {
        XCTAssertTrue(true)
    }
}

/// Task names in the lists at the largest text sizes.
@MainActor
final class TaskTitleLinesTests: XCTestCase {
    private let title = String(repeating: "Renew the car registration before it lapses ", count: 3)

    private func height(_ size: DynamicTypeSize, _ modifier: some ViewModifier) throws -> CGFloat {
        let view = Text(title).font(.body).modifier(modifier)
            .fixedSize(horizontal: false, vertical: true)
            .frame(width: 300)
            .environment(\.dynamicTypeSize, size)
        return try XCTUnwrap(ImageRenderer(content: view).uiImage).size.height
    }

    private struct Cut: ViewModifier {
        let lines: Int
        func body(content: Content) -> some View { content.lineLimit(lines) }
    }

    func testTheWholeNameShowsAtAccessibilitySizes() throws {
        XCTAssertGreaterThan(try height(.accessibility5, TaskTitleLines(lines: 2)), try height(.accessibility5, Cut(lines: 2)) * 2)
    }

    func testOrdinarySizesStillCutAfterTwoLines() throws {
        XCTAssertEqual(try height(.large, TaskTitleLines(lines: 2)), try height(.large, Cut(lines: 2)), accuracy: 1)
    }
}
