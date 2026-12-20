import Foundation
import UserNotifications

/// A delivered notification and what it announces: the message a push carried, and its item for
/// an item push or every item of a `today` batch that lists them. Anything else (the roundup, a
/// test notification) announces neither.
struct DeliveredItemNotification: Equatable, Sendable {
    let identifier: String
    let itemIDs: [String]
    var messageID: String?
    var batchID: String?

    init(identifier: String, itemIDs: [String], messageID: String? = nil) {
        self.identifier = identifier
        self.itemIDs = itemIDs
        self.messageID = messageID
    }

    init(identifier: String, userInfo: [AnyHashable: Any]) {
        let itemIDs = (userInfo["itemId"] as? String).map { [$0] } ?? userInfo["itemIds"] as? [String]
        self.init(
            identifier: identifier,
            itemIDs: itemIDs ?? [],
            messageID: userInfo["mailboxMessageId"] as? String
        )
        if messageID == nil, userInfo["type"] as? String == "item_batch" {
            batchID = userInfo["batchId"] as? String
        }
    }
}

/// A notification the app posts itself, at once.
struct LocalNotification: Equatable, Sendable {
    let title: String
    let body: String
    /// Groups it with the push it is about.
    let threadIdentifier: String
    /// What a tap opens, read as a push's is.
    let userInfo: [String: String]
}

/// The notification center calls that keep the badge and delivered notifications in line with
/// the server, and post the app's own notifications; unit tests fake it.
protocol DeliveredNotificationCenter: Sendable {
    func setBadgeCount(_ count: Int) async
    func deliveredItemNotifications() async -> [DeliveredItemNotification]
    func removeDeliveredNotifications(withIdentifiers identifiers: [String]) async
    func post(_ notification: LocalNotification) async
}

struct SystemNotificationCenter: DeliveredNotificationCenter {
    func setBadgeCount(_ count: Int) async {
        try? await UNUserNotificationCenter.current().setBadgeCount(count)
    }

    func deliveredItemNotifications() async -> [DeliveredItemNotification] {
        await UNUserNotificationCenter.current().deliveredNotifications().map { notification in
            DeliveredItemNotification(
                identifier: notification.request.identifier,
                userInfo: notification.request.content.userInfo
            )
        }
    }

    func removeDeliveredNotifications(withIdentifiers identifiers: [String]) async {
        UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: identifiers)
    }

    func post(_ notification: LocalNotification) async {
        let content = UNMutableNotificationContent()
        content.title = notification.title
        content.body = notification.body
        content.threadIdentifier = notification.threadIdentifier
        content.userInfo = notification.userInfo
        content.sound = .default
        try? await UNUserNotificationCenter.current().add(
            UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: nil)
        )
    }
}

/// The server decides the badge and which items stay live; the app only applies them. An item
/// notification goes once none of its items is live, so a batch stays while any of its items does.
enum DeliveredNotifications {
    /// Activity owns the live item list. Its possibly older read cannot set the mailbox badge.
    static func reconcile(liveItemIDs: Set<String>, in center: any DeliveredNotificationCenter) async {
        await remove(in: center) { !$0.itemIDs.isEmpty && $0.itemIDs.allSatisfy { !liveItemIDs.contains($0) } }
    }

    /// Snapshot only Cowtail messages and digests. Local errors, roundups and test
    /// notifications are not part of the mailbox.
    static func mailboxIDs(in center: any DeliveredNotificationCenter) async -> [String] {
        await center.deliveredItemNotifications()
            .filter { $0.messageID != nil || $0.batchID != nil }
            .map(\.identifier)
    }

    /// Applied on every read of All messages and every read-state write: the badge is the
    /// server's unread count, and a notification goes once the message it carried is read.
    static func show(
        unreadCount: Int, readMessageIDs: Set<String>, previous: [String] = [], in center: any DeliveredNotificationCenter
    ) async {
        await center.setBadgeCount(unreadCount)
        if unreadCount == 0, !previous.isEmpty {
            await center.removeDeliveredNotifications(withIdentifiers: previous)
            return
        }
        guard !readMessageIDs.isEmpty else { return }
        await remove(in: center) { $0.messageID.map(readMessageIDs.contains) ?? false }
    }

    fileprivate static func remove(
        in center: any DeliveredNotificationCenter,
        matching: (DeliveredItemNotification) -> Bool
    ) async {
        let stale = await center.deliveredItemNotifications().filter(matching).map(\.identifier)
        if !stale.isEmpty {
            await center.removeDeliveredNotifications(withIdentifiers: stale)
        }
    }
}

/// The background push the server sends a few seconds after items stop being live. iOS
/// throttles background pushes, so this is only the fast path; the inbox's badge and live items,
/// applied on every load and every return to the foreground, are the guarantee.
struct ItemSyncPush: Equatable, Sendable {
    let badge: Int
    let itemIDs: Set<String>
    let readMessages: Set<String>
    let readBatches: Set<String>

    init?(userInfo: [AnyHashable: Any]) {
        guard userInfo["type"] as? String == "item_sync",
              let badge = userInfo["badge"] as? Int,
              let itemIDs = userInfo["itemIds"] as? [String]
        else {
            return nil
        }
        self.badge = badge
        self.itemIDs = Set(itemIDs)
        readMessages = Set(userInfo["readMessageIds"] as? [String] ?? [])
        readBatches = Set(userInfo["readBatchIds"] as? [String] ?? [])
    }

    func apply(in center: any DeliveredNotificationCenter) async {
        await center.setBadgeCount(badge)
        guard !itemIDs.isEmpty || !readMessages.isEmpty || !readBatches.isEmpty else { return }
        await DeliveredNotifications.remove(in: center) { notification in
            if let id = notification.messageID, readMessages.contains(id) {
                return true
            }
            if let id = notification.batchID, readBatches.contains(id) {
                return true
            }
            return !notification.itemIDs.isEmpty && notification.itemIDs.allSatisfy(itemIDs.contains)
        }
    }
}
