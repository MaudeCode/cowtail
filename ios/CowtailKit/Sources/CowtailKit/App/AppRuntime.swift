import SwiftUI

@MainActor
final class AppRuntime {
    let appleAccountManager: AppleAccountManager
    let appSessionManager: AppSessionManager
    let cowtailStore: CowtailStore
    let mailboxStore: MailboxStore
    let oidcSignIn: OIDCSignIn
    let notificationManager: NotificationManager
    let themeSettings: ThemeSettings
    let universalLinkRouter: UniversalLinkRouter
    let roundupDataClient: any RoundupDataClient

    private static let currentRuntime = AppRuntime.make(configuration: .current())

    init(
        appleAccountManager: AppleAccountManager,
        appSessionManager: AppSessionManager,
        cowtailStore: CowtailStore,
        mailboxStore: MailboxStore,
        oidcSignIn: OIDCSignIn,
        notificationManager: NotificationManager,
        themeSettings: ThemeSettings,
        universalLinkRouter: UniversalLinkRouter,
        roundupDataClient: any RoundupDataClient
    ) {
        self.appleAccountManager = appleAccountManager
        self.appSessionManager = appSessionManager
        self.cowtailStore = cowtailStore
        self.mailboxStore = mailboxStore
        self.oidcSignIn = oidcSignIn
        self.notificationManager = notificationManager
        self.themeSettings = themeSettings
        self.universalLinkRouter = universalLinkRouter
        self.roundupDataClient = roundupDataClient
    }

    static func restoreCredentialsIfNeeded() {
        if AppleAccountManager.shared.needsKeychainRestore {
            AppleAccountManager.shared.configure()
        }
        if AppSessionManager.shared.needsKeychainRestore {
            AppSessionManager.shared.configure()
        }
    }

    static func current() -> AppRuntime {
        currentRuntime
    }

    static func make(configuration: AppLaunchConfiguration) -> AppRuntime {
        let appleAccountManager = AppleAccountManager.shared
        let appSessionManager = AppSessionManager.shared
        let notificationManager = NotificationManager.shared
        let universalLinkRouter = UniversalLinkRouter.shared
        let themeSettings = ThemeSettings()

        switch configuration.mode {
        case .normal:
            let api = CowtailAPI()
            appSessionManager.api = api
            appleAccountManager.configure()
            appSessionManager.configure()
            notificationManager.configure()
            return AppRuntime(
                appleAccountManager: appleAccountManager,
                appSessionManager: appSessionManager,
                cowtailStore: CowtailStore(
                    api: api,
                    inboxCacheURL: URL.cachesDirectory.appending(path: "cowtail-inbox.json")
                ),
                mailboxStore: MailboxStore(api: api),
                oidcSignIn: OIDCSignIn(api: api),
                notificationManager: notificationManager,
                themeSettings: themeSettings,
                universalLinkRouter: universalLinkRouter,
                roundupDataClient: api
            )

        case .uiTesting(let scenarioName):
            if configuration.resetPersistentState {
                appleAccountManager.resetForUITesting()
                appSessionManager.resetForUITesting()
                notificationManager.resetForUITesting()
            }

            let scenario = UITestScenario(named: scenarioName)
            let seededAPI = SeededCowtailAPI(seed: scenario.seed.server)
            appSessionManager.api = seededAPI

            appleAccountManager.seedForUITesting(
                signInState: scenario.seed.apple.signInState,
                userID: scenario.seed.apple.userID,
                identityToken: scenario.seed.apple.identityToken,
                displayName: scenario.seed.apple.displayName,
                email: scenario.seed.apple.email,
                lastError: scenario.seed.apple.lastError
            )
            appSessionManager.seedForUITesting(
                sessionState: scenario.seed.session.sessionState,
                token: scenario.seed.session.token,
                userID: scenario.seed.session.userID,
                expiresAt: scenario.seed.session.expiresAt,
                lastError: scenario.seed.session.lastError,
                provider: scenario.seed.session.provider
            )
            notificationManager.seedForUITesting(
                authorizationStatus: scenario.seed.notification.authorizationStatus,
                registrationState: scenario.seed.notification.registrationState,
                serverRegistrationState: scenario.seed.notification.serverRegistrationState,
                deviceToken: scenario.seed.notification.deviceToken,
                registrationError: scenario.seed.notification.registrationError,
                serverRegistrationMessage: scenario.seed.notification.serverRegistrationMessage,
                preferences: scenario.seed.notification.preferences,
                dailyRoundupPreferenceRequiresSignIn: scenario.seed.notification.dailyRoundupPreferenceRequiresSignIn,
                dailyRoundupPreferenceError: scenario.seed.notification.dailyRoundupPreferenceError
            )
            universalLinkRouter.applyUITestStartupSelection(
                startScreen: configuration.startScreen,
                deepLinkURL: configuration.deepLinkURL
            )
            let inboxCacheURL = makeUITestInboxCache(for: scenario)
            defer {
                if let inboxCacheURL {
                    try? FileManager.default.removeItem(at: inboxCacheURL)
                }
            }
            return AppRuntime(
                appleAccountManager: appleAccountManager,
                appSessionManager: appSessionManager,
                cowtailStore: CowtailStore(
                    api: seededAPI,
                    inboxCacheURL: inboxCacheURL,
                    authenticator: SeededApprovalAuthenticator()
                ),
                mailboxStore: MailboxStore(api: seededAPI),
                oidcSignIn: OIDCSignIn(api: seededAPI, presenter: SeededWebAuthenticationPresenter()),
                notificationManager: notificationManager,
                themeSettings: themeSettings,
                universalLinkRouter: universalLinkRouter,
                roundupDataClient: seededAPI
            )
        }
    }

    private static func makeUITestInboxCache(for scenario: UITestScenario) -> URL? {
        guard scenario.name == .inboxCachedOffline,
              let item = scenario.seed.server.items.first(where: { $0.id == "approval-ingress" }) else { return nil }
        let url = URL.temporaryDirectory.appending(path: "cowtail-inbox-\(UUID()).json")
        do {
            let snapshot = InboxSnapshot(
                inbox: ItemInbox(needsYou: [item], withHermes: []),
                receivedAt: Date(timeIntervalSince1970: 1_800_000_000)
            )
            try JSONEncoder().encode(snapshot).write(to: url, options: .atomic)
            return url
        } catch {
            return nil
        }
    }
}

private struct RoundupDataClientKey: EnvironmentKey {
    static let defaultValue: any RoundupDataClient = CowtailAPI()
}

extension EnvironmentValues {
    var roundupDataClient: any RoundupDataClient {
        get { self[RoundupDataClientKey.self] }
        set { self[RoundupDataClientKey.self] = newValue }
    }
}
