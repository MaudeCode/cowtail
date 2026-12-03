import SwiftUI

/// One active filter of a list. Tapping its chip removes it.
struct FilterChip: Identifiable {
    let key: String
    let title: String
    let remove: () -> Void

    var id: String { key }
}

/// A list's active filters, as its first row. Nothing shows while there are none.
struct FilterChips: View {
    /// Names the list in each chip's identifier: `chip.<list>.<key>`.
    let list: String
    let chips: [FilterChip]

    @Environment(\.cowtailPalette) private var palette

    var body: some View {
        if !chips.isEmpty {
            FlowLayout(spacing: 6) {
                ForEach(chips) { chip in
                    Button(action: chip.remove) {
                        HStack(spacing: 4) {
                            Text(chip.title)
                            Image(systemName: "xmark").font(.system(.caption2, weight: .bold))
                        }
                        .font(.cowtailMono(11, weight: .medium, relativeTo: .caption))
                        .foregroundStyle(palette.ink)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 4)
                        .overlay(Capsule().stroke(palette.border, lineWidth: 1))
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Remove filter \(chip.title)")
                    .accessibilityIdentifier("chip.\(list).\(chip.key)")
                }
            }
            .listRowBackground(Color.clear)
            .listRowInsets(EdgeInsets(top: 0, leading: 4, bottom: 0, trailing: 4))
        }
    }
}
