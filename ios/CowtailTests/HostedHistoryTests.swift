import SwiftUI
import XCTest
@testable import Cowtail

@MainActor
final class HostedHistoryTests: XCTestCase {
    func testHistoryShowsStatsAndNamedFilter() throws {
        let store = UITestScenario.fixtureStore(.inboxPopulated)
        let loaded = expectation(description: "History and statistics loaded")
        Task {
            await store.loadHistory(HistoryFilter())
            loaded.fulfill()
        }
        wait(for: [loaded], timeout: 10)
        _ = try XCTUnwrap(store.history.stats)
        let screen = try host(.inboxPopulated, store: store)
        defer { screen.close() }
        let sections = ["section.Outcomes", "section.Time to resolve"]
        screen.assertVisible(sections + ["button.history.filter", "row.history.noise-rate"])
        XCTAssertEqual(screen.element("button.history.filter")?.accessibilityLabel, "Filter")
        screen.assertVerticalOrder(sections)
    }

    func testRoundupRowOpensRoundup() throws {
        let screen = try host(.roundupPopulated, store: UITestScenario.fixtureStore(.roundupPopulated))
        defer { screen.close() }
        try screen.activate("row.history.roundup")
        screen.assertVisible(["screen.roundup", "card.roundup.summary"])
    }

    func testRemovingKindChipClearsFilter() throws {
        let store = UITestScenario.fixtureStore(.inboxPopulated)
        let screen = try host(.inboxPopulated, store: store, filter: HistoryFilter(kind: .approval))
        defer { screen.close() }

        let chip = "chip.history.kind"
        let alertID = "alert-crashloop"
        screen.assertVisible([chip])
        XCTAssertEqual(screen.element(chip)?.accessibilityLabel, "Remove filter approval")
        XCTAssertTrue(HostedScreen.waitUntil {
            store.history.stats != nil && !store.history.items.contains { $0.id == alertID }
        })

        try screen.activate(chip)
        XCTAssertTrue(HostedScreen.waitUntil {
            screen.element(chip) == nil && store.history.items.contains { $0.id == alertID }
        })
    }

    private struct HistoryStack: View {
        @State var filter: HistoryFilter

        var body: some View {
            NavigationStack {
                HistoryView(filter: $filter)
                    .navigationDestination(for: AppRoute.self) { route in
                        if case .roundup(let roundup) = route {
                            RoundupView(roundupRoute: roundup)
                        }
                    }
            }
        }
    }

    private func host(
        _ scenario: UITestScenario.Name,
        store: CowtailStore,
        filter: HistoryFilter = HistoryFilter()
    ) throws -> HostedScreen {
        let client = SeededCowtailAPI(seed: UITestScenario(named: scenario).seed.server)
        return try HostedScreen(HistoryStack(filter: filter)
            .environment(store)
            .environmentObject(UniversalLinkRouter.shared)
            .environment(\.roundupDataClient, client))
    }
}
