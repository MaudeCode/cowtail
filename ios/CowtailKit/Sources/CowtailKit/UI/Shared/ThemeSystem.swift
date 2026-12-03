import SwiftUI

enum ThemeAppearance: String, CaseIterable, Identifiable {
    case system
    case light
    case dark

    var id: String { rawValue }

    var title: String {
        switch self {
        case .system:
            return "System"
        case .light:
            return "Light"
        case .dark:
            return "Dark"
        }
    }

    var colorScheme: ColorScheme? {
        switch self {
        case .system:
            return nil
        case .light:
            return .light
        case .dark:
            return .dark
        }
    }
}

enum ThemeStyle: String, CaseIterable, Identifiable {
    case cowtail
    case graphite

    var id: String { rawValue }

    var title: String {
        switch self {
        case .cowtail:
            return "Cowtail"
        case .graphite:
            return "Graphite"
        }
    }
}

/// A theme's colours. The interface is neutral: `canvas` behind lists, `surface` for the reading
/// pane, `surfaceRaised` for a card, a selected row, an avatar or a chip. Colour carries meaning:
/// `accent` marks unread and failure, `success` handled, `warning` waiting on the owner, `info`
/// in progress.
struct ThemePalette {
    let canvas: Color
    let surface: Color
    let surfaceRaised: Color
    let border: Color
    let ink: Color
    let mutedInk: Color
    let accent: Color
    let accentSoft: Color
    let success: Color
    let warning: Color
    let info: Color
}

struct ThemeDefinition {
    let style: ThemeStyle
    let title: String
    let lightPalette: ThemePalette
    let darkPalette: ThemePalette

    func palette(for colorScheme: ColorScheme) -> ThemePalette {
        colorScheme == .dark ? darkPalette : lightPalette
    }
}

enum ThemeCatalog {
    static func definition(for style: ThemeStyle) -> ThemeDefinition {
        switch style {
        case .cowtail:
            return ThemeDefinition(
                style: .cowtail,
                title: "Cowtail",
                lightPalette: ThemePalette(
                    canvas: Color(red: 0.949, green: 0.949, blue: 0.957),
                    surface: Color.white,
                    surfaceRaised: Color(red: 0.898, green: 0.898, blue: 0.918),
                    border: Color.black.opacity(0.09),
                    ink: Color(red: 0.07, green: 0.07, blue: 0.09),
                    mutedInk: Color(red: 0.42, green: 0.42, blue: 0.46),
                    accent: Color(red: 0.80, green: 0.16, blue: 0.20),
                    accentSoft: Color(red: 0.80, green: 0.16, blue: 0.20).opacity(0.10),
                    success: Color(red: 0.13, green: 0.55, blue: 0.29),
                    warning: Color(red: 0.72, green: 0.45, blue: 0.0),
                    info: Color(red: 0.15, green: 0.42, blue: 0.82)
                ),
                darkPalette: ThemePalette(
                    canvas: Color(red: 0.043, green: 0.043, blue: 0.051),
                    surface: Color(red: 0.082, green: 0.082, blue: 0.094),
                    surfaceRaised: Color(red: 0.137, green: 0.137, blue: 0.153),
                    border: Color.white.opacity(0.09),
                    ink: Color(red: 0.95, green: 0.95, blue: 0.96),
                    mutedInk: Color(red: 0.60, green: 0.60, blue: 0.64),
                    accent: Color(red: 0.90, green: 0.28, blue: 0.30),
                    accentSoft: Color(red: 0.90, green: 0.28, blue: 0.30).opacity(0.14),
                    success: Color(red: 0.27, green: 0.75, blue: 0.45),
                    warning: Color(red: 0.96, green: 0.68, blue: 0.20),
                    info: Color(red: 0.36, green: 0.60, blue: 0.96)
                )
            )
        case .graphite:
            return ThemeDefinition(
                style: .graphite,
                title: "Graphite",
                lightPalette: ThemePalette(
                    canvas: Color(red: 0.95, green: 0.96, blue: 0.98),
                    surface: Color.white.opacity(0.94),
                    surfaceRaised: Color.white,
                    border: Color.black.opacity(0.08),
                    ink: Color(red: 0.10, green: 0.12, blue: 0.15),
                    mutedInk: Color(red: 0.32, green: 0.36, blue: 0.42),
                    accent: Color(red: 0.29, green: 0.50, blue: 0.88),
                    accentSoft: Color(red: 0.80, green: 0.86, blue: 0.98).opacity(0.12),
                    success: Color(red: 0.25, green: 0.65, blue: 0.53),
                    warning: Color(red: 0.82, green: 0.57, blue: 0.15),
                    info: Color(red: 0.29, green: 0.50, blue: 0.88)
                ),
                darkPalette: ThemePalette(
                    canvas: Color(red: 0.04, green: 0.05, blue: 0.07),
                    surface: Color(red: 0.09, green: 0.11, blue: 0.14).opacity(0.98),
                    surfaceRaised: Color(red: 0.13, green: 0.16, blue: 0.20).opacity(0.98),
                    border: Color.white.opacity(0.07),
                    ink: Color(red: 0.92, green: 0.94, blue: 0.98),
                    mutedInk: Color(red: 0.71, green: 0.76, blue: 0.84),
                    accent: Color(red: 0.44, green: 0.62, blue: 0.98),
                    accentSoft: Color(red: 0.13, green: 0.17, blue: 0.25).opacity(0.18),
                    success: Color(red: 0.34, green: 0.78, blue: 0.63),
                    warning: Color(red: 0.84, green: 0.63, blue: 0.18),
                    info: Color(red: 0.44, green: 0.62, blue: 0.98)
                )
            )
        }
    }
}

@MainActor
final class ThemeSettings: ObservableObject {
    @Published var appearancePreference: ThemeAppearance {
        didSet {
            defaults.set(appearancePreference.rawValue, forKey: appearancePreferenceKey)
        }
    }

    @Published var themeStyle: ThemeStyle {
        didSet {
            defaults.set(themeStyle.rawValue, forKey: themeStyleKey)
        }
    }

    private let defaults: UserDefaults
    private let appearancePreferenceKey = "themeAppearancePreference"
    private let themeStyleKey = "themeStylePreference"

    init(defaults: UserDefaults = .cowtail) {
        self.defaults = defaults
        self.appearancePreference = ThemeAppearance(rawValue: defaults.string(forKey: appearancePreferenceKey) ?? "") ?? .system
        self.themeStyle = ThemeStyle(rawValue: defaults.string(forKey: themeStyleKey) ?? "") ?? .cowtail
    }

    func palette(for colorScheme: ColorScheme) -> ThemePalette {
        ThemeCatalog.definition(for: themeStyle).palette(for: colorScheme)
    }
}

private struct CowtailPaletteKey: EnvironmentKey {
    static let defaultValue = ThemeCatalog.definition(for: .cowtail).darkPalette
}

extension EnvironmentValues {
    var cowtailPalette: ThemePalette {
        get { self[CowtailPaletteKey.self] }
        set { self[CowtailPaletteKey.self] = newValue }
    }
}

struct ThemedRoot<Content: View>: View {
    @EnvironmentObject private var themeSettings: ThemeSettings
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @ViewBuilder let content: () -> Content

    var body: some View {
        content()
            .environment(\.cowtailPalette, themeSettings.palette(for: colorScheme))
            // Sizes are scaled when a font is made, so a new text size redraws the app.
            .id(dynamicTypeSize)
    }
}
