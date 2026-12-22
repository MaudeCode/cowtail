import SwiftUI

/// An item opened by its ID, or by the alert it belongs to.
struct ItemDestinationView: View {
    let route: AppRoute

    @Environment(CowtailStore.self) private var store
    @Environment(\.cowtailPalette) private var palette
    @State private var opened: String?

    var body: some View {
        Group {
            // The row that opened the page already holds the item; its timeline follows.
            if let itemID, let detail = store.details[itemID] ?? store.listed(itemID: itemID).map({ ItemDetail(item: $0, events: []) }) {
                ItemDetailView(detail: detail)
            } else if let error = store.detailErrors[routeKey] ?? itemID.flatMap({ store.detailErrors[$0] }) {
                CowtailScreen(title: "Item", identifier: "screen.item-missing", titleDisplayMode: .inline) {
                    Text(error)
                        .cowtailFont(15)
                        .foregroundStyle(palette.mutedInk)
                        .padding(.top, 12)
                }
            } else {
                CowtailCanvas {
                    ProgressView()
                        .accessibilityIdentifier("progress.item")
                }
            }
        }
        .polling(id: route, onPushAndReturn: true) { await load() }
    }

    private var routeKey: String {
        switch route {
        case .item(let id), .alert(let id): id
        default: ""
        }
    }

    private var itemID: String? {
        switch route {
        case .item(let id): id
        case .alert(let alertID): store.itemIDsByAlertID[alertID]
        default: nil
        }
    }

    private func load() async {
        switch route {
        case .item(let id): await store.loadDetail(itemID: id)
        case .alert(let alertID): await store.loadDetail(alertID: alertID)
        default: break
        }
        // Opening the page reads the item, as opening its message does. Once: one the owner brings
        // back here stays.
        guard let itemID, opened != itemID, store.detailErrors[itemID] == nil,
              let item = store.details[itemID]?.item else { return }
        opened = itemID
        if item.availableActions.contains(.read) {
            // Leaving the page does not cancel it. One that failed is sent again by the next load.
            Task {
                if await !store.readOpened(item) {
                    opened = nil
                }
            }
        }
    }
}

/// Pin the workflow and message controls together, clear of the system tab bar and side rail.
struct ItemActionArea: View {
    let item: Item?
    var message: MailboxMessage?

    @Environment(CowtailStore.self) private var store
    @Environment(\.cowtailPalette) private var palette

    var body: some View {
        let error = item.flatMap { store.actionErrors[$0.id] }
        let hasActions = item.map { !$0.availableActions.isEmpty || !$0.alertActions.isEmpty } ?? false
        if message != nil || hasActions || error != nil {
            VStack(alignment: .leading, spacing: 8) {
                if let error {
                    Text(error)
                        .cowtailFont(13)
                        .foregroundStyle(palette.accent)
                }
                ItemActionButtons(item: item, message: message)
            }
            .padding(.horizontal, CowtailDesignGuide.pageHorizontalPadding)
            .padding(.vertical, 8)
            .frame(maxWidth: CowtailDesignGuide.readingWidth)
            .frame(maxWidth: .infinity)
            .background {
                LinearGradient(stops: [
                    .init(color: palette.surface.opacity(0), location: 0),
                    .init(color: palette.surface, location: 0.3),
                ], startPoint: .top, endPoint: .bottom)
                    .padding(.top, -26)
                    .ignoresSafeArea(edges: .bottom)
                    .allowsHitTesting(false)
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("area.item.actions")
        }
    }
}

/// The top of a page being read: who sent it and when, then its title.
struct SenderTitle<Accessory: View>: View {
    let iconURL: URL?
    let symbol: String
    let name: String
    let detail: String?
    let title: String?
    let titleIdentifier: String
    var subtitle: String?
    @ViewBuilder var accessory: () -> Accessory

