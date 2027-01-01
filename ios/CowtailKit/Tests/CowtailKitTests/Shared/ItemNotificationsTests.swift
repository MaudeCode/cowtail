import Foundation
import HTTPTypes
import OpenAPIRuntime
import UserNotifications
import XCTest
@testable import CowtailKit

final class ItemNotificationsTests: XCTestCase {
    private func actions(_ category: String) -> [UNNotificationAction] {
        ItemNotifications.categories().first { $0.identifier == category }?.actions ?? []
    }

    func testRegistersEveryItemCategoryTheServerSendsWithItsActions() {
        XCTAssertEqual(
            Set(ItemNotifications.categories().map(\.identifier)),
            ["ITEM_APPROVAL", "ITEM_APPROVAL_AUTH", "ITEM_QUESTION", "ITEM_ACK", "ITEM_NOTICE", "MAILBOX", "MAILBOX_BATCH"]
        )
        XCTAssertTrue(ItemNotifications.categories().allSatisfy { $0.options.contains(.customDismissAction) })
        XCTAssertEqual(actions("MAILBOX").map(\.title), ["Mark as Read", "Mute Sender for 1h"])
        XCTAssertEqual(actions("MAILBOX_BATCH").map(\.title), ["Mark Batch as Read"])
        // Every item category snoozes, and acknowledges when its sender waits for a response.
        XCTAssertEqual(actions("ITEM_APPROVAL").map(\.title), ["Approve", "Deny", "Acknowledge", "Snooze 1h"])
        XCTAssertEqual(actions("ITEM_APPROVAL_AUTH").map(\.title), ["Approve", "Deny", "Acknowledge", "Snooze 1h"])
        XCTAssertEqual(actions("ITEM_ACK").map(\.title), ["Mark as Read", "Acknowledge", "Snooze 1h"])
        XCTAssertEqual(actions("ITEM_NOTICE").map(\.title), ["Mark as Read", "Snooze 1h"])

        let reply = actions("ITEM_QUESTION")
        XCTAssertEqual(reply.map(\.title), ["Reply", "Mark as Read", "Acknowledge", "Snooze 1h"])
        XCTAssertEqual((reply.first as? UNTextInputNotificationAction)?.textInputButtonTitle, "Send")
    }

    func testApprovalAuthenticationAndSenderChangesAreProtected() {
        let authenticated = ItemNotifications.categories()
            .flatMap { category in
                category.actions
                    .filter { $0.options.contains(.authenticationRequired) }
                    .map { "\(category.identifier) \($0.title)" }
            }
            .sorted()
        XCTAssertEqual(authenticated, ["ITEM_APPROVAL_AUTH Approve", "ITEM_APPROVAL_AUTH Deny", "MAILBOX Mute Sender for 1h"])
        // Each answer tells the server whether its category asked for Face ID.
        XCTAssertEqual(
            ["ITEM_APPROVAL_AUTH", "ITEM_APPROVAL", "ITEM_ACK"].map { ItemNotifications.authenticated(categoryIdentifier: $0) },
            [true, false, nil]
        )
    }

    func testEachActionPostsItsBodyToTheItemActionsEndpoint() async throws {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        struct Case {
            let action: ItemNotifications.Action
            var replyText: String?
            let body: [String: AnyHashable]
        }
        let cases = [
            Case(action: .approve, body: ["type": "approve"]),
            Case(action: .deny, body: ["type": "deny"]),
            Case(action: .acknowledge, body: ["type": "ack"]),
            Case(action: .snooze, body: ["type": "snooze", "until": 1_800_003_600_000]),
            Case(action: .reply, replyText: "  Rebalance now ", body: ["type": "reply", "text": "Rebalance now"]),
        ]

        for testCase in cases {
            let action = testCase.action
            let replyText = testCase.replyText
            let expected = testCase.body
            let transport = RecordingTransport(routes: ["POST /api/me/items/item-1/actions": .init(json: Self.actedItem)])
            let request = try XCTUnwrap(
                ItemNotifications.request(actionIdentifier: action.rawValue, replyText: replyText, now: now)
            )

            _ = try await CowtailAPI(transport: transport).performItemAction(
                itemID: "item-1",
                request: request,
                authenticated: ItemNotifications.authenticated(categoryIdentifier: "ITEM_APPROVAL"),
                sessionToken: "session-token"
            )

            let sent = try XCTUnwrap(transport.requests.first)
            XCTAssertEqual(transport.requests.count, 1)
            XCTAssertEqual(sent.request.method, .post)
            // An answer from an approval category names whether it asked for Face ID.
            XCTAssertEqual(sent.request.path, "/api/me/items/item-1/actions?authenticated=false", "\(action)")
            XCTAssertEqual(sent.request.headerFields[.authorization], "Bearer session-token")
            XCTAssertEqual(
                try JSONSerialization.jsonObject(with: sent.body) as? [String: AnyHashable],
                expected,
                "\(action)"
            )
        }
    }

    @MainActor
    func testOpeningAPushOpensExactlyWhatItAnnounced() {
        // Each push, then the tab it opens and that tab's path.
        let cases: [([String: String], (AppTab, [AppRoute]))] = [
            (["mailboxMessageId": "message-1", "itemId": "item-1"], (.inbox, [.message("message-1")])),
            (["itemId": "item-1", "alertId": "alert-1"], (.activity, [.item("item-1")])),
            (["type": "item_batch", "batchId": "batch-1"], (.inbox, [.batch("batch-1")])),
            (["type": "item_batch"], (.inbox, [])),
        ]
        for (userInfo, (tab, path)) in cases {
            let router = UniversalLinkRouter.makeForTesting()
            router.openRoundup(RoundupRoute(from: "2026-04-10", to: "2026-04-10"))

            XCTAssertTrue(router.handleNotification(userInfo: userInfo), "\(userInfo)")
            XCTAssertEqual(router.selectedTab, tab, "\(userInfo)")
            XCTAssertEqual(tab == .inbox ? router.inboxPath : router.activityPath, path, "\(userInfo)")
        }
    }

