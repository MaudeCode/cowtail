import XCTest
@testable import CowtailKit

@MainActor
final class MailboxStoreTests: XCTestCase {
    private func store(
        api: FakeMailboxAPI,
        notificationCenter: FakeNotificationCenter = FakeNotificationCenter()
    ) -> MailboxStore {
        MailboxStore(api: api, sessionToken: { "session-token" }, notificationCenter: notificationCenter)
    }

    func testOpeningAMessageMarksItReadAndClearsItsNotificationAndBadge() async {
        let api = FakeMailboxAPI(messages: [.fixture("m1", unread: true), .fixture("m2", unread: true)])
        let center = FakeNotificationCenter(delivered: [
            DeliveredItemNotification(identifier: "push-1", userInfo: ["mailboxMessageId": "m1"]),
            DeliveredItemNotification(identifier: "push-2", userInfo: ["mailboxMessageId": "m2"]),
        ])
        let store = store(api: api, notificationCenter: center)
        await store.load(MailboxFilter())

        await store.open(messageID: "m1")

        XCTAssertEqual(store.messages.map(\.unread), [false, true])
        XCTAssertEqual(store.details["m1"]?.message.unread, false)
        XCTAssertEqual(store.unreadCount, 1)
        let badge = await center.badge
        let delivered = await center.delivered.map(\.identifier)
        XCTAssertEqual(badge, 1)
        XCTAssertEqual(delivered, ["push-2"])
    }

    func testARefusedReadPutsBackTheUnreadMarkAndCountAndShowsTheServersError() async {
        let api = FakeMailboxAPI(messages: [.fixture("m1", unread: true)])
        let store = store(api: api)
        await store.load(MailboxFilter())
        await api.holdWrites()

        let write = Task { await store.setRead(true, messageID: "m1") }
        await api.waitUntilHeld()
        XCTAssertEqual(store.messages.first?.unread, false)
        XCTAssertEqual(store.unreadCount, 0)
        await api.releaseHeld(with: CowtailAPIError.refused("Message not found"))
        await write.value

        XCTAssertEqual(store.messages.first?.unread, true)
        XCTAssertEqual(store.unreadCount, 1)
        XCTAssertEqual(store.readErrors["m1"], "Message not found")
    }

    func testARefusedReadLeavesAnotherMessagesConfirmedReadAlone() async {
        let api = FakeMailboxAPI(messages: [.fixture("m1", unread: true), .fixture("m2", unread: true)])
        let store = store(api: api)
        await store.load(MailboxFilter())
        await api.holdWrites()

        let refused = Task { await store.setRead(true, messageID: "m1") }
        await api.waitUntilHeld()
        await store.setRead(true, messageID: "m2")
        await api.releaseHeld(with: CowtailAPIError.refused("Message not found"))
        await refused.value

        XCTAssertEqual(store.messages.map(\.unread), [true, false])
        XCTAssertEqual(store.unreadCount, 1)
    }

    func testATotalFromAnOlderWriteDoesNotReplaceANewerOne() async {
        let api = FakeMailboxAPI(messages: [.fixture("m1", unread: true), .fixture("m2", unread: true)])
        let store = store(api: api)
        await store.load(MailboxFilter())
        // The server marks m1 read and counts one unread, but that reply is slow to arrive.
        await api.holdReadReplies()

        let slow = Task { await store.setRead(true, messageID: "m1") }
        await api.waitUntilHeld()
        await store.setRead(true, messageID: "m2")
        await api.releaseHeld(with: nil)
        await slow.value

        XCTAssertEqual(store.unreadCount, 0)
    }

    func testMarkingUnreadWhileTheReadIsOnItsWayShowsAtOnceAndIsSentAfterIt() async {
        let api = FakeMailboxAPI(messages: [.fixture("m1", unread: true)])
        let store = store(api: api)
        await store.load(MailboxFilter())
        await api.holdWrites()

        let read = Task { await store.setRead(true, messageID: "m1") }
        await api.waitUntilHeld()
        let unread = Task.immediate { await store.setRead(false, messageID: "m1") }
        XCTAssertEqual(store.messages.first?.unread, true)
        XCTAssertEqual(store.unreadCount, 1)
        await api.releaseHeld(with: nil)
        await read.value
        await unread.value

        let writes = await api.readWrites
        XCTAssertEqual(writes, 2)
        XCTAssertEqual(store.messages.first?.unread, true)
        XCTAssertEqual(store.unreadCount, 1)
    }

