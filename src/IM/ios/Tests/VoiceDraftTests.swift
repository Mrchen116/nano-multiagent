import XCTest
@testable import NanoIM

@MainActor
final class VoiceDraftTests: XCTestCase {
    func testAppendsToCurrentEditedDraftWithoutReformattingIt() {
        XCTAssertEqual(VoiceDraft.appending(" 明早。 ", to: ""), "明早。")
        XCTAssertEqual(VoiceDraft.appending("三点开会。", to: "明天"), "明天三点开会。")
        XCTAssertEqual(VoiceDraft.appending("Updated plan", to: "At 3."), "At 3. Updated plan")
        XCTAssertEqual(VoiceDraft.appending("Next", to: "Plan\n"), "Plan\nNext")
        XCTAssertEqual(VoiceDraft.appending("", to: "还在编辑"), "还在编辑")
    }

    func testGestureEvaluationSupportsSlideLeftCancelAndSlideUpLock() {
        XCTAssertEqual(VoiceGestureEval.evaluate(translation: .zero), .zero)
        XCTAssertEqual(VoiceGestureEval.evaluate(translation: CGSize(width: -4, height: -4)), .zero)

        let partialLeft = VoiceGestureEval.evaluate(translation: CGSize(width: -45, height: -5))
        XCTAssertEqual(partialLeft.action, .none)
        XCTAssertGreaterThan(partialLeft.cancelProgress, 0.4)
        XCTAssertEqual(partialLeft.lockProgress, 0)

        let fullLeft = VoiceGestureEval.evaluate(translation: CGSize(width: -84, height: -10))
        XCTAssertEqual(fullLeft.action, .cancel)
        XCTAssertEqual(fullLeft.cancelProgress, 1)

        let partialUp = VoiceGestureEval.evaluate(translation: CGSize(width: -6, height: -30))
        XCTAssertEqual(partialUp.action, .none)
        XCTAssertGreaterThan(partialUp.lockProgress, 0.4)
        XCTAssertEqual(partialUp.cancelProgress, 0)

        let fullUp = VoiceGestureEval.evaluate(translation: CGSize(width: -4, height: -56))
        XCTAssertEqual(fullUp.action, .lock)
        XCTAssertEqual(fullUp.lockProgress, 1)
    }

    func testNormalizedAudioLevelMapsDecibelsSafely() {
        XCTAssertEqual(VoiceDraft.normalizedLevel(decibels: -160), 0.10, accuracy: 0.001)
        XCTAssertEqual(VoiceDraft.normalizedLevel(decibels: -50), 0.10, accuracy: 0.001)
        let speech = VoiceDraft.normalizedLevel(decibels: -20)
        XCTAssertGreaterThan(speech, 0.5)
        XCTAssertLessThan(speech, 0.95)
        XCTAssertEqual(VoiceDraft.normalizedLevel(decibels: 0), 1.0, accuracy: 0.001)
        XCTAssertEqual(VoiceDraft.normalizedLevel(decibels: .nan), 0.14, accuracy: 0.001)
    }

    func testClearNoticeDismissesPersistentErrorBanner() {
        let draft = VoiceDraft()
        draft.notice = "Transcription failed."
        XCTAssertNotNil(draft.notice)
        draft.clearNotice()
        XCTAssertNil(draft.notice)
    }
}
