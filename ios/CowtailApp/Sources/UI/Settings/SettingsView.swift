import SwiftUI

struct SettingsView: View {
    @AppStorage("developerModeEnabled") private var developerModeEnabled = false
    @Environment(\.cowtailPalette) private var palette
    @Environment(\.horizontalSizeClass) private var sizeClass
    @EnvironmentObject private var appleAccountManager: AppleAccountManager
    @EnvironmentObject private var appSessionManager: AppSessionManager
    @EnvironmentObject private var notificationManager: NotificationManager
    @EnvironmentObject private var themeSettings: ThemeSettings
    @Environment(CowtailStore.self) private var store
    @Environment(MailboxStore.self) private var mailbox
    @EnvironmentObject private var router: UniversalLinkRouter

    @State private var isAddingOverride = false

    var body: some View {
        CowtailScreen(
            title: "Settings",
            identifier: "screen.settings",
            isPage: false,
            contentMaxWidth: isWide ? 1080 : CowtailDesignGuide.readingWidth
        ) {
            if isWide {
                // Unfolded, who and what on the left, how and when on the right.
                HStack(alignment: .top, spacing: 40) {
                    column {
                        account
                        services
                        devices
                    }
                    column {
                        notifications
                        urgencyOverrides
                        appearance
                        developer
                        links
                    }
                }
            } else {
                account
                services
                notifications
                urgencyOverrides
                appearance
                devices
                developer
                links
            }
            Text(Self.version)
                .cowtailFont(12)
                .monospacedDigit()
                .foregroundStyle(palette.mutedInk)
                .padding(.top, 28)
                .accessibilityIdentifier("text.settings.version")
        }
        .sheet(isPresented: $isAddingOverride) {
            UrgencyOverrideSheet { key, urgency in
                var overrides = notificationManager.preferences.urgencyOverrides
                overrides[key] = urgency
                Task { await notificationManager.updateUrgencyOverrides(overrides) }
            }
            .presentationDetents([.medium])
        }
        .task {
            await appleAccountManager.refreshCredentialState()
            await notificationManager.refreshAuthorizationStatus()
            notificationManager.resumeNotificationSetupIfNeeded()
            await notificationManager.syncDeviceRegistration()
            _ = await appSessionManager.refreshSessionIfPossible()
            await notificationManager.loadDailyRoundupPreference()
            await store.loadDevices()
            await mailbox.loadSenders()
        }
    }

    private var isWide: Bool { sizeClass == .regular }

    private func column(@ViewBuilder _ sections: () -> some View) -> some View {
        VStack(alignment: .leading, spacing: 0, content: sections)
            .frame(maxWidth: .infinity, alignment: .topLeading)
    }

    private static let version: String = {
        let info = Bundle.main.infoDictionary
        let version = info?["CFBundleShortVersionString"] as? String ?? ""
        let build = info?["CFBundleVersion"] as? String ?? ""
        return "Cowtail \(version) (\(build))"
    }()

    // MARK: Account

