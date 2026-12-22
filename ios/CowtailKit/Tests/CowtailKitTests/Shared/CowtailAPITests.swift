import HTTPTypes
import OpenAPIRuntime
import XCTest
@testable import CowtailKit

final class CowtailAPITests: XCTestCase {
    func testAReadIsSentAgainAfterItsConnectionDrops() async {
        let server = RecordingTransport(routes: [
            "GET /api/auth/providers": .init(json: #"{"apple":true,"appleWeb":false,"oidc":{"name":"Pocket ID"}}"#),
        ])

        let name = try? await CowtailAPI(transport: DropsFirstConnection(server: server)).fetchOIDCProviderName()

        XCTAssertEqual(name, "Pocket ID")
    }

    func testAWriteIsNeverSentAgain() async {
        let server = RecordingTransport(routes: ["POST /api/auth/logout": .init(json: #"{"ok":true}"#)])

        try? await CowtailAPI(transport: DropsFirstConnection(server: server)).logout(sessionToken: "session")

        XCTAssertTrue(server.requests.isEmpty)
    }

    func testResponseBodyStringKeepsBackendErrorDetails() async {
        let body = HTTPBody("Apple identity token verification failed")

        let message = await CowtailAPI.responseBodyString(from: body)

        XCTAssertEqual(message, "Apple identity token verification failed")
    }

    /// The server's reply, as `GET /api/hermes/status` sends it.
    private static let hermesReply = """
    {
      "ok": true,
      "status": {
        "receivedAt": 1795521600000,
        "heartbeatMissing": false,
        "statusLevel": "amber",
        "snapshot": {
          "platforms": ["cowtail"],
          "model": "opus-5.5",
          "cronJobs": [],
          "openIncidents": [],
          "budget": {"spent": 4.2, "capped": false},
          "rateLimits": {"anthropic": "ok"}
        },
        "cronJobs": [
          {"id": "job-2", "name": "backup-verify", "schedule": "0 3 * * *", "lastStatus": "error", "failing": true},
          {"id": "job-1", "name": "roundup-digest", "schedule": "0 8 * * *", "failing": false}
        ],
        "cronJobCount": 2,
        "failingCronCount": 1,
        "incidentCount": 2,
        "kanbanBlocked": true,
        "budgetOrder": ["spent", "capped"],
        "rateLimitOrder": ["anthropic"],
        "incidents": [
          {"id": "inc-1", "jobId": "job-2", "state": "open", "jobName": "backup-verify", "itemId": "item-7", "itemTitle": "Backup failed"},
          {"id": "inc-2", "jobId": "job-gone", "state": "open"}
        ],
        "runbook": [
          {"category": "services", "scripts": [
            {"id": "gateway-restart", "name": "Restart Hermes gateway", "category": "services", "confirm": "Restart?", "confirmText": "Restart?", "needsAuth": true, "running": false}
          ]},
          {"category": "diagnostics", "scripts": [
            {"id": "disk-usage", "name": "Disk usage", "category": "diagnostics", "needsAuth": false, "running": true}
          ]}
        ]
      },
      "recentRuns": [
        {"id": "run-2", "scriptId": "disk-usage", "scriptName": "Disk usage", "status": "running", "active": true, "createdAt": 1795521600000, "startedAt": 1795521601000},
        {"id": "run-1", "scriptId": "gateway-restart", "scriptName": "Restart Hermes gateway", "itemId": "item-9", "status": "failed", "active": false, "exitCode": 1, "createdAt": 1795521500000}
      ],
      "recentAnswers": [
        {"itemId": "item-4", "title": "Rebalance?", "answer": {"type": "choose", "option": "Wait"}, "answeredAt": 1795521600000},
        {"itemId": "item-3", "title": "Restart?", "answer": {"type": "deny"}, "answeredAt": 1795521500000}
      ]
    }
    """

    func testHermesStatusKeepsTheServersLevelOrderLinksAndAnswers() async throws {
        let transport = RecordingTransport(routes: ["GET /api/hermes/status": .init(json: Self.hermesReply)])

        let status = try await CowtailAPI(transport: transport).fetchHermesStatus(sessionToken: "session")

        let heartbeat = try XCTUnwrap(status.heartbeat)
        XCTAssertEqual(heartbeat.level, .amber)
        XCTAssertEqual(heartbeat.cronJobs.map(\.id), ["job-2", "job-1"])
        XCTAssertEqual(heartbeat.cronJobs.map(\.failing), [true, false])
        XCTAssertEqual(
            [heartbeat.cronJobCount, heartbeat.failingCronCount, heartbeat.incidentCount],
            [2, 1, 2]
        )
        XCTAssertTrue(heartbeat.kanbanBlocked)
        XCTAssertEqual(heartbeat.incidents.map(\.itemID), ["item-7", nil])
        XCTAssertEqual(heartbeat.incidents.map(\.jobName), ["backup-verify", "job-gone"])
        XCTAssertEqual(
            heartbeat.budget,
            [.init(key: "spent", value: "4.2"), .init(key: "capped", value: "no")]
        )
        XCTAssertEqual(heartbeat.rateLimits, [.init(key: "anthropic", value: "ok")])
        XCTAssertEqual(status.recentAnswers.map(\.answer), [.choose("Wait"), .deny])
        XCTAssertEqual(heartbeat.runbook.map(\.category), ["services", "diagnostics"])
        XCTAssertEqual(
            heartbeat.runbook.flatMap(\.scripts),
            [
                RunbookScript(id: "gateway-restart", name: "Restart Hermes gateway", confirmText: "Restart?", needsAuth: true),
                RunbookScript(id: "disk-usage", name: "Disk usage", running: true),
            ]
        )
        XCTAssertEqual(status.recentRuns.map(\.status), [.running, .failed])
        XCTAssertEqual(status.recentRuns.map(\.exitCode), [nil, 1])
        XCTAssertEqual(status.recentRuns.map(\.itemID), [nil, "item-9"])
    }

    /// An item's detail, as `GET /api/items/:id` sends it.
    private static let itemReply = """
    {
      "ok": true,
      "item": {
        "id": "item-1", "source": "alertmanager",
        "sourceInfo": {"slug": "alertmanager", "displayName": "Alertmanager"},
        "kind": "alert", "urgency": "now", "state": "resolved", "needsOwner": false,
        "title": "KubePodCrashLooping", "body": "", "links": [], "context": {},
        "occurrenceCount": 1, "actions": [], "createdAt": 1795521600000, "updatedAt": 1795521600000
      },
      "events": [
        {
          "id": "event-1", "itemId": "item-1", "at": 1795521600000, "type": "hermes_update",
          "actor": "hermes", "payload": {"text": "Raised the limit"},
          "evidence": [
            {"step": "Read logs", "command": "kubectl logs api", "output": "OOMKilled", "at": 1795521600000},
            {"step": "Raise the limit"}
          ]
        }
      ],
      "priorOccurrences": [
        {
          "alertId": "alert-0", "firedAt": 1795435200000, "outcome": "self-resolved",
          "summary": "Node drain", "ownerDisposition": "escalated", "cause": "Node drain", "fixCommit": "7be01d4",
          "fixes": [{"description": "Cordon the node", "rootCause": "Bad disk", "commit": "7be01d4"}]
        }
      ]
    }
    """

    func testItemDetailKeepsHermesEvidenceAndPastOccurrences() async throws {
        let transport = RecordingTransport(routes: ["GET /api/items/item-1": .init(json: Self.itemReply)])

        let fetched = try await CowtailAPI(transport: transport).fetchItem(id: "item-1", sessionToken: "session")
        let detail = try XCTUnwrap(fetched)

        XCTAssertEqual(detail.events.first?.evidence, [
            EvidenceStep(step: "Read logs", command: "kubectl logs api", output: "OOMKilled"),
            EvidenceStep(step: "Raise the limit"),
        ])
        XCTAssertEqual(detail.priorOccurrences, [
            PriorOccurrence(
                alertID: "alert-0",
                firedAt: Date(timeIntervalSince1970: 1_795_435_200),
                outcome: .selfResolved,
                rootCause: nil,
                summary: "Node drain",
                cause: "Node drain",
                fixCommit: "7be01d4",
                fixes: [.init(description: "Cordon the node", rootCause: "Bad disk", commit: "7be01d4")]
            ),
        ])
    }

    func testItemGraphAsksForItsRangeAndKeepsTheThresholdAndFiring() async throws {
        let transport = RecordingTransport(routes: ["GET /api/items/item-1/graph": .init(json: """
        {
          "ok": true, "available": true, "range": "24h", "query": "container_memory_working_set_bytes",
          "from": 1795435200000, "to": 1795521600000,
          "threshold": {"op": ">=", "value": 536870912},
          "firing": {"startsAt": 1795500000000},
          "series": [{"labels": {"pod": "api-1"}, "points": [{"at": 1795500000000, "value": 6.1e8}]}]
        }
        """)])

        let fetched = try await CowtailAPI(transport: transport)
            .fetchItemGraph(itemID: "item-1", range: .oneDay, sessionToken: "session")

        XCTAssertEqual(transport.requests("GET /api/items/item-1/graph").map(\.request.path), [
            "/api/items/item-1/graph?range=24h",
        ])
        XCTAssertEqual(fetched, ItemGraph(
            range: .oneDay,
            query: "container_memory_working_set_bytes",
            from: Date(timeIntervalSince1970: 1_795_435_200),
            to: Date(timeIntervalSince1970: 1_795_521_600),
            threshold: .init(op: ">=", value: 536_870_912),
            firing: .init(start: Date(timeIntervalSince1970: 1_795_500_000)),
            series: [.init(
                labels: ["pod": "api-1"],
                points: [.init(at: Date(timeIntervalSince1970: 1_795_500_000), value: 6.1e8)]
            )]
        ))
    }

    func testMemorySnapshotKeepsItsSampleTimeAndOrderedPods() async throws {
        let transport = RecordingTransport(routes: ["GET /api/items/node/graph": .init(json: """
        {
          "ok": true, "available": true, "range": "1h", "query": "node_memory",
          "from": 1795518000000, "to": 1795521600000,
          "memory": {"usedPercent": 91.5, "sampledAt": 1795521570000, "availableBytes": 1024,
            "consumers": [{"pod":"media/jobs","bytes":512},{"pod":"data/cache","bytes":128}]},
          "series": [{"labels": {"nodename": "node-2"}, "points": [{"at": 1795521570000, "value": 91.5}]}]
        }
        """)])
        let graph = try await CowtailAPI(transport: transport)
            .fetchItemGraph(itemID: "node", range: .oneHour, sessionToken: "session")

        XCTAssertEqual(graph?.memory, .init(
            usedPercent: 91.5, sampledAt: Date(timeIntervalSince1970: 1_795_521_570), availableBytes: 1024,
            consumers: [.init(pod: "media/jobs", bytes: 512), .init(pod: "data/cache", bytes: 128)]
        ))
    }

    func testAnUnavailableItemGraphIsNoGraph() async throws {
        let transport = RecordingTransport(routes: ["GET /api/items/item-1/graph": .init(json: """
        {"ok": true, "available": false, "range": "6h", "reason": "The alert has no generator URL"}
        """)])

        let fetched = try await CowtailAPI(transport: transport)
            .fetchItemGraph(itemID: "item-1", range: .sixHours, sessionToken: "session")

        XCTAssertNil(fetched)
    }

    func testAnItemsScriptActionAndItsRunEventsKeepTheServersCalls() async throws {
        let reply = """
        {"ok":true,"item":{"id":"item-2","source":"cowtail","sourceInfo":{"slug":"cowtail","displayName":"Cowtail"},\
        "kind":"failure","urgency":"now","state":"open","needsOwner":true,"title":"Gateway is not answering","body":"",\
        "links":[],"context":{},"occurrenceCount":1,"createdAt":1,"updatedAt":2,\
        "actions":[{"type":"run","scriptId":"gateway-restart","label":"Restart Hermes gateway"}],\
        "availableActions":[{"type":"run","scriptId":"gateway-restart","label":"Restart Hermes gateway","confirmText":"Restart?","needsAuth":true}]},\
        "events":[{"id":"e-1","itemId":"item-2","at":3,"type":"run_finished","actor":"hermes",\
        "payload":{"scriptName":"Restart Hermes gateway","exitCode":0,"excerpt":"restarted"}}]}
        """
        let transport = RecordingTransport(routes: ["GET /api/items/item-2": .init(json: reply)])

        let fetched = try await CowtailAPI(transport: transport).fetchItem(id: "item-2", sessionToken: "session")
        let detail = try XCTUnwrap(fetched)

        XCTAssertEqual(
            detail.item.availableActions,
            [.run(RunbookScript(id: "gateway-restart", name: "Restart Hermes gateway", confirmText: "Restart?", needsAuth: true))]
        )
        XCTAssertEqual(detail.events.map(\.text), ["Restart Hermes gateway · exit 0\nrestarted"])
    }

    func testAnItemOffersTheActionsOnlyTheServerAdds() async throws {
        let reply = """
        {"ok":true,"item":{"id":"item-3","source":"cron","sourceInfo":{"slug":"cron","displayName":"Cron"},\
        "kind":"fyi","urgency":"today","state":"snoozed","needsOwner":false,"title":"Disk at 70%","body":"",\
        "links":[],"context":{},"occurrenceCount":1,"createdAt":1,"updatedAt":2,"snoozedUntil":3,\
        "actions":[],"availableActions":[{"type":"ack"},{"type":"unsnooze"},{"type":"read"}]},"events":[]}
        """
        let transport = RecordingTransport(routes: ["GET /api/items/item-3": .init(json: reply)])

        let fetched = try await CowtailAPI(transport: transport).fetchItem(id: "item-3", sessionToken: "session")

        XCTAssertEqual(try XCTUnwrap(fetched).item.availableActions, [.ack, .unsnooze, .read])
    }

    func testHermesStatusBeforeTheFirstHeartbeatHasNoHeartbeat() async throws {
        let transport = RecordingTransport(routes: [
            "GET /api/hermes/status": .init(json: #"{"ok": true, "status": null, "recentAnswers": []}"#),
        ])

        let status = try await CowtailAPI(transport: transport).fetchHermesStatus(sessionToken: "session")

        XCTAssertNil(status.heartbeat)
    }

    private static func itemRecord(_ id: String, snoozedUntil: Int? = nil) -> String {
        let snooze = snoozedUntil.map { #","state":"snoozed","snoozedUntil":\#($0),"needsOwnerWhenOpen":true"# } ?? #","state":"open""#
        return """
        {"id":"\(id)","source":"hermes","sourceInfo":{"slug":"hermes","displayName":"Hermes"},\
        "kind":"fyi","urgency":"today","needsOwner":false,"title":"\(id)","body":"","links":[],\
        "context":{},"occurrenceCount":1,"actions":[],"createdAt":1,"updatedAt":2\(snooze)}
        """
    }

    func testTheInboxKeepsTheServersUpcomingOrderAndReturnTimes() async throws {
        let reply = """
        {"ok":true,"counts":{"needsYou":0,"withHermes":0,"upcoming":7},\
        "needsYou":[],"withHermes":[],"badge":0,"liveItemIds":[],\
        "upcoming":[\(Self.itemRecord("later", snoozedUntil: 1_800_000_000_000)),\
        \(Self.itemRecord("sooner", snoozedUntil: 1_700_000_000_000))]}
        """
        let transport = RecordingTransport(routes: ["GET /api/items/inbox": .init(json: reply)])

        let inbox = try await CowtailAPI(transport: transport).fetchInbox(sessionToken: "session")

        XCTAssertEqual(inbox.upcoming.map(\.id), ["later", "sooner"])
        XCTAssertEqual(inbox.upcoming.map(\.snoozedUntil), [Date(timeIntervalSince1970: 1_800_000_000), Date(timeIntervalSince1970: 1_700_000_000)])
        XCTAssertEqual(inbox.upcoming.map(\.needsOwnerWhenOpen), [true, true])
        XCTAssertEqual(inbox.counts.upcoming, 7)
    }

    func testAnInboxFromAServerBeforeUpcomingHasNoUpcomingItems() async throws {
        let reply = """
        {"ok":true,"counts":{"needsYou":1,"withHermes":0},\
        "needsYou":[\(Self.itemRecord("open"))],"withHermes":[],"badge":1,"liveItemIds":["open"]}
        """
        let transport = RecordingTransport(routes: ["GET /api/items/inbox": .init(json: reply)])

        let inbox = try await CowtailAPI(transport: transport).fetchInbox(sessionToken: "session")

        XCTAssertEqual(inbox.upcoming, [])
        XCTAssertEqual(inbox.counts.upcoming, 0)
        XCTAssertEqual(inbox.needsYou.map(\.id), ["open"])
    }

    func testTheInboxCarriesTheServersBadgeAndLiveItems() async throws {
        let reply = """
        {"ok":true,"counts":{"needsYou":0,"withHermes":1,"upcoming":0},\
        "needsYou":[],"withHermes":[\(Self.itemRecord("today-fyi"))],"upcoming":[],\
        "badge":3,"liveItemIds":["today-fyi","incident-member"]}
        """
        let transport = RecordingTransport(routes: ["GET /api/items/inbox": .init(json: reply)])

        let inbox = try await CowtailAPI(transport: transport).fetchInbox(sessionToken: "session")

        XCTAssertEqual(inbox.badge, 3)
        XCTAssertEqual(inbox.liveItemIDs, ["today-fyi", "incident-member"])
    }

    func testSnoozeOptionsAskInTheGivenZoneAndKeepTheServersOrder() async throws {
        let reply = """
        {"ok":true,"options":[{"preset":"1h","until":1800003600000},{"preset":"4h","until":1800014400000},\
        {"preset":"tomorrow","until":1800050400000},{"preset":"next_monday","until":1800482400000}]}
        """
        let transport = RecordingTransport(routes: ["GET /api/me/snooze-options": .init(json: reply)])

        let options = try await CowtailAPI(transport: transport).fetchSnoozeOptions(timeZone: "Europe/London", sessionToken: "session")

        XCTAssertEqual(options.map(\.preset), [.oneHour, .fourHours, .tomorrow, .nextMonday])
        XCTAssertEqual(options.first?.until, Date(timeIntervalSince1970: 1_800_003_600))
        let sent = try XCTUnwrap(transport.requests("GET /api/me/snooze-options").first)
        let query = URLComponents(string: sent.request.path ?? "")?.queryItems
        XCTAssertEqual(query, [URLQueryItem(name: "timeZone", value: "Europe/London")])
    }

    func testUnsnoozeSendsItsType() async throws {
        let transport = RecordingTransport(routes: [
            "POST /api/me/items/item-1/actions": .init(json: #"{"ok":true,"item":\#(Self.itemRecord("item-1"))}"#),
        ])

        _ = try await CowtailAPI(transport: transport).performItemAction(
            itemID: "item-1",
            request: .unsnooze,
            authenticated: nil,
            sessionToken: "session"
        )

        let sent = try XCTUnwrap(transport.requests("POST /api/me/items/item-1/actions").first)
        XCTAssertEqual(try JSONSerialization.jsonObject(with: sent.body) as? [String: String], ["type": "unsnooze"])
    }

    func testStartingAMaintenanceWindowSendsItsLengthInMillisecondsAndItsScope() async throws {
        let transport = RecordingTransport(routes: [
            "POST /api/me/maintenance-windows": .init(json: #"{"ok":true,"window":\#(Self.windowRecord)}"#),
        ])

        _ = try await CowtailAPI(transport: transport).startMaintenanceWindow(
            MaintenanceWindowRequest(
                title: "Disk swap",
                duration: 90 * 60,
                matchers: [.init(label: "namespace", value: "media")],
                sources: ["hermes"],
                requestID: UUID(uuidString: "0B6F1E2A-4C3D-4E5F-8A9B-0C1D2E3F4A5B")!
            ),
            sessionToken: "session"
        )

        let sent = try XCTUnwrap(transport.requests("POST /api/me/maintenance-windows").first)
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: sent.body) as? NSDictionary)
        XCTAssertEqual(
            body,
            [
                "title": "Disk swap",
                "durationMs": 5_400_000,
                "matchers": [["label": "namespace", "value": "media"]],
                "sources": ["hermes"],
                "requestId": "0b6f1e2a-4c3d-4e5f-8a9b-0c1d2e3f4a5b",
            ] as NSDictionary
        )
    }

    func testMaintenanceWindowsKeepTheServersScopeAndSilenceError() async throws {
        let transport = RecordingTransport(routes: [
            "GET /api/me/maintenance-windows": .init(
                json: #"{"ok":true,"active":[\#(Self.windowRecord)],"recent":[],"sourceChoices":["cron","hermes"]}"#
            ),
        ])

        let windows = try await CowtailAPI(transport: transport).fetchMaintenanceWindows(sessionToken: "session")

        XCTAssertEqual(windows.sourceChoices, ["cron", "hermes"])
        XCTAssertEqual(
            windows.active,
            [
                MaintenanceWindow(
                    id: "window-1",
                    title: "Disk swap",
                    startsAt: Date(timeIntervalSince1970: 1_800_000_000),
                    endsAt: Date(timeIntervalSince1970: 1_800_005_400),
                    matchers: [.init(label: "namespace", value: "media")],
                    sources: ["hermes"],
                    allAlerts: false,
                    heldSources: ["hermes"],
                    active: true,
                    silenceError: "Alertmanager answered 503"
                ),
            ]
        )
    }

    private static let windowRecord = """
    {"id":"window-1","title":"Disk swap","startsAt":1800000000000,"endsAt":1800005400000,\
    "createdBy":"owner","matchers":[{"label":"namespace","value":"media"}],"sources":["hermes"],\
    "allAlerts":false,"heldSources":["hermes"],"active":true,"silenceIds":[],"silenceError":"Alertmanager answered 503"}
    """
}

/// Drops the first request's connection, as a pooled one is after the app sat in the background.
private final class DropsFirstConnection: ClientTransport, @unchecked Sendable {
    private let server: RecordingTransport
    private let lock = NSLock()
    private var dropped = false

    init(server: RecordingTransport) {
        self.server = server
    }

    func send(
        _ request: HTTPRequest,
        body: HTTPBody?,
        baseURL: URL,
        operationID: String
    ) async throws -> (HTTPResponse, HTTPBody?) {
        let drops = lock.withLock {
            defer { dropped = true }
            return !dropped
        }
        if drops {
            throw URLError(.networkConnectionLost)
        }
        return try await server.send(request, body: body, baseURL: baseURL, operationID: operationID)
    }
}
