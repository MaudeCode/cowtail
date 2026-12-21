import UIKit
import XCTest
@testable import Cowtail

@MainActor
final class HostedSignInTests: XCTestCase {
    func testSigningInOffersNotificationsBeforeInbox() throws {
        let screen = try HostedScreen.root(.signedOutWithOIDC)
        defer { screen.close() }
        try screen.activate("button.sign-in.oidc")
        screen.assertVisible(["button.notification-step.not-now", "button.notification-step.turn-on"])
        try screen.activate("button.notification-step.not-now")
        screen.assertVisible(["button.inbox.filter"])
    }

    func testSigningOutFromSettingsReturnsToSignIn() throws {
        let screen = try HostedScreen.root(.signedInWithOIDC, settings: true)
        defer { screen.close() }
        try screen.activate("settings.page.account")
        try screen.activate("button.settings.sign-out")
        try screen.confirmAlert(title: "Sign out of Cowtail?", message: nil, action: "Sign out")
        screen.assertVisible(["button.sign-in.oidc"])
        // The outgoing tabs stay in the hierarchy while the root swaps.
        XCTAssertTrue(HostedScreen.waitUntil { screen.firstView(ofType: UITabBar.self) == nil },
                      "The tab bar is still shown after signing out")
    }
}