    @ViewBuilder
    private var account: some View {
        let provider = "Signed in with \(signInProvider)"
        let name = signInProvider == AppSessionManager.appleProvider
            ? [appleAccountManager.displayName, appleAccountManager.email].compactMap { $0 }.first { !$0.isEmpty }
            : nil
        CowtailSectionHeader(title: "Account")
        HStack(spacing: 12) {
            ItemSourceIcon(symbol: "person.fill", name: "Account", side: 40)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                if let name {
                    Text(name).cowtailFont(16, weight: .medium)
                }
                Text(provider)
                    .cowtailFont(name == nil ? 16 : 13, weight: name == nil ? .medium : .regular)
                    .foregroundStyle(name == nil ? palette.ink : palette.mutedInk)
                    .accessibilityIdentifier("text.settings.signed-in")
            }
            Spacer(minLength: 8)
            CowtailIconButton(
                title: "Sign out",
                systemImage: "rectangle.portrait.and.arrow.right",
                role: .destructive,
                style: .borderless
            ) {
                router.openInbox()
                appSessionManager.signOut()
                appleAccountManager.clearIdentity()
            }
            .accessibilityIdentifier("button.settings.sign-out")
            // The glyph, not its 44 pt box, lines up with the switches below.
            .padding(.trailing, -10)
        }
        .cowtailRow(padding: 8)
        if let error = appleAccountManager.lastError, appleAccountManager.signInState == .failed {
            note(error, tint: palette.accent)
        }
    }

    @ViewBuilder
    private var services: some View {
        CowtailSectionHeader(title: "Services")
        ServicePreferenceRows()
    }

    // MARK: Notifications

    @ViewBuilder
    private var notifications: some View {
        CowtailSectionHeader(title: "Notifications")
        pushStatus
        if requiresAppleConfirmationForPushSetup {
            AppleSignInButton()
                .cowtailRow()
        }
        let preferences = notificationManager.preferences
        toggleRow(
            "Quiet hours",
            help: "Holds back Today notifications between these times. Urgent ones still arrive.",
            isOn: preferences.quietHours != nil,
            identifier: "toggle.settings.quiet-hours"
        ) { on in
            Task {
                await notificationManager.updateQuietHours(
                    on ? QuietHours(start: "22:00", end: "07:00", timeZone: TimeZone.current.identifier) : nil
                )
            }
        }
        if let hours = preferences.quietHours {
            HStack(spacing: 8) {
                Text("Between").cowtailFont(16)
                Spacer(minLength: 8)
                clock("From", time: hours.start, identifier: "picker.settings.quiet-from") { start in
                    QuietHours(start: start, end: hours.end, timeZone: TimeZone.current.identifier)
                }
                Text("and")
                    .cowtailFont(15)
                    .foregroundStyle(palette.mutedInk)
                clock("To", time: hours.end, identifier: "picker.settings.quiet-to") { end in
                    QuietHours(start: hours.start, end: end, timeZone: TimeZone.current.identifier)
                }
            }
            .cowtailRow(padding: 6)
        }
        toggleRow(
            "Require Face ID for approvals",
            isOn: preferences.requireAuthForApprovals,
            identifier: "toggle.settings.require-face-id"
        ) { on in
            Task { @MainActor in
                // Only the device owner turns the protection off.
                if !on, notificationManager.requiresApprovalAuthentication {
                    guard await store.confirmOwner(reason: "Turn off Face ID for approvals.") else { return }
                }
                await notificationManager.updateRequireAuthForApprovals(on)
            }
        }
        toggleRow(
            CowtailCopy.dailyRoundupTitle,
            isOn: preferences.dailyRoundupEnabled,
            identifier: "toggle.notifications.daily-roundup"
        ) { on in
            Task { await notificationManager.updateDailyRoundupEnabled(on) }
        }
        if let error = notificationManager.dailyRoundupPreferenceError {
            note(error, tint: palette.accent)
        }
    }

    /// Whether this device gets pushes, with the step that finishes its setup when one is left.
    private var pushStatus: some View {
        HStack(spacing: 10) {
            VStack(alignment: .leading, spacing: 2) {
                Text("Push notifications").cowtailFont(16)
                if let summaryMessage {
                    Text(summaryMessage)
                        .cowtailFont(13)
                        .foregroundStyle(palette.mutedInk)
                        .accessibilityIdentifier("text.notifications.summary-message")
                }
            }
            Spacer(minLength: 8)
            CowtailStatusBadge(title: summaryTitle, tint: summaryTint, showsDot: true)
                .accessibilityIdentifier("text.notifications.summary-title")
            pushAction
        }
        .cowtailRow(padding: 8)
    }

    private var summaryTint: Color {
        if notificationManager.isReadyForRemotePush {
            return palette.success
        }
        return hasSetupError || notificationManager.authorizationStatus == .denied ? palette.accent : palette.warning
    }

    @ViewBuilder
    private var pushAction: some View {
        if notificationManager.authorizationStatus == .denied {
            CowtailIconButton(title: "Open System Settings", systemImage: "gearshape", style: .borderless) {
                guard let url = URL(string: UIApplication.openSettingsURLString) else { return }
                UIApplication.shared.open(url)
            }
            .accessibilityIdentifier("button.notifications.open-settings")
        } else if showsSetupAction {
            CowtailIconButton(title: primaryActionTitle, systemImage: "arrow.clockwise", style: .borderless) {
                notificationManager.completeSetup()
            }
            .accessibilityIdentifier("button.notifications.primary-action")
        }
    }

    // MARK: Urgency overrides

    @ViewBuilder
    private var urgencyOverrides: some View {
        let overrides = notificationManager.preferences.urgencyOverrides
        CowtailSectionHeader(
            title: "Urgency overrides",
            help: "Gives a service, or one kind of its messages, its own urgency: factory, or hermes:failure."
        ) {
            CowtailIconButton(title: "Add override", systemImage: "plus", style: .borderless) {
                isAddingOverride = true
            }
            .accessibilityIdentifier("button.settings.add-override")
            // The glyph, not its 44 pt box, lines up with the switches below.
            .padding(.trailing, -10)
        }
        if overrides.isEmpty {
            Text("None")
                .cowtailFont(15)
                .foregroundStyle(palette.mutedInk)
                .cowtailRow()
        }
        ForEach(notificationManager.preferences.urgencyOverrideOrder, id: \.self) { key in
            HStack(spacing: 8) {
                Text(key).cowtailFont(15, design: .monospaced)
                Spacer(minLength: 8)
                Menu {
                    ForEach(ItemUrgency.allCases) { urgency in
                        Button(urgency.label) {
                            var updated = overrides
                            updated[key] = urgency
                            Task { await notificationManager.updateUrgencyOverrides(updated) }
                        }
                    }
                    Button("Remove", role: .destructive) {
                        var updated = overrides
                        updated[key] = nil
                        Task { await notificationManager.updateUrgencyOverrides(updated) }
                    }
                } label: {
                    if let urgency = overrides[key] {
                        HStack(spacing: 5) {
                            Text(urgency.label)
                                .cowtailFont(15, weight: .medium)
                                .foregroundStyle(urgency.tint(palette))
                            Image(systemName: "chevron.up.chevron.down")
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(palette.mutedInk)
                        }
                        .frame(minWidth: 44, minHeight: 44)
                        .contentShape(.rect)
                    }
                }
                .accessibilityLabel("Urgency for \(key)")
            }
            .cowtailRow(padding: 2)
        }
    }

    // MARK: Appearance

    @ViewBuilder
    private var appearance: some View {
        CowtailSectionHeader(title: "Appearance")
        segments("Mode", selection: $themeSettings.appearancePreference, title: \.title)
        segments("Theme", selection: $themeSettings.themeStyle, title: \.title)
    }

    /// A choice among a few, all in view: its name, then one segment for each.
    private func segments<Option: Hashable & CaseIterable & Identifiable>(
        _ name: String,
        selection: Binding<Option>,
        title: KeyPath<Option, String>
    ) -> some View where Option.AllCases: RandomAccessCollection {
        HStack(spacing: 12) {
            Text(name).cowtailFont(16)
            Spacer(minLength: 8)
            Picker(name, selection: selection) {
                ForEach(Option.allCases) { Text($0[keyPath: title]).tag($0) }
            }
            .pickerStyle(.segmented)
            .frame(maxWidth: 240)
        }
        .cowtailRow(padding: 8)
    }

    @ViewBuilder
    private var devices: some View {
        CowtailSectionHeader(title: "Devices")
        if store.devices.isEmpty {
            Text("No registered devices")
                .cowtailFont(15)
                .foregroundStyle(palette.mutedInk)
                .cowtailRow()
        }
        ForEach(store.devices) { device in
            CowtailKeyValueRow(key: device.name, value: "Seen \(ItemFormat.age(of: device.lastSeenAt)) ago")
        }
    }

    // MARK: Developer and links

    @ViewBuilder
    private var developer: some View {
        CowtailSectionHeader(title: "Developer")
        NavigationLink {
            CowtailScreen(title: "Developer", identifier: "screen.settings.developer", titleDisplayMode: .inline) {
                developerControls
            }
        } label: {
            HStack {
                Text("Push diagnostics").cowtailFont(16)
                Spacer()
                Image(systemName: "chevron.right")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(palette.mutedInk)
            }
            .frame(minHeight: 44)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .cowtailRow(padding: 2)
        .accessibilityIdentifier("row.settings.developer")
    }

    @ViewBuilder
    private var developerControls: some View {
        Toggle("Developer mode", isOn: $developerModeEnabled)
            .cowtailRow()
            .accessibilityIdentifier("toggle.settings.developer-mode")
        if developerModeEnabled {
            diagnostic("Authorization", notificationManager.authorizationLabel)
            diagnostic("APNs registration", notificationManager.registrationState.label)
            diagnostic("Cowtail registration", notificationManager.serverRegistrationState.label)
            if let userID = appleAccountManager.userID {
                diagnostic("Apple user identifier", userID)
            }
            if let deviceToken = notificationManager.deviceToken {
                diagnostic("Device token", deviceToken)
            }
            if let message = notificationManager.serverRegistrationMessage {
                diagnostic("Cowtail sync", message)
            }
            if let error = notificationManager.registrationError {
                diagnostic("Last APNs error", error)
            }
            if let last = notificationManager.lastNotificationResponse {
                diagnostic("Last notification", last)
            }
            HStack(spacing: 8) {
                CowtailIconButton(title: "Refresh status", systemImage: "arrow.clockwise") {
                    Task {
                        await appleAccountManager.refreshCredentialState()
                        _ = await appSessionManager.refreshSessionIfPossible()
                        await notificationManager.refreshAuthorizationStatus()
                        notificationManager.resumeNotificationSetupIfNeeded()
                        await notificationManager.syncDeviceRegistration()
                        await notificationManager.loadDailyRoundupPreference()
                    }
                }
                CowtailIconButton(title: "Send local test notification", systemImage: "bell.badge") {
                    notificationManager.scheduleLocalTestNotification()
                }
                CowtailIconButton(title: "Unregister device from Cowtail", systemImage: "bell.slash") {
                    Task { await notificationManager.unregisterCurrentDevice() }
                }
            }
            .padding(.top, 16)
        }
    }

    @ViewBuilder
    private var links: some View {
        CowtailSectionHeader(title: "Links")
        FlowLayout(spacing: 8) {
            CowtailLinkRow(title: "Public site", url: AppConfig.publicSiteURL)
            CowtailLinkRow(title: "Convex query endpoint", url: AppConfig.convexQueryURL)
            CowtailLinkRow(title: "Alert write endpoint", url: AppConfig.alertWriteURL)
            CowtailLinkRow(title: "Push registration endpoint", url: AppConfig.pushRegistrationURL)
        }
        .padding(.top, 6)
    }

    // MARK: Rows

    /// A switch with its name, and what it does behind a question mark when that needs saying.
    private func toggleRow(
        _ title: String,
        help: String? = nil,
        isOn: Bool,
        identifier: String,
        set: @escaping @Sendable (Bool) -> Void
    ) -> some View {
        HStack(spacing: 0) {
            Text(title).cowtailFont(16)
            if let help {
                CowtailHelp(topic: title.lowercased(), text: help)
            }
            Spacer(minLength: 8)
            Toggle(title, isOn: Binding(get: { isOn }, set: set))
                .labelsHidden()
                .disabled(preferencesLocked)
                .accessibilityIdentifier(identifier)
        }
        .cowtailRow(padding: help == nil ? 11 : 4)
    }

    private func clock(
        _ title: String,
        time: String,
        identifier: String,
        hours: @escaping (String) -> QuietHours
    ) -> some View {
        DatePicker(
            title,
            selection: Binding(
                get: { Self.date(fromClock: time) },
                set: { date in
                    Task { await notificationManager.updateQuietHours(hours(Self.clock(from: date))) }
                }
            ),
            displayedComponents: .hourAndMinute
        )
        .labelsHidden()
        .disabled(preferencesLocked)
        .accessibilityIdentifier(identifier)
    }

    private func diagnostic(_ title: String, _ value: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            CowtailCaption(text: title)
            Text(value)
                .cowtailFont(13, design: .monospaced)
                .textSelection(.enabled)
        }
        .cowtailRow()
    }

    private func note(_ text: String, tint: Color) -> some View {
        Text(text)
            .cowtailFont(13)
            .foregroundStyle(tint)
            .cowtailRow()
    }

    // MARK: Clock times

    private static func date(fromClock clock: String) -> Date {
        let parts = clock.split(separator: ":").compactMap { Int($0) }
        var components = Calendar.current.dateComponents([.year, .month, .day], from: .now)
        components.hour = parts.first
        components.minute = parts.count > 1 ? parts[1] : 0
        return Calendar.current.date(from: components) ?? .now
    }

    private static func clock(from date: Date) -> String {
        let components = Calendar.current.dateComponents([.hour, .minute], from: date)
        return String(format: "%02d:%02d", components.hour ?? 0, components.minute ?? 0)
    }

    // MARK: Push setup state

    private var preferencesLocked: Bool {
        !isSignedIn
            || notificationManager.dailyRoundupPreferenceRequiresSignIn
            || notificationManager.isLoadingDailyRoundupPreference
            // One settings write at a time, so a refusal never meets a newer change.
            || notificationManager.isSavingDailyRoundupPreference
    }

    private var isSignedIn: Bool {
        appSessionManager.isSignedIn
    }

    private var signInProvider: String {
        appSessionManager.provider ?? AppSessionManager.appleProvider
    }

    /// Offers Sign in with Apple under Notifications when an Apple account has neither a session
    /// nor a fresh identity token to register the device with. Any session registers it.
    private var requiresAppleConfirmationForPushSetup: Bool {
        appleAccountManager.userID != nil
            && appleAccountManager.needsFreshIdentityToken()
            && notificationManager.serverRegistrationState == .waitingForIdentity
    }

    private var hasSetupError: Bool {
        notificationManager.registrationState == .failed || notificationManager.serverRegistrationState == .failed
    }

    private var isSyncing: Bool {
        notificationManager.registrationState == .registering || notificationManager.serverRegistrationState == .syncing
    }

    private var showsSetupAction: Bool {
        !notificationManager.isReadyForRemotePush
            && isSignedIn
            && !requiresAppleConfirmationForPushSetup
            && notificationManager.authorizationStatus != .denied
    }

    private var summaryTitle: String {
        if notificationManager.isReadyForRemotePush {
            return "Ready"
        }
        if !isSignedIn {
            return "Sign in for push alerts"
        }
        if requiresAppleConfirmationForPushSetup {
            return "Confirm Apple sign-in"
        }
        if notificationManager.authorizationStatus == .denied {
            return "Off"
        }
        if hasSetupError {
            return "Push setup needs attention"
        }
        if isSyncing {
            return "Syncing"
        }
        if notificationManager.authorizationStatus == .notDetermined {
            return "Allow notifications"
        }
        return "Finish push setup"
    }

    private var summaryMessage: String? {
        if notificationManager.isReadyForRemotePush {
            return nil
        }
        if !isSignedIn {
            return "Sign in once so Cowtail can bind alerts to this device."
        }
        if requiresAppleConfirmationForPushSetup {
            return "Apple needs a fresh confirmation before Cowtail can verify this device."
        }
        if notificationManager.authorizationStatus == .denied {
            return "Turn notifications back on in Settings."
        }
        if hasSetupError {
            return setupErrorText
        }
        if isSyncing {
            return "Apple and Cowtail are finishing device registration."
        }
        if notificationManager.authorizationStatus == .notDetermined {
            return "Allow alerts, badges, and sounds to continue."
        }
        return "This device still needs one more setup step."
    }

    private var setupErrorText: String {
        if notificationManager.registrationState == .failed {
            return notificationManager.registrationError ?? "Apple push registration failed."
        }
        if notificationManager.serverRegistrationState == .failed {
            return notificationManager.serverRegistrationMessage ?? "Cowtail could not save this device."
        }
        return notificationManager.friendlyStatusMessage
    }

    private var primaryActionTitle: String {
        if notificationManager.authorizationStatus == .notDetermined {
            return "Enable notifications"
        }
        if hasSetupError {
            return "Retry setup"
        }
        if notificationManager.registrationState != .registered {
            return "Finish device registration"
        }
        return "Finish sync"
    }
}

/// Adds a `source` or `source:kind` key with its urgency.
struct UrgencyOverrideSheet: View {
    let add: (String, ItemUrgency) -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var key = ""
    @State private var urgency = ItemUrgency.whenever

    var body: some View {
        NavigationStack {
            Form {
                TextField("source or source:kind", text: $key)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .cowtailFont(14, design: .monospaced)
                    .accessibilityIdentifier("field.settings.override-key")
                Picker("Urgency", selection: $urgency) {
                    ForEach(ItemUrgency.allCases) { Text($0.label).tag($0) }
                }
            }
            .navigationTitle("Urgency override")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Add") {
                        add(key.trimmingCharacters(in: .whitespaces).lowercased(), urgency)
                        dismiss()
                    }
                    .disabled(key.trimmingCharacters(in: .whitespaces).isEmpty)
                    .accessibilityIdentifier("button.settings.override-save")
                }
            }
        }
    }
}
