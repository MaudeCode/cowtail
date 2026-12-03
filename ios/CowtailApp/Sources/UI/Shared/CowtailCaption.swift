import SwiftUI

/// A small muted label over a value or a block.
struct CowtailCaption: View {
    @Environment(\.cowtailPalette) private var palette

    let text: String
    var tint: Color?

    var body: some View {
        Text(text)
            .cowtailFont(13, weight: .medium)
            .foregroundStyle(tint ?? palette.mutedInk)
    }
}
