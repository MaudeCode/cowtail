import SwiftUI

/// One message, opened from a list or a notification. Opening it marks it read. A message that
/// belongs to an item links to the item and carries its actions.
struct MessageDetailView: View {
    let id: String

    @Environment(MailboxStore.self) private var mailbox
    @Environment(CowtailStore.self) private var store
    @Environment(\.cowtailPalette) private var palette
    @State private var opened: String?

    var body: some View {
        Group {
            if let detail = mailbox.details[id] {
                page(detail)
            } else if let error = mailbox.detailErrors[id] {
                CowtailScreen(title: "Message", identifier: "screen.message-missing", titleDisplayMode: .inline) {
                    Text(error)
                        .font(.cowtailSans(15, relativeTo: .body))
                        .foregroundStyle(palette.mutedInk)
                        .padding(.top, 12)
                }
            } else {
                CowtailCanvas {
                    ProgressView()
                        .accessibilityIdentifier("progress.message")
                }
            }
        }
        // The message and its item's actions stay current while the page is open, as an item's do.
        .polling(id: id, onPushAndReturn: true) { await load() }
    }

    /// Each load opens the message, which marks it read, until one does. Later ones only read
    /// it, so a message the owner marks unread here stays unread.
    private func load() async {
        if opened == id {
            await mailbox.loadDetail(messageID: id)
        } else {
            await mailbox.loadSenders()
            if await mailbox.open(messageID: id) {
                opened = id
            }
        }
        if let itemID = mailbox.details[id]?.message.itemID {
            await store.loadDetail(itemID: itemID)
        }
    }

    private func page(_ detail: MailboxMessageDetail) -> some View {
        let message = detail.message
        let item = message.itemID.flatMap { store.details[$0]?.item }
        return CowtailScreen(title: "", identifier: "screen.message", titleDisplayMode: .inline) {
            EmptyView()
        } actions: {
            // Ink like every other toolbar action; the accent is for what needs an answer.
            Group {
                ReadToggle(message: message)
                    .accessibilityIdentifier("button.message.read")
                MuteSenderButton(sender: message.sender)
            }
            .tint(palette.ink)
        } content: {
            HStack(spacing: 10) {
                ItemSourceIcon(iconURL: message.sender.iconURL, symbol: message.sender.symbol, name: message.sender.name)
                VStack(alignment: .leading, spacing: 2) {
                    Text(message.sender.name)
                        .font(.cowtailSans(14, weight: .semibold, relativeTo: .subheadline))
                        .foregroundStyle(palette.ink)
                    Text(message.receivedAt.formatted(date: .abbreviated, time: .shortened))
                        .font(.cowtailMono(11, relativeTo: .caption2))
                        .foregroundStyle(palette.mutedInk)
                }
                Spacer()
                if let mode = mailbox.sender(message.sender.slug)?.mode, mode != .all {
                    CowtailStatusBadge(title: mode.label, systemImage: "bell.slash")
                        .accessibilityIdentifier("chip.message.sender-mode")
                }
            }
            .padding(.top, 8)

            if message.hasTitle {
                Text(message.title)
                    .font(.cowtailSans(20, weight: .bold, relativeTo: .title3))
                    .foregroundStyle(palette.ink)
                    .padding(.top, 14)
                    .accessibilityIdentifier("text.message.title")
            }
            Text(detail.body)
                .font(.cowtailSans(16, relativeTo: .body))
                .foregroundStyle(palette.ink)
                .textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.top, message.hasTitle ? 8 : 14)
                .padding(.bottom, 12)
                .accessibilityIdentifier("text.message.body")

            ForEach([mailbox.readErrors[id], mailbox.senderErrors[message.sender.slug]].compactMap { $0 }, id: \.self) {
                Text($0)
                    .font(.cowtailSans(12, relativeTo: .footnote))
                    .foregroundStyle(palette.accent)
                    .padding(.vertical, 4)
            }
            ForEach(detail.links, id: \.self) { link in
                CowtailLinkRow(title: link.label, url: link.url)
            }
            if let itemID = message.itemID {
                CowtailRouteLink(value: AppRoute.item(itemID)) {
                    HStack {
                        Text("Item details").font(.cowtailSans(14, relativeTo: .body))
                        Spacer()
                        Image(systemName: "chevron.right").font(.footnote.weight(.semibold))
                    }
                    .foregroundStyle(palette.ink)
                    .frame(minHeight: 44)
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("row.message.item")
            }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            VStack(spacing: 0) {
                SenderUndoBar()
                if let item {
                    ItemActionArea(item: item)
                }
            }
        }
    }
}

/// The messages one grouped notification announced, in the order it listed them.
struct MessageBatchView: View {
    let id: String

    @Environment(MailboxStore.self) private var mailbox
    @Environment(\.cowtailPalette) private var palette

    var body: some View {
        CowtailScreen(title: "New messages", identifier: "screen.batch", titleDisplayMode: .inline, isList: true) {
            if let error = mailbox.batchErrors[id] {
                RefreshFailureBanner(receivedAt: nil, error: error) { await mailbox.loadBatch(id: id) }
            } else if let messages = mailbox.batches[id] {
                ForEach(messages) { MessageRow(message: $0) }
            } else {
                ProgressView()
                    .listRowBackground(Color.clear)
                    .accessibilityIdentifier("progress.batch")
            }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) { SenderUndoBar() }
        .task(id: id) {
            await mailbox.loadSenders()
            await mailbox.loadBatch(id: id)
        }
        .refreshable { await mailbox.loadBatch(id: id) }
    }
}