    func testAnAnswerThatArrivesAfterSignOutChangesNothing() async {
        let api = FakeMailboxAPI(messages: [.fixture("m1", unread: true)])
        let center = FakeNotificationCenter()
        let store = store(api: api, notificationCenter: center)
        await store.load(MailboxFilter())
        await api.holdWrites()

        let write = Task { await store.setRead(true, messageID: "m1") }
        await api.waitUntilHeld()
        store.discard()
        await api.releaseHeld(with: nil)
        await write.value

        XCTAssertNil(store.unreadCount)
        XCTAssertTrue(store.details.isEmpty)
        let badge = await center.badge
        XCTAssertEqual(badge, 1)
    }

    func testAReadWhoseReplyWasLostIsSettledByTheServerAndNeverSentAgain() async {
        let api = FakeMailboxAPI(messages: [.fixture("m1", unread: true)])
        let store = store(api: api)
        await store.load(MailboxFilter())
        // The server applies the write, then the connection drops before the reply.
        await api.loseNextReply()

        await store.setRead(true, messageID: "m1")

        let writes = await api.readWrites
        XCTAssertEqual(writes, 1)
        XCTAssertEqual(store.messages.first?.unread, false)
        XCTAssertEqual(store.unreadCount, 0)
        XCTAssertNil(store.readErrors["m1"])
    }

    func testAListReadDuringAWriteKeepsShowingTheOwnersChange() async {
        let api = FakeMailboxAPI(messages: [.fixture("m1", unread: true)])
        let store = store(api: api)
        await store.load(MailboxFilter())
        await api.holdWrites()

        let write = Task { await store.setRead(true, messageID: "m1") }
        await api.waitUntilHeld()
        await store.load(MailboxFilter())
        XCTAssertEqual(store.messages.first?.unread, false)

        await api.releaseHeld(with: nil)
        await write.value
    }

    func testAListReadTakenBeforeAReadWasConfirmedDoesNotBringTheUnreadMarkBack() async {
        let api = FakeMailboxAPI(messages: [.fixture("m1", unread: true), .fixture("m2", unread: true)])
        let store = store(api: api)
        await store.load(MailboxFilter())
        await api.holdListReads()

        let refresh = Task { await store.load(MailboxFilter()) }
        await api.waitUntilHeld()
        await store.setRead(true, messageID: "m1")
        await api.releaseHeld(with: nil)
        await refresh.value

        XCTAssertEqual(store.messages.map(\.unread), [false, true])
        XCTAssertEqual(store.unreadCount, 1)
    }

    func testMarkingReadUnderTheUnreadFilterTakesTheMessageOutOfTheList() async {
        let api = FakeMailboxAPI(messages: [.fixture("m1", unread: true), .fixture("m2", unread: true)])
        let store = store(api: api)
        await store.load(MailboxFilter(unreadOnly: true))

        await store.setRead(true, messageID: "m1")

        XCTAssertEqual(store.messages.map(\.id), ["m2"])
    }

    func testAMessageThatLeftTheUnreadListKeepsItsRowForItsPage() async {
        let api = FakeMailboxAPI(messages: [.fixture("m1", unread: true)])
        let store = store(api: api)
        await store.load(MailboxFilter(unreadOnly: true))
        await api.holdWrites()

        let write = Task { await store.setRead(true, messageID: "m1") }
        await api.waitUntilHeld()

        XCTAssertEqual(store.messages.map(\.id), [])
        XCTAssertEqual(store.message("m1")?.unread, false)
        await api.releaseHeld(with: nil)
        await write.value
    }

    func testMarkAllReadWritesOnceForEachUnreadMessageListed() async {
        let api = FakeMailboxAPI(messages: [
            .fixture("m1", unread: true), .fixture("m2"), .fixture("m3", unread: true),
        ])
        let store = store(api: api)
        await store.load(MailboxFilter())

        await store.markAllRead()

        let writes = await api.readWrites
        XCTAssertEqual(writes, 2)
        XCTAssertEqual(store.unreadCount, 0)
        XCTAssertEqual(store.messages.map(\.unread), [false, false, false])
    }