    @Environment(\.cowtailPalette) private var palette

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 12) {
                ItemSourceIcon(iconURL: iconURL, symbol: symbol, name: name, side: 34)
                VStack(alignment: .leading, spacing: 1) {
                    // The icon already reads as the sender's name.
                    Text(name)
                        .cowtailFont(15, weight: .semibold)
                        .foregroundStyle(palette.ink)
                        .accessibilityHidden(true)
                    if let detail {
                        Text(detail)
                            .cowtailFont(13)
                            .monospacedDigit()
                            .foregroundStyle(palette.mutedInk)
                    }
                }
                Spacer(minLength: 8)
                accessory()
            }
            if let title {
                Text(ItemFormat.inline(title, interactive: false))
                    .cowtailFont(24, weight: .bold)
                    .lineSpacing(2)
                    .foregroundStyle(palette.ink)
                    .padding(.top, 15)
                    .accessibilityAddTraits(.isHeader)
                    .accessibilityIdentifier(titleIdentifier)
            }
            if let subtitle {
                Text(subtitle)
                    .cowtailFont(13, design: .monospaced)
                    .foregroundStyle(palette.mutedInk)
                    .padding(.top, 4)
            }
        }
        .padding(.top, 22)
    }
}

struct ItemDetailView: View {
    let detail: ItemDetail

    @Environment(CowtailStore.self) private var store

    private var item: Item { detail.item }

    /// The message reader uses this same content and action area.
    var body: some View {
        CowtailScreen(title: "", identifier: "screen.item-detail", titleDisplayMode: .inline) {
            if let error = store.detailErrors[item.id], let receivedAt = store.detailReceivedAt[item.id] {
                RefreshFailureBanner(receivedAt: receivedAt, error: error) { await store.loadDetail(itemID: item.id) }
            }
            SenderTitle(
                iconURL: item.sourceIconURL,
                symbol: item.sourceSymbol,
                name: item.sourceName,
                detail: item.createdAt.formatted(date: .abbreviated, time: .shortened),
                title: item.title,
                titleIdentifier: "text.item.title",
                subtitle: item.subtitle
            ) { EmptyView() }
            ItemDetailContent(detail: detail)
        }
        .safeAreaInset(edge: .bottom, spacing: 0) { ItemActionArea(item: item) }
    }
}

/// What an item's page says under its title, on its own page and on the page of its message:
/// where it stands, its text, what was found and done, then the timeline, graph and past
/// occurrences.
struct ItemDetailContent: View {
    let detail: ItemDetail
    /// A message can already contain the item's full text.
    var showsBody = true
    var inMessage = false

    @Environment(\.cowtailPalette) private var palette

    private var item: Item { detail.item }

    var body: some View {
        if showsBody, !item.body.isEmpty {
            Text(ItemFormat.inline(item.body))
                .cowtailFont(16)
                .lineSpacing(3)
                .foregroundStyle(palette.ink)
                .textSelection(.enabled)
                .padding(.top, 10)
        }
        if item.brief?.kind == .deployment, let brief = item.brief {
            if !inMessage {
                DeploymentResult(brief: brief)
            }
        } else if item.brief?.kind != .message {
            standing
        }
        if item.alertID != nil {
            ItemGraphSection(itemID: item.id, memoryNode: item.alertSignal?.memoryNode)
                .id(item.id)
        }
        if !links.isEmpty {
            FlowLayout(spacing: 8) {
                ForEach(links, id: \.self) { link in
                    CowtailLinkRow(title: link.label, url: link.url)
                }
            }
            .padding(.top, 14)
        }
        if !inMessage {
            history
        } else if item.brief?.kind != .deployment && item.brief?.kind != .message {
            if !detail.priorOccurrences.isEmpty {
                priorOccurrences
            }
            if item.alertID != nil || detail.events.count > 1 || !item.context.isEmpty {
                DisclosureGroup("Details and timeline") { history }
                    .cowtailFont(15, weight: .medium)
                    .padding(.top, 16)
                    .accessibilityIdentifier("disclosure.message.history")
            }
        }
    }

