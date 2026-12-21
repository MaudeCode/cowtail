import SwiftUI

/// Mutes or unmutes a message's sender: a labelled control for a swipe, a menu or a toolbar. The
/// Undo bar offers to reverse it.
struct MuteSenderButton: View {
    enum Style {
        /// One tap mutes with no end; holding it chooses how long.
        case toolbar
        /// A submenu of how long to mute.
        case menu
        /// One tap mutes with no end.
        case swipe
    }

    let sender: MessageSender
    var style = Style.toolbar

    @Environment(MailboxStore.self) private var mailbox

    var body: some View {
        let preference = mailbox.sender(sender.slug)
        let isMuted = preference?.notificationsEnabled == false
        let options = preference?.muteOptions ?? []
        let identifier = "button.sender.mute.\(sender.slug)"
        if isMuted || style == .swipe || options.isEmpty {
            Button(
                isMuted ? "Unmute \(sender.name)" : "Mute \(sender.name)",
                systemImage: isMuted ? "bell" : "bell.slash"
            ) {
                Task { await mailbox.toggleMute(slug: sender.slug) }
            }
            .accessibilityIdentifier(identifier)
            .help(isMuted ? "Unmute \(sender.name)" : "Mute \(sender.name)")
        } else if style == .toolbar {
            Menu {
                durations(options)
            } label: {
                Label("Mute \(sender.name)", systemImage: "bell.slash")
            } primaryAction: {
                Task { await mailbox.toggleMute(slug: sender.slug) }
            }
            .accessibilityIdentifier(identifier)
            .help("Mute \(sender.name) or hold to choose a duration")
        } else {
            Menu("Mute \(sender.name)", systemImage: "bell.slash") {
                durations(options)
            }
            .accessibilityIdentifier(identifier)
        }
    }

    private func durations(_ options: [MuteOption]) -> some View {
        MuteDurationItems(slug: sender.slug, options: options) { duration in
            Task { await mailbox.toggleMute(slug: sender.slug, duration: duration) }
        }
    }
}

/// Mutes or unmutes one workload inside a message's sender in one tap; a workload mute has no
/// end. The Undo bar offers to reverse it.
struct MuteWorkloadButton: View {
    let sender: MessageSender
    let workload: Workload

    @Environment(MailboxStore.self) private var mailbox

    var body: some View {
        let isMuted = !mailbox.workloadEnabled(workload, slug: sender.slug)
        Button(
            isMuted ? "Unmute \(workload.name)" : "Mute \(workload.name)",
            systemImage: isMuted ? "bell" : "bell.slash"
        ) {
            Task { await mailbox.toggleMute(slug: sender.slug, workload: workload) }
        }
        .accessibilityIdentifier("button.workload.mute.\(workload.key)")
    }
}

/// A mute menu's choices: how long, each with the time the server would end it.
struct MuteDurationItems: View {
    let slug: String
    let options: [MuteOption]
    let choose: (MuteOption.Duration) -> Void

    var body: some View {
        ForEach(options, id: \.duration) { option in
            Button {
                choose(option.duration)
            } label: {
                Text(option.duration.label)
                if let until = option.until {
                    Text(ItemFormat.returnTime(until))
                }
            }
            .accessibilityIdentifier("button.sender.mute.\(slug).\(option.duration.rawValue)")
        }
    }
}

/// Says what the last quick mute did and offers to undo it, floating above the tab bar. It goes after a
/// few seconds, or once the service changes again.
struct SenderUndoBar: View {
    @Environment(\.cowtailMotion) private var motion
    @Environment(MailboxStore.self) private var mailbox

