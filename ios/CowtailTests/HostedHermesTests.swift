import SwiftUI
import XCTest
@testable import Cowtail

@MainActor
final class HostedHermesTests: XCTestCase {
    func testHermesShowsItsHeaderAndOrdersSections() throws {
        let screen = try HostedScreen(NavigationStack { HermesView() }
            .environment(UITestScenario.fixtureStore(.inboxPopulated)))
        defer { screen.close() }

        let sections = [
            "Platforms", "Cron", "Cron incidents", "Kanban", "Budget",
            "Runbook · services", "Runbook · diagnostics", "Run · Restart script runner", "Recent answers",
        ].map { "section.\($0)" }
        let ordered = ["text.hermes.model"] + sections
        screen.assertVisible(["chip.hermes.heartbeat"] + ordered)
        XCTAssertEqual(screen.element("text.hermes.model")?.accessibilityLabel, "opus-5.5 · anthropic")
        screen.assertVerticalOrder(ordered)
    }

    func testConfirmingRunbookPromptShowsOutput() throws {
        let screen = try HostedScreen(NavigationStack { HermesView() }
            .environment(UITestScenario.fixtureStore(.inboxPopulated)))
        defer { screen.close() }
        screen.assertVisible(["button.runbook.gateway-restart"])
        XCTAssertTrue(screen.hasLabel("Asks to confirm"))
        try screen.activate("button.runbook.gateway-restart")
        try screen.confirmAlert(title: "Restart Hermes gateway", message: "Restart the Hermes gateway?", action: "Run")
        screen.assertVisible(["section.Run · Restart Hermes gateway", "text.run.output", "row.hermes.run.run-3"])
        // The box shows from the run list, and its output only once the run's detail has loaded.
        screen.assertLabel(containing: "/dev/nvme0n1p2  916G", for: "text.run.output")
    }

    func testCronIncidentOpensItsItem() throws {
        let screen = try HostedScreen(NavigationStack {
            HermesView()
                .navigationDestination(for: AppRoute.self) { route in
                    ItemDestinationView(route: route)
                }
        }.environment(UITestScenario.fixtureStore(.inboxPopulated)))
        defer { screen.close() }
        try screen.activate("row.hermes.incident.backup-verify-sig")
        screen.assertVisible(["screen.item-detail", "text.item.title"])
        screen.assertLabel("Nightly backup verify failed", for: "text.item.title")
    }
}
