import SwiftUI

/// One item in a list: Inbox, History or an incident's members. The whole row opens the item; its
/// actions are swipe actions and a context menu. The style picks the second line and what ends
/// the row.
struct ItemRow: View {
    enum Style: Equatable {
        case needsYou
        case withHermes
        case upcoming
        case history
        /// A member of the incident, whose menu can take it out.
        case member(incidentID: String)
    }

    let item: Item
    let style: Style

    @Environment(CowtailStore.self) private var store
    @Environment(\.cowtailPalette) private var palette

    var body: some View {
        // A list shows an incident's members as one row, except the incident's own page.
        if let incident = item.incident, !isMember {
            IncidentRow(incident: incident)
        } else {
            ItemActions(item: item) { run in
                let buttons = ItemButton.buttons(for: item)
                let trailing = ItemButton.trailingSwipe(buttons)
                link
                    // A full swipe never snoozes, so it cannot by accident.
                    .swipeActions(edge: .trailing, allowsFullSwipe: trailing.first != .snooze) {
                        ForEach(trailing) { swipeButton($0, run: run) }
                    }
                    .swipeActions(edge: .leading, allowsFullSwipe: false) {
                        ForEach(ItemButton.leadingSwipe(buttons)) { swipeButton($0, run: run) }
                    }
                    .contextMenu {
                        Section {
                            ForEach(buttons.filter { !$0.isAlertCall }) { menuButton($0, run: run) }
                        }
                        Section {
                            ForEach(buttons.filter(\.isAlertCall)) { menuButton($0, run: run) }
                        }
                        if case .member(let incidentID) = style {
                            Button("Remove from incident", systemImage: "rectangle.stack.badge.minus", role: .destructive) {
                                Task { await store.change(.remove(itemID: item.id), incidentID: incidentID) }
                            }
                            .accessibilityIdentifier("button.incident.remove.\(item.id)")
                        }
                    }
            }
        }
    }

    private var isMember: Bool {
        if case .member = style {
            return true
        }
        return false
    }

    private func swipeButton(_ button: ItemButton, run: @escaping (ItemButton) -> Void) -> some View {
        Button(button.title, systemImage: button.systemImage, role: button.role) { run(button) }
            .labelStyle(.iconOnly)
            .tint(button.swipeTint(palette))
            .accessibilityIdentifier(button.accessibilityIdentifier(itemID: item.id))
    }

    private func menuButton(_ button: ItemButton, run: @escaping (ItemButton) -> Void) -> some View {
        Button(button.title, systemImage: button.systemImage, role: button.role) { run(button) }
            .accessibilityIdentifier(button.accessibilityIdentifier(itemID: item.id))
    }

