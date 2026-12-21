import XCTest
@testable import CowtailKit

final class MailboxAPITests: XCTestCase {
    func testAMessageListSendsTheFilterAndKeepsTheServersRowsAndUnreadCount() async throws {
        let transport = RecordingTransport(routes: ["GET /api/me/messages": .init(json: """
        {
          "ok": true, "badge": 4, "historyPending": true, "nextCursor": "page-2",
          "highlights": [{"lane":"attention","ids":["m1"]}],
          "messages": [{
            "id": "m1", "source": {"slug": "doorbell", "displayName": "Doorbell"},
            "title": "Someone is at the front door.", "hasTitle": false,
            "bodyPreview": "Someone is at the front door.", "receivedAt": 1795521600000,
            "unread": true, "itemId": "item-1", "itemStatus": "needs_you", "receivedDate": "2026-11-24",
            "brief": {"kind":"decision","lane":"attention","summary":"Unlock the front door?","impact":"Unlocks the entrance."}
          }]
        }
        """)])

        let page = try await CowtailAPI(transport: transport).fetchMessages(
            MailboxFilter(senderSlug: "doorbell", scope: .unread, search: " door "),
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
            itemID: "item-1",
            itemStatus: .needsYou,
            receivedDate: "2026-11-24",
            brief: .init(kind: .decision, lane: .attention, summary: "Unlock the front door?", impact: "Unlocks the entrance.")
        )])
        XCTAssertEqual(page.highlights, [.init(lane: .attention, ids: ["m1"])])
        XCTAssertEqual(page.unreadCount, 4)
        XCTAssertTrue(page.historyPending)
        XCTAssertEqual(page.nextCursor, "page-2")
    }

    func testNeedsYouAsksForStandingWithoutRestrictingReadState() async throws {
        let transport = RecordingTransport(routes: ["GET /api/me/messages": .init(
            json: #"{"ok":true,"messages":[],"badge":0,"historyPending":false}"#
        )])
        _ = try await CowtailAPI(transport: transport).fetchMessages(
            MailboxFilter(scope: .needsYou), cursor: nil, limit: 40, sessionToken: "session"
        )
        XCTAssertEqual(transport.requests.map(\.request.path), ["/api/me/messages?status=needs_you&limit=40"])
    }

    func testAnUndoSendsTheRevisionItReversesAndKeepsTheSavedService() async throws {
        let transport = RecordingTransport(routes: ["PUT /api/me/notification-preferences/services/backups": .init(json: """
        {"ok": true, "service": {
          "slug": "backups", "displayName": "Backups", "revision": 5,
          "notificationsEnabled": true, "allowUrgentWhileMuted": true, "mode": "all",
          "alertOnce": false, "alertOnceOffered": false, "notificationCount": 0, "resendCount": 0,
          "muteOptions": []
        }}
        """)])

        let saved = try await CowtailAPI(transport: transport).setSenderPreference(
            slug: "backups",
            field: .notificationsEnabled,
            enabled: true,
            end: nil,
            workload: nil,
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

    func testATimedMuteSendsHowLongAndKeepsTheServersEndAndChoices() async throws {
        let transport = RecordingTransport(routes: ["PUT /api/me/notification-preferences/services/backups": .init(json: """
        {"ok": true, "service": {
          "slug": "backups", "displayName": "Backups", "revision": 6,
          "notificationsEnabled": false, "allowUrgentWhileMuted": true, "mode": "urgent_only",
          "alertOnce": false, "alertOnceOffered": false, "notificationCount": 0, "resendCount": 0,
          "mutedUntil": 1795561200000,
          "muteOptions": [{"duration": "morning", "until": 1795561200000}, {"duration": "indefinite"}]
        }}
        """)])

        let saved = try await CowtailAPI(transport: transport).setSenderPreference(
            slug: "backups",
            field: .notificationsEnabled,
            enabled: false,
            end: .after(.morning),
            workload: nil,
            expectedRevision: nil,
            sessionToken: "session"
        )

        let sent = try XCTUnwrap(transport.requests("PUT /api/me/notification-preferences/services/backups").first)
        XCTAssertEqual(
            try JSONSerialization.jsonObject(with: sent.body) as? [String: AnyHashable],
            ["field": "notificationsEnabled", "enabled": false, "duration": "morning"]
        )
        let morning = Date(timeIntervalSince1970: 1_795_561_200)
        XCTAssertEqual(saved.mutedUntil, morning)
        XCTAssertEqual(saved.muteOptions, [MuteOption(duration: .morning, until: morning), MuteOption(duration: .indefinite)])
    }

    func testAnUndoneUnmuteSendsTheEndItPutsBack() async throws {
        let transport = RecordingTransport(routes: ["PUT /api/me/notification-preferences/services/backups": .init(json: """
        {"ok": true, "service": {
          "slug": "backups", "displayName": "Backups", "revision": 7,
          "notificationsEnabled": false, "allowUrgentWhileMuted": true, "mode": "urgent_only",
          "alertOnce": false, "alertOnceOffered": false, "notificationCount": 0, "resendCount": 0,
          "mutedUntil": 1795561200000, "muteOptions": []
        }}
        """)])

        _ = try await CowtailAPI(transport: transport).setSenderPreference(
            slug: "backups",
            field: .notificationsEnabled,
            enabled: false,
            end: .at(Date(timeIntervalSince1970: 1_795_561_200)),
            workload: nil,
            expectedRevision: 6,
            sessionToken: "session"
        )

        let sent = try XCTUnwrap(transport.requests("PUT /api/me/notification-preferences/services/backups").first)
        XCTAssertEqual(
            try JSONSerialization.jsonObject(with: sent.body) as? [String: AnyHashable],
            ["field": "notificationsEnabled", "enabled": false, "mutedUntil": 1_795_561_200_000, "expectedRevision": 6]
        )
    }

    func testAMessagePageKeepsHowTheServerSaysItWasDelivered() async throws {
        let transport = RecordingTransport(routes: ["GET /api/me/messages/m1": .init(json: """
        {"ok": true, "message": {
          "id": "m1", "source": {"slug": "backups", "displayName": "Backups"},
          "title": "Done", "hasTitle": true, "bodyPreview": "Done", "receivedAt": 1795521600000,
          "unread": false, "body": "Done", "links": [],
          "delivery": {"outcome": "suppressed", "reason": "source_muted"}
        }}
        """)])

        let detail = try await CowtailAPI(transport: transport).fetchMessage(id: "m1", sessionToken: "session")

        XCTAssertEqual(detail?.delivery, MailboxDelivery(outcome: .suppressed, reason: .sourceMuted))
    }

    func testTheServiceListAsksTheServerToSortAndKeepsItsCounts() async throws {
        let transport = RecordingTransport(routes: ["GET /api/me/notification-preferences/services": .init(json: """
        {"ok": true, "services": [{
          "slug": "alertmanager", "displayName": "Alertmanager", "revision": 2,
          "notificationsEnabled": true, "allowUrgentWhileMuted": true, "mode": "all",
          "alertOnce": true, "alertOnceOffered": true, "notificationCount": 14, "resendCount": 6,
          "muteOptions": []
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
          "alertOnce": true, "alertOnceOffered": true, "notificationCount": 14, "resendCount": 6,
          "muteOptions": []
        }}
        """)])

        let saved = try await CowtailAPI(transport: transport).setSenderPreference(
            slug: "alertmanager",
            field: .alertOnce,
            enabled: true,
            end: nil,
            workload: nil,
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

    func testAWorkloadMuteSendsItsKeyAndReadsTheWorkloadTheServerSaved() async throws {
        let transport = RecordingTransport(routes: ["PUT /api/me/notification-preferences/services/alertmanager": .init(json: """
        {"ok": true, "service": {
          "slug": "alertmanager", "displayName": "Alertmanager", "revision": 2,
          "notificationsEnabled": true, "allowUrgentWhileMuted": true, "mode": "all",
          "alertOnce": false, "alertOnceOffered": false, "notificationCount": 0, "resendCount": 0,
          "muteOptions": [{"duration": "indefinite"}],
          "mutedWorkloads": [{"key": "/media/deployment/transcoder", "name": "media/transcoder", "notificationsEnabled": false}]
        }, "workload": {"key": "/media/deployment/transcoder", "name": "media/transcoder", "notificationsEnabled": false}}
        """)])

        let saved = try await CowtailAPI(transport: transport).setSenderPreference(
            slug: "alertmanager",
            field: .notificationsEnabled,
            enabled: false,
            end: nil,
            workload: "/media/deployment/transcoder",
            expectedRevision: nil,
            sessionToken: "session"
        )

        let sent = try XCTUnwrap(transport.requests("PUT /api/me/notification-preferences/services/alertmanager").first)
        XCTAssertEqual(
            try JSONSerialization.jsonObject(with: sent.body) as? [String: AnyHashable],
            ["field": "notificationsEnabled", "enabled": false, "workload": "/media/deployment/transcoder"]
        )
        let media = Workload(key: "/media/deployment/transcoder", name: "media/transcoder", notificationsEnabled: false)
        XCTAssertEqual(saved.mutedWorkloads, [media])
        XCTAssertEqual(saved.savedWorkload, media)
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
                end: nil,
                workload: nil,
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

extension MailboxAPITests {
    func testAMessagePageKeepsItsItemsStatusAndAMessageWithoutAnItemHasNone() async throws {
        let message = { (id: String, item: String) in """
        {"ok": true, "message": {
          "id": "\(id)", "source": {"slug": "hermes", "displayName": "Hermes"},
          "title": "Done", "hasTitle": true, "bodyPreview": "Done", "receivedAt": 1795521600000,
          "unread": false, "body": "Done", "links": [], "delivery": {"outcome": "sent"}\(item)
        }}
        """ }
        let transport = RecordingTransport(routes: [
            "GET /api/me/messages/m1": .init(json: message("m1", #", "itemId": "i1", "itemStatus": "handled""#)),
            "GET /api/me/messages/m2": .init(json: message("m2", "")),
        ])
        let api = CowtailAPI(transport: transport)

        let handled = try await api.fetchMessage(id: "m1", sessionToken: "session")
        let direct = try await api.fetchMessage(id: "m2", sessionToken: "session")

        XCTAssertEqual(handled?.message.itemStatus, .handled)
        XCTAssertNil(direct?.message.itemStatus)
    }
}
