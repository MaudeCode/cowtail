import Foundation
import OpenAPIRuntime

/// All messages and the per-service notification switches, as the owner's session reads and writes them.
protocol MailboxAPIClient: Sendable {
    func fetchMessages(
        _ filter: MailboxFilter,
        cursor: String?,
        limit: Int,
        sessionToken: String
    ) async throws -> MailboxPage
    /// The messages one grouped push announced. Nil when the server has no such batch.
    func fetchBatch(id: String, offset: Int, sessionToken: String) async throws -> MailboxBatchPage?
    /// Nil when the server has no such message.
    func fetchMessage(id: String, sessionToken: String) async throws -> MailboxMessageDetail?
    /// Idempotent: sent twice, the second changes nothing.
    func setMessageRead(id: String, read: Bool, sessionToken: String) async throws -> MailboxReadReply
    /// Marks read every unread message the request reaches, loaded or not. Idempotent. Returns the
    /// server's unread total.
    func markAllRead(_ request: MailboxReadAll, sessionToken: String) async throws -> Int
    /// Every registered service, in the order the server sorts them by.
    func fetchSenderPreferences(sort: SenderPreference.Sort, sessionToken: String) async throws -> [SenderPreference]
    /// Changes one switch of one service, or with `workload` (a key) that workload's
    /// notifications inside it. With `expectedRevision`, the server refuses the change unless the
    /// service still holds that revision. A mute's `end` sets when it ends; a write of the main
    /// switch without one has no end.
    func setSenderPreference(
        slug: String,
        field: SenderPreference.Field,
        enabled: Bool,
        end: MuteEnd?,
        workload: String?,
        expectedRevision: Int?,
        sessionToken: String
    ) async throws -> SenderPreference
}

extension CowtailAPI: MailboxAPIClient {
    func fetchMessages(
        _ filter: MailboxFilter,
        cursor: String?,
        limit: Int,
        sessionToken: String
    ) async throws -> MailboxPage {
        let query = Operations.ListMailboxMessages.Input.Query(
            source: filter.senderSlug,
            unread: filter.unreadOnly ? ._true : nil,
            status: filter.scope == .needsYou ? .needsYou : nil,
            q: filter.trimmedSearch,
            cursor: cursor,
            limit: limit
        )
        switch try await sessionClient(sessionToken: sessionToken).listMailboxMessages(query: query) {
        case .ok(let response):
            let page = try response.body.json
            return MailboxPage(
                messages: page.messages.map(Self.makeMessage),
                unreadCount: page.badge,
                historyPending: page.historyPending,
                nextCursor: page.nextCursor,
                readAll: page.readAll.map { MailboxReadAll(before: Self.date($0.before), senderSlug: $0.source) },
                highlights: page.highlights ?? []
            )
        case .undocumented(let statusCode, let payload):
            throw await Self.failure("Message list request", statusCode, payload)
        }
    }

    func fetchBatch(id: String, offset: Int, sessionToken: String) async throws -> MailboxBatchPage? {
        let output = try await sessionClient(sessionToken: sessionToken).getMailboxBatch(
            path: .init(id: id),
            query: .init(offset: offset)
        )
        switch output {
        case .ok(let response):
            let batch = try response.body.json
            return MailboxBatchPage(messages: batch.messages.map(Self.makeMessage), nextOffset: batch.nextOffset)
        case .notFound:
            return nil
        case .undocumented(let statusCode, let payload):
            throw await Self.failure("Batch request", statusCode, payload)
        }
    }

    func fetchMessage(id: String, sessionToken: String) async throws -> MailboxMessageDetail? {
        switch try await sessionClient(sessionToken: sessionToken).getMailboxMessage(path: .init(id: id)) {
        case .ok(let response):
            return Self.makeDetail(try response.body.json.message)
        case .notFound:
            return nil
        case .unauthorized(let response):
            throw CowtailAPIError.requestFailed(try response.body.json.error)
        case .undocumented(let statusCode, let payload):
            throw await Self.failure("Message request", statusCode, payload)
        }
    }

    func setMessageRead(id: String, read: Bool, sessionToken: String) async throws -> MailboxReadReply {
        try await setMessageRead(id: id, read: read, muteSenderForHour: false, sessionToken: sessionToken)
    }