    var body: some View {
        Group {
            if let undo = mailbox.offeredUndo, let name = undo.workload?.name ?? mailbox.sender(undo.slug)?.sender.name {
                HStack(spacing: 4) {
                    Text(undo.notificationsEnabled ? "\(name) muted" : "\(name) unmuted")
                        .cowtailFont(14, weight: .medium)
                        .accessibilityIdentifier("text.sender.undo")
                    Spacer()
                    CowtailIconButton(title: "Undo", systemImage: "arrow.uturn.backward", style: .borderless) {
                        Task { await mailbox.undoMute() }
                    }
                    .accessibilityIdentifier("button.sender.undo")
                    CowtailIconButton(title: "Dismiss", systemImage: "xmark", style: .borderless) {
                        mailbox.dismissUndo()
                    }
                    .accessibilityIdentifier("button.sender.undo-dismiss")
                }
                .padding(.leading, 18)
                .padding(.trailing, 4)
                .glassEffect(.regular, in: .capsule)
                .padding(.horizontal, 12)
                .padding(.bottom, 8)
                .accessibilityElement(children: .contain)
                .transition(.move(edge: .bottom).combined(with: .opacity))
                .task(id: undo) {
                    try? await Task.sleep(for: .seconds(8))
                    if !Task.isCancelled {
                        mailbox.dismissUndo()
                    }
                }
            }
        }
        .animation(motion, value: mailbox.offeredUndo)
    }
}

/// The Services list's filter button: the order the server lists the services in.
struct ServiceSortMenu: View {
    @Environment(MailboxStore.self) private var mailbox
    @Environment(\.cowtailPalette) private var palette

    var body: some View {
        Menu {
            Picker("Sort", selection: Binding(
                get: { mailbox.senderSort },
                set: { sort in Task { await mailbox.sortSenders(by: sort) } }
            )) {
                Text("By name").tag(SenderPreference.Sort.name)
                Text("Most notifications").tag(SenderPreference.Sort.notifications)
            }
        } label: {
            Label("Sort", systemImage: "arrow.up.arrow.down")
                .font(.subheadline.weight(.medium))
                .foregroundStyle(palette.ink)
                .frame(minWidth: 44, minHeight: 44)
                .contentShape(.rect)
        }
        .accessibilityLabel("Sort senders")
        .accessibilityValue(mailbox.senderSort == .name ? "By name" : "Most notifications")
        .help("Sort senders")
        .accessibilityIdentifier("button.settings.services-filter")
    }
}

/// Settings' Services section: each registered service's notification switch and the
/// notifications it sent lately, under a muted one whether its urgent alerts still come through,
/// whether it alerts only once, and each workload muted inside it.
/// Turning a service off asks how long first; every other change saves at once, and a workload's
/// offers Undo, since its row goes once it is unmuted. The switch is the state, so no line repeats
/// it; a temporary mute shows when it ends.
struct ServicePreferenceRows: View {
    /// In the Inbox, selecting the sender filters the sidebar. Settings shows all its switches.
    var select: ((String) -> Void)?

    @Environment(MailboxStore.self) private var mailbox
    @Environment(\.cowtailPalette) private var palette

