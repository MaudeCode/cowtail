import SwiftUI

/// A section's heading, with a count or a control at its trailing edge.
struct CowtailSectionHeader<Accessory: View>: View {
    @Environment(\.cowtailPalette) private var palette

    let title: String
    var detail: String?
    /// What the section is for, behind a question mark beside its title.
    var help: String?
    /// A `List` section's header, which the list spaces itself.
    var isInList = false
    let accessory: Accessory

    init(
        title: String,
        detail: String? = nil,
        help: String? = nil,
        isInList: Bool = false,
        @ViewBuilder accessory: () -> Accessory
    ) {
        self.title = title
        self.detail = detail
        self.help = help
        self.isInList = isInList
        self.accessory = accessory()
    }

    var body: some View {
        HStack(alignment: .firstTextBaseline) {
            Text(title)
                .cowtailFont(15, weight: .semibold)
                .foregroundStyle(palette.ink)
                .accessibilityAddTraits(.isHeader)
                .accessibilityIdentifier("section.\(title)")
            if let help {
                CowtailHelp(topic: title.lowercased(), text: help)
            }
            Spacer()
            if let detail, !detail.isEmpty {
                Text(detail)
                    .cowtailFont(13)
                    .foregroundStyle(palette.mutedInk)
                    .accessibilityIdentifier("section.\(title).detail")
            }
            accessory
        }
        .padding(.top, isInList ? 0 : 24)
        .padding(.bottom, isInList ? 0 : 6)
    }
}

extension CowtailSectionHeader where Accessory == EmptyView {
    init(title: String, detail: String? = nil, isInList: Bool = false) {
        self.init(title: title, detail: detail, isInList: isInList) { EmptyView() }
    }
}

extension Section where Parent == CowtailSectionHeader<EmptyView>, Footer == EmptyView, Content: View {
    /// A system section under Cowtail's header, its count or detail at the trailing edge.
    init(_ title: String, detail: String? = nil, @ViewBuilder content: () -> Content) {
        self.init(content: content) {
            CowtailSectionHeader(title: title, detail: detail, isInList: true)
        }
    }
}

/// A row under a section header: rows are split by hairlines, never boxed.
private struct CowtailRowModifier: ViewModifier {
    @Environment(\.cowtailPalette) private var palette
    var padding: CGFloat = 11

    func body(content: Content) -> some View {
        content
            .padding(.vertical, padding)
            .frame(maxWidth: .infinity, alignment: .leading)
            .overlay(alignment: .bottom) {
                Rectangle()
                    .fill(palette.border)
                    .frame(height: 0.5)
            }
    }
}

extension View {
    /// Put the hit area on the label itself so UIKit and VoiceOver measure the same button.
    func cowtailHitTarget() -> some View {
        frame(minWidth: 44, minHeight: 44).contentShape(.rect)
    }

    /// `padding` is smaller for a row whose control is already 44 pt tall.
    func cowtailRow(padding: CGFloat = 11) -> some View {
        modifier(CowtailRowModifier(padding: padding))
    }
}

/// One label and its value on a row, the value muted unless tinted.
struct CowtailKeyValueRow: View {
    @Environment(\.cowtailPalette) private var palette

    let key: String
    let value: String
    var tint: Color?

    var body: some View {
        HStack {
            Text(key).cowtailFont(15).lineLimit(1)
            Spacer()
            Text(value)
                .cowtailFont(15)
                .monospacedDigit()
                .foregroundStyle(tint ?? palette.mutedInk)
        }
        .cowtailRow()
    }
}

/// A link to a page outside the app: a chip at least 44 pt tall, where several sit side by side.
struct CowtailLinkRow: View {
    @Environment(\.cowtailPalette) private var palette

    let title: String
    let url: URL

    var body: some View {
        Link(destination: url) {
            HStack(spacing: 6) {
                Text(title).cowtailFont(15, weight: .medium)
                Image(systemName: "arrow.up.right").font(.caption.weight(.semibold))
            }
            .foregroundStyle(palette.ink)
            .padding(.horizontal, 14)
            .frame(minHeight: 44)
            .background(palette.surfaceRaised, in: Capsule())
            .contentShape(.capsule)
        }
    }
}

/// Every in-content action is an icon with an accessible name, in a system button style with a hit
/// area of at least 44 × 44 pt. The glyph follows the body text style, so Dynamic Type scales it.
struct CowtailIconButton: View {
    enum Style {
        /// A glass circle: the item action area, a row's control.
        case bordered
        /// The ink-filled circle, for the one answer a screen leads with, such as Approve.
        case prominent
        /// A bare glyph, inline with a header or in a navigation bar.
        case borderless
    }

    @Environment(\.cowtailPalette) private var palette

    let title: String
    let systemImage: String
    var role: ButtonRole?
    var style = Style.bordered
    var isBusy = false
    let action: () -> Void

    /// Apple's minimum hit target.
    private static let minimumSide: CGFloat = 44
    /// The glyph's square inside a bordered circle; the style's padding brings the circle to 44 pt.
    @ScaledMetric(relativeTo: .body) private var glyphSide: CGFloat = 30

    var body: some View {
        styled(
            Button(role: role, action: action) {
                // The glyph stays laid out under the spinner, so busy keeps the button's size.
                Image(systemName: systemImage)
                    .font(.body.weight(.semibold))
                    .opacity(isBusy ? 0 : 1)
                    .overlay {
                        if isBusy {
                            ProgressView()
                        }
                    }
                    .frame(
                        minWidth: style == .borderless ? Self.minimumSide : glyphSide,
                        minHeight: style == .borderless ? Self.minimumSide : glyphSide
                    )
                    .contentShape(.rect)
            }
        )
        .frame(minWidth: Self.minimumSide, minHeight: Self.minimumSide)
        .contentShape(.rect)
        // A crowded row never squeezes the circle into its neighbour.
        .fixedSize()
        .disabled(isBusy)
        .accessibilityLabel(title)
        .help(title)
    }

    /// A prominent control fills with ink. A glass or bare one draws in ink, or in the accent for
    /// a destructive role, which these styles do not colour on their own.
    @ViewBuilder
    private func styled(_ button: Button<some View>) -> some View {
        let tint = role == .destructive ? palette.accent : palette.ink
        switch style {
        case .bordered:
            button
                .buttonStyle(.glass)
                .buttonBorderShape(.circle)
                .foregroundStyle(tint)
        case .prominent:
            button
                .buttonStyle(.glassProminent)
                .buttonBorderShape(.circle)
                .tint(palette.ink)
                .foregroundStyle(palette.canvas)
        case .borderless:
            button
                .buttonStyle(.borderless)
                .tint(tint)
        }
    }
}

/// What a setting does, behind a question mark beside its name, so its row holds no sentence.
struct CowtailHelp: View {
    /// The setting, as the button's name says it: "About quiet hours".
    let topic: String
    let text: String

    @State private var isShown = false

    var body: some View {
        CowtailIconButton(title: "About \(topic)", systemImage: "questionmark.circle", style: .borderless) {
            isShown = true
        }
        .opacity(0.55)
        .popover(isPresented: $isShown) {
            Text(text)
                .cowtailFont(15)
                .fixedSize(horizontal: false, vertical: true)
                .frame(width: 260, alignment: .leading)
                .padding(16)
                .presentationCompactAdaptation(.popover)
                .accessibilityIdentifier("text.help")
        }
    }
}
