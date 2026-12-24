import SwiftUI

/// What is in motion behind the messages: what needs the owner, what Hermes has and what is
/// coming back, under the pages for the cluster, Hermes and history.
struct ActivityView: View {
    @Environment(CowtailStore.self) private var store
    @Environment(\.cowtailPalette) private var palette
    @Environment(\.cowtailMotion) private var motion
    @State private var isStartingMaintenance = false

    var body: some View {
        CowtailScreen(title: "Activity", subtitle: subtitle, identifier: "screen.activity", isList: true) {
            EmptyView()
        } actions: {
            Button("Maintenance") { isStartingMaintenance = true }
            .accessibilityLabel("Start a maintenance window")
            .accessibilityIdentifier("button.activity.maintenance")
        } content: {
            Section {
                page("Cluster", systemImage: "server.rack", route: .cluster) {
                    if let health = store.health {
                        CowtailStatusBadge(title: health.cephLabel, tint: health.cephTint(palette), showsDot: true)
                            .accessibilityLabel(health.cephLabel)
                            .accessibilityIdentifier("chip.activity.cluster")
                    }
                }
                page("Hermes", systemImage: "sparkles", route: .hermes) {
                    if let hermes = store.hermes {
                        let level = hermes.heartbeat?.level
                        CowtailStatusBadge(title: level?.label ?? "Not reporting", tint: level?.tint(palette), showsDot: true)
                            .accessibilityLabel(level?.label ?? "Not reporting")
                            .accessibilityIdentifier("chip.activity.hermes")
                    }
                }
                page("History", systemImage: "clock.arrow.circlepath", route: .history) { EmptyView() }
            }

            let inbox = store.inbox ?? .empty

            switch store.inboxState {
            case .loading:
                ProgressView("Loading activity")
                    .listRowBackground(Color.clear)
                    .accessibilityIdentifier("progress.activity")
            case .stale(let receivedAt, let error):
                RefreshFailureBanner(receivedAt: receivedAt, error: error) { await store.refresh() }
            case .failed(let error):
                RefreshFailureBanner(receivedAt: nil, error: error) { await store.refresh() }
            case .fresh:
                EmptyView()
            }

            if !store.maintenanceWindows.isEmpty || store.maintenanceError != nil {
                Section {
                    ForEach(store.maintenanceWindows) { window in
                        MaintenanceBanner(window: window)
                    }
                    if let error = store.maintenanceError {
                        Text(error)
                            .cowtailFont(12)
                            .foregroundStyle(palette.accent)
                            .accessibilityIdentifier("text.maintenance.error")
                    }
                }
            }

            // Nothing needs the owner: the all-clear takes Needs you's place.
            if store.inboxState == .fresh, inbox.needsYou.isEmpty {
                Section {
                    ContentUnavailableView("All clear", systemImage: "checkmark.circle")
                        .listRowBackground(Color.clear)
                        .accessibilityIdentifier("empty.activity.all-clear")
                }
            }
            section("Needs you", inbox.needsYou, count: inbox.counts.needsYou, style: .needsYou)
            section("Hermes is on it", inbox.withHermes, count: inbox.counts.withHermes, style: .withHermes)
            section("Upcoming", inbox.upcoming, count: inbox.counts.upcoming, style: .upcoming)
        }
        .animation(motion, value: store.inbox?.counts.needsYou)
        .polling { await store.refresh() }
        .sheet(isPresented: $isStartingMaintenance) {
            MaintenanceSheet()
        }
    }

    /// A row that opens one of Activity's pages, with that page's status at its trailing edge.
    private func page(
        _ title: String,
        systemImage: String,
        route: AppRoute,
        @ViewBuilder status: () -> some View
    ) -> some View {
        let status = status()
        return CowtailRouteLink(value: route) {
            HStack(spacing: 12) {
                // The same icon tile an item's source has, so the page rows line up with the items.
                ItemSourceIcon(symbol: systemImage, name: title)
                    .accessibilityHidden(true)
                Text(title)
                    .cowtailFont(16, weight: .medium)
                    .accessibilityIdentifier("text.activity.\(title.lowercased())")
                Spacer()
                status
            }
        }
        .accessibilityIdentifier("row.activity.\(title.lowercased())")
    }

    /// An empty section is hidden.
    @ViewBuilder
    private func section(_ title: String, _ items: [Item], count: Int, style: ItemRow.Style) -> some View {
        if !items.isEmpty {
            Section(title, detail: "\(count)") {
                ForEach(items) { item in
                    ItemRow(item: item, style: style)
                }
            }
        }
    }
}

private extension ActivityView {
    /// How many items wait on the owner, under the title.
    var subtitle: String {
        guard let inbox = store.inbox else { return "" }
        return inbox.counts.needsYou > 0 ? "\(inbox.counts.needsYou) need you" : "Nothing needs you"
    }
}

struct RefreshFailureBanner: View {
    let receivedAt: Date?
    let error: String
    let retry: @MainActor () async -> Void

    var body: some View {
        HStack {
            VStack(alignment: .leading, spacing: 4) {
                if let receivedAt {
                    Text("As of \(receivedAt.formatted(date: .omitted, time: .shortened))")
                        .font(.headline)
                        .accessibilityIdentifier("text.stale.as-of")
                }
                Text(error)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .accessibilityIdentifier("text.inbox.error")
            }
            Spacer()
            CowtailIconButton(title: "Retry", systemImage: "arrow.clockwise", style: .borderless) {
                Task { await retry() }
            }
            .accessibilityIdentifier("button.stale.retry")
        }
        .accessibilityElement(children: .contain)
    }
}

