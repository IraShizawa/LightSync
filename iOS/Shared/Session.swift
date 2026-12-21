import SwiftUI

enum LightColor: String, Codable, CaseIterable, Identifiable {
    case purple, mint
    var id: Self { self }
    var title: String { self == .purple ? "パープル" : "ミント" }
    var color: Color { self == .purple ? Color(red: 0.61, green: 0.51, blue: 0.92) : Color(red: 0.35, green: 0.73, blue: 0.66) }
}

struct ShowState: Decodable {
    let code, light: String
    let connected: Int
    let online: Bool
    let serverAt: Double?
    let group, mode: String?
    let frames: [ShowFrame]?
}

struct ShowFrame: Decodable {
    let at, durationMs, level: Double
    let effect, color, secondary, target: String
}

private struct ClockReply: Decodable {
    let type: String
    let sentAt, serverAt: Double
}

@MainActor
final class Session: ObservableObject {
    @Published var address = UserDefaults.standard.string(forKey: "address") ?? ""
    @Published var credential = ""
    @Published var group = "A"
    nonisolated static let groups = ["A", "B", "C"]
    @Published var message = ""
    @Published private(set) var joined = false
    @Published private(set) var state: ShowState?
    @Published var muted = false {
        didSet { if joined { UserDefaults.standard.set(muted, forKey: muteKey) } }
    }
    let isStudio: Bool
    private let id: String
    private var socket: URLSessionWebSocketTask?
    private var loop: Task<Void, Never>?
    private var pulse: Task<Void, Never>?
    private var foreground = true
    private var lastState = ContinuousClock.now
    private var clockOffset: Double?
    private var clockSamples: [(rtt: Double, offset: Double)] = []
    private var lastClockProbe: Double?
    private var uptimeMs: Double { ProcessInfo.processInfo.systemUptime * 1_000 }

    var serverNow: Double? {
        clockOffset.map { uptimeMs + $0 }
    }
    var hasFreshState: Bool {
        state != nil && foreground && lastState.duration(to: .now) < .milliseconds(1100)
    }

    private func calibrate(_ reply: ClockReply) {
        let received = uptimeMs
        let rtt = received - reply.sentAt
        guard reply.type == "clock", reply.sentAt == lastClockProbe,
              reply.serverAt.isFinite, rtt >= 0, rtt <= 2_000 else { return }
        clockSamples.append((rtt, reply.serverAt - (reply.sentAt + rtt / 2)))
        if clockSamples.count > 8 { clockSamples.removeFirst() }
        clockOffset = clockSamples.min { $0.rtt < $1.rtt }?.offset
    }

    private var base: URL?
    private var muteKey: String { "muted." + (base?.absoluteString ?? "") + "." + credential }

    init(studio: Bool) {
        isStudio = studio
        let defaults = UserDefaults.standard
        id = defaults.string(forKey: "participant") ?? UUID().uuidString
        defaults.set(id, forKey: "participant")
    }

    var invite: URL? {
        guard let base, let code = state?.code else { return nil }
        return base.appending(queryItems: [.init(name: "code", value: code)])
    }

    func join() {
        let input = address.trimmingCharacters(in: .whitespacesAndNewlines)
        credential = credential.trimmingCharacters(in: .whitespacesAndNewlines)
        guard var parts = URLComponents(string: input), ["http", "https"].contains(parts.scheme ?? ""),
              parts.host != nil, parts.fragment == nil, parts.user == nil, parts.password == nil,
              ["", "/"].contains(parts.path) else { message = "有効なサーバーURLを入力してください。"; return }
        if let items = parts.queryItems, !items.isEmpty {
            guard !isStudio, items.allSatisfy({ ["code", "group"].contains($0.name) }),
                  let code = items.first(where: { $0.name == "code" })?.value,
                  code.range(of: "^[0-9]{6}$", options: .regularExpression) != nil else {
                message = isStudio ? "参加リンクではなく、Macに表示された「サーバーURL」を入力してください。" : "主催者から案内された参加リンクを確認してください。"
                return
            }
            credential = code
            if let value = items.first(where: { $0.name == "group" })?.value, Self.groups.contains(value) { group = value }
        }
        parts.query = nil
        guard let url = parts.url else { message = "有効なサーバーURLを入力してください。"; return }
        guard isStudio ? !credential.isEmpty : credential.range(of: "^[0-9]{6}$", options: .regularExpression) != nil
        else { message = isStudio ? "Studioキーを入力してください。" : "6桁のイベントコードを入力してください。"; return }
        base = url
        address = url.absoluteString
        UserDefaults.standard.set(address, forKey: "address")
        muted = UserDefaults.standard.bool(forKey: muteKey)
        joined = true
        run()
    }

