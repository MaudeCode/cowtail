import SwiftUI

/// What is in motion behind the messages: what needs the owner, what Hermes has and what is
/// coming back, under the pages for the cluster, Hermes and history.
struct ActivityView: View {
    @Environment(CowtailStore.self) private var store
    @Environment(\.cowtailPalette) private var palette
    @State private var isStartingMaintenance = false

    var body: some View {
        CowtailScreen(title: "Activity", identifier: "screen.activity", isList: true) {
            EmptyView()
        } actions: {
            CowtailIconButton(title: "Start a maintenance window", systemImage: "wrench.adjustable", style: .borderless) {
                isStartingMaintenance = true
            }
            .accessibilityIdentifier("button.activity.maintenance")
        } content: {
            Section {
                page("Cluster", systemImage: "server.rack", route: .cluster) {
                    if let health = store.health {
                        CowtailStatusBadge(title: health.cephStatus, tint: clusterTint(health), showsDot: true)
                            .accessibilityLabel(health.cephStatus)
                            .accessibilityIdentifier("chip.activity.cluster")
                    }
                }
                page("Hermes", systemImage: "sparkles", route: .hermes) {
                    if let hermes = store.hermes {
                        let level = hermes.heartbeat?.level
                        CowtailStatusBadge(title: level?.rawValue ?? "not reporting", tint: level?.tint(palette), showsDot: true)
                            .accessibilityLabel(level?.rawValue ?? "not reporting")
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
                            .font(.cowtailSans(12, relativeTo: .footnote))
                            .foregroundStyle(palette.accent)
                            .accessibilityIdentifier("text.maintenance.error")
                    }
                }
            }

            // Nothing needs the owner: the all-clear takes Needs you's place.
            if store.inboxState == .fresh, inbox.needsYou.isEmpty {
                Section {
                    ContentUnavailableView("All clear", systemImage: "checkmark.circle", description: Text("Nothing needs you."))
                        .listRowBackground(Color.clear)
                        .accessibilityIdentifier("empty.activity.all-clear")
                }
            }
            section("Needs you", inbox.needsYou, count: inbox.counts.needsYou, style: .needsYou)
            section("Hermes is on it", inbox.withHermes, count: inbox.counts.withHermes, style: .withHermes)
            section("Upcoming", inbox.upcoming, count: inbox.counts.upcoming, style: .upcoming)
        }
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
            HStack(spacing: 10) {
                Image(systemName: systemImage)
                    .foregroundStyle(palette.mutedInk)
                    .frame(width: 22)
                    .accessibilityHidden(true)
                Text(title).font(.cowtailSans(15, weight: .medium, relativeTo: .subheadline))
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

    private func clusterTint(_ health: HealthSummary) -> Color {
        switch health.cephStatus {
        case "HEALTH_OK": palette.success
        case "HEALTH_WARN": palette.warning
        default: palette.accent
        }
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

/// Every tab's page and the pages pushed onto it: the navigation bar's title, large on a tab's
/// root and inline once pushed, the page's actions as its toolbar items, then a row of status
/// chips under the title and the sections, on the Cowtail canvas. A list page's content is
/// the sections of an inset-grouped `List`.
struct CowtailScreen<Header: View, Actions: View, Content: View>: View {
    let title: String
    let identifier: String
    var titleDisplayMode: NavigationBarItem.TitleDisplayMode = .large
    var isList = false
    var contentMaxWidth: CGFloat = .infinity
    @ViewBuilder let header: () -> Header
    @ViewBuilder let actions: () -> Actions
    @ViewBuilder let content: () -> Content

    init(
        title: String,
        identifier: String,
        titleDisplayMode: NavigationBarItem.TitleDisplayMode = .large,
        isList: Bool = false,
        contentMaxWidth: CGFloat = .infinity,
        @ViewBuilder header: @escaping () -> Header = { EmptyView() },
        @ViewBuilder actions: @escaping () -> Actions = { EmptyView() },
        @ViewBuilder content: @escaping () -> Content
    ) {
        self.title = title
        self.identifier = identifier
        self.titleDisplayMode = titleDisplayMode
        self.isList = isList
        self.contentMaxWidth = contentMaxWidth
        self.header = header
        self.actions = actions
        self.content = content
    }

    var body: some View {
        CowtailCanvas {
            if isList {
                List {
                    if Header.self != EmptyView.self {
                        HStack(spacing: 6) { header() }
                            .listRowBackground(Color.clear)
                            .listRowSeparator(.hidden)
                            .listRowInsets(EdgeInsets(top: 0, leading: 4, bottom: 0, trailing: 4))
                    }
                    content()
                }
                .listStyle(.insetGrouped)
                .scrollContentBackground(.hidden)
            } else {
                ScrollView {
                    VStack(alignment: .leading, spacing: 0) {
                        HStack(spacing: 6) { header() }
                        content()
                    }
                    .padding(.horizontal, CowtailDesignGuide.pageHorizontalPadding)
                    .padding(.bottom, 28)
                    .frame(maxWidth: contentMaxWidth)
                    .frame(maxWidth: .infinity)
                }
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(identifier)
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(titleDisplayMode)
        .toolbar {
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
