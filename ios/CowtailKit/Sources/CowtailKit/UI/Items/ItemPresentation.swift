import SwiftUI

// The one table of item wording, tints and icons. The server decides every value; these only
// name and colour them.

extension ItemUrgency {
    /// How soon, as a chip says it.
    var label: String {
        switch self {
        case .critical: "Critical"
        case .now: "Urgent"
        case .today: "Today"
        case .whenever: "Whenever"
        }
    }

    func tint(_ palette: ThemePalette) -> Color {
        switch self {
        case .critical, .now: palette.accent
        case .today: palette.warning
        case .whenever: palette.mutedInk
        }
    }
}

extension ItemState {
    func tint(_ palette: ThemePalette) -> Color {
        switch self {
        case .open: palette.ink
        case .acked: palette.info
        case .resolved: palette.success
        case .snoozed, .expired: palette.mutedInk
        }
    }
}

/// The server's standing in words, with the symbol and colour that go with it.
extension ItemStanding {
    var title: String {
        switch self {
        case .fixed: "Fixed"
        case .selfResolved: "Resolved on its own"
        case .escalated: "Escalated to you"
        case .noise: "Marked as noise"
        case .queued: "Waiting for Hermes"
        case .investigating: "Hermes is investigating"
        case .investigationFailed: "Investigation failed"
        case .needsOwner: "Needs you"
        case .open: "Open"
        case .acked: "Acknowledged"
        case .read: "Read"
        case .snoozed: "Snoozed"
        case .resolved: "Resolved"
        case .expired: "Expired"
        }
    }

    var symbol: String {
        switch self {
        case .fixed, .selfResolved, .resolved: "checkmark.circle.fill"
        case .escalated: "exclamationmark.circle.fill"
        case .noise: "speaker.slash.circle.fill"
        case .queued: "clock.fill"
        case .investigating: "sparkle.magnifyingglass"
        case .investigationFailed: "xmark.circle.fill"
        case .needsOwner: "hand.raised.circle.fill"
        case .open: "circle.dotted"
        case .acked: "checkmark.circle"
        case .read: "envelope.open"
        case .snoozed: "moon.circle.fill"
        case .expired: "clock.badge.xmark"
        }
    }

    func tint(_ palette: ThemePalette) -> Color {
        switch self {
        case .fixed, .selfResolved, .resolved: palette.success
        case .queued, .investigating, .acked: palette.info
        case .escalated, .needsOwner: palette.warning
        case .investigationFailed: palette.accent
        case .noise, .open, .read, .snoozed, .expired: palette.mutedInk
        }
    }
}

/// The one symbol a message shows for its item's status, with its spoken name and colour.
extension ItemStatus {
    var title: String {
        switch self {
        case .needsYou: "Needs you"
        case .inProgress: "In progress"
        case .handled: "Handled"
        }
    }

    var symbol: String {
        switch self {
        case .needsYou: "exclamationmark.circle.fill"
        case .inProgress: "ellipsis.circle"
        case .handled: "checkmark.circle.fill"
        }
    }

    func tint(_ palette: ThemePalette) -> Color {
        switch self {
        case .needsYou: palette.warning
        case .inProgress: palette.info
        case .handled: palette.success
        }
    }
}

extension Item {
    /// The server's standing. A server from before the field sends none, and the state stands in.
    var shownStanding: ItemStanding { standing ?? ItemStanding(rawValue: state.rawValue) ?? .open }

    /// The state in a word. The server keeps an item that reading cleared as acked.
    var stateLabel: String { standing == .read ? "read" : state.rawValue }
}

/// The symbol shown while a source has no uploaded icon, or while it loads.
private func symbolName(forSource slug: String) -> String {
    switch slug {
    case "alertmanager": "waveform.path.ecg"
    case "hermes": "sparkles"
    case "doorbell": "house.fill"
    case "backups": "externaldrive.fill"
    case "mac-deployer": "shippingbox.fill"
    default: "app.badge"
    }
}

extension Item {
    var sourceSymbol: String { symbolName(forSource: source) }
}

extension MessageSender {
    var symbol: String { symbolName(forSource: slug) }
}

extension SenderPreference.Mode {
    var label: String {
        switch self {
        case .all: "Notifications on"
        case .urgentOnly: "Urgent only"
        case .muted: "Muted"
        }
    }
}

