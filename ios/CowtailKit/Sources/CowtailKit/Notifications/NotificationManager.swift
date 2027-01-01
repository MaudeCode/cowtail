import Foundation
import OSLog
import SwiftUI
#if canImport(UIKit)
    import UIKit
#endif
import UserNotifications

@MainActor
final class NotificationManager: NSObject, ObservableObject {
    static let shared = NotificationManager()
    private let api: CowtailAPI
    private let appSessionManager = AppSessionManager.shared
    private let logger = Logger(
        subsystem: Bundle.main.bundleIdentifier ?? "Cowtail",
        category: "notifications"
    )
    private let keychain = KeychainStore(service: Bundle.main.bundleIdentifier ?? "Cowtail")
    private let defaults = UserDefaults.cowtail

    private struct NotificationOpenPayload: Sendable {
        let title: String
        let userInfo: [String: String]
    }

    enum RegistrationState: String {
        case idle
        case requestingPermission
        case registering
        case registered
        case failed

        var label: String {
            switch self {
            case .idle:
                return "Idle"
            case .requestingPermission:
                return "Requesting permission"
            case .registering:
                return "Registering with APNs"
            case .registered:
                return "Registered"
            case .failed:
                return "Registration failed"
            }
        }
    }

    enum ServerRegistrationState: String {
        case idle
        case waitingForIdentity
        case syncing
        case registered
        case failed

        var label: String {
            switch self {
            case .idle:
                return "Idle"
            case .waitingForIdentity:
                return "Waiting for sign in"
            case .syncing:
                return "Syncing with Cowtail"
            case .registered:
                return "Registered with Cowtail"
            case .failed:
                return "Cowtail registration failed"
            }
        }
    }

    @Published private(set) var criticalSetting: UNNotificationSetting = .notSupported
    @Published private(set) var criticalError: String?
    @Published private(set) var authorizationStatus: UNAuthorizationStatus = .notDetermined
    @Published private(set) var registrationState: RegistrationState = .idle
    @Published private(set) var serverRegistrationState: ServerRegistrationState = .idle
    @Published private(set) var deviceToken: String?
    @Published private(set) var registrationError: String?
    @Published private(set) var serverRegistrationMessage: String?
    @Published private(set) var lastNotificationResponse: String?
    @Published private(set) var preferences = AppNotificationPreferences()
    /// The settings before a change whose outcome the server has not confirmed yet.
    private var unconfirmedPreviousPreferences: AppNotificationPreferences?
    @Published private(set) var isLoadingDailyRoundupPreference = false
    @Published private(set) var isSavingDailyRoundupPreference = false
    @Published private(set) var dailyRoundupPreferenceError: String?
    @Published private(set) var dailyRoundupPreferenceRequiresSignIn = false
    /// Earlier versions kept the APNs token and the last server registration in the keychain,
    /// which outlives a reinstall, and trusted them over APNs and the server.
    private let legacyRegistrationKeys = ["notifications.deviceToken", "notifications.syncedRegistration"]
    private let requireAuthForApprovalsKey = "notifications.requireAuthForApprovals"
    private var isUITesting = false
    private let readAuthorizationStatus: @MainActor () async -> UNAuthorizationStatus
    private let registerWithAPNs: @MainActor () -> Void
    private let openURL: @MainActor (URL) async -> Bool
    private let notificationCenter: any DeliveredNotificationCenter

