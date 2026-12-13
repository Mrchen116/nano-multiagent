import Foundation

/// The app calls this only for a real foreground interaction, never from a heartbeat.
struct UsageActivityGate {
    private(set) var enabled = false
    private(set) var generation = ""
    private(set) var revision = 0
    private var lastMinute: Int?
    private(set) var pendingChoice: UsageConsentInput?

    mutating func update(enabled: Bool, generation: String, expectedRevision: Int? = nil, allowResume: Bool = false) {
        if let expectedRevision, expectedRevision != revision { return }
        if self.generation != generation { lastMinute = nil }
        if allowResume {
            // A GET issued during the write can still carry the previous grant.
            revision += 1
            pendingChoice = nil
        }
        self.enabled = enabled && pendingChoice == nil
        self.generation = generation
    }
    mutating func resetAccount() { enabled = false; generation = ""; pendingChoice = nil; lastMinute = nil; revision += 1 }
    mutating func beginChange(_ choice: UsageConsentInput) {
        revision += 1
        enabled = false
        pendingChoice = choice
        lastMinute = nil
    }
    mutating func interaction(at time: TimeInterval) -> Bool {
        guard enabled, !generation.isEmpty else { return false }
        let minute = Int(time / 60)
        guard lastMinute != minute else { return false }
        lastMinute = minute
        return true
    }
}