extension SenderPreference {
    /// The service's short status: a temporary mute's end, else its mode.
    func status(now: Date = .now) -> String {
        mutedUntil.map { "Until \(ItemFormat.returnTime($0, now: now))" } ?? mode.label
    }
}

extension MuteOption.Duration {
    var label: String {
        switch self {
        case .hour: "For 1 hour"
        case .morning: "Until tomorrow morning"
        case .indefinite: "Until I turn it back on"
        }
    }
}

extension MailboxDelivery {
    var symbol: String {
        switch outcome {
        case .sent: "bell.badge"
        case .pending: "clock"
        case .failed: "exclamationmark.triangle"
        case .suppressed: "bell.slash"
        }
    }

    /// The message page's line on what became of its notification.
    func line(sender: String) -> String {
        switch outcome {
        case .sent: return "Notified"
        case .failed: return "Notification failed"
        case .pending: return "Notification pending"
        case .suppressed:
            let why: String? = switch reason {
            case .sourceMuted: "\(sender) is muted"
            case .workloadMuted: "its workload is muted"
            case .whenever: "low urgency"
            case .maintenance: "maintenance window"
            case .handled: "handled before it was sent"
            case nil: nil
            }
            return why.map { "Saved quietly · \($0)" } ?? "Saved quietly"
        }
    }
}

extension ItemOutcome {
    var label: String { rawValue }

    func tint(_ palette: ThemePalette) -> Color {
        switch self {
        case .fixed: palette.success
        case .selfResolved: palette.info
        case .escalated: palette.warning
        case .noise, .other: palette.mutedInk
        }
    }
}

extension ItemInvestigationStep {
    var label: String {
        switch self {
        case .queued: "investigation queued"
        case .investigating: "investigating"
        case .failed: "investigation failed"
        }
    }
}

extension HistoryFilter.Range {
    var label: String {
        switch self {
        case .day: "last 24 hours"
        case .week: "last 7 days"
        case .month: "last 30 days"
        case .quarter: "last 90 days"
        }
    }
}

extension HealthSummary.PipelineState {
    var label: String {
        switch self {
        case .ok: "pipeline ok"
        case .silent: "pipeline silent"
        case .notConfigured: "pipeline not set up"
        }
    }

    func tint(_ palette: ThemePalette) -> Color {
        switch self {
        case .ok: palette.success
        case .silent: palette.accent
        case .notConfigured: palette.mutedInk
        }
    }
}

extension HealthSummary {
    /// Ceph's own status word, in the owner's.
    var cephLabel: String {
        switch cephStatus {
        case "HEALTH_OK": "Healthy"
        case "HEALTH_WARN": "Warning"
        case "HEALTH_ERR": "Error"
        default: cephStatus
        }
    }

    func cephTint(_ palette: ThemePalette) -> Color {
        switch cephStatus {
        case "HEALTH_OK": palette.success
        case "HEALTH_WARN": palette.warning
        default: palette.accent
        }
    }
}

extension HermesStatus.Level {
    var label: String {
        switch self {
        case .green: "Healthy"
        case .amber: "Degraded"
        case .red: "Failing"
        }
    }

    func tint(_ palette: ThemePalette) -> Color {
        switch self {
        case .green: palette.success
        case .amber: palette.warning
        case .red: palette.accent
        }
    }
}

extension ItemActionRequest {
    /// The owner's answer, in a word or the words they chose.
    var answerLabel: String {
        switch self {
        case .approve: "approved"
        case .deny: "denied"
        case .ack: "acknowledged"
        case .snooze: "snoozed"
        case .unsnooze: "unsnoozed"
        case .read: "read"
        case .choose(let option): option
        case .reply(let text): text
        }
    }

    func answerTint(_ palette: ThemePalette) -> Color {
        switch self {
        case .approve: palette.success
        case .deny: palette.accent
        default: palette.ink
        }
    }
}

extension SnoozeOption.Preset {
    var title: String {
        switch self {
        case .oneHour: "1 hour"
        case .fourHours: "4 hours"
        case .tomorrow: "Tomorrow"
        case .nextMonday: "Next Monday"
        }
    }

    var identifier: String {
        switch self {
        case .oneHour: "1h"
        case .fourHours: "4h"
        case .tomorrow: "tomorrow"
        case .nextMonday: "next-monday"
        }
    }
}

