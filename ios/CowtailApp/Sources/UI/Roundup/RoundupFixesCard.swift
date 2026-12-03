import SwiftUI

private struct RoundupScopeBadge: View {
    let scope: FixScope

    var body: some View {
        Text(scope.label)
            .font(.cowtailSans(12, weight: .medium, relativeTo: .caption).monospacedDigit())
            .foregroundStyle(scope.tint)
            .padding(.horizontal, 10)
            .padding(.vertical, 5)
            .background(scope.tint.opacity(0.14), in: Capsule())
    }
}

struct RoundupFixesCard: View {
    @Environment(\.cowtailPalette) private var palette
    let fixes: [AlertFix]

    var body: some View {
        CowtailCard {
            CowtailSectionHeader(title: "Fixes Applied", detail: "\(fixes.count)")

            ForEach(Array(fixes.sorted(by: { $0.timestamp < $1.timestamp }).enumerated()), id: \.element.id) { index, fix in
                VStack(alignment: .leading, spacing: 6) {
                    HStack {
                        RoundupScopeBadge(scope: fix.scope)

                        Spacer()

                        CowtailCaption(text: fix.timestamp.formatted(date: .abbreviated, time: .shortened))
                    }

                    Text(fix.description)
                        .font(.cowtailSans(13, weight: .semibold, relativeTo: .footnote))
                        .foregroundStyle(palette.ink)

                    if !fix.rootCause.isEmpty {
                        Text(fix.rootCause)
                            .font(.cowtailSans(13, relativeTo: .footnote))
                            .foregroundStyle(.secondary)
                    }
                }

                if index < fixes.count - 1 {
                    Divider()
                }
            }
        }
        .accessibilityIdentifier("card.roundup.fixes")
    }
}
