import Foundation
import Observation
import OSLog

/// All messages, each message's read state, and the per-service notification switches.
///
/// Every write shows at once. A refusal puts back what the server last confirmed. A write whose
/// reply was lost is settled by a read from the server, never sent again blind.
@MainActor
@Observable
final class MailboxStore {
    // MARK: All messages

    private(set) var filter = MailboxFilter()
    private(set) var messages: [MailboxMessage] = []
    /// The server's unread total, which the app icon's badge shows. Nil until the first read.
    private(set) var unreadCount: Int?
    private(set) var historyPending = false
    private(set) var receivedAt: Date?
    private(set) var listError: String?
    private(set) var isLoading = false
    private var cursor: String?
    /// The newest list read wins; an older one that lands later is dropped.
    private var loadSequence = 0
    /// Bumped whenever the list is replaced, so a page read for the old list is dropped.
    private var listGeneration = 0

    var hasMore: Bool { cursor != nil }

    // MARK: Batches and details

    private(set) var batches: [String: [MailboxMessage]] = [:]
    private(set) var batchErrors: [String: String] = [:]
    private(set) var details: [String: MailboxMessageDetail] = [:]
    private(set) var detailErrors: [String: String] = [:]

    // MARK: Read state

    private(set) var readErrors: [String: String] = [:]
    /// The unread flag each write on its way shows. Every read from the server shows it still
    /// applied, so a poll cannot undo a change before the server answers it.
    private var pendingUnread: [String: Bool] = [:]

    // MARK: Services

    private(set) var senders: [SenderPreference] = []
    private(set) var sendersError: String?
    private(set) var senderErrors: [String: String] = [:]
    private var undo: SenderUndo?
    /// Each service as its write on its way shows it, over every read until the server answers.
    private var pendingSenders: [String: SenderPreference] = [:]
    /// Bumped each time a service write settles, so a read taken before is discarded.
    private var senderWriteGeneration = 0

    private let api: any MailboxAPIClient
    private let sessionToken: @MainActor () async -> String?
    private let notificationCenter: any DeliveredNotificationCenter
    private let logger = Logger(
        subsystem: Bundle.main.bundleIdentifier ?? "Cowtail",
        category: "mailbox"
    )

    static let signInMessage = "Sign in again to load your messages."
    static let unconfirmedMessage = "Cowtail has not confirmed this change yet. Pull to refresh."
    /// The server's page size; a refresh asks for as many rows as are shown, up to its limit.
    private static let pageSize = 40
    private static let largestPage = 100
    /// ponytail: at most 10 requests per load; Load older continues past that.
    private static let mostRequests = 10

    init(
        api: any MailboxAPIClient = CowtailAPI(),
        sessionToken: @escaping @MainActor () async -> String? = {
            await AppSessionManager.shared.refreshSessionIfPossible()
        },
        notificationCenter: any DeliveredNotificationCenter = SystemNotificationCenter()
    ) {
        self.api = api
        self.sessionToken = sessionToken
        self.notificationCenter = notificationCenter
    }

    /// Signing out forgets everything the last account loaded.
    func discard() {
        loadSequence += 1
        listGeneration += 1
        senderWriteGeneration += 1
        filter = MailboxFilter()
        messages = []
        unreadCount = nil
        historyPending = false
        receivedAt = nil
        listError = nil
        cursor = nil
        batches = [:]
        batchErrors = [:]
        details = [:]
        detailErrors = [:]
        readErrors = [:]
        pendingUnread = [:]
        senders = []
        sendersError = nil
        senderErrors = [:]
        pendingSenders = [:]
        undo = nil
    }

    // MARK: Loading messages

