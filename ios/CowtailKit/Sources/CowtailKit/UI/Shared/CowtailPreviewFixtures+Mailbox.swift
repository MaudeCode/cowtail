import Foundation

/// Synthetic messages and services for previews and the seeded UI-test server.
extension CowtailPreviewFixtures {
    static let deployer = MessageSender(slug: "mac-deployer", name: "Mac deployer", iconURL: deployerIcon)
    static let backups = MessageSender(slug: "backups", name: "Backups")
    static let doorbell = MessageSender(slug: "doorbell", name: "Doorbell")
    static let hermesSender = MessageSender(slug: "hermes", name: "Hermes")
    static let alertmanager = MessageSender(slug: "alertmanager", name: "Alertmanager")

    private static func message(
        _ id: String,
        from sender: MessageSender,
        title: String? = nil,
        body: String,
        minutesAgo: Double,
        unread: Bool = false,
        itemID: String? = nil,
        workload: Workload? = nil,
        itemStatus: ItemStatus? = nil,
        links: [ItemLink] = [],
        brief: MessageBrief? = nil
    ) -> MailboxMessageDetail {
        // Backups is muted, so its messages were saved quietly.
        let delivery = sender == backups
            ? MailboxDelivery(outcome: .suppressed, reason: .sourceMuted)
            : MailboxDelivery(outcome: .sent)
        let received = Date.now.addingTimeInterval(-minutesAgo * 60)
        return MailboxMessageDetail(
            message: MailboxMessage(
                id: id,
                sender: sender,
                title: title ?? "",
                hasTitle: title != nil,
                bodyPreview: body,
                receivedAt: received,
                unread: unread,
                itemID: itemID,
                workload: workload,
                itemStatus: itemStatus,
                receivedDate: SeededCowtailAPI.day(received),
                brief: brief ?? itemID.flatMap { id in items.first { $0.id == id }?.brief }
            ),
            body: body,
            links: links,
            delivery: delivery
        )
    }

    /// Newest first, as the server lists them.
    static let messages = [
        message(
            "message-approval",
            from: hermesSender,
            title: approval.title,
            body: "Hermes wants to restart the ingress deployment in edge.",
            minutesAgo: 1,
            unread: true,
            itemID: approval.id,
            itemStatus: .needsYou
        ),
        message(
            "message-deploy",
            from: deployer,
            title: "Relay v2.4.1 deployed",
            body: "Installed on the studio Mac. The version check passed.",
            minutesAgo: 12,
            unread: true,
            links: [ItemLink(label: "Release notes", url: URL(string: "https://example.com/releases/v2.4.1")!)],
            brief: .init(kind: .deployment, lane: .settled, summary: "Installed · v2.4.0 → v2.4.1",
                         impact: "Restores the reconnect queue and fixes duplicate delivery after sleep.",
                         target: "Relay", version: "v2.4.1", previousVersion: "v2.4.0", result: .succeeded)
        ),
        message(
            "message-memory",
            from: alertmanager,
            title: withHermes[0].title,
            body: withHermes[0].body,
            minutesAgo: 20,
            itemID: withHermes[0].id,
            itemStatus: .inProgress
        ),
        message("message-doorbell", from: doorbell, body: "Someone is at the front door.", minutesAgo: 47, unread: true),
        message(
            "message-crashloop",
            from: alertmanager,
            title: "Transcoder keeps restarting",
            body: "The pod restarted 6 times in 10 minutes.",
            minutesAgo: 95,
            itemID: crashLoop.id,
            workload: Workload(key: "/media/deployment/transcoder", name: "media/transcoder"),
            itemStatus: .needsYou
        ),
        message(
            "message-web-deploy",
            from: deployer,
            title: "web v1.8.2 deployed",
            body: "Rolled out to the cluster.",
            minutesAgo: 250,
            itemID: "done-deploy",
            itemStatus: .handled
        ),
        message(
            "message-backup",
            from: backups,
            title: "Nightly backup finished",
            body: "42 GiB in 18 minutes. No errors.",
            minutesAgo: 9 * 60
        ),
        message("doorbell-delivery", from: doorbell, body: "A parcel was left at the front door.", minutesAgo: 645),
        message("doorbell-garden", from: doorbell, body: "Motion at the garden gate.", minutesAgo: 762),
        message("doorbell-call", from: doorbell, body: "Missed ring at the front door.", minutesAgo: 1512),
        message("message-backup-prune", from: backups, body: "Pruned 3 snapshots older than 30 days.", minutesAgo: 33 * 60),
    ]

    /// One grouped push and the messages it announced.
    static let batches = ["batch-morning": ["message-deploy", "message-doorbell"]]

    /// Notifications and re-sends each service sent over the counting window.
    private static let senderCounts = ["alertmanager": (14, 6), "doorbell": (9, 0), "mac-deployer": (5, 0), "backups": (2, 0)]

    /// The mute menu's choices as the server computes them: an hour from now, tomorrow at 08:00, or
    /// with no end.
    static var muteOptions: [MuteOption] {
        let morning = Calendar.current.date(
            bySettingHour: 8,
            minute: 0,
            second: 0,
            of: Calendar.current.date(byAdding: .day, value: 1, to: .now) ?? .now
        )
        return [
            MuteOption(duration: .hour, until: .now.addingTimeInterval(3600)),
            MuteOption(duration: .morning, until: morning),
            MuteOption(duration: .indefinite),
        ]
    }

    /// Backups is muted until tomorrow morning; every other service notifies.
    static let senderPreferences = [alertmanager, backups, doorbell, hermesSender, deployer].map { sender in
        let options = muteOptions
        let (notifications, resends) = senderCounts[sender.slug] ?? (0, 0)
        return SenderPreference(
            sender: sender,
            revision: 1,
            notificationsEnabled: sender.slug != "backups",
            allowUrgentWhileMuted: true,
            mode: sender.slug == "backups" ? .urgentOnly : .all,
            alertOnce: true,
            alertOnceOffered: resends > 0,
            notificationCount: notifications,
            resendCount: resends,
            mutedUntil: sender.slug == "backups" ? options[1].until : nil,
            muteOptions: options,
            mutedWorkloads: sender.slug == "alertmanager" ? [Workload(key: "/edge/deployment/ingress", name: "edge/ingress", notificationsEnabled: false)] : []
        )
    }
}