    private var link: some View {
        CowtailRouteLink(value: AppRoute.item(item.id)) {
            HStack(alignment: .top, spacing: 10) {
                ItemSourceIcon(item: item)
                VStack(alignment: .leading, spacing: 3) {
                    summary
                    if let error = store.actionErrors[item.id] {
                        Text(error)
                            .cowtailFont(12)
                            .foregroundStyle(palette.accent)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                trailing
            }
        }
        .accessibilityIdentifier("row.item.\(item.id)")
    }

    private var summary: some View {
        VStack(alignment: .leading, spacing: 3) {
            HStack(spacing: 6) {
                Text(ItemFormat.inline(item.title, interactive: false))
                    .cowtailFont(15, weight: .medium)
                    .foregroundStyle(palette.ink)
                    .lineLimit(2)
                if item.occurrenceCount > 1 {
                    CowtailStatusBadge(title: "×\(item.occurrenceCount)")
                }
                if item.maintenanceWindowID != nil, style == .history {
                    Image(systemName: "wrench.adjustable")
                        .font(.caption2)
                        .foregroundStyle(palette.mutedInk)
                        .accessibilityLabel("Recorded during a maintenance window")
                        .accessibilityIdentifier("glyph.item.maintenance.\(item.id)")
                }
            }

            if style == .needsYou || (style == .withHermes && item.latestUpdate == nil), let subtitle = item.subtitle {
                Text(subtitle)
                    .cowtailFont(12, design: .monospaced)
                    .foregroundStyle(palette.mutedInk)
                    .lineLimit(1)
            }

            Group {
                if showsRelativeTime {
                    TimelineView(.periodic(from: .now, by: 30)) { context in
                        meta(now: context.date)
                    }
                } else {
                    meta(now: .now)
                }
            }
            .cowtailFont(12)
            .foregroundStyle(palette.mutedInk)
            .lineLimit(2)
        }
    }

    private var showsRelativeTime: Bool {
        switch style {
        case .needsYou: item.investigationStep == nil && item.expiresAt != nil
        case .withHermes: item.latestUpdate != nil
        case .upcoming: item.snoozedUntil != nil
        case .history, .member: false
        }
    }

    @ViewBuilder
    private func meta(now: Date) -> some View {
        switch style {
        case .needsYou:
            Text("\(item.sourceName) · \(Text(needsYouStatus(now: now)).foregroundStyle(item.urgency.tint(palette)))")
        case .withHermes:
            if let update = item.latestUpdate {
                Text("\(Text("Hermes").foregroundStyle(palette.info)) \(update.text) · \(ItemFormat.age(of: update.at, now: now))")
            } else {
                Text("\(item.sourceName) · \(item.investigationStep?.label ?? item.shownStanding.title)")
            }
        case .upcoming:
            Text(item.snoozedUntil.map { ItemFormat.returnTime($0, now: now) } ?? item.state.rawValue)
        case .history:
            Text(
                [
                    item.subtitle ?? item.sourceName,
                    ItemFormat.time(item.createdAt),
                    item.resolvedAfter.map { ItemFormat.duration($0) },
                ]
                .compactMap { $0 }
                .joined(separator: " · ")
            )
        case .member:
            Text("\(item.subtitle ?? item.sourceName) · \(ItemFormat.time(item.createdAt))")
        }
    }

    private func needsYouStatus(now: Date) -> String {
        if let step = item.investigationStep {
            return step.label
        }
        if let expiresAt = item.expiresAt {
            return "expires in \(ItemFormat.age(of: now, now: expiresAt))"
        }
        return item.urgency.label
    }

    /// History ends a row with how the item ended.
    @ViewBuilder
    private var trailing: some View {
        if style == .history {
            if let outcome = item.outcome {
                CowtailStatusBadge(title: outcome.label, tint: outcome.tint(palette))
            } else {
                CowtailStatusBadge(title: item.stateLabel, tint: item.state.tint(palette))
            }
        }
    }
}

/// The row that stands for a whole incident in any section; it opens the incident.
struct IncidentRow: View {
    let incident: IncidentSummary

    @Environment(\.cowtailPalette) private var palette

    var body: some View {
        CowtailRouteLink(value: AppRoute.incident(incident.id)) {
            HStack(alignment: .top, spacing: 10) {
                ItemSourceIcon(symbol: "square.3.layers.3d", name: "Incident")
                VStack(alignment: .leading, spacing: 3) {
                    Text(incident.title)
                        .cowtailFont(15, weight: .medium)
                        .foregroundStyle(palette.ink)
                        .lineLimit(2)
                    incident.line(palette)
                        .cowtailFont(12)
                        .foregroundStyle(palette.mutedInk)
                }
            }
        }
        .accessibilityIdentifier("row.incident.\(incident.id)")
    }
}

/// Who sent it: the source's uploaded icon in a rounded square, or its symbol. VoiceOver reads it
/// as the source's display name, so a row starts with who sent it. An incident shows its own
/// symbol.
struct ItemSourceIcon: View {
    let iconURL: URL?
    let symbol: String
    let name: String
    /// The side at the default text size.
    var side: CGFloat = 40

    init(item: Item, side: CGFloat = 40) {
        self.init(iconURL: item.sourceIconURL, symbol: item.sourceSymbol, name: item.sourceName, side: side)
    }

    init(iconURL: URL? = nil, symbol: String, name: String, side: CGFloat = 40) {
        self.iconURL = iconURL
        self.symbol = symbol
        self.name = name
        self.side = side
    }

    @Environment(\.cowtailPalette) private var palette

    @ScaledMetric(relativeTo: .body) private var scale = 1.0

    var body: some View {
        let size = side * scale
        AsyncImage(url: iconURL) { phase in
            if let image = phase.image {
                labeled(image.resizable().scaledToFill(), identifier: "icon.source.image")
            } else {
                labeled(
                    Image(systemName: symbol)
                        .font(.system(size: size * 0.46, weight: .semibold))
                        .foregroundStyle(tint),
                    identifier: "icon.source.symbol"
                )
            }
        }
        .frame(width: size, height: size)
        .background(tint.opacity(0.13))
        .clipShape(.rect(cornerRadius: size * 0.32))
        .overlay { RoundedRectangle(cornerRadius: size * 0.32).strokeBorder(palette.border, lineWidth: 0.5) }
    }

    private var tint: Color {
        switch symbol {
        case "sparkles": .purple
        case "waveform.path.ecg": palette.warning
        case "house.fill": .teal
        case "shippingbox.fill", "externaldrive.fill": palette.info
        default: palette.mutedInk
        }
    }

    /// A loaded image has no accessibility of its own, so each phase is one image named for the source.
    private func labeled(_ icon: some View, identifier: String) -> some View {
        icon
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(name)
            .accessibilityAddTraits(.isImage)
            .accessibilityIdentifier(identifier)
    }
}

/// Runs an item's buttons wherever they show: the item page, a row's swipe actions and its
/// context menu. It holds what a button opens before the write: the snooze sheet, the reply
/// and note alerts, and a script's prompt.
struct ItemActions<Content: View>: View {
    let item: Item
    @ViewBuilder let content: (_ run: @escaping (ItemButton) -> Void) -> Content

    @Environment(CowtailStore.self) private var store
    @Environment(\.openURL) private var openURL
    @State private var isSnoozing = false
    @State private var isReplying = false
    @State private var replyText = ""
    @State private var noteAction: AlertHumanAction?
    @State private var noteText = ""
    @State private var confirming: RunbookScript?

    var body: some View {
        content(run)
            .sheet(isPresented: $isSnoozing) {
                SnoozeSheet(load: { try await store.snoozeOptions() }) { until in
                    Task { await store.perform(.snooze(until: until), on: item) }
                }
            }
            .alert("Reply", isPresented: $isReplying) {
                TextField("Reply", text: $replyText)
                Button("Send") {
                    let text = replyText.trimmingCharacters(in: .whitespacesAndNewlines)
                    replyText = ""
                    guard !text.isEmpty else { return }
                    Task { await store.perform(.reply(text), on: item) }
                }
                Button("Cancel", role: .cancel) {
                    replyText = ""
                }
            }
            .alert(
                noteAction.map(Self.title) ?? "",
                isPresented: Binding(get: { noteAction != nil }, set: {
                    if !$0 {
                        noteAction = nil
                    }
                })
            ) {
                TextField("Note (optional)", text: $noteText)
                if let action = noteAction {
                    Button(Self.title(action)) {
                        let note = noteText.trimmingCharacters(in: .whitespacesAndNewlines)
                        noteText = ""
                        Task { await store.perform(action, note: note.isEmpty ? nil : note, on: item) }
                    }
                }
                Button("Cancel", role: .cancel) {
                    noteText = ""
                }
            }
            .runbookConfirmation($confirming) { script in
                Task { await store.startRun(script, itemID: item.id) }
            }
    }

    private static func title(_ action: AlertHumanAction) -> String {
        switch action {
        case .markNoise: ItemButton.markNoise.title
        case .escalate: ItemButton.escalate.title
        case .retryInvestigation: ItemButton.retryInvestigation.title
        }
    }

    private func run(_ button: ItemButton) {
        switch button {
        case .approve:
            Task { await store.perform(.approve, on: item) }
        case .deny:
            Task { await store.perform(.deny, on: item) }
        case .ack:
            Task { await store.perform(.ack, on: item) }
        case .read:
            Task { await store.perform(.read, on: item) }
        case .snooze:
            isSnoozing = true
        case .unsnooze:
            Task { await store.perform(.unsnooze, on: item) }
        case .reply:
            isReplying = true
        case .choose(let option):
            Task { await store.perform(.choose(option), on: item) }
        case .open(let url):
            openURL(url)
        case .run(let script):
            if script.asksToConfirm {
                confirming = script
            } else {
                Task { await store.startRun(script, itemID: item.id) }
            }
        // The owner's call on an alert takes an optional note, as it always has.
        case .markNoise:
            noteAction = .markNoise
        case .escalate:
            noteAction = .escalate
        case .retryInvestigation:
            noteAction = .retryInvestigation
        }
    }
}

/// Keep a short row of named choices at the bottom of every reader. The action sheet
/// explains each choice and separates incident decisions from notification preferences.
struct ItemActionButtons: View {
    let item: Item?
    let message: MailboxMessage?
    @Environment(CowtailStore.self) private var store
    @Environment(\.cowtailPalette) private var palette
    @State private var showsActions = false
    @State private var pending: ItemButton?

    var body: some View {
        if let item {
            ItemActions(item: item) { run in
                // Opening the page reads the item, so only its row offers it.
                controls(ItemButton.buttons(for: item).filter { $0 != .read }, run: run)
            }
        } else {
            controls([], run: { _ in })
        }
    }

    private func controls(_ buttons: [ItemButton], run: @escaping (ItemButton) -> Void) -> some View {
        let primary = Array(buttons.filter { !$0.isAlertCall }.prefix(2))
        let more = buttons.count > primary.count || message != nil
        return ViewThatFits(in: .horizontal) {
            if primary.isEmpty, buttons.isEmpty, let message, message.workload == nil {
                HStack(spacing: 10) {
                    ReadToggle(message: message)
                        .accessibilityIdentifier("button.message.read")
                    MuteSenderButton(sender: message.sender)
                }
                .buttonStyle(.bordered)
                .controlSize(.large)
                .labelStyle(.titleOnly)
                .fixedSize()
            } else if !primary.isEmpty {
                HStack(spacing: 8) {
                    ForEach(primary) { action in
                        Button(role: action.role) { run(action) } label: {
                            Text(action.title)
                                .cowtailFont(15, weight: .semibold)
                                .frame(minWidth: 44, minHeight: 46)
                                .padding(.horizontal, 14)
                                .contentShape(.rect)
                        }
                        .buttonStyle(.plain)
                        .foregroundStyle(action.role == .destructive ? palette.accent : action == primary.first ? palette.canvas : palette.ink)
                        .background(action == primary.first && action.role == nil ? palette.ink : palette.surfaceRaised, in: Capsule())
                        .help(action.explanation)
                        .accessibilityHint(action.explanation)
                        .disabled(busy(action))
                        .accessibilityIdentifier(action.accessibilityIdentifier(itemID: item?.id ?? ""))
                    }
                    if more {
                        actionMenu("More")
                    }
                }
                .fixedSize()
            }
            actionMenu("Actions")
        }
        .frame(maxWidth: .infinity)
        .sheet(isPresented: $showsActions, onDismiss: {
            // Let the sheet finish closing before presenting Snooze, Face ID or the note prompt.
            defer { pending = nil }
            if let pending, buttons.contains(pending) {
                run(pending)
            }
        }) {
            NavigationStack {
                List {
                    group("Item", buttons.filter { !$0.isAlertCall })
                    group("Investigation", buttons.filter(\.isAlertCall))
                    if let message {
                        Section("Message") {
                            ReadToggle(message: message)
                                .accessibilityIdentifier("button.message.read")
                        }
                        Section {
                            if let workload = message.workload {
                                MuteWorkloadButton(sender: message.sender, workload: workload)
                            }
                            MuteSenderButton(sender: message.sender, style: .menu)
                        } header: {
                            Text("Notifications")
                        }
                        if let error = mailboxError(message) {
                            Text(error).foregroundStyle(palette.accent)
                        }
                    }
                }
                .listSectionSpacing(.compact)
                .navigationTitle("Actions")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .confirmationAction) { Button("Done") { showsActions = false } }
                }
            }
            .presentationDetents([.large])
        }
    }

