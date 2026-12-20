import UIKit

final class AppDelegate: NSObject, UIApplicationDelegate {
    func application(
        _ application: UIApplication,
        configurationForConnecting session: UISceneSession,
        options: UIScene.ConnectionOptions
    ) -> UISceneConfiguration {
        let configuration = UISceneConfiguration(name: nil, sessionRole: session.role)
        configuration.delegateClass = ShortcutSceneDelegate.self
        return configuration
    }

    func applicationProtectedDataDidBecomeAvailable(_ application: UIApplication) {
        AppRuntime.restoreCredentialsIfNeeded()
    }

    func application(
        _ application: UIApplication,
        didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data
    ) {
        Task { @MainActor in
            await NotificationManager.shared.didRegister(deviceToken: deviceToken)
        }
    }

    func application(
        _ application: UIApplication,
        didFailToRegisterForRemoteNotificationsWithError error: Error
    ) {
        Task { @MainActor in
            NotificationManager.shared.didFailToRegister(error: error)
        }
    }

    /// Items stopped being live: the badge and their delivered notifications follow at once.
    /// iOS throttles these pushes; the inbox load on every return to the foreground covers them.
    func application(
        _ application: UIApplication,
        didReceiveRemoteNotification userInfo: [AnyHashable: Any]
    ) async -> UIBackgroundFetchResult {
        guard let push = ItemSyncPush(userInfo: userInfo) else { return .noData }
        await push.apply(in: SystemNotificationCenter())
        return .newData
    }
}

/// UIKit delivers Home Screen actions to the scene, on connection or on resume.
final class ShortcutSceneDelegate: NSObject, UIWindowSceneDelegate {
    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        if let shortcut = options.shortcutItem {
            perform(shortcut.type)
        }
    }

    func windowScene(
        _ windowScene: UIWindowScene,
        performActionFor shortcutItem: UIApplicationShortcutItem,
        completionHandler: @escaping (Bool) -> Void
    ) {
        perform(shortcutItem.type, completion: completionHandler)
    }

    private func perform(_ type: String, completion: ((Bool) -> Void)? = nil) {
        let runtime = AppRuntime.current()
        AppRuntime.restoreCredentialsIfNeeded()
        Task { @MainActor in
            let handled = await runtime.universalLinkRouter.handleShortcut(type, mailbox: runtime.mailboxStore)
            completion?(handled)
        }
    }
}