    var body: some View {
        if let error = mailbox.sendersError {
            note(error)
        } else if mailbox.senders.isEmpty {
            Text("No senders")
                .cowtailFont(15)
                .foregroundStyle(palette.mutedInk)
                .cowtailRow()
                .accessibilityIdentifier("empty.settings.services")
        }
        ForEach(mailbox.senders) { service in
            HStack(spacing: 12) {
                // The name beside it already says which service this is.
                if let select {
                    Button { select(service.id) } label: {
                        HStack(spacing: 12) {
                            senderLabel(service)
                            Spacer(minLength: 0)
                        }
                        .contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .accessibilityHint("Show messages from this sender")
                    .accessibilityIdentifier("button.sender.show.\(service.id)")
                } else {
                    senderLabel(service)
                }
                Spacer(minLength: 8)
                notificationsControl(service)
                    .accessibilityIdentifier("toggle.service.\(service.id)")
            }
            .cowtailRow(padding: 8)
            if select == nil {
                if !service.notificationsEnabled {
                    Toggle(
                        "Allow urgent alerts",
                        isOn: binding(.allowUrgentWhileMuted, service.allowUrgentWhileMuted, service)
                    )
                    .cowtailFont(15)
                    // Under the service's name, past its icon.
                    .padding(.leading, 48)
                    .cowtailRow()
                    .accessibilityIdentifier("toggle.service.\(service.id).urgent")
                }
                if service.alertOnceOffered {
                    Toggle("Alert once", isOn: binding(.alertOnce, service.alertOnce, service))
                        .cowtailFont(15)
                        .padding(.leading, 48)
                        .cowtailRow()
                        .accessibilityIdentifier("toggle.service.\(service.id).alert-once")
                }
                ForEach(service.mutedWorkloads, id: \.key) { workload in
                    Toggle("Alerts for \(workload.name)", isOn: Binding(get: { workload.notificationsEnabled }, set: { _ in
                        Task { await mailbox.toggleMute(slug: service.id, workload: workload) }
                    }))
                    .cowtailFont(15)
                    .padding(.leading, 48)
                    .cowtailRow()
                    .accessibilityIdentifier("toggle.workload.\(workload.key)")
                }
            }
            if let error = mailbox.senderErrors[service.id] {
                note(error)
            }
        }
    }

    @ViewBuilder
    private func senderLabel(_ service: SenderPreference) -> some View {
        ItemSourceIcon(iconURL: service.sender.iconURL, symbol: service.sender.symbol, name: service.sender.name)
            .accessibilityHidden(true)
        VStack(alignment: .leading, spacing: 3) {
            Text(service.sender.name).cowtailFont(16, weight: .semibold)
            if !service.notificationsEnabled {
                Text(service.status())
                    .cowtailFont(13, weight: .medium)
                    .foregroundStyle(palette.warning)
                    .accessibilityIdentifier("text.service.\(service.id).until")
            }
            Text(Self.countLabel(service))
                .cowtailFont(13)
                .monospacedDigit()
                .foregroundStyle(palette.mutedInk)
                .accessibilityIdentifier("text.service.\(service.id).count")
        }
    }

    /// The service's switch. While it is on, it opens the mute menu.
    @ViewBuilder
    private func notificationsControl(_ service: SenderPreference) -> some View {
        if service.notificationsEnabled, !service.muteOptions.isEmpty {
            Menu {
                MuteDurationItems(slug: service.id, options: service.muteOptions) { duration in
                    Task { await mailbox.setSender(.notificationsEnabled, false, slug: service.id, end: .after(duration)) }
                }
            } label: {
                Label("Mute", systemImage: "bell.slash")
                    .cowtailFont(14, weight: .medium)
                    .frame(minHeight: 44)
            }
            .accessibilityLabel("Mute \(service.sender.name)")
            .accessibilityHint("Choose how long to mute this sender")
        } else if !service.notificationsEnabled {
            Button("Unmute") { Task { await mailbox.setSender(.notificationsEnabled, true, slug: service.id) } }
                .cowtailFont(14, weight: .medium)
                .foregroundStyle(palette.info)
                .frame(minHeight: 44)
                .accessibilityLabel("Unmute \(service.sender.name)")
        } else {
            Toggle(service.sender.name, isOn: binding(.notificationsEnabled, service.notificationsEnabled, service))
                .labelsHidden()
        }
    }

    private static func countLabel(_ service: SenderPreference) -> String {
        let notifications = service.notificationCount == 1 ? "1 notification" : "\(service.notificationCount) notifications"
        guard service.resendCount > 0 else { return notifications }
        return "\(notifications) · \(service.resendCount) repeat\(service.resendCount == 1 ? "" : "s")"
    }

    private func binding(_ field: SenderPreference.Field, _ value: Bool, _ service: SenderPreference) -> Binding<Bool> {
        Binding(get: { value }, set: { enabled in
            Task { await mailbox.setSender(field, enabled, slug: service.id) }
        })
    }

    private func note(_ text: String) -> some View {
        Text(text)
            .cowtailFont(13)
            .foregroundStyle(palette.accent)
            .cowtailRow()
    }
}
