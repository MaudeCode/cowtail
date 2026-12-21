import SwiftUI
import XCTest
@testable import Cowtail

@MainActor
final class HostedItemsTests: XCTestCase {
    func testKnownAlertLinkShowsItsItem() throws {
        let screen = try alertLink("/alerts/alert-1", scenario: .alertDeepLinkKnown)
        defer { screen.close() }
        screen.assertVisible(["screen.item-detail", "text.item.title"])
        XCTAssertEqual(screen.element("text.item.title")?.accessibilityLabel, "KubePodCrashLooping")
        XCTAssertTrue(screen.hasLabel("View alert on the web", traits: .link))
    }

    func testUnknownAlertLinkShowsMissingItem() throws {
        let screen = try alertLink("/alerts/missing-alert", scenario: .alertDeepLinkMissing)
        defer { screen.close() }
        screen.assertVisible(["screen.item-missing"])
    }

    func testTimelineShowsEventsAfterDetailsAndFix() throws {
        let screen = try host(.item("alert-replicas"))
        defer { screen.close() }
        let events = ["created", "repeated", "dispatched", "hermes_update", "notified", "action_taken", "state_changed", "resolved"]
        let sections = ["Details", "Fix", "Timeline", "Past occurrences"].map { "section.\($0)" }
        screen.assertVisible(["screen.item-detail", "row.prior-occurrence.alert-replicas-prior-1"]
            + events.map { "event.\($0)" } + sections)
        screen.assertVerticalOrder(sections)
    }

    func testEvidenceStartsCollapsedAndOpensToItsSteps() throws {
        let screen = try host(.item("alert-replicas"))
        defer { screen.close() }
        screen.assertVisible(["event.hermes_update"])
        let step = "1 · Read the replica's last termination state"
        XCTAssertFalse(screen.hasLabel(step))
        try screen.activateButton("Evidence · 2 steps")
        XCTAssertTrue(screen.hasLabel(step))
    }

    func testUploadedSourceIconUsesSourceName() throws {
        let screen = try host(.item("done-deploy"))
        defer { screen.close() }
        screen.assertVisible(["icon.source.image"])
        XCTAssertEqual(screen.element("icon.source.image")?.accessibilityLabel, "Deployer")
    }

    func testFallbackSourceIconUsesSourceName() throws {
        let screen = try host(.item("alert-replicas"))
        defer { screen.close() }
        screen.assertVisible(["icon.source.symbol"])
        XCTAssertEqual(screen.element("icon.source.symbol")?.accessibilityLabel, "Alertmanager")
    }

    func testActionsArePinnedAboveTabBar() throws {
        let router = UniversalLinkRouter.shared
        router.openItem("alert-crashloop")
        defer { router.openActivity() }
        let screen = try HostedScreen(ContentView()
            .environment(UITestScenario.fixtureStore(.inboxPopulated))
            .environment(UITestScenario.fixtureMailbox(.inboxPopulated))
            .environmentObject(router))
        defer { screen.close() }
        let actions = ["button.item.ack.alert-crashloop", "button.item.snooze.alert-crashloop", "button.reader.actions"]
        screen.assertVisible(["area.item.actions"] + actions)
        // On cold launch the buttons appear before UIKit lays out the tab bar.
        var barFrame: CGRect?
        XCTAssertTrue(HostedScreen.waitUntil {
            guard let frame = screen.firstView(ofType: UITabBar.self)?.accessibilityFrame,
                  !frame.isEmpty, frame.minY > 0 else { return false }
            barFrame = frame
            return true
        })
        let tabTop = try XCTUnwrap(barFrame).minY
        let area = try XCTUnwrap(screen.element("area.item.actions"))
        for action in actions {
            let frame = try XCTUnwrap(screen.element(action)?.accessibilityFrame)
            XCTAssertTrue(area.accessibilityFrame.intersects(frame))
            XCTAssertGreaterThanOrEqual(frame.width, 44, action)
            XCTAssertGreaterThanOrEqual(frame.height, 44, action)
            XCTAssertLessThanOrEqual(frame.maxY, tabTop)
        }
    }

    func testPickingSnoozeMovesItemIntoUpcoming() throws {
        let store = UITestScenario.fixtureStore(.inboxPopulated)
        let screen = try HostedScreen(NavigationStack { ItemDestinationView(route: .item("alert-crashloop")) }
            .environment(store)
            .task { await store.refresh() })
        defer { screen.close() }
        try screen.activate("button.item.snooze.alert-crashloop")
        try screen.activate("button.snooze.4h")
        screen.assertGone("button.snooze.4h")
        XCTAssertTrue(store.inbox?.upcoming.contains { $0.id == "alert-crashloop" } == true)
    }

    private func host(_ route: AppRoute, scenario: UITestScenario.Name = .inboxPopulated) throws -> HostedScreen {
        let store = UITestScenario.fixtureStore(scenario)
        return try HostedScreen(NavigationStack { ItemDestinationView(route: route) }.environment(store))
    }

    private func alertLink(_ path: String, scenario: UITestScenario.Name) throws -> HostedScreen {
        let router = UniversalLinkRouter.makeForTesting()
        XCTAssertTrue(router.handle(try XCTUnwrap(AppConfig.resolvePublicURL(from: path))))
        let route = try XCTUnwrap(router.activityPath.last)
        return try host(route, scenario: scenario)
    }
}
