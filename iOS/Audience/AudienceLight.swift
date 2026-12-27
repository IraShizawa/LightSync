import Foundation

enum AudienceLight {
    static func focusAllowed(fresh: Bool, online: Bool, mode: String?) -> Bool {
        fresh && online && mode != "blackout"
    }

    static func eligible(fresh: Bool, online: Bool, mode: String?, muted: Bool) -> Bool {
        focusAllowed(fresh: fresh, online: online, mode: mode) && !muted
    }

    private static func clamp(_ value: Double) -> Double { min(1, max(0, value)) }

    private static func ease(_ value: Double) -> Double {
        let fraction = clamp(value)
        return fraction * fraction * (3 - 2 * fraction)
    }

    private static func rgb(_ text: String) -> [Double]? {
        guard text.utf8.count == 7, text.first == "#",
              let value = UInt32(text.dropFirst(), radix: 16) else { return nil }
        return [16, 8, 0].map { Double((value >> $0) & 0xff) }
    }

    // Keep this in step with Server/public/live-engine.js. Returns sRGB components in 0...1.
    static func sample(effect: String, color: String, secondaryColor: String, durationMs: Double, level requestedLevel: Double, elapsed: Double, group: String, reducedMotion: Bool) -> [Double] {
        let black = [0.0, 0.0, 0.0]
        guard let groupIndex = ["A", "B", "C"].firstIndex(of: group),
              ["solid", "fade-in", "fade-out", "gradient", "pulse", "wave"].contains(effect),
              durationMs >= 800, durationMs.isFinite, requestedLevel.isFinite,
              let from = rgb(color), let secondary = rgb(secondaryColor) else { return black }
        let x = elapsed - (effect == "wave" && !reducedMotion ? Double(groupIndex) * 180 : 0)
        guard elapsed.isFinite, x >= 0, elapsed < durationMs else { return black }
        let phase = clamp(x / durationMs)
        let edge = min(500, durationMs / 2)
        var level = clamp(requestedLevel) * 0.65 * min(ease(x / edge), ease((durationMs - elapsed) / edge))
        if !reducedMotion {
            switch effect {
            case "fade-in": level *= ease(phase)
            case "fade-out": level *= ease(1 - phase)
            case "pulse": level *= 0.65 + 0.35 * cos(Double.pi * 2 * x / 2400)
            default: break
            }
        }
        let to = effect == "gradient" ? secondary : from
        let mix = reducedMotion ? 0 : ease(phase)
        return zip(from, to).map { ((($0.0 + ($0.1 - $0.0) * mix) * level).rounded()) / 255 }
    }
}
