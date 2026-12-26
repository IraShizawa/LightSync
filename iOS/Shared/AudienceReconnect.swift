import Foundation

// Must match Server/public/reconnect.js. Does not change the display freshness lease.
struct AudienceReconnect {
    private var failures = 0
    private var firstStateAt: Double?

    mutating func reset() {
        failures = 0
        firstStateAt = nil
    }

    mutating func received(at: Double) {
        if firstStateAt == nil { firstStateAt = at }
        if let firstStateAt, at - firstStateAt >= 5_000 { failures = 0 }
    }

    mutating func nextDelay(random: Double = Double.random(in: 0...1)) -> Int {
        firstStateAt = nil
        let base = Double(800 << failures)
        failures = min(3, failures + 1)
        return Int((base * (0.75 + 0.5 * max(0, min(1, random)))).rounded())
    }
}