    /// Loads the first page for a new filter. A refresh of the same filter reloads as many rows
    /// as are shown, so the owner keeps their place.
    func load(_ filter: MailboxFilter) async {
        let isRefresh = filter == self.filter && receivedAt != nil
        let wanted = isRefresh ? max(messages.count, Self.pageSize) : Self.pageSize
        self.filter = filter
        loadSequence += 1
        let sequence = loadSequence
        guard let token = await sessionToken() else {
            listError = Self.signInMessage
            return
        }
        isLoading = true
        defer {
            if sequence == loadSequence {
                isLoading = false
            }
        }

        do {
            var loaded: [MailboxMessage] = []
            var next: String?
            var first: MailboxPage?
            var requests = 0
            // The server searches after it pages, so a page can hold no match yet still continue.
            repeat {
                let page = try await api.fetchMessages(
                    filter,
                    cursor: next,
                    limit: min(Self.largestPage, wanted),
                    sessionToken: token
                )
                first = first ?? page
                loaded += page.messages
                next = page.nextCursor
                requests += 1
            } while loaded.count < wanted && next != nil && requests < Self.mostRequests
            guard sequence == loadSequence, let first else {
                return
            }

            listGeneration += 1
            messages = loaded.map(overlaid)
            cursor = next
            unreadCount = first.unreadCount
            historyPending = first.historyPending
            receivedAt = .now
            listError = nil
            await DeliveredNotifications.show(
                unreadCount: first.unreadCount,
                readMessageIDs: Set(loaded.filter { !$0.unread && pendingUnread[$0.id] == nil }.map(\.id)),
                in: notificationCenter
            )
        } catch {
            guard sequence == loadSequence, !NetworkErrorClassifier.isCancellation(error) else { return }
            logger.error("load messages failed: \(String(describing: error), privacy: .public)")
            listError = error.localizedDescription
        }
    }

    func loadMore() async {
        // Reserved before the first suspension, so two triggers never read the same page twice.
        guard var next = cursor, !isLoading else { return }
        isLoading = true
        let sequence = loadSequence
        defer {
            if sequence == loadSequence {
                isLoading = false
            }
        }
        guard let token = await sessionToken() else { return }
        let generation = listGeneration
        do {
            var page: MailboxPage
            var requests = 0
            repeat {
                page = try await api.fetchMessages(filter, cursor: next, limit: Self.pageSize, sessionToken: token)
                requests += 1
                guard let cursor = page.nextCursor, page.messages.isEmpty else { break }
                next = cursor
            } while requests < Self.mostRequests
            guard generation == listGeneration else {
                return
            }
            let shown = Set(messages.map(\.id))
            messages += page.messages.filter { !shown.contains($0.id) }.map(overlaid)
            cursor = page.nextCursor
        } catch {
            guard generation == listGeneration, !NetworkErrorClassifier.isCancellation(error) else { return }
            listError = error.localizedDescription
        }
    }

    /// The messages one grouped push announced, in the order the push listed them.
    func loadBatch(id: String) async {
        guard let token = await sessionToken() else {
            batchErrors[id] = Self.signInMessage
            return
        }
        do {
            var loaded: [MailboxMessage] = []
            var offset: Int? = 0
            var requests = 0
            while let next = offset, requests < Self.mostRequests {
                guard let page = try await api.fetchBatch(id: id, offset: next, sessionToken: token) else {
                    batchErrors[id] = "These messages could not be found."
                    return
                }
                loaded += page.messages
                offset = page.nextOffset
                requests += 1
            }
            batches[id] = loaded.map(overlaid)
            batchErrors[id] = nil
        } catch {
            guard !NetworkErrorClassifier.isCancellation(error) else { return }
            batchErrors[id] = error.localizedDescription
        }
    }

    func loadDetail(messageID id: String) async {
        guard let token = await sessionToken() else {
            detailErrors[id] = Self.signInMessage
            return
        }
        do {
            if let detail = try await api.fetchMessage(id: id, sessionToken: token) {
                show(detail)
                detailErrors[id] = nil
            } else {
                detailErrors[id] = "This message could not be found."
            }
        } catch {
            guard !NetworkErrorClassifier.isCancellation(error) else { return }
            detailErrors[id] = error.localizedDescription
        }
    }

