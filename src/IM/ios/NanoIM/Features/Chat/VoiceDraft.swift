import AVFAudio
import SwiftUI

@MainActor @Observable
final class VoiceDraft {
    enum Phase: Equatable {
        case idle, permission, recording(Date), transcribing, ready(String)
    }

    private(set) var phase: Phase = .idle
    var cancelling = false
    var notice: String?
    private var recorder: AVAudioRecorder?
    private var work: Task<Void, Never>?
    var busy: Bool { phase != .idle }

    func begin(client: IMClient) {
        guard !busy else { return }
        notice = nil
        switch AVAudioApplication.shared.recordPermission {
        case .undetermined:
            phase = .permission
            work = Task {
                let allowed = await AVAudioApplication.requestRecordPermission()
                guard !Task.isCancelled else { return }
                phase = .idle
                notice = allowed ? L("按住麦克风开始说话", "Hold the mic to speak") : permissionHint
            }
        case .granted:
            record(client: client)
        default:
            notice = permissionHint
        }
    }

    private var permissionHint: String {
        L("请在系统设置中允许 Crewden 使用麦克风。", "Allow microphone access for Crewden in Settings.")
    }

    private func record(client: IMClient) {
        let session = AVAudioSession.sharedInstance()
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".m4a")
        do {
            try session.setCategory(.record, mode: .default)
            try session.setActive(true)
            let clip = try AVAudioRecorder(url: url, settings: [
                AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 24000,
                AVNumberOfChannelsKey: 1, AVEncoderBitRateKey: 48000
            ])
            recorder = clip
            guard clip.record() else { throw CocoaError(.fileWriteUnknown) }
            phase = .recording(.now)
            work = Task {
                try? await Task.sleep(for: .seconds(60))
                guard !Task.isCancelled else { return }
                finish(client: client)
            }
        } catch {
            cancel()
            try? FileManager.default.removeItem(at: url)
            try? session.setActive(false, options: .notifyOthersOnDeactivation)
            notice = L("无法开始录音，请检查麦克风后重试。", "Couldn’t start recording. Check your microphone and try again.")
        }
    }

    func finish(client: IMClient) {
        guard case .recording = phase, let clip = recorder else { return }
        if cancelling { cancel(); return }
        guard clip.currentTime >= 0.3 else {
            cancel()
            notice = L("按住麦克风说话，松手转文字", "Hold the mic to speak, then release to transcribe")
            return
        }
        work?.cancel()
        clip.stop()
        recorder = nil
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        defer { clip.deleteRecording() }
        guard let audio = try? Data(contentsOf: clip.url), !audio.isEmpty else {
            phase = .idle
            notice = L("没有录到声音，请再试一次。", "No audio recorded. Try again.")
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
                case 422: notice = L("没有听清，请再说一次。", "No speech recognized. Try again.")
                case 429: notice = L("语音输入较频繁，请稍后再试。", "Too many recordings. Try again shortly.")
                case 503: notice = L("当前 IM 尚未开通语音转文字。", "Voice transcription hasn’t been enabled on this IM server.")
                default: notice = L("转写失败，请检查连接后重新录音。", "Transcription failed. Check your connection and record again.")
                }
            }
        }
    }

    func cancel() {
        work?.cancel()
        work = nil
        if let recorder {
            recorder.stop()
            recorder.deleteRecording()
            self.recorder = nil
            try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        }
        phase = .idle
        cancelling = false
        notice = nil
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
}

struct VoiceDraftButton: View {
    let voice: VoiceDraft
    let client: IMClient
    @Binding var draft: String
    var enabled = true
    var composing = false
    @Environment(\.scenePhase) private var scenePhase
    @GestureState private var fingerDown = false
    @State private var touching = false

