import Foundation

struct StudioPlan: Codable {
    static let maxBytes = 4_000_000
    let version: Int
    let events: [StudioEvent]
    let activeEventId: String?
    static func decode(_ data: Data) throws -> StudioPlan {
        guard data.count <= maxBytes else { throw StudioPlanError.tooLarge }
        let plan = try JSONDecoder().decode(Self.self, from: data)
        guard plan.version == 1, (1...20).contains(plan.events.count),
              Set(plan.events.map(\.id)).count == plan.events.count,
              plan.events.allSatisfy(\.isValid),
              plan.events.reduce(0, { $0 + $1.songs.reduce(0, { $0 + $1.cues.count }) }) <= 10_000
        else { throw StudioPlanError.invalid }
        return plan
    }
}

// Foundation-only, so the native file path can be verified on Linux too.
enum StudioPlanFile {
    static func read(_ url: URL) throws -> StudioPlan {
        let file = try FileHandle(forReadingFrom: url)
        defer { try? file.close() }
        var data = Data()
        while data.count <= StudioPlan.maxBytes {
            let limit = min(64 * 1024, StudioPlan.maxBytes + 1 - data.count)
            guard let chunk = try file.read(upToCount: limit), !chunk.isEmpty else { break }
            data.append(chunk)
        }
        return try StudioPlan.decode(data)
    }
    static func replace(from source: URL, at destination: URL) throws -> StudioPlan {
        let candidate = try read(source)
        let data = try JSONEncoder().encode(candidate)
        guard data.count <= StudioPlan.maxBytes else { throw StudioPlanError.tooLarge }
        try data.write(to: destination, options: .atomic)
        return candidate
    }
}

enum StudioPlanError: LocalizedError {
    case invalid, tooLarge
    var errorDescription: String? {
        switch self {
        case .invalid: return "LightSync Studio v1の有効な公演ファイルを選んでください。"
        case .tooLarge: return "4 MB以内の公演ファイルを選んでください。"
        }
    }
}

private func validId(_ value: String) -> Bool {
    !value.isEmpty && value.utf8.count <= 80 &&
    value.utf8.allSatisfy { (65...90).contains($0) || (97...122).contains($0) || (48...57).contains($0) || $0 == 95 || $0 == 45 }
}
private func validName(_ value: String) -> Bool {
    !value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && value.utf16.count <= 80
}
private func validColor(_ value: String) -> Bool {
    let bytes = Array(value.utf8)
    return bytes.count == 7 && bytes.first == 35 &&
        bytes.dropFirst().allSatisfy { (48...57).contains($0) || (65...70).contains($0) || (97...102).contains($0) }
}

struct StudioEvent: Codable, Identifiable {
    let id, name: String
    let activeSongId: String?
    let songs: [StudioSong]
    var isValid: Bool {
        validId(id) && validName(name) && (1...50).contains(songs.count) &&
        Set(songs.map(\.id)).count == songs.count && songs.allSatisfy(\.isValid)
    }
}

struct StudioSong: Codable, Identifiable {
    let id, name: String
    let bpm: Int
    let cues: [StudioCue]
    var isValid: Bool {
        validId(id) && validName(name) && (40...240).contains(bpm) && cues.count <= 300 &&
        Set(cues.map(\.id)).count == cues.count && cues.allSatisfy(\.isValid)
    }

    // Match Web compileSong's rounded endpoints; the server validates again.
    func program() -> [String: Any]? {
        guard isValid, !cues.isEmpty else { return nil }
        func ms(_ beat: Double) -> Int { Int((beat * (60.0 / Double(bpm)) * 1000).rounded()) }
        var ends = ["A": 0, "B": 0, "C": 0]
        var compiled: [[String: Any]] = []
        for cue in cues.sorted(by: { $0.beat < $1.beat }) {
            let start = ms(cue.beat), end = ms(cue.beat + cue.length)
            let targets = cue.target == "all" ? ["A", "B", "C"] : [cue.target]
            guard end - start >= 1600, end <= 3_600_000,
                  targets.allSatisfy({ start >= (ends[$0] ?? 0) }) else { return nil }
            for target in targets { ends[target] = end }
            compiled.append(["startMs": start, "durationMs": end-start, "effect": cue.effect,
                             "color": cue.color, "secondary": cue.secondary, "level": cue.level, "target": cue.target])
        }
        return ["version": 1, "name": name, "bpm": bpm, "durationMs": ends.values.max() ?? 0, "cues": compiled]
    }
}

struct StudioCue: Codable, Identifiable {
    let id, effect, color, secondary, target: String
    let beat, length, level: Double
    var isValid: Bool {
        validId(id) && (0...2047).contains(beat) && (1...128).contains(length) &&
        beat + length <= 2048 && (beat * 4).rounded() == beat * 4 &&
        (length * 4).rounded() == length * 4 && (0...1).contains(level) &&
        ["solid", "fade-in", "fade-out", "gradient", "pulse", "wave", "blackout"].contains(effect) &&
        validColor(color) && validColor(secondary) && ["all", "A", "B", "C"].contains(target)
    }
}
