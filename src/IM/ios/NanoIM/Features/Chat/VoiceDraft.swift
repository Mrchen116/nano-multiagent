import AVFAudio
import SwiftUI
import UIKit

/// Pure gesture evaluation for Telegram/WhatsApp-style hold-to-record interactions:
/// slide left to cancel, slide up to lock hands-free recording.
struct VoiceGestureEval: Equatable, Sendable {
    enum Action: Equatable, Sendable {
        case none, cancel, lock
    }

    static let cancelThreshold: CGFloat = 80
    static let lockThreshold: CGFloat = 52
    static let zero = VoiceGestureEval(cancelProgress: 0, lockProgress: 0, action: .none, horizontalShift: 0, verticalShift: 0)

    let cancelProgress: CGFloat
    let lockProgress: CGFloat
    let action: Action
    let horizontalShift: CGFloat
    let verticalShift: CGFloat

    static func evaluate(translation: CGSize) -> VoiceGestureEval {
        let dx = translation.width
        let dy = translation.height
        let left = max(0, -dx)
        let up = max(0, -dy)
        guard left >= 8 || up >= 8 else { return .zero }

        // Prefer the dominant drag axis so slight finger drift does not trigger both gestures.
        if left >= up * 0.9 && left >= 8 {
            let progress = min(1, max(0, (left - 10) / (cancelThreshold - 10)))
            let action: Action = left >= cancelThreshold ? .cancel : .none
            return VoiceGestureEval(cancelProgress: progress, lockProgress: 0, action: action,
                                    horizontalShift: -min(left, cancelThreshold + 24), verticalShift: 0)
        }
        if up > left && up >= 8 {
            let progress = min(1, max(0, (up - 8) / (lockThreshold - 8)))
            let action: Action = up >= lockThreshold ? .lock : .none
            return VoiceGestureEval(cancelProgress: 0, lockProgress: progress, action: action,
                                    horizontalShift: 0, verticalShift: -min(up, lockThreshold + 16))
        }
        return .zero
    }
}

@MainActor @Observable
final class VoiceDraft {
    enum Phase: Equatable {
        case idle
        case permission
        case holding(Date)
        case locked(Date)
        case transcribing
        case ready(String)
    }

    static let waveformSamples = 24
    private static let idleLevel: CGFloat = 0.14

    private(set) var phase: Phase = .idle
    private(set) var gesture: VoiceGestureEval = .zero
    private(set) var levels: [CGFloat] = Array(repeating: idleLevel, count: waveformSamples)
    private(set) var currentLevel: CGFloat = idleLevel
    var notice: String?

    private var recorder: AVAudioRecorder?
    private var work: Task<Void, Never>?
    private var meterWork: Task<Void, Never>?
    private var noticeWork: Task<Void, Never>?

    var isHolding: Bool { if case .holding = phase { return true }; return false }
    var isLocked: Bool { if case .locked = phase { return true }; return false }
    var isRecording: Bool { isHolding || isLocked }
    var isTranscribing: Bool { phase == .transcribing }
    var busy: Bool { phase != .idle }
    var cancelling: Bool { isHolding && gesture.action == .cancel }

    var recordingStart: Date? {
        switch phase {
        case .holding(let start), .locked(let start): return start
        default: return nil
        }
    }

    func begin(client: IMClient, startLocked: Bool = false) {
        guard !busy else { return }
        clearNotice()
        switch AVAudioApplication.shared.recordPermission {
        case .undetermined:
            phase = .permission
            work = Task {
                let allowed = await AVAudioApplication.requestRecordPermission()
                guard !Task.isCancelled else { return }
                phase = .idle
                showNotice(allowed ? L("按住麦克风开始说话", "Hold the mic to speak") : permissionHint, autoDismiss: allowed)
            }
        case .granted:
            record(client: client, startLocked: startLocked)
        default:
            showNotice(permissionHint, autoDismiss: false)
        }
    }

    func updateHold(translation: CGSize) {
        guard case .holding(let start) = phase else { return }
        let previousAction = gesture.action
        let next = VoiceGestureEval.evaluate(translation: translation)
        if next.action == .lock {
            gesture = .zero
            phase = .locked(start)
            UIImpactFeedbackGenerator(style: .rigid).impactOccurred()
            return
        }
        gesture = next
        if next.action == .cancel && previousAction != .cancel {
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
        }
    }

