import SwiftUI
import UIKit
import XCTest
@testable import Cowtail

@MainActor
final class HostedSettingsTests: XCTestCase {
    func testOnlyAMutedServiceOffersTheUrgentSwitch() throws {
        let screen = try HostedScreen.root(.notificationsReady, settings: true)
        defer { screen.close() }
        try screen.activate("settings.page.services")
        // The seeded server mutes Backups and leaves Alertmanager on.
        screen.assertVisible(["toggle.service.alertmanager", "toggle.service.backups", "toggle.service.backups.urgent"])
        XCTAssertNil(screen.element("toggle.service.alertmanager.urgent"))
    }

    func testOnlyAServiceTheServerReportsAsResendingOffersAlertOnce() throws {
        let screen = try HostedScreen.root(.notificationsReady, settings: true)
        defer { screen.close() }
        try screen.activate("settings.page.services")
        // The seeded server reports re-sends from Alertmanager and none from Backups.
        screen.assertVisible(["toggle.service.alertmanager.alert-once", "button.settings.services-filter"])
        XCTAssertNil(screen.element("toggle.service.backups.alert-once"))
    }

    func testAServicesMutedWorkloadShowsUnderItAsASwitchedOffRow() throws {
        let screen = try HostedScreen.root(.notificationsReady, settings: true)
        defer { screen.close() }
        try screen.activate("settings.page.services")
        // The seeded server mutes edge/ingress inside Alertmanager.
        screen.assertVisible(["toggle.workload./edge/deployment/ingress"])
        screen.assertValue("0", for: "toggle.workload./edge/deployment/ingress")
    }

    func testPriorityRulesOpenTheSenderPickerWithoutTypingAKey() throws {
        let screen = try HostedScreen.root(.notificationsReady, settings: true)
        defer { screen.close() }
        try screen.activate("settings.page.priority")
        try screen.activate("button.settings.add-override")
        screen.assertVisible(["picker.settings.sender", "button.settings.override-save"])
    }

    func testDailyRoundupToggleChangesValue() throws {
        let screen = try HostedScreen.root(.notificationsReady, settings: true)
        defer { screen.close() }
        try screen.activate("settings.page.schedule")
        let id = "toggle.notifications.daily-roundup"
        screen.assertVisible([id])
        screen.assertValue("1", for: id)
        try screen.activate(id)
        screen.assertValue("0", for: id)
    }

    func testDeniedNotificationsOfferSystemSettings() throws {
        let screen = try HostedScreen.root(.notificationsPermissionDenied, settings: true)
        defer { screen.close() }
        try screen.activate("settings.page.delivery")
        screen.assertVisible(["button.notifications.open-settings"])
        XCTAssertNil(screen.element("button.notifications.primary-action"))
    }

    func testOIDCSessionNamesProviderAndOffersSignOut() throws {
        let screen = try HostedScreen.root(.signedInWithOIDC, settings: true)
        defer { screen.close() }
        try screen.activate("settings.page.account")
        screen.assertVisible(["text.settings.signed-in", "button.settings.sign-out"])
        screen.assertLabel("Signed in with Pocket ID", for: "text.settings.signed-in")
        screen.assertLabel("Sign out", for: "button.settings.sign-out")
        XCTAssertNil(screen.element("button.sign-in.apple"))
    }

    func testNotificationSyncErrorOffersRetry() throws {
        let screen = try HostedScreen.root(.notificationsSyncError, settings: true)
        defer { screen.close() }
        try screen.activate("settings.page.delivery")
        screen.assertVisible(["button.notifications.primary-action"])
        XCTAssertNil(screen.element("button.notifications.open-settings"))
    }
}
