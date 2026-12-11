import XCTest
@testable import NanoIM

final class UsageTelemetryTests: XCTestCase {
    func testActivityRequiresConsentAndOnlyRecordsActualInteractionOncePerMinute() {
        var gate = UsageActivityGate()
        XCTAssertFalse(gate.interaction(at: 120))
        gate.update(enabled: true, generation: "first")
        XCTAssertTrue(gate.interaction(at: 120))
        XCTAssertFalse(gate.interaction(at: 140))
        XCTAssertTrue(gate.interaction(at: 180))
        gate.pause()
        XCTAssertFalse(gate.interaction(at: 240))
        gate.update(enabled: true, generation: "second", allowResume: true)
        XCTAssertTrue(gate.interaction(at: 240))
    }
    func testPausedStateCannotBeUndoneByStaleConsentRefresh() {
        var gate = UsageActivityGate()
        gate.update(enabled: true, generation: "first")
        let revision = gate.revision
        gate.pause()
        gate.update(enabled: true, generation: "first", expectedRevision: revision)
        XCTAssertFalse(gate.interaction(at: 120))
        gate.update(enabled: true, generation: "first")
        XCTAssertFalse(gate.interaction(at: 180))
    }
}
