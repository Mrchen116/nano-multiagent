import Foundation

/// The app calls this only for a real foreground interaction, never from a heartbeat.
struct UsageActivityGate {
    private(set) var enabled = false
    private(set) var generation = ""
    private(set) var revision = 0
    private var lastMinute: Int?
    private(set) var suspended = false

    mutating func update(enabled: Bool, generation: String, expectedRevision: Int? = nil, allowResume: Bool = false) {
        if let expectedRevision, expectedRevision != revision { return }
        if self.generation != generation { lastMinute = nil }
        if allowResume { suspended = false }
        self.enabled = enabled && !suspended
        self.generation = generation
    }
    mutating func resetAccount() { enabled = false; generation = ""; suspended = false; lastMinute = nil; revision += 1 }
    mutating func beginChange(enabled: Bool) {
        revision += 1; self.enabled = false; suspended = !enabled; lastMinute = nil
    }
    mutating func pause() { suspended = true; enabled = false; revision += 1; lastMinute = nil }
    mutating func interaction(at time: TimeInterval) -> Bool {
        guard enabled, !generation.isEmpty else { return false }
        let minute = Int(time / 60)
        guard lastMinute != minute else { return false }
        lastMinute = minute
        return true
    }
}