/// One thing the owner can do on an item: an action the server lists, one of a question's
/// answers, or an alert call.
enum ItemButton: Hashable, Identifiable {
    case approve, deny, reply, ack, read, snooze, unsnooze
    case choose(String)
    case open(URL)
    case run(RunbookScript)
    case markNoise, escalate, retryInvestigation

    var id: String {
        switch self {
        case .choose(let option): "choose.\(option)"
        case .run(let script): "run.\(script.id)"
        default: identifier
        }
    }

    /// Everything the owner can do on an item: its `availableActions` in the server's order,
    /// a question's answers one by one, then its alert calls. The item page, a row's context
    /// menu and its swipe actions all take theirs from this list.
    static func buttons(for item: Item) -> [ItemButton] {
        let actions: [ItemButton] = item.availableActions.flatMap { action -> [ItemButton] in
            switch action {
            case .approve: [.approve]
            case .deny: [.deny]
            case .reply: [.reply]
            case .ack: [.ack]
            case .snooze: [.snooze]
            case .unsnooze: [.unsnooze]
            case .read: [.read]
            case .open(let url): [.open(url)]
            case .choose(let options): options.map(ItemButton.choose)
            case .run(let script): [.run(script)]
            }
        }
        let calls: [ItemButton] = item.alertActions.map { action in
            switch action {
            case .retryInvestigation: .retryInvestigation
            case .markNoise: .markNoise
            case .escalate: .escalate
            }
        }
        return actions + calls
    }

    /// A row's trailing swipe, from `buttons`: Acknowledge or Mark as read, which a full swipe
    /// takes, then Snooze.
    static func trailingSwipe(_ buttons: [ItemButton]) -> [ItemButton] {
        [.ack, .read, .snooze].filter(buttons.contains)
    }

    /// A row's leading swipe, from `buttons`: Approve and Unsnooze.
    static func leadingSwipe(_ buttons: [ItemButton]) -> [ItemButton] {
        [.approve, .unsnooze].filter(buttons.contains)
    }

    var title: String {
        switch self {
        case .approve: "Approve"
        case .deny: "Deny"
        case .reply: "Reply"
        case .ack: "Acknowledge"
        case .read: "Mark as read"
        case .snooze: "Snooze"
        case .unsnooze: "Unsnooze"
        case .choose(let option): option
        case .open: "Open link"
        case .run(let script): script.name
        case .markNoise: "Mark as noise"
        case .escalate: "Escalate"
        case .retryInvestigation: "Retry investigation"
        }
    }

    var systemImage: String {
        switch self {
        case .approve: "checkmark"
        case .deny: "xmark"
        case .reply: "arrowshape.turn.up.left"
        case .ack: "checkmark.circle"
        case .read: "envelope.open"
        case .snooze: "zzz"
        case .unsnooze: "arrow.clockwise"
        case .choose: "text.bubble"
        case .open: "link"
        case .run: "play.fill"
        case .markNoise: "speaker.slash"
        case .escalate: "arrow.up.circle"
        case .retryInvestigation: "arrow.clockwise"
        }
    }

    var explanation: String {
        switch self {
        case .ack: "Stop reminders for this item. The underlying issue stays open."
        case .read: "Clear this item. Nobody is waiting for a response."
        case .snooze: "Choose when this item should return."
        case .unsnooze: "Bring this item back now."
        case .retryInvestigation: "Ask Hermes to investigate this alert again."
        case .markNoise: "Close this alert as noise. Other alerts from the sender still come through."
        case .escalate: "Flag this alert for your review in Needs you."
        case .approve: "Give permission for the requested action."
        case .deny: "Decline the request."
        case .choose: "Send this answer to the requester."
        case .reply: "Write an answer to the requester."
        case .open(let url): url.host() ?? url.absoluteString
        case .run: "Review the script before running it."
        }
    }

    /// Deny turns the request down.
    var role: ButtonRole? {
        self == .deny ? .destructive : nil
    }

    /// The owner's call on the linked alert, whose result the server decides.
    var isAlertCall: Bool {
        switch self {
        case .markNoise, .escalate, .retryInvestigation: true
        default: false
        }
    }

    /// A swipe action's fill.
    func swipeTint(_ palette: ThemePalette) -> Color {
        switch self {
        case .ack, .approve: palette.success
        case .snooze: palette.warning
        case .read, .unsnooze: palette.info
        default: palette.ink
        }
    }

