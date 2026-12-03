import SwiftUI
import UIKit
import XCTest
@testable import Cowtail

@MainActor
final class HostedSettingsTests: XCTestCase {
    func testOnlyAMutedServiceOffersTheUrgentSwitch() throws {
        let screen = try HostedScreen.root(.notificationsReady, settings: true)
        defer { screen.close() }
        // The seeded server mutes Backups and leaves Alertmanager on.
        screen.assertVisible(["toggle.service.alertmanager", "toggle.service.backups", "toggle.service.backups.urgent"])
        XCTAssertNil(screen.element("toggle.service.alertmanager.urgent"))
    }

    func testOnlyAServiceTheServerReportsAsResendingOffersAlertOnce() throws {
        let screen = try HostedScreen.root(.notificationsReady, settings: true)
        defer { screen.close() }
        // The seeded server reports re-sends from Alertmanager and none from Backups.
        screen.assertVisible(["toggle.service.alertmanager.alert-once", "button.settings.services-filter"])
        XCTAssertNil(screen.element("toggle.service.backups.alert-once"))
    }

    func testAServicesMutedWorkloadShowsUnderItAsASwitchedOffRow() throws {
        let screen = try HostedScreen.root(.notificationsReady, settings: true)
        defer { screen.close() }
        // The seeded server mutes edge/ingress inside Alertmanager.
        screen.assertVisible(["toggle.workload./edge/deployment/ingress"])
        screen.assertValue("0", for: "toggle.workload./edge/deployment/ingress")
    }

    func testSettingsTabShowsItsSectionsInOrder() throws {
        let screen = try HostedScreen.root(.notificationsReady, settings: true)
        defer { screen.close() }
        let sections = [
            "Account", "Services", "Notifications", "Urgency overrides", "Appearance", "Devices", "Developer", "Links",
        ]
        .map { "section.\($0)" }
        screen.assertVisible(Array(sections.prefix(1)))

        XCTAssertEqual(try screen.scrolledOrder(of: sections), sections)
    }

    func testDailyRoundupToggleChangesValue() throws {
        let screen = try HostedScreen.root(.notificationsReady, settings: true)
        defer { screen.close() }
        let id = "toggle.notifications.daily-roundup"
        screen.assertVisible([id])
        XCTAssertEqual(screen.element(id)?.accessibilityValue, "1")
        try screen.activate(id)
        screen.assertValue("0", for: id)
    }

    func testDeniedNotificationsOfferSystemSettings() throws {
        let screen = try HostedScreen.root(.notificationsPermissionDenied, settings: true)
        defer { screen.close() }
        screen.assertVisible(["button.notifications.open-settings"])
        XCTAssertNil(screen.element("button.notifications.primary-action"))
    }

    func testOIDCSessionNamesProviderAndOffersSignOut() throws {
        let screen = try HostedScreen.root(.signedInWithOIDC, settings: true)
        defer { screen.close() }
        screen.assertVisible(["text.settings.signed-in", "button.settings.sign-out"])
        XCTAssertEqual(screen.element("text.settings.signed-in")?.accessibilityLabel, "Signed in with Pocket ID")
        XCTAssertEqual(screen.element("button.settings.sign-out")?.accessibilityLabel, "Sign out")
        XCTAssertNil(screen.element("button.sign-in.apple"))
    }

    func testNotificationSyncErrorOffersRetry() throws {
        let screen = try HostedScreen.root(.notificationsSyncError, settings: true)
        defer { screen.close() }
        screen.assertVisible(["button.notifications.primary-action"])
        XCTAssertNil(screen.element("button.notifications.open-settings"))
    }
}
