import SwiftUI

/// Cowtail mobile design language (docs/mockups/app-rewrite.html):
/// - Neutral surfaces: lists sit on the canvas, a page being read on the lighter surface.
/// - Colour carries meaning only: unread, needs you, in progress, handled.
/// - The system face for text; monospace only for commands, output and identifiers.
/// - A section is a plain heading over rows split by hairlines. Cards hold a status or a result.
/// - Reuse the shared rows, chips, headers and buttons instead of restyling a screen.
enum CowtailDesignGuide {
    static let cardCornerRadius: CGFloat = 16
    static let cardPadding: CGFloat = 14
    static let pageHorizontalPadding: CGFloat = 20
    /// The widest a page of text runs, so a line stays readable on an unfolded screen.
    static let readingWidth: CGFloat = 680
    static let pageHeaderFontSize: CGFloat = 30
}
