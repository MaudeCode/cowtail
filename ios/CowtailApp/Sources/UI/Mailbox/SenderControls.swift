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

/// Settings' Services section: each registered service's notification switch, and under a muted
/// one whether its urgent alerts still come through. Every change saves at once.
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
                    VStack(alignment: .leading, spacing: 2) {
                        Text(service.sender.name).cowtailFont(16, weight: .medium)
                        Text(service.mode.label)
                            .cowtailFont(13)
                            .foregroundStyle(service.notificationsEnabled ? palette.mutedInk : palette.warning)
                    }
                }
            }
            .cowtailRow(padding: 8)
            .accessibilityIdentifier("toggle.service.\(service.id)")
            if !service.notificationsEnabled {
                Toggle(
                    "Allow urgent alerts while muted",
                    isOn: binding(.allowUrgentWhileMuted, service.allowUrgentWhileMuted, service)
                )
                .cowtailFont(15)
                // Under the service's name, past its icon.
                .padding(.leading, 48)
                .cowtailRow()
                .accessibilityIdentifier("toggle.service.\(service.id).urgent")
            }
            if let error = mailbox.senderErrors[service.id] {
                note(error)
            }
        }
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