    func testAQuickMuteOffersAnUndoThatNamesTheRevisionItReverses() async {
        let api = FakeMailboxAPI(senders: [.fixture("backups", revision: 3)])
        let store = store(api: api)
        await store.loadSenders()

        await store.toggleMute(slug: "backups")
        XCTAssertEqual(store.sender("backups")?.mode, .urgentOnly)
        XCTAssertEqual(store.offeredUndo, SenderUndo(slug: "backups", notificationsEnabled: true, revision: 4))

        await store.undoMute()

        let last = await api.senderWrites.last
        XCTAssertEqual(last, SenderWrite(slug: "backups", field: .notificationsEnabled, enabled: true, expectedRevision: 4))
        XCTAssertEqual(store.sender("backups")?.notificationsEnabled, true)
        XCTAssertNil(store.offeredUndo)
    }

    func testUndoIsWithdrawnOnceTheServiceHasChangedAgain() async {
        let api = FakeMailboxAPI(senders: [.fixture("backups", revision: 3)])
        let store = store(api: api)
        await store.loadSenders()
        await store.toggleMute(slug: "backups")

        // The owner changes the service again, which moves it past the undo's revision.
        await store.setSender(.allowUrgentWhileMuted, false, slug: "backups")

        XCTAssertNil(store.offeredUndo)
    }

    func testARefusedServiceChangePutsTheSwitchBackAndShowsTheServersError() async {
        let api = FakeMailboxAPI(senders: [.fixture("backups", revision: 3)])
        let store = store(api: api)
        await store.loadSenders()
        await api.holdWrites()

        let write = Task { await store.setSender(.notificationsEnabled, false, slug: "backups") }
        await api.waitUntilHeld()
        XCTAssertEqual(store.sender("backups")?.notificationsEnabled, false)
        await api.releaseHeld(with: CowtailAPIError.refused("This service changed since then."))
        _ = await write.value

        XCTAssertEqual(store.sender("backups")?.notificationsEnabled, true)
        XCTAssertEqual(store.sender("backups")?.revision, 3)
        XCTAssertEqual(store.senderErrors["backups"], "This service changed since then.")
    }

    func testATimedMuteShowsWhenItEndsAtOnceAndARefusalPutsTheSwitchBack() async {
        let api = FakeMailboxAPI(senders: [.fixture("backups", revision: 3)])
        let store = store(api: api)
        await store.loadSenders()
        await api.holdWrites()

        let write = Task { await store.setSender(.notificationsEnabled, false, slug: "backups", end: .after(.hour)) }
        await api.waitUntilHeld()
        XCTAssertEqual(store.sender("backups")?.mutedUntil, SenderPreference.inAnHour)
        await api.releaseHeld(with: CowtailAPIError.refused("This service changed since then."))
        _ = await write.value

        XCTAssertEqual(store.sender("backups")?.notificationsEnabled, true)
        XCTAssertNil(store.sender("backups")?.mutedUntil)
        XCTAssertEqual(store.senderErrors["backups"], "This service changed since then.")
    }

    func testAMuteFromTheMessageMenuSendsHowLongTheOwnerChose() async {
        let api = FakeMailboxAPI(senders: [.fixture("backups", revision: 3)])
        let store = store(api: api)
        await store.loadSenders()

        await store.toggleMute(slug: "backups", duration: .hour)

        let writes = await api.senderWrites
        XCTAssertEqual(writes, [SenderWrite(
            slug: "backups",
            field: .notificationsEnabled,
            enabled: false,
            expectedRevision: nil,
            end: .after(.hour)
        )])
        XCTAssertEqual(store.sender("backups")?.mutedUntil, SenderPreference.inAnHour)
    }

