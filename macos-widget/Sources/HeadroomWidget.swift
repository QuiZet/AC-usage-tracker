import AppKit
import SwiftUI
import WidgetKit

struct Entry: TimelineEntry {
    let date: Date
    let snapshot: Snapshot?
}

struct Provider: TimelineProvider {
    func placeholder(in context: Context) -> Entry {
        Entry(date: Date(), snapshot: .sample)
    }

    func getSnapshot(in context: Context, completion: @escaping (Entry) -> Void) {
        if context.isPreview {
            completion(Entry(date: Date(), snapshot: .sample))
            return
        }
        Task { completion(Entry(date: Date(), snapshot: await SnapshotLoader.load())) }
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<Entry>) -> Void) {
        Task {
            let snapshot = await SnapshotLoader.load()
            // Retry sooner while the app is not answering.
            let next = Date().addingTimeInterval(snapshot == nil ? 120 : 300)
            completion(Timeline(entries: [Entry(date: Date(), snapshot: snapshot)], policy: .after(next)))
        }
    }
}

@main
struct HeadroomWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "app.headroom.desktop.widget.usage", provider: Provider()) { entry in
            WidgetView(entry: entry)
                .containerBackground(.background, for: .widget)
                .widgetURL(URL(string: "headroom://open"))
        }
        .configurationDisplayName("Headroom")
        .description("How much of your ChatGPT, Claude, Gemini and OpenRouter usage is left.")
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge])
    }
}

// MARK: - Views

struct WidgetView: View {
    @Environment(\.widgetFamily) private var family
    let entry: Entry

    var body: some View {
        if let sources = entry.snapshot?.sources, !sources.isEmpty {
            switch family {
            case .systemSmall: SmallView(sources: Array(sources.prefix(2)))
            case .systemMedium: ListView(sources: Array(sources.prefix(3)))
            default: ListView(sources: Array(sources.prefix(7)))
            }
        } else {
            VStack(spacing: 6) {
                Image(systemName: "gauge.with.dots.needle.33percent").font(.title2).foregroundStyle(.secondary)
                Text(entry.snapshot == nil ? "Open Headroom" : "Nothing connected")
                    .font(.footnote.weight(.semibold))
                Text(entry.snapshot == nil ? "The app needs to be running." : "Connect something in the app.")
                    .font(.caption2).foregroundStyle(.secondary).multilineTextAlignment(.center)
            }
        }
    }
}

struct SmallView: View {
    let sources: [Source]

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            ForEach(sources) { source in
                HStack(spacing: 8) {
                    Gauge(source: source, size: 38)
                    VStack(alignment: .leading, spacing: 1) {
                        Text(source.name).font(.footnote.weight(.semibold)).lineLimit(1)
                        Detail(source: source)
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
    }
}

struct ListView: View {
    let sources: [Source]

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(sources) { source in
                HStack(spacing: 10) {
                    Gauge(source: source, size: 34)
                    VStack(alignment: .leading, spacing: 1) {
                        Text(source.name).font(.footnote.weight(.semibold)).lineLimit(1)
                        Detail(source: source)
                    }
                    Spacer(minLength: 4)
                    Trailing(source: source)
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
}

/// The line under the name: when the limit resets, or today's spend.
struct Detail: View {
    let source: Source

    var body: some View {
        Group {
            if let meter = source.headline {
                if let reset = meter.resetDate, reset > Date() {
                    Text("\(meter.label) · resets in \(reset, style: .relative)")
                } else {
                    Text(meter.label)
                }
            } else if let spend = source.spend {
                Text("\(money(spend.today)) today")
            } else {
                Text(source.status == "loading" ? "Checking…" : "No data")
            }
        }
        .font(.caption2)
        .foregroundStyle(.secondary)
        .lineLimit(1)
    }
}

/// Right-hand column in the list layouts: the second meter, or the money figure.
struct Trailing: View {
    let source: Source

    var body: some View {
        VStack(alignment: .trailing, spacing: 1) {
            if let headline = source.headline,
               let other = source.meters.first(where: { $0.key != headline.key }) {
                Text("\(Int(other.usedPct.rounded()))%").font(.footnote.weight(.semibold)).monospacedDigit()
                Text(other.label).font(.caption2).foregroundStyle(.secondary).lineLimit(1)
            } else if let balance = source.balance {
                Text(money(balance.remaining)).font(.footnote.weight(.semibold)).monospacedDigit()
                Text("left").font(.caption2).foregroundStyle(.secondary)
            } else if let spend = source.spend {
                Text(money(spend.month)).font(.footnote.weight(.semibold)).monospacedDigit()
                Text("this month").font(.caption2).foregroundStyle(.secondary)
            }
        }
    }
}

/// A ring showing how much is used, with the number (or the provider's initial) inside.
struct Gauge: View {
    let source: Source
    let size: CGFloat

    private var used: Double? {
        source.headline?.usedPct ?? source.balance?.usedPct
    }

    var body: some View {
        ZStack {
            Circle().stroke(Color.primary.opacity(0.12), lineWidth: 4)
            if let used {
                Circle()
                    .trim(from: 0, to: min(1, max(0, used / 100)))
                    .stroke(levelColor(used), style: StrokeStyle(lineWidth: 4, lineCap: .round))
                    .rotationEffect(.degrees(-90))
            }
            if let pct = source.headline?.usedPct {
                Text("\(Int(pct.rounded()))").font(.system(size: size * 0.34, weight: .semibold)).monospacedDigit()
            } else {
                Text(source.balance != nil || source.spend != nil ? "$" : "–")
                    .font(.system(size: size * 0.36, weight: .semibold))
                    .foregroundStyle(providerColor(source.provider))
            }
        }
        .frame(width: size, height: size)
        .opacity(source.stale ? 0.55 : 1)
        .overlay(alignment: .bottomTrailing) {
            Circle().fill(providerColor(source.provider)).frame(width: 9, height: 9)
                .overlay(Circle().stroke(Color(nsColor: .windowBackgroundColor), lineWidth: 1.5))
        }
    }
}

// MARK: - Helpers

func levelColor(_ usedPct: Double) -> Color {
    if usedPct >= 90 { return Color(red: 0.95, green: 0.40, blue: 0.36) }
    if usedPct >= 75 { return Color(red: 0.94, green: 0.72, blue: 0.29) }
    return Color(red: 0.31, green: 0.76, blue: 0.63)
}

func providerColor(_ provider: String) -> Color {
    switch provider {
    case "claude": return Color(red: 0.85, green: 0.47, blue: 0.34)
    case "chatgpt": return Color(red: 0.06, green: 0.64, blue: 0.50)
    case "gemini": return Color(red: 0.30, green: 0.55, blue: 0.96)
    case "antigravity": return Color(red: 0.83, green: 0.33, blue: 0.49)
    case "openrouter": return Color(red: 0.55, green: 0.49, blue: 0.96)
    default: return .gray
    }
}

func money(_ value: Double) -> String {
    String(format: value >= 1000 ? "$%.0f" : "$%.2f", value)
}
