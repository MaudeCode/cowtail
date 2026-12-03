import SwiftUI

/// Mutes or unmutes a message's sender in one tap: a labelled button for a swipe, a menu or a
/// toolbar. The Undo bar offers to reverse it.
struct MuteSenderButton: View {
    let sender: MessageSender

    @Environment(MailboxStore.self) private var mailbox

    var body: some View {
        let isMuted = mailbox.sender(sender.slug)?.notificationsEnabled == false
        Button(
            isMuted ? "Unmute \(sender.name)" : "Mute \(sender.name)",
            systemImage: isMuted ? "bell" : "bell.slash"
        ) {
            Task { await mailbox.toggleMute(slug: sender.slug) }
        }
        .accessibilityIdentifier("button.sender.mute.\(sender.slug)")
    }
}

/// Says what the last quick mute did and offers to undo it, floating above the tab bar. It goes after a
/// few seconds, or once the service changes again.
struct SenderUndoBar: View {
    @Environment(MailboxStore.self) private var mailbox

    var body: some View {
        if let undo = mailbox.offeredUndo, let name = mailbox.sender(undo.slug)?.sender.name {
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
            .task(id: undo) {
                try? await Task.sleep(for: .seconds(8))
                if !Task.isCancelled {
                    mailbox.dismissUndo()
                }
            }
        }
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
            Image(systemName: "line.3.horizontal.decrease")
                .font(.body.weight(.semibold))
                .foregroundStyle(mailbox.senderSort == .name ? palette.ink : palette.accent)
                .frame(minWidth: 44, minHeight: 44)
                .contentShape(.rect)
        }
        .accessibilityLabel("Filter")
        .accessibilityValue(mailbox.senderSort == .name ? "By name" : "Most notifications")
        .help("Filter")
        .accessibilityIdentifier("button.settings.services-filter")
    }
}

/// Settings' Services section: each registered service's notification switch and the
/// notifications it sent lately, under a muted one whether its urgent alerts still come through,
/// and for one that re-sends, whether it alerts only once. Every change saves at once. The switch
/// is the state, so no line repeats it.
struct ServicePreferenceRows: View {
    @Environment(MailboxStore.self) private var mailbox
    @Environment(\.cowtailPalette) private var palette

    var body: some View {
        if let error = mailbox.sendersError {
            note(error)
        } else if mailbox.senders.isEmpty {
            Text("No service has sent a message yet.")
                .cowtailFont(15)
                .foregroundStyle(palette.mutedInk)
                .cowtailRow()
                .accessibilityIdentifier("empty.settings.services")
        }
        ForEach(mailbox.senders) { service in
            Toggle(isOn: binding(.notificationsEnabled, service.notificationsEnabled, service)) {
                HStack(spacing: 12) {
                    // The name beside it already says which service this is.
                    ItemSourceIcon(iconURL: service.sender.iconURL, symbol: service.sender.symbol, name: service.sender.name)
                        .accessibilityHidden(true)
                    Text(service.sender.name).cowtailFont(16, weight: .medium)
                    Spacer(minLength: 8)
                    Text(service.notificationCount, format: .number)
                        .cowtailFont(13)
                        .monospacedDigit()
                        .foregroundStyle(palette.mutedInk)
                        .accessibilityLabel(Self.countLabel(service))
                        .accessibilityIdentifier("text.service.\(service.id).count")
                }
            }
            .cowtailRow(padding: 8)
            .accessibilityIdentifier("toggle.service.\(service.id)")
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
            if let error = mailbox.senderErrors[service.id] {
                note(error)
            }
        }
    }

    private static func countLabel(_ service: SenderPreference) -> String {
        let notifications = service.notificationCount == 1 ? "1 notification" : "\(service.notificationCount) notifications"
        let resends = service.resendCount == 1 ? "1 re-send" : "\(service.resendCount) re-sends"
        return "\(notifications), \(resends)"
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