    var body: some View {
        Image(systemName: "mic.fill")
            .font(.system(size: 19, weight: .semibold))
            .foregroundStyle(recording ? .white : NanoTheme.accent)
            .frame(width: 34, height: 34)
            .background(recording ? (voice.cancelling ? Color.red : NanoTheme.accent) : NanoTheme.accent.opacity(0.1), in: Circle())
            .frame(width: 44, height: 44)
            .contentShape(Rectangle())
            .gesture(DragGesture(minimumDistance: 0, coordinateSpace: .global)
                .updating($fingerDown) { _, down, _ in down = true }
                .onChanged { event in
                    if !touching {
                        touching = true
                        voice.begin(client: client)
                    }
                    if recording { voice.cancelling = event.translation.height < -48 }
                }
                .onEnded { event in
                    touching = false
                    if recording { voice.cancelling = event.translation.height < -48 }
                    voice.finish(client: client)
                })
            .disabled(!enabled)
            .opacity(enabled ? 1 : 0.45)
            .accessibilityElement()
            .accessibilityAddTraits(.isButton)
            .accessibilityLabel(recording ? L("结束录音并转写", "Finish recording and transcribe") : L("按住说话", "Hold to speak"))
            .accessibilityHint(L("轻点两下开始或结束录音", "Double-tap to start or finish recording"))
            .accessibilityIdentifier("composer.voice")
            .accessibilityAction { if recording { voice.finish(client: client) } else { voice.begin(client: client) } }
            .accessibilityAction(named: L("取消录音", "Cancel recording")) { voice.cancel() }
            .onChange(of: voice.phase) { _, _ in appendIfReady() }
            .onChange(of: composing) { _, _ in appendIfReady() }
            .onChange(of: enabled) { _, value in if !value { voice.cancel() } }
            .onChange(of: fingerDown) { _, down in
                // A cancelled gesture resets GestureState without delivering onEnded.
                if !down && touching {
                    touching = false
                    if recording { voice.cancel() }
                }
            }
            .onChange(of: scenePhase) { _, value in
                if value == .background || (value == .inactive && recording) {
                    voice.cancel()
                    touching = false
                }
            }
            .onReceive(NotificationCenter.default.publisher(for: AVAudioSession.interruptionNotification)) { note in
                if recording, (note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt) == AVAudioSession.InterruptionType.began.rawValue {
                    voice.cancel()
                    voice.notice = L("录音已中断，请重新按住说话。", "Recording interrupted. Hold to record again.")
                }
            }
            .onDisappear { voice.cancel(); touching = false }
    }

    private var recording: Bool { if case .recording = voice.phase { return true }; return false }

    private func appendIfReady() {
        guard enabled, !composing, case let .ready(text) = voice.phase else { return }
        draft = VoiceDraft.appending(text, to: draft)
        voice.cancel()
    }
}

struct VoiceDraftStatus: View {
    let voice: VoiceDraft

    @ViewBuilder var body: some View {
        switch voice.phase {
        case .recording(let start):
            HStack(spacing: 9) {
                Image(systemName: voice.cancelling ? "xmark.circle.fill" : "waveform")
                Text(voice.cancelling ? L("松手取消", "Release to cancel") : L("松手转文字 · 上滑取消", "Release to transcribe · Slide up to cancel"))
                Spacer()
                Text(start, style: .timer).monospacedDigit().fixedSize()
            }
            .font(.subheadline.weight(.medium)).foregroundStyle(voice.cancelling ? Color.red : NanoTheme.accent)
            .padding(10).background(NanoTheme.canvas, in: RoundedRectangle(cornerRadius: 12))
        case .transcribing:
            HStack(spacing: 8) { ProgressView().controlSize(.small); Text(L("正在转文字…", "Transcribing…")) }
                .font(.subheadline).foregroundStyle(NanoTheme.muted).frame(maxWidth: .infinity, alignment: .leading)
        default:
            if let notice = voice.notice {
                Text(notice).font(.footnote).foregroundStyle(NanoTheme.muted).frame(maxWidth: .infinity, alignment: .leading)
            }
        }
    }
}