    /// Opening a message marks it read on every device. The write goes each time: a cached flag
    /// can predate a change made elsewhere, and marking read twice changes nothing.
    func open(messageID id: String) async {
        await loadDetail(messageID: id)
        guard details[id] != nil else { return }
        await setRead(true, messageID: id)
    }

    // MARK: Read state

    func setRead(_ read: Bool, messageID id: String) async {
        // One write per message at a time, so a second tap cannot overtake the first.
        guard pendingUnread[id] == nil else { return }
        readErrors[id] = nil
        let unreadBefore = shownUnread(id)
        let countBefore = unreadCount
        let listBefore = messages
        let generation = listGeneration
        pendingUnread[id] = !read
        guard let token = await sessionToken() else {
            pendingUnread[id] = nil
            readErrors[id] = Self.signInMessage
            return
        }
        show(unread: !read, messageID: id)
        if let unreadBefore, unreadBefore == read, let count = unreadCount {
            unreadCount = max(0, count + (read ? -1 : 1))
        }

        do {
            let reply = try await api.setMessageRead(id: id, read: read, sessionToken: token)
            pendingUnread[id] = nil
            show(reply.detail)
            unreadCount = reply.unreadCount
            await DeliveredNotifications.show(
                unreadCount: reply.unreadCount,
                readMessageIDs: reply.detail.message.unread ? [] : [id],
                in: notificationCenter
            )
        } catch CowtailAPIError.refused(let message) {
            pendingUnread[id] = nil
            if let unreadBefore {
                show(unread: unreadBefore, messageID: id)
            }
            if generation == listGeneration {
                messages = listBefore
            }
            unreadCount = countBefore
            readErrors[id] = message
        } catch {
            // The write may or may not have landed. Only the server can say which.
            pendingUnread[id] = nil
            guard !NetworkErrorClassifier.isCancellation(error) else { return }
            do {
                if let confirmed = try await api.fetchMessage(id: id, sessionToken: token) {
                    show(confirmed)
                }
                await load(filter)
            } catch {
                readErrors[id] = Self.unconfirmedMessage
            }
        }
    }

    /// Marks every unread message in the list read.
    /// ponytail: one write per listed message; a server "mark all read" call replaces the loop
    /// and reaches the messages not loaded yet.
    func markAllRead() async {
        for message in messages where message.unread {
            await setRead(true, messageID: message.id)
        }
    }

    private func shownUnread(_ id: String) -> Bool? {
        details[id]?.message.unread
            ?? messages.first { $0.id == id }?.unread
            ?? batches.values.lazy.compactMap { $0.first { $0.id == id }?.unread }.first
    }

    /// Shows the flag wherever the message is on screen. Under the unread filter, a message the
    /// owner marks read leaves the list at once, as the server's next page would have it.
    private func show(unread: Bool, messageID id: String) {
        if filter.unreadOnly, !unread {
            messages.removeAll { $0.id == id }
        } else if let index = messages.firstIndex(where: { $0.id == id }) {
            messages[index].unread = unread
        }
        for (batchID, batch) in batches {
            if let index = batch.firstIndex(where: { $0.id == id }) {
                batches[batchID]?[index].unread = unread
            }
        }
        details[id]?.message.unread = unread
    }

    private func show(_ detail: MailboxMessageDetail) {
        details[detail.message.id] = overlaid(detail)
        show(unread: overlaid(detail.message).unread, messageID: detail.message.id)
    }

    private func overlaid(_ message: MailboxMessage) -> MailboxMessage {
        guard let unread = pendingUnread[message.id] else { return message }
        var shown = message
        shown.unread = unread
        return shown
    }

    private func overlaid(_ detail: MailboxMessageDetail) -> MailboxMessageDetail {
        var shown = detail
        shown.message = overlaid(detail.message)
        return shown
    }

