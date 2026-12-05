import SwiftUI

/// Fixed-width leading indicator positioned immediately to the left of an outgoing optimistic bubble.
struct OptimisticStatusIndicator: View {
    let item: OptimisticMessage
    @State private var showSpinner = false

    var body: some View {
        Group {
            if item.state.isFailed {
                Image(systemName: "exclamationmark.circle.fill")
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundStyle(.red)
                    .accessibilityLabel(L("发送失败", "Message failed to send"))
            } else if item.state.isInFlight && showSpinner {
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
struct OptimisticBubbleView: View {
    let store: ChatStore
    let item: OptimisticMessage
    let participants: [ActorRef]
    var showSenderName: Bool = false
    let onRetry: () -> Void
    let onReedit: () -> Void
    let onDelete: () -> Void

    var body: some View {
        let projected = item.projectedMessage(selfUser: store.user)
        VStack(alignment: .trailing, spacing: 4) {
            ChatMessageView(
                client: store.client,
                chat: store,
                message: projected,
                selfID: store.user.id,
                participants: participants,
                showSenderName: showSenderName,
                readOnly: true,
                optimisticLeadingStatus: AnyView(OptimisticStatusIndicator(item: item)),
                suppressDeliveryMetadata: true,
                refreshed: {}
            )
            if item.state.isFailed {
                failureFooter
                    .padding(.trailing, 2)
                    .accessibilityElement(children: .contain)
                    .accessibilityIdentifier("optimistic.failure.\(item.key)")
            }
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
        .accessibilityIdentifier("optimistic.bubble.\(item.key)")
    }

    @ViewBuilder
    private var failureFooter: some View {
        let reason = item.errorMessage?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if reason.isEmpty {
            failureButtons
        } else {
            // Single row when reason + chips fit; wrap cleanly into two right-aligned rows on narrow widths.
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 8) {
                    Text(reason)
                        .font(.caption)
                        .foregroundStyle(.red)
                        .fixedSize(horizontal: true, vertical: false)
                    failureButtons
                }
                VStack(alignment: .trailing, spacing: 4) {
                    Text(reason)
                        .font(.caption)
                        .foregroundStyle(.red)
                        .multilineTextAlignment(.trailing)
                        .fixedSize(horizontal: false, vertical: true)
                    failureButtons
                }
            }
        }
    }

    private var failureButtons: some View {
        HStack(spacing: 8) {
            if item.state == .failedRetryable {
                Button(L("重试", "Retry"), action: onRetry)
                    .buttonStyle(.crewdenChipAccent)
                    .accessibilityIdentifier("optimistic.retry.\(item.key)")
            } else if item.state == .failedNonRetryable {
                Button(L("重新编辑", "Re-edit"), action: onReedit)
                    .buttonStyle(.crewdenChipAccent)
                    .accessibilityIdentifier("optimistic.reedit.\(item.key)")
            }
            Button(L("删除", "Delete"), action: onDelete)
                .buttonStyle(.crewdenChip)
                .accessibilityIdentifier("optimistic.delete.\(item.key)")
        }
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