    /// Unit tests make their own manager against a recording server, with the system's
    /// notification center, notification permission, APNs registration and URL opener faked.
    init(
        api: CowtailAPI = CowtailAPI(),
        notificationCenter: any DeliveredNotificationCenter = SystemNotificationCenter(),
        deviceToken: String? = nil,
        authorizationStatus: @escaping @MainActor () async -> UNAuthorizationStatus = {
            await UNUserNotificationCenter.current().notificationSettings().authorizationStatus
        },
        registerWithAPNs: @escaping @MainActor () -> Void = {
            #if canImport(UIKit)
                UIApplication.shared.registerForRemoteNotifications()
            #endif
        },
        openURL: @escaping @MainActor (URL) async -> Bool = { url in
            #if canImport(UIKit)
                await UIApplication.shared.open(url)
            #else
                false
            #endif
        }
    ) {
        self.api = api
        self.notificationCenter = notificationCenter
        self.deviceToken = deviceToken
        self.readAuthorizationStatus = authorizationStatus
        self.registerWithAPNs = registerWithAPNs
        self.openURL = openURL
        super.init()
    }

    /// The name the owner sees for this device in the server's device list.
    private static var deviceName: String {
        #if canImport(UIKit)
            UIDevice.current.name
        #else
            ProcessInfo.processInfo.hostName
        #endif
    }

    func configure() {
        isUITesting = false
        UNUserNotificationCenter.current().delegate = self
        // The last setting the server sent holds until it answers again.
        preferences.requireAuthForApprovals = defaults.bool(forKey: requireAuthForApprovalsKey)
        UNUserNotificationCenter.current().setNotificationCategories(ItemNotifications.categories())

        Task {
            await registerAtLaunch()
            await loadDailyRoundupPreference()
        }
    }

    /// Asks APNs for this run's token and registers it with Cowtail, as every launch does.
    func registerAtLaunch() async {
        clearPersistedNotificationState()
        await refreshAuthorizationStatus()
        resumeNotificationSetupIfNeeded()
        await syncDeviceRegistration()
    }

    var dailyRoundupEnabled: Bool {
        preferences.dailyRoundupEnabled
    }

    /// While a change to the setting is unconfirmed, either value that asks for Face ID wins.
    var requiresApprovalAuthentication: Bool {
        preferences.requireAuthForApprovals
            || unconfirmedPreviousPreferences?.requireAuthForApprovals == true
    }

    private func applyServerPreferences(_ preferences: AppNotificationPreferences) {
        self.preferences = preferences
        unconfirmedPreviousPreferences = nil
        dailyRoundupPreferenceRequiresSignIn = false
        rememberApprovalAuthentication()
    }

    /// Remembers the in-app approval rule, unconfirmed changes included, for the next launch.
    private func rememberApprovalAuthentication() {
        defaults.set(requiresApprovalAuthentication, forKey: requireAuthForApprovalsKey)
    }

    /// Sends a notification button's answer to the item actions endpoint. Every failure posts a
    /// notification saying so, since the owner never sees the app answer.
    func answer(
        _ action: ItemNotifications.Action,
        request: ItemActionRequest,
        authenticated: Bool?,
        itemID: String,
        itemTitle: String,
        threadIdentifier: String
    ) async {
        var failure: (any Error)?
        if let sessionToken = await appSessionManager.refreshSessionIfPossible() {
            do {
                _ = try await api.performItemAction(
                    itemID: itemID,
                    request: request,
                    authenticated: authenticated,
                    sessionToken: sessionToken
                )
                return
            } catch {
                failure = error
            }
        }

        let notice = ItemNotifications.failure(
            of: action,
            itemID: itemID,
            itemTitle: itemTitle,
            threadIdentifier: threadIdentifier,
            error: failure
        )
        let diagnostic = failure?.localizedDescription ?? notice.body
        logger.error("notification answer failed: \(diagnostic, privacy: .public)")
        lastNotificationResponse = diagnostic
        await notificationCenter.post(notice)
    }

