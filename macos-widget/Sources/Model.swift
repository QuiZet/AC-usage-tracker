import Foundation

// The JSON served by the Headroom app at http://127.0.0.1:47615/v1/snapshot.
// Keep in step with publicSnapshot() in src/main/server.js.
struct Snapshot: Decodable {
    let generatedAt: Double
    let sources: [Source]
}

struct Source: Decodable, Identifiable {
    let id: String
    let provider: String
    let kind: String
    let name: String
    let status: String
    let stale: Bool
    let plan: String?
    let meters: [Meter]
    let spend: Spend?
    let balance: Balance?

    /// The meter that will block you first.
    var headline: Meter? { meters.max(by: { $0.usedPct < $1.usedPct }) }
}

struct Meter: Decodable {
    let key: String
    let label: String
    let usedPct: Double
    let resetsAt: Double?   // epoch milliseconds

    var resetDate: Date? { resetsAt.map { Date(timeIntervalSince1970: $0 / 1000) } }
}

struct Spend: Decodable {
    let today: Double
    let month: Double
}

struct Balance: Decodable {
    let remaining: Double
    let total: Double

    var usedPct: Double { total > 0 ? (1 - remaining / total) * 100 : 0 }
}

enum SnapshotLoader {
    static let url = URL(string: "http://127.0.0.1:47615/v1/snapshot")!

    /// nil when the Headroom app is not running.
    static func load() async -> Snapshot? {
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 4
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        do {
            let (data, response) = try await URLSession(configuration: config).data(from: url)
            guard (response as? HTTPURLResponse)?.statusCode == 200 else { return nil }
            return try JSONDecoder().decode(Snapshot.self, from: data)
        } catch {
            return nil
        }
    }
}

extension Snapshot {
    /// Shown in the widget gallery and while the first load is in flight.
    static let sample: Snapshot = {
        let now = Date().timeIntervalSince1970 * 1000
        let hour = 3_600_000.0
        return Snapshot(generatedAt: now, sources: [
            Source(id: "claude-plan", provider: "claude", kind: "plan", name: "Claude", status: "ok", stale: false, plan: "Max",
                   meters: [Meter(key: "session", label: "Session", usedPct: 62, resetsAt: now + 2 * hour),
                            Meter(key: "week", label: "Week", usedPct: 31, resetsAt: now + 80 * hour)],
                   spend: nil, balance: nil),
            Source(id: "chatgpt-plan", provider: "chatgpt", kind: "plan", name: "ChatGPT", status: "ok", stale: false, plan: "Plus",
                   meters: [Meter(key: "session", label: "Session", usedPct: 44, resetsAt: now + 3 * hour)],
                   spend: nil, balance: nil),
            Source(id: "gemini-plan", provider: "gemini", kind: "plan", name: "Gemini", status: "ok", stale: false, plan: nil,
                   meters: [Meter(key: "pro", label: "2.5 Pro", usedPct: 18, resetsAt: now + 9 * hour)],
                   spend: nil, balance: nil),
            Source(id: "openrouter", provider: "openrouter", kind: "api", name: "OpenRouter", status: "ok", stale: false, plan: nil,
                   meters: [], spend: Spend(today: 0.84, month: 11.92), balance: Balance(remaining: 38.08, total: 50)),
        ])
    }()
}