    var identifier: String {
        switch self {
        case .approve: "approve"
        case .deny: "deny"
        case .reply: "reply"
        case .ack: "ack"
        case .read: "read"
        case .snooze: "snooze"
        case .unsnooze: "unsnooze"
        case .choose: "choose"
        case .open: "open"
        case .run: "run"
        case .markNoise: "mark-noise"
        case .escalate: "escalate"
        case .retryInvestigation: "retry"
        }
    }

    func accessibilityIdentifier(itemID: String) -> String {
        switch self {
        case .choose(let option): "button.item.choose.\(itemID).\(option)"
        case .run(let script): "button.item.run.\(itemID).\(script.id)"
        default: "button.item.\(identifier).\(itemID)"
        }
    }
}

extension ItemEvent {
    /// What happened, in the owner's words, from the event's payload.
    var text: String {
        switch type {
        // The heading says it; the line under it adds only what the heading cannot.
        case .created, .dispatched:
            return ""
        case .repeated:
            return payload["occurrenceCount"].map { "\($0) times so far" } ?? ""
        case .hermesUpdate:
            return payload["text"] ?? ""
        case .notified:
            // The server records what it decided: pushed, or skipped, batched or held and why.
            switch payload["decision"] {
            case "pushed", nil:
                return "Push sent"
            case let decision?:
                let why = payload["why"]?.replacingOccurrences(of: "_", with: " ")
                return [decision.capitalized, why].compactMap { $0 }.joined(separator: " · ")
            }
        case .actionTaken:
            let action = payload["type"] ?? "action"
            let detail = payload["option"] ?? payload["text"]
            return detail.map { "\(actor) · \(action): \($0)" } ?? "\(actor) · \(action)"
        case .runStarted:
            return "\(payload["scriptName"] ?? "Script") started"
        case .runFinished:
            let outcome = payload["exitCode"].map { "exit \($0)" } ?? "outcome unknown"
            let result = "\(payload["scriptName"] ?? "Script") · \(outcome)"
            return [result, payload["excerpt"]].compactMap { $0?.isEmpty == false ? $0 : nil }.joined(separator: "\n")
        case .itemAdded, .itemRemoved:
            return payload["reason"] ?? ""
        case .postmortemWritten:
            return "Hermes wrote the postmortem"
        case .stateChanged, .resolved:
            let change = [payload["from"], payload["to"]].compactMap { $0 }.joined(separator: " → ")
            let reason = payload["reason"]
            return [change, reason].compactMap { $0?.isEmpty == false ? $0 : nil }.joined(separator: " · ")
        }
    }

    func tint(_ palette: ThemePalette) -> Color {
        switch type {
        case .hermesUpdate, .dispatched, .runFinished, .postmortemWritten: palette.info
        case .actionTaken, .runStarted: palette.warning
        case .resolved: palette.success
        case .created, .repeated, .itemAdded, .notified, .stateChanged, .itemRemoved: palette.mutedInk
        }
    }

    /// The event's label: what happened, and in an incident's timeline the member it concerns.
    var heading: String {
        [title, itemTitle].compactMap { $0 }.joined(separator: " · ")
    }

    private var title: String {
        switch type {
        case .created: "Arrived"
        case .repeated: "Happened again"
        case .dispatched: "Sent to Hermes"
        case .hermesUpdate: "Hermes"
        case .notified: "Notification"
        case .actionTaken: "Answer"
        case .runStarted: "Script started"
        case .runFinished: "Script finished"
        case .itemAdded: "Added to incident"
        case .itemRemoved: "Removed from incident"
        case .postmortemWritten: "Postmortem"
        case .stateChanged: "State changed"
        case .resolved: "Resolved"
        }
    }
}

extension IncidentState {
    func tint(_ palette: ThemePalette) -> Color {
        switch self {
        case .open: palette.accent
        case .resolved: palette.success
        }
    }
}

extension IncidentSummary {
    var memberCountText: String {
        "\(memberCount) \(memberCount == 1 ? "item" : "items")"
    }

