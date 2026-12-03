import SwiftUI

/// The app's type: the system face for text, its monospaced design for commands, output and
/// identifiers. A size is the size at the default text size and grows with the reader's.
enum CowtailTypography {
    /// The text style a size grows with: the one whose default size is nearest.
    static func textStyle(for size: CGFloat) -> Font.TextStyle {
        switch size {
        case ..<11.5: .caption2
        case ..<12.5: .caption
        case ..<13.5: .footnote
        case ..<15.5: .subheadline
        case ..<16.5: .callout
        case ..<19: .body
        case ..<21: .title3
        case ..<25: .title2
        case ..<31: .title
        default: .largeTitle
        }
    }
}

/// Sets the system font at `size`, scaled to the reader's text size. A change of text size
/// redraws the text where it stands; no view is replaced.
private struct CowtailFont: ViewModifier {
    @ScaledMetric private var size: CGFloat
    let weight: Font.Weight
    let design: Font.Design

    init(size: CGFloat, weight: Font.Weight, design: Font.Design) {
        _size = ScaledMetric(wrappedValue: size, relativeTo: CowtailTypography.textStyle(for: size))
        self.weight = weight
        self.design = design
    }

    func body(content: Content) -> some View {
        content.font(.system(size: size, weight: weight, design: design))
    }
}

extension View {
    func cowtailFont(_ size: CGFloat, weight: Font.Weight = .regular, design: Font.Design = .default) -> some View {
        modifier(CowtailFont(size: size, weight: weight, design: design))
    }
}
