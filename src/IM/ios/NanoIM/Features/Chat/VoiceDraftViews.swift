import AVFAudio
import SwiftUI

/// Status banner above the composer row: shows existing draft preview while appending by voice,
/// active transcription progress with abort, or inline error/hint notices.
struct VoiceDraftStatus: View {
    let voice: VoiceDraft
    var draft: String = ""

    @ViewBuilder var body: some View {
        if voice.isRecording, !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            HStack(alignment: .top, spacing: 8) {
                Image(systemName: "text.append")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(NanoTheme.accent)
                    .padding(.top, 2)
                Text(draft)
                    .font(.footnote)
                    .foregroundStyle(NanoTheme.ink)
                    .lineLimit(2)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .background(NanoTheme.canvas, in: RoundedRectangle(cornerRadius: 12))
            .overlay(RoundedRectangle(cornerRadius: 12).stroke(NanoTheme.border, lineWidth: 0.5))
            .accessibilityIdentifier("composer.voice.draftPreview")
        } else if voice.isTranscribing {
            HStack(spacing: 8) {
                ProgressView().controlSize(.small)
                Text(L("正在转文字…", "Transcribing…"))
                    .font(.subheadline)
                    .foregroundStyle(NanoTheme.muted)
                Spacer()
                Button { voice.cancel() } label: {
                    Image(systemName: "xmark.circle.fill")
                        .font(.callout)
                        .foregroundStyle(NanoTheme.muted)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(L("取消转写", "Cancel transcription"))
                .accessibilityIdentifier("composer.voice.abort")
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .background(NanoTheme.canvas, in: RoundedRectangle(cornerRadius: 12))
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("composer.voice.transcribing")
        } else if let notice = voice.notice {
            HStack(spacing: 6) {
                Image(systemName: "info.circle")
                    .font(.footnote)
                Text(notice)
                    .font(.footnote)
                    .frame(maxWidth: .infinity, alignment: .leading)
                Button { voice.clearNotice() } label: {
                    Image(systemName: "xmark.circle.fill")
                        .font(.footnote)
                        .foregroundStyle(NanoTheme.muted)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(L("关闭提示", "Dismiss notice"))
                .accessibilityIdentifier("composer.voice.dismissNotice")
            }
            .foregroundStyle(NanoTheme.muted)
            .padding(.horizontal, 4)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("composer.voice.notice")
        }
    }
}

/// Owns composer-scoped voice draft lifecycle (appending transcripts, background/interruption cancellation,
/// and cleanup when leaving the conversation or thread). Mounted on the outer composer container so
/// transitions between holding and locked bars never cancel an active locked recording.
struct VoiceDraftLifecycle: ViewModifier {
    let voice: VoiceDraft
    @Binding var draft: String
    let enabled: Bool
    let composing: Bool
    let scopeID: String
    @Environment(\.scenePhase) private var scenePhase

    func body(content: Content) -> some View {
        content
            .onChange(of: voice.phase) { _, _ in appendIfReady() }
            .onChange(of: composing) { _, _ in appendIfReady() }
            .onChange(of: draft) { oldValue, newValue in
                if oldValue != newValue, voice.notice != nil, !voice.isRecording {
                    voice.clearNotice()
                }
            }
            .onChange(of: enabled) { _, value in if !value { voice.cancel() } }
            .onChange(of: scopeID) { _, _ in voice.cancel() }
            .onChange(of: scenePhase) { _, value in
                if value == .background || (value == .inactive && voice.isRecording) {
                    voice.cancel()
                }
            }
            .onReceive(NotificationCenter.default.publisher(for: AVAudioSession.interruptionNotification)) { note in
                if voice.isRecording,
                   (note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt) == AVAudioSession.InterruptionType.began.rawValue {
                    voice.cancel()
                    voice.notice = L("录音已中断，请重新按住说话。", "Recording interrupted. Hold to record again.")
                }
            }
            .onDisappear { voice.cancel() }
    }

    private func appendIfReady() {
        guard enabled, !composing, case let .ready(text) = voice.phase else { return }
        draft = VoiceDraft.appending(text, to: draft)
        voice.consumeReady()
    }
}

extension View {
    func voiceDraftLifecycle(_ voice: VoiceDraft, draft: Binding<String>, enabled: Bool, composing: Bool, scopeID: String) -> some View {
        modifier(VoiceDraftLifecycle(voice: voice, draft: draft, enabled: enabled, composing: composing, scopeID: scopeID))
    }
}

/// Hold-to-record microphone trigger with Telegram/WhatsApp-style enlarged orb and floating lock pill.
/// Stays mounted across idle -> holding transitions so SwiftUI DragGesture never drops.
struct VoiceDraftButton: View {
    let voice: VoiceDraft
    let client: IMClient
    var enabled = true
    var compact = false
    var hasDraftPreview = false
    @GestureState private var fingerDown = false
    @State private var touching = false

    var body: some View {
        let holding = voice.isHolding
        let cancelling = voice.cancelling
        Group {
            if compact {
                Image(systemName: "mic.fill")
                    .font(.system(size: 17, weight: .medium))
                    .foregroundStyle(NanoTheme.accent)
                    .frame(width: 32, height: 32)
                    .frame(width: 36, height: 36)
            } else {
                Image(systemName: "mic.fill")
                    .font(.system(size: 18, weight: .semibold))
                    .foregroundStyle(NanoTheme.accent)
                    .frame(width: 36, height: 36)
                    .background(NanoTheme.softAccent, in: Circle())
                    .frame(width: 40, height: 40)
            }
        }
        .opacity(holding ? 0 : (enabled ? 1 : 0.45))
        .contentShape(Rectangle())
        .overlay {
            if holding {
                holdingVisuals(cancelling: cancelling)
                    .allowsHitTesting(false)
            }
        }
        .gesture(DragGesture(minimumDistance: 0, coordinateSpace: .global)
            .updating($fingerDown) { _, down, _ in down = true }
            .onChanged { event in
                if !touching {
                    touching = true
                    voice.begin(client: client)
                }
                if voice.isHolding {
                    voice.updateHold(translation: event.translation)
                }
            }
            .onEnded { event in
                touching = false
                if voice.isHolding {
                    voice.updateHold(translation: event.translation)
                    if voice.isHolding {
                        voice.finish(client: client)
                    }
                }
            })
        .disabled(!enabled || voice.isTranscribing)
        .zIndex(holding ? 20 : 0)
        .accessibilityElement()
        .accessibilityAddTraits(.isButton)
        .accessibilityLabel(L("按住说话", "Hold to speak"))
        .accessibilityHint(L("按住录音，左滑取消，上滑锁定；轻点两下进入免手按录音",
                             "Hold to record, slide left to cancel, slide up to lock; double-tap for hands-free recording"))
        .accessibilityIdentifier("composer.voice")
        .accessibilityAction {
            if voice.isRecording { voice.finish(client: client) }
            else { voice.begin(client: client, startLocked: true) }
        }
        .accessibilityAction(named: L("取消录音", "Cancel recording")) { voice.cancel() }
        .onChange(of: fingerDown) { _, down in
            // A system-cancelled gesture resets GestureState without delivering onEnded.
            // Only cancel while still in hold mode; locked mode intentionally survives finger lift.
            if !down && touching {
                touching = false
                if voice.isHolding { voice.cancel() }
            }
        }
        .onDisappear {
            let wasTouching = touching
            touching = false
            // Cancel if the trigger unmounts mid-hold (e.g. attachment upload completes and flips layout).
            // Locked mode has already transitioned phase to .locked before unmount, so it stays active.
            if wasTouching && voice.isHolding { voice.cancel() }
        }
    }

    @ViewBuilder
    private func holdingVisuals(cancelling: Bool) -> some View {
        let level = voice.currentLevel
        let lockProgress = voice.gesture.lockProgress
        let cancelProgress = voice.gesture.cancelProgress
        let tint: Color = cancelling ? .red : NanoTheme.accent

        ZStack {
            // Floating vertical lock capsule above the orb (clears draft preview banner when appending).
            VStack(spacing: 5) {
                Image(systemName: lockProgress > 0.65 ? "lock.fill" : "lock.open.fill")
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundStyle(lockProgress > 0.15 ? NanoTheme.accent : NanoTheme.muted)
                    .scaleEffect(1 + lockProgress * 0.18)
                Image(systemName: "chevron.up")
                    .font(.system(size: 11, weight: .bold))
                    .foregroundStyle(NanoTheme.muted.opacity(max(0.25, 1 - lockProgress)))
                    .offset(y: -lockProgress * 4)
            }
            .frame(width: 40, height: 64)
            .background(NanoTheme.surface, in: Capsule())
            .overlay(Capsule().stroke(lockProgress > 0.25 ? NanoTheme.accent : NanoTheme.border, lineWidth: lockProgress > 0.25 ? 1.5 : 0.8))
            .shadow(color: .black.opacity(0.10), radius: 8, y: 3)
            .offset(y: (hasDraftPreview ? -124 : -78) - lockProgress * 14)
            .opacity(max(0, 1 - cancelProgress * 2.2))

            // Audio-reactive breathing halo + enlarged orb moving together under the thumb.
            ZStack {
                Circle()
                    .fill(tint.opacity(0.18))
                    .frame(width: 62, height: 62)
                    .scaleEffect(1.08 + level * 0.42)
                    .animation(.easeOut(duration: 0.08), value: level)

                Circle()
                    .fill(tint)
                    .frame(width: 62, height: 62)
                    .shadow(color: tint.opacity(0.32), radius: 10, y: 3)
                    .overlay {
                        Image(systemName: cancelling ? "trash.fill" : "mic.fill")
                            .font(.system(size: 24, weight: .semibold))
                            .foregroundStyle(cancelling ? Color.white : NanoTheme.accentForeground)
                    }
            }
            .offset(x: voice.gesture.horizontalShift * 0.20, y: voice.gesture.verticalShift * 0.28)
        }
    }
}

/// Full-width holding bar rendered behind the active VoiceDraftButton while holding.
struct VoiceHoldingBar: View {
    let voice: VoiceDraft
    var trailingClearance: CGFloat = 68

    var body: some View {
        let cancelling = voice.cancelling
        let cancelProgress = voice.gesture.cancelProgress
        HStack(spacing: 10) {
            if let start = voice.recordingStart {
                HStack(spacing: 6) {
                    Circle()
                        .fill(Color.red)
                        .frame(width: 8, height: 8)
                    Text(start, style: .timer)
                        .font(.subheadline.weight(.medium))
                        .monospacedDigit()
                        .foregroundStyle(NanoTheme.ink)
                        .fixedSize()
                }
            }
            VoiceWaveformBars(levels: voice.levels, barCount: 8, tint: cancelling ? .red : NanoTheme.accent)
            Spacer(minLength: 4)
            if cancelling {
                HStack(spacing: 5) {
                    Image(systemName: "trash.fill")
                    Text(L("松手取消", "Release to cancel"))
                }
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(.red)
                .accessibilityIdentifier("composer.voice.cancelHint")
            } else {
                HStack(spacing: 4) {
                    Image(systemName: "chevron.left")
                        .font(.caption.weight(.semibold))
                    Text(L("左滑取消", "Slide to cancel"))
                        .font(.subheadline)
                }
                .foregroundStyle(cancelProgress > 0.45 ? Color.red.opacity(0.85) : NanoTheme.muted)
                .offset(x: voice.gesture.horizontalShift * 0.42)
            }
        }
        .padding(.leading, 4)
        .padding(.trailing, trailingClearance + (cancelling ? 24 : 0))
        .frame(maxWidth: .infinity, minHeight: 40)
        .background(NanoTheme.surface)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("composer.voice.holdingBar")
    }
}

/// Hands-free locked recording bar with Trash cancel, live waveform, and purple "Transcribe" confirm pill.
struct VoiceLockedBar: View {
    let voice: VoiceDraft
    let client: IMClient

    var body: some View {
        HStack(spacing: 10) {
            Button { voice.cancel() } label: {
                Image(systemName: "trash.fill")
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundStyle(.red)
                    .frame(width: 36, height: 36)
                    .background(Color.red.opacity(0.12), in: Circle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(L("取消录音", "Cancel recording"))
            .accessibilityIdentifier("composer.voice.cancel")

            HStack(spacing: 8) {
                Circle()
                    .fill(Color.red)
                    .frame(width: 8, height: 8)
                if let start = voice.recordingStart {
                    Text(start, style: .timer)
                        .font(.subheadline.weight(.medium))
                        .monospacedDigit()
                        .foregroundStyle(NanoTheme.ink)
                        .fixedSize()
                }
                VoiceWaveformBars(levels: voice.levels, barCount: 18, tint: NanoTheme.accent)
                    .frame(maxWidth: .infinity)
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .background(NanoTheme.canvas, in: Capsule())
            .overlay(Capsule().stroke(NanoTheme.border, lineWidth: 0.5))

            Button { voice.finish(client: client) } label: {
                Label(L("转文字", "Transcribe"), systemImage: "checkmark")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(NanoTheme.accentForeground)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 9)
                    .background(NanoTheme.accent, in: Capsule())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(L("完成录音并转文字", "Finish recording and transcribe"))
            .accessibilityIdentifier("composer.voice.finish")
        }
        .frame(maxWidth: .infinity, minHeight: 40)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("composer.voice.lockedBar")
    }
}

/// Live audio-metered vertical waveform bars.
struct VoiceWaveformBars: View {
    let levels: [CGFloat]
    let barCount: Int
    let tint: Color

    var body: some View {
        let slice = Array(levels.suffix(barCount))
        HStack(alignment: .center, spacing: 2.5) {
            ForEach(Array(slice.enumerated()), id: \.offset) { _, level in
                Capsule()
                    .fill(tint.opacity(0.85))
                    .frame(width: 2.5, height: max(4, 4 + level * 18))
            }
        }
        .frame(height: 24)
        .animation(.easeOut(duration: 0.08), value: levels)
    }
}
