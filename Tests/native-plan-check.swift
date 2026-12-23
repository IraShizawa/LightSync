import Foundation

@main
struct NativePlanCheck {
    static func main() throws {
        let url = URL(fileURLWithPath: "Tests/fixtures/studio-plan-cross-platform.json")
        let raw = try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as! [String: Any]
        let planData = try JSONSerialization.data(withJSONObject: raw["plan"]!)
        let plan = try StudioPlan.decode(planData)
        let expected = raw["expected"] as! [Any]
        precondition(plan.events[0].songs.count == expected.count)
        for (song, target) in zip(plan.events[0].songs, expected) {
            if target is NSNull {
                precondition(song.program() == nil, "\(song.id) must not be playable")
            } else {
                guard let program = song.program() else { fatalError("Valid song rejected") }
                let actual = try JSONSerialization.data(withJSONObject: program, options: [.sortedKeys])
                let wanted = try JSONSerialization.data(withJSONObject: target, options: [.sortedKeys])
                precondition(actual == wanted, "Wire mismatch for \(song.id)")
            }
        }
        var bad = raw["plan"] as! [String: Any]
        bad["version"] = 2
        precondition((try? StudioPlan.decode(JSONSerialization.data(withJSONObject: bad))) == nil)
        precondition((try? StudioPlan.decode(Data(repeating: 0, count: 4_000_001))) == nil)
        for (name, invalid) in raw["invalidPlans"] as! [String: Any] {
            let data = try JSONSerialization.data(withJSONObject: invalid)
            precondition((try? StudioPlan.decode(data)) == nil, "Invalid plan accepted: \(name)")
        }
        let roundtrip = try StudioPlan.decode(JSONEncoder().encode(plan))
        precondition(roundtrip.events[0].songs[0].program() != nil)
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        let source = folder.appendingPathComponent("incoming.json")
        let destination = folder.appendingPathComponent("stored.json")
        try planData.write(to: source)
        _ = try StudioPlanFile.replace(from: source, at: destination)
        let original = try Data(contentsOf: destination)
        let originalSource = try Data(contentsOf: source)
        precondition(originalSource == planData)
        let restored = try StudioPlanFile.read(destination)
        precondition(restored.events[0].songs.count == plan.events[0].songs.count)
        for invalidData in [Data("not json".utf8), Data(repeating: 0, count: StudioPlan.maxBytes + 1)] {
            try invalidData.write(to: source)
            precondition((try? StudioPlanFile.replace(from: source, at: destination)) == nil)
            let stillStored = try Data(contentsOf: destination)
            let stillSource = try Data(contentsOf: source)
            precondition(stillStored == original && stillSource == invalidData)
        }
        var replacement = raw["plan"] as! [String: Any]
        var events = replacement["events"] as! [[String: Any]]
        events[0]["name"] = "別公演"
        replacement["events"] = events
        try JSONSerialization.data(withJSONObject: replacement).write(to: source)
        _ = try StudioPlanFile.replace(from: source, at: destination)
        let updated = try StudioPlanFile.read(destination)
        precondition(updated.events[0].name == "別公演")
        print("PASS: native plan validation, wire timing and bounded atomic file replacement")
    }
}
