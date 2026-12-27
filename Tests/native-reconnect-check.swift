import Foundation

@main
struct NativeReconnectCheck {
    static func main() {
        let cases: [(Double, [Int])] = [
            (0, [600,1200,2400,4800,4800]),
            (0.5, [800,1600,3200,6400,6400]),
            (1, [1000,2000,4000,8000,8000])
        ]
        for (random, expected) in cases {
            var policy = AudienceReconnect()
            for value in expected { precondition(policy.nextDelay(random: random) == value) }
            policy.received(at: 0)
            policy.received(at: 4999)
            precondition(policy.nextDelay(random: random) == expected.last!)
            policy.received(at: 6000)
            policy.received(at: 11000)
            precondition(policy.nextDelay(random: random) == expected[0])
            _ = policy.nextDelay(random: random)
            policy.reset()
            precondition(policy.nextDelay(random: random) == expected[0])
        }
        let spread = (0..<120).map { i in
            var policy = AudienceReconnect()
            return policy.nextDelay(random: Double(i) / 119)
        }
        precondition(spread.min() == 600 && spread.max() == 1000 && Set(spread).count == 120)
        print("PASS: native bounded reconnect delay, stable reset and 120-client spread")
    }
}
