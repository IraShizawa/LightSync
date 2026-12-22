import SwiftUI
import CoreImage.CIFilterBuiltins

@main
struct StudioApp: App {
    @StateObject private var session = Session(studio: true)
    var body: some Scene {
        WindowGroup { StageApp(session: session) { state in Desk(session: session, state: state) } }
    }
}

struct Desk: View {
    @ObservedObject var session: Session
    let state: ShowState
    @State private var invites = false
    @State private var inviteGroup = "A"
    @State private var selectedColor = LightColor.purple.color
    @State private var level = 0.55
    private var latched: Bool { state.mode == "blackout" }
    private var wait: Double { max(0, (state.readyAt ?? 0) - (state.serverAt ?? 0)) }
    private var canSend: Bool {
        session.hasFreshState && !latched && state.readyAt != nil && state.serverAt != nil && wait == 0
    }
    private var modeLabel: String {
        switch state.mode {
        case "blackout": "緊急消灯中"
        case "manual": "手動配信中"
        case "auto": "曲を再生中"
        default: "待機中"
        }
    }
    private func sendColor() {
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        guard UIColor(selectedColor).getRed(&r, green: &g, blue: &b, alpha: &a) else { return }
        let rgb = [r, g, b].map { Int((max(0, min(1, $0)) * 255).rounded()) }
        session.action("manual", color: String(format: "#%02x%02x%02x", rgb[0], rgb[1], rgb[2]), level: level)
    }
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                Brand(role: "STUDIO")
                HStack {
                    Text("客席  \(state.connected) 台").font(.headline)
                    Spacer()
                    Button("参加用QR") { invites = true }
                }
                if state.connected == 0 {
                    Text("観客に「参加用QR」を読み取ってもらい、客席の台数が増えたら色を送ります。")
                        .font(.footnote).foregroundStyle(.secondary)
                }
                Text(modeLabel).font(.headline).foregroundStyle(latched ? .red : lilac)
                if let counts = state.sectionCounts {
                    Text("A \(counts["A", default: 0]) / B \(counts["B", default: 0]) / C \(counts["C", default: 0])")
                        .font(.caption.monospacedDigit()).foregroundStyle(.secondary)
                }
                Divider()
                Text("手動コントロール").font(.title.bold())
                Text("色と明るさを選んでから送信。選ぶだけでは観客の画面は変わりません。")
                    .font(.footnote).foregroundStyle(.secondary)
                HStack {
                    ForEach(LightColor.allCases) { color in
                        Button(color.title) { selectedColor = color.color }.tint(color.color)
                    }
                }
                ColorPicker("自由な色", selection: $selectedColor, supportsOpacity: false)
                Text("明るさ \(Int(level * 100))%").font(.subheadline.monospacedDigit())
                Slider(value: $level, in: 0...1).accessibilityLabel("明るさ")
                Button("選んだ色を客席に送る", action: sendColor)
                    .buttonStyle(.borderedProminent).controlSize(.large).disabled(!canSend)
                if latched {
                    Text("緊急消灯中。解除しても自動で点灯しません。")
                        .font(.footnote).foregroundStyle(.secondary)
                    Button("緊急消灯を解除") { session.action("arm") }
                        .disabled(!session.hasFreshState)
                } else if wait > 0 {
                    Text(String(format: "安全のため色の切替まであと %.1f 秒", ceil(wait / 100) / 10))
                        .font(.footnote).foregroundStyle(.secondary)
                }
                Button("通常停止") { session.action("stop") }.disabled(latched)
                Divider()
                Text("演出をつくる場合はMacのブラウザ版Studioを使用してください。このアプリは本番の手動操作用です。ブラウザ版と同時に接続できません。")
                    .font(.footnote).foregroundStyle(.secondary)
                if !session.message.isEmpty { Text(session.message).font(.footnote) }
                Button("接続を終了") { session.leave() }.buttonStyle(.borderless)
            }.padding(22)
        }.buttonStyle(.bordered)
        .safeAreaInset(edge: .bottom) {
            Button { session.action("blackout") } label: {
                Label("緊急消灯", systemImage: "stop.fill").frame(maxWidth: .infinity)
            }.buttonStyle(.borderedProminent).tint(.red).controlSize(.large).disabled(latched).padding().background(night)
        }
        .sheet(isPresented: $invites) {
            ScrollView {
                VStack(spacing: 16) {
                    Text("観客の参加用QR").font(.title2.bold())
                    Picker("客席エリア", selection: $inviteGroup) {
                        ForEach(Session.groups, id: \.self) { group in Text(group).tag(group) }
                    }.pickerStyle(.segmented)
                    if let url = session.invite?.appending(queryItems: [.init(name: "group", value: inviteGroup)]) {
                        if let image = qrImage(url) { Image(uiImage: image).interpolation(.none).resizable().frame(width: 205, height: 205).padding(12).background(.white) }
                        Text("イベントコード（観客用・6桁）").font(.caption)
                        Text(state.code).font(.title.monospacedDigit())
                        Text("ブラウザはQRか下の参加リンクから。観客用iOSアプリには参加リンクを貼り付けるか、サーバーURL・6桁・エリアを入力してもらってください。")
                            .font(.footnote).foregroundStyle(.secondary)
                        Text(url.absoluteString).font(.footnote).textSelection(.enabled)
                        ShareLink(item: url) { Label("参加リンクを共有", systemImage: "square.and.arrow.up") }
                    }
                    Button("閉じる") { invites = false }
                    Button("緊急消灯") { session.action("blackout"); invites = false }
                        .buttonStyle(.borderedProminent).tint(.red).disabled(latched)
                }.frame(maxWidth: .infinity).padding()
            }.presentationDetents([.large])
        }
    }

    private func qrImage(_ url: URL) -> UIImage? {
        let filter = CIFilter.qrCodeGenerator()
        filter.message = Data(url.absoluteString.utf8)
        guard let output = filter.outputImage,
              let cg = CIContext().createCGImage(output, from: output.extent) else { return nil }
        return UIImage(cgImage: cg)
    }
}
