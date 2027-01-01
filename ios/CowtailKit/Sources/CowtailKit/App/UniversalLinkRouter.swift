import Foundation

/// Inbox is every message. Activity is the work behind them: what needs the owner, what Hermes
/// has, and the cluster, Hermes and history pages.
enum AppTab: String, Hashable {
    case inbox
    case activity
    case settings
}

/// A screen pushed onto a tab's stack. An alert link opens the alert's item.
enum AppRoute: Hashable {
    case message(String)
    /// The messages one grouped push announced.
    case batch(String)
    case item(String)
    case alert(String)
    case incident(String)
    case roundup(RoundupRoute)
    case cluster
    case hermes
    case history

    /// The pages of Activity a launch or a link can name.
    init?(activityPage name: String) {
        switch name {
        case "cluster": self = .cluster
        case "hermes": self = .hermes
        case "history": self = .history
        default: return nil
        }
    }
}

struct RoundupRoute: Hashable {
    let from: String
    let to: String
}

@MainActor
final class UniversalLinkRouter: ObservableObject {
    static let shared = UniversalLinkRouter()

    @Published var selectedTab: AppTab = .inbox
    @Published var messageFilter = MailboxFilter()
    @Published var inboxPath: [AppRoute] = []
    @Published var activityPath: [AppRoute] = []
    @Published var roundupRoute: RoundupRoute

    private init() {
        self.roundupRoute = Self.makeDefaultRoundupRoute()
    }

    static func makeForTesting() -> UniversalLinkRouter {
        let router = UniversalLinkRouter()
        router.resetForUITesting()
        return router
    }

    static func isWebPage(_ url: URL) -> Bool {
        ["http", "https"].contains(url.scheme?.lowercased())
    }

    static func isOwnSite(_ url: URL) -> Bool {
        isWebPage(url) && url.host?.lowercased() == AppConfig.publicSiteHost
    }

    @discardableResult
    func handle(_ url: URL) -> Bool {
        guard Self.isOwnSite(url) else {
            return false
        }

        let parts = url.path
            .split(separator: "/")
            .map { String($0).removingPercentEncoding ?? String($0) }

        switch (parts.first, parts.count) {
        case (nil, _):
            openInbox()
        case ("messages", 3) where parts[1] == "batches":
            openBatch(parts[2])
        case ("messages", 2):
            openMessage(parts[1])
        case ("activity", 1), ("fixes", 1):
            openActivity()
        case ("settings", 1):
            selectedTab = .settings
        case ("roundup", 1):
            openRoundup(resolveRoundupRoute(from: url))
        case ("items", 2):
            openItem(parts[1])
        case ("incidents", 2):
            openActivity(.incident(parts[1]))
        case ("alerts", 2):
            openAlert(parts[1])
        case (let name?, 1):
            guard let page = AppRoute(activityPage: name) else { return false }
            openActivity(page)
        default:
            return false
        }

        return true
    }

    @discardableResult
    func handleNotification(userInfo: [AnyHashable: Any]) -> Bool {
        if let urlString = stringValue(
            for: ["url", "link", "deepLinkURL", "deepLinkUrl", "deep_link_url"],
            in: userInfo
        ), let url = resolvedURL(from: urlString) {
            return handle(url)
        }

        // The message the push delivered, which shows its item's actions when it has one.
        if let messageID = stringValue(for: ["mailboxMessageId"], in: userInfo) {
            openMessage(messageID)
            return true
        }

        if let itemID = stringValue(for: ["itemId"], in: userInfo) {
            openItem(itemID)
            return true
        }

        if let alertID = stringValue(for: ["alertId", "alertID", "alert_id"], in: userInfo) {
            openAlert(alertID)
            return true
        }

        // A summary of several messages opens exactly those; one without a batch opens them all.
        if stringValue(for: ["type"], in: userInfo) == "item_batch" {
            if let batchID = stringValue(for: ["batchId"], in: userInfo) {
                openBatch(batchID)
            } else {
                openInbox()
            }
            return true
        }

        return false
    }

    @discardableResult
    func handleNotification(urlString: String?, alertID: String?) -> Bool {
        if let urlString, let url = resolvedURL(from: urlString) {
            return handle(url)
        }

        if let alertID {
            openAlert(alertID)
            return true
        }

        return false
    }