    /// Clearing a notification, or opening its sender's page, reads exactly what it announced.
    /// Only the notification's own buttons report a failure. It never answers a sender that
    /// waits for a response, or routes the app. A direct sender can supply custom fields, so
    /// its server-assigned mailbox id always takes precedence over any batch metadata.
    private func readNotification(_ info: [String: String], action: String, thread: String) async {
        let mute = action == ItemNotifications.muteHour
        let explicit = [ItemNotifications.read, ItemNotifications.muteHour].contains(action)
        do {
            guard let token = await appSessionManager.refreshSessionIfPossible() else {
                throw CowtailAPIError.refused(MailboxStore.signInMessage)
            }
            if let id = info["mailboxMessageId"] {
                let reply = try await api.setMessageRead(id: id, read: true, muteSenderForHour: mute, sessionToken: token)
                await DeliveredNotifications.show(unreadCount: reply.unreadCount, readMessageIDs: [id], in: notificationCenter)
                if mute {
                    NotificationCenter.default.post(name: .cowtailSenderMuted, object: nil)
                }
            } else if !mute, info["type"] == "item_batch", let id = info["batchId"] {
                let badge = try await api.markBatchRead(id: id, sessionToken: token)
                await notificationCenter.setBadgeCount(badge)
            } else {
                return
            }
            NotificationCenter.default.post(name: .cowtailPushReceived, object: nil)
        } catch {
            logger.error("Notification read action failed: \(error.localizedDescription, privacy: .private)")
            guard explicit else { return }
            NotificationCenter.default.post(name: .cowtailPushReceived, object: nil)
            await notificationCenter.post(LocalNotification(
                title: mute ? "Couldn’t confirm the mute" : "Couldn’t mark as read",
                body: "Open Cowtail to check the message.",
                threadIdentifier: thread,
                userInfo: info.filter { ["mailboxMessageId", "type", "batchId"].contains($0.key) }
            ))
        }
    }

    func refreshAuthorizationStatus() async {
        guard !isUITesting else {
            return
        }

        authorizationStatus = await readAuthorizationStatus()
        #if os(iOS)
            await refreshCriticalSetting()
        #endif
    }

    func refreshCriticalSetting() async {
        criticalSetting = await UNUserNotificationCenter.current().notificationSettings().criticalAlertSetting
    }

