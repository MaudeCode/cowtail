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
    private(set) var highlights: MailboxHighlights = []
    /// The server's unread total as last read. Nil until the first read.
    private var serverUnreadCount: Int?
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
    /// Keep the server's cutoff through an optimistic read so a refusal can restore it.
    private var offeredReadAll: MailboxReadAll?

    /// Both the toolbar and the tap use the same current offer. The badge spans all
    /// senders, so a filtered list can be finished even with unread messages elsewhere.
    var readAll: MailboxReadAll? {
        guard let offer = offeredReadAll, readAllOnItsWay == nil, unreadCount != 0 else { return nil }
        guard hasMore || messages.contains(where: { $0.unread && offer.covers($0) }) else { return nil }
        return offer
    }

    /// Why the last Mark all as read was turned down or is still unconfirmed.
    private(set) var readAllError: String?
    /// The Mark all as read on its way. A write to a message it reaches waits for it.
    private var readAllOnItsWay: MailboxReadAll?
    /// The unread flag the owner last chose for each message with a write on its way. Every read
    /// from the server shows it still applied, so a poll cannot undo a change before the server
    /// answers it.
    private var pendingUnread: [String: Bool] = [:]
    /// What the server last confirmed for each of those messages: a refusal goes back to it.
    private var confirmedUnread: [String: Bool] = [:]
    private var readsOnTheirWay: [String: Int] = [:]
    /// Counts the read and workload writes the server has answered. A read from the server notes it
    /// before it asks, so an answer taken before a write settled cannot bring the old flag, count or
    /// workload state back.
    private var readsSettled = 0
    /// Two messages' writes overlapped, so their replies' totals may have arrived out of order.
    private var totalMayBeStale = false
    /// Each message's flag as its last write left it, with the count at which that write settled.
    /// ponytail: one entry per message the owner marked, until sign-out; prune if that grows.
    private var settledUnread: [String: (unread: Bool, at: Int)] = [:]
    /// Each workload as its last write left it, by key, with the count at which that write settled.
    /// ponytail: one entry per workload the owner changed, until sign-out; prune if that grows.
    private var settledWorkloads: [String: (workload: Workload, at: Int)] = [:]
    /// Rows the unread filter dropped when the owner marked them read, for marking unread again.
    private var hiddenRows: [String: MailboxMessage] = [:]

    /// The unread total the Inbox and the app icon's badge show: the server's, with the owner's
    /// unanswered changes applied.
    var unreadCount: Int? {
        guard let serverUnreadCount else { return nil }
        let change = pendingUnread.reduce(0) { sum, write in
            guard let confirmed = confirmedUnread[write.key], confirmed != write.value else { return sum }
            return sum + (write.value ? 1 : -1)
        }
        return max(0, serverUnreadCount + change)
    }

    // MARK: Services

    private(set) var senders: [SenderPreference] = []
    /// The order the owner picked for the Services list; the server sorts it.
    private(set) var senderSort = SenderPreference.Sort.notifications
    private(set) var sendersError: String?
    private(set) var senderErrors: [String: String] = [:]
    private var undo: SenderUndo?
    /// Each service as its writes on their way show it, over every read until the server answers.
    private var pendingSenders: [String: SenderPreference] = [:]
    /// The switches the server has not answered yet for each service, oldest first.
    private var senderEdits: [String: [SenderEdit]] = [:]
    /// What the server last confirmed for each of those services.
    private var confirmedSenders: [String: SenderPreference] = [:]
    /// Bumped each time a service write settles, so a read taken before is discarded.
    private var senderWriteGeneration = 0

    // MARK: Writes

    private struct SenderEdit {
        let field: SenderPreference.Field
        let enabled: Bool
        var end: MuteEnd?
        var workload: Workload?

        func applied(to preference: SenderPreference) -> SenderPreference {
            preference.showing(field, enabled, end: end, workload: workload)
        }
    }

    private enum WriteOutcome<Value> {
        case confirmed(Value)
        case refused
        /// Neither kept nor rolled back until the server says: the change stays as shown.
        case unknown
    }

    /// The last write of each message and each service. The next one waits for it.
    /// ponytail: a finished task stays per key until sign-out; drop settled keys if that grows.
    private var lines: [String: Task<Void, Never>] = [:]
    /// Bumped at sign-out, so an answer for the last account is dropped.
    private var session = 0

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
    /// The line Mark all as read holds while it is on its way.
    private static let readAllLine = "read:all"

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
        session += 1
        lines = [:]
        loadSequence += 1
        listGeneration += 1
        senderWriteGeneration += 1
        filter = MailboxFilter()
        messages = []
        highlights = []
        serverUnreadCount = nil
        historyPending = false
        receivedAt = nil
        listError = nil
        cursor = nil
        batches = [:]
        batchErrors = [:]
        details = [:]
        detailErrors = [:]
        readErrors = [:]
        offeredReadAll = nil
        readAllError = nil
        readAllOnItsWay = nil
        pendingUnread = [:]
        confirmedUnread = [:]
        readsOnTheirWay = [:]
        totalMayBeStale = false
        settledUnread = [:]
        settledWorkloads = [:]
        hiddenRows = [:]
        senders = []
        sendersError = nil
        senderErrors = [:]
        pendingSenders = [:]
        senderEdits = [:]
        confirmedSenders = [:]
        undo = nil
    }

    /// Sends one message's or one service's writes one at a time, in the order the owner made them.
    /// A write to several messages waits for each one's earlier write, and their later writes wait
    /// for it.
    private func inLine<Value: Sendable>(
        _ keys: [String],
        _ write: @escaping @MainActor () async -> Value
    ) async -> Value {
        let earlier = keys.compactMap { lines[$0] }
        let task = Task { @MainActor in
            for line in earlier {
                await line.value
            }
            return await write()
        }
        let done = Task { @MainActor in _ = await task.value }
        for key in keys {
            lines[key] = done
        }
        return await task.value
    }

    // MARK: Loading messages

    /// Loads the first page for a new filter. A refresh of the same filter reloads as many rows
    /// as are shown, so the owner keeps their place.
    func load(_ filter: MailboxFilter) async {
        let isRefresh = filter == self.filter && receivedAt != nil
        let wanted = isRefresh ? max(messages.count, Self.pageSize) : Self.pageSize
        if !isRefresh {
            // A toolbar action must never target the previous scope while a new page loads.
            offeredReadAll = nil
            cursor = nil
            messages = []
            highlights = []
            receivedAt = nil
            listError = nil
            listGeneration += 1
        }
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

        let taken = readsSettled
        do {
            var loaded: [MailboxMessage] = []
            var next: String?
            var first: MailboxPage?
            var leadingHighlights: MailboxHighlights = []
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
                if leadingHighlights.isEmpty {
                    leadingHighlights = page.highlights
                }
                loaded += page.messages
                next = page.nextCursor
                requests += 1
            } while loaded.count < wanted && next != nil && requests < Self.mostRequests
            guard sequence == loadSequence, let first else {
                return
            }

            listGeneration += 1
            hiddenRows = [:]
            messages = []
            let shown = loaded.map { overlaid($0, taken: taken) }
            for message in shown {
                if filter.unreadOnly, !message.unread {
                    hiddenRows[message.id] = message
                } else {
                    messages.append(message)
                }
            }
            cursor = next
            highlights = leadingHighlights
            // A write answered since this read began carried a newer count.
            let unread = taken == readsSettled ? first.unreadCount : serverUnreadCount ?? first.unreadCount
            serverUnreadCount = unread
            historyPending = first.historyPending
            if taken == readsSettled, readAllOnItsWay == nil {
                offeredReadAll = first.readAll
            }
            receivedAt = .now
            listError = nil
            await DeliveredNotifications.show(
                unreadCount: unread,
                readMessageIDs: Set(shown.filter { !$0.unread && pendingUnread[$0.id] == nil }.map(\.id)),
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
        let taken = readsSettled
        do {
            var page: MailboxPage
            var requests = 0
            repeat {
                page = try await api.fetchMessages(filter, cursor: next, limit: Self.pageSize, sessionToken: token)
                requests += 1
                guard let cursor = page.nextCursor, page.messages.isEmpty else { break }
                next = cursor
            } while requests < Self.mostRequests
            guard sequence == loadSequence, generation == listGeneration else {
                return
            }
            let shown = Set(messages.map(\.id))
            messages += page.messages.filter { !shown.contains($0.id) }.map { overlaid($0, taken: taken) }
            cursor = page.nextCursor
        } catch {
            guard generation == listGeneration, !NetworkErrorClassifier.isCancellation(error) else { return }
            listError = error.localizedDescription
        }
    }

    /// The messages one grouped push announced, in the order the push listed them.
    func loadBatch(id: String) async {
        let session = session
        guard let token = await sessionToken() else {
            batchErrors[id] = Self.signInMessage
            return
        }
        let taken = readsSettled
        do {
            var loaded: [MailboxMessage] = []
            var offset: Int? = 0
            var requests = 0
            while let next = offset, requests < Self.mostRequests {
                let page = try await api.fetchBatch(id: id, offset: next, sessionToken: token)
                guard session == self.session else { return }
                guard let page else {
                    batchErrors[id] = "These messages could not be found."
                    return
                }
                loaded += page.messages
                offset = page.nextOffset
                requests += 1
            }
            batches[id] = loaded.map { overlaid($0, taken: taken) }
            batchErrors[id] = nil
        } catch {
            guard session == self.session, !NetworkErrorClassifier.isCancellation(error) else { return }
            batchErrors[id] = error.localizedDescription
        }
    }

    func loadDetail(messageID id: String) async {
        let session = session
        guard let token = await sessionToken() else {
            detailErrors[id] = Self.signInMessage
            return
        }
        let taken = readsSettled
        do {
            let detail = try await api.fetchMessage(id: id, sessionToken: token)
            guard session == self.session else { return }
            if let detail {
                show(detail, taken: taken)
                detailErrors[id] = nil
            } else {
                detailErrors[id] = "This message could not be found."
            }
        } catch {
            guard session == self.session, !NetworkErrorClassifier.isCancellation(error) else { return }
            detailErrors[id] = error.localizedDescription
        }
    }

    /// Opening a message marks it read on every device. The write goes each time: a cached flag
    /// can predate a change made elsewhere, and marking read twice changes nothing. False when
    /// there was no message to open, so nothing was marked.
    @discardableResult
    func open(messageID id: String) async -> Bool {
        // A message already on screen is marked while its page loads. Any other is found first.
        guard message(id) != nil else {
            await loadDetail(messageID: id)
            guard details[id] != nil else { return false }
            await setRead(true, messageID: id)
            return true
        }
        async let page: Void = loadDetail(messageID: id)
        await setRead(true, messageID: id)
        await page
        return details[id] != nil
    }

    /// A message as it was last shown, on its page or in a list. Its page opens from this at
    /// once, before its own read lands.
    func message(_ id: String) -> MailboxMessage? {
        details[id]?.message
            ?? messages.first { $0.id == id }
            ?? batches.values.lazy.compactMap { $0.first { $0.id == id } }.first
            ?? hiddenRows[id]
    }

    // MARK: Read state

    /// Shows the change at once, then sends it after any earlier write to the same message.
    func setRead(_ read: Bool, messageID id: String) async {
        showWrite(read, messageID: id)
        let session = session
        let waitsForReadAll = message(id).map { readAllOnItsWay?.covers($0) == true } ?? false
        await inLine(["read:\(id)"] + (waitsForReadAll ? [Self.readAllLine] : [])) {
            await self.sendRead(read, messageID: id, session: session)
            await self.reconcileTotal(session: session)
        }
    }

    /// Shows a write to one message at once and keeps it over every read until the server answers.
    private func showWrite(_ read: Bool, messageID id: String) {
        readErrors[id] = nil
        if readsOnTheirWay[id, default: 0] == 0 {
            confirmedUnread[id] = shownUnread(id)
        }
        readsOnTheirWay[id, default: 0] += 1
        pendingUnread[id] = !read
        show(unread: !read, messageID: id)
    }

    private func sendRead(_ read: Bool, messageID id: String, session: Int) async {
        guard let token = await sessionToken() else {
            guard session == self.session else { return }
            settleRead(read, messageID: id, .refused)
            readErrors[id] = Self.signInMessage
            return
        }
        guard session == self.session else { return }
        let taken = readsSettled

        do {
            let reply = try await api.setMessageRead(id: id, read: read, sessionToken: token)
            guard session == self.session else { return }
            serverUnreadCount = reply.unreadCount
            details[id] = overlaid(reply.detail, taken: taken)
            settleRead(read, messageID: id, .confirmed(reply.detail.message.unread))
            // Only the server knows whether the sender still has older unread mail.
            // Reuse the normal reconciliation read for that boundary and when a
            // newly unread message needs a fresh cutoff after Mark all.
            if reply.unreadCount > 0, filter.scope != .needsYou, filter.trimmedSearch == nil,
               filter.senderSlug == nil || filter.senderSlug == reply.detail.message.sender.slug {
                if reply.detail.message.unread, offeredReadAll == nil {
                    totalMayBeStale = true
                } else if read, filter.senderSlug != nil, hasMore, offeredReadAll != nil,
                          !messages.contains(where: \.unread) {
                    offeredReadAll = nil
                    totalMayBeStale = true
                }
            }
            await DeliveredNotifications.show(
                unreadCount: reply.unreadCount,
                readMessageIDs: reply.detail.message.unread ? [] : [id],
                in: notificationCenter
            )
        } catch CowtailAPIError.refused(let message) {
            guard session == self.session else { return }
            settleRead(read, messageID: id, .refused)
            readErrors[id] = message
        } catch {
            // The write may or may not have landed. Only the server can say which.
            guard session == self.session else { return }
            do {
                let confirmed = try await api.fetchMessage(id: id, sessionToken: token)
                guard session == self.session else { return }
                if let confirmed {
                    details[id] = overlaid(confirmed, taken: taken)
                }
                settleRead(read, messageID: id, confirmed.map { .confirmed($0.message.unread) } ?? .refused)
                await load(filter)
            } catch {
                guard session == self.session else { return }
                settleRead(read, messageID: id, .unknown)
                readErrors[id] = Self.unconfirmedMessage
            }
        }
    }

    /// Each reply carries the unread total as the server had it then, and the replies of writes
    /// to different messages can arrive in either order. Once the last of them is answered, the
    /// server says which total stands.
    private func reconcileTotal(session: Int) async {
        guard session == self.session else { return }
        if !readsOnTheirWay.isEmpty {
            totalMayBeStale = true
        } else if totalMayBeStale {
            totalMayBeStale = false
            await load(filter)
        }
    }

    /// The server answered the oldest write to this message with its unread flag. Only this message
    /// changes: a later write still on its way keeps showing, and other messages keep what the
    /// server confirmed.
    private func settleRead(_ read: Bool, messageID id: String, _ outcome: WriteOutcome<Bool>) {
        switch outcome {
        case .confirmed(let unread):
            confirmedUnread[id] = unread
        case .refused:
            break
        case .unknown:
            if confirmedUnread[id] == read, let count = serverUnreadCount {
                serverUnreadCount = max(0, count + (read ? -1 : 1))
            }
            confirmedUnread[id] = !read
        }
        readsOnTheirWay[id, default: 1] -= 1
        guard readsOnTheirWay[id] == 0 else { return }
        readsOnTheirWay[id] = nil
        pendingUnread[id] = nil
        readsSettled += 1
        if let confirmed = confirmedUnread.removeValue(forKey: id) {
            settledUnread[id] = (confirmed, readsSettled)
            show(unread: confirmed, messageID: id)
        }
    }

    /// The Home Screen action starts without a list, or with a filtered list from
    /// another visit. Always get a fresh global cutoff, independently of UI refreshes.
    func markInboxRead() async {
        let session = session
        readAllError = nil
        guard let token = await sessionToken() else {
            if session == self.session {
                readAllError = Self.signInMessage
            }
            return
        }
        guard session == self.session else { return }
        do {
            let previous = await DeliveredNotifications.mailboxIDs(in: notificationCenter)
            guard session == self.session else { return }
            let page = try await api.fetchMessages(MailboxFilter(), cursor: nil, limit: 1, sessionToken: token)
            guard session == self.session else { return }
            if let request = page.readAll, request.senderSlug == nil {
                await markAllRead(request, previous: previous)
            } else if page.unreadCount == 0 {
                await DeliveredNotifications.show(unreadCount: 0, readMessageIDs: [], previous: previous, in: notificationCenter)
            }
            if session == self.session {
                await load(filter)
            }
        } catch {
            if session == self.session {
                readAllError = error.localizedDescription
            }
        }
    }

    /// Sends the request the server offered: every unread message from the filtered sender, or from
    /// anyone, up to the newest one listed. One write: the server reaches the messages not loaded
    /// yet too. The listed ones show read at once.
    func markAllRead() async {
        guard let request = readAll else { return }
        await markAllRead(request)
    }

    private func markAllRead(_ request: MailboxReadAll, previous: [String]? = nil) async {
        let ids = messages.filter { $0.unread && request.covers($0) }.map(\.id)
        offeredReadAll = nil
        readAllError = nil
        readAllOnItsWay = request
        for id in ids {
            showWrite(true, messageID: id)
        }
        let session = session
        // Every listed message it reaches, read or not: a later write to one goes after it.
        let reached = messages.filter(request.covers).map { "read:\($0.id)" }
        await inLine(reached + [Self.readAllLine]) {
            await self.sendReadAll(request, ids: ids, session: session, snapshot: previous)
            if session == self.session, self.readAllOnItsWay == request {
                self.readAllOnItsWay = nil
            }
            await self.reconcileTotal(session: session)
        }
    }

    private func sendReadAll(_ request: MailboxReadAll, ids: [String], session: Int, snapshot: [String]?) async {
        func settle(_ outcome: WriteOutcome<Bool>) {
            for id in ids {
                settleRead(true, messageID: id, outcome)
            }
        }
        func refuse(_ message: String) {
            settle(.refused)
            if filter.senderSlug == request.senderSlug, filter.scope != .needsYou, filter.trimmedSearch == nil {
                offeredReadAll = offeredReadAll ?? request
            }
            readAllError = message
        }
        guard let token = await sessionToken() else {
            guard session == self.session else { return }
            refuse(Self.signInMessage)
            return
        }
        guard session == self.session else { return }

        do {
            // Snapshot before sending. A later delivery must survive even if the
            // server's response says zero and that notification is already visible.
            let previous: [String] = if let snapshot {
                snapshot
            } else {
                request.senderSlug == nil ? await DeliveredNotifications.mailboxIDs(in: notificationCenter) : []
            }
            guard session == self.session else { return }
            let unread = try await api.markAllRead(request, sessionToken: token)
            guard session == self.session else { return }
            serverUnreadCount = unread
            settle(.confirmed(false))
            await DeliveredNotifications.show(
                unreadCount: unread, readMessageIDs: Set(ids), previous: previous, in: notificationCenter
            )
        } catch CowtailAPIError.refused(let message) {
            guard session == self.session else { return }
            refuse(message)
        } catch {
            // The write may or may not have landed. The list as the server holds it says which.
            guard session == self.session else { return }
            settle(.unknown)
            await load(filter)
            if listError != nil {
                readAllError = Self.unconfirmedMessage
            }
        }
    }

    private func shownUnread(_ id: String) -> Bool? {
        message(id)?.unread
    }

    /// Shows the flag wherever the message is on screen. Under the unread filter, a message the
    /// owner marks read leaves the list at once, as the server's next page would have it, and
    /// comes back when it is unread again.
    private func show(unread: Bool, messageID id: String) {
        if let index = messages.firstIndex(where: { $0.id == id }) {
            if filter.unreadOnly, !unread {
                var row = messages.remove(at: index)
                row.unread = false
                hiddenRows[id] = row
            } else {
                messages[index].unread = unread
            }
        } else if unread, var row = hiddenRows.removeValue(forKey: id) {
            // Back where it was: the list is newest first.
            row.unread = true
            messages.insert(row, at: messages.firstIndex { $0.receivedAt < row.receivedAt } ?? messages.endIndex)
        }
        for (batchID, batch) in batches {
            if let index = batch.firstIndex(where: { $0.id == id }) {
                batches[batchID]?[index].unread = unread
            }
        }
        details[id]?.message.unread = unread
    }

    private func show(_ detail: MailboxMessageDetail, taken: Int) {
        let shown = overlaid(detail, taken: taken)
        details[detail.message.id] = shown
        show(unread: shown.message.unread, messageID: detail.message.id)
    }

    /// A message as the server sent it in a read that began at `taken`, with the owner's unanswered
    /// change applied, or else a change the server answered after the read began. A read that began
    /// after a workload write settled becomes that workload's state for older answers.
    private func overlaid(_ message: MailboxMessage, taken: Int) -> MailboxMessage {
        var shown = message
        if let unread = pendingUnread[message.id] {
            shown.unread = unread
        } else if let settled = settledUnread[message.id], settled.at > taken {
            shown.unread = settled.unread
        }
        if let workload = message.workload, let settled = settledWorkloads[workload.key] {
            if settled.at > taken {
                shown.workload = settled.workload
            } else {
                // A read since the write is newer: an older answer that lands later shows it instead,
                // so a reconciled unknown write cannot come back.
                settledWorkloads[workload.key] = (workload, settled.at)
            }
        }
        return shown
    }

    private func overlaid(_ detail: MailboxMessageDetail, taken: Int) -> MailboxMessageDetail {
        var shown = detail
        shown.message = overlaid(detail.message, taken: taken)
        shown.earlier = detail.earlier ?? details[detail.message.id]?.earlier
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

    /// Lists the services in another order, as the server sorts them.
    func sortSenders(by sort: SenderPreference.Sort) async {
        guard sort != senderSort else { return }
        senderSort = sort
        senderWriteGeneration += 1
        await loadSenders()
    }

    func loadSenders() async {
        guard let token = await sessionToken() else {
            sendersError = Self.signInMessage
            return
        }
        let generation = senderWriteGeneration
        do {
            let read = try await api.fetchSenderPreferences(sort: senderSort, sessionToken: token)
            guard generation == senderWriteGeneration else { return }
            senders = read.map { pendingSenders[$0.id] ?? $0 }
            sendersError = nil
        } catch {
            guard generation == senderWriteGeneration, !NetworkErrorClassifier.isCancellation(error) else { return }
            logger.error("load services failed: \(String(describing: error), privacy: .public)")
            sendersError = error.localizedDescription
        }
    }

    /// Flips one switch of one service, or of one workload inside it: shown at once, then sent
    /// after any earlier change to the same service. A mute's `end` sets when it ends. The saved
    /// service when the server confirmed this change.
    @discardableResult
    func setSender(
        _ field: SenderPreference.Field,
        _ enabled: Bool,
        slug: String,
        end: MuteEnd? = nil,
        workload: Workload? = nil,
        expectedRevision: Int? = nil
    ) async -> SenderPreference? {
        guard let current = sender(slug) else { return nil }
        senderErrors[slug] = nil
        if senderEdits[slug, default: []].isEmpty {
            confirmedSenders[slug] = current
        }
        let edit = SenderEdit(field: field, enabled: enabled, end: end, workload: workload)
        senderEdits[slug, default: []].append(edit)
        showEdits(slug)
        let session = session
        return await inLine(["sender:\(slug)"]) {
            await self.sendSender(edit, slug: slug, expectedRevision: expectedRevision, session: session)
        }
    }

    private func sendSender(
        _ edit: SenderEdit,
        slug: String,
        expectedRevision: Int?,
        session: Int
    ) async -> SenderPreference? {
        guard let token = await sessionToken() else {
            guard session == self.session else { return nil }
            settleSender(slug, .refused)
            senderErrors[slug] = Self.signInMessage
            return nil
        }
        guard session == self.session else { return nil }
        // Whatever the outcome, a list read that started before it is out of date.
        defer { senderWriteGeneration += 1 }

        do {
            let saved = try await api.setSenderPreference(
                slug: slug,
                field: edit.field,
                enabled: edit.enabled,
                end: edit.end,
                workload: edit.workload?.key,
                expectedRevision: expectedRevision,
                sessionToken: token
            )
            guard session == self.session else { return nil }
            settleSender(slug, .confirmed(saved))
            return saved
        } catch CowtailAPIError.refused(let message) {
            guard session == self.session else { return nil }
            settleSender(slug, .refused)
            senderErrors[slug] = message
        } catch {
            // The change may have landed: read the server before keeping or restoring it.
            guard session == self.session else { return nil }
            if var workload = edit.workload {
                // Its messages keep showing the change until they are read again below.
                workload.notificationsEnabled = edit.enabled
                show(workload)
            }
            let read = try? await api.fetchSenderPreferences(sort: senderSort, sessionToken: token)
            guard session == self.session else { return nil }
            if let read {
                settleSender(slug, read.first { $0.id == slug }.map { .confirmed($0) } ?? .refused)
                senders = read.map { pendingSenders[$0.id] ?? $0 }
            } else {
                settleSender(slug, .unknown)
                senderErrors[slug] = Self.unconfirmedMessage
            }
            if let key = edit.workload?.key {
                await reloadMessages(about: key)
            }
        }
        return nil
    }

    /// The server answered the oldest change to this service. Later changes still on their way
    /// keep showing over what it confirmed.
    private func settleSender(_ slug: String, _ outcome: WriteOutcome<SenderPreference>) {
        guard var edits = senderEdits[slug], !edits.isEmpty else { return }
        let answered = edits.removeFirst()
        switch outcome {
        case .confirmed(var saved):
            if let workload = saved.savedWorkload {
                show(workload)
            }
            saved.savedWorkload = nil
            confirmedSenders[slug] = saved
        case .refused:
            break
        case .unknown:
            confirmedSenders[slug] = confirmedSenders[slug].map(answered.applied)
        }
        senderEdits[slug] = edits
        showEdits(slug)
        if edits.isEmpty {
            senderEdits[slug] = nil
            confirmedSenders[slug] = nil
            pendingSenders[slug] = nil
        }
    }

    private func showEdits(_ slug: String) {
        guard let confirmed = confirmedSenders[slug] else { return }
        let shown = senderEdits[slug, default: []].reduce(confirmed) { $1.applied(to: $0) }
        pendingSenders[slug] = shown
        replace(shown)
    }

    /// Whether a message's workload is unmuted: the owner's unanswered change to it, or else what
    /// the server said.
    func workloadEnabled(_ workload: Workload, slug: String) -> Bool {
        senderEdits[slug]?.last { $0.workload?.key == workload.key }?.enabled ?? workload.notificationsEnabled
    }

    /// Reads again every listed, opened or batched message about the workload, for the state the
    /// server holds.
    private func reloadMessages(about key: String) async {
        if messages.contains(where: { $0.workload?.key == key }) {
            await load(filter)
        }
        for (id, detail) in details where detail.message.workload?.key == key {
            await loadDetail(messageID: id)
        }
        for (id, batch) in batches where batch.contains(where: { $0.workload?.key == key }) {
            await loadBatch(id: id)
        }
    }

    /// Every listed or opened message about the workload, as the server confirmed it. A read that
    /// began before this answer keeps it too.
    private func show(_ workload: Workload) {
        readsSettled += 1
        settledWorkloads[workload.key] = (workload, readsSettled)
        func apply(_ message: inout MailboxMessage) {
            if message.workload?.key == workload.key {
                message.workload = workload
            }
        }
        for index in messages.indices {
            apply(&messages[index])
        }
        for batchID in batches.keys {
            for index in batches[batchID, default: []].indices {
                apply(&batches[batchID]![index])
            }
        }
        for id in details.keys {
            apply(&details[id]!.message)
        }
        for id in hiddenRows.keys {
            apply(&hiddenRows[id]!)
        }
    }

    /// Mutes or unmutes a service, or one workload inside it, from one of its messages, and offers
    /// to undo it. A service mute's `duration` sets when it ends; a workload mute has no end.
    func toggleMute(slug: String, workload: Workload? = nil, duration: MuteOption.Duration? = nil) async {
        if sender(slug) == nil {
            await loadSenders()
        }
        guard let current = sender(slug) else {
            senderErrors[slug] = sendersError ?? "This service is not registered."
            return
        }
        undo = nil
        let wasEnabled = workload.map { workloadEnabled($0, slug: slug) } ?? current.notificationsEnabled
        let saved = await setSender(
            .notificationsEnabled,
            !wasEnabled,
            slug: slug,
            end: wasEnabled && workload == nil ? duration.map(MuteEnd.after) : nil,
            workload: workload
        )
        if let saved, let revision = saved.revision {
            undo = SenderUndo(
                slug: slug,
                workload: workload,
                notificationsEnabled: wasEnabled,
                mutedUntil: workload == nil ? current.mutedUntil : nil,
                revision: revision
            )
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
            end: offered.mutedUntil.map(MuteEnd.at),
            workload: offered.workload,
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
