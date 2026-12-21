import Charts
import SwiftUI

/// The alert's own metric, labelled with the expression drawn: a line per series over a dashed
/// threshold rule and a shaded firing band. Hidden while the server has no graph for the item.
struct ItemGraphSection: View {
    let itemID: String
    var memoryNode: String?
    @State private var attempted = false

    @Environment(CowtailStore.self) private var store
    @Environment(\.cowtailPalette) private var palette
    @State private var range: ItemGraphRange = .sixHours

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if let graph = store.graphs[itemID], graph.range == range {
                HStack {
                    if let memory = graph.memory {
                        Text(ItemFormat.percent(memory.usedPercent / 100))
                            .cowtailFont(24, weight: .bold)
                            .monospacedDigit()
                        Text("memory used")
                            .cowtailFont(14, weight: .medium)
                            .foregroundStyle(palette.mutedInk)
                    } else {
                        Text(graph.metricTitle)
                            .cowtailFont(16, weight: .semibold)
                    }
                    Spacer(minLength: 0)
                    rangeControl
                }
                .padding(.top, 12)
                if let memory = graph.memory {
                    HStack {
                        if let available = memory.availableBytes {
                            label("\(ItemFormat.bytes(available)) available", palette.mutedInk)
                        }
                        Spacer()
                        label("Sampled \(ItemFormat.when(memory.sampledAt))", palette.mutedInk)
                    }
                }
                chart(graph)
                HStack(spacing: 8) {
                    label(ItemFormat.when(graph.from, now: graph.to), palette.mutedInk)
                    Spacer(minLength: 0)
                    if graph.memory != nil, let threshold = graph.thresholdText {
                        label("Threshold \(threshold)%", palette.warning)
                        Spacer(minLength: 0)
                    } else if let text = graph.firingText {
                        label(text, palette.mutedInk)
                    }
                    label(ItemFormat.when(graph.to, now: graph.to), palette.mutedInk)
                }
                .padding(.bottom, 8)
                .accessibilityHidden(true)
                if graph.memory == nil {
                    DisclosureGroup("Metric query") {
                        Text(graph.query)
                            .cowtailFont(12, design: .monospaced)
                            .textSelection(.enabled)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    .cowtailFont(13)
                    .foregroundStyle(palette.mutedInk)
                }
                if let memory = graph.memory, !memory.consumers.isEmpty {
                    Text("Top memory consumers")
                        .cowtailFont(15, weight: .semibold)
                        .padding(.top, 8)
                        .padding(.bottom, 4)
                        .accessibilityAddTraits(.isHeader)
                    ForEach(memory.consumers, id: \.pod) { consumer in
                        HStack {
                            Text(consumer.pod)
                                .cowtailFont(13, design: .monospaced)
                                .textSelection(.enabled)
                            Spacer()
                            Text(ItemFormat.bytes(consumer.bytes))
                                .cowtailFont(14, weight: .medium)
                                .monospacedDigit()
                                .fixedSize()
                        }
                        .padding(.vertical, 6)
                        .accessibilityElement(children: .combine)
                    }
                }
            } else if attempted, let memoryNode {
                Label("Memory data unavailable for \(memoryNode)", systemImage: "chart.xyaxis.line")
                    .cowtailFont(14)
                    .foregroundStyle(palette.mutedInk)
                    .padding(.top, 14)
                rangeControl
            } else {
                // An empty stack never appears, and its task would never load the graph.
                Color.clear.frame(height: 0).accessibilityHidden(true)
            }
        }
        // Reloads with the range, and every 30 seconds while open, as the item does.
        .task(id: range) {
            attempted = false
            while !Task.isCancelled {
                await store.loadGraph(itemID: itemID, range: range)
                guard !Task.isCancelled else { return }
                attempted = true
                try? await Task.sleep(for: .seconds(30))
            }
        }
    }

    /// The mockup's small segmented control; the system one crowds out a long expression. Each
    /// segment draws small and still takes a 44 × 44 pt hit area.
    private var rangeControl: some View {
        HStack(spacing: 0) {
            ForEach(ItemGraphRange.allCases, id: \.self) { option in
                Button {
                    guard option != range else { return }
                    attempted = false
                    range = option
                } label: {
                    Text(option.rawValue)
                        .cowtailFont(12, weight: option == range ? .semibold : .regular).monospacedDigit()
                        .foregroundStyle(option == range ? palette.ink : palette.mutedInk)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 4)
                        .background(
                            option == range ? palette.surfaceRaised : .clear,
                            in: RoundedRectangle(cornerRadius: 6, style: .continuous)
                        )
                        .frame(minWidth: 44, minHeight: 44)
                        .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(option == range ? .isSelected : [])
                .accessibilityIdentifier("button.graph-range.\(option.rawValue)")
            }
        }
        .fixedSize()
    }

    private func chart(_ graph: ItemGraph) -> some View {
        let plot = Chart {
            if let firing = graph.firing {
                RectangleMark(
                    xStart: .value("Time", max(firing.start, graph.from)),
                    xEnd: .value("Time", min(firing.end ?? graph.to, graph.to))
                )
                .foregroundStyle(palette.warning.opacity(0.09))
            }
            if let threshold = graph.threshold {
                RuleMark(y: .value("Threshold", threshold.value))
                    .foregroundStyle(palette.warning)
                    .lineStyle(StrokeStyle(lineWidth: 1, dash: [4, 4]))
                    .annotation(position: .top, alignment: .leading) {
                        if graph.memory == nil, let text = graph.thresholdText {
                            label(text, palette.warning)
                        }
                    }
            }
            ForEach(Array(graph.series.enumerated()), id: \.offset) { index, series in
                ForEach(series.points, id: \.at) { point in
                    LineMark(x: .value("Time", point.at), y: .value("Value", point.value))
                        .foregroundStyle(by: .value("Series", index))
                        .lineStyle(StrokeStyle(lineWidth: 2, lineJoin: .round))
                }
            }
        }
        .chartForegroundStyleScale(range: [palette.info])
        .chartLegend(.hidden)
        .chartXScale(domain: graph.from...graph.to)
        .chartXAxis(.hidden)
        .chartYAxis {
            if graph.memory != nil {
                AxisMarks(position: .trailing, values: [0, 50, 100]) { tick in
                    AxisGridLine()
                    AxisValueLabel {
                        if let value = tick.as(Double.self) {
                            Text(ItemFormat.percent(value / 100))
                        }
                    }
                }
            }
        }
        .frame(height: graph.memory == nil ? 120 : 92)
        .padding(.top, 8)
        .padding(.bottom, 4)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(
            [graph.memory == nil ? graph.metricTitle : "Memory usage in percent", graph.thresholdText, graph.firingText].compactMap(\.self).joined(separator: ", ")
        )
        .accessibilityIdentifier("chart.item.graph")
        return Group {
            if graph.memory != nil {
                plot.chartYScale(domain: 0.0...100.0)
            } else {
                plot
            }
        }
    }

    private func label(_ text: String, _ tint: Color) -> some View {
        Text(text)
            .cowtailFont(12).monospacedDigit()
            .foregroundStyle(tint)
    }
}
