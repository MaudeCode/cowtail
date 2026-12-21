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

    @State private var selection: Page?
    @State private var confirmSignOut = false
    @State private var confirmUnregister = false
    @State private var confirmCriticalTest = false
    @Environment(\.scenePhase) private var phase

    private enum Page: String, CaseIterable, Identifiable {
        case delivery, services, schedule, priority, appearance, account, advanced
        var id: String { rawValue }

        var title: String {
            switch self {
            case .delivery: "Delivery"
            case .services: "Senders"
            case .schedule: "Schedule"
            case .priority: "Priority"
            case .appearance: "Appearance"
            case .account: "Account & devices"
            case .advanced: "Advanced"
            }
        }

        var symbol: String {
            switch self {
            case .delivery: "bell"
            case .services: "person.2"
            case .schedule: "moon"
            case .priority: "slider.horizontal.3"
            case .appearance: "circle.lefthalf.filled"
            case .account: "person.crop.circle"
            case .advanced: "wrench.and.screwdriver"
            }
        }
    }

    var body: some View {
        Group {
            if isWide {
                HStack(spacing: 0) {
                    NavigationStack { directory }
                        .frame(minWidth: 306, idealWidth: 350, maxWidth: 388)
                    Divider()
                    NavigationStack { page(selection ?? .delivery).id(selection ?? .delivery) }
                        .frame(maxWidth: .infinity)
                }
            } else {
                NavigationStack {
                    directory.navigationDestination(item: $selection) { page($0) }
                }
            }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) { SenderUndoBar() }
        .sheet(isPresented: $isAddingOverride) {
            UrgencyOverrideSheet(senders: mailbox.senders.map(\.sender)) { key, urgency in
                var overrides = notificationManager.preferences.urgencyOverrides
                overrides[key] = urgency
                Task { await notificationManager.updateUrgencyOverrides(overrides) }
            }
            .presentationDetents([.large])
        }
        .onChange(of: phase) { _, phase in
            if phase == .active {
                Task { await syncCriticalPermission() }
            }
        }
        // A slow system permission check must not block Senders or Account.
        .task { await mailbox.loadSenders() }
        .task { await store.loadDevices() }
        .task { await refreshDelivery() }
    }

    private var isWide: Bool { sizeClass == .regular }

    private var directory: some View {
        CowtailScreen(title: "Settings", identifier: "screen.settings", isPage: false) {
            ForEach(Page.allCases) { destination in
                if destination == .delivery || destination == .appearance {
                    CowtailSectionHeader(title: destination == .delivery ? "Notifications" : "App")
                }
                let selected = isWide && (selection ?? .delivery) == destination
                Button { selection = destination } label: {
                    HStack(spacing: 14) {
                        Image(systemName: destination.symbol)
                            .font(.body.weight(.medium))
                            .frame(width: 26)
                            .foregroundStyle(selected ? palette.info : palette.mutedInk)
                            .accessibilityHidden(true)
                        VStack(alignment: .leading, spacing: 4) {
                            Text(destination.title).cowtailFont(16, weight: .semibold)
                            if let status = status(destination) {
                                Text(status).cowtailFont(13).foregroundStyle(palette.mutedInk)
                            }
                        }
                        Spacer(minLength: 0)
                        if destination == .delivery {
                            Circle().fill(pushState.tint).frame(width: 9, height: 9)
                        } else if !isWide {
                            Image(systemName: "chevron.right").font(.footnote).foregroundStyle(palette.mutedInk)
                        }
                    }
                    .padding(.vertical, 13)
                    .padding(.horizontal, 10)
                    .background(selected ? palette.info.opacity(0.12) : .clear, in: .rect(cornerRadius: 12))
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(selected ? .isSelected : [])
                .accessibilityIdentifier("settings.page.\(destination.id)")
            }
            if case .uiTesting = AppLaunchConfiguration.current().mode {
                Text("Sample data")
                    .cowtailFont(13, weight: .medium).foregroundStyle(palette.mutedInk).padding(.top, 14)
            }
            Text(Self.version)
                .cowtailFont(12).monospacedDigit()
                .foregroundStyle(palette.mutedInk)
                .padding(.top, 22)
                .accessibilityIdentifier("text.settings.version")
        }
    }

    private func status(_ page: Page) -> String? {
        switch page {
        case .delivery: pushState.title
        case .services, .priority, .advanced: nil
        case .schedule: notificationManager.preferences.quietHours.map { "\($0.start)–\($0.end)" } ?? "Off"
        case .appearance: "\(themeSettings.appearancePreference.title) · \(themeSettings.themeStyle.title)"
        case .account: signInProvider
        }
    }

    private func page(_ destination: Page) -> some View {
        CowtailScreen(title: destination.title, identifier: "screen.settings.\(destination.id)",
                      titleDisplayMode: isWide ? .large : .inline) {
            switch destination {
            case .delivery:
                CowtailSectionHeader(title: "This device")
                pushStatus
                if requiresAppleConfirmationForPushSetup {
                    AppleSignInButton().cowtailRow()
                }
                CowtailKeyValueRow(key: "iOS permission", value: notificationManager.authorizationLabel)
                CowtailKeyValueRow(key: "Apple Push", value: notificationManager.registrationState.label)
                CowtailKeyValueRow(key: "Cowtail", value: notificationManager.serverRegistrationState.label)
                if notificationManager.authorizationStatus == .authorized || notificationManager.authorizationStatus == .provisional {
                    settingsAction("Local test", symbol: "bell.badge") { notificationManager.scheduleLocalTestNotification() }
                }
                if let last = notificationManager.lastNotificationResponse {
                    note(last, tint: palette.mutedInk)
                }
                settingsAction("Refresh", symbol: "arrow.clockwise") {
                    Task { await refreshDelivery() }
                }
                criticalControls
                CowtailSectionHeader(title: "Approvals")
                approvalProtection
            case .services: services
            case .schedule: notifications
            case .priority: urgencyOverrides
            case .appearance: appearance
            case .account:
                account
                devices
            case .advanced:
                CowtailSectionHeader(title: "Push diagnostics")
                developerControls
                links
            }
            if let error = notificationManager.dailyRoundupPreferenceError {
                note(error, tint: palette.accent)
            }
        }
        .alert("Sign out of Cowtail?", isPresented: $confirmSignOut) {
            Button("Sign out", role: .destructive) {
                router.openInbox()
                appSessionManager.signOut()
                appleAccountManager.clearIdentity()
            }
            Button("Cancel", role: .cancel) {}
        }
        .alert("Unregister this device?", isPresented: $confirmUnregister) {
            Button("Unregister", role: .destructive) { Task { await notificationManager.unregisterCurrentDevice() } }
            Button("Cancel", role: .cancel) {}
        }
    }

    private func settingsAction(_ title: String, symbol: String, role: ButtonRole? = nil, perform: @escaping () -> Void) -> some View {
        Button(role: role, action: perform) {
            Label(title, systemImage: symbol)
                .cowtailFont(16, weight: .medium)
                .frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .foregroundStyle(role == .destructive ? palette.accent : palette.info)
        .cowtailRow(padding: 3)
    }

    private func syncCriticalPermission() async {
        let previous = notificationManager.criticalSetting
        await notificationManager.refreshCriticalSetting()
        if previous != notificationManager.criticalSetting {
            await notificationManager.syncDeviceRegistration()
        }
    }

    @ViewBuilder
    private var criticalControls: some View {
        CowtailSectionHeader(title: "Critical Alerts")
        HStack {
            Text("Permission")
            Spacer()
            if notificationManager.criticalSetting == .enabled {
                Text("Allowed").foregroundStyle(palette.success)
            } else {
                Button { Task { await notificationManager.requestCriticalAlerts() } } label: {
                    Text("Allow").cowtailHitTarget()
                }
                .foregroundStyle(palette.info)
            }
        }
        .cowtailRow()
        if notificationManager.criticalSetting == .enabled {
            settingsAction("Test critical alert", symbol: "bell.badge.fill") { confirmCriticalTest = true }
                .confirmationDialog("Play at full volume?", isPresented: $confirmCriticalTest, titleVisibility: .visible) {
                    Button("Play test alert") { notificationManager.scheduleLocalTestNotification(critical: true) }
                    Button("Cancel", role: .cancel) {}
                }
        }
        if let url = URL(string: UIApplication.openNotificationSettingsURLString) {
            Link(destination: url) { Text("iOS notifications").cowtailHitTarget() }.foregroundStyle(palette.info)
        }
        if let error = notificationManager.criticalError {
            note(error, tint: palette.accent)
        }
    }

    private func refreshDelivery() async {
        await appleAccountManager.refreshCredentialState()
        _ = await appSessionManager.refreshSessionIfPossible()
        await notificationManager.refreshAuthorizationStatus()
        if case .uiTesting = AppLaunchConfiguration.current().mode {
            await notificationManager.refreshCriticalSetting()
        }
        notificationManager.resumeNotificationSetupIfNeeded()
        await notificationManager.syncDeviceRegistration()
        await notificationManager.loadDailyRoundupPreference()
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
        }
        .cowtailRow(padding: 8)
        settingsAction("Sign out", symbol: "rectangle.portrait.and.arrow.right", role: .destructive) { confirmSignOut = true }
            .accessibilityIdentifier("button.settings.sign-out")
        if let error = appleAccountManager.lastError, appleAccountManager.signInState == .failed {
            note(error, tint: palette.accent)
        }
    }

    @ViewBuilder
    private var services: some View {
        CowtailSectionHeader(title: "Last 7 days") {
            ServiceSortMenu()
        }
        ServicePreferenceRows()
    }

    // MARK: Notifications

    @ViewBuilder
    private var notifications: some View {
        CowtailSectionHeader(title: "Delivery schedule")
        let preferences = notificationManager.preferences
        toggleRow(
            "Quiet hours",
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
                    QuietHours(start: start, end: hours.end, timeZone: hours.timeZone)
                }
                Text("and")
                    .cowtailFont(15)
                    .foregroundStyle(palette.mutedInk)
                clock("To", time: hours.end, identifier: "picker.settings.quiet-to") { end in
                    QuietHours(start: hours.start, end: end, timeZone: hours.timeZone)
                }
            }
            .cowtailRow(padding: 6)
        }
        if let hours = preferences.quietHours {
            Text(hours.timeZone).cowtailFont(13).foregroundStyle(palette.mutedInk).padding(.vertical, 6)
        }
        toggleRow(
            CowtailCopy.dailyRoundupTitle,
            isOn: preferences.dailyRoundupEnabled,
            identifier: "toggle.notifications.daily-roundup"
        ) { on in
            Task { await notificationManager.updateDailyRoundupEnabled(on) }
        }
    }

    private var approvalProtection: some View {
        let preferences = notificationManager.preferences
        return toggleRow(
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
    }

    /// Whether this device gets pushes: a chip of one word, and beside it the step that finishes
    /// setup as a bare icon. A failure says why under the row, as errors do.
    @ViewBuilder
    private var pushStatus: some View {
        HStack(spacing: 4) {
            Text("Push notifications").cowtailFont(16).layoutPriority(1)
            Spacer(minLength: 8)
            CowtailStatusBadge(title: pushState.title, tint: pushState.tint, showsDot: true)
                .accessibilityIdentifier("text.notifications.summary-title")
            if notificationManager.authorizationStatus == .denied {
                Button {
                    guard let url = URL(string: UIApplication.openSettingsURLString) else { return }
                    UIApplication.shared.open(url)
                } label: {
                    Text("Open Settings").cowtailHitTarget()
                }
                .foregroundStyle(palette.info)
                .accessibilityIdentifier("button.notifications.open-settings")
            } else if showsSetupAction {
                // A first-time permission prompt is not a retry.
                let isFirstAsk = notificationManager.authorizationStatus == .notDetermined
                Button { notificationManager.completeSetup() } label: {
                    Text(isFirstAsk ? "Allow" : hasSetupError ? "Retry" : "Finish setup").cowtailHitTarget()
                }
                .foregroundStyle(palette.info)
                .accessibilityIdentifier("button.notifications.primary-action")
            }
        }
        .cowtailRow(padding: notificationManager.isReadyForRemotePush ? 11 : 4)
        if hasSetupError, notificationManager.authorizationStatus != .denied {
            note(setupErrorText, tint: palette.accent)
        }
    }

    /// One word, so the chip never crowds the icon beside it.
    private var pushState: (title: String, tint: Color) {
        if notificationManager.isReadyForRemotePush {
            return ("Ready", palette.success)
        }
        if !isSignedIn {
            return ("Signed out", palette.warning)
        }
        if requiresAppleConfirmationForPushSetup {
            return ("Confirm sign-in", palette.warning)
        }
        if notificationManager.authorizationStatus == .denied {
            return ("Off", palette.accent)
        }
        if hasSetupError {
            return ("Error", palette.accent)
        }
        if isSyncing {
            return ("Syncing", palette.warning)
        }
        return (notificationManager.authorizationStatus == .notDetermined ? "Off" : "Pending", palette.warning)
    }

    // MARK: Urgency overrides

    @ViewBuilder
    private var urgencyOverrides: some View {
        let overrides = notificationManager.preferences.urgencyOverrides
        settingsAction("Add rule", symbol: "plus.circle") { isAddingOverride = true }
            .disabled(preferencesLocked)
            .accessibilityIdentifier("button.settings.add-override")
        if !overrides.isEmpty {
            CowtailSectionHeader(title: "Your rules")
        }
        ForEach(notificationManager.preferences.urgencyOverrideOrder, id: \.self) { key in
            HStack(spacing: 8) {
                Text(ruleName(key)).cowtailFont(15)
                Spacer(minLength: 8)
                Menu {
                    ForEach(ItemUrgency.allCases) { urgency in
                        Button(urgency.deliveryTitle) {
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
                            Text(urgency.deliveryTitle)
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
                .disabled(preferencesLocked)
                .accessibilityLabel("Priority for \(ruleName(key))")
            }
            .cowtailRow(padding: 2)
        }
    }

    private func ruleName(_ key: String) -> String {
        let parts = key.split(separator: ":", maxSplits: 1).map(String.init)
        guard let slug = parts.first else { return key }
        let source = mailbox.sender(slug)?.sender.name ?? slug
        return parts.count == 2 ? "\(source) · \(parts[1].capitalized)" : source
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
            settingsAction("Unregister this device", symbol: "bell.slash", role: .destructive) { confirmUnregister = true }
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
        isOn: Bool,
        identifier: String,
        set: @escaping @Sendable (Bool) -> Void
    ) -> some View {
        HStack(spacing: 0) {
            Text(title).cowtailFont(16)
            Spacer(minLength: 8)
            Toggle(title, isOn: Binding(get: { isOn }, set: set))
                .labelsHidden()
                .disabled(preferencesLocked)
                .accessibilityIdentifier(identifier)
        }
        .cowtailRow()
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

    private var setupErrorText: String {
        if notificationManager.registrationState == .failed {
            return notificationManager.registrationError ?? "Apple push registration failed."
        }
        if notificationManager.serverRegistrationState == .failed {
            return notificationManager.serverRegistrationMessage ?? "Cowtail could not save this device."
        }
        return notificationManager.friendlyStatusMessage
    }
}

private extension ItemUrgency {
    var deliveryTitle: String {
        switch self {
        case .critical: "Critical"
        case .now: "Urgent"
        case .today: "Normal"
        case .whenever: "Silent"
        }
    }
}

/// Build a source or source:kind rule without asking for a wire identifier.
struct UrgencyOverrideSheet: View {
    let senders: [MessageSender]
    let add: (String, ItemUrgency) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var source = ""
    @State private var kind: ItemKind?
    @State private var urgency = ItemUrgency.today

    var body: some View {
        NavigationStack {
            Form {
                Picker("Sender", selection: $source) {
                    Text("Choose a sender").tag("")
                    ForEach(senders, id: \.slug) { Text($0.name).tag($0.slug) }
                }
                .accessibilityIdentifier("picker.settings.sender")
                Picker("Messages", selection: $kind) {
                    Text("All types").tag(ItemKind?.none)
                    ForEach(ItemKind.allCases) { Text($0.rawValue.capitalized).tag(Optional($0)) }
                }
                Section {
                    ForEach(ItemUrgency.allCases) { option in
                        Button {
                            urgency = option
                        } label: {
                            HStack {
                                Text(option.deliveryTitle)
                                Spacer()
                                if urgency == option {
                                    Image(systemName: "checkmark")
                                }
                            }
                        }
                        .accessibilityAddTraits(urgency == option ? .isSelected : [])
                    }
                } header: { Text("Priority") }
            }
            .navigationTitle("New rule")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") {
                        add(kind.map { "\(source):\($0.rawValue)" } ?? source, urgency)
                        dismiss()
                    }
                    .disabled(source.isEmpty)
                    .accessibilityIdentifier("button.settings.override-save")
                }
            }
        }
    }
}