    /// The incident row's line: "Incident · 11 items · now · 47m", the urgency in its tint.
    func line(_ palette: ThemePalette) -> Text {
        var text = Text("Incident · \(memberCountText)")
        if let worstUrgency {
            text = Text("\(text) · \(Text(worstUrgency.rawValue).foregroundStyle(worstUrgency.tint(palette)))")
        }
        return Text("\(text) · \(ItemFormat.duration(duration))")
    }

    /// Sun 22 Nov 22:31–23:18, or 22:31–now while it lasts.
    var span: String {
        let day = startedAt.formatted(.dateTime.weekday(.abbreviated).day().month(.abbreviated))
        let end = resolvedAt.map(ItemFormat.time) ?? "now"
        return "\(day) \(ItemFormat.time(startedAt))–\(end)"
    }
}

extension Incident.PostmortemState {
    /// What the postmortem section says while there is no postmortem to show.
    var waitingText: String {
        switch self {
        case .none: "Hermes writes the postmortem once the incident resolves."
        case .requested: "Hermes is writing the postmortem."
        case .written: ""
        case .failed: "No postmortem arrived in time. Request it again."
        }
    }
}

extension ItemEvent {
    /// The collapsed evidence's title: "Evidence · 3 steps".
    var evidenceTitle: String {
        "Evidence · \(evidence.count) \(evidence.count == 1 ? "step" : "steps")"
    }
}

extension EvidenceStep {
    /// The step's numbered line: "1 · Read the logs".
    func line(_ number: Int) -> String {
        "\(number) · \(step)"
    }

    /// The command and its output as one monospace block, or nil when the step has neither.
    var block: String? {
        let parts = [command.map { "$ \($0)" }, output].compactMap { $0 }
        return parts.isEmpty ? nil : parts.joined(separator: "\n")
    }
}

extension PriorOccurrence {
    /// The fix commit, short, or a dash without one.
    var fixCommitText: String {
        fixCommit.map { String($0.prefix(7)) } ?? "–"
    }
}

extension RunbookRun {
    func tint(_ palette: ThemePalette) -> Color {
        switch status {
        case .queued: palette.mutedInk
        case .running: palette.warning
        case .succeeded: palette.success
        case .failed: palette.accent
        case .unknown: palette.warning
        }
    }

    /// How long the run has taken, up to `now` while it runs.
    func elapsed(now: Date = .now) -> String {
        ItemFormat.elapsed((finishedAt ?? now).timeIntervalSince(startedAt ?? createdAt))
    }

    /// What a recent run's row ends in: its exit code, or its status while it has none.
    var result: String {
        exitCode.map { "exit \($0)" } ?? status.rawValue
    }
}

enum ItemFormat {
    static func bytes(_ value: Double) -> String {
        let gib = value / 1_073_741_824
        if gib < 1 {
            return "\((gib * 1024).formatted(.number.precision(.fractionLength(0)))) MiB"
        }
        return "\(gib.formatted(.number.precision(.fractionLength(1)))) GiB"
    }

