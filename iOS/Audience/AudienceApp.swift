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
    @State private var lightView = false

    private var focusAllowed: Bool {
        AudienceLight.focusAllowed(fresh: session.hasFreshState, online: state.online, mode: state.mode)
    }

    private var showingLightView: Bool { lightView && focusAllowed }

    private var muteTitle: String { session.muted ? "点灯への参加を再開" : "自分だけ消灯" }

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
        guard AudienceLight.eligible(fresh: session.hasFreshState, online: state.online, mode: state.mode, muted: session.muted) else { return .black }

        // An auto show must not use the old palette if a scheduled cue is absent.
        let group = state.group ?? session.group
        if let frames = state.frames, !frames.isEmpty {
            guard let now = session.serverNow else { return .black }
            let active = frames.last { frame in
                let elapsed = now - frame.at
                return (frame.target == "all" || frame.target == group) && elapsed >= 0 && elapsed < frame.durationMs
            }
            return active.map {
                let rgb = AudienceLight.sample(effect: $0.effect, color: $0.color, secondaryColor: $0.secondary, durationMs: $0.durationMs, level: $0.level, elapsed: now - $0.at, group: group, reducedMotion: reducedMotion)
                let brightness = min(1, max(0, level))
                return Color(.sRGB, red: rgb[0] * brightness, green: rgb[1] * brightness, blue: rgb[2] * brightness)
            } ?? .black
        }
        guard state.mode == nil || state.mode == "manual" else { return .black }
        return LightColor(rawValue: state.light)?.color.opacity(min(1, max(0, level))) ?? .black
    }

    private func lightViewLabel(_ title: String, prominent: Bool) -> some View {
        Text(title)
            .font(.subheadline.weight(prominent ? .semibold : .regular))
            .multilineTextAlignment(.center)
            .foregroundStyle(.white)
            .frame(maxWidth: .infinity, minHeight: 44)
            .padding(.horizontal, 4)
            .background(Color(white: 0.12), in: RoundedRectangle(cornerRadius: 8))
            .overlay {
                RoundedRectangle(cornerRadius: 8)
                    .strokeBorder(prominent ? lilac : Color.white.opacity(0.45), lineWidth: 1)
            }
            .contentShape(Rectangle())
    }

    var body: some View {
        ZStack {
            Color.black.ignoresSafeArea()
            TimelineView(.animation(minimumInterval: 1.0 / 30.0)) { _ in
                displayedLight().ignoresSafeArea().accessibilityHidden(true)
            }
            .transaction { $0.animation = nil }
            if showingLightView {
                VStack {
                    Spacer()
                    HStack(spacing: 8) {
                        Button { session.muted.toggle() } label: {
                            lightViewLabel(muteTitle, prominent: true)
                        }
                        .accessibilityIdentifier("audience-mute")
                        Button { lightView = false } label: {
                            lightViewLabel("操作を表示", prominent: false)
                        }
                        .accessibilityIdentifier("audience-show-controls")
                    }
                    .buttonStyle(.plain)
                    .padding(8)
                    .background(.black.opacity(0.94), in: RoundedRectangle(cornerRadius: 12))
                }.padding(12)
            } else {
                VStack(alignment: .leading, spacing: 17) {
                    Brand(role: "AUDIENCE")
                    HStack { Text("EVENT  /  " + state.code + "  /  " + (state.group ?? session.group)).font(.caption.monospaced()); Spacer(); Button("退出") { session.leave() } }
                    Spacer()
                    Text(status).font(.title.bold())
                        .padding().background(.black.opacity(0.65), in: RoundedRectangle(cornerRadius: 12))
                    HStack { Text("光の明るさ").font(.caption); Slider(value: $level, in: 0...1).accessibilityLabel("光の明るさ") }
                    Button { session.muted.toggle() } label: {
                        Text(muteTitle).frame(maxWidth: .infinity)
                    }.buttonStyle(.borderedProminent).controlSize(.large)
                        .accessibilityIdentifier("audience-mute")
                    Button {
                        if focusAllowed { lightView = true }
                    } label: {
                        Text("ライト表示").frame(maxWidth: .infinity)
                    }.buttonStyle(.bordered).controlSize(.large)
                        .disabled(!focusAllowed)
                        .accessibilityIdentifier("audience-light-view")
                }.padding(22)
            }
        }
        .onChange(of: focusAllowed) { _, allowed in
            if !allowed { lightView = false }
        }
    }
}
