import Foundation

// The item and the Inbox use the same server-provided interpretation, including grouping.
typealias MessageBrief = Components.Schemas.MessageBrief
typealias MessageLane = Components.Schemas.MessageLane
typealias MailboxHighlights = Components.Schemas.MailboxPage.HighlightsPayload

/// Who sent a message: a registered source's stable slug with the name and icon the server shows for it.
struct MessageSender: Hashable, Sendable {
    let slug: String
    let name: String
    var iconURL: URL?
}

/// One workload inside a service, as the server names it from an alert's producer labels.
struct Workload: Hashable, Sendable {
    /// Stable across alerts; the server's key for the workload's mute.
    let key: String
    let name: String
    /// Whether the owner left the workload unmuted, as the server last said.
    var notificationsEnabled = true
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
    /// The workload the message is about, when its producer named one: the message offers to
    /// mute that workload alone.
    var workload: Workload?
    /// Where that item stands, present exactly when `itemID` is.
    var itemStatus: ItemStatus?
    var receivedDate: String?
    var brief: MessageBrief?
}

/// A message's item at a glance, which the server derives from the item's standing.
enum ItemStatus: String, Hashable, Sendable {
    case needsYou = "needs_you"
    case inProgress = "in_progress"
    case handled
}

struct MailboxMessageDetail: Hashable, Sendable {
    var message: MailboxMessage
    let body: String
    var links: [ItemLink] = []
    var delivery: MailboxDelivery?
    /// Included on a page read. Read-state replies omit the history.
    var earlier: [MailboxMessage]?
}

/// What became of a message's notification, as the server recorded it.
struct MailboxDelivery: Hashable, Sendable {
    enum Outcome: String, Sendable {
        case sent, suppressed, failed, pending
    }

    /// Why a suppressed notification was held back.
    enum Reason: String, Sendable {
        case sourceMuted = "source_muted"
        case workloadMuted = "workload_muted"
        case whenever, maintenance, handled
    }

    let outcome: Outcome
    var reason: Reason?
}

/// One choice of a service's mute menu, with when the server would end it.
struct MuteOption: Hashable, Sendable {
    enum Duration: String, Sendable {
        case hour, morning, indefinite
    }

    let duration: Duration
    /// Nil for a mute with no end.
    var until: Date?
}

/// How a mute ends: after one of the menu's durations, or at the end an Undo puts back.
enum MuteEnd: Hashable, Sendable {
    case after(MuteOption.Duration)
    case at(Date)
}

/// The filter behind the Inbox's filter button. The server applies all of it.
struct MailboxFilter: Hashable, Sendable {
    var senderSlug: String?
    enum Scope: Hashable {
        case all, unread, needsYou
    }

    var scope: Scope = .all
    var unreadOnly: Bool { scope == .unread }
    var search = ""

    var trimmedSearch: String? {
        let trimmed = search.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : trimmed
    }

    var isActive: Bool {
        senderSlug != nil || scope != .all || trimmedSearch != nil
    }
}

struct MailboxPage: Sendable {
    var messages: [MailboxMessage]
    /// The owner's unread count, which the app icon's badge shows.
    var unreadCount: Int
    /// The server is still importing messages from before the mailbox existed.
    var historyPending = false
    var nextCursor: String?
    /// On a first page, the Mark all as read request the server offers while anything is left to mark.
    var readAll: MailboxReadAll?
    var highlights: MailboxHighlights = []
}

/// Marks read every unread message received at or before `before`, from `senderSlug` alone when set.
struct MailboxReadAll: Hashable, Sendable {
    var before: Date
    var senderSlug: String?

    /// Whether the request reaches this message.
    func covers(_ message: MailboxMessage) -> Bool {
        message.receivedAt <= before && (senderSlug == nil || message.sender.slug == senderSlug)
    }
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
    /// When the current mute ends. Nil while notifications are on or the mute has no end.
    var mutedUntil: Date?
    /// The mute menu's choices, in the server's order.
    var muteOptions: [MuteOption] = []
    /// The workloads muted inside the service.
    var mutedWorkloads: [Workload] = []
    /// After a workload write, that workload as the service now holds it; nil from a read.
    var savedWorkload: Workload?

    var id: String { sender.slug }

    /// The preference as the owner's own write leaves it, until the server answers. A write of the
    /// main switch replaces the end of any mute with the chosen one; without one, the mute has no end.
    /// With a workload, `enabled` is that workload's notifications, and a workload mute has no end.
    func showing(_ field: Field, _ enabled: Bool, end: MuteEnd? = nil, workload: Workload? = nil) -> SenderPreference {
        var shown = self
        if let workload {
            shown.mutedWorkloads.removeAll { $0.key == workload.key }
            if !enabled {
                var muted = workload
                muted.notificationsEnabled = false
                shown.mutedWorkloads.append(muted)
            }
            return shown
        }
        switch field {
        case .notificationsEnabled:
            shown.notificationsEnabled = enabled
            shown.mutedUntil = switch end {
            case _ where enabled, nil: nil
            case .at(let date): date
            case .after(let duration): muteOptions.first { $0.duration == duration }?.until
            }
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
    /// The workload the change was to, or nil for the service's own switch.
    var workload: Workload?
    /// The setting Undo puts back.
    let notificationsEnabled: Bool
    /// When the mute Undo puts back was to end.
    var mutedUntil: Date?
    /// The revision the change produced; Undo is offered while the service still holds it.
    let revision: Int
}