    func testUndoingAnUnmutePutsBackWhenTheMuteWasToEnd() async {
        let muted = SenderPreference.fixture("backups", revision: 3)
            .showing(.notificationsEnabled, false, end: .after(.hour))
        let api = FakeMailboxAPI(senders: [muted])
        let store = store(api: api)
        await store.loadSenders()

        await store.toggleMute(slug: "backups")
        await store.undoMute()

        let writes = await api.senderWrites
        XCTAssertEqual(writes.last, SenderWrite(
            slug: "backups",
            field: .notificationsEnabled,
            enabled: false,
            expectedRevision: 4,
            end: .at(SenderPreference.inAnHour)
        ))
        XCTAssertEqual(store.sender("backups")?.mutedUntil, SenderPreference.inAnHour)
    }

    func testAServiceChangeMadeWhileAnotherIsOnItsWayShowsAtOnceAndIsSentAfterIt() async {
        let api = FakeMailboxAPI(senders: [.fixture("backups", revision: 3)])
        let store = store(api: api)
        await store.loadSenders()
        await api.holdWrites()

        let mute = Task { await store.setSender(.notificationsEnabled, false, slug: "backups") }
        await api.waitUntilHeld()
        let urgent = Task.immediate { await store.setSender(.allowUrgentWhileMuted, false, slug: "backups") }
        XCTAssertEqual(store.sender("backups")?.mode, .muted)
        await api.releaseHeld(with: nil)
        _ = await mute.value
        _ = await urgent.value

        let writes = await api.senderWrites.map(\.field)
        XCTAssertEqual(writes, [.notificationsEnabled, .allowUrgentWhileMuted])
        XCTAssertEqual(store.sender("backups")?.mode, .muted)
        XCTAssertEqual(store.sender("backups")?.revision, 5)
    }

    func testSortingServicesByNotificationsShowsTheServersOrder() async {
        var busy = SenderPreference.fixture("doorbell", revision: 1)
        busy.notificationCount = 9
        let api = FakeMailboxAPI(senders: [.fixture("backups", revision: 1), busy])
        let store = store(api: api)
        await store.loadSenders()

        await store.sortSenders(by: .notifications)

        let sorts = await api.sortsRead
        XCTAssertEqual(sorts, [.name, .notifications])
        XCTAssertEqual(store.senders.map(\.id), ["doorbell", "backups"])
    }

    func testAServiceChangeWhoseReplyWasLostShowsWhatTheServerSaved() async {
        let api = FakeMailboxAPI(senders: [.fixture("backups", revision: 3)])
        let store = store(api: api)
        await store.loadSenders()
        await api.loseNextReply()

        await store.setSender(.notificationsEnabled, false, slug: "backups")

        let writes = await api.senderWrites.count
        XCTAssertEqual(writes, 1)
        XCTAssertEqual(store.sender("backups")?.notificationsEnabled, false)
        XCTAssertEqual(store.sender("backups")?.revision, 4)
    }
}

private extension MailboxMessageDetail {
    static func fixture(_ id: String, unread: Bool = false) -> MailboxMessageDetail {
        MailboxMessageDetail(
            message: MailboxMessage(
                id: id,
                sender: MessageSender(slug: "backups", name: "Backups"),
                title: "Message \(id)",
                hasTitle: true,
                bodyPreview: "Body of \(id)",
                receivedAt: Date(timeIntervalSince1970: 1_800_000_000),
                unread: unread
            ),
            body: "Body of \(id)"
        )
    }
}

private extension SenderPreference {
    static let inAnHour = Date(timeIntervalSince1970: 1_800_003_600)

    static func fixture(_ slug: String, revision: Int) -> SenderPreference {
        SenderPreference(
            sender: MessageSender(slug: slug, name: slug.capitalized),
            revision: revision,
            notificationsEnabled: true,
            allowUrgentWhileMuted: true,
            mode: .all,
            muteOptions: [MuteOption(duration: .hour, until: inAnHour), MuteOption(duration: .indefinite)]
        )
    }
}

private struct SenderWrite: Equatable {
    let slug: String
    let field: SenderPreference.Field
    let enabled: Bool
    let expectedRevision: Int?
    var end: MuteEnd?
}