    func leave() {
        joined = false
        halt()
        message = ""
    }

    func scene(_ phase: ScenePhase) {
        foreground = phase == .active
        if foreground && joined { run() }
        else if !foreground { halt() }
    }

    func action(_ type: String, color: LightColor? = nil) {
        guard let socket, state != nil else { return }
        var data: [String: Any] = ["type": type]
        if let color { data["color"] = color.rawValue }
        Task {
            do { try await send(data, to: socket) }
            catch { if self.socket === socket { socket.cancel(with: .goingAway, reason: nil) } }
        }
    }

    private func send(_ values: [String: Any], to socket: URLSessionWebSocketTask) async throws {
        let data = try JSONSerialization.data(withJSONObject: values)
        try await socket.send(.string(String(decoding: data, as: UTF8.self)))
    }

    private func halt() {
        loop?.cancel(); loop = nil
        pulse?.cancel(); pulse = nil
        socket?.cancel(with: .goingAway, reason: nil); socket = nil
        state = nil
    }

    private func run() {
        guard joined, foreground, loop == nil, let base,
              var route = URLComponents(url: base, resolvingAgainstBaseURL: false) else { return }
        route.scheme = base.scheme == "https" ? "wss" : "ws"
        route.path = "/live"
        guard let url = route.url else { return }
        loop = Task { [weak self] in
            guard let self else { return }
            while !Task.isCancelled {
                let ws = URLSession.shared.webSocketTask(with: url)
                socket = ws
                message = "サーバーに接続中…"
                ws.resume()
                lastState = .now
                clockOffset = nil
                clockSamples.removeAll()
                lastClockProbe = nil
                pulse = Task {
                    while !Task.isCancelled, self.socket === ws {
                        do {
                            try await Task.sleep(for: .milliseconds(300))
                            guard self.socket === ws else { return }
                            let timeout: Duration = self.state == nil ? .seconds(5) : .milliseconds(1100)
                            if self.lastState.duration(to: .now) > timeout {
                                self.state = nil
                                ws.cancel(with: .goingAway, reason: nil)
                                return
                            }
                            if self.isStudio && self.state != nil {
                                try await self.send(["type": "ping"], to: ws)
                            } else if !self.isStudio, self.state?.serverAt != nil {
                                let sentAt = self.uptimeMs
                                let interval = self.clockSamples.count < 3 ? 300.0 : 2_000.0
                                if sentAt - (self.lastClockProbe ?? -Double.infinity) >= interval {
                                    self.lastClockProbe = sentAt
                                    try await self.send(["type": "clock", "sentAt": sentAt], to: ws)
                                }
                            }
                        } catch {
                            if !Task.isCancelled, self.socket === ws {
                                self.state = nil
                                ws.cancel(with: .goingAway, reason: nil)
                            }
                            return
                        }
                    }
                }
                do {
                    try await send(["type": "join", "role": isStudio ? "studio" : "audience",
                                    "key": isStudio ? credential : "", "code": isStudio ? "" : credential, "id": id, "group": group], to: ws)
                    while !Task.isCancelled {
                        let event = try await ws.receive()
                        guard socket === ws else { return }
                        let data: Data
                        switch event {
                        case .data(let bytes): data = bytes
                        case .string(let text): data = Data(text.utf8)
                        @unknown default: continue
                        }
                        if let current = try? JSONDecoder().decode(ShowState.self, from: data) {
                            lastState = .now
                            if clockOffset == nil, let serverAt = current.serverAt, serverAt.isFinite {
                                clockOffset = serverAt - uptimeMs
                            }
                            if state == nil { message = "" }
                            state = current
                        } else if let clock = try? JSONDecoder().decode(ClockReply.self, from: data) {
                            calibrate(clock)
                        } else if let info = try? JSONSerialization.jsonObject(with: data) as? [String: String],
                                  let notice = info["message"] { message = notice }
                    }
                } catch { /* A dropped connection is retried while this screen is active. */ }
                guard socket === ws, !Task.isCancelled else { return }
                pulse?.cancel(); state = nil; socket = nil
                if [4003,4009].contains(ws.closeCode.rawValue) {
                    if ws.closeCode.rawValue == 4009 { message = "別のStudioが操作中です。" }
                    else { message = isStudio ? "Macに表示された最新のStudioキーを確認してください。" : "主催者から案内された最新の6桁のイベントコードを確認してください。" }
                    joined = false; loop = nil
                    return
                }
                message = "接続が切れました。再接続中…"
                try? await Task.sleep(for: .milliseconds(800))
            }
        }
    }
}
