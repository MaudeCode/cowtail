import SwiftUI

/// One message, opened from a list or a notification. Opening it marks it read. A message that
/// belongs to an item links to the item and carries its actions.
struct MessageDetailView: View {
    let id: String

    @Environment(MailboxStore.self) private var mailbox
    @Environment(CowtailStore.self) private var store
    @Environment(\.cowtailPalette) private var palette
    @Environment(\.cowtailMotion) private var motion
    @State private var opened: String?

    var body: some View {
        Group {
            // The row that opened the page already holds its sender, title and first lines.
            if let message = mailbox.message(id) {
                page(message, detail: mailbox.details[id])
            } else if let error = mailbox.detailErrors[id] {
                CowtailScreen(title: "Message", identifier: "screen.message-missing", titleDisplayMode: .inline) {
                    Text(error)
                        .cowtailFont(15)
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
        // A listed message names its item, so the item loads beside the message, not after it.
        let listedItemID = mailbox.message(id)?.itemID
        async let item: Void = loadItem(listedItemID)
        if opened == id {
            await mailbox.loadDetail(messageID: id)
        } else {
            async let senders: Void = mailbox.loadSenders()
            if await mailbox.open(messageID: id) {
                opened = id
            }
            await senders
        }
        await item
        // A message opened from a notification names its item only once it has loaded.
        if listedItemID == nil {
            await loadItem(mailbox.message(id)?.itemID)
        }
    }

    private func loadItem(_ itemID: String?) async {
        if let itemID {
            await store.loadDetail(itemID: itemID)
        }
    }

    private func page(_ message: MailboxMessage, detail: MailboxMessageDetail?) -> some View {
        let item = message.itemID.flatMap { store.details[$0] }
        // An item's links follow its card. Without the item, the message's own links show.
        let itemIsMissing = message.itemID.map { store.detailErrors[$0] != nil } ?? true
        let links = itemIsMissing ? detail?.links ?? [] : []
        return CowtailScreen(title: "", identifier: "screen.message", titleDisplayMode: .inline) {
            EmptyView()
        } actions: {
            ReadToggle(message: message)
                .accessibilityIdentifier("button.message.read")
            MuteSenderButton(sender: message.sender)
            if let workload = message.workload {
                MuteWorkloadButton(sender: message.sender, workload: workload)
            }
        } content: {
            SenderTitle(
                iconURL: message.sender.iconURL,
                symbol: message.sender.symbol,
                name: message.sender.name,
                detail: message.receivedAt.formatted(date: .abbreviated, time: .shortened),
                title: message.hasTitle ? message.title : nil,
                titleIdentifier: "text.message.title"
            ) {
                if let status = message.itemStatus {
                    ItemStatusMark(status: status)
                }
                if let sender = mailbox.sender(message.sender.slug), sender.mode != .all {
                    CowtailStatusBadge(title: sender.status(), systemImage: "bell.slash")
                        .accessibilityIdentifier("chip.message.sender-mode")
                }
            }
            if let delivery = detail?.delivery {
                Text(delivery.line(sender: message.sender.name))
                    .cowtailFont(13)
                    .foregroundStyle(palette.mutedInk)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.top, 6)
                    .accessibilityIdentifier("text.message.delivery")
            }
            // A message that is one line of text reads as its own headline.
            Text(detail?.body ?? message.bodyPreview)
                .cowtailFont(message.hasTitle ? 17 : 22, weight: message.hasTitle ? .regular : .semibold)
                .lineSpacing(3)
                .foregroundStyle(palette.ink)
                .textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.top, message.hasTitle ? 10 : 20)
                .accessibilityIdentifier("text.message.body")

            ForEach([mailbox.readErrors[id], mailbox.senderErrors[message.sender.slug]].compactMap { $0 }, id: \.self) {
                Text($0)
                    .cowtailFont(13)
                    .foregroundStyle(palette.accent)
                    .padding(.top, 8)
            }
            if let item {
                // The item's page, here: where it stands, what was done, and its timeline.
                ItemDetailContent(detail: item, showsBody: false)
            } else if !links.isEmpty {
                FlowLayout(spacing: 8) {
                    ForEach(links, id: \.self) { link in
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
        // An item that was not read ahead fades in under the message.
        .animation(motion, value: item == nil)
        .animation(motion, value: detail == nil)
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