    @ViewBuilder
    private var history: some View {
        if !item.context.isEmpty || item.alertSignal != nil {
            CowtailSectionHeader(title: "Details")
            if let signal = item.alertSignal {
                CowtailKeyValueRow(key: "Rule", value: signal.name)
            }
            FlowLayout(spacing: 6) {
                ForEach(item.contextOrder, id: \.self) { key in
                    CowtailStatusBadge(title: item.context[key] ?? "", tint: palette.ink, caption: key)
                        .accessibilityElement(children: .combine)
                }
            }
        }
        fixes
        if detail.events.count != 1 || detail.events.first?.type != .created {
            ItemTimeline(events: detail.events)
        }
        if !inMessage {
            priorOccurrences
        }
    }

    /// Where the item stands, with what was found and done about it.
    private var standing: some View {
        let standing = item.shownStanding
        return VStack(alignment: .leading, spacing: 6) {
            if let signal = item.alertSignal {
                TimelineView(.periodic(from: .now, by: 30)) { tick in
                    Label {
                        Text(signal.firing
                            ? "Firing for \(ItemFormat.duration(tick.date.timeIntervalSince(signal.since), units: 1))"
                            : "Recovered \(ItemFormat.when(signal.since))")
                    } icon: {
                        Image(systemName: signal.firing ? "waveform.path.ecg" : "checkmark.circle")
                    }
                    .cowtailFont(13, weight: .semibold)
                    .foregroundStyle(signal.firing ? palette.warning : palette.success)
                }
                Divider().padding(.vertical, 7)
            }
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Image(systemName: standing.symbol)
                    .foregroundStyle(standing.tint(palette))
                    .accessibilityHidden(true)
                Text(item.brief?.kind == .decision && !item.needsOwner && item.state == .open ? item.brief?.summary ?? standing.title : standing.title)
                    .cowtailFont(16, weight: .semibold)
                    .foregroundStyle(palette.ink)
                    .accessibilityIdentifier("text.item.standing")
                if item.urgency == .now || item.urgency == .critical, item.state == .open {
                    CowtailStatusBadge(title: item.urgency.label, tint: item.urgency.tint(palette))
                }
                Spacer(minLength: 8)
                if let update = item.latestUpdate, item.outcome == nil {
                    Text(ItemFormat.when(update.at))
                        .cowtailFont(13)
                        .monospacedDigit()
                        .foregroundStyle(palette.mutedInk)
                        .accessibilityLabel("Updated \(ItemFormat.when(update.at))")
                } else if let expiresAt = item.expiresAt, item.state == .open, item.needsOwner {
                    Text("Expires \(ItemFormat.when(expiresAt))")
                        .cowtailFont(13)
                        .foregroundStyle(palette.mutedInk)
                } else if let resolvedAfter = item.resolvedAfter {
                    Text("after \(ItemFormat.duration(resolvedAfter))")
                        .cowtailFont(13)
                        .foregroundStyle(palette.mutedInk)
                }
            }
            if let update = item.latestUpdate, item.outcome == nil {
                Text(ItemFormat.inline(update.text))
                    .cowtailFont(15)
                    .foregroundStyle(palette.mutedInk)
            }
            if let brief = item.brief, brief.kind == .decision {
                if let target = brief.target {
                    result("Target", target)
                }
                if let impact = brief.impact {
                    result("What will change", impact)
                }
            }
            if let rootCause = item.rootCause {
                result("Root cause", rootCause)
            }
            if let actionTaken = item.actionTaken {
                result("Action", actionTaken)
            }
            if let ownerNote = item.ownerNote {
                result("Your note", ownerNote)
            }
            if let recommendation = item.brief?.recommendation, item.needsOwner {
                result("Recommended next step", recommendation)
            }
            if inMessage, let event = detail.events.last(where: { !$0.evidence.isEmpty }) {
                ItemTimeline(events: [event], showsHeader: false, evidenceOnly: true)
            }
            FlowLayout(spacing: 6) {
                // The heading already says how a finished item ended.
                if item.state != .open, item.outcome == nil, ItemStanding(rawValue: item.stateLabel) != standing {
                    CowtailStatusBadge(title: item.stateLabel.capitalized, tint: item.state.tint(palette))
                }
                if item.occurrenceCount > 1, !inMessage {
                    CowtailStatusBadge(title: "\(item.occurrenceCount) times")
                }
                if let incident = item.incident {
                    CowtailRouteLink(value: AppRoute.incident(incident.id)) {
                        CowtailStatusBadge(title: "\(incident.title) · \(incident.memberCountText)", systemImage: "square.3.layers.3d")
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Open incident \(incident.title)")
                    .accessibilityIdentifier("chip.item.incident")
                }
            }
        }
        .padding(.top, 12)
    }