    func handleShortcut(_ type: String, mailbox: MailboxStore) async -> Bool {
        let scope: MailboxFilter.Scope
        switch type {
        case "inbox.markAllRead": scope = .all
        case "inbox.unread": scope = .unread
        case "inbox.needsYou": scope = .needsYou
        default: return false
        }
        messageFilter = MailboxFilter(scope: scope)
        openInbox()
        if type == "inbox.markAllRead" {
            await mailbox.markInboxRead()
        }
        return true
    }

    func openInbox() {
        selectedTab = .inbox
        inboxPath.removeAll()
    }

    func openMessage(_ messageID: String) {
        selectedTab = .inbox
        inboxPath = [.message(messageID)]
    }

    func openBatch(_ batchID: String) {
        selectedTab = .inbox
        inboxPath = [.batch(batchID)]
    }

    /// Activity, on the page named or on its list.
    func openActivity(_ page: AppRoute? = nil) {
        selectedTab = .activity
        activityPath = page.map { [$0] } ?? []
    }

    func openAlert(_ alertID: String) {
        let trimmedAlertID = alertID.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedAlertID.isEmpty else {
            return
        }

        openActivity(.alert(trimmedAlertID))
    }

    func openItem(_ itemID: String) {
        openActivity(.item(itemID))
    }

    /// The roundup lives under History.
    func openRoundup(_ roundupRoute: RoundupRoute) {
        self.roundupRoute = roundupRoute
        selectedTab = .activity
        activityPath = [.history, .roundup(roundupRoute)]
    }

    /// A launch names a tab or a page of Activity.
    func applyUITestStartupSelection(startScreen: String?, deepLinkURL: URL?) {
        resetForUITesting()

        if let deepLinkURL, handle(deepLinkURL) {
            return
        }

        guard let startScreen else { return }
        if let tab = AppTab(rawValue: startScreen) {
            selectedTab = tab
        } else if let page = AppRoute(activityPage: startScreen) {
            openActivity(page)
        }
    }

    private func resetForUITesting() {
        messageFilter = MailboxFilter()
        selectedTab = .inbox
        inboxPath.removeAll()
        activityPath.removeAll()
        roundupRoute = Self.makeDefaultRoundupRoute()
    }

    private func stringValue(for keys: [String], in userInfo: [AnyHashable: Any]) -> String? {
        for key in keys {
            if let string = userInfo[key] as? String {
                let trimmed = string.trimmingCharacters(in: .whitespacesAndNewlines)
                if !trimmed.isEmpty {
                    return trimmed
                }
            }
        }

        return nil
    }

    private func resolvedURL(from string: String) -> URL? {
        AppConfig.resolvePublicURL(from: string)
    }

    private func resolveRoundupRoute(from url: URL) -> RoundupRoute {
        guard let components = URLComponents(url: url, resolvingAgainstBaseURL: false) else {
            return defaultRoundupRoute()
        }

        let defaultRoute = defaultRoundupRoute()
        let from = firstNonEmptyQueryValue(named: "from", in: components.queryItems)
        let to = firstNonEmptyQueryValue(named: "to", in: components.queryItems)

        return RoundupRoute(
            from: (from?.isEmpty == false ? from : nil) ?? to ?? defaultRoute.from,
            to: (to?.isEmpty == false ? to : nil) ?? from ?? defaultRoute.to
        )
    }

    private func defaultRoundupRoute() -> RoundupRoute {
        Self.makeDefaultRoundupRoute()
    }

    private static func makeDefaultRoundupRoute() -> RoundupRoute {
        let timeZone = TimeZone(identifier: AppConfig.roundupTimeZoneIdentifier) ?? .current
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone

        let now = Date()
        let todayStart = calendar.startOfDay(for: now)
        let roundupDate = calendar.date(byAdding: .day, value: -1, to: todayStart) ?? now

        let formatter = DateFormatter()
        formatter.calendar = calendar
        formatter.timeZone = timeZone
        formatter.dateFormat = "yyyy-MM-dd"
        let dateString = formatter.string(from: roundupDate)

        return RoundupRoute(from: dateString, to: dateString)
    }

    private func firstNonEmptyQueryValue(named name: String, in queryItems: [URLQueryItem]?) -> String? {
        for item in queryItems ?? [] where item.name == name {
            guard let value = item.value?.trimmingCharacters(in: .whitespacesAndNewlines),
                  !value.isEmpty else {
                continue
            }

            return value
        }

        return nil
    }
}
