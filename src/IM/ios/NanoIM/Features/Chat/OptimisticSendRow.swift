import SwiftUI

/// Fixed-width leading indicator positioned immediately to the left of an outgoing optimistic bubble.
/// Shows nothing during the 300ms quiet window, a subtle spinner on slow sends, or a single tappable
/// solid red `!` button on failure (1-tap resends or triggers Re-edit).
struct OptimisticStatusIndicator: View {
    let item: OptimisticMessage
    let onRetry: () -> Void
    let onReedit: () -> Void
    @State private var showSpinner = false

    var body: some View {
        Group {
            if item.state == .failedRetryable {
                Button(action: onRetry) {
                    Image(systemName: "exclamationmark.circle.fill")
                        .font(.system(size: 18, weight: .semibold))
                        .foregroundStyle(.red)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(L("重试", "Retry"))
                .accessibilityIdentifier("optimistic.retry.\(item.key)")
            } else if item.state == .failedNonRetryable {
                if item.draft.sticker != nil {
                    Image(systemName: "exclamationmark.circle.fill")
                        .font(.system(size: 18, weight: .semibold))
                        .foregroundStyle(.red)
                        .accessibilityLabel(L("发送失败", "Failed to send"))
                        .accessibilityIdentifier("optimistic.failed.\(item.key)")
                } else {
                    Button(action: onReedit) {
                        Image(systemName: "exclamationmark.circle.fill")
                            .font(.system(size: 18, weight: .semibold))
                            .foregroundStyle(.red)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(L("重新编辑", "Re-edit"))
                    .accessibilityIdentifier("optimistic.reedit.\(item.key)")
                }
            } else if item.state.isInFlight && showSpinner && item.uploadingPhotoIDs.isEmpty {
                ProgressView()
                    .controlSize(.small)
                    .accessibilityLabel(L("正在发送", "Sending"))
            } else {
                Color.clear
            }
        }
        .frame(width: 20, height: 20, alignment: .center)
        .task(id: "\(item.key)-\(item.state.rawValue)-\(item.startedAt.timeIntervalSince1970)") {
            guard item.state.isInFlight else {
                showSpinner = false
                return
            }
            let elapsed = Date().timeIntervalSince(item.startedAt)
            let remaining = 0.3 - elapsed
            if remaining <= 0 {
                showSpinner = true
                return
            }
            showSpinner = false
            do {
                try await Task.sleep(nanoseconds: UInt64(remaining * 1_000_000_000))
                if !Task.isCancelled {
                    showSpinner = true
                }
            } catch {}
        }
    }
}

/// Outgoing optimistic or failed message row sharing `ChatMessageView` content rendering.
/// Keeps the timeline clean (no inline text or pill buttons below failed bubbles); tapping the red `!`
/// retries directly, and long-pressing the bubble offers "Cancel send".
struct OptimisticBubbleView: View {
    let store: ChatStore
    let item: OptimisticMessage
    let participants: [ActorRef]
    var showSenderName: Bool = false
    let onRetry: () -> Void
    let onReedit: () -> Void
    let onDelete: () -> Void

    private var photoPresentation: OptimisticPhotoPresentation? {
        guard !item.pendingPhotos.isEmpty else { return nil }
        return OptimisticPhotoPresentation(
            photos: item.pendingPhotos,
            uploadingIDs: item.uploadingPhotoIDs,
            failedIDs: item.failedPhotoIDs,
            canCancel: !item.hasPosted,
            isNonRetryable: item.state == .failedNonRetryable,
            onCancel: onDelete,
            onRetry: item.state == .failedNonRetryable ? onReedit : onRetry
        )
    }

    var body: some View {
        let projected = item.projectedMessage(selfUser: store.user)
        ChatMessageView(
            client: store.client,
            chat: store,
            message: projected,
            selfID: store.user.id,
            participants: participants,
            showSenderName: showSenderName,
            readOnly: true,
            optimisticLeadingStatus: AnyView(
                OptimisticStatusIndicator(item: item, onRetry: onRetry, onReedit: onReedit)
            ),
            optimisticPhotos: photoPresentation,
            suppressDeliveryMetadata: true,
            refreshed: {}
        )
        .contextMenu {
            if item.state == .failedRetryable {
                Button(L("重新发送", "Resend"), systemImage: "arrow.clockwise", action: onRetry)
                Button(L("取消发送", "Cancel send"), systemImage: "xmark.circle", role: .destructive, action: onDelete)
            } else if item.state == .failedNonRetryable {
                if item.draft.sticker == nil {
                    Button(L("重新编辑", "Re-edit"), systemImage: "pencil", action: onReedit)
                }
                Button(L("取消发送", "Cancel send"), systemImage: "xmark.circle", role: .destructive, action: onDelete)
            } else if !item.hasPosted && !item.pendingPhotos.isEmpty {
                Button(L("取消发送", "Cancel send"), systemImage: "xmark.circle", role: .destructive, action: onDelete)
            }
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
        .accessibilityIdentifier("optimistic.bubble.\(item.key)")
    }
}

/// Lightweight red exclamation badge shown on both regular chat rows and the pinned PA entry.
struct FailedSendBadgeView: View {
    var body: some View {
        Image(systemName: "exclamationmark.circle.fill")
            .font(.caption.weight(.bold))
            .foregroundStyle(.red)
            .accessibilityLabel(L("有消息发送失败", "Failed to send message"))
            .accessibilityIdentifier("chat.row.failedSendBadge")
    }
}
