import SwiftUI
#if canImport(UIKit)
import UIKit
#endif

/// The app's type: the system face for text, its monospaced design for commands, output and
/// identifiers. A size grows with the reader's text size through its text style.
enum CowtailTypography {
    static func sans(
        _ size: CGFloat,
        weight: Font.Weight = .regular,
        relativeTo textStyle: Font.TextStyle = .body
    ) -> Font {
        .system(size: scaled(size, relativeTo: textStyle), weight: weight)
    }

    static func mono(
        _ size: CGFloat,
        weight: Font.Weight = .regular,
        relativeTo textStyle: Font.TextStyle = .caption
    ) -> Font {
        .system(size: scaled(size, relativeTo: textStyle), weight: weight, design: .monospaced)
    }

    /// The size at the reader's text size. `ThemedRoot` redraws the app when that changes.
    private static func scaled(_ size: CGFloat, relativeTo textStyle: Font.TextStyle) -> CGFloat {
        #if canImport(UIKit)
        UIFontMetrics(forTextStyle: textStyle.uiKit).scaledValue(for: size)
        #else
        size
        #endif
    }
}

#if canImport(UIKit)
private extension Font.TextStyle {
    var uiKit: UIFont.TextStyle {
        switch self {
        case .largeTitle: .largeTitle
        case .title: .title1
        case .title2: .title2
        case .title3: .title3
        case .headline: .headline
        case .subheadline: .subheadline
        case .callout: .callout
        case .footnote: .footnote
        case .caption: .caption1
        case .caption2: .caption2
        default: .body
        }
    }
}
#endif

extension Font {
    static func cowtailSans(
        _ size: CGFloat,
        weight: Font.Weight = .regular,
        relativeTo textStyle: Font.TextStyle = .body
    ) -> Font {
        CowtailTypography.sans(size, weight: weight, relativeTo: textStyle)
    }

    static func cowtailMono(
        _ size: CGFloat,
        weight: Font.Weight = .regular,
        relativeTo textStyle: Font.TextStyle = .caption
    ) -> Font {
        CowtailTypography.mono(size, weight: weight, relativeTo: textStyle)
    }
}