    @MainActor
    func testTappingAPushOpensThePageItsSenderMarkedAndReadsItsMessage() async throws {
        let page = "https://forge.example.com/epics/7?tab=runs"
        let tap = try await respond(openURL: page)

        XCTAssertEqual(tap.opened, [page])
        // Returning to Cowtail shows the message.
        XCTAssertEqual(UniversalLinkRouter.shared.selectedTab, .inbox)
        XCTAssertEqual(UniversalLinkRouter.shared.inboxPath, [.message("msg-1")])
        XCTAssertEqual(tap.reads, 1)
    }

    @MainActor
    func testAPageTheSystemCannotOpenLeavesTheMessageOnScreenWithNoNotice() async throws {
        let tap = try await respond(openURL: "https://forge.example.com/epics/7", systemOpens: false)

        XCTAssertEqual(tap.opened.count, 1)
        XCTAssertEqual(UniversalLinkRouter.shared.inboxPath, [.message("msg-1")])
        XCTAssertEqual(tap.posted, [])
    }

    @MainActor
    func testAPageOnCowtailsOwnSiteOpensInTheAppAndReadsTheMessage() async throws {
        for scheme in ["https", "http"] {
            let tap = try await respond(openURL: "\(scheme)://cowtail.example.com/incidents/incident-1")

            XCTAssertEqual(tap.opened, [], scheme)
            XCTAssertEqual(UniversalLinkRouter.shared.selectedTab, .activity, scheme)
            XCTAssertEqual(UniversalLinkRouter.shared.activityPath, [.incident("incident-1")], scheme)
            XCTAssertEqual(tap.reads, 1, scheme)
        }
    }

    @MainActor
    func testAPageThatIsNotAWebPageOpensOnlyTheMessage() async throws {
        let tap = try await respond(openURL: "forge://epics/7")

        XCTAssertEqual(tap.opened, [])
        XCTAssertEqual(UniversalLinkRouter.shared.inboxPath, [.message("msg-1")])
    }

    @MainActor
    func testDismissingAPushOrItsReadButtonNeverOpensItsPage() async throws {
        for action in [UNNotificationDismissActionIdentifier, ItemNotifications.read] {
            let response = try await respond(openURL: "https://forge.example.com/epics/7", action: action)

            XCTAssertEqual(response.reads, 1, action)
            XCTAssertEqual(response.opened, [], action)
            XCTAssertEqual(UniversalLinkRouter.shared.inboxPath, [], action)
        }
    }

    func testATapAnEmptyReplyOrAnotherActionSendsNothing() {
        let now = Date()
        XCTAssertNil(ItemNotifications.request(actionIdentifier: UNNotificationDefaultActionIdentifier, replyText: nil, now: now))
        XCTAssertNil(ItemNotifications.request(actionIdentifier: ItemNotifications.Action.reply.rawValue, replyText: "  ", now: now))
    }
}

private extension ItemNotificationsTests {
    /// What a response had done by the time the app told iOS it was finished with it.
    struct Handled {
        /// The URLs the system was asked to open.
        let opened: [String]
        /// How many requests marked the message read.
        let reads: Int
        let posted: [LocalNotification]
    }

    /// Answers a push that names a page, as iOS delivers the answer, while the server is out of
    /// reach.
    @MainActor
    func respond(
        openURL: String,
        action: String = UNNotificationDefaultActionIdentifier,
        systemOpens: Bool = true
    ) async throws -> Handled {
        AppSessionManager.shared.store(
            AppAuthSession(token: "session", userID: "owner", expiresAt: .distantFuture),
            provider: "Pocket ID"
        )
        UniversalLinkRouter.shared.applyUITestStartupSelection(startScreen: nil, deepLinkURL: nil)
        addTeardownBlock { @MainActor in
            AppSessionManager.shared.resetForUITesting()
            UniversalLinkRouter.shared.applyUITestStartupSelection(startScreen: nil, deepLinkURL: nil)
        }
        let read = "PUT /api/me/messages/msg-1/read"
        let transport = RecordingTransport(routes: [read: .init(failure: URLError(.notConnectedToInternet))])
        let center = FakeNotificationCenter()
        var opened: [String] = []
        let notifications = NotificationManager(
            api: CowtailAPI(transport: transport),
            notificationCenter: center,
            openURL: { url in
                opened.append(url.absoluteString)
                return systemOpens
            }
        )
        let push = try NotificationAnswerTests.notification(
            categoryIdentifier: ItemNotifications.Category.notice,
            userInfo: ["itemId": "item-1", "mailboxMessageId": "msg-1", "openUrl": openURL]
        )

        let response = try NotificationAnswerTests.response(to: push, action: action)
        _ = await NotificationAnswerTests.respond(notifications, to: response)

        return await Handled(opened: opened, reads: transport.requests(read).count, posted: center.posted)
    }

    /// The server's answer to a successful item action.
    static let actedItem = """
    {"ok":true,"item":{"id":"item-1","source":"hermes",\
    "sourceInfo":{"slug":"hermes","displayName":"Hermes"},"kind":"approval","urgency":"now",\
    "state":"open","needsOwner":true,"title":"Restart ingress in edge?","body":"","links":[],\
    "context":{},"occurrenceCount":1,"actions":[{"type":"approve"},{"type":"deny"}],\
    "availableActions":[{"type":"approve"},{"type":"deny"}],\
    "createdAt":1,"updatedAt":2}}
    """
}
