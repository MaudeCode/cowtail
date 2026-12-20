import SwiftUI

/// Sign-in while no session or Apple identity exists, the notification step after a sign-in, then the tabs.
struct RootView: View {
    @Environment(\.scenePhase) private var scenePhase
    // Observed so an Apple sign-in or sign-out redraws the root.
    @EnvironmentObject private var appleAccountManager: AppleAccountManager
    @EnvironmentObject private var appSessionManager: AppSessionManager
    @EnvironmentObject private var notificationManager: NotificationManager
    @Environment(CowtailStore.self) private var store
    @Environment(MailboxStore.self) private var mailbox
    @State private var asksForNotifications = false

    var body: some View {
        Group {
            if !appSessionManager.isSignedIn {
                SignInView()
            } else if asksForNotifications {
                NotificationStepView { asksForNotifications = false }
            } else {
                ContentView()
                    .background {
                        TextInputServicesWarmupView()
                            .frame(width: 0, height: 0)
                            .accessibilityHidden(true)
                            .allowsHitTesting(false)
                    }
            }
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active {
                AppRuntime.restoreCredentialsIfNeeded()
            }
        }
        .onChange(of: appSessionManager.isSignedIn) { _, isSignedIn in
            if !isSignedIn {
                store.discardInbox()
                mailbox.discard()
            }
            // Only a sign-in asks, and only while the system has not asked yet.
            asksForNotifications = isSignedIn && notificationManager.authorizationStatus == .notDetermined
        }
    }
}

struct ContentView: View {
    @Environment(\.horizontalSizeClass) private var sizeClass
    @Environment(\.cowtailPalette) private var palette
    @Environment(\.scenePhase) private var scenePhase
    @EnvironmentObject private var universalLinkRouter: UniversalLinkRouter
    @Environment(CowtailStore.self) private var store
    @Environment(MailboxStore.self) private var mailbox
    @State private var messageFilter = MailboxFilter()
    @State private var historyFilter = HistoryFilter()

    var body: some View {
        TabView(selection: $universalLinkRouter.selectedTab) {
            TabNavigation(
                path: $universalLinkRouter.inboxPath,
                placeholder: {
                    CowtailScreen(title: "Senders", subtitle: "Notifications in the last 7 days", identifier: "screen.senders") {
                        EmptyView()
                    } actions: {
                        ServiceSortMenu()
                    } content: {
                        ServicePreferenceRows(select: { sender in
                            messageFilter = MailboxFilter(senderSlug: sender)
                        })
                    }
                    .refreshable { await mailbox.loadSenders() }
                },
                destination: destination
            ) {
                MessagesView(filter: $messageFilter)
                    .onChange(of: messageFilter) { _, _ in
                        universalLinkRouter.inboxPath.removeAll()
                    }
            }
            .tag(AppTab.inbox)
            .tabItem { Label("Inbox", systemImage: "tray") }
            .badge(mailbox.unreadCount ?? 0)
            .accessibilityIdentifier("tab.inbox")

            TabNavigation(
                path: $universalLinkRouter.activityPath,
                placeholder: {
                    CowtailCanvas(isPage: true) {
                        ContentUnavailableView("Nothing selected", systemImage: "rectangle.split.2x1")
                    }
                },
                destination: destination
            ) {
                ActivityView()
            }
            .tag(AppTab.activity)
            .tabItem { Label("Activity", systemImage: "bolt") }
            .badge(store.inbox?.counts.needsYou ?? 0)
            .accessibilityIdentifier("tab.activity")

            NavigationStack {
                SettingsView()
            }
            .tag(AppTab.settings)
            .tabItem { Label("Settings", systemImage: "gearshape") }
            .accessibilityIdentifier("tab.settings")
        }
        .tabBarMinimizeBehavior(.onScrollDown)
        // Controls draw in ink: colour is kept for what it means.
        .tint(palette.ink)
        // A switch that is on is green, as the system's is: an ink one hides its knob.
        .toggleStyle(SwitchToggleStyle(tint: palette.success))
        .toolbarBackground(.hidden, for: .navigationBar)
        // Every owner action ends in a success or an error haptic, wherever it started.
        .sensoryFeedback(trigger: store.actionFeedback) { _, feedback in
            feedback.map { $0.succeeded ? .success : .error }
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active {
                refresh()
            }
        }
        .onChange(of: store.actionFeedback) { _, feedback in
            if feedback?.succeeded == true {
                Task { await mailbox.load(messageFilter) }
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: .cowtailPushReceived)) { _ in
            refresh()
        }
    }

    /// Both lists reload when the app returns and when a push lands, whichever tab is showing.
    private func refresh() {
        Task { await store.refresh() }
        Task { await mailbox.load(messageFilter) }
    }