    /// The item's links, and for an alert its page on Cowtail Web, as the alert screen had.
    private var links: [ItemLink] {
        let web = item.alertID.flatMap(AppConfig.alertDetailURL(for:)).map { ItemLink(label: "View alert on the web", url: $0) }
        return item.links + [web].compactMap { $0 }
    }

    /// The mockup's order: details, then the fixes recorded for the alert.
    @ViewBuilder
    private var fixes: some View {
        if !detail.fixes.isEmpty {
            CowtailSectionHeader(title: "Fix", detail: "\(detail.fixes.count)")
            ForEach(detail.fixes) { fix in
                VStack(alignment: .leading, spacing: 4) {
                    HStack {
                        CowtailStatusBadge(title: fix.scope.rawValue, tint: fix.scope.tint)
                        Spacer()
                        Text(fix.timestamp.formatted(date: .abbreviated, time: .shortened))
                            .cowtailFont(13)
                            .monospacedDigit()
                            .foregroundStyle(palette.mutedInk)
                    }
                    Text(fix.description)
                        .cowtailFont(15)
                        .foregroundStyle(palette.ink)
                    Text(fix.rootCause)
                        .cowtailFont(13)
                        .foregroundStyle(palette.mutedInk)
                }
                .cowtailRow()
                .accessibilityElement(children: .combine)
            }
        }
    }

    /// The mockup's last section: earlier firings of the alert, newest first.
    @ViewBuilder
    private var priorOccurrences: some View {
        if !detail.priorOccurrences.isEmpty {
            CowtailSectionHeader(title: "Past occurrences")
            ForEach(detail.priorOccurrences) { prior in
                HStack(alignment: .firstTextBaseline, spacing: 10) {
                    Text(ItemFormat.day(prior.firedAt))
                        .cowtailFont(13)
                        .monospacedDigit()
                        .foregroundStyle(palette.mutedInk)
                    CowtailStatusBadge(title: prior.outcome.label, tint: prior.outcome.tint(palette))
                    Text(prior.cause)
                        .cowtailFont(14)
                        .foregroundStyle(palette.ink)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    Text(prior.fixCommitText)
                        .cowtailFont(12, design: .monospaced)
                        .foregroundStyle(palette.mutedInk)
                }
                .cowtailRow()
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("row.prior-occurrence.\(prior.id)")
            }
        }
    }

    private func result(_ title: String, _ text: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title)
                .cowtailFont(13, weight: .semibold)
                .foregroundStyle(palette.mutedInk)
                .padding(.top, 8)
            Text(ItemFormat.inline(text))
                .cowtailFont(15)
                .lineSpacing(2)
                .foregroundStyle(palette.ink)
        }
    }
}

