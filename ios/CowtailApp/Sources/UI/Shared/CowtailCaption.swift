import SwiftUI

/// A small muted label over a value or a block.
struct CowtailCaption: View {
    @Environment(\.cowtailPalette) private var palette

    let text: String
    var tint: Color?

    var body: some View {
        Text(text)
            .font(.cowtailSans(13, weight: .medium, relativeTo: .footnote))
            .foregroundStyle(tint ?? palette.mutedInk)
    }
}