    func setMessageRead(id: String, read: Bool, muteSenderForHour: Bool, sessionToken: String) async throws -> MailboxReadReply {
        let output = try await sessionClient(sessionToken: sessionToken).setMailboxRead(
            path: .init(id: id),
            body: .json(.init(read: read, muteSenderForHour: muteSenderForHour ? true : nil))
        )
        switch output {
        case .ok(let response):
            let reply = try response.body.json
            return MailboxReadReply(detail: Self.makeDetail(reply.message), unreadCount: reply.badge)
        case .notFound(let response):
            throw CowtailAPIError.refused(try response.body.json.error)
        case .undocumented(let statusCode, let payload):
            throw await Self.failure("Marking the message", statusCode, payload)
        }
    }

    func markBatchRead(id: String, sessionToken: String) async throws -> Int {
        switch try await sessionClient(sessionToken: sessionToken).markMailboxBatchRead(path: .init(id: id)) {
        case .ok(let response):
            return try response.body.json.badge
        case .notFound(let response):
            throw CowtailAPIError.refused(try response.body.json.error)
        case .undocumented(let statusCode, let payload):
            throw await Self.failure("Marking the batch read", statusCode, payload)
        }
    }

    func markAllRead(_ request: MailboxReadAll, sessionToken: String) async throws -> Int {
        let output = try await sessionClient(sessionToken: sessionToken).markAllMailboxRead(
            body: .json(.init(source: request.senderSlug, before: Self.milliseconds(request.before)))
        )
        switch output {
        case .ok(let response):
            return try response.body.json.badge
        case .badRequest(let response):
            throw CowtailAPIError.refused(try response.body.json.error)
        case .undocumented(let statusCode, let payload):
            throw await Self.failure("Marking every message read", statusCode, payload)
        }
    }

    func fetchSenderPreferences(sort: SenderPreference.Sort, sessionToken: String) async throws -> [SenderPreference] {
        let client = sessionClient(sessionToken: sessionToken)
        var senders: [SenderPreference] = []
        var cursor: String?
        let order = Operations.GetServiceNotificationPreferences.Input.Query.SortPayload(rawValue: sort.rawValue)
        repeat {
            switch try await client.getServiceNotificationPreferences(query: .init(cursor: cursor, sort: order)) {
            case .ok(let response):
                let page = try response.body.json
                senders += page.services.map(Self.makeSenderPreference)
                cursor = page.nextCursor
            case .undocumented(let statusCode, let payload):
                throw await Self.failure("Service list request", statusCode, payload)
            }
        } while cursor != nil
        return senders
    }

    func setSenderPreference(
        slug: String,
        field: SenderPreference.Field,
        enabled: Bool,
        end: MuteEnd?,
        workload: String?,
        expectedRevision: Int?,
        sessionToken: String
    ) async throws -> SenderPreference {
        var duration: Components.Schemas.MuteDuration?
        var mutedUntil: Int?
        switch end {
        case .after(let chosen): duration = Components.Schemas.MuteDuration(rawValue: chosen.rawValue)
        case .at(let date): mutedUntil = Int((date.timeIntervalSince1970 * 1000).rounded())
        case nil: break
        }
        let update = Components.Schemas.ServicePreferenceUpdate(
            field: Components.Schemas.ServicePreferenceUpdate.FieldPayload(rawValue: field.rawValue) ?? .notificationsEnabled,
            enabled: enabled,
            workload: workload,
            expectedRevision: expectedRevision,
            duration: duration,
            mutedUntil: mutedUntil
        )
        let output = try await sessionClient(sessionToken: sessionToken).setServiceNotificationPreference(
            path: .init(source: slug),
            body: .json(update)
        )
        switch output {
        case .ok(let response):
            let body = try response.body.json
            var saved = Self.makeSenderPreference(body.service)
            saved.savedWorkload = body.workload.map(Self.makeWorkload)
            return saved
        case .notFound(let response):
            throw CowtailAPIError.refused(try response.body.json.error)
        case .undocumented(let statusCode, let payload):
            throw await Self.failure("Saving the setting", statusCode, payload)
        }
    }

