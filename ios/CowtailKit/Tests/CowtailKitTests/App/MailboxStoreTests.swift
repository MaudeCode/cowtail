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

    func testOpeningTheLastUnreadMessageWithdrawsMarkAllEvenAfterAnOlderRefresh() async {
        let api = FakeMailboxAPI(messages: [.fixture("last", unread: true)])
        let store = store(api: api)
        await store.load(MailboxFilter())
        XCTAssertNotNil(store.readAll)
        await api.holdListReads()
        let refresh = Task { await store.load(MailboxFilter()) }
        await api.waitUntilHeld()

        await store.open(messageID: "last")
        await api.releaseHeld(with: nil)
        await refresh.value

        XCTAssertEqual(store.unreadCount, 0)
        XCTAssertNil(store.readAll)
        await store.markAllRead()
        let writes = await api.readAllWrites
        XCTAssertTrue(writes.isEmpty)
    }

    func testMarkAllFollowsTheFilteredSendersLastUnreadAcrossPages() async {
        let other = MailboxMessageDetail.fixture("other", unread: true, sender: "doorbell")
        let rows = (0 ... 40).map { MailboxMessageDetail.fixture("m\($0)", unread: $0 == 0 || $0 == 40) }
        let api = FakeMailboxAPI(messages: rows + [other])
        let store = store(api: api)
        await store.load(MailboxFilter(senderSlug: "backups"))
        await store.setRead(true, messageID: "m0")
        XCTAssertEqual(store.readAll?.senderSlug, "backups")

        await store.setRead(true, messageID: "m40")
        XCTAssertEqual(store.unreadCount, 1)
        XCTAssertNil(store.readAll)
        await store.setRead(false, messageID: "m0")
        XCTAssertEqual(store.readAll?.senderSlug, "backups")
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
        XCTAssertNil(store.readAll)
        await api.releaseHeld(with: CowtailAPIError.refused("Message not found"))
        await write.value

        XCTAssertEqual(store.messages.first?.unread, true)
        XCTAssertEqual(store.unreadCount, 1)
        XCTAssertEqual(store.readErrors["m1"], "Message not found")
        XCTAssertNotNil(store.readAll)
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
        await store.load(MailboxFilter(scope: .unread))

        await store.setRead(true, messageID: "m1")

        XCTAssertEqual(store.messages.map(\.id), ["m2"])
    }

    func testAMessageThatLeftTheUnreadListKeepsItsRowForItsPage() async {
        let api = FakeMailboxAPI(messages: [.fixture("m1", unread: true)])
        let store = store(api: api)
        await store.load(MailboxFilter(scope: .unread))
        await api.holdWrites()

        let write = Task { await store.setRead(true, messageID: "m1") }
        await api.waitUntilHeld()

        XCTAssertEqual(store.messages.map(\.id), [])
        XCTAssertEqual(store.message("m1")?.unread, false)
        await api.releaseHeld(with: nil)
        await write.value
    }

    func testMarkAllReadIsOneWriteShownAtOnceThatReachesMessagesNotLoaded() async {
        // One more unread message than the first page holds.
        let api = FakeMailboxAPI(messages: (0 ... 40).map { .fixture("m\($0)", unread: true) })
        let store = store(api: api)
        await store.load(MailboxFilter())
        XCTAssertEqual(store.messages.count, 40)
        await api.holdWrites()

        let write = Task { await store.markAllRead() }
        await api.waitUntilHeld()
        XCTAssertFalse(store.messages.contains(where: \.unread))
        XCTAssertEqual(store.unreadCount, 1)
        XCTAssertNil(store.readAll)
        await api.releaseHeld(with: nil)
        await write.value

        let writes = await api.readAllWrites
        XCTAssertEqual(writes, [MailboxReadAll(before: MailboxMessageDetail.receivedAt)])
        XCTAssertEqual(store.unreadCount, 0)
    }

    func testHomeScreenReadClearsBeyondTheLastFilterAndLeavesOtherNotifications() async {
        let api = FakeMailboxAPI(messages: (0 ... 40).map { .fixture("m\($0)", unread: true) })
        let center = FakeNotificationCenter(delivered: [
            DeliveredItemNotification(identifier: "old", userInfo: ["mailboxMessageId": "m40"]),
            DeliveredItemNotification(identifier: "summary", userInfo: ["type": "item_batch", "batchId": "batch"]),
            DeliveredItemNotification(identifier: "roundup", itemIDs: []),
        ])
        let store = store(api: api, notificationCenter: center)
        let router = UniversalLinkRouter.makeForTesting()
        router.messageFilter = MailboxFilter(senderSlug: "other")
        await store.load(router.messageFilter)
        router.openActivity()
        let handled = await router.handleShortcut("inbox.markAllRead", mailbox: store)
        XCTAssertTrue(handled)
        XCTAssertEqual(router.selectedTab, .inbox)
        XCTAssertEqual(router.messageFilter, MailboxFilter())
        let writes = await api.readAllWrites
        XCTAssertEqual(writes, [MailboxReadAll(before: MailboxMessageDetail.receivedAt)])
        XCTAssertEqual(store.unreadCount, 0)
        let remaining = await center.delivered.map(\.identifier)
        XCTAssertEqual(remaining, ["roundup"])
    }

    func testARefusedMarkAllReadPutsBackEveryUnreadMarkAndShowsTheServersError() async {
        let api = FakeMailboxAPI(messages: [.fixture("m1", unread: true), .fixture("m2", unread: true)])
        let store = store(api: api)
        await store.load(MailboxFilter(senderSlug: "backups"))
        await api.holdWrites()

        let write = Task { await store.markAllRead() }
        await api.waitUntilHeld()
        await api.releaseHeld(with: CowtailAPIError.refused("Invalid before"))
        await write.value

        let writes = await api.readAllWrites
        XCTAssertEqual(writes.map(\.senderSlug), ["backups"])
        XCTAssertEqual(store.messages.map(\.unread), [true, true])
        XCTAssertEqual(store.unreadCount, 2)
        XCTAssertEqual(store.readAllError, "Invalid before")
        XCTAssertEqual(store.readAll, writes.first)
    }

    func testAMarkAllReadWithNoAnswerShowsTheListTheServerHolds() async {
        let api = FakeMailboxAPI(messages: [.fixture("m1", unread: true), .fixture("m2", unread: true)])
        let store = store(api: api)
        await store.load(MailboxFilter())
        // The connection drops before the server applies the write.
        await api.failNextWrite()

        await store.markAllRead()

        XCTAssertEqual(store.messages.map(\.unread), [true, true])
        XCTAssertEqual(store.unreadCount, 2)
        XCTAssertNil(store.readAllError)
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

    func testAWorkloadMuteLeavesItsServiceOnAndItsUndoUnmutesThatWorkload() async {
        let media = Workload(key: "/media/deployment/transcoder", name: "media/transcoder")
        var message = MailboxMessageDetail.fixture("crash")
        message.message.workload = media
        let api = FakeMailboxAPI(messages: [message], senders: [.fixture("alertmanager", revision: 3)])
        let store = store(api: api)
        await store.load(MailboxFilter())
        await store.loadSenders()

        await store.toggleMute(slug: "alertmanager", workload: media)
        // The message shows the workload as the server confirmed it.
        XCTAssertEqual(store.messages.first?.workload?.notificationsEnabled, false)
        XCTAssertEqual(store.sender("alertmanager")?.notificationsEnabled, true)
        XCTAssertEqual(
            store.offeredUndo,
            SenderUndo(slug: "alertmanager", workload: media, notificationsEnabled: true, revision: 4)
        )

        await store.undoMute()

        let last = await api.senderWrites.last
        XCTAssertEqual(last, SenderWrite(
            slug: "alertmanager",
            field: .notificationsEnabled,
            enabled: true,
            workload: media.key,
            expectedRevision: 4
        ))
        XCTAssertEqual(store.sender("alertmanager")?.mutedWorkloads, [])
        XCTAssertEqual(store.messages.first?.workload?.notificationsEnabled, true)
    }

    func testAWorkloadMuteWhoseReplyIsLostShowsWhatTheServerSavedOnItsMessage() async {
        let media = Workload(key: "/media/deployment/transcoder", name: "media/transcoder")
        var message = MailboxMessageDetail.fixture("crash")
        message.message.workload = media
        let api = FakeMailboxAPI(messages: [message], senders: [.fixture("alertmanager", revision: 3)])
        let store = store(api: api)
        await store.load(MailboxFilter())
        await store.loadSenders()
        await api.loseNextReply()

        await store.toggleMute(slug: "alertmanager", workload: media)

        let shown = try? XCTUnwrap(store.messages.first?.workload)
        XCTAssertEqual(shown?.notificationsEnabled, false)
        XCTAssertEqual(shown.map { store.workloadEnabled($0, slug: "alertmanager") }, false)
    }

    func testAListReadTakenBeforeAWorkloadMuteCannotBringTheOldStateBack() async {
        let media = Workload(key: "/media/deployment/transcoder", name: "media/transcoder")
        var message = MailboxMessageDetail.fixture("crash")
        message.message.workload = media
        let api = FakeMailboxAPI(messages: [message], senders: [.fixture("alertmanager", revision: 3)])
        let store = store(api: api)
        await store.load(MailboxFilter())
        await store.loadSenders()
        await api.holdListReads()

        let refresh = Task { await store.load(MailboxFilter()) }
        await api.waitUntilHeld()
        await store.toggleMute(slug: "alertmanager", workload: media)
        await api.releaseHeld(with: nil)
        await refresh.value

        XCTAssertEqual(store.messages.first?.workload?.notificationsEnabled, false)
    }

    func testAWorkloadMuteThatNeverLandedRollsBackOnItsBatchedMessage() async {
        let media = Workload(key: "/media/deployment/transcoder", name: "media/transcoder")
        var message = MailboxMessageDetail.fixture("crash")
        message.message.workload = media
        let api = FakeMailboxAPI(messages: [message], senders: [.fixture("alertmanager", revision: 3)])
        let store = store(api: api)
        await store.loadBatch(id: "batch")
        await store.loadSenders()
        await api.holdWrites()

        let mute = Task { await store.toggleMute(slug: "alertmanager", workload: media) }
        await api.waitUntilHeld()
        await api.releaseHeld(with: URLError(.networkConnectionLost))
        await mute.value

        XCTAssertEqual(store.batches["batch"]?.first?.workload?.notificationsEnabled, true)
    }

    func testAReadReplyFromBeforeAReconciledWorkloadMuteKeepsTheServersState() async {
        let media = Workload(key: "/media/deployment/transcoder", name: "media/transcoder")
        var message = MailboxMessageDetail.fixture("crash", unread: true)
        message.message.workload = media
        let api = FakeMailboxAPI(messages: [message], senders: [.fixture("alertmanager", revision: 3)])
        let store = store(api: api)
        await store.load(MailboxFilter())
        await store.loadDetail(messageID: "crash")
        await store.loadSenders()
        await api.holdReadReplies()

        let read = Task { await store.setRead(true, messageID: "crash") }
        await api.waitUntilHeld()
        // The mute never lands, and the reads after it say so.
        await api.failNextWrite()
        await store.toggleMute(slug: "alertmanager", workload: media)
        await api.releaseHeld(with: nil)
        await read.value

        XCTAssertEqual(store.details["crash"]?.message.workload?.notificationsEnabled, true)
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

        XCTAssertEqual(store.senders.map(\.id), ["doorbell", "backups"])
        await store.sortSenders(by: .name)

        let sorts = await api.sortsRead
        XCTAssertEqual(sorts, [.notifications, .name])
        XCTAssertEqual(store.senders.map(\.id), ["backups", "doorbell"])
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
    static let receivedAt = Date(timeIntervalSince1970: 1_800_000_000)

    static func fixture(_ id: String, unread: Bool = false, sender: String = "backups") -> MailboxMessageDetail {
        MailboxMessageDetail(
            message: MailboxMessage(
                id: id,
                sender: MessageSender(slug: sender, name: sender.capitalized),
                title: "Message \(id)",
                hasTitle: true,
                bodyPreview: "Body of \(id)",
                receivedAt: receivedAt,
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
    var workload: String?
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
    /// Every Mark all as read sent, refused or not.
    private(set) var readAllWrites: [MailboxReadAll] = []
    private(set) var senderWrites: [SenderWrite] = []
    private(set) var sortsRead: [SenderPreference.Sort] = []

    private var holdsWrites = false
    private var holdsListReads = false
    private var holdsReadReplies = false
    private var losesNextReply = false
    private var failsNextWrite = false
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

    /// The next write fails as a dropped connection does, before it is applied.
    func failNextWrite() {
        failsNextWrite = true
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
        if failsNextWrite {
            failsNextWrite = false
            throw URLError(.networkConnectionLost)
        }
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
        cursor: String?,
        limit: Int,
        sessionToken _: String
    ) async throws -> MailboxPage {
        let matching = messages.map(\.message).filter {
            (!filter.unreadOnly || $0.unread) && (filter.senderSlug == nil || $0.sender.slug == filter.senderSlug)
        }
        let start = cursor.flatMap(Int.init) ?? 0
        let end = min(start + limit, matching.count)
        let offer = matching.first.map { MailboxReadAll(before: $0.receivedAt, senderSlug: filter.senderSlug) }
        let page = MailboxPage(
            messages: Array(matching[start ..< end]),
            unreadCount: unreadCount,
            nextCursor: end < matching.count ? String(end) : nil,
            readAll: offer.flatMap { offer in
                cursor == nil && messages.contains { $0.message.unread && offer.covers($0.message) } ? offer : nil
            }
        )
        if holdsListReads {
            holdsListReads = false
            try await hold()
        }
        return page
    }

    /// Every message is in the one batch.
    func fetchBatch(id _: String, offset _: Int, sessionToken _: String) async throws -> MailboxBatchPage? {
        MailboxBatchPage(messages: messages.map(\.message))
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

    func markAllRead(_ request: MailboxReadAll, sessionToken _: String) async throws -> Int {
        readAllWrites.append(request)
        try await admit()
        for index in messages.indices where request.covers(messages[index].message) {
            messages[index].message.unread = false
        }
        try reply()
        return unreadCount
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
        workload: String?,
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
            workload: workload,
            expectedRevision: expectedRevision,
            end: end
        ))
        let named = workload.map { key in
            messages.compactMap(\.message.workload).first { $0.key == key } ?? Workload(key: key, name: key)
        }
        var saved = senders[index].showing(field, enabled, end: end, workload: named)
        saved.revision = (saved.revision ?? 0) + 1
        saved.savedWorkload = named.map { named in
            Workload(key: named.key, name: named.name, notificationsEnabled: !saved.mutedWorkloads.contains { $0.key == named.key })
        }
        senders[index] = saved
        // A read never carries the write's own answer.
        senders[index].savedWorkload = nil
        if let workload = saved.savedWorkload {
            for message in messages.indices where messages[message].message.workload?.key == workload.key {
                messages[message].message.workload = workload
            }
        }
        try reply()
        return saved
    }
}