    func finish(client: IMClient) {
        guard isRecording, let clip = recorder else { return }
        let wasHolding = isHolding
        if wasHolding && cancelling { cancel(); return }
        if wasHolding && clip.currentTime < 0.3 {
            cancel()
            showNotice(L("按住说话，上滑可锁定录音", "Hold to speak, slide up to lock"), autoDismiss: true)
            return
        }
        stopTasksAndRecorder(deleteRecording: false)
        defer { clip.deleteRecording() }
        guard let audio = try? Data(contentsOf: clip.url), !audio.isEmpty else {
            phase = .idle
            showNotice(L("没有录到声音，请再试一次。", "No audio recorded. Try again."), autoDismiss: false)
            return
        }
        phase = .transcribing
        work = Task {
            do {
                let transcript = try await client.transcribe(audio)
                guard !Task.isCancelled else { return }
                phase = .ready(transcript)
            } catch {
                guard !Task.isCancelled else { return }
                phase = .idle
                switch (error as? APIError)?.status {
                case 422: showNotice(L("没有听清，请再说一次。", "No speech recognized. Try again."), autoDismiss: false)
                case 429: showNotice(L("语音输入较频繁，请稍后再试。", "Too many recordings. Try again shortly."), autoDismiss: false)
                case 503: showNotice(L("当前 IM 尚未开通语音转文字。", "Voice transcription hasn’t been enabled on this IM server."), autoDismiss: false)
                default: showNotice(L("转写失败，请检查连接后重新录音。", "Transcription failed. Check your connection and record again."), autoDismiss: false)
                }
            }
        }
    }

    func cancel() {
        stopTasksAndRecorder(deleteRecording: true)
        phase = .idle
        clearNotice()
    }

    func consumeReady() {
        if case .ready = phase {
            phase = .idle
        }
    }

    /// Map AVAudioRecorder decibels (-160...0 dB) into a lively 0.10...1.0 visual level.
    static func normalizedLevel(decibels: Float) -> CGFloat {
        guard decibels.isFinite else { return idleLevel }
        let floorDb: Float = -50
        let clamped = max(floorDb, min(0, decibels))
        let linear = CGFloat((clamped - floorDb) / -floorDb)
        return max(0.10, min(1.0, 0.10 + pow(linear, 0.75) * 0.90))
    }

    // A new segment belongs at the end of the latest editable text, even if the user
    // continued typing during the request. Preserve existing whitespace verbatim.
    static func appending(_ segment: String, to draft: String) -> String {
        let text = segment.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let first = text.first, let last = draft.last else { return draft + text }
        let space = last.isASCII && first.isASCII && !last.isWhitespace &&
            (first.isLetter || first.isNumber)
        return draft + (space ? " " : "") + text
    }

    private var permissionHint: String {
        L("请在系统设置中允许 Crewden 使用麦克风。", "Allow microphone access for Crewden in Settings.")
    }

    private func record(client: IMClient, startLocked: Bool) {
        let session = AVAudioSession.sharedInstance()
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".m4a")
        do {
            try session.setCategory(.record, mode: .default)
            try session.setActive(true)
            let clip = try AVAudioRecorder(url: url, settings: [
                AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 24000,
                AVNumberOfChannelsKey: 1, AVEncoderBitRateKey: 48000
            ])
            clip.isMeteringEnabled = true
            recorder = clip
            guard clip.record() else { throw CocoaError(.fileWriteUnknown) }
            resetWaveform()
            gesture = .zero
            phase = startLocked ? .locked(.now) : .holding(.now)
            UIImpactFeedbackGenerator(style: .medium).impactOccurred()
            startMetering(clip: clip)
            work = Task {
                try? await Task.sleep(for: .seconds(60))
                guard !Task.isCancelled else { return }
                finish(client: client)
            }
        } catch {
            cancel()
            try? FileManager.default.removeItem(at: url)
            try? session.setActive(false, options: .notifyOthersOnDeactivation)
            showNotice(L("无法开始录音，请检查麦克风后重试。", "Couldn’t start recording. Check your microphone and try again."), autoDismiss: false)
        }
    }

    private func startMetering(clip: AVAudioRecorder) {
        meterWork?.cancel()
        meterWork = Task {
            while !Task.isCancelled && isRecording {
                clip.updateMeters()
                let sample = Self.normalizedLevel(decibels: clip.averagePower(forChannel: 0))
                currentLevel = sample
                levels.removeFirst()
                levels.append(sample)
                try? await Task.sleep(for: .milliseconds(65))
            }
        }
    }

    private func stopTasksAndRecorder(deleteRecording: Bool) {
        work?.cancel(); work = nil
        meterWork?.cancel(); meterWork = nil
        gesture = .zero
        resetWaveform()
        if let recorder {
            recorder.stop()
            if deleteRecording { recorder.deleteRecording() }
            self.recorder = nil
            try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        }
    }

    private func resetWaveform() {
        levels = Array(repeating: Self.idleLevel, count: Self.waveformSamples)
        currentLevel = Self.idleLevel
    }

    private func showNotice(_ text: String, autoDismiss: Bool) {
        noticeWork?.cancel(); noticeWork = nil
        notice = text
        if autoDismiss {
            noticeWork = Task {
                try? await Task.sleep(for: .seconds(3))
                guard !Task.isCancelled else { return }
                if notice == text { notice = nil }
            }
        }
    }

    private func clearNotice() {
        noticeWork?.cancel(); noticeWork = nil
        notice = nil
    }
}