    /// A 4xx the contract does not list is still the server turning the request down, in its own
    /// words when it gave any. Anything else leaves the outcome unknown.
    private static func failure(_ what: String, _ statusCode: Int, _ payload: UndocumentedPayload) async -> CowtailAPIError {
        guard (400 ..< 500).contains(statusCode) else {
            return .requestFailed("\(what) failed with HTTP \(statusCode).")
        }
        let body = await responseBodyString(from: payload.body)
        let detail = (try? JSONDecoder().decode(APIErrorEnvelope.self, from: Data(body.utf8)))?.error
        return .refused(detail ?? "\(what) failed with HTTP \(statusCode).")
    }

    private static func makeSender(slug: String, name: String, iconURL: String?) -> MessageSender {
        MessageSender(slug: slug, name: name, iconURL: iconURL.flatMap(URL.init(string:)))
    }

    private static func makeMessage(_ row: Components.Schemas.MailboxRow) -> MailboxMessage {
        MailboxMessage(
            id: row.id,
            sender: makeSender(slug: row.source.slug, name: row.source.displayName, iconURL: row.source.iconUrl),
            title: row.title,
            hasTitle: row.hasTitle,
            bodyPreview: row.bodyPreview,
            receivedAt: date(row.receivedAt),
            unread: row.unread,
            itemID: row.itemId,
            workload: row.workload.map(makeWorkload),
            itemStatus: row.itemStatus.flatMap { ItemStatus(rawValue: $0.rawValue) },
            receivedDate: row.receivedDate,
            brief: row.brief
        )
    }

    private static func makeWorkload(_ workload: Components.Schemas.Workload) -> Workload {
        Workload(key: workload.key, name: workload.name, notificationsEnabled: workload.notificationsEnabled)
    }

    private static func makeDetail(_ detail: Components.Schemas.MailboxDetail) -> MailboxMessageDetail {
        MailboxMessageDetail(
            message: MailboxMessage(
                id: detail.id,
                sender: makeSender(
                    slug: detail.source.slug,
                    name: detail.source.displayName,
                    iconURL: detail.source.iconUrl
                ),
                title: detail.title,
                hasTitle: detail.hasTitle,
                bodyPreview: detail.bodyPreview,
                receivedAt: date(detail.receivedAt),
                unread: detail.unread,
                itemID: detail.itemId,
                workload: detail.workload.map(makeWorkload),
                itemStatus: detail.itemStatus.flatMap { ItemStatus(rawValue: $0.rawValue) },
                receivedDate: detail.receivedDate,
                brief: detail.brief
            ),
            body: detail.body,
            links: detail.links.compactMap { link in
                URL(string: link.url).map { ItemLink(label: link.label, url: $0) }
            },
            delivery: MailboxDelivery.Outcome(rawValue: detail.delivery.outcome.rawValue).map { outcome in
                MailboxDelivery(
                    outcome: outcome,
                    reason: detail.delivery.reason.flatMap { MailboxDelivery.Reason(rawValue: $0.rawValue) }
                )
            },
            earlier: detail.earlier?.map(makeMessage)
        )
    }

    private static func makeSenderPreference(
        _ service: Components.Schemas.ServiceNotificationPreference
    ) -> SenderPreference {
        SenderPreference(
            sender: makeSender(slug: service.slug, name: service.displayName, iconURL: service.iconUrl),
            revision: service.revision,
            notificationsEnabled: service.notificationsEnabled,
            allowUrgentWhileMuted: service.allowUrgentWhileMuted,
            mode: SenderPreference.Mode(rawValue: service.mode.rawValue) ?? .all,
            alertOnce: service.alertOnce,
            alertOnceOffered: service.alertOnceOffered,
            notificationCount: service.notificationCount,
            resendCount: service.resendCount,
            mutedUntil: service.mutedUntil.map(date),
            muteOptions: service.muteOptions.compactMap { option in
                MuteOption.Duration(rawValue: option.duration.rawValue).map {
                    MuteOption(duration: $0, until: option.until.map(date))
                }
            },
            mutedWorkloads: (service.mutedWorkloads ?? []).map(makeWorkload)
        )
    }
}
