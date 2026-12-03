import SwiftUI

/// A raised block for a status or a result. Sections and rows are never boxed.
struct CowtailCard<Content: View>: View {
    @Environment(\.cowtailPalette) private var palette
    @ViewBuilder let content: () -> Content

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            content()
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(CowtailDesignGuide.cardPadding)
        .background(
            palette.surfaceRaised,
            in: RoundedRectangle(cornerRadius: CowtailDesignGuide.cardCornerRadius, style: .continuous)
        )
    }
}
