import XCTest

/// Apple's accessibility audit on Inbox, Activity, an item page, Settings and sign-in: every control's hit region
/// is at least 44 × 44 pt, and all text follows Dynamic Type. The audit misreports a few labels that do follow it;
/// each is named in a `SizeCheckedLabel` list, and the size checks measure every label on those lists.
@MainActor
final class AccessibilityAuditTests: XCTestCase {
    func testInboxPassesTheHitRegionAndDynamicTypeAudit() throws {
        let app = AppLaunching.configuredApp(scenario: "inbox_populated")
        app.launch()
        XCTAssertTrue(app.element("row.message.message-doorbell").waitForExistence(timeout: 10))

        try app.auditAccessibility(sizeChecked: SizeCheckedLabel.inbox)
    }

    func testInboxLabelsGrowToTheLargestTextSize() {
        assertGrowth(of: SizeCheckedLabel.inbox) { size in
            let app = AppLaunching.configuredApp(scenario: "inbox_populated", textSize: size)
            app.launch()
            XCTAssertTrue(app.element("section.inbox.day").waitForExistence(timeout: 10))
            return app
        }
    }

    func testActivityPassesTheHitRegionAndDynamicTypeAudit() throws {
        let app = AppLaunching.configuredApp(scenario: "inbox_populated", startTab: "activity")
        app.launch()
        XCTAssertTrue(app.element("row.item.alert-crashloop").waitForExistence(timeout: 10))

        try app.auditAccessibility(sizeChecked: SizeCheckedLabel.activity)
    }

    func testActivityLabelsGrowToTheLargestTextSize() {
        assertGrowth(of: SizeCheckedLabel.activity) { size in
            let app = AppLaunching.configuredApp(scenario: "inbox_populated", startTab: "activity", textSize: size)
            app.launch()
            // Loaded: this line pushes the rows down when it appears.
            XCTAssertTrue(app.staticTexts["3 need you"].waitForExistence(timeout: 10))
            return app
        }
    }

    func testItemPagePassesTheHitRegionAndDynamicTypeAudit() throws {
        let app = AppLaunching.configuredApp(scenario: "inbox_populated", startTab: "activity")
        app.launch()
        let row = app.element("row.item.alert-crashloop")
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        row.tap()
        XCTAssertTrue(app.element("text.item.title").waitForExistence(timeout: 10))

        try app.auditAccessibility(sizeChecked: SizeCheckedLabel.item)
    }

    func testItemActionLabelsGrowToTheLargestTextSize() {
        assertGrowth(of: SizeCheckedLabel.item) { size in
            let app = AppLaunching.configuredApp(scenario: "inbox_populated", startTab: "activity", textSize: size)
            app.launch()
            // Loaded: this line pushes the rows down when it appears.
            XCTAssertTrue(app.staticTexts["3 need you"].waitForExistence(timeout: 10))
            app.scrolledTo("row.item.alert-crashloop").tap()
            XCTAssertTrue(app.element("text.item.title").waitForExistence(timeout: 10))
            return app
        }
    }

    /// The audit lets a 30 pt control through, so the item's icon actions hold Apple's 44 pt minimum here.
    func testItemIconActionsAreAtLeast44PointsSquare() {
        let app = AppLaunching.configuredApp(scenario: "inbox_populated", startTab: "activity")
        app.launch()
        let row = app.element("row.item.alert-crashloop")
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        row.tap()

        for action in ["button.item.snooze.alert-crashloop", "button.reader.actions"] {
            let button = app.buttons[action]
            XCTAssertTrue(button.waitForExistence(timeout: 10), action)
            XCTAssertGreaterThanOrEqual(button.frame.width, 44, action)
            XCTAssertGreaterThanOrEqual(button.frame.height, 44, action)
        }
        app.buttons["button.reader.actions"].tap()
        for action in ["retry", "mark-noise", "escalate"] {
            let button = app.buttons["button.item.\(action).alert-crashloop"]
            XCTAssertTrue(button.waitForExistence(timeout: 10), action)
            XCTAssertGreaterThanOrEqual(button.frame.height, 44, action)
            XCTAssertGreaterThanOrEqual(button.frame.width, 44, action)
        }
    }

    func testSettingsPassesTheHitRegionAudit() throws {
        let app = AppLaunching.configuredApp(scenario: "notifications_ready", startTab: "settings")
        app.launch()
        XCTAssertTrue(app.element("settings.page.account").waitForExistence(timeout: 10))

        try app.auditAccessibility(for: .hitRegion)
    }