/// Every tab's page and the pages pushed onto it: the title, leading and large on a tab's root
/// and inline once pushed, the page's actions as its toolbar items, then a row of status chips
/// under the title and the sections. A list page is a plain `List` on the canvas; any other
/// page is the lighter surface a page is read on.
struct CowtailScreen<Header: View, Actions: View, Content: View>: View {
    let title: String
    /// One short line under a tab root's title, such as how many are unread.
    var subtitle = ""
    let identifier: String
    var titleDisplayMode: NavigationBarItem.TitleDisplayMode = .large
    var isList = false
    /// A page of controls sits on the canvas, as a list does. A page being read is lighter.
    var isPage = true
    var contentMaxWidth: CGFloat = CowtailDesignGuide.readingWidth
    @Environment(\.cowtailPalette) private var palette
    @Environment(\.cowtailMotion) private var motion
    @Environment(\.dynamicTypeSize) private var textSize

    private var inlineHeading: Bool { titleDisplayMode == .large && textSize.isAccessibilitySize }

    private var heading: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(title)
                .font(.system(.title2, design: .rounded, weight: .bold))
                .foregroundStyle(palette.ink)
            if !subtitle.isEmpty {
                Text(subtitle)
                    .font(.footnote.weight(.medium))
                    .monospacedDigit()
                    .contentTransition(.numericText())
                    .animation(motion, value: subtitle)
                    .foregroundStyle(palette.mutedInk)
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
    }

    @ViewBuilder let header: () -> Header
    @ViewBuilder let actions: () -> Actions
    @ViewBuilder let content: () -> Content

    init(
        title: String,
        subtitle: String = "",
        identifier: String,
        titleDisplayMode: NavigationBarItem.TitleDisplayMode = .large,
        isList: Bool = false,
        isPage: Bool = true,
        contentMaxWidth: CGFloat = CowtailDesignGuide.readingWidth,
        @ViewBuilder header: @escaping () -> Header = { EmptyView() },
        @ViewBuilder actions: @escaping () -> Actions = { EmptyView() },
        @ViewBuilder content: @escaping () -> Content
    ) {
        self.title = title
        self.subtitle = subtitle
        self.identifier = identifier
        self.titleDisplayMode = titleDisplayMode
        self.isList = isList
        self.isPage = isPage
        self.contentMaxWidth = contentMaxWidth
        self.header = header
        self.actions = actions
        self.content = content
    }

    var body: some View {
        CowtailCanvas(isPage: isPage && !isList) {
            if isList {
                List {
                    Group {
                        if inlineHeading {
                            heading.listRowSeparator(.hidden)
                        }
                        if Header.self != EmptyView.self {
                            let layout = textSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading)) : AnyLayout(HStackLayout(spacing: 6))
                            layout { header() }
                                .listRowSeparator(.hidden)
                                .listRowInsets(EdgeInsets(top: 0, leading: 16, bottom: 0, trailing: 16))
                        }
                        content()
                    }
                    // Rows sit on the canvas, split by hairlines; nothing boxes a section.
                    .listRowBackground(Color.clear)
                    .listRowSeparatorTint(palette.border)
                    // No rule between the title and the first row.
                    .listSectionSeparator(.hidden, edges: .top)
                }
                .listStyle(.plain)
                .scrollContentBackground(.hidden)
            } else {
                ScrollView {
                    VStack(alignment: .leading, spacing: 0) {
                        if inlineHeading {
                            heading.padding(.top, 12)
                        }
                        HStack(spacing: 6) { header() }
                        content()
                    }
                    .padding(.horizontal, CowtailDesignGuide.pageHorizontalPadding)
                    .padding(.bottom, 28)
                    .frame(maxWidth: contentMaxWidth, alignment: .leading)
                    .frame(maxWidth: .infinity)
                }
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(identifier)
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(removing: titleDisplayMode == .large ? .title : nil)
        .toolbar {
            // The system draws a root's title large in one column and small and centred in the
            // next. This one is the same on every root: leading, beside the page's actions.
            if titleDisplayMode == .large, !inlineHeading {
                ToolbarItem(placement: .topBarLeading) {
                    heading.lineLimit(1).fixedSize()
                }
                .sharedBackgroundVisibility(.hidden)
            }
            if Actions.self != EmptyView.self {
                ToolbarItemGroup(placement: .topBarTrailing) { actions() }
            }
        }
    }
}

extension View {
    /// Loads now and every 30 seconds while the screen is visible; pull to refresh too. A new
    /// `id` starts over. A page the app's own refresh does not reach also reloads on a push and
    /// when the app returns.
    func polling(
        id: some Hashable = 0,
        onPushAndReturn: Bool = false,
        _ load: @escaping @MainActor () async -> Void
    ) -> some View {
        modifier(Polling(id: AnyHashable(id), onPushAndReturn: onPushAndReturn, load: load))
    }
}

private struct Polling: ViewModifier {
    let id: AnyHashable
    let onPushAndReturn: Bool
    let load: @MainActor () async -> Void

    @Environment(\.scenePhase) private var scenePhase

    func body(content: Content) -> some View {
        content
            .refreshable { await load() }
            .task(id: id) {
                while !Task.isCancelled {
                    await load()
                    try? await Task.sleep(for: .seconds(30))
                }
            }
            .onReceive(NotificationCenter.default.publisher(for: .cowtailPushReceived)) { _ in
                if onPushAndReturn {
                    Task { await load() }
                }
            }
            .onChange(of: scenePhase) { _, phase in
                if onPushAndReturn, phase == .active {
                    Task { await load() }
                }
            }
    }
}
