import Foundation

/// Who sent a message: a registered source's stable slug with the name and icon the server shows for it.
struct MessageSender: Hashable, Sendable {
    let slug: String
    let name: String
    var iconURL: URL?
}

/// One row of All messages. The server decides every field; `unread` also shows the owner's own write.
struct MailboxMessage: Identifiable, Hashable, Sendable {
    let id: String
    let sender: MessageSender
    let title: String
    /// False when the sender gave no title: the row and the page lead with the body.
    let hasTitle: Bool
    let bodyPreview: String
    let receivedAt: Date
    var unread: Bool
    /// The item behind the message, when a richer integration sent it.
    var itemID: String?
}

struct MailboxMessageDetail: Hashable, Sendable {
    var message: MailboxMessage
    let body: String
    var links: [ItemLink] = []
}

/// The filter behind the Inbox's filter button. The server applies all of it.
struct MailboxFilter: Hashable, Sendable {
    var senderSlug: String?
    var unreadOnly = false
    var search = ""

    var trimmedSearch: String? {
        let trimmed = search.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : trimmed
    }

    var isActive: Bool {
        senderSlug != nil || unreadOnly || trimmedSearch != nil
    }
}

struct MailboxPage: Sendable {
    var messages: [MailboxMessage]
    /// The owner's unread count, which the app icon's badge shows.
    var unreadCount: Int
    /// The server is still importing messages from before the mailbox existed.
    var historyPending = false
    var nextCursor: String?
}

struct MailboxBatchPage: Sendable {
    var messages: [MailboxMessage]
    var nextOffset: Int?
}

struct MailboxReadReply: Sendable {
    let detail: MailboxMessageDetail
    let unreadCount: Int
}

/// One registered service and whether it may interrupt the owner.
struct SenderPreference: Identifiable, Hashable, Sendable {
    enum Mode: String, Sendable {
        case all
        case urgentOnly = "urgent_only"
        case muted
    }

    /// One switch; a write changes exactly one.
    enum Field: String, Sendable {
        case notificationsEnabled
        case allowUrgentWhileMuted
        case alertOnce
    }

    /// The order the server lists services in.
    enum Sort: String, Sendable, CaseIterable {
        case name
        case notifications
    }

    let sender: MessageSender
    /// Counts the service's saved changes; an Undo names the one it reverses.
    var revision: Int?
    var notificationsEnabled: Bool
    var allowUrgentWhileMuted: Bool
    var mode: Mode
    /// Stops at the first push of an urgent item instead of re-sending it.
    var alertOnce = false
    /// Whether the server offers Alert once: the service re-sent lately, or it is already on.
    var alertOnceOffered = false
    /// Pushes that reached a device over the server's counting window, and the re-sends among them.
    var notificationCount = 0
    var resendCount = 0

    var id: String { sender.slug }

    /// The preference as the owner's own write leaves it, until the server answers.
    func showing(_ field: Field, _ enabled: Bool) -> SenderPreference {
        var shown = self
        switch field {
        case .notificationsEnabled: shown.notificationsEnabled = enabled
        case .allowUrgentWhileMuted: shown.allowUrgentWhileMuted = enabled
        case .alertOnce: shown.alertOnce = enabled
        }
        shown.mode = shown.notificationsEnabled ? .all : shown.allowUrgentWhileMuted ? .urgentOnly : .muted
        return shown
    }
}

/// The offer to reverse the quick mute or unmute the owner just made.
struct SenderUndo: Equatable, Sendable {
    let slug: String
    /// The setting Undo puts back.
    let notificationsEnabled: Bool
    /// The revision the change produced; Undo is offered while the service still holds it.
    let revision: Int
}