    func testSignInPassesTheHitRegionAndDynamicTypeAudit() throws {
        let app = AppLaunching.configuredApp(scenario: "signed_out_with_oidc")
        app.launch()
        XCTAssertTrue(app.buttons["button.sign-in.oidc"].waitForExistence(timeout: 10))

        try app.auditAccessibility()
    }

    /// Measures each label at two text sizes. Text that stops growing before the larger one measures the same at
    /// both, give or take rounding in the frame, so a label has to gain more than 2 pt.
    private func assertGrowth(
        of labels: [SizeCheckedLabel],
        launchedAt launch: (TextSize) -> XCUIApplication
    ) {
        var drawn: [[TextSize: CGFloat]] = labels.map { _ in [:] }
        for size in Set(labels.flatMap { [$0.smaller, $0.larger] }) {
            let app = launch(size)
            for (index, label) in labels.enumerated() where [label.smaller, label.larger].contains(size) {
                var element = app.element(label.identifier)
                if !element.exists {
                    element = app.scrolledTo(label.identifier)
                }
                XCTAssertTrue(element.exists, "\(label.identifier) at \(size)")
                drawn[index][size] = element.exists ? label.length(element) : 0
            }
        }
        for (label, lengths) in zip(labels, drawn) {
            XCTAssertGreaterThan(lengths[label.larger] ?? 0, (lengths[label.smaller] ?? 0) + 2, label.identifier)
        }
    }
}

/// A label that follows Dynamic Type but that the audit can report, because the audit enlarges the text of the
/// running screen and looks for the same label again. The audit lets it through; `assertGrowth` measures it instead.
private struct SizeCheckedLabel: Sendable {
    /// The element that is measured.
    let identifier: String
    /// The text the audit reports, where it names a label without that identifier.
    var text: String?
    var smaller = TextSize.accessibility4
    var larger = TextSize.accessibility5
    /// The side its text alone decides: a control's height has a minimum of its own.
    var length: @MainActor @Sendable (XCUIElement) -> CGFloat = { $0.frame.height }

    /// A slow app has not redrawn these when the audit reads them again.
    static let inbox = [
        Self(identifier: "button.inbox.briefing", text: "Briefing"),
        Self(identifier: "button.inbox.mark-all-read"),
        Self(identifier: "section.inbox.day"),
    ]

    /// Enlargement pushes a heading and its count off screen or behind the tab bar, and a slow app has not
    /// redrawn History. History's only frame is its row's, as tall as the icon, so Cluster stands for it: the
    /// same line in `ActivityView` draws both titles.
    static let activity = [
        Self(identifier: "text.activity.cluster", text: "History"),
        Self(identifier: "section.Needs you"),
        Self(identifier: "section.Needs you.detail"),
        Self(identifier: "section.Hermes is on it"),
        Self(identifier: "section.Hermes is on it.detail"),
    ]

    /// At the largest size the bar has room for one button, so Actions replaces Snooze and More.
    static let item = [
        Self(
            identifier: "button.item.snooze.alert-crashloop",
            smaller: .accessibility3,
            larger: .accessibility4,
            length: { $0.frame.width }
        ),
        Self(
            identifier: "button.reader.actions",
            text: "More",
            smaller: .accessibility3,
            larger: .accessibility4,
            length: { $0.frame.width }
        ),
        Self(identifier: "button.reader.actions"),
    ]
}

extension XCUIApplication {
    /// Fails once per issue, naming the element, which the audit's own failure leaves out. Only a Dynamic Type
    /// issue on a `sizeChecked` label is let through.
    fileprivate func auditAccessibility(
        for types: XCUIAccessibilityAuditType = [.hitRegion, .dynamicType],
        sizeChecked: [SizeCheckedLabel] = [],
        file: StaticString = #filePath,
        line: UInt = #line
    ) throws {
        try performAccessibilityAudit(for: types) { issue in
            let element = issue.element
            let isSizeChecked = sizeChecked.contains { label in
                label.identifier == element?.identifier || (label.text != nil && label.text == element?.label)
            }
            if issue.auditType == .dynamicType, isSizeChecked {
                return true
            }
            XCTFail(
                "\(issue.compactDescription): \(element?.elementType.rawValue ?? 0) "
                    + "id=\(element?.identifier ?? "") label=\(element?.label ?? "") frame=\(element?.frame ?? .zero)",
                file: file,
                line: line
            )
            return true
        }
    }
}