    static func inline(_ text: String, interactive: Bool = true) -> AttributedString {
        var result = (try? AttributedString(markdown: text, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)))
            ?? AttributedString(text)
        // A preview is one navigation target. A link must never steal a swipe or open from the list.
        if !interactive {
            result.link = nil
        }
        return result
    }

    static func dayLabel(_ date: String) -> String {
        let zone = TimeZone(identifier: AppConfig.roundupTimeZoneIdentifier) ?? .current
        guard let day = RoundupRoute.noon(of: date, in: zone) else { return date }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        if calendar.isDateInToday(day) {
            return "Today"
        }
        if calendar.isDateInYesterday(day) {
            return "Yesterday"
        }
        return day.formatted(Date.FormatStyle(timeZone: zone).weekday(.abbreviated).day().month(.abbreviated))
    }

    /// 0:07, 12:40, 1:02:05.
    static func elapsed(_ interval: TimeInterval) -> String {
        let seconds = max(0, Int(interval))
        let clock = String(format: "%d:%02d", seconds / 60 % 60, seconds % 60)
        return seconds >= 3_600 ? String(format: "%d:%02d:%02d", seconds / 3_600, seconds / 60 % 60, seconds % 60) : clock
    }

    static func duration(_ interval: TimeInterval, units: Int = 2) -> String {
        let formatter = DateComponentsFormatter()
        formatter.unitsStyle = .abbreviated
        formatter.maximumUnitCount = units
        formatter.allowedUnits = interval < 60 ? [.second] : [.day, .hour, .minute, .second]
        return formatter.string(from: max(interval, 0)) ?? "0s"
    }

    static func age(of date: Date, now: Date = .now) -> String {
        duration(now.timeIntervalSince(date), units: 1)
    }

    static func time(_ date: Date) -> String {
        date.formatted(date: .omitted, time: .shortened)
    }

    /// 09:42 today, otherwise Sun 16:10.
    static func when(_ date: Date, now: Date = .now) -> String {
        Calendar.current.isDate(date, inSameDayAs: now)
            ? time(date)
            : date.formatted(.dateTime.weekday(.abbreviated).hour().minute())
    }

    /// When a snoozed item returns, in the device's zone: Today 13:41, Fri 09:00 within the
    /// coming six days, otherwise 30 Nov 09:00.
    static func returnTime(_ date: Date, now: Date = .now, calendar: Calendar = .current) -> String {
        let days = calendar.dateComponents(
            [.day],
            from: calendar.startOfDay(for: now),
            to: calendar.startOfDay(for: date)
        ).day ?? 0
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.calendar = calendar
        formatter.timeZone = calendar.timeZone
        switch days {
        case 0: formatter.dateFormat = "'Today' HH:mm"
        case 1...6: formatter.dateFormat = "EEE HH:mm"
        default: formatter.dateFormat = "d MMM HH:mm"
        }
        return formatter.string(from: date)
    }

    /// 12 Nov.
    static func day(_ date: Date) -> String {
        date.formatted(.dateTime.day(.twoDigits).month(.abbreviated))
    }

    /// 537M, 0.9, 12.5K.
    static func compact(_ value: Double) -> String {
        value.formatted(.number.notation(.compactName).precision(.significantDigits(1...3)))
    }

    static func percent(_ share: Double) -> String {
        share.formatted(.percent.precision(.fractionLength(0...1)))
    }
}

extension MaintenanceWindow {
    /// What the window silences: all alerts or its label matchers, then the other sources it
    /// holds back.
    var scope: String {
        let alerts = allAlerts ? ["All alerts"] : []
        let matched = matchers.map { "\($0.label)=\($0.value)" }
        let held = heldSources.map { $0 == "*" ? "every source" : $0 }
        return (alerts + matched + held).joined(separator: ", ")
    }

    /// The time left, in whole minutes rounded up.
    func remaining(now: Date = .now) -> String {
        ItemFormat.duration((endsAt.timeIntervalSince(now) / 60).rounded(.up) * 60)
    }
}

extension ItemGraph {
    var metricTitle: String {
        query == "container_memory_working_set_bytes" ? "Container memory" : "Alert metric"
    }

    var thresholdText: String? {
        threshold.map {
            let value = query == "container_memory_working_set_bytes" ? ItemFormat.bytes($0.value) : ItemFormat.compact($0.value)
            return "\($0.op) \(value)"
        }
    }

    /// firing 09:12–09:40, or firing since 09:12 while it still fires.
    var firingText: String? {
        firing.map { firing in
            firing.end.map { "firing \(ItemFormat.time(firing.start))–\(ItemFormat.time($0))" }
                ?? "firing since \(ItemFormat.time(firing.start))"
        }
    }
}

extension MessageLane {
    var title: String {
        switch self {
        case .attention: "Needs you"
        case .following: "In progress"
        case .settled: "Results"
        case .recent: "Other messages"
        }
    }
}

extension MessageBrief {
    var resultLabel: String {
        switch result {
        case .succeeded: "Installed"
        case .failed: kind == .deployment ? "Installation failed" : "Investigation failed"
        case .recovered: "Recovered"
        case nil: lane.title
        }
    }

    var symbol: String {
        switch result {
        case .succeeded: "checkmark.circle.fill"
        case .failed: "exclamationmark.triangle.fill"
        case .recovered: "arrow.up.heart.fill"
        case nil:
            switch kind {
            case .decision: "hand.raised.fill"
            case .alert: "waveform.path.ecg"
            case .deployment: "shippingbox"
            case .task: "checklist"
            case .message: "envelope"
            }
        }
    }

    func tint(_ palette: ThemePalette) -> Color {
        switch result {
        case .succeeded, .recovered: palette.success
        case .failed: palette.accent
        case nil: lane == .attention ? palette.warning : palette.info
        }
    }
}