    func requestCriticalAlerts() async {
        criticalError = nil
        do {
            _ = try await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .badge, .sound, .criticalAlert])
            await refreshCriticalSetting()
            await refreshAuthorizationStatus()
            resumeNotificationSetupIfNeeded()
            await syncDeviceRegistration()
        } catch {
            criticalError = error.userMessage
        }
    }

    func requestAuthorization() {
        registrationState = .requestingPermission
        registrationError = nil

        Task {
            do {
                let granted = try await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .badge, .sound, .criticalAlert])
                await refreshAuthorizationStatus()

                if granted {
                    registerForRemoteNotifications()
                } else {
                    registrationState = .idle
                }
            } catch {
                registrationState = .failed
                registrationError = error.userMessage
            }
        }
    }

    func resumeNotificationSetupIfNeeded() {
        guard !isUITesting else {
            return
        }

        guard canRegisterWithAPNs else { return }
        guard deviceToken == nil else { return }
        guard registrationState != .registering else { return }
        registerForRemoteNotifications()
    }

    func registerForRemoteNotifications() {
        registrationState = .registering
        registrationError = nil
        registerWithAPNs()
    }

    func scheduleLocalTestNotification(critical: Bool = false) {
        guard !critical || criticalSetting == .enabled else { return }
        let content = UNMutableNotificationContent()
        content.title = critical ? "Cowtail critical test" : "Cowtail test"
        content.body = "Local notification"
        content.sound = critical ? .defaultCriticalSound(withAudioVolume: 1) : .default
        content.interruptionLevel = critical ? .critical : .active

        let request = UNNotificationRequest(
            identifier: UUID().uuidString,
            content: content,
            trigger: UNTimeIntervalNotificationTrigger(timeInterval: 3, repeats: false)
        )

        Task {
            do {
                try await UNUserNotificationCenter.current().add(request)
                lastNotificationResponse = "Test scheduled · 3s"
            } catch {
                registrationError = error.userMessage
            }
        }
    }

    func didRegister(deviceToken data: Data) async {
        deviceToken = data.map { String(format: "%02x", $0) }.joined()
        registrationState = .registered
        registrationError = nil
        await syncDeviceRegistration()
    }

    func didFailToRegister(error: Error) {
        registrationState = .failed
        registrationError = error.userMessage
    }

    func resetForUITesting() {
        isUITesting = true
        clearPersistedNotificationState()
        applyUITestState(
            authorizationStatus: .notDetermined,
            registrationState: .idle,
            serverRegistrationState: .idle,
            deviceToken: nil,
            registrationError: nil,
            serverRegistrationMessage: nil,
            preferences: AppNotificationPreferences(),
            dailyRoundupPreferenceRequiresSignIn: false,
            dailyRoundupPreferenceError: nil
        )
    }

    func seedForUITesting(
        authorizationStatus: UNAuthorizationStatus,
        registrationState: RegistrationState,
        serverRegistrationState: ServerRegistrationState,
        deviceToken: String?,
        registrationError: String?,
        serverRegistrationMessage: String?,
        preferences: AppNotificationPreferences,
        dailyRoundupPreferenceRequiresSignIn: Bool,
        dailyRoundupPreferenceError: String?
    ) {
        isUITesting = true
        applyUITestState(
            authorizationStatus: authorizationStatus,
            registrationState: registrationState,
            serverRegistrationState: serverRegistrationState,
            deviceToken: deviceToken,
            registrationError: registrationError,
            serverRegistrationMessage: serverRegistrationMessage,
            preferences: preferences,
            dailyRoundupPreferenceRequiresSignIn: dailyRoundupPreferenceRequiresSignIn,
            dailyRoundupPreferenceError: dailyRoundupPreferenceError
        )
    }

    /// Opens what the push announced. Its page reads the message, and the server decides what
    /// that clears.
    private func didOpenNotification(_ payload: NotificationOpenPayload) {
        lastNotificationResponse = payload.title
        _ = UniversalLinkRouter.shared.handleNotification(userInfo: payload.userInfo)
    }

    /// Opens the page the push's sender marked, over the message already routed to. Cowtail may
    /// leave the screen before the message's page can read it, so the tap reads it too.
    private func openMarkedPage(_ info: [String: String], action: String, thread: String) async {
        guard let url = info["openUrl"].flatMap(URL.init(string:)),
              ["http", "https"].contains(url.scheme?.lowercased())
        else {
            return
        }
        async let read: Void = readNotification(info, action: action, thread: thread)
        // iOS opens an app's own universal links in Safari.
        if UniversalLinkRouter.isOwnSite(url) {
            UniversalLinkRouter.shared.handle(url)
        } else if await !openURL(url) {
            logger.error("The system could not open a notification's page")
        }
        await read
    }

    var authorizationLabel: String {
        switch authorizationStatus {
        case .notDetermined:
            return "Not determined"
        case .denied:
            return "Denied"
        case .authorized:
            return "Authorized"
        case .provisional:
            return "Provisional"
        case .ephemeral:
            return "Ephemeral"
        @unknown default:
            return "Unknown"
        }
    }

    var canRegisterWithAPNs: Bool {
        switch authorizationStatus {
        case .authorized, .provisional, .ephemeral:
            return true
        default:
            return false
        }
    }

    var isReadyForRemotePush: Bool {
        canRegisterWithAPNs
            && registrationState == .registered
            && serverRegistrationState == .registered
    }

    var friendlyStatusMessage: String {
        if isReadyForRemotePush {
            return "Cowtail can send alert notifications to this device."
        }

        if !appSessionManager.isSignedIn {
            return "Sign in once so Cowtail has a stable identifier for this device."
        }

        switch authorizationStatus {
        case .notDetermined:
            return "Allow alerts, badges, and sounds so the app can notify you when new issues land."
        case .denied:
            return "Open Settings and re-enable notifications for Cowtail."
        case .authorized, .provisional, .ephemeral:
            break
        @unknown default:
            return "Notification permissions are in an unknown state."
        }

        switch registrationState {
        case .idle, .requestingPermission:
            return "The app will finish registering with Apple Push Notification service automatically."
        case .registering:
            return "Waiting for Apple Push Notification service to return a device token."
        case .registered:
            break
        case .failed:
            return registrationError ?? "Apple Push Notification service registration failed."
        }

        switch serverRegistrationState {
        case .idle, .syncing:
            return "Syncing your device token to Cowtail."
        case .waitingForIdentity:
            return Self.signInAgainMessage
        case .registered:
            return "Cowtail can send alert notifications to this device."
        case .failed:
            return serverRegistrationMessage ?? "Cowtail could not save this device registration."
        }
    }

    func completeSetup() {
        if authorizationStatus == .notDetermined {
            requestAuthorization()
            return
        }

        if canRegisterWithAPNs {
            resumeNotificationSetupIfNeeded()

            Task {
                await syncDeviceRegistration()
            }
        }
    }

    func syncDeviceRegistration() async {
        guard !isUITesting else {
            return
        }

        guard let deviceToken else {
            serverRegistrationState = .idle
            serverRegistrationMessage = nil
            return
        }

        guard appSessionManager.isSignedIn else {
            serverRegistrationState = .waitingForIdentity
            serverRegistrationMessage = "Sign in to attach this device token to a Cowtail identity."
            return
        }

        guard let credential = await pushCredential() else {
            serverRegistrationState = .waitingForIdentity
            serverRegistrationMessage = Self.signInAgainMessage
            return
        }

        // Every sync registers: the server upserts, and may have deleted or disabled the device.
        serverRegistrationState = .syncing
        serverRegistrationMessage = nil

        do {
            let response = try await api.registerPushDevice(
                credential: credential,
                deviceToken: deviceToken,
                environment: pushEnvironment,
                deviceName: Self.deviceName,
                criticalAlerts: criticalSetting == .enabled
            )

            serverRegistrationState = .registered
            serverRegistrationMessage = response.created
                ? "Created Cowtail device registration."
                : "Updated existing Cowtail device registration."
        } catch {
            serverRegistrationState = .failed
            serverRegistrationMessage = userFacingServerError(for: error)
        }
    }

    func unregisterCurrentDevice() async {
        guard let deviceToken else {
            serverRegistrationState = .idle
            serverRegistrationMessage = "No APNs device token is available yet."
            return
        }

        guard let credential = await pushCredential() else {
            serverRegistrationState = .waitingForIdentity
            serverRegistrationMessage = Self.signInAgainMessage
            return
        }

        if isUITesting {
            serverRegistrationState = .idle
            serverRegistrationMessage = "Disabled the Cowtail device registration."
            return
        }

        serverRegistrationState = .syncing
        serverRegistrationMessage = nil

        do {
            let response = try await api.unregisterPushDevice(
                credential: credential,
                deviceToken: deviceToken
            )
            serverRegistrationState = .idle
            serverRegistrationMessage = response.updated
                ? "Disabled the Cowtail device registration."
                : "No Cowtail device registration existed for this token."
        } catch {
            serverRegistrationState = .failed
            serverRegistrationMessage = error.userMessage
        }
    }

    private static let signInAgainMessage = "Sign in again so Cowtail can verify this device."

    /// The app session, made from the Apple identity when there is none yet; the Apple
    /// identity token itself when no session can be had.
    private func pushCredential() async -> PushCredential? {
        if let sessionToken = await appSessionManager.refreshSessionIfPossible() {
            return .session(sessionToken)
        }
        if appSessionManager.isAppleSession, let identityToken = AppleAccountManager.shared.identityToken, !identityToken.isEmpty {
            return .appleIdentity(identityToken)
        }
        return nil
    }

    func appleIdentityDidChange() {
        if !appSessionManager.isSignedIn {
            preferences = AppNotificationPreferences()
            dailyRoundupPreferenceRequiresSignIn = true
            dailyRoundupPreferenceError = nil
        }
        Task {
            await syncDeviceRegistration()
        }
    }

    func loadDailyRoundupPreference() async {
        guard !isUITesting else {
            return
        }

        // Preferences belong to the session, whichever provider signed in.
        guard appSessionManager.isSignedIn else {
            preferences = AppNotificationPreferences()
            dailyRoundupPreferenceRequiresSignIn = true
            dailyRoundupPreferenceError = nil
            logger.debug("loadDailyRoundupPreference signed out")
            return
        }

        isLoadingDailyRoundupPreference = true
        dailyRoundupPreferenceError = nil
        defer {
            isLoadingDailyRoundupPreference = false
        }

        guard let sessionToken = await appSessionManager.refreshSessionIfPossible() else {
            dailyRoundupPreferenceRequiresSignIn = appSessionManager.sessionState != .refreshing
            print("[roundup-debug] NotificationManager.loadDailyRoundupPreference no session state=\(appSessionManager.sessionState)")
            logger.debug("loadDailyRoundupPreference no session state=\(String(describing: self.appSessionManager.sessionState), privacy: .public)")
            return
        }

        do {
            let preferences = try await api.fetchNotificationPreferences(sessionToken: sessionToken)
            applyServerPreferences(preferences)
            print("[roundup-debug] NotificationManager.loadDailyRoundupPreference success enabled=\(preferences.dailyRoundupEnabled)")
            logger.debug("loadDailyRoundupPreference success enabled=\(preferences.dailyRoundupEnabled, privacy: .public)")
        } catch {
            logger.error("loadDailyRoundupPreference failed")
            handleDailyRoundupPreferenceError(error, restoring: preferences)
        }
    }

    func updateDailyRoundupEnabled(_ enabled: Bool) async {
        var change = NotificationPreferencesChange()
        change.request.dailyRoundupEnabled = enabled
        await updatePreferences(change) { $0.dailyRoundupEnabled = enabled }
    }

    /// Quiet hours run in the device's time zone; nil turns them off.
    func updateQuietHours(_ hours: QuietHours?) async {
        var change = NotificationPreferencesChange()
        if let hours {
            change.request.quietHours = .init(start: hours.start, end: hours.end, timeZone: hours.timeZone)
        } else {
            change.quietHoursOff = true
        }
        await updatePreferences(change) { $0.quietHours = hours }
    }

    func updateRequireAuthForApprovals(_ required: Bool) async {
        var change = NotificationPreferencesChange()
        change.request.requireAuthForApprovals = required
        await updatePreferences(change) { $0.requireAuthForApprovals = required }
    }

    func updateUrgencyOverrides(_ overrides: [String: ItemUrgency]) async {
        var change = NotificationPreferencesChange()
        change.request.urgencyOverrides = .init(
            additionalProperties: overrides.compactMapValues { .init(rawValue: $0 == .critical ? "now" : $0.rawValue) }
        )
        change.request.criticalOverrides = overrides.filter { $0.value == .critical }.keys.sorted()
        await updatePreferences(change) { preferences in
            // Shown at once: kept keys hold their place and a new one goes last until the server
            // orders it.
            let kept = preferences.urgencyOverrideOrder.filter { overrides[$0] != nil }
            preferences.urgencyOverrides = overrides
            preferences.urgencyOverrideOrder = kept + overrides.keys.filter { !kept.contains($0) }.sorted()
        }
    }

    /// Shows the change at once and rolls it back if the server refuses it.
    private func updatePreferences(
        _ change: NotificationPreferencesChange,
        optimistically apply: (inout AppNotificationPreferences) -> Void
    ) async {
        let previous = preferences
        apply(&preferences)
        // Until the server answers, either value that asks for Face ID wins. An earlier
        // unconfirmed write stays unconfirmed until a read from the server settles it.
        let earlierUnconfirmed = unconfirmedPreviousPreferences
        unconfirmedPreviousPreferences = earlierUnconfirmed ?? previous
        rememberApprovalAuthentication()
        isSavingDailyRoundupPreference = true
        dailyRoundupPreferenceError = nil
        defer {
            isSavingDailyRoundupPreference = false
        }

        if isUITesting {
            unconfirmedPreviousPreferences = nil
            dailyRoundupPreferenceRequiresSignIn = false
            return
        }

        guard let sessionToken = await appSessionManager.refreshSessionIfPossible() else {
            preferences = previous
            unconfirmedPreviousPreferences = earlierUnconfirmed
            rememberApprovalAuthentication()
            dailyRoundupPreferenceRequiresSignIn = appSessionManager.sessionState != .refreshing
            logger.debug("updatePreferences has no session")
            return
        }

        do {
            applyServerPreferences(
                try await api.updateNotificationPreferences(sessionToken: sessionToken, change: change)
            )
        } catch CowtailAPIError.refused(let message) {
            logger.error("updatePreferences refused")
            handleDailyRoundupPreferenceError(
                CowtailAPIError.refused(message),
                restoring: Self.reverting(change, in: preferences, to: previous)
            )
            unconfirmedPreviousPreferences = earlierUnconfirmed
            rememberApprovalAuthentication()
        } catch {
            // The change may have landed: read the server before keeping or restoring it.
            logger.error("updatePreferences outcome unknown")
            if let confirmed = try? await api.fetchNotificationPreferences(sessionToken: sessionToken) {
                applyServerPreferences(confirmed)
            } else {
                // Still unconfirmed: the categories keep the stricter setting.
                dailyRoundupPreferenceError = "Cowtail has not confirmed this change yet."
            }
        }
    }

    private func userFacingServerError(for error: Error) -> String {
        let message = error.userMessage

        if message.localizedCaseInsensitiveContains("Sign in to register this device for pushes") {
            return Self.signInAgainMessage
        }

        if message.localizedCaseInsensitiveContains("Invalid Apple identity token format") {
            return "Apple sign-in completed, but the verification token was invalid. Sign in with Apple again."
        }

        if message.localizedCaseInsensitiveContains("Apple identity token verification failed") {
            return "Apple sign-in completed, but Cowtail could not verify the identity token. Sign in with Apple again."
        }

        if message.localizedCaseInsensitiveContains("Apple identity verification is not configured") {
            return "Cowtail is not configured to verify Apple sign-in for push registration."
        }

        if message.localizedCaseInsensitiveContains("Unauthorized") {
            return "Cowtail did not accept this sign-in. \(Self.signInAgainMessage)"
        }

        return "Cowtail could not save this device right now. Please try again."
    }

    private var pushEnvironment: String {
#if DEBUG
        "development"
#else
        "production"
#endif
    }

    /// The current settings with only the fields this change touched put back.
    private static func reverting(
        _ change: NotificationPreferencesChange,
        in current: AppNotificationPreferences,
        to previous: AppNotificationPreferences
    ) -> AppNotificationPreferences {
        var reverted = current
        if change.request.dailyRoundupEnabled != nil {
            reverted.dailyRoundupEnabled = previous.dailyRoundupEnabled
        }
        if change.request.requireAuthForApprovals != nil {
            reverted.requireAuthForApprovals = previous.requireAuthForApprovals
        }
        if change.request.quietHours != nil || change.quietHoursOff {
            reverted.quietHours = previous.quietHours
        }
        if change.request.urgencyOverrides != nil {
            reverted.urgencyOverrides = previous.urgencyOverrides
            reverted.urgencyOverrideOrder = previous.urgencyOverrideOrder
        }
        return reverted
    }

    private func handleDailyRoundupPreferenceError(_ error: Error, restoring previous: AppNotificationPreferences) {
        preferences = previous

        dailyRoundupPreferenceRequiresSignIn = false
        dailyRoundupPreferenceError = error.userMessage
    }

    private func clearPersistedNotificationState() {
        for key in legacyRegistrationKeys {
            keychain.remove(key)
            defaults.removeObject(forKey: key)
        }
    }

    private func applyUITestState(
        authorizationStatus: UNAuthorizationStatus,
        registrationState: RegistrationState,
        serverRegistrationState: ServerRegistrationState,
        deviceToken: String?,
        registrationError: String?,
        serverRegistrationMessage: String?,
        preferences: AppNotificationPreferences,
        dailyRoundupPreferenceRequiresSignIn: Bool,
        dailyRoundupPreferenceError: String?
    ) {
        self.authorizationStatus = authorizationStatus
        self.registrationState = registrationState
        self.serverRegistrationState = serverRegistrationState
        self.deviceToken = deviceToken
        self.registrationError = registrationError
        self.serverRegistrationMessage = serverRegistrationMessage
        self.lastNotificationResponse = nil
        self.preferences = preferences
        self.isLoadingDailyRoundupPreference = false
        self.isSavingDailyRoundupPreference = false
        self.dailyRoundupPreferenceError = dailyRoundupPreferenceError
        self.dailyRoundupPreferenceRequiresSignIn = dailyRoundupPreferenceRequiresSignIn
    }
}