    /// An Activity detail can be presented without a mailbox.
    @Environment(MailboxStore.self) private var mailbox: MailboxStore?

    private func mailboxError(_ message: MailboxMessage) -> String? {
        mailbox?.readErrors[message.id] ?? mailbox?.senderErrors[message.sender.slug]
    }

    private func actionMenu(_ title: String) -> some View {
        Button { showsActions = true } label: {
            Label(title, systemImage: "ellipsis")
                .cowtailFont(15, weight: .semibold)
                .frame(minWidth: 44, minHeight: 46)
                .padding(.horizontal, 14)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .background(palette.surfaceRaised, in: Capsule())
        .accessibilityIdentifier("button.reader.actions")
        .help("All actions")
    }

    @ViewBuilder
    private func group(_ title: String, _ buttons: [ItemButton]) -> some View {
        if let item, !buttons.isEmpty {
            Section(title) {
                ForEach(buttons) { action in
                    Button(role: action.role) {
                        pending = action
                        showsActions = false
                    } label: {
                        HStack(alignment: .firstTextBaseline, spacing: 12) {
                            Image(systemName: action.systemImage)
                                .frame(width: 23)
                                .accessibilityHidden(true)
                            Text(action.title).font(.body.weight(.medium))
                        }
                        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                        .contentShape(.rect)
                    }
                    .disabled(busy(action))
                    .accessibilityIdentifier(action.accessibilityIdentifier(itemID: item.id))
                }
            }
        }
    }

    private func busy(_ button: ItemButton) -> Bool {
        if case .run(let script) = button {
            return store.runbook.scriptsStarting.contains(script.id)
        }
        if let item, button.isAlertCall {
            return store.isPerformingAlertAction(on: item)
        }
        return false
    }
}

extension View {
    /// The script's prompt before it runs: Run, or Cancel.
    func runbookConfirmation(
        _ script: Binding<RunbookScript?>,
        run: @escaping (RunbookScript) -> Void
    ) -> some View {
        alert(
            script.wrappedValue?.name ?? "",
            isPresented: Binding(get: { script.wrappedValue != nil }, set: {
                if !$0 {
                    script.wrappedValue = nil
                }
            }),
            presenting: script.wrappedValue
        ) { shown in
            Button("Run", role: .destructive) { run(shown) }
            Button("Cancel", role: .cancel) {}
        } message: { shown in
            Text(shown.confirmText ?? "")
        }
    }
}
