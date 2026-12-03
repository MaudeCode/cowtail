import SwiftUI
import XCTest
@testable import Cowtail

@MainActor
final class HostedMessagesTests: XCTestCase {
    func testInboxRowsSayWhoSentThemAndWhichAreUnread() throws {
        let screen = try host(NavigationStack { MessagesView(filter: .constant(MailboxFilter())) })
        defer { screen.close() }
        let rows = ["message-doorbell", "message-backup"].map { "row.message.\($0)" }
        screen.assertVisible(rows)
        screen.assertVerticalOrder(rows)
        // A message with no title leads with its body.
        let doorbell = try XCTUnwrap(screen.element(rows[0])?.accessibilityLabel)
        XCTAssertTrue(doorbell.hasPrefix("Doorbell, Unread, "), doorbell)
        XCTAssertTrue(doorbell.hasSuffix(", Someone is at the front door."), doorbell)
        XCTAssertEqual(screen.element(rows[1])?.accessibilityLabel?.hasPrefix("Backups, "), true)
    }

    func testAnItemsRowNamesItsItemsStatus() throws {
        let screen = try host(NavigationStack { MessagesView(filter: .constant(MailboxFilter())) })
        defer { screen.close() }
        screen.assertLabel(containing: "Needs you", for: "row.message.message-approval")
        screen.assertLabel(containing: "In progress", for: "row.message.message-memory")
    }

    func testMutingAMessagesSenderOffersAnUndoThatUnmutesIt() throws {
        let mailbox = UITestScenario.fixtureMailbox(.inboxPopulated)
        let screen = try host(NavigationStack { MessageDetailView(id: "message-doorbell") }, mailbox: mailbox)
        defer { screen.close() }
        let mute = "button.sender.mute.doorbell"
        screen.assertLabel("Mute Doorbell", for: mute)

        try screen.activate(mute)
        screen.assertLabel("Doorbell muted", for: "text.sender.undo")
        screen.assertLabel("Unmute Doorbell", for: mute)

        try screen.activate("button.sender.undo")
        screen.assertGone("text.sender.undo")
        screen.assertLabel("Mute Doorbell", for: mute)
    }

    func testAnItemsMessageCarriesTheItemsActions() throws {
        let screen = try host(NavigationStack { MessageDetailView(id: "message-approval") })
        defer { screen.close() }
        screen.assertVisible([
            "text.message.title", "text.item.standing", "area.item.actions", "button.item.approve.approval-ingress",
        ])
    }

    private func host(_ content: some View, mailbox: MailboxStore? = nil) throws -> HostedScreen {
        try HostedScreen(content
            .environment(mailbox ?? UITestScenario.fixtureMailbox(.inboxPopulated))
            .environment(UITestScenario.fixtureStore(.inboxPopulated))
            .environmentObject(UniversalLinkRouter.makeForTesting()))
    }
}
