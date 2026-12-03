import XCTest
@testable import CowtailKit

final class MailboxAPITests: XCTestCase {
    func testAMessageListSendsTheFilterAndKeepsTheServersRowsAndUnreadCount() async throws {
        let transport = RecordingTransport(routes: ["GET /api/me/messages": .init(json: """
        {
          "ok": true, "badge": 4, "historyPending": true, "nextCursor": "page-2",
          "messages": [{
            "id": "m1", "source": {"slug": "doorbell", "displayName": "Doorbell"},
            "title": "Someone is at the front door.", "hasTitle": false,
            "bodyPreview": "Someone is at the front door.", "receivedAt": 1795521600000,
            "unread": true, "itemId": "item-1"
          }]
        }
        """)])

        let page = try await CowtailAPI(transport: transport).fetchMessages(
            MailboxFilter(senderSlug: "doorbell", unreadOnly: true, search: " door "),
            cursor: "page-1",
            limit: 40,
            sessionToken: "session"
        )

        XCTAssertEqual(transport.requests("GET /api/me/messages").map(\.request.path), [
            "/api/me/messages?source=doorbell&unread=true&q=door&cursor=page-1&limit=40",
        ])
        XCTAssertEqual(page.messages, [MailboxMessage(
            id: "m1",
            sender: MessageSender(slug: "doorbell", name: "Doorbell"),
            title: "Someone is at the front door.",
            hasTitle: false,
            bodyPreview: "Someone is at the front door.",
            receivedAt: Date(timeIntervalSince1970: 1_795_521_600),
            unread: true,
            itemID: "item-1"
        )])
        XCTAssertEqual(page.unreadCount, 4)
        XCTAssertTrue(page.historyPending)
        XCTAssertEqual(page.nextCursor, "page-2")
    }

    func testAnUndoSendsTheRevisionItReversesAndKeepsTheSavedService() async throws {
        let transport = RecordingTransport(routes: ["PUT /api/me/notification-preferences/services/backups": .init(json: """
        {"ok": true, "service": {
          "slug": "backups", "displayName": "Backups", "revision": 5,
          "notificationsEnabled": true, "allowUrgentWhileMuted": true, "mode": "all",
          "alertOnce": false, "alertOnceOffered": false, "notificationCount": 0, "resendCount": 0
        }}
        """)])

        let saved = try await CowtailAPI(transport: transport).setSenderPreference(
            slug: "backups",
            field: .notificationsEnabled,
            enabled: true,
            expectedRevision: 4,
            sessionToken: "session"
        )

        let sent = try XCTUnwrap(transport.requests("PUT /api/me/notification-preferences/services/backups").first)
        XCTAssertEqual(
            try JSONSerialization.jsonObject(with: sent.body) as? [String: AnyHashable],
            ["field": "notificationsEnabled", "enabled": true, "expectedRevision": 4]
        )
        XCTAssertEqual(saved, SenderPreference(
            sender: MessageSender(slug: "backups", name: "Backups"),
            revision: 5,
            notificationsEnabled: true,
            allowUrgentWhileMuted: true,
            mode: .all
        ))
    }

    func testTheServiceListAsksTheServerToSortAndKeepsItsCounts() async throws {
        let transport = RecordingTransport(routes: ["GET /api/me/notification-preferences/services": .init(json: """
        {"ok": true, "services": [{
          "slug": "alertmanager", "displayName": "Alertmanager", "revision": 2,
          "notificationsEnabled": true, "allowUrgentWhileMuted": true, "mode": "all",
          "alertOnce": true, "alertOnceOffered": true, "notificationCount": 14, "resendCount": 6
        }]}
        """)])

        let services = try await CowtailAPI(transport: transport).fetchSenderPreferences(
            sort: .notifications,
            sessionToken: "session"
        )

        XCTAssertEqual(transport.requests("GET /api/me/notification-preferences/services").map(\.request.path), [
            "/api/me/notification-preferences/services?sort=notifications",
        ])
        XCTAssertEqual(services, [SenderPreference(
            sender: MessageSender(slug: "alertmanager", name: "Alertmanager"),
            revision: 2,
            notificationsEnabled: true,
            allowUrgentWhileMuted: true,
            mode: .all,
            alertOnce: true,
            alertOnceOffered: true,
            notificationCount: 14,
            resendCount: 6
        )])
    }

    func testAlertOnceIsSentAsItsOwnSwitch() async throws {
        let transport = RecordingTransport(routes: ["PUT /api/me/notification-preferences/services/alertmanager": .init(json: """
        {"ok": true, "service": {
          "slug": "alertmanager", "displayName": "Alertmanager", "revision": 3,
          "notificationsEnabled": true, "allowUrgentWhileMuted": true, "mode": "all",
          "alertOnce": true, "alertOnceOffered": true, "notificationCount": 14, "resendCount": 6
        }}
        """)])

        let saved = try await CowtailAPI(transport: transport).setSenderPreference(
            slug: "alertmanager",
            field: .alertOnce,
            enabled: true,
            expectedRevision: nil,
            sessionToken: "session"
        )

        let sent = try XCTUnwrap(transport.requests("PUT /api/me/notification-preferences/services/alertmanager").first)
        XCTAssertEqual(
            try JSONSerialization.jsonObject(with: sent.body) as? [String: AnyHashable],
            ["field": "alertOnce", "enabled": true]
        )
        XCTAssertTrue(saved.alertOnce)
    }

    /// A refusal rolls the switch back; anything else makes the store ask the server what it saved.
    func testAStaleUndoIsARefusalInTheServersWords() async {
        let transport = RecordingTransport(routes: ["PUT /api/me/notification-preferences/services/backups": .init(
            status: .conflict,
            json: #"{"ok": false, "error": "This service changed since then."}"#
        )])

        do {
            _ = try await CowtailAPI(transport: transport).setSenderPreference(
                slug: "backups",
                field: .notificationsEnabled,
                enabled: true,
                expectedRevision: 4,
                sessionToken: "session"
            )
            XCTFail("The stale undo was accepted")
        } catch CowtailAPIError.refused(let message) {
            XCTAssertEqual(message, "This service changed since then.")
        } catch {
            XCTFail("The stale undo was not a refusal: \(error)")
        }
    }
}
