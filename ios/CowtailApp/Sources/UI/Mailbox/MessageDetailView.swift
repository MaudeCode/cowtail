import SwiftUI

/// One message, opened from a list or a notification. Opening it marks it read. A message that
/// belongs to an item links to the item and carries its actions.
struct MessageDetailView: View {
    let id: String
    var showsNavigation = false
    @EnvironmentObject private var router: UniversalLinkRouter

    @Environment(MailboxStore.self) private var mailbox
    @Environment(CowtailStore.self) private var store
    @Environment(\.cowtailPalette) private var palette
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
        // A message opened from a notification names its item only once it has loaded, and an item
        // read beside its message can predate the write that cleared it.
        let itemID = mailbox.message(id)?.itemID
        if listedItemID == nil || itemID.flatMap({ store.details[$0] })?.item.availableActions.contains(.read) == true {
            await loadItem(itemID)
        }
    }

    private func loadItem(_ itemID: String?) async {
        if let itemID {
            await store.loadDetail(itemID: itemID)
        }
    }

    private func page(_ message: MailboxMessage, detail: MailboxMessageDetail?) -> some View {
        let item = message.itemID.flatMap { store.details[$0] }
        let links = detail?.links ?? []
        let brief = item?.item.brief ?? message.brief
        return CowtailScreen(title: "", identifier: "screen.message", titleDisplayMode: .inline) {
            SenderTitle(
                iconURL: message.sender.iconURL,
                symbol: message.sender.symbol,
                name: message.sender.name,
                detail: message.receivedAt.formatted(date: .abbreviated, time: .shortened),
                title: brief?.kind == .deployment ? brief?.target ?? message.title : message.hasTitle ? message.title : nil,
                titleIdentifier: "text.message.title"
            ) {
                if showsNavigation {
                    navigation
                }
                if let sender = mailbox.sender(message.sender.slug), sender.mode != .all {
                    CowtailStatusBadge(title: sender.status(), systemImage: "bell.slash")
                        .accessibilityIdentifier("chip.message.sender-mode")
                }
            }
            if let brief, brief.kind == .deployment {
                DeploymentResult(brief: brief)
            }
            // A message that is one line of text reads as its own headline.
            Text(ItemFormat.inline(detail?.body ?? message.bodyPreview))
                .cowtailFont(message.hasTitle ? 16 : 22, weight: message.hasTitle ? .regular : .semibold)
                .lineSpacing(3)
                .foregroundStyle(palette.ink)
                .textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.top, message.hasTitle ? 10 : 20)
                .accessibilityIdentifier("text.message.body")

            if let delivery = detail?.delivery, delivery.outcome != .sent {
                Label(delivery.line(sender: message.sender.name), systemImage: delivery.symbol)
                    .cowtailFont(13, weight: .medium)
                    .foregroundStyle(delivery.outcome == .failed ? palette.accent : palette.mutedInk)
                    .padding(.top, 16)
                    .accessibilityIdentifier("text.message.delivery")
            }

            ForEach([mailbox.readErrors[id], mailbox.senderErrors[message.sender.slug]].compactMap { $0 }, id: \.self) {
                Text($0)
                    .cowtailFont(13)
                    .foregroundStyle(palette.accent)
                    .padding(.top, 8)
            }
            if let item {
                // The item's page, here: where it stands, what was done, and its timeline.
                ItemDetailContent(
                    detail: item,
                    showsBody: item.item.kind == .approval && item.item.body != (detail?.body ?? message.bodyPreview),
                    inMessage: true
                )
            } else if !links.isEmpty {
                FlowLayout(spacing: 8) {
                    ForEach(links, id: \.self) { link in
                        CowtailLinkRow(title: link.label, url: link.url)
                    }
                }
                .padding(.top, 14)
            }
            if let earlier = detail?.earlier, !earlier.isEmpty {
                DisclosureGroup("Earlier from \(message.sender.name)") {
                    ForEach(earlier) { previous in
                        MessageRow(message: previous, isEarlier: true)
                    }
                }
                .cowtailFont(15, weight: .medium)
                .padding(.top, 22)
            }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            VStack(spacing: 0) {
                SenderUndoBar()
                ItemActionArea(item: item?.item, message: message)
            }
        }
    }
    /// Step through the visible sidebar without building a stack of unrelated messages.
    private var navigation: some View {
        HStack(spacing: 0) {
            CowtailIconButton(title: "Back to briefing", systemImage: "rectangle.split.3x1", style: .borderless) {
                router.openInbox()
            }
            .accessibilityIdentifier("button.message.briefing")
            if let index = mailbox.messages.firstIndex(where: { $0.id == id }) {
                adjacent(index - 1, title: "Newer message", symbol: "chevron.up")
                adjacent(index + 1, title: "Older message", symbol: "chevron.down")
            }
        }
    }

    private func adjacent(_ index: Int, title: String, symbol: String) -> some View {
        let target = mailbox.messages.indices.contains(index) ? mailbox.messages[index].id : nil
        return CowtailIconButton(title: title, systemImage: symbol, style: .borderless) {
            if let target {
                router.openMessage(target)
            }
        }
        .disabled(target == nil)
    }
}

/// The release stream is identified by the producer, including the repository and host when supplied.
struct DeploymentResult: View {
    let brief: MessageBrief
    @Environment(\.cowtailPalette) private var palette

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Label(brief.resultLabel, systemImage: brief.symbol)
                .cowtailFont(16, weight: .semibold)
                .foregroundStyle(brief.tint(palette))
                .accessibilityIdentifier("text.deployment.result")
            FlowLayout(spacing: 10) {
                if let previous = brief.previousVersion, previous != brief.version {
                    Text(previous).foregroundStyle(palette.mutedInk)
                    Image(systemName: "arrow.right").foregroundStyle(palette.mutedInk)
                }
                if let version = brief.version {
                    Text(version).fontWeight(.semibold)
                }
            }
            .cowtailFont(20, design: .monospaced)
            if let changes = brief.impact {
                Text("What changed").cowtailFont(15, weight: .semibold)
                Text(ItemFormat.inline(changes)).cowtailFont(16)
            }
            if let next = brief.recommendation {
                Text(ItemFormat.inline(next)).cowtailFont(15)
            }
        }
        .padding(.top, 18)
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
