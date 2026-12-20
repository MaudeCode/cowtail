import XCTest

@MainActor
final class MessageFlowTests: XCTestCase {
    func testFullSwipeReadsAMessageOnlyOnce() {
        let app = AppLaunching.configuredApp(scenario: "inbox_populated")
        app.launch()
        let row = app.element("row.message.message-doorbell")
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        XCTAssertTrue(row.label.contains("Unread"))
        let original = row.frame
        app.fullSwipe(row)
        expectation(for: NSPredicate(format: "NOT (label CONTAINS 'Unread')"), evaluatedWith: row)
        waitForExpectations(timeout: 10)
        XCTAssertEqual(row.frame.height, original.height, accuracy: 0.5)
        XCTAssertEqual(row.frame.minY, original.minY, accuracy: 0.5)

        app.fullSwipe(row)
        XCTAssertTrue(app.buttons["Mark as unread"].waitForExistence(timeout: 10))
        XCTAssertFalse(row.label.contains("Unread"))
    }
}
