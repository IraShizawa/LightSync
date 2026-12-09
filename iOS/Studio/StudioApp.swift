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
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                Brand(role: "STUDIO")
                HStack {
                    Text("客席  \(state.connected) 台").font(.headline)
                    Spacer()
                    Button("参加用QR") { invites = true }
                }
                Divider()
                Text("客席の色").font(.title.bold())
                HStack {
                    ForEach(LightColor.allCases) { color in
                        Button(color.title) { session.action("cue", color: color) }
                            .tint(color.color)
                    }
                }
                if !session.message.isEmpty { Text(session.message).font(.footnote) }
                Button("接続を終了") { session.leave() }.buttonStyle(.borderless)
            }.padding(22)
        }.buttonStyle(.bordered)
        .safeAreaInset(edge: .bottom) {
            Button { session.action("stop") } label: {
                Label("全員を消灯", systemImage: "stop.fill").frame(maxWidth: .infinity)
            }.buttonStyle(.borderedProminent).tint(.red).controlSize(.large).padding().background(night)
        }
        .sheet(isPresented: $invites) {
            VStack(spacing: 22) {
                Text("観客の参加用QR").font(.title2.bold())
                if let url = session.invite {
                    if let image = qrImage(url) { Image(uiImage: image).interpolation(.none).resizable().frame(width: 205, height: 205).padding(12).background(.white) }
                    Text(state.code).font(.title.monospacedDigit())
                    Text(url.absoluteString).font(.footnote).textSelection(.enabled)
                    ShareLink(item: url) { Label("参加リンクを共有", systemImage: "square.and.arrow.up") }
                }
                Button("閉じる") { invites = false }
            }.padding().presentationDetents([.medium, .large])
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
