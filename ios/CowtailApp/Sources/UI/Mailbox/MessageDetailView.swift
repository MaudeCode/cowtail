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
        let item = message.itemID.flatMap { store.details[$0] }
        return CowtailScreen(title: "", identifier: "screen.message", titleDisplayMode: .inline) {
            EmptyView()
        } actions: {
            ReadToggle(message: message)
                .accessibilityIdentifier("button.message.read")
            MuteSenderButton(sender: message.sender)
        } content: {
            SenderTitle(
                iconURL: message.sender.iconURL,
                symbol: message.sender.symbol,
                name: message.sender.name,
                detail: message.receivedAt.formatted(date: .abbreviated, time: .shortened),
                title: message.hasTitle ? message.title : nil,
                titleIdentifier: "text.message.title"
            ) {
                if let mode = mailbox.sender(message.sender.slug)?.mode, mode != .all {
                    CowtailStatusBadge(title: mode.label, systemImage: "bell.slash")
                        .accessibilityIdentifier("chip.message.sender-mode")
                }
            }
            // A message that is one line of text reads as its own headline.
            Text(detail.body)
                .font(message.hasTitle ? .cowtailSans(17, relativeTo: .body) : .cowtailSans(22, weight: .semibold, relativeTo: .title2))
                .lineSpacing(3)
                .foregroundStyle(palette.ink)
                .textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.top, message.hasTitle ? 10 : 20)
                .accessibilityIdentifier("text.message.body")

            ForEach([mailbox.readErrors[id], mailbox.senderErrors[message.sender.slug]].compactMap { $0 }, id: \.self) {
                Text($0)
                    .font(.cowtailSans(13, relativeTo: .footnote))
                    .foregroundStyle(palette.accent)
                    .padding(.top, 8)
            }
            if let item {
                // The item's page, here: where it stands, what was done, and its timeline.
                ItemDetailContent(detail: item, showsBody: false)
            } else if !detail.links.isEmpty {
                FlowLayout(spacing: 8) {
                    ForEach(detail.links, id: \.self) { link in
                        CowtailLinkRow(title: link.label, url: link.url)
                    }
                }
                .padding(.top, 14)
            }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            VStack(spacing: 0) {
                SenderUndoBar()
                if let item {
                    ItemActionArea(item: item.item)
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
