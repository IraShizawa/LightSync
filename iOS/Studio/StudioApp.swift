import SwiftUI
import CoreImage.CIFilterBuiltins
import UniformTypeIdentifiers

@MainActor
final class StudioPlanLibrary: ObservableObject {
    @Published private(set) var plan: StudioPlan?
    @Published private(set) var eventId = ""
    @Published var songId = ""
    @Published var message = ""

    private static func storageURL() throws -> URL {
        let dir = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask,
                                             appropriateFor: nil, create: true)
        return dir.appendingPathComponent("LightSyncStudioPlan.json")
    }
    init() {
        do {
            let url = try Self.storageURL()
            if FileManager.default.fileExists(atPath: url.path) {
                apply(try StudioPlanFile.read(url))
            }
        } catch {
            message = "保存した公演を読み込めません。元のJSONから読み込んでください。"
        }
    }
    func load(_ url: URL) {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        do {
            let candidate = try StudioPlanFile.replace(from: url, at: Self.storageURL())
            apply(candidate)
            message = "このiPhoneに保存しました。まだ客席に配信していません。"
        } catch {
            message = "読み込み失敗：\(error.localizedDescription) 元の公演は保持しています。"
        }
    }
    var event: StudioEvent? { plan?.events.first(where: { $0.id == eventId }) }
    var song: StudioSong? { event?.songs.first(where: { $0.id == songId }) }

    private func apply(_ candidate: StudioPlan) {
        plan = candidate
        selectEvent(candidate.events.first(where: { $0.id == candidate.activeEventId })?.id ?? candidate.events[0].id)
    }
    func selectEvent(_ id: String) {
        guard let event = plan?.events.first(where: { $0.id == id }) else { return }
        eventId = event.id
        songId = event.songs.first(where: { $0.id == event.activeSongId })?.id ?? event.songs[0].id
    }
}

@main
struct StudioApp: App {
    @StateObject private var session = Session(studio: true)
    @StateObject private var library = StudioPlanLibrary()
    @State private var importing = false
    @State private var confirmReplace = false

    var body: some Scene {
        WindowGroup {
            StageApp(session: session) { state in Desk(session: session, state: state, library: library) }
                .safeAreaInset(edge: .bottom) {
                    if !session.joined {
                        VStack(alignment: .leading, spacing: 6) {
                            Text(library.event.map { "読み込み済み：\($0.name)" } ?? "公演ファイル（任意）")
                                .font(.subheadline.bold())
                            Text("MacのStudioから書き出したJSONを読み込むと、このiPhoneから曲を再生できます。")
                                .font(.footnote).foregroundStyle(.secondary)
                            Button(library.plan == nil ? "公演ファイルを読み込む" : "公演ファイルを入れ替える") {
                                if library.plan == nil { importing = true } else { confirmReplace = true }
                            }.buttonStyle(.bordered)
                            if !library.message.isEmpty { Text(library.message).font(.footnote) }
                        }.frame(maxWidth: .infinity, alignment: .leading).padding().background(night)
                    }
                }
                .confirmationDialog("このiPhoneに保存した公演を入れ替えますか？", isPresented: $confirmReplace, titleVisibility: .visible) {
                    Button("別の公演ファイルを選ぶ") { importing = true }
                    Button("キャンセル", role: .cancel) {}
                } message: { Text("Macの元のファイルは変更されません。") }
                .fileImporter(isPresented: $importing, allowedContentTypes: [.json]) { result in
                    switch result {
                    case .success(let url): library.load(url)
                    case .failure(let error): library.message = "読み込みできません：\(error.localizedDescription)"
                    }
                }
        }
    }
}

struct Desk: View {
    @ObservedObject var session: Session
    let state: ShowState
    @ObservedObject var library: StudioPlanLibrary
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
                Text("曲の自動再生").font(.title.bold())
                if let plan = library.plan, let event = library.event {
                    Picker("公演", selection: Binding(get: { library.eventId }, set: { library.selectEvent($0) })) {
                        ForEach(plan.events) { item in Text(item.name).tag(item.id) }
                    }.pickerStyle(.menu)
                    Picker("次に再生する曲", selection: $library.songId) {
                        ForEach(event.songs) { item in Text(item.name).tag(item.id) }
                    }.pickerStyle(.menu)
                    if let song = library.song {
                        Text("\(song.bpm) BPM・\(song.cues.count)個の演出").font(.caption).foregroundStyle(.secondary)
                        if let program = song.program() {
                            Button("選んだ曲を客席に再生") { session.action("play", program: program) }
                                .buttonStyle(.borderedProminent).controlSize(.large).disabled(!canSend)
                        } else {
                            Text("この曲は配信できません。MacのStudioで演出の長さ（1.6秒以上）や重なりを修正してください。")
                                .font(.footnote).foregroundStyle(.secondary)
                        }
                    }
                    Text("曲の選択だけでは配信されません。演奏の開始に合わせて再生を押してください。")
                        .font(.footnote).foregroundStyle(.secondary)
                } else {
                    Text("曲を再生するには、接続前にMacから書き出した公演ファイルを読み込んでください。")
                        .font(.footnote).foregroundStyle(.secondary)
                }
                if let playing = state.playback, let now = state.serverAt {
                    let elapsed = max(0, min(playing.durationMs, now - playing.startsAt))
                    Text(now < playing.startsAt ? "開始待ち：\(playing.name)" :
                            "再生中：\(playing.name)・\(Int(elapsed / 1000))秒 / \(Int(playing.durationMs / 1000))秒")
                        .font(.subheadline.bold()).foregroundStyle(lilac)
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
                Text("演出の編集はMacのブラウザ版Studioで行い、書き出したJSONをこのiPhoneに読み込めます。ブラウザ版と同時に接続できません。")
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
