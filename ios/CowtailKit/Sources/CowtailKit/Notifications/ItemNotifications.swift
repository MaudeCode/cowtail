import Foundation
import UserNotifications

/// The categories the server sets on item pushes, their actions, and the item action each sends.
enum ItemNotifications {
    enum Category {
        static let approval = "ITEM_APPROVAL"
        /// The server sends approvals in this one while the owner requires Face ID.
        static let approvalWithAuth = "ITEM_APPROVAL_AUTH"
        static let question = "ITEM_QUESTION"
        static let ack = "ITEM_ACK"
        static let mailbox = "MAILBOX"
    }

    enum Action: String, CaseIterable {
        case approve = "ITEM_APPROVE"
        case deny = "ITEM_DENY"
        case reply = "ITEM_REPLY"
        case acknowledge = "ITEM_ACKNOWLEDGE"
        case snooze = "ITEM_SNOOZE_1H"

        /// The action as a failure names it: "Couldn't approve …".
        var failureVerb: String {
            switch self {
            case .approve: "approve"
            case .deny: "deny"
            case .reply: "reply to"
            case .acknowledge: "acknowledge"
            case .snooze: "snooze"
            }
        }
    }

    static let snoozeInterval: TimeInterval = 60 * 60

    /// Whether an answer from this category passed Face ID; nil for categories without
    /// approvals.
    static func authenticated(categoryIdentifier: String) -> Bool? {
        switch categoryIdentifier {
        case Category.approvalWithAuth: true
        case Category.approval: false
        default: nil
        }
    }

    /// Every item category: its answers, then Acknowledge and Snooze. The server picks the
    /// approval one per push from the owner's setting, so each device protects Approve and Deny
    /// alike; Acknowledge and Snooze answer nothing and never ask for Face ID.
    static func categories() -> Set<UNNotificationCategory> {
        [
            category(Category.mailbox, answers: []),
            category(Category.approval, answers: approvalActions(options: [])),
            category(Category.approvalWithAuth, answers: approvalActions(options: [.authenticationRequired])),
            category(Category.question, answers: [
                UNTextInputNotificationAction(
                    identifier: Action.reply.rawValue,
                    title: "Reply",
                    options: [],
                    textInputButtonTitle: "Send",
                    textInputPlaceholder: "Reply"
                ),
            ]),
            category(Category.ack, answers: []),
        ]
    }

    /// Whether a tap on a notification of this category opens an item push, which acknowledges
    /// the item. Cowtail's own failure notices carry no category.
    static func isItemCategory(_ identifier: String) -> Bool {
        [Category.approval, Category.approvalWithAuth, Category.question, Category.ack].contains(identifier)
    }

    private static func category(_ identifier: String, answers: [UNNotificationAction]) -> UNNotificationCategory {
        UNNotificationCategory(
            identifier: identifier,
            actions: identifier == Category.mailbox ? [] : answers + [
                UNNotificationAction(identifier: Action.acknowledge.rawValue, title: "Acknowledge", options: []),
                UNNotificationAction(identifier: Action.snooze.rawValue, title: "Snooze 1h", options: []),
            ],
            intentIdentifiers: [],
            options: [.customDismissAction]
        )
    }

    private static func approvalActions(options: UNNotificationActionOptions) -> [UNNotificationAction] {
        [
            UNNotificationAction(identifier: Action.approve.rawValue, title: "Approve", options: options),
            UNNotificationAction(identifier: Action.deny.rawValue, title: "Deny", options: options.union(.destructive)),
        ]
    }

    /// The action a notification button sends; nil for a tap, a dismissal or an empty reply.
    static func request(
        actionIdentifier: String,
        replyText: String?,
        now: Date
    ) -> ItemActionRequest? {
        switch Action(rawValue: actionIdentifier) {
        case .approve:
            return .approve
        case .deny:
            return .deny
        case .acknowledge:
            return .ack
        case .snooze:
            return .snooze(until: now.addingTimeInterval(snoozeInterval))
        case .reply:
            guard let text = replyText?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty else {
                return nil
            }
            return .reply(text)
        case nil:
            return nil
        }
    }

    /// Tells the owner an answer from a notification failed; a tap opens the item.
    /// `error` is nil when there was no session to send it with.
    static func failure(
        of action: Action,
        itemID: String,
        itemTitle: String,
        threadIdentifier: String,
        error: (any Error)?
    ) -> LocalNotification {
        LocalNotification(
            title: "Couldn't \(action.failureVerb) “\(itemTitle)”",
            body: "\(failureReason(error)) Open Cowtail to retry.",
            threadIdentifier: threadIdentifier,
            userInfo: ["itemId": itemID]
        )
    }

    private static func failureReason(_ error: (any Error)?) -> String {
        guard let error else {
            return signInAgain
        }
        if NetworkErrorClassifier.isOffline(error) {
            return "You're offline."
        }
        guard case CowtailAPIError.refused(let message) = error else {
            // The answer may have landed.
            return "Cowtail has not confirmed your answer yet."
        }
        if message == "Unauthorized" {
            return signInAgain
        }
        // The server's words, as the item page shows them.
        return message.hasSuffix(".") ? message : "\(message)."
    }

    private static let signInAgain = "Sign in to Cowtail again."
}