/// Answers like the server: the messages and services it holds, with the owner's writes applied.
/// A held write waits at the server until the test releases it, with a refusal or not. A held list
/// read is answered from what the server held when it arrived, once the test releases it.
private actor FakeMailboxAPI: MailboxAPIClient {
    private var messages: [MailboxMessageDetail]
    private var senders: [SenderPreference]
    private(set) var readWrites = 0
    private(set) var senderWrites: [SenderWrite] = []
    private(set) var sortsRead: [SenderPreference.Sort] = []

    private var holdsWrites = false
    private var holdsListReads = false
    private var holdsReadReplies = false
    private var losesNextReply = false
    private var heldWrite: CheckedContinuation<Error?, Never>?
    private var heldWaiters: [CheckedContinuation<Void, Never>] = []

    init(messages: [MailboxMessageDetail] = [], senders: [SenderPreference] = []) {
        self.messages = messages
        self.senders = senders
    }

    func holdWrites() {
        holdsWrites = true
    }

    func holdListReads() {
        holdsListReads = true
    }

    /// The next read write is applied, and its reply waits until the test releases it.
    func holdReadReplies() {
        holdsReadReplies = true
    }

    /// The next write is applied, then fails as a dropped connection does.
    func loseNextReply() {
        losesNextReply = true
    }

    func waitUntilHeld() async {
        if heldWrite != nil {
            return
        }
        await withCheckedContinuation { heldWaiters.append($0) }
    }

    func releaseHeld(with error: Error?) {
        heldWrite?.resume(returning: error)
        heldWrite = nil
    }

    /// Runs before a write is applied: a held write waits here, and a refusal applies nothing.
    private func admit() async throws {
        guard holdsWrites else { return }
        holdsWrites = false
        try await hold()
    }

    private func hold() async throws {
        let refusal = await withCheckedContinuation { (continuation: CheckedContinuation<Error?, Never>) in
            heldWrite = continuation
            heldWaiters.forEach { $0.resume() }
            heldWaiters = []
        }
        if let refusal {
            throw refusal
        }
    }

    private func reply() throws {
        if losesNextReply {
            losesNextReply = false
            throw URLError(.networkConnectionLost)
        }
    }

    private var unreadCount: Int {
        messages.count(where: \.message.unread)
    }

    func fetchMessages(
        _ filter: MailboxFilter,
        cursor _: String?,
        limit _: Int,
        sessionToken _: String
    ) async throws -> MailboxPage {
        let page = MailboxPage(
            messages: messages.map(\.message).filter { !filter.unreadOnly || $0.unread },
            unreadCount: unreadCount
        )
        if holdsListReads {
            holdsListReads = false
            try await hold()
        }
        return page
    }

    func fetchBatch(id _: String, offset _: Int, sessionToken _: String) async throws -> MailboxBatchPage? {
        nil
    }

    func fetchMessage(id: String, sessionToken _: String) async throws -> MailboxMessageDetail? {
        messages.first { $0.message.id == id }
    }

    func setMessageRead(id: String, read: Bool, sessionToken _: String) async throws -> MailboxReadReply {
        try await admit()
        guard let index = messages.firstIndex(where: { $0.message.id == id }) else {
            throw CowtailAPIError.refused("Message not found")
        }
        readWrites += 1
        messages[index].message.unread = !read
        try reply()
        let answer = MailboxReadReply(detail: messages[index], unreadCount: unreadCount)
        if holdsReadReplies {
            holdsReadReplies = false
            try await hold()
        }
        return answer
    }

    func fetchSenderPreferences(sort: SenderPreference.Sort, sessionToken _: String) async throws -> [SenderPreference] {
        sortsRead.append(sort)
        return sort == .notifications ? senders.sorted { $0.notificationCount > $1.notificationCount } : senders
    }

    func setSenderPreference(
        slug: String,
        field: SenderPreference.Field,
        enabled: Bool,
        end: MuteEnd?,
        expectedRevision: Int?,
        sessionToken _: String
    ) async throws -> SenderPreference {
        try await admit()
        guard let index = senders.firstIndex(where: { $0.id == slug }) else {
            throw CowtailAPIError.refused("Service not found")
        }
        senderWrites.append(SenderWrite(
            slug: slug,
            field: field,
            enabled: enabled,
            expectedRevision: expectedRevision,
            end: end
        ))
        var saved = senders[index].showing(field, enabled, end: end)
        saved.revision = (saved.revision ?? 0) + 1
        senders[index] = saved
        try reply()
        return saved
    }
}
