import XCTest

@MainActor
final class ActivityFlowTests: XCTestCase {
    func testALongPressShowsTheItemsActionsThenItsAlertCalls() {
        let app = AppLaunching.configuredApp(scenario: "inbox_populated", startTab: "activity")
        app.launch()

        let row = app.element("row.item.alert-crashloop")
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        row.press(forDuration: 1.2)

        let labels = ["Acknowledge", "Snooze", "Retry investigation", "Mark as noise", "Escalate"]
        let tops = labels.map { label -> CGFloat in
            let button = app.buttons[label]
            XCTAssertTrue(button.waitForExistence(timeout: 10), label)
            return button.frame.minY
        }
        XCTAssertEqual(tops, tops.sorted(), "menu out of order")
        // A menu over the inbox, not the item page's action area, which has the same names.
        XCTAssertFalse(app.element("screen.item-detail").exists)
    }

    func testAFullTrailingSwipeAcknowledgesTheItem() {
        let app = AppLaunching.configuredApp(scenario: "inbox_populated", startTab: "activity")
        app.launch()

        let rowID = "row.item.alert-crashloop"
        let row = app.element(rowID)
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        app.fullSwipe(row)

        // Acknowledged, it no longer needs the owner.
        assertOrder(in: app, "section.Hermes is on it", rowID)
    }

    func testAFullTrailingSwipeOnAnApprovalTakesNoAction() {
        let app = AppLaunching.configuredApp(scenario: "inbox_populated", startTab: "activity")
        app.launch()

        let row = app.element("row.item.approval-ingress")
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        app.fullSwipe(row)

        // The swipe stops on Snooze, which opens nothing until it is tapped.
        XCTAssertTrue(app.buttons["button.item.snooze.approval-ingress"].waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["button.snooze.4h"].exists)
        XCTAssertTrue(row.exists)
    }

    func testALeadingSwipeApprovesAndMovesTheItemOutOfNeedsYou() {
        let app = AppLaunching.configuredApp(scenario: "inbox_populated", startTab: "activity")
        app.launch()

        let rowID = "row.item.approval-ingress"
        let row = app.element(rowID)
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        app.revealSwipeActions(on: row, toward: .leading)
        let approve = app.buttons["button.item.approve.approval-ingress"]
        XCTAssertTrue(approve.waitForExistence(timeout: 10))
        XCTAssertEqual(approve.label, "Approve")
        approve.tap()

        assertOrder(in: app, "section.Hermes is on it", rowID)
    }

    func testAPickedSnoozeMovesTheItemIntoUpcoming() {
        let app = AppLaunching.configuredApp(scenario: "inbox_populated", startTab: "activity")
        app.launch()

        let rowID = "row.item.alert-crashloop"
        let row = app.element(rowID)
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        app.revealSwipeActions(on: row, toward: .trailing)
        let snooze = app.buttons["button.item.snooze.alert-crashloop"]
        XCTAssertTrue(snooze.waitForExistence(timeout: 10))
        snooze.tap()
        let fourHours = app.buttons["button.snooze.4h"]
        XCTAssertTrue(fourHours.waitForExistence(timeout: 10))
        fourHours.tap()

        // Upcoming starts below the first screen of the list.
        _ = app.scrolledTo("section.Upcoming")
        assertOrder(in: app, "section.Upcoming", rowID)
    }

    func testALeadingSwipeUnsnoozesTheItemBackToTheInbox() {
        let app = AppLaunching.configuredApp(scenario: "inbox_populated", startTab: "activity")
        app.launch()

        XCTAssertTrue(app.element("section.Needs you").waitForExistence(timeout: 10))
        let rowID = "row.item.alert-osdfull"
        let row = app.scrolledTo(rowID)
        XCTAssertTrue(row.exists)
        app.revealSwipeActions(on: row, toward: .leading)
        let unsnooze = app.buttons["button.item.unsnooze.alert-osdfull"]
        XCTAssertTrue(unsnooze.waitForExistence(timeout: 10))
        XCTAssertEqual(unsnooze.label, "Unsnooze")
        unsnooze.tap()

        // The seeded server returns an item that needs the owner to Needs you.
        assertOrder(in: app, rowID, "section.Hermes is on it")
    }

    func testColdOfflineLaunchShowsCachedInboxAndRetry() {
        let app = AppLaunching.configuredApp(scenario: "inbox_cached_offline", startTab: "activity")
        app.launch()

        XCTAssertTrue(app.element("text.stale.as-of").waitForExistence(timeout: 10))
        XCTAssertTrue(app.element("row.item.approval-ingress").exists)
        XCTAssertTrue(app.buttons["button.stale.retry"].exists)
        XCTAssertFalse(app.element("empty.activity.all-clear").exists)

        let screenshot = XCTAttachment(screenshot: app.screenshot())
        screenshot.name = "Inbox restored offline"
        screenshot.lifetime = .keepAlways
        add(screenshot)
    }

    /// Read both frames from the same rendered layout, even during an animated section change.
    private func assertOrder(in app: XCUIApplication, _ first: String, _ second: String) {
        let ordered = NSPredicate { _, _ in
            guard let snapshot = try? app.snapshot() else { return false }
            var pending = [snapshot]
            var top: CGFloat?
            var bottom: CGFloat?
            while let element = pending.popLast() {
                if element.identifier == first {
                    top = element.frame.minY
                }
                if element.identifier == second {
                    bottom = element.frame.minY
                }
                if let top, let bottom {
                    return top < bottom
                }
                pending.append(contentsOf: element.children)
            }
            return false
        }
        expectation(for: ordered, evaluatedWith: nil)
        waitForExpectations(timeout: 10)
    }
}
