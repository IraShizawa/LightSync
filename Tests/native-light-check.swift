import Foundation

private struct Sample: Decodable {
    let effect, color, secondary, group: String
    let durationMs, level, elapsed: Double
    let reducedMotion: Bool
    let expected: [Int]
}

@main
struct NativeLightCheck {
    static func main() throws {
        let samples = try JSONDecoder().decode([Sample].self, from: FileHandle.standardInput.readDataToEndOfFile())
        precondition(!samples.isEmpty)
        for item in samples {
            let rgb = AudienceLight.sample(effect: item.effect, color: item.color, secondaryColor: item.secondary,
                durationMs: item.durationMs, level: item.level, elapsed: item.elapsed, group: item.group,
                reducedMotion: item.reducedMotion)
            precondition(rgb.count == 3 && rgb.allSatisfy { $0.isFinite && $0 >= 0 && $0 <= 166.0/255 })
            let quantized = rgb.map { Int(($0 * 255).rounded()) }
            precondition(quantized == item.expected,
                "Web/iOS mismatch for \(item.effect), \(item.group), \(item.elapsed): \(quantized) != \(item.expected)")
        }
        // An individual mute disables only output, not access to the controls.
        for fresh in [false,true] {
            for online in [false,true] {
                for mode in [nil, "manual", "auto", "blackout"] {
                    let canFocus = fresh && online && mode != "blackout"
                    precondition(AudienceLight.focusAllowed(fresh: fresh, online: online, mode: mode) == canFocus)
                    precondition(AudienceLight.eligible(fresh: fresh, online: online, mode: mode, muted: false) == canFocus)
                    precondition(!AudienceLight.eligible(fresh: fresh, online: online, mode: mode, muted: true))
                }
            }
        }
        let black = [0.0,0.0,0.0]
        func sample(_ effect: String = "solid", _ color: String = "#ffffff",
                    _ duration: Double = 1600, _ level: Double = 1,
                    _ elapsed: Double = 800, _ group: String = "A") -> [Double] {
            AudienceLight.sample(effect: effect, color: color, secondaryColor: "#222222",
                durationMs: duration, level: level, elapsed: elapsed, group: group, reducedMotion: false)
        }
        precondition(sample("strobe") == black)
        precondition(sample("solid", "#xyzxyz") == black)
        precondition(sample("solid", "#ffffff", 0) == black)
        precondition(sample("solid", "#ffffff", 1600, .nan) == black)
        precondition(sample("solid", "#ffffff", 1600, 1, .infinity) == black)
        precondition(sample("solid", "#ffffff", 1600, 1, 800, "D") == black)
        print("PASS: \(samples.count) Web/iOS RGB samples, focus and blackout/mute policy, invalid samples")
    }
}
