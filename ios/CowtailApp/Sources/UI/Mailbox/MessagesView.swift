import SwiftUI

/// The Inbox: every message from every service, newest first.
struct MessagesView: View {
    @Environment(MailboxStore.self) private var mailbox
    @Environment(\.cowtailPalette) private var palette

    @Binding var filter: MailboxFilter
    @State private var isFiltering = false
    @State private var showsBriefing = false
    var hasReadingPane = false

    var body: some View {
        CowtailScreen(title: "Inbox", subtitle: subtitle, identifier: "screen.inbox", isList: true) {
            if !hasReadingPane {
                Button { showsBriefing = true } label: {
                    Label("Briefing", systemImage: "rectangle.split.3x1").cowtailHitTarget()
                }
                .accessibilityIdentifier("button.inbox.briefing")
                .buttonStyle(.plain)
                .font(.subheadline.weight(.medium))
            } else {
                Text(filter.isActive ? "Filtered messages" : "All messages")
                    .cowtailFont(14)
                    .foregroundStyle(palette.mutedInk)
            }
            Spacer(minLength: 0)
            if let offer = mailbox.readAll, mailbox.filter == filter {
                Button {
                    Task { await mailbox.markAllRead() }
                } label: {
                    Text(offer.senderSlug == nil ? "Mark all read" : "Mark sender read").cowtailHitTarget()
                }
                .buttonStyle(.plain)
                .font(.subheadline.weight(.medium))
                .foregroundStyle(palette.info)
                .accessibilityIdentifier("button.inbox.mark-all-read")
            }
        } actions: {
            CowtailIconButton(title: "Filter", systemImage: filter.isActive ? "line.3.horizontal.decrease.circle.fill" : "line.3.horizontal.decrease", style: .borderless) {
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
            } else if mailbox.messages.isEmpty && !mailbox.hasMore {
                empty
            } else {
                messages
            }
        }
        .sheet(isPresented: $showsBriefing) {
            NavigationStack {
                MailboxBriefing(close: { showsBriefing = false })
            }
        }
        .sheet(isPresented: $isFiltering) {
            MessageFilterSheet(filter: $filter, senders: mailbox.senders.map(\.sender))
                .presentationDetents([.medium, .large])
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
        return unread > 0 ? "\(unread) unread" : ""
    }

    private var chips: some View {
        var chips: [FilterChip] = []
        if let search = filter.trimmedSearch {
            chips.append(FilterChip(key: "search", title: search) { filter.search = "" })
        }
        if filter.scope != .all {
            chips.append(FilterChip(key: "scope", title: filter.unreadOnly ? "Unread" : "Needs you") { filter.scope = .all })
        }
        if let slug = filter.senderSlug {
            chips.append(FilterChip(key: "sender", title: mailbox.sender(slug)?.sender.name ?? slug) {
                filter.senderSlug = nil
            })
        }
        return FilterChips(list: "inbox", chips: chips)
    }

    @ViewBuilder
    private var empty: some View {
        Section {
            if filter.scope != .all, filter.senderSlug == nil, filter.trimmedSearch == nil {
                ContentUnavailableView(
                    filter.unreadOnly ? "All caught up" : "Nothing needs you",
                    systemImage: filter.unreadOnly ? "envelope.open" : "checkmark.circle"
                )
                .accessibilityIdentifier("empty.inbox.scope")
            } else if filter.isActive {
                ContentUnavailableView(
                    "No matches",
                    systemImage: "magnifyingglass"
                )
                .accessibilityIdentifier("empty.inbox.no-matches")
            } else {
                ContentUnavailableView(
                    mailbox.historyPending ? "Loading history" : "No messages",
                    systemImage: "tray"
                )
                .accessibilityIdentifier("empty.inbox")
            }
        }
        .listRowBackground(Color.clear)
    }

    @ViewBuilder
    private var messages: some View {
        ForEach(mailbox.messages.dayGroups(by: \.receivedDate), id: \.date) { group in
            Section {
                ForEach(group.items) { message in
                    MessageRow(message: message, showSender: { filter.senderSlug = message.sender.slug })
                        .listRowSeparator(.hidden)
                        .listRowInsets(EdgeInsets(top: 0, leading: 16, bottom: 0, trailing: 16))
                        .onAppear {
                            if message.id == mailbox.messages.last?.id, mailbox.hasMore {
                                Task { await mailbox.loadMore() }
                            }
                        }
                }
            } header: {
                if !group.date.isEmpty {
                    Text(ItemFormat.dayLabel(group.date))
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(palette.mutedInk)
                        .textCase(nil)
                        .accessibilityIdentifier("section.inbox.day")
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
    var isEarlier = false
    var openHighlight: (() -> Void)?
    var showSender: (() -> Void)?

    @Environment(\.cowtailMotion) private var motion
    @Environment(MailboxStore.self) private var mailbox
    @Environment(\.cowtailPalette) private var palette

    private var sender: MessageSender { message.sender }

    /// Read state changes paint only. In a narrow sidebar even a weight change can
    /// wrap the last word onto another line and move the next row under the finger.
    var body: some View {
        if let openHighlight {
            Button(action: openHighlight) {
                HStack(alignment: .firstTextBaseline, spacing: 10) {
                    Image(systemName: message.brief?.symbol ?? message.sender.symbol)
                        .foregroundStyle(message.brief?.tint(palette) ?? palette.mutedInk)
                        .frame(width: 20)
                    VStack(alignment: .leading, spacing: 4) {
                        if let brief = message.brief, brief.kind == .deployment {
                            Text([brief.target, brief.summary].compactMap(\.self).joined(separator: " · "))
                                .cowtailFont(15, weight: .medium)
                                .foregroundStyle(palette.ink)
                        } else {
                            headline
                        }
                        if let context = highlightContext, !context.isEmpty {
                            Text(ItemFormat.inline(context, interactive: false))
                                .cowtailFont(14)
                                .foregroundStyle(palette.mutedInk)
                                .lineLimit(2)
                        }
                    }
                    Spacer(minLength: 0)
                    if let expires = message.brief?.expiresAt {
                        Text("By \(ItemFormat.time(CowtailAPI.date(expires)))")
                            .foregroundStyle(palette.warning)
                    } else {
                        Text(ItemFormat.when(message.receivedAt))
                            .foregroundStyle(palette.mutedInk)
                    }
                }
                .cowtailFont(12)
                .cowtailRow(padding: 12)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("highlight.\(message.id)")
        } else if isEarlier {
            CowtailRouteLink(value: AppRoute.message(message.id)) {
                HStack(spacing: 12) {
                    VStack(alignment: .leading, spacing: 3) {
                        Text(message.receivedAt.formatted(date: .abbreviated, time: .shortened))
                            .cowtailFont(13)
                            .monospacedDigit()
                            .foregroundStyle(palette.mutedInk)
                        headline
                    }
                    Spacer(minLength: 4)
                    Image(systemName: "chevron.right")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(palette.mutedInk)
                        .accessibilityHidden(true)
                }
                .cowtailRow(padding: 14)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("earlier.message.\(message.id)")
        } else {
            inboxRow
        }
    }

    private var highlightContext: String? {
        guard let brief = message.brief else { return message.hasTitle ? preview : nil }
        switch brief.kind {
        case .decision: return brief.impact ?? brief.recommendation ?? preview
        case .deployment: return brief.recommendation ?? brief.impact
        case .alert:
            let detail = brief.recommendation ?? preview
            if let related = brief.related {
                return "\(related) related alerts · \(detail)"
            }
            if let repeats = brief.repeats {
                return "\(repeats) reports · \(detail)"
            }
            return detail
        case .message, .task: return message.hasTitle ? preview : nil
        }
    }

    private var preview: String {
        message.brief?.summary ?? message.bodyPreview
    }

    private var headline: some View {
        Text(ItemFormat.inline(message.hasTitle ? message.title : message.bodyPreview, interactive: false))
            .cowtailFont(15, weight: .semibold)
            .foregroundStyle(palette.ink.opacity(message.unread ? 1 : 0.82))
            .lineLimit(2)
    }

    private var inboxRow: some View {
        CowtailRouteLink(value: AppRoute.message(message.id)) {
            HStack(alignment: .top, spacing: 10) {
                ItemSourceIcon(
                    iconURL: sender.iconURL,
                    symbol: sender.symbol,
                    name: message.unread ? "\(sender.name), Unread" : sender.name,
                    side: 32
                )
                VStack(alignment: .leading, spacing: 3) {
                    HStack(alignment: .firstTextBaseline) {
                        // The icon already reads as the sender's name.
                        Text(sender.name)
                            .cowtailFont(13, weight: .semibold)
                            .foregroundStyle(message.unread ? palette.info : palette.mutedInk)
                            .lineLimit(1)
                            .accessibilityHidden(true)
                        Spacer()
                        if let repeats = message.brief?.repeats {
                            Text("×\(repeats)")
                                .cowtailFont(12, weight: .medium)
                                .foregroundStyle(palette.mutedInk)
                                .accessibilityLabel("\(repeats) occurrences")
                        }
                        if let brief = message.brief, brief.result != nil {
                            Image(systemName: brief.symbol)
                                .font(.footnote)
                                .foregroundStyle(brief.tint(palette))
                                .accessibilityLabel(brief.resultLabel)
                        } else if let status = message.itemStatus {
                            ItemStatusMark(status: status)
                        }
                        Text(message.receivedDate == nil ? ItemFormat.when(message.receivedAt) : ItemFormat.time(message.receivedAt))
                            .cowtailFont(13)
                            .monospacedDigit()
                            .foregroundStyle(palette.mutedInk)
                    }
                    headline
                    if message.hasTitle, !preview.isEmpty {
                        Text(ItemFormat.inline(preview, interactive: false))
                            .cowtailFont(13)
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
            // Draw in the existing list inset. The marker never takes width from the message.
            .overlay(alignment: .leading) {
                Capsule()
                    .fill(palette.info)
                    .frame(width: 4)
                    .padding(.trailing, 6)
                    .alignmentGuide(.leading) { $0[.trailing] }
                    .opacity(message.unread ? 1 : 0)
                    .animation(motion, value: message.unread)
                    .allowsHitTesting(false)
                    .accessibilityHidden(true)
            }
            .padding(.vertical, 12)
        }
        .accessibilityIdentifier("row.message.\(message.id)")
        // A second full swipe must never undo a read. Unread is still available by tapping.
        .swipeActions(edge: .trailing, allowsFullSwipe: message.unread) {
            readButton
                .tint(message.unread ? palette.success : palette.info)
            MuteSenderButton(sender: sender, style: .swipe)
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
        .help(message.unread ? "Mark as read" : "Mark as unread")
    }
}

struct MessageFilterSheet: View {
    @Binding var filter: MailboxFilter
    let senders: [MessageSender]

    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            Form {
                TextField("Search messages", text: $filter.search)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .accessibilityIdentifier("field.inbox.search")
                Picker("Show messages", selection: $filter.scope) {
                    Text("All").tag(MailboxFilter.Scope.all)
                    Text("Unread").tag(MailboxFilter.Scope.unread)
                    Text("Needs you").tag(MailboxFilter.Scope.needsYou)
                }
                .pickerStyle(.segmented)
                .accessibilityIdentifier("picker.inbox.scope")

                Picker("From", selection: $filter.senderSlug) {
                    Text("Anyone").tag(String?.none)
                    ForEach(senders, id: \.slug) { Text($0.name).tag(Optional($0.slug)) }
                }
                .accessibilityIdentifier("picker.inbox.sender")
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

/// A glance at this Inbox, with no automatic selection or read receipts.
struct MailboxBriefing: View {
    var close: (() -> Void)?
    @Environment(MailboxStore.self) private var mailbox
    @EnvironmentObject private var router: UniversalLinkRouter
    @Environment(\.cowtailPalette) private var palette
    @State private var showsSenders = false

    var body: some View {
        CowtailScreen(title: "Briefing", identifier: "screen.briefing") {
            EmptyView()
        } actions: {
            Button("Senders") { showsSenders = true }
            if let close {
                CowtailIconButton(title: "Close briefing", systemImage: "xmark", style: .borderless, action: close)
            }
        } content: {
            if mailbox.highlights.isEmpty {
                if mailbox.receivedAt == nil, mailbox.listError == nil {
                    ProgressView().padding(.top, 24)
                } else {
                    ContentUnavailableView("No highlights", systemImage: "tray")
                }
            }
            ForEach(mailbox.highlights, id: \.lane) { section in
                let rows = section.ids.compactMap { id in mailbox.messages.first { $0.id == id } }
                if !rows.isEmpty {
                    Text(section.lane.title)
                        .cowtailFont(18, weight: .bold)
                        .foregroundStyle(palette.ink)
                        .accessibilityAddTraits(.isHeader)
                        .padding(.top, 22)
                        .padding(.bottom, 3)
                    ForEach(rows) { message in
                        MessageRow(message: message, openHighlight: {
                            close?()
                            router.openMessage(message.id)
                        })
                    }
                }
            }
        }
        .refreshable { await mailbox.load(mailbox.filter) }
        .sheet(isPresented: $showsSenders) {
            NavigationStack {
                CowtailScreen(title: "Senders", subtitle: "Notifications in the last 7 days", identifier: "screen.senders") {
                    EmptyView()
                } actions: {
                    ServiceSortMenu()
                    CowtailIconButton(title: "Done", systemImage: "checkmark", style: .borderless) { showsSenders = false }
                } content: {
                    ServicePreferenceRows(select: { sender in
                        showsSenders = false
                        close?()
                        router.messageFilter = MailboxFilter(senderSlug: sender)
                    })
                }
                .refreshable { await mailbox.loadSenders() }
            }
        }
    }
}