    @ViewBuilder
    private func destination(_ route: AppRoute) -> some View {
        switch route {
        case .message(let id):
            MessageDetailView(id: id, showSenders: sizeClass == .regular ? { universalLinkRouter.openInbox() } : nil)
        case .batch(let id):
            MessageBatchView(id: id)
        case .item, .alert:
            ItemDestinationView(route: route)
        case .incident(let id):
            IncidentDestinationView(id: id)
        case .roundup(let roundupRoute):
            RoundupView(roundupRoute: roundupRoute)
        case .cluster:
            ClusterView()
        case .hermes:
            HermesView()
        case .history:
            HistoryView(filter: $historyFilter)
        }
    }
}

/// Keep one split view alive so the system can collapse it without rebuilding the
/// list, its filters, or any state owned by the presented detail. The list never hides: with
/// nothing open, a hidden list left the whole screen saying only that nothing was selected.
private struct TabNavigation<Root: View, Destination: View, Placeholder: View>: View {
    @Environment(\.horizontalSizeClass) private var sizeClass
    @Environment(\.cowtailMotion) private var motion
    @State private var visibility = NavigationSplitViewVisibility.all
    @State private var compactColumn = NavigationSplitViewColumn.sidebar
    // An already visible detail has no pushed navigation entry when the Duo folds.
    @State private var foldedSelection: AppRoute?
    @Binding var path: [AppRoute]
    /// What the second column says on a wide layout while nothing is open.
    @ViewBuilder let placeholder: () -> Placeholder
    @ViewBuilder let destination: (AppRoute) -> Destination
    @ViewBuilder let root: () -> Root

    var body: some View {
        NavigationSplitView(columnVisibility: $visibility, preferredCompactColumn: $compactColumn) {
            sidebar
                .navigationSplitViewColumnWidth(min: 300, ideal: 356, max: 420)
                .toolbar(removing: .sidebarToggle)
        } detail: {
            NavigationStack(path: detailPath) {
                Group {
                    if let selection = path.first {
                        destination(selection)
                            .id(selection)
                            .toolbar {
                                if sizeClass == .compact, foldedSelection == selection {
                                    ToolbarItem(placement: .topBarLeading) {
                                        CowtailIconButton(title: "Back to list", systemImage: "chevron.backward", style: .borderless) {
                                            path.removeAll()
                                        }
                                        .accessibilityIdentifier("button.column.back")
                                    }
                                }
                            }
                    } else {
                        placeholder()
                    }
                }
                .navigationDestination(for: AppRoute.self, destination: destination)
            }
        }
        .navigationSplitViewStyle(.balanced)
        .onChange(of: path.first, initial: true) { _, selection in
            if foldedSelection != selection {
                foldedSelection = nil
            }
            let column: NavigationSplitViewColumn = selection == nil ? .sidebar : .detail
            if compactColumn != column {
                withAnimation(motion) { compactColumn = column }
            }
        }
        .onChange(of: visibility) { _, shown in
            if shown != .all {
                visibility = .all
            }
        }
        .onChange(of: compactColumn) { _, column in
            if sizeClass == .compact, column == .sidebar {
                path.removeAll()
            }
        }
        .onChange(of: sizeClass) { previous, size in
            foldedSelection = previous == .regular && size == .compact ? path.first : nil
            if size == .regular {
                visibility = .all
            } else if !path.isEmpty {
                compactColumn = .detail
            }
        }
    }

    private var detailPath: Binding<[AppRoute]> {
        Binding(
            get: { Array(path.dropFirst()) },
            set: { routes in
                if let selection = path.first {
                    path = [selection] + routes
                }
            }
        )
    }

    @ViewBuilder
    private var sidebar: some View {
        if case .incident(let id)? = path.dropLast().last {
            IncidentDestinationView(id: id)
                .environment(\.splitRouteSelection, Binding(
                    get: { path.last },
                    set: {
                        if let route = $0 {
                            path = Array(path.dropLast()) + [route]
                        }
                    }
                ))
        } else {
            root()
                .environment(\.splitRouteSelection, Binding(
                    get: { path.first },
                    set: { path = $0.map { [$0] } ?? [] }
                ))
        }
    }
}

extension EnvironmentValues {
    @Entry var splitRouteSelection: Binding<AppRoute?>?
}

/// Keeps the row's existing label and actions while selecting a column on wide layouts.
struct CowtailRouteLink<Label: View>: View {
    @Environment(\.cowtailMotion) private var motion
    @Environment(\.splitRouteSelection) private var selection
    @Environment(\.cowtailPalette) private var palette
    let value: AppRoute
    @ViewBuilder let label: () -> Label

    var body: some View {
        if let selection {
            let isSelected = selection.wrappedValue == value
            Button { selection.wrappedValue = value } label: {
                label()
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .listRowBackground(
                RoundedRectangle(cornerRadius: 14, style: .continuous)
                    .fill(palette.info.opacity(isSelected ? 0.14 : 0))
                    .padding(.horizontal, 6)
                    .padding(.vertical, 2)
                    .animation(motion, value: isSelected)
            )
            .accessibilityAddTraits(isSelected ? .isSelected : [])
        } else {
            NavigationLink(value: value, label: label)
        }
    }
}
