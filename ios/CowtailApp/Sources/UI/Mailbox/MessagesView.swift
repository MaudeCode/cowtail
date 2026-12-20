import SwiftUI

/// The Inbox: every message from every service, newest first.
struct MessagesView: View {
    @Environment(\.cowtailMotion) private var motion
    @Environment(MailboxStore.self) private var mailbox
    @Environment(\.cowtailPalette) private var palette

    @Binding var filter: MailboxFilter
    @State private var isFiltering = false

    var body: some View {
        CowtailScreen(title: "Inbox", subtitle: subtitle, identifier: "screen.inbox", isList: true) {
            EmptyView()
        } actions: {
            if mailbox.readAll != nil {
                CowtailIconButton(title: "Mark all as read", systemImage: "envelope.open", style: .borderless) {
                    Task { await mailbox.markAllRead() }
                }
                .accessibilityIdentifier("button.inbox.mark-all-read")
            }
            CowtailIconButton(title: "Filter", systemImage: "line.3.horizontal.decrease", style: .borderless) {
                isFiltering = true
            }
            .accessibilityIdentifier("button.inbox.filter")
        } content: {
            chips

            if let error = mailbox.listError {
                RefreshFailureBanner(receivedAt: mailbox.receivedAt, error: error) { await mailbox.load(filter) }
            }
            ForEach(Array(actionErrors.enumerated()), id: \.offset) { _, error in
                Text(error)
                    .cowtailFont(12)
                    .foregroundStyle(palette.accent)
                    .accessibilityIdentifier("text.inbox.action-error")
            }

            if mailbox.receivedAt == nil {
                if mailbox.listError == nil {
                    ProgressView("Loading messages")
                        .listRowBackground(Color.clear)
                        .accessibilityIdentifier("progress.inbox")
                }
            } else if mailbox.messages.isEmpty {
                empty
            } else {
                messages
            }
        }
        .animation(motion, value: mailbox.unreadCount)
        .searchable(text: $filter.search, placement: .navigationBarDrawer)
        .sheet(isPresented: $isFiltering) {
            MessageFilterSheet(filter: $filter, senders: mailbox.senders.map(\.sender))
                .presentationDetents([.medium])
        }
        .safeAreaInset(edge: .bottom, spacing: 0) { SenderUndoBar() }
        .task(id: filter) {
            // Typing in the search field settles before the list reloads.
            if !filter.search.isEmpty {
                try? await Task.sleep(for: .milliseconds(300))
                guard !Task.isCancelled else { return }
            }
            while !Task.isCancelled {
                await mailbox.load(filter)
                try? await Task.sleep(for: .seconds(30))
            }
        }
        .task { await mailbox.loadSenders() }
        .refreshable { await mailbox.load(filter) }
    }

    /// Why Mark all as read or a service's switch did not save, above the list.
    private var actionErrors: [String] {
        [mailbox.readAllError].compactMap { $0 } + mailbox.senderErrors.sorted { $0.key < $1.key }.map(\.value)
    }

    /// How many are unread, under the title.
    private var subtitle: String {
        guard let unread = mailbox.unreadCount, mailbox.receivedAt != nil else { return "" }
        return unread > 0 ? "\(unread) unread" : "All read"
    }

    private var chips: some View {
        var chips: [FilterChip] = []
        if let slug = filter.senderSlug {
            chips.append(FilterChip(key: "sender", title: mailbox.sender(slug)?.sender.name ?? slug) {
                filter.senderSlug = nil
            })
        }
        if filter.unreadOnly {
            chips.append(FilterChip(key: "unread", title: "Unread") { filter.unreadOnly = false })
        }
        return FilterChips(list: "inbox", chips: chips)
    }

    @ViewBuilder
    private var empty: some View {
        Section {
            if filter.isActive {
                ContentUnavailableView(
                    "No matches",
                    systemImage: "magnifyingglass",
                    description: Text("No message matches these filters.")
                )
                .accessibilityIdentifier("empty.inbox.no-matches")
            } else {
                ContentUnavailableView(
                    "No messages",
                    systemImage: "tray",
                    description: Text(
                        mailbox.historyPending
                            ? "Earlier messages are still being brought in."
                            : "Messages from your services arrive here."
                    )
                )
                .accessibilityIdentifier("empty.inbox")
            }
        }
        .listRowBackground(Color.clear)
    }

    @ViewBuilder
    private var messages: some View {
        ForEach(mailbox.messages) { message in
            MessageRow(message: message) { filter.senderSlug = message.sender.slug }
                .onAppear {
                    if message.id == mailbox.messages.last?.id, mailbox.hasMore {
                        Task { await mailbox.loadMore() }
                    }
                }
        }
        if mailbox.hasMore {
            CowtailIconButton(title: "Load older messages", systemImage: "arrow.down") {
                Task { await mailbox.loadMore() }
            }
            .frame(maxWidth: .infinity)
            .listRowBackground(Color.clear)
            .accessibilityIdentifier("button.inbox.load-more")
        } else if mailbox.historyPending {
            Text("Earlier messages are still being brought in.")
                .cowtailFont(12)
                .foregroundStyle(palette.mutedInk)
                .listRowBackground(Color.clear)
        }
    }
}

/// One message in a list: who sent it, when, and its title or the start of its body. The row
/// opens the message. A swipe or the menu marks it read or unread, or mutes its sender.
struct MessageRow: View {
    let message: MailboxMessage
    /// Narrows the list to this sender, where the list can.
    var showSender: (() -> Void)?