extension NotificationManager: @MainActor UNUserNotificationCenterDelegate {
    nonisolated private static func notificationOpenPayload(from response: UNNotificationResponse) -> NotificationOpenPayload {
        let userInfo = response.notification.request.content.userInfo

        return NotificationOpenPayload(
            title: response.notification.request.content.title,
            userInfo: stringUserInfo(from: userInfo)
        )
    }

    nonisolated private static func stringUserInfo(from userInfo: [AnyHashable: Any]) -> [String: String] {
        userInfo.reduce(into: [:]) { result, item in
            guard let key = item.key as? String else {
                return
            }

            if let value = item.value as? String {
                result[key] = value
            } else if let value = item.value as? NSNumber {
                result[key] = value.stringValue
            }
        }
    }

    /// Main-actor isolated: iOS asserts that the completion handler the compiler's Objective-C
    /// thunk calls runs on the main thread, and the thunk calls it where the body finished.
    func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification
    ) async -> UNNotificationPresentationOptions {
        NotificationCenter.default.post(name: .cowtailPushReceived, object: nil)
        return [.banner, .badge, .sound]
    }

    func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse
    ) async {
        let payload = Self.notificationOpenPayload(from: response)
        let content = response.notification.request.content
        if [UNNotificationDismissActionIdentifier, ItemNotifications.read, ItemNotifications.muteHour].contains(response.actionIdentifier) {
            await readNotification(payload.userInfo, action: response.actionIdentifier, thread: content.threadIdentifier)
            return
        }
        let request = ItemNotifications.request(
            actionIdentifier: response.actionIdentifier,
            replyText: (response as? UNTextInputNotificationResponse)?.userText,
            now: Date()
        )

        if let action = ItemNotifications.Action(rawValue: response.actionIdentifier),
           let request,
           let itemID = payload.userInfo["itemId"] {
            await answer(
                action,
                request: request,
                authenticated: request.isApproval
                    ? ItemNotifications.authenticated(categoryIdentifier: content.categoryIdentifier)
                    : nil,
                itemID: itemID,
                itemTitle: payload.title,
                threadIdentifier: content.threadIdentifier
            )
            NotificationCenter.default.post(name: .cowtailPushReceived, object: nil)
            return
        }

        didOpenNotification(payload)
        if response.actionIdentifier == UNNotificationDefaultActionIdentifier {
            await openMarkedPage(payload.userInfo, action: response.actionIdentifier, thread: content.threadIdentifier)
        }
    }
}

extension Notification.Name {
    static let cowtailSenderMuted = Notification.Name("cowtailSenderMuted")
    /// A push arrived or was answered: the app reloads its items.
    static let cowtailPushReceived = Notification.Name("cowtailPushReceived")
}
