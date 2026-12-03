import Foundation

struct AppLaunchConfiguration: Equatable {
    enum Mode: Equatable {
        case normal
        case uiTesting(UITestScenario.Name)
    }

    let mode: Mode
    let resetPersistentState: Bool
    let deepLinkURL: URL?
    /// The tab or the page of Activity a UI test opens on.
    let startScreen: String?

    static func current(processInfo: ProcessInfo = .processInfo) -> AppLaunchConfiguration {
        make(environment: processInfo.environment, arguments: processInfo.arguments)
    }

    static func make(environment: [String: String], arguments _: [String]) -> AppLaunchConfiguration {
        guard environment["UI_TESTING"] == "1" else {
            return AppLaunchConfiguration(
                mode: .normal,
                resetPersistentState: false,
                deepLinkURL: nil,
                startScreen: nil
            )
        }

        let scenario = UITestScenario.Name(
            rawValue: normalizedValue(for: environment["UI_TEST_SCENARIO"])
        ) ?? .inboxPopulated

        return AppLaunchConfiguration(
            mode: .uiTesting(scenario),
            resetPersistentState: environment["UI_TEST_RESET_STATE"] == "1",
            deepLinkURL: normalizedDeepLinkURL(for: environment["UI_TEST_DEEP_LINK_URL"]),
            startScreen: startScreen(from: environment["UI_TEST_START_TAB"])
        )
    }

    private static func normalizedValue(for value: String?) -> String {
        value?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    }

    private static func normalizedDeepLinkURL(for value: String?) -> URL? {
        let normalized = normalizedValue(for: value)
        guard !normalized.isEmpty else {
            return nil
        }

        return AppConfig.resolvePublicURL(from: normalized)
    }

    private static func startScreen(from value: String?) -> String? {
        let name = normalizedValue(for: value).lowercased()
        return name.isEmpty ? nil : name
    }
}
