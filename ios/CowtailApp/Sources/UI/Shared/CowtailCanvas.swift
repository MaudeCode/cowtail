import SwiftUI

extension EnvironmentValues {
    /// Keep changes to the list, selection and reading pane on the same curve.
    var cowtailMotion: Animation? {
        accessibilityReduceMotion ? nil : .smooth(duration: 0.24)
    }
}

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
        .cowtailFont(16)
        .foregroundStyle(palette.ink)
    }
}