    @Environment(\.cowtailMotion) private var motion
    @Environment(MailboxStore.self) private var mailbox
    @Environment(CowtailStore.self) private var store
    @Environment(\.cowtailPalette) private var palette

    private var sender: MessageSender { message.sender }

    var body: some View {
        CowtailRouteLink(value: AppRoute.message(message.id)) {
            HStack(alignment: .top, spacing: 12) {
                ItemSourceIcon(iconURL: sender.iconURL, symbol: sender.symbol, name: sender.name)
                    .overlay(alignment: .topLeading) {
                        Circle()
                            .fill(palette.accent)
                            .overlay { Circle().stroke(palette.canvas, lineWidth: 2) }
                            .scaleEffect(message.unread ? 1 : 0.5)
                            .opacity(message.unread ? 1 : 0)
                            .animation(motion, value: message.unread)
                            .frame(width: 10, height: 10)
                            .offset(x: -2, y: -2)
                            .accessibilityLabel("Unread")
                            .accessibilityHidden(!message.unread)
                    }
                VStack(alignment: .leading, spacing: 4) {
                    HStack(alignment: .firstTextBaseline) {
                        // The icon already reads as the sender's name.
                        Text(sender.name)
                            .cowtailFont(14, weight: .semibold)
                            .foregroundStyle(message.unread ? palette.ink : palette.mutedInk)
                            .lineLimit(1)
                            .accessibilityHidden(true)
                        Spacer()
                        if let status = message.itemStatus {
                            ItemStatusMark(status: status)
                        }
                        Text(ItemFormat.when(message.receivedAt))
                            .cowtailFont(13)
                            .monospacedDigit()
                            .foregroundStyle(palette.mutedInk)
                    }
                    Text(message.hasTitle ? message.title : message.bodyPreview)
                        .cowtailFont(17, weight: message.unread ? .semibold : .regular)
                        .contentTransition(.interpolate)
                        .foregroundStyle(palette.ink)
                        .lineLimit(2)
                    if message.hasTitle, !message.bodyPreview.isEmpty {
                        Text(message.bodyPreview)
                            .cowtailFont(15)
                            .foregroundStyle(palette.mutedInk)
                            .lineLimit(2)
                    }
                    if let error = mailbox.readErrors[message.id] {
                        Text(error)
                            .cowtailFont(13)
                            .foregroundStyle(palette.accent)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .padding(.vertical, 7)
        }
        .accessibilityIdentifier("row.message.\(message.id)")
        // A row that stays on screen reads its page and its item ahead, so it opens whole.
        // ponytail: two reads per row scrolled to; a list read that carries the pages replaces them.
        .task {
            try? await Task.sleep(for: .milliseconds(250))
            guard !Task.isCancelled else { return }
            async let item: Void = readItemAhead()
            if mailbox.details[message.id] == nil {
                await mailbox.loadDetail(messageID: message.id)
            }
            await item
        }
        // A second full swipe must never undo a read. Unread is still available by tapping.
        .swipeActions(edge: .trailing, allowsFullSwipe: message.unread) {
            readButton
                .labelStyle(.iconOnly)
                .tint(palette.info)
            MuteSenderButton(sender: sender, style: .swipe)
                .labelStyle(.iconOnly)
                .tint(palette.mutedInk)
        }
        .contextMenu {
            readButton
            MuteSenderButton(sender: sender, style: .menu)
            if let workload = message.workload {
                MuteWorkloadButton(sender: sender, workload: workload)
            }
            if let showSender {
                Button("Messages from \(sender.name)", systemImage: "line.3.horizontal.decrease", action: showSender)
                    .accessibilityIdentifier("button.message.from-sender.\(message.id)")
            }
        }
    }

    private func readItemAhead() async {
        if let itemID = message.itemID, store.details[itemID] == nil {
            await store.loadDetail(itemID: itemID)
        }
    }

    private var readButton: some View {
        ReadToggle(message: message).accessibilityIdentifier("button.message.read.\(message.id)")
    }
}

/// Marks one message read or unread: a labelled button for a swipe, a menu or a toolbar.
struct ReadToggle: View {
    let message: MailboxMessage

    @Environment(MailboxStore.self) private var mailbox

    var body: some View {
        Button(
            message.unread ? "Mark as read" : "Mark as unread",
            systemImage: message.unread ? "envelope.open" : "envelope.badge"
        ) {
            Task { await mailbox.setRead(message.unread, messageID: message.id) }
        }
    }
}

struct MessageFilterSheet: View {
    @Binding var filter: MailboxFilter
    let senders: [MessageSender]

    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            Form {
                Picker("From", selection: $filter.senderSlug) {
                    Text("Anyone").tag(String?.none)
                    ForEach(senders, id: \.slug) { Text($0.name).tag(Optional($0.slug)) }
                }
                .accessibilityIdentifier("picker.inbox.sender")
                Toggle("Unread only", isOn: $filter.unreadOnly)
                    .accessibilityIdentifier("toggle.inbox.unread")
            }
            .navigationTitle("Filter")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                        .accessibilityIdentifier("button.inbox.filter-done")
                }
            }
        }
    }
}

/// A message's item status as one symbol, read out by its name.
struct ItemStatusMark: View {
    let status: ItemStatus

    @Environment(\.cowtailPalette) private var palette

    var body: some View {
        Image(systemName: status.symbol)
            .font(.footnote)
            .foregroundStyle(status.tint(palette))
            .accessibilityLabel(status.title)
            .accessibilityIdentifier("image.message.status")
    }
}