    // MARK: Services

    func sender(_ slug: String) -> SenderPreference? {
        senders.first { $0.id == slug }
    }

    /// The Undo for the owner's last quick mute or unmute, while the service still holds the
    /// revision that change produced.
    var offeredUndo: SenderUndo? {
        guard let undo, sender(undo.slug)?.revision == undo.revision else { return nil }
        return undo
    }

    func loadSenders() async {
        guard let token = await sessionToken() else {
            sendersError = Self.signInMessage
            return
        }
        let generation = senderWriteGeneration
        do {
            let read = try await api.fetchSenderPreferences(sessionToken: token)
            guard generation == senderWriteGeneration else { return }
            senders = read.map { pendingSenders[$0.id] ?? $0 }
            sendersError = nil
        } catch {
            guard !NetworkErrorClassifier.isCancellation(error) else { return }
            logger.error("load services failed: \(String(describing: error), privacy: .public)")
            sendersError = error.localizedDescription
        }
    }

    /// Flips one switch of one service. The saved service when the server confirmed it.
    @discardableResult
    func setSender(
        _ field: SenderPreference.Field,
        _ enabled: Bool,
        slug: String,
        expectedRevision: Int? = nil
    ) async -> SenderPreference? {
        // One write per service at a time, so a refusal never meets a newer change.
        guard pendingSenders[slug] == nil, let before = sender(slug) else { return nil }
        senderErrors[slug] = nil
        let shown = before.showing(field, enabled)
        pendingSenders[slug] = shown
        replace(shown)
        guard let token = await sessionToken() else {
            pendingSenders[slug] = nil
            replace(before)
            senderErrors[slug] = Self.signInMessage
            return nil
        }
        // Whatever the outcome, a list read that started before it is out of date.
        defer { senderWriteGeneration += 1 }

        do {
            let saved = try await api.setSenderPreference(
                slug: slug,
                field: field,
                enabled: enabled,
                expectedRevision: expectedRevision,
                sessionToken: token
            )
            pendingSenders[slug] = nil
            replace(saved)
            return saved
        } catch CowtailAPIError.refused(let message) {
            pendingSenders[slug] = nil
            replace(before)
            senderErrors[slug] = message
        } catch {
            // The change may have landed: read the server before keeping or restoring it.
            pendingSenders[slug] = nil
            guard !NetworkErrorClassifier.isCancellation(error) else { return nil }
            if let read = try? await api.fetchSenderPreferences(sessionToken: token) {
                senders = read.map { pendingSenders[$0.id] ?? $0 }
            } else {
                senderErrors[slug] = Self.unconfirmedMessage
            }
        }
        return nil
    }

    /// Mutes or unmutes a service from one of its messages, and offers to undo it.
    func toggleMute(slug: String) async {
        if sender(slug) == nil {
            await loadSenders()
        }
        guard let current = sender(slug) else {
            senderErrors[slug] = sendersError ?? "This service is not registered."
            return
        }
        undo = nil
        let wasEnabled = current.notificationsEnabled
        if let saved = await setSender(.notificationsEnabled, !wasEnabled, slug: slug), let revision = saved.revision {
            undo = SenderUndo(slug: slug, notificationsEnabled: wasEnabled, revision: revision)
        }
    }

    /// Puts back the setting the quick mute changed. The server refuses it once the service has
    /// changed again.
    func undoMute() async {
        guard let offered = offeredUndo else { return }
        undo = nil
        await setSender(
            .notificationsEnabled,
            offered.notificationsEnabled,
            slug: offered.slug,
            expectedRevision: offered.revision
        )
    }

    func dismissUndo() {
        undo = nil
    }

    private func replace(_ preference: SenderPreference) {
        if let index = senders.firstIndex(where: { $0.id == preference.id }) {
            senders[index] = preference
        }
    }
}
