import SwiftUI

/// The app's background: the canvas behind a list, the lighter surface behind a page being read.
struct CowtailCanvas<Content: View>: View {
    @Environment(\.cowtailPalette) private var palette
    var isPage = false
    @ViewBuilder let content: () -> Content

    var body: some View {
        ZStack {
            (isPage ? palette.surface : palette.canvas)
                .ignoresSafeArea()
            content()
        }
        .font(.cowtailSans(16, relativeTo: .body))
        .foregroundStyle(palette.ink)
    }
}
