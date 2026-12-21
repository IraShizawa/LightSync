import SwiftUI

@main
struct AudienceApp: App {
    @StateObject private var session = Session(studio: false)
    var body: some Scene {
        WindowGroup { StageApp(session: session) { state in AudienceScreen(session: session, state: state) } }
    }
}

struct AudienceScreen: View {
    @ObservedObject var session: Session
    let state: ShowState
    @AppStorage("audience.brightness") private var level = 0.6
    @Environment(\.accessibilityReduceMotion) private var reducedMotion

    private var status: String {
        if session.muted { return "自分の画面は消灯中" }
        if !state.online { return "主催者を待っています" }
        if state.mode == "blackout" { return "演出は停止しています" }
        if state.mode == "auto" || (state.mode == "manual" && !(state.frames ?? []).isEmpty) || state.light != "off" {
            return "演出に参加中"
        }
        return "開演を待っています"
    }

    private func displayedLight() -> Color {
        guard session.hasFreshState, state.online, !session.muted, state.mode != "blackout" else { return .black }

        // An auto show must not use the old palette if a scheduled cue is absent.
        let group = state.group ?? session.group
        if let frames = state.frames, !frames.isEmpty, let now = session.serverNow {
            let active = frames.last { frame in
                let elapsed = now - frame.at
                return (frame.target == "all" || frame.target == group) && elapsed >= 0 && elapsed < frame.durationMs
            }
            return active.map {
                let rgb = AudienceLight.sample($0, elapsed: now - $0.at, group: group, reducedMotion: reducedMotion)
                let brightness = min(1, max(0, level))
                return Color(.sRGB, red: rgb[0] * brightness, green: rgb[1] * brightness, blue: rgb[2] * brightness)
            } ?? .black
        }
        guard state.mode == nil || state.mode == "manual" else { return .black }
        return LightColor(rawValue: state.light)?.color.opacity(min(1, max(0, level))) ?? .black
    }

    var body: some View {
        ZStack {
            Color.black.ignoresSafeArea()
            TimelineView(.animation(minimumInterval: 1.0 / 30.0)) { _ in
                displayedLight().ignoresSafeArea().accessibilityHidden(true)
            }
            .transaction { $0.animation = nil }
            VStack(alignment: .leading, spacing: 17) {
                Brand(role: "AUDIENCE")
                HStack { Text("EVENT  /  " + state.code + "  /  " + (state.group ?? session.group)).font(.caption.monospaced()); Spacer(); Button("退出") { session.leave() } }
                Spacer()
                VStack(alignment: .leading, spacing: 14) {
                    Text(status).font(.title.bold())
                }
                .padding().background(.black.opacity(0.65), in: RoundedRectangle(cornerRadius: 12))
                HStack { Text("光の明るさ").font(.caption); Slider(value: $level, in: 0.1...1).accessibilityLabel("光の明るさ") }
                Button { session.muted.toggle() } label: {
                    Text(session.muted ? "点灯への参加を再開" : "自分だけ消灯").frame(maxWidth: .infinity)
                }.buttonStyle(.borderedProminent).controlSize(.large)
            }.padding(22)
        }
    }
}

private enum AudienceLight {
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
    static func sample(_ cue: ShowFrame, elapsed: Double, group: String, reducedMotion: Bool) -> [Double] {
        let black = [0.0, 0.0, 0.0]
        guard let groupIndex = Session.groups.firstIndex(of: group),
              ["solid", "fade-in", "fade-out", "gradient", "pulse", "wave"].contains(cue.effect),
              cue.durationMs >= 800, cue.durationMs.isFinite, cue.level.isFinite,
              let from = rgb(cue.color), let secondary = rgb(cue.secondary) else { return black }
        let x = elapsed - (cue.effect == "wave" && !reducedMotion ? Double(groupIndex) * 180 : 0)
        guard elapsed.isFinite, x >= 0, elapsed < cue.durationMs else { return black }
        let phase = clamp(x / cue.durationMs)
        let edge = min(500, cue.durationMs / 2)
        var level = clamp(cue.level) * 0.65 * min(ease(x / edge), ease((cue.durationMs - elapsed) / edge))
        if !reducedMotion {
            switch cue.effect {
            case "fade-in": level *= ease(phase)
            case "fade-out": level *= ease(1 - phase)
            case "pulse": level *= 0.65 + 0.35 * cos(Double.pi * 2 * x / 2400)
            default: break
            }
        }
        let to = cue.effect == "gradient" ? secondary : from
        let mix = reducedMotion ? 0 : ease(phase)
        return zip(from, to).map { ((($0.0 + ($0.1 - $0.0) * mix) * level).rounded()) / 255 }
    }
}
