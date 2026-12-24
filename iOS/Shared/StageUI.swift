import SwiftUI

let night = Color(red: 0.045, green: 0.048, blue: 0.085)
let lilac = Color(red: 0.76, green: 0.69, blue: 0.99)

struct Brand: View {
    let role: String
    var body: some View {
        HStack {
            Image(systemName: "waveform").foregroundStyle(lilac)
            Text("LightSync").font(.system(size: 25, weight: .semibold))
            Spacer()
            Text(role).font(.caption.monospaced()).tracking(2).foregroundStyle(.secondary)
        }.padding(.vertical, 8)
    }
}

struct ConnectView: View {
    @ObservedObject var session: Session
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 19) {
                Brand(role: session.isStudio ? "STUDIO" : "AUDIENCE")
                Divider()
                Image(systemName: session.isStudio ? "slider.horizontal.3" : "waveform")
                    .font(.system(size: 50, weight: .light)).foregroundStyle(lilac).padding(.top, 24)
                Text(session.isStudio ? "主催者用 Studio" : "光の演出に参加")
                    .font(.largeTitle.bold())
                Text(session.isStudio
                     ? "客席のスマホに色を送るアプリです。LAN版はMacで `npm run lan` を実行。クラウド版は案内されたHTTPSのサーバーURLを使います。"
                     : "主催者から案内されたサーバーURLとイベントコードを入力してください。QRを読み取れば、アプリを使わずブラウザからも参加できます。")
                    .font(.callout).foregroundStyle(.secondary)
                VStack(alignment: .leading, spacing: 6) {
                    Text(session.isStudio ? "サーバーURL" : "サーバーURL または参加リンク").font(.subheadline.bold())
                    TextField("http://192.168.1.2:8787", text: $session.address)
                        .keyboardType(.URL).accessibilityLabel("サーバーURL")
                    Text(session.isStudio
                         ? "LAN版はMacと同じWi-Fi、クラウド版はWi-Fi・4G/5Gで接続できます。主催者用のサーバーURLを入力します。"
                         : "LAN版は同じWi-Fi、HTTPSのクラウド版は4G/5Gでも参加できます。参加リンクからコードとグループが読み込まれます。")
                        .font(.footnote).foregroundStyle(.secondary)
                }
                VStack(alignment: .leading, spacing: 6) {
                    if session.isStudio {
                        Text("Studioキー（主催者専用）").font(.subheadline.bold())
                        SecureField("主催者専用のStudioキー", text: $session.credential)
                            .accessibilityLabel("Studioキー（主催者専用）")
                        Text("観客用の6桁のイベントコードはここには入れません。Studioキーは観客に共有しないでください。")
                            .font(.footnote).foregroundStyle(.secondary)
                    } else {
                        Text("イベントコード（観客用・6桁）").font(.subheadline.bold())
                        TextField("6桁のコード", text: $session.credential)
                            .keyboardType(.numberPad).accessibilityLabel("イベントコード（観客用・6桁）")
                        Text("主催者の参加用QR画面に表示される6桁を入力します。Studioキーは不要です。")
                            .font(.footnote).foregroundStyle(.secondary)
                    }
                }
                if !session.isStudio {
                    Picker("客席グループ", selection: $session.group) {
                        ForEach(Session.groups, id: \.self) { group in Text(group).tag(group) }
                    }.pickerStyle(.segmented).accessibilityLabel("客席グループ")
                    Text("主催者から指定されたグループを選びます。指定がない場合は A のまま参加できます。")
                        .font(.footnote).foregroundStyle(.secondary)
                }
                Button(session.isStudio ? "主催者として接続" : "参加する") { session.join() }
                    .buttonStyle(.borderedProminent).controlSize(.large)
                if !session.message.isEmpty { Text(session.message).font(.callout).foregroundStyle(.secondary) }
            }.padding(24)
        }.textFieldStyle(.roundedBorder).textInputAutocapitalization(.never).autocorrectionDisabled()
    }
}

struct Reconnecting: View {
    @ObservedObject var session: Session
    var body: some View {
        VStack(spacing: 20) {
            ProgressView()
            Text(session.message).foregroundStyle(.secondary)
            Button("接続画面へ戻る") { session.leave() }
        }
    }
}

struct StageApp<Content: View>: View {
    @ObservedObject var session: Session
    @ViewBuilder var content: (ShowState) -> Content
    @Environment(\.scenePhase) private var phase
    var body: some View {
        ZStack {
            night.ignoresSafeArea()
            if !session.joined { ConnectView(session: session) }
            else if let state = session.state { content(state) }
            else { Reconnecting(session: session) }
        }.preferredColorScheme(.dark).tint(lilac)
        .onChange(of: phase) { _, phase in session.scene(phase) }
        .onChange(of: session.joined) { _, active in UIApplication.shared.isIdleTimerDisabled = active }
    }
}
