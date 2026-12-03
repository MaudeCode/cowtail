import SwiftUI

/// An item opened by its ID, or by the alert it belongs to.
struct ItemDestinationView: View {
    let route: AppRoute

    @Environment(CowtailStore.self) private var store
    @Environment(\.cowtailPalette) private var palette

    var body: some View {
        Group {
            if let itemID, let detail = store.details[itemID] {
                ItemDetailView(detail: detail)
            } else if let error = store.detailErrors[routeKey] ?? itemID.flatMap({ store.detailErrors[$0] }) {
                CowtailScreen(title: "Item", identifier: "screen.item-missing", titleDisplayMode: .inline) {
                    Text(error)
                        .font(.cowtailSans(15, relativeTo: .body))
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
    }
}

/// An item's actions, floating above the tab bar on its page and on the page of its message: the
/// text actions (a question's answers, a script), then the icon actions and the owner's alert
/// calls, wrapping to the next line rather than clipping. Nothing shows for an item with none.
struct ItemActionArea: View {
    let item: Item

    @Environment(CowtailStore.self) private var store
    @Environment(\.cowtailPalette) private var palette

    var body: some View {
        if !item.availableActions.isEmpty || !item.alertActions.isEmpty || store.actionErrors[item.id] != nil {
            VStack(alignment: .leading, spacing: 8) {
                if let error = store.actionErrors[item.id] {
                    Text(error)
                        .font(.cowtailSans(13, relativeTo: .footnote))
                        .foregroundStyle(palette.accent)
                        .padding(.horizontal, 12)
                        .padding(.vertical, 8)
                        .glassEffect(.regular, in: .rect(cornerRadius: 14))
                }
                ItemActionButtons(item: item)
            }
            .padding(.horizontal, CowtailDesignGuide.pageHorizontalPadding)
            .padding(.vertical, 10)
            .frame(maxWidth: CowtailDesignGuide.readingWidth, alignment: .leading)
            .frame(maxWidth: .infinity)
            // The page fades out under the buttons; no bar sits behind them.
            .background {
                LinearGradient(
                    stops: [
                        .init(color: palette.surface.opacity(0), location: 0),
                        .init(color: palette.surface.opacity(0.94), location: 0.3),
                        .init(color: palette.surface, location: 1),
                    ],
                    startPoint: .top,
                    endPoint: .bottom
                )
                    // The fade starts above the buttons, so the page is gone by the time it reaches them.
                    .padding(.top, -32)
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
                ItemSourceIcon(iconURL: iconURL, symbol: symbol, name: name, side: 40)
                VStack(alignment: .leading, spacing: 1) {
                    // The icon already reads as the sender's name.
                    Text(name)
                        .font(.cowtailSans(15, weight: .semibold, relativeTo: .subheadline))
                        .foregroundStyle(palette.ink)
                        .accessibilityHidden(true)
                    if let detail {
                        Text(detail)
                            .font(.cowtailSans(13, relativeTo: .footnote))
                            .monospacedDigit()
                            .foregroundStyle(palette.mutedInk)
                    }
                }
                Spacer(minLength: 8)
                accessory()
            }
            if let title {
                Text(title)
                    .font(.cowtailSans(26, weight: .bold, relativeTo: .title))
                    .foregroundStyle(palette.ink)
                    .padding(.top, 20)
                    .accessibilityAddTraits(.isHeader)
                    .accessibilityIdentifier(titleIdentifier)
            }
            if let subtitle {
                Text(subtitle)
                    .font(.cowtailMono(13, relativeTo: .footnote))
                    .foregroundStyle(palette.mutedInk)
                    .padding(.top, 4)
            }
        }
        .padding(.top, 12)
    }
}

struct ItemDetailView: View {
    let detail: ItemDetail

    @Environment(CowtailStore.self) private var store

    private var item: Item { detail.item }

    /// Answer first: the title, where the item stands, the details and fix, then the timeline,
    /// graph and past occurrences. The actions float above the tab bar and never scroll away.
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
    /// The message page has already shown the body.
    var showsBody = true

    @Environment(\.cowtailPalette) private var palette

    private var item: Item { detail.item }

    var body: some View {
        if showsBody, !item.body.isEmpty {
            Text(markdown(item.body))
                .font(.cowtailSans(17, relativeTo: .body))
                .lineSpacing(3)
                .foregroundStyle(palette.ink)
                .textSelection(.enabled)
                .padding(.top, 10)
        }
        standing
        if !links.isEmpty {
            FlowLayout(spacing: 8) {
                ForEach(links, id: \.self) { link in
                    CowtailLinkRow(title: link.label, url: link.url)
                }
            }
            .padding(.top, 14)
        }
        if !item.context.isEmpty {
            CowtailSectionHeader(title: "Details")
            FlowLayout(spacing: 6) {
                ForEach(item.contextOrder, id: \.self) { key in
                    CowtailStatusBadge(title: "\(key)=\(item.context[key] ?? "")")
                }
            }
        }
        fixes
        ItemTimeline(events: detail.events)
        ItemGraphSection(itemID: item.id)
        priorOccurrences
    }

    /// Where the item stands, with what was found and done about it.
    private var standing: some View {
        let standing = item.standing
        return CowtailCard {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Image(systemName: standing.symbol)
                    .foregroundStyle(standing.tint(palette))
                    .accessibilityHidden(true)
                Text(standing.title)
                    .font(.cowtailSans(16, weight: .semibold, relativeTo: .body))
                    .foregroundStyle(palette.ink)
                    .accessibilityIdentifier("text.item.standing")
                Spacer(minLength: 8)
                if let resolvedAfter = item.resolvedAfter {
                    Text("after \(ItemFormat.duration(resolvedAfter))")
                        .font(.cowtailSans(13, relativeTo: .footnote))
                        .foregroundStyle(palette.mutedInk)
                }
            }
            if let update = item.latestUpdate, item.outcome == nil {
                Text(update.text)
                    .font(.cowtailSans(15, relativeTo: .subheadline))
                    .foregroundStyle(palette.mutedInk)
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
            FlowLayout(spacing: 6) {
                CowtailStatusBadge(title: item.kind.rawValue.capitalized)
                if item.urgency != .whenever {
                    CowtailStatusBadge(title: item.urgency == .now ? "Urgent" : "Today", tint: item.urgency.tint(palette))
                }
                if item.state != .open {
                    CowtailStatusBadge(title: item.state.rawValue.capitalized, tint: item.state.tint(palette))
                }
                if item.occurrenceCount > 1 {
                    CowtailStatusBadge(title: "\(item.occurrenceCount) times")
                }
                if let incident = item.incident {
                    CowtailRouteLink(value: AppRoute.incident(incident.id)) {
                        CowtailStatusBadge(title: incident.title, systemImage: "square.3.layers.3d")
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Open incident \(incident.title)")
                    .accessibilityIdentifier("chip.item.incident")
                }
            }
        }
        .padding(.top, 18)
    }

    /// The item's links, and for an alert its page on Cowtail Web, as the alert screen had.
    private var links: [ItemLink] {
        let web = item.alertID.flatMap(AppConfig.alertDetailURL(for:)).map { ItemLink(label: "Cowtail Web", url: $0) }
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
                            .font(.cowtailSans(13, relativeTo: .footnote))
                            .monospacedDigit()
                            .foregroundStyle(palette.mutedInk)
                    }
                    Text(fix.description)
                        .font(.cowtailSans(15, relativeTo: .body))
                        .foregroundStyle(palette.ink)
                    Text(fix.rootCause)
                        .font(.cowtailSans(13, relativeTo: .footnote))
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
                        .font(.cowtailSans(13, relativeTo: .footnote))
                        .monospacedDigit()
                        .foregroundStyle(palette.mutedInk)
                    CowtailStatusBadge(title: prior.outcome.label, tint: prior.outcome.tint(palette))
                    Text(prior.cause)
                        .font(.cowtailSans(14, relativeTo: .subheadline))
                        .foregroundStyle(palette.ink)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    Text(prior.fixCommitText)
                        .font(.cowtailMono(12, relativeTo: .caption))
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
            CowtailCaption(text: title)
            Text(text)
                .font(.cowtailSans(15, relativeTo: .body))
                .foregroundStyle(palette.ink)
        }
    }

    private func markdown(_ text: String) -> AttributedString {
        (try? AttributedString(
            markdown: text,
            options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)
        )) ?? AttributedString(text)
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

    @Environment(\.cowtailPalette) private var palette

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if showsHeader {
                CowtailSectionHeader(title: "Timeline")
            }
            ForEach(events) { event in
                VStack(alignment: .leading, spacing: 0) {
                    HStack(alignment: .top, spacing: 10) {
                        Circle()
                            .fill(event.tint(palette))
                            .frame(width: 8, height: 8)
                            .padding(.top, 6)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(event.heading)
                                .font(.cowtailSans(13, weight: .semibold, relativeTo: .footnote))
                                .foregroundStyle(palette.ink)
                            if !event.text.isEmpty {
                                Text(event.text)
                                    .font(.cowtailSans(15, relativeTo: .subheadline))
                                    .foregroundStyle(palette.mutedInk)
                            }
                        }
                        Spacer(minLength: 8)
                        Text(ItemFormat.time(event.at))
                            .font(.cowtailSans(13, relativeTo: .footnote))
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

    /// The steps behind a Hermes update, collapsed: each a numbered line, then its command and
    /// output in one monospace block.
    private func evidence(_ event: ItemEvent) -> some View {
        DisclosureGroup {
            VStack(alignment: .leading, spacing: 6) {
                ForEach(Array(event.evidence.enumerated()), id: \.offset) { index, step in
                    VStack(alignment: .leading, spacing: 4) {
                        Text(step.line(index + 1))
                            .font(.cowtailSans(13, relativeTo: .footnote))
                            .foregroundStyle(palette.mutedInk)
                        if let block = step.block {
                            Text(block)
                                .font(.cowtailMono(12, relativeTo: .caption))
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
                .font(.cowtailSans(13, relativeTo: .footnote))
                .foregroundStyle(palette.mutedInk)
        }
        .tint(palette.mutedInk)
        .padding(.top, 4)
    }
}