/// Lays chips out left to right, wrapping to the next line.
struct FlowLayout: Layout {
    var spacing: CGFloat = 6

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache _: inout ()) -> CGSize {
        let rows = arrange(subviews, width: proposal.width ?? .infinity)
        let height = rows.last.map { $0.y + $0.height } ?? 0
        return CGSize(width: proposal.width ?? rows.map(\.width).max() ?? 0, height: height)
    }

    func placeSubviews(in bounds: CGRect, proposal _: ProposedViewSize, subviews: Subviews, cache _: inout ()) {
        for row in arrange(subviews, width: bounds.width) {
            var x = bounds.minX
            for index in row.indices {
                let size = subviews[index].sizeThatFits(.unspecified)
                let y = bounds.minY + row.y + (row.height - size.height) / 2
                subviews[index].place(at: CGPoint(x: x, y: y), proposal: .init(size))
                x += size.width + spacing
            }
        }
    }

    private struct Row {
        var indices: [Int] = []
        var y: CGFloat = 0
        var width: CGFloat = 0
        var height: CGFloat = 0
    }

    private func arrange(_ subviews: Subviews, width: CGFloat) -> [Row] {
        var rows: [Row] = [Row()]
        for index in subviews.indices {
            let size = subviews[index].sizeThatFits(.unspecified)
            if !rows[rows.count - 1].indices.isEmpty, rows[rows.count - 1].width + spacing + size.width > width {
                let last = rows[rows.count - 1]
                rows.append(Row(y: last.y + last.height + spacing))
            }
            let gap = rows[rows.count - 1].indices.isEmpty ? 0 : spacing
            rows[rows.count - 1].indices.append(index)
            rows[rows.count - 1].width += gap + size.width
            rows[rows.count - 1].height = max(rows[rows.count - 1].height, size.height)
        }
        return rows
    }
}

/// An item's timeline, or an incident's merged one, whose events name the member they concern.
struct ItemTimeline: View {
    let events: [ItemEvent]
    /// A `List` section gives the timeline its header instead.
    var showsHeader = true
    var evidenceOnly = false

    @Environment(\.cowtailPalette) private var palette

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if showsHeader, !events.isEmpty {
                CowtailSectionHeader(title: "Timeline")
            }
            ForEach(events) { event in
                if evidenceOnly {
                    evidence(event)
                } else {
                VStack(alignment: .leading, spacing: 0) {
                    HStack(alignment: .top, spacing: 10) {
                        Circle()
                            .fill(event.tint(palette))
                            .frame(width: 8, height: 8)
                            .padding(.top, 6)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(event.heading)
                                .cowtailFont(13, weight: .semibold)
                                .foregroundStyle(palette.ink)
                            if !event.text.isEmpty {
                                Text(ItemFormat.inline(event.text))
                                    .cowtailFont(15)
                                    .foregroundStyle(palette.mutedInk)
                            }
                        }
                        Spacer(minLength: 8)
                        Text(ItemFormat.time(event.at))
                            .cowtailFont(13)
                            .monospacedDigit()
                            .foregroundStyle(palette.mutedInk)
                    }
                    .accessibilityElement(children: .combine)
                    .accessibilityIdentifier("event.\(event.type.rawValue)")
                    if !event.evidence.isEmpty {
                        evidence(event)
                            .padding(.leading, 18)
                    }
                }
                .padding(.vertical, 8)
                }
            }
        }
    }

    /// The steps behind a Hermes update, collapsed: each a numbered line, then its command and
    /// output in one monospace block.
    private func evidence(_ event: ItemEvent) -> some View {
        DisclosureGroup {
            VStack(alignment: .leading, spacing: 6) {
                ForEach(Array(event.evidence.enumerated()), id: \.offset) { index, step in
                    VStack(alignment: .leading, spacing: 4) {
                        Text(step.line(index + 1))
                            .cowtailFont(13)
                            .foregroundStyle(palette.mutedInk)
                        if let block = step.block {
                            Text(block)
                                .cowtailFont(12, design: .monospaced)
                                .foregroundStyle(palette.ink)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .padding(10)
                                .background(palette.surfaceRaised, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                                .textSelection(.enabled)
                        }
                    }
                }
            }
            .padding(.top, 6)
        } label: {
            Text(event.evidenceTitle)
                .cowtailFont(13)
                .foregroundStyle(palette.mutedInk)
        }
        .tint(palette.mutedInk)
        .padding(.top, 4)
    }
}
